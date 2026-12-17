import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { createGunzip } from "node:zlib";
import { env } from "../config/env";
import { getDb } from "./mongodb";
import { tmdbFetch } from "./referenceLink";

/**
 * Putting a misspelled search right. TMDb's search forgives punctuation and an unfinished word, but
 * a wrong letter finds nothing ("intersteller", "breaking bd"), so when it comes back with nothing
 * much, lib/tmdbSearch.ts asks here what was meant and searches TMDb again for that.
 *
 * What was meant is the best-known title that has something close to every word typed. The titles
 * are TMDb's own, read once a week: its daily export of everything it has, with how popular each is
 * (https://developer.themoviedb.org/docs/daily-id-exports, free, no key), cut to the best known. The
 * export has only a title's original name, which for much of this library is in its own script
 * ("దంగల్"), so the English names of the best-known Indian, Korean, Japanese and Spanish titles come
 * from TMDb's lists.
 */

const REFRESH_MS = 7 * 24 * 60 * 60_000;
const RETRY_MS = 30 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 180_000;
/** How long a search waits for the titles to be read back from the database after a restart. */
const LOAD_WAIT_MS = 2000;
/** The least popular title kept, and how many: below this a title is hardly ever what was meant. */
const EXPORTS = [
  { file: "movie_ids", least: 1, most: 40_000 },
  { file: "tv_series_ids", least: 3, most: 20_000 },
] as const;
/** Languages whose titles TMDb keeps in their own script or under a name nobody here searches for. */
const LANGUAGES: { code: string; pages: number }[] = [
  ...["hi", "ta", "te", "ml", "kn"].map((code) => ({ code, pages: 10 })),
  ...["bn", "mr", "pa"].map((code) => ({ code, pages: 4 })),
  ...["ko", "ja", "es"].map((code) => ({ code, pages: 5 })),
];

export type KnownTitle = { title: string; popularity: number };
type StoredDoc = { _id: string; at: Date; titles: string };

async function collection() {
  return (await getDb()).collection<StoredDoc>("titleIndex");
}

// ---- Words ------------------------------------------------------------------------------------------

type Token = { raw: string; word: string };

