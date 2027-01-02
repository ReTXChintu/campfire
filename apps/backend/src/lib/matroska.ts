import { inflateSync } from "node:zlib";

/**
 * Just enough of Matroska (MKV, WebM) to play one in a browser without converting it: what tracks a
 * file has, where its index says each keyframe is, and the frames inside a stretch of it.
 * lib/driveEdges.ts reads a file's layout with it, lib/webStream.ts plays from it.
 */

export type Element = { id: number; start: number; size: number };

/** One element's id, where its content starts in `buf` and how long it is (Infinity when unstated). */
export function element(buf: Buffer, at: number): Element | null {
  if (at >= buf.length) return null;
  const idLength = Math.clz32(buf[at]!) - 23;
  if (idLength > 4 || at + idLength >= buf.length) return null;
  const id = buf.readUIntBE(at, idLength);
  const sizeAt = at + idLength;
  const sizeLength = Math.clz32(buf[sizeAt]!) - 23;
  if (sizeLength > 8 || sizeAt + sizeLength > buf.length) return null;
  let size = buf[sizeAt]! & (0xff >> sizeLength);
  let unknown = size === 0xff >> sizeLength;
  for (let i = 1; i < sizeLength; i++) {
    size = size * 256 + buf[sizeAt + i]!;
    if (buf[sizeAt + i] !== 0xff) unknown = false;
  }
  return { id, start: sizeAt + sizeLength, size: unknown ? Infinity : size };
}

export const ID = {
  ebml: 0x1a45dfa3, segment: 0x18538067, seekHead: 0x114d9b74, seek: 0x4dbb, seekId: 0x53ab, seekPosition: 0x53ac,
  info: 0x1549a966, timestampScale: 0x2ad7b1, duration: 0x4489,
  tracks: 0x1654ae6b, track: 0xae, number: 0xd7, type: 0x83, codec: 0x86, codecPrivate: 0x63a2, language: 0x22b59c, languageTag: 0x22b59d,
  name: 0x536e, isDefault: 0x88, forced: 0x55aa, defaultDuration: 0x23e383, codecDelay: 0x56aa,
  video: 0xe0, width: 0xb0, height: 0xba, shownWidth: 0x54b0, shownHeight: 0x54ba, shownUnit: 0x54b2,
  colour: 0x55b0, matrix: 0x55b1, range: 0x55b9, transfer: 0x55ba, primaries: 0x55bb,
  audio: 0xe1, rate: 0xb5, channels: 0x9f,
  encodings: 0x6d80, encoding: 0x6240, compression: 0x5034, algorithm: 0x4254, settings: 0x4255, encryption: 0x5035,
  cues: 0x1c53bb6b, cuePoint: 0xbb, cueTime: 0xb3, cuePositions: 0xb7, cueTrack: 0xf7, cueCluster: 0xf1, cueRelative: 0xf0,
  cluster: 0x1f43b675, clusterTime: 0xe7, simpleBlock: 0xa3, blockGroup: 0xa0, block: 0xa1, blockDuration: 0x9b, reference: 0xfb,
} as const;

/** The elements directly inside `buf[from, to)`; stops at the first that doesn't fit. */
export function* children(buf: Buffer, from: number, to: number): Generator<Element> {
  for (let at = from; at < to; ) {
    const e = element(buf, at);
    if (!e || e.size === Infinity || e.start + e.size > to) return;
    yield e;
    at = e.start + e.size;
  }
}

export function unsigned(buf: Buffer, e: Element): number {
  let value = 0;
  for (let i = 0; i < e.size && e.start + i < buf.length; i++) value = value * 256 + buf[e.start + i]!;
  return value;
}
const float = (buf: Buffer, e: Element) => (e.size === 4 ? buf.readFloatBE(e.start) : e.size === 8 ? buf.readDoubleBE(e.start) : 0);
const text = (buf: Buffer, e: Element) => buf.toString("utf8", e.start, e.start + e.size).replace(/\0+$/, "");
const bytes = (buf: Buffer, e: Element) => buf.subarray(e.start, e.start + e.size);
const signed = (buf: Buffer, e: Element) => (e.size > 0 && e.size <= 6 ? buf.readIntBE(e.start, e.size) : 0);

export type Track = {
  number: number;
  kind: "video" | "audio" | "subtitles" | "other";
  /** Position among the file's tracks of its kind, from 1: mpv's numbering (lib/mediaTracks.ts). */
  n: number;
  codec: string;
  codecPrivate: Buffer | null;
  language: string | null;
  name: string | null;
  isDefault: boolean;
  /** Nanoseconds. */
  frameDuration: number | null;
  codecDelay: number;
  width: number;
  height: number;
  /** The shape it's shown in, when that isn't its own (anamorphic). */
  shownWidth: number;
  shownHeight: number;
  colour: { primaries: number; transfer: number; matrix: number; full: boolean } | null;
  rate: number;
  channels: number;
  /** How each frame is packed: bytes to put back in front, or zlib. Null for anything else. */
  unpack: ((frame: Buffer) => Buffer) | null;
};

