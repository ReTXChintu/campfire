import { spawn } from "node:child_process";
import { frames, element, ID, openMatroska, videoTrack, type Frame, type Matroska, type ReadBytes, type Track } from "./matroska";
import { audioTrackFor, flacTrack, initSegment, mediaSegment, samplesIn, videoTrackFor, type Mp4Track, type Sample } from "./fmp4";

/**
 * Library MKVs in a browser, with nothing lost and nothing stored.
 *
 * A browser can't open an MKV, but it can usually play what's inside one. So the file is handed
 * over in pieces (HLS), each from one keyframe to another: the stretch of the file it's in is read,
 * and the frames in it are put into MP4's wrapping, byte for byte as they were. Video is never
 * converted. Nor is audio a browser plays (AAC, Opus, FLAC); anything else (Dolby's E-AC3) is
 * decoded once and sent as FLAC, which is lossless. Subtitles in the file go as text.
 *
 * Only the stretches being watched are kept, in memory, and the next one is read ahead.
 */

/** Pieces are at least this long: keyframes can be a second apart. */
const PIECE_SECONDS = 6;

type Piece = {
  /** Seconds from the one before's start to the next one's. */
  seconds: number;
  /** The bytes it's read from; then where in the first and last cluster its blocks begin and end. */
  from: number;
  to: number;
  skip: number | null;
  last: { cluster: number; relative: number } | null;
};

/** A track as it's offered: under its own number (lib/mediaTracks.ts's `n`). */
export type Offered = { track: Track; mp4: Mp4Track; /** Made into FLAC on the way. */ convert: string | null };

export type WebStream = {
  file: Matroska;
  ticks: number;
  pieces: Piece[];
  video: Offered;
  audio: Offered[];
  subtitles: Track[];
};

/** What ffmpeg calls an audio codec that goes through it. */
const DECODED: Record<string, string> = { A_EAC3: "eac3", A_AC3: "ac3", A_DTS: "dts", A_TRUEHD: "truehd", "A_MPEG/L3": "mp3", "A_MPEG/L2": "mp3" };
const FLAC_BLOCK = 4096;

/** How a file plays in a browser, or null when it can't: not an MKV, no index, or a codec no browser has. */
export async function openWebStream(read: ReadBytes, size: number): Promise<WebStream | null> {
  const file = await openMatroska(read, size);
  const track = file && videoTrack(file.tracks);
  if (!file || !track || file.cues.length === 0) return null;
  const ticks = Math.round(1e9 / file.scale);
  const mp4 = videoTrackFor(track, ticks);
  if (!mp4) return null;

  // Where one piece can end and the next begin: a cluster's start, or a place inside one.
  const starts: { time: number; cluster: number; relative: number | null }[] = [{ time: 0, cluster: file.firstCluster, relative: null }];
  for (const cue of file.cues) {
    const before = starts.at(-1)!;
    const later = cue.cluster > before.cluster || (cue.cluster === before.cluster && (cue.relative ?? 0) > (before.relative ?? 0));
    if (later && cue.time - before.time >= PIECE_SECONDS * ticks) starts.push(cue);
  }
  const pieces = starts.map((start, i): Piece => {
    const next = starts[i + 1];
    return {
      seconds: Math.max(0.001, ((next?.time ?? Math.max(file.duration, start.time)) - start.time) / ticks),
      from: start.cluster,
      // A cluster's own head is at most 12 bytes.
      to: next ? Math.min(size, next.cluster + (next.relative ? next.relative + 12 : 0)) : size,
      skip: start.relative,
      last: next?.relative ? { cluster: next.cluster - start.cluster, relative: next.relative } : null,
    };
  });

  const audio = file.tracks.flatMap((t): Offered[] => {
    if (t.kind !== "audio" || !t.unpack) return [];
    const asIs = audioTrackFor(t);
    if (asIs) return [{ track: t, mp4: asIs, convert: null }];
    const convert = DECODED[t.codec];
    return convert && t.channels <= 8 ? [{ track: t, mp4: flacTrack(t.channels, Math.round(t.rate), FLAC_BLOCK), convert }] : [];
  });
  const subtitles = file.tracks.filter((t) => t.kind === "subtitles" && t.unpack && /^S_TEXT\/(UTF8|ASS|SSA)$|^S_(ASS|SSA)$/.test(t.codec));
  return { file, ticks, pieces, video: { track, mp4, convert: null }, audio, subtitles };
}

