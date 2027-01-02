import { Router, type Request, type Response } from "express";
import { env } from "../../config/env";
import { requireAdmin } from "../../middleware/auth";
import { disconnect, driveStatus, finishSignIn, readState, saveClient, signInUrl, UploadError } from "../../lib/uploadDrive";

/** The admin's Google Drive, which uploads are saved to (lib/uploadDrive.ts). The client secret goes
 * in and never comes back out. */
const router = Router();

/** Answers what an admin can do something about; anything else is a 500. */
export function handle(action: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response) => {
    action(req, res).catch((error) => {
      if (error instanceof UploadError) {
        res.status(400).json({ error: error.message });
        return;
      }
      console.error("[uploads]", error);
      res.status(500).json({ error: "Internal server error" });
    });
  };
}

router.get("/", requireAdmin, handle(async (_req, res) => {
  res.json(await driveStatus());
}));

router.put("/", requireAdmin, handle(async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  await saveClient(body.clientId, body.clientSecret);
  res.json(await driveStatus());
}));

router.post("/connect", requireAdmin, handle(async (req, res) => {
  const origin = req.headers.origin ?? "";
  if (!env.frontendOrigins.includes(origin)) throw new UploadError("Open Campfire at its usual address and try again");
  res.json({ url: await signInUrl(String((req.body as { redirectUri?: unknown })?.redirectUri ?? ""), origin) });
}));

router.delete("/", requireAdmin, handle(async (_req, res) => {
  await disconnect();
  res.json(await driveStatus());
}));

/** Google sends the admin's browser here, with no sign-in of ours on the request: what says it's
 * them is the state, signed when they pressed Connect. */
router.get("/callback", async (req, res) => {
  const state = readState(req.query.state);
  if (!state || !env.frontendOrigins.includes(state.back)) {
    res.status(400).type("text/plain").send("This sign-in took too long. Go back to Campfire and connect Google Drive again.");
    return;
  }
  const back = (query: Record<string, string>) => res.redirect(`${state.back}/admin/settings?${new URLSearchParams(query)}`);
  if (typeof req.query.code !== "string") {
    back({ drive: "stopped" });
    return;
  }
  try {
    await finishSignIn(req.query.code, state.redirectUri);
    back({ drive: "connected" });
  } catch (error) {
    if (!(error instanceof UploadError)) console.error("[uploads] signing in to Google:", error);
    back({ drive: "failed", why: error instanceof UploadError ? error.message : "Something went wrong. Try again" });
  }
});

export default router;
