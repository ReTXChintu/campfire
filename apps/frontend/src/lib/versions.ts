import type { ViewerSource } from "./types";

/** Versions of one film (backend lib/versions.ts): the cinema release, an extended cut, cuts A and B.
 * Each is a file of its own with its own saved place, and among the sources it's a choice with the
 * `fileId` to watch. The one being watched is plain "drive". */

/** Another version of the film than the one being watched, when that's what this choice is. */
export function otherVersion(sources: ViewerSource[], id: string, watching: string): string | null {
  const fileId = sources.find((s) => s.id === id)?.fileId;
  return fileId && fileId !== watching ? fileId : null;
}

/** Watching a version, from the library's own file of it. */
export const versionHref = (fileId: string) => `/watch/${fileId}?source=drive`;

/** "Weapons (Extended)"; the title alone when it already says so. */
export function titleWithVersion(title: string, version: string | null | undefined): string {
  return !version || title.toLowerCase().includes(version.toLowerCase()) ? title : `${title} (${version})`;
}
