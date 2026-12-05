import { getDb } from "./mongodb";

/**
 * Music: what's popular in India and anything searched for, from Apple's iTunes Search API and
 * Apple Music's chart feeds (artwork, 30-second previews, a link to listen in full on Apple Music),
 * plus full tracks from independent artists on Audius, whose API lets any app stream them.
 *
 * Deezer would be the obvious source, but from India (where this server is) its API sends no
 * tracks or albums at all. Apple asks for no key but allows about 20 calls a minute, so every call
 * here is cached and paced (`appleGet`), and Music's home is made in the background every few hours,
 * kept in Mongo and shared by everyone, the way Home's feed is (lib/feed.ts).
 */

const COUNTRY = "in";
const APPLE_TIMEOUT_MS = 10_000;
/** Apple's documented limit is "about 20 calls per minute"; the home build leaves room for viewers. */
const APPLE_PER_MINUTE = 18;
const APPLE_PER_MINUTE_BACKGROUND = 11;
const HOME_TTL_MS = 6 * 60 * 60_000;
const LOOKUP_TTL_MS = 24 * 60 * 60_000;
const SEARCH_TTL_MS = 60 * 60_000;
const FAILED_TTL_MS = 60_000;
const ROW_SIZE = 30;
const AUDIUS = "https://api.audius.co/v1";
/** Audius asks every app to name itself; this names the app, nothing about its viewers. */
const AUDIUS_APP = "campfire";

/** A song: a 30-second preview from Apple, or a whole track from Audius (`full`). */
export type MusicTrack = {
  id: string;
  source: "apple" | "audius";
  title: string;
  artist: string;
  artistId: string | null;
  album: string | null;
  albumId: string | null;
  artworkUrl: string | null;
  /** What plays: Apple's preview, or Audius' stream. Null when there's nothing to play. */
  streamUrl: string | null;
  full: boolean;
  durationMs: number | null;
  year: number | null;
  genre: string | null;
  explicit: boolean;
  /** Where it's listened to in full: Apple Music, or the track's Audius page. */
  url: string | null;
};

export type MusicAlbum = {
  id: string;
  title: string;
  artist: string;
  artistId: string | null;
  artworkUrl: string | null;
  year: number | null;
  trackCount: number | null;
  genre: string | null;
  url: string | null;
};

export type MusicArtist = { id: string; name: string; genre: string | null; artworkUrl: string | null; url: string | null };

export type MusicSection =
  | { id: string; title: string; kind: "tracks"; look: "rank" | "cards"; tracks: MusicTrack[] }
  | { id: string; title: string; kind: "albums"; albums: MusicAlbum[] };

// ---- Apple, paced and cached ---------------------------------------------------------------------

const calls: number[] = [];
const cache = new Map<string, { at: number; ttl: number; value: Promise<unknown> }>();
const MAX_CACHE = 1500;

/** Waits until a call fits in the last minute's budget (less of it for background work). */
async function appleSlot(background: boolean): Promise<void> {
  const limit = background ? APPLE_PER_MINUTE_BACKGROUND : APPLE_PER_MINUTE;
  for (;;) {
    const now = Date.now();
    while (calls.length && now - calls[0] > 60_000) calls.shift();
    if (calls.length < limit) {
      calls.push(now);
      return;
    }
    await new Promise((r) => setTimeout(r, 60_000 - (now - calls[0]) + 50));
  }
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(APPLE_TIMEOUT_MS), headers: { accept: "application/json" } });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** One GET to Apple, answered from the cache while it's fresh. A failure is kept a minute. */
function appleGet<T>(url: string, ttl: number, background = false): Promise<T | null> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.value as Promise<T | null>;
  const value = appleSlot(background).then(() => fetchJson<T>(url));
  const entry = { at: Date.now(), ttl, value: value as Promise<unknown> };
  cache.delete(url);
  cache.set(url, entry);
  value.then((v) => {
    if (v === null && cache.get(url) === entry) entry.ttl = FAILED_TTL_MS;
  });
  while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value!);
  return value;
}

/** Audius has no tight limit (10 a second); only cached. */
function audiusGet<T>(path: string, params: Record<string, string>, ttl: number): Promise<T | null> {
  const url = `${AUDIUS}${path}?${new URLSearchParams({ ...params, app_name: AUDIUS_APP })}`;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.value as Promise<T | null>;
  const value = fetchJson<T>(url);
  const entry = { at: Date.now(), ttl, value: value as Promise<unknown> };
  cache.set(url, entry);
  value.then((v) => {
    if (v === null && cache.get(url) === entry) entry.ttl = FAILED_TTL_MS;
  });
  return value;
}

// ---- Apple's shapes --------------------------------------------------------------------------------

