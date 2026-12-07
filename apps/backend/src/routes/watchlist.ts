import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { isTmdbId } from "../lib/explore";
import { listSaved, setSaved } from "../lib/watchlist";

/**
 * My list (lib/watchlist.ts): titles saved to watch later.
 *
 *   GET /api/watchlist                 → { items: [title card + savedAt + inLibrary], newest first }
 *   PUT /api/watchlist/:type/:tmdbId   { saved: boolean }
 */
const router = Router();

router.get("/", requireAuth, (req, res, next) => {
  listSaved(req.authUser!.userId)
    .then((items) => res.json({ items }))
    .catch(next);
});

router.put("/:type/:tmdbId", requireAuth, (req, res, next) => {
  const { type, tmdbId } = req.params;
  if ((type !== "movie" && type !== "tv") || !isTmdbId(tmdbId)) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const { saved } = (req.body ?? {}) as { saved?: unknown };
  if (typeof saved !== "boolean") {
    res.status(400).json({ error: "Send saved: true or false" });
    return;
  }
  setSaved(req.authUser!.userId, type, String(Number(tmdbId)), saved)
    .then((ok) => {
      if (!ok) {
        res.status(400).json({ error: "Your list is full. Take something off it first." });
        return;
      }
      res.json({ ok: true });
    })
    .catch(next);
});

export default router;
