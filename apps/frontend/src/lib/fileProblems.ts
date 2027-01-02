import type { FileProblem } from "./types";

/** What the server found wrong with a file (backend lib/driveEdges.ts), in words for the admin. */
export const FILE_PROBLEMS: Record<FileProblem, { label: string; detail: string }> = {
  "cut-short": {
    label: "The file is cut short",
    detail:
      "It was probably interrupted while downloading or uploading: the end is missing, and resuming or skipping ahead is slow. Replace it in Drive with a complete copy, then scan.",
  },
  "no-index": {
    label: "The file has no index",
    detail:
      "It plays from the start, but resuming or skipping ahead has to read everything before that point. Replace it in Drive with a copy that has one, then scan.",
  },
};
