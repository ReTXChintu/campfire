import { Router } from "express";
import { deleteViewerProgress, getProgress, upsertProgress, type SubtitleSource } from "../lib/progress";
import { getCatalogVideo } from "../lib/catalogVideos";
import { rawDetail } from "../lib/explore";
import { findByTmdb, parseTitleId, titleId, tmdbRefOf } from "../lib/tmdbRef";
import { filmVersions } from "../lib/versions";
import { requireAuth } from "../middleware/auth";

const router = Router();

router.get("/", requireAuth, async (req, res) => {
  const fileId = typeof req.query.fileId === "string" ? req.query.fileId : null;
  if (!fileId) {
    res.status(400).json({ error: "fileId is required" });
    return;
  }

  const progress = await getProgress(req.authUser!.userId, fileId);
  res.json({ progress });
});

/** Less than this share of a film's runtime isn't the film: another site's player falling back to
 * a clip of it (Zoryva played a 20-minute one of films nearly three hours long). */
const LEAST_OF_RUNTIME = 0.5;

/** Whether a player's claimed length can be the title's. Only a film played by its TMDb id is
 * checked, against TMDb's runtime (a cached answer); anything unknown counts as fine. */
async function plausibleLength(fileId: string, durationSeconds: number): Promise<boolean> {
  const ref = parseTitleId(fileId);
  if (ref?.type !== "movie" || !(durationSeconds > 0)) return true;
  const runtime = (await rawDetail("movie", ref.id).catch(() => null))?.runtime;
  return !runtime || durationSeconds >= runtime * 60 * LEAST_OF_RUNTIME;
}

router.post("/", requireAuth, async (req, res) => {
  const {
    fileId,
    parentFolderId,
    positionSeconds,
    durationSeconds,
    subtitleSource,
    subtitleIndex,
    subtitleLanguage,
    subtitleTitle,
    audioLanguage,
    audioTitle,
  } = req.body as {
    fileId?: string;
    parentFolderId?: string;
    positionSeconds?: number;
    durationSeconds?: number;
    subtitleSource?: SubtitleSource;
    subtitleIndex?: number | null;
    subtitleLanguage?: string | null;
    subtitleTitle?: string | null;
    audioLanguage?: string | null;
    audioTitle?: string | null;
  };

  if (
    !fileId ||
    !parentFolderId ||
    typeof positionSeconds !== "number" ||
    typeof durationSeconds !== "number"
  ) {
    res.status(400).json({ error: "Invalid payload" });
    return;
  }
  if (subtitleSource !== undefined && !["off", "external", "restart", "embedded"].includes(subtitleSource)) {
    res.status(400).json({ error: "Invalid subtitleSource" });
    return;
  }

  await upsertProgress({
    userId: req.authUser!.userId,
    fileId,
    parentFolderId,
    positionSeconds,
    durationSeconds,
    subtitleSource,
    subtitleIndex,
    subtitleLanguage,
    subtitleTitle,
    audioLanguage,
    audioTitle,
    plausibleLength: await plausibleLength(fileId, durationSeconds),
  });

  res.json({ ok: true });
});

/** "Remove from Continue watching": forgets where the viewer got to in a video. A title played
 * from a source and the library's own files of it (every version) are the same thing to the viewer, so
 * they all go. */
router.delete("/:fileId", requireAuth, async (req, res, next) => {
  try {
    const fileId = req.params.fileId;
    if (!fileId || fileId.length > 200) {
      res.status(400).json({ error: "Bad id" });
      return;
    }
    const ids = new Set([fileId]);
    const video = parseTitleId(fileId) ? null : await getCatalogVideo(fileId);
    const ref = video ? tmdbRefOf(video) : parseTitleId(fileId);
    if (ref) {
      ids.add(titleId(ref));
      const own = await findByTmdb(ref);
      if (own?.kind === "video") ids.add(own.id);
      if (ref.type === "movie") for (const version of await filmVersions(ref.id)) ids.add(version._id);
    }
    const removed = await deleteViewerProgress(req.authUser!.userId, [...ids]);
    res.json({ removed });
  } catch (error) {
    next(error);
  }
});

export default router;
