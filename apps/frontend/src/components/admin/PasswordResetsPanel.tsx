import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPost } from "../../lib/api";
import { ErrorCard } from "../ui/States";

type PendingReset = { email: string; name: string | null; requestedAt: string; codeExpiresAt: string | null };
type Resets = { via: "email" | "admin"; resets: PendingReset[] };

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** Viewers who asked to reset their password (backend lib/passwordResets.ts). Without mail on the
 * server, the admin makes each code here and passes it on in person; a code is shown once. */
export default function PasswordResetsPanel() {
  const queryClient = useQueryClient();
  const resets = useQuery({ queryKey: ["admin-password-resets"], queryFn: () => apiGet<Resets>("/api/admin/password-resets") });
  const [codes, setCodes] = useState<Record<string, string>>({});
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["admin-password-resets"] });
  const makeCode = useMutation({
    mutationFn: (email: string) => apiPost<{ code: string; expiresAt: string }>("/api/admin/password-resets/code", { email }),
    onSuccess: (made, email) => {
      setCodes((previous) => ({ ...previous, [email]: made.code }));
      void refresh();
    },
  });
  const dismiss = useMutation({
    mutationFn: (email: string) => apiPost("/api/admin/password-resets/dismiss", { email }),
    onSuccess: () => void refresh(),
  });
  const failure = makeCode.error ?? dismiss.error;

  return (
    <section className="rounded-2xl border border-divider bg-surface p-5">
      <h2 className="font-display text-xl tracking-wide text-white">Password resets</h2>
      <p className="mt-1 mb-4 text-sm text-text-secondary">
        {resets.data?.via === "email"
          ? "Reset codes go to viewers by email. Anyone listed here asked recently and hasn't used theirs yet."
          : "The server has no mail, so a viewer who forgets their password asks here. Make a code and tell it to them yourself; make sure it's really them."}
      </p>
      {resets.error ? (
        <ErrorCard
          title="Reset requests did not load"
          message={resets.error.message}
          onRetry={() => resets.refetch()}
          retrying={resets.isFetching}
        />
      ) : (resets.data?.resets.length ?? 0) === 0 ? (
        <p className="text-sm text-text-secondary">Nobody is waiting for a reset.</p>
      ) : (
        <ul className="grid gap-2">
          {resets.data!.resets.map((reset) => (
            <li key={reset.email} className="flex flex-wrap items-center gap-3 rounded-lg border border-divider px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-white">{reset.name ? `${reset.name} · ${reset.email}` : reset.email}</p>
                <p className="text-xs text-text-tertiary">
                  Asked {when(reset.requestedAt)}
                  {reset.codeExpiresAt ? ` · code good until ${when(reset.codeExpiresAt)}` : ""}
                </p>
              </div>
              {codes[reset.email] && (
                <span className="rounded-md bg-background px-3 py-1.5 font-mono text-lg tracking-[0.3em] text-accent" aria-label="Reset code">
                  {codes[reset.email]}
                </span>
              )}
              {resets.data!.via === "admin" && (
                <button
                  type="button"
                  disabled={makeCode.isPending}
                  onClick={() => makeCode.mutate(reset.email)}
                  className="min-h-9 rounded-lg bg-accent px-3 py-1.5 text-xs font-bold text-black transition hover:brightness-110 disabled:opacity-50"
                >
                  {reset.codeExpiresAt || codes[reset.email] ? "Make a new code" : "Make a code"}
                </button>
              )}
              <button
                type="button"
                disabled={dismiss.isPending}
                onClick={() => dismiss.mutate(reset.email)}
                className="min-h-9 rounded-lg border border-divider-strong px-3 py-1.5 text-xs font-semibold text-text-secondary transition hover:text-white disabled:opacity-50"
              >
                Dismiss
              </button>
            </li>
          ))}
        </ul>
      )}
      {failure && (
        <p role="alert" className="mt-3 text-sm text-danger">
          {failure.message}
        </p>
      )}
    </section>
  );
}
