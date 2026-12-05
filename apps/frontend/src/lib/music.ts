import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { apiGet } from "./api";

/** Music (backend lib/music.ts): Apple's charts and catalogue in India with 30-second previews, and
 * full tracks from independent artists on Audius. */

export type MusicTrack = {
  id: string;
  source: "apple" | "audius";
  title: string;
  artist: string;
  artistId: string | null;
  album: string | null;
  albumId: string | null;
  artworkUrl: string | null;
  streamUrl: string | null;
  /** A whole track (Audius); otherwise a 30-second preview. */
  full: boolean;
  durationMs: number | null;
  year: number | null;
  genre: string | null;
  explicit: boolean;
  /** Where it's listened to in full: Apple Music, or its Audius page. */
  url: string | null;
};

export type MusicAlbum = {
  id: string;
  title: string;
  artist: string;
  artistId: string | null;
  artworkUrl: string | null;
  year: number | null;
  trackCount: number | null;
  genre: string | null;
  url: string | null;
};

export type MusicArtist = { id: string; name: string; genre: string | null; artworkUrl: string | null; url: string | null };

export type MusicSection =
  | { id: string; title: string; kind: "tracks"; look: "rank" | "cards"; tracks: MusicTrack[] }
  | { id: string; title: string; kind: "albums"; albums: MusicAlbum[] };

type MusicHome = { sections: MusicSection[]; building: boolean };
type MusicSearch = { tracks: MusicTrack[]; albums: MusicAlbum[]; artists: MusicArtist[]; full: MusicTrack[]; failed: boolean };

const STALE_MS = 30 * 60_000;

export function useMusicHome() {
  return useQuery({
    queryKey: ["music-home"],
    queryFn: () => apiGet<MusicHome>("/api/music"),
    staleTime: STALE_MS,
    // While it's being made, its sections arrive one by one.
    refetchInterval: (q) => (q.state.data?.building ? 8000 : false),
  });
}

export function useMusicSearch(query: string) {
  return useQuery({
    queryKey: ["music-search", query],
    queryFn: () => apiGet<MusicSearch>(`/api/music/search?q=${encodeURIComponent(query)}`),
    enabled: query.length >= 2,
    staleTime: STALE_MS,
    placeholderData: keepPreviousData,
  });
}

export function useMusicAlbum(id: string) {
  return useQuery({
    queryKey: ["music-album", id],
    queryFn: () => apiGet<{ album: MusicAlbum; tracks: MusicTrack[] }>(`/api/music/album/${id}`),
    staleTime: STALE_MS,
    retry: false,
  });
}

export function useMusicArtist(id: string) {
  return useQuery({
    queryKey: ["music-artist", id],
    queryFn: () => apiGet<{ artist: MusicArtist; tracks: MusicTrack[]; albums: MusicAlbum[] }>(`/api/music/artist/${id}`),
    staleTime: STALE_MS,
    retry: false,
  });
}

/** 3:41 */
export function trackTime(ms: number | null): string {
  if (!ms || ms < 0) return "";
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Apple's artwork in another size (its addresses take any). */
export const artworkAt = (url: string | null, size: number) => url?.replace(/\/\d+x\d+bb\./, `/${size}x${size}bb.`) ?? null;
