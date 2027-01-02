import { useEffect, useMemo, useState } from "react";
import { useTmdbSearch } from "../../hooks/useRequests";
import { useTitleFacts, type Existing, type FoundTitle, type Kind, type NewUpload, type ReadGroup, type TitleFacts } from "../../lib/upload/api";
import { bytes } from "../../lib/upload/format";
import type { FileInfo } from "../../lib/upload/mkvInfo";

const FIELD = "min-h-11 w-full rounded-xl border border-divider-strong bg-background px-3 text-sm text-white placeholder:text-text-tertiary";
const SECONDARY = "min-h-11 rounded-xl border border-divider-strong px-4 text-sm font-semibold text-white transition hover:bg-surface-hover disabled:opacity-40";
const POSTER = "https://image.tmdb.org/t/p/w185";

export type Picked = { key: string; file: File; info: FileInfo | null | undefined };
type Row = Picked & { season: number | null; episode: number | null; version: string; /** "add", "skip", or the file it takes the place of. */ action: string | null };
type Ready = { file: File; upload: Omit<NewUpload, "publish"> }[];

/** One film or series among what was dropped: what Campfire takes it for, put right where it's wrong.
 * Tells the page what's ready to go, and how many files still need the admin. */
export default function UploadTitle({ group, files, onReady }: { group: ReadGroup; files: Picked[]; onReady: (ready: Ready, asking: number) => void }) {
  const [kind, setKind] = useState<Kind>(group.kind);
  const [title, setTitle] = useState<FoundTitle | null>(group.match);
  const [choosing, setChoosing] = useState(!group.match);
  /** A home video, say: kept under its own name, with nothing from TMDb. */
  const [ownName, setOwnName] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, Partial<Row>>>({});

  const rows = useMemo(
    () =>
      files.map((picked): Row => {
        const read = group.files.find((f) => f.key === picked.key);
        return { ...picked, season: read?.season ?? 1, episode: read?.episode ?? null, version: read?.version ?? "", action: null, ...edits[picked.key] };
      }),
    [files, group, edits],
  );
  const edit = (key: string, change: Partial<Row>) => setEdits((e) => ({ ...e, [key]: { ...e[key], ...change } }));
  const seasons = [...new Set(rows.map((r) => r.season ?? 1))].sort((a, b) => a - b);
  const facts = useTitleFacts(kind, title?.tmdbId ?? null, kind === "tv" ? seasons : []);
  const known = title && !facts.isPlaceholderData ? facts.data : undefined;
  const name = title?.title ?? ownName;

  const judged = rows.map((row) => ({ row, ...judge(row, rows, kind, known, !!title && facts.isLoading) }));
  const going = name && !choosing ? judged.filter((j) => j.state === "ready") : [];
  const asking = !name || choosing ? rows.length : judged.filter((j) => j.state === "asks" || j.state === "reading").length;

  // Handed up whenever it changes, by what it says rather than by which object it is.
  const ready: Ready = going.map(({ row }) => ({
    file: row.file,
    upload: {
      fileName: row.file.name, size: row.file.size, modified: row.file.lastModified, kind, tmdbId: title?.tmdbId ?? null, title: name!, year: title?.year ?? null,
      season: kind === "tv" ? row.season : null, episode: kind === "tv" ? row.episode : null, episodeName: kind === "tv" ? episodeName(known, row) : null,
      version: kind === "movie" ? row.version.trim() || null : null, replaces: row.action && row.action !== "add" ? row.action : null,
    },
  }));
  const said = JSON.stringify([ready.map((r) => r.upload), asking]);
  useEffect(() => {
    onReady(ready, asking);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [said]);

  const taken = judged.filter((j) => j.there);
  const poster = title?.posterPath ?? known?.posterPath;

  return (
    <section className="grid grid-cols-1 gap-5 rounded-3xl border border-divider bg-surface p-5 sm:p-6">
      <header className="flex flex-wrap items-center gap-5 rounded-2xl bg-accent-soft p-4 sm:p-5">
        {poster ? (
          <img src={`${POSTER}${poster}`} alt="" className="h-36 w-24 rounded-xl object-cover" />
        ) : (
          <div aria-hidden="true" className="grid h-36 w-24 place-items-center rounded-xl bg-background p-2 text-center font-display text-lg text-text-secondary">
            {name ?? "?"}
          </div>
        )}
        <div className="min-w-0 flex-1 basis-60">
          <p className="text-sm font-semibold text-amber">{!name ? "Campfire doesn't know this one" : known?.existing.length ? "You already have" : "This looks like"}</p>
          <h2 className="font-display text-4xl tracking-wide text-white sm:text-5xl">{name ?? group.query}</h2>
          <p className="text-sm text-text-secondary">
            {[kind === "tv" ? "Series" : "Film", title?.year, `${rows.length} ${rows.length === 1 ? "file" : "files"}`, bytes(rows.reduce((n, r) => n + r.file.size, 0))].filter(Boolean).join(" · ")}
          </p>
        </div>
        {!choosing && (
          <button type="button" className={SECONDARY} onClick={() => setChoosing(true)}>
            It's something else
          </button>
        )}
      </header>

      {choosing && (
        <TitleSearch
          start={group.query}
          kind={kind}
          onKind={setKind}
          onPick={(found) => {
            setKind(found.tmdbType);
            setTitle(found);
            setOwnName(null);
            setEdits({});
            setChoosing(false);
          }}
          onOwnName={(typed) => {
            setTitle(null);
            setOwnName(typed);
            setChoosing(false);
          }}
          onCancel={name ? () => setChoosing(false) : null}
        />
      )}
      {!choosing && facts.error && (
        <p role="alert" className="text-sm text-danger">
          {facts.error.message}{" "}
          <button type="button" className="underline" onClick={() => void facts.refetch()}>
            Try again
          </button>
        </p>
      )}

      {!choosing && kind === "tv" && (
        <>
          {taken.length > 1 && (
            <div className="flex flex-wrap items-center gap-3 text-sm text-white">
              {taken.length} of these are in Campfire already.
              <button type="button" className={SECONDARY} onClick={() => taken.forEach((j) => edit(j.row.key, { action: j.there!.fileId }))}>
                Replace them all
              </button>
              <button type="button" className={SECONDARY} onClick={() => taken.forEach((j) => edit(j.row.key, { action: "skip" }))}>
                Leave them all out
              </button>
            </div>
          )}
          {seasons.map((season) => (
            <SeasonTable
              key={season}
              season={season}
              showSeason={seasons.length > 1 || season !== 1}
              facts={known}
              rows={judged.filter((j) => (j.row.season ?? 1) === season).sort((a, b) => (a.row.episode ?? 1e6) - (b.row.episode ?? 1e6) || a.row.file.name.localeCompare(b.row.file.name))}
              edit={edit}
            />
          ))}
        </>
      )}
      {!choosing && kind === "movie" && judged.map((j) => <FilmFile key={j.row.key} {...j} existing={known?.existing ?? []} edit={(change) => edit(j.row.key, change)} />)}
    </section>
  );
}

const episodeName = (facts: TitleFacts | undefined, row: Row) =>
  facts?.seasons.find((s) => s.season === row.season)?.episodes.find((e) => e.episode === row.episode)?.name ?? null;

type Judged = { row: Row; state: "ready" | "asks" | "out" | "reading"; label: string; detail: string | null; there: Existing | null };

/** Whether a file can go, and what's in its way if not. */
function judge(row: Row, all: Row[], kind: Kind, facts: TitleFacts | undefined, loading: boolean): Omit<Judged, "row"> {
  const there = kind === "tv" && row.episode !== null ? (facts?.existing.find((e) => e.season === row.season && e.episode === row.episode) ?? null) : null;
  const is = (state: Judged["state"], label: string, detail: string | null = null) => ({ state, label, detail, there });
  if (row.action === "skip") return is("out", "Left out");
  if (row.info === undefined || loading) return is("reading", "Reading it");
  if (row.info?.problem === "cut-short") return is("out", "Cut short", "This copy stops part-way. Get it again before uploading");
  if (kind === "tv") {
    if (row.episode === null) return is("asks", "Needs you");
    if (all.some((o) => o !== row && o.action !== "skip" && o.season === row.season && o.episode === row.episode)) return is("asks", "Needs you", "Another file is the same episode");
    if (there && row.action === null) return is("asks", "Already there");
  } else if (facts?.existing.length && row.action === null) return is("asks", "Needs you");
  if (row.info?.problem === "no-index") return is("ready", "Ready", "It has no index, so viewers can't skip through it");
  if (row.info?.appsOnly) return is("ready", "Apps only", "4K is too heavy for most browsers");
  return is("ready", row.action && row.action !== "add" ? "Replaces" : "Ready");
}

const TONE: Record<Judged["state"], string> = { ready: "bg-live/15 text-live", asks: "bg-accent text-black", out: "bg-surface-hover text-text-secondary", reading: "bg-surface-hover text-text-secondary" };

function Status({ state, label, detail }: Pick<Judged, "state" | "label" | "detail">) {
  return (
    <>
      <span className={`inline-block rounded-full px-3 py-1 text-xs font-bold whitespace-nowrap ${TONE[state]}`}>{label}</span>
      {detail && <span className="mt-1 block max-w-52 text-xs text-text-secondary">{detail}</span>}
    </>
  );
}
const listed = (names: string[]) => [...new Set(names)].join(", ") || "None";

function SeasonTable({
  season,
  showSeason,
  facts,
  rows,
  edit,
}: {
  season: number;
  showSeason: boolean;
  facts: TitleFacts | undefined;
  rows: Judged[];
  edit: (key: string, change: Partial<Row>) => void;
}) {
  const episodes = facts?.seasons.find((s) => s.season === season)?.episodes ?? [];
  return (
    <div>
      {showSeason && <h3 className="mb-2 font-display text-2xl tracking-wide text-white">{season === 0 ? "Specials" : `Season ${season}`}</h3>}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[860px] text-left text-sm">
          <thead className="text-xs text-text-tertiary">
            <tr className="border-b border-divider">
              {["Season", "Episode", "Picture", "Sound", "Subtitles", "Size", "Status"].map((h) => (
                <th key={h} scope="col" className="py-2 pr-4 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ row, there, ...status }) => (
              <tr key={row.key} className="border-b border-divider align-top last:border-0">
                <td className="w-20 py-3 pr-4">
                  <input
                    type="number"
                    min={0}
                    max={99}
                    aria-label={`Season of ${row.file.name}`}
                    className={`${FIELD} px-2`}
                    value={row.season ?? ""}
                    onChange={(e) => e.target.value !== "" && edit(row.key, { season: Math.min(99, Math.max(0, Math.floor(Number(e.target.value)))), action: null })}
                  />
                </td>
                <td className="w-[36%] py-3 pr-4">
                  {episodes.length > 0 ? (
                    <select
                      aria-label={`Episode of ${row.file.name}`}
                      className={FIELD}
                      value={row.episode ?? ""}
                      onChange={(e) => edit(row.key, { episode: Number(e.target.value) || null, action: null })}
                    >
                      <option value="">Which episode is this?</option>
                      {row.episode !== null && !episodes.some((e) => e.episode === row.episode) && <option value={row.episode}>{row.episode}. Not on TMDb</option>}
                      {episodes.map((e) => (
                        <option key={e.episode} value={e.episode}>
                          {e.episode}. {e.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="number"
                      min={1}
                      aria-label={`Episode of ${row.file.name}`}
                      placeholder="Which episode is this?"
                      className={FIELD}
                      value={row.episode ?? ""}
                      onChange={(e) => edit(row.key, { episode: Math.floor(Number(e.target.value)) || null, action: null })}
                    />
                  )}
                  <p className="mt-1.5 font-mono text-xs break-all text-text-tertiary">{row.file.name}</p>
                </td>
                <td className="py-3 pr-4 text-text-secondary">{row.info?.picture ?? "–"}</td>
                <td className="py-3 pr-4 text-text-secondary">{row.info ? listed(row.info.audio) : "–"}</td>
                <td className="py-3 pr-4 text-text-secondary">{row.info ? listed(row.info.subtitles) : "–"}</td>
                <td className="py-3 pr-4 whitespace-nowrap text-text-secondary tabular-nums">{bytes(row.file.size)}</td>
                <td className="w-52 py-3">
                  <Status {...status} />
                  {there && (
                    <select
                      aria-label={`What to do with ${row.file.name}`}
                      className={`${FIELD} mt-2`}
                      value={row.action ?? ""}
                      onChange={(e) => edit(row.key, { action: e.target.value || null })}
                    >
                      <option value="">Pick one</option>
                      <option value={there.fileId}>Replace the one there{there.sizeBytes ? ` (${bytes(there.sizeBytes)})` : ""}</option>
                      <option value="skip">Leave this one out</option>
                    </select>
                  )}
                  {!there && (
                    <button type="button" className="mt-2 block text-xs text-text-secondary underline hover:text-white" onClick={() => edit(row.key, { action: row.action === "skip" ? null : "skip" })}>
                      {row.action === "skip" ? "Put it back" : "Leave it out"}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const CUTS = ["Extended", "OTT", "Director's cut", "Uncut"];

function FilmFile({ row, state, label, detail, existing, edit }: Judged & { existing: Existing[]; edit: (change: Partial<Row>) => void }) {
  const adding = existing.length === 0 || row.action === "add";
  const card = (on: boolean) => `grid gap-1 rounded-2xl border p-4 text-left transition ${on ? "border-accent bg-accent-soft" : "border-divider-strong hover:bg-surface-hover"}`;
  const heading = "font-display text-2xl tracking-wide text-white";
  return (
    <div className="grid grid-cols-1 gap-4 border-t border-divider pt-5 first-of-type:border-0 first-of-type:pt-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-mono text-sm break-all text-white">{row.file.name}</p>
          <p className="text-sm text-text-secondary">
            {[row.info?.picture, row.info && listed(row.info.audio), row.info && `subtitles: ${listed(row.info.subtitles)}`, bytes(row.file.size)].filter(Boolean).join(" · ")}
          </p>
        </div>
        <div>
          <Status state={state} label={label} detail={detail} />
        </div>
      </div>
      {existing.length > 0 && (
        <div role="group" aria-label="What this file is" className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          <button type="button" aria-pressed={row.action === "add"} className={card(row.action === "add")} onClick={() => edit({ action: "add" })}>
            <span className={heading}>Another cut</span>
            <span className="text-sm text-text-secondary">Keeps the one you have. Viewers pick between them.</span>
          </button>
          {existing.map((e) => (
            <button key={e.fileId} type="button" aria-pressed={row.action === e.fileId} className={card(row.action === e.fileId)} onClick={() => edit({ action: e.fileId })}>
              <span className={heading}>A better copy{existing.length > 1 || e.label ? ` of ${e.label ?? "the original"}` : ""}</span>
              <span className="text-sm text-text-secondary">
                Takes the place of {e.driveName}
                {e.sizeBytes ? ` (${bytes(e.sizeBytes)})` : ""}. Everyone's saved place stays.
              </span>
            </button>
          ))}
          <button type="button" aria-pressed={row.action === "skip"} className={card(row.action === "skip")} onClick={() => edit({ action: "skip" })}>
            <span className={heading}>Leave it out</span>
            <span className="text-sm text-text-secondary">Don't upload this file.</span>
          </button>
        </div>
      )}
      {adding && state !== "out" && (
        <div className="grid gap-2">
          <label className="grid gap-1.5 text-sm font-semibold text-white">
            {existing.length > 0 ? "What should people call this cut?" : "Is it a special cut? Leave empty if not"}
            <input className={FIELD} maxLength={40} value={row.version} placeholder={existing.length > 0 ? "Extended" : ""} onChange={(e) => edit({ version: e.target.value })} />
          </label>
          <div className="flex flex-wrap gap-2">
            {CUTS.map((cut) => (
              <button
                key={cut}
                type="button"
                aria-pressed={row.version === cut}
                className={`min-h-9 rounded-full border px-4 text-sm transition ${row.version === cut ? "border-accent bg-accent text-black" : "border-divider-strong text-white hover:bg-surface-hover"}`}
                onClick={() => edit({ version: row.version === cut ? "" : cut })}
              >
                {cut}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function TitleSearch({
  start,
  kind,
  onKind,
  onPick,
  onOwnName,
  onCancel,
}: {
  start: string;
  kind: Kind;
  onKind: (kind: Kind) => void;
  onPick: (found: FoundTitle) => void;
  onOwnName: (name: string) => void;
  onCancel: (() => void) | null;
}) {
  const [typed, setTyped] = useState(start);
  const [query, setQuery] = useState(start);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed), 350);
    return () => clearTimeout(timer);
  }, [typed]);
  const search = useTmdbSearch(query, true);
  const results = search.data?.results ?? [];
  return (
    <div className="grid grid-cols-1 gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid flex-1 basis-64 gap-1.5 text-sm font-semibold text-white">
          Which title is it?
          <input className={FIELD} value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Film or series name" />
        </label>
        {onCancel && (
          <button type="button" className={SECONDARY} onClick={onCancel}>
            Keep what it was
          </button>
        )}
      </div>
      {search.error && <p className="text-sm text-danger">{search.error.message}</p>}
      {search.isFetching && results.length === 0 && <p className="text-sm text-text-secondary">Looking…</p>}
      {results.length > 0 && (
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {results.map((r) => (
            <li key={`${r.tmdbType}:${r.tmdbId}`}>
              <button
                type="button"
                className="flex w-full items-center gap-3 rounded-2xl border border-divider-strong p-2.5 text-left transition hover:bg-surface-hover"
                onClick={() => onPick({ tmdbType: r.tmdbType, tmdbId: r.tmdbId, title: r.title, year: r.year, posterPath: r.posterUrl ? `/${r.posterUrl.split("/").pop()}` : null })}
              >
                {r.posterUrl ? <img src={r.posterUrl} alt="" className="h-18 w-12 rounded-lg object-cover" /> : <span className="h-18 w-12 rounded-lg bg-surface-hover" />}
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-white">{r.title}</span>
                  <span className="text-xs text-text-secondary">{[r.tmdbType === "tv" ? "Series" : "Film", r.year].filter(Boolean).join(" · ")}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {typed.trim() && (
        <div className="flex flex-wrap items-center gap-3 text-sm text-text-secondary">
          Not a film or series anyone else has?
          <select aria-label="Film or series" className={`${FIELD} w-auto`} value={kind} onChange={(e) => onKind(e.target.value as Kind)}>
            <option value="movie">Film</option>
            <option value="tv">Series</option>
          </select>
          <button type="button" className={SECONDARY} onClick={() => onOwnName(typed.trim())}>
            Just call it “{typed.trim()}”
          </button>
        </div>
      )}
    </div>
  );
}
