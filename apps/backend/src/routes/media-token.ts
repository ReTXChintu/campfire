import { Router } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import { requireAuth } from "../middleware/auth";
import { AGE_LIMITED, allows, libraryCertificate, videoAllowed } from "../lib/ageLimit";

const router = Router();

// One token per fileId covers every media resource for that file (stream, subtitle, thumbnail) —
// see middleware/mediaAuth.ts. 2h expiry, not a short-lived one: this token gets re-checked on
// every Range request the browser issues over the course of playback, including seeks well into a
// long movie.
router.get("/", requireAuth, async (req, res) => {
  const fileId = typeof req.query.fileId === "string" ? req.query.fileId : null;
  if (!fileId) {
    res.status(400).json({ error: "fileId is required" });
    return;
  }

  // Kids mode (lib/ageLimit.ts): no token for what the account may not see. The id is a video's,
  // or a folder's when it's for a folder's thumbnail.
  const limit = req.authUser!.ageLimit;
  if (limit != null && !(await videoAllowed(limit, fileId)) && !allows(limit, await libraryCertificate("folder", fileId))) {
    res.status(403).json(AGE_LIMITED);
    return;
  }

  const token = jwt.sign({ fileId }, env.mediaTokenSecret, { expiresIn: "2h" });
  res.json({ token });
});

export default router;
