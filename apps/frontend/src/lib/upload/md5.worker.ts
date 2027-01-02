import { Md5 } from "./md5";

/** Reads a whole file and answers with its MD5: { md5 } or { error }. */
const STEP = 8 * 1024 * 1024;

self.onmessage = async ({ data: file }: MessageEvent<File>) => {
  try {
    const sum = new Md5();
    for (let at = 0; at < file.size; at += STEP) sum.update(new Uint8Array(await file.slice(at, at + STEP).arrayBuffer()));
    self.postMessage({ md5: sum.hex() });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : "Couldn't read the file" });
  }
};
