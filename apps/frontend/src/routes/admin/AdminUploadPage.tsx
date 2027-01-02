import { useEffect, useRef, useState, type DragEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import AdminShell from "../../components/admin/AdminShell";
import UploadQueue from "../../components/admin/UploadQueue";
import UploadTitle, { type Picked } from "../../components/admin/UploadTitle";
import { ErrorCard, Skeleton } from "../../components/ui/States";
import { createUploads, readNames, useDriveStatus, type NewUpload, type ReadGroup } from "../../lib/upload/api";
import { bytes } from "../../lib/upload/format";
import { readInfo } from "../../lib/upload/mkvInfo";
import { addToQueue, loadQueue, takeBack, useUploadQueue, whenUploaded } from "../../lib/upload/queue";

const PRIMARY = "min-h-12 rounded-xl bg-accent px-6 text-base font-bold text-black transition hover:brightness-110 disabled:opacity-40";
const SECONDARY = "min-h-12 rounded-xl border border-divider-strong px-6 text-base font-semibold text-white transition hover:bg-surface-hover";
const VIDEO = /\.(mkv|mp4|m4v|webm)$/i;

type Dropped = { file: File; path: string };
type Ready = { file: File; upload: Omit<NewUpload, "publish"> }[];

const POINTS = [
  ["Saved exactly as it is", "Nothing's converted, so no picture or sound is lost."],
  ["Every language comes along", "Each audio track and text subtitle can be picked while watching."],
  ["Checked when it arrives", "Compared with your file before it shows up in Campfire."],
  ["Straight to your Drive", "About the same size as your file, and no second copy."],
];

/** Films and series from this computer into the admin's Google Drive, and into the library. */
export default function AdminUploadPage() {
  const drive = useDriveStatus();
  const queue = useUploadQueue();
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [sending, setSending] = useState(false);
  const [groups, setGroups] = useState<{ id: string; group: ReadGroup }[]>([]);
  const [files, setFiles] = useState<Record<string, Picked>>({});
  const [ready, setReady] = useState<Record<string, { ready: Ready; asking: number }>>({});
  const [publish, setPublish] = useState(true);

  useEffect(() => {
    if (!queue.loaded) loadQueue().catch(() => {});
    whenUploaded(() => {
      for (const key of ["admin-overview", "admin-folder", "admin-video", "library", "folder", "admin-drive", "admin-uploads"]) void queryClient.invalidateQueries({ queryKey: [key] });
    });
  }, [queue.loaded, queryClient]);

  const take = async (dropped: Dropped[]) => {
    setProblem(null);
    setNote(null);
    const videos = dropped.filter((d) => VIDEO.test(d.file.name) && !d.file.name.startsWith("._"));
    if (videos.length === 0) {
      if (dropped.length > 0) setProblem("There are no videos in that. Campfire takes MKV, MP4 and WebM files.");
      return;
    }
    const fresh = new Set(takeBack(videos.map((v) => v.file)));
    const listed = new Set(Object.values(files).map(({ file }) => `${file.name}|${file.size}|${file.lastModified}`));
    const added = videos
      .filter((v) => fresh.has(v.file) && !listed.has(`${v.file.name}|${v.file.size}|${v.file.lastModified}`))
      .map((v) => ({ ...v, key: crypto.randomUUID() }));
    const other = dropped.length - videos.length;
    if (other > 0) setNote(`${other} ${other === 1 ? "file that isn't a video was" : "files that aren't videos were"} left out.`);
    if (added.length === 0) return;
    setReading(true);
    try {
      const { groups: found } = await readNames(added.map(({ key, path }) => ({ key, path })));
      setFiles((f) => ({ ...f, ...Object.fromEntries(added.map(({ key, file }) => [key, { key, file, info: undefined }])) }));
      setGroups((g) => [...g, ...found.map((group) => ({ id: group.files[0].key, group }))]);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "That didn't work");
      return;
    } finally {
      setReading(false);
    }
    for (const { key, file } of added) {
      const info = await readInfo(file).catch(() => null);
      setFiles((f) => (f[key] ? { ...f, [key]: { ...f[key], info } } : f));
    }
  };

  const clear = () => {
    setGroups([]);
    setFiles({});
    setReady({});
    setNote(null);
  };
  const going = groups.flatMap(({ id }) => ready[id]?.ready ?? []);
  const asking = groups.reduce((n, { id }) => n + (ready[id]?.asking ?? 0), 0);
  const size = going.reduce((n, r) => n + r.file.size, 0);
  const full = drive.data?.free != null && size > drive.data.free;

  const start = async () => {
    setProblem(null);
    setSending(true);
    try {
      const { uploads } = await createUploads(going.map((r) => ({ ...r.upload, publish })));
      addToQueue(uploads.map((upload, i) => ({ upload, file: going[i].file })));
      clear();
      window.scrollTo({ top: 0 });
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "That didn't work");
    } finally {
      setSending(false);
    }
  };

  return (
    <AdminShell
      section="upload"
      title={groups.length > 0 ? "Is this right?" : queue.items.some((i) => i.file && i.stage !== "done" && i.stage !== "failed") ? "Uploading" : "What are you adding?"}
      actions={
        groups.length > 0 && (
          <button type="button" className="text-sm font-semibold text-amber underline" onClick={clear}>
            Start over
          </button>
        )
      }
    >
      {drive.error && <ErrorCard title="Upload did not load" message={drive.error.message} onRetry={() => drive.refetch()} retrying={drive.isFetching} />}
      {drive.isLoading && <Skeleton className="h-80" />}
      <UploadQueue />
      {drive.data && !drive.data.connected && (
        <section className="grid justify-items-start gap-4 rounded-3xl bg-accent-soft p-7">
          <h2 className="font-display text-4xl tracking-wide text-white">Connect your Google Drive first</h2>
          <p className="text-sm text-text-secondary">{drive.data.problem ?? "Films and episodes are saved there, in your own storage. It takes a minute, once."}</p>
          <Link to="/admin/settings" className={`${PRIMARY} inline-flex items-center`}>
            Open Settings
          </Link>
        </section>
      )}
      {drive.data?.connected && (
        <div className="grid grid-cols-1 gap-6">
          {groups.map(({ id, group }) => (
            <UploadTitle
              key={id}
              group={group}
              files={group.files.flatMap((f) => files[f.key] ?? [])}
              onReady={(list, waiting) => setReady((r) => ({ ...r, [id]: { ready: list, asking: waiting } }))}
            />
          ))}
          {problem && (
            <p role="alert" className="rounded-2xl bg-danger-soft px-5 py-4 text-sm text-white">
              {problem}
            </p>
          )}
          {groups.length > 0 && (
            <section className="sticky bottom-3 z-10 flex flex-wrap items-center gap-x-8 gap-y-4 rounded-3xl border border-divider-strong bg-[var(--bg-elevated)] p-5 shadow-2xl">
              <p className="flex-1 basis-56 text-sm text-white" aria-live="polite">
                {asking > 0
                  ? `${asking} ${asking === 1 ? "file needs" : "files need"} you. ${going.length > 0 ? `The other ${going.length} ${going.length === 1 ? "is" : "are"} ready.` : ""}`
                  : `${going.length} ${going.length === 1 ? "file" : "files"}, ${bytes(size)}.`}
                {full && <span className="block text-danger">Your Drive only has {bytes(drive.data.free!)} free.</span>}
              </p>
              <label className="flex items-center gap-3 text-sm text-white">
                <input type="checkbox" className="h-5 w-5 accent-[var(--accent)]" checked={publish} onChange={(e) => setPublish(e.target.checked)} />
                Show each one to viewers as soon as it's ready
              </label>
              <button type="button" className={PRIMARY} disabled={going.length === 0 || sending || full} onClick={() => void start()}>
                {sending ? "Starting…" : going.length === 1 ? "Upload it" : `Upload ${going.length} files`}
              </button>
            </section>
          )}
          <DropZone onFiles={(list) => void take(list)} busy={reading} small={groups.length > 0 || queue.items.length > 0} note={note} />
          {groups.length === 0 && queue.items.length === 0 && (
            <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {POINTS.map(([title, text]) => (
                <li key={title} className="rounded-2xl border border-divider bg-surface p-5">
                  <h2 className="font-display text-xl tracking-wide text-white">{title}</h2>
                  <p className="mt-1 text-sm text-text-secondary">{text}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </AdminShell>
  );
}

function DropZone({ onFiles, busy, small, note }: { onFiles: (files: Dropped[]) => void; busy: boolean; small: boolean; note: string | null }) {
  const [over, setOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const picked = (input: HTMLInputElement) => {
    onFiles([...(input.files ?? [])].map((file) => ({ file, path: file.webkitRelativePath || file.name })));
    input.value = "";
  };
  const drop = async (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    // Read now: the list is empty once this event is over.
    const entries = [...event.dataTransfer.items].flatMap((item) => item.webkitGetAsEntry() ?? []);
    onFiles((await Promise.all(entries.map((entry) => filesIn(entry, "")))).flat());
  };
  return (
    <section
      aria-label="Add files"
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false)}
      onDrop={(e) => void drop(e)}
      className={`grid justify-items-center gap-4 rounded-3xl border-2 border-dashed text-center transition ${small ? "p-6" : "px-6 py-16"} ${over ? "border-accent bg-accent-soft" : "border-divider-strong bg-surface"}`}
    >
      <h2 className={`font-display tracking-wide text-white ${small ? "text-2xl" : "text-4xl"}`}>
        {busy ? "Reading the names…" : small ? "Add more" : "Drop videos or a whole folder here"}
      </h2>
      {!small && <p className="max-w-xl text-sm text-text-secondary">A film, one episode, a season, or every season at once. Campfire reads the names and works out what each file is.</p>}
      <div className="flex flex-wrap justify-center gap-3">
        <button type="button" className={small ? SECONDARY : PRIMARY} disabled={busy} onClick={() => fileInput.current?.click()}>
          Pick files
        </button>
        <button type="button" className={SECONDARY} disabled={busy} onClick={() => folderInput.current?.click()}>
          Pick a folder
        </button>
      </div>
      {note && <p className="text-sm text-text-secondary">{note}</p>}
      <input ref={fileInput} type="file" multiple hidden accept=".mkv,.mp4,.m4v,.webm,video/*" aria-label="Files" onChange={(e) => picked(e.currentTarget)} />
      <input ref={folderInput} type="file" multiple hidden aria-label="Folder" {...{ webkitdirectory: "" }} onChange={(e) => picked(e.currentTarget)} />
    </section>
  );
}

/** Everything in what was dropped, folders and all. */
async function filesIn(entry: FileSystemEntry, folder: string): Promise<Dropped[]> {
  const path = `${folder}${entry.name}`;
  if (entry.isFile) {
    const file = await new Promise<File | null>((done) => (entry as FileSystemFileEntry).file(done, () => done(null)));
    return file ? [{ file, path }] : [];
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const inside: FileSystemEntry[] = [];
  // It answers a hundred at a time.
  for (;;) {
    const some = await new Promise<FileSystemEntry[]>((done) => reader.readEntries(done, () => done([])));
    if (some.length === 0) break;
    inside.push(...some);
  }
  return (await Promise.all(inside.map((e) => filesIn(e, `${path}/`)))).flat();
}
