import { Link } from "react-router-dom";
import { FILE_PROBLEMS } from "../../lib/fileProblems";
import type { FileProblem } from "../../lib/types";

/** Files viewers will have trouble with, found after each scan. Nothing at all when there are none. */
export default function FileProblemsPanel({
  files,
}: {
  files: { id: string; title: string; driveName: string; problem: FileProblem }[];
}) {
  if (files.length === 0) return null;
  return (
    <section className="mt-8 rounded-2xl border border-amber/40 bg-surface p-5">
      <h2 className="mb-1 font-display text-xl tracking-wide text-white">Files with a problem</h2>
      <p className="mb-4 text-sm text-text-secondary">
        {files.length === 1 ? "This file needs" : "These files need"} replacing in Drive.
      </p>
      <ul className="grid gap-3 xl:grid-cols-2">
        {files.map((file) => (
          <li key={file.id}>
            <Link
              to={`/admin/catalog/video/${file.id}`}
              className="grid gap-1 rounded-lg border border-divider px-4 py-3 text-sm transition hover:bg-surface-hover"
            >
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="min-w-0 truncate font-semibold text-white">{file.title}</span>
                <span className="text-xs text-amber">{FILE_PROBLEMS[file.problem].label}</span>
              </span>
              <span className="truncate text-xs text-text-tertiary">{file.driveName}</span>
              <span className="text-text-secondary">{FILE_PROBLEMS[file.problem].detail}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
