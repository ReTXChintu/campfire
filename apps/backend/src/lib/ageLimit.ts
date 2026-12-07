import type { RequestHandler } from "express";
import { env } from "../config/env";
import { getCatalogFolder } from "./catalogFolders";
import { getCatalogVideo } from "./catalogVideos";
import { rawDetail, type TmdbType } from "./explore";
import { parseTitleId } from "./tmdbRef";

/**
 * Kids mode: an age limit on an account. With one set, the account sees only titles whose age
 * certificate fits — and since a title with no certificate could be anything, only titles that
 * have one. All of it is enforced here on the server, because three clients share these routes:
 *
 *  - the library is cut down to what fits (lists, pages, playback, the media token);
 *  - a title on TMDb opens and plays only when its certificate fits;
 *  - browsing TMDb at large (Home's feed, Explore, TMDb search, suggestions from outside the
 *    library) is off, since TMDb's lists don't carry certificates to filter by.
 *
 * The limit is `ageLimit` on the user (`null`/absent: none), set with the account's password
 * (routes/auth.ts) so that whoever is using a limited account can't lift it. `requireAuth` puts it
 * on `req.authUser`.
 */
export const AGE_LIMITS = [7, 12, 15] as const;
export type AgeLimit = (typeof AGE_LIMITS)[number];

export function isAgeLimit(value: unknown): value is AgeLimit {
  return AGE_LIMITS.includes(value as AgeLimit);
}

/** The youngest age each certificate is meant for. India's first (what the library stores when it
 * can), then the US and UK ones TMDb falls back to. */
const CERTIFICATE_AGES: Record<string, number> = {
  // India (CBFC, old and new styles)
  U: 0, "U/A 7+": 7, "UA 7+": 7, "UA7+": 7, "U/A": 12, UA: 12, "U/A 13+": 13, "UA 13+": 13, "UA13+": 13,
  "U/A 16+": 16, "UA 16+": 16, "UA16+": 16, A: 18, S: 18,
  // US films and television
  G: 0, PG: 8, "PG-13": 13, R: 17, "NC-17": 18, NR: 18,
  "TV-Y": 0, "TV-Y7": 7, "TV-G": 0, "TV-PG": 10, "TV-14": 14, "TV-MA": 17,
  // UK
  "12": 12, "12A": 12, "15": 15, "18": 18, R18: 18,
  // Plain ages, as some countries' ratings and Indian streaming labels are written
  "7+": 7, "13+": 13, "16+": 16, "18+": 18, ALL: 0,
};

/** The age a certificate is for; null when it has none or it isn't one of the known ones. */
export function ageOfCertificate(certificate: string | null | undefined): number | null {
  if (!certificate) return null;
  const key = certificate.trim().toUpperCase().replace(/\s+/g, " ");
  return CERTIFICATE_AGES[key] ?? CERTIFICATE_AGES[key.replace(/ /g, "")] ?? null;
}

/** Whether an account with this limit may see a title with this certificate. */
export function allows(limit: number | null | undefined, certificate: string | null | undefined): boolean {
  if (limit == null) return true;
  const age = ageOfCertificate(certificate);
  return age !== null && age <= limit;
}

// ---- The library ------------------------------------------------------------------------------------

/** The certificate of the top-level title a library item belongs to (a series' episodes and
 * seasons go by their series). Null when it has none, or the item doesn't exist. */
export async function libraryCertificate(kind: "folder" | "video", id: string): Promise<string | null> {
  let doc: { parentFolderId: string; artwork?: { certificate?: string | null } | null } | null =
    kind === "video" ? await getCatalogVideo(id) : await getCatalogFolder(id);
  for (let depth = 0; doc && depth < 8; depth++) {
    if (doc.parentFolderId === env.driveRootFolderId) return doc.artwork?.certificate ?? null;
    doc = await getCatalogFolder(doc.parentFolderId);
  }
  return null;
}

// ---- Titles on TMDb -----------------------------------------------------------------------------------

const COUNTRIES = ["IN", "US", "GB"];

type Rated = {
  release_dates?: { results?: { iso_3166_1: string; release_dates?: { certification?: string }[] }[] };
  content_ratings?: { results?: { iso_3166_1: string; rating?: string }[] };
};

/** A TMDb title's certificate: India's, else the US's, else the UK's. Null when it has none. */
export async function tmdbCertificate(type: TmdbType, tmdbId: string): Promise<string | null> {
  const raw = (await rawDetail(type, tmdbId)) as Rated | null;
  if (!raw) return null;
  for (const country of COUNTRIES) {
    const film = raw.release_dates?.results?.find((r) => r.iso_3166_1 === country);
    const fromFilm = film?.release_dates?.map((r) => r.certification?.trim()).find((c) => c);
    if (fromFilm) return fromFilm;
    const series = raw.content_ratings?.results?.find((r) => r.iso_3166_1 === country)?.rating?.trim();
    if (series) return series;
  }
  return null;
}

/** Whether an account with this limit may see a film or series on TMDb. */
export async function tmdbAllowed(limit: number | null | undefined, type: TmdbType, tmdbId: string): Promise<boolean> {
  return limit == null || allows(limit, await tmdbCertificate(type, tmdbId));
}

/** Whether an account with this limit may play a video: a library file, or a title's id (`tmdb:…`). */
export async function videoAllowed(limit: number | null | undefined, fileId: string): Promise<boolean> {
  if (limit == null) return true;
  const title = parseTitleId(fileId);
  return title ? tmdbAllowed(limit, title.type, title.id) : allows(limit, await libraryCertificate("video", fileId));
}

// ---- Routes -------------------------------------------------------------------------------------------

export const AGE_LIMITED = { error: "This account has an age limit, so that isn't available on it.", ageLimited: true };

/** After requireAuth: refuses an account with an age limit (for the parts that browse all of TMDb). */
export const requireNoAgeLimit: RequestHandler = (req, res, next) => {
  if (req.authUser?.ageLimit != null) {
    res.status(403).json(AGE_LIMITED);
    return;
  }
  next();
};
