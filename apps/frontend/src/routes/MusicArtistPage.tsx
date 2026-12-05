import { useNavigate, useParams } from "react-router-dom";
import Rail from "../components/Rail";
import { AlbumCard, MusicCredits, PlayIcon, TrackRow } from "../components/music/MusicParts";
import { ErrorCard, Skeleton } from "../components/ui/States";
import { PAGE_X } from "../lib/layout";
import { artworkAt, useMusicArtist } from "../lib/music";
import { useMusicPlayer } from "../lib/musicPlayer";

/** An artist: their songs (Apple's order, most popular first) and albums, newest first. */
export default function MusicArtistPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const found = useMusicArtist(id);
  const player = useMusicPlayer();

  if (found.isLoading) {
    return (
      <main className={`w-full flex-1 ${PAGE_X} py-8`}>
        <Skeleton className="h-56 w-full" />
      </main>
    );
  }
  if (!found.data) {
    return (
      <main className={`w-full flex-1 ${PAGE_X} py-8`}>
        <ErrorCard title="This artist didn't load" message="Apple doesn't know them, or isn't answering right now." onRetry={() => found.refetch()} retrying={found.isFetching} />
      </main>
    );
  }
  const { artist, tracks, albums } = found.data;
  const cover = artworkAt(artist.artworkUrl, 1000);
  return (
    <main className="w-full flex-1 pb-16">
      <section className="relative overflow-hidden">
        {cover && <img src={cover} alt="" className="absolute inset-0 h-full w-full scale-110 object-cover opacity-40 blur-2xl" />}
        <div className="absolute inset-0 bg-gradient-to-t from-background via-background/60 to-transparent" />
        <div className={`relative ${PAGE_X} pt-6 pb-8`}>
          <button type="button" onClick={() => navigate(-1)} className="text-sm text-text-secondary hover:text-white">
            ← Back
          </button>
          <div className="mt-6 flex flex-wrap items-end gap-6">
            <span className="block h-36 w-36 overflow-hidden rounded-full bg-surface shadow-2xl sm:h-48 sm:w-48">
              {artist.artworkUrl && <img src={artworkAt(artist.artworkUrl, 400) ?? artist.artworkUrl} alt="" className="h-full w-full object-cover" />}
            </span>
            <div className="min-w-0">
              <p className="font-display text-xs tracking-[0.18em] text-text-tertiary uppercase">{artist.genre ?? "Artist"}</p>
              <h1 className="mt-1 font-display text-5xl leading-none text-white sm:text-7xl">{artist.name}</h1>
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
                {artist.url && (
                  <a href={artist.url} target="_blank" rel="noreferrer noopener" className="inline-flex min-h-11 items-center rounded-full border border-divider-strong px-5 text-sm font-semibold text-white transition hover:border-white">
                    Apple Music
                  </a>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>
      {tracks.length > 0 && (
        <section className={PAGE_X}>
          <h2 className="mb-2 font-display text-2xl tracking-wide text-white">Songs</h2>
          <div className="grid grid-cols-1 gap-0.5 xl:grid-cols-2 xl:gap-x-6">
            {tracks.map((t, i) => (
              <TrackRow key={t.id} tracks={tracks} index={i} />
            ))}
          </div>
        </section>
      )}
      {albums.length > 0 && (
        <div className="pt-6">
          <Rail title="Albums">
            {albums.map((a) => (
              <div key={a.id} className="w-[150px] shrink-0 snap-start py-2 sm:w-[176px]">
                <AlbumCard album={a} />
              </div>
            ))}
          </Rail>
        </div>
      )}
      <div className={`${PAGE_X} pt-10`}>
        <MusicCredits />
      </div>
    </main>
  );
}
