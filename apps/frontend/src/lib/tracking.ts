import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiDelete, apiGet, apiPost, apiPostText, apiPut } from "./api";
import type { ExploreItem } from "./explore";
import type { TitleRef } from "./opinions";

/** Watching elsewhere: what the viewer is watching on other services, kept by hand (backend
 * lib/tracking.ts). Read whole, so a title's panel can look itself up. */
export type Spot = { season: number; episode: number };
export type TrackedTitle = ExploreItem & {
  service: string | null;
  /** The last episode watched; both null when not started, episode alone null for "in season N". */
  season: number | null;
  episode: number | null;
  next: Spot | null;
  caughtUp: boolean;
  /** Where they stopped partway, when that's known (from Trakt): the episode — nulls for a film —
   * and how far through it, in percent. Absent from an older backend. */
  paused?: { season: number | null; episode: number | null; percent: number; at: string } | null;
  updatedAt: string;
};
export type TrackChange = { service?: string | null; season?: number | null; episode?: number | null };
export type NetflixImport = {
  rows: number;
  films: { matched: number; unmatched: string[] };
  series: { matched: number; unmatched: string[] };
};

const KEY = ["tracking"];

export function useTracking() {
  return useQuery({
    queryKey: KEY,
    queryFn: () => apiGet<{ items: TrackedTitle[] }>("/api/tracking").then((r) => r.items),
    staleTime: 60_000,
  });
}

/** The viewer's tracking of a title; undefined when there's none, or it isn't known yet. */
export function useTracked(ref: TitleRef | null | undefined): TrackedTitle | undefined {
  const { data } = useTracking();
  const key = ref ? `${ref.type}:${ref.id}` : null;
  return useMemo(() => (key ? data?.find((t) => `${t.tmdbType}:${t.tmdbId}` === key) : undefined), [data, key]);
}

/** Start tracking or move the spot, one more episode, and stop. Each rereads the list after. */
export function useTrackingActions(ref: TitleRef) {
  const queryClient = useQueryClient();
  const done = () => {
    queryClient.invalidateQueries({ queryKey: KEY });
    queryClient.invalidateQueries({ queryKey: ["for-you"] });
  };
  const path = `/api/tracking/${ref.type}/${ref.id}`;
  return {
    set: useMutation({ mutationFn: (change: TrackChange) => apiPut(path, change), onSuccess: done }),
    next: useMutation({ mutationFn: () => apiPost<Spot>(`${path}/next`), onSuccess: done }),
    stop: useMutation({ mutationFn: () => apiDelete(path), onSuccess: done }),
  };
}

/** Sends a Netflix viewing-history file's text; the answer says what was matched. */
export function useNetflixImport() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (csv: string) => apiPostText<NetflixImport>("/api/tracking/import/netflix", csv),
    onSuccess: () => {
      for (const key of [KEY, ["opinions"], ["for-you"], ["library"]]) queryClient.invalidateQueries({ queryKey: key });
    },
  });
}

export const spotLabel = (spot: Spot) => `S${spot.season} E${spot.episode}`;

/** Where a tracked title is up to, in a few words. */
export function trackedLine(t: Pick<TrackedTitle, "tmdbType" | "season" | "episode" | "next" | "caughtUp" | "paused">): string {
  // Stopped partway through something: that's where to carry on.
  if (t.paused) {
    const through = `${t.paused.percent}% through`;
    return t.paused.season !== null && t.paused.episode !== null
      ? `${spotLabel({ season: t.paused.season, episode: t.paused.episode })}, ${through}`
      : through;
  }
  if (t.tmdbType === "movie") return "Watching";
  if (t.caughtUp) return "Caught up";
  if (t.next) return t.season === null ? `Start with ${spotLabel(t.next)}` : `Next: ${spotLabel(t.next)}`;
  return t.season !== null ? `In season ${t.season}` : "Watching";
}
