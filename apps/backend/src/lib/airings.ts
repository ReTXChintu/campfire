import { getDb } from "./mongodb";
import { seriesAiring, titleCard } from "./explore";
import { notify } from "./notifications";
import { parseTitleId } from "./tmdbRef";
import { libraryMatches } from "./tmdbSearch";
import type { WatchProgress } from "./progress";
import { trackedSeriesFollowers } from "./tracking";

/**
 * The background check behind two kinds of notification (lib/notifications.ts):
 *
 *  - a new episode of a series someone follows. Following isn't a button: a viewer follows a
 *    series by having it on their list, liking it, tracking it on another service, or having
 *    played some of it in the last three months (and not disliking it). TMDb says what a series' latest aired episode is; when that
 *    moves on, its followers are told. The first time a series is looked at only records where
 *    it's up to, so nobody is told about an episode from before they followed it.
 *  - a title on someone's list arriving in the library.
 *
 * It runs a few minutes after startup and every three hours, on TMDb answers Explore already
 * caches, for at most MAX_SERIES series a run.
 */
const EVERY_MS = 3 * 60 * 60_000;
const FIRST_AFTER_MS = 4 * 60_000;
const PLAYED_WITHIN_MS = 90 * 24 * 60 * 60_000;
/** An episode that "newly" shows up on TMDb but aired long ago is a correction, not news. */
const NEWS_WITHIN_MS = 10 * 24 * 60 * 60_000;
const MAX_SERIES = 400;

type AiringDoc = { _id: string; season: number; episode: number; airDate: string | null; checkedAt: Date };
type SavedRow = { _id: string; userId: string; type: "movie" | "tv"; id: string; arrivalChecked?: boolean };

/** Who follows which series (TMDb id → user ids). */
async function followers(): Promise<Map<string, Set<string>>> {
  const db = await getDb();
  const out = new Map<string, Set<string>>();
  const follow = (seriesId: string, userId: string) => {
    if (!out.has(seriesId)) out.set(seriesId, new Set());
    out.get(seriesId)!.add(userId);
  };

  const saved = await db.collection<SavedRow>("watchlist").find({ type: "tv" }, { projection: { userId: 1, id: 1 } }).toArray();
  for (const s of saved) follow(s.id, s.userId);
  // Watching it on another service (lib/tracking.ts).
  for (const t of await trackedSeriesFollowers()) follow(t.id, t.userId);

  const opinions = await db
    .collection<{ userId: string; type: string; id: string; rating: string | null }>("titleOpinions")
    .find({ type: "tv", rating: { $ne: null } }, { projection: { userId: 1, id: 1, rating: 1 } })
    .toArray();
  for (const o of opinions) if (o.rating === "like") follow(o.id, o.userId);

  const progress = await db
    .collection<WatchProgress>("watchProgress")
    .find({ updatedAt: { $gt: new Date(Date.now() - PLAYED_WITHIN_MS) } }, { projection: { userId: 1, fileId: 1 } })
    .toArray();
  const fileIds = [...new Set(progress.map((p) => p.fileId).filter((id) => !id.startsWith("tmdb:")))];
  const episodes = await db
    .collection<{ _id: string; episodeArtwork?: { seriesTmdbId?: string } | null }>("catalogVideos")
    .find({ _id: { $in: fileIds }, "episodeArtwork.seriesTmdbId": { $exists: true } }, { projection: { "episodeArtwork.seriesTmdbId": 1 } })
    .toArray();
  const seriesOf = new Map(episodes.map((e) => [e._id, e.episodeArtwork?.seriesTmdbId ?? null]));
  for (const p of progress) {
    const ref = parseTitleId(p.fileId);
    const seriesId = ref ? (ref.type === "tv" ? ref.id : null) : seriesOf.get(p.fileId);
    if (seriesId) follow(seriesId, p.userId);
  }

  // Told it isn't for them: not followed, however it got here.
  for (const o of opinions) if (o.rating === "dislike") out.get(o.id)?.delete(o.userId);
  return out;
}

async function checkEpisodes(): Promise<number> {
  const db = await getDb();
  const airings = db.collection<AiringDoc>("seriesAirings");
  const following = [...(await followers())]
    .filter(([, users]) => users.size > 0)
    .sort((a, b) => b[1].size - a[1].size)
    .slice(0, MAX_SERIES);
  let told = 0;
  for (const [seriesId, users] of following) {
    const airing = await seriesAiring(seriesId).catch(() => null);
    const last = airing?.last;
    if (!airing || !last) continue;
    const known = await airings.findOne({ _id: seriesId });
    const moved = known && (last.season > known.season || (last.season === known.season && last.episode > known.episode));
    if (!known || moved) {
      await airings.updateOne(
        { _id: seriesId },
        { $set: { season: last.season, episode: last.episode, airDate: last.airDate, checkedAt: new Date() } },
        { upsert: true },
      );
    }
    if (!moved) continue;
    const aired = last.airDate ? Date.parse(last.airDate) : NaN;
    if (!Number.isFinite(aired) || Date.now() - aired > NEWS_WITHIN_MS) continue;
    await notify(users, {
      kind: "new-episode",
      title: `New episode of ${airing.name}`,
      body: `Season ${last.season}, episode ${last.episode}${last.name ? `: ${last.name}` : ""}`,
      imageUrl: airing.posterUrl,
      target: { kind: "title", type: "tv", id: seriesId },
      dedupeKey: `episode:${seriesId}:${last.season}:${last.episode}`,
    });
    told += users.size;
  }
  return told;
}

/** Saved titles that weren't in the library when last looked at, and are now. */
async function checkArrivals(): Promise<number> {
  const db = await getDb();
  const watchlist = db.collection<SavedRow>("watchlist");
  const waiting = await watchlist.find({ arrivalChecked: { $ne: true } }).limit(2000).toArray();
  if (waiting.length === 0) return 0;
  const library = await libraryMatches(waiting.map((w) => ({ tmdbType: w.type, tmdbId: w.id })));
  let told = 0;
  for (const row of waiting) {
    const match = library.get(`${row.type}:${row.id}`);
    if (!match) continue;
    const card = await titleCard(row.type, row.id).catch(() => null);
    await notify([row.userId], {
      kind: "list-arrived",
      title: `${card?.title ?? "A title on your list"} is now in Campfire`,
      body: "It was on your list.",
      imageUrl: card?.posterUrl ?? null,
      target: { kind: match.kind, id: match.id },
      dedupeKey: `arrived:${row.type}:${row.id}`,
    });
    await watchlist.updateOne({ _id: row._id }, { $set: { arrivalChecked: true } });
    told++;
  }
  return told;
}

let running = false;

/** One pass of both checks; returns how many notifications each made. */
export async function checkAirings(): Promise<{ episodes: number; arrivals: number }> {
  if (running) return { episodes: 0, arrivals: 0 };
  running = true;
  try {
    return { arrivals: await checkArrivals(), episodes: await checkEpisodes() };
  } finally {
    running = false;
  }
}

export function startAiringChecks(): void {
  const run = () =>
    void checkAirings()
      .then((made) => {
        if (made.episodes + made.arrivals > 0) console.log(`Notifications: ${made.episodes} new-episode, ${made.arrivals} arrived`);
      })
      .catch((error) => console.error("Airing check failed:", error));
  setTimeout(run, FIRST_AFTER_MS).unref();
  setInterval(run, EVERY_MS).unref();
}
