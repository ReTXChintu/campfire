import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import Rail from "../components/Rail";
import { CardSkeletonRail, EmptyState, ErrorCard, Skeleton } from "../components/ui/States";
import { AlbumCard, ArtistCard, MusicCredits, PlayIcon, TrackCard, TrackRow } from "../components/music/MusicParts";
import { PAGE_X } from "../lib/layout";
import { artworkAt, useMusicHome, useMusicSearch, type MusicSection, type MusicTrack } from "../lib/music";
import { useMusicPlayer } from "../lib/musicPlayer";

const CARD = "w-[150px] shrink-0 snap-start py-2 sm:w-[176px]";
const HEADING = "font-display text-2xl tracking-wide text-white";

/** The top songs, led by the number one: its cover large, the first ten beside it. */
function ChartHero({ section }: { section: Extract<MusicSection, { kind: "tracks" }> }) {
  const player = useMusicPlayer();
  const [first] = section.tracks;
  const ten = section.tracks.slice(0, 10);
  return (
    <section className={`${PAGE_X} grid gap-6 pt-2 pb-6 lg:grid-cols-[minmax(0,360px)_minmax(0,1fr)] xl:grid-cols-[minmax(0,420px)_minmax(0,1fr)]`}>
      <div className="relative overflow-hidden rounded-2xl bg-surface">
        {first.artworkUrl && (
          <img src={artworkAt(first.artworkUrl, 800) ?? first.artworkUrl} alt="" className="aspect-[4/3] w-full object-cover sm:aspect-[16/9] lg:aspect-square" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/30 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 p-5">
          <p className="font-display text-xs tracking-[0.18em] text-accent uppercase">Number one in India</p>
          <h2 className="mt-1 line-clamp-2 font-display text-4xl leading-none text-white">{first.title}</h2>
          <p className="mt-1 truncate text-sm text-text-secondary">{first.artist}</p>
          <button
            type="button"
            onClick={() => player.play(section.tracks, 0)}
            className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-full bg-accent px-5 text-sm font-bold text-black transition hover:brightness-110"
          >
            <PlayIcon className="h-4 w-4" />
            Play the top {section.tracks.length}
          </button>
        </div>
      </div>
      <div className="min-w-0">
        <h2 className={`${HEADING} mb-2`}>{section.title}</h2>
        <div className="grid grid-cols-1 gap-0.5 xl:grid-cols-2 xl:gap-x-6">
          {ten.map((t, i) => (
            <TrackRow key={t.id} tracks={section.tracks} index={i} />
          ))}
        </div>
      </div>
    </section>
  );
}

function SectionRail({ section }: { section: MusicSection }) {
  if (section.kind === "albums") {
    return (
      <Rail title={section.title}>
        {section.albums.map((a) => (
          <div key={a.id} className={CARD}>
            <AlbumCard album={a} />
          </div>
        ))}
      </Rail>
    );
  }
  return (
    <Rail title={section.title} eyebrow={section.tracks[0]?.full ? "Whole songs, free to play" : undefined}>
      {section.tracks.map((t, i) => (
        <div key={t.id} className={CARD}>
          <TrackCard tracks={section.tracks} index={i} />
        </div>
      ))}
    </Rail>
  );
}

function TrackList({ title, tracks }: { title: string; tracks: MusicTrack[] }) {
  if (tracks.length === 0) return null;
  return (
    <section className={PAGE_X}>
      <h2 className={`${HEADING} mb-2`}>{title}</h2>
      <div className="grid grid-cols-1 gap-0.5 xl:grid-cols-2 xl:gap-x-6">
        {tracks.map((t, i) => (
          <TrackRow key={t.id} tracks={tracks} index={i} numbered={false} />
        ))}
      </div>
    </section>
  );
}

function Results({ query }: { query: string }) {
  const found = useMusicSearch(query);
  if (found.isLoading) {
    return (
      <div className={`${PAGE_X} grid gap-2`}>
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="h-14 w-full" />
        ))}
      </div>
    );
  }
  if (found.isError || found.data?.failed) {
    return (
      <div className={PAGE_X}>
        <ErrorCard title="Search didn't answer" message="Apple's catalogue isn't answering right now. Try again in a minute." onRetry={() => found.refetch()} retrying={found.isFetching} />
      </div>
    );
  }
  const d = found.data;
  if (!d || d.tracks.length + d.albums.length + d.full.length === 0) {
    return <EmptyState title={`Nothing for "${query}"`} message="Try an artist, a song or an album name." />;
  }
  return (
    <div className={`grid grid-cols-1 gap-8 ${found.isPlaceholderData ? "opacity-60" : ""}`}>
      <TrackList title="Songs" tracks={d.tracks} />
      {d.artists.length > 0 && (
        <Rail title="Artists">
          {d.artists.map((a) => (
            <div key={a.id} className={CARD}>
              <ArtistCard artist={a} />
            </div>
          ))}
        </Rail>
      )}
      {d.albums.length > 0 && (
        <Rail title="Albums">
          {d.albums.map((a) => (
            <div key={a.id} className={CARD}>
              <AlbumCard album={a} />
            </div>
          ))}
        </Rail>
      )}
      <TrackList title="Full tracks on Audius" tracks={d.full} />
    </div>
  );
}

