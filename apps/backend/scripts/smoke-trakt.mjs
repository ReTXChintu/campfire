// End-to-end check of Trakt sync (lib/trakt.ts, routes/trakt.ts): linking with a device code,
// what comes from Trakt, what goes to it, refreshing a token, and a link Trakt has revoked.
//
//   node apps/backend/scripts/smoke-trakt.mjs [path/to/.env]
//
// Uses a throwaway database (`campfire_trakt_smoke`, dropped at the end) and local stand-ins for
// Trakt and TMDb. Needs the backend .env (MONGODB_URI).

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MongoClient } from "mongodb";

const envPath = process.argv.slice(2).find((a) => !a.startsWith("--")) || join(import.meta.dirname, "..", ".env");
const envText = readFileSync(envPath, "utf-8");
const envValue = (name) => envText.match(new RegExp(`^${name}=(.*)$`, "m"))?.[1].trim().replace(/^"|"$/g, "");
const DB_NAME = "campfire_trakt_smoke";
const PORT = Number(process.env.SMOKE_PORT || 4203);
const TMDB_PORT = PORT + 1;
const TRAKT_PORT = PORT + 2;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
const failures = [];
function check(name, condition, detail) {
  if (condition) pass++;
  else failures.push(`${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ""}`);
}

// --- TMDb: just enough for a title's card ------------------------------------------------------------
const tmdb = createServer((req, res) => {
  const url = new URL(req.url, "http://mock");
  const json = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (url.pathname.startsWith("/genre/")) return json(200, { genres: [] });
  const title = url.pathname.match(/^\/(movie|tv)\/(\d+)$/);
  if (title) {
    return json(200, title[1] === "movie"
      ? { id: Number(title[2]), title: `Film ${title[2]}`, poster_path: "/p.jpg", release_date: "2020-01-01" }
      : { id: Number(title[2]), name: `Show ${title[2]}`, poster_path: "/p.jpg", first_air_date: "2020-01-01", seasons: [1, 2, 3].map((n) => ({ season_number: n, episode_count: 5 })) });
  }
  return json(404, {});
}).listen(TMDB_PORT);

