import { useExploreTitle } from "../lib/explore";
import type { TmdbRef, ViewerSource } from "../lib/types";
import { SOURCE_CHOICE, SourceChoiceLabel } from "./SourceChoice";
import WatchOnService from "./explore/WatchOnService";
import WhereToWatch from "./explore/WhereToWatch";

/** In place of the player: the sources to pick from, when none is picked yet or the one that was
 * doesn't have the title or couldn't play it. */
export default function SourcePanel({
  title,
  tmdb,
  sources,
  failed,
  onSelect,
}: {
  title: string;
  tmdb: Pick<TmdbRef, "type" | "id"> | null;
  sources: ViewerSource[];
  /** The one that didn't play it; null when none is picked yet. */
  failed: ViewerSource | null;
  onSelect: (id: string) => void;
}) {
  const others = sources.filter((s) => s.id !== failed?.id);
  const { data } = useExploreTitle(tmdb?.type ?? null, tmdb?.id ?? null);
  // A service the viewer pays for comes before Campfire's own sources.
  const yours = (tmdb && data?.watch.yours) || [];
  // Where else it streams only matters once a source hasn't got it.
  const elsewhere = failed ? data : undefined;
  return (
    <div
      className={`grid gap-8 rounded-2xl border border-divider bg-surface p-5 sm:p-8 ${
        elsewhere ? "lg:grid-cols-[minmax(0,1fr)_minmax(300px,380px)]" : ""
      }`}
    >
      <div className="grid content-start gap-5">
        <div>
          <h2 className="font-display text-4xl leading-none tracking-wide text-white" role={failed ? "alert" : undefined}>
            {failed ? "Not found here" : "Play from"}
          </h2>
          <p className="mt-2 text-text-secondary">
            {failed
              ? `${title} didn't play from ${failed.name}.${others.length > 0 ? " Try another source." : ""}`
              : title}
          </p>
        </div>
        {tmdb && yours.length > 0 && (
          <div className="grid gap-3">
            <h3 className="text-xs font-semibold uppercase tracking-[0.2em] text-text-tertiary">On your subscriptions</h3>
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {yours.map((offer) => (
                <li key={offer.id}>
                  <WatchOnService
                    title={{ type: tmdb.type, id: tmdb.id }}
                    offer={offer}
                    className={`${SOURCE_CHOICE} text-sm font-bold text-white`}
                    logoClass="h-10 w-10 rounded-full"
                  />
                </li>
              ))}
            </ul>
            {others.length > 0 && (
              <h3 className="mt-2 text-xs font-semibold uppercase tracking-[0.2em] text-text-tertiary">Or in Campfire</h3>
            )}
          </div>
        )}
        {others.length > 0 && (
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {others.map((source) => (
              <li key={source.id}>
                <button type="button" onClick={() => onSelect(source.id)} className={SOURCE_CHOICE}>
                  <SourceChoiceLabel name={source.name} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {failed && (
          <div>
            <button
              type="button"
              onClick={() => onSelect(failed.id)}
              className="min-h-11 rounded-lg border border-divider-strong px-5 text-sm font-semibold text-white transition hover:bg-surface-hover"
            >
              Try {failed.name} again
            </button>
          </div>
        )}
      </div>
      {elsewhere && <WhereToWatch d={elsewhere} />}
    </div>
  );
}
