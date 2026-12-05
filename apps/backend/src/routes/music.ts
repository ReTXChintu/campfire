import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { musicAlbum, musicArtist, musicHome, musicSearch } from "../lib/music";

/**
 * Music (lib/music.ts): Apple's charts and catalogue in India with 30-second previews, and full
 * tracks from Audius.
 *
 *   GET /api/music                → { sections, building }   Music's home; building: a fresher copy is coming
 *   GET /api/music/search?q=…     → { tracks, albums, artists, full, failed }
 *   GET /api/music/album/:id      → { album, tracks }
 *   GET /api/music/artist/:id     → { artist, tracks, albums }
 */
const router = Router();

const APPLE_ID = /^\d{1,12}$/;

router.get("/", requireAuth, (_req, res, next) => {
  musicHome().then((home) => res.json(home)).catch(next);
});

router.get("/search", requireAuth, (req, res, next) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  if (q.length < 2) {
    res.status(400).json({ error: "Search for at least two characters" });
    return;
  }
  musicSearch(q).then((found) => res.json(found)).catch(next);
});

router.get("/album/:id", requireAuth, (req, res, next) => {
  if (!APPLE_ID.test(req.params.id)) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  musicAlbum(req.params.id)
    .then((album) => (album ? res.json(album) : res.status(404).json({ error: "Not found" })))
    .catch(next);
});

router.get("/artist/:id", requireAuth, (req, res, next) => {
  if (!APPLE_ID.test(req.params.id)) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  musicArtist(req.params.id)
    .then((artist) => (artist ? res.json(artist) : res.status(404).json({ error: "Not found" })))
    .catch(next);
});

export default router;
