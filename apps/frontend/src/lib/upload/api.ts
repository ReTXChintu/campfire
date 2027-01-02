import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { API_URL, apiDelete, apiGet, apiPost, apiPut } from "../api";

/** Uploading from admin, as the backend has it (lib/uploadDrive.ts, lib/uploads.ts). */

export type DriveStatus = {
  clientId: string | null;
  connected: boolean;
  account: string | null;
  folder: string | null;
  free: number | null;
  total: number | null;
  problem: string | null;
};
export type Kind = "movie" | "tv";
export type FoundTitle = { tmdbType: Kind; tmdbId: string; title: string; year: number | null; posterPath: string | null };
export type ReadGroup = {
  kind: Kind;
  query: string;
  year: number | null;
  match: FoundTitle | null;
  files: { key: string; season: number | null; episode: number | null; version: string | null }[];
};
export type Existing = {
  fileId: string;
  label: string | null;
  driveName: string;
  sizeBytes: number | null;
  durationSeconds: number | null;
  season: number | null;
  episode: number | null;
};
export type TitleFacts = {
  title: string;
  year: number | null;
  posterPath: string | null;
  seasons: { season: number; name: string; episodes: { episode: number; name: string }[] }[];
  existing: Existing[];
};
export type Upload = {
  id: string;
  fileName: string;
  size: number;
  modified: number;
  kind: Kind;
  title: string;
  season: number | null;
  episode: number | null;
  episodeName: string | null;
  version: string | null;
  status: "waiting" | "uploading" | "done" | "failed";
  error: string | null;
  note: string | null;
  fileId: string | null;
};
export type NewUpload = {
  fileName: string;
  size: number;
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
};

const DRIVE = ["admin-drive"];
/** This API's address as Google has to send the admin back to it. */
export const CALLBACK_URL = `${API_URL}/api/admin/drive/callback`;

export const useDriveStatus = () => useQuery({ queryKey: DRIVE, queryFn: () => apiGet<DriveStatus>("/api/admin/drive") });

export function useSaveDriveClient() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (client: { clientId: string; clientSecret: string }) => apiPut<DriveStatus>("/api/admin/drive", client),
    onSuccess: (status) => queryClient.setQueryData(DRIVE, status),
  });
}
export const connectDrive = () => apiPost<{ url: string }>("/api/admin/drive/connect", { redirectUri: CALLBACK_URL });
export function useDisconnectDrive() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiDelete<DriveStatus>("/api/admin/drive"),
    onSuccess: (status) => queryClient.setQueryData(DRIVE, status),
  });
}

const BASE = "/api/admin/uploads";
export const readNames = (files: { key: string; path: string }[]) => apiPost<{ groups: ReadGroup[] }>(`${BASE}/read`, { files });
export const useTitleFacts = (kind: Kind, tmdbId: string | null, seasons: number[]) =>
  useQuery({
    queryKey: ["admin-uploads", "title", kind, tmdbId, seasons.join()],
    queryFn: () => apiGet<TitleFacts>(`${BASE}/title/${kind}/${tmdbId}?seasons=${seasons.join()}`),
    enabled: !!tmdbId,
    placeholderData: (before) => before,
  });
export const listUploads = () => apiGet<{ uploads: Upload[] }>(BASE);
export const createUploads = (uploads: NewUpload[]) => apiPost<{ uploads: Upload[] }>(BASE, { uploads });
export const startUpload = (id: string) => apiPost<{ url: string; received: number }>(`${BASE}/${id}/start`);
export const uploadPosition = (id: string) => apiGet<{ received: number; done: boolean }>(`${BASE}/${id}/position`);
export const finishUpload = (id: string, md5: string) => apiPost<Upload>(`${BASE}/${id}/finish`, { md5 });
export const reportFailed = (id: string, error: string) => apiPost(`${BASE}/${id}/failed`, { error });
export const deleteUpload = (id: string) => apiDelete(`${BASE}/${id}`);
