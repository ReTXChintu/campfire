import wasm from "../../vendor/hevcjs/hevc-decode.wasm?url";
import type { HEVCFrame } from "../../vendor/hevcjs/decoder";
import { kindOf, readInit, readPiece, readPlaylist, type PictureInfo, type Sample } from "./pieces";
import type { FromWorker, ToWorker } from "./worker";

export type Frame = HEVCFrame & { /** When it's shown: the file's own time, in seconds. */ pts: number };

/** A keyframe and what follows it up to the next. None of it needs anything from outside, so each
 * can be decoded apart from the others. */
type Group = {
  samples: (Sample & { spare: boolean })[];
  start: number;
  /** The next sample to decode. */
  next: number;
  /** Nothing more will be added: the keyframe after it has been seen. */
  sealed: boolean;
  lane: Lane | null;
  /** When the pictures inside the decoder are to be shown. They come out in that order. */
  due: number[];
  frames: Frame[];
  done: boolean;
};

type Lane = { worker: Worker; group: Group | null; /** Sent and not answered yet. */ busy: number; sent: (Group | null)[]; begun: boolean };

/** Pieces fetched before they're needed, so a slow moment on the network isn't seen. */
const PIECES_AHEAD = 5;
/** Playing waits for this many pictures, to begin with and after running out. */
const ENOUGH = 20;
/** With less than this in hand, pictures nothing else depends on are left out to catch up: early
 * enough that a busy scene costs a few of them and not a pause. */
const LATE_SECONDS = 0.6;

const cores = navigator.hardwareConcurrency || 4;
const roomy = ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) >= 8;
const LANES = Math.max(1, Math.min(roomy ? 4 : 2, Math.floor(cores / 3)));
/** For pictures waiting to be shown: 1080p in 10-bit is 6 MB each, 4K is 25. */
const HELD_BYTES = (roomy ? 400 : 200) * 1024 * 1024;

async function load(url: string, signal: AbortSignal): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { signal });
      if (res.ok) return res;
      if (attempt >= 4 || [401, 403, 404].includes(res.status)) throw new Error(`HTTP ${res.status}`);
    } catch (error) {
      if (signal.aborted || attempt >= 4 || (error instanceof Error && error.message.startsWith("HTTP"))) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
  }
}

/**
 * Turns a library file's HEVC pieces into pictures, a little ahead of the clock. A few decoders
 * (worker.ts) each take a keyframe's stretch at a time, so a busy scene is shared between them, and
 * the pictures are handed on in order.
 */
export class Decoding {
  private info: PictureInfo | null = null;
  private list: { start: number; url: string }[] = [];
  private lanes: Lane[] = [];
  private groups: Group[] = [];
  /** The next piece to fetch. */
  private piece = 0;
  private filling = false;
  /** Asked for, and not yet sorted into groups. */
  private coming = new Map<number, Promise<Sample[]>>();
  private target: number;
  /** The latest picture before the place asked for: what's on screen at that moment. */
  private held: Frame | null = null;
  private lastPts = -Infinity;
  private limit = 24;
  private topLayer = 0;
  private stop = new AbortController();
  private stopped = false;
  private tellEnd = false;
  private clock = { at: 0, running: false };

  constructor(
    url: string,
    at: number,
    private readonly to: {
      opened: (info: PictureInfo) => void;
      frame: (frame: Frame) => void;
      ended: () => void;
      failed: (reason: "file" | "network", detail: string) => void;
      /** How many of the pictures handed on haven't been shown yet. */
      inHand: () => number;
    },
  ) {
    this.target = at;
    this.open(url).catch((error: unknown) => this.fail(error));
  }

  /** Waiting for the network, not for the decoding. */
  get loading() {
    return !this.info || (this.groups.length === 0 && this.piece < this.list.length);
  }

  /** How many pictures in hand are enough to play on. There's always room kept for these, however
   * far ahead the other lanes are: without it they fill up and the one being shown waits for ever. */
  get enough() {
    return Math.min(ENOUGH, this.limit - 4);
  }

  destroy() {
    this.stopped = true;
    this.stop.abort();
    for (const lane of this.lanes) lane.worker.terminate();
    this.groups = [];
  }

  private fail(error: unknown) {
    if (this.stopped) return;
    const detail = error instanceof Error ? error.message : String(error);
    this.to.failed(/HTTP|fetch|network/i.test(detail) ? "network" : "file", detail);
  }

