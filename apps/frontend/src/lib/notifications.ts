import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPost } from "./api";

/** The viewer's inbox (backend lib/notifications.ts): asked for every minute while the app is
 * open, since nothing is pushed. */
export type NotificationTarget =
  | { kind: "folder" | "video"; id: string }
  | { kind: "title"; type: "movie" | "tv"; id: string }
  | { kind: "requests"; id: string };

export type Notification = {
  id: string;
  kind: "request-added" | "request-declined" | "new-episode" | "list-arrived";
  title: string;
  body: string | null;
  imageUrl: string | null;
  target: NotificationTarget;
  createdAt: string;
  read: boolean;
};

type Inbox = { unread: number; items: Notification[] };

const KEY = ["notifications"];

export function useNotifications(enabled: boolean) {
  return useQuery({
    queryKey: KEY,
    queryFn: () => apiGet<Inbox>("/api/notifications"),
    enabled,
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
}

/** Marks everything read (shown so right away). */
export function useMarkAllRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiPost("/api/notifications/read", {}),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: KEY });
      const before = queryClient.getQueryData<Inbox>(KEY);
      if (before) queryClient.setQueryData<Inbox>(KEY, { unread: 0, items: before.items.map((n) => ({ ...n, read: true })) });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: KEY }),
  });
}

/** Where a notification leads in the web app. */
export function targetHref(target: NotificationTarget): string {
  switch (target.kind) {
    case "folder":
      return `/folder/${target.id}`;
    case "video":
      return `/watch/${target.id}`;
    case "title":
      return `/title/${target.type}/${target.id}`;
    case "requests":
      return `/requests?request=${target.id}`;
  }
}

/** "5 min ago", "3 h ago", "2 days ago", then the date. */
export function timeAgo(iso: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} day${days === 1 ? "" : "s"} ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
