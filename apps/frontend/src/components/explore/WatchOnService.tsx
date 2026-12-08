import { noteOpenedElsewhere } from "../../lib/cameBack";
import type { ExploreOffer } from "../../lib/explore";
import type { TitleRef } from "../../lib/opinions";
import { useTrackingActions } from "../../lib/tracking";

/**
 * "Watch on Netflix": a place this title streams that the viewer says they have (the services in
 * their taste; the server's `watch.yours`). It comes before playing the title in Campfire.
 *
 * Opens the title on the service in a new tab: its own page there when the server knows it, else
 * the service's search. On a phone the service's app takes the link when it's installed. Pressing it
 * also notes that they're watching it there (Watching elsewhere), keeping any place they had, and
 * that they've left for it, so they can be asked how far they got when they're back.
 */
export default function WatchOnService({
  title,
  offer,
  className,
  logoClass = "h-6 w-6 rounded-md",
}: {
  title: TitleRef;
  offer: ExploreOffer;
  className: string;
  logoClass?: string;
}) {
  const { set } = useTrackingActions(title);
  return (
    <a
      href={offer.url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => {
        set.mutate({ service: offer.name });
        // Asked about when they come back (CameBackPrompt).
        noteOpenedElsewhere({ type: title.type, id: title.id, service: offer.name });
      }}
      className={className}
    >
      {offer.logoUrl && <img src={offer.logoUrl} alt="" className={`shrink-0 ${logoClass}`} />}
      <span className="min-w-0 truncate">
        Watch on {offer.name}
        <span className="sr-only"> (opens in a new tab)</span>
      </span>
    </a>
  );
}
