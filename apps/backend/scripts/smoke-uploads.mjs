// End-to-end check of uploading to Google Drive from admin (lib/uploadDrive.ts, lib/uploads.ts) and of
// the scan that reads uploads and the library folder as one (lib/catalogScan.ts): signing in to
// Google, what a file is taken for from its name, sending one in parts with a break in the middle, one
// that arrives damaged, films and their versions, series and seasons old and new, and a better copy
// taking a file's place.
//
//   node --import tsx apps/backend/scripts/smoke-uploads.mjs [path/to/.env] [--browser [--shots dir]]
//
// With --browser (needs Chrome and ffmpeg) it's the web app's Upload and Settings pages instead, in a
// headless browser with real small MKVs: what's read from them, a broken connection, a closed page.
//
// Google and TMDb are stand-ins here; the database is a throwaway one (`campfire_uploads_smoke`).

import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MongoClient } from "mongodb";

const BROWSER = process.argv.includes("--browser");
const SHOTS = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;
const envPath = process.argv.slice(2).find((a) => !a.startsWith("--") && a !== SHOTS) || join(import.meta.dirname, "..", ".env");
const envText = readFileSync(envPath, "utf-8");
const envValue = (name) => envText.match(new RegExp(`^${name}=(.*)$`, "m"))?.[1].trim().replace(/^"|"$/g, "");
const DB_NAME = BROWSER ? "campfire_uploads_page_smoke" : "campfire_uploads_smoke";
const PORT = Number(process.env.SMOKE_PORT || (BROWSER ? 4281 : 4271));
const BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = BROWSER ? `http://127.0.0.1:${PORT + 1}` : "https://campfire.test";
const ROOT = "stream-root";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const md5 = (b) => createHash("md5").update(b).digest("hex");

let pass = 0;
const failures = [];
function check(name, condition, detail) {
  if (condition) pass++;
  else failures.push(`${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ""}`);
}

