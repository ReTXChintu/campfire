// End-to-end check of "follow along" watch parties: a party playing in another site's player, which
// Campfire can hear but not command (apps/frontend/src/lib/partyFollow.ts, lib/watchParties.ts).
//
//   node --import tsx apps/backend/scripts/smoke-follow.mjs [path/to/.env] [--browser]
//
// Three parts:
//   1. The follow logic itself (whose player moved, who leads, what a follower is told), straight
//      from the web app's module.
//   2. The party API on a real backend with a throwaway database (`campfire_follow_smoke`, dropped
//      at the end) and a stand-in TMDb: a party remembers its source, moves to another one or to
//      the next title, and turns away a client too old to follow along.
//   3. With --browser (needs Chrome, and openssl for a throwaway certificate): the web app in a
//      headless browser, with a stand-in for the player's site, so nothing goes to the real one.
//      There is no LiveKit server here, so the room never connects and the page leaves the party
//      when the client gives up on it (about 15 s): each device is checked alone inside that time.
//      What devices tell each other live (the countdown reaching everyone, the roster's line) needs
//      a real room and isn't covered.

import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MongoClient } from "mongodb";

const BROWSER = process.argv.includes("--browser");
const backendDir = join(import.meta.dirname, "..");
const frontendDir = join(backendDir, "..", "frontend");
const envPath = process.argv.slice(2).find((a) => !a.startsWith("--")) || join(backendDir, ".env");
const envText = readFileSync(envPath, "utf-8");
const envValue = (name) => envText.match(new RegExp(`^${name}=(.*)$`, "m"))?.[1].trim().replace(/^"|"$/g, "");
const DB_NAME = "campfire_follow_smoke";
const PORT = Number(process.env.SMOKE_PORT || 4241);
const MOCK_PORT = PORT + 1;
const WEB_PORT = PORT + 2;
const PLAYER_PORT = PORT + 3;
const ROOM_PORT = PORT + 4;
const CDP_PORT = PORT + 5;
const BASE = `http://127.0.0.1:${PORT}`;
const WEB = `http://127.0.0.1:${WEB_PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
const failures = [];
function check(name, condition, detail) {
  if (condition) pass++;
  else failures.push(`${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ""}`);
}

// --- 1. The follow logic ------------------------------------------------------------------------
{
  const f = await import("../../frontend/src/lib/partyFollow.ts");
  const T0 = 1_000_000;
  const say = (event, currentTime) => ({ event, currentTime, duration: 3600 });
  const party = (playing, positionSeconds, receivedAtMs = T0) => ({
    type: "sync-state", kind: "action", playing, positionSeconds, playbackRate: 1, updatedAt: "", receivedAtMs,
  });

  // A player's announcements become where it is and what the viewer did.
  let step = f.applyUpdate(null, say("timeupdate", 10), T0);
  check("the first word from a paused player isn't an action", step.change === "none" && !step.local.playing);
  step = f.applyUpdate(step.local, say("play", 10), T0 + 100);
  check("play is play", step.change === "play" && step.local.playing);
  step = f.applyUpdate(step.local, say("timeupdate", 10.25), T0 + 350);
  check("time moving on is nothing new", step.change === "none" && step.local.playing);
  check("a playing player is taken to play on", Math.abs(f.positionAt(step.local, T0 + 2350) - 12.25) < 0.01);
  check("but not for ever once it goes quiet", f.positionAt(step.local, T0 + 60_000) === 20.25);
  const skipped = f.applyUpdate(step.local, say("timeupdate", 300), T0 + 600);
  check("a jump the clock doesn't explain is a skip", skipped.change === "seek" && skipped.local.playing);
  const paused = f.applyUpdate(skipped.local, say("pause", 301), T0 + 1600);
  check("pause is pause", paused.change === "pause" && !paused.local.playing);
  check("a paused player stays where it is", f.positionAt(paused.local, T0 + 99_000) === 301);
  const dragged = f.applyUpdate(paused.local, say("timeupdate", 500), T0 + 1800);
  check("a paused player dragged along is a skip, not playing", dragged.change === "seek" && !dragged.local.playing);
  const quiet = f.applyUpdate(paused.local, say("timeupdate", 301.5), T0 + 2100);
  check("a player that never says play is heard playing", quiet.change === "play" && quiet.local.playing);
  check("the end is a pause", f.applyUpdate(quiet.local, say("ended", 3600), T0 + 3000).change === "pause");
  check("a first word from a playing player is play", f.applyUpdate(null, say("play", 0), T0).change === "play");

  // Which of a controller's moves are the party's business.
  const here = (positionSeconds, playing) => ({ positionSeconds, playing, atMs: T0 });
  check("pressing play when the party plays is catching up", !f.movesParty("play", here(5, true), party(true, 100), T0));
  check("pressing play when the party is paused starts it", f.movesParty("play", here(5, true), party(false, 100), T0));
  check("pausing a playing party pauses it", f.movesParty("pause", here(5, false), party(true, 100), T0));
  check("pausing when it's paused already is nothing", !f.movesParty("pause", here(5, false), party(false, 100), T0));
  check("skipping to where the party is is catching up", !f.movesParty("seek", here(103, true), party(true, 100), T0));
  check("skipping somewhere else takes the party there", f.movesParty("seek", here(400, true), party(true, 100), T0));
  check("with no party state yet, anything counts", f.movesParty("play", here(0, true), null, T0));
  check("nothing happening moves nothing", !f.movesParty("none", here(400, true), party(true, 100), T0));

  // What a follower is told.
  const view = (local, state, now = T0) => f.followView(local, state, now);
  check("before the party answers", view(null, null).headline === "Joining the party…");
  let v = view(null, party(true, 754));
  check("not started, party playing", v.health === "waiting" && v.headline === "The party is playing, at 12:34" && v.offerCatchUp, v);
  v = view(null, party(false, 0));
  check("not started, party not begun: nothing to jump to", v.health === "waiting" && !v.offerCatchUp, v);
  v = view(here(752, true), party(true, 754));
  check("two seconds off is in sync", v.health === "synced" && v.headline === "In sync with the party" && !v.offerCatchUp, v);
  v = view(here(712, true), party(true, 754));
  check("behind", v.health === "behind" && v.headline === "You're 42 s behind" && v.detail === "Skip ahead to 12:34." && v.offerCatchUp, v);
  v = view(here(849, true), party(true, 754));
  check("ahead", v.health === "ahead" && v.headline === "You're 1 min 35 s ahead" && v.offerCatchUp, v);
  v = view(here(754, true), party(true, 754), T0 + 30_000);
  check("the party's clock runs on while a quiet player's is capped", v.health === "behind" && Math.round(v.drift) === -20, v);
  v = view(here(754, false), party(true, 754));
  check("paused while the party plays", v.health === "paused" && v.detail === "Press play." && !v.offerCatchUp, v);
  v = view(here(100, false), party(true, 754));
  check("paused somewhere else while the party plays", v.health === "paused" && v.offerCatchUp && v.detail === "Skip to 12:34 and press play.", v);
  v = view(here(754, true), party(false, 754));
  check("playing while the party is paused", v.headline === "The party is paused at 12:34" && v.detail === "Pause your player.", v);
  v = view(here(752, false), party(false, 754));
  check("paused together is in sync", v.health === "synced" && v.headline === "Paused together at 12:34", v);
  v = view(here(100, false), party(false, 754));
  check("paused elsewhere", v.health === "behind" && v.offerCatchUp && v.detail === "You're at 1:40. Skip to 12:34 to be ready.", v);

  check("clock", f.clock(0) === "0:00" && f.clock(754.9) === "12:34" && f.clock(3723) === "1:02:03");
  check("span", f.span(0.2) === "1 s" && f.span(-42) === "42 s" && f.span(95) === "1 min 35 s" && f.span(600) === "10 min" && f.span(754) === "12 min");

  // Who leads to begin with.
  const p = (role, userId, deviceId, deviceRole = "main", canControlPlayback = role === "host") => ({
    userId, deviceId, deviceLabel: deviceId, clientKind: "web", role, deviceRole, canControlPlayback,
  });
  check("the host's main device leads", f.followLeader([p("guest", "b", "d2"), p("host", "a", "d1")], null) === "host-a-d1");
  check(
    "not the host's voice-only device: the first device given control",
    f.followLeader([p("host", "a", "phone", "companion"), p("guest", "c", "d3", "main", true), p("guest", "b", "d2", "main", true)], null) === "guest-b-d2",
  );
  check("else the first main device", f.followLeader([p("guest", "c", "d3"), p("guest", "b", "d2")], null) === "guest-b-d2");
  check("before the roster arrives, what join said", f.followLeader([], "host-a-d1") === "host-a-d1");

  check("only Zoryva's player announces", f.frameAnnounces("https://zoryva.me/embed/movie/603") && f.frameAnnounces("https://www.zoryva.me/x") && !f.frameAnnounces("https://player.vimeo.com/video/1") && !f.frameAnnounces("nonsense"));

  check("the leader's line: nobody", f.rosterLine([]) === "Nobody else is here yet.");
  check("the leader's line: one in sync", f.rosterLine([{ name: "Asha", health: "synced" }]) === "Asha is in sync.");
  check("the leader's line: all in sync", f.rosterLine([{ name: "Asha", health: "synced" }, { name: "Ravi", health: "synced" }]) === "Everyone's in sync.");
  check(
    "the leader's line: who's off",
    f.rosterLine([{ name: "Asha", health: "behind" }, { name: "Ravi", health: null }, { name: "Mia", health: "synced" }]) === "Asha is behind, Ravi hasn't started.",
  );
  check(
    "the leader's line: too many to name",
    f.rosterLine([{ name: "A", health: "behind" }, { name: "B", health: "paused" }, { name: "C", health: "ahead" }, { name: "D", health: "synced" }]) === "1 of 4 in sync.",
  );
}

// --- 2. The party API ----------------------------------------------------------------------------
const film = {
  id: 603, title: "The Matrix", release_date: "1999-03-31", overview: "About it.", vote_average: 8, vote_count: 500,
  backdrop_path: "/b.jpg", poster_path: "/p.jpg", runtime: 136, genres: [{ id: 28, name: "Action" }],
  credits: { cast: [{ name: "Lead", character: "Hero", order: 0, profile_path: "/c.jpg" }] }, images: { logos: [] },
};
const mock = createServer((req, res) => {
  const path = new URL(req.url, "http://mock").pathname.replace(/^\/3/, "");
  const found = path === "/movie/603" ? film : null;
  res.writeHead(found ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(found ?? {}));
});
await new Promise((r) => mock.listen(MOCK_PORT, "127.0.0.1", r));

const mongo = new MongoClient(envValue("MONGODB_URI"));
await mongo.connect();
const db = mongo.db(DB_NAME);
await db.dropDatabase();

const artworkDir = mkdtempSync(join(tmpdir(), "campfire-follow-artwork-"));
const procs = [];
const temp = [artworkDir];
const servers = [mock];
function start(cmd, args, opts) {
  const p = spawn(cmd, args, { ...opts, stdio: ["ignore", "pipe", "pipe"] });
  p.log = "";
  p.stdout.on("data", (d) => (p.log += d));
  p.stderr.on("data", (d) => (p.log += d));
  procs.push(p);
  return p;
}
const backend = start(process.execPath, ["--import", "tsx", "src/index.ts"], {
  cwd: backendDir,
  env: {
    ...process.env, PORT: String(PORT), MONGODB_DB_NAME: DB_NAME, RATE_LIMITS: "off", ARTWORK_DIR: artworkDir, TRICKPLAY: "off",
    TMDB_API_KEY: "mock", TMDB_API_BASE: `http://127.0.0.1:${MOCK_PORT}/3`, FRONTEND_URL: WEB,
    // Join tokens are signed here, without asking LiveKit; nothing answers at this address but the
    // browser part's silent stand-in.
    LIVEKIT_URL: `ws://127.0.0.1:${ROOM_PORT}`, LIVEKIT_API_KEY: "smoke", LIVEKIT_API_SECRET: "smoke-secret-smoke-secret-smoke-secret",
  },
});

