import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { pollTraktLink, startTraktLink, syncTrakt, traktAvailable, traktStatus, unlinkTrakt } from "../lib/trakt";

/**
 * Linking a viewer's Trakt account and syncing with it (lib/trakt.ts).
 *
 *   GET    /api/trakt             → { available, linked, username, lastSyncAt, lastSync, lastError }
 *   POST   /api/trakt/link        → { userCode, verificationUrl, expiresInSeconds, intervalSeconds }
 *   POST   /api/trakt/link/poll   → { state: "linked" | "waiting" | "expired" | "denied" }
 *   POST   /api/trakt/sync        → { fromTrakt, toTrakt }
 *   DELETE /api/trakt/link        unlinks
 */
const router = Router();

const NOT_SET_UP = { error: "Trakt isn't set up on this server" };
const NOT_ANSWERING = { error: "Trakt isn't answering right now. Try again in a minute." };

router.get("/", requireAuth, (req, res, next) => {
  traktStatus(req.authUser!.userId)
    .then((status) => res.json(status))
    .catch(next);
});

router.post("/link", requireAuth, async (req, res) => {
  if (!traktAvailable()) {
    res.status(404).json(NOT_SET_UP);
    return;
  }
  try {
    res.json(await startTraktLink(req.authUser!.userId));
  } catch (error) {
    console.error("Trakt link:", error instanceof Error ? error.message : error);
    res.status(502).json(NOT_ANSWERING);
  }
});

router.post("/link/poll", requireAuth, async (req, res, next) => {
  if (!traktAvailable()) {
    res.status(404).json(NOT_SET_UP);
    return;
  }
  try {
    const state = await pollTraktLink(req.authUser!.userId);
    res.json({ state });
    // The first sync starts as soon as the link is made; the page asks for the status after.
    if (state === "linked") void syncTrakt(req.authUser!.userId).catch(() => {});
  } catch (error) {
    next(error);
  }
});

router.post("/sync", requireAuth, async (req, res) => {
  if (!traktAvailable()) {
    res.status(404).json(NOT_SET_UP);
    return;
  }
  try {
    const result = await syncTrakt(req.authUser!.userId);
    if (!result) {
      res.status(409).json({ error: "Trakt isn't linked, or a sync is already under way" });
      return;
    }
    res.json(result);
  } catch {
    res.status(502).json(NOT_ANSWERING);
  }
});

router.delete("/link", requireAuth, (req, res, next) => {
  unlinkTrakt(req.authUser!.userId)
    .then(() => res.json({ ok: true }))
    .catch(next);
});

export default router;