// ---- Google -----------------------------------------------------------------------------------
const FOLDER = "application/vnd.google-apps.folder";
const files = new Map(); // id → { id, name, mimeType, parents, properties, trashed, body, mine, shared }
const sessions = new Map();
const g = { revoked: false, secret: "right-secret", scope: "https://www.googleapis.com/auth/drive.file", free: 4e12, damage: false, down: new Set(), tokens: 0, cutAfter: null, sentAgain: 0 };
let made = 0;
const put = (f) => {
  const id = f.id ?? `drive-${++made}`;
  files.set(id, { properties: {}, trashed: false, mine: false, shared: false, body: null, ...f, id });
  return id;
};
put({ id: ROOT, name: "Stream", mimeType: FOLDER, parents: [], shared: true });
put({ id: "got", name: "Game of Thrones", mimeType: FOLDER, parents: [ROOT], shared: true });
put({ id: "got-s1", name: "Season 1", mimeType: FOLDER, parents: ["got"], shared: true });
put({ id: "got-101", name: "Game.of.Thrones.S01E01.mkv", mimeType: "video/x-matroska", parents: ["got-s1"], shared: true, body: randomBytes(50) });
put({ id: "old-film", name: "Weapons.2025.720p.mkv", mimeType: "video/x-matroska", parents: [ROOT], shared: true, body: randomBytes(60) });
const trashed = (f) => f.trashed || (f.parents ?? []).some((p) => files.has(p) && trashed(files.get(p)));
const shared = (f) => f.shared || (f.parents ?? []).some((p) => files.has(p) && shared(files.get(p)));
const facts = (f) => ({
  id: f.id, name: f.name, mimeType: f.mimeType, parents: f.parents, properties: f.properties, trashed: trashed(f),
  ...(f.body ? { size: String(f.body.length), md5Checksum: md5(f.body) } : {}),
});
const googleServer = createServer(async (req, res) => {
  const url = new URL(req.url, "http://g");
  const chunks = [];
  let got = 0;
  for await (const c of req) {
    chunks.push(c);
    got += c.length;
    // The connection goes with some of it here: Google keeps whole quarter-megabytes.
    if (g.cutAfter !== null && req.method === "PUT" && got >= g.cutAfter) {
      const s = sessions.get(url.searchParams.get("upload_id"));
      const have = Buffer.concat(chunks);
      // Chrome sends a piece again by itself when its connection goes: only what comes next is kept.
      if (s && req.headers["content-range"]?.startsWith(`bytes ${s.body.length}-`)) s.body = Buffer.concat([s.body, have.subarray(0, have.length - (have.length % 262144))]);
      else g.sentAgain++;
      if (!g.cutAlways) g.cutAfter = null;
      return req.socket.destroy();
    }
  }
  const body = Buffer.concat(chunks);
  const sendingTo = sessions.get(url.searchParams.get("upload_id"));
  // Only the page an upload was opened for may send to it.
  const allow = sendingTo ? { "access-control-allow-origin": sendingTo.origin, "access-control-allow-methods": "PUT", "access-control-allow-headers": "content-range" } : {};
  const json = (status, value, headers = {}) => res.writeHead(status, { "content-type": "application/json", ...allow, ...headers }).end(value === undefined ? "" : JSON.stringify(value));
  if (req.method === "OPTIONS") return json(200, {});
  const host = `http://${req.headers.host}`;
  if (url.pathname === "/token") {
    const q = new URLSearchParams(body.toString());
    if (q.get("client_secret") !== g.secret) return json(401, { error: "invalid_client" });
    if (q.get("grant_type") === "authorization_code") {
      if (q.get("code") !== "good-code") return json(400, { error: "invalid_grant" });
      g.revoked = false;
      return json(200, { access_token: `owner-${++g.tokens}`, refresh_token: "keep-me", expires_in: 3600, scope: g.scope });
    }
    return g.revoked || q.get("refresh_token") !== "keep-me" ? json(400, { error: "invalid_grant" }) : json(200, { access_token: `owner-${++g.tokens}`, expires_in: 3600 });
  }
  if (url.pathname === "/revoke") return json(200, {});
  // The address an upload is sent to needs no sign-in, as at Google.
  const session = url.searchParams.get("upload_id") && sessions.get(url.searchParams.get("upload_id"));
  if (url.searchParams.has("upload_id")) {
    if (!session) return json(404);
    if (req.method === "DELETE") return sessions.delete(url.searchParams.get("upload_id")), json(499);
    if (session.id) return json(200, { id: session.id });
    const range = req.headers["content-range"].match(/^bytes (?:(\d+)-(\d+)|\*)\/(\d+)$/);
    if (range[1] !== undefined) {
      if (Number(range[1]) !== session.body.length) return json(400, { error: { message: "wrong place" } });
      session.body = Buffer.concat([session.body, body]);
    }
    if (session.body.length === session.size) {
      if (g.damage) session.body = Buffer.concat([session.body.subarray(1), Buffer.from([session.body[0]])]);
      session.id = put({ name: session.name, mimeType: session.mimeType, parents: session.parents, mine: true, body: session.body });
      return json(200, { id: session.id });
    }
    return json(308, undefined, session.body.length ? { range: `bytes=0-${session.body.length - 1}` } : {});
  }
  const who = req.headers.authorization?.replace("Bearer ", "") ?? "";
  const owner = who.startsWith("owner-") && !g.revoked;
  if (!owner && who !== "service-account") return json(401, { error: { message: "who?" } });
  const sees = (f) => (owner ? f.mine : shared(f));
  const sent = body.length && req.headers["content-type"]?.includes("json") ? JSON.parse(body.toString()) : {};
  if (url.pathname === "/drive/v3/about") return json(200, { user: { emailAddress: "owner@example.test" }, storageQuota: { limit: "5000000000000", usage: String(5e12 - g.free) } });
  if (url.pathname === "/upload/drive/v3/files") {
    const id = randomBytes(8).toString("hex");
    sessions.set(id, { ...sent, size: Number(req.headers["x-upload-content-length"]), origin: req.headers.origin, body: Buffer.alloc(0), id: null });
    return json(200, {}, { location: `${host}/upload/drive/v3/files?uploadType=resumable&upload_id=${id}` });
  }
  if (url.pathname === "/drive/v3/files" && req.method === "POST") return json(200, { id: put({ ...sent, mine: true, parents: sent.parents ?? ["my-drive"] }) });
  if (url.pathname === "/drive/v3/files") {
    const q = url.searchParams.get("q");
    const parent = q.match(/'([^']+)' in parents/)[1];
    if (g.down.has(parent)) return json(403, { error: { message: "away", errors: [{ reason: "forbidden" }] } });
    if (!files.has(parent) || !sees(files.get(parent))) return json(404, { error: { message: "File not found" } });
    const prop = q.match(/key='([^']+)' and value='([^']+)'/);
    const found = [...files.values()].filter((f) => f.parents?.includes(parent) && sees(f) && !trashed(f) && (!prop || f.properties[prop[1]] === prop[2]) && (!q.includes("mimeType =") || f.mimeType === FOLDER));
    return json(200, { files: found.map(facts) });
  }
  const one = url.pathname.match(/^\/drive\/v3\/files\/([^/]+)(\/permissions)?$/);
  const file = one && files.get(one[1]);
  if (!file || !sees(file)) return json(404, { error: { message: "File not found" } });
  if (one[2]) {
    file.shared = sent.emailAddress === "library@campfire.test" && sent.role === "reader";
    return json(200, { id: "p" });
  }
  if (req.method === "PATCH") {
    if (!owner) return json(403, { error: { message: "not yours" } });
    if (sent.trashed !== undefined) file.trashed = sent.trashed;
    for (const [k, v] of Object.entries(sent.properties ?? {})) {
      if (v === null) delete file.properties[k];
      else file.properties[k] = v;
    }
  }
  json(200, facts(file));
});