type AppleItem = {
  wrapperType?: string;
  kind?: string;
  collectionType?: string;
  trackId?: number;
  collectionId?: number;
  artistId?: number;
  trackName?: string;
  collectionName?: string;
  artistName?: string;
  artworkUrl100?: string;
  previewUrl?: string;
  trackTimeMillis?: number;
  releaseDate?: string;
  primaryGenreName?: string;
  trackExplicitness?: string;
  collectionExplicitness?: string;
  trackViewUrl?: string;
  collectionViewUrl?: string;
  artistLinkUrl?: string;
  artistViewUrl?: string;
  trackCount?: number;
  trackNumber?: number;
  discNumber?: number;
};
type AppleList = { results?: AppleItem[] };

/** Apple's artwork comes 100 pixels wide; the same address gives any size. */
const artwork = (url: string | undefined, size = 600) => url?.replace(/\/\d+x\d+bb\./, `/${size}x${size}bb.`) ?? null;
const yearOf = (date: string | undefined) => (date ? Number(date.slice(0, 4)) || null : null);
const str = (n: number | undefined) => (n === undefined ? null : String(n));

function appleTrack(i: AppleItem): MusicTrack | null {
  if (i.kind !== "song" || !i.trackId || !i.trackName) return null;
  return {
    id: String(i.trackId),
    source: "apple",
    title: i.trackName,
    artist: i.artistName ?? "",
    artistId: str(i.artistId),
    album: i.collectionName ?? null,
    albumId: str(i.collectionId),
    artworkUrl: artwork(i.artworkUrl100),
    streamUrl: i.previewUrl ?? null,
    full: false,
    durationMs: i.trackTimeMillis ?? null,
    year: yearOf(i.releaseDate),
    genre: i.primaryGenreName ?? null,
    explicit: i.trackExplicitness === "explicit",
    url: i.trackViewUrl ?? null,
  };
}

function appleAlbum(i: AppleItem): MusicAlbum | null {
  if (i.wrapperType !== "collection" || !i.collectionId || !i.collectionName) return null;
  return {
    id: String(i.collectionId),
    title: i.collectionName,
    artist: i.artistName ?? "",
    artistId: str(i.artistId),
    artworkUrl: artwork(i.artworkUrl100),
    year: yearOf(i.releaseDate),
    trackCount: i.trackCount ?? null,
    genre: i.primaryGenreName ?? null,
    url: i.collectionViewUrl ?? null,
  };
}

const lookupUrl = (params: Record<string, string>) =>
  `https://itunes.apple.com/lookup?${new URLSearchParams({ country: COUNTRY, ...params })}`;