function readTrack(buf: Buffer, entry: Element): Omit<Track, "n"> {
  const t: Omit<Track, "n"> = {
    number: 0, kind: "other", codec: "", codecPrivate: null, language: null, name: null, isDefault: true, frameDuration: null, codecDelay: 0,
    width: 0, height: 0, shownWidth: 0, shownHeight: 0, colour: null, rate: 8000, channels: 1, unpack: (f) => f,
  };
  const inside = (e: Element) => children(buf, e.start, e.start + e.size);
  for (const e of inside(entry)) {
    if (e.id === ID.number) t.number = unsigned(buf, e);
    else if (e.id === ID.type) t.kind = ({ 1: "video", 2: "audio", 17: "subtitles" } as const)[unsigned(buf, e) as 1 | 2 | 17] ?? "other";
    else if (e.id === ID.codec) t.codec = text(buf, e);
    else if (e.id === ID.codecPrivate) t.codecPrivate = Buffer.from(bytes(buf, e));
    else if (e.id === ID.language) t.language ??= text(buf, e);
    else if (e.id === ID.languageTag) t.language = text(buf, e);
    else if (e.id === ID.name) t.name = text(buf, e);
    else if (e.id === ID.isDefault) t.isDefault = unsigned(buf, e) === 1;
    else if (e.id === ID.defaultDuration) t.frameDuration = unsigned(buf, e);
    else if (e.id === ID.codecDelay) t.codecDelay = unsigned(buf, e);
    else if (e.id === ID.video) {
      let unit = 0;
      for (const v of inside(e)) {
        if (v.id === ID.width) t.width = unsigned(buf, v);
        else if (v.id === ID.height) t.height = unsigned(buf, v);
        else if (v.id === ID.shownWidth) t.shownWidth = unsigned(buf, v);
        else if (v.id === ID.shownHeight) t.shownHeight = unsigned(buf, v);
        else if (v.id === ID.shownUnit) unit = unsigned(buf, v);
        else if (v.id === ID.colour) {
          const c = { primaries: 2, transfer: 2, matrix: 2, full: false };
          for (const k of inside(v)) {
            if (k.id === ID.primaries) c.primaries = unsigned(buf, k);
            else if (k.id === ID.transfer) c.transfer = unsigned(buf, k);
            else if (k.id === ID.matrix) c.matrix = unsigned(buf, k);
            else if (k.id === ID.range) c.full = unsigned(buf, k) === 2;
          }
          t.colour = c;
        }
      }
      // Unit 4 is "unknown", where the two numbers mean nothing.
      if (unit === 4 || !t.shownWidth || !t.shownHeight) [t.shownWidth, t.shownHeight] = [t.width, t.height];
    } else if (e.id === ID.audio) {
      for (const a of inside(e)) {
        if (a.id === ID.rate) t.rate = float(buf, a);
        else if (a.id === ID.channels) t.channels = unsigned(buf, a);
      }
    } else if (e.id === ID.encodings) {
      for (const encoding of inside(e)) {
        for (const c of inside(encoding)) {
          if (c.id === ID.encryption) t.unpack = null;
          if (c.id !== ID.compression) continue;
          let algorithm = 0;
          let settings = Buffer.alloc(0);
          for (const k of inside(c)) {
            if (k.id === ID.algorithm) algorithm = unsigned(buf, k);
            else if (k.id === ID.settings) settings = Buffer.from(bytes(buf, k));
          }
          t.unpack = algorithm === 3 ? (f) => Buffer.concat([settings, f]) : algorithm === 0 ? (f) => inflateSync(f) : null;
        }
      }
    }
  }
  return t;
}

/** A place a player can start from: a keyframe's time, its cluster, and where in it the frame is. */
export type Cue = { time: number; cluster: number; relative: number | null };

export type Matroska = {
  size: number;
  /** Nanoseconds to a tick: every time here is in ticks. */
  scale: number;
  duration: number;
  tracks: Track[];
  /** The video track's, in order. */
  cues: Cue[];
  firstCluster: number;
};

export type ReadBytes = (start: number, end: number) => Promise<Buffer>;