// ---- TMDb -------------------------------------------------------------------------------------
const movies = { 603: { title: "The Matrix", release_date: "1999-03-30" }, 1078605: { title: "Weapons", release_date: "2025-08-04" } };
const shows = { 1399: { name: "Game of Thrones", first_air_date: "2011-04-17", n: 2 }, 2316: { name: "The Office", first_air_date: "2005-03-24", n: 2 } };
const tmdb = createServer((req, res) => {
  const url = new URL(req.url, "http://t");
  const json = (v) => res.writeHead(v ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(v ?? {}));
  const search = url.pathname.match(/^\/search\/(movie|tv)$/);
  const asked = (url.searchParams.get("query") ?? "").toLowerCase();
  if (search) {
    const all = search[1] === "movie" ? movies : shows;
    return json({ results: Object.entries(all).filter(([, t]) => (t.title ?? t.name).toLowerCase() === asked).map(([id, t]) => ({ id: +id, poster_path: "/p.jpg", popularity: 9, ...t })) });
  }
  const season = url.pathname.match(/^\/tv\/(\d+)\/season\/(\d+)$/);
  if (season) return json({ episodes: [1, 2, 3].map((n) => ({ episode_number: n, name: `${shows[season[1]].name} ${season[2]}x${n}` })) });
  const one = url.pathname.match(/^\/(movie|tv)\/(\d+)$/);
  const t = one && (one[1] === "movie" ? movies : shows)[one[2]];
  json(t && { id: +one[2], ...t, seasons: Array.from({ length: t.n ?? 0 }, (_, i) => ({ season_number: i + 1, name: `Season ${i + 1}` })) });
});
for (const s of [googleServer, tmdb]) await new Promise((r) => s.listen(0, "127.0.0.1", r));
const at = (s) => `http://127.0.0.1:${s.address().port}`;

