import { getDb } from "./mongodb";

// Which array a saved subtitleIndex indexes into — "external" is video.subtitles (the
// admin-curated SubtitleSet list, the same identifier space on all three players/every seekMode);
// "restart" is a raw ffprobe stream index, only meaningful for the live-extracted-on-seek
// subtitle path non-native/non-MKV content uses (see routes/subtitle.ts). "off" is an explicit
// choice to disable subtitles, distinct from having no saved preference at all (absent field).
// "embedded" is a subtitle stream inside the file itself, remembered by language/title (the apps'
// player, which can show those directly).
export type SubtitleSource = "off" | "external" | "restart" | "embedded";

export type WatchProgress = {
  userId: string;
  fileId: string;
  parentFolderId: string;
  positionSeconds: number;
  durationSeconds: number;
  completed: boolean;
  // Remembered track choices — undefined/absent means "no preference recorded yet", not "off".
  // Audio is matched by language+title (not a raw index) since the identifier space genuinely
  // differs by player: web/CampfireVideoPlayer's restart-mode audio is a raw ffprobe stream index,
  // while MediaKitVideoPlayer's is mpv's own track id — language+title is the only representation
  // both can look themselves up by. subtitleLanguage/subtitleTitle are the same idea for
  // subtitles — subtitleIndex alone only round-trips safely on the exact same video (its meaning
  // is "index into *this file's* subtitles/probe list"), which breaks the moment a preference is
  // reused on a different episode's own, differently-ordered list (see
  // routes/catalog.ts's series-wide fallback). Name-matching resolves that: clients look up
  // subtitleLanguage/subtitleTitle in whatever the current video's own track list is, falling back
  // to "off"/default when no match exists there.
  subtitleSource?: SubtitleSource;
  subtitleIndex?: number | null;
  subtitleLanguage?: string | null;
  subtitleTitle?: string | null;
  audioLanguage?: string | null;
  audioTitle?: string | null;
  updatedAt: Date;
};

const COMPLETED_THRESHOLD = 0.95;

/** Below this a save says nothing about where to carry on from: it's the player starting up. */
const MIN_SAVED_SECONDS = 10;
/** A player claiming a much shorter video than the one already saved is playing something else
 * (another site's player falling back to a 20-minute clip, say): it doesn't replace the place. */
const SHORTER_BY = 1.5;

let indexing: Promise<void> | null = null;

async function collection() {
  const db = await getDb();
  // Started once, on the first use; a failure is logged, and reads and writes carry on.
  indexing ??= ensureIndexes().catch((error) => console.error("Watch progress indexes:", error));
  return db.collection<WatchProgress>("watchProgress");
}

/** One row per viewer and video. Nothing used to create these indexes, so saves that arrived at
 * once could each add a row; the newest of any such copies is kept before the index goes on. */
export async function ensureIndexes() {
  const col = (await getDb()).collection<WatchProgress>("watchProgress");
  const copies = await col
    .aggregate<{ ids: unknown[] }>([
      { $sort: { updatedAt: -1 } },
      { $group: { _id: { userId: "$userId", fileId: "$fileId" }, ids: { $push: "$_id" }, n: { $sum: 1 } } },
      { $match: { n: { $gt: 1 } } },
    ])
    .toArray();
  const stale = copies.flatMap((c) => c.ids.slice(1));
  if (stale.length) await col.deleteMany({ _id: { $in: stale as never[] } });
  await col.createIndex({ userId: 1, fileId: 1 }, { unique: true });
  await col.createIndex({ userId: 1, parentFolderId: 1 });
}

export async function getProgress(userId: string, fileId: string) {
  const col = await collection();
  return col.findOne({ userId, fileId });
}

/** Every progress doc for videos directly inside any of these folders. Takes several because a
 * series page lists its selected season *and* the specials sitting in the series folder itself,
 * and the player files each video's progress under its own immediate parent (the season), never
 * the series — querying the series folder alone is why season episodes never showed any. */
export async function getProgressForFolder(userId: string, ...parentFolderIds: string[]) {
  const col = await collection();
  return col.find({ userId, parentFolderId: { $in: parentFolderIds } }).toArray();
}

/** Progress for an explicit set of videos, completed ones included — the library's movie cards
 * need "you finished this", which the in-progress-only Continue Watching list can never carry. */
export async function getProgressForFiles(userId: string, fileIds: string[]) {
  if (fileIds.length === 0) return [];
  const col = await collection();
  return col.find({ userId, fileId: { $in: fileIds } }).toArray();
}

/** The most recently-touched track preference anywhere else in this series (folder) — powers
 * "pick the audio/subtitle once, every other episode follows" for a video the user hasn't
 * personally set a preference on yet. `excludeFileId` skips the video currently being loaded
 * (its own progress doc, if any, already takes priority and is checked separately). */
