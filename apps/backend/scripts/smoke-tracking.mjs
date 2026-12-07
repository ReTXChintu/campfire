// End-to-end check of "Watching elsewhere" (lib/tracking.ts, routes/tracking.ts) and the Netflix
// history import that fills it (lib/netflixImport.ts).
//
//   node apps/backend/scripts/smoke-tracking.mjs [path/to/.env]
//
// Uses a throwaway database (`campfire_tracking_smoke`, dropped at the end) and a local mock of
// TMDb. Needs the backend .env (MONGODB_URI).

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MongoClient } from "mongodb";

const envPath = process.argv.slice(2).find((a) => !a.startsWith("--")) || join(import.meta.dirname, "..", ".env");
const envText = readFileSync(envPath, "utf-8");
const envValue = (name) => envText.match(new RegExp(`^${name}=(.*)$`, "m"))?.[1].trim().replace(/^"|"$/g, "");
const DB_NAME = "campfire_tracking_smoke";
const PORT = Number(process.env.SMOKE_PORT || 4195);
const MOCK_PORT = PORT + 1;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
const failures = [];
function check(name, condition, detail) {
  if (condition) pass++;
  else failures.push(`${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ""}`);
}

// --- TMDb -------------------------------------------------------------------------------------------
const SHOWS = {
  500: { name: "Space Show", seasons: { 0: ["A special"], 1: ["Pilot", "The Second One", "Finale: Part 1"], 2: ["Back Again", "The End"] } },
  501: { name: "Colon: The Series", seasons: { 1: ["One", "Two"] } },
  502: { name: "Unnamed Episodes", seasons: { 1: ["Episode 1", "Episode 2", "Episode 3", "Episode 4"] } },
  503: { name: "Loose Show", seasons: { 1: ["Alpha", "Beta", "Gamma"] } },
};
const FILMS = { 900: "A Film", 901: "Mission: Possible", 902: "Café Society" };
const mock = createServer((req, res) => {
  const url = new URL(req.url, "http://mock");
  const json = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (url.pathname.startsWith("/genre/")) return json(200, { genres: [] });
  const query = (url.searchParams.get("query") || "").toLowerCase();
  if (url.pathname === "/search/tv") {
    return json(200, { results: Object.entries(SHOWS).filter(([, s]) => s.name.toLowerCase().includes(query)).map(([id, s]) => ({ id: Number(id), name: s.name, popularity: 5 })) });
  }
  if (url.pathname === "/search/movie") {
    return json(200, { results: Object.entries(FILMS).filter(([, t]) => t.toLowerCase().includes(query)).map(([id, title]) => ({ id: Number(id), title, popularity: 5 })) });
  }
  const season = url.pathname.match(/^\/tv\/(\d+)\/season\/(\d+)$/);
  if (season && SHOWS[season[1]]?.seasons[season[2]]) {
    return json(200, { episodes: SHOWS[season[1]].seasons[season[2]].map((name, i) => ({ episode_number: i + 1, name, air_date: "2020-01-01" })) });
  }
  const show = url.pathname.match(/^\/tv\/(\d+)$/);
  if (show && SHOWS[show[1]]) {
    const s = SHOWS[show[1]];
    return json(200, {
      id: Number(show[1]), name: s.name, poster_path: "/p.jpg", first_air_date: "2020-01-01",
      seasons: Object.entries(s.seasons).map(([n, eps]) => ({ season_number: Number(n), episode_count: eps.length })),
    });
  }
  const film = url.pathname.match(/^\/movie\/(\d+)$/);
  if (film && FILMS[film[1]]) return json(200, { id: Number(film[1]), title: FILMS[film[1]], poster_path: "/f.jpg", release_date: "2019-01-01" });
  return json(404, {});
}).listen(MOCK_PORT);

const mongo = await new MongoClient(envValue("MONGODB_URI")).connect();
const db = mongo.db(DB_NAME);
await db.dropDatabase();
const artworkDir = mkdtempSync(join(tmpdir(), "campfire-tracking-artwork-"));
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