// ---- Campfire ---------------------------------------------------------------------------------
const mongo = new MongoClient(envValue("MONGODB_URI"));
await mongo.connect();
const db = mongo.db(DB_NAME);
await db.dropDatabase();
const dirs = ["ARTWORK_DIR", "RENDITIONS_DIR", "TRICKPLAY_DIR", "DRIVE_EDGES_DIR"].map((name) => [name, mkdtempSync(join(tmpdir(), "campfire-uploads-"))]);
const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
  cwd: join(import.meta.dirname, ".."),
  env: {
    ...process.env, ...Object.fromEntries(dirs), PORT: String(PORT), MONGODB_DB_NAME: DB_NAME, RATE_LIMITS: "off", TRICKPLAY: "off", SERVICE_LINKS: "off",
    FRONTEND_URL: `http://other.test,${ORIGIN}`, DRIVE_ROOT_FOLDER_ID: ROOT, GOOGLE_API_BASE: at(googleServer), TMDB_API_BASE: at(tmdb), TMDB_IMAGE_BASE: at(tmdb), TMDB_API_KEY: "smoke",
    // Never the real key: nothing here may reach the real Drive.
    GOOGLE_SERVICE_ACCOUNT_KEY_BASE64: Buffer.from(JSON.stringify({ client_email: "library@campfire.test", private_key: "none" })).toString("base64"),
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
child.stdout.on("data", (d) => (log += d));
child.stderr.on("data", (d) => (log += d));

let token = null;
async function api(path, { method = "GET", body, as = token, origin = ORIGIN } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method, redirect: "manual",
    headers: { origin, ...(as ? { authorization: `Bearer ${as}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, location: res.headers.get("location"), body: await res.json().catch(() => null) };
}
const U = "/api/admin/uploads";
const item = (fileName, data, extra) => ({ fileName, size: data.length, modified: 1, kind: "movie", title: "The Matrix", tmdbId: "603", year: 1999, ...extra });
/** Sends bytes as the page does; `upTo` leaves it part-way. */
async function send(url, data, from = 0, upTo = data.length, total = data.length) {
  return fetch(url, { method: "PUT", headers: { "content-range": `bytes ${from}-${upTo - 1}/${total}` }, body: data.subarray(from, upTo) });
}
async function upload(spec, data) {
  const listed = await api(U, { method: "POST", body: { uploads: [spec] } });
  const id = listed.body?.uploads?.[0].id;
  if (!id) return listed;
  const started = await api(`${U}/${id}/start`, { method: "POST" });
  if (started.status !== 200) return started;
  await send(started.body.url, data, 0, data.length, spec.size);
  return api(`${U}/${id}/finish`, { method: "POST", body: { md5: md5(data) } });
}
const videoOf = (id) => db.collection("catalogVideos").findOne({ _id: id });
const DONE = new Error("done");
const started = [];
const temp = [];

/** The Upload and Settings pages in headless Chrome. */
async function inTheBrowser() {
  const require = createRequire(import.meta.url);
  const WebSocket = require("ws");
  const chrome = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
  const frontendDir = join(import.meta.dirname, "..", "..", "frontend");
  const viteBin = join(frontendDir, "..", "..", "node_modules", "vite", "bin", "vite.js");
  const [webDist, profile, media] = ["web", "chrome", "media"].map((n) => mkdtempSync(join(tmpdir(), `campfire-uploads-${n}-`)));
  temp.push(webDist, profile, media);

  // One real MKV, under several names and a little different each time.
  const sample = join(media, "sample.mkv");
  writeFileSync(join(media, "s.srt"), "1\n00:00:00,000 --> 00:00:02,000\nHello\n");
  execFileSync("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=1920x800:r=24:d=4", "-f", "lavfi", "-i", "sine=d=4", "-f", "lavfi", "-i", "sine=f=300:d=4", "-i", join(media, "s.srt"),
    "-map", "0", "-map", "1", "-map", "2", "-map", "3", "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "6M", "-c:a", "aac", "-c:s", "srt",
    "-metadata:s:a:0", "language=hin", "-metadata:s:a:1", "language=eng", "-metadata:s:s:0", "language=eng", sample,
  ]);
  const original = readFileSync(sample);
  const file = (name, bytes = Buffer.concat([original, randomBytes(64)])) => {
    writeFileSync(join(media, name), bytes);
    return join(media, name);
  };
  const names = ["Game.of.Thrones.S01E01.1080p.mkv", "Game.of.Thrones.S01E02.1080p.mkv", "Game.of.Thrones.S02E01.1080p.mkv", "Weapons.2025.1080p.mkv"];
  const paths = [...names.map((n) => file(n)), file("Game.of.Thrones.S02E02.1080p.mkv", original.subarray(0, original.length >> 1)), file("notes.txt", Buffer.from("x"))];

  execFileSync(process.execPath, [viteBin, "build", "--outDir", webDist, "--emptyOutDir"], { cwd: frontendDir, env: { ...process.env, VITE_API_URL: BASE, VITE_API_URL_HTTPS: "" }, stdio: "ignore" });
  started.push(spawn(process.execPath, [viteBin, "preview", "--outDir", webDist, "--port", String(PORT + 1), "--strictPort", "--host", "127.0.0.1"], { cwd: frontendDir, stdio: "ignore" }));
  started.push(spawn(chrome, ["--headless=new", `--remote-debugging-port=${PORT + 2}`, `--user-data-dir=${profile}`, "--window-size=1440,1000", "--hide-scrollbars", "--no-first-run", "about:blank"], { stdio: "ignore" }));
  for (let i = 0; i < 80 && !(await fetch(ORIGIN).catch(() => null))?.ok; i++) await sleep(250);
  let target;
  for (let i = 0; i < 80 && !target; i++) {
    await sleep(250);
    target = (await fetch(`http://127.0.0.1:${PORT + 2}/json/list`).then((r) => r.json()).catch(() => []))?.find((t) => t.type === "page");
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.once("open", r));
  let nextId = 1;
  const pending = new Map();
  const errors = [];
  ws.on("message", (raw) => {
    const msg = JSON.parse(raw);
    pending.get(msg.id)?.(msg);
    if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
    // "Leave this page?"
    if (msg.method === "Page.javascriptDialogOpening") {
      asked.push(msg.params.type);
      void cdp("Page.handleJavaScriptDialog", { accept: true });
    }
  });
  const asked = [];
  const cdp = (method, params = {}) => new Promise((resolve) => (pending.set(nextId, resolve), ws.send(JSON.stringify({ id: nextId++, method, params }))));
  for (const d of ["Runtime", "Page", "DOM"]) await cdp(`${d}.enable`);
  const page = async (expression) => (await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true })).result?.result?.value;
  const until = async (expression, ms = 10000) => {
    for (const end = Date.now() + ms; ; await sleep(120)) {
      const value = await page(expression);
      if (value || Date.now() > end) return value;
    }
  };
  const main = `document.querySelector("main, #root").innerText`;
  const says = (words, ms) => until(`document.body.innerText.includes(${JSON.stringify(words)})`, ms);
  const click = (label) => page(`(() => { const b = [...document.querySelectorAll("button")].filter((b) => !b.disabled && (b.textContent.trim().startsWith(${JSON.stringify(label)}) || b.getAttribute("aria-label") === ${JSON.stringify(label)})); b[0]?.click(); return b.length > 0; })()`);
  const choose = (label, value) => page(`(() => { const s = document.querySelector('select[aria-label=${JSON.stringify(label).replace(/'/g, "\\'")}]'); if (!s) return false; const o = [...s.options].find((o) => o.textContent.startsWith(${JSON.stringify(value)})); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, o.value); s.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
  const drop = async (files) => {
    await until(`!!document.querySelector('input[aria-label="Files"]')`);
    const { result } = await cdp("DOM.getDocument", { depth: 0 });
    const input = await cdp("DOM.querySelector", { nodeId: result.root.nodeId, selector: 'input[aria-label="Files"]' });
    await cdp("DOM.setFileInputFiles", { nodeId: input.result.nodeId, files });
  };
  const shot = async (name, width = 1440) => {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height: 1000, deviceScaleFactor: 1, mobile: false });
    await sleep(350);
    const wide = await page("document.documentElement.scrollWidth - innerWidth");
    check(`${name} fits ${width} across`, wide <= 0, wide);
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      const full = await page("document.documentElement.scrollHeight");
      const { result } = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: Math.min(full, 2600), scale: 1 } });
      writeFileSync(join(SHOTS, `${name}-${width}.png`), Buffer.from(result.data, "base64"));
    }
  };
  const both = async (name) => (await shot(name, 390), await shot(name));
  const open = (path) => cdp("Page.navigate", { url: `${ORIGIN}${path}` });

  await open("/login");
  await until(`location.pathname === "/login" && document.readyState === "complete"`);
  await page(`localStorage.setItem("campfire_token", ${JSON.stringify(token)})`);
  await open("/admin/settings?drive=connected");
  if (!(await until(`location.pathname === "/admin/settings" && !!document.querySelector("h1")`))) throw new Error(`not signed in: ${await page("location.href")}`);
  check("Settings says it's connected, and where", (await says("owner@example.test")) && (await says("Google Drive is connected.")) && (await says("4.0 TB free of 5.0 TB")));
  check("the secret can be shown and hidden", (await click("Show password")) && (await until(`!!document.querySelector('button[aria-label="Hide password"]')`)));
  await both("settings");

  await open("/admin/upload");
  check("Upload opens ready for files", await says("Drop videos or a whole folder here"));
  await both("upload");
  await drop(paths);
  check("the files are read and sorted into titles", (await says("Game of Thrones")) && (await says("Weapons")) && (await says("2 files need you")), await page(main));
  check("with what's in them", (await says("1080p, H.264")) && (await says("Hindi, English")));
  check("one that's cut short is caught before it's sent", await says("This copy stops part-way"));
  check("and what isn't a video is left out", await says("1 file that isn't a video was left out"));
  await both("check");
  await choose(`What to do with ${names[0]}`, "Leave");
  await click("A better copy");
  check("once it's all answered, it can go", (await says("3 files, ")) && (await until(`[...document.querySelectorAll("button")].some((b) => b.textContent === "Upload 3 files" && !b.disabled)`)), await page(main));
  await shot("answered");

  g.cutAfter = 600_000;
  check("Upload starts it", await click("Upload 3 files"));
  check("a broken connection is waited out", await says("Connection lost, trying again"), await page(main));
  await both("uploading");
  check("and it all arrives", await until(`[...document.querySelectorAll("li")].filter((l) => l.innerText.includes("In Campfire")).length === 3`, 60_000), await page(main));
  const docs = await db.collection("uploads").find({ status: "done" }).toArray();
  check("every byte of it", docs.length === 3 && docs.every((d) => files.get(d.driveFileId).body.equals(readFileSync(join(media, d.fileName)))));
  check("under the right series, with the film's old copy replaced", (await db.collection("catalogVideos").countDocuments({ "episodeArtwork.seriesTmdbId": "1399" })) === 3 && !(await videoOf("old-film")));
  await shot("done");

  // A page closed half-way: the same file picked again carries on.
  Object.assign(g, { cutAfter: 1_000_000, cutAlways: true });
  const office = file("The.Office.S01E01.mkv");
  await drop([office]);
  await says("1 file, ");
  await click("Upload it");
  await says("Connection lost, trying again");
  // A browser only asks someone who has touched the page.
  for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, x: 700, y: 8, button: "left", clickCount: 1 });
  void page("location.reload()");
  for (let i = 0; i < 40 && !asked.length; i++) await sleep(100);
  check("leaving while it's uploading asks first", asked.includes("beforeunload"), asked);
  check("coming back says what was cut off", await says("One upload was cut off when the page closed"), await page(main));
  await shot("cut-off");
  Object.assign(g, { cutAfter: null, cutAlways: false });
  const had = [...sessions.values()].at(-1).body.length;
  await drop([office]);
  check("the same file picked again carries on, from there", had > 0 && (await until(`![...document.querySelectorAll("li")].some((l) => /Pick the file|%|Waiting|Checking/.test(l.innerText))`, 30_000)) && (await db.collection("uploads").countDocuments({ status: "done" })) === 4 && [...files.values()].filter((f) => f.name.includes("Office.S01E01")).length === 1, await page(main));
  const resumed = await db.collection("uploads").findOne({ fileName: "The.Office.S01E01.mkv" });
  check("and every byte of that one's right too", files.get(resumed?.driveFileId)?.body.equals(readFileSync(office)), { sentAgain: g.sentAgain, error: resumed?.error });
  check("nothing went wrong in the page", errors.length === 0, errors);
  if (process.env.SMOKE_VERBOSE) console.log(`pieces Chrome sent again by itself: ${g.sentAgain}`);
  ws.close();
}
const folderOf = (id) => db.collection("catalogFolders").findOne({ _id: id });

try {
  for (let i = 0; i < 240 && !(await fetch(`${BASE}/api/health/db`).catch(() => null))?.ok; i++) await sleep(250);
  token = (await api("/auth/login", { method: "POST", body: { email: envValue("ADMIN_EMAIL"), password: envValue("ADMIN_PASSWORD") } })).body.token;
  const viewer = (await api("/auth/signup", { method: "POST", body: { email: "viewer@smoke.test", password: "smoke-pass-1", name: "v" } })).body.token;

  // --- connecting
  const D = "/api/admin/drive";
  for (const [method, path] of [["GET", D], ["PUT", D], ["POST", `${D}/connect`], ["DELETE", D], ["GET", U], ["POST", U], ["POST", `${U}/read`]]) {
    check(`${method} ${path} is the admin's alone`, (await api(path, { method, as: viewer, ...(method === "GET" ? {} : { body: {} }) })).status === 403);
  }
  check("nothing's connected at first", (await api(D)).body.connected === false);
  check("an upload says to connect", /Connect Google Drive/.test((await api(U, { method: "POST", body: { uploads: [item("a.mkv", Buffer.alloc(5))] } })).body.error));
  check("what isn't a client ID is refused", (await api(D, { method: "PUT", body: { clientId: "hello", clientSecret: "x" } })).status === 400);
  const clientId = "123-abc.apps.googleusercontent.com";
  check("the secret's needed the first time", (await api(D, { method: "PUT", body: { clientId } })).status === 400);
  const saved = await api(D, { method: "PUT", body: { clientId, clientSecret: "wrong-secret" } });
  check("the ID comes back, the secret never", saved.body.clientId === clientId && !JSON.stringify(saved.body).includes("wrong-secret"), saved.body);
  check("and is sealed in the database", !JSON.stringify(await db.collection("uploadDrive").findOne({})).includes("wrong-secret"));
  const redirectUri = `${ORIGIN}/api/admin/drive/callback`;
  check("only Campfire's own pages can connect", (await api(`${D}/connect`, { method: "POST", body: { redirectUri }, origin: "https://elsewhere.test" })).status === 400);
  const connect = async () => new URL((await api(`${D}/connect`, { method: "POST", body: { redirectUri } })).body.url);
  const google = await connect();
  check("Google's asked for the one permission, for good", google.host === "accounts.google.com" && google.searchParams.get("scope") === "https://www.googleapis.com/auth/drive.file" && google.searchParams.get("access_type") === "offline" && google.searchParams.get("redirect_uri") === redirectUri);
  const state = google.searchParams.get("state");
  const back = (query) => api(`${D}/callback?${new URLSearchParams(query)}`, { as: null });
  check("a callback nobody asked for does nothing", (await back({ code: "good-code", state: "made-up" })).status === 400);
  check("nor one with a sign-in token for a state", (await back({ code: "good-code", state: token })).status === 400);
  check("saying no at Google comes back", (await back({ error: "access_denied", state })).location === `${ORIGIN}/admin/settings?drive=stopped`);
  check("a wrong secret is said", /secret/.test(decodeURIComponent((await back({ code: "good-code", state })).location)));
  await api(D, { method: "PUT", body: { clientId, clientSecret: "right-secret" } });
  g.scope = "openid";
  check("an unticked permission is said", /permission/.test(decodeURIComponent((await back({ code: "good-code", state })).location)));
  g.scope = "https://www.googleapis.com/auth/drive.file";
  check("then it's connected", (await back({ code: "good-code", state })).location === `${ORIGIN}/admin/settings?drive=connected`);
  const status = (await api(D)).body;
  check("with the account and the room left", status.connected && status.account === "owner@example.test" && status.free === 4e12, status);
  const home = [...files.values()].find((f) => f.name === "Campfire uploads");
  check("a folder's made, shared with the library's reader", home?.shared === true);
  check("Google's key is sealed", !JSON.stringify(await db.collection("uploadDrive").findOne({})).includes("keep-me"));

  // --- the library that was there
  const scan = () => api("/api/admin/scan", { method: "POST" });
  await scan();
  for (const [id, title] of [["got", "Game of Thrones"], ["got-s1", "Season 1"]]) await db.collection("catalogFolders").updateOne({ _id: id }, { $set: { status: "published", title } });
  await db.collection("catalogVideos").updateMany({}, { $set: { status: "published" } });
  for (let i = 0; i < 40 && !((await folderOf("got"))?.artwork && (await videoOf("got-101"))?.episodeArtwork && (await videoOf("old-film"))?.artwork); i++) await sleep(100);
  check("a scan finds what was put in Drive by hand", (await folderOf("got"))?.artwork?.tmdbId === "1399" && (await videoOf("old-film"))?.artwork?.tmdbId === "1078605");

  if (BROWSER) {
    await inTheBrowser();
    throw DONE;
  }

  // --- what files are, from their names
  const read = async (...paths) => (await api(`${U}/read`, { method: "POST", body: { files: paths.map((path, i) => ({ key: String(i), path })) } })).body.groups;
  const mixed = await read(
    "GoT/Season 1/Game.of.Thrones.S01E02.1080p.BluRay.x264.mkv", "GoT/Season 1/GA1532~1.MKV", "GoT/Season 2/Game.of.Thrones.S02E01.1080p.mkv", "The.Matrix.1999.Extended.Cut.1080p.mkv",
  );
  const show = mixed.find((x) => x.kind === "tv");
  const film = mixed.find((x) => x.kind === "movie");
  check("a folder of seasons is one series", mixed.length === 2 && show?.match?.tmdbId === "1399" && show.files.length === 3, mixed);
  check("each file's season and episode", JSON.stringify(show?.files.map((f) => [f.key, f.season, f.episode]).sort()) === JSON.stringify([["0", 1, 2], ["1", 1, null], ["2", 2, 1]]), show?.files);
  check("a film and its version", film?.match?.tmdbId === "603" && /Extended/.test(film.files[0].version), film);
  const bare = await read("The Office (2005)/Season 2/01.mkv", "The Office (2005)/Season 2/02.mkv");
  check("a series named only by its folder", bare.length === 1 && bare[0].kind === "tv" && bare[0].match?.tmdbId === "2316" && bare[0].files[0].season === 2, bare);
  check("one nobody knows is left to the admin", (await read("Our.Holiday.2024.mkv"))[0].match === null);
  const known = (await api(`${U}/title/tv/1399?seasons=1`)).body;
  check("a title's episodes, and what the library has", known.seasons[0].episodes.length === 3 && known.existing[0]?.fileId === "got-101" && known.existing[0].episode === 1, known);
  check("a film's copies too", (await api(`${U}/title/movie/1078605`)).body.existing[0]?.fileId === "old-film");

  // --- what's refused
  const refused = async (...uploads) => (await api(U, { method: "POST", body: { uploads } })).body.error;
  const bytes = randomBytes(1000);
  check("not a video", /isn't a video/.test(await refused(item("a.zip", bytes))));
  check("an episode of nobody knows which", /which episode/.test(await refused(item("a.mkv", bytes, { kind: "tv", season: 1 }))));
  check("two files for one episode", /Two files/.test(await refused(...[1, 2].map((n) => item(`${n}.mkv`, bytes, { kind: "tv", tmdbId: "1399", season: 1, episode: 2 })))));
  check("more than the Drive has room for", /free/.test(await refused({ ...item("a.mkv", bytes), size: 4.5e12 })));

  // --- a film, with the connection lost half-way
  const matrix = randomBytes(1_000_003);
  const id = (await api(U, { method: "POST", body: { uploads: [item("The.Matrix.1999.1080p.mkv", matrix)] } })).body.uploads[0].id;
  check("only a page of Campfire's gets somewhere to send it", (await api(`${U}/${id}/start`, { method: "POST", origin: "https://elsewhere.test" })).status === 400);
  const first = (await api(`${U}/${id}/start`, { method: "POST" })).body;
  check("opened for the page that sends it", first.received === 0 && [...sessions.values()].at(-1).origin === ORIGIN);
  await send(first.url, matrix, 0, 262144 * 2);
  check("how far it got is told", (await api(`${U}/${id}/position`)).body.received === 524288);
  check("it can't be finished half-way", (await api(`${U}/${id}/finish`, { method: "POST", body: { md5: md5(matrix) } })).status === 400);
  const resumed = (await api(`${U}/${id}/start`, { method: "POST" })).body;
  check("it carries on from there", resumed.url === first.url && resumed.received === 524288, resumed);
  await send(resumed.url, matrix, 524288);
  const [one, two] = await Promise.all([0, 1].map(() => api(`${U}/${id}/finish`, { method: "POST", body: { md5: md5(matrix) } })));
  const filmId = one.body.fileId;
  check("finished once, however often it's asked", one.body.status === "done" && two.body.fileId === filmId, [one, two]);
  check("the file in Drive is the same, byte for byte", files.get(filmId).body.equals(matrix));
  const inLibrary = await videoOf(filmId);
  check("it's in the library at once: matched, named, out", inLibrary?.parentFolderId === ROOT && inLibrary.status === "published" && inLibrary.title === "The Matrix" && inLibrary.artwork?.tmdbId === "603", inLibrary);
  check("and viewers see it", JSON.stringify((await api("/api/library", { as: viewer })).body).includes(filmId));

  // --- one that arrives damaged
  g.damage = true;
  const broken = await upload(item("The.Matrix.1999.2160p.mkv", matrix), matrix);
  g.damage = false;
  check("a damaged one is thrown away and said so", broken.status === 400 && /isn't the same/.test(broken.body.error), broken);
  const bad = [...files.values()].find((f) => f.name.includes("2160p"));
  check("it's in the trash, and not in the library", bad.trashed && !(await videoOf(bad.id)));

  // --- another cut
  const cut = await upload({ ...item("The.Matrix.1999.B.mkv", bytes, { version: "Cut B" }), size: 1500 }, Buffer.concat([bytes]));
  check("sending less than all of it doesn't finish", cut.status === 400);
  const cutBytes = randomBytes(900);
  const cutB = (await upload(item("The.Matrix.1999.B.mkv", cutBytes, { version: "Cut B" }), cutBytes)).body;
  check("a second cut keeps its name beside the first", (await videoOf(cutB.fileId))?.versionLabel === "Cut B" && (await videoOf(filmId)) !== null);

  // --- a better copy of a file put there by hand
  await db.collection("watchProgress").insertOne({ userId: "viewer@smoke.test", fileId: "old-film", parentFolderId: ROOT, positionSeconds: 1234, durationSeconds: 7000, updatedAt: new Date() });
  await db.collection("catalogVideos").updateOne({ _id: "old-film" }, { $set: { title: "Weapons, ours", titleOverridden: true, introStart: 7 } });
  const better = randomBytes(1200);
  const swap = (await upload(item("Weapons.2025.1080p.mkv", better, { title: "Weapons", tmdbId: "1078605", year: 2025, replaces: "old-film" }), better)).body;
  const took = await videoOf(swap.fileId);
  check("it takes the old one's place, name and settings", took?.title === "Weapons, ours" && took.introStart === 7 && took.status === "published" && !(await videoOf("old-film")), took);
  check("and everyone's place in it", (await db.collection("watchProgress").findOne({ fileId: swap.fileId }))?.positionSeconds === 1234);
  check("the admin's told the old file is theirs to delete", /Delete Weapons\.2025\.720p\.mkv/.test(swap.note), swap);

  // --- episodes: a season that's there already, a new one, and a new series
  const ep = (fileName, title, tmdbId, season, episode, extra) => item(fileName, Buffer.alloc(0), { kind: "tv", title, tmdbId, year: 2011, season, episode, ...extra });
  const putEp = async (...args) => {
    const data = randomBytes(700);
    return (await upload({ ...ep(...args), size: data.length }, data)).body;
  };
  const e2 = await putEp("GA1532~1.MKV", "Game of Thrones", "1399", 1, 2);
  const e2doc = await videoOf(e2.fileId);
  check("an episode joins the season that's there", e2doc?.parentFolderId === "got-s1" && e2doc.status === "published", e2doc);
  check("named from TMDb, whatever its file was called", e2doc?.title === "Game of Thrones 1x2" && e2doc.episodeOrder === 2 && /^S01E02 /.test(e2doc.driveName), e2doc);
  const s2 = await putEp("Game.of.Thrones.S02E01.mkv", "Game of Thrones", "1399", 2, 1);
  const s2doc = await videoOf(s2.fileId);
  const s2folder = await folderOf(s2doc.parentFolderId);
  check("a new season joins the series that's there", s2folder?.parentFolderId === "got" && s2folder.tmdbSeason === 2 && s2folder.status === "published", s2folder);
  const both = await api(U, { method: "POST", body: { uploads: [1, 2].map((n) => ({ ...ep(`The.Office.S01E0${n}.mkv`, "The Office", "2316", 1, n), size: 700, publish: false })) } });
  const office = await Promise.all(both.body.uploads.map(async (u) => {
    const data = randomBytes(700);
    await send((await api(`${U}/${u.id}/start`, { method: "POST" })).body.url, data);
    return (await api(`${U}/${u.id}/finish`, { method: "POST", body: { md5: md5(data) } })).body;
  }));
  const officeDocs = await Promise.all(office.map((o) => videoOf(o.fileId)));
  check("two episodes at once make one series and one season", officeDocs[0]?.parentFolderId === officeDocs[1]?.parentFolderId && [...files.values()].filter((f) => f.name.startsWith("The Office")).length === 1, officeDocs);
  const officeSeries = await folderOf((await folderOf(officeDocs[0].parentFolderId)).parentFolderId);
  check("matched to TMDb, in the library's root", officeSeries?.parentFolderId === ROOT && officeSeries.artwork?.tmdbId === "2316");
  check("and kept hidden when asked", officeDocs[0].status === "curated" && officeSeries.status === "curated");

  // --- a scan afterwards
  const where = async () => JSON.stringify([
    (await db.collection("catalogVideos").find({}, { projection: { parentFolderId: 1, status: 1, title: 1 } }).sort({ _id: 1 }).toArray()),
    (await db.collection("catalogFolders").find({}, { projection: { parentFolderId: 1, status: 1 } }).sort({ _id: 1 }).toArray()),
  ]);
  const before = await where();
  const again = (await scan()).body;
  check("a scan moves, adds and removes nothing", (await where()) === before && again.videosAdded === 0 && again.videosDeleted === 0 && again.foldersAdded === 0 && again.foldersDeleted === 0, [again, before, await where()]);
  g.down.add(home.id);
  const away = (await scan()).body;
  check("with the uploads folder unreadable, nothing's taken for deleted", away.videosDeleted === 0 && away.foldersDeleted === 0 && (await where()) === before, away);
  g.down.clear();

  // --- deleting one that was uploaded
  check("an upload can be deleted from admin", (await api(`/api/admin/catalog/video/${cutB.fileId}`, { method: "DELETE" })).status === 200 && files.get(cutB.fileId).trashed);
  check("a file put there by hand still can't be, without the right to", (await api("/api/admin/catalog/video/got-101", { method: "DELETE" })).status === 502);

  // --- the series put there by hand goes: what was uploaded to it stays
  files.get("got").trashed = true;
  await scan();
  await scan();
  const kept = await videoOf(s2.fileId);
  const series = kept && (await folderOf((await folderOf(kept.parentFolderId))?.parentFolderId));
  check("uploaded episodes outlive the folder they stood in for", series?.parentFolderId === ROOT && series._id !== "got", [kept, series]);

  // --- taking one off the list, and Google taking the sign-in back
  const dropped = (await api(U, { method: "POST", body: { uploads: [item("x.mkv", bytes)] } })).body.uploads[0].id;
  await api(`${U}/${dropped}/start`, { method: "POST" });
  const open = sessions.size;
  check("one that's taken off the list is dropped at Google too", (await api(`${U}/${dropped}`, { method: "DELETE" })).status === 200 && sessions.size === open - 1);
  g.revoked = true;
  const late = await api(U, { method: "POST", body: { uploads: [item("y.mkv", bytes)] } });
  check("when Google signs Campfire out, it says so", late.status === 400 && /signed Campfire out/.test(late.body.error), late);
  check("and Settings shows it", (await api(D)).body.connected === false);
  check("signing in again puts it right", (await back({ code: "good-code", state: (await connect()).searchParams.get("state") })).location.endsWith("drive=connected") && (await api(D)).body.connected === true);
  check("the same folder's used again", [...files.values()].filter((f) => f.name === "Campfire uploads").length === 1);
  await api(D, { method: "DELETE" });
  check("disconnecting leaves the library as it is", (await api(D)).body.connected === false && (await scan()).body.videosDeleted === 0);
} catch (error) {
  if (error !== DONE) failures.push(`stopped: ${error.stack}`);
} finally {
  for (const p of started) p.kill();
  child.kill();
  googleServer.close();
  tmdb.close();
  await db.dropDatabase();
  await mongo.close();
  await sleep(started.length ? 800 : 0);
  for (const dir of [...dirs.map(([, d]) => d), ...temp]) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
console.log(`${pass} passed, ${failures.length} failed`);
for (const f of failures) console.log(`  FAIL ${f.slice(0, 1500)}`);
if (failures.length) console.log(log.split("\n").filter((l) => !/Tracks|File starts/.test(l)).slice(-40).join("\n"));
process.exit(failures.length ? 1 : 0);
