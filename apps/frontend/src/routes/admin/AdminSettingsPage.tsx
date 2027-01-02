import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import AdminShell from "../../components/admin/AdminShell";
import PasswordField from "../../components/ui/PasswordField";
import { ErrorCard, Skeleton } from "../../components/ui/States";
import { CALLBACK_URL, connectDrive, useDisconnectDrive, useDriveStatus, useSaveDriveClient, type DriveStatus } from "../../lib/upload/api";
import { bytes } from "../../lib/upload/format";

const PRIMARY = "min-h-11 rounded-xl bg-accent px-5 text-sm font-bold text-black transition hover:brightness-110 disabled:opacity-40";
const SECONDARY = "min-h-11 rounded-xl border border-divider-strong px-5 text-sm font-semibold text-white transition hover:bg-surface-hover disabled:opacity-40";

/** What the server is connected to. For now that's Google Drive, where uploads are saved. */
export default function AdminSettingsPage() {
  const drive = useDriveStatus();
  const [params, setParams] = useSearchParams();
  // Google sends the admin back here; said once, and gone from the address.
  const [answer] = useState(() => ({ drive: params.get("drive"), why: params.get("why") }));
  useEffect(() => {
    if (params.has("drive")) setParams({}, { replace: true });
  }, [params, setParams]);

  return (
    <AdminShell section="settings" title="Settings">
      {answer.drive === "connected" && (
        <p role="status" className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-accent-soft px-5 py-4 text-sm text-white">
          Google Drive is connected.
          <Link to="/admin/upload" className={`${PRIMARY} inline-flex items-center`}>
            Upload something
          </Link>
        </p>
      )}
      {(answer.drive === "failed" || answer.drive === "stopped") && (
        <p role="alert" className="mb-5 rounded-2xl bg-danger-soft px-5 py-4 text-sm text-white">
          {answer.drive === "stopped" ? "Google Drive wasn't connected: you left Google's page before pressing Allow." : `Google Drive wasn't connected. ${answer.why ?? ""}`}
        </p>
      )}
      {drive.error && <ErrorCard title="Settings did not load" message={drive.error.message} onRetry={() => drive.refetch()} retrying={drive.isFetching} />}
      {drive.isLoading && <Skeleton className="h-96" />}
      {drive.data && <DriveCard key={drive.data.clientId ?? "new"} status={drive.data} />}
    </AdminShell>
  );
}

function DriveCard({ status }: { status: DriveStatus }) {
  const [clientId, setClientId] = useState(status.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [going, setGoing] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const save = useSaveDriveClient();
  const disconnect = useDisconnectDrive();
  // Google only sends people back to an https address (or this computer itself).
  const unsafe = !/^https:|^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(CALLBACK_URL);
  const changed = clientId.trim() !== (status.clientId ?? "") || clientSecret !== "";
  const used = status.total && status.free !== null ? 1 - status.free / status.total : null;

  const connect = async () => {
    setFailed(null);
    setGoing(true);
    try {
      if (changed) await save.mutateAsync({ clientId, clientSecret });
      window.location.assign((await connectDrive()).url);
    } catch (error) {
      setFailed(error instanceof Error ? error.message : "That didn't work");
      setGoing(false);
    }
  };

  return (
    <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-2">
      <section className="grid grid-cols-1 gap-5 rounded-3xl border border-divider bg-surface p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-3xl tracking-wide text-white">Google Drive</h2>
          <span className={`rounded-full px-3 py-1 text-xs font-bold ${status.connected ? "bg-live/15 text-live" : "bg-surface-hover text-text-secondary"}`}>
            {status.connected ? "Connected" : "Not connected"}
          </span>
        </div>
        <p className="text-sm text-text-secondary">Uploads are saved here, in your own storage. Campfire can only touch files it uploaded itself.</p>
        {status.problem && <p className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-white">{status.problem}</p>}
        {status.connected && (
          <div className="grid gap-2">
            <p className="text-sm text-white">
              {status.account}
              {status.folder && <span className="text-text-secondary"> · saved in “{status.folder}”</span>}
            </p>
            {used !== null && (
              <>
                <div className="h-2.5 overflow-hidden rounded-full bg-surface-hover" aria-hidden="true">
                  <div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(1, used * 100)}%` }} />
                </div>
                <p className="text-xs text-text-secondary">
                  {bytes(status.free!)} free of {bytes(status.total!)}
                </p>
              </>
            )}
          </div>
        )}
        {unsafe && (
          <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-white">
            Google won't connect from this address. Open Campfire at the one that starts with https:// and come back to this page.
          </p>
        )}
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void connect();
          }}
        >
          <label className="grid gap-1.5">
            <span className="text-xs font-semibold tracking-wide text-text-secondary uppercase">Client ID</span>
            <input
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              required
              spellCheck={false}
              autoComplete="off"
              placeholder="….apps.googleusercontent.com"
              className="min-h-11 w-full rounded-xl border border-divider-strong bg-background px-3 text-sm text-white placeholder:text-text-tertiary"
            />
          </label>
          <PasswordField
            label="Client secret"
            value={clientSecret}
            onChange={setClientSecret}
            autoComplete="off"
            required={!status.clientId || clientId.trim() !== status.clientId}
            hint={status.clientId ? "Saved. Leave it empty to keep the one you have." : undefined}
          />
          {(failed ?? disconnect.error?.message) && (
            <p role="alert" className="text-sm text-danger">
              {failed ?? disconnect.error?.message}
            </p>
          )}
          <div className="flex flex-wrap gap-3">
            <button type="submit" disabled={going || unsafe} className={PRIMARY}>
              {going ? "Opening Google…" : status.connected ? "Connect again" : "Connect with Google"}
            </button>
            {status.connected && (
              <button
                type="button"
                disabled={disconnect.isPending}
                className={SECONDARY}
                onClick={() => window.confirm("Disconnect Google Drive? What's uploaded stays and keeps playing. You can't upload more until you connect again.") && disconnect.mutate()}
              >
                Disconnect
              </button>
            )}
          </div>
        </form>
      </section>

      <section className="grid grid-cols-1 gap-3 rounded-3xl border border-divider bg-surface p-6 text-sm text-text-secondary">
        <h2 className="font-display text-3xl tracking-wide text-white">Where the ID and secret come from</h2>
        <ol className="grid grid-cols-1 list-decimal gap-2 pl-5">
          <li>
            In your Google Cloud project, open{" "}
            <a className="text-amber underline" href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noreferrer">
              Clients
            </a>{" "}
            and create one of the type Web application.
          </li>
          <li>
            Under Authorized redirect URIs, add exactly this:
            <code className="mt-1.5 block overflow-x-auto rounded-lg bg-background px-3 py-2.5 font-mono text-xs text-white">{CALLBACK_URL}</code>
          </li>
          <li>Copy the client ID and secret here, and press Connect with Google.</li>
          <li>Pick the Google account with the free space, and leave the Drive permission ticked.</li>
        </ol>
      </section>
    </div>
  );
}
