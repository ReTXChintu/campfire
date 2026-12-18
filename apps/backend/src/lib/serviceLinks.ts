import { env } from "../config/env";
import { getDb } from "./mongodb";

/**
 * Straight to a title on a streaming service, for "Watch on Netflix" (lib/explore.ts's offers).
 *
 * TMDb says which services have a title but links only to its own where-to-watch page, and the
 * services' own ids aren't in it. Wikidata keeps them for a good many titles (free, no key): the
 * item with this TMDb id carries its Netflix, Prime Video, JioHotstar, Apple TV, SonyLIV and Crunchyroll ids. One
 * question per title, kept in Mongo (`serviceLinks`): a month when something was found, a week when
 * nothing was, since ids get added. A title Wikidata doesn't know keeps the service's search or
 * TMDb's page, as before; Wikidata not answering is never stored as "knows nothing".
 *
 * Only the id comes from Wikidata, checked for shape and put into an address on the service's own
 * host here, so an edit there can't send a viewer anywhere else.
 */

/** TMDb's provider id (lib/explore.ts's EXPLORE_SERVICES) and how each service addresses a title. */
const PROPERTIES: Record<string, { provider: number; only?: "movie" | "tv"; url: (id: string) => string }> = {
  P1874: { provider: 8, url: (id) => `https://www.netflix.com/title/${id}` },
  P14440: { provider: 119, url: (id) => `https://www.primevideo.com/detail/${id}` },
  P11049: { provider: 2336, url: (id) => `https://www.hotstar.com/${id}` },
  P9586: { provider: 350, only: "movie", url: (id) => `https://tv.apple.com/movie/${id}` },
  P9751: { provider: 350, only: "tv", url: (id) => `https://tv.apple.com/show/${id}` },
  P9465: { provider: 237, only: "tv", url: (id) => `https://www.sonyliv.com/shows/${id}` },
  // Crunchyroll's series ids ("GR751KNZY"); a film there opens its search instead.
  P11330: { provider: 283, only: "tv", url: (id) => `https://www.crunchyroll.com/series/${id}` },
};
/** The services a lookup can find a link for; a title on none of them isn't looked up. */
export const LINKABLE_PROVIDERS = new Set(Object.values(PROPERTIES).map((p) => p.provider));

const TMDB_PROPERTY = { movie: "P4947", tv: "P4983" } as const;
const FOUND_FOR_MS = 30 * 86_400_000;
const EMPTY_FOR_MS = 7 * 86_400_000;
const ASK_TIMEOUT_MS = 6000;
/** How long a viewer's panel waits for a first lookup; after that it finishes for the next one. */
const WAIT_MS = 1500;

type LinkDoc = { _id: string; links: Record<string, string>; at: Date };
export type ServiceLinks = Map<number, string>;

async function collection() {
  return (await getDb()).collection<LinkDoc>("serviceLinks");
}

/** Where Wikidata is asked. With a stand-in TMDb (the smoke tests) its ids mean nothing to the real
 * Wikidata, so nothing is asked unless Wikidata has a stand-in too; `SERVICE_LINKS=off` turns it off. */
function endpoint(): string | null {
  if (process.env.SERVICE_LINKS === "off") return null;
  if (process.env.WIKIDATA_SPARQL_URL) return process.env.WIKIDATA_SPARQL_URL;
  return env.tmdbApiBase === "https://api.themoviedb.org/3" ? "https://query.wikidata.org/sparql" : null;
}

/** Reads the answer's rows into links. Exported for the smoke test's sake. */
export function linksFrom(type: "movie" | "tv", rows: { p?: { value?: string }; v?: { value?: string } }[]): Record<string, string> {
  const links: Record<string, string> = {};
  const sorted = rows
    .map((row) => ({ property: row.p?.value?.split("/").pop() ?? "", id: row.v?.value ?? "" }))
    .sort((a, b) => a.property.localeCompare(b.property) || a.id.localeCompare(b.id));
  for (const { property, id } of sorted) {
    const known = PROPERTIES[property];
    if (!known || (known.only && known.only !== type)) continue;
    // An id is letters, digits and a few marks; anything else isn't one, whatever the item says.
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(id)) continue;
    links[String(known.provider)] ??= known.url(id);
  }
  return links;
}

async function ask(type: "movie" | "tv", tmdbId: string, url: string): Promise<Record<string, string>> {
  const properties = Object.keys(PROPERTIES).map((p) => `wdt:${p}`).join(" ");
  const query = `SELECT ?p ?v WHERE { ?item wdt:${TMDB_PROPERTY[type]} "${tmdbId}" . VALUES ?p { ${properties} } ?item ?p ?v } LIMIT 40`;
  const res = await fetch(`${url}?${new URLSearchParams({ query, format: "json" })}`, {
    headers: { accept: "application/sparql-results+json", "user-agent": "Campfire/1 (self-hosted media library; one lookup per title)" },
    signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Wikidata answered ${res.status}`);
  const body = (await res.json()) as { results?: { bindings?: { p?: { value?: string }; v?: { value?: string } }[] } };
  return linksFrom(type, body.results?.bindings ?? []);
}

const asking = new Map<string, Promise<Record<string, string> | null>>();

function lookUp(type: "movie" | "tv", tmdbId: string, url: string): Promise<Record<string, string> | null> {
  const key = `${type}:${tmdbId}`;
  const running = asking.get(key);
  if (running) return running;
  const started = ask(type, tmdbId, url)
    .then((links) => {
      // Kept for everyone after; the viewer who asked doesn't wait for the write. Until it's there,
      // anyone else opening the title shares this answer instead of asking again.
      collection()
        .then((col) => col.updateOne({ _id: key }, { $set: { links, at: new Date() } }, { upsert: true }))
        .catch(() => {})
        .finally(() => asking.delete(key));
      return links;
    })
    // Not answering isn't "knows nothing": nothing is stored, and the next viewer asks again.
    .catch(() => {
      asking.delete(key);
      return null;
    });
  asking.set(key, started);
  return started;
}

/** The exact address of a title on each service that Wikidata knows it on, by TMDb provider id.
 * Empty when it knows none, isn't answering in time, or the title isn't on a service it could know. */
export async function serviceLinks(type: "movie" | "tv", tmdbId: string, providers: number[]): Promise<ServiceLinks> {
  const url = endpoint();
  if (!url || !/^\d{1,10}$/.test(tmdbId) || !providers.some((id) => LINKABLE_PROVIDERS.has(id))) return new Map();
  const key = `${type}:${tmdbId}`;
  const kept = await (await collection()).findOne({ _id: key });
  const fresh = kept && Date.now() - kept.at.getTime() < (Object.keys(kept.links).length ? FOUND_FOR_MS : EMPTY_FOR_MS);
  let links = kept?.links ?? {};
  if (!fresh) {
    const asked = lookUp(type, tmdbId, url);
    // A stale answer serves while the new one is fetched; a first look waits a moment for it.
    if (!kept) links = (await Promise.race([asked, new Promise<null>((r) => setTimeout(() => r(null), WAIT_MS))])) ?? {};
  }
  return new Map(Object.entries(links).map(([provider, address]) => [Number(provider), address]));
}
