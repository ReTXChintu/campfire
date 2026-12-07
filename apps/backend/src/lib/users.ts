import bcrypt from "bcryptjs";
import { isAdminEmail } from "./admin";
import { getDb } from "./mongodb";
import type { LanguagePrefs } from "./mediaTracks";
import type { Taste } from "./taste";

export type UserDoc = {
  _id: string; // email, lowercased — the only user identity now that Google login is gone
  email: string;
  passwordHash: string;
  name: string | null;
  avatarUrl: string | null;
  // The audio/subtitle languages this viewer wants every title to start in (lib/mediaTracks.ts).
  languages?: LanguagePrefs | null;
  // Genres, languages and services they picked (lib/taste.ts); absent until they've been asked.
  taste?: Taste | null;
  // Goes up by one whenever the password changes. Sign-in tokens carry the number they were made
  // under (middleware/auth.ts), so changing a password signs every other device out.
  passwordVersion?: number;
  // Kids mode (lib/ageLimit.ts): the oldest age certificate this account may see. Absent: no limit.
  ageLimit?: number | null;
  createdAt: Date;
  updatedAt: Date;
};

async function collection() {
  const db = await getDb();
  return db.collection<UserDoc>("users");
}

export async function getUserById(userId: string): Promise<UserDoc | null> {
  const col = await collection();
  return col.findOne({ _id: userId });
}

export async function getUserByEmail(email: string): Promise<UserDoc | null> {
  const col = await collection();
  return col.findOne({ _id: email.toLowerCase() });
}

/**
 * The one admin account's credentials live in apps/backend/.env and are (re-)synced into Mongo on
 * every startup, so editing ADMIN_PASSWORD and restarting is how you change the password.
 * "Seeding" rather than a one-time insert on purpose: this keeps the DB in sync with .env rather
 * than letting them silently drift apart. Everyone else signs up for their own account (see
 * createUser) — isAdminEmail() only ever matches this one seeded email, regardless of who else
 * signs up.
 */
export async function seedAdminUser(email: string, password: string): Promise<void> {
  const col = await collection();
  const id = email.toLowerCase();
  const now = new Date();
  const passwordHash = await bcrypt.hash(password, 12);

  await col.updateOne(
    { _id: id },
    {
      $set: { email: id, passwordHash, updatedAt: now },
      $setOnInsert: { _id: id, name: null, avatarUrl: null, createdAt: now },
    },
    { upsert: true },
  );
}

export class EmailAlreadyRegisteredError extends Error {
  constructor() {
    super("An account with this email already exists");
  }
}

/** Open signup — no invite code, matches the old "any Google account can sign in" behavior, just
 * with a password instead of an OAuth handshake. Never grants admin (see seedAdminUser above). */
export async function createUser(input: {
  email: string;
  password: string;
  name: string | null;
}): Promise<UserDoc> {
  const col = await collection();
  const id = input.email.toLowerCase();
  const now = new Date();
  const passwordHash = await bcrypt.hash(input.password, 12);

  try {
    await col.insertOne({
      _id: id,
      email: id,
      passwordHash,
      name: input.name,
      avatarUrl: null,
      createdAt: now,
      updatedAt: now,
    });
  } catch (error) {
    // Mongo duplicate-key error on the _id (email) — someone already has this account.
    if (error instanceof Error && "code" in error && (error as { code?: number }).code === 11000) {
      throw new EmailAlreadyRegisteredError();
    }
    throw error;
  }

  return (await col.findOne({ _id: id }))!;
}

export async function verifyPassword(user: UserDoc, password: string): Promise<boolean> {
  return bcrypt.compare(password, user.passwordHash);
}

/** Sets a new password and signs every existing token out (passwordVersion). The admin account is
 * refused: its password only ever comes from ADMIN_PASSWORD in .env. Returns the updated user, or
 * null for the admin and for an unknown email alike. Callers prove who's asking first: a reset
 * code (lib/passwordResets.ts) or the current password (changePassword). */
export async function setPassword(email: string, newPassword: string): Promise<UserDoc | null> {
  const col = await collection();
  const id = email.toLowerCase();
  const passwordHash = await bcrypt.hash(newPassword, 12);
  if (isAdminEmail(id)) return null;
  return col.findOneAndUpdate(
    { _id: id },
    { $set: { passwordHash, updatedAt: new Date() }, $inc: { passwordVersion: 1 } },
    { returnDocument: "after" },
  );
}

/** A signed-in viewer changing their own password: the current one has to be right. */
export async function changePassword(userId: string, currentPassword: string, newPassword: string): Promise<UserDoc | null> {
  const user = await getUserById(userId);
  if (!user || isAdminEmail(user.email)) return null;
  if (!(await verifyPassword(user, currentPassword))) return null;
  return setPassword(user.email, newPassword);
}

/** Sets or lifts the account's age limit (lib/ageLimit.ts). The caller has checked the password. */
export async function setAgeLimit(userId: string, ageLimit: number | null): Promise<void> {
  const col = await collection();
  await col.updateOne({ _id: userId }, { $set: { ageLimit, updatedAt: new Date() } });
}

export async function setLanguagePrefs(userId: string, languages: LanguagePrefs | null): Promise<void> {
  const col = await collection();
  await col.updateOne({ _id: userId }, { $set: { languages, updatedAt: new Date() } });
}

/** Saves the viewer's taste; empty lists are a real answer ("asked, nothing picked"). */
export async function setTaste(userId: string, taste: Omit<Taste, "at">): Promise<Taste> {
  const saved: Taste = { ...taste, at: new Date() };
  const col = await collection();
  await col.updateOne({ _id: userId }, { $set: { taste: saved, updatedAt: new Date() } });
  return saved;
}
