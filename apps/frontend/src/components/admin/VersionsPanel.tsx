import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useSetVersion, type AdminVersion } from "../../hooks/useAdminCatalog";
import { ApiError } from "../../lib/api";

const STATUS = { pending: "Not curated", curated: "Not published", published: "Published" } as const;

const minutes = (seconds: number | null) => (seconds ? `${Math.round(seconds / 60)} min` : null);

/**
 * The versions of this film in the library: every file matched to the same title on TMDb. Viewers
 * see the film once and pick a version when they play it. What each is called comes from its file
 * name until it's typed here.
 */
export default function VersionsPanel({
  fileId,
  versions,
  typedLabel,
}: {
  fileId: string;
  versions: AdminVersion[];
  /** The name an admin gave this version, if any. */
  typedLabel: string | null;
}) {
  const [label, setLabel] = useState(typedLabel ?? "");
  const save = useSetVersion(fileId);
  const own = versions.find((v) => v.id === fileId);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate({ label: label.trim() });
  };
  return (
    <section className="mb-8 rounded-lg border border-divider p-4" aria-labelledby="versions-heading">
      <h2 id="versions-heading" className="text-sm font-semibold text-white">
        Versions
      </h2>
      <p className="mt-1 text-sm text-text-secondary">
        {versions.length > 1
          ? `The library has ${versions.length} files of this film. Viewers see it once and pick a version when they play it.`
          : "Add another file of this film (an extended cut, the OTT release) and match it to the same TMDb title, and viewers can pick between them."}
      </p>

      <div className="mt-4 grid gap-5 lg:grid-cols-2">
        <form onSubmit={submit}>
          <label htmlFor="version-label" className="text-xs font-semibold text-text-secondary">
            What this version is called
          </label>
          <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
            <input
              id="version-label"
              value={label}
              maxLength={40}
              onChange={(event) => setLabel(event.target.value)}
              placeholder={(typedLabel ? null : own?.label) ?? "Extended, OTT, Version A…"}
              className="min-w-0 flex-1 rounded-md border border-divider bg-surface px-3 py-2 text-sm text-white outline-none focus:border-white/30"
            />
            <button
              type="submit"
              disabled={save.isPending || label.trim() === (typedLabel ?? "")}
              className="rounded-md bg-white px-4 py-2 text-sm font-bold text-black transition hover:bg-white/90 disabled:opacity-50"
            >
              Save name
            </button>
          </div>
          <p className="mt-1.5 text-xs text-text-tertiary">Leave it empty to go by the file&apos;s name.</p>
          {versions.length > 1 && !own?.main && (
            <button
              type="button"
              onClick={() => save.mutate({ main: true })}
              disabled={save.isPending}
              className="mt-3 rounded-md border border-divider-strong px-4 py-2 text-sm font-semibold text-white transition hover:bg-surface-hover disabled:opacity-50"
            >
              Make this the main version
            </button>
          )}
          {save.error && (
            <p role="alert" className="mt-2 text-sm text-danger">
              {save.error instanceof ApiError ? save.error.message : "That didn't save. Try again."}
            </p>
          )}
        </form>

        {versions.length > 1 && (
          <ul className="grid content-start gap-1.5">
            {versions.map((v) => (
              <li key={v.id} className={`rounded-md border px-3 py-2 ${v.id === fileId ? "border-accent-dim" : "border-divider"}`}>
                <p className="flex flex-wrap items-center gap-x-2 text-sm font-semibold text-white">
                  {v.id === fileId ? (
                    <span>{v.label} (this file)</span>
                  ) : (
                    <Link to={`/admin/catalog/video/${v.id}`} className="underline-offset-2 hover:underline">
                      {v.label}
                    </Link>
                  )}
                  <span className="text-xs font-normal text-text-tertiary">
                    {[v.main ? "Main version" : null, minutes(v.durationSeconds), STATUS[v.status]].filter(Boolean).join(" · ")}
                  </span>
                </p>
                <p className="truncate text-xs text-text-tertiary">{v.driveName}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