/** A piece's frames, by track, as stored in the file. */
export type Stretch = { bytes: number; byTrack: Map<number, (Frame & { laced: number })[]> };

export async function readStretch(stream: WebStream, read: ReadBytes, index: number): Promise<Stretch> {
  const piece = stream.pieces[index]!;
  const buf = await read(piece.from, piece.to - 1);
  if (buf.length !== piece.to - piece.from) throw new Error(`got ${buf.length} of ${piece.to - piece.from} bytes`);
  const byTrack: Stretch["byTrack"] = new Map();
  for (const frame of frames(buf, piece.skip, piece.last)) {
    const list = byTrack.get(frame.track);
    if (list) list.push(frame);
    else byTrack.set(frame.track, [frame]);
  }
  return { bytes: buf.length, byTrack };
}

const unpacked = (track: Track, list: Frame[]) => list.map((f) => track.unpack!(f.data));

export function videoPiece(stream: WebStream, stretch: Stretch, index: number): Buffer {
  const { track } = stream.video;
  const list = stretch.byTrack.get(track.number) ?? [];
  const first = list.findIndex((f) => f.key);
  const playable = first > 0 ? list.slice(first) : list;
  const data = unpacked(track, playable);
  // MKV says when each frame is shown, in the order they're decoded. They're decoded one after
  // another at those same times, sorted; a piece's times all come before the next one's.
  const order = playable.map((f) => f.time).sort((a, b) => a - b);
  const usual = track.frameDuration ? Math.round(track.frameDuration / stream.file.scale) : 0;
  const samples = playable.map((f, i): Sample => {
    const next = order[i + 1] ?? order[i]! + (usual || (i > 0 ? order[i]! - order[i - 1]! : 40));
    return { data: data[i]!, duration: next - order[i]!, offset: f.time - order[i]!, key: f.key };
  });
  return mediaSegment(index + 1, order[0] ?? 0, samples);
}

/** `before` is the piece before, when it's at hand: a decoder needs the frame before the first one
 * to get that one right. */
export async function audioPiece(stream: WebStream, offered: Offered, stretch: Stretch, before: Stretch | null, index: number): Promise<Buffer> {
  const { track, mp4, convert } = offered;
  const list = stretch.byTrack.get(track.number) ?? [];
  const at = (f: Frame) => Math.round((f.time / stream.ticks) * mp4.timescale);
  if (convert) {
    const previous = before?.byTrack.get(track.number)?.at(-1);
    const made = list.length > 0 ? await toFlac(track, convert, unpacked(track, list), previous ? track.unpack!(previous.data) : null) : [];
    return mediaSegment(index + 1, list[0] ? at(list[0]) : 0, made.map((data) => ({ data, duration: samplesIn(mp4.codec, data), offset: 0, key: true })));
  }
  const data = unpacked(track, list);
  const samples = data.map((d): Sample => ({ data: d, duration: samplesIn(mp4.codec, d), offset: 0, key: true }));
  // The file's times are rounded to the millisecond; the frames follow on from each other exactly,
  // unless there's a real gap.
  let clock = list[0] ? at(list[0]) : 0;
  const slack = (mp4.timescale * 20) / 1000;
  for (let i = 0; i + 1 < samples.length; i++) {
    clock += samples[i]!.duration;
    const next = list[i + 1]!;
    const gap = at(next) - clock;
    if (next.laced === 0 && gap > slack) {
      samples[i]!.duration += gap;
      clock += gap;
    }
  }
  return mediaSegment(index + 1, list[0] ? at(list[0]) : 0, samples);
}

