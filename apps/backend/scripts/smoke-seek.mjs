// The start and index kept of each library file (src/lib/driveEdges.ts): what's kept of an MKV and
// an MP4, which files are called cut short or without an index, and that what a player is sent from
// disk and Drive together is the file, byte for byte. Files are made up here; Drive is a stand-in.
// No Mongo, Drive or ffmpeg.
//
//   node --import tsx scripts/smoke-seek.mjs
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import express from "express";
import { keepParts, readLayout, sendKept } from "../src/lib/driveEdges.ts";

let passed = 0;
let failed = 0;
function check(name, ok, detail) {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${ok || detail === undefined ? "" : `  ${JSON.stringify(detail)}`}`);
}

const MB = 1024 * 1024;
const hex = (s) => Buffer.from(s, "hex");
const sized = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); b[0] |= 0x01; return b; };
const el = (id, body) => Buffer.concat([hex(id), sized(body.length), body]);
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
const seek = (id, at) => el("4dbb", Buffer.concat([el("53ab", hex(id)), el("53ac", u64(at))]));

/** An MKV: header, `fonts` bytes attached up front, pictures, tags and the index at the end. */
function mkv({ fonts = 1000, media = 20 * MB, cues = "end", secondHead = false } = {}) {
  const tracks = el("1654ae6b", randomBytes(400));
  const attached = el("1941a469", randomBytes(fonts));
  const clusters = Buffer.concat([el("1f43b675", randomBytes(media / 2)), el("1f43b675", randomBytes(media / 2))]);
  const tags = el("1254c367", randomBytes(300));
  const index = el("1c53bb6b", randomBytes(5000));
  const headSize = el("114d9b74", Buffer.concat([seek("1c53bb6b", 0), seek("1254c367", 0)])).length;
  const front = headSize + tracks.length + attached.length + (cues === "front" ? index.length : 0);
  const tagsAt = front + clusters.length;
  const cuesAt = tagsAt + tags.length;
  const real = [seek("1c53bb6b", cues === "wrong" ? front + 50 : cuesAt), seek("1254c367", tagsAt)];
  const second = el("114d9b74", Buffer.concat(real));
  let head;
  if (secondHead) head = el("114d9b74", Buffer.concat([seek("114d9b74", cuesAt + index.length), seek("1254c367", tagsAt)]));
  else if (cues === "none" || cues === "front") head = el("114d9b74", Buffer.concat([seek("1254c367", tagsAt), seek("1254c367", tagsAt)]));
  else head = el("114d9b74", Buffer.concat(real));
  const body = Buffer.concat([head, tracks, attached, ...(cues === "front" ? [index] : []), clusters, tags, ...(cues === "end" ? [index] : []), ...(secondHead ? [second] : [])]);
  const ebml = el("1a45dfa3", randomBytes(20));
  return { file: Buffer.concat([ebml, el("18538067", body)]), segment: ebml.length + 12, front, tagsAt, cuesAt };
}
const box = (type, body, wide = false) => {
  const head = Buffer.alloc(wide ? 16 : 8);
  head.writeUInt32BE(wide ? 1 : body.length + 8, 0);
  head.write(type, 4, "latin1");
  if (wide) head.writeBigUInt64BE(BigInt(body.length + 16), 8);
  return Buffer.concat([head, body]);
};
const ftyp = box("ftyp", randomBytes(16));
const reader = (file) => async (start, end) => file.subarray(start, Math.min(file.length, end + 1));
const layout = (file) => readLayout(reader(file), file.length);

const dir = mkdtempSync(join(tmpdir(), "seek-smoke-"));
const server = express();
const drive = { asked: [], size: null, fails: false };
const files = new Map();
server.get("/:id", async (req, res) => {
  const { file, kept } = files.get(req.params.id);
  const sent = await sendKept(res, req.params.id, kept, req.headers.range ?? null, {
    dir,
    drive: async (range) => {
      drive.asked.push(range);
      if (drive.fails) throw new Error("Drive is away");
      const [, a, b] = range.match(/^bytes=(\d+)-(\d+)$/);
      return { body: Readable.from(chunks(file.subarray(Number(a), Number(b) + 1))), size: drive.size ?? file.length };
    },
  });
  if (!sent) res.status(299).end("go to Drive");
});
function* chunks(buf) { for (let i = 0; i < buf.length; i += 65536) yield buf.subarray(i, i + 65536); }
const listener = server.listen(0, "127.0.0.1");
await new Promise((r) => listener.once("listening", r));
const base = `http://127.0.0.1:${listener.address().port}`;
const sha = (b) => createHash("sha1").update(b).digest("hex");
async function ask(id, range) {
  drive.asked.length = 0;
  const res = await fetch(`${base}/${id}`, { headers: range ? { range } : {} });
  const body = Buffer.from(await res.arrayBuffer());
  return { status: res.status, body, headers: res.headers, asked: [...drive.asked] };
}

try {
  console.log("\nWhat's kept");
  const a = mkv();
  const la = await layout(a.file);
  check("an MKV's start, and 4 MB past it", la.headBytes === a.segment + a.front + 4 * MB, la);
  check("and its end from the tags on, index included", la.tailStart === a.segment + a.tagsAt && la.problem === null, la);
  const big = mkv({ fonts: 3 * MB });
  const lb = await layout(big.file);
  check("fonts attached up front are kept with the start", lb.headBytes === big.segment + big.front + 4 * MB && lb.problem === null, lb);
  const fronted = await layout(mkv({ cues: "front" }).file);
  check("an index at the front is one", fronted.problem === null, fronted);
  const twice = await layout(mkv({ secondHead: true }).file);
  check("an index only a second list points at is found", twice.problem === null, twice);
  const huge = mkv({ fonts: 40 * MB });
  const lh = await layout(huge.file);
  check("a header too big to keep isn't kept whole", lh.headBytes === 4 * MB && lh.problem === null, lh);
  const mp4End = Buffer.concat([ftyp, box("mdat", randomBytes(12 * MB), true), box("moov", randomBytes(MB))]);
  const lm = await layout(mp4End);
  check("an MP4 with its index at the end", lm.problem === null && lm.headBytes === 4 * MB && lm.tailStart === mp4End.length - MB - 8, lm);
  const moovFirst = Buffer.concat([ftyp, box("moov", randomBytes(MB)), box("mdat", randomBytes(12 * MB))]);
  const lf = await layout(moovFirst);
  check("an MP4 with its index at the front", lf.problem === null && lf.headBytes === ftyp.length + MB + 8 + 4 * MB && lf.tailStart === null, lf);
  const small = mkv({ media: 2 * MB });
  const ls = await layout(small.file);
  check("a short file is kept whole", ls.headBytes === small.file.length && ls.tailStart === null, ls);
  const avi = await layout(Buffer.concat([Buffer.from("RIFF0000AVI LIST"), randomBytes(MB)]));
  check("an AVI isn't kept: it's converted as it plays", avi.headBytes === 0 && avi.problem === null, avi);

  console.log("\nFiles with a problem");
  const cut = (f, n) => f.subarray(0, f.length - n);
  check("an MKV cut in the pictures", (await layout(cut(a.file, 5 * MB))).problem === "cut-short");
  check("one cut in its index", (await layout(cut(a.file, 100))).problem === "cut-short");
  check("an MP4 cut before its index", (await layout(cut(mp4End, 3 * MB))).problem === "cut-short");
  check("one cut in its index", (await layout(cut(mp4End, 100))).problem === "cut-short");
  check("an MKV without an index", (await layout(mkv({ cues: "none" }).file)).problem === "no-index");
  check("one whose index isn't where it says", (await layout(mkv({ cues: "wrong" }).file)).problem === "no-index");
  check("an MP4 without one", (await layout(Buffer.concat([ftyp, box("mdat", randomBytes(MB))]))).problem === "no-index");

  console.log("\nWhat a player is sent");
  const keep = async (id, file, parts, mimeType = "video/x-matroska") => {
    await keepParts(dir, id, reader(file), file.length, parts);
    files.set(id, { file, kept: { size: file.length, mimeType, headBytes: parts.headBytes, tailStart: parts.tailStart } });
  };
  await keep("film-a", a.file, la);
  check("nothing half-written is left behind", readdirSync(dir).sort().join() === "film-a.head,film-a.tail", readdirSync(dir));
  const whole = await ask("film-a", "bytes=0-");
  check("the whole file from the start, half disk half Drive", whole.status === 206 && sha(whole.body) === sha(a.file), whole.body.length);
  check("Drive is asked once, for what isn't kept", whole.asked.join() === `bytes=${la.headBytes}-${a.file.length - 1}`, whole.asked);
  check("with the headers a player seeks by", whole.headers.get("content-range") === `bytes 0-${a.file.length - 1}/${a.file.length}` && whole.headers.get("content-length") === String(a.file.length) && whole.headers.get("accept-ranges") === "bytes" && whole.headers.get("content-type") === "video/x-matroska");
  const plain = await ask("film-a");
  check("without a range, a plain 200", plain.status === 200 && !plain.headers.has("content-range") && sha(plain.body) === sha(a.file));
  const index = await ask("film-a", `bytes=${a.segment + a.cuesAt}-`);
  check("the index comes without Drive", index.asked.length === 0 && index.body.equals(a.file.subarray(a.segment + a.cuesAt)));
  const some = await ask("film-a", "bytes=100-4999");
  check("a closed range in the start, without Drive", some.asked.length === 0 && some.body.equals(a.file.subarray(100, 5000)) && some.headers.get("content-range") === `bytes 100-4999/${a.file.length}`);
  const over = await ask("film-a", `bytes=${la.headBytes - 10}-${la.headBytes + 9}`);
  check("one across the join", over.body.equals(a.file.subarray(la.headBytes - 10, la.headBytes + 10)) && over.asked.join() === `bytes=${la.headBytes}-${la.headBytes + 9}`, over.asked);
  const past = await ask("film-a", `bytes=${a.file.length - 5}-${a.file.length + 500}`);
  check("one past the end stops at the end", past.body.equals(a.file.subarray(a.file.length - 5)) && past.headers.get("content-range") === `bytes ${a.file.length - 5}-${a.file.length - 1}/${a.file.length}`);
  let same = true;
  for (let i = 0; i < 60; i++) {
    const start = Math.floor(Math.random() * la.headBytes);
    const end = Math.min(a.file.length - 1, start + Math.floor(Math.random() * 6 * MB));
    const got = await ask("film-a", `bytes=${start}-${end}`);
    same &&= got.body.equals(a.file.subarray(start, end + 1));
  }
  check("sixty ranges at random are the file's own bytes", same);
  for (const [name, range] of [["the middle", `bytes=${10 * MB}-`], ["a range from the end", "bytes=-500"], ["past the file", `bytes=${a.file.length}-`], ["several ranges", "bytes=0-1,5-6"]]) {
    check(`${name} is Drive's to answer`, (await ask("film-a", range)).status === 299);
  }

  console.log("\nWhen something's off");
  const fails = async () => ask("film-a", "bytes=0-").then(() => false, () => true);
  drive.size = a.file.length + 7;
  check("a file replaced in Drive is never joined to the old start", await fails());
  drive.size = null;
  drive.fails = true;
  check("Drive away partway ends the answer, short", await fails());
  check("and what's kept still comes", (await ask("film-a", "bytes=0-999")).body.length === 1000);
  drive.fails = false;
  const early = new AbortController();
  drive.asked.length = 0;
  const partial = await fetch(`${base}/film-a`, { headers: { range: "bytes=0-" }, signal: early.signal });
  await partial.body.getReader().read();
  early.abort();
  await new Promise((r) => setTimeout(r, 100));
  check("a player leaving early does no harm", (await ask("film-a", "bytes=0-")).body.length === a.file.length);
  writeFileSync(join(dir, "film-a.head"), "short");
  check("a damaged part isn't used", (await ask("film-a", "bytes=0-")).status === 299);
  rmSync(join(dir, "film-a.head"));
  check("nor a missing one", (await ask("film-a", "bytes=0-")).status === 299);
  let refused = false;
  await keepParts(dir, "film-b", async (s, e) => a.file.subarray(s, Math.min(e, 1000)), a.file.length, la).catch(() => (refused = true));
  check("a read that comes back short isn't kept", refused && !readdirSync(dir).some((f) => f.startsWith("film-b")));
} catch (error) {
  failed++;
  console.log("  FAIL crashed:", error);
} finally {
  listener.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
