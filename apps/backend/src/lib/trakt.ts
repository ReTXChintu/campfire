import { env } from "../config/env";
import { getDb } from "./mongodb";
import { setOpinion, viewerTitles } from "./opinions";
import type { WatchProgress } from "./progress";
import { seal, unseal } from "./secretBox";
import { parseTitleId } from "./tmdbRef";
import { listTracked, setPaused, setTracked } from "./tracking";
import { savedKeys, setSaved } from "./watchlist";

/**
 * Trakt sync. Trakt (trakt.tv) is where many people already keep what they've watched, on every
 * service, and it has an official API with a proper sign-in for apps like this one — the
 * legitimate version of "one place for everything I watch". A viewer links their Trakt account
 * with a code they enter on trakt.tv (Trakt's device sign-in: Campfire never sees their Trakt
 * password), and from then on, every six hours and on "Sync now":
 *
 *  - from Trakt: watched films are marked watched, watched series are tracked at their latest
 *    episode (lib/tracking.ts), ratings become likes (7 and up) and dislikes (4 and under), and
 *    the Trakt watchlist is added to My list;
 *  - to Trakt: films watched in Campfire and episodes finished in it are added to the viewer's
 *    Trakt history, each once.
 *
 * Nothing is ever removed on either side. It needs a Trakt API app (TRAKT_CLIENT_ID and
 * TRAKT_CLIENT_SECRET); without one the setting isn't offered. Tokens are sealed at rest.
 */
type LinkDoc = {
  _id: string; // userId
  /** A sign-in in progress: Trakt's device code and when it stops being good. */
  pending: { deviceCode: string; userCode: string; verificationUrl: string; expiresAt: Date; interval: number } | null;
  accessToken: string | null; // sealed
  refreshToken: string | null; // sealed
  tokenExpiresAt: Date | null;
  username: string | null;
  linkedAt: Date | null;
  lastSyncAt: Date | null;
  lastSync: TraktSync | null;
  lastError: string | null;
  /** What has been added to the viewer's Trakt history from here ("movie:603", "tv:1396:s1e2"). */
  pushed: string[];
};

export type TraktSync = {
  /** `inProgress`: films and episodes Trakt says were stopped partway (absent from a sync made
   * before this was read). */
  fromTrakt: { films: number; series: number; ratings: number; watchlist: number; inProgress?: number };
  toTrakt: { films: number; episodes: number };
};

export type TraktStatus = {
  available: boolean;
  linked: boolean;
  username: string | null;
  lastSyncAt: string | null;
  lastSync: TraktSync | null;
  lastError: string | null;
};

const SYNC_EVERY_MS = 6 * 60 * 60_000;
const MAX_PUSHED = 20_000;
const LIKE_FROM = 7;
const DISLIKE_TO = 4;

export const traktAvailable = () => !!env.trakt;

async function links() {
  return (await getDb()).collection<LinkDoc>("traktLinks");
}

