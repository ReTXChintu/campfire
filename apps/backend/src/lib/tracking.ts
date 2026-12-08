import { getDb } from "./mongodb";
import { titleCard, type ExploreItem, type TmdbType } from "./explore";
import { seasonsOf } from "./titlePlay";
import { libraryMatches } from "./tmdbSearch";

/**
 * Watching elsewhere: what a viewer is watching on a service Campfire can't see into (Netflix,
 * Prime Video, JioHotstar…), kept by hand. None of those services lets another app read a
 * viewer's history, so the viewer says where they're watching a title and, for a series, taps
 * "+1 episode" as they go; Campfire works out what's next from TMDb's season lengths. A Netflix
 * history file can fill it in to start with (lib/netflixImport.ts).
 *
 * Kept by TMDb id, one entry per title. A film is just "watching it there" (finishing it is the
 * Watched button, lib/opinions.ts); a series also has the last episode watched.
 */
type Card = Omit<ExploreItem, "inLibrary">;

type TrackedDoc = {
  _id: string; // `${userId}|${type}:${id}`
  userId: string;
  type: TmdbType;
  id: string;
  /** Where they're watching it, in their words ("Netflix"); null when they didn't say. */
  service: string | null;
  /** The last episode watched. Season alone: somewhere in that season. Both null: not started. */
  season: number | null;
  episode: number | null;
  updatedAt: Date;
  card: Card | null;
  /** Partway through something on the service, as last heard (from Trakt, where a scrobbler leaves
   * it when playback is paused): the episode — nulls for a film — how far through it, and when.
   * Not shown once the place kept above has passed it. */
  paused?: Paused | null;
};

type Paused = { season: number | null; episode: number | null; percent: number; at: Date };

export type Spot = { season: number; episode: number };
export type TrackedTitle = ExploreItem & {
  service: string | null;
  season: number | null;
  episode: number | null;
  /** The next episode to watch; null for a film, when the episode isn't known, or when caught up. */
  next: Spot | null;
  /** A series with nothing after the last episode watched (for now, if it's still airing). */
  caughtUp: boolean;
  /** Where they stopped partway, when that's known: the episode (nulls for a film) and how far
   * through it, in percent. */
  paused: { season: number | null; episode: number | null; percent: number; at: string } | null;
  updatedAt: string;
};

export type TrackChange = { service?: string | null; season?: number | null; episode?: number | null };

const MAX_TRACKED = 300;

async function collection() {
  return (await getDb()).collection<TrackedDoc>("trackedTitles");
}

export async function ensureIndexes(): Promise<void> {
  await (await collection()).createIndex({ userId: 1, updatedAt: -1 });
}

const docId = (userId: string, type: TmdbType, id: string) => `${userId}|${type}:${id}`;

/** A change from a request body, or a message saying what's wrong with it. */
export function parseTrackChange(raw: unknown): TrackChange | string {
  const { service, season, episode } = (raw ?? {}) as Record<string, unknown>;
  const change: TrackChange = {};
  if (service !== undefined) {
    if (service !== null && (typeof service !== "string" || !service.trim() || service.trim().length > 40)) return "service is a short name, or null";
    change.service = service === null ? null : service.trim();
  }
  const whole = (n: unknown, max: number) => n === null || (Number.isInteger(n) && (n as number) >= 1 && (n as number) <= max);
  if (season !== undefined) {
    if (!whole(season, 200)) return "season is a whole number, or null";
    change.season = season as number | null;
  }
  if (episode !== undefined) {
    if (!whole(episode, 5000)) return "episode is a whole number, or null";
    change.episode = episode as number | null;
  }
  if (change.episode != null && change.season === undefined) return "Send the season with the episode";
  if (change.season === null && change.episode != null) return "An episode needs its season";
  return change;
}

/** The episode after `last` in a series: null when there's none yet, or TMDb doesn't know it. */
async function after(seriesId: string, last: { season: number | null; episode: number | null }): Promise<{ next: Spot | null; caughtUp: boolean }> {
  const seasons = (await seasonsOf(seriesId)).filter((s) => s.number > 0);
  if (seasons.length === 0) return { next: null, caughtUp: false };
  if (last.season === null) return { next: { season: seasons[0].number, episode: 1 }, caughtUp: false };
  if (last.episode === null) return { next: null, caughtUp: false };
  const at = seasons.find((s) => s.number === last.season);
  if (at && last.episode < at.count) return { next: { season: at.number, episode: last.episode + 1 }, caughtUp: false };
  const later = seasons.find((s) => s.number > last.season!);
  return later ? { next: { season: later.number, episode: 1 }, caughtUp: false } : { next: null, caughtUp: true };
}

/** Whether the place kept for a series is at or beyond an episode they were partway through. */
const isPast = (spot: { season: number | null; episode: number | null }, paused: Paused) =>
  spot.season !== null &&
  paused.season !== null &&
  paused.episode !== null &&
  (spot.season > paused.season || (spot.season === paused.season && (spot.episode ?? 0) >= paused.episode));

