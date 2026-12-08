import { useEffect, useMemo, useState } from "react";
import { useAuth } from "../lib/auth";
import { clearOpenedElsewhere, openedElsewhereToAsk, type OpenedElsewhere } from "../lib/cameBack";
import { useSetOpinion } from "../lib/opinions";
import { spotLabel, useTracked, useTracking, useTrackingActions } from "../lib/tracking";

const BUTTON = "min-h-11 rounded-lg px-4 text-sm font-bold transition disabled:opacity-50";

/**
 * "How far did you get?" — asked when the viewer comes back after leaving to watch something on a
 * streaming service (lib/cameBack.ts). One press counts an episode, or marks a film finished; the
 * place is kept under Watching elsewhere. Mounted once for the whole app (main.tsx).
 */
export default function CameBackPrompt() {
  const { user } = useAuth();
  const [left, setLeft] = useState<OpenedElsewhere | null>(null);

  useEffect(() => {
    if (!user) return;
    const look = () => {
      if (document.visibilityState === "visible") setLeft(openedElsewhereToAsk());
    };
    look();
    document.addEventListener("visibilitychange", look);
    window.addEventListener("focus", look);
    return () => {
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("focus", look);
    };
  }, [user]);

  if (!user || !left) return null;
  return (
    <Ask
      key={`${left.type}:${left.id}:${left.at}`}
      left={left}
      onDone={() => {
        clearOpenedElsewhere();
        setLeft(null);
      }}
    />
  );
}

function Ask({ left, onDone }: { left: OpenedElsewhere; onDone: () => void }) {
  const ref = useMemo(() => ({ type: left.type, id: left.id }), [left.type, left.id]);
  const { data: all } = useTracking();
  const tracked = useTracked(ref);
  const { next, stop } = useTrackingActions(ref);
  const setOpinion = useSetOpinion(ref);
  const [counted, setCounted] = useState(0);

  // They stopped tracking it since: there's nothing to ask about.
  const gone = all !== undefined && !tracked;
  useEffect(() => {
    if (gone) onDone();
  }, [gone, onDone]);
  if (!tracked) return null;

  const film = left.type === "movie";
  const upNext = tracked.next;
  return (
    <section
      role="dialog"
      aria-label={`How far you got on ${left.service}`}
      className="fixed inset-x-4 bottom-4 z-40 rounded-2xl border border-divider-strong bg-[var(--bg-elevated)] p-4 shadow-2xl sm:left-auto sm:right-6 sm:w-[380px]"
    >
      <p className="text-xs font-semibold uppercase tracking-[0.2em] text-text-tertiary">Back from {left.service}</p>
      <p className="mt-1.5 text-base font-semibold text-white" role="status">
        {film
          ? `Did you finish ${tracked.title}?`
          : counted > 0
            ? upNext
              ? `Noted. And ${spotLabel(upNext)} of ${tracked.title}?`
              : `Noted. You're caught up on ${tracked.title}.`
            : `How far did you get with ${tracked.title}?`}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {film ? (
          <button
            type="button"
            disabled={setOpinion.isPending || stop.isPending}
            onClick={async () => {
              await setOpinion.mutateAsync({ watched: true }).catch(() => {});
              // A film that's finished isn't being watched anywhere any more.
              await stop.mutateAsync().catch(() => {});
              onDone();
            }}
            className={`${BUTTON} bg-white text-black hover:bg-white/85`}
          >
            Finished it
          </button>
        ) : (
          upNext && (
            <button
              type="button"
              disabled={next.isPending}
              onClick={() => next.mutate(undefined, { onSuccess: () => setCounted((n) => n + 1) })}
              className={`${BUTTON} bg-white text-black hover:bg-white/85`}
            >
              Watched {spotLabel(upNext)}
            </button>
          )
        )}
        <button type="button" onClick={onDone} className={`${BUTTON} border border-divider-strong text-white hover:bg-surface-hover`}>
          {counted > 0 ? "Done" : "Not yet"}
        </button>
      </div>
    </section>
  );
}
