// Library MKVs in a browser (src/lib/webStream.ts, matroska.ts, fmp4.ts): that every frame of a
// file comes out once, in order, at its own time and byte for byte; that pieces start at keyframes;
// and what the playlists and subtitles say. Files are made up here. No Mongo or Drive; the one part
// that needs ffmpeg (Dolby audio into FLAC) is skipped, and says so, where there isn't one.
//
//   node --import tsx scripts/smoke-webstream.mjs
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { deflateSync } from "node:zlib";
import { openMatroska } from "../src/lib/matroska.ts";
import { initSegment, samplesIn } from "../src/lib/fmp4.ts";
import { kindOf, readInit, readPiece, readPlaylist, withStartCodes } from "../../frontend/src/lib/hevc/pieces.ts";
import { audioPiece, masterPlaylist, mediaPlaylist, openWebStream, readStretch, subtitlePiece, subtitleText, videoPiece } from "../src/lib/webStream.ts";

let passed = 0;
let failed = 0;
function check(name, ok, detail) {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${ok || detail === undefined ? "" : `  ${JSON.stringify(detail)}`}`);
}

// ---- Making an MKV ----
const hex = (s) => Buffer.from(s.replace(/ /g, ""), "hex");
const sized = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); b[0] |= 0x01; return b; };
const el = (id, ...body) => { const b = Buffer.concat(body); return Buffer.concat([hex(id), sized(b.length), b]); };
const num = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
const float = (n) => { const b = Buffer.alloc(8); b.writeDoubleBE(n); return b; };
const str = (s) => Buffer.from(s, "utf8");
const seek = (id, at) => el("4dbb", el("53ab", hex(id)), el("53ac", num(at)));
const track = (n, type, codec, ...rest) => el("ae", el("d7", num(n)), el("83", num(type)), el("86", str(codec)), ...rest);
const block = (n, time, flags, data) => { const h = Buffer.from([0x80 | n, 0, 0, flags]); h.writeInt16BE(time, 1); return Buffer.concat([h, data]); };
const simple = (n, time, key, data, lacing = 0) => el("a3", block(n, time, (key ? 0x80 : 0) | (lacing << 1), data));
const group = (n, time, data, duration) => el("a0", el("a1", block(n, time, 0, data)), el("9b", num(duration)));

const COVER = 1, VIDEO = 2, AAC = 3, OPUS = 4, SRT = 5, ASS = 6, ODD = 7;
/** HEVC Main 10, level 4.0, with its three lists of headers not marked as complete. */
const HVCC = Buffer.concat([hex("01 02 20000000 900000000000 78 f000 fc fd fa fa 0000 0f 04"), ...[32, 33, 34, 39].map((t) => Buffer.concat([Buffer.from([t, 0, 1, 0, 5]), randomBytes(5)]))]);
const OPUS_HEAD = Buffer.concat([str("OpusHead"), hex("01 02 3801 80bb0000 0000 00")]);
const AAC_FRAME = 1024 / 48; // ms

/** `gops` GOPs of 2 s at 25 a second; each after the first has two frames shown before its keyframe. */
function mkv({ gops = 12, cues = true, openClusters = false } = {}) {
  const frames = { [VIDEO]: [], [AAC]: [], [OPUS]: [] };
  const keep = (n, time, data, key = true) => { frames[n].push({ time, data, key }); return data; };
  const clusters = [];
  const cueList = [];
  for (let g = 0; g < gops; g++) {
    const base = g * 2000;
    const parts = [el("e7", num(base))];
    let length = parts[0].length;
    const add = (b) => { parts.push(b); length += b.length; };
    // Sound from just before, in front of the keyframe: it belongs to the piece before.
    if (g > 0) add(simple(OPUS, -10, true, keep(OPUS, base - 10, Buffer.concat([Buffer.from([0xfc]), randomBytes(60)]))));
    cueList.push({ time: base, relative: length });
    const order = [0, ...(g > 0 ? [-80, -40] : []), 120, 40, 80, 240, 160, 200];
    for (let t = 280; t < 2000 - 80; t += 40) order.push(t);
    if (g === gops - 1) order.push(1920, 1960);
    let sound = Math.ceil((base + 15) / AAC_FRAME);
    for (const t of order) {
      const data = keep(VIDEO, base + t, randomBytes(300), t === 0);
      add(t === 0 && g % 2 ? el("a0", el("a1", block(VIDEO, t, 0, data))) : g % 2 && t !== 0 ? el("a0", el("a1", block(VIDEO, t, 0, data)), el("fb", hex("d8"))) : simple(VIDEO, t, t === 0, data));
      for (; sound * AAC_FRAME < base + Math.max(0, t) && sound * AAC_FRAME < base + 1960; sound += 2) {
        const pair = [randomBytes(90), randomBytes(70)].map((d) => keep(AAC, Math.round(sound * AAC_FRAME), d));
        const time = Math.round(sound * AAC_FRAME) - base;
        // Two to a block, each of the three ways there are; the sizes are 90 and 70, or the same.
        const lacing = (g % 3) + 1;
        if (lacing === 2) { pair[1] = randomBytes(90); frames[AAC].at(-1).data = pair[1]; }
        const sizes = lacing === 1 ? [90] : lacing === 3 ? [0x80 | 90] : [];
        add(simple(AAC, time, true, Buffer.concat([Buffer.from([1, ...sizes]), ...pair]), lacing));
      }
      if (t === 120) {
        add(group(SRT, 500, str(`Line <i>${g}</i> & <font color="red">more</font>`), 1500));
        add(group(ASS, 600, deflateSync(str(`${g},0,Default,,0,0,0,,{\\an8}Hello, {\\i1}there{\\i0}\\Nyou <${g}>`)), 1000));
        add(group(ASS, 600, deflateSync(str(`${g},1,Sign,,0,0,0,,{\\p1}m 0 0 l 10 10`)), 1000));
        add(simple(COVER, 130, true, randomBytes(50)));
      }
    }
    const body = Buffer.concat(parts);
    clusters.push(openClusters ? Buffer.concat([hex("1f43b675 01ffffffffffffff"), body]) : el("1f43b675", body));
  }
  const info = el("1549a966", el("2ad7b1", num(1_000_000)), el("4489", float(gops * 2000)));
  const tracks = el("1654ae6b",
    track(COVER, 1, "V_MJPEG", el("e0", el("b0", num(600)), el("ba", num(900)))),
    track(VIDEO, 1, "V_MPEGH/ISO/HEVC", el("63a2", HVCC), el("23e383", num(40_000_000)), el("e0", el("b0", num(1440)), el("ba", num(1080)), el("54b0", num(1920)), el("54ba", num(1080)),
      el("55b0", el("55b1", num(1)), el("55bb", num(1)), el("55ba", num(1))))),
    track(AAC, 2, "A_AAC", el("63a2", hex("1190")), el("22b59c", str("hin")), el("536e", str("Stereo")), el("88", num(0)), el("e1", el("b5", float(48000)), el("9f", num(2)))),
    track(OPUS, 2, "A_OPUS", el("63a2", OPUS_HEAD), el("22b59c", str("eng")), el("e1", el("b5", float(48000)), el("9f", num(2)))),
    track(SRT, 17, "S_TEXT/UTF8"),
    track(ASS, 17, "S_TEXT/ASS", el("6d80", el("6240", el("5034", el("4254", num(0)))))),
    track(ODD, 2, "A_QUICKTIME"),
  );
  const headSize = el("114d9b74", seek("1c53bb6b", 0)).length;
  const front = headSize + info.length + tracks.length;
  let at = front;
  const places = clusters.map((c) => { const place = at; at += c.length; return place; });
  const index = el("1c53bb6b", ...cueList.map((c, i) => el("bb", el("b3", num(c.time)), el("b7", el("f7", num(VIDEO)), el("f1", num(places[i])), el("f0", num(c.relative))))));
  const body = Buffer.concat([el("114d9b74", seek("1c53bb6b", cues ? at : at + 10_000_000)), info, tracks, ...clusters, ...(cues ? [index] : [])]);
  return { file: Buffer.concat([el("1a45dfa3", el("4282", str("matroska"))), hex("18538067"), sized(body.length), body]), frames };
}

// ---- Reading what comes out ----
function boxes(b, from = 0, to = b.length) {
  const found = {};
  for (let at = from; at + 8 <= to; at += b.readUInt32BE(at)) found[b.toString("latin1", at + 4, at + 8)] = { start: at + 8, end: at + b.readUInt32BE(at), at };
  return found;
}
function samplesOf(b) {
  const top = boxes(b);
  const traf = boxes(b, boxes(b, top.moof.start, top.moof.end).traf.start, top.moof.end);
  let time = Number(b.readBigUInt64BE(traf.tfdt.start + 4));
  const run = traf.trun.start;
  const count = b.readUInt32BE(run + 4);
  let at = top.moof.at + b.readInt32BE(run + 8);
  const list = [];
  for (let i = 0; i < count; i++) {
    const p = run + 12 + i * 16;
    const [duration, size, flags, offset] = [b.readUInt32BE(p), b.readUInt32BE(p + 4), b.readUInt32BE(p + 8), b.readInt32BE(p + 12)];
    list.push({ decoded: time, time: time + offset, duration, key: !(flags & 0x10000), data: b.subarray(at, at + size) });
    time += duration;
    at += size;
  }
  return { list, whole: at === b.length, end: time };
}
const sameFrames = (out, real) => out.length === real.length && out.every((f, i) => f.data.equals(real[i].data));

for (const [what, options] of [["a file", {}], ["a file whose clusters don't say how long they are", { openClusters: true }]]) {
  console.log(`\n${what}`);
  const { file, frames } = mkv(options);
  const reads = [];
  const read = async (s, e) => { reads.push(e - s + 1); return file.subarray(s, Math.min(e + 1, file.length)); };
  const stream = await openWebStream(read, file.length);
  check("opens without reading the pictures", stream && reads.reduce((a, b) => a + b, 0) < 2 * 256 * 1024 + 50_000 && stream.pieces.length === 4, { pieces: stream?.pieces.length });
  check("cover art isn't taken for the film", stream.video.track.number === VIDEO);
  const pieces = [];
  for (let i = 0; i < stream.pieces.length; i++) pieces.push(await readStretch(stream, read, i));

  const video = pieces.map((p, i) => samplesOf(videoPiece(stream, p, i)));
  const all = video.flatMap((v) => v.list);
  check("every picture once, in order, byte for byte", sameFrames(all, frames[VIDEO]), { got: all.length, want: frames[VIDEO].length });
  check("each at its own time", all.every((f, i) => f.time === frames[VIDEO][i].time), all.findIndex((f, i) => f.time !== frames[VIDEO][i].time));
  check("each piece starts at a keyframe, and only keyframes are called that", video.every((v) => v.list[0].key) && all.every((f, i) => f.key === frames[VIDEO][i].key));
  check("each piece begins where the one before ended", video.every((v, i) => i === 0 || v.list[0].decoded === video[i - 1].end), video.map((v) => [v.list[0].decoded, v.end]));
  check("nothing left over in a piece", video.every((v) => v.whole));

  for (const [name, n, clock] of [["AAC", AAC, 48000], ["Opus", OPUS, 48000]]) {
    const offered = stream.audio.find((a) => a.track.number === n);
    const heard = [];
    for (const [i, p] of pieces.entries()) heard.push(samplesOf(await audioPiece(stream, offered, p, pieces[i - 1] ?? null, i)).list);
    check(`${name}: every frame once, in order, byte for byte`, sameFrames(heard.flat(), frames[n]), { got: heard.flat().length, want: frames[n].length });
    const late = Math.max(...heard.flat().map((f, i) => Math.abs((f.time / clock) * 1000 - frames[n][i].time)).filter((_, i) => n !== AAC || i % 2 === 0));
    check(`${name}: in time with the picture`, late <= 20, late);
  }
  check("a codec it can't pass on is left out", stream.audio.length === 2 && stream.subtitles.length === 2);
  const srt = subtitlePiece(stream, stream.subtitles[0], pieces[1]);
  check("plain subtitles", srt.startsWith("WEBVTT\n\n") && srt.includes("00:00:06.500 --> 00:00:08.000\nLine <i>3</i> &amp; more\n"), srt.slice(0, 120));
  const ass = subtitlePiece(stream, stream.subtitles[1], pieces[0]);
  check("styled, packed subtitles: the words alone, no drawings", ass.includes("00:00:00.600 --> 00:00:01.600\nHello, there\nyou &lt;0>\n") && !ass.includes("m 0 0"), ass.slice(0, 120));

  if (what === "a file") {
    console.log("\nwhat a browser is told");
    check("the video codec by name", stream.video.mp4.codec === "hvc1.2.4.L120.90", stream.video.mp4.codec);
    const init = initSegment(stream.video.mp4);
    const config = init.subarray(init.indexOf("hvcC") + 4);
    check("its headers are marked complete, and nothing else is changed", [23, 33, 43].every((i) => config[i] === (HVCC[i] | 128)) && config[53] === HVCC[53] && config.subarray(24, 33).equals(HVCC.subarray(24, 33)));
    check("its shape and colours", init.subarray(init.indexOf("pasp") + 4, init.indexOf("pasp") + 12).equals(hex("001fa400 0017bb00")) && stream.video.mp4.width === 1920 && init.includes("nclx"), { w: stream.video.mp4.width, pasp: init.subarray(init.indexOf("pasp") + 4, init.indexOf("pasp") + 12).toString("hex") });
    check("each sound codec by name", stream.audio.map((a) => a.mp4.codec).join() === "mp4a.40.2,opus");
    const names = { audio: [{ n: 1, label: 'Hindi "5.1"', language: "hin" }, { n: 2, label: "English", language: "eng" }], subtitles: [{ n: 1, label: "English", language: "eng" }, { n: 2, label: "English", language: "eng" }] };
    const master = masterPlaylist(stream, "token=t", names, null);
    check("tracks by the admin's names, two alike told apart", master.includes("NAME=\"Hindi '5.1'\"") && master.includes('NAME="English (1)"') && master.includes('NAME="English (2)"'), master);
    check("starts on the file's own default", /NAME="English",LANGUAGE="eng",DEFAULT=YES/.test(master));
    check("or on the one asked for", /LANGUAGE="hin",DEFAULT=YES/.test(masterPlaylist(stream, "token=t", names, 1)));
    const list = mediaPlaylist(stream, "token=t", "m4s");
    const total = [...list.matchAll(/#EXTINF:([\d.]+)/g)].reduce((sum, m) => sum + Number(m[1]), 0);
    check("as long as the film, every address with the token", Math.abs(total - 24) < 0.01 && list.match(/token=t/g).length === stream.pieces.length + 1 && list.includes("#EXT-X-ENDLIST"), total);

    console.log("\nfor a page that decodes the picture itself (the web app's lib/hevc)");
    const sound = masterPlaylist(stream, "token=t", names, 1, true);
    check("the sound alone, every track of it", !/video\/0|hvc1|RESOLUTION/.test(sound) && sound.includes('CODECS="mp4a.40.2,opus",AUDIO="audio"') && sound.includes("\naudio/1/index.m3u8?token=t&main=1") && sound.split("TYPE=AUDIO").length === 3, sound);
    const bytes = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
    const told = readInit(bytes(init));
    check("the page reads the picture's shape, colours and headers", told?.width === 1920 && told.height === 1080 && told.lengthSize === 4 && told.timescale === stream.ticks && told.colour !== null && told.headers.length === 4 * 9 && told.headers[3] === 1, told);
    const read = pieces.flatMap((p, i) => readPiece(bytes(videoPiece(stream, p, i)), told.timescale));
    check("and every picture, whole and at its own time", read.length === frames[VIDEO].length && read.every((f, i) => { const m = frames[VIDEO][i]; return Math.abs(f.pts * 1000 - m.time) < 1 && f.key === m.key && Buffer.from(f.data).equals(m.data); }), { read: read.length, made: frames[VIDEO].length });
    const places = readPlaylist(list, "http://here/api/web-stream/x/video/0/index.m3u8?token=t");
    check("and where each piece begins", places.pieces.length === stream.pieces.length && places.init === "http://here/api/web-stream/x/video/0/init.mp4?token=t" && places.pieces.every((p, i) => i === 0 ? p.start === 0 : p.start > places.pieces[i - 1].start));
    const unit = (type, layer, ...rest) => { const b = Buffer.from([type << 1, layer + 1, ...rest]); const n = Buffer.alloc(4); n.writeUInt32BE(b.length); return Buffer.concat([n, b]); };
    const kind = (...units) => kindOf(new Uint8Array(Buffer.concat(units)), 4);
    check("a picture nothing else needs is told from one that's needed", kind(unit(35, 0), unit(0, 0, 1)).spare && !kind(unit(1, 0, 1)).spare && !kind(unit(21, 0, 1)).spare && kind(unit(8, 0, 1)).leading && !kind(unit(1, 0, 1)).leading);
    check("lengths become start codes", Buffer.from(withStartCodes(new Uint8Array(Buffer.concat([unit(35, 0, 7), unit(1, 0, 9)])), 4)).equals(hex("00000001 46 01 07 00000001 02 01 09")));
  }
}

console.log("\nfiles it can't play");
{
  const { file } = mkv({ cues: false });
  check("no index", (await openWebStream(async (s, e) => file.subarray(s, e + 1), file.length)) === null);
  const not = randomBytes(5000);
  check("not an MKV", (await openMatroska(async (s, e) => not.subarray(s, e + 1), not.length)) === null);
  const { file: whole } = mkv();
  const cut = whole.subarray(0, whole.length / 2);
  check("cut short", (await openWebStream(async (s, e) => cut.subarray(s, Math.min(cut.length, e + 1)), cut.length)) === null);
  const stream = await openWebStream(async (s, e) => whole.subarray(s, e + 1), whole.length);
  check("a read that comes back short is an error, not a hole", await readStretch(stream, async (s, e) => whole.subarray(s, e - 100), 1).then(() => false, () => true));
}

console.log("\nsmall things");
check("words that only look like markup", subtitleText("S_TEXT/UTF8", "a &amp; b -->\r\n\r\n  c ") === "a &amp; b →\nc", subtitleText("S_TEXT/UTF8", "a &amp; b -->\r\n\r\n  c "));
check("Opus frame lengths", [0xfc, 0x78, 0x00, 0xfd].map((t) => samplesIn("opus", Buffer.from([t, 2]))).join() === "960,960,480,1920", [0xfc, 0x78, 0x00, 0xfd].map((t) => samplesIn("opus", Buffer.from([t, 2]))));
check("FLAC frame lengths", samplesIn("fLaC", hex("fff8c918 00 00")) === 4096 && samplesIn("fLaC", hex("fff86918 00 7f 00")) === 128 && samplesIn("fLaC", hex("fff87918 c280 05ff 00")) === 1536);

const ffmpeg = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=f=440:r=48000:d=2", "-ac", "2", "-c:a", "eac3", "-b:a", "192k", "-f", "eac3", "-"], { maxBuffer: 1 << 26 });
if (ffmpeg.status !== 0) console.log("  --   Dolby audio into FLAC: not checked, there's no ffmpeg here");
else {
  const raw = ffmpeg.stdout;
  const list = [];
  for (let at = 0; at + 6 < raw.length; ) {
    const size = ((raw.readUInt16BE(at + 2) & 0x7ff) + 1) * 2;
    list.push({ track: 1, time: list.length * 32, key: true, duration: null, laced: 0, data: raw.subarray(at, at + size) });
    at += size;
  }
  const trackOf = { number: 1, n: 1, kind: "audio", codec: "A_EAC3", rate: 48000, channels: 2, unpack: (f) => f };
  const { flacTrack } = await import("../src/lib/fmp4.ts");
  const offered = { track: trackOf, mp4: flacTrack(2, 48000, 4096), convert: "eac3" };
  const stretch = (from, to) => ({ bytes: 0, byTrack: new Map([[1, list.slice(from, to)]]) });
  const halves = [await audioPiece({ ticks: 1000 }, offered, stretch(0, 30), null, 0), await audioPiece({ ticks: 1000 }, offered, stretch(30, 60), stretch(0, 30), 1)];
  const made = halves.map(samplesOf);
  check("Dolby audio into FLAC: exactly as long as it was", made.every((m) => m.end - m.list[0].decoded === 30 * 1536), made.map((m) => m.end - m.list[0].decoded));
  check("and the next piece follows on from it", made[1].list[0].decoded === made[0].end, [made[0].end, made[1].list[0].decoded]);
  const out = spawnSync("ffmpeg", ["-v", "error", "-i", "pipe:0", "-f", "s16le", "-"], { input: Buffer.concat([initSegment(offered.mp4), ...halves]), maxBuffer: 1 << 26 });
  const pcm = out.stdout;
  const seam = 30 * 1536;
  let jump = 0;
  for (let i = seam - 200; i < seam + 200; i++) jump = Math.max(jump, Math.abs(pcm.readInt16LE(i * 4) - pcm.readInt16LE((i - 1) * 4)));
  let usual = 0;
  for (let i = 20_000; i < 20_400; i++) usual = Math.max(usual, Math.abs(pcm.readInt16LE(i * 4) - pcm.readInt16LE((i - 1) * 4)));
  check("with no click where two pieces meet", out.status === 0 && usual > 0 && jump <= usual * 1.2, { jump, usual, said: String(out.stderr).slice(0, 200) });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
