// End-to-end check of kids mode (lib/ageLimit.ts): an account with an age limit sees and plays only
// what fits it, on every route, and can't lift the limit without the password.
//
//   node apps/backend/scripts/smoke-agelimit.mjs [path/to/.env]
//
// Uses made-up catalog docs in a throwaway database (`campfire_agelimit_smoke`, dropped at the
// end) and a local mock of TMDb. Needs the backend .env (MONGODB_URI, admin login).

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
const DB_NAME = "campfire_agelimit_smoke";
const PORT = Number(process.env.SMOKE_PORT || 4199);
const MOCK_PORT = PORT + 1;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
const failures = [];
function check(name, condition, detail) {
  if (condition) pass++;
  else failures.push(`${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ""}`);
}

// --- TMDb: titles with India's certificate, the US's, and none -------------------------------------
const film = (id, title, certs) => ({
  id, title, poster_path: `/p${id}.jpg`, release_date: "2020-01-01", genres: [{ id: 28, name: "Action" }],
  release_dates: { results: Object.entries(certs).map(([iso_3166_1, certification]) => ({ iso_3166_1, release_dates: [{ certification }] })) },
});
const TMDB = {
  "/movie/100": film(100, "For Everyone", { IN: "U" }),
  "/movie/101": film(101, "For Adults", { IN: "A" }),
  "/movie/102": film(102, "Unrated", {}),
  "/movie/103": film(103, "American Teen", { US: "PG-13" }),
  "/tv/500": { id: 500, name: "Family Show", poster_path: "/s.jpg", first_air_date: "2020-01-01", seasons: [{ season_number: 1, episode_count: 2 }], content_ratings: { results: [{ iso_3166_1: "IN", rating: "U/A 7+" }] } },
  "/tv/501": { id: 501, name: "Grown-up Show", poster_path: "/g.jpg", first_air_date: "2020-01-01", seasons: [{ season_number: 1, episode_count: 2 }], content_ratings: { results: [{ iso_3166_1: "US", rating: "TV-MA" }] } },
};
const mock = createServer((req, res) => {
  const url = new URL(req.url, "http://mock");
  const json = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (url.pathname.startsWith("/genre/")) return json(200, { genres: [{ id: 28, name: "Action" }] });
  if (TMDB[url.pathname]) return json(200, TMDB[url.pathname]);
  if (/\/(recommendations|videos)$/.test(url.pathname)) return json(200, { results: [] });
  if (/^\/tv\/\d+\/season\/1$/.test(url.pathname)) return json(200, { episodes: [{ episode_number: 1, name: "One", air_date: "2020-01-01" }, { episode_number: 2, name: "Two", air_date: "2020-01-08" }] });
  if (url.pathname.startsWith("/search/")) return json(200, { results: [{ id: 101, media_type: "movie", title: "For Adults", popularity: 9 }] });
  // Every list (trending, discover, …): something for the unlimited viewer's feed.
  return json(200, { results: [{ id: 101, title: "For Adults", poster_path: "/p101.jpg", backdrop_path: "/b.jpg", release_date: "2020-01-01", vote_average: 7, vote_count: 500, genre_ids: [28] }] });
}).listen(MOCK_PORT);

const mongo = await new MongoClient(envValue("MONGODB_URI")).connect();
const db = mongo.db(DB_NAME);
await db.dropDatabase();
const now = new Date();
const artwork = (tmdbType, tmdbId, title, certificate) => ({
  source: "link", tmdbType, tmdbId, title, year: 2020, overview: null, backdropPath: null, posterPath: null, matchedAt: now,
  tagline: null, runtimeMinutes: 100, genres: ["Action"], certificate, rating: { average: 7, count: 10 }, logoPath: null, seasonCount: null, episodeCount: null, cast: [],
});
const video = (id, parentFolderId, title, extra = {}) => ({
  _id: id, parentFolderId, driveName: `${title}.mp4`, mimeType: "video/mp4", sizeBytes: 1, durationSeconds: 60,
  status: "published", title, subtitleSetIds: [], introStart: null, introEnd: null, outroStart: null,
  episodeOrder: null, titleOverridden: true, introOverridden: false, renditions: {}, createdAt: now, curatedAt: now,
  curatedBy: "smoke", updatedAt: now, artworkAutoOff: true, ...extra,
});
const folder = (id, parentFolderId, title, extra = {}) => ({
  _id: id, parentFolderId, driveName: title, status: "published", title, thumbnailFileId: null,
  episodeArtworkOff: true, createdAt: now, curatedAt: now, curatedBy: "smoke", updatedAt: now, ...extra,
});
await db.collection("catalogFolders").insertMany([
  folder("show", ROOT, "Family Show", { artwork: artwork("tv", "500", "Family Show", "U/A 7+") }),
  folder("show-s1", "show", "Season 1"),
  folder("grown", ROOT, "Grown-up Show", { artwork: artwork("tv", "501", "Grown-up Show", "TV-MA") }),
]);
await db.collection("catalogVideos").insertMany([
  video("kids", ROOT, "For Everyone", { artwork: artwork("movie", "100", "For Everyone", "U") }),
  video("teen", ROOT, "Teen Film", { artwork: artwork("movie", "103", "Teen Film", "U/A 13+") }),
  video("adult", ROOT, "For Adults", { artwork: artwork("movie", "101", "For Adults", "A") }),
  video("unrated", ROOT, "Unrated", { artwork: artwork("movie", "102", "Unrated", null) }),
  video("home", ROOT, "Home video"),
  video("ep1", "show-s1", "E1", { episodeOrder: 1 }),
  video("epA", "grown", "E1", { episodeOrder: 1 }),
]);

