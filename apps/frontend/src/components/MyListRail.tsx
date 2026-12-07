import Rail, { RailItem } from "./Rail";
import { PosterTitleCard } from "./feed/TitleCard";
import type { ExploreItem, ExploreKind } from "../lib/explore";
import { useWatchlist } from "../lib/watchlist";

const SHOWN = 20;

/** The viewer's list on Home, newest first; nothing until something is saved. */
export default function MyListRail({ kind, onOpen }: { kind: ExploreKind; onOpen: (item: ExploreItem) => void }) {
  const { data } = useWatchlist();
  // A title saved a moment ago has no card yet (lib/watchlist.ts).
  const items = (data ?? []).filter((t) => t.title && (kind === "all" || t.tmdbType === kind));
  if (items.length === 0) return null;
  return (
    <Rail title="My list" eyebrow="Saved to watch later" seeAllHref={items.length > SHOWN ? "/list" : undefined}>
      {items.slice(0, SHOWN).map((item) => (
        <RailItem key={`${item.tmdbType}-${item.tmdbId}`}>
          <PosterTitleCard item={item} onOpen={() => onOpen(item)} />
        </RailItem>
      ))}
    </Rail>
  );
}
