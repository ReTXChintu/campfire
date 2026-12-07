import { Router } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import { claimPairing, pollAndConsumePairing, startPairing } from "../lib/devicePairings";
import {
  createUser,
  EmailAlreadyRegisteredError,
  getUserByEmail,
  getUserById,
  setLanguagePrefs,
  setTaste,
  changePassword,
  setAgeLimit,
  setPassword,
  verifyPassword,
} from "../lib/users";
import { forgetAccount, notePasswordVersion, requireAuth } from "../middleware/auth";
import { isAgeLimit } from "../lib/ageLimit";
import { limitAttempts } from "../lib/rateLimit";
import { consumeResetCode, requestPasswordReset, resetVia } from "../lib/passwordResets";
import { isAdminEmail } from "../lib/admin";
import { parseLanguagePrefs } from "../lib/mediaTracks";
import { parseTaste } from "../lib/taste";

const router = Router();

const MIN_PASSWORD_LENGTH = 8;

// `pv` is the account's password version when the token was made; a later password change makes
// the token stop working (middleware/auth.ts).
function signToken(user: { _id: string; email: string; passwordVersion?: number }): string {
  return jwt.sign({ userId: user._id, email: user.email, pv: user.passwordVersion ?? 0 }, env.authJwtSecret, {
    expiresIn: "30d",
  });
}

// Attempt limits (lib/rateLimit.ts). Guessing a password is limited per account and per address;
// signing up and asking for reset codes per address, so nobody can fill the database or the
// admin's reset list, or make the server send mail in bulk.
const MINUTES = 60_000;
const loginLimit = limitAttempts({
  what: "sign-in attempts",
  perAddress: { max: 30, windowMs: 10 * MINUTES },
  perEmail: { max: 8, windowMs: 10 * MINUTES },
});
// A household shares one address, so this is roomy; it only stops accounts being made in bulk.
const signupLimit = limitAttempts({ what: "new accounts from here", perAddress: { max: 10, windowMs: 60 * MINUTES } });
const resetRequestLimit = limitAttempts({
  what: "reset requests",
  perAddress: { max: 10, windowMs: 15 * MINUTES },
  perEmail: { max: 3, windowMs: 15 * MINUTES },
});
const resetLimit = limitAttempts({
  what: "reset attempts",
  perAddress: { max: 20, windowMs: 15 * MINUTES },
  perEmail: { max: 8, windowMs: 15 * MINUTES },
});
const passwordChangeLimit = limitAttempts({ what: "password attempts", perAddress: { max: 10, windowMs: 15 * MINUTES } });

// No Google OAuth — a self-issued JWT, no session store. The one admin account is seeded from
// .env at startup (see lib/users.ts's seedAdminUser); everyone else signs up below. Both web and
// mobile hit these same routes.
router.post("/login", loginLimit, async (req, res) => {
  const { email, password } = req.body as { email?: string; password?: string };
  if (!email || !password) {
    res.status(400).json({ error: "email and password are required" });
    return;
  }

  const user = await getUserByEmail(email);
  const valid = user ? await verifyPassword(user, password) : false;
  if (!user || !valid) {
    res.status(401).json({ error: "Invalid email or password" });
    return;
  }

  res.json({ token: signToken(user) });
});

// Open signup, no invite code — matches the old "any Google account can sign in" behavior, just
// with a password instead of an OAuth handshake. Never grants admin (see lib/admin.ts).
router.post("/signup", signupLimit, async (req, res) => {
  const { email, password, name } = req.body as { email?: string; password?: string; name?: string };
  if (!email || !password) {
    res.status(400).json({ error: "email and password are required" });
    return;
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
    return;
  }

  let user;
  try {
    user = await createUser({ email, password, name: name?.trim() || null });
  } catch (error) {
    if (error instanceof EmailAlreadyRegisteredError) {
      res.status(409).json({ error: error.message });
      return;
    }
    throw error;
  }

  res.json({ token: signToken(user) });
});

// Forgot password, step one: ask for a reset code (lib/passwordResets.ts). The answer is the same
// whether or not the email has an account; `via` says where the code will come from on this
// server — the viewer's inbox, or the admin.
router.post("/reset-password/request", resetRequestLimit, async (req, res) => {
  const { email } = req.body as { email?: string };
  if (!email || typeof email !== "string") {
    res.status(400).json({ error: "email is required" });
    return;
  }
  try {
    await requestPasswordReset(email);
  } catch (error) {
    // Mail not going out isn't the caller's to know about, but it is the admin's.
    console.error("Password reset mail failed:", error);
  }
  res.json({ ok: true, via: resetVia() });
});

// Step two: the code plus the new password. Signs every other device out. The admin account is
// refused with the same answer as a wrong code. (Before reset codes this route took just an email
// and a password; an app from then is told to update.)
router.post("/reset-password", resetLimit, async (req, res) => {
  const { email, code, newPassword } = req.body as { email?: string; code?: string; newPassword?: string };
  if (!email || !newPassword) {
    res.status(400).json({ error: "email and newPassword are required" });
    return;
  }
  if (!code || typeof code !== "string") {
    res.status(400).json({
      error: "Resetting a password needs a reset code now. Update Campfire, or reset it on the website.",
    });
    return;
  }
  if (newPassword.length < MIN_PASSWORD_LENGTH) {
    res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
    return;
  }

  const user = (await consumeResetCode(email, code)) ? await setPassword(email, newPassword) : null;
  if (!user) {
    res.status(400).json({ error: "That code isn't right, or it has run out. Ask for a new one." });
    return;
  }
  notePasswordVersion(user._id, user.passwordVersion ?? 0);
  res.json({ token: signToken(user) });
});

