/** Ways into Home's sections without a title in mind: its genre, language and mood sections
 * (backend lib/feed.ts ids), as search shows them before anything is typed. Keep in step with the
 * apps' models/browse.dart. */

export type BrowseLink = { id: string; label: string };

export const GENRES: BrowseLink[] = [
  { id: "action", label: "Action" },
  { id: "comedy", label: "Comedy" },
  { id: "thriller", label: "Thriller" },
  { id: "crime", label: "Crime" },
  { id: "scifi", label: "Sci-fi & fantasy" },
  { id: "romance", label: "Romance" },
  { id: "horror", label: "Horror" },
  { id: "drama", label: "Drama" },
  { id: "mystery", label: "Mystery" },
  { id: "family", label: "Family" },
  { id: "animation", label: "Animation" },
  { id: "documentary", label: "Documentary" },
  { id: "war", label: "War & history" },
];

export const LANGUAGES: BrowseLink[] = [
  { id: "hindi", label: "Hindi" },
  { id: "south", label: "Telugu, Tamil & more" },
  { id: "korean", label: "Korean" },
  { id: "anime", label: "Anime" },
  { id: "spanish", label: "Spanish" },
];

export const MOODS: BrowseLink[] = [
  { id: "acclaimed", label: "Critically acclaimed" },
  { id: "gems", label: "Hidden gems" },
  { id: "short", label: "Under 90 minutes" },
  { id: "mini", label: "Binge in a weekend" },
  { id: "cinemas", label: "In cinemas" },
  { id: "coming", label: "Coming soon" },
];

/** The languages a viewer can say they watch in (backend lib/taste.ts): Home's language sections,
 * and English, which has none of its own. */
export const TASTE_LANGUAGES: BrowseLink[] = [{ id: "english", label: "English" }, ...LANGUAGES];

/** The streaming services a viewer can say they have: Explore's (backend EXPLORE_SERVICES). */
export const SERVICES: { id: number; label: string }[] = [
  { id: 8, label: "Netflix" },
  { id: 119, label: "Prime Video" },
  { id: 2336, label: "JioHotstar" },
  { id: 350, label: "Apple TV" },
  { id: 232, label: "Zee5" },
  { id: 237, label: "Sony Liv" },
  { id: 283, label: "Crunchyroll" },
];

const RECENT_KEY = "campfire.recentSearches";
const RECENT_MAX = 8;

/** What this device searched for lately, newest first. */
export function recentSearches(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((s): s is string => typeof s === "string").slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

export function rememberSearch(query: string): string[] {
  const q = query.trim();
  if (q.length < 2) return recentSearches();
  const list = [q, ...recentSearches().filter((s) => s.toLowerCase() !== q.toLowerCase())].slice(0, RECENT_MAX);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    // Private mode: nothing is remembered.
  }
  return list;
}

export function forgetSearches() {
  try {
    localStorage.removeItem(RECENT_KEY);
  } catch {
    // Nothing to forget.
  }
}
