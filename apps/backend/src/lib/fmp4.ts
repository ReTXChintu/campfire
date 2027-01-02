import type { Track } from "./matroska";

/**
 * Writes frames into fragmented MP4, the form a browser takes video in piece by piece. The frames
 * themselves are copied as they are: only the wrapping around them is new. See lib/webStream.ts.
 */

const u8 = (...n: number[]) => Buffer.from(n);
const u16 = (...n: number[]) => {
  const b = Buffer.alloc(n.length * 2);
  n.forEach((v, i) => b.writeUInt16BE(v & 0xffff, i * 2));
  return b;
};
const u32 = (...n: number[]) => {
  const b = Buffer.alloc(n.length * 4);
  n.forEach((v, i) => b.writeUInt32BE(v >>> 0, i * 4));
  return b;
};
const u64 = (n: number) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(Math.max(0, Math.round(n))));
  return b;
};
function box(type: string, ...parts: Buffer[]): Buffer {
  const length = parts.reduce((sum, p) => sum + p.length, 8);
  return Buffer.concat([u32(length), Buffer.from(type, "latin1"), ...parts], length);
}
/** A box with a version and flags. */
const full = (type: string, version: number, flags: number, ...parts: Buffer[]) => box(type, u32(version * 0x1000000 + flags), ...parts);

/** What an MP4 says about a track: its description, the codec's name, and its clock. */
export type Mp4Track = { kind: "video" | "audio"; codec: string; timescale: number; entry: Buffer; width: number; height: number };

// ---- Video ------------------------------------------------------------------------------------

const hex = (n: number, digits = 0) => n.toString(16).toUpperCase().padStart(digits, "0");

/** The HEVC codec's name as browsers want it ("hvc1.2.4.L120.90"), from its configuration. */
function hevcName(c: Buffer): string {
  const space = ["", "A", "B", "C"][c[1]! >> 6]!;
  let reversed = 0;
  for (let i = 0, flags = c.readUInt32BE(2); i < 32; i++) reversed = (reversed * 2 + ((flags >>> i) & 1)) >>> 0;
  let constraints = [...c.subarray(6, 12)];
  while (constraints.length > 0 && constraints.at(-1) === 0) constraints = constraints.slice(0, -1);
  return [`hvc1.${space}${c[1]! & 31}`, hex(reversed), `${c[1]! & 32 ? "H" : "L"}${c[12]}`, ...constraints.map((b) => hex(b))].join(".");
}

/** "hvc1" promises that the picture's headers are all in the configuration. They are, but an MKV
 * doesn't always mark them so: this does, a bit on each list of them. */
function markComplete(config: Buffer): Buffer {
  const c = Buffer.from(config);
  for (let list = 0, at = 23; list < c[22]! && at + 3 <= c.length; list++) {
    const type = c[at]! & 63;
    if (type >= 32 && type <= 34) c[at] = c[at]! | 128;
    let units = c.readUInt16BE(at + 1);
    for (at += 3; units > 0 && at + 2 <= c.length; units--) at += 2 + c.readUInt16BE(at);
  }
  return c;
}

