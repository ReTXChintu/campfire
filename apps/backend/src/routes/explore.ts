import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { AGE_LIMITED, tmdbAllowed } from "../lib/ageLimit";
import { isTmdbSearchAvailable } from "../lib/tmdbSearch";
import { getUserById } from "../lib/users";
import {
  exploreDetail,
  explorePage,
  exploreWall,
  isTmdbId,
  parseExploreKind,
  parseExploreServices,
  similarTitles,
} from "../lib/explore";

/** Explore (lib/explore.ts): every film and series on TMDb, with where each streams in India. */
const router = Router();

/** `?kind=all|movie|tv&services=8,119`. `available: false` when the server has no TMDb key — the
 * page then says so instead of showing empty rows. */
router.get("/", requireAuth, async (req, res) => {
  // Not for an account with an age limit either (lib/ageLimit.ts): TMDb's lists carry no certificates.
  if (!isTmdbSearchAvailable() || req.authUser!.ageLimit != null) {
    res.json({ available: false, rows: [], services: [], featured: null });
    return;
  }
  const page = await explorePage(parseExploreKind(req.query.kind), parseExploreServices(req.query.services), req.authUser!.userId);
  if (!page) {
    res.status(502).json({ error: "TMDb isn't answering right now — try again in a minute" });
    return;
  }
  res.json({ available: true, ...page });
});

/** The fisheye wall: up to 900 posters, most interesting first (the client lays them out from
 * the middle outwards). Same filters as the rows. */
router.get("/wall", requireAuth, async (req, res) => {
  if (!isTmdbSearchAvailable() || req.authUser!.ageLimit != null) {
    res.json({ available: false, items: [], services: [], imageBase: null });
    return;
  }
  const wall = await exploreWall(parseExploreKind(req.query.kind), parseExploreServices(req.query.services));
  if (!wall) {
    res.status(502).json({ error: "TMDb isn't answering right now — try again in a minute" });
    return;
  }
  res.json({ available: true, ...wall });
});

router.get("/title/:type/:tmdbId", requireAuth, async (req, res) => {
  const { type, tmdbId } = req.params;
  if (type !== "movie" && type !== "tv") {
    res.status(404).json({ error: "Not found" });
    return;
  }
  if (!isTmdbSearchAvailable()) {
    res.status(404).json({ error: "Explore isn't set up on this server" });
    return;
  }
  if (isTmdbId(tmdbId) && !(await tmdbAllowed(req.authUser!.ageLimit, type, tmdbId))) {
    res.status(403).json(AGE_LIMITED);
    return;
  }
  // The viewer's own services say which of the places it streams are theirs to open first.
  const viewer = await getUserById(req.authUser!.userId);
  const detail = await exploreDetail(type, tmdbId, req.authUser!.userId, viewer?.taste?.services ?? []);
  if (!detail) {
    res.status(404).json({ error: "TMDb has no such title, or isn't answering right now" });
    return;
  }
  res.json({ title: detail });
});

router.get("/title/:type/:tmdbId/similar", requireAuth, (req, res, next) => {
  const { type, tmdbId } = req.params;
  if ((type !== "movie" && type !== "tv") || !isTmdbId(tmdbId)) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  // "More like this" comes from TMDb's lists, which an age limit turns off.
  if (req.authUser!.ageLimit != null) {
    res.json({ items: [] });
    return;
  }
  similarTitles(type, tmdbId)
    .then((items) => res.json({ items }))
    .catch(next);
});

export default router;