async function api(path, { token, method = "GET", body, text } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(text !== undefined ? { "content-type": "text/csv" } : {}),
    },
    body: text !== undefined ? text : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const raw = await res.text();
  let parsed = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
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
  const list = async (token = viewer) => (await api("/api/tracking", { token })).body.items;
  const put = (title, body, token = viewer) => api(`/api/tracking/${title}`, { token, method: "PUT", body });
  const find = async (id, token = viewer) => (await list(token)).find((t) => t.tmdbId === id);

  // ---- by hand ----
  check("it needs signing in", (await api("/api/tracking")).status === 401);
  check("nothing tracked to start with", (await list()).length === 0);
  check("a series is tracked on a service", (await put("tv/500", { service: "Netflix" })).status === 200);
  let show = await find("500");
  check("with its card and where", show?.title === "Space Show" && show.service === "Netflix" && show.tmdbType === "tv", show);
  check("not started: the first episode is next, specials aside", show?.season === null && show.next?.season === 1 && show.next.episode === 1 && show.caughtUp === false, show);

  const next = async () => (await api("/api/tracking/tv/500/next", { token: viewer, method: "POST" }));
  check("one more episode", (await next()).body?.episode === 1);
  await next();
  show = await find("500");
  check("two watched, the third is next", show?.season === 1 && show.episode === 2 && show.next?.episode === 3, show);
  await next();
  show = await find("500");
  check("after a season's last, the next season's first", show?.episode === 3 && show.next?.season === 2 && show.next.episode === 1, show);
  await next();
  await next();
  show = await find("500");
  check("after the last episode there is, caught up", show?.season === 2 && show.episode === 2 && show.next === null && show.caughtUp === true, show);
  check("and nothing more to mark", (await next()).status === 409);

  check("the spot can be set outright", (await put("tv/500", { season: 1, episode: 2 })).status === 200);
  show = await find("500");
  check("keeping the service", show?.service === "Netflix" && show.season === 1 && show.episode === 2 && show.caughtUp === false, show);
  check("an episode needs its season", (await put("tv/500", { episode: 3 })).status === 400);
  check("numbers have to be whole and positive", (await put("tv/500", { season: 0, episode: 1 })).status === 400 && (await put("tv/500", { season: 1, episode: 1.5 })).status === 400);
  check("a service is a short name", (await put("tv/500", { service: "x".repeat(41) })).status === 400 && (await put("tv/500", { service: "" })).status === 400);
  check("a season alone means somewhere in it", (await put("tv/500", { season: 2, episode: null })).status === 200);
  show = await find("500");
  check("so what's next isn't known", show?.season === 2 && show.episode === null && show.next === null && show.caughtUp === false, show);
  check("back to not started", (await put("tv/500", { season: null })).status === 200 && (await find("500")).next?.episode === 1);

  check("a film is tracked too", (await put("movie/900", { service: "Prime Video", season: 1, episode: 4 })).status === 200);
  const film = await find("900");
  check("without episodes", film?.service === "Prime Video" && film.season === null && film.episode === null && film.next === null, film);
  check("the latest touched comes first", (await list())[0].tmdbId === "900");
  check("a title TMDb doesn't know isn't listed", (await put("movie/123456", { service: "Netflix" })).status === 200 && !(await list()).some((t) => t.tmdbId === "123456"));
  check("another viewer has their own", (await list(other)).length === 0);
  check("only real kinds of title", (await put("person/5", {})).status === 404);
  check("stopping takes it off", (await api("/api/tracking/movie/900", { token: viewer, method: "DELETE" })).status === 200 && !(await find("900")));

  // ---- from Netflix's history file ----
  const csv = [
    "Title,Date",
    '"Space Show: Season 2: Back Again","12/1/26"',
    '"Space Show: Season 1: Finale: Part 1","11/30/26"',
    '"Space Show: Season 1: Pilot","11/29/26"',
    '"A Film","11/20/26"',
    '"Mission: Possible","11/19/26"',
    '"Café Society","11/18/26"',
    '"Unnamed Episodes: Season 1: Episode 3","11/17/26"',
    '"Loose Show: Gamma","11/16/26"',
    '"Loose Show: Beta","11/15/26"',
    '"Loose Show: Alpha","11/14/26"',
    '"Colon: The Series: Limited Series: Two","11/13/26"',
    '"Nobody Knows This Show: Season 1: Hello","11/12/26"',
    '"A Film Nobody Has, With a ""Quote""","11/11/26"',
    '"A Film","10/1/26"',
    "",
  ].join("\r\n");
  const upload = (text, token = other) => api("/api/tracking/import/netflix", { token, method: "POST", text });
  check("the import needs signing in", (await api("/api/tracking/import/netflix", { method: "POST", text: csv })).status === 401);
  check("something that isn't the file is refused", (await upload("just,some\ntext,here")).status === 400);
  check("so is an empty one", (await upload("Title,Date\n")).status === 400);
  const done = await upload(csv);
  check("the file is taken", done.status === 200 && done.body.rows === 14, done.body);
  check("four series matched, one not", done.body.series?.matched === 4 && done.body.series.unmatched.join("|") === "Nobody Knows This Show", done.body.series);
  check("three films matched, one not", done.body.films?.matched === 3 && done.body.films.unmatched.length === 1 && done.body.films.unmatched[0].includes('"Quote"'), done.body.films);
  const mine = await list(other);
  const got = (id) => mine.find((t) => t.tmdbId === id);
  check("a series is at its latest episode in the file", got("500")?.season === 2 && got("500").episode === 1 && got("500").service === "Netflix" && got("500").next?.episode === 2, got("500"));
  check("an episode named only by number is read", got("502")?.season === 1 && got("502").episode === 3 && got("502").next?.episode === 4, got("502"));
  check("a series whose rows have no season is still a series", got("503")?.title === "Loose Show" && got("503").season === null, got("503"));
  check("a colon in a series' own name is kept", got("501")?.season === 1 && got("501").episode === 2 && got("501").caughtUp === true, got("501"));
  const opinions = (await api("/api/opinions", { token: other })).body.opinions;
  const watched = (id) => opinions.some((o) => o.type === "movie" && o.id === id && o.watched);
  check("films are marked watched, colons and accents included", watched("900") && watched("901") && watched("902"), opinions);
  check("and aren't tracked", !got("900") && !got("901"));
  const again = await upload(csv);
  check("importing the same file again changes nothing", again.status === 200 && (await list(other)).length === mine.length, again.body);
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