/** Null for a codec no browser takes this way. `ticks` is how many of the file's ticks make a second. */
export function videoTrackFor(t: Track, ticks: number): Mp4Track | null {
  const c = t.codecPrivate;
  if (!c || !t.unpack || !t.width || !t.height) return null;
  let name: string;
  let type: string;
  let config: Buffer;
  if (t.codec === "V_MPEG4/ISO/AVC" && c.length >= 7) {
    [type, name, config] = ["avc1", `avc1.${hex(c[1]!, 2)}${hex(c[2]!, 2)}${hex(c[3]!, 2)}`, box("avcC", c)];
  } else if (t.codec === "V_MPEGH/ISO/HEVC" && c.length >= 23) {
    [type, name, config] = ["hvc1", hevcName(c), box("hvcC", markComplete(c))];
  } else if (t.codec === "V_AV1" && c.length >= 4) {
    const depth = c[2]! & 64 ? (c[2]! & 32 ? 12 : 10) : 8;
    const level = String(c[1]! & 31).padStart(2, "0");
    [type, name, config] = ["av01", `av01.${c[1]! >> 5}.${level}${c[2]! & 128 ? "H" : "M"}.${String(depth).padStart(2, "0")}`, box("av1C", c)];
  } else {
    return null;
  }
  const extra: Buffer[] = [];
  // 2 is "unspecified", which the picture's own headers may well specify.
  if (t.colour && t.colour.primaries !== 2) {
    const { primaries, transfer, matrix, full: fullRange } = t.colour;
    extra.push(box("colr", Buffer.from("nclx"), u16(primaries, transfer, matrix), u8(fullRange ? 128 : 0)));
  }
  const [across, down] = [t.shownWidth * t.height, t.shownHeight * t.width];
  if (across !== down) extra.push(box("pasp", u32(across, down)));
  const entry = box(
    type, Buffer.alloc(6), u16(1), Buffer.alloc(16), u16(t.width, t.height), u32(0x480000, 0x480000, 0), u16(1), Buffer.alloc(32), u16(24, 0xffff),
    config, ...extra,
  );
  return { kind: "video", codec: name, timescale: ticks, entry, width: Math.round((t.width * across) / down), height: t.height };
}

// ---- Audio ------------------------------------------------------------------------------------

const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

const audioEntry = (type: string, channels: number, rate: number, ...config: Buffer[]) =>
  box(type, Buffer.alloc(6), u16(1), Buffer.alloc(8), u16(channels, 16, 0, 0), u32(rate < 65536 ? rate * 65536 : 0), ...config);

const descriptor = (tag: number, body: Buffer) => Buffer.concat([u8(tag, 0x80, 0x80, 0x80, body.length), body]);

/** FLAC's own description of a stream, for audio made here: 16-bit, in blocks of `block` samples. */
export function flacTrack(channels: number, rate: number, block: number): Mp4Track {
  const info = Buffer.alloc(34);
  info.writeUInt16BE(16, 0);
  info.writeUInt16BE(block, 2);
  info.writeUInt32BE(rate * 4096 + (channels - 1) * 512 + 15 * 16, 10);
  return flacEntry(Buffer.concat([u8(0x80, 0, 0, 34), info]), channels, rate);
}
const flacEntry = (blocks: Buffer, channels: number, rate: number): Mp4Track => ({
  kind: "audio", codec: "fLaC", timescale: rate, entry: audioEntry("fLaC", channels, rate, full("dfLa", 0, 0, blocks)), width: 0, height: 0,
});

/** Null when it can't go to a browser as it is, and has to be made into FLAC first. */
export function audioTrackFor(t: Track): Mp4Track | null {
  const c = t.codecPrivate;
  if (!t.unpack) return null;
  if (t.codec.startsWith("A_AAC") && c && c.length >= 2) {
    const index = ((c[0]! & 7) << 1) | (c[1]! >> 7);
    const rate = AAC_RATES[index] ?? Math.round(t.rate);
    // 0x40: AAC; 0x15: an audio stream. The config is the codec's own, as the file has it.
    const decoder = Buffer.concat([u8(0x40, 0x15, 0, 0, 0), u32(0, 0), descriptor(5, c)]);
    const esds = full("esds", 0, 0, descriptor(3, Buffer.concat([u16(1), u8(0), descriptor(4, decoder), descriptor(6, u8(2))])));
    return { kind: "audio", codec: `mp4a.40.${c[0]! >> 3}`, timescale: rate, entry: audioEntry("mp4a", t.channels, rate, esds), width: 0, height: 0 };
  }
  if (t.codec === "A_OPUS" && c && c.length >= 19) {
    // The same header, which Ogg (and so MKV) writes little-endian and MP4 big-endian.
    const dops = Buffer.concat([u8(0, c[9]!), u16(c.readUInt16LE(10)), u32(c.readUInt32LE(12)), u16(c.readInt16LE(16)), c.subarray(18)]);
    return { kind: "audio", codec: "opus", timescale: 48000, entry: audioEntry("Opus", c[9]!, 48000, box("dOps", dops)), width: 0, height: 0 };
  }
  if (t.codec === "A_FLAC" && c && c.length >= 42) return flacEntry(c.subarray(4), t.channels, Math.round(t.rate));
  return null;
}