/** Samples a frame of it decodes to, so the extra one in front can be taken off again. 0: not known. */
function decodedSamples(format: string, frame: Buffer): number {
  if (format === "ac3") return 1536;
  if (format === "mp3") return 1152;
  if (format !== "eac3") return 0;
  const byte = frame[4] ?? 0;
  return byte >> 6 === 3 ? 1536 : [256, 512, 768, 1536][(byte >> 4) & 3]!;
}

const MAX_CONVERSIONS = 3;
let converting = 0;
const waiting: (() => void)[] = [];

/** Frames of `format` as FLAC frames. */
async function toFlac(track: Track, format: string, list: Buffer[], previous: Buffer | null): Promise<Buffer[]> {
  const extra = previous ? decodedSamples(format, previous) : 0;
  while (converting >= MAX_CONVERSIONS) await new Promise<void>((done) => waiting.push(done));
  converting++;
  try {
    const out = await new Promise<Buffer>((resolve, reject) => {
      const child = spawn("ffmpeg", [
        "-v", "error", "-threads", "1",
        // As it was mixed, without Dolby's night-time compression: what the apps' player does too.
        ...(format === "eac3" || format === "ac3" ? ["-drc_scale", "0"] : []),
        "-f", format, "-i", "pipe:0",
        ...(extra ? ["-af", `atrim=start_sample=${extra}`] : []),
        "-c:a", "flac", "-sample_fmt", "s16", "-ac", String(track.channels), "-ar", String(Math.round(track.rate)), "-frame_size", String(FLAC_BLOCK),
        "-f", "matroska", "pipe:1",
      ], { stdio: ["pipe", "pipe", "pipe"], timeout: 60_000 });
      const chunks: Buffer[] = [];
      let said = "";
      child.stdout.on("data", (d: Buffer) => chunks.push(d));
      child.stderr.on("data", (d: Buffer) => (said = (said + d).slice(-500)));
      child.stdin.on("error", () => {});
      child.on("error", reject);
      child.on("close", (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`ffmpeg: ${said.trim() || `exit ${code}`}`))));
      child.stdin.end(Buffer.concat(extra ? [previous!, ...list] : list));
    });
    return flacFrames(out);
  } finally {
    converting--;
    waiting.shift()?.();
  }
}

/** The frames in the small MKV ffmpeg answers with. */
function flacFrames(mkv: Buffer): Buffer[] {
  const head = element(mkv, 0);
  const segment = head && element(mkv, head.start + head.size);
  let at = segment?.start ?? mkv.length;
  for (let e = element(mkv, at); e && e.id !== ID.cluster; e = element(mkv, at)) at = e.start + e.size;
  return at < mkv.length ? [...frames(mkv.subarray(at), null, null)].map((f) => f.data) : [];
}

// ---- Subtitles --------------------------------------------------------------------------------

function clock(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const part = (n: number, digits = 2) => String(Math.floor(n)).padStart(digits, "0");
  return `${part(ms / 3_600_000)}:${part((ms / 60_000) % 60)}:${part((ms / 1000) % 60)}.${part(ms % 1000, 3)}`;
}

