import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { ApiError } from "../lib/api";
import PasswordField from "../components/ui/PasswordField";

const INPUT =
  "min-h-11 w-full rounded-lg border border-divider-strong bg-background px-3 py-2.5 text-sm text-white outline-none transition hover:border-text-tertiary focus:border-accent";

/** Forgot password, in two steps: ask for a reset code, then enter it with the new password. The
 * code arrives by email when the server has mail, and otherwise from the admin, who sees the
 * request in the admin panel (`via` in the server's answer says which). */
export default function ResetPasswordPage() {
  const { token, isLoading, requestReset, resetPassword } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState("");
  const [via, setVia] = useState<"email" | "admin" | null>(null);
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (token && !isLoading) navigate("/", { replace: true });
  }, [token, isLoading, navigate]);

  const run = async (work: () => Promise<void>) => {
    setError(null);
    setSubmitting(true);
    try {
      await work();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  const onAsk = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => setVia(await requestReset(email)));
  };

  const onReset = (event: React.FormEvent) => {
    event.preventDefault();
    void run(() => resetPassword(email, code, newPassword));
  };

  return (
    <main className="grid w-full flex-1 lg:grid-cols-[minmax(0,1fr)_480px]">
      <section className="relative hidden flex-col justify-end overflow-hidden p-10 lg:flex" aria-hidden="true">
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(120% 90% at 78% 18%, rgba(255,106,61,.3), transparent 60%), linear-gradient(100deg,#0e0d0c 12%, #241710 58%, #3d1e11 100%)",
          }}
        />
        <div className="relative">
          <p className="font-display text-5xl leading-none tracking-wide text-white">
            Locked out?
            <br />
            Set a new one.
          </p>
          <p className="mt-4 max-w-md text-sm text-text-secondary">
            A reset needs a six-digit code, so only you can change your password.
          </p>
        </div>
      </section>

      <section className="flex flex-col justify-center gap-7 border-divider px-4 py-12 sm:px-8 lg:border-l lg:px-10">
        <div>
          <h1 className="font-display text-3xl tracking-wide text-white">Reset password</h1>
          <p className="mt-1 text-sm text-text-secondary">
            {via === null
              ? "Enter your email and we'll get a reset code to you."
              : via === "email"
                ? `If ${email} has an account, a code is on its way there. It works for 15 minutes.`
                : "Your request is with the admin. Ask them for your reset code; it works for a day."}
          </p>
        </div>

        {via === null ? (
          <form onSubmit={onAsk} className="grid gap-4">
            <div className="grid gap-1.5">
              <label htmlFor="email" className="text-xs font-semibold tracking-wide text-text-secondary uppercase">
                Email
              </label>
              <input
                id="email"
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                className={INPUT}
              />
            </div>
            {error && (
              <p role="alert" className="rounded-lg border border-danger/40 bg-danger-soft px-3 py-2 text-sm text-danger">
                {error}
              </p>
            )}
            <button
              type="submit"
              disabled={submitting || !email}
              className="mt-1 min-h-12 rounded-lg bg-accent px-6 py-3 text-sm font-bold text-black transition hover:brightness-110 disabled:opacity-50"
            >
              {submitting ? "Please wait…" : "Get a reset code"}
            </button>
          </form>
        ) : (
          <form onSubmit={onReset} className="grid gap-4">
            <div className="grid gap-1.5">
              <label htmlFor="code" className="text-xs font-semibold tracking-wide text-text-secondary uppercase">
                Reset code
              </label>
              <input
                id="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))}
                className={`${INPUT} font-mono text-lg tracking-[0.4em]`}
              />
              <p className="text-xs text-text-tertiary">Six digits.</p>
            </div>

            <PasswordField
              id="newPassword"
              label="New password"
              value={newPassword}
              onChange={setNewPassword}
              autoComplete="new-password"
              minLength={8}
              required
              hint="At least 8 characters."
            />

            {error && (
              <p role="alert" className="rounded-lg border border-danger/40 bg-danger-soft px-3 py-2 text-sm text-danger">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting || code.length !== 6 || !newPassword}
              className="mt-1 min-h-12 rounded-lg bg-accent px-6 py-3 text-sm font-bold text-black transition hover:brightness-110 disabled:opacity-50"
            >
              {submitting ? "Please wait…" : "Set new password"}
            </button>
            <button
              type="button"
              onClick={() => {
                setVia(null);
                setCode("");
                setError(null);
              }}
              className="w-fit rounded text-sm font-semibold text-text-secondary underline-offset-2 hover:text-white hover:underline"
            >
              Use a different email, or ask again
            </button>
          </form>
        )}

        <p className="rounded-lg border border-divider bg-surface px-3.5 py-3 text-xs text-text-tertiary">
          The admin account cannot be reset here. Set <code className="font-mono">ADMIN_PASSWORD</code> in the
          backend&apos;s <code className="font-mono">.env</code> and restart the server.
        </p>

        <p className="text-sm text-text-secondary">
          <Link to="/login" className="rounded font-semibold text-white underline-offset-2 hover:underline">
            Back to sign in
          </Link>
        </p>
      </section>
    </main>
  );
}
