import { useSyncExternalStore } from "react";
import { ApiError } from "../api";
import { deleteUpload, finishUpload, listUploads, reportFailed, startUpload, uploadPosition, type Upload } from "./api";

/**
 * Sends files to Google Drive, one at a time, straight from this browser. It belongs to the page,
 * not to a screen: going elsewhere in Campfire doesn't stop it, closing the tab does. Nothing's
 * lost by that either: Google keeps what it has for a week, and the same file picked again carries
 * on from there.
 */

export type Stage = "waiting" | "sending" | "retrying" | "checking" | "done" | "failed";
export type QueueItem = {
  upload: Upload;
  /** Null after the page was closed: a browser doesn't remember files. */
  file: File | null;
  stage: Stage;
  sent: number;
  /** Bytes a second, lately. */
  speed: number;
  error: string | null;
};
type State = { items: QueueItem[]; paused: boolean; loaded: boolean };

let state: State = { items: [], paused: false, loaded: false };
const listeners = new Set<() => void>();
function set(next: Partial<State>) {
  state = { ...state, ...next };
  for (const tell of listeners) tell();
}
const change = (id: string, next: Partial<QueueItem>) => set({ items: state.items.map((i) => (i.upload.id === id ? { ...i, ...next } : i)) });
const find = (id: string) => state.items.find((i) => i.upload.id === id);

export const useUploadQueue = () =>
  useSyncExternalStore(
    (tell) => {
      listeners.add(tell);
      return () => void listeners.delete(tell);
    },
    () => state,
  );

/** Called with each title that reaches the library. */
let onDone: () => void = () => {};
export const whenUploaded = (tell: () => void) => void (onDone = tell);

const isSame = (upload: Upload, file: File) => upload.fileName === file.name && upload.size === file.size && upload.modified === file.lastModified;

/** What the server knows of from before. */
export async function loadQueue(): Promise<void> {
  const { uploads } = await listUploads();
  const known = new Set(state.items.map((i) => i.upload.id));
  const before = uploads
    .filter((u) => !known.has(u.id))
    .map((upload): QueueItem => ({
      upload, file: null, sent: upload.status === "done" ? upload.size : 0, speed: 0, error: upload.error,
      stage: upload.status === "done" ? "done" : upload.status === "failed" ? "failed" : "waiting",
    }));
  set({ items: [...before, ...state.items], loaded: true });
}

/** Unfinished uploads these files are; they carry on. Returns the files that aren't any. */
export function takeBack(files: File[]): File[] {
  const left: File[] = [];
  for (const file of files) {
    const item = state.items.find((i) => !i.file && i.stage !== "done" && isSame(i.upload, file));
    if (item) change(item.upload.id, { file, stage: "waiting", error: null });
    else left.push(file);
  }
  void run();
  return left;
}

export function addToQueue(added: { upload: Upload; file: File }[]) {
  set({ items: [...state.items, ...added.map(({ upload, file }): QueueItem => ({ upload, file, stage: "waiting", sent: 0, speed: 0, error: null }))], paused: false });
  void run();
}

let stopSending: (() => void) | null = null;
export function setPaused(paused: boolean) {
  set({ paused });
  if (paused) stopSending?.();
  else void run();
}
export function retry(id: string) {
  change(id, { stage: "waiting", error: null });
  void run();
}
export async function remove(id: string) {
  const item = find(id);
  if (!item || item.stage === "checking") return;
  set({ items: state.items.filter((i) => i.upload.id !== id) });
  if (current === id) stopSending?.();
  if (item.stage !== "done") await deleteUpload(id).catch(() => {});
}

// ---- Sending ----------------------------------------------------------------------------------

class Stopped extends Error {}
/** Worth trying again: the connection, or a server that was busy. */
class Broken extends Error {}

let current: string | null = null;

async function run() {
  if (current || state.paused) return;
  const next = state.items.find((i) => i.stage === "waiting" && i.file);
  if (!next) return;
  const id = next.upload.id;
  current = id;
  const awake = await navigator.wakeLock?.request("screen").catch(() => null);
  try {
    const upload = await send(id, next.file!);
    change(id, { upload, stage: "done", sent: upload.size, error: null });
    onDone();
  } catch (error) {
    // Taken off the list, or paused: it waits where it was.
    if (error instanceof Stopped) {
      if (find(id)) change(id, { stage: "waiting", speed: 0 });
    } else {
      const message = error instanceof Error ? error.message : "It stopped";
      change(id, { stage: "failed", error: message, speed: 0 });
      void reportFailed(id, message).catch(() => {});
    }
  } finally {
    current = null;
    void awake?.release().catch(() => {});
    void run();
  }
}

