import express, { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { isTmdbId } from "../lib/explore";
import { importNetflixHistory } from "../lib/netflixImport";
import { listTracked, parseTrackChange, setTracked, stopTracking, watchedNext } from "../lib/tracking";
import { refreshTraktPlayback } from "../lib/trakt";

/**
 * Watching elsewhere (lib/tracking.ts): titles the viewer is watching on other services, by hand.
 *
 *   GET    /api/tracking                      → { items: [card + service, season, episode, next, caughtUp] }
 *   PUT    /api/tracking/:type/:tmdbId        { service?, season?, episode? }   start, or move
 *   POST   /api/tracking/tv/:tmdbId/next      one more episode watched → { season, episode }
 *   DELETE /api/tracking/:type/:tmdbId        stop tracking
 *   POST   /api/tracking/import/netflix       a Netflix viewing-history CSV as the body (text/csv)
 */
const router = Router();

function titleOf(req: express.Request, res: express.Response): { type: "movie" | "tv"; id: string } | null {
  const { type, tmdbId } = req.params;
  if ((type !== "movie" && type !== "tv") || !isTmdbId(tmdbId)) {
    res.status(404).json({ error: "Not found" });
    return null;
  }
  return { type, id: String(Number(tmdbId)) };
}

router.get("/", requireAuth, (req, res, next) => {
  const userId = req.authUser!.userId;
  // A viewer linked to Trakt sees where they last stopped there; the list waits a moment for it,
  // no longer (it's asked for at most every ten minutes, and shows next time otherwise).
  Promise.race([refreshTraktPlayback(userId), new Promise((resolve) => setTimeout(resolve, 1500))])
    .then(() => listTracked(userId))
    .then((items) => res.json({ items }))
    .catch(next);
});

router.post("/import/netflix", requireAuth, express.text({ type: ["text/csv", "text/plain"], limit: "5mb" }), (req, res, next) => {
  if (typeof req.body !== "string" || !req.body.trim()) {
    res.status(400).json({ error: "Send the history file's text as the body (text/csv)" });
    return;
  }
  importNetflixHistory(req.authUser!.userId, req.body)
    .then((result) => {
      if (typeof result === "string") {
        res.status(400).json({ error: result });
        return;
      }
      res.json(result);
    })
    .catch(next);
});

router.post("/tv/:tmdbId/next", requireAuth, (req, res, next) => {
  if (!isTmdbId(req.params.tmdbId)) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  watchedNext(req.authUser!.userId, String(Number(req.params.tmdbId)))
    .then((spot) => {
      if (!spot) {
        res.status(409).json({ error: "There's no next episode to mark" });
        return;
      }
      res.json(spot);
    })
    .catch(next);
});

router.put("/:type/:tmdbId", requireAuth, (req, res, next) => {
  const title = titleOf(req, res);
  if (!title) return;
  const change = parseTrackChange(req.body);
  if (typeof change === "string") {
    res.status(400).json({ error: change });
    return;
  }
  setTracked(req.authUser!.userId, title.type, title.id, change)
    .then((ok) => {
      if (!ok) {
        res.status(400).json({ error: "You're tracking as many titles as fit. Stop tracking one first." });
        return;
      }
      res.json({ ok: true });
    })
    .catch(next);
});

router.delete("/:type/:tmdbId", requireAuth, (req, res, next) => {
  const title = titleOf(req, res);
  if (!title) return;
  stopTracking(req.authUser!.userId, title.type, title.id)
    .then(() => res.json({ ok: true }))
    .catch(next);
});

export default router;
