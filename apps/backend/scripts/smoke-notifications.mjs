// End-to-end check of the inbox (lib/notifications.ts) and what fills it: a new episode of a
// followed series and a saved title arriving in the library (lib/airings.ts), and a request being
// added or declined (routes/admin/requests.ts).
//
//   node apps/backend/scripts/smoke-notifications.mjs [path/to/.env]
//
// Uses made-up catalog docs in a throwaway database (`campfire_notify_smoke`, dropped at the end)
// and a local mock of TMDb. The backend is restarted between rounds, because TMDb answers are
// cached in memory for hours. Needs the backend .env (MONGODB_URI, admin login).

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MongoClient } from "mongodb";

const envPath = process.argv.slice(2).find((a) => !a.startsWith("--")) || join(import.meta.dirname, "..", ".env");
const envText = readFileSync(envPath, "utf-8");
const envValue = (name) => envText.match(new RegExp(`^${name}=(.*)$`, "m"))?.[1].trim().replace(/^"|"$/g, "");
const ROOT = envValue("DRIVE_ROOT_FOLDER_ID");
const DB_NAME = "campfire_notify_smoke";
const PORT = Number(process.env.SMOKE_PORT || 4191);
const MOCK_PORT = PORT + 1;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

let pass = 0;
const failures = [];
function check(name, condition, detail) {
  if (condition) pass++;
  else failures.push(`${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ""}`);
}

// --- TMDb: one series whose latest episode the test moves on ----------------------------------------
let latest = { season_number: 1, episode_number: 1, name: "Pilot", air_date: day(-30) };
const mock = createServer((req, res) => {
  const url = new URL(req.url, "http://mock");
  const json = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (url.pathname.startsWith("/genre/")) return json(200, { genres: [{ id: 18, name: "Drama" }] });
  if (url.pathname === "/tv/500") return json(200, { id: 500, name: "Space Show", poster_path: "/s.jpg", genres: [{ id: 18, name: "Drama" }], last_episode_to_air: latest });
  if (url.pathname === "/tv/501") return json(200, { id: 501, name: "Quiet Show", poster_path: "/q.jpg", last_episode_to_air: { season_number: 2, episode_number: 4, air_date: day(-400) } });
  if (url.pathname === "/movie/901") return json(200, { id: 901, title: "Awaited Film", poster_path: "/a.jpg", release_date: "2020-01-01" });
  if (url.pathname === "/movie/902") return json(200, { id: 902, title: "Already Here", poster_path: "/h.jpg", release_date: "2020-01-01" });
  return json(404, {});
}).listen(MOCK_PORT);

const mongo = await new MongoClient(envValue("MONGODB_URI")).connect();
const db = mongo.db(DB_NAME);
await db.dropDatabase();
const now = new Date();
const artwork = (tmdbType, tmdbId, title) => ({
  source: "link", tmdbType, tmdbId, title, year: 2020, overview: null, backdropPath: null, posterPath: null, matchedAt: now,
  tagline: null, runtimeMinutes: 100, genres: ["Drama"], certificate: null, rating: null, logoPath: null, seasonCount: null, episodeCount: null, cast: [],
});
const video = (id, parentFolderId, title, extra = {}) => ({
  _id: id, parentFolderId, driveName: `${title}.mp4`, mimeType: "video/mp4", sizeBytes: 1, durationSeconds: 60,
  status: "published", title, subtitleSetIds: [], introStart: null, introEnd: null, outroStart: null,
  episodeOrder: null, titleOverridden: true, introOverridden: false, renditions: {}, createdAt: now, curatedAt: now,
  curatedBy: "smoke", updatedAt: now, artworkAutoOff: true, ...extra,
});
await db.collection("catalogFolders").insertOne({
  _id: "show", parentFolderId: ROOT, driveName: "Space Show", status: "published", title: "Space Show", thumbnailFileId: null,
  artwork: artwork("tv", "500", "Space Show"), episodeArtworkOff: true, createdAt: now, curatedAt: now, curatedBy: "smoke", updatedAt: now,
});
await db.collection("catalogVideos").insertMany([
  video("ep1", "show", "E1", { episodeOrder: 1, episodeArtwork: { seriesTmdbId: "500", season: 1, episode: 1, name: "Pilot", overview: null, stillPath: null, airDate: null, runtimeMinutes: null, rating: null, matchedAt: now } }),
  video("here", ROOT, "Already Here", { artwork: artwork("movie", "902", "Already Here") }),
]);