/** A line of subtitles as WebVTT has it: no fonts, colours or places. Empty when nothing's left to read. */
export function subtitleText(codec: string, raw: string): string {
  let text = raw;
  if (/ASS|SSA/.test(codec)) {
    // Eight fields in front of the words. {\p1} draws a shape, in numbers nobody should have to read.
    text = text.split(",").slice(8).join(",");
    if (/\{[^}]*\\p[1-9]/.test(text)) return "";
    text = text.replace(/\{[^}]*\}/g, "").replace(/\\[Nn]/g, "\n").replace(/\\h/g, " ");
    text = text.replace(/</g, "&lt;");
  } else {
    text = text.replace(/\{\\[^}]*\}/g, "").replace(/<(?!\/?[biu]>)[^>]*>/gi, "");
  }
  return text
    .replace(/&(?!(?:amp|lt|gt|nbsp|lrm|rlm|#\d+);)/g, "&amp;")
    .replace(/-->/g, "→")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

export function subtitlePiece(stream: WebStream, track: Track, stretch: Stretch): string {
  const seen = new Set<string>();
  for (const f of stretch.byTrack.get(track.number) ?? []) {
    const text = subtitleText(track.codec, track.unpack!(f.data).toString("utf8").replace(/\0+$/, ""));
    const start = f.time / stream.ticks;
    // Typeset signs are the same words many times over, a layer each.
    if (text) seen.add(`${clock(start)} --> ${clock(start + (f.duration ?? 2 * stream.ticks) / stream.ticks)}\n${text}\n`);
  }
  return ["WEBVTT\n", ...seen].join("\n");
}

// ---- Playlists --------------------------------------------------------------------------------

export type Named = { n: number; label: string; language: string | null };

const quoted = (s: string) => `"${s.replace(/["\r\n]/g, "'")}"`;

/** The list of what there is to play. `query` goes on every address (the token); `audio` is the
 * track to start with. With `soundOnly` the picture is left out, for a page that decodes that
 * itself (the web app's lib/hevc). */
export function masterPlaylist(
  stream: WebStream, query: string, names: { audio: Named[]; subtitles: Named[] }, audio: number | null, soundOnly = false,
): string {
  const seconds = stream.pieces.reduce((sum, p) => sum + p.seconds, 0);
  const first = stream.audio.find((a) => a.track.n === audio) ?? stream.audio.find((a) => a.track.isDefault) ?? stream.audio[0];
  const lines = ["#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-INDEPENDENT-SEGMENTS"];
  const media = (type: string, track: Track, list: Named[], on: boolean, path: string) => {
    const name = list.find((t) => t.n === track.n);
    const language = name?.language ?? track.language;
    // Two tracks of one name are one track to a player.
    const label = name?.label || track.name || language || `Track ${track.n}`;
    const unique = list.filter((t) => t.label === label).length > 1 ? `${label} (${track.n})` : label;
    lines.push(
      `#EXT-X-MEDIA:TYPE=${type},GROUP-ID=${quoted(type.toLowerCase())},NAME=${quoted(unique)}${language && language !== "und" ? `,LANGUAGE=${quoted(language)}` : ""}` +
        `,DEFAULT=${on ? "YES" : "NO"},AUTOSELECT=${on ? "YES" : "NO"},URI=${quoted(`${path}/${track.n}/index.m3u8?${query}`)}`,
    );
  };
  for (const a of stream.audio) media("AUDIO", a.track, names.audio, a === first, "audio");
  for (const t of stream.subtitles) media("SUBTITLES", t, names.subtitles, false, "subtitles");
  const alone = soundOnly && first;
  const codecs = [...(alone ? [] : [stream.video.mp4.codec]), ...new Set([first, ...stream.audio].flatMap((a) => (a ? [a.mp4.codec] : [])))];
  lines.push(
    `#EXT-X-STREAM-INF:BANDWIDTH=${Math.round((stream.file.size * 8) / Math.max(1, seconds))},CODECS=${quoted(codecs.join(","))}` +
      `${alone ? "" : `,RESOLUTION=${stream.video.mp4.width}x${stream.video.mp4.height}`}${first ? ',AUDIO="audio"' : ""}${stream.subtitles.length > 0 ? ',SUBTITLES="subtitles"' : ""}`,
    // Told apart from the track itself: a player that finds them the same never finishes a switch to
    // another track (hls.js).
    alone ? `audio/${first.track.n}/index.m3u8?${query}&main=1` : `video/0/index.m3u8?${query}`,
  );
  return `${lines.join("\n")}\n`;
}

export function mediaPlaylist(stream: WebStream, query: string, extension: "m4s" | "vtt"): string {
  return [
    "#EXTM3U",
    "#EXT-X-VERSION:7",
    `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(...stream.pieces.map((p) => p.seconds)))}`,
    "#EXT-X-PLAYLIST-TYPE:VOD",
    ...(extension === "m4s" ? [`#EXT-X-MAP:URI=${quoted(`init.mp4?${query}`)}`] : []),
    ...stream.pieces.flatMap((p, i) => [`#EXTINF:${p.seconds.toFixed(3)},`, `${i}.${extension}?${query}`]),
    "#EXT-X-ENDLIST",
    "",
  ].join("\n");
}

export { initSegment };
