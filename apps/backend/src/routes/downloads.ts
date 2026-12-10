import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { Readable } from "node:stream";
import { Router, type Response } from "express";
import { requireAuth } from "../middleware/auth";
import { streamFile } from "../lib/drive";
import { renditionFilePath } from "../lib/renditions";
import {
  cipherAt,
  deleteDownload,
  DownloadError,
  downloadOptions,
  grantDownload,
  openDownload,
  renewDownloads,
  type DownloadQuality,
} from "../lib/downloads";

/**
 * Downloads for watching offline (lib/downloads.ts), in the apps only.
 *
 *   GET    /api/downloads/options/:fileId   → { options: [{ quality, label, bytes }] }
 *   POST   /api/downloads { fileId, quality, deviceId } → the download, with its key and licence
 *   GET    /api/downloads/:id/file          → the video, encrypted for this download (Range)
 *   POST   /api/downloads/renew { deviceId, ids } → { licenses, gone }
 *   DELETE /api/downloads/:id
 */
const router = Router();

const isDeviceId = (v: unknown): v is string => typeof v === "string" && /^[\w.-]{6,100}$/.test(v);
const isQuality = (v: unknown): v is DownloadQuality => v === "original" || (typeof v === "string" && /^\d{3,4}$/.test(v));

function fail(res: Response, error: unknown, next: (e: unknown) => void) {
  if (error instanceof DownloadError) res.status(error.status).json({ error: error.message });
  else next(error);
}

router.get("/options/:fileId", requireAuth, async (req, res, next) => {
  try {
    const options = await downloadOptions(req.params.fileId);
    if (!options) {
      res.status(404).json({ error: "Only the library's own videos can be downloaded." });
      return;
    }
    res.json({ options });
  } catch (error) {
    next(error);
  }
});

router.post("/", requireAuth, async (req, res, next) => {
  const { fileId, quality, deviceId } = (req.body ?? {}) as Record<string, unknown>;
  if (typeof fileId !== "string" || !fileId || fileId.length > 200 || !isQuality(quality) || !isDeviceId(deviceId)) {
    res.status(400).json({ error: "Send fileId, quality and deviceId" });
    return;
  }
  try {
    const user = req.authUser!;
    res.status(201).json(await grantDownload({ userId: user.userId, ageLimit: user.ageLimit ?? null }, deviceId, fileId, quality));
  } catch (error) {
    fail(res, error, next);
  }
});

router.post("/renew", requireAuth, async (req, res, next) => {
  const { deviceId, ids } = (req.body ?? {}) as Record<string, unknown>;
  if (!isDeviceId(deviceId) || !Array.isArray(ids) || ids.length > 200 || !ids.every((id) => typeof id === "string")) {
    res.status(400).json({ error: "Send deviceId and ids" });
    return;
  }
  try {
    const user = req.authUser!;
    res.json(await renewDownloads({ userId: user.userId, ageLimit: user.ageLimit ?? null }, deviceId, ids as string[]));
  } catch (error) {
    next(error);
  }
});

/** The bytes from `start` on, of the file itself (from Drive) or of a smaller version on this disk. */
async function source(fileId: string, quality: DownloadQuality, start: number): Promise<{ body: Readable; total: number | null }> {
  if (quality === "original") {
    const drive = await streamFile(fileId, start > 0 ? `bytes=${start}-` : null);
    const header = (name: string) => {
      const h = drive.headers as Record<string, unknown> & { get?: (n: string) => unknown };
      const value = typeof h.get === "function" ? h.get(name) : h[name];
      return typeof value === "string" ? value : value == null ? null : String(value);
    };
    const range = header("content-range")?.match(/\/(\d+)$/);
    const length = header("content-length");
    const total = range ? Number(range[1]) : length && start === 0 ? Number(length) : null;
    return { body: drive.data as unknown as Readable, total };
  }
  const path = renditionFilePath(fileId, Number(quality));
  const total = (await stat(path)).size;
  return { body: createReadStream(path, { start }), total };
}

router.get("/:id/file", requireAuth, async (req, res, next) => {
  try {
    const download = await openDownload(req.authUser!.userId, req.params.id);
    if (!download) {
      res.status(404).json({ error: "No such download, or its licence has run out" });
      return;
    }
    // A download resumes from where it stopped: "bytes=N-" is all the app asks for.
    const asked = req.headers.range?.match(/^bytes=(\d+)-$/);
    const start = asked ? Number(asked[1]) : 0;
    const { body, total } = await source(download.fileId, download.quality, start);
    if (total != null && start >= total) {
      body.destroy();
      res.status(416).setHeader("content-range", `bytes */${total}`).end();
      return;
    }
    res.setHeader("content-type", "application/octet-stream");
    res.setHeader("accept-ranges", "bytes");
    res.setHeader("cache-control", "no-store");
    if (total != null) {
      res.setHeader("content-length", String(total - start));
      if (asked) res.setHeader("content-range", `bytes ${start}-${total - 1}/${total}`);
    }
    res.status(asked ? 206 : 200);
    const cipher = cipherAt(download.key, download.iv, start);
    body.on("error", () => res.destroy());
    body.pipe(cipher).pipe(res);
    res.on("close", () => body.destroy());
  } catch (error) {
    next(error);
  }
});

router.delete("/:id", requireAuth, async (req, res, next) => {
  try {
    res.json({ deleted: await deleteDownload(req.authUser!.userId, req.params.id) });
  } catch (error) {
    next(error);
  }
});

export default router;