const artworkDir = mkdtempSync(join(tmpdir(), "campfire-agelimit-artwork-"));
const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
  cwd: join(import.meta.dirname, ".."),
  env: {
    ...process.env, PORT: String(PORT), MONGODB_DB_NAME: DB_NAME, ARTWORK_DIR: artworkDir, TRICKPLAY: "off", RATE_LIMITS: "off",
    TMDB_API_KEY: "mock", TMDB_API_BASE: `http://127.0.0.1:${MOCK_PORT}`,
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
  const kid = await signUp("kid");
  const grownUp = await signUp("grownup");
  const admin = (await api("/auth/login", { method: "POST", body: { email: envValue("ADMIN_EMAIL"), password: envValue("ADMIN_PASSWORD") } })).body.token;
  const get = (path, token = kid) => api(path, { token });
  const setLimit = (ageLimit, password = "smoke-pass-1", token = kid) => api("/auth/me/age-limit", { token, method: "PUT", body: { ageLimit, password } });
  const titles = async (token = kid) => {
    const lib = (await get("/api/library", token)).body;
    return [...lib.folders, ...lib.videos].map((t) => t.id).sort().join(",");
  };

  // Something half-watched before any limit: a film that won't fit one.
  await api("/api/progress", { token: kid, method: "POST", body: { fileId: "adult", parentFolderId: ROOT, positionSeconds: 20, durationSeconds: 60 } });
  await api("/api/progress", { token: kid, method: "POST", body: { fileId: "kids", parentFolderId: ROOT, positionSeconds: 20, durationSeconds: 60 } });

  // ---- no limit ----
  check("an account starts without a limit", (await get("/auth/me")).body.ageLimit === null);
  check("and sees the whole library", (await titles()) === "adult,grown,home,kids,show,teen,unrated", await titles());
  check("with both films to carry on with", (await get("/api/library")).body.continueWatching.length === 2);

  // ---- setting it ----
  check("a limit is 7, 12 or 15", (await setLimit(9)).status === 400 && (await setLimit("7")).status === 400);
  check("it takes the password", (await setLimit(7, "wrong-password")).status === 400 && (await api("/auth/me/age-limit", { token: kid, method: "PUT", body: { ageLimit: 7 } })).status === 400);
  check("the admin account has none", (await setLimit(7, envValue("ADMIN_PASSWORD"), admin)).status === 400);
  check("set to 7", (await setLimit(7)).status === 200 && (await get("/auth/me")).body.ageLimit === 7);

  // ---- the library ----
  check("at 7: what's for everyone and for 7 up, nothing unrated", (await titles()) === "kids,show", await titles());
  const lib = (await get("/api/library")).body;
  check("carrying on only with what fits", lib.continueWatching.length === 1 && lib.continueWatching[0].item.id === "kids", lib.continueWatching);
  check("the spotlight too", lib.spotlight.every((s) => ["kids", "show"].includes(s.id)), lib.spotlight.map((s) => s.id));
  check("a series that fits opens", (await get("/api/folder/show")).status === 200);
  check("and its season, by its series", (await get("/api/folder/show-s1")).status === 200);
  check("and its episode", (await get("/api/video/ep1")).status === 200);
  const refused = await get("/api/folder/grown");
  check("a series that doesn't is refused, saying why", refused.status === 403 && refused.body.ageLimited === true, refused);
  check("so is its episode", (await get("/api/video/epA")).status === 403);
  check("and a film over the limit", (await get("/api/video/adult")).status === 403 && (await get("/api/video/teen")).status === 403);
  check("and one with no certificate", (await get("/api/video/unrated")).status === 403 && (await get("/api/video/home")).status === 403);
  const playing = (await get("/api/video/kids")).body;
  check("a film that fits plays", playing?.fileId === "kids" || playing?.video?.id === "kids" || playing?.title === "For Everyone", playing && Object.keys(playing));
  check("suggesting only what fits", (playing.suggestions ?? []).every((s) => ["show", "ep1", "kids"].includes(s.fileId ?? s.id) || s.folderId === "show"), playing.suggestions);

  // ---- playing, the back ways ----
  check("no media token for what's over", (await get("/api/media-token?fileId=adult")).status === 403 && (await get("/api/media-token?fileId=epA")).status === 403);
  check("one for what fits", (await get("/api/media-token?fileId=kids")).status === 200 && (await get("/api/media-token?fileId=ep1")).status === 200);
  check("a folder's thumbnail token goes by the folder", (await get("/api/media-token?fileId=show")).status === 200 && (await get("/api/media-token?fileId=grown")).status === 403);
  check("the stream itself is refused", (await get("/api/stream/adult")).status === 403);
  check("and a source's stream", (await get("/api/source-stream/drive/adult")).status === 403);
  check("nor the file in pieces for a browser", (await get("/api/web-stream/adult")).status === 403 && (await get("/api/web-stream/epA/index.m3u8")).status === 403);
  check("while what fits is answered", (await get("/api/web-stream/kids")).status === 200);

  // ---- TMDb at large ----
  check("Home has no feed", (await get("/api/feed")).body.available === false);
  check("nor a section", (await get("/api/feed/section/top")).status === 403);
  check("Explore is off", (await get("/api/explore")).body.available === false && (await get("/api/explore/wall")).body.available === false);
  check("so is TMDb search", (await get("/api/requests/tmdb-search?q=adults")).body.available === false);
  check("a title that fits opens", (await get("/api/explore/title/movie/100")).status === 200 && (await get("/api/explore/title/tv/500")).status === 200);
  check("one that doesn't, doesn't", (await get("/api/explore/title/movie/101")).status === 403 && (await get("/api/explore/title/tv/501")).status === 403);
  check("nor one TMDb has no certificate for", (await get("/api/explore/title/movie/102")).status === 403);
  check("more like this is empty", (await get("/api/explore/title/movie/100/similar")).body.items.length === 0);
  check("it can't be played by its TMDb id", (await get("/api/title/movie/101/play")).status === 403 && (await get("/api/video/tmdb:movie:101")).status === 403);
  check("or found, or its trailer or episodes seen", (await get("/api/title/movie/101")).status === 403 && (await get("/api/title/movie/101/trailer")).status === 403 && (await get("/api/title/tv/501/episodes")).status === 403);
  check("one that fits can", (await get("/api/title/tv/500/episodes")).status === 200 && (await get("/api/title/movie/100/play")).status === 200);
  const forYou = (await get("/api/opinions/for-you")).body;
  check("suggestions stay inside the limit and the library", forYou.explore.length === 0 && forYou.library.every((t) => ["kids", "show"].includes(t.id)), forYou);

  // ---- other limits ----
  await setLimit(12);
  check("at 12, a 13+ film is still out", (await titles()) === "kids,show", await titles());
  check("and an American PG-13 title", (await get("/api/explore/title/movie/103")).status === 403);
  await setLimit(15);
  check("at 15 they're in", (await titles()) === "kids,show,teen" && (await get("/api/explore/title/movie/103")).status === 200, await titles());
  check("an adult certificate never is", (await get("/api/video/adult")).status === 403 && (await get("/api/folder/grown")).status === 403);

  // ---- everyone else ----
  check("another account is untouched", (await titles(grownUp)) === "adult,grown,home,kids,show,teen,unrated" && (await get("/api/video/adult", grownUp)).status === 200);
  check("with its feed", (await get("/api/feed", grownUp)).body.available === true && (await get("/api/explore/title/movie/101", grownUp)).status === 200);

  // ---- lifting it ----
  check("lifting takes the password too", (await setLimit(null, "nope-nope-nope")).status === 400 && (await get("/auth/me")).body.ageLimit === 15);
  check("lifted", (await setLimit(null)).status === 200 && (await get("/auth/me")).body.ageLimit === null);
  check("and everything is back at once", (await titles()) === "adult,grown,home,kids,show,teen,unrated" && (await get("/api/video/adult")).status === 200 && (await get("/api/feed")).body.available === true);
} catch (error) {
  failures.push(`crashed: ${error instanceof Error ? error.stack : error}`);
  console.log(log.slice(-2500));
} finally {
  child.kill();
  mock.close();
  await db.dropDatabase().catch(() => {});
  await mongo.close();
  rmSync(artworkDir, { recursive: true, force: true });
}

console.log(`${pass} passed, ${failures.length} failed`);
for (const f of failures) console.log(`  FAIL ${f}`);
process.exit(failures.length ? 1 : 0);
