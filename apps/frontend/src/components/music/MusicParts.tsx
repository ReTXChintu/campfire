import { Link } from "react-router-dom";
import { artworkAt, trackTime, type MusicAlbum, type MusicArtist, type MusicTrack } from "../../lib/music";
import { useMusicPlayer } from "../../lib/musicPlayer";

export function PlayIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true">
      <polygon points="7,4 20,12 7,20" />
    </svg>
  );
}

export function PauseIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true">
      <rect x="6" y="4" width="4" height="16" rx="1" />
      <rect x="14" y="4" width="4" height="16" rx="1" />
    </svg>
  );
}

/** Animated bars: this song is the one playing. */
export function NowPlaying({ playing }: { playing: boolean }) {
  return (
    <span className="flex h-4 items-end gap-0.5" aria-label={playing ? "Playing" : "Paused"}>
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className={`w-1 rounded-sm bg-accent ${playing ? "motion-safe:animate-[eq_0.9s_ease-in-out_infinite]" : ""}`}
          style={{ height: `${[60, 100, 40][i]}%`, animationDelay: `${i * 0.15}s` }}
        />
      ))}
    </span>
  );
}

function Art({ url, size, className = "", round = false }: { url: string | null; size: number; className?: string; round?: boolean }) {
  return (
    <span className={`block shrink-0 overflow-hidden bg-surface ${round ? "rounded-full" : "rounded-md"} ${className}`}>
      {url && <img src={artworkAt(url, size) ?? url} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />}
    </span>
  );
}

/** "Preview" or "Full track": what a viewer is about to hear. */
export function LengthBadge({ track }: { track: MusicTrack }) {
  return track.full ? (
    <span className="rounded bg-live/15 px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-live uppercase">Full</span>
  ) : (
    <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-text-secondary uppercase">Preview</span>
  );
}

function ArtistLine({ track, className = "" }: { track: MusicTrack; className?: string }) {
  return track.artistId ? (
    <Link to={`/music/artist/${track.artistId}`} onClick={(e) => e.stopPropagation()} className={`hover:text-white hover:underline ${className}`}>
      {track.artist}
    </Link>
  ) : (
    <span className={className}>{track.artist}</span>
  );
}

/** One song in a list: its number (a play button under the pointer), cover, title and artist, album,
 * and length. The whole row plays it, with the list as the queue. */
export function TrackRow({ tracks, index, numbered = true }: { tracks: MusicTrack[]; index: number; numbered?: boolean }) {
  const player = useMusicPlayer();
  const track = tracks[index];
  const isCurrent = player.current?.id === track.id;
  const playable = !!track.streamUrl;
  return (
    <div
      role="button"
      tabIndex={playable ? 0 : -1}
      aria-disabled={!playable}
      aria-label={`${isCurrent && player.playing ? "Pause" : "Play"} ${track.title} by ${track.artist}`}
      onClick={() => playable && player.play(tracks, index)}
      onKeyDown={(e) => {
        if ((e.key === "Enter" || e.key === " ") && playable) {
          e.preventDefault();
          player.play(tracks, index);
        }
      }}
      className={`group grid cursor-pointer grid-cols-[2rem_44px_minmax(0,1fr)_auto] items-center gap-3 rounded-lg px-2 py-1.5 transition outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent lg:grid-cols-[2rem_44px_minmax(0,1.4fr)_minmax(0,1fr)_auto] ${
        isCurrent ? "bg-surface" : ""
      } ${playable ? "" : "cursor-default opacity-50"}`}
    >
      <span className="grid place-items-center text-sm text-text-tertiary tabular-nums">
        {isCurrent ? (
          <NowPlaying playing={player.playing} />
        ) : (
          <>
            <span className="group-hover:hidden">{numbered ? index + 1 : <PlayIcon className="h-3.5 w-3.5 opacity-0" />}</span>
            <PlayIcon className="hidden h-4 w-4 text-white group-hover:block" />
          </>
        )}
      </span>
      <Art url={track.artworkUrl} size={100} className="h-11 w-11" />
      <span className="min-w-0">
        <span className={`block truncate text-sm font-semibold ${isCurrent ? "text-accent" : "text-white"}`}>
          {track.title}
          {track.explicit && <span className="ml-1.5 rounded-sm bg-white/20 px-1 text-[9px] font-bold text-white align-middle">E</span>}
        </span>
        <ArtistLine track={track} className="block truncate text-xs text-text-tertiary" />
      </span>
      <span className="hidden min-w-0 truncate text-sm text-text-tertiary lg:block">
        {track.albumId ? (
          <Link to={`/music/album/${track.albumId}`} onClick={(e) => e.stopPropagation()} className="hover:text-white hover:underline">
            {track.album}
          </Link>
        ) : (
          (track.genre ?? "")
        )}
      </span>
      <span className="flex items-center gap-3 text-xs text-text-tertiary tabular-nums">
        <LengthBadge track={track} />
        <span className="hidden w-9 text-right sm:inline">{trackTime(track.durationMs)}</span>
      </span>
    </div>
  );
}

