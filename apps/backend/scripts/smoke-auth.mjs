// End-to-end check of signing in safely: reset codes (lib/passwordResets.ts, by admin and by
// email), changing a password, old tokens stopping, and the attempt limits (lib/rateLimit.ts).
//
//   node apps/backend/scripts/smoke-auth.mjs [path/to/.env]
//
// Uses a throwaway database (`campfire_auth_smoke`, dropped at the end) and, for the email half, a
// local stand-in mail server. Needs the backend .env (MONGODB_URI, admin login).

import { spawn } from "node:child_process";
import { createServer as createTcpServer } from "node:net";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MongoClient } from "mongodb";

const envPath = process.argv.slice(2).find((a) => !a.startsWith("--")) || join(import.meta.dirname, "..", ".env");
const envText = readFileSync(envPath, "utf-8");
const envValue = (name) => envText.match(new RegExp(`^${name}=(.*)$`, "m"))?.[1].trim().replace(/^"|"$/g, "");
const DB_NAME = "campfire_auth_smoke";
const PORT = Number(process.env.SMOKE_PORT || 4181);
const SMTP_PORT = PORT + 1;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
const failures = [];
function check(name, condition, detail) {
  if (condition) pass++;
  else failures.push(`${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ""}`);
}

// --- a mail server that keeps what it's sent --------------------------------------------------------
const mails = [];
const smtp = createTcpServer((socket) => {
  let data = null;
  let buffer = "";
  socket.write("220 mock ESMTP\r\n");
  socket.on("data", (chunk) => {
    buffer += chunk.toString("utf-8");
    for (;;) {
      if (data !== null) {
        const end = buffer.indexOf("\r\n.\r\n");
        if (end < 0) return;
        mails.push(data + buffer.slice(0, end));
        buffer = buffer.slice(end + 5);
        data = null;
        socket.write("250 OK\r\n");
        continue;
      }
      const eol = buffer.indexOf("\r\n");
      if (eol < 0) return;
      const line = buffer.slice(0, eol);
      buffer = buffer.slice(eol + 2);
      if (/^(EHLO|HELO)/i.test(line)) socket.write("250 mock\r\n");
      else if (/^DATA/i.test(line)) {
        data = "";
        socket.write("354 go\r\n");
      } else if (/^QUIT/i.test(line)) socket.end("221 bye\r\n");
      else socket.write("250 OK\r\n");
    }
  });
  socket.on("error", () => {});
}).listen(SMTP_PORT);

const mongo = await new MongoClient(envValue("MONGODB_URI")).connect();
const db = mongo.db(DB_NAME);
await db.dropDatabase();

