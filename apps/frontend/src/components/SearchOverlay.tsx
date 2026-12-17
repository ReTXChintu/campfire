import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useLibrary } from "../hooks/useCatalog";
import { useTmdbSearch } from "../hooks/useRequests";
import { titleParam } from "../lib/explore";
import type { TmdbSearchResult } from "../lib/types";
import type { CatalogListItem } from "../lib/catalogListItem";
import Poster from "./Poster";
import RequestModal from "./requests/RequestModal";
import { CardSkeletonRail, ErrorCard } from "./ui/States";
import { formatLabel, playsInBrowser } from "../lib/mediaFormat";
import { reasonLabel, searchItems, sortItems, type MatchReason } from "../lib/discovery";
import { forgetSearches, recentSearches, rememberSearch } from "../lib/browse";
import SearchStart from "./SearchStart";

/**
 * Search over the library and all of TMDb. The library part filters `GET /api/library`'s own folders
 * and videos client-side, so it's instant; it matches titles, genres and lead actors
 * (lib/discovery.ts), and says which when it isn't the title. TMDb's titles follow a moment later,
 * without the ones the library has already shown. A misspelled search is put right by the server for
 * TMDb's (`correctedTo`); the library's own allows for a wrong letter once TMDb hasn't got it as typed.
 */
type Result = { item: CatalogListItem; reason: MatchReason };

function search(items: CatalogListItem[], query: string, forgive: boolean): Result[] {
  const found: Result[] = searchItems(items, query, forgive);
  // A title match is what was most likely meant, so those lead; within each group, best rated.
  const byTitle = sortItems(found.filter((r) => r.reason.kind === "title").map((r) => r.item), "rating");
  const byOther = sortItems(found.filter((r) => r.reason.kind !== "title").map((r) => r.item), "rating");
  const reasonOf = new Map(found.map((r) => [r.item.id, r.reason]));
  return [...byTitle, ...byOther].map((item) => ({ item, reason: reasonOf.get(item.id)! }));
}

function ResultRow({
  item,
  reason,
  onNavigate,
}: {
  item: CatalogListItem;
  reason: MatchReason;
  onNavigate: () => void;
}) {
  const why = reasonLabel(reason);
  const isFolder = item.kind === "folder";
  const path = isFolder
    ? item.thumbnailFileId
      ? `/api/thumbnail-folder/${item.id}`
      : null
    : `/api/thumbnail/${item.id}`;

  return (
    <Link
      to={isFolder ? `/folder/${item.id}` : `/watch/${item.id}`}
      onClick={onNavigate}
      className="grid grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-3 rounded-xl border border-transparent p-2 transition hover:border-divider hover:bg-surface"
    >
      <Poster path={path} title={item.name} id={item.id} />
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold text-white">{item.name}</p>
        <p className="truncate text-xs text-text-tertiary">
          {why && <span className="text-amber">{why} · </span>}
          {isFolder
            ? "Series"
            : playsInBrowser(item.mimeType)
              ? `Film · ${formatLabel(item.mimeType)}`
              : `Film · ${formatLabel(item.mimeType)} · needs the app`}
          {item.year ? ` · ${item.year}` : ""}
        </p>
      </div>
      <span aria-hidden="true" className="px-2 text-text-tertiary">
        &rsaquo;
      </span>
    </Link>
  );
}

function TmdbRow({ result, onNavigate }: { result: TmdbSearchResult; onNavigate: () => void }) {
  return (
    <Link
      to={`/?title=${titleParam(result.tmdbType, result.tmdbId)}`}
      state={{ exploreOpened: true }}
      onClick={onNavigate}
      className="grid grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-3 rounded-xl border border-transparent p-2 transition hover:border-divider hover:bg-surface"
    >
      <span className="block aspect-[2/3] overflow-hidden rounded-lg bg-surface">
        {result.posterUrl && <img src={result.posterUrl} alt="" loading="lazy" className="h-full w-full object-cover" />}
      </span>
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold text-white">{result.title}</p>
        <p className="truncate text-xs text-text-tertiary">
          {[result.year, result.tmdbType === "tv" ? "Series" : "Film"].filter(Boolean).join(" · ")}
        </p>
      </div>
      <span aria-hidden="true" className="px-2 text-text-tertiary">
        &rsaquo;
      </span>
    </Link>
  );
}

