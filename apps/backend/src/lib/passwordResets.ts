import { createHash, randomInt } from "node:crypto";
import { isAdminEmail } from "./admin";
import { getDb } from "./mongodb";
import { mailConfigured, sendMail } from "./mailer";
import { getUserByEmail } from "./users";

/**
 * Password resets by one-time code. A reset used to need only an email address, which let anyone
 * who knew a viewer's email take their account. Now the viewer asks for a reset and has to enter a
 * six-digit code, which reaches them one of two ways:
 *
 *  - by email, when the backend has mail (lib/mailer.ts) — good for 15 minutes;
 *  - else from the admin, who sees the request in the admin panel and makes a code to pass on
 *    in person — good for a day.
 *
 * Only a hash of the code is kept, five wrong guesses use a code up, and the admin account still
 * can't be reset at all (its password comes from .env). Nothing here says whether an email has an
 * account: asking for a reset always gets the same answer.
 */
export type PasswordResetDoc = {
  _id: string; // the account's email, lowercased: one open reset per account
  requestedAt: Date;
  codeHash: string | null; // null: asked for, the admin hasn't made a code yet
  expiresAt: Date | null;
  attempts: number;
};

const EMAIL_CODE_MS = 15 * 60_000;
const ADMIN_CODE_MS = 24 * 60 * 60_000;
const REQUEST_KEPT_MS = 7 * 24 * 60 * 60_000;
const MAX_ATTEMPTS = 5;

async function resets() {
  return (await getDb()).collection<PasswordResetDoc>("passwordResets");
}

function hashCode(email: string, code: string): string {
  return createHash("sha256").update(`${email}:${code}`).digest("hex");
}

function newCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export type ResetVia = "email" | "admin";

/** How a reset code reaches a viewer on this server. */
export function resetVia(): ResetVia {
  return mailConfigured() ? "email" : "admin";
}

/** Starts a reset for `email` if it has an account that can be reset. Never says whether it did. */
export async function requestPasswordReset(email: string): Promise<void> {
  const id = email.trim().toLowerCase();
  if (isAdminEmail(id)) return;
  const user = await getUserByEmail(id);
  if (!user) return;
  const col = await resets();
  const now = new Date();
  if (resetVia() === "email") {
    const code = newCode();
    await col.updateOne(
      { _id: id },
      { $set: { requestedAt: now, codeHash: hashCode(id, code), expiresAt: new Date(now.getTime() + EMAIL_CODE_MS), attempts: 0 } },
      { upsert: true },
    );
    await sendMail(
      id,
      "Your Campfire reset code",
      `Your Campfire password reset code is ${code}\n\nIt works for 15 minutes. If you didn't ask for it, ignore this message: your password hasn't changed.`,
    );
    return;
  }
  // Asking again keeps a code the admin has already made.
  await col.updateOne(
    { _id: id },
    { $set: { requestedAt: now }, $setOnInsert: { codeHash: null, expiresAt: null, attempts: 0 } },
    { upsert: true },
  );
}

/** Uses up a code: true when `code` is the live one for `email`. A right code is single-use. */
export async function consumeResetCode(email: string, code: string): Promise<boolean> {
  const id = email.trim().toLowerCase();
  const col = await resets();
  const doc = await col.findOne({ _id: id });
  if (!doc?.codeHash || !doc.expiresAt || doc.expiresAt.getTime() < Date.now() || doc.attempts >= MAX_ATTEMPTS) {
    return false;
  }
  if (doc.codeHash !== hashCode(id, code.trim())) {
    await col.updateOne({ _id: id }, { $inc: { attempts: 1 } });
    return false;
  }
  await col.deleteOne({ _id: id });
  return true;
}

export type PendingReset = { email: string; name: string | null; requestedAt: string; codeExpiresAt: string | null };

/** The resets waiting on the admin (admin-code servers only), newest first. */
export async function listPendingResets(): Promise<PendingReset[]> {
  const col = await resets();
  const docs = await col
    .find({ requestedAt: { $gt: new Date(Date.now() - REQUEST_KEPT_MS) } })
    .sort({ requestedAt: -1 })
    .limit(50)
    .toArray();
  const out: PendingReset[] = [];
  for (const doc of docs) {
    const user = await getUserByEmail(doc._id);
    if (!user) continue;
    const live = doc.codeHash && doc.expiresAt && doc.expiresAt.getTime() > Date.now() && doc.attempts < MAX_ATTEMPTS;
    out.push({
      email: doc._id,
      name: user.name,
      requestedAt: doc.requestedAt.toISOString(),
      codeExpiresAt: live ? doc.expiresAt!.toISOString() : null,
    });
  }
  return out;
}

/** The admin makes (or remakes) the code for a waiting reset. Shown once; only its hash is kept. */
export async function makeAdminResetCode(email: string): Promise<{ code: string; expiresAt: string } | null> {
  const id = email.trim().toLowerCase();
  if (isAdminEmail(id) || !(await getUserByEmail(id))) return null;
  const code = newCode();
  const expiresAt = new Date(Date.now() + ADMIN_CODE_MS);
  await (await resets()).updateOne(
    { _id: id },
    { $set: { codeHash: hashCode(id, code), expiresAt, attempts: 0 }, $setOnInsert: { requestedAt: new Date() } },
    { upsert: true },
  );
  return { code, expiresAt: expiresAt.toISOString() };
}

export async function dismissReset(email: string): Promise<void> {
  await (await resets()).deleteOne({ _id: email.trim().toLowerCase() });
}
