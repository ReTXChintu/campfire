import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import { isAdminEmail } from "../lib/admin";
import { getUserById } from "../lib/users";

export type AuthUser = { userId: string; email: string };

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    // Named `authUser`, not `user` — Passport's own type augmentation already claims `req.user`
    // (as `Express.User`, used transiently during the OAuth handshake in routes/auth.ts) and a
    // second, differently-typed `user` declaration on the same interface would conflict.
    interface Request {
      authUser?: AuthUser;
    }
  }
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return null;
  return header.slice("Bearer ".length);
}

// Each account's current password version, remembered briefly so checking a token doesn't cost a
// database read per request. A password change in this process updates it at once
// (notePasswordVersion), so the old tokens stop working immediately.
const VERSION_KEPT_MS = 60_000;
const versions = new Map<string, { version: number; at: number }>();

export function notePasswordVersion(userId: string, version: number): void {
  versions.set(userId, { version, at: Date.now() });
}

async function passwordVersionOf(userId: string): Promise<number | null> {
  const known = versions.get(userId);
  if (known && Date.now() - known.at < VERSION_KEPT_MS) return known.version;
  const user = await getUserById(userId);
  if (!user) return null;
  notePasswordVersion(userId, user.passwordVersion ?? 0);
  return user.passwordVersion ?? 0;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  let payload: AuthUser & { pv?: number };
  try {
    payload = jwt.verify(token, env.authJwtSecret) as AuthUser & { pv?: number };
  } catch {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  // A token made before the account's password last changed is no longer good (tokens from before
  // versions existed count as version 0, as does an account that never changed its password).
  passwordVersionOf(payload.userId)
    .then((version) => {
      if (version === null || (payload.pv ?? 0) !== version) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }
      req.authUser = { userId: payload.userId, email: payload.email };
      next();
    })
    .catch(next);
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  requireAuth(req, res, (error?: unknown) => {
    if (error) {
      next(error);
      return;
    }
    if (!isAdminEmail(req.authUser?.email)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    next();
  });
}
