import { useEffect } from "react";
import { Link } from "react-router-dom";
import ExploreDetail from "../components/explore/ExploreDetail";
import { PosterTitleCard } from "../components/feed/TitleCard";
import { CardSkeletonGrid, EmptyState, ErrorCard } from "../components/ui/States";
import { useTitlePanel } from "../hooks/useTitlePanel";
import { PAGE_X } from "../lib/layout";
import { useWatchlist } from "../lib/watchlist";

/** Everything the viewer saved to watch later, newest first. */
export default function MyListPage() {
  const list = useWatchlist();
  const panel = useTitlePanel();
  const items = (list.data ?? []).filter((t) => t.title);

  useEffect(() => {
    document.title = "My list · Campfire";
    return () => {
      document.title = "Campfire";
    };
  }, []);

  return (
    <main className={`w-full flex-1 ${PAGE_X} py-8`}>
      <p className="font-display text-xs tracking-[0.16em] text-text-tertiary uppercase">Saved to watch later</p>
      <h1 className="mb-6 font-display text-4xl tracking-wide text-white sm:text-5xl">My list</h1>

      {list.isLoading ? (
        <CardSkeletonGrid count={14} />
      ) : list.isError ? (
        <ErrorCard message={list.error.message} onRetry={() => list.refetch()} retrying={list.isFetching} />
      ) : items.length === 0 ? (
        <EmptyState
          title="Nothing saved yet"
          message="Open any film or series and press My list to keep it here for later."
          action={
            <Link
              to="/explore"
              className="inline-flex min-h-11 items-center rounded-lg bg-accent px-5 py-2.5 text-sm font-bold text-black transition hover:brightness-110"
            >
              Find something
            </Link>
          }
        />
      ) : (
        <div className="grid grid-cols-2 gap-x-4 gap-y-7 sm:grid-cols-3 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8 2xl:grid-cols-9">
          {items.map((item) => (
            <PosterTitleCard
              key={`${item.tmdbType}-${item.tmdbId}`}
              item={item}
              onOpen={() => panel.open(item.tmdbType, item.tmdbId)}
            />
          ))}
        </div>
      )}

      {panel.opened && (
        <ExploreDetail
          key={`${panel.opened.type}-${panel.opened.id}`}
          type={panel.opened.type}
          tmdbId={panel.opened.id}
          onClose={panel.close}
        />
      )}
    </main>
  );
}
