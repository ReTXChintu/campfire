import { tmdbCached } from "./explore";
import { setOpinion } from "./opinions";
import { seasonEpisodes } from "./titlePlay";
import { setTracked } from "./tracking";

/**
 * Fills "Watching elsewhere" from a Netflix viewing-history file: the CSV anyone can download from
 * their own Netflix account (Account → Viewing activity → Download all). It has two columns,
 * Title and Date, newest first, with a series' episodes written "Show: Season 2: Episode name".
 *
 * Each film is marked watched (lib/opinions.ts) and each series is tracked on Netflix at the
 * latest episode in the file (lib/tracking.ts). Titles are matched to TMDb by name, so the answer
 * lists what couldn't be matched instead of guessing.
 */
const MAX_ROWS = 20_000;
const MAX_SHOWS = 400;
const MAX_FILMS = 800;
const SEARCH_TTL_MS = 12 * 60 * 60_000;

/** A part of a Netflix title that says which run of episodes a row is from. */
const SEASON_PART = /^(season|series|part|volume|book|chapter|limited series|miniseries|collection)\b/i;

export type NetflixRow = { title: string };
export type NetflixImport = {
  rows: number;
  films: { matched: number; unmatched: string[] };
  series: { matched: number; unmatched: string[] };
};

/** The Title column of the file, in its order (newest first). Null when it isn't that file. */
export function parseNetflixCsv(text: string): NetflixRow[] | null {
  const rows: string[][] = [];
  let field = "";
  let row: string[] = [];
  let quoted = false;
  // The file starts with a byte-order mark.
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c === '"' && source[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && source[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((f) => f.trim())) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim())) rows.push(row);

  const header = rows[0]?.map((h) => h.trim().toLowerCase());
  const titleAt = header?.indexOf("title") ?? -1;
  if (titleAt < 0) return null;
  return rows
    .slice(1, MAX_ROWS + 1)
    .map((r) => ({ title: (r[titleAt] ?? "").trim() }))
    .filter((r) => r.title);
}

const normal = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

type Watched = { show: string; season: number | null; episodeName: string | null };

/** Sorts the file's titles into films and series, each series with its latest row. */
export function sortNetflixRows(rows: NetflixRow[]): { films: string[]; shows: Watched[] } {
  // How many rows start with each first part: a name many rows share is a series, even when its
  // rows don't say "Season".
  const starts = new Map<string, Set<string>>();
  for (const { title } of rows) {
    const parts = title.split(": ");
    if (parts.length < 2) continue;
    const key = normal(parts[0]);
    if (!starts.has(key)) starts.set(key, new Set());
    starts.get(key)!.add(title);
  }
  const films: string[] = [];
  const shows = new Map<string, Watched>();
  const seenFilms = new Set<string>();
  for (const { title } of rows) {
    const parts = title.split(": ");
    const seasonAt = parts.findIndex((p, i) => i > 0 && SEASON_PART.test(p.trim()));
    if (seasonAt > 0) {
      const show = parts.slice(0, seasonAt).join(": ");
      const number = parts[seasonAt].match(/\d+/);
      // Newest first: the first row for a series is the latest watched.
      if (!shows.has(normal(show))) {
        shows.set(normal(show), {
          show,
          season: number ? Number(number[0]) : 1,
          episodeName: parts.slice(seasonAt + 1).join(": ").trim() || null,
        });
      }
    } else if (parts.length >= 2 && (starts.get(normal(parts[0]))?.size ?? 0) >= 3) {
      if (!shows.has(normal(parts[0]))) shows.set(normal(parts[0]), { show: parts[0], season: null, episodeName: parts.slice(1).join(": ").trim() || null });
    } else if (!seenFilms.has(normal(title))) {
      seenFilms.add(normal(title));
      films.push(title);
    }
  }
  return { films, shows: [...shows.values()] };
}

type Found = { id: number; title?: string; name?: string; original_title?: string; original_name?: string; popularity?: number };

/** The TMDb title with this name: the same name once tidied, the most popular of those. */
async function findByName(type: "movie" | "tv", name: string): Promise<string | null> {
  const found = await tmdbCached<{ results?: Found[] }>(`/search/${type}`, { query: name, language: "en-US", include_adult: "false" }, SEARCH_TTL_MS);
  const wanted = normal(name);
  const same = (found?.results ?? []).filter((r) =>
    [r.title, r.name, r.original_title, r.original_name].some((n) => n && normal(n) === wanted),
  );
  same.sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0));
  return same[0] ? String(same[0].id) : null;
}

export async function importNetflixHistory(userId: string, text: string): Promise<NetflixImport | string> {
  const rows = parseNetflixCsv(text);
  if (!rows) return "That doesn't look like Netflix's viewing history: it should start with a Title column.";
  if (rows.length === 0) return "That file has no titles in it.";
  const { films, shows } = sortNetflixRows(rows);
  const result: NetflixImport = { rows: rows.length, films: { matched: 0, unmatched: [] }, series: { matched: 0, unmatched: [] } };

  await Promise.all(
    shows.slice(0, MAX_SHOWS).map(async (watched) => {
      const id = await findByName("tv", watched.show);
      if (!id) {
        result.series.unmatched.push(watched.show);
        return;
      }
      let episode: number | null = null;
      if (watched.season !== null && watched.episodeName) {
        const wanted = normal(watched.episodeName);
        episode = (await seasonEpisodes(id, watched.season)).find((e) => normal(e.name) === wanted)?.number ?? null;
        // "Episode 4" with no name of its own.
        if (episode === null) {
          const numbered = watched.episodeName.match(/^(?:episode|chapter|part)\s+(\d+)$/i);
          if (numbered) episode = Number(numbered[1]);
        }
      }
      if (await setTracked(userId, "tv", id, { service: "Netflix", season: watched.season, episode })) result.series.matched++;
    }),
  );

  await Promise.all(
    films.slice(0, MAX_FILMS).map(async (title) => {
      // A film first; a name with a colon may also be a series with one episode watched.
      const film = await findByName("movie", title);
      if (film) {
        await setOpinion(userId, "movie", film, { watched: true });
        result.films.matched++;
        return;
      }
      const first = title.split(": ")[0];
      const show = first !== title ? await findByName("tv", first) : await findByName("tv", title);
      if (show) {
        if (await setTracked(userId, "tv", show, { service: "Netflix" })) result.series.matched++;
        return;
      }
      result.films.unmatched.push(title);
    }),
  );
  result.films.unmatched.sort();
  result.series.unmatched.sort();
  return result;
}