const TRIES = 30;
const wanted = (id: string) => {
  if (state.paused || !find(id)) throw new Stopped();
};

async function send(id: string, file: File): Promise<Upload> {
  // Worked out from the file while it's being sent, not from what was sent.
  const sum = md5Of(file);
  sum.result.catch(() => {});
  try {
    let url = "";
    let from = 0;
    let starts = 0;
    for (let tries = 0; ; ) {
      wanted(id);
      try {
        if (!url) {
          const opened = await startUpload(id);
          url = opened.url;
          from = opened.received;
        }
        wanted(id);
        change(id, { stage: "sending", sent: from });
        if (from < file.size) await put(url, file, from, (sent, speed) => change(id, { sent, speed }));
        break;
      } catch (error) {
        if (error instanceof Stopped) throw error;
        wanted(id);
        // What the server says no to, it'll say no to again; but for it being away.
        if (error instanceof ApiError && error.status < 500 && error.status !== 429) throw error;
        if (++tries > TRIES) throw new Error("The connection kept breaking. Try again when it's steadier");
        change(id, { stage: "retrying", speed: 0 });
        await pause(Math.min(30, 2 ** tries) * 1000);
        wanted(id);
        if (!url) continue;
        try {
          const { received } = await uploadPosition(id);
          // Getting further is a fresh start at being patient.
          if (received > from) tries = 0;
          from = received;
        } catch (lost) {
          // Google dropped it: open another, a few times at most.
          if (lost instanceof ApiError && lost.status === 400 && ++starts <= 3) url = "";
        }
      }
    }
    change(id, { stage: "checking", sent: file.size, speed: 0 });
    const md5 = await sum.result;
    for (let tries = 1; ; tries++) {
      try {
        return await finishUpload(id, md5);
      } catch (error) {
        if (tries >= 6 || (error instanceof ApiError && error.status < 500)) throw error;
        await pause(tries * 3000);
      }
    }
  } finally {
    sum.stop();
  }
}

/** A wait that ends early when the connection's back or the admin presses something. */
function pause(ms: number) {
  return new Promise<void>((done) => {
    const end = () => {
      clearTimeout(timer);
      window.removeEventListener("online", end);
      stopSending = null;
      done();
    };
    const timer = setTimeout(end, ms);
    window.addEventListener("online", end);
    stopSending = end;
  });
}

const SILENT_MS = 90_000;

/** Everything from `from` on, in one go: the browser reads the file as it sends it. */
function put(url: string, file: File, from: number, tell: (sent: number, speed: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let stopped = false;
    let silent: ReturnType<typeof setTimeout>;
    const listen = () => {
      clearTimeout(silent);
      silent = setTimeout(() => xhr.abort(), SILENT_MS);
    };
    const over = (error?: Error) => {
      clearTimeout(silent);
      stopSending = null;
      if (error) reject(error);
      else resolve();
    };
    const marks: { at: number; sent: number }[] = [{ at: Date.now(), sent: 0 }];
    let told = 0;
    xhr.upload.onprogress = (e) => {
      listen();
      const now = Date.now();
      if (now - told < 250) return;
      told = now;
      marks.push({ at: now, sent: e.loaded });
      while (marks.length > 2 && now - marks[0].at > 10_000) marks.shift();
      tell(from + e.loaded, ((e.loaded - marks[0].sent) * 1000) / Math.max(1, now - marks[0].at));
    };
    xhr.onload = () => over(xhr.status === 200 || xhr.status === 201 ? undefined : new Broken(`Google answered ${xhr.status}`));
    xhr.onerror = () => over(new Broken("The connection broke"));
    xhr.onabort = () => over(stopped ? new Stopped() : new Broken("The connection went quiet"));
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Range", `bytes ${from}-${file.size - 1}/${file.size}`);
    stopSending = () => {
      stopped = true;
      xhr.abort();
    };
    listen();
    xhr.send(file.slice(from));
  });
}

function md5Of(file: File): { result: Promise<string>; stop: () => void } {
  const worker = new Worker(new URL("./md5.worker.ts", import.meta.url), { type: "module" });
  const result = new Promise<string>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<{ md5?: string; error?: string }>) =>
      data.md5 ? resolve(data.md5) : reject(new Error("This computer couldn't read the file. Is it still there?"));
    worker.onerror = () => reject(new Error("This browser couldn't check the file. Reload the page and try again"));
    worker.postMessage(file);
  });
  return { result, stop: () => worker.terminate() };
}

// Closing the tab stops what's being sent: worth asking first.
window.addEventListener("beforeunload", (event) => {
  if (current || (!state.paused && state.items.some((i) => i.stage === "waiting" && i.file))) event.preventDefault();
});