/** What a SeekHead points at, as places in the file. */
export function seekEntries(buf: Buffer, head: Element, segmentStart: number): { id: number; at: number }[] {
  const entries: { id: number; at: number }[] = [];
  for (const seek of children(buf, head.start, Math.min(buf.length, head.start + head.size))) {
    if (seek.id !== ID.seek) continue;
    let id: number | null = null;
    let position: number | null = null;
    for (const field of children(buf, seek.start, seek.start + seek.size)) {
      if (field.id === ID.seekId) id = unsigned(buf, field);
      if (field.id === ID.seekPosition) position = unsigned(buf, field);
    }
    if (id != null && position != null) entries.push({ id, at: segmentStart + position });
  }
  return entries;
}

/** The one that plays: cover art can be stored as a video track of its own. */
export const videoTrack = (tracks: Track[]) => tracks.find((t) => t.kind === "video" && !/MJPEG|PNG/.test(t.codec));

const PROBE = 256 * 1024;
const MAX_ELEMENT = 32 * 1024 * 1024;

/** Reads a file's tracks and index, a handful of small reads. Null when it isn't Matroska or has no index. */
export async function openMatroska(read: ReadBytes, size: number): Promise<Matroska | null> {
  const probe = await read(0, Math.min(size, PROBE) - 1);
  const ebml = element(probe, 0);
  const segment = ebml?.id === ID.ebml ? element(probe, ebml.start + ebml.size) : null;
  if (!segment || segment.id !== ID.segment) return null;

  /** The element at a place in the file, whole, with its own head. */
  const whole = async (at: number): Promise<{ buf: Buffer; e: Element } | null> => {
    const head = at + 12 <= probe.length ? probe.subarray(at, at + 12) : await read(at, Math.min(size, at + 12) - 1);
    const e = element(head, 0);
    if (!e || e.size > MAX_ELEMENT) return null;
    const end = at + e.start + e.size;
    const buf = end <= probe.length ? probe.subarray(at, end) : await read(at, end - 1);
    return buf.length === e.start + e.size ? { buf, e } : null;
  };

  const places = new Map<number, number>();
  let at = segment.start;
  for (let steps = 0; steps < 40 && at < size; steps++) {
    const buf = at + 4096 <= probe.length ? probe.subarray(at) : await read(at, Math.min(size, at + 4096) - 1);
    const e = element(buf, 0);
    if (!e || e.id === ID.cluster) break;
    if (!places.has(e.id)) places.set(e.id, at);
    if (e.id === ID.seekHead) for (const s of seekEntries(buf, e, segment.start)) if (!places.has(s.id) || s.id === ID.cues) places.set(s.id, s.at);
    if (e.size === Infinity) return null;
    at += e.start + e.size;
  }
  const firstCluster = at;
  if (!places.has(ID.cues)) {
    // Some files' first SeekHead only points at a second one further on.
    const second = places.get(ID.seekHead);
    const found = second != null && second > firstCluster ? await whole(second) : null;
    if (found?.e.id === ID.seekHead) for (const s of seekEntries(found.buf, found.e, segment.start)) places.set(s.id, s.at);
  }
  const part = async (id: number) => {
    const place = places.get(id);
    const found = place != null && place < size ? await whole(place) : null;
    return found?.e.id === id ? found : null;
  };
  const [info, tracks, cues] = [await part(ID.info), await part(ID.tracks), await part(ID.cues)];
  if (!info || !tracks || !cues) return null;

  let scale = 1_000_000;
  let duration = 0;
  for (const e of children(info.buf, info.e.start, info.buf.length)) {
    if (e.id === ID.timestampScale) scale = unsigned(info.buf, e) || scale;
    else if (e.id === ID.duration) duration = float(info.buf, e);
  }
  const counts: Record<string, number> = {};
  const list: Track[] = [];
  for (const e of children(tracks.buf, tracks.e.start, tracks.buf.length)) {
    if (e.id !== ID.track) continue;
    const t = readTrack(tracks.buf, e);
    counts[t.kind] = (counts[t.kind] ?? 0) + 1;
    list.push({ ...t, n: counts[t.kind]! });
  }

  const video = videoTrack(list);
  const points: Cue[] = [];
  for (const e of children(cues.buf, cues.e.start, cues.buf.length)) {
    if (e.id !== ID.cuePoint) continue;
    let time = 0;
    for (const c of children(cues.buf, e.start, e.start + e.size)) {
      if (c.id === ID.cueTime) time = unsigned(cues.buf, c);
      if (c.id !== ID.cuePositions) continue;
      let track = 0;
      let cluster: number | null = null;
      let relative: number | null = null;
      for (const p of children(cues.buf, c.start, c.start + c.size)) {
        if (p.id === ID.cueTrack) track = unsigned(cues.buf, p);
        else if (p.id === ID.cueCluster) cluster = segment.start + unsigned(cues.buf, p);
        else if (p.id === ID.cueRelative) relative = unsigned(cues.buf, p);
      }
      if (cluster != null && cluster < size && track === video?.number) points.push({ time, cluster, relative });
    }
  }
  points.sort((a, b) => a.time - b.time || a.cluster - b.cluster);
  return { size, scale, duration, tracks: list, cues: points, firstCluster };
}

