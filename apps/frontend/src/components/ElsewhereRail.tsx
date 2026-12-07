import Rail, { RailItem } from "./Rail";
import type { ExploreItem, ExploreKind } from "../lib/explore";
import { spotLabel, trackedLine, useTracking, useTrackingActions, type TrackedTitle } from "../lib/tracking";

function Card({ item, onOpen }: { item: TrackedTitle; onOpen: (item: ExploreItem) => void }) {
  const { next } = useTrackingActions({ type: item.tmdbType, id: item.tmdbId });
  return (
    <div>
      <button type="button" onClick={() => onOpen(item)} className="group block w-full rounded-xl text-left">
        <div className="aspect-[2/3] overflow-hidden rounded-xl border border-divider bg-surface transition group-hover:border-divider-strong">
          {item.posterUrl && <img src={item.posterUrl} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />}
        </div>
        <p className="mt-2 truncate text-sm font-semibold text-white transition group-hover:text-amber">{item.title}</p>
        <p className="truncate text-xs text-text-tertiary">{[trackedLine(item), item.service].filter(Boolean).join(" · ")}</p>
      </button>
      {item.tmdbType === "tv" && item.next && (
        <button
          type="button"
          disabled={next.isPending}
          onClick={() => next.mutate()}
          className="mt-2 min-h-9 w-full rounded-lg border border-divider-strong px-2 text-xs font-semibold text-white transition hover:bg-surface-hover disabled:opacity-50"
        >
          Watched {spotLabel(item.next)}
        </button>
      )}
    </div>
  );
}

/** What the viewer is watching on other services, on Home: where each is up to, and one press to
 * count an episode. Nothing until something is tracked. */
export default function ElsewhereRail({ kind, onOpen }: { kind: ExploreKind; onOpen: (item: ExploreItem) => void }) {
  const { data } = useTracking();
  const items = (data ?? []).filter((t) => kind === "all" || t.tmdbType === kind);
  if (items.length === 0) return null;
  return (
    <Rail title="Watching elsewhere" eyebrow="Your place on other services">
      {items.slice(0, 30).map((item) => (
        <RailItem key={`${item.tmdbType}-${item.tmdbId}`}>
          <Card item={item} onOpen={onOpen} />
        </RailItem>
      ))}
    </Rail>
  );
}