async function cleanup() {
  for (const p of procs) p.kill();
  for (const s of servers) {
    s.close();
    s.closeAllConnections?.();
  }
  await db.dropDatabase().catch(() => {});
  await mongo.close();
  await sleep(500); // Chrome lets go of its profile
  for (const dir of temp) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}

async function api(path, { token, method = "GET", body, headers = {} } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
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
  for (let i = 0; i < 240; i++) {
    if ((await fetch(`${BASE}/api/health/db`).catch(() => null))?.ok) break;
    if (backend.exitCode !== null) break;
    await sleep(500);
  }
  if (!(await fetch(`${BASE}/api/health/db`).catch(() => null))?.ok) throw new Error(`backend didn't start:\n${backend.log.slice(-2000)}`);

  const admin = (
    await api("/auth/login", { method: "POST", body: { email: envValue("ADMIN_EMAIL"), password: envValue("ADMIN_PASSWORD") } })
  ).body.token;
  const signUp = async (name) =>
    (await api("/auth/signup", { method: "POST", body: { email: `${name}@smoke.test`, password: "smoke-pass-1", name } })).body.token;
  const host = await signUp("host");
  const guest = await signUp("guest");
  const addSource = async (name, address) =>
    (await api("/api/admin/sources", { token: admin, method: "POST", body: { kind: "frame", name, codes: { movie: address } } })).body.id;
  const frameId = await addSource("Zoryva", "https://zoryva.me/embed/movie/{{tmdb_id}}");
  const otherId = await addSource("Other", "https://www.zoryva.me/alt/{{tmdb_id}}");
  const TITLE = "tmdb:movie:603";

  const video = await api(`/api/video/${TITLE}?all=1`, { token: host });
  const frame = video.body?.players?.find((p) => p.id === frameId);
  check("the title plays from the frame source", frame?.kind === "frame" && frame.url === "https://zoryva.me/embed/movie/603", video.body?.players);

  const joinParty = (token, code, deviceId, extra = {}) =>
    api(`/api/watch-parties/${code}/join-token`, {
      token, method: "POST", body: { deviceId, deviceLabel: deviceId, clientKind: "web", ...extra },
    });
  const state = (token, code, deviceId, body) =>
    api(`/api/watch-parties/${code}/state`, { token, method: "PATCH", body, headers: { "x-watch-party-device-id": deviceId } });

  // A party on the library's own file is what it always was.
  const plain = await api("/api/watch-parties", { token: host, method: "POST", body: { fileId: "some-drive-file", title: "A file" } });
  check("a party with no source plays the library's file", plain.status === 201 && plain.body.party.source === null, plain.body);
  check("and any client joins it", (await joinParty(guest, plain.body.party.id, "old-phone")).status === 200);
  const asDrive = await api("/api/watch-parties", { token: host, method: "POST", body: { fileId: "another-file", title: null, source: "drive" } });
  check('"drive" means the file too', asDrive.body.party.source === null, asDrive.body);

  // A party on another site's player.
  check("a source has to look like one", (await api("/api/watch-parties", { token: host, method: "POST", body: { fileId: TITLE, title: "x", source: "no spaces/or slashes" } })).status === 400);
  check("or be text at all", (await api("/api/watch-parties", { token: host, method: "POST", body: { fileId: TITLE, title: "x", source: 7 } })).status === 400);
  const made = await api("/api/watch-parties", { token: host, method: "POST", body: { fileId: TITLE, title: "The Matrix", source: frameId } });
  const code = made.body?.party?.id;
  check("a party remembers the source it was started on", made.status === 201 && made.body.party.source === frameId && made.body.party.fileId === TITLE, made.body);
  const again = await api("/api/watch-parties", { token: host, method: "POST", body: { fileId: TITLE, title: "The Matrix", source: otherId } });
  check("started again from another source, the same party moves there", again.body.party.id === code && again.body.party.source === otherId, again.body);
  await api("/api/watch-parties", { token: host, method: "POST", body: { fileId: TITLE, title: "The Matrix", source: frameId } });
  check("and back", (await api(`/api/watch-parties/${code}`, { token: guest })).body.party.source === frameId);

  const old = await joinParty(guest, code, "old-phone");
  check("a client that can't follow along is told to update", old.status === 409 && old.body.needsUpdate === true && /Update Campfire/.test(old.body.error), old);
  const hostIn = await joinParty(host, code, "host-laptop", { follows: true });
  check("one that can gets in", hostIn.status === 200 && !!hostIn.body.participantToken && hostIn.body.party.source === frameId && hostIn.body.canControlPlayback === true, hostIn.body);
  const guestIn = await joinParty(guest, code, "guest-laptop", { follows: true });
  check("guests too, without control", guestIn.status === 200 && guestIn.body.canControlPlayback === false, guestIn.body);

  const playing = await state(host, code, "host-laptop", { playing: true, positionSeconds: 120, playbackRate: 1 });
  check("the leader's player sets the party's clock", playing.status === 200 && playing.body.party.playing && playing.body.party.source === frameId, playing.body);
  await sleep(1200);
  const later = (await api(`/api/watch-parties/${code}`, { token: guest })).body.party;
  check("which runs on by itself", later.effectivePositionSeconds > 121 && later.effectivePositionSeconds < 125, later.effectivePositionSeconds);
  check("a guest can't move the party", (await state(guest, code, "guest-laptop", { playing: false, positionSeconds: 0 })).status === 403);
  check("a state's source has to look like one", (await state(host, code, "host-laptop", { playing: false, positionSeconds: 0, source: "a b" })).status === 400);
  const moved = await state(host, code, "host-laptop", { playing: false, positionSeconds: 0, source: otherId });
  check("the party moves to another source", moved.body.party.source === otherId && !moved.body.party.playing, moved.body);
  const untouched = await state(host, code, "host-laptop", { playing: true, positionSeconds: 5 });
  check("a state that doesn't mention the source leaves it", untouched.body.party.source === otherId, untouched.body);
  const toFile = await state(host, code, "host-laptop", { playing: false, positionSeconds: 0, source: "drive" });
  check("or back to the library's file", toFile.body.party.source === null, toFile.body);
  check("which any client can join again", (await joinParty(guest, code, "old-phone", { confirmed: true })).status === 200);
  const next = await state(host, code, "host-laptop", { playing: false, positionSeconds: 0, fileId: "tmdb:tv:1396:s1e2", source: frameId });
  check("the next episode and its source go together", next.body.party.fileId === "tmdb:tv:1396:s1e2" && next.body.party.source === frameId, next.body);
  await api(`/api/watch-parties/${code}`, { token: host, method: "DELETE" });

  // --- 3. The web app in a browser ---------------------------------------------------------------
  if (BROWSER) {
    const require = createRequire(import.meta.url);
    const WebSocket = require("ws");
    const WebSocketServer = WebSocket.WebSocketServer ?? WebSocket.Server;
    const chrome = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
    const viteBin = [join(frontendDir, "node_modules", "vite", "bin", "vite.js"), join(frontendDir, "..", "..", "node_modules", "vite", "bin", "vite.js")].find((f) => existsSync(f));
    if (!existsSync(chrome) || !viteBin) throw new Error("--browser needs Chrome (set CHROME) and the web app's dependencies");

    // A room that is never there: it takes the connection and says nothing.
    const silentRoom = new WebSocketServer({ port: ROOM_PORT, host: "127.0.0.1" });
    servers.push(silentRoom);

    // The player's site. It "plays" on a timer and announces itself the way the real one does; the
    // test presses its buttons by message, since nothing outside a frame can reach into it.
    const certDir = mkdtempSync(join(tmpdir(), "campfire-follow-cert-"));
    temp.push(certDir);
    execFileSync("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=zoryva.me",
      "-keyout", join(certDir, "key.pem"), "-out", join(certDir, "cert.pem"),
    ], { stdio: "ignore", env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
    const playerPage = `<!doctype html><title>Stand-in player</title><body style="margin:0;background:#123;color:#fff;font:20px sans-serif"><p id="t"></p><script>
      let t = Number(new URLSearchParams(location.search).get("startAt") || 0), playing = false;
      const say = (event) => parent.postMessage({ type: "ZORYVA_PLAYER_EVENT", data: { event, currentTime: t, duration: 7200 } }, "*");
      setInterval(() => { if (playing) { t += 0.25; say("timeupdate"); } document.getElementById("t").textContent = (playing ? "playing " : "paused ") + t.toFixed(1); }, 250);
      addEventListener("message", (e) => {
        const press = e.data && e.data.press;
        if (press === "play") { playing = true; say("play"); }
        if (press === "pause") { playing = false; say("pause"); }
        if (press === "seek") { t = e.data.to; say("seeked"); }
      });
    </script>`;
    const playerSite = createHttpsServer({ key: readFileSync(join(certDir, "key.pem")), cert: readFileSync(join(certDir, "cert.pem")) }, (_req, res) => {
      res.writeHead(200, { "content-type": "text/html" }).end(playerPage);
    });
    servers.push(playerSite);
    await new Promise((r) => playerSite.listen(PLAYER_PORT, "127.0.0.1", r));

    const webDist = mkdtempSync(join(tmpdir(), "campfire-follow-web-"));
    const profile = mkdtempSync(join(tmpdir(), "campfire-follow-chrome-"));
    temp.push(webDist, profile);
    execFileSync(process.execPath, [viteBin, "build", "--outDir", webDist, "--emptyOutDir"], {
      cwd: frontendDir, env: { ...process.env, VITE_API_URL: BASE, VITE_API_URL_HTTPS: "" }, stdio: "ignore",
    });
    const web = start(process.execPath, [viteBin, "preview", "--outDir", webDist, "--port", String(WEB_PORT), "--strictPort", "--host", "127.0.0.1"], { cwd: frontendDir });
    for (let i = 0; i < 60 && !(await fetch(WEB).catch(() => null))?.ok; i++) await sleep(250);
    if (!(await fetch(WEB).catch(() => null))?.ok) throw new Error(`the web app didn't start:\n${web.log}`);

    start(chrome, [
      "--headless=new", `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, "--window-size=1400,1000",
      // Every request for the player's site goes to the stand-in; none can reach the real one.
      `--host-rules=MAP zoryva.me 127.0.0.1:${PLAYER_PORT}, MAP www.zoryva.me 127.0.0.1:${PLAYER_PORT}`,
      "--ignore-certificate-errors", "--no-first-run", "--mute-audio", "about:blank",
    ], {});
    let target;
    for (let i = 0; i < 60 && !target; i++) {
      await sleep(250);
      target = (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).then((r) => r.json()).catch(() => []))?.find((t) => t.type === "page");
    }
    if (!target) throw new Error("Chrome didn't start");
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => ws.once("open", r));
    let nextId = 1;
    const pending = new Map();
    const pageErrors = [];
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw);
      if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      } else if (msg.method === "Runtime.exceptionThrown") {
        pageErrors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
      }
    });
    const send = (method, params = {}) =>
      new Promise((resolve) => {
        const id = nextId++;
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
      });
    await send("Runtime.enable");
    const page = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
    const until = async (expression, ms = 8000) => {
      const end = Date.now() + ms;
      for (;;) {
        const value = await page(expression);
        if (value || Date.now() > end) return value;
        await sleep(150);
      }
    };
    const open = async (token, path) => {
      await send("Page.navigate", { url: `${WEB}/login` });
      await until("document.readyState === 'complete'");
      await page(`localStorage.setItem("campfire_token", ${JSON.stringify(token)})`);
      await send("Page.navigate", { url: `${WEB}${path}` });
    };
    const press = (what, to) => page(`document.querySelector("iframe").contentWindow.postMessage(${JSON.stringify({ press: what, to })}, "*")`);
    const click = (label) =>
      page(`(() => { const b = [...document.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(${JSON.stringify(label)})); if (b) b.click(); return !!b; })()`);
    const bar = () => page(`document.querySelector('section[aria-label="Watch party"]')?.innerText ?? null`);
    const frameSrc = () => page(`document.querySelector("iframe")?.src ?? null`);
    const hasButton = (label) => page(`[...document.querySelectorAll("button")].some((b) => b.textContent.trim().startsWith(${JSON.stringify(label)}))`);

    // Each visit to the party gets its own few seconds before the page gives up on the room, so the
    // checks come in short visits: `inParty` says the page is still in it when a visit's checks end.
    const inParty = () => page(`new URLSearchParams(location.search).has("party")`);
    const barSays = (pattern, ms = 5000) =>
      until(`${pattern}.test(document.querySelector('section[aria-label="Watch party"]')?.innerText ?? "")`, ms);

    // The host: plays from the frame source, then starts a party there.
    await open(host, `/watch/${TITLE}?source=${frameId}`);
    check("the frame player loads", (await until(`document.querySelector("iframe")?.src === "https://zoryva.me/embed/movie/603"`)) === true, await frameSrc());
    await sleep(800);
    await page(`document.querySelector("iframe").dataset.mark = "kept"`);
    await press("seek", 120);
    await press("play");
    check("a party can be started from a frame player", (await click("Start Watch Party")) === true);
    const partyCode = await until(`new URLSearchParams(location.search).get("party")`);
    check("the page is in the party", typeof partyCode === "string" && partyCode.length === 6, partyCode);
    check("the party's bar is there, leading", (await barSays("/You're leading/")) === true, await bar());
    // The room's arrival (a moment after the party's) mustn't take the player down either.
    await sleep(1200);
    check("starting a party doesn't reload the player", (await page(`document.querySelector("iframe")?.dataset.mark`)) === "kept" && (await frameSrc()) === "https://zoryva.me/embed/movie/603");
    const started = (await api(`/api/watch-parties/${partyCode}`, { token: guest })).body?.party;
    check("the party is on that source", started?.source === frameId && started.fileId === TITLE, started);
    // The player was already playing when the party began: the party hears where it is anyway.
    check("the host's player set the party's clock", started?.playing === true && started.effectivePositionSeconds > 119 && started.effectivePositionSeconds < 135, started);
    check("the leader is told who's there", /Nobody else is here yet/.test((await bar()) ?? ""), await bar());
    await press("seek", 600);
    await sleep(700);
    const skippedTo = (await api(`/api/watch-parties/${partyCode}`, { token: guest })).body?.party;
    check("the host skipping moves the party", skippedTo?.effectivePositionSeconds > 598 && skippedTo.effectivePositionSeconds < 606, skippedTo);
    await press("pause");
    await sleep(500);
    const pausedAt = (await api(`/api/watch-parties/${partyCode}`, { token: guest })).body?.party;
    check("and pausing pauses it", pausedAt?.playing === false && pausedAt.positionSeconds > 598 && pausedAt.positionSeconds < 606, pausedAt);
    check("(still in the party)", (await inParty()) === true);

    // The host again: coming back by the party's link, and counting everyone in.
    await open(host, `/watch/${TITLE}?party=${partyCode}`);
    const backAt = Number(new URL((await until(`document.querySelector("iframe")?.src`)) ?? "https://x/").searchParams.get("startAt"));
    check("coming back to a party starts the player where the party is", backAt >= 598 && backAt <= 606, await frameSrc());
    check("and the host leads again", (await barSays("/You're leading/")) === true, await bar());
    check("the leader can count everyone in", (await click("Count everyone in")) === true);
    check("the countdown is drawn over the player", ["3", "2"].includes(await until(`document.querySelector("iframe").parentElement.innerText.trim()`, 2000)));
    check("and said in the bar", /Press play in \d/.test((await bar()) ?? ""), await bar());
    check("the countdown doesn't cover the player's buttons", (await page(`getComputedStyle(document.querySelector("iframe").parentElement.querySelector("div.pointer-events-none")).pointerEvents`)) === "none");
    check("it ends on Play!", (await until(`document.querySelector("iframe").parentElement.innerText.trim() === "Play!"`, 5000)) === true);
    check("(still in the party)", (await inParty()) === true);

    // And once more: moving the party to another source.
    await open(host, `/watch/${TITLE}?party=${partyCode}`);
    await barSays("/You're leading/");
    check("the host can move the party to another source", (await click("Play from Other")) === true);
    check("its player changes", (await until(`document.querySelector("iframe")?.src.startsWith("https://www.zoryva.me/alt/603")`, 5000)) === true, await frameSrc());
    const switched = (await api(`/api/watch-parties/${partyCode}`, { token: guest })).body?.party;
    check("and so does the party's source", switched?.source === otherId && switched.playing === false, switched);
    check("(still in the party)", (await inParty()) === true);

    // The party as a guest finds it: playing from the first source again, ten minutes in.
    await joinParty(host, partyCode, "smoke-host", { follows: true, confirmed: true });
    const reset = await state(host, partyCode, "smoke-host", { playing: true, positionSeconds: 600, source: frameId });
    check("(the party is set playing from the first source)", reset.status === 200 && reset.body.party.source === frameId, reset);

    await open(guest, `/watch/${TITLE}?party=${partyCode}`);
    const joinedSrc = await until(`document.querySelector("iframe")?.src`);
    const startAt = Number(new URL(joinedSrc ?? "https://x/").searchParams.get("startAt"));
    check("a guest gets the party's source", (joinedSrc ?? "").startsWith("https://zoryva.me/embed/movie/603"), joinedSrc);
    check("starting where the party is", startAt >= 600 && startAt <= 615, joinedSrc);
    check("and is told where the party is", (await barSays("/The party is playing, at 10:\\d\\d/")) === true, await bar());
    check("a guest can't count everyone in", (await hasButton("Count everyone in")) === false);
    check("or move the party to another source", (await hasButton("Play from Other")) === false);
    await sleep(400);
    await press("play");
    check("playing along is in sync", (await barSays("/In sync with the party/", 4000)) === true, await bar());
    check("(still in the party)", (await inParty()) === true);

    // The guest again: falling behind, and the way back.
    await open(guest, `/watch/${TITLE}?party=${partyCode}`);
    await until(`document.querySelector("iframe")?.src`);
    await barSays("/The party is playing/");
    await sleep(400);
    await press("play");
    await press("seek", 30);
    check("falling behind is said", (await barSays("/You're \\d+ min( \\d+ s)? behind/", 4000)) === true, await bar());
    check("with a way back", (await click("Jump to 10:")) === true, await bar());
    const jumped = Number(new URL((await until(`document.querySelector("iframe")?.src`, 3000)) ?? "https://x/").searchParams.get("startAt"));
    await sleep(300);
    const after = Number(new URL((await frameSrc()) ?? "https://x/").searchParams.get("startAt"));
    check("which reloads the player at the party's position", Math.max(jumped, after) > startAt && Math.max(jumped, after) <= 660, { jumped, after, startAt });
    check("(still in the party)", (await inParty()) === true);
    const guestSees = (await api(`/api/watch-parties/${partyCode}`, { token: host })).body?.party;
    check("a guest's player never moves the party", guestSees?.playing === true && guestSees.positionSeconds === 600, guestSees);

    check("no errors on the page", pageErrors.length === 0, pageErrors.slice(0, 3));
    ws.close();
  }
} catch (error) {
  failures.push(`crashed: ${error?.stack ?? error}`);
} finally {
  await cleanup();
}

for (const failure of failures) console.log(`FAIL  ${failure}`);
console.log(`\n${pass} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
