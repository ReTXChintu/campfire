// End-to-end check of downloads for watching offline (lib/downloads.ts, routes/downloads.ts): what can
// be downloaded, the encryption (checked against NIST's AES-256-CTR vectors and by decrypting what's
// sent, from the start and from the middle), licences and their renewal, the per-device limit, and
// who may download what.
//
//   node --import tsx apps/backend/scripts/smoke-downloads.mjs [path/to/.env]
//
// Made-up catalog videos in a throwaway database (`campfire_downloads_smoke`, dropped at the end). The
// files are smaller versions on this disk ("renditions"), so nothing needs Google Drive.

import { spawn } from "node:child_process";
import { createDecipheriv, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MongoClient } from "mongodb";

const envPath = process.argv.slice(2).find((a) => !a.startsWith("--")) || join(import.meta.dirname, "..", ".env");
const envText = readFileSync(envPath, "utf-8");
const envValue = (name) => envText.match(new RegExp(`^${name}=(.*)$`, "m"))?.[1].trim().replace(/^"|"$/g, "");
const ROOT = envValue("DRIVE_ROOT_FOLDER_ID");
const DB_NAME = "campfire_downloads_smoke";
const PORT = Number(process.env.SMOKE_PORT || 4261);
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
const failures = [];
function check(name, condition, detail) {
  if (condition) pass++;
  else failures.push(`${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ""}`);
}

// --- the encryption itself, against NIST SP 800-38A F.5.5 (CTR-AES256) -----------------------------
{
  const { cipherAt } = await import("../src/lib/downloads.ts");
  const key = Buffer.from("603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4", "hex");
  const iv = Buffer.from("f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff", "hex");
  const plain = Buffer.from("6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e5130c81c46a35ce411e5fbc1191a0a52eff69f2445df4f9b17ad2b417be66c3710", "hex");
  const expected = "601ec313775789a5b7a7f504bbf3d228f443e3ca4d62b59aca84e990cacaf5c52b0930daa23de94ce87017ba2d84988ddfc9c58db67aada613c2dd08457941a6";
  check("NIST's vectors, from the start", cipherAt(key, iv, 0).update(plain).toString("hex") === expected);
  // From the middle of a block, carrying the counter over a byte boundary (…feff → …ff00).
  check("and from any byte", cipherAt(key, iv, 21).update(plain.subarray(21)).toString("hex") === expected.slice(42));
  const wrap = Buffer.alloc(16, 0xff);
  const across = cipherAt(key, wrap, 16).update(Buffer.alloc(16));
  check("the counter wraps at 2^128", across.equals(cipherAt(key, Buffer.alloc(16), 0).update(Buffer.alloc(16))));
}

// --- a library with two videos, files on this disk ---------------------------------------------------
const renditionsDir = mkdtempSync(join(tmpdir(), "campfire-downloads-"));
const artworkDir = mkdtempSync(join(tmpdir(), "campfire-downloads-art-"));
const movieBytes = randomBytes(300_000 + 7); // not a whole number of blocks
for (const [id, data] of [["film", movieBytes], ["other", randomBytes(5000)]]) {
  mkdirSync(join(renditionsDir, id), { recursive: true });
  writeFileSync(join(renditionsDir, id, "480p.mp4"), data);
}
const mongo = new MongoClient(envValue("MONGODB_URI"));
await mongo.connect();
const db = mongo.db(DB_NAME);
await db.dropDatabase();
const now = new Date();
const video = (id, extra = {}) => ({
  _id: id, parentFolderId: ROOT, driveName: `${id}.mkv`, mimeType: "video/x-matroska", sizeBytes: 2_000_000_000, durationSeconds: 60,
  status: "published", title: id, subtitleSetIds: [], introStart: null, introEnd: null, outroStart: null, episodeOrder: null,
  titleOverridden: true, introOverridden: false, renditions: { 480: { status: "done", error: null, generatedAt: now } },
  createdAt: now, curatedAt: now, curatedBy: "smoke", updatedAt: now, artworkAutoOff: true, ...extra,
});
await db.collection("catalogVideos").insertMany([video("film"), video("other"), video("draft", { status: "curated" })]);

