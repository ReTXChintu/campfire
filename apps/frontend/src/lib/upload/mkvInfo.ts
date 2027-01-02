/** What's in an MKV, read from the file on this computer before any of it is sent: an upload takes
 * long enough that a copy that stops half-way should be found out first. */

export type FileInfo = {
  /** "1080p, H.264"; null when it isn't an MKV (or can't be read). */
  picture: string | null;
  /** Too heavy for the browser's own decoder written for the page (lib/hevc): the apps play it. */
  appsOnly: boolean;
  audio: string[];
  subtitles: string[];
  seconds: number | null;
  problem: "cut-short" | "no-index" | null;
};

const ID = { ebml: 0x1a45dfa3, segment: 0x18538067, seekHead: 0x114d9b74, info: 0x1549a966, tracks: 0x1654ae6b, cues: 0x1c53bb6b, cluster: 0x1f43b675 };
type Element = { id: number; start: number; size: number | null };

/** The element at `at`; a null size is "until whatever's around it ends". */
function element(data: Uint8Array, at: number): Element | null {
  const number = (from: number, keepMark: boolean) => {
    const first = data[from];
    if (!first) return null;
    const length = Math.clz32(first) - 23;
    if (from + length > data.length) return null;
    let value = keepMark ? first : first & (0xff >> length);
    let ones = (first | (0xff00 >> length)) === (0xff | (0xff00 >> length));
    for (let i = 1; i < length; i++) {
      value = value * 256 + data[from + i];
      ones &&= data[from + i] === 0xff;
    }
    return { value, length, unknown: ones };
  };
  const id = number(at, true);
  const size = id && number(at + id.length, false);
  return id && size ? { id: id.value, start: at + id.length + size.length, size: size.unknown ? null : size.value } : null;
}

function* children(data: Uint8Array): Generator<{ id: number; body: Uint8Array }> {
  for (let at = 0; at < data.length; ) {
    const e = element(data, at);
    if (!e || e.size === null) return;
    yield { id: e.id, body: data.subarray(e.start, e.start + e.size) };
    at = e.start + e.size;
  }
}
const whole = (b: Uint8Array) => b.reduce((n, v) => n * 256 + v, 0);
const words = (b: Uint8Array) => new TextDecoder().decode(b).replace(/\0+$/, "");

const CODECS: [RegExp, string][] = [[/AVC/, "H.264"], [/HEVC/, "H.265"], [/AV1/, "AV1"], [/VP9/, "VP9"]];
const names = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });
function languageName(code: string): string {
  try {
    return (code && code !== "und" && names.of(code)) || "Unknown";
  } catch {
    return "Unknown";
  }
}

export async function readInfo(file: File): Promise<FileInfo | null> {
  const read = async (from: number, length: number) => new Uint8Array(await file.slice(from, from + length).arrayBuffer());
  const at = async (from: number): Promise<Element | null> => {
    const e = element(await read(from, 16), 0);
    return e && { ...e, start: from + e.start };
  };
  const head = await at(0);
  if (head?.id !== ID.ebml || head.size === null) return null;
  const segment = await at(head.start + head.size);
  if (segment?.id !== ID.segment) return null;

  const info: FileInfo = { picture: null, appsOnly: false, audio: [], subtitles: [], seconds: null, problem: null };
  let indexed = false;
  const indexAt: number[] = [];
  let next = segment.start;
  for (let i = 0; i < 60 && next < file.size; i++) {
    const e = await at(next);
    if (!e || e.id === ID.cluster || e.size === null) break;
    next = e.start + e.size;
    if (e.id === ID.cues) indexed = true;
    if (e.size > 16 * 1024 * 1024 || ![ID.seekHead, ID.info, ID.tracks].includes(e.id)) continue;
    const body = await read(e.start, e.size);
    if (e.id === ID.seekHead) {
      for (const seek of children(body)) {
        const parts = [...children(seek.body)];
        const id = parts.find((p) => p.id === 0x53ab);
        const where = parts.find((p) => p.id === 0x53ac);
        // The index, or a second list that says where it is.
        if (id && where && [ID.cues, ID.seekHead].includes(whole(id.body))) indexAt.push(segment.start + whole(where.body));
      }
    } else if (e.id === ID.info) {
      let scale = 1e6;
      let duration = 0;
      for (const { id, body: b } of children(body)) {
        if (id === 0x2ad7b1) scale = whole(b);
        if (id === 0x4489 && (b.length === 4 || b.length === 8)) {
          const view = new DataView(b.buffer, b.byteOffset, b.length);
          duration = b.length === 4 ? view.getFloat32(0) : view.getFloat64(0);
        }
      }
      if (duration > 0) info.seconds = (duration * scale) / 1e9;
    } else {
      for (const track of children(body)) if (track.id === 0xae) readTrack(track.body, info);
    }
  }
  for (const where of indexAt) if (!indexed && where < file.size) indexed = [ID.cues, ID.seekHead].includes((await at(where))?.id ?? 0);
  if (segment.size !== null && segment.start + segment.size > file.size) info.problem = "cut-short";
  else if (!indexed) info.problem = indexAt.some((where) => where >= file.size) ? "cut-short" : "no-index";
  return info;
}

function readTrack(body: Uint8Array, info: FileInfo) {
  let type = 0;
  let codec = "";
  let language = "eng"; // what an MKV means by leaving it out
  let tag = "";
  let width = 0;
  let height = 0;
  for (const { id, body: b } of children(body)) {
    if (id === 0x83) type = whole(b);
    else if (id === 0x86) codec = words(b);
    else if (id === 0x22b59c) language = words(b);
    else if (id === 0x22b59d) tag = words(b);
    else if (id === 0xe0) {
      for (const v of children(b)) {
        if (v.id === 0xb0) width = whole(v.body);
        if (v.id === 0xba) height = whole(v.body);
      }
    }
  }
  if (type === 1 && !info.picture) {
    // By width: a wide film is 1920×800 and still 1080p.
    const size = width > 2600 || height > 1500 ? "4K" : width > 1400 || height > 800 ? "1080p" : width > 1000 || height > 600 ? "720p" : `${height}p`;
    const name = CODECS.find(([re]) => re.test(codec))?.[1] ?? "other";
    info.picture = `${size}, ${name}`;
    info.appsOnly = size === "4K" && name === "H.265";
  } else if (type === 2) info.audio.push(languageName(tag || language));
  else if (type === 17) info.subtitles.push(languageName(tag || language));
}
