import { Link, useNavigate, useParams } from "react-router-dom";
import { MusicCredits, PlayIcon, TrackRow } from "../components/music/MusicParts";
import { ErrorCard, Skeleton } from "../components/ui/States";
import { PAGE_X } from "../lib/layout";
import { artworkAt, trackTime, useMusicAlbum } from "../lib/music";
import { useMusicPlayer } from "../lib/musicPlayer";

/** An album: its cover, who made it and when, Play, and its songs in order. */
export default function MusicAlbumPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const found = useMusicAlbum(id);
  const player = useMusicPlayer();

  if (found.isLoading) {
    return (
      <main className={`w-full flex-1 ${PAGE_X} py-8`}>
        <div className="grid gap-6 md:grid-cols-[280px_minmax(0,1fr)]">
          <Skeleton className="aspect-square w-full" />
          <div className="grid content-start gap-3">
            <Skeleton className="h-10 w-2/3" />
            <Skeleton className="h-5 w-1/3" />
          </div>
        </div>
      </main>
    );
  }
  if (!found.data) {
    return (
      <main className={`w-full flex-1 ${PAGE_X} py-8`}>
        <ErrorCard title="This album didn't load" message="Apple doesn't know it, or isn't answering right now." onRetry={() => found.refetch()} retrying={found.isFetching} />
      </main>
    );
  }
  const { album, tracks } = found.data;
  const length = tracks.reduce((sum, t) => sum + (t.durationMs ?? 0), 0);
  return (
    <main className="w-full flex-1 pb-16">
      <div className={`${PAGE_X} pt-6`}>
        <button type="button" onClick={() => navigate(-1)} className="text-sm text-text-secondary hover:text-white">
          ← Back
        </button>
      </div>
      <section className={`${PAGE_X} grid items-end gap-6 pt-4 pb-6 md:grid-cols-[240px_minmax(0,1fr)] lg:grid-cols-[300px_minmax(0,1fr)]`}>
        <span className="block aspect-square w-full max-w-[300px] overflow-hidden rounded-2xl bg-surface shadow-2xl">
          {album.artworkUrl && <img src={artworkAt(album.artworkUrl, 600) ?? album.artworkUrl} alt="" className="h-full w-full object-cover" />}
        </span>
        <div className="min-w-0">
          <p className="font-display text-xs tracking-[0.18em] text-text-tertiary uppercase">Album</p>
          <h1 className="mt-1 font-display text-4xl leading-none text-white sm:text-6xl">{album.title}</h1>
          <p className="mt-3 text-sm text-text-secondary">
            {album.artistId ? (
              <Link to={`/music/artist/${album.artistId}`} className="font-semibold text-white hover:underline">
                {album.artist}
              </Link>
            ) : (
              album.artist
            )}
            {[album.year, album.genre, `${tracks.length} songs`, trackTime(length)].filter(Boolean).map((part) => ` · ${part}`)}
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <button
              type="button"
              disabled={!tracks.some((t) => t.streamUrl)}
              onClick={() => player.play(tracks, Math.max(0, tracks.findIndex((t) => t.streamUrl)))}
              className="inline-flex min-h-11 items-center gap-2 rounded-full bg-accent px-6 text-sm font-bold text-black transition hover:brightness-110 disabled:opacity-50"
            >
              <PlayIcon className="h-4 w-4" />
              Play previews
            </button>
            {album.url && (
              <a href={album.url} target="_blank" rel="noreferrer noopener" className="inline-flex min-h-11 items-center rounded-full border border-divider-strong px-5 text-sm font-semibold text-white transition hover:border-white">
                Listen on Apple Music
              </a>
            )}
          </div>
        </div>
      </section>
      <section className={`${PAGE_X} grid grid-cols-1 gap-0.5`}>
        {tracks.map((t, i) => (
          <TrackRow key={t.id} tracks={tracks} index={i} />
        ))}
      </section>
      <div className={`${PAGE_X} pt-10`}>
        <MusicCredits />
      </div>
    </main>
  );
}