const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
  cwd: join(import.meta.dirname, ".."),
  env: { ...process.env, PORT: String(PORT), MONGODB_DB_NAME: DB_NAME, RATE_LIMITS: "off", RENDITIONS_DIR: renditionsDir, ARTWORK_DIR: artworkDir, TRICKPLAY: "off", TMDB_API_KEY: "" },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
child.stdout.on("data", (d) => (log += d));
child.stderr.on("data", (d) => (log += d));

async function api(path, { token, method = "GET", body, headers = {} } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const buffer = Buffer.from(await res.arrayBuffer());
  let json = null;
  try {
    json = JSON.parse(buffer.toString("utf8"));
  } catch {
    /* bytes */
  }
  return { status: res.status, headers: res.headers, buffer, body: json };
}

/** Decrypts what the server sent, as the app does. */
const decrypt = (grant, bytes, offset = 0) => {
  const key = Buffer.from(grant.key, "base64");
  const iv = BigInt(`0x${Buffer.from(grant.iv, "base64").toString("hex")}`) + BigInt(Math.floor(offset / 16));
  const d = createDecipheriv("aes-256-ctr", key, Buffer.from((iv & ((1n << 128n) - 1n)).toString(16).padStart(32, "0"), "hex"));
  if (offset % 16) d.update(Buffer.alloc(offset % 16));
  return d.update(bytes);
};