// A signed-in viewer changing their own password: needs the current one. Other devices are signed
// out; this one gets a fresh token.
router.put("/me/password", requireAuth, passwordChangeLimit, async (req, res) => {
  const { currentPassword, newPassword } = req.body as { currentPassword?: string; newPassword?: string };
  if (!currentPassword || !newPassword) {
    res.status(400).json({ error: "currentPassword and newPassword are required" });
    return;
  }
  if (newPassword.length < MIN_PASSWORD_LENGTH) {
    res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
    return;
  }
  const user = await changePassword(req.authUser!.userId, currentPassword, newPassword);
  if (!user) {
    res.status(400).json({ error: "Your current password isn't right." });
    return;
  }
  notePasswordVersion(user._id, user.passwordVersion ?? 0);
  res.json({ token: signToken(user) });
});

router.get("/me", requireAuth, async (req, res) => {
  const user = await getUserById(req.authUser!.userId);
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  res.json({
    userId: user._id,
    email: user.email,
    name: user.name,
    avatarUrl: user.avatarUrl,
    isAdmin: isAdminEmail(user.email),
    // Audio/subtitle languages to start every title in (null: never set).
    languages: user.languages ?? null,
    // Genres, languages and services they picked (null: never asked, so the apps ask).
    taste: user.taste ?? null,
    // Kids mode: the oldest age certificate this account may see (null: no limit).
    ageLimit: user.ageLimit ?? null,
  });
});

/** Sets the account's age limit (7, 12 or 15) or lifts it (null) — kids mode, lib/ageLimit.ts. It
 * takes the account's password either way, so whoever is using a limited account can't lift it.
 * The admin account has none: it's the one that curates the library. */
router.put("/me/age-limit", requireAuth, passwordChangeLimit, async (req, res) => {
  const { ageLimit, password } = req.body as { ageLimit?: unknown; password?: string };
  if (ageLimit !== null && !isAgeLimit(ageLimit)) {
    res.status(400).json({ error: "ageLimit is 7, 12, 15 or null" });
    return;
  }
  const user = await getUserById(req.authUser!.userId);
  if (!user || isAdminEmail(user.email)) {
    res.status(400).json({ error: "The admin account can't have an age limit." });
    return;
  }
  if (!password || !(await verifyPassword(user, password))) {
    res.status(400).json({ error: "That password isn't right." });
    return;
  }
  await setAgeLimit(user._id, ageLimit);
  forgetAccount(user._id);
  res.json({ ageLimit });
});

/** Saves the viewer's taste (lib/taste.ts). Skipping the question saves empty lists. */
router.put("/me/taste", requireAuth, async (req, res) => {
  const taste = parseTaste(req.body);
  if (typeof taste === "string") {
    res.status(400).json({ error: taste });
    return;
  }
  res.json({ taste: await setTaste(req.authUser!.userId, taste) });
});

/** Saves (or, with `null`, clears) the viewer's language preferences. */
router.put("/me/languages", requireAuth, async (req, res) => {
  const body = req.body as { languages?: unknown };
  if (body?.languages === null) {
    await setLanguagePrefs(req.authUser!.userId, null);
    res.json({ languages: null });
    return;
  }
  const prefs = parseLanguagePrefs(body?.languages);
  if (typeof prefs === "string") {
    res.status(400).json({ error: prefs });
    return;
  }
  await setLanguagePrefs(req.authUser!.userId, prefs);
  res.json({ languages: prefs });
});

// TV pairing-code login — a TV isn't logged in yet, so it shows a short human-typeable code (and a
// QR code encoding a claim URL) instead of a password field; a phone/browser that's already logged
// in claims it, and the TV polls until claimed. See lib/devicePairings.ts.
router.post("/pair/start", async (_req, res) => {
  const { code, expiresAt } = await startPairing();
  res.json({ code, expiresAt: expiresAt.toISOString() });
});

router.post("/pair/claim", requireAuth, async (req, res) => {
  const { code } = req.body as { code?: string };
  if (!code) {
    res.status(400).json({ error: "code is required" });
    return;
  }
  const claimed = await claimPairing(code.trim().toUpperCase(), req.authUser!.userId);
  if (!claimed) {
    res.status(404).json({ error: "Invalid or expired code" });
    return;
  }
  res.json({ ok: true });
});

router.get("/pair/poll/:code", async (req, res) => {
  const result = await pollAndConsumePairing(req.params.code.trim().toUpperCase());
  if (result.status === "not_found") {
    res.status(404).json({ error: "Invalid or expired code" });
    return;
  }
  if (result.status === "pending") {
    res.json({ status: "pending" });
    return;
  }
  const user = await getUserById(result.userId);
  if (!user) {
    res.status(404).json({ error: "Account no longer exists" });
    return;
  }
  res.json({ status: "claimed", token: signToken(user) });
});

export default router;
