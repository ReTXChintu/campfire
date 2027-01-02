import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { env } from "../config/env";
import { findTitle, normaliseTitle, parseReleaseName, setArtworkFromLink, type FoundTitle } from "./artwork";
import { getCatalogFolder, listChildFolders, settleUploadedFolder, upsertScannedFolder } from "./catalogFolders";
import {
  deleteVideosByIds, getCatalogVideo, listVideosByParent, settleUploadedVideo, takeOverVideo, upsertScannedVideo, type CatalogVideo,
} from "./catalogVideos";
import { getFileMeta } from "./drive";
import { queueStaleEdges } from "./driveEdges";
import { editionOf } from "./editions";
import { fetchSeason, guessSeasonNumber, matchEpisodesForSeries, parseBonusNumber, parseEpisodeNumber } from "./episodeArtwork";
import { queueTrackReads } from "./mediaTracks";
import { getDb } from "./mongodb";
import { moveProgress } from "./progress";
import { tmdbFetch } from "./referenceLink";
import { moveSubtitleSets } from "./subtitleSets";
import {
  driveStatus, dropSession, findFolder, makeFolder, openSession, savedFile, sessionState, setProperties, trashLibraryFile, uploadFolder, UploadError,
} from "./uploadDrive";
import { MAX_VERSION_LABEL, setVersion, versionLabels } from "./versions";
import { endWatchPartiesForFile } from "./watchParties";

/**
 * Films and episodes the admin uploads from the web (routes/admin/uploads.ts).
 *
 * The browser sends each file straight to the admin's Google Drive (lib/uploadDrive.ts): it never
 * passes through this server, and is saved exactly as it is. Here it's worked out what each file
 * is, where it goes, and, when it's all there, whether Drive has the same bytes: the browser works
 * out the MD5 of what it read, Drive of what it kept. Only then does the title show up in the
 * library, matched, named and, if asked, published, with no scan.
 *
 * In Drive an upload is "Campfire uploads / Series (year) / Season 2 / file", or the file alone for a
 * film. A series that's in the library from a folder put there by hand gets a folder here too, with
 * the property `campfireAs` naming the one it stands for, which is how a scan knows
 * (lib/catalogScan.ts).
 */