/** The words of a title or a search: as written, and folded for comparing. */
function tokens(text: string): Token[] {
  return [...text.matchAll(/[\p{L}\p{N}\p{M}]+(?:['’][\p{L}]+)*/gu)].flatMap(([raw]) => {
    const word = raw.normalize("NFKD").replace(/[\p{M}'’]/gu, "").toLowerCase();
    return /^[a-z0-9]+$/.test(word) ? [{ raw, word }] : [];
  });
}

/** A letter that's the wrong one is a little rarer than one left out, doubled or swapped. */
const WRONG_LETTER = 1.25;
/** One too many or too few of the same letter is hardly wrong at all, least of all in Indian names:
 * Salar and Salaar, Jawaan and Jawan. */
const SAME_AGAIN = 0.5;
const LONGEST = 64;
const rows = [0, 1, 2].map(() => new Float64Array(LONGEST + 1));

/** Letters added, dropped, changed or swapped to get from one word to the other (b up to `end`);
 * Infinity when that's more than `max`. Run over every known word, so it allocates nothing. */
export function editDistance(a: string, b: string, max: number, end = b.length): number {
  if (Math.abs(a.length - end) > max || end > LONGEST) return Infinity;
  let [before, last, row] = rows;
  for (let j = 0; j <= end; j++) last[j] = j;
  for (let i = 1; i <= a.length; i++) {
    const ai = a.charCodeAt(i - 1);
    row[0] = i;
    let least = i;
    for (let j = 1; j <= end; j++) {
      const bj = b.charCodeAt(j - 1);
      let cost = last[j - 1] + (ai === bj ? 0 : WRONG_LETTER);
      const dropped = last[j] + (i > 1 && a.charCodeAt(i - 2) === ai ? SAME_AGAIN : 1);
      if (dropped < cost) cost = dropped;
      const added = row[j - 1] + (j > 1 && b.charCodeAt(j - 2) === bj ? SAME_AGAIN : 1);
      if (added < cost) cost = added;
      if (i > 1 && j > 1 && ai === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === bj && before[j - 2] + 1 < cost) cost = before[j - 2] + 1;
      row[j] = cost;
      if (cost < least) least = cost;
    }
    if (least > max) return Infinity;
    [before, last, row] = [last, row, before];
  }
  return last[end] > max ? Infinity : last[end];
}

/** Which letters a word has, a bit each (digits share six): two words too different in that can't be
 * close, which rules most of them out at once. */
function lettersOf(word: string): number {
  let bits = 0;
  for (let i = 0; i < word.length; i++) {
    const code = word.charCodeAt(i);
    bits |= 1 << (code >= 97 ? code - 97 : 26 + (code % 6));
  }
  return bits;
}
function countBits(n: number): number {
  n -= (n >>> 1) & 0x55555555;
  n = (n & 0x33333333) + ((n >>> 2) & 0x33333333);
  return Math.imul((n + (n >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

/** How much of a word may be wrong: a letter, two, or three of a long one. */
const slack = (length: number) => (length < 2 ? 0 : length < 5 ? 1.25 : length < 9 ? 2.5 : 3.5);

/** Said around a title, not in it: left out when nothing has them. */
const NOISE = /^(?:movies?|films?|full|series|shows?|web|season|episodes?|dubbed|hd|online|watch|(?:19|20)\d\d)$/;

// ---- The titles, ready to look up ----------------------------------------------------------------------

export class TitleIndex {
  private readonly words = new Map<string, number>();
  private readonly vocabulary: string[] = [];
  private readonly has: number[] = [];
  /** The titles each word is in. */
  private readonly where: number[][] = [];
  /** How well known the titles a word is in are, together. */
  private readonly weight: number[] = [];
  /** How long each title is, in letters, up to any subtitle: "Salaar: Part 1 - Ceasefire" is
   * looked for as Salaar. */
  private readonly letters: number[] = [];
  /** Each title without its spaces. */
  private readonly joined: string[] = [];
  private readonly joinedHas: number[] = [];

  constructor(private readonly titles: KnownTitle[]) {
    titles.forEach(({ title, popularity }, at) => {
      const all = tokens(title).map((t) => t.word);
      this.joined.push(all.join(""));
      this.joinedHas.push(lettersOf(this.joined[at]));
      this.letters.push(tokens(title.split(/:| [-–] /)[0]).reduce((sum, t) => sum + t.word.length, 0) || this.joined[at].length);
      for (const word of new Set(all)) {
        let id = this.words.get(word);
        if (id === undefined) {
          id = this.vocabulary.length;
          this.words.set(word, id);
          this.vocabulary.push(word);
          this.has.push(lettersOf(word));
          this.where.push([]);
          this.weight.push(0);
        }
        this.where[id].push(at);
        this.weight[id] += popularity;
      }
    });
  }

  get size() {
    return this.titles.length;
  }

  /** The known words a typed one could be, with how far off each is. The last word may still be
   * being typed, so it can be the start of one. */
  private close(typed: string, unfinished: boolean): Map<number, number> {
    const max = slack(typed.length);
    const has = lettersOf(typed);
    const found = new Map<number, number>();
    this.vocabulary.forEach((word, id) => {
      // Letters typed that the word hasn't got at all.
      if (countBits(has & ~this.has[id]) > max) return;
      let cost = editDistance(typed, word, max);
      if (cost === Infinity) {
        if (!unfinished || typed.length < 4 || word.length <= typed.length) return;
        cost = editDistance(typed, word, max - 1, typed.length) + 0.5;
        if (cost === Infinity) return;
      }
      // A first letter is rarely the wrong one.
      if (cost > 0 && word[0] !== typed[0]) cost += 0.7;
      // One wrong letter in three says less than one in twelve.
      found.set(id, cost === 0 ? 0 : cost * (1 + 2 / typed.length));
    });
    return found;
  }

  /** What was meant by a search, spelled as the title spells it; null when nothing comes close, or
   * when it's already that. */
  correct(query: string): { query: string; popularity: number } | null {
    const typed = tokens(query).slice(0, 8);
    if (typed.length === 0) return null;
    const options = typed.map((t, i) => this.close(t.word, i === typed.length - 1));
    const matters = typed.map((t) => !NOISE.test(t.word));
    const kept = matters.some(Boolean) ? matters : typed.map(() => true);
    const words = typed.filter((_, i) => kept[i]);
    const close = options.filter((_, i) => kept[i]);

    const best =
      this.bestTitle(options, typed) ?? (words.length < typed.length ? this.bestTitle(close, words) : null) ?? this.runTogether(words);
    const meant = best ? best.query : this.wordByWord(close);
    if (!meant) return null;
    const fold = (text: string) => tokens(text).map((t) => t.word).join(" ");
    if (fold(meant) === fold(query)) return null;
    return { query: meant, popularity: best?.popularity ?? 0 };
  }

  /** The title with something close to every word typed: the closer, the better known and the less
   * else in it, the better. */
  private bestTitle(close: Map<number, number>[], words: Token[]) {
    let costs: Map<number, number> | null = null;
    for (const options of close) {
      const here = new Map<number, number>();
      for (const [id, cost] of options) {
        for (const at of this.where[id]) {
          const before = costs ? costs.get(at) : 0;
          if (before === undefined) continue;
          const total = before + cost;
          if (total < (here.get(at) ?? Infinity)) here.set(at, total);
        }
      }
      costs = here;
    }
    const length = words.reduce((sum, t) => sum + t.word.length, 0);
    let best: { at: number; score: number } | null = null;
    for (const [at, cost] of costs ?? []) {
      const share = Math.min(1, length / this.letters[at]);
      const score = Math.log(1 + this.titles[at].popularity) + 2 * share - 2 * cost;
      if (!best || score > best.score) best = { at, score };
    }
    if (!best) return null;
    const { title, popularity } = this.titles[best.at];
    const its = tokens(title);
    // The words that were typed, as this title has them.
    const spelled = close.map((options) => {
      const ranked = its
        .map((t) => ({ raw: t.raw, cost: options.get(this.words.get(t.word)!) ?? Infinity }))
        .sort((a, b) => a.cost - b.cost);
      return ranked[0].raw;
    });
    return { query: spelled.join(" "), popularity };
  }

  /** "strangerthngs": a title typed without its spaces. */
  private runTogether(words: Token[]) {
    const typed = words.map((t) => t.word).join("");
    if (typed.length < 7) return null;
    const max = slack(typed.length) - 1;
    const has = lettersOf(typed);
    let best: { at: number; score: number } | null = null;
    this.titles.forEach(({ popularity }, at) => {
      if (countBits(has & ~this.joinedHas[at]) > max) return;
      const cost = editDistance(typed, this.joined[at], max);
      if (cost === Infinity) return;
      const score = Math.log(1 + popularity) - 2 * cost;
      if (!best || score > best.score) best = { at, score };
    });
    const found = best as { at: number; score: number } | null;
    return found && { query: this.titles[found.at].title, popularity: this.titles[found.at].popularity };
  }

  /** No title has them all: each word put right by itself, for TMDb to make something of. */
  private wordByWord(close: Map<number, number>[]): string | null {
    const spelled = close.map((options) => {
      let best: { id: number; score: number } | null = null;
      for (const [id, cost] of options) {
        const score = Math.log(1 + this.weight[id]) - 2 * cost;
        if (!best || score > best.score) best = { id, score };
      }
      return best && this.vocabulary[best.id];
    });
    return spelled.every((word) => word !== null) ? spelled.join(" ") : null;
  }
}

// ---- Reading them ---------------------------------------------------------------------------------------

/** TMDb's export from yesterday (each day's is up by about 08:00 UTC), or the day before's. */
async function readExport(file: string, least: number, most: number): Promise<KnownTitle[]> {
  for (const daysAgo of [1, 2]) {
    const [y, m, d] = new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10).split("-");
    const res = await fetch(`${env.tmdbExportsUrl}/${file}_${m}_${d}_${y}.json.gz`, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!res.ok || !res.body) continue;
    const found: KnownTitle[] = [];
    const lines = createInterface({ input: Readable.fromWeb(res.body as ReadableStream).pipe(createGunzip()), crlfDelay: Infinity });
    for await (const line of lines) {
      // Over a million lines, most of them titles nobody has heard of: the number is looked at first.
      const popularity = Number(line.match(/"popularity":([\d.]+)/)?.[1]);
      if (!(popularity >= least)) continue;
      try {
        const row = JSON.parse(line) as { adult?: boolean; original_title?: string; original_name?: string };
        const title = (row.original_title ?? row.original_name ?? "").trim();
        if (title && !row.adult && tokens(title).length > 0) found.push({ title, popularity });
      } catch {
        // A broken line is one title fewer.
      }
    }
    return found.sort((a, b) => b.popularity - a.popularity).slice(0, most);
  }
  throw new Error(`TMDb has no ${file} export`);
}

/** The best-known titles in a language, under their English names. */
async function readLanguage(code: string, pages: number): Promise<KnownTitle[]> {
  const found: KnownTitle[] = [];
  for (const type of ["movie", "tv"] as const) {
    for (const sort_by of ["popularity.desc", "vote_count.desc"]) {
      for (let page = 1; page <= pages; page++) {
        const answer = await tmdbFetch<{ results?: { title?: string; name?: string; popularity?: number }[]; total_pages?: number }>(
          `/discover/${type}`,
          { with_original_language: code, sort_by, page: String(page), include_adult: "false", language: "en-US" },
        );
        for (const r of answer?.results ?? []) {
          const title = (r.title ?? r.name ?? "").trim();
          // Well known here, whatever the world makes of it.
          if (title && tokens(title).length > 0) found.push({ title, popularity: Math.max(r.popularity ?? 0, 5) });
        }
        if (!answer || page >= (answer.total_pages ?? 0)) break;
      }
    }
  }
  return found;
}

async function readTitles(): Promise<KnownTitle[]> {
  const lists: KnownTitle[][] = [];
  for (const { file, least, most } of EXPORTS) lists.push(await readExport(file, least, most));
  for (const { code, pages } of LANGUAGES) lists.push(await readLanguage(code, pages));
  const best = new Map<string, KnownTitle>();
  for (const t of lists.flat()) {
    const key = t.title.toLowerCase();
    const before = best.get(key);
    if (!before || before.popularity < t.popularity) best.set(key, t);
  }
  return [...best.values()];
}

let index: TitleIndex | null = null;
let readAt = 0;
let triedAt = 0;
let working: Promise<void> | null = null;

/** From the database when the copy there is recent enough, else from TMDb (and kept). */
async function load(): Promise<void> {
  const col = await collection();
  const stored = index ? null : await col.findOne({ _id: "titles" });
  if (stored) {
    index = new TitleIndex(
      stored.titles.split("\n").map((line) => {
        const at = line.indexOf("\t");
        return { popularity: Number(line.slice(0, at)), title: line.slice(at + 1) };
      }),
    );
    readAt = stored.at.getTime();
  }
  if (Date.now() - readAt < REFRESH_MS) return;
  // Not waited for: a search has the old copy, or goes without.
  void refresh();
}

let refreshing = false;
async function refresh(): Promise<void> {
  if (refreshing) return;
  refreshing = true;
  try {
    const titles = await readTitles();
    if (titles.length === 0) return;
    index = new TitleIndex(titles);
    readAt = Date.now();
    const lines = titles.map((t) => `${t.popularity.toFixed(2)}\t${t.title.replace(/\s+/g, " ")}`).join("\n");
    await (await collection()).replaceOne({ _id: "titles" }, { at: new Date(readAt), titles: lines }, { upsert: true });
    console.log(`[search] ${titles.length} titles read for putting misspelled searches right`);
  } catch (error) {
    console.error("[search] the titles couldn't be read; misspelled searches stay as typed:", error instanceof Error ? error.message : error);
  } finally {
    refreshing = false;
  }
}

/** Has the titles read if they aren't yet, or are a week old. Every search calls it, so they're
 * ready by the time one is misspelled. */
export function warmTitleIndex(): Promise<void> {
  if (!env.tmdbExportsUrl || !env.tmdbApiKey) return Promise.resolve();
  if (working) return working;
  if (Date.now() - readAt < REFRESH_MS || Date.now() - triedAt < RETRY_MS) return Promise.resolve();
  triedAt = Date.now();
  working = load()
    .catch((error) => console.error("[search]", error))
    .finally(() => (working = null));
  return working;
}

/** What a search that found nothing much was meant to be, and how well known that is. */
export async function correctSearch(query: string): Promise<{ query: string; popularity: number } | null> {
  const ready = warmTitleIndex();
  if (!index) await Promise.race([ready, new Promise((resolve) => setTimeout(resolve, LOAD_WAIT_MS))]);
  return index?.correct(query) ?? null;
}
