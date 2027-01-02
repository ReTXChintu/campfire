import { Router, type Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import { requireAuth } from "../middleware/auth";
import { requireMediaAccess } from "../middleware/mediaAuth";
import { AGE_LIMITED, videoAllowed } from "../lib/ageLimit";
import { getCatalogVideo } from "../lib/catalogVideos";
import { isMkv } from "../lib/drive";
import { openLibraryFile } from "../lib/driveEdges";
import { effectiveTracks, namingForVideo } from "../lib/mediaTracks";
import { playableVideo } from "../lib/titlePlay";
import type { ReadBytes } from "../lib/matroska";
import {
  audioPiece, initSegment, masterPlaylist, mediaPlaylist, openWebStream, readStretch, subtitlePiece, videoPiece,
  type Stretch, type WebStream,
} from "../lib/webStream";

/**
 * A library MKV as a browser can play it (lib/webStream.ts).
 *
 *   GET /api/web-stream/:fileId → { url, video, audio, subtitles }: the address, the video codec for
 *     the browser to say whether it has it, and the tracks on offer, in order. `url`
 *     is null when no browser could play it.
 *   GET /api/web-stream/:fileId/index.m3u8 and what it points at, with the token in the address;
 *     `sound=1` leaves the picture out, for a page that decodes it itself.
 */
const router = Router();

type Opened = { stream: WebStream; read: ReadBytes };

/** Whatever's been asked for lately: made once however many ask, forgotten oldest first. */
class Recent<T> {
  private items = new Map<string, { value: Promise<T>; weight: number }>();
  private total = 0;
  constructor(private readonly limit: number, private readonly weigh: (value: T) => number, private readonly keepMs: number) {}

  /** Only if it's here already. */
  peek(key: string): Promise<T> | null {
    return this.items.get(key)?.value ?? null;
  }

  get(key: string, make: () => Promise<T>): Promise<T> {
    const found = this.items.get(key);
    if (found) {
      this.items.delete(key);
      this.items.set(key, found);
      return found.value;
    }
    const item = { value: make(), weight: 0 };
    this.items.set(key, item);
    // So nothing is held for a film nobody's watching any more.
    setTimeout(() => this.items.get(key) === item && this.drop(key), this.keepMs).unref();
    item.value.then(
      (value) => {
        if (this.items.get(key) !== item) return;
        item.weight = this.weigh(value);
        this.total += item.weight;
        for (const oldest of this.items.keys()) {
          if (this.total <= this.limit || oldest === key) break;
          this.drop(oldest);
        }
      },
      () => {
        if (this.items.get(key) === item) this.drop(key);
      },
    );
    return item.value;
  }

  drop(key: string) {
    this.total -= this.items.get(key)?.weight ?? 0;
    this.items.delete(key);
  }
}

const HOUR = 60 * 60 * 1000;
const MB = 1024 * 1024;
const opened = new Recent<Opened | null>(200, () => 1, 6 * HOUR);
const stretches = new Recent<Stretch>(200 * MB, (s) => s.bytes, 10 * 60 * 1000);

const openFile = (fileId: string) =>
  opened.get(fileId, async () => {
    const { size, read } = await openLibraryFile(fileId);
    const stream = await openWebStream(read, size);
    return stream && { stream, read };
  });

const stretchOf = (fileId: string, { stream, read }: Opened, index: number) =>
  stretches.get(`${fileId}:${index}`, () => readStretch(stream, read, index));

router.get("/:fileId", requireAuth, async (req, res) => {
  const { fileId } = req.params;
  try {
    if (!(await videoAllowed(req.authUser!.ageLimit, fileId))) {
      res.status(403).json(AGE_LIMITED);
      return;
    }
    const video = await playableVideo(fileId, req.authUser!.email);
    if (!video) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    const file = isMkv(video.mimeType) ? await openFile(fileId) : null;
    res.setHeader("cache-control", "no-store");
    if (!file) {
      res.json({ url: null, video: null, audio: [], subtitles: [] });
      return;
    }
    const { stream } = file;
    // Long enough for a film with pauses: it can't be swapped under one that's playing.
    const token = jwt.sign({ fileId }, env.mediaTokenSecret, { expiresIn: "12h" });
    res.json({
      url: `/api/web-stream/${encodeURIComponent(fileId)}/index.m3u8?token=${token}`,
      video: stream.video.mp4.codec,
      // The title is how the viewer's pick is found again in another episode.
      audio: stream.audio.map((a) => ({ n: a.track.n, title: a.track.name })),
      subtitles: stream.subtitles.map((t) => t.n),
    });
  } catch (error) {
    console.error(`[web-stream] ${fileId}:`, error instanceof Error ? error.message : error);
    res.status(502).json({ error: "Google Drive isn't answering" });
  }
});

/** Runs `send` with the opened file; its errors are this file's, not the server's. */
async function withFile(fileId: string, res: Response, send: (file: Opened) => Promise<void> | void) {
  try {
    const file = await openFile(fileId);
    if (file) await send(file);
    else res.status(404).json({ error: "Not found" });
  } catch (error) {
    // Replaced in Drive, perhaps: what's known of it is read again.
    opened.drop(fileId);
    console.error(`[web-stream] ${fileId}:`, error instanceof Error ? error.message : error);
    if (!res.headersSent) res.status(502).json({ error: "Google Drive isn't answering" });
    else res.destroy();
  }
}

const sendPlaylist = (res: Response, text: string) => res.setHeader("cache-control", "no-store").type("application/vnd.apple.mpegurl").send(text);
const queryFor = (token: unknown) => (typeof token === "string" ? `token=${encodeURIComponent(token)}` : "");

router.get("/:fileId/index.m3u8", requireMediaAccess("fileId"), (req, res) =>
  withFile(req.params.fileId, res, async ({ stream }) => {
    const video = await getCatalogVideo(req.params.fileId);
    const names = video?.tracks ? effectiveTracks(video.tracks, (await namingForVideo(video)).merged) : { audio: [], subtitles: [] };
    sendPlaylist(res, masterPlaylist(stream, queryFor(req.query.token), names, Number(req.query.audio) || null, req.query.sound === "1"));
  }),
);

router.get("/:fileId/:kind(video|audio|subtitles)/:n(\\d+)/index.m3u8", requireMediaAccess("fileId"), (req, res) =>
  withFile(req.params.fileId, res, ({ stream }) => {
    sendPlaylist(res, mediaPlaylist(stream, queryFor(req.query.token), req.params.kind === "subtitles" ? "vtt" : "m4s"));
  }),
);

router.get("/:fileId/:kind(video|audio|subtitles)/:n(\\d+)/:piece(init|\\d+).:type(mp4|m4s|vtt)", requireMediaAccess("fileId"), (req, res) =>
  withFile(req.params.fileId, res, async (file) => {
    const { fileId, kind, piece } = req.params as { fileId: string; kind: string; piece: string };
    const { stream } = file;
    const n = Number(req.params.n);
    const offered = kind === "video" ? stream.video : kind === "audio" ? stream.audio.find((a) => a.track.n === n) : null;
    const subtitle = kind === "subtitles" ? stream.subtitles.find((t) => t.n === n) : null;
    const index = piece === "init" ? -1 : Number(piece);
    if ((!offered && !subtitle) || index >= stream.pieces.length || (index < 0 && !offered)) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.setHeader("cache-control", "private, max-age=3600");
    if (index < 0) {
      res.type("video/mp4").send(initSegment(offered!.mp4));
      return;
    }
    const stretch = await stretchOf(fileId, file, index);
    // Gone already (every jump leaves a request behind): nothing to make, nothing to read ahead.
    if (res.destroyed) return;
    if (subtitle) {
      res.type("text/vtt").send(subtitlePiece(stream, subtitle, stretch));
      return;
    }
    if (kind === "audio") {
      const before = offered!.convert ? await stretches.peek(`${fileId}:${index - 1}`)?.catch(() => null) : null;
      res.type("video/mp4").send(await audioPiece(stream, offered!, stretch, before ?? null, index));
      return;
    }
    res.type("video/mp4").send(videoPiece(stream, stretch, index));
    // The next one is a second away at Drive; by the time it's asked for it's here.
    if (index + 1 < stream.pieces.length) stretchOf(fileId, file, index + 1).catch(() => {});
  }),
);

export default router;
