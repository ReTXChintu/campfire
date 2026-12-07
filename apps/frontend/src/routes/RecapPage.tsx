import { useEffect } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { apiGet } from "../lib/api";
import { EmptyState, ErrorCard, Skeleton } from "../components/ui/States";
import { PAGE_X } from "../lib/layout";
import { targetHref, type NotificationTarget } from "../lib/notifications";

type RecapTitle = {
  title: string;
  kind: "movie" | "tv";
  posterUrl: string | null;
  episodes: number | null;
  minutes: number;
  target: Exclude<NotificationTarget, { kind: "requests" }>;
};
type Recap = {
  period: "month" | "year";
  label: string;
  minutes: number;
  films: number;
  series: number;
  episodes: number;
  genres: { name: string; minutes: number }[];
  titles: RecapTitle[];
};

/** "3 h 15 min", "45 min". */
function duration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h === 0 ? `${m} min` : m === 0 ? `${h} h` : `${h} h ${m} min`;
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-divider bg-surface p-5">
      <p className="text-xs font-semibold tracking-wide text-text-tertiary uppercase">{label}</p>
      <p className="mt-1 font-display text-3xl tracking-wide text-white sm:text-4xl">{value}</p>
    </div>
  );
}

/** The viewer's month or year in review, from their own watch history (backend lib/recap.ts). */
export default function RecapPage() {
  const [params, setParams] = useSearchParams();
  const period = params.get("period") === "year" ? "year" : "month";
  const recap = useQuery({ queryKey: ["recap", period], queryFn: () => apiGet<Recap>(`/api/recap?period=${period}`) });
  const data = recap.data;

  useEffect(() => {
    document.title = "In review · Campfire";
    return () => {
      document.title = "Campfire";
    };
  }, []);

  const most = data?.genres[0]?.minutes ?? 0;
  return (
    <main className={`w-full flex-1 ${PAGE_X} py-8`}>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-display text-xs tracking-[0.16em] text-text-tertiary uppercase">In review</p>
          <h1 className="font-display text-4xl tracking-wide text-white sm:text-5xl">{data ? `Your ${data.label}` : "Your watching"}</h1>
        </div>
        <div role="group" aria-label="Period" className="flex gap-2">
          {(["month", "year"] as const).map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={period === p}
              onClick={() => setParams(p === "month" ? {} : { period: p }, { replace: true })}
              className={`min-h-10 rounded-full border px-4 text-sm font-semibold transition ${
                period === p ? "border-white bg-white text-black" : "border-divider-strong text-white hover:bg-surface-hover"
              }`}
            >
              {p === "month" ? "This month" : "This year"}
            </button>
          ))}
        </div>
      </div>

      {recap.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-[104px]" />
          ))}
        </div>
      ) : recap.isError || !data ? (
        <ErrorCard message={recap.error?.message} onRetry={() => recap.refetch()} retrying={recap.isFetching} />
      ) : data.titles.length === 0 ? (
        <EmptyState
          title={`Nothing watched ${period === "month" ? "this month" : "this year"} yet`}
          message="What you play in Campfire shows up here."
          action={
            <Link to="/" className="inline-flex min-h-11 items-center rounded-lg bg-accent px-5 py-2.5 text-sm font-bold text-black transition hover:brightness-110">
              Find something to watch
            </Link>
          }
        />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            <Tile label="Time watched, about" value={duration(data.minutes)} />
            <Tile label={data.films === 1 ? "Film" : "Films"} value={String(data.films)} />
            <Tile label="Series" value={String(data.series)} />
            <Tile label={data.episodes === 1 ? "Episode" : "Episodes"} value={String(data.episodes)} />
          </div>

          <div className="mt-8 grid items-start gap-8 xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            {data.genres.length > 0 && (
              <section aria-labelledby="recap-genres" className="rounded-2xl border border-divider bg-surface p-5">
                <h2 id="recap-genres" className="mb-4 font-display text-xl tracking-wide text-white">
                  What you were in the mood for
                </h2>
                <ul className="grid gap-3">
                  {data.genres.map((genre) => (
                    <li key={genre.name}>
                      <div className="flex items-baseline justify-between gap-3 text-sm">
                        <span className="font-semibold text-white">{genre.name}</span>
                        <span className="text-text-tertiary">{duration(genre.minutes)}</span>
                      </div>
                      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-background">
                        <div className="h-full rounded-full bg-accent" style={{ width: `${most ? Math.max(4, (genre.minutes / most) * 100) : 0}%` }} />
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section aria-labelledby="recap-titles" className="min-w-0">
              <h2 id="recap-titles" className="mb-4 font-display text-xl tracking-wide text-white">
                What you watched most
              </h2>
              <ul className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 2xl:grid-cols-6">
                {data.titles.map((title) => (
                  <li key={`${title.target.kind}-${title.target.id}`}>
                    <Link to={targetHref(title.target)} className="group block">
                      <div className="aspect-[2/3] overflow-hidden rounded-xl border border-divider bg-surface transition group-hover:border-divider-strong">
                        {title.posterUrl && <img src={title.posterUrl} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />}
                      </div>
                      <p className="mt-2 truncate text-sm font-semibold text-white transition group-hover:text-amber">{title.title}</p>
                      <p className="text-xs text-text-tertiary">
                        {[duration(title.minutes), title.episodes ? `${title.episodes} ${title.episodes === 1 ? "episode" : "episodes"}` : null]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          </div>
          <p className="mt-8 text-[11px] text-text-tertiary">
            Counted from where each title was left when last played, so the time is approximate.
          </p>
        </>
      )}
    </main>
  );
}
