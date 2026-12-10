import { createCipheriv, randomBytes, randomUUID, type Cipher } from "node:crypto";
import { stat } from "node:fs/promises";
import { getCatalogVideo } from "./catalogVideos";
import { getDb } from "./mongodb";
import { renditionFilePath } from "./renditions";
import { seal, unseal } from "./secretBox";
import { videoAllowed } from "./ageLimit";

/**
 * Downloads for watching offline, in the apps (Android and Windows), of the library's own files
 * only — never another source's.
 *
 * A downloaded film is never a plain video file on the device. Each download gets its own random
 * key; the server encrypts the bytes as it sends them (AES-256-CTR, so a download can resume from
 * any byte and the player can seek anywhere), and the app keeps them encrypted, decrypting only
 * into its own player (apps/mobile/lib/services/downloads/). Nothing else on the device can play
 * them. The key lives in the app's secure storage, sealed here at rest (lib/secretBox.ts) so a
 * download can resume.
 *
 * Like Netflix's, a download comes with a licence: valid for LICENSE_DAYS, renewed whenever the app
 * is online. A video unpublished or removed from the library, or one an age limit no longer allows,
 * isn't renewed and the app deletes it. Without the network the licence runs out and the video
 * waits until the app can renew it. This is the app's own protection, not hardware DRM (Widevine
 * would need a licence server): it stops a download being copied off and played elsewhere, not a
 * determined attempt to pull the key out of the app.
 */

const LICENSE_DAYS = 30;
/** Per device, like Netflix's per-device cap: delete one to download another. */
export const MAX_PER_DEVICE = 25;

export type DownloadQuality = "original" | `${number}`;

type DownloadDoc = {
  _id: string;
  userId: string;
  deviceId: string;
  fileId: string;
  quality: DownloadQuality;
  /** The content key, sealed. */
  key: string;
  /** The counter the encryption starts at, base64. */
  iv: string;
  bytes: number | null;
  createdAt: Date;
  licensedUntil: Date;
};

export type DownloadOption = { quality: DownloadQuality; label: string; bytes: number | null };

export type DownloadGrant = {
  id: string;
  fileId: string;
  quality: DownloadQuality;
  key: string;
  iv: string;
  bytes: number | null;
  licensedUntil: string;
};

export class DownloadError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function collection() {
  return (await getDb()).collection<DownloadDoc>("downloads");
}

let indexed: Promise<unknown> | null = null;
async function col() {
  const c = await collection();
  indexed ??= c.createIndex({ userId: 1, deviceId: 1 }).catch(() => {});
  return c;
}

const licenseEnd = () => new Date(Date.now() + LICENSE_DAYS * 86_400_000);

/** Which versions of a library video can be downloaded: the file itself, and any smaller version the
 * admin has had made (lib/renditions.ts). Null when it isn't a published library video. */
export async function downloadOptions(fileId: string): Promise<DownloadOption[] | null> {
  const video = await getCatalogVideo(fileId);
  if (!video || video.status !== "published") return null;
  const options: DownloadOption[] = [{ quality: "original", label: "Original", bytes: video.sizeBytes ?? null }];
  const heights = Object.entries(video.renditions ?? {})
    .filter(([, r]) => r?.status === "done")
    .map(([h]) => Number(h))
    .filter((h) => Number.isFinite(h))
    .sort((a, b) => b - a);
  for (const height of heights) {
    const bytes = await stat(renditionFilePath(fileId, height)).then((s) => s.size).catch(() => null);
    if (bytes != null) options.push({ quality: `${height}`, label: `${height}p`, bytes });
  }
  return options;
}