const VIDEO_TYPES: Record<string, string> = { mkv: "video/x-matroska", mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm" };
const MAX_FILES = 500;
const MAX_BYTES = 5 * 1024 ** 4; // Drive's own limit for one file

export type Kind = "movie" | "tv";

// ---- What a file is, from its name ------------------------------------------------------------

export type NamedFile = { key: string; path: string };
export type ReadFile = { key: string; season: number | null; episode: number | null; version: string | null };
export type ReadGroup = { kind: Kind; query: string; year: number | null; match: FoundTitle | null; files: ReadFile[] };

const EPISODE_MARK = /[\s._[(-]*(?:\bS\d{1,2}\s*[-._ ]*(?:P\d{1,2}|E\d|\d)|\b\d{1,2}x\d{2,3}\b|\bSeason[\s._]*\d|\bEp(?:isode)?[\s._]*\d|\bE\d{1,3}\b).*$/i;
/** A name that's really one: "GA1532~1.MKV" and "01.mkv" say nothing. */
const readable = (query: string) => /[\p{L}]{2}/u.test(query) && !/~\d/.test(query);

/** Groups files into titles, from their names and the folders they're in. */
export function groupFiles(files: NamedFile[]): Omit<ReadGroup, "match">[] {
  const read = files.map((file) => {
    const parts = file.path.split("/").filter(Boolean);
    const name = parts.at(-1) ?? file.path;
    const folders = parts.slice(0, -1);
    const episode = parseEpisodeNumber(name);
    const bonus = parseBonusNumber(name);
    const seasonOfFolder = guessSeasonNumber(...[...folders].reverse());
    // The name up to where it says which episode; else the nearest folder that isn't just "Season 2".
    const own = parseReleaseName(name.replace(EPISODE_MARK, ""));
    const fromFolder = [...folders].reverse().map((f) => parseReleaseName(f.replace(EPISODE_MARK, ""))).find((n) => readable(n.query) && !/^(season|series|specials?|extras?|bonus)\b/i.test(n.query));
    return { file, name, dir: folders.join("/"), episode, bonus, seasonOfFolder, own, fromFolder, isEpisode: !!episode || !!bonus || seasonOfFolder != null };
  });
  const groups = new Map<string, Omit<ReadGroup, "match">>();
  for (const r of read) {
    // A file whose name says nothing is what the others in its folder are.
    const beside = r.isEpisode || r.dir === "" ? [] : read.filter((o) => o.dir === r.dir && o !== r);
    const kind: Kind = r.isEpisode || beside.filter((o) => o.isEpisode).length > beside.length / 2 ? "tv" : "movie";
    const others = kind === "tv" && r.dir !== "" ? read.filter((o) => o.dir === r.dir && o.episode).map((o) => o.own) : [];
    const names = kind === "tv" ? [r.episode || r.bonus ? r.own : null, ...others, r.fromFolder, r.own] : [r.own, r.fromFolder];
    const pick = names.find((n) => n && readable(n.query)) ?? r.own;
    const query = (kind === "movie" ? pick.query : pick.query.replace(/\s+(complete|season|series|s)$/i, "")).trim() || r.name;
    const key = `${kind}:${normaliseTitle(query) || query}${kind === "movie" && pick.year ? `:${pick.year}` : ""}`;
    const group = groups.get(key) ?? { kind, query, year: null, files: [] };
    group.year ??= pick.year;
    group.files.push({
      key: r.file.key,
      season: kind === "tv" ? (r.bonus ? 0 : (r.episode?.season ?? r.seasonOfFolder ?? 1)) : null,
      episode: kind === "tv" ? (r.episode?.episode ?? null) : null,
      version: kind === "movie" ? editionOf(r.name, query) : null,
    });
    groups.set(key, group);
  }
  // "The Office S01" from 2005 and its second season from 2006 are one series: the year isn't its.
  return [...groups.values()];
}

export async function readNames(input: unknown): Promise<ReadGroup[]> {
  if (!Array.isArray(input) || input.length === 0) throw new UploadError("Pick some files first");
  if (input.length > MAX_FILES) throw new UploadError(`That's more than ${MAX_FILES} files. Add them in parts`);
  const files = input.map((f: { key?: unknown; path?: unknown }) => ({ key: String(f?.key ?? ""), path: String(f?.path ?? "").slice(0, 1000) }));
  const groups = groupFiles(files);
  const made = await Promise.all(
    groups.map(async (group) => {
      // A season's own year isn't the series' first: looked up with it, then without.
      let match = env.tmdbApiKey ? await findTitle(group.kind, group.query, group.year) : null;
      if (!match && group.kind === "tv" && group.year && env.tmdbApiKey) match = await findTitle("tv", group.query, null);
      return { ...group, match };
    }),
  );
  // Two spellings of one title are one title.
  const byTitle = new Map<string, ReadGroup>();
  for (const group of made) {
    const key = group.match ? `${group.kind}:${group.match.tmdbId}` : `${group.kind}?${group.query}:${group.year}`;
    const same = byTitle.get(key);
    if (same) same.files.push(...group.files);
    else byTitle.set(key, group);
  }
  return [...byTitle.values()];
}

// ---- What's there already ---------------------------------------------------------------------

export type Existing = { fileId: string; label: string | null; driveName: string; sizeBytes: number | null; durationSeconds: number | null; season: number | null; episode: number | null };
export type TitleFacts = {
  title: string;
  year: number | null;
  posterPath: string | null;
  seasons: { season: number; name: string; episodes: { episode: number; name: string }[] }[];
  existing: Existing[];
};

async function seriesInLibrary(tmdbId: string) {
  return (await listChildFolders(env.driveRootFolderId)).find((f) => f.artwork?.tmdbType === "tv" && f.artwork.tmdbId === tmdbId) ?? null;
}

const asExisting = (v: CatalogVideo, label: string | null): Existing => ({
  fileId: v._id, label, driveName: v.driveName, sizeBytes: v.sizeBytes, durationSeconds: v.durationSeconds,
  season: v.episodeArtwork?.season ?? null, episode: v.episodeArtwork?.episode ?? null,
});

/** A title's episodes on TMDb, for the seasons asked for, and the files the library has of it. */
export async function titleFacts(kind: Kind, tmdbId: string, seasons: number[]): Promise<TitleFacts> {
  type Detail = { title?: string; name?: string; release_date?: string; first_air_date?: string; poster_path?: string | null; seasons?: { season_number?: number; name?: string }[] };
  const detail = await tmdbFetch<Detail>(`/${kind}/${tmdbId}`, {});
  if (!detail) throw new UploadError("TMDb isn't answering. Try again in a minute");
  const facts = {
    title: detail.title ?? detail.name ?? "",
    year: Number((detail.release_date || detail.first_air_date || "").slice(0, 4)) || null,
    posterPath: detail.poster_path ?? null,
  };
  if (kind === "movie") {
    const docs = await (await getDb())
      .collection<CatalogVideo>("catalogVideos")
      .find({ "artwork.tmdbType": "movie", "artwork.tmdbId": tmdbId })
      .toArray();
    const labels = versionLabels(docs);
    return { ...facts, seasons: [], existing: docs.map((d, i) => asExisting(d, labels[i] ?? null)) };
  }
  const known = (detail.seasons ?? []).filter((s) => s.season_number != null);
  const [listed, docs] = await Promise.all([
    Promise.all(
      known.map(async (s) => ({
        season: s.season_number!,
        name: s.name || `Season ${s.season_number}`,
        episodes: seasons.includes(s.season_number!)
          ? ((await fetchSeason(tmdbId, s.season_number!)) ?? []).flatMap((e) => (e.episode_number != null ? [{ episode: e.episode_number, name: e.name?.trim() || `Episode ${e.episode_number}` }] : []))
          : [],
      })),
    ),
    (await getDb()).collection<CatalogVideo>("catalogVideos").find({ "episodeArtwork.seriesTmdbId": tmdbId }).toArray(),
  ]);
  return { ...facts, seasons: listed, existing: docs.map((d) => asExisting(d, null)) };
}

// ---- Uploads ----------------------------------------------------------------------------------

export type UploadStatus = "waiting" | "uploading" | "done" | "failed";

type Place = {
  /** The Drive folder the file is in, and the library folder it belongs to. */
  parent: string;
  as: string;
  /** The library's series and season, when it's an episode; `made` ones are ours to name. */
  series?: { id: string; made: string | null };
  season?: { id: string; made: string | null };
};

type UploadDoc = {
  _id: string;
  fileName: string;
  size: number;
  /** The file's own date, so the same one is known when it's picked again after a closed page. */
  modified: number;
  kind: Kind;
  tmdbId: string | null;
  title: string;
  year: number | null;
  season: number | null;
  episode: number | null;
  episodeName: string | null;
  version: string | null;
  replaces: string | null;
  publish: boolean;
  status: UploadStatus;
  error: string | null;
  note: string | null;
  session: { url: string; origin: string } | null;
  place: Place | null;
  driveFileId: string | null;
  by: string;
  createdAt: Date;
  updatedAt: Date;
};

export type Upload = Pick<
  UploadDoc,
  "fileName" | "size" | "modified" | "kind" | "title" | "season" | "episode" | "episodeName" | "version" | "status" | "error" | "note"
> & { id: string; fileId: string | null };

async function collection() {
  return (await getDb()).collection<UploadDoc>("uploads");
}

const shown = (d: UploadDoc): Upload => ({
  id: d._id, fileName: d.fileName, size: d.size, modified: d.modified, kind: d.kind, title: d.title, season: d.season, episode: d.episode,
  episodeName: d.episodeName, version: d.version, status: d.status, error: d.error, note: d.note, fileId: d.driveFileId,
});

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const whole = (v: unknown, min: number, max: number) => (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null);

/** Files whose place an upload took: still in Drive when it isn't ours to remove, never in the
 * library again. */
export async function replacedFileIds(): Promise<Set<string>> {
  const docs = await (await collection()).find({ status: "done", replaces: { $ne: null } }, { projection: { replaces: 1 } }).toArray();
  return new Set(docs.map((d) => d.replaces!));
}

/** Everything unfinished, and what finished in the last day. */
export async function listUploads(): Promise<Upload[]> {
  const docs = await (await collection())
    .find({ $or: [{ status: { $ne: "done" } }, { updatedAt: { $gt: new Date(Date.now() - 24 * 60 * 60 * 1000) } }] })
    .sort({ createdAt: 1, season: 1, episode: 1 })
    .toArray();
  return docs.map(shown);
}

export async function createUploads(input: unknown, by: string): Promise<Upload[]> {
  if (!Array.isArray(input) || input.length === 0) throw new UploadError("Nothing to upload");
  if (input.length > MAX_FILES) throw new UploadError(`That's more than ${MAX_FILES} files. Add them in parts`);
  const now = new Date();
  const docs: UploadDoc[] = [];
  const places = new Set<string>();
  for (const raw of input as Record<string, unknown>[]) {
    const fileName = text(raw?.fileName, 300).replace(/[\\/]/g, "-");
    const size = whole(raw?.size, 1, MAX_BYTES);
    if (!VIDEO_TYPES[fileName.split(".").pop()!.toLowerCase()]) throw new UploadError(`${fileName || "A file"} isn't a video Campfire plays. Use MKV, MP4 or WebM`);
    if (!size) throw new UploadError(`${fileName} is empty`);
    const kind = raw.kind === "tv" ? "tv" : raw.kind === "movie" ? "movie" : null;
    const title = text(raw.title, 200);
    const tmdbId = /^\d{1,10}$/.test(String(raw.tmdbId ?? "")) ? String(raw.tmdbId) : null;
    if (!kind || !title) throw new UploadError(`Say what ${fileName} is first`);
    const season = kind === "tv" ? whole(raw.season, 0, 99) : null;
    const episode = kind === "tv" ? whole(raw.episode, 1, 2000) : null;
    if (kind === "tv" && (season === null || episode === null)) throw new UploadError(`Say which episode ${fileName} is first`);
    if (kind === "tv") {
      const place = `${tmdbId ?? title}:${season}:${episode}`;
      if (places.has(place)) throw new UploadError(`Two files are season ${season}, episode ${episode}. Pick one`);
      places.add(place);
    }
    const replaces = typeof raw.replaces === "string" && raw.replaces ? raw.replaces : null;
    if (replaces && !(await getCatalogVideo(replaces))) throw new UploadError("The file to replace isn't in the library any more. Check again");
    docs.push({
      _id: randomUUID(), fileName, size, modified: Number(raw.modified) || 0, kind, tmdbId, title, year: whole(raw.year, 1870, 2200), season, episode,
      episodeName: text(raw.episodeName, 200) || null, version: kind === "movie" ? text(raw.version, MAX_VERSION_LABEL) || null : null, replaces,
      publish: raw.publish !== false, status: "waiting", error: null, note: null, session: null, place: null, driveFileId: null, by, createdAt: now, updatedAt: now,
    });
  }
  const drive = await driveStatus();
  if (!drive.connected) throw new UploadError(drive.problem ?? "Connect Google Drive in Settings first");
  const needed = docs.reduce((sum, d) => sum + d.size, 0);
  if (drive.free !== null && needed > drive.free) {
    throw new UploadError(`These need ${Math.ceil(needed / 1e9)} GB and your Drive has ${Math.floor(drive.free / 1e9)} GB free`);
  }
  await (await collection()).insertMany(docs);
  return docs.map(shown);
}

async function getUpload(id: string): Promise<UploadDoc> {
  const doc = await (await collection()).findOne({ _id: id });
  if (!doc) throw new UploadError("That upload isn't here any more");
  return doc;
}

const save = async (id: string, set: Partial<UploadDoc>) => (await collection()).updateOne({ _id: id }, { $set: { ...set, updatedAt: new Date() } });

/** A Drive name that says which episode it is, which is what a scan goes by. */
export function driveNameFor(doc: Pick<UploadDoc, "fileName" | "kind" | "season" | "episode">): string {
  if (doc.kind === "movie") return doc.fileName;
  const says = parseEpisodeNumber(doc.fileName);
  if (says && says.episode === doc.episode && (says.season ?? doc.season) === doc.season) return doc.fileName;
  const two = (n: number) => String(n).padStart(2, "0");
  // What it said before mustn't be read instead.
  const rest = doc.fileName.replace(/\.[^.]+$/, "").replace(/\bbonus\b/gi, "").replace(/\bS\d{1,2}\s*[-._ ]*E?\d{1,3}\b|\bE\d{1,3}\b|\b\d{1,2}x\d{2,3}\b/gi, "").replace(/\s+/g, " ").trim();
  return `S${two(doc.season!)}E${two(doc.episode!)}${rest ? ` ${rest}` : ""}.${doc.fileName.split(".").pop()}`;
}

// One at a time: two episodes of a new series mustn't make its folder twice.
let placing: Promise<unknown> = Promise.resolve();

async function place(doc: UploadDoc): Promise<Place> {
  const root = await uploadFolder();
  if (doc.kind === "movie") return { parent: root, as: env.driveRootFolderId };
  const value = doc.tmdbId ? `tv:${doc.tmdbId}` : `name:${normaliseTitle(doc.title)}`.slice(0, 80);
  const folderFor = async (parent: string, key: string, value: string, name: string, library: string | null) => {
    const found = await findFolder(parent, key, value);
    // It stands for the library's own, unless it is that one.
    const as = library && library !== found?.id ? library : null;
    if (!found) return { id: await makeFolder(name, parent, { [key]: value, ...(as ? { campfireAs: as } : {}) }), as };
    if ((found.properties?.campfireAs ?? null) !== as) await setProperties(found.id, { campfireAs: as });
    return { id: found.id, as };
  };

  const inLibrary = doc.tmdbId ? await seriesInLibrary(doc.tmdbId) : null;
  const series = await folderFor(root, "campfireTitle", value, doc.year ? `${doc.title} (${doc.year})` : doc.title, inLibrary?._id ?? null);
  const seriesId = series.as ?? series.id;
  let season = (await listChildFolders(seriesId)).find((f) => (f.tmdbSeason ?? guessSeasonNumber(f.title, f.driveName)) === doc.season)?._id ?? null;
  // A series whose episodes are straight in its folder takes more of the same season there.
  if (!season && inLibrary && (await listVideosByParent(seriesId)).some((v) => (v.episodeArtwork?.season ?? 1) === doc.season)) season = seriesId;
  const folder = await folderFor(series.id, "campfireSeason", String(doc.season), doc.season === 0 ? "Specials" : `Season ${doc.season}`, season);
  return {
    parent: folder.id,
    as: folder.as ?? folder.id,
    series: { id: seriesId, made: series.as ? null : series.id },
    season: { id: folder.as ?? folder.id, made: folder.as ? null : folder.id },
  };
}

/** Opens the upload, or the one it had: where to send the bytes, and how many are there already. */
export async function startUpload(id: string, origin: string): Promise<{ url: string; received: number }> {
  const doc = await getUpload(id);
  if (doc.status === "done") throw new UploadError("That one's uploaded already");
  if (doc.session && doc.session.origin === origin) {
    const state = await sessionState(doc.session.url, doc.size);
    if (state) {
      await save(id, { status: "uploading", error: null });
      return { url: doc.session.url, received: state.received };
    }
  }
  const mine = placing.catch(() => {}).then(() => place(doc));
  placing = mine;
  const where = await mine;
  const mimeType = VIDEO_TYPES[doc.fileName.split(".").pop()!.toLowerCase()]!;
  const url = await openSession({ name: driveNameFor(doc), mimeType, size: doc.size, parent: where.parent }, origin);
  await save(id, { session: { url, origin }, place: where, status: "uploading", error: null, driveFileId: null });
  return { url, received: 0 };
}

/** How many bytes Drive has: the browser isn't shown that by Google. */
export async function uploadPosition(id: string): Promise<{ received: number; done: boolean }> {
  const doc = await getUpload(id);
  const state = doc.session && (await sessionState(doc.session.url, doc.size));
  if (!state) throw new UploadError("Google dropped this upload. It starts again from the beginning");
  return { received: state.received, done: state.fileId !== null };
}

export async function failUpload(id: string, message: string): Promise<void> {
  await save(id, { status: "failed", error: text(message, 300) || "It stopped" });
}

const finishing = new Map<string, Promise<Upload>>();

/** Everything's been sent: compares what Drive has with what was read, and puts it in the library. */
export function finishUpload(id: string, md5: unknown): Promise<Upload> {
  let run = finishing.get(id);
  if (!run) {
    run = finish(id, String(md5 ?? "")).finally(() => finishing.delete(id));
    finishing.set(id, run);
  }
  return run;
}

async function finish(id: string, md5: string): Promise<Upload> {
  const doc = await getUpload(id);
  if (doc.status === "done") return shown(doc);
  if (!/^[0-9a-f]{32}$/.test(md5)) throw new UploadError("The check of the file is missing");
  const state = doc.session && (await sessionState(doc.session.url, doc.size));
  if (!state?.fileId || !doc.place) throw new UploadError("The file isn't all there yet");
  const fileId = state.fileId;
  const saved = await savedFile(fileId);
  if (saved.size !== doc.size || saved.md5 !== md5) {
    await trashLibraryFile(fileId).catch(() => {});
    const error = "What arrived isn't the same as your file, so it was thrown away. Upload it again";
    await save(id, { status: "failed", error, session: null });
    throw new UploadError(error);
  }
  // The folder is shared with the account the library's read by; a new file can take a moment.
  for (let i = 1; i <= 8 && !(await getFileMeta(fileId).catch(() => null)); i++) await new Promise((r) => setTimeout(r, i * 500));

  const note = await addToLibrary({ ...doc, driveFileId: fileId }, saved);
  await save(id, { status: "done", driveFileId: fileId, session: null, error: null, note });
  queueTrackReads([fileId]);
  queueStaleEdges().catch((error) => console.error("Reading file starts failed to start:", error));
  return shown(await getUpload(id));
}

/** Names it, matches it, publishes it. Returns something the admin should know, if there is. */
async function addToLibrary(doc: UploadDoc, saved: { name: string; mimeType: string; size: number }): Promise<string | null> {
  const fileId = doc.driveFileId!;
  const where = doc.place!;
  const link = (type: Kind) => `https://www.themoviedb.org/${type}/${doc.tmdbId}`;
  // A match that fails now is made by the next scan; the file is safe either way.
  const attempt = (work: Promise<unknown>) => work.catch((error) => console.error(`[uploads] ${doc.fileName}:`, error instanceof Error ? error.message : error));

  if (where.series?.made) {
    await upsertScannedFolder({ folderId: where.series.made, parentFolderId: env.driveRootFolderId, driveName: doc.year ? `${doc.title} (${doc.year})` : doc.title });
    if (doc.tmdbId && !(await getCatalogFolder(where.series.made))?.artwork) await attempt(setArtworkFromLink("folder", where.series.made, link("tv")));
    await settleUploadedFolder(where.series.made, doc.title, doc.by, doc.publish);
  }
  if (where.season?.made) {
    const name = doc.season === 0 ? "Specials" : `Season ${doc.season}`;
    await upsertScannedFolder({ folderId: where.season.made, parentFolderId: where.series!.id, driveName: name });
    await (await getDb()).collection<{ _id: string }>("catalogFolders").updateOne({ _id: where.season.made }, { $set: { tmdbSeason: doc.season } });
    await settleUploadedFolder(where.season.made, name, doc.by, doc.publish);
  }

  await upsertScannedVideo({ fileId, parentFolderId: where.as, driveName: saved.name, mimeType: saved.mimeType, sizeBytes: saved.size, durationSeconds: null });
  const replaced = doc.replaces && doc.replaces !== fileId ? await getCatalogVideo(doc.replaces) : null;
  if (replaced) await takeOverVideo(replaced._id, fileId);

  if (doc.kind === "movie") {
    if (doc.tmdbId) await attempt(setArtworkFromLink("video", fileId, link("movie")));
    await settleUploadedVideo(fileId, doc.title, doc.by, doc.publish);
    if (doc.version) await setVersion((await getCatalogVideo(fileId))!, { label: doc.version });
  } else {
    await (await getDb()).collection<{ _id: string }>("catalogVideos").updateOne({ _id: fileId, episodeOrder: null }, { $set: { episodeOrder: doc.episode } });
    if (replaced) await removeReplaced(replaced._id, fileId);
    if (doc.tmdbId) await attempt(matchEpisodesForSeries(where.series!.id));
    const name = (await getCatalogVideo(fileId))?.episodeArtwork?.name ?? doc.episodeName ?? `Episode ${doc.episode}`;
    await settleUploadedVideo(fileId, name, doc.by, doc.publish);
  }

  let note: string | null = null;
  if (replaced) {
    if (doc.kind === "movie") await removeReplaced(replaced._id, fileId);
    // Last: everything's moved to the new one, which has been compared.
    const gone = await trashLibraryFile(replaced._id).then(() => true, () => false);
    if (!gone) note = `Campfire can't remove the old file from Drive. Delete ${replaced.driveName} there yourself to get the space back`;
  }
  if (doc.publish && (await hidden(where))) note = [note, "This series or season is hidden, so viewers won't see it until you publish it"].filter(Boolean).join(". ");
  return note;
}

async function hidden(where: Place): Promise<boolean> {
  const folders = await Promise.all([where.series?.id, where.season?.id].map((id) => (id ? getCatalogFolder(id) : null)));
  return folders.some((f) => f && f.status !== "published");
}

/** The old file's out of the library; everyone's place in it is now a place in the new one. */
async function removeReplaced(oldId: string, newId: string): Promise<void> {
  await Promise.all([
    moveProgress(oldId, newId),
    moveSubtitleSets(oldId, newId),
    endWatchPartiesForFile(oldId),
    rm(join(env.renditionsDir, oldId), { recursive: true, force: true }),
  ]);
  await deleteVideosByIds([oldId]);
}

/** Takes one off the list; whatever reached Drive goes with it. */
export async function cancelUpload(id: string): Promise<void> {
  const doc = await getUpload(id);
  // A finished one stays noted, or the file it replaced would come back with the next scan.
  if (doc.status === "done") return;
  if (doc.session) {
    const state = await sessionState(doc.session.url, doc.size).catch(() => null);
    if (state?.fileId) await trashLibraryFile(state.fileId).catch(() => {});
    else await dropSession(doc.session.url);
  }
  await (await collection()).deleteOne({ _id: id });
}
