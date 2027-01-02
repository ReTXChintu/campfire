import jwt from "jsonwebtoken";
import { env } from "../config/env";
import { getFileMeta, serviceAccountEmail, trashDriveFile } from "./drive";
import { getDb } from "./mongodb";
import { seal, unseal } from "./secretBox";

/**
 * The admin's own Google Drive, where uploads are saved.
 *
 * The service account that reads the library has no storage of its own, so a file has to be made by
 * the person whose Drive it goes into: the admin signs in to Google once, through an OAuth client
 * they made themselves (its ID and secret are typed into admin Settings). The one permission asked
 * for is `drive.file`, which only reaches files this app made; the library folder itself can't even
 * be seen with it. So uploads go in a folder of their own, shared with the service account, and the
 * scan reads the two as one library (lib/catalogScan.ts).
 */

const SCOPE = "https://www.googleapis.com/auth/drive.file";
const FOLDER_NAME = "Campfire uploads";
const FOLDER_TYPE = "application/vnd.google-apps.folder";

/** Something the admin can put right; its message is shown as it is. */
export class UploadError extends Error {}

type OwnerDoc = {
  _id: "owner";
  clientId: string;
  clientSecret: string; // sealed
  refreshToken: string | null; // sealed; null until connected, and after Google takes it back
  account: string | null;
  folderId: string | null;
  /** Folders uploads went to before (another Google account, or one deleted): still in the library. */
  pastFolderIds: string[];
  connectedAt: Date | null;
  /** Google stopped accepting the sign-in. */
  expired: boolean;
};

async function collection() {
  return (await getDb()).collection<OwnerDoc>("uploadDrive");
}

const getOwner = async () => (await collection()).findOne({ _id: "owner" });

/** What a scan reads besides the library folder. */
export async function uploadFolderIds(): Promise<string[]> {
  const owner = await getOwner();
  return [...new Set([owner?.folderId, ...(owner?.pastFolderIds ?? [])].filter((id): id is string => !!id))];
}

// ---- Signing in -------------------------------------------------------------------------------

const google = () => env.googleApiBase;
const tokenUrl = () => (env.googleApiStandIn ? `${google()}/token` : "https://oauth2.googleapis.com/token");
const revokeUrl = () => (env.googleApiStandIn ? `${google()}/revoke` : "https://oauth2.googleapis.com/revoke");

export async function saveClient(clientId: unknown, clientSecret: unknown): Promise<void> {
  const id = typeof clientId === "string" ? clientId.trim() : "";
  const secret = typeof clientSecret === "string" ? clientSecret.trim() : "";
  if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id)) {
    throw new UploadError("That isn't a client ID. It ends in .apps.googleusercontent.com");
  }
  const owner = await getOwner();
  if (!secret && owner?.clientId !== id) throw new UploadError("Enter the client secret too");
  // Another client can't use the sign-in the last one was given.
  const signedOut = owner && owner.clientId !== id ? { refreshToken: null, connectedAt: null, expired: false } : {};
  await (await collection()).updateOne(
    { _id: "owner" },
    {
      $set: { clientId: id, ...(secret ? { clientSecret: seal(secret) } : {}), ...signedOut },
      $setOnInsert: { account: null, folderId: null, pastFolderIds: [], ...(owner ? {} : { refreshToken: null, connectedAt: null, expired: false }) },
    },
    { upsert: true },
  );
  access = null;
}

type State = { purpose: "upload-drive"; redirectUri: string; back: string };

/** Where to send the admin to sign in to Google. `redirectUri` is this API's own address as the page
 * reaches it, which Google checks against the ones the client lists. */