export async function grantDownload(
  user: { userId: string; ageLimit: number | null },
  deviceId: string,
  fileId: string,
  quality: DownloadQuality,
): Promise<DownloadGrant> {
  if (!(await videoAllowed(user.ageLimit, fileId))) throw new DownloadError("This account's age limit doesn't allow it.", 403);
  const option = (await downloadOptions(fileId))?.find((o) => o.quality === quality);
  if (!option) throw new DownloadError("That can't be downloaded.", 404);
  const c = await col();
  // The same video in the same quality on the same device is one download: asked for again (an
  // app that lost track of it), it's that one again.
  const existing = await c.findOne({ userId: user.userId, deviceId, fileId, quality });
  if (existing) {
    const key = unseal(existing.key);
    if (key) {
      const licensedUntil = licenseEnd();
      await c.updateOne({ _id: existing._id }, { $set: { licensedUntil } });
      return { id: existing._id, fileId, quality, key, iv: existing.iv, bytes: existing.bytes, licensedUntil: licensedUntil.toISOString() };
    }
    await c.deleteOne({ _id: existing._id });
  }
  if ((await c.countDocuments({ userId: user.userId, deviceId })) >= MAX_PER_DEVICE) {
    throw new DownloadError(`You have ${MAX_PER_DEVICE} downloads on this device. Delete one to download another.`, 409);
  }
  const key = randomBytes(32).toString("base64");
  const doc: DownloadDoc = {
    _id: randomUUID(),
    userId: user.userId,
    deviceId,
    fileId,
    quality,
    key: seal(key),
    iv: randomBytes(16).toString("base64"),
    bytes: option.bytes,
    createdAt: new Date(),
    licensedUntil: licenseEnd(),
  };
  await c.insertOne(doc);
  return { id: doc._id, fileId, quality, key, iv: doc.iv, bytes: doc.bytes, licensedUntil: doc.licensedUntil.toISOString() };
}

/** A viewer's own download, with its key, while its licence runs. */
export async function openDownload(userId: string, id: string) {
  const doc = await (await col()).findOne({ _id: id, userId });
  if (!doc) return null;
  const key = unseal(doc.key);
  if (!key || doc.licensedUntil.getTime() < Date.now()) return null;
  return { fileId: doc.fileId, quality: doc.quality, key: Buffer.from(key, "base64"), iv: Buffer.from(doc.iv, "base64") };
}

/** AES-256-CTR from byte `offset` on: the counter is the starting one plus the block number, as the
 * app's player works it out when it reads (services/downloads/ctr.dart). */
export function cipherAt(key: Buffer, iv: Buffer, offset: number): Cipher {
  const block = BigInt(Math.floor(offset / 16));
  const counter = (BigInt(`0x${iv.toString("hex")}`) + block) & ((1n << 128n) - 1n);
  const cipher = createCipheriv("aes-256-ctr", key, Buffer.from(counter.toString(16).padStart(32, "0"), "hex"));
  const skip = offset % 16;
  if (skip) cipher.update(Buffer.alloc(skip));
  return cipher;
}

export type Renewal = {
  licenses: { id: string; licensedUntil: string }[];
  gone: { id: string; reason: "removed" | "ageLimited" | "unknown" }[];
};

/** Renews the licences of a device's downloads. One the library no longer has, or the account's age
 * limit no longer allows, is gone: the app deletes it. */
export async function renewDownloads(user: { userId: string; ageLimit: number | null }, deviceId: string, ids: string[]): Promise<Renewal> {
  const c = await col();
  const docs = await c.find({ userId: user.userId, deviceId, _id: { $in: ids } }).toArray();
  const result: Renewal = { licenses: [], gone: [] };
  const known = new Set(docs.map((d) => d._id));
  for (const id of ids) if (!known.has(id)) result.gone.push({ id, reason: "unknown" });
  const until = licenseEnd();
  for (const doc of docs) {
    const video = await getCatalogVideo(doc.fileId);
    const reason = !video || video.status !== "published" ? "removed" : !(await videoAllowed(user.ageLimit, doc.fileId)) ? "ageLimited" : null;
    if (reason) {
      await c.deleteOne({ _id: doc._id });
      result.gone.push({ id: doc._id, reason });
      continue;
    }
    await c.updateOne({ _id: doc._id }, { $set: { licensedUntil: until } });
    result.licenses.push({ id: doc._id, licensedUntil: until.toISOString() });
  }
  return result;
}

export async function deleteDownload(userId: string, id: string): Promise<boolean> {
  const { deletedCount } = await (await col()).deleteOne({ _id: id, userId });
  return deletedCount > 0;
}