class TraktError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function call<T>(path: string, options: { method?: string; body?: unknown; token?: string } = {}): Promise<T> {
  const trakt = env.trakt;
  if (!trakt) throw new TraktError("Trakt isn't set up on this server", 503);
  const res = await fetch(`${env.traktApiBase}${path}`, {
    method: options.method ?? (options.body ? "POST" : "GET"),
    headers: {
      "content-type": "application/json",
      "trakt-api-version": "2",
      "trakt-api-key": trakt.clientId,
      "user-agent": "Campfire (personal streaming app)",
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new TraktError(`Trakt answered ${res.status}`, res.status);
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

type TokenAnswer = { access_token: string; refresh_token: string; expires_in: number };

async function storeTokens(userId: string, tokens: TokenAnswer, extra: Partial<LinkDoc> = {}): Promise<void> {
  await (await links()).updateOne(
    { _id: userId },
    {
      $set: {
        accessToken: seal(tokens.access_token),
        refreshToken: seal(tokens.refresh_token),
        tokenExpiresAt: new Date(Date.now() + tokens.expires_in * 1000),
        pending: null,
        lastError: null,
        ...extra,
      },
      $setOnInsert: { pushed: [], lastSyncAt: null, lastSync: null },
    },
    { upsert: true },
  );
}

/** Starts linking: the code to enter on Trakt's site. */
export async function startTraktLink(userId: string) {
  const trakt = env.trakt!;
  const code = await call<{ device_code: string; user_code: string; verification_url: string; expires_in: number; interval: number }>(
    "/oauth/device/code",
    { body: { client_id: trakt.clientId } },
  );
  const pending = {
    deviceCode: code.device_code,
    userCode: code.user_code,
    verificationUrl: code.verification_url,
    expiresAt: new Date(Date.now() + code.expires_in * 1000),
    interval: Math.max(1, code.interval || 5),
  };
  await (await links()).updateOne(
    { _id: userId },
    { $set: { pending }, $setOnInsert: { accessToken: null, refreshToken: null, tokenExpiresAt: null, username: null, linkedAt: null, lastSyncAt: null, lastSync: null, lastError: null, pushed: [] } },
    { upsert: true },
  );
  return { userCode: pending.userCode, verificationUrl: pending.verificationUrl, expiresInSeconds: code.expires_in, intervalSeconds: pending.interval };
}

/** Asks Trakt whether the viewer has entered the code yet. */
export async function pollTraktLink(userId: string): Promise<"linked" | "waiting" | "expired" | "denied"> {
  const trakt = env.trakt!;
  const col = await links();
  const doc = await col.findOne({ _id: userId });
  if (doc?.accessToken && !doc.pending) return "linked";
  if (!doc?.pending || doc.pending.expiresAt.getTime() < Date.now()) return "expired";
  try {
    const tokens = await call<TokenAnswer>("/oauth/device/token", {
      body: { code: doc.pending.deviceCode, client_id: trakt.clientId, client_secret: trakt.clientSecret },
    });
    const me = await call<{ user?: { username?: string } }>("/users/settings", { token: tokens.access_token }).catch(() => null);
    await storeTokens(userId, tokens, { username: me?.user?.username ?? null, linkedAt: new Date() });
    return "linked";
  } catch (error) {
    const status = error instanceof TraktError ? error.status : 0;
    // 400: not entered yet. 429: asked too soon. Both mean keep waiting.
    if (status === 400 || status === 429) return "waiting";
    await col.updateOne({ _id: userId }, { $set: { pending: null } });
    return status === 418 ? "denied" : "expired";
  }
}

export async function unlinkTrakt(userId: string): Promise<void> {
  await (await links()).deleteOne({ _id: userId });
}

export async function traktStatus(userId: string): Promise<TraktStatus> {
  if (!traktAvailable()) return { available: false, linked: false, username: null, lastSyncAt: null, lastSync: null, lastError: null };
  const doc = await (await links()).findOne({ _id: userId });
  return {
    available: true,
    linked: !!doc?.accessToken,
    username: doc?.username ?? null,
    lastSyncAt: doc?.lastSyncAt?.toISOString() ?? null,
    lastSync: doc?.lastSync ?? null,
    lastError: doc?.lastError ?? null,
  };
}

/** A token that works: the stored one, or a fresh one when it's about to run out. */
async function accessToken(doc: LinkDoc): Promise<string | null> {
  const trakt = env.trakt!;
  const current = doc.accessToken ? unseal(doc.accessToken) : null;
  const refresh = doc.refreshToken ? unseal(doc.refreshToken) : null;
  if (current && doc.tokenExpiresAt && doc.tokenExpiresAt.getTime() - Date.now() > 10 * 60_000) return current;
  if (!refresh) return null;
  const tokens = await call<TokenAnswer>("/oauth/token", {
    body: {
      refresh_token: refresh,
      client_id: trakt.clientId,
      client_secret: trakt.clientSecret,
      redirect_uri: "urn:ietf:wg:oauth:2.0:oob",
      grant_type: "refresh_token",
    },
  });
  await storeTokens(doc._id, tokens);
  return tokens.access_token;
}

type Ids = { ids?: { tmdb?: number | null } };
type WatchedShow = { show?: Ids; seasons?: { number: number; episodes?: { number: number }[] }[] };

const tmdbOf = (item: Ids | undefined) => (item?.ids?.tmdb ? String(item.ids.tmdb) : null);

/** What Trakt keeps when playback is paused or stopped partway: a scrobbler (the browser extension
 * that reports what plays on Netflix, Prime Video and the like) leaves the position there. */
type Playback = {
  progress?: number;
  paused_at?: string;
  type?: string;
  movie?: Ids;
  show?: Ids;
  episode?: { season?: number; number?: number };
};

/** Notes each of them on the viewer's tracked titles (lib/tracking.ts's `paused`); how many were news. */
async function applyPlayback(userId: string, items: Playback[]): Promise<number> {
  let noted = 0;
  for (const item of items) {
    const percent = Number(item.progress);
    const said = item.paused_at ? new Date(item.paused_at) : null;
    const at = said && !Number.isNaN(said.getTime()) ? said : new Date();
    if (!Number.isFinite(percent)) continue;
    if (item.type === "movie") {
      const id = tmdbOf(item.movie);
      if (id && (await setPaused(userId, "movie", id, { season: null, episode: null, percent, at }, "Trakt"))) noted++;
    } else if (item.type === "episode") {
      const id = tmdbOf(item.show);
      const season = item.episode?.season;
      const episode = item.episode?.number;
      if (!id || !Number.isInteger(season) || !Number.isInteger(episode) || season! < 1 || episode! < 1) continue;
      if (await setPaused(userId, "tv", id, { season: season!, episode: episode!, percent, at }, "Trakt")) noted++;
    }
  }
  return noted;
}

// (TRAKT_PLAYBACK_EVERY_MS is the smoke test's, so it needn't wait ten minutes.)
const PLAYBACK_EVERY_MS = Number(process.env.TRAKT_PLAYBACK_EVERY_MS ?? 10 * 60_000);
const playbackAsked = new Map<string, number>();

/** Between full syncs, just where a linked viewer has stopped partway: asked for when they look at
 * what they're watching elsewhere (routes/tracking.ts), at most every ten minutes each. Never throws. */
export async function refreshTraktPlayback(userId: string): Promise<void> {
  if (!traktAvailable() || Date.now() - (playbackAsked.get(userId) ?? 0) < PLAYBACK_EVERY_MS) return;
  playbackAsked.set(userId, Date.now());
  try {
    const doc = await (await links()).findOne({ _id: userId });
    const token = doc?.accessToken ? await accessToken(doc) : null;
    if (!token) return;
    await applyPlayback(userId, (await call<Playback[]>("/sync/playback", { token })) ?? []);
  } catch {
    // The full sync says so when Trakt is really gone; this is only the latest positions.
  }
}

async function pullFromTrakt(userId: string, token: string): Promise<TraktSync["fromTrakt"] & { watched: Set<string> }> {
  const [films, shows, filmRatings, showRatings, listFilms, listShows] = await Promise.all([
    call<{ movie?: Ids }[]>("/sync/watched/movies", { token }),
    call<WatchedShow[]>("/sync/watched/shows", { token }),
    call<{ rating: number; movie?: Ids }[]>("/sync/ratings/movies", { token }),
    call<{ rating: number; show?: Ids }[]>("/sync/ratings/shows", { token }),
    call<{ movie?: Ids }[]>("/sync/watchlist/movies", { token }),
    call<{ show?: Ids }[]>("/sync/watchlist/shows", { token }),
  ]);
  const { opinions } = await viewerTitles(userId);
  const tracked = new Map((await listTracked(userId)).map((t) => [`${t.tmdbType}:${t.tmdbId}`, t]));
  const saved = await savedKeys(userId);
  const made = { films: 0, series: 0, ratings: 0, watchlist: 0, inProgress: 0 };
  /** Everything Trakt already has as watched, so it isn't sent back. */
  const watched = new Set<string>();

  for (const entry of films ?? []) {
    const id = tmdbOf(entry.movie);
    if (!id) continue;
    watched.add(`movie:${id}`);
    if (opinions.get(`movie:${id}`)?.watched) continue;
    await setOpinion(userId, "movie", id, { watched: true });
    made.films++;
  }

  for (const entry of shows ?? []) {
    const id = tmdbOf(entry.show);
    if (!id) continue;
    let latest: { season: number; episode: number } | null = null;
    for (const season of entry.seasons ?? []) {
      if (season.number < 1) continue;
      for (const episode of season.episodes ?? []) {
        watched.add(`tv:${id}:s${season.number}e${episode.number}`);
        if (!latest || season.number > latest.season || (season.number === latest.season && episode.number > latest.episode)) {
          latest = { season: season.number, episode: episode.number };
        }
      }
    }
    if (!latest) continue;
    // Only ever forwards: a place kept by hand here that's further on stays.
    const mine = tracked.get(`tv:${id}`);
    const ahead = mine && mine.season !== null && (mine.season > latest.season || (mine.season === latest.season && (mine.episode ?? 0) >= latest.episode));
    if (ahead) continue;
    if (await setTracked(userId, "tv", id, { season: latest.season, episode: latest.episode, ...(mine ? {} : { service: "Trakt" }) })) made.series++;
  }

  for (const [type, list] of [["movie", filmRatings], ["tv", showRatings]] as const) {
    for (const entry of list ?? []) {
      const id = tmdbOf(type === "movie" ? (entry as { movie?: Ids }).movie : (entry as { show?: Ids }).show);
      const rating = entry.rating >= LIKE_FROM ? "like" : entry.rating <= DISLIKE_TO ? "dislike" : null;
      // A rating already given here is the viewer's latest word.
      if (!id || !rating || opinions.get(`${type}:${id}`)?.rating) continue;
      await setOpinion(userId, type, id, { rating });
      made.ratings++;
    }
  }

  for (const [type, list] of [["movie", listFilms], ["tv", listShows]] as const) {
    for (const entry of list ?? []) {
      const id = tmdbOf(type === "movie" ? (entry as { movie?: Ids }).movie : (entry as { show?: Ids }).show);
      if (!id || saved.has(`${type}:${id}`)) continue;
      if (await setSaved(userId, type, id, true)) made.watchlist++;
    }
  }
  // After the series above, so a place Trakt has already passed isn't offered to carry on from.
  made.inProgress = await applyPlayback(userId, (await call<Playback[]>("/sync/playback", { token }).catch(() => null)) ?? []);
  playbackAsked.set(userId, Date.now());
  return { ...made, watched };
}

/** Films watched here and episodes finished here that Trakt doesn't have and hasn't been sent. */
async function pushToTrakt(userId: string, token: string, onTrakt: Set<string>, pushed: Set<string>): Promise<TraktSync["toTrakt"] & { sent: string[] }> {
  const db = await getDb();
  const { opinions } = await viewerTitles(userId);
  const films: { ids: { tmdb: number }; watched_at: string }[] = [];
  const sent: string[] = [];
  for (const [key, opinion] of opinions) {
    if (opinion.type !== "movie" || !opinion.watched || onTrakt.has(key) || pushed.has(key)) continue;
    films.push({ ids: { tmdb: Number(opinion.id) }, watched_at: opinion.at.toISOString() });
    sent.push(key);
  }

  const progress = await db
    .collection<WatchProgress>("watchProgress")
    .find({ userId, completed: true }, { projection: { fileId: 1, updatedAt: 1 } })
    .sort({ updatedAt: -1 })
    .limit(5000)
    .toArray();
  const libraryIds = progress.map((p) => p.fileId).filter((id) => !id.startsWith("tmdb:"));
  const episodeDocs = await db
    .collection<{ _id: string; episodeArtwork?: { seriesTmdbId?: string; season?: number; episode?: number } | null }>("catalogVideos")
    .find({ _id: { $in: libraryIds }, "episodeArtwork.seriesTmdbId": { $exists: true } }, { projection: { episodeArtwork: 1 } })
    .toArray();
  const episodeOf = new Map(episodeDocs.map((d) => [d._id, d.episodeArtwork]));
  const shows = new Map<string, Map<number, { number: number; watched_at: string }[]>>();
  let episodes = 0;
  for (const row of progress) {
    const ref = parseTitleId(row.fileId);
    const lib = episodeOf.get(row.fileId);
    const spot = ref?.type === "tv" && ref.season != null && ref.episode != null
      ? { series: ref.id, season: ref.season, episode: ref.episode }
      : lib?.seriesTmdbId && lib.season != null && lib.episode != null
        ? { series: lib.seriesTmdbId, season: lib.season, episode: lib.episode }
        : null;
    if (!spot || spot.season < 1) continue;
    const key = `tv:${spot.series}:s${spot.season}e${spot.episode}`;
    if (onTrakt.has(key) || pushed.has(key) || sent.includes(key)) continue;
    if (!shows.has(spot.series)) shows.set(spot.series, new Map());
    const seasons = shows.get(spot.series)!;
    if (!seasons.has(spot.season)) seasons.set(spot.season, []);
    seasons.get(spot.season)!.push({ number: spot.episode, watched_at: row.updatedAt.toISOString() });
    sent.push(key);
    episodes++;
  }

  if (films.length === 0 && episodes === 0) return { films: 0, episodes: 0, sent: [] };
  await call("/sync/history", {
    token,
    body: {
      movies: films,
      shows: [...shows].map(([series, seasons]) => ({
        ids: { tmdb: Number(series) },
        seasons: [...seasons].map(([number, list]) => ({ number, episodes: list })),
      })),
    },
  });
  return { films: films.length, episodes, sent };
}

const running = new Set<string>();

/** One sync of a linked account, both ways. Null when it isn't linked (or one is under way). */
export async function syncTrakt(userId: string): Promise<TraktSync | null> {
  if (!traktAvailable() || running.has(userId)) return null;
  const col = await links();
  const doc = await col.findOne({ _id: userId });
  if (!doc?.accessToken) return null;
  running.add(userId);
  try {
    const token = await accessToken(doc);
    if (!token) throw new TraktError("Trakt sign-in ran out; link it again", 401);
    const { watched, ...fromTrakt } = await pullFromTrakt(userId, token);
    const { sent, ...toTrakt } = await pushToTrakt(userId, token, watched, new Set(doc.pushed ?? []));
    const result: TraktSync = { fromTrakt, toTrakt };
    await col.updateOne(
      { _id: userId },
      {
        $set: { lastSyncAt: new Date(), lastSync: result, lastError: null },
        $push: { pushed: { $each: sent, $slice: -MAX_PUSHED } },
      },
    );
    return result;
  } catch (error) {
    const gone = error instanceof TraktError && (error.status === 401 || error.status === 403);
    await col.updateOne(
      { _id: userId },
      {
        $set: {
          lastError: gone ? "Trakt no longer accepts this link. Link your account again." : "Trakt didn't answer. It will be tried again.",
          // A link Trakt has revoked is over: the viewer links again.
          ...(gone ? { accessToken: null, refreshToken: null, tokenExpiresAt: null } : {}),
        },
      },
    );
    throw error;
  } finally {
    running.delete(userId);
  }
}

/** Keeps every linked account in step, one at a time. */
export function startTraktSync(): void {
  if (!traktAvailable()) return;
  const run = async () => {
    const due = await (await links())
      .find({ accessToken: { $ne: null }, $or: [{ lastSyncAt: null }, { lastSyncAt: { $lt: new Date(Date.now() - SYNC_EVERY_MS) } }] }, { projection: { _id: 1 } })
      .limit(200)
      .toArray();
    for (const { _id } of due) await syncTrakt(_id).catch((error) => console.error(`Trakt sync for ${_id} failed:`, error instanceof Error ? error.message : error));
  };
  setInterval(() => void run().catch((error) => console.error("Trakt sync failed:", error)), 30 * 60_000).unref();
}
