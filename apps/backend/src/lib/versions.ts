import type { CatalogVideo } from "./catalogVideos";
import { editionOf, FILE_TRAITS } from "./editions";
import { getDb } from "./mongodb";

/**
 * Versions of one film: the cinema release and the streaming one, an extended cut, cuts A and B.
 * Each is a file of its own in the library, matched to the same film on TMDb (a title's identity,
 * lib/tmdbRef.ts), and that match is all that makes them versions of each other. A viewer sees the
 * film once; its versions are choices of where to play it from ("Drive · Extended"), each with its
 * own saved place, since they run to different lengths.
 *
 * What a version is called: an admin's own name for it (`versionLabel`), else what the file's name
 * says (lib/editions.ts), else whatever tells it from the others.
 */
export type VersionFields = {
  /** An admin's name for this version of the film; null or absent goes by the file's name. */
  versionLabel?: string | null;
  /** The version that plays when none is picked; set on one of a film's at most. */
  mainVersion?: boolean;
};

/** The library's own files among the sources (lib/videoSources.ts, which needs this module). */
const DRIVE_ID = "drive";

type VersionDoc = Pick<CatalogVideo, "_id" | "driveName" | "title" | "createdAt" | "artwork" | "versionLabel" | "mainVersion">;

export type FilmVersion = { id: string; label: string };

/** "movie:603" for a film; null for anything that has no versions. */
export function filmKey(doc: Pick<CatalogVideo, "artwork">): string | null {
  return doc.artwork?.tmdbType === "movie" ? `movie:${doc.artwork.tmdbId}` : null;
}

/** What this file says its version is, by itself; null when it doesn't. */
export function ownLabel(doc: VersionDoc): string | null {
  const film = doc.artwork?.title;
  return doc.versionLabel?.trim() || editionOf(doc.driveName, film) || editionOf(doc.title, film);
}

/** A film's versions as they're listed: the admin's main one first, then the plain release, then as
 * they were added. The first is what plays when none is picked. */
export function sortVersions<T extends VersionDoc>(docs: T[]): T[] {
  const rank = (d: T) => (d.mainVersion ? 0 : ownLabel(d) === null ? 1 : 2);
  const added = (d: T) => new Date(d.createdAt ?? 0).getTime();
  return [...docs].sort((a, b) => rank(a) - rank(b) || added(a) - added(b) || (a._id < b._id ? -1 : 1));
}

/** Something different to call each of these files, from their names; failing that, numbers. */
function tellApart(docs: VersionDoc[]): string[] {
  for (const trait of FILE_TRAITS) {
    const values = docs.map((d) => trait(d.driveName));
    if (values.every((v) => v !== null) && new Set(values).size === docs.length) return values as string[];
  }
  return docs.map((_, i) => String(i + 1));
}

/** Every version's name, in the order given. No two are the same. A film with one file has a name
 * for it only when the file has one ("Extended"). */
export function versionLabels(docs: VersionDoc[]): (string | null)[] {
  const labels = docs.map(ownLabel);
  if (docs.length < 2) return labels;
  const plain = docs.filter((_, i) => labels[i] === null);
  const apart = plain.length > 1 ? tellApart(plain) : [];
  const named = docs.map((d, i) => {
    if (labels[i] !== null) return labels[i];
    if (plain.length === 1) return "Original";
    const value = apart[plain.indexOf(d)];
    return /^\d+$/.test(value) ? `Version ${value}` : value;
  });
  // Two "Extended"s: told apart the same way.
  return named.map((label, i) => {
    const same = docs.filter((_, j) => named[j]!.toLowerCase() === label!.toLowerCase());
    return same.length > 1 ? `${label} · ${tellApart(same)[same.indexOf(docs[i])]}` : label;
  });
}

/** One entry per film, its versions in order, where the first of them stood; everything else is
 * alone in its own. */
export function groupVersions<T extends VersionDoc>(docs: T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const doc of docs) {
    const key = filmKey(doc) ?? `video:${doc._id}`;
    const group = groups.get(key);
    if (group) group.push(doc);
    else groups.set(key, [doc]);
  }
  return [...groups.values()].map((group) => (group.length > 1 ? sortVersions(group) : group));
}

/** A film's published versions in order, by its TMDb id. `also` is one to count in whatever its
 * status: the admin looking at a version that isn't out yet. */
export async function filmVersions(tmdbId: string, also?: CatalogVideo): Promise<CatalogVideo[]> {
  const docs = await (await getDb())
    .collection<CatalogVideo>("catalogVideos")
    .find({ status: "published", "artwork.tmdbType": "movie", "artwork.tmdbId": tmdbId })
    .toArray();
  if (also && !docs.some((d) => d._id === also._id)) docs.push(also);
  return sortVersions(docs);
}

/** The versions of the film this video is, itself among them; just itself when it isn't a film. */
export async function versionsOf(video: CatalogVideo): Promise<{ docs: CatalogVideo[]; labels: (string | null)[] }> {
  const docs = filmKey(video) ? await filmVersions(video.artwork!.tmdbId, video) : [video];
  return { docs, labels: versionLabels(docs) };
}

/** Where a viewer plays from, with the library's own files listed one version at a time: "Drive"
 * becomes "Drive · Original", "Drive · Extended", each with the file it is. The one being watched,
 * if any, stays "drive". */
export function withVersions<S extends { id: string; name: string }>(
  sources: S[],
  versions: { docs: Pick<CatalogVideo, "_id">[]; labels: (string | null)[] },
  watching?: string,
): (S | { id: string; name: string; fileId: string })[] {
  if (versions.docs.length === 0 || (versions.docs.length === 1 && versions.labels[0] === null)) return sources;
  return sources.flatMap((source): (S | { id: string; name: string; fileId: string })[] =>
    source.id !== DRIVE_ID
      ? [source]
      : versions.docs.map((doc, i) => ({
          id: doc._id === watching ? DRIVE_ID : `${DRIVE_ID}:${doc._id}`,
          name: [source.name, versions.labels[i]].filter(Boolean).join(" · "),
          fileId: doc._id,
        })),
  );
}

export const MAX_VERSION_LABEL = 40;

/** An admin's name for a version ("" goes back to the file's own), and whether it's the main one. */
export async function setVersion(video: CatalogVideo, change: { label?: string; main?: boolean }): Promise<void> {
  const col = (await getDb()).collection<CatalogVideo>("catalogVideos");
  const set: Partial<CatalogVideo> = { updatedAt: new Date() };
  if (change.label !== undefined) set.versionLabel = change.label.trim() || null;
  if (change.main !== undefined) set.mainVersion = change.main;
  if (change.main && filmKey(video)) {
    await col.updateMany(
      { _id: { $ne: video._id }, mainVersion: true, "artwork.tmdbType": "movie", "artwork.tmdbId": video.artwork!.tmdbId },
      { $set: { mainVersion: false } },
    );
  }
  await col.updateOne({ _id: video._id }, { $set: set });
}