  private async open(url: string) {
    const signal = this.stop.signal;
    const playlist = readPlaylist(await (await load(url, signal)).text(), url);
    const info = readInit(await (await load(playlist.init, signal)).arrayBuffer());
    if (this.stopped) return;
    if (!info || playlist.pieces.length === 0) throw new Error("not HEVC");
    // HDR needs its brightness mapped to the screen's, which isn't done here.
    if (info.colour && (info.colour.transfer === 16 || info.colour.transfer === 18)) throw new Error("HDR");
    this.info = info;
    this.list = playlist.pieces;
    for (let i = 0; i < LANES; i++) {
      const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
      const lane: Lane = { worker, group: null, busy: 0, sent: [], begun: false };
      worker.onmessage = (event: MessageEvent<FromWorker>) => this.hear(lane, event.data);
      worker.onerror = (event) => this.fail(event.message);
      const message: ToWorker = { type: "open", wasm: new URL(wasm, location.href).href, headers: info.headers, lengthSize: info.lengthSize };
      worker.postMessage(message);
      this.lanes.push(lane);
    }
    this.to.opened(info);
    this.seek(this.target);
  }

  seek(at: number) {
    this.target = at;
    this.held = null;
    if (!this.info) return;
    // A short skip forward is often to something already on its way.
    const inside = this.groups.findIndex((g, i) => at >= g.start && (this.groups[i + 1]?.start ?? -Infinity) > at);
    if (inside > 0 || (inside === 0 && at > this.lastPts && this.lastPts > -Infinity)) {
      for (const g of this.groups.splice(0, inside)) this.leave(g);
      this.lastPts = -Infinity;
      this.pass();
      this.pump();
      return;
    }
    for (const g of this.groups) this.leave(g);
    this.groups = [];
    this.lastPts = -Infinity;
    this.stop.abort();
    this.stop = new AbortController();
    this.filling = false;
    this.coming.clear();
    this.clock = { at, running: false };
    this.piece = 0;
    while (this.piece + 1 < this.list.length && this.list[this.piece + 1].start <= at + 0.001) this.piece++;
    this.tellEnd = true;
    void this.fill();
  }

  /** Where playing has got to, told often. */
  tick(at: number, running: boolean) {
    this.clock = { at, running };
    this.pump();
  }

  private leave(group: Group) {
    if (group.lane) {
      group.lane.group = null;
      group.lane = null;
    }
    group.frames = [];
  }

  /** Fetches what comes next, a few pieces ahead, and sorts it into groups. */
  private async fill() {
    if (this.filling) return;
    this.filling = true;
    const { signal } = this.stop;
    const samplesOf = (i: number) => {
      let found = this.coming.get(i);
      if (!found) {
        found = load(this.list[i].url, signal).then((res) => res.arrayBuffer()).then((buffer) => readPiece(buffer, this.info!.timescale));
        found.catch(() => {});
        this.coming.set(i, found);
      }
      return found;
    };
    try {
      while (!signal.aborted && this.piece < this.list.length && this.groupedAhead() < PIECES_AHEAD) {
        for (let i = this.piece; i < Math.min(this.list.length, this.piece + 2); i++) void samplesOf(i);
        const samples = await samplesOf(this.piece);
        if (signal.aborted) return;
        this.coming.delete(this.piece);
        this.piece++;
        this.sort(samples);
        if (this.piece >= this.list.length) {
          const last = this.groups.at(-1);
          if (last) last.sealed = true;
        }
        this.pump();
      }
      if (!signal.aborted) this.filling = false;
    } catch (error) {
      if (!signal.aborted) this.fail(error);
    }
  }

  /** How many pieces' worth is waiting, by the time it covers. */
  private groupedAhead() {
    const end = this.groups.at(-1)?.start;
    if (end === undefined) return 0;
    const here = Math.max(this.clock.at, this.target);
    return this.list.filter((p) => p.start > here && p.start <= end).length;
  }

