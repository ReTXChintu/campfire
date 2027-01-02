import { Decoding, type Frame } from "./decoding";
import { painterFor, type Painter } from "./draw";

export type PictureFailure = "slow" | "file" | "network";

/** Behind by this much, the sound waits for the picture. */
const BEHIND_SECONDS = 0.3;
/** Behind by this much (a tab that was in the background), it's quicker to start again from here. */
const LOST_SECONDS = 4;
/** Running out this often within a minute, with nothing to wait for but the decoding, is too slow. */
const TOO_OFTEN = 4;

/**
 * The picture of a library file whose video the browser has no decoder for: decoded by the page
 * (decoding.ts), exactly as any decoder would, and drawn on a canvas in time with `video`, which
 * plays the sound and keeps everything a player asks of it: the clock, pausing, jumping, subtitles.
 * When the picture can't keep up the sound is held by setting the speed to 0, which to the rest of
 * the player looks like any other wait.
 */
export class Picture {
  private decoding: Decoding;
  private painter: Painter | null = null;
  private frames: Frame[] = [];
  private drawn: Frame | null = null;
  private ended = false;
  private holding = false;
  private rate = 1;
  /** How far the player's clock is from the file's own. */
  private shift = 0;
  private lastPts = -Infinity;
  private soughtAt = performance.now();
  private waits: number[] = [];
  private raf = 0;
  private done = false;

  constructor(
    private readonly video: HTMLVideoElement,
    canvas: HTMLCanvasElement,
    url: string,
    startAt: number,
    private readonly onFailed: (reason: PictureFailure) => void,
  ) {
    this.decoding = new Decoding(url, Math.max(0, startAt), {
      opened: ({ width, height, colour }) => {
        canvas.width = Math.round(width);
        canvas.height = Math.round(height);
        this.painter = painterFor(canvas, colour);
        if (!this.painter) this.fail("file", "no WebGL 2");
      },
      frame: (frame) => {
        this.frames.push(frame);
        this.lastPts = frame.pts;
      },
      ended: () => (this.ended = true),
      failed: (reason, detail) => this.fail(reason, detail),
      inHand: () => this.frames.length,
    });
    video.addEventListener("seeking", this.seek);
    video.addEventListener("ratechange", this.keepRate);
    this.hold();
    this.raf = requestAnimationFrame(this.tick);
  }

  setShift(seconds: number) {
    if (Math.abs(seconds - this.shift) < 0.001) return;
    this.shift = seconds;
  }

  destroy() {
    this.done = true;
    cancelAnimationFrame(this.raf);
    this.decoding.destroy();
    this.video.removeEventListener("seeking", this.seek);
    this.video.removeEventListener("ratechange", this.keepRate);
    this.painter?.destroy();
    this.frames = [];
    this.holding = false;
    if (this.video.playbackRate === 0) this.video.playbackRate = this.rate;
  }

  private fail(reason: PictureFailure, detail = "") {
    if (this.done) return;
    console.warn(`Picture: ${reason}`, detail);
    this.destroy();
    this.onFailed(reason);
  }

  private get now() {
    return this.video.currentTime + this.shift;
  }

  private seek = () => {
    this.frames = [];
    this.ended = false;
    this.lastPts = -Infinity;
    this.soughtAt = performance.now();
    this.hold();
    this.decoding.seek(Math.max(0, this.now));
  };

  /** Someone set the speed while the sound was held: it's for afterwards. */
  private keepRate = () => {
    if (!this.holding || this.video.playbackRate === 0) return;
    this.rate = this.video.playbackRate;
    this.video.playbackRate = 0;
  };

  private hold() {
    if (this.holding) return;
    this.holding = true;
    if (this.video.playbackRate > 0) this.rate = this.video.playbackRate;
    this.video.playbackRate = 0;
    if (!this.video.paused) this.video.dispatchEvent(new Event("waiting"));
  }

  private release() {
    this.holding = false;
    this.video.playbackRate = this.rate;
    if (!this.video.paused && this.video.readyState > 2) this.video.dispatchEvent(new Event("playing"));
  }

  private tick = () => {
    if (this.done) return;
    this.step();
    if (!this.done) this.raf = requestAnimationFrame(this.tick);
  };

  private step() {
    const { video, frames } = this;
    const now = this.now;
    // The one on screen stays first in line until the next is due.
    while (frames.length > 1 && frames[1].pts <= now + 0.004) frames.shift();
    const due = frames[0];
    if (due && due !== this.drawn && this.painter && !video.seeking) {
      this.painter.paint(due);
      this.drawn = due;
    }

    this.decoding.tick(now, !video.paused && !this.holding);
    if (this.done) return;
    const time = performance.now();
    if (this.holding) {
      if (video.readyState > 0 && !video.seeking && (this.ended || frames.length >= this.decoding.enough)) this.release();
      else if (!this.decoding.loading && !video.paused && time - this.soughtAt > 20_000 && frames.length === 0) this.fail("slow", "nothing decoded");
      return;
    }
    if (video.paused || this.ended || this.lastPts > now - BEHIND_SECONDS) return;
    if (now - this.lastPts > LOST_SECONDS) {
      this.seek();
      return;
    }
    this.hold();
    if (this.decoding.loading) return;
    this.waits = [...this.waits.filter((t) => time - t < 60_000), time];
    if (this.waits.length >= TOO_OFTEN) this.fail("slow", "can't keep up");
  }
}