const artworkDir = mkdtempSync(join(tmpdir(), "campfire-notify-artwork-"));
let child = null;
let log = "";
async function start() {
  child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: join(import.meta.dirname, ".."),
    env: {
      ...process.env, PORT: String(PORT), MONGODB_DB_NAME: DB_NAME, ARTWORK_DIR: artworkDir, TRICKPLAY: "off", RATE_LIMITS: "off",
      TMDB_API_KEY: "mock", TMDB_API_BASE: `http://127.0.0.1:${MOCK_PORT}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  for (let i = 0; i < 180; i++) {
    if ((await fetch(`${BASE}/api/health/db`).catch(() => null))?.ok) return;
    await sleep(500);
  }
  throw new Error("backend didn't start");
}
async function stop() {
  if (!child) return;
  const done = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  await done;
  child = null;
}
async function api(path, { token, method = "GET", body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

try {
  await start();
  const login = async (email, password) => (await api("/auth/login", { method: "POST", body: { email, password } })).body.token;
  let admin = await login(envValue("ADMIN_EMAIL"), envValue("ADMIN_PASSWORD"));
  const tokens = {};
  for (const name of ["saver", "fan", "hater", "watcher", "bystander"]) {
    tokens[name] = (await api("/auth/signup", { method: "POST", body: { email: `${name}@smoke.test`, password: "smoke-pass-1", name } })).body.token;
  }
  const inbox = async (name) => (await api("/api/notifications", { token: tokens[name] })).body;
  const runCheck = async () => (await api("/api/notifications/check", { token: admin, method: "POST" })).body;
  const put = (name, path, body) => api(path, { token: tokens[name], method: "PUT", body });

  check("the inbox needs signing in", (await api("/api/notifications")).status === 401);
  check("it starts empty", (await inbox("saver")).unread === 0 && (await inbox("saver")).items.length === 0);
  check("only the admin runs the check by hand", (await api("/api/notifications/check", { token: tokens.saver, method: "POST" })).status === 403);

  // Who follows the series: a saver, someone who liked it, someone who's been watching it.
  await put("saver", "/api/watchlist/tv/500", { saved: true });
  await put("fan", "/api/opinions/tv/500", { rating: "like" });
  await put("hater", "/api/watchlist/tv/500", { saved: true });
  await put("hater", "/api/opinions/tv/500", { rating: "dislike" });
  await api("/api/progress", { token: tokens.watcher, method: "POST", body: { fileId: "ep1", parentFolderId: "show", positionSeconds: 20, durationSeconds: 60 } });
  await put("saver", "/api/watchlist/tv/501", { saved: true });
  // And two films on a list: one the library already has, one it doesn't yet.
  await put("saver", "/api/watchlist/movie/902", { saved: true });
  await put("saver", "/api/watchlist/movie/901", { saved: true });

  let made = await runCheck();
  check("the first look at a series only records where it's up to", made.episodes === 0, made);
  check("a title already in the library when saved is no news", made.arrivals === 0, made);
  check("so nobody has been told anything", (await inbox("saver")).items.length === 0 && (await inbox("fan")).items.length === 0);

  // ---- a new episode airs ----
  await stop();
  latest = { season_number: 1, episode_number: 2, name: "The Second One", air_date: day(-1) };
  await start();
  admin = await login(envValue("ADMIN_EMAIL"), envValue("ADMIN_PASSWORD"));
  made = await runCheck();
  check("three followers are told", made.episodes === 3, made);
  const saver = await inbox("saver");
  check("the saver is told", saver.unread === 1 && saver.items[0]?.kind === "new-episode", saver);
  check("with the series, the episode and its name", saver.items[0]?.title === "New episode of Space Show" && saver.items[0]?.body === "Season 1, episode 2: The Second One", saver.items[0]);
  check("and where it goes", saver.items[0]?.target.kind === "title" && saver.items[0]?.target.type === "tv" && saver.items[0]?.target.id === "500" && /s\.jpg$/.test(saver.items[0]?.imageUrl ?? ""), saver.items[0]);
  check("so is the one who liked it", (await inbox("fan")).unread === 1);
  check("and the one watching it", (await inbox("watcher")).unread === 1);
  check("not the one who disliked it, though it's on their list", (await inbox("hater")).items.length === 0);
  check("nor someone who never touched it", (await inbox("bystander")).items.length === 0);
  check("a series with nothing new says nothing", !saver.items.some((n) => n.title.includes("Quiet Show")));

  made = await runCheck();
  check("checking again tells nobody twice", made.episodes === 0 && (await inbox("saver")).items.length === 1, made);

  // ---- an old episode appears on TMDb: a correction, not news ----
  await stop();
  latest = { season_number: 1, episode_number: 3, name: "From the vault", air_date: day(-200) };
  await start();
  admin = await login(envValue("ADMIN_EMAIL"), envValue("ADMIN_PASSWORD"));
  made = await runCheck();
  check("an episode that aired long ago isn't announced", made.episodes === 0 && (await inbox("saver")).items.length === 1, made);

  // ---- a saved film arrives in the library ----
  await db.collection("catalogVideos").insertOne(video("arrived", ROOT, "Awaited Film", { artwork: artwork("movie", "901", "Awaited Film") }));
  made = await runCheck();
  check("a saved title arriving in the library is told once", made.arrivals === 1, made);
  const arrival = (await inbox("saver")).items[0];
  check("to its saver, pointing at the library's copy", arrival?.kind === "list-arrived" && arrival.title === "Awaited Film is now in Campfire" && arrival.target.kind === "video" && arrival.target.id === "arrived", arrival);
  check("and not again", (await runCheck()).arrivals === 0);

  // ---- reading ----
  check("two unread now", (await inbox("saver")).unread === 2);
  check("ids have to be a list", (await api("/api/notifications/read", { token: tokens.saver, method: "POST", body: { ids: "all" } })).status === 400);
  await api("/api/notifications/read", { token: tokens.saver, method: "POST", body: { ids: [arrival.id, "not-an-id"] } });
  let after = await inbox("saver");
  check("one can be marked read", after.unread === 1 && after.items.find((n) => n.id === arrival.id)?.read === true, after);
  await api("/api/notifications/read", { token: tokens.fan, method: "POST", body: { ids: [after.items.find((n) => !n.read).id] } });
  check("but not someone else's", (await inbox("saver")).unread === 1);
  await api("/api/notifications/read", { token: tokens.saver, method: "POST", body: {} });
  after = await inbox("saver");
  check("or all at once, and they stay listed", after.unread === 0 && after.items.length === 2, after);

  // ---- requests ----
  const asked = (await api("/api/requests", { token: tokens.bystander, method: "POST", body: { title: "Wanted Film", refLink: "https://www.themoviedb.org/movie/901" } })).body;
  const requestId = asked.request?.id ?? asked.request?._id ?? asked.id;
  check("a request is made", !!requestId, asked);
  await api(`/api/requests/${requestId}/upvote`, { token: tokens.fan, method: "POST", body: { wantsIt: true } });
  const patch = (body) => api(`/api/admin/requests/${requestId}`, { token: admin, method: "PATCH", body });
  await patch({ status: "planned" });
  check("a status in between isn't news", !(await inbox("bystander")).items.some((n) => n.kind.startsWith("request")));
  check("declining goes through", (await patch({ status: "declined", adminNote: "Not available anywhere yet." })).status === 200);
  const declined = (await inbox("bystander")).items[0];
  check("the requester hears, with the admin's note", declined?.kind === "request-declined" && declined.body === "Not available anywhere yet." && declined.target.kind === "requests", declined);
  check("so does whoever voted for it", (await inbox("fan")).items[0]?.kind === "request-declined");
  check("and nobody else", !(await inbox("watcher")).items.some((n) => n.kind.startsWith("request")));
  check("adding goes through", (await patch({ status: "added", catalogRef: { kind: "video", id: "arrived" } })).status === 200);
  const added = (await inbox("bystander")).items[0];
  check("the requester hears it's in, with where", added?.kind === "request-added" && added.title === "Wanted Film is now in Campfire" && added.target.kind === "video" && added.target.id === "arrived", added);
  await patch({ adminNote: "Enjoy." });
  check("a later edit doesn't tell them again", (await inbox("bystander")).items.filter((n) => n.kind === "request-added").length === 1);
} catch (error) {
  failures.push(`crashed: ${error instanceof Error ? error.stack : error}`);
  console.log(log.slice(-2500));
} finally {
  await stop();
  mock.close();
  await db.dropDatabase().catch(() => {});
  await mongo.close();
  rmSync(artworkDir, { recursive: true, force: true });
}

console.log(`${pass} passed, ${failures.length} failed`);
for (const f of failures) console.log(`  FAIL ${f}`);
process.exit(failures.length ? 1 : 0);