  private sort(samples: Sample[]) {
    const kinds = samples.map((s) => kindOf(s.data, this.info!.lengthSize));
    samples.forEach((sample, i) => {
      const kind = kinds[i];
      this.topLayer = Math.max(this.topLayer, kind.layer);
      let group = this.groups.at(-1);
      // Pictures shown before a keyframe but stored after it lean on what came before the keyframe
      // too. Then the two go together; where playing starts at that keyframe, they're left out.
      const leaned = sample.key && kinds[i + 1]?.leading;
      if (sample.key && !(leaned && group)) {
        if (group) group.sealed = true;
        group = { samples: [], start: sample.pts, next: 0, sealed: false, lane: null, due: [], frames: [], done: false };
        this.groups.push(group);
      }
      // Only ever the first group's: any other keyframe like this was joined to the group before.
      if (!group || (kind.leading && sample.pts < group.start)) return;
      group.samples.push({ ...sample, spare: kind.spare && kind.layer === this.topLayer });
    });
    // Everything before the keyframe nearest the place asked for.
    while (this.lastPts === -Infinity && this.groups.length > 1 && this.groups[1].start <= this.target && !this.groups[0].lane) this.groups.shift();
  }

  /** Gives the decoders as much as there's room for. */
  private pump() {
    if (!this.info || this.stopped) return;
    for (const lane of this.lanes) {
      if (!lane.group) {
        const group = this.groups.find((g) => !g.lane && !g.done);
        if (!group) break;
        lane.group = group;
        lane.begun = false;
        group.lane = lane;
      }
    }
    let held = this.to.inHand() + this.groups.reduce((sum, g) => sum + g.frames.length + g.due.length, 0);
    const late = this.clock.running && this.lastPts - this.clock.at < Math.min(LATE_SECONDS, this.limit / 48);
    this.groups.forEach((group, place) => {
      const { lane } = group;
      if (!lane) return;
      while (lane.busy < 2 && !group.done) {
        const room = place === 0 ? held < this.limit || this.to.inHand() < this.enough + 2 : held < this.limit - this.enough;
        if (!room) break;
        const sample = group.samples[group.next];
        if (!sample) {
          if (!group.sealed || lane.busy > 0) break;
          this.say(lane, { type: "finish" });
          break;
        }
        group.next++;
        if (sample.spare && (late || sample.pts + sample.duration <= this.target)) continue;
        const at = group.due.findIndex((d) => d > sample.pts);
        if (at < 0) group.due.push(sample.pts);
        else group.due.splice(at, 0, sample.pts);
        held++;
        const last = group.sealed && group.next >= group.samples.length;
        this.say(lane, { type: "decode", at: sample.pts, data: sample.data, first: !lane.begun, last });
        lane.begun = true;
        if (last) break;
      }
    });
    if (this.groupedAhead() < PIECES_AHEAD && this.piece < this.list.length) void this.fill();
  }

  /** An answer belongs to the group its question was about: after a jump, to none that's wanted. */
  private say(lane: Lane, message: ToWorker) {
    lane.busy++;
    lane.sent.push(lane.group);
    lane.worker.postMessage(message);
  }

  private hear(lane: Lane, message: FromWorker) {
    if (this.stopped) return;
    if (message.type === "failed") {
      this.fail(message.detail);
      return;
    }
    lane.busy--;
    const group = lane.sent.shift();
    if (group && group === lane.group) {
      if (message.broken !== null) group.due = group.due.filter((d) => d !== message.broken);
      for (const frame of message.frames) {
        const pts = group.due.shift();
        if (pts === undefined) continue;
        group.frames.push({ ...frame, pts });
        this.limit = Math.max(
          12,
          Math.min(90, Math.floor(HELD_BYTES / (frame.y.byteLength + frame.cb.byteLength + frame.cr.byteLength))),
        );
      }
      if (message.last) {
        group.done = true;
        group.due = [];
        group.lane = null;
        lane.group = null;
      }
      this.pass();
    }
    this.pump();
  }

  /** Hands on what's next in order. */
  private pass() {
    for (;;) {
      const group = this.groups[0];
      if (!group) break;
      for (const frame of group.frames.splice(0)) {
        if (frame.pts <= this.target + 0.001) {
          this.held = frame;
          continue;
        }
        this.letGo();
        this.lastPts = frame.pts;
        this.to.frame(frame);
      }
      if (!group.done) return;
      this.groups.shift();
    }
    if (this.info && this.piece >= this.list.length && this.tellEnd) {
      this.tellEnd = false;
      this.letGo();
      this.to.ended();
    }
  }

  private letGo() {
    const frame = this.held;
    this.held = null;
    if (!frame) return;
    this.lastPts = frame.pts;
    this.to.frame(frame);
  }
}