export default function SearchOverlay({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [requestOpen, setRequestOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const { data, isLoading, error, refetch, isFetching } = useLibrary();
  const [recent, setRecent] = useState<string[]>(recentSearches);

  // Anything opened from here leaves the page, and search goes with it.
  const location = useLocation();
  const openedAt = useRef(location.key);
  useEffect(() => {
    if (!open) {
      openedAt.current = location.key;
      return;
    }
    if (location.key !== openedAt.current) onClose();
  }, [open, location.key, onClose]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setRequestOpen(false);
    }
  }, [open]);

  const needle = query.trim();

  // TMDb is asked once the typing pauses.
  const [asked, setAsked] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setAsked(needle), 300);
    return () => window.clearTimeout(timer);
  }, [needle]);
  const tmdb = useTmdbSearch(asked, open && asked.length >= 2);
  const searching = asked !== needle || tmdb.isFetching;
  const correctedTo = searching ? null : (tmdb.data?.correctedTo ?? null);
  // TMDb has it as typed, so it's spelled right: something like it in the library isn't it.
  const forgive = !searching && (correctedTo !== null || !tmdb.data?.results.length);
  const { series, films } = useMemo(() => {
    if (!data || needle.length === 0) return { series: [], films: [] };
    const exact = { series: search(data.folders, needle, false), films: search(data.videos, needle, false) };
    if (!forgive || exact.series.length + exact.films.length > 0) return exact;
    return { series: search(data.folders, needle, true), films: search(data.videos, needle, true) };
  }, [data, needle, forgive]);

  if (!open) return null;

  // A search that led somewhere is worth offering again.
  const opened = () => {
    setRecent(rememberSearch(needle));
    onClose();
  };

  const total = series.length + films.length;
  // What the library's own results already show.
  const shown = new Set([...series, ...films].map(({ item }) => `${item.tmdb?.type}:${item.tmdb?.id}`));
  const elsewhere = (tmdb.data?.results ?? []).filter((r) => !shown.has(`${r.tmdbType}:${r.tmdbId}`));

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Search films and series">
      <button
        type="button"
        aria-label="Close search"
        onClick={onClose}
        className="absolute inset-0 h-full w-full cursor-default bg-black/75 backdrop-blur-sm"
      />
      <div className="relative flex h-full flex-col gap-4 px-4 pt-5 pb-8 sm:px-6 lg:px-8">
        <div className="flex items-center gap-3 rounded-2xl border border-divider-strong bg-[var(--bg-elevated)] px-4 py-3 shadow-2xl">
          <svg
            viewBox="0 0 24 24"
            className="h-5 w-5 shrink-0 text-text-tertiary"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <label className="sr-only" htmlFor="library-search">
            Search titles
          </label>
          <input
            id="library-search"
            ref={inputRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") setRecent(rememberSearch(needle));
            }}
            autoComplete="off"
            placeholder="Search by title, genre or actor"
            className="min-w-0 flex-1 bg-transparent text-base text-white outline-none placeholder:text-text-tertiary"
          />
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2.5 py-1.5 text-xs font-semibold text-text-secondary transition hover:text-white"
          >
            Esc
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {error ? (
            <ErrorCard
              title="Search needs your library"
              message={error.message}
              onRetry={() => refetch()}
              retrying={isFetching}
            />
          ) : needle.length === 0 ? (
            <SearchStart
              recent={recent}
              onPickRecent={(q) => {
                setQuery(q);
                inputRef.current?.focus();
              }}
              onClearRecent={() => {
                forgetSearches();
                setRecent([]);
              }}
              onRequest={() => setRequestOpen(true)}
            />
          ) : isLoading ? (
            <CardSkeletonRail count={5} />
          ) : total === 0 && elsewhere.length === 0 && searching ? (
            <CardSkeletonRail count={5} />
          ) : total === 0 && elsewhere.length === 0 ? (
            <div className="mx-auto grid max-w-md place-items-center gap-3 py-14 text-center">
              <h2 className="font-display text-2xl tracking-wide text-white">
                No match for &ldquo;{query.trim()}&rdquo;
              </h2>
              <p className="text-sm text-text-secondary">
                Nothing by that name in the library or on TMDb. You can still ask for it.
              </p>
              <button
                type="button"
                onClick={() => setRequestOpen(true)}
                className="min-h-10 rounded-lg bg-accent px-5 py-2.5 text-sm font-bold text-black transition hover:brightness-110"
              >
                Request &ldquo;{query.trim()}&rdquo;
              </button>
            </div>
          ) : (
            <div className="grid gap-6 lg:grid-cols-2">
              {correctedTo && elsewhere.length > 0 && (
                <p role="status" className="text-sm text-text-secondary lg:col-span-2">
                  Showing results for <strong className="text-white">&ldquo;{correctedTo}&rdquo;</strong>
                </p>
              )}
              {series.length > 0 && (
                <section>
                  <h2 className="mb-2 font-display text-sm tracking-[0.16em] text-text-tertiary uppercase">
                    Series ({series.length})
                  </h2>
                  <div className="grid gap-1">
                    {series.map(({ item, reason }) => (
                      <ResultRow key={item.id} item={item} reason={reason} onNavigate={opened} />
                    ))}
                  </div>
                </section>
              )}
              {films.length > 0 && (
                <section>
                  <h2 className="mb-2 font-display text-sm tracking-[0.16em] text-text-tertiary uppercase">
                    Films ({films.length})
                  </h2>
                  <div className="grid gap-1">
                    {films.map(({ item, reason }) => (
                      <ResultRow key={item.id} item={item} reason={reason} onNavigate={opened} />
                    ))}
                  </div>
                </section>
              )}
              {elsewhere.length > 0 && (
                <section className="lg:col-span-2">
                  <h2 className="mb-2 font-display text-sm tracking-[0.16em] text-text-tertiary uppercase">
                    {total > 0 ? "Not in your library" : "Films and series"}
                  </h2>
                  <div className="grid gap-1 lg:grid-cols-2">
                    {elsewhere.map((r) => (
                      <TmdbRow key={`${r.tmdbType}-${r.tmdbId}`} result={r} onNavigate={opened} />
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      </div>

      <RequestModal open={requestOpen} onClose={() => setRequestOpen(false)} initialTitle={query.trim()} />
    </div>
  );
}