try {
  for (let i = 0; i < 240 && !(await fetch(`${BASE}/api/health/db`).catch(() => null))?.ok; i++) await sleep(500);
  const signUp = async (name) =>
    (await api("/auth/signup", { method: "POST", body: { email: `${name}@smoke.test`, password: "smoke-pass-1", name } })).body.token;
  const viewer = await signUp("viewer");
  const other = await signUp("other");
  const device = "device-aaaa-1111";

  // --- what can be downloaded
  const options = await api("/api/downloads/options/film", { token: viewer });
  check("a library video offers the file and its smaller versions", options.status === 200 && options.body.options.map((o) => o.quality).join() === "original,480", options.body);
  check("with their sizes", options.body.options[1].bytes === movieBytes.length && options.body.options[0].bytes === 2_000_000_000);
  check("nothing unpublished", (await api("/api/downloads/options/draft", { token: viewer })).status === 404);
  check("nothing from another source", (await api("/api/downloads/options/tmdb:movie:603", { token: viewer })).status === 404);
  check("signed in only", (await api("/api/downloads/options/film")).status === 401);

  // --- a download
  const ask = (token, fileId, quality = "480", deviceId = device) =>
    api("/api/downloads", { token, method: "POST", body: { fileId, quality, deviceId } });
  check("a quality it hasn't isn't given", (await ask(viewer, "film", "720")).status === 404);
  check("nor a nonsense one", (await ask(viewer, "film", "best")).status === 400);
  const made = await ask(viewer, "film");
  const grant = made.body;
  check("a download comes with its own key and a licence", made.status === 201 && Buffer.from(grant.key, "base64").length === 32 && Buffer.from(grant.iv, "base64").length === 16 && new Date(grant.licensedUntil) > new Date(Date.now() + 29 * 86_400_000), grant);
  const stored = await db.collection("downloads").findOne({ _id: grant.id });
  check("the key is sealed at rest", !!stored && !JSON.stringify(stored).includes(grant.key));
  const again = await ask(viewer, "film");
  check("asking again on the same device is the same download", again.body.id === grant.id && again.body.key === grant.key);

  const whole = await api(`/api/downloads/${grant.id}/file`, { token: viewer });
  check("it's sent encrypted", whole.status === 200 && whole.buffer.length === movieBytes.length && !whole.buffer.equals(movieBytes) && whole.headers.get("cache-control") === "no-store");
  check("and decrypts to the file", decrypt(grant, whole.buffer).equals(movieBytes));
  const from = 123_457;
  const rest = await api(`/api/downloads/${grant.id}/file`, { token: viewer, headers: { range: `bytes=${from}-` } });
  check("a stopped download resumes from any byte", rest.status === 206 && rest.headers.get("content-range") === `bytes ${from}-${movieBytes.length - 1}/${movieBytes.length}`);
  check("and that decrypts too", decrypt(grant, rest.buffer, from).equals(movieBytes.subarray(from)));
  check("the same bytes as the whole", rest.buffer.equals(whole.buffer.subarray(from)));
  check("past the end is refused", (await api(`/api/downloads/${grant.id}/file`, { token: viewer, headers: { range: `bytes=${movieBytes.length}-` } })).status === 416);
  check("someone else can't have it", (await api(`/api/downloads/${grant.id}/file`, { token: other })).status === 404);
  const otherGrant = (await ask(other, "film", "480", "device-bbbb-2222")).body;
  check("their own has its own key", otherGrant.key !== grant.key && otherGrant.id !== grant.id);

  // --- licences
  const renewed = await api("/api/downloads/renew", { token: viewer, method: "POST", body: { deviceId: device, ids: [grant.id, "not-a-download"] } });
  check("a licence is renewed", renewed.status === 200 && renewed.body.licenses.length === 1 && renewed.body.licenses[0].id === grant.id, renewed.body);
  check("one the server doesn't know is gone", renewed.body.gone.length === 1 && renewed.body.gone[0].reason === "unknown");
  await db.collection("downloads").updateOne({ _id: grant.id }, { $set: { licensedUntil: new Date(Date.now() - 1000) } });
  check("a licence that's run out can't download", (await api(`/api/downloads/${grant.id}/file`, { token: viewer })).status === 404);
  await api("/api/downloads/renew", { token: viewer, method: "POST", body: { deviceId: device, ids: [grant.id] } });
  check("until it's renewed", (await api(`/api/downloads/${grant.id}/file`, { token: viewer, headers: { range: "bytes=0-" } })).status === 206);
  const second = (await ask(viewer, "other")).body;
  await db.collection("catalogVideos").updateOne({ _id: "other" }, { $set: { status: "curated" } });
  const afterUnpublish = await api("/api/downloads/renew", { token: viewer, method: "POST", body: { deviceId: device, ids: [grant.id, second.id] } });
  check("one taken out of the library is gone", afterUnpublish.body.gone.some((g) => g.id === second.id && g.reason === "removed") && afterUnpublish.body.licenses.some((l) => l.id === grant.id), afterUnpublish.body);
  check("and forgotten", (await db.collection("downloads").countDocuments({ _id: second.id })) === 0);

  // --- an age limit
  const kid = await signUp("kid");
  await api("/auth/me/age-limit", { token: kid, method: "PUT", body: { ageLimit: 7, password: "smoke-pass-1" } });
  const kidNow = (await api("/auth/login", { method: "POST", body: { email: "kid@smoke.test", password: "smoke-pass-1" } })).body.token;
  check("an age limit decides as it does for playing", (await ask(kidNow, "film")).status === 403);

  // --- the limit per device
  await db.collection("catalogVideos").updateOne({ _id: "other" }, { $set: { status: "published" } });
  const many = [];
  for (let i = 0; i < 25; i++) {
    await db.collection("downloads").insertOne({ _id: `filler-${i}`, userId: "viewer@smoke.test", deviceId: "device-full-0000", fileId: "film", quality: `${1000 + i}`, key: "x", iv: "x", bytes: 1, createdAt: now, licensedUntil: now });
    many.push(`filler-${i}`);
  }
  const full = await ask(viewer, "other", "480", "device-full-0000");
  check("25 on one device is the most", full.status === 409 && /25 downloads/.test(full.body?.error ?? ""), full.body);
  check("another device has its own", (await ask(viewer, "other", "480", "device-cccc-3333")).status === 201);

  // --- deleting
  check("deleting forgets it", (await api(`/api/downloads/${grant.id}`, { token: viewer, method: "DELETE" })).body.deleted === true);
  check("only one's own", (await api(`/api/downloads/${otherGrant.id}`, { token: viewer, method: "DELETE" })).body.deleted === false);
  check("and its file can't be had after", (await api(`/api/downloads/${grant.id}/file`, { token: viewer })).status === 404);
} catch (error) {
  failures.push(`crashed: ${error?.stack ?? error}`);
  console.log(log.slice(-2000));
} finally {
  child.kill();
  await db.dropDatabase().catch(() => {});
  await mongo.close();
  await sleep(300);
  for (const dir of [renditionsDir, artworkDir]) rmSync(dir, { recursive: true, force: true });
}

for (const f of failures) console.log(`FAIL  ${f}`);
console.log(`\n${pass} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