// --- Trakt ---------------------------------------------------------------------------------------------
const ids = (tmdbId) => ({ ids: { tmdb: tmdbId, trakt: tmdbId + 1 } });
let approved = false;
let revoked = false;
let liveToken = "access-1";
const seen = { calls: [], history: [], refreshes: 0, badHeaders: 0 };
// What Trakt keeps when playback stops partway (a scrobbler leaves it there).
const playback = [
  { progress: 43.2, paused_at: "2026-12-01T10:00:00.000Z", type: "movie", movie: ids(104) },
  { progress: 60, paused_at: "2026-12-01T11:00:00.000Z", type: "episode", show: ids(500), episode: { season: 2, number: 2 } },
  // An episode already watched past, a film as good as finished, and one Trakt can't name.
  { progress: 30, paused_at: "2026-12-02T11:00:00.000Z", type: "episode", show: ids(500), episode: { season: 1, number: 3 } },
  { progress: 97, paused_at: "2026-12-01T12:00:00.000Z", type: "movie", movie: ids(105) },
  { progress: 50, paused_at: "2026-12-01T12:00:00.000Z", type: "episode", show: { ids: { tmdb: null } }, episode: { season: 1, number: 1 } },
  { progress: 12, paused_at: "2026-12-01T13:00:00.000Z", type: "episode", show: ids(504), episode: { season: 1, number: 1 } },
];
const trakt = createServer((req, res) => {
  const url = new URL(req.url, "http://mock");
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const body = raw ? JSON.parse(raw) : null;
    const json = (status, payload) => res.writeHead(status, { "content-type": "application/json" }).end(payload === undefined ? "" : JSON.stringify(payload));
    seen.calls.push(`${req.method} ${url.pathname}`);
    if (req.headers["trakt-api-version"] !== "2" || req.headers["trakt-api-key"] !== "smoke-client") seen.badHeaders++;
    if (url.pathname === "/oauth/device/code") {
      return json(body?.client_id === "smoke-client" ? 200 : 403, { device_code: "device-1", user_code: "AB12CD34", verification_url: "https://trakt.tv/activate", expires_in: 600, interval: 1 });
    }
    if (url.pathname === "/oauth/device/token") {
      if (body?.code !== "device-1" || body.client_secret !== "smoke-secret") return json(404);
      return approved ? json(200, { access_token: liveToken, refresh_token: "refresh-1", expires_in: 86400 }) : json(400);
    }
    if (url.pathname === "/oauth/token") {
      if (body?.grant_type !== "refresh_token" || body.refresh_token !== "refresh-1") return json(401);
      seen.refreshes++;
      liveToken = "access-2";
      return json(200, { access_token: liveToken, refresh_token: "refresh-1", expires_in: 86400 });
    }
    if (revoked || req.headers.authorization !== `Bearer ${liveToken}`) return json(401);
    if (url.pathname === "/users/settings") return json(200, { user: { username: "asha" } });
    if (url.pathname === "/sync/watched/movies") return json(200, [{ movie: ids(100), plays: 1 }, { movie: { ids: { tmdb: null } } }]);
    if (url.pathname === "/sync/watched/shows") {
      return json(200, [
        { show: ids(500), seasons: [{ number: 0, episodes: [{ number: 9 }] }, { number: 1, episodes: [1, 2, 3, 4, 5].map((number) => ({ number })) }, { number: 2, episodes: [{ number: 1 }] }] },
        { show: ids(502), seasons: [{ number: 1, episodes: [{ number: 2 }] }] },
      ]);
    }
    if (url.pathname === "/sync/ratings/movies") return json(200, [{ rating: 9, movie: ids(101) }, { rating: 6, movie: ids(103) }]);
    if (url.pathname === "/sync/ratings/shows") return json(200, [{ rating: 3, show: ids(501) }]);
    if (url.pathname === "/sync/watchlist/movies") return json(200, [{ movie: ids(102) }]);
    if (url.pathname === "/sync/watchlist/shows") return json(200, [{ show: ids(503) }]);
    if (url.pathname === "/sync/playback") return json(200, playback);
    if (url.pathname === "/sync/history" && req.method === "POST") {
      seen.history.push(body);
      return json(201, { added: {} });
    }
    return json(404);
  });
}).listen(TRAKT_PORT);

