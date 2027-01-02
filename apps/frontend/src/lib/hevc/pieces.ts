/** Reads the pieces the server makes of a library file (apps/backend/src/lib/fmp4.ts): only what that
 * writes, not MP4 at large. */

export type Sample = { data: Uint8Array<ArrayBuffer>; /** When it's shown, in seconds. */ pts: number; duration: number; key: boolean };

export type PictureInfo = {
  timescale: number;
  /** How many bytes say how long each part of a sample is. */
  lengthSize: number;
  /** The headers every picture needs, with start codes. */
  headers: Uint8Array<ArrayBuffer>;
  /** As it's shown, which for a stretched picture isn't as it's stored. */
  width: number;
  height: number;
  colour: { transfer: number; matrix: number; full: boolean } | null;
};

const START = [0, 0, 0, 1];

type Box = { type: string; from: number; to: number };

function* boxes(view: DataView, from: number, to: number): Generator<Box> {
  for (let at = from; at + 8 <= to; ) {
    const size = view.getUint32(at);
    if (size < 8) return;
    const type = String.fromCharCode(view.getUint8(at + 4), view.getUint8(at + 5), view.getUint8(at + 6), view.getUint8(at + 7));
    yield { type, from: at + 8, to: Math.min(to, at + size) };
    at += size;
  }
}

function find(view: DataView, path: string[], from = 0, to = view.byteLength): Box | null {
  for (const b of boxes(view, from, to)) {
    if (b.type !== path[0]) continue;
    return path.length === 1 ? b : find(view, path.slice(1), b.from, b.to);
  }
  return null;
}

/** Null for anything but HEVC. */
export function readInit(buffer: ArrayBuffer): PictureInfo | null {
  const view = new DataView(buffer);
  const track = find(view, ["moov", "trak"]);
  const clock = track && find(view, ["mdia", "mdhd"], track.from, track.to);
  const shown = track && find(view, ["tkhd"], track.from, track.to);
  const list = track && find(view, ["mdia", "minf", "stbl", "stsd"], track.from, track.to);
  const entry = list && find(view, ["hvc1"], list.from + 8, list.to);
  const config = entry && find(view, ["hvcC"], entry.from + 78, entry.to);
  if (!clock || !shown || !entry || !config) return null;

  const headers: number[] = [];
  const lists = view.getUint8(config.from + 22);
  for (let i = 0, at = config.from + 23; i < lists && at + 3 <= config.to; i++) {
    let units = view.getUint16(at + 1);
    for (at += 3; units > 0 && at + 2 <= config.to; units--) {
      const size = view.getUint16(at);
      headers.push(...START, ...new Uint8Array(buffer, at + 2, Math.min(size, config.to - at - 2)));
      at += 2 + size;
    }
  }
  const colr = find(view, ["colr"], entry.from + 78, entry.to);
  return {
    timescale: view.getUint32(clock.from + 12),
    lengthSize: (view.getUint8(config.from + 21) & 3) + 1,
    headers: new Uint8Array(headers),
    width: view.getUint32(shown.to - 8) / 65536,
    height: view.getUint32(shown.to - 4) / 65536,
    colour: colr && {
      transfer: view.getUint16(colr.from + 6),
      matrix: view.getUint16(colr.from + 8),
      full: (view.getUint8(colr.from + 10) & 128) !== 0,
    },
  };
}

/** A piece's samples, in the order they're decoded. */
export function readPiece(buffer: ArrayBuffer, timescale: number): Sample[] {
  const view = new DataView(buffer);
  const moof = find(view, ["moof"]);
  const start = moof && find(view, ["traf", "tfdt"], moof.from, moof.to);
  const run = moof && find(view, ["traf", "trun"], moof.from, moof.to);
  if (!moof || !start || !run) return [];
  let time = Number(view.getBigUint64(start.from + 4));
  const count = view.getUint32(run.from + 4);
  let data = moof.from - 8 + view.getInt32(run.from + 8);
  const samples: Sample[] = [];
  for (let i = 0, at = run.from + 12; i < count; i++, at += 16) {
    const duration = view.getUint32(at);
    const size = view.getUint32(at + 4);
    samples.push({
      data: new Uint8Array(buffer, data, size),
      pts: (time + view.getInt32(at + 12)) / timescale,
      duration: duration / timescale,
      key: (view.getUint32(at + 8) & 0x10000) === 0,
    });
    time += duration;
    data += size;
  }
  return samples;
}

/** The pieces a playlist lists: where each begins, and its address. */
export function readPlaylist(text: string, base: string): { init: string; pieces: { start: number; url: string }[] } {
  const pieces: { start: number; url: string }[] = [];
  let init = "";
  let at = 0;
  let seconds = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("#EXT-X-MAP:")) init = new URL(/URI="([^"]+)"/.exec(line)?.[1] ?? "", base).href;
    else if (line.startsWith("#EXTINF:")) seconds = parseFloat(line.slice(8)) || 0;
    else if (line && !line.startsWith("#")) {
      pieces.push({ start: at, url: new URL(line, base).href });
      at += seconds;
    }
  }
  return { init, pieces };
}

/** What a sample is, from the first picture in it: one nothing else needs can be left out, and one
 * shown before the keyframe it follows can't be decoded when playing starts at that keyframe. */
export function kindOf(data: Uint8Array, lengthSize: number): { spare: boolean; leading: boolean; layer: number } {
  for (let at = 0; at + lengthSize + 2 <= data.length; ) {
    let size = 0;
    for (let i = 0; i < lengthSize; i++) size = size * 256 + data[at + i];
    const type = (data[at + lengthSize] >> 1) & 63;
    if (type < 32) return { spare: type < 16 && type % 2 === 0, leading: type >= 6 && type <= 9, layer: (data[at + lengthSize + 1] & 7) - 1 };
    at += lengthSize + size;
  }
  return { spare: false, leading: false, layer: 0 };
}

/** The same sample with start codes in place of lengths, as the decoder takes it. */
export function withStartCodes(data: Uint8Array<ArrayBuffer>, lengthSize: number): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = [];
  for (let at = 0; at + lengthSize <= data.length; ) {
    let size = 0;
    for (let i = 0; i < lengthSize; i++) size = size * 256 + data[at + i];
    parts.push(data.subarray(at + lengthSize, at + lengthSize + size));
    at += lengthSize + size;
  }
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length + 4, 0));
  let at = 0;
  for (const p of parts) {
    out.set(START, at);
    out.set(p, at + 4);
    at += p.length + 4;
  }
  return out;
}
