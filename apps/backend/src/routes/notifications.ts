import { Router } from "express";
import { requireAdmin, requireAuth } from "../middleware/auth";
import { checkAirings } from "../lib/airings";
import { listNotifications, markRead } from "../lib/notifications";

/**
 * The viewer's inbox (lib/notifications.ts).
 *
 *   GET  /api/notifications        → { unread, items: [{ id, kind, title, body, imageUrl, target, createdAt, read }] }
 *   POST /api/notifications/read   { ids?: string[] }   (no ids: all of them)
 *   POST /api/notifications/check  admin: runs the new-episode and arrival checks now → { episodes, arrivals }
 */
const router = Router();

router.get("/", requireAuth, (req, res, next) => {
  listNotifications(req.authUser!.userId)
    .then((inbox) => res.json(inbox))
    .catch(next);
});

router.post("/read", requireAuth, (req, res, next) => {
  const ids = (req.body as { ids?: unknown } | undefined)?.ids;
  if (ids !== undefined && (!Array.isArray(ids) || ids.length > 200 || ids.some((id) => typeof id !== "string"))) {
    res.status(400).json({ error: "ids must be a list of notification ids" });
    return;
  }
  markRead(req.authUser!.userId, ids as string[] | undefined)
    .then(() => res.json({ ok: true }))
    .catch(next);
});

router.post("/check", requireAdmin, (_req, res, next) => {
  checkAirings()
    .then((made) => res.json(made))
    .catch(next);
});

export default router;
