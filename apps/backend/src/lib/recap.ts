import { env } from "../config/env";
import { allows } from "./ageLimit";
import { getCatalogVideo, type CatalogVideo } from "./catalogVideos";
import type { CatalogArtwork } from "./artwork";
import { titleCard } from "./explore";
import { getDb } from "./mongodb";
import type { WatchProgress } from "./progress";
import { parseTitleId } from "./tmdbRef";
import { seriesOf } from "./upNext";
import { filmKey } from "./versions";

/**
 * A viewer's month or year in review, from their own watch history: how much they watched, of
 * what, and which genres. Watch progress keeps one row per video with when it was last played, so
 * "this month" is what was played this month, and the time is how far each of those got (a film
 * carried on from last month counts whole: it's "about", and the page says so). India's calendar,
 * like the feed's day.
 */
export type RecapPeriod = "month" | "year";

export type RecapTitle = {
  title: string;
  kind: "movie" | "tv";
  posterUrl: string | null;
  /** For a series: how many of its episodes were played in the period. */
  episodes: number | null;
  minutes: number;
  target: { kind: "folder" | "video"; id: string } | { kind: "title"; type: "movie" | "tv"; id: string };
};

export type Recap = {
  period: RecapPeriod;
  /** "December 2026", or "2026". */
  label: string;
  minutes: number;
  films: number;
  series: number;
  episodes: number;
  genres: { name: string; minutes: number }[];
  titles: RecapTitle[];
};

const INDIA_OFFSET_MS = 5.5 * 60 * 60_000;
const MAX_ROWS = 3000;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** When the period that holds `now` began (India's midnight), and what to call it. */
export function recapWindow(period: RecapPeriod, now = new Date()): { from: Date; label: string } {
  const india = new Date(now.getTime() + INDIA_OFFSET_MS);
  const year = india.getUTCFullYear();
  const month = period === "month" ? india.getUTCMonth() : 0;
  return {
    from: new Date(Date.UTC(year, month, 1) - INDIA_OFFSET_MS),
    label: period === "month" ? `${MONTHS[month]} ${year}` : String(year),
  };
}

type Entry = RecapTitle & { genres: string[] };

const poster = (artwork: CatalogArtwork | null | undefined) =>
  artwork?.posterPath ? `${env.tmdbImageBase}/w342${artwork.posterPath}` : null;

export async function recap(userId: string, period: RecapPeriod, ageLimit: number | null = null): Promise<Recap> {
  const { from, label } = recapWindow(period);
  const db = await getDb();
  const rows = await db
    .collection<WatchProgress>("watchProgress")
    .find({ userId, updatedAt: { $gte: from }, $or: [{ completed: true }, { positionSeconds: { $gt: 0 } }] })
    .sort({ updatedAt: -1 })
    .limit(MAX_ROWS)
    .toArray();

  const byTitle = new Map<string, Entry>();
  const seriesCache = new Map<string, Awaited<ReturnType<typeof seriesOf>>>();
  let episodes = 0;
  for (const row of rows) {
    const minutes = Math.round((row.completed ? row.durationSeconds : Math.min(row.positionSeconds, row.durationSeconds)) / 60);
    const add = (key: string, make: () => Entry, isEpisode: boolean) => {
      const entry = byTitle.get(key) ?? make();
      entry.minutes += minutes;
      if (isEpisode) {
        entry.episodes = (entry.episodes ?? 0) + 1;
        episodes++;
      }
      byTitle.set(key, entry);
    };

    // A title played from a source without being in the library (kids mode has none of those).
    const ref = parseTitleId(row.fileId);
    if (ref) {
      if (ageLimit != null) continue;
      const key = `${ref.type}:${ref.id}`;
      if (!byTitle.has(key)) {
        const card = await titleCard(ref.type, ref.id).catch(() => null);
        if (!card) continue;
        byTitle.set(key, {
          title: card.title, kind: ref.type, posterUrl: card.posterUrl, episodes: null, minutes: 0, genres: card.genres,
          target: { kind: "title", type: ref.type, id: ref.id },
        });
      }
      add(key, () => byTitle.get(key)!, ref.type === "tv");
      continue;
    }

    const video: CatalogVideo | null = await getCatalogVideo(row.fileId);
    if (!video || video.status !== "published") continue;
    if (video.parentFolderId === env.driveRootFolderId) {
      if (!allows(ageLimit, video.artwork?.certificate)) continue;
      add(
        // A film's versions are one film (lib/versions.ts).
        filmKey(video) ?? `video:${video._id}`,
        () => ({
          title: video.title ?? video.driveName, kind: "movie", posterUrl: poster(video.artwork), episodes: null, minutes: 0,
          genres: video.artwork?.genres ?? [], target: { kind: "video", id: video._id },
        }),
        false,
      );
      continue;
    }
    if (!seriesCache.has(video.parentFolderId)) seriesCache.set(video.parentFolderId, await seriesOf(video));
    const series = seriesCache.get(video.parentFolderId);
    if (!series || series.status !== "published" || !allows(ageLimit, series.artwork?.certificate)) continue;
    add(
      `folder:${series._id}`,
      () => ({
        title: series.title ?? series.driveName, kind: "tv", posterUrl: poster(series.artwork), episodes: 0, minutes: 0,
        genres: series.artwork?.genres ?? [], target: { kind: "folder", id: series._id },
      }),
      true,
    );
  }

  const entries = [...byTitle.values()].sort((a, b) => b.minutes - a.minutes);
  const genreMinutes = new Map<string, number>();
  for (const entry of entries) {
    for (const genre of entry.genres) genreMinutes.set(genre, (genreMinutes.get(genre) ?? 0) + entry.minutes);
  }
  return {
    period,
    label,
    minutes: entries.reduce((sum, e) => sum + e.minutes, 0),
    films: entries.filter((e) => e.kind === "movie").length,
    series: entries.filter((e) => e.kind === "tv").length,
    episodes,
    genres: [...genreMinutes].map(([name, minutes]) => ({ name, minutes })).sort((a, b) => b.minutes - a.minutes).slice(0, 6),
    titles: entries.slice(0, 18).map(({ genres: _genres, ...title }) => title),
  };
}
