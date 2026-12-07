import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPut } from "./api";
import type { ExploreItem } from "./explore";
import type { TitleRef } from "./opinions";

/** My list: titles saved to watch later (backend lib/watchlist.ts). Read whole, so any button can
 * look its own title up. */
export type SavedTitle = ExploreItem & { savedAt: string };

const KEY = ["watchlist"];
const keyOf = (ref: TitleRef) => `${ref.type}:${ref.id}`;

export function useWatchlist() {
  return useQuery({
    queryKey: KEY,
    queryFn: () => apiGet<{ items: SavedTitle[] }>("/api/watchlist").then((r) => r.items),
    staleTime: 60_000,
  });
}

/** Whether a title is on the viewer's list (false until the list is known). */
export function useIsSaved(ref: TitleRef | null | undefined): boolean {
  const { data } = useWatchlist();
  const key = ref ? keyOf(ref) : null;
  return useMemo(() => !!key && !!data?.some((t) => `${t.tmdbType}:${t.tmdbId}` === key), [data, key]);
}

/** Shown as saved right away, and put back if the server doesn't take it. */
export function useSetSaved(ref: TitleRef) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: KEY,
    mutationFn: (saved: boolean) => apiPut(`/api/watchlist/${ref.type}/${ref.id}`, { saved }),
    scope: { id: `watchlist-${keyOf(ref)}` },
    onMutate: async (saved) => {
      await queryClient.cancelQueries({ queryKey: KEY });
      const before = queryClient.getQueryData<SavedTitle[]>(KEY);
      const rest = (before ?? []).filter((t) => `${t.tmdbType}:${t.tmdbId}` !== keyOf(ref));
      // Until the server sends the card back, a bare entry is enough for the button to read as on.
      const placeholder: SavedTitle = {
        tmdbType: ref.type,
        tmdbId: ref.id,
        title: "",
        year: null,
        rating: null,
        genres: [],
        overview: null,
        posterUrl: null,
        backdropUrl: null,
        services: [],
        inLibrary: null,
        savedAt: new Date().toISOString(),
      };
      queryClient.setQueryData<SavedTitle[]>(KEY, saved ? [placeholder, ...rest] : rest);
      return { before };
    },
    onError: (_error, _saved, context) => queryClient.setQueryData(KEY, context?.before),
    onSettled: () => {
      if (queryClient.isMutating({ mutationKey: KEY }) > 1) return;
      queryClient.invalidateQueries({ queryKey: KEY });
      queryClient.invalidateQueries({ queryKey: ["for-you"] });
    },
  });
}