const mongo = await new MongoClient(envValue("MONGODB_URI")).connect();
const db = mongo.db(DB_NAME);
await db.dropDatabase();
const artworkDir = mkdtempSync(join(tmpdir(), "campfire-trakt-artwork-"));
const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
  cwd: join(import.meta.dirname, ".."),
  env: {
    ...process.env, PORT: String(PORT), MONGODB_DB_NAME: DB_NAME, ARTWORK_DIR: artworkDir, TRICKPLAY: "off", RATE_LIMITS: "off",
    TMDB_API_KEY: "mock", TMDB_API_BASE: `http://127.0.0.1:${TMDB_PORT}`,
    TRAKT_CLIENT_ID: "smoke-client", TRAKT_CLIENT_SECRET: "smoke-secret", TRAKT_API_BASE: `http://127.0.0.1:${TRAKT_PORT}`, TRAKT_PLAYBACK_EVERY_MS: "1",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
child.stdout.on("data", (d) => (log += d));
child.stderr.on("data", (d) => (log += d));

async function api(path, { token, method = "GET", body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  return { status: res.status, body: parsed };
}

try {
  for (let i = 0; i < 180; i++) {
    if ((await fetch(`${BASE}/api/health/db`).catch(() => null))?.ok) break;
    await sleep(500);
  }
  const signUp = async (name) => (await api("/auth/signup", { method: "POST", body: { email: `${name}@smoke.test`, password: "smoke-pass-1", name } })).body.token;
  const viewer = await signUp("viewer");
  const other = await signUp("other");
  const post = (path, token = viewer) => api(path, { token, method: "POST" });
  const status = async (token = viewer) => (await api("/api/trakt", { token })).body;
  const settled = async () => {
    for (let i = 0; i < 40; i++) {
      const s = await status();
      if (s.lastSyncAt || s.lastError) return s;
      await sleep(250);
    }
    return status();
  };

  // What the viewer already has in Campfire, before linking.
  const put = (path, body) => api(path, { token: viewer, method: "PUT", body });
  await put("/api/opinions/movie/200", { watched: true }); // a film watched here: goes to Trakt
  await put("/api/opinions/movie/100", { watched: true }); // one Trakt already has: doesn't
  await put("/api/opinions/tv/501", { rating: "like" }); // a rating given here: Trakt's doesn't replace it
  const played = (fileId, done) =>
    api("/api/progress", { token: viewer, method: "POST", body: { fileId, parentFolderId: "title", positionSeconds: done ? 60 : 10, durationSeconds: 60 } });
  await played("tmdb:tv:600:s1e2", true); // an episode finished here: goes
  await played("tmdb:tv:600:s1e3", false); // one only started: doesn't
  await played("tmdb:tv:500:s1e1", true); // one Trakt already has: doesn't

  // ---- linking ----
  check("it needs signing in", (await api("/api/trakt")).status === 401);
  let s = await status();
  check("Trakt is on offer, not linked", s.available === true && s.linked === false && s.username === null, s);
  check("nothing to sync before linking", (await post("/api/trakt/sync")).status === 409);
  const link = (await post("/api/trakt/link")).body;
  check("linking gives a code to enter on Trakt", link.userCode === "AB12CD34" && link.verificationUrl === "https://trakt.tv/activate" && link.expiresInSeconds === 600, link);
  check("until it's entered, waiting", (await post("/api/trakt/link/poll")).body.state === "waiting");
  check("and not linked", (await status()).linked === false);
  check("someone else's poll is theirs", (await post("/api/trakt/link/poll", other)).body.state === "expired");
  approved = true;
  check("once entered, linked", (await post("/api/trakt/link/poll")).body.state === "linked");
  s = await settled();
  check("with the Trakt name, and synced at once", s.linked === true && s.username === "asha" && !!s.lastSyncAt && s.lastError === null, s);
  const stored = await db.collection("traktLinks").findOne({ _id: "viewer@smoke.test" });
  check("the tokens are sealed at rest", !!stored.accessToken && !JSON.stringify(stored).includes("access-1") && !JSON.stringify(stored).includes("refresh-1"));

  // ---- from Trakt ----
  check("the count of what came in", s.lastSync.fromTrakt.series === 2 && s.lastSync.fromTrakt.ratings === 1 && s.lastSync.fromTrakt.watchlist === 2 && s.lastSync.fromTrakt.films === 0, s.lastSync);
  const tracked = (await api("/api/tracking", { token: viewer })).body.items;
  const show = tracked.find((t) => t.tmdbId === "500");
  check("a watched series is tracked at its latest episode, specials aside", show?.season === 2 && show.episode === 1 && show.service === "Trakt" && show.next?.episode === 2, show);
  check("another too", tracked.find((t) => t.tmdbId === "502")?.episode === 2);
  // ---- stopped partway ----
  check("what was stopped partway is counted", s.lastSync.fromTrakt.inProgress === 3, s.lastSync.fromTrakt);
  const film = tracked.find((t) => t.tmdbId === "104");
  check("a film stopped partway is tracked with how far", film?.paused?.percent === 43 && film.paused.season === null && film.service === "Trakt", film);
  check("an episode stopped partway shows on its series", show?.paused?.season === 2 && show.paused.episode === 2 && show.paused.percent === 60, show?.paused);
  const fresh = tracked.find((t) => t.tmdbId === "504");
  check("a series only started is tracked from it", fresh?.season === null && fresh.paused?.episode === 1 && fresh.paused.percent === 12, fresh);
  check("something as good as finished isn't", !tracked.some((t) => t.tmdbId === "105"));
  const opinions = (await api("/api/opinions", { token: viewer })).body.opinions;
  const opinion = (type, id) => opinions.find((o) => o.type === type && o.id === id);
  check("a high rating is a like", opinion("movie", "101")?.rating === "like", opinion("movie", "101"));
  check("a middling one is nothing", !opinion("movie", "103"));
  check("a rating given here stays, whatever Trakt says", opinion("tv", "501")?.rating === "like", opinion("tv", "501"));
  const list = (await api("/api/watchlist", { token: viewer })).body.items.map((t) => `${t.tmdbType}:${t.tmdbId}`).sort().join();
  check("the Trakt watchlist is on My list", list === "movie:102,tv:503", list);

  // ---- to Trakt ----
  check("one history call", seen.history.length === 1, seen.history.length);
  const sent = seen.history[0];
  check("the film watched here went, not the one Trakt had", sent?.movies.length === 1 && sent.movies[0].ids.tmdb === 200 && !!sent.movies[0].watched_at, sent?.movies);
  check("the episode finished here went, alone", sent?.shows.length === 1 && sent.shows[0].ids.tmdb === 600 && sent.shows[0].seasons.length === 1 && sent.shows[0].seasons[0].number === 1 && sent.shows[0].seasons[0].episodes.map((e) => e.number).join() === "2", sent?.shows);
  check("counted", s.lastSync.toTrakt.films === 1 && s.lastSync.toTrakt.episodes === 1, s.lastSync.toTrakt);
  check("every call carried Trakt's headers", seen.badHeaders === 0, seen.badHeaders);

  // ---- again ----
  const again = await post("/api/trakt/sync");
  check("a second sync brings and sends nothing new", again.status === 200 && Object.values(again.body.fromTrakt).every((n) => n === 0) && again.body.toTrakt.films === 0 && again.body.toTrakt.episodes === 0 && seen.history.length === 1, again.body);
  await put("/api/tracking/tv/500", { season: 3, episode: 1 });
  await post("/api/trakt/sync");
  const kept = (await api("/api/tracking", { token: viewer })).body.items.find((t) => t.tmdbId === "500");
  check("a place kept by hand that's further on stays", kept?.season === 3 && kept.episode === 1 && kept.service === "Trakt", kept);
  check("and the episode stopped at before it is no longer where to carry on", kept?.paused === null, kept?.paused);
  // Between syncs, opening the list asks Trakt where they've got to.
  playback[0] = { progress: 70.6, paused_at: "2026-12-03T10:00:00.000Z", type: "movie", movie: ids(104) };
  await sleep(20);
  const later = (await api("/api/tracking", { token: viewer })).body.items.find((t) => t.tmdbId === "104");
  check("opening the list brings the latest position", later?.paused?.percent === 71, later?.paused);
  await put("/api/opinions/movie/201", { watched: true });
  const more = await post("/api/trakt/sync");
  check("something new watched here goes on the next sync", more.body.toTrakt.films === 1 && seen.history.length === 2 && seen.history[1].movies[0].ids.tmdb === 201, more.body);

  // ---- a token running out ----
  await db.collection("traktLinks").updateOne({ _id: "viewer@smoke.test" }, { $set: { tokenExpiresAt: new Date(Date.now() - 1000) } });
  const refreshed = await post("/api/trakt/sync");
  check("a token that's run out is renewed", refreshed.status === 200 && seen.refreshes === 1, { status: refreshed.status, refreshes: seen.refreshes });

  // ---- Trakt says no ----
  revoked = true;
  check("a link Trakt has revoked fails", (await post("/api/trakt/sync")).status === 502);
  s = await status();
  check("and is over, saying so", s.linked === false && /link your account again/i.test(s.lastError ?? ""), s);
  const listed = await api("/api/tracking", { token: viewer });
  check("the list still answers, with what it had", listed.status === 200 && listed.body.items.find((t) => t.tmdbId === "104")?.paused?.percent === 71, listed.status);
  check("what came from Trakt stays", (await api("/api/watchlist", { token: viewer })).body.items.length === 2);
  revoked = false;

  // ---- unlinking ----
  check("the other viewer was never linked", (await status(other)).linked === false);
  check("unlinking forgets it", (await api("/api/trakt/link", { token: viewer, method: "DELETE" })).status === 200 && (await db.collection("traktLinks").countDocuments({ _id: "viewer@smoke.test" })) === 0);
} catch (error) {
  failures.push(`crashed: ${error instanceof Error ? error.stack : error}`);
  console.log(log.slice(-2500));
} finally {
  child.kill();
  tmdb.close();
  trakt.close();
  await db.dropDatabase().catch(() => {});
  await mongo.close();
  rmSync(artworkDir, { recursive: true, force: true });
}

console.log(`${pass} passed, ${failures.length} failed`);
for (const f of failures) console.log(`  FAIL ${f}`);
process.exit(failures.length ? 1 : 0);