export async function signInUrl(redirectUri: string, back: string): Promise<string> {
  const owner = await getOwner();
  if (!owner) throw new UploadError("Save the client ID and secret first");
  if (!/^https?:\/\/[^/]+\/api\/admin\/drive\/callback$/.test(redirectUri)) throw new UploadError("That isn't Campfire's address");
  const state = jwt.sign({ purpose: "upload-drive", redirectUri, back } satisfies State, env.authJwtSecret, { expiresIn: "15m" });
  const query = new URLSearchParams({
    client_id: owner.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: SCOPE,
    // A sign-in that lasts: Google only gives one when it's asked for and agreed to each time.
    access_type: "offline",
    prompt: "consent select_account",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${query}`;
}

export function readState(raw: unknown): State | null {
  try {
    const state = jwt.verify(String(raw), env.authJwtSecret) as State;
    return state.purpose === "upload-drive" ? state : null;
  } catch {
    return null;
  }
}

type TokenAnswer = { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string };

async function askForToken(body: Record<string, string>): Promise<TokenAnswer> {
  const res = await fetch(tokenUrl(), { method: "POST", body: new URLSearchParams(body), signal: AbortSignal.timeout(20_000) });
  const answer = (await res.json().catch(() => ({}))) as TokenAnswer;
  return res.ok ? answer : { error: answer.error ?? `HTTP ${res.status}` };
}

/** Google sent the admin back with a code: keep the sign-in, and make the folder uploads go in. */
export async function finishSignIn(code: string, redirectUri: string): Promise<void> {
  const owner = await getOwner();
  const secret = owner && unseal(owner.clientSecret);
  if (!owner || !secret) throw new UploadError("Enter the client ID and secret again");
  const answer = await askForToken({
    grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: owner.clientId, client_secret: secret,
  });
  if (answer.error === "invalid_client") throw new UploadError("Google didn't accept the client secret. Paste it again");
  if (!answer.access_token || !answer.refresh_token) throw new UploadError("Google didn't finish signing in. Try again");
  // Google lets people untick a permission on its page.
  if (!answer.scope?.split(" ").includes(SCOPE)) throw new UploadError("Campfire needs the Drive permission. Connect again and leave it ticked");
  await (await collection()).updateOne(
    { _id: "owner" },
    { $set: { refreshToken: seal(answer.refresh_token), connectedAt: new Date(), expired: false } },
  );
  access = { token: answer.access_token, until: Date.now() + (answer.expires_in ?? 3600) * 1000 - 60_000 };
  const about = await ownerJson<About>("/drive/v3/about?fields=user(emailAddress),storageQuota(limit,usage)");
  await (await collection()).updateOne({ _id: "owner" }, { $set: { account: about.user?.emailAddress ?? null } });
  await uploadFolder();
}

export async function disconnect(): Promise<void> {
  const owner = await getOwner();
  const token = owner?.refreshToken && unseal(owner.refreshToken);
  if (token) await fetch(revokeUrl(), { method: "POST", body: new URLSearchParams({ token }), signal: AbortSignal.timeout(10_000) }).catch(() => {});
  await (await collection()).updateOne({ _id: "owner" }, { $set: { refreshToken: null, connectedAt: null, expired: false } });
  access = null;
}

let access: { token: string; until: number } | null = null;
let refreshing: Promise<string> | null = null;

async function accessToken(): Promise<string> {
  if (access && access.until > Date.now()) return access.token;
  refreshing ??= (async () => {
    const owner = await getOwner();
    const refresh = owner?.refreshToken && unseal(owner.refreshToken);
    const secret = owner && unseal(owner.clientSecret);
    if (!owner || !refresh || !secret) throw new UploadError("Connect Google Drive in Settings first");
    const answer = await askForToken({ grant_type: "refresh_token", refresh_token: refresh, client_id: owner.clientId, client_secret: secret });
    if (answer.error === "invalid_grant" || answer.error === "invalid_client" || answer.error === "unauthorized_client") {
      await (await collection()).updateOne({ _id: "owner" }, { $set: { expired: true } });
      throw new UploadError("Google has signed Campfire out. Connect Google Drive again in Settings");
    }
    if (!answer.access_token) throw new UploadError("Google isn't answering. Try again in a minute");
    access = { token: answer.access_token, until: Date.now() + (answer.expires_in ?? 3600) * 1000 - 60_000 };
    return access.token;
  })().finally(() => (refreshing = null));
  return refreshing;
}

// ---- Asking Drive -----------------------------------------------------------------------------

async function ownerFetch(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${google()}${path}`, {
      method: init.method ?? "GET",
      headers: {
        Authorization: `Bearer ${await accessToken()}`,
        ...(init.body !== undefined ? { "Content-Type": "application/json; charset=UTF-8" } : {}),
        ...init.headers,
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(30_000),
    }).catch((error) => {
      if (attempt >= 3) throw new UploadError("Google Drive isn't answering. Try again in a minute");
      console.error("[upload-drive]", error instanceof Error ? error.message : error);
      return null;
    });
    if (res?.status === 401 && attempt < 3) access = null;
    else if (res && (attempt >= 3 || (res.status !== 429 && res.status < 500))) return res;
    await new Promise((r) => setTimeout(r, attempt * 500));
  }
}

async function ownerJson<T>(path: string, init?: Parameters<typeof ownerFetch>[1]): Promise<T> {
  const res = await ownerFetch(path, init);
  if (res.ok) return (await res.json()) as T;
  const body = (await res.json().catch(() => null)) as { error?: { message?: string; errors?: { reason?: string }[] } } | null;
  const reason = body?.error?.errors?.[0]?.reason;
  console.error(`[upload-drive] ${init?.method ?? "GET"} ${path.split("?")[0]}: ${res.status} ${reason ?? ""} ${body?.error?.message ?? ""}`);
  if (reason === "storageQuotaExceeded") throw new UploadError("Your Google Drive is full");
  if (reason === "accessNotConfigured") throw new UploadError("Turn on the Google Drive API in your Google project, then try again");
  throw new UploadError("Google Drive refused that. Try again, or connect it again in Settings");
}

type About = { user?: { emailAddress?: string }; storageQuota?: { limit?: string; usage?: string } };

export type DriveStatus = {
  clientId: string | null;
  connected: boolean;
  account: string | null;
  folder: string | null;
  /** Bytes; null with no limit, or when Google isn't answering. */
  free: number | null;
  total: number | null;
  problem: string | null;
};

export async function driveStatus(): Promise<DriveStatus> {
  const owner = await getOwner();
  const status: DriveStatus = {
    clientId: owner?.clientId ?? null, connected: !!owner?.refreshToken && !owner.expired, account: owner?.account ?? null,
    folder: owner?.folderId ? FOLDER_NAME : null, free: null, total: null, problem: null,
  };
  if (owner?.expired) status.problem = "Google has signed Campfire out. Connect again.";
  if (!status.connected) return status;
  try {
    const { storageQuota: q } = await ownerJson<About>("/drive/v3/about?fields=user(emailAddress),storageQuota(limit,usage)");
    if (q?.limit) {
      status.total = Number(q.limit);
      status.free = Math.max(0, status.total - Number(q.usage ?? 0));
    }
  } catch (error) {
    status.problem = error instanceof Error ? error.message : "Google Drive isn't answering";
    status.connected = !(await getOwner())?.expired;
  }
  return status;
}

type DriveFile = { id: string; name?: string; trashed?: boolean; size?: string; md5Checksum?: string; mimeType?: string; properties?: Record<string, string> };

export async function makeFolder(name: string, parent: string | null, properties: Record<string, string> = {}): Promise<string> {
  const made = await ownerJson<DriveFile>("/drive/v3/files?fields=id", {
    method: "POST",
    body: { name, mimeType: FOLDER_TYPE, properties, ...(parent ? { parents: [parent] } : {}) },
  });
  return made.id;
}

const quoted = (s: string) => `'${s.replace(/[\\']/g, "\\$&")}'`;

/** A folder in `parent` made for this (see lib/uploads.ts), or null. */
export async function findFolder(parent: string, key: string, value: string): Promise<DriveFile | null> {
  const q = `${quoted(parent)} in parents and trashed = false and mimeType = '${FOLDER_TYPE}' and properties has { key=${quoted(key)} and value=${quoted(value)} }`;
  const found = await ownerJson<{ files?: DriveFile[] }>(`/drive/v3/files?${new URLSearchParams({ q, fields: "files(id,name,properties)", pageSize: "1" })}`);
  return found.files?.[0] ?? null;
}

export const setProperties = (id: string, properties: Record<string, string | null>) =>
  ownerJson(`/drive/v3/files/${id}?fields=id`, { method: "PATCH", body: { properties } });

/** The folder uploads go in, made (or made again) when it isn't there. */
export async function uploadFolder(): Promise<string> {
  const owner = await getOwner();
  let past: string | null = null;
  if (owner?.folderId) {
    const res = await ownerFetch(`/drive/v3/files/${owner.folderId}?fields=id,trashed`);
    if (res.ok && !((await res.json()) as DriveFile).trashed) return owner.folderId;
    if (!res.ok && res.status !== 404) throw new UploadError("Google Drive isn't answering. Try again in a minute");
    // Not there for this Google account. Another one's may still be, and the library still has it;
    // one that's gone must not be: a scan that can't read a folder removes nothing.
    if (!res.ok && (await getFileMeta(owner.folderId).catch(() => null))) past = owner.folderId;
  }
  const folderId = await makeFolder(FOLDER_NAME, null);
  // The library is read by the service account.
  await ownerJson(`/drive/v3/files/${folderId}/permissions?sendNotificationEmail=false&fields=id`, {
    method: "POST",
    body: { role: "reader", type: "user", emailAddress: serviceAccountEmail() },
  });
  await (await collection()).updateOne(
    { _id: "owner" },
    { $set: { folderId }, ...(past ? { $addToSet: { pastFolderIds: past } } : {}) },
  );
  return folderId;
}

// ---- Sending a file ---------------------------------------------------------------------------

/** Opens an upload the browser sends straight to Google: the address takes the bytes without any
 * sign-in, for a week, and only from a page at `origin`. */
export async function openSession(file: { name: string; mimeType: string; size: number; parent: string }, origin: string): Promise<string> {
  const res = await ownerFetch("/upload/drive/v3/files?uploadType=resumable&fields=id", {
    method: "POST",
    body: { name: file.name, mimeType: file.mimeType, parents: [file.parent] },
    headers: { Origin: origin, "X-Upload-Content-Type": file.mimeType, "X-Upload-Content-Length": String(file.size) },
  });
  const url = res.headers.get("location");
  if (res.ok && url) return url;
  const said = await res.text().catch(() => "");
  console.error(`[upload-drive] opening an upload: ${res.status} ${said.slice(0, 300)}`);
  throw new UploadError(/storageQuotaExceeded/.test(said) ? "Your Google Drive is full" : "Google Drive wouldn't start the upload. Try again");
}

/** How far an upload has got; null when Google has dropped it. */
export async function sessionState(url: string, size: number): Promise<{ received: number; fileId: string | null } | null> {
  const res = await fetch(url, { method: "PUT", headers: { "Content-Range": `bytes */${size}`, "Content-Length": "0" }, signal: AbortSignal.timeout(30_000) }).catch(() => {
    throw new UploadError("Google Drive isn't answering. Try again in a minute");
  });
  if (res.status === 308) {
    const end = res.headers.get("range")?.match(/-(\d+)$/)?.[1];
    return { received: end ? Number(end) + 1 : 0, fileId: null };
  }
  if (res.ok) return { received: size, fileId: ((await res.json()) as DriveFile).id };
  if (res.status >= 500 || res.status === 429) throw new UploadError("Google Drive isn't answering. Try again in a minute");
  return null;
}

export const dropSession = (url: string) => fetch(url, { method: "DELETE", signal: AbortSignal.timeout(10_000) }).catch(() => {});

/** What Drive says it has: it works out the MD5 itself, from the bytes it kept. */
export async function savedFile(id: string): Promise<{ size: number; md5: string | null; mimeType: string; name: string }> {
  for (let attempt = 1; ; attempt++) {
    const file = await ownerJson<DriveFile>(`/drive/v3/files/${id}?fields=id,name,size,md5Checksum,mimeType`);
    if (file.md5Checksum || attempt >= 6) {
      return { size: Number(file.size ?? 0), md5: file.md5Checksum ?? null, mimeType: file.mimeType ?? "video/x-matroska", name: file.name ?? "" };
    }
    await new Promise((r) => setTimeout(r, attempt * 1000));
  }
}

/** To the trash, where it can be got back for 30 days: as its owner when it was uploaded here, else
 * as the service account (which only may when the library folder's owner lets it). */
export async function trashLibraryFile(fileId: string): Promise<void> {
  if ((await getOwner())?.refreshToken) {
    const res = await ownerFetch(`/drive/v3/files/${fileId}?fields=id`, { method: "PATCH", body: { trashed: true } }).catch(() => null);
    if (res?.ok) return;
  }
  await trashDriveFile(fileId);
}
