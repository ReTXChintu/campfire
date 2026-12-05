import { EXPLORE_SERVICES, type TmdbType } from "./explore";

/**
 * A viewer's taste, as they picked it (once after signing up, or later in settings): genres they
 * like, languages they watch in, and the streaming services they have. It orders Home's sections
 * for them (lib/feed.ts `personalOrder`), gives For you something to go on from the first day
 * (lib/forYou.ts) and sets Explore's service filter. Genre and language ids are Home's own section
 * ids (web lib/browse.ts, apps models/browse.dart), except "english", which has no section.
 */
export type Taste = { genres: string[]; languages: string[]; services: number[]; at: Date };

/** Each genre's TMDb ids (null where TMDb has no such genre for series) and the names it counts as. */
export const TASTE_GENRES: Record<string, { movie: number; tv: number | null; names: string[] }> = {
  action: { movie: 28, tv: 10759, names: ["Action", "Adventure"] },
  comedy: { movie: 35, tv: 35, names: ["Comedy"] },
  thriller: { movie: 53, tv: null, names: ["Thriller"] },
  crime: { movie: 80, tv: 80, names: ["Crime"] },
  scifi: { movie: 878, tv: 10765, names: ["Science Fiction", "Fantasy"] },
  romance: { movie: 10749, tv: null, names: ["Romance"] },
  horror: { movie: 27, tv: null, names: ["Horror"] },
  drama: { movie: 18, tv: 18, names: ["Drama"] },
  mystery: { movie: 9648, tv: 9648, names: ["Mystery"] },
  family: { movie: 10751, tv: 10751, names: ["Family"] },
  animation: { movie: 16, tv: 16, names: ["Animation"] },
  documentary: { movie: 99, tv: 99, names: ["Documentary"] },
  war: { movie: 10752, tv: 10768, names: ["War", "History"] },
};

/** Each language's TMDb original-language codes. */
export const TASTE_LANGUAGES: Record<string, string> = {
  english: "en",
  hindi: "hi",
  south: "te|ta|ml|kn",
  korean: "ko",
  anime: "ja",
  spanish: "es",
};

const SERVICE_IDS = new Set<number>(EXPLORE_SERVICES.map((s) => s.id));

/** A taste from a request body, or what's wrong with it. Unknown values are refused, not dropped. */
export function parseTaste(body: unknown): Omit<Taste, "at"> | string {
  if (!body || typeof body !== "object") return "Expected { genres, languages, services }";
  const { genres, languages, services } = body as Record<string, unknown>;
  const list = <T>(value: unknown, ok: (v: unknown) => v is T, name: string): T[] | string => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 20) return `${name} must be a list`;
    const bad = value.find((v) => !ok(v));
    return bad === undefined ? [...new Set(value as T[])] : `Unknown ${name.replace(/s$/, "")}: ${String(bad)}`;
  };
  const g = list(genres, (v): v is string => typeof v === "string" && v in TASTE_GENRES, "genres");
  if (typeof g === "string") return g;
  const l = list(languages, (v): v is string => typeof v === "string" && v in TASTE_LANGUAGES, "languages");
  if (typeof l === "string") return l;
  const s = list(services, (v): v is number => typeof v === "number" && SERVICE_IDS.has(v), "services");
  if (typeof s === "string") return s;
  return { genres: g, languages: l, services: s };
}

export const hasTaste = (taste: Taste | null | undefined): taste is Taste =>
  !!taste && taste.genres.length + taste.languages.length + taste.services.length > 0;

/** How many of Home's first sections stay where they are for everyone (the top ten, what's hot). */
const KEEP_FIRST = 2;

/**
 * Home's section ids in this viewer's order: the first couple as for everyone, then the sections of
 * their languages, services and genres taking turns (so a long list of genres doesn't push their
 * language down), in the order they come on Home; then everything else as it was.
 */
export function personalOrder(ids: string[], taste: Taste | null | undefined): string[] {
  if (!hasTaste(taste)) return ids;
  const rest = ids.slice(KEEP_FIRST);
  const groups = [
    rest.filter((id) => taste.languages.includes(id)),
    rest.filter((id) => taste.services.some((s) => id === `on-${s}`)),
    rest.filter((id) => taste.genres.includes(id)),
  ];
  const picked: string[] = [];
  for (let i = 0; groups.some((g) => i < g.length); i++) {
    for (const group of groups) if (i < group.length) picked.push(group[i]);
  }
  return [...ids.slice(0, KEEP_FIRST), ...picked, ...rest.filter((id) => !picked.includes(id))];
}

/** TMDb's discover filters for titles of this taste, for a type: its genres (any of them) and its
 * languages (any of them). Null when the taste says nothing about either. */
export function tasteFilters(taste: Taste, type: TmdbType): Record<string, string> | null {
  const genres = taste.genres
    .map((g) => TASTE_GENRES[g]?.[type])
    .filter((id): id is number => typeof id === "number");
  const languages = taste.languages.map((l) => TASTE_LANGUAGES[l]).filter(Boolean);
  if (genres.length === 0 && languages.length === 0) return null;
  return {
    ...(genres.length ? { with_genres: genres.join("|") } : {}),
    ...(languages.length ? { with_original_language: languages.join("|") } : {}),
  };
}
