import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiDelete, apiGet, apiPost } from "../lib/api";
import type { LibraryResponse, FolderResponse, LanguageOption, VideoResponse } from "../lib/types";

export function useLibrary() {
  return useQuery({ queryKey: ["library"], queryFn: () => apiGet<LibraryResponse>("/api/library?titles=1&versions=1") });
}

/** Takes a video off Continue watching (its saved place goes). Gone from the row at once. */
export function useRemoveFromContinueWatching() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fileId: string) => apiDelete(`/api/progress/${encodeURIComponent(fileId)}`),
    onMutate: async (fileId) => {
      await queryClient.cancelQueries({ queryKey: ["library"] });
      const before = queryClient.getQueryData<LibraryResponse>(["library"]);
      if (before) {
        queryClient.setQueryData<LibraryResponse>(["library"], {
          ...before,
          continueWatching: before.continueWatching.filter((e) => e.progress.fileId !== fileId),
        });
      }
      return { before };
    },
    onError: (_error, _fileId, context) => {
      if (context?.before) queryClient.setQueryData(["library"], context.before);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["library"] }),
  });
}

export function useFolder(folderId: string, season: string | null) {
  return useQuery({
    queryKey: ["folder", folderId, season],
    queryFn: () =>
      apiGet<FolderResponse>(`/api/folder/${folderId}${season ? `?season=${encodeURIComponent(season)}` : ""}`),
  });
}

export function useVideo(fileId: string) {
  return useQuery({
    queryKey: ["video", fileId],
    // `all`: how to play from every source, not only the ones known to have it. `versions`: a film's
    // other versions among them.
    queryFn: () => apiGet<VideoResponse>(`/api/video/${encodeURIComponent(fileId)}?all=1&versions=1`),
  });
}

/** Languages to offer in pickers: the common ones plus every language found in the library. */
export function useLanguageOptions() {
  return useQuery({
    queryKey: ["languages"],
    queryFn: () => apiGet<{ languages: LanguageOption[] }>("/api/languages").then((r) => r.languages),
    staleTime: 5 * 60 * 1000,
  });
}

export function useSaveProgress() {
  return useMutation({
    mutationFn: (input: {
      fileId: string;
      parentFolderId: string;
      positionSeconds: number;
      durationSeconds: number;
    }) => apiPost("/api/progress", input),
  });
}

/** Invalidates every query that a publish/unpublish/curate action could affect — the public
 * library, the specific folder, and admin catalog views — rather than a blunt refetch-everything,
 * so a save on one video doesn't cause unrelated pages to refetch. */
export function useInvalidateCatalog() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: ["library"] });
    queryClient.invalidateQueries({ queryKey: ["folder"] });
    queryClient.invalidateQueries({ queryKey: ["admin-overview"] });
    queryClient.invalidateQueries({ queryKey: ["admin-folder"] });
    queryClient.invalidateQueries({ queryKey: ["admin-video"] });
  };
}
