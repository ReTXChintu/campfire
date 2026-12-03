import { useState } from "react";
import { useSeriesEpisodes, type SeriesEpisode, type SeriesEpisodes } from "../../lib/play";
import { progressPercent } from "../../lib/progress";
import { airDateLabel, runtimeLabel } from "../../lib/tmdbFormat";
import { Skeleton } from "../ui/States";
import SourceMenu from "./SourceMenu";

/** How many episodes show before "Show all". */
const FIRST = 12;

function PlayBadge({ size = "h-11 w-11" }: { size?: string }) {
  return (
    <span className={`grid ${size} place-items-center rounded-full border-2 border-white bg-black/55 text-white`}>
      <svg viewBox="0 0 24 24" className="ml-0.5 h-5 w-5" fill="currentColor" aria-hidden="true">
        <polygon points="7,4 20,12 7,20" />
      </svg>
    </span>
  );
}

/** One episode, laid out as on the big streaming services: its number, a still with a play button,
 * the name with its length, and what happens. Choosing it opens the sources to play it from. */
function Row({
  seriesId,
  season,
  episode,
  current,
  open,
  onToggle,
}: {
  seriesId: string;
  season: number;
  episode: SeriesEpisode;
  current: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const percent = progressPercent(episode.progress ?? undefined);
  const runtime = runtimeLabel(episode.runtimeMinutes);
  // The episode Play at the top means, marked in the accent colour.
  const lead = current ? (episode.progress && !episode.progress.completed ? "Continue" : "Up next") : null;
  const notes = [
    episode.progress?.completed ? "Watched" : null,
    episode.aired ? null : "Not out yet",
    airDateLabel(episode.airDate),
  ].filter(Boolean);

  const body = (
    <>
      <span className="hidden w-8 shrink-0 text-center font-display text-3xl text-text-tertiary sm:block" aria-hidden="true">
        {episode.number}
      </span>
      <span className="relative block aspect-video w-36 shrink-0 overflow-hidden rounded-lg bg-surface sm:w-48 lg:w-56">
        {episode.stillUrl && <img src={episode.stillUrl} alt="" loading="lazy" className="h-full w-full object-cover" />}
        <span className="absolute left-1.5 top-1.5 rounded bg-black/70 px-1.5 text-xs font-bold text-white sm:hidden" aria-hidden="true">
          {episode.number}
        </span>
        {episode.aired && (
          <span
            className={`absolute inset-0 grid place-items-center bg-black/25 transition ${
              current || open ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
            }`}
          >
            <PlayBadge />
          </span>
        )}
        {percent > 0 && (
          <span className="absolute inset-x-0 bottom-0 h-1 bg-white/25">
            <span
              className={`block h-full ${episode.progress?.completed ? "bg-live" : "bg-accent"}`}
              style={{ width: `${percent}%` }}
            />
          </span>
        )}
      </span>
      <span className="min-w-0 flex-1 self-start pt-1">
        <span className="flex items-baseline justify-between gap-3">
          <span className="font-semibold text-white">{episode.name}</span>
          {runtime && <span className="shrink-0 text-sm text-text-secondary">{runtime}</span>}
        </span>
        {(lead || notes.length > 0) && (
          <span className="mt-0.5 block text-xs text-text-tertiary">
            {lead && <span className="font-bold text-accent">{lead}</span>}
            {lead && notes.length > 0 && " · "}
            {notes.join(" · ")}
          </span>
        )}
        {episode.overview && (
          <span className="mt-1.5 line-clamp-2 max-w-[90ch] text-sm leading-relaxed text-text-secondary sm:line-clamp-3">
            {episode.overview}
          </span>
        )}
      </span>
    </>
  );
  const layout = `flex items-center gap-3 rounded-xl p-3 text-left sm:gap-5 sm:p-4 ${current || open ? "bg-surface" : ""}`;
  return (
    <li>
      {episode.aired ? (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-label={`Play episode ${episode.number}, ${episode.name}`}
          className={`group w-full ${layout} transition hover:bg-surface-hover`}
        >
          {body}
        </button>
      ) : (
        <div className={`${layout} opacity-50`}>{body}</div>
      )}
      {open && (
        <div className="mx-3 mb-3 mt-1 rounded-xl border border-divider bg-black/25 p-4 sm:mx-4">
          <SourceMenu
            title={{ type: "tv", id: seriesId, season, episode: episode.number }}
            heading={`Play S${season} E${episode.number} · ${episode.name}, from`}
          />
        </div>
      )}
    </li>
  );
}

/** "Season 2 ▾" beside the heading: every season, with how many episodes each has. */
function SeasonPicker({ data, onPick }: { data: SeriesEpisodes; onPick: (season: number) => void }) {
  if (data.seasons.length < 2) return null;
  return (
    <label className="relative">
      <span className="sr-only">Season</span>
      <select
        value={data.season}
        onChange={(event) => onPick(Number(event.target.value))}
        className="min-h-11 cursor-pointer appearance-none rounded-md border border-white/40 bg-[#242424] py-2 pl-4 pr-10 text-base font-bold text-white outline-none transition hover:border-white focus:border-white"
      >
        {data.seasons.map((s) => (
          <option key={s.number} value={s.number}>
            {s.name} ({s.count} {s.count === 1 ? "episode" : "episodes"})
          </option>
        ))}
      </select>
      <svg
        viewBox="0 0 24 24"
        className="pointer-events-none absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 text-white"
        fill="none"
        stroke="currentColor"
        strokeWidth={2.5}
        aria-hidden="true"
      >
        <path d="M6 9l6 6 6-6" />
      </svg>
    </label>
  );
}

/** A series' episodes, a season at a time, opened on the one the viewer is in. Choosing an
 * episode shows the sources to play it from, right under it. */
export default function EpisodeList({ seriesId, headingClass }: { seriesId: string; headingClass: string }) {
  const [season, setSeason] = useState<number | null>(null);
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const { data, isLoading, isPlaceholderData } = useSeriesEpisodes(seriesId, season);
  if (isLoading) return <Skeleton className="h-64 w-full" />;
  if (!data) return null;
  // Opened far enough to show the episode they're in.
  const resumeAt = data.resume.season === data.season ? data.episodes.findIndex((e) => e.number === data.resume.episode) : -1;
  const limit = all ? data.episodes.length : Math.max(FIRST, resumeAt + 3);
  const current = data.seasons.find((s) => s.number === data.season);

  return (
    <section aria-labelledby="detail-episodes-heading" className="grid gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-divider pb-4">
        <div>
          <h3 id="detail-episodes-heading" className={headingClass}>
            Episodes
          </h3>
          <p className="mt-1 text-sm text-text-secondary">
            {current?.name ?? `Season ${data.season}`} · {data.episodes.length}{" "}
            {data.episodes.length === 1 ? "episode" : "episodes"}
          </p>
        </div>
        <SeasonPicker
          data={data}
          onPick={(picked) => {
            setSeason(picked);
            setAll(false);
            setOpen(null);
          }}
        />
      </div>
      <ol className={`grid gap-1 ${isPlaceholderData ? "opacity-50" : ""}`}>
        {data.episodes.slice(0, limit).map((episode) => (
          <Row
            key={`${data.season}-${episode.number}`}
            seriesId={seriesId}
            season={data.season}
            episode={episode}
            current={data.resume.season === data.season && data.resume.episode === episode.number}
            open={open === episode.number}
            onToggle={() => setOpen((at) => (at === episode.number ? null : episode.number))}
          />
        ))}
      </ol>
      {data.episodes.length > limit && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="min-h-11 justify-self-center rounded-full border border-divider-strong px-6 text-sm font-semibold text-white transition hover:bg-surface-hover"
        >
          Show all {data.episodes.length} episodes
        </button>
      )}
    </section>
  );
}