/** A song as a cover with a play button over it; under it the title and artist. */
export function TrackCard({ tracks, index }: { tracks: MusicTrack[]; index: number }) {
  const player = useMusicPlayer();
  const track = tracks[index];
  const isCurrent = player.current?.id === track.id;
  return (
    <div className="group w-full">
      <button
        type="button"
        disabled={!track.streamUrl}
        onClick={() => player.play(tracks, index)}
        aria-label={`${isCurrent && player.playing ? "Pause" : "Play"} ${track.title} by ${track.artist}`}
        className="relative block aspect-square w-full overflow-hidden rounded-xl bg-surface ring-1 ring-divider outline-none transition group-hover:ring-white/60 focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
      >
        {track.artworkUrl && (
          <img src={artworkAt(track.artworkUrl, 400) ?? track.artworkUrl} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
        )}
        <span className="absolute top-2 left-2">
          <LengthBadge track={track} />
        </span>
        <span
          className={`absolute right-2 bottom-2 grid h-11 w-11 place-items-center rounded-full bg-accent text-black shadow-lg transition ${
            isCurrent ? "opacity-100" : "translate-y-2 opacity-0 group-hover:translate-y-0 group-hover:opacity-100 group-focus-within:opacity-100"
          }`}
        >
          {isCurrent && player.playing ? <PauseIcon /> : <PlayIcon className="ml-0.5 h-5 w-5" />}
        </span>
      </button>
      <p className={`mt-2 truncate text-sm font-semibold ${isCurrent ? "text-accent" : "text-white"}`}>{track.title}</p>
      <ArtistLine track={track} className="block truncate text-xs text-text-tertiary" />
    </div>
  );
}

export function AlbumCard({ album }: { album: MusicAlbum }) {
  return (
    <Link to={`/music/album/${album.id}`} className="group block w-full outline-none">
      <span className="block aspect-square overflow-hidden rounded-xl bg-surface ring-1 ring-divider transition group-hover:ring-white/60 group-focus-visible:ring-2 group-focus-visible:ring-accent">
        {album.artworkUrl && (
          <img src={artworkAt(album.artworkUrl, 400) ?? album.artworkUrl} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
        )}
      </span>
      <span className="mt-2 block truncate text-sm font-semibold text-white">{album.title}</span>
      <span className="block truncate text-xs text-text-tertiary">{[album.artist, album.year].filter(Boolean).join(" · ")}</span>
    </Link>
  );
}

export function ArtistCard({ artist }: { artist: MusicArtist }) {
  return (
    <Link to={`/music/artist/${artist.id}`} className="group block w-full text-center outline-none">
      <Art url={artist.artworkUrl} size={300} round className="mx-auto aspect-square w-full ring-1 ring-divider transition group-hover:ring-white/60" />
      <span className="mt-2 block truncate text-sm font-semibold text-white">{artist.name}</span>
      <span className="block truncate text-xs text-text-tertiary">{artist.genre ?? "Artist"}</span>
    </Link>
  );
}

/** Where the data comes from, as Apple's and Audius' terms ask. */
export function MusicCredits() {
  return (
    <p className="text-xs text-text-tertiary">
      Charts, artwork and 30-second previews from Apple Music; "Listen on Apple Music" plays the whole song there. Full
      tracks from independent artists on Audius.
    </p>
  );
}
