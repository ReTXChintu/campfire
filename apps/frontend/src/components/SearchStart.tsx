import { Link, useNavigate } from "react-router-dom";
import { GENRES, LANGUAGES, MOODS, type BrowseLink } from "../lib/browse";
import { titleParam, type ExploreItem } from "../lib/explore";
import { itemKey, sectionHref, useFeed } from "../lib/feed";
import { useForYou } from "../lib/opinions";
import FeedRail from "./feed/FeedRail";
import { PosterTitleCard } from "./feed/TitleCard";
import Rail from "./Rail";

const HEADING = "mb-3 font-display text-sm tracking-[0.16em] text-text-tertiary uppercase";
const CHIP =
  "inline-flex min-h-10 items-center rounded-full border border-divider-strong px-4 text-sm font-semibold text-white transition hover:border-white hover:bg-surface-hover";

function Chips({ title, links }: { title: string; links: BrowseLink[] }) {
  return (
    <section aria-label={title} className="min-w-0">
      <h2 className={HEADING}>{title}</h2>
      <div className="flex flex-wrap gap-2">
        {links.map((link) => (
          <Link key={link.id} to={sectionHref(link.id, "all")} className={CHIP}>
            {link.label}
          </Link>
        ))}
      </div>
    </section>
  );
}

/** What search shows before anything is typed: the last searches on this device, ways in by genre,
 * language and mood, today's top ten, what the viewer might like, and what's trending. Every link
 * leaves the page, which closes search (SearchOverlay). */
export default function SearchStart({
  recent,
  onPickRecent,
  onClearRecent,
  onRequest,
}: {
  recent: string[];
  onPickRecent: (query: string) => void;
  onClearRecent: () => void;
  onRequest: () => void;
}) {
  const navigate = useNavigate();
  const feed = useFeed("all");
  const forYou = useForYou();
  const open = (item: ExploreItem) =>
    navigate(`/?title=${titleParam(item.tmdbType, item.tmdbId)}`, { state: { exploreOpened: true } });
  const section = (id: string) => feed.sections.find((s) => s.id === id && s.items.length > 0);
  const top = section("top");
  const trending = section("trending") ?? section("hot");
  const picks = forYou.data?.ready ? forYou.data.explore : [];

  return (
    <div className="grid grid-cols-1 gap-9 pb-6">
      {recent.length > 0 && (
        <section aria-label="Recent searches">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className={HEADING.replace("mb-3 ", "")}>Recent searches</h2>
            <button
              type="button"
              onClick={onClearRecent}
              className="rounded-md px-2 py-1 text-xs font-semibold text-text-secondary transition hover:text-white"
            >
              Clear
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {recent.map((query) => (
              <button key={query} type="button" onClick={() => onPickRecent(query)} className={CHIP}>
                <svg viewBox="0 0 24 24" className="mr-2 h-4 w-4 text-text-tertiary" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 7v5l3 2" />
                </svg>
                {query}
              </button>
            ))}
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 gap-7 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <Chips title="Genres" links={GENRES} />
        <Chips title="Languages" links={LANGUAGES} />
        <Chips title="Moods" links={MOODS} />
      </div>

      {top && <FeedRail section={top} kind="all" onOpen={open} />}
      {picks.length > 0 && (
        <Rail title="For you">
          {picks.map((item) => (
            <div key={itemKey(item)} className="w-[150px] shrink-0 snap-start py-2 sm:w-[176px]">
              <PosterTitleCard item={item} onOpen={open} />
            </div>
          ))}
        </Rail>
      )}
      {trending && <FeedRail section={trending} kind="all" onOpen={open} />}

      <p className="text-center text-sm text-text-secondary">
        Search every film and series, in your library or not. Can't find it?{" "}
        <button type="button" onClick={onRequest} className="font-semibold text-amber underline">
          Request a title
        </button>
        .
      </p>
    </div>
  );
}
