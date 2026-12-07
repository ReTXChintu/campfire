import { Router } from "express";
import { requireAdmin } from "../../middleware/auth";
import { dismissReset, listPendingResets, makeAdminResetCode, resetVia } from "../../lib/passwordResets";

/** Password resets waiting on the admin (lib/passwordResets.ts). On a server with mail, codes go
 * out by email and this list is only a record; without mail, the admin makes each code here and
 * passes it on in person. */
const router = Router();

router.get("/", requireAdmin, async (_req, res) => {
  res.json({ via: resetVia(), resets: await listPendingResets() });
});

router.post("/code", requireAdmin, async (req, res) => {
  const { email } = req.body as { email?: string };
  if (!email || typeof email !== "string") {
    res.status(400).json({ error: "email is required" });
    return;
  }
  const made = await makeAdminResetCode(email);
  if (!made) {
    res.status(404).json({ error: "No account with that email can be reset" });
    return;
  }
  res.json(made);
});

router.post("/dismiss", requireAdmin, async (req, res) => {
  const { email } = req.body as { email?: string };
  if (!email || typeof email !== "string") {
    res.status(400).json({ error: "email is required" });
    return;
  }
  await dismissReset(email);
  res.json({ ok: true });
});

export default router;
