import { useRef, useState } from "react";
import { useNetflixImport } from "../lib/tracking";

const MAX_BYTES = 5 * 1024 * 1024;

/** Settings' "Import from Netflix": takes the viewing-history file Netflix lets anyone download
 * from their own account, marks its films watched and tracks its series where they were left. */
export default function NetflixImportPanel() {
  const importer = useNetflixImport();
  const input = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const result = importer.data;

  const onFile = async (file: File | undefined) => {
    setProblem(null);
    importer.reset();
    if (!file) return;
    if (file.size > MAX_BYTES) {
      setProblem("That file is too big to be a viewing history (over 5 MB).");
      return;
    }
    importer.mutate(await file.text());
  };

  return (
    <section className="grid content-start gap-4 rounded-2xl border border-divider bg-surface p-5">
      <div>
        <h2 className="font-display text-xl tracking-wide text-white">Import from Netflix</h2>
        <p className="mt-1 text-sm text-text-secondary">
          Bring in what you&apos;ve watched on Netflix: films are marked watched, and series show under Watching elsewhere at
          the last episode you saw.
        </p>
      </div>
      <ol className="grid list-decimal gap-1 pl-5 text-sm text-text-secondary">
        <li>
          On netflix.com open <span className="text-white">Account → your profile → Viewing activity</span>.
        </li>
        <li>
          At the bottom press <span className="text-white">Download all</span>. You get a file called NetflixViewingHistory.csv.
        </li>
        <li>Choose that file here. It goes to Campfire only, and isn&apos;t kept.</li>
      </ol>
      <input
        ref={input}
        type="file"
        accept=".csv,text/csv"
        className="sr-only"
        aria-label="Netflix viewing history file"
        onChange={(event) => {
          void onFile(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      <button
        type="button"
        disabled={importer.isPending}
        onClick={() => input.current?.click()}
        className="min-h-11 w-fit rounded-lg bg-accent px-5 py-2.5 text-sm font-bold text-black transition hover:brightness-110 disabled:opacity-50"
      >
        {importer.isPending ? "Matching titles… this can take a minute" : "Choose the file"}
      </button>
      {(problem || importer.error) && (
        <p role="alert" className="rounded-lg border border-danger/40 bg-danger-soft px-3 py-2 text-sm text-danger">
          {problem ?? importer.error?.message}
        </p>
      )}
      {result && (
        <div className="grid gap-2 rounded-lg border border-live/30 bg-live/10 px-3 py-2.5 text-sm text-white">
          <p>
            Done: {result.films.matched} {result.films.matched === 1 ? "film" : "films"} marked watched and {result.series.matched}{" "}
            series tracked, from {result.rows} rows.
          </p>
          {result.films.unmatched.length + result.series.unmatched.length > 0 && (
            <details>
              <summary className="cursor-pointer text-text-secondary">
                {result.films.unmatched.length + result.series.unmatched.length} couldn&apos;t be matched by name
              </summary>
              <ul className="mt-2 grid max-h-48 gap-0.5 overflow-y-auto text-xs text-text-secondary">
                {[...result.series.unmatched, ...result.films.unmatched].map((name) => (
                  <li key={name}>{name}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </section>
  );
}
