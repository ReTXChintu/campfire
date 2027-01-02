import { open, mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import type { Response } from "express";
import { env } from "../config/env";
import { getDb } from "./mongodb";
import { readDriveHeader, streamFile } from "./drive";
import type { CatalogVideo } from "./catalogVideos";

/**
 * The start and the index of every library file, kept on this server's disk, so opening a video or
 * jumping to a place in it doesn't wait on Drive for them.
 *
 * A player that opens a file an hour in reads its start, then the index at its end (where each
 * minute is), goes back to the start, and only then asks for the hour mark. Each of those is a
 * request to Drive of about a second. Kept here, only the last one is. Around 5 MB a file, a cache:
 * delete DRIVE_EDGES_DIR and it's made again.
 *
 * The same pass finds files that can't be jumped in: cut short while being copied, or with no
 * index, which leaves a player reading everything before the place asked for. Admin lists those.
 */

const MB = 1024 * 1024;
/** Kept past the end of the header, so playing starts from disk while Drive answers. */
const HEAD_BYTES = 4 * MB;
/** A header or index bigger than this (a file full of fonts) isn't worth keeping. */
const MAX_PART = 32 * MB;
const PROBE_BYTES = 256 * 1024;

export type FileProblem = "cut-short" | "no-index";

export type FileLayout = {
  readAt: Date;
  /** The Drive size the scan had when this was read: a replaced file is read again. */
  readSize: number | null;
  /** The file's real length, from Drive's own answer. */
  size: number;
  /** Bytes kept from the start, and where the kept end begins (null: nothing kept). */
  headBytes: number;
  tailStart: number | null;
  problem: FileProblem | null;
  error: string | null;
};

/** Reads bytes `start`..`end` (inclusive); fewer when the file ends first. */
export type ReadBytes = (start: number, end: number) => Promise<Buffer>;
export type Parts = { headBytes: number; tailStart: number | null; problem: FileProblem | null };

// ---- Reading a file's layout ------------------------------------------------------------------

type Element = { id: number; start: number; size: number };

/** One EBML element's id, where its content starts and how long it is (Infinity when unstated). */
function element(buf: Buffer, at: number): Element | null {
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

const EBML = 0x1a45dfa3, SEGMENT = 0x18538067, SEEK_HEAD = 0x114d9b74, SEEK = 0x4dbb, SEEK_ID = 0x53ab, SEEK_POSITION = 0x53ac;
const CUES = 0x1c53bb6b, CLUSTER = 0x1f43b675;

function unsigned(buf: Buffer, e: Element): number {
  let value = 0;
  for (let i = 0; i < e.size && e.start + i < buf.length; i++) value = value * 256 + buf[e.start + i]!;
  return value;
}

/** What a SeekHead points at, as places in the file. */
function seekEntries(buf: Buffer, head: Element, segmentStart: number): { id: number; at: number }[] {
  const entries: { id: number; at: number }[] = [];
  const end = Math.min(buf.length, head.start + head.size);
  for (let at = head.start; at < end; ) {
    const seek = element(buf, at);
    if (!seek || seek.size === Infinity) break;
    if (seek.id === SEEK) {
      let id: number | null = null;
      let position: number | null = null;
      for (let p = seek.start; p < seek.start + seek.size; ) {
        const field = element(buf, p);
        if (!field || field.size === Infinity) break;
        if (field.id === SEEK_ID) id = unsigned(buf, field);
        if (field.id === SEEK_POSITION) position = unsigned(buf, field);
        p = field.start + field.size;
      }
      if (id != null && position != null) entries.push({ id, at: segmentStart + position });
    }
    at = seek.start + seek.size;
  }
  return entries;
}

async function matroska(read: ReadBytes, size: number, probe: Buffer): Promise<Parts> {
  const header = element(probe, 0);
  const segment = header && element(probe, header.start + header.size);
  if (!segment || segment.id !== SEGMENT) return { headBytes: 0, tailStart: null, problem: null };

  // Everything before the first picture. A file with fonts attached up front has it past the first
  // read, so its elements are stepped over one at a time.
  const pointed: { id: number; at: number }[] = [];
  let at = segment.start;
  let cuesInFront = false;
  for (let steps = 0; steps < 40 && at < size; steps++) {
    let buf = probe;
    let offset = 0;
    if (at + 12 > probe.length) {
      buf = await read(at, at + 4095);
      offset = at;
    }
    const found = element(buf, at - offset);
    if (!found || found.id === CLUSTER) break;
    if (found.id === CUES) cuesInFront = true;
    if (found.id === SEEK_HEAD) pointed.push(...seekEntries(buf, found, segment.start));
    if (found.size === Infinity) break;
    at = offset + found.start + found.size;
  }
  const firstCluster = Math.min(at, size);

  // Some files' first SeekHead only points at a second one further on.
  for (const second of pointed.filter((p) => p.id === SEEK_HEAD && p.at > firstCluster && p.at < size).slice(0, 2)) {
    const buf = await read(second.at, Math.min(size - 1, second.at + 4095));
    const found = element(buf, 0);
    if (found?.id === SEEK_HEAD) pointed.push(...seekEntries(buf, found, segment.start));
  }

  const headBytes = Math.min(size, firstCluster + HEAD_BYTES);
  const cutShort = (segment.size !== Infinity && segment.start + segment.size > size) || pointed.some((p) => p.id === CUES && p.at >= size);
  const cues = pointed.find((p) => p.id === CUES && p.at < size)?.at ?? null;
  const cuesReal = cues != null && element(await read(cues, Math.min(size - 1, cues + 15)), 0)?.id === CUES;
  const problem: FileProblem | null = cutShort ? "cut-short" : cuesInFront || cuesReal ? null : "no-index";

  // From the first thing at the end a player looks up (fonts, chapters, tags, the index) on.
  const later = pointed.filter((p) => p.id !== CLUSTER && p.at > firstCluster && p.at < size).map((p) => p.at);
  let tailStart = later.length > 0 ? Math.min(...later) : null;
  if (tailStart != null && size - tailStart > MAX_PART) tailStart = cuesReal && size - cues <= MAX_PART ? cues : null;
  return { headBytes, tailStart, problem };
}

async function mp4(read: ReadBytes, size: number, probe: Buffer): Promise<Parts> {
  let at = 0;
  let firstMedia: number | null = null;
  for (let steps = 0; steps < 24 && at + 8 <= size; steps++) {
    const buf = at + 16 <= probe.length ? probe.subarray(at, at + 16) : await read(at, Math.min(size - 1, at + 15));
    if (buf.length < 8) break;
    const type = buf.toString("latin1", 4, 8);
    // Not a box: whatever this is, it says nothing about the file being whole.
    if (!/^[ -~\xa9]{4}$/.test(type)) return { headBytes: Math.min(size, HEAD_BYTES), tailStart: null, problem: null };
    let length = buf.readUInt32BE(0);
    if (length === 1 && buf.length >= 16) length = Number(buf.readBigUInt64BE(8));
    else if (length === 0) length = size - at;
    if (length < 8) break;
    const end = at + length;
    if (end > size) return { headBytes: Math.min(size, HEAD_BYTES), tailStart: null, problem: "cut-short" };
    if (type === "mdat") firstMedia ??= at;
    if (type === "moov") {
      return firstMedia == null
        ? { headBytes: Math.min(size, end + HEAD_BYTES), tailStart: null, problem: null }
        : { headBytes: Math.min(size, HEAD_BYTES), tailStart: size - at <= MAX_PART ? at : null, problem: null };
    }
    at = end;
  }
  // Every box seen and none of them the index, or too many to look through.
  return { headBytes: Math.min(size, HEAD_BYTES), tailStart: null, problem: at >= size ? "no-index" : null };
}

/** Which parts of a file to keep, and whether it can be jumped in. Anything that isn't MKV, WebM or
 * MP4 is converted as it plays (lib/drive.ts's remuxToMp4), straight from Drive: nothing is kept. */
export async function readLayout(read: ReadBytes, size: number): Promise<Parts> {
  const probe = await read(0, Math.min(size, PROBE_BYTES) - 1);
  let parts: Parts = { headBytes: 0, tailStart: null, problem: null };
  if (probe.length >= 12 && probe.readUInt32BE(0) === EBML) parts = await matroska(read, size, probe);
  else if (probe.length >= 12 && probe.toString("latin1", 4, 8) === "ftyp") parts = await mp4(read, size, probe);
  if (parts.headBytes > MAX_PART) parts.headBytes = Math.min(size, HEAD_BYTES);
  // A short file's two parts meet: it's all kept in one.
  if (parts.tailStart != null && parts.tailStart <= parts.headBytes) {
    parts.headBytes = size;
    parts.tailStart = null;
  }
  return parts;
}

// ---- Keeping them -----------------------------------------------------------------------------

const isFileId = (id: string) => /^[\w-]{1,128}$/.test(id);
const partPath = (dir: string, fileId: string, part: "head" | "tail") => join(dir, `${fileId}.${part}`);

/** Writes both parts under `dir`, whole or not at all. */
export async function keepParts(dir: string, fileId: string, read: ReadBytes, size: number, parts: Parts): Promise<void> {
  await mkdir(dir, { recursive: true });
  const write = async (part: "head" | "tail", start: number | null, end: number) => {
    const path = partPath(dir, fileId, part);
    if (start == null || end < start) return rm(path, { force: true });
    const bytes = await read(start, end);
    if (bytes.length !== end - start + 1) throw new Error(`Drive sent ${bytes.length} of ${end - start + 1} bytes`);
    const temp = `${path}.tmp-${randomUUID()}`;
    await writeFile(temp, bytes);
    await rename(temp, path);
  };
  await write("head", 0, parts.headBytes - 1);
  await write("tail", parts.tailStart, size - 1);
}

async function driveBytes(fileId: string, start: number, end: number): Promise<{ bytes: Buffer; size: number | null }> {
  const res = await streamFile(fileId, `bytes=${start}-${end}`);
  const chunks: Buffer[] = [];
  for await (const chunk of res.data as unknown as AsyncIterable<Buffer>) chunks.push(chunk);
  const total = readDriveHeader(res.headers, "content-range")?.match(/\/(\d+)$/)?.[1];
  return { bytes: Buffer.concat(chunks), size: total ? Number(total) : null };
}

async function videos() {
  return (await getDb()).collection<CatalogVideo>("catalogVideos");
}

async function readFile(fileId: string): Promise<void> {
  const col = await videos();
  const video = await col.findOne({ _id: fileId }, { projection: { sizeBytes: 1 } });
  if (!video) return;
  const nothing = { headBytes: 0, tailStart: null, problem: null };
  let layout: FileLayout;
  try {
    const { size } = await driveBytes(fileId, 0, 0);
    if (!size) throw new Error("Drive didn't say how long the file is");
    const read: ReadBytes = async (start, end) => (await driveBytes(fileId, start, end)).bytes;
    const parts = await readLayout(read, size);
    await keepParts(env.driveEdgesDir, fileId, read, size, parts);
    layout = { readAt: new Date(), readSize: video.sizeBytes ?? null, size, ...parts, error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read the file";
    layout = { readAt: new Date(), readSize: video.sizeBytes ?? null, size: 0, ...nothing, error: message };
  }
  await col.updateOne({ _id: fileId }, { $set: { layout } });
  known.delete(fileId);
}

const STALE_ERROR_MS = 24 * 60 * 60 * 1000;
const PARALLEL_READS = 2;
const queue = new Set<string>();
let active = 0;

function pump() {
  while (active < PARALLEL_READS && queue.size > 0) {
    const fileId = queue.values().next().value as string;
    queue.delete(fileId);
    active++;
    readFile(fileId)
      .catch((error) => console.error(`File starts: reading ${fileId} failed:`, error))
      .finally(() => {
        active--;
        pump();
      });
  }
}

/** Queues every file never read, replaced since (its size changed), whose kept parts are gone from
 * the disk, or that failed over a day ago; and drops what's kept of files no longer in the library. */
export async function queueStaleEdges(): Promise<number> {
  const all = await (await videos()).find({}, { projection: { sizeBytes: 1, layout: 1 } }).toArray();
  const onDisk = new Set(await readdir(env.driveEdgesDir).catch(() => [] as string[]));
  const stale = all.filter(({ _id, sizeBytes, layout }) => {
    if (!isFileId(_id)) return false;
    if (!layout || layout.readSize !== (sizeBytes ?? null)) return true;
    if (layout.error) return Date.now() - layout.readAt.getTime() > STALE_ERROR_MS;
    return (layout.headBytes > 0 && !onDisk.has(`${_id}.head`)) || (layout.tailStart != null && !onDisk.has(`${_id}.tail`));
  });
  const ids = new Set(all.map((v) => v._id));
  for (const name of onDisk) {
    const fileId = name.match(/^([\w-]+)\.(?:head|tail)$/)?.[1];
    if (fileId && !ids.has(fileId)) await rm(join(env.driveEdgesDir, name), { force: true });
  }
  for (const { _id } of stale) queue.add(_id);
  pump();
  return stale.length;
}

/** Files that stop early or can't be jumped in, for admin. */
export async function problemFiles(): Promise<{ id: string; title: string; driveName: string; problem: FileProblem }[]> {
  const found = await (await videos())
    .find({ "layout.problem": { $in: ["cut-short", "no-index"] } }, { projection: { title: 1, driveName: 1, layout: 1 } })
    .toArray();
  return found.map((v) => ({ id: v._id, title: v.title ?? v.driveName, driveName: v.driveName, problem: v.layout!.problem! }));
}

// ---- Sending them -----------------------------------------------------------------------------

export type Kept = { size: number; mimeType: string; headBytes: number; tailStart: number | null };

// A player asks for several ranges in a row as it opens; the catalog is asked once.
const KNOWN_FOR_MS = 60_000;
const known = new Map<string, { kept: Kept | null; at: number }>();

/** What's kept of a library file, or null when nothing is (or it's been replaced since). */
export async function keptOf(fileId: string): Promise<Kept | null> {
  const cached = known.get(fileId);
  if (cached && Date.now() - cached.at < KNOWN_FOR_MS) return cached.kept;
  const video = await (await videos()).findOne({ _id: fileId }, { projection: { sizeBytes: 1, mimeType: 1, layout: 1 } });
  const layout = video?.layout;
  const kept =
    video && layout && !layout.error && layout.headBytes > 0 && layout.readSize === (video.sizeBytes ?? null)
      ? { size: layout.size, mimeType: video.mimeType, headBytes: layout.headBytes, tailStart: layout.tailStart }
      : null;
  known.set(fileId, { kept, at: Date.now() });
  return kept;
}

/** Drive's answer from a byte on, and the whole file's length as it says it. */
export type OpenDrive = (range: string) => Promise<{ body: Readable; size: number | null }>;

const fromDrive = (fileId: string): OpenDrive => async (range) => {
  const res = await streamFile(fileId, range);
  const total = readDriveHeader(res.headers, "content-range")?.match(/\/(\d+)$/)?.[1];
  return { body: res.data as unknown as Readable, size: total ? Number(total) : null };
};

/**
 * Answers a request that starts inside a kept part: that much from disk, the rest from Drive, which
 * is only asked if the player reads that far. False when it starts elsewhere or the part isn't
 * there, with nothing sent: the caller goes to Drive as before.
 */
export async function sendKept(
  res: Response,
  fileId: string,
  kept: Kept,
  range: string | null,
  { dir = env.driveEdgesDir, drive = fromDrive(fileId) }: { dir?: string; drive?: OpenDrive } = {},
): Promise<boolean> {
  const match = range == null ? ["", "0", ""] : /^bytes=(\d+)-(\d*)$/.exec(range);
  if (!match || !isFileId(fileId)) return false;
  const start = Number(match[1]);
  const end = Math.min(match[2] ? Number(match[2]) : kept.size - 1, kept.size - 1);
  const part =
    start < kept.headBytes ? { name: "head" as const, from: 0, to: kept.headBytes - 1 }
    : kept.tailStart != null && start >= kept.tailStart && start < kept.size ? { name: "tail" as const, from: kept.tailStart, to: kept.size - 1 }
    : null;
  if (!part || end < start) return false;

  const path = partPath(dir, fileId, part.name);
  const length = await stat(path).then((s) => s.size, () => -1);
  const file = length === part.to - part.from + 1 ? await open(path).catch(() => null) : null;
  if (!file) return false;

  res.status(range == null ? 200 : 206);
  res.setHeader("content-type", kept.mimeType);
  res.setHeader("accept-ranges", "bytes");
  res.setHeader("content-length", String(end - start + 1));
  if (range != null) res.setHeader("content-range", `bytes ${start}-${end}/${kept.size}`);

  const localEnd = Math.min(end, part.to);
  const local = createReadStream(path, { fd: file, start: start - part.from, end: localEnd - part.from });
  try {
    await pipeline(local, res, { end: false });
    if (localEnd < end) {
      const rest = await drive(`bytes=${localEnd + 1}-${end}`);
      // Replaced in Drive since the last scan: these bytes belong to another file.
      if (rest.size !== kept.size) {
        known.set(fileId, { kept: null, at: Date.now() });
        rest.body.destroy();
        throw new Error(`the file is ${rest.size} bytes long now, not ${kept.size}`);
      }
      if (res.destroyed) rest.body.destroy();
      else await pipeline(rest.body, res, { end: false });
    }
    res.end();
  } catch (error) {
    // A player leaving partway (it does on every jump) isn't worth a line.
    if (!res.destroyed) {
      console.error(`[stream] ${fileId} after its kept start:`, error instanceof Error ? error.message : error);
      res.destroy();
    }
  }
  return true;
}
