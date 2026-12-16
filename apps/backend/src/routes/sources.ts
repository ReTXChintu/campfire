import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { allows } from "../lib/ageLimit";
import { isTmdbId } from "../lib/explore";
import { filmVersions, versionLabels, withVersions } from "../lib/versions";
import { listViewerSources } from "../lib/videoSources";

/** GET /api/sources → { sources: [{ id, name }] } — what a viewer can play from, in the admin's order.
 * `?film=603` is for playing that film (its TMDb id): when the library has versions of it, each of
 * those is a choice of its own, with the `fileId` to watch (lib/versions.ts). */
const router = Router();

router.get("/", requireAuth, async (req, res, next) => {
  try {
    const film = typeof req.query.film === "string" && isTmdbId(req.query.film) ? req.query.film : null;
    const [sources, all] = await Promise.all([listViewerSources(), film ? filmVersions(film) : []]);
    const docs = all.filter((v) => allows(req.authUser!.ageLimit, v.artwork?.certificate));
    res.json({ sources: withVersions(sources, { docs, labels: versionLabels(docs) }) });
  } catch (error) {
    next(error);
  }
});

export default router;