export async function getMostRecentPreferenceForFolder(
  userId: string,
  parentFolderId: string,
  excludeFileId: string,
) {
  const col = await collection();
  return col.findOne(
    {
      userId,
      parentFolderId,
      fileId: { $ne: excludeFileId },
      $or: [{ subtitleSource: { $exists: true } }, { audioLanguage: { $exists: true } }],
    },
    { sort: { updatedAt: -1 } },
  );
}

/** The viewer's latest audio pick and latest subtitle pick anywhere in a series (every season),
 * each looked up on its own — picking subtitles on one episode shouldn't hide the audio picked on
 * another. */
export async function getSeriesPreferences(userId: string, folderIds: string[], excludeFileId: string) {
  const col = await collection();
  const base = { userId, parentFolderId: { $in: folderIds }, fileId: { $ne: excludeFileId } };
  const [audio, subtitles] = await Promise.all([
    // A save with both fields null carries no pick (the player clears them when "Default" is
    // chosen), so it mustn't hide a real pick made on another episode.
    col.findOne(
      { ...base, $or: [{ audioLanguage: { $nin: [null] } }, { audioTitle: { $nin: [null] } }] },
      { sort: { updatedAt: -1 } },
    ),
    col.findOne({ ...base, subtitleSource: { $exists: true } }, { sort: { updatedAt: -1 } }),
  ]);
  return { audio, subtitles };
}

/** Every user's progress on one video — the admin "Delete video" action. */
export async function deleteProgressForFile(fileId: string): Promise<number> {
  const col = await collection();
  const res = await col.deleteMany({ fileId });
  return res.deletedCount;
}

/** Most recently-watched, not-yet-completed videos for a user, across the whole library — powers
 * a real "Continue Watching" row (not fabricated data). */
export async function getRecentInProgress(userId: string, limit: number) {
  const col = await collection();
  return col
    .find({ userId, completed: false, positionSeconds: { $gt: 0 } })
    .sort({ updatedAt: -1 })
    .limit(limit)
    .toArray();
}

export async function upsertProgress(input: {
  userId: string;
  fileId: string;
  parentFolderId: string;
  positionSeconds: number;
  durationSeconds: number;
  subtitleSource?: SubtitleSource;
  subtitleIndex?: number | null;
  subtitleLanguage?: string | null;
  subtitleTitle?: string | null;
  audioLanguage?: string | null;
  audioTitle?: string | null;
  /** False when the length the player claims can't be the film's (routes/progress.ts checks it
   * against TMDb's runtime): nothing it says about where they are is kept. */
  plausibleLength?: boolean;
}) {
  const col = await collection();
  const before = await col.findOne({ userId: input.userId, fileId: input.fileId });
  // Whether this save may move where they are. A player only just starting (Continue watching
  // would fill up with "0:00"), or one playing a far shorter video than the one already saved,
  // leaves the place as it was; the track choices it sends are still kept.
  const moves =
    input.plausibleLength !== false &&
    input.positionSeconds >= MIN_SAVED_SECONDS &&
    !(
      before &&
      before.durationSeconds > input.durationSeconds * SHORTER_BY &&
      input.positionSeconds < before.positionSeconds
    );
  const completed =
    input.durationSeconds > 0 &&
    input.positionSeconds >= input.durationSeconds * COMPLETED_THRESHOLD;

  const set: Record<string, unknown> = moves
    ? {
        parentFolderId: input.parentFolderId,
        positionSeconds: input.positionSeconds,
        durationSeconds: input.durationSeconds,
        completed,
        updatedAt: new Date(),
      }
    : {};
  // Only touch track-preference fields when the caller actually sent them — an older client, or a
  // save that genuinely has nothing new to say about tracks, shouldn't silently erase a
  // previously-saved preference by omission.
  if (input.subtitleSource !== undefined) set.subtitleSource = input.subtitleSource;
  if (input.subtitleIndex !== undefined) set.subtitleIndex = input.subtitleIndex;
  if (input.subtitleLanguage !== undefined) set.subtitleLanguage = input.subtitleLanguage;
  if (input.subtitleTitle !== undefined) set.subtitleTitle = input.subtitleTitle;
  if (input.audioLanguage !== undefined) set.audioLanguage = input.audioLanguage;
  if (input.audioTitle !== undefined) set.audioTitle = input.audioTitle;

  if (Object.keys(set).length === 0) return;
  // Without a place to keep, track choices only go on a row that's already there.
  await col.updateOne({ userId: input.userId, fileId: input.fileId }, { $set: set }, { upsert: moves });
}

/** Takes videos off a viewer's Continue watching: their saved places go. */
export async function deleteViewerProgress(userId: string, fileIds: string[]): Promise<number> {
  const col = await collection();
  const { deletedCount } = await col.deleteMany({ userId, fileId: { $in: fileIds } });
  return deletedCount;
}

/** Every viewer's place in a file, moved to the one that takes its place. */
export async function moveProgress(fromFileId: string, toFileId: string): Promise<void> {
  const col = await collection();
  await col.updateMany({ fileId: fromFileId }, { $set: { fileId: toFileId } });
}