let child = null;
let log = "";
async function start(extraEnv) {
  child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: join(import.meta.dirname, ".."),
    env: { ...process.env, PORT: String(PORT), MONGODB_DB_NAME: DB_NAME, TRICKPLAY: "off", TMDB_API_KEY: "", SMTP_HOST: "", ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  for (let i = 0; i < 120; i++) {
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
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON: leave it null */
  }
  return { status: res.status, body: parsed, retryAfter: res.headers.get("retry-after") };
}
const post = (path, body, token) => api(path, { method: "POST", body, token });

try {
  // ================= without mail: the admin hands out codes =================
  await start({});
  const admin = (await post("/auth/login", { email: envValue("ADMIN_EMAIL"), password: envValue("ADMIN_PASSWORD") })).body.token;
  check("admin signs in", !!admin);

  const a = "asha@example.com";
  const first = (await post("/auth/signup", { email: a, password: "first-password", name: "Asha" })).body.token;
  check("a viewer signs up", !!first);
  check("their token works", (await api("/auth/me", { token: first })).status === 200);

  // The old hole: an email and a new password, nothing else.
  const old = await post("/auth/reset-password", { email: a, newPassword: "taken-over-1" });
  check("a reset without a code is refused", old.status === 400 && !old.body.token, old);
  check("and the password hasn't changed", (await post("/auth/login", { email: a, password: "first-password" })).status === 200);

  const asked = await post("/auth/reset-password/request", { email: a });
  check("asking for a reset answers ok, via the admin", asked.status === 200 && asked.body.via === "admin", asked.body);
  const unknown = await post("/auth/reset-password/request", { email: "nobody@example.com" });
  check("an unknown email gets the same answer", unknown.status === 200 && JSON.stringify(unknown.body) === JSON.stringify(asked.body));
  const forAdmin = await post("/auth/reset-password/request", { email: envValue("ADMIN_EMAIL") });
  check("so does the admin's", forAdmin.status === 200);

  check("the list is the admin's only", (await api("/api/admin/password-resets", { token: first })).status === 403);
  const list = (await api("/api/admin/password-resets", { token: admin })).body;
  check("the admin sees the one real request", list.via === "admin" && list.resets.length === 1 && list.resets[0].email === a && list.resets[0].name === "Asha", list);
  check("with no code made yet", list.resets[0].codeExpiresAt === null);

  check("no code yet: nothing to guess", (await post("/auth/reset-password", { email: a, code: "000000", newPassword: "another-pass" })).status === 400);
  check("a code can't be made for the admin", (await post("/api/admin/password-resets/code", { email: envValue("ADMIN_EMAIL") }, admin)).status === 404);
  check("or for nobody", (await post("/api/admin/password-resets/code", { email: "nobody@example.com" }, admin)).status === 404);
  check("or by a viewer", (await post("/api/admin/password-resets/code", { email: a }, first)).status === 403);

  const made = (await post("/api/admin/password-resets/code", { email: a }, admin)).body;
  check("the admin makes a six-digit code", /^\d{6}$/.test(made.code), made);
  const stored = await db.collection("passwordResets").findOne({ _id: a });
  check("only its hash is kept", !!stored.codeHash && !JSON.stringify(stored).includes(made.code));
  check("the list shows a code is out", (await api("/api/admin/password-resets", { token: admin })).body.resets[0].codeExpiresAt !== null);

  const wrong = made.code === "111111" ? "222222" : "111111";
  check("a wrong code is refused", (await post("/auth/reset-password", { email: a, code: wrong, newPassword: "second-password" })).status === 400);
  check("a short password is refused", (await post("/auth/reset-password", { email: a, code: made.code, newPassword: "short" })).status === 400);
  const done = await post("/auth/reset-password", { email: a, code: made.code, newPassword: "second-password" });
  check("the right code sets the password", done.status === 200 && !!done.body.token, done);
  check("the new password signs in", (await post("/auth/login", { email: a, password: "second-password" })).status === 200);
  check("the old one doesn't", (await post("/auth/login", { email: a, password: "first-password" })).status === 401);
  check("the token from before the reset has stopped working", (await api("/auth/me", { token: first })).status === 401);
  check("the reset's own token works", (await api("/auth/me", { token: done.body.token })).status === 200);
  check("a code works once", (await post("/auth/reset-password", { email: a, code: made.code, newPassword: "third-password" })).status === 400);
  check("the request is off the admin's list", (await api("/api/admin/password-resets", { token: admin })).body.resets.length === 0);

  // Five wrong guesses use a code up.
  const b = "bela@example.com";
  await post("/auth/signup", { email: b, password: "bela-password" });
  const belaCode = (await post("/api/admin/password-resets/code", { email: b }, admin)).body.code;
  const miss = belaCode === "333333" ? "444444" : "333333";
  for (let i = 0; i < 5; i++) await post("/auth/reset-password", { email: b, code: miss, newPassword: "guess-password" });
  check("after five wrong guesses the right code is dead too", (await post("/auth/reset-password", { email: b, code: belaCode, newPassword: "guess-password" })).status === 400);
  check("and the password stands", (await post("/auth/login", { email: b, password: "bela-password" })).status === 200);
  await post("/api/admin/password-resets/dismiss", { email: b }, admin);
  check("the admin can clear a request", (await db.collection("passwordResets").countDocuments({ _id: b })) === 0);

  // Changing a password while signed in.
  const session = done.body.token;
  check("changing needs the current password", (await api("/auth/me/password", { method: "PUT", token: session, body: { currentPassword: "nope-nope", newPassword: "fourth-password" } })).status === 400);
  check("and to be signed in", (await api("/auth/me/password", { method: "PUT", body: { currentPassword: "second-password", newPassword: "fourth-password" } })).status === 401);
  const changed = await api("/auth/me/password", { method: "PUT", token: session, body: { currentPassword: "second-password", newPassword: "fourth-password" } });
  check("the right one changes it", changed.status === 200 && !!changed.body.token, changed);
  check("the device that changed it stays in", (await api("/auth/me", { token: changed.body.token })).status === 200);
  check("its older token is out", (await api("/auth/me", { token: session })).status === 401);
  check("the admin's password can't be changed here", (await api("/auth/me/password", { method: "PUT", token: admin, body: { currentPassword: envValue("ADMIN_PASSWORD"), newPassword: "fifth-password" } })).status === 400);
  check("the admin is still signed in", (await api("/auth/me", { token: admin })).status === 200);

  // Attempt limits.
  const c = "chitra@example.com";
  await post("/auth/signup", { email: c, password: "chitra-password" });
  let blocked = null;
  for (let i = 0; i < 12 && !blocked; i++) {
    const r = await post("/auth/login", { email: c, password: `guess-number-${i}` });
    if (r.status === 429) blocked = { after: i, ...r };
  }
  check("guessing a password is cut off", blocked?.after === 8 && Number(blocked.retryAfter) > 0 && /Too many/.test(blocked.body.error), blocked);
  check("even the right password waits", (await post("/auth/login", { email: c, password: "chitra-password" })).status === 429);
  check("other accounts aren't held up", (await post("/auth/login", { email: b, password: "bela-password" })).status === 200);
  let asks = 0;
  for (let i = 0; i < 6; i++) if ((await post("/auth/reset-password/request", { email: c })).status === 200) asks++;
  check("reset requests for one account are limited to three", asks === 3, asks);
  let signups = 0;
  for (let i = 0; i < 8; i++) if ((await post("/auth/signup", { email: `flood${i}@example.com`, password: "flood-password" })).status === 200) signups++;
  check("sign-ups from one address are limited to five an hour", signups === 2, signups); // three were made above

  // ================= with mail: the code goes to the inbox =================
  await stop();
  await start({ SMTP_HOST: "127.0.0.1", SMTP_PORT: String(SMTP_PORT), SMTP_USER: "", MAIL_FROM: "campfire@example.com" });
  const mailed = await post("/auth/reset-password/request", { email: a });
  check("with mail, the answer says to check email", mailed.status === 200 && mailed.body.via === "email", mailed.body);
  for (let i = 0; i < 20 && mails.length === 0; i++) await sleep(250);
  check("one message went out", mails.length === 1, mails.length);
  const message = mails[0] ?? "";
  const code = message.match(/reset code is (\d{6})/)?.[1];
  check("to the viewer, with a code", /To: asha@example\.com/i.test(message) && !!code, message.slice(0, 400));
  await post("/auth/reset-password/request", { email: "nobody@example.com" });
  await post("/auth/reset-password/request", { email: envValue("ADMIN_EMAIL") });
  await sleep(600);
  check("nothing is sent for an unknown email or the admin", mails.length === 1, mails.length);
  const byMail = await post("/auth/reset-password", { email: a, code, newPassword: "mailed-password" });
  check("the emailed code sets the password", byMail.status === 200 && !!byMail.body.token, byMail);
  check("which signs in", (await post("/auth/login", { email: a, password: "mailed-password" })).status === 200);

  // An emailed code runs out.
  await post("/auth/reset-password/request", { email: b });
  for (let i = 0; i < 20 && mails.length < 2; i++) await sleep(250);
  const late = mails[1]?.match(/reset code is (\d{6})/)?.[1];
  await db.collection("passwordResets").updateOne({ _id: b }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  check("a code past its time is refused", !!late && (await post("/auth/reset-password", { email: b, code: late, newPassword: "late-password" })).status === 400);
} catch (error) {
  failures.push(`crashed: ${error instanceof Error ? error.stack : error}`);
  console.log(log.slice(-2500));
} finally {
  await stop();
  smtp.close();
  await db.dropDatabase().catch(() => {});
  await mongo.close();
}

console.log(`${pass} passed, ${failures.length} failed`);
for (const f of failures) console.log(`  FAIL ${f}`);
process.exit(failures.length ? 1 : 0);