/** How many samples a frame plays for, at the track's clock. */
export function samplesIn(codec: string, frame: Buffer): number {
  if (codec === "opus") {
    const config = (frame[0] ?? 0) >> 3;
    const length = config < 12 ? [480, 960, 1920, 2880][config & 3]! : config < 16 ? [480, 960][config & 1]! : [120, 240, 480, 960][config & 3]!;
    const code = (frame[0] ?? 0) & 3;
    return length * (code === 0 ? 1 : code < 3 ? 2 : (frame[1] ?? 1) & 63);
  }
  if (codec === "fLaC") {
    const code = (frame[2] ?? 0) >> 4;
    if (code === 1) return 192;
    if (code >= 2 && code <= 5) return 576 << (code - 2);
    if (code >= 8) return 256 << (code - 8);
    // Written out after the frame's number, which is as long as its first byte says (as in UTF-8).
    const at = 4 + Math.max(1, Math.clz32(~((frame[4] ?? 0) << 24)));
    return code === 6 ? (frame[at] ?? 0) + 1 : frame.length > at + 1 ? frame.readUInt16BE(at) + 1 : 4096;
  }
  return 1024;
}

// ---- The file ---------------------------------------------------------------------------------

const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

/** What a player reads once, before any of the pieces. */
export function initSegment(t: Mp4Track): Buffer {
  const video = t.kind === "video";
  const none = (type: string) => full(type, 0, 0, u32(0));
  const table = box("stbl", full("stsd", 0, 0, u32(1), t.entry), none("stts"), none("stsc"), full("stsz", 0, 0, u32(0, 0)), none("stco"));
  const media = box(
    "mdia",
    full("mdhd", 0, 0, u32(0, 0, t.timescale, 0), u16(0x55c4, 0)),
    full("hdlr", 0, 0, u32(0), Buffer.from(video ? "vide" : "soun"), Buffer.alloc(12), Buffer.from("Campfire\0")),
    box("minf", video ? full("vmhd", 0, 1, Buffer.alloc(8)) : full("smhd", 0, 0, u32(0)), box("dinf", full("dref", 0, 0, u32(1), full("url ", 0, 1))), table),
  );
  const track = full("tkhd", 0, 3, u32(0, 0, 1, 0, 0, 0, 0), u16(0, 0, video ? 0 : 0x100, 0), MATRIX, u32(t.width * 65536, t.height * 65536));
  return Buffer.concat([
    box("ftyp", Buffer.from("iso6"), u32(1), Buffer.from("iso6cmfcmp41")),
    box(
      "moov",
      full("mvhd", 0, 0, u32(0, 0, 1000, 0, 0x10000), u16(0x100, 0), Buffer.alloc(8), MATRIX, Buffer.alloc(24), u32(2)),
      box("trak", track, media),
      box("mvex", full("trex", 0, 0, u32(1, 1, 0, 0, 0))),
    ),
  ]);
}

export type Sample = { data: Buffer; duration: number; /** Shown this much after it's decoded. */ offset: number; key: boolean };

/** One piece: `samples` in decoding order, the first decoded at `start`. */
export function mediaSegment(sequence: number, start: number, samples: Sample[]): Buffer {
  const table = Buffer.alloc(samples.length * 16);
  let size = 0;
  samples.forEach((s, i) => {
    table.writeUInt32BE(Math.max(0, s.duration), i * 16);
    table.writeUInt32BE(s.data.length, i * 16 + 4);
    table.writeUInt32BE(s.key ? 0x02000000 : 0x01010000, i * 16 + 8);
    table.writeInt32BE(s.offset, i * 16 + 12);
    size += s.data.length;
  });
  const moof = (dataAt: number) =>
    box(
      "moof",
      full("mfhd", 0, 0, u32(sequence)),
      box(
        "traf",
        full("tfhd", 0, 0x020000, u32(1)),
        full("tfdt", 1, 0, u64(start)),
        full("trun", 1, 0xf01, u32(samples.length, dataAt), table),
      ),
    );
  const head = moof(moof(0).length + 8);
  return Buffer.concat([head, u32(size + 8), Buffer.from("mdat"), ...samples.map((s) => s.data)], head.length + 8 + size);
}