/** Something as good as finished isn't somewhere to carry on from. */
const FINISHED_PERCENT = 95;

/** Notes where a viewer stopped partway through a film or an episode, starting to track the title
 * if it wasn't (as watched on `service`). False when nothing changed: it's no newer than what's
 * kept, the place kept here is already past it, or the list is full. */
export async function setPaused(
  userId: string,
  type: TmdbType,
  id: string,
  paused: Paused,
  service: string,
): Promise<boolean> {
  if (!(paused.percent >= 1 && paused.percent < FINISHED_PERCENT)) return false;
  if (type === "tv" && (paused.season === null || paused.episode === null)) return false;
  const col = await collection();
  const _id = docId(userId, type, id);
  const existing = await col.findOne({ _id });
  if (!existing && (await col.countDocuments({ userId })) >= MAX_TRACKED) return false;
  if (existing?.paused && existing.paused.at.getTime() >= paused.at.getTime()) return false;
  if (existing && type === "tv" && isPast(existing, paused)) return false;
  const card = existing?.card ?? (await titleCard(type, id).catch(() => null));
  await col.updateOne(
    { _id },
    { $set: { paused, card, updatedAt: new Date() }, $setOnInsert: { userId, type, id, service, season: null, episode: null } },
    { upsert: true },
  );
  return true;
}

/** Starts tracking a title or changes where it's up to. False when the list is full. */
export async function setTracked(userId: string, type: TmdbType, id: string, change: TrackChange): Promise<boolean> {
  const col = await collection();
  const _id = docId(userId, type, id);
  const existing = await col.findOne({ _id });
  if (!existing && (await col.countDocuments({ userId })) >= MAX_TRACKED) return false;
  const card = existing?.card ?? (await titleCard(type, id).catch(() => null));
  const set: Partial<TrackedDoc> = { updatedAt: new Date(), card };
  if (change.service !== undefined) set.service = change.service;
  // A film has no episodes to be up to.
  if (type === "tv") {
    if (change.season !== undefined) set.season = change.season;
    if (change.episode !== undefined) set.episode = change.episode;
    if (change.season === null) set.episode = null;
  }
  const defaults: Partial<TrackedDoc> = { userId, type, id };
  if (set.service === undefined) defaults.service = null;
  if (set.season === undefined) defaults.season = null;
  if (set.episode === undefined) defaults.episode = null;
  await col.updateOne({ _id }, { $set: set, $setOnInsert: defaults }, { upsert: true });
  return true;
}

/** One more episode watched. Null when the title isn't tracked, isn't a series, or has no next. */
export async function watchedNext(userId: string, id: string): Promise<Spot | null> {
  const col = await collection();
  const doc = await col.findOne({ _id: docId(userId, "tv", id) });
  if (!doc) return null;
  const { next } = await after(id, doc);
  if (!next) return null;
  await col.updateOne({ _id: doc._id }, { $set: { season: next.season, episode: next.episode, updatedAt: new Date() } });
  return next;
}

export async function stopTracking(userId: string, type: TmdbType, id: string): Promise<void> {
  await (await collection()).deleteOne({ _id: docId(userId, type, id) });
}

/** Everything the viewer is watching elsewhere, the latest touched first. */
export async function listTracked(userId: string): Promise<TrackedTitle[]> {
  const col = await collection();
  const docs = await col.find({ userId }).sort({ updatedAt: -1 }).limit(MAX_TRACKED).toArray();
  await Promise.all(
    docs
      .filter((d) => !d.card)
      .slice(0, 6)
      .map(async (d) => {
        d.card = await titleCard(d.type, d.id).catch(() => null);
        if (d.card) await col.updateOne({ _id: d._id }, { $set: { card: d.card } });
      }),
  );
  const shown = docs.filter((d) => d.card);
  const library = await libraryMatches(shown.map((d) => ({ tmdbType: d.type, tmdbId: d.id })));
  return Promise.all(
    shown.map(async (d) => {
      const { next, caughtUp } = d.type === "tv" ? await after(d.id, d) : { next: null, caughtUp: false };
      return {
        ...d.card!,
        inLibrary: library.get(`${d.type}:${d.id}`) ?? null,
        service: d.service,
        season: d.season,
        episode: d.episode,
        next,
        caughtUp,
        paused:
          d.paused && !(d.type === "tv" && isPast(d, d.paused))
            ? { season: d.paused.season, episode: d.paused.episode, percent: Math.round(d.paused.percent), at: d.paused.at.toISOString() }
            : null,
        updatedAt: d.updatedAt.toISOString(),
      };
    }),
  );
}

/** Who's tracking which series (TMDb id → user ids): they follow it, for new-episode news. */
export async function trackedSeriesFollowers(): Promise<{ id: string; userId: string }[]> {
  return (await collection()).find({ type: "tv" }, { projection: { id: 1, userId: 1 } }).toArray();
}
