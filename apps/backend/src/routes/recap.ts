import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { recap } from "../lib/recap";

/** GET /api/recap?period=month|year → the viewer's month or year in review (lib/recap.ts). */
const router = Router();

router.get("/", requireAuth, (req, res, next) => {
  const period = req.query.period === "year" ? "year" : "month";
  recap(req.authUser!.userId, period, req.authUser!.ageLimit)
    .then((result) => res.json(result))
    .catch(next);
});

export default router;
