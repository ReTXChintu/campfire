import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiDelete, apiGet, apiPost } from "../lib/api";
import { timeAgo } from "../lib/notifications";

type TraktSync = {
  fromTrakt: { films: number; series: number; ratings: number; watchlist: number };
  toTrakt: { films: number; episodes: number };
};
type Status = {
  available: boolean;
  linked: boolean;
  username: string | null;
  lastSyncAt: string | null;
  lastSync: TraktSync | null;
  lastError: string | null;
};
type Link = { userCode: string; verificationUrl: string; expiresInSeconds: number; intervalSeconds: number };

const KEY = ["trakt"];
const BUTTON =
  "min-h-11 w-fit rounded-lg bg-accent px-5 py-2.5 text-sm font-bold text-black transition hover:brightness-110 disabled:opacity-50";
const QUIET =
  "min-h-11 w-fit rounded-lg border border-divider-strong px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-surface-hover disabled:opacity-50";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What a sync did, in a sentence. */
function summary(sync: TraktSync): string {
  const came = [
    sync.fromTrakt.films && count(sync.fromTrakt.films, "film", "films"),
    sync.fromTrakt.series && count(sync.fromTrakt.series, "series", "series"),
    sync.fromTrakt.ratings && count(sync.fromTrakt.ratings, "rating", "ratings"),
    sync.fromTrakt.watchlist && `${sync.fromTrakt.watchlist} for My list`,
  ].filter(Boolean);
  const went = [
    sync.toTrakt.films && count(sync.toTrakt.films, "film", "films"),
    sync.toTrakt.episodes && count(sync.toTrakt.episodes, "episode", "episodes"),
  ].filter(Boolean);
  if (came.length + went.length === 0) return "Everything was already in step.";
  return [came.length ? `From Trakt: ${came.join(", ")}.` : null, went.length ? `To Trakt: ${went.join(", ")}.` : null].filter(Boolean).join(" ");
}

/** Settings' Trakt panel (backend lib/trakt.ts): link a Trakt account with a code entered on
 * trakt.tv, then watched history, ratings and watchlist stay in step both ways. Not shown on a
 * server without a Trakt API app. */
export default function TraktPanel() {
  const queryClient = useQueryClient();
  const status = useQuery({ queryKey: KEY, queryFn: () => apiGet<Status>("/api/trakt") });
  const [link, setLink] = useState<Link | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const refresh = () => {
    for (const key of [KEY, ["opinions"], ["watchlist"], ["tracking"], ["for-you"]]) queryClient.invalidateQueries({ queryKey: key });
  };
  const start = useMutation({
    mutationFn: () => apiPost<Link>("/api/trakt/link"),
    onSuccess: (made) => {
      setNote(null);
      setLink(made);
    },
  });
  const sync = useMutation({ mutationFn: () => apiPost<TraktSync>("/api/trakt/sync"), onSuccess: refresh });
  const unlink = useMutation({ mutationFn: () => apiDelete("/api/trakt/link"), onSuccess: refresh });

  // While a code is out, ask whether it's been entered, as often as Trakt allows.
  useEffect(() => {
    if (!link) return;
    let stopped = false;
    const timer = window.setInterval(async () => {
      const { state } = await apiPost<{ state: "linked" | "waiting" | "expired" | "denied" }>("/api/trakt/link/poll").catch(() => ({ state: "waiting" as const }));
      if (stopped || state === "waiting") return;
      setLink(null);
      if (state === "linked") {
        // The first sync starts with the link; its results land a moment later.
        refresh();
        window.setTimeout(refresh, 4000);
      } else setNote(state === "denied" ? "Trakt said no to the link." : "That code ran out. Start again.");
    }, Math.max(2, link.intervalSeconds) * 1000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refresh is stable enough: it only reads the query client
  }, [link]);

  const data = status.data;
  if (!data?.available) return null;
  const failed = start.error ?? sync.error ?? unlink.error;

  return (
    <section className="grid content-start gap-4 rounded-2xl border border-divider bg-surface p-5">
      <div>
        <h2 className="font-display text-xl tracking-wide text-white">Trakt</h2>
        <p className="mt-1 text-sm text-text-secondary">
          Keep Campfire and your Trakt account in step: what you&apos;ve watched, your ratings and your watchlist come in from
          Trakt, and what you watch here is added to your Trakt history. Nothing is ever removed on either side.
        </p>
      </div>

      {data.linked ? (
        <>
          <p className="text-sm text-white">
            Linked{data.username ? ` as ${data.username}` : ""}.
            {data.lastSyncAt && <span className="text-text-secondary"> Last synced {timeAgo(data.lastSyncAt).toLowerCase()}.</span>}
          </p>
          {(sync.data ?? data.lastSync) && <p className="text-sm text-text-secondary">{summary(sync.data ?? data.lastSync!)}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={sync.isPending} onClick={() => sync.mutate()} className={BUTTON}>
              {sync.isPending ? "Syncing…" : "Sync now"}
            </button>
            <button type="button" disabled={unlink.isPending} onClick={() => unlink.mutate()} className={QUIET}>
              Unlink
            </button>
          </div>
        </>
      ) : link ? (
        <div className="grid gap-3">
          <p className="text-sm text-text-secondary">
            Open{" "}
            <a href={link.verificationUrl} target="_blank" rel="noreferrer" className="font-semibold text-white underline underline-offset-2">
              {link.verificationUrl.replace(/^https?:\/\//, "")}
            </a>
            , sign in to Trakt and enter this code. This page carries on by itself once you have.
          </p>
          <p className="w-fit rounded-lg bg-background px-4 py-2.5 font-mono text-2xl tracking-[0.3em] text-accent" aria-label="Trakt code">
            {link.userCode}
          </p>
          <button type="button" onClick={() => setLink(null)} className={QUIET}>
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" disabled={start.isPending} onClick={() => start.mutate()} className={BUTTON}>
          {start.isPending ? "Asking Trakt…" : "Link your Trakt account"}
        </button>
      )}

      {(note || failed || (!data.linked && data.lastError)) && (
        <p role="alert" className="rounded-lg border border-danger/40 bg-danger-soft px-3 py-2 text-sm text-danger">
          {note ?? failed?.message ?? data.lastError}
        </p>
      )}
    </section>
  );
}