/** Music: what's popular in India, by genre, and full tracks from independent artists; or, with
 * something typed, songs, artists and albums by that name. */
export default function MusicPage() {
  const [params, setParams] = useSearchParams();
  const [text, setText] = useState(params.get("q") ?? "");
  const query = (params.get("q") ?? "").trim();
  const home = useMusicHome();

  // The address follows the typing a moment later, so Back returns to the search.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setParams((prev) => {
        const next = new URLSearchParams(prev);
        if (text.trim().length >= 2) next.set("q", text.trim());
        else next.delete("q");
        return next;
      }, { replace: true });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [text, setParams]);

  const sections = home.data?.sections ?? [];
  const chart = sections.find((s): s is Extract<MusicSection, { kind: "tracks" }> => s.kind === "tracks" && s.look === "rank");

  return (
    <main className="w-full flex-1 pb-16">
      <div className={`${PAGE_X} flex flex-wrap items-center justify-between gap-4 pt-6 pb-5`}>
        <h1 className="font-display text-4xl tracking-wide text-white">Music</h1>
        <label className="flex w-full items-center gap-3 rounded-full border border-divider-strong bg-[var(--bg-elevated)] px-4 py-2.5 sm:w-[420px]">
          <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-text-tertiary" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <span className="sr-only">Search music</span>
          <input
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Songs, artists, albums"
            className="min-w-0 flex-1 bg-transparent text-base text-white outline-none placeholder:text-text-tertiary"
          />
        </label>
      </div>

      {query.length >= 2 ? (
        <Results query={query} />
      ) : home.isError ? (
        <div className={PAGE_X}>
          <ErrorCard title="Music didn't load" message={home.error.message} onRetry={() => home.refetch()} retrying={home.isFetching} />
        </div>
      ) : sections.length === 0 ? (
        <div className="grid grid-cols-1 gap-6">
          {home.data?.building && (
            <p className={`${PAGE_X} text-sm text-text-secondary`}>
              Putting Music together for the first time. It takes a couple of minutes, and rows appear as they're ready.
            </p>
          )}
          <CardSkeletonRail count={7} />
          <CardSkeletonRail count={7} />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2">
          {chart && <ChartHero section={chart} />}
          {sections
            .filter((s) => s !== chart)
            .map((s) => (
              <SectionRail key={s.id} section={s} />
            ))}
        </div>
      )}

      <div className={`${PAGE_X} pt-10`}>
        <MusicCredits />
      </div>
    </main>
  );
}
