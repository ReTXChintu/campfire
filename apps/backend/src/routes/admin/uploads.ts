import { Router } from "express";
import { env } from "../../config/env";
import { requireAdmin } from "../../middleware/auth";
import { UploadError } from "../../lib/uploadDrive";
import { cancelUpload, createUploads, failUpload, finishUpload, listUploads, readNames, startUpload, titleFacts, uploadPosition } from "../../lib/uploads";
import { handle } from "./drive";

/**
 * The admin Upload page (lib/uploads.ts). The files themselves don't come here: the browser sends
 * them to Google Drive, at the address `start` gives.
 *
 *   POST /read            { files: [{ key, path }] } → what each one is, from its name
 *   GET  /title/:kind/:id ?seasons=1,2 → its episodes, and the files the library has of it
 *   GET  /                 unfinished uploads and today's
 *   POST /                { uploads } → listed, waiting
 *   POST /:id/start       → { url, received }
 *   GET  /:id/position    → { received, done }
 *   POST /:id/finish      { md5 } → compared, and in the library
 *   POST /:id/failed      { error }
 *   DELETE /:id
 */
const router = Router();
router.use(requireAdmin);

router.get("/", handle(async (_req, res) => {
  res.json({ uploads: await listUploads() });
}));

router.post("/read", handle(async (req, res) => {
  res.json({ groups: await readNames((req.body as { files?: unknown })?.files) });
}));

router.get("/title/:kind(movie|tv)/:id(\\d+)", handle(async (req, res) => {
  const seasons = String(req.query.seasons ?? "").split(",").filter((s) => /^\d{1,2}$/.test(s)).map(Number);
  res.json(await titleFacts(req.params.kind as "movie" | "tv", req.params.id, seasons));
}));

router.post("/", handle(async (req, res) => {
  res.status(201).json({ uploads: await createUploads((req.body as { uploads?: unknown })?.uploads, req.authUser!.email) });
}));

router.post("/:id/start", handle(async (req, res) => {
  const origin = req.headers.origin ?? "";
  // Google only takes the bytes from a page at the address the upload was opened for.
  if (!env.frontendOrigins.includes(origin)) throw new UploadError("Open Campfire at its usual address and try again");
  res.json(await startUpload(req.params.id, origin));
}));

router.get("/:id/position", handle(async (req, res) => {
  res.json(await uploadPosition(req.params.id));
}));

router.post("/:id/finish", handle(async (req, res) => {
  res.json(await finishUpload(req.params.id, (req.body as { md5?: unknown })?.md5));
}));

router.post("/:id/failed", handle(async (req, res) => {
  await failUpload(req.params.id, String((req.body as { error?: unknown })?.error ?? ""));
  res.json({ ok: true });
}));

router.delete("/:id", handle(async (req, res) => {
  await cancelUpload(req.params.id);
  res.json({ ok: true });
}));

export default router;
