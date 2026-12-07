import { useState } from "react";
import { SERVICES } from "../lib/browse";
import type { TitleRef } from "../lib/opinions";
import { useSetOpinion } from "../lib/opinions";
import { spotLabel, trackedLine, useTracked, useTrackingActions } from "../lib/tracking";

const CHIP =
  "inline-flex min-h-10 items-center rounded-full border border-divider-strong px-3.5 text-sm font-semibold text-white transition hover:bg-surface-hover disabled:opacity-50";
const NUMBER =
  "min-h-10 w-20 rounded-lg border border-divider-strong bg-background px-2.5 text-sm text-white outline-none focus:border-accent";

/** "Watching it somewhere else?" under a title's buttons: says which service, then for a series
 * keeps count of episodes with one press each. Campfire can't see into Netflix and the rest, so
 * this is the viewer's own note of where they are. */
export default function TrackElsewhere({ title }: { title: TitleRef }) {
  const tracked = useTracked(title);
  const actions = useTrackingActions(title);
  const setOpinion = useSetOpinion(title);
  const [picking, setPicking] = useState(false);
  const [other, setOther] = useState("");
  const [editing, setEditing] = useState(false);
  const [season, setSeason] = useState("");
  const [episode, setEpisode] = useState("");
  const busy = actions.set.isPending || actions.next.isPending || actions.stop.isPending;
  const failed = actions.set.error ?? actions.next.error ?? actions.stop.error;

  if (!tracked) {
    if (!picking) {
      return (
        <button
          type="button"
          onClick={() => setPicking(true)}
          className="w-fit rounded text-sm font-semibold text-text-secondary underline-offset-2 hover:text-white hover:underline"
        >
          Watching it somewhere else?
        </button>
      );
    }
    const start = (service: string) => actions.set.mutate({ service }, { onSuccess: () => setPicking(false) });
    return (
      <div className="grid gap-2.5 rounded-xl border border-divider bg-surface p-3.5">
        <p className="text-sm text-text-secondary">Where are you watching it? Campfire will keep your place.</p>
        <div className="flex flex-wrap gap-2">
          {SERVICES.map((s) => (
            <button key={s.id} type="button" disabled={busy} onClick={() => start(s.label)} className={CHIP}>
              {s.label}
            </button>
          ))}
        </div>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (other.trim()) start(other.trim());
          }}
        >
          <label htmlFor="track-other" className="sr-only">
            Another service
          </label>
          <input
            id="track-other"
            value={other}
            maxLength={40}
            onChange={(event) => setOther(event.target.value)}
            placeholder="Somewhere else"
            className="min-h-10 min-w-0 flex-1 rounded-lg border border-divider-strong bg-background px-3 text-sm text-white outline-none focus:border-accent"
          />
          <button type="submit" disabled={busy || !other.trim()} className={CHIP}>
            Track it
          </button>
          <button type="button" onClick={() => setPicking(false)} className="min-h-10 rounded px-2 text-sm text-text-secondary hover:text-white">
            Cancel
          </button>
        </form>
        {failed && (
          <p role="alert" className="text-sm text-danger">
            {failed.message}
          </p>
        )}
      </div>
    );
  }

  const isSeries = tracked.tmdbType === "tv";
  const finish = () => {
    setOpinion.mutate({ watched: true });
    actions.stop.mutate();
  };
  return (
    <div className="grid gap-2.5 rounded-xl border border-divider bg-surface p-3.5">
      <p className="text-sm text-white">
        <span className="font-semibold">{trackedLine(tracked)}</span>
        {tracked.service && <span className="text-text-secondary"> · on {tracked.service}</span>}
        {isSeries && tracked.season !== null && tracked.episode !== null && (
          <span className="text-text-tertiary"> · watched up to {spotLabel({ season: tracked.season, episode: tracked.episode })}</span>
        )}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {isSeries && tracked.next && (
          <button type="button" disabled={busy} onClick={() => actions.next.mutate()} className={`${CHIP} border-accent bg-accent-soft text-amber`}>
            Watched {spotLabel(tracked.next)}
          </button>
        )}
        {isSeries && (
          <button
            type="button"
            onClick={() => {
              setSeason(String(tracked.season ?? 1));
              setEpisode(tracked.episode !== null ? String(tracked.episode) : "");
              setEditing((open) => !open);
            }}
            className={CHIP}
          >
            Set episode
          </button>
        )}
        {(!isSeries || tracked.caughtUp) && (
          <button type="button" disabled={busy} onClick={finish} className={CHIP}>
            Finished it
          </button>
        )}
        <button type="button" disabled={busy} onClick={() => actions.stop.mutate()} className="min-h-10 rounded px-2 text-sm text-text-secondary hover:text-white">
          Stop tracking
        </button>
      </div>
      {editing && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            actions.set.mutate(
              { season: Number(season), episode: episode ? Number(episode) : null },
              { onSuccess: () => setEditing(false) },
            );
          }}
        >
          <label className="grid gap-1 text-xs text-text-tertiary">
            Season
            <input type="number" min={1} max={200} required value={season} onChange={(event) => setSeason(event.target.value)} className={NUMBER} />
          </label>
          <label className="grid gap-1 text-xs text-text-tertiary">
            Last episode watched
            <input type="number" min={1} max={5000} value={episode} onChange={(event) => setEpisode(event.target.value)} className={NUMBER} />
          </label>
          <button type="submit" disabled={busy || !season} className={CHIP}>
            Save
          </button>
        </form>
      )}
      {failed && (
        <p role="alert" className="text-sm text-danger">
          {failed.message}
        </p>
      )}
    </div>
  );
}