/** Several of Apple's songs or albums by id, in that order, in one call. */
async function lookupMany(ids: string[], ttl: number, background: boolean): Promise<AppleItem[]> {
  if (ids.length === 0) return [];
  const found = await appleGet<AppleList>(lookupUrl({ id: ids.join(",") }), ttl, background);
  const byId = new Map((found?.results ?? []).map((r) => [String(r.trackId ?? r.collectionId), r]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

// ---- Charts ----------------------------------------------------------------------------------------

/** Apple Music's most played songs or albums in India (its current chart feed). */
async function chartIds(type: "songs" | "albums", size: number): Promise<string[]> {
  const feed = await appleGet<{ feed?: { results?: { id?: string }[] } }>(
    `https://rss.marketingtools.apple.com/api/v2/${COUNTRY}/music/most-played/${size}/${type}.json`,
    HOME_TTL_MS,
    true,
  );
  return (feed?.feed?.results ?? []).flatMap((r) => (r.id ? [r.id] : []));
}

/** A genre's top songs in India (the older iTunes chart feed, the one that takes a genre). */
async function genreIds(genre: number, size: number): Promise<string[]> {
  type Entry = { id?: { attributes?: { "im:id"?: string } } };
  const feed = await appleGet<{ feed?: { entry?: Entry | Entry[] } }>(
    `https://itunes.apple.com/${COUNTRY}/rss/topsongs/limit=${size}/genre=${genre}/json`,
    HOME_TTL_MS,
    true,
  );
  const entries = feed?.feed?.entry;
  return (Array.isArray(entries) ? entries : entries ? [entries] : []).flatMap((e) => {
    const id = e.id?.attributes?.["im:id"];
    return id ? [id] : [];
  });
}

// ---- Audius ----------------------------------------------------------------------------------------

type AudiusTrack = {
  id?: string;
  title?: string;
  duration?: number;
  genre?: string;
  permalink?: string;
  release_date?: string;
  artwork?: Record<string, string> | null;
  user?: { name?: string; handle?: string };
  is_streamable?: boolean;
};

function audiusTrack(t: AudiusTrack): MusicTrack | null {
  if (!t.id || !t.title || t.is_streamable === false) return null;
  return {
    id: `audius:${t.id}`,
    source: "audius",
    title: t.title,
    artist: t.user?.name ?? t.user?.handle ?? "",
    artistId: null,
    album: null,
    albumId: null,
    artworkUrl: t.artwork?.["480x480"] ?? t.artwork?.["1000x1000"] ?? null,
    streamUrl: `${AUDIUS}/tracks/${encodeURIComponent(t.id)}/stream?app_name=${AUDIUS_APP}`,
    full: true,
    durationMs: t.duration ? t.duration * 1000 : null,
    year: yearOf(t.release_date),
    genre: t.genre ?? null,
    explicit: false,
    url: t.permalink ? `https://audius.co${t.permalink}` : null,
  };
}

async function audiusTracks(path: string, params: Record<string, string>, ttl: number): Promise<MusicTrack[]> {
  const found = await audiusGet<{ data?: AudiusTrack[] }>(path, params, ttl);
  return (found?.data ?? []).flatMap((t) => audiusTrack(t) ?? []);
}

// ---- Music's home ----------------------------------------------------------------------------------

type HomeSpec =
  | { id: string; title: string; chart: "songs" | "albums" }
  | { id: string; title: string; genre: number }
  | { id: string; title: string; audius: "trending" | "underground" };

/** Music's home, in order. Ids are stable: clients may link to them. */
export const MUSIC_HOME: HomeSpec[] = [
  { id: "top-songs", title: "Top songs in India", chart: "songs" },
  { id: "top-albums", title: "Top albums in India", chart: "albums" },
  { id: "bollywood", title: "Bollywood", genre: 1263 },
  { id: "punjabi", title: "Punjabi", genre: 100045 },
  { id: "indie-full", title: "Full tracks from independent artists", audius: "trending" },
  { id: "tamil", title: "Tamil", genre: 1264 },
  { id: "telugu", title: "Telugu", genre: 1265 },
  { id: "indian-pop", title: "Indian pop", genre: 1185 },
  { id: "pop", title: "Pop", genre: 14 },
  { id: "hip-hop", title: "Hip-hop and rap", genre: 18 },
  { id: "malayalam", title: "Malayalam", genre: 100035 },
  { id: "devotional", title: "Devotional", genre: 1267 },
  { id: "sufi", title: "Sufi and ghazals", genre: 1268 },
  { id: "k-pop", title: "K-pop", genre: 51 },
  { id: "electronic", title: "Electronic", genre: 7 },
  { id: "underground", title: "Rising on Audius, in full", audius: "underground" },
  { id: "kannada", title: "Kannada", genre: 100036 },
  { id: "bengali", title: "Bengali", genre: 100046 },
  { id: "rock", title: "Rock", genre: 21 },
  { id: "indian-classical", title: "Indian classical", genre: 1269 },
];

async function buildSection(spec: HomeSpec): Promise<MusicSection | null> {
  if ("chart" in spec && spec.chart === "albums") {
    const albums = (await lookupMany(await chartIds("albums", 25), HOME_TTL_MS, true)).flatMap((i) => appleAlbum(i) ?? []);
    return albums.length ? { id: spec.id, title: spec.title, kind: "albums", albums } : null;
  }
  if ("audius" in spec) {
    const tracks = await audiusTracks(
      spec.audius === "trending" ? "/tracks/trending" : "/tracks/trending/underground",
      { limit: String(ROW_SIZE) },
      HOME_TTL_MS,
    );
    return tracks.length ? { id: spec.id, title: spec.title, kind: "tracks", look: "cards", tracks } : null;
  }
  const ids = "chart" in spec ? await chartIds("songs", 50) : await genreIds(spec.genre, ROW_SIZE);
  const tracks = (await lookupMany(ids, HOME_TTL_MS, true)).flatMap((i) => appleTrack(i) ?? []);
  if (tracks.length === 0) return null;
  return { id: spec.id, title: spec.title, kind: "tracks", look: "chart" in spec ? "rank" : "cards", tracks };
}

type HomeDoc = { _id: string; sections: MusicSection[]; at: Date };

async function homes() {
  return (await getDb()).collection<HomeDoc>("musicHome");
}

let current: { sections: MusicSection[]; at: number } | null = null;
let building: Promise<void> | null = null;

/** Makes Music's home again, a section at a time (a section that fails keeps its last copy), and
 * keeps it. Viewers see each section as it lands. */
function rebuild(): Promise<void> {
  if (building) return building;
  building = (async () => {
    const before = new Map((current?.sections ?? []).map((s) => [s.id, s]));
    const made: MusicSection[] = [];
    for (const spec of MUSIC_HOME) {
      const section = (await buildSection(spec).catch(() => null)) ?? before.get(spec.id) ?? null;
      if (section) made.push(section);
      // Shown as it fills, the old copy's remaining sections after the new ones.
      current = {
        sections: [...made, ...[...before.values()].filter((s) => !made.some((m) => m.id === s.id))],
        at: current?.at ?? 0,
      };
    }
    if (made.length > 0) {
      current = { sections: made, at: Date.now() };
      await (await homes()).updateOne({ _id: COUNTRY }, { $set: { sections: made, at: new Date() } }, { upsert: true });
    }
  })()
    .catch((error) => console.error("Music home build failed:", error))
    .finally(() => {
      building = null;
    });
  return building;
}

/** Music's home as it stands, and whether a fresher one is on its way. */
export async function musicHome(): Promise<{ sections: MusicSection[]; building: boolean }> {
  if (!current) {
    const stored = await (await homes()).findOne({ _id: COUNTRY });
    if (stored) current = { sections: stored.sections, at: stored.at.getTime() };
  }
  if (!current || Date.now() - current.at > HOME_TTL_MS) void rebuild();
  return { sections: current?.sections ?? [], building: building !== null };
}

/** Starts the first build at startup, then keeps Music's home fresh. */
export function startMusicRefresh(): void {
  void musicHome();
  setInterval(() => void musicHome(), 30 * 60_000).unref();
}

// ---- Search, albums, artists -------------------------------------------------------------------------

const searchUrl = (term: string, entity: string, limit: number) =>
  `https://itunes.apple.com/search?${new URLSearchParams({ term, country: COUNTRY, media: "music", entity, limit: String(limit) })}`;

export async function musicSearch(query: string) {
  const term = query.trim().slice(0, 100);
  const [songs, albums, full] = await Promise.all([
    appleGet<AppleList>(searchUrl(term, "song", 25), SEARCH_TTL_MS),
    appleGet<AppleList>(searchUrl(term, "album", 12), SEARCH_TTL_MS),
    audiusTracks("/tracks/search", { query: term, limit: "10" }, SEARCH_TTL_MS),
  ]);
  const tracks = (songs?.results ?? []).flatMap((i) => appleTrack(i) ?? []);
  // Apple's artist search has no pictures; the artists of the songs found, with a cover of theirs.
  const artists = new Map<string, MusicArtist>();
  for (const t of tracks) {
    if (!t.artistId || artists.has(t.artistId) || t.artist.includes(",") || t.artist.includes("&")) continue;
    artists.set(t.artistId, { id: t.artistId, name: t.artist, genre: t.genre, artworkUrl: t.artworkUrl, url: null });
  }
  return {
    tracks,
    albums: (albums?.results ?? []).flatMap((i) => appleAlbum(i) ?? []),
    artists: [...artists.values()].slice(0, 8),
    full,
    failed: songs === null && albums === null,
  };
}

/** An album and its songs; null when Apple doesn't know it (or isn't answering). */
export async function musicAlbum(id: string) {
  const found = await appleGet<AppleList>(lookupUrl({ id, entity: "song", limit: "200" }), LOOKUP_TTL_MS);
  const results = found?.results ?? [];
  const album = results.map(appleAlbum).find(Boolean) ?? null;
  if (!album) return null;
  const tracks = results
    .filter((r) => r.kind === "song")
    .sort((a, b) => (a.discNumber ?? 1) - (b.discNumber ?? 1) || (a.trackNumber ?? 0) - (b.trackNumber ?? 0))
    .flatMap((i) => appleTrack(i) ?? []);
  return { album, tracks };
}

/** An artist, their songs and albums; null when Apple doesn't know them. */
export async function musicArtist(id: string) {
  const [songs, albums] = await Promise.all([
    appleGet<AppleList>(lookupUrl({ id, entity: "song", limit: "30" }), LOOKUP_TTL_MS),
    appleGet<AppleList>(lookupUrl({ id, entity: "album", limit: "40" }), LOOKUP_TTL_MS),
  ]);
  const info = [...(songs?.results ?? []), ...(albums?.results ?? [])].find((r) => r.wrapperType === "artist");
  if (!info) return null;
  const tracks = (songs?.results ?? []).flatMap((i) => appleTrack(i) ?? []);
  const albumList = (albums?.results ?? [])
    .flatMap((i) => appleAlbum(i) ?? [])
    .sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
  return {
    artist: {
      id,
      name: info.artistName ?? "",
      genre: info.primaryGenreName ?? null,
      artworkUrl: albumList[0]?.artworkUrl ?? tracks[0]?.artworkUrl ?? null,
      url: info.artistLinkUrl ?? null,
    } satisfies MusicArtist,
    tracks,
    albums: albumList,
  };
}
