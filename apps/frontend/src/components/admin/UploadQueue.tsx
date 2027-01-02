import { bytes, timeLeft, uploadName } from "../../lib/upload/format";
import { remove, retry, setPaused, useUploadQueue, type QueueItem } from "../../lib/upload/queue";

const SMALL = "min-h-9 shrink-0 rounded-lg border border-divider-strong px-3 text-sm text-white transition hover:bg-surface-hover";

const LABELS: Record<QueueItem["stage"], string> = {
  waiting: "Waiting", sending: "Uploading", retrying: "Connection lost, trying again", checking: "Checking it arrived whole", done: "In Campfire", failed: "Stopped",
};
const TONES: Record<QueueItem["stage"], string> = {
  waiting: "bg-surface-hover text-text-secondary", sending: "bg-accent text-black", retrying: "bg-accent text-black", checking: "bg-accent text-black",
  done: "bg-live/15 text-live", failed: "bg-danger-soft text-danger",
};

/** What's uploading, what's next and what's done. */
export default function UploadQueue() {
  const { items, paused } = useUploadQueue();
  if (items.length === 0) return null;
  const now = items.find((i) => i.stage === "sending" || i.stage === "retrying" || i.stage === "checking");
  const done = items.filter((i) => i.stage === "done").length;
  const lost = items.filter((i) => !i.file && i.stage !== "done");
  const ahead = items.filter((i) => i.file && i.stage !== "done" && i.stage !== "failed");
  const left = ahead.reduce((sum, i) => sum + i.upload.size - i.sent, 0);
  const part = now ? now.sent / now.upload.size : 0;

  return (
    <section aria-label="Uploads" className="mb-8 grid grid-cols-1 gap-4">
      {(now || ahead.length > 0) && (
        <div className="grid grid-cols-1 gap-5 rounded-3xl bg-accent-soft p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-amber">
                {done} of {items.length} done{paused && " · paused"}
              </p>
              <h2 className="truncate font-display text-4xl tracking-wide text-white">
                {now ? `${now.upload.kind === "tv" ? `${now.upload.title} · ` : ""}${uploadName(now.upload)}` : paused ? "Paused" : "Starting"}
              </h2>
              {now && <p className="truncate font-mono text-xs text-text-secondary">{now.upload.fileName}</p>}
            </div>
            <button type="button" className={`${SMALL} min-h-11 px-5 font-semibold`} onClick={() => setPaused(!paused)}>
              {paused ? "Carry on" : "Pause"}
            </button>
          </div>
          {now && (
            <div className="grid gap-2">
              <div
                role="progressbar"
                aria-label={`Uploading ${uploadName(now.upload)}`}
                aria-valuenow={Math.floor(part * 100)}
                aria-valuemin={0}
                aria-valuemax={100}
                className="h-3 overflow-hidden rounded-full bg-background"
              >
                <div className={`h-full rounded-full bg-accent transition-[width] duration-300 ${now.stage === "checking" ? "animate-pulse motion-reduce:animate-none" : ""}`} style={{ width: `${part * 100}%` }} />
              </div>
              <p className="flex flex-wrap justify-between gap-x-4 text-sm text-text-secondary">
                <span aria-live="polite">{LABELS[now.stage]}</span>
                <span className="tabular-nums">
                  {bytes(now.sent)} of {bytes(now.upload.size)}
                  {now.speed > 0 && ` · ${(now.speed / 1e6).toFixed(1)} MB a second · ${timeLeft(left / now.speed)}`}
                </span>
              </p>
            </div>
          )}
          <p className="text-sm text-text-secondary">
            Keep this tab open and the computer awake. You can use the rest of Campfire meanwhile. If the connection breaks, it carries on where it stopped.
          </p>
        </div>
      )}
      {lost.length > 0 && (
        <p className="rounded-2xl bg-surface px-5 py-4 text-sm text-white">
          {lost.length === 1 ? "One upload was" : `${lost.length} uploads were`} cut off when the page closed. Pick the same {lost.length === 1 ? "file" : "files"} again below and{" "}
          {lost.length === 1 ? "it carries" : "they carry"} on from where {lost.length === 1 ? "it" : "they"} stopped.
        </p>
      )}
      <ul className="divide-y divide-divider rounded-2xl border border-divider bg-surface px-5">
        {items.map((item) => (
          <li key={item.upload.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
            <div className="min-w-0 flex-1 basis-60">
              <p className="truncate text-sm font-semibold text-white">
                {item.upload.kind === "tv" && <span className="text-text-secondary">{item.upload.title} · </span>}
                {uploadName(item.upload)}
              </p>
              {(item.error ?? item.upload.note) ? (
                <p className={`text-xs ${item.error ? "text-danger" : "text-amber"}`}>{item.error ?? item.upload.note}</p>
              ) : (
                <p className="truncate font-mono text-xs text-text-tertiary">{item.upload.fileName}</p>
              )}
            </div>
            <span className="text-xs text-text-secondary tabular-nums">{bytes(item.upload.size)}</span>
            <span className={`rounded-full px-3 py-1 text-xs font-bold ${TONES[item.stage]}`}>
              {item.stage !== "done" && !item.file ? "Pick the file again" : item.stage === "sending" ? `${Math.floor((item.sent / item.upload.size) * 100)}%` : LABELS[item.stage]}
            </span>
            {item.stage === "failed" && item.file && (
              <button type="button" className={SMALL} onClick={() => retry(item.upload.id)}>
                Try again
              </button>
            )}
            {item.stage !== "done" && item.stage !== "checking" && (
              <button type="button" className={SMALL} aria-label={`Take ${uploadName(item.upload)} off the list`} onClick={() => void remove(item.upload.id)}>
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