export type Frame = {
  track: number;
  /** When it's shown, in ticks. */
  time: number;
  key: boolean;
  data: Buffer;
  /** In ticks, when the file says (subtitles do). */
  duration: number | null;
};

/** The frames of one block, which can hold several (short audio ones). */
function framesOf(buf: Buffer, from: number, to: number): { track: number; time: number; flags: number; frames: Buffer[] } | null {
  const length = Math.clz32(buf[from] ?? 0) - 23;
  if (length > 8 || from + length + 3 > to) return null;
  let track = buf[from]! & (0xff >> length);
  for (let i = 1; i < length; i++) track = track * 256 + buf[from + i]!;
  let at = from + length;
  const time = buf.readInt16BE(at);
  const flags = buf[at + 2]!;
  at += 3;
  const lacing = (flags >> 1) & 3;
  if (lacing === 0) return { track, time, flags, frames: [buf.subarray(at, to)] };
  const count = buf[at++]! + 1;
  const sizes: number[] = [];
  if (lacing === 2) {
    for (let i = 0; i < count; i++) sizes.push(Math.floor((to - at) / count));
  } else if (lacing === 1) {
    for (let i = 0; i < count - 1; i++) {
      let size = 0;
      let byte = 255;
      while (byte === 255 && at < to) size += byte = buf[at++]!;
      sizes.push(size);
    }
  } else {
    for (let i = 0; i < count - 1; i++) {
      const n = Math.clz32(buf[at] ?? 0) - 23;
      if (n > 8 || at + n > to) return null;
      let value = buf[at]! & (0xff >> n);
      for (let j = 1; j < n; j++) value = value * 256 + buf[at + j]!;
      // The first is a size; the rest are how much bigger or smaller than the one before.
      sizes.push(i === 0 ? value : sizes[i - 1]! + value - (2 ** (7 * n - 1) - 1));
      at += n;
    }
  }
  if (lacing !== 2) sizes.push(to - at - sizes.reduce((a, b) => a + b, 0));
  const frames: Buffer[] = [];
  for (const size of sizes) {
    if (size < 0 || at + size > to) return null;
    frames.push(buf.subarray(at, at + size));
    at += size;
  }
  return { track, time, flags, frames };
}

/**
 * Every frame in a stretch of the file, in the order they're stored. `buf` starts at a cluster;
 * `skip` leaves out the blocks of that first cluster before a place in its content, and `last` ends
 * at a place in the cluster that starts at `last.cluster` (both as places in `buf`).
 */
export function* frames(buf: Buffer, skip: number | null, last: { cluster: number; relative: number } | null): Generator<Frame & { laced: number }> {
  let first = true;
  for (let at = 0; at < buf.length; ) {
    const cluster = element(buf, at);
    if (!cluster) return;
    const end = cluster.size === Infinity ? buf.length : Math.min(buf.length, cluster.start + cluster.size);
    if (cluster.id !== ID.cluster) {
      if (cluster.size === Infinity) return;
      at = end;
      continue;
    }
    const from = first && skip != null ? cluster.start + skip : 0;
    const to = last && at === last.cluster ? cluster.start + last.relative : end;
    first = false;
    let base = 0;
    let p = cluster.start;
    while (p < to) {
      const e = element(buf, p);
      if (!e || e.size === Infinity || e.id === ID.cluster) break;
      const stop = e.start + e.size;
      if (stop > buf.length) return;
      if (e.id === ID.clusterTime) base = unsigned(buf, e);
      else if (p >= from && (e.id === ID.simpleBlock || e.id === ID.blockGroup)) {
        let block: Element | null = e.id === ID.simpleBlock ? e : null;
        let duration: number | null = null;
        let refers = false;
        if (!block) {
          for (const c of children(buf, e.start, stop)) {
            if (c.id === ID.block) block = c;
            else if (c.id === ID.blockDuration) duration = unsigned(buf, c);
            else if (c.id === ID.reference) refers = signed(buf, c) !== 0;
          }
        }
        const read = block && framesOf(buf, block.start, block.start + block.size);
        if (read) {
          const key = e.id === ID.simpleBlock ? (read.flags & 0x80) !== 0 : !refers;
          for (const [i, data] of read.frames.entries()) yield { track: read.track, time: base + read.time, key, data, duration, laced: i };
        }
      }
      p = stop;
    }
    if (last && at >= last.cluster) return;
    // A cluster of unstated length ends where the next element at its level begins.
    at = cluster.size === Infinity ? p : end;
  }
}
