import { useEffect } from "react";
import { Link } from "react-router-dom";
import { artworkAt } from "../../lib/music";
import { useMusicPlayer } from "../../lib/musicPlayer";
import { LengthBadge, PauseIcon, PlayIcon } from "./MusicParts";

const clock = (s: number) => (Number.isFinite(s) && s > 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : "0:00");

const ICON_BUTTON =
  "grid h-10 w-10 place-items-center rounded-full text-text-secondary transition hover:bg-surface-hover hover:text-white disabled:opacity-30";

/** The song playing, along the bottom of every page: cover, title, the controls and a seek bar,
 * volume, and where to hear it in full. Space plays and pauses when nothing else has the keyboard. */
export default function PlayerBar() {
  const p = useMusicPlayer();
  const track = p.current;

  // The page keeps room for the bar, so it never covers the end of a page.
  useEffect(() => {
    document.body.style.paddingBottom = track ? "92px" : "";
    return () => {
      document.body.style.paddingBottom = "";
    };
  }, [track]);

  useEffect(() => {
    if (!track) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== " " || (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON|VIDEO)$/.test(t.tagName)))) return;
      if (document.querySelector("video")) return; // a video page has its own Space
      e.preventDefault();
      p.toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [track, p]);

  if (!track) return null;
  const hasPrevious = p.queue.slice(0, p.index).some((t) => t.streamUrl);
  const hasNext = p.queue.slice(p.index + 1).some((t) => t.streamUrl);
  const percent = p.duration > 0 ? Math.min(100, (p.position / p.duration) * 100) : 0;

  return (
    <div
      role="region"
      aria-label="Music player"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-divider-strong bg-[var(--bg-elevated)]/95 px-4 backdrop-blur-md sm:px-6 lg:px-8"
    >
      <div className="grid h-[88px] grid-cols-[minmax(0,1fr)_auto] items-center gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 items-center gap-3">
          <span className="block h-14 w-14 shrink-0 overflow-hidden rounded-md bg-surface">
            {track.artworkUrl && <img src={artworkAt(track.artworkUrl, 120) ?? track.artworkUrl} alt="" className="h-full w-full object-cover" />}
          </span>
          <span className="min-w-0">
            <span className="flex items-center gap-2">
              {track.albumId ? (
                <Link to={`/music/album/${track.albumId}`} className="truncate text-sm font-semibold text-white hover:underline">
                  {track.title}
                </Link>
              ) : (
                <span className="truncate text-sm font-semibold text-white">{track.title}</span>
              )}
              <LengthBadge track={track} />
            </span>
            {track.artistId ? (
              <Link to={`/music/artist/${track.artistId}`} className="block truncate text-xs text-text-tertiary hover:text-white hover:underline">
                {track.artist}
              </Link>
            ) : (
              <span className="block truncate text-xs text-text-tertiary">{track.artist}</span>
            )}
            {p.failed && <span className="block text-xs text-danger">This one won't play. Try the next.</span>}
          </span>
        </div>

        <div className="flex flex-col items-center gap-1.5 md:min-w-0">
          <div className="flex items-center gap-1">
            <button type="button" onClick={p.previous} disabled={!hasPrevious && p.position < 3} aria-label="Previous" className={`${ICON_BUTTON} hidden sm:grid`}>
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor" aria-hidden="true">
                <rect x="5" y="5" width="2.5" height="14" rx="1" />
                <polygon points="19,5 9,12 19,19" />
              </svg>
            </button>
            <button
              type="button"
              onClick={p.toggle}
              aria-label={p.playing ? "Pause" : "Play"}
              className="grid h-11 w-11 place-items-center rounded-full bg-white text-black transition hover:scale-105"
            >
              {p.loading && p.playing ? (
                <span className="h-5 w-5 animate-spin rounded-full border-2 border-black/30 border-t-black" />
              ) : p.playing ? (
                <PauseIcon />
              ) : (
                <PlayIcon className="ml-0.5 h-5 w-5" />
              )}
            </button>
            <button type="button" onClick={p.next} disabled={!hasNext} aria-label="Next" className={ICON_BUTTON}>
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor" aria-hidden="true">
                <polygon points="5,5 15,12 5,19" />
                <rect x="16.5" y="5" width="2.5" height="14" rx="1" />
              </svg>
            </button>
          </div>
          <div className="hidden w-full items-center gap-2 text-[11px] text-text-tertiary tabular-nums md:flex">
            <span className="w-9 text-right">{clock(p.position)}</span>
            <input
              type="range"
              min={0}
              max={Math.max(1, p.duration)}
              step={0.5}
              value={Math.min(p.position, p.duration || 0)}
              onChange={(e) => p.seek(Number(e.target.value))}
              aria-label="Seek"
              className="h-1 w-full cursor-pointer accent-[var(--accent)]"
              style={{ background: `linear-gradient(to right, var(--accent) ${percent}%, rgba(255,255,255,0.18) ${percent}%)` }}
            />
            <span className="w-9">{clock(p.duration)}</span>
          </div>
        </div>

        <div className="hidden items-center justify-end gap-3 md:flex">
          {track.url && (
            <a
              href={track.url}
              target="_blank"
              rel="noreferrer noopener"
              className="truncate rounded-full border border-divider-strong px-3 py-1.5 text-xs font-semibold text-white transition hover:border-white"
            >
              {track.source === "apple" ? "Listen on Apple Music" : "Open on Audius"}
            </a>
          )}
          <label className="flex items-center gap-2 text-text-tertiary">
            <span className="sr-only">Volume</span>
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path d="M11 5 6 9H3v6h3l5 4V5z" />
              <path d="M15.5 8.5a5 5 0 0 1 0 7" />
            </svg>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={p.volume}
              onChange={(e) => p.setVolume(Number(e.target.value))}
              className="h-1 w-24 cursor-pointer accent-[var(--accent)]"
            />
          </label>
          <button type="button" onClick={p.close} aria-label="Close the player" className={ICON_BUTTON}>
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
}
