/// <reference lib="webworker" />
import { HEVCDecoder, type HEVCFrame } from "../../vendor/hevcjs/decoder";
import factory from "../../vendor/hevcjs/hevc-decode";
import { withStartCodes } from "./pieces";

/** One HEVC decoder. decoding.ts runs a few of them, and decides what each works on. */
export type ToWorker =
  | { type: "open"; wasm: string; headers: Uint8Array<ArrayBuffer>; lengthSize: number }
  /** `first`: starts over at this keyframe, with nothing before it to refer to. `last`: nothing
   * follows, so everything still inside comes out. */
  | { type: "decode"; at: number; data: Uint8Array<ArrayBuffer>; first: boolean; last: boolean }
  /** As `last`, with nothing left to decode. */
  | { type: "finish" };

export type FromWorker =
  | { type: "decoded"; frames: HEVCFrame[]; /** When a picture was to be shown that was damaged: none comes of it. */ broken: number | null; last: boolean }
  | { type: "failed"; detail: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
let decoder: HEVCDecoder;
let headers: Uint8Array<ArrayBuffer>;
let lengthSize = 4;
/** Messages that come while it opens wait for it. */
let ready: Promise<void> = Promise.resolve();

const planes = ({ y, cb, cr, width, height, chromaWidth, chromaHeight, bitDepth }: HEVCFrame): HEVCFrame => ({
  y, cb, cr, width, height, chromaWidth, chromaHeight, bitDepth,
});

function handle(message: Exclude<ToWorker, { type: "open" }>) {
  let broken: number | null = null;
  const last = message.type === "finish" || message.last;
  const frames: HEVCFrame[] = [];
  if (message.type === "decode") {
    if (message.first) {
      decoder.flush();
      // "End of sequence".
      decoder.feed(new Uint8Array([0, 0, 0, 1, 74, 1]));
      decoder.feed(headers);
    }
    try {
      decoder.feed(withStartCodes(message.data, lengthSize));
    } catch {
      broken = message.at;
    }
    frames.push(...decoder.drain());
  }
  if (last) frames.push(...decoder.flush());
  const reply: FromWorker = { type: "decoded", frames: frames.map(planes), broken, last };
  scope.postMessage(reply, frames.flatMap((f) => [f.y.buffer, f.cb.buffer, f.cr.buffer]));
}

const failed = (error: unknown) =>
  scope.postMessage({ type: "failed", detail: error instanceof Error ? error.message : String(error) } satisfies FromWorker);

scope.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message.type === "open") {
    (globalThis as { HEVCDecoderModule?: unknown }).HEVCDecoderModule = factory;
    headers = message.headers;
    lengthSize = message.lengthSize;
    ready = HEVCDecoder.create({ wasmBinaryUrl: message.wasm }).then((made) => void (decoder = made));
    ready.catch(failed);
  } else {
    ready.then(() => handle(message)).catch(failed);
  }
};
