// Runs the smoke tests that need nothing but a MongoDB: each uses made-up data in its own
// throwaway database and local stand-ins for TMDb, AniList, the video hosts and the mail server.
// This is what CI runs (.github/workflows/ci.yml, against a MongoDB container and a made-up
// .env), and the quick check before a release:
//
//   npm run smoke -w @campfire/backend [-- path/to/.env] [-- --only auth,play]
//
// (smoke-follow has a second part, --browser, that needs Chrome: also by hand.)
//
// Not here, because they reach real services: smoke-tracks (Drive files), smoke-embeds and
// smoke-sources (the video hosts), smoke-party (a running backend and LiveKit), smoke-trickplay
// (ffmpeg). Run those by hand.

import { spawn } from "node:child_process";
import { join } from "node:path";

const TESTS = ["auth", "requests", "artwork", "feed", "opinions", "play", "anilist", "notifications", "tracking", "agelimit", "trakt", "follow", "downloads", "seek", "webstream", "uploads"];

const args = process.argv.slice(2);
const onlyAt = args.indexOf("--only");
const only = onlyAt >= 0 ? (args[onlyAt + 1] ?? "").split(",").filter(Boolean) : null;
const envPath = args.find((a, i) => !a.startsWith("--") && i !== onlyAt + 1);
const unknown = (only ?? []).filter((name) => !TESTS.includes(name));
if (unknown.length) {
  console.error(`No such smoke test here: ${unknown.join(", ")}. There are: ${TESTS.join(", ")}`);
  process.exit(2);
}

function run(name) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, ["--import", "tsx", join(import.meta.dirname, `smoke-${name}.mjs`), ...(envPath ? [envPath] : [])], {
      cwd: join(import.meta.dirname, ".."),
      // The backend each test starts reads the same .env the test was given.
      env: { ...process.env, ...(envPath ? { DOTENV_CONFIG_PATH: envPath } : {}) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("exit", (code) => resolve({ name, code, output, seconds: Math.round((Date.now() - started) / 1000) }));
  });
}

let failed = 0;
for (const name of only ?? TESTS) {
  const result = await run(name);
  const tally = result.output.match(/(\d+) passed, (\d+) failed/);
  if (result.code === 0) {
    console.log(`ok    ${name.padEnd(14)} ${tally ? `${tally[1]} checks` : ""} (${result.seconds}s)`);
  } else {
    failed++;
    console.log(`FAIL  ${name.padEnd(14)} ${tally ? `${tally[2]} of ${Number(tally[1]) + Number(tally[2])} checks failed` : "didn't finish"} (${result.seconds}s)`);
    // Everything it said, so a CI log shows which checks and why.
    console.log(result.output.trimEnd().split("\n").slice(-60).map((line) => `      ${line}`).join("\n"));
  }
}
console.log(failed ? `\n${failed} smoke test${failed === 1 ? "" : "s"} failed` : "\nAll smoke tests passed");
process.exit(failed ? 1 : 0);
