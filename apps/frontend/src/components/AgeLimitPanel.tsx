import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiPut } from "../lib/api";
import PasswordField from "./ui/PasswordField";

const CHOICES: { value: number | null; label: string; detail: string }[] = [
  { value: null, label: "No limit", detail: "Everything" },
  { value: 7, label: "7 and under", detail: "U, U/A 7+" },
  { value: 12, label: "12 and under", detail: "Up to U/A" },
  { value: 15, label: "15 and under", detail: "Up to U/A 13+" },
];

/** Settings' kids mode (backend lib/ageLimit.ts): an age limit on this account. With one set the
 * account sees only library titles whose certificate fits, and Explore and TMDb search are off.
 * Changing it takes the account's password, so whoever is using the account can't lift it. */
export default function AgeLimitPanel({ current }: { current: number | null }) {
  const queryClient = useQueryClient();
  const [choice, setChoice] = useState<number | null>(current);
  const [password, setPassword] = useState("");
  const save = useMutation({
    mutationFn: () => apiPut<{ ageLimit: number | null }>("/auth/me/age-limit", { ageLimit: choice, password }),
    onSuccess: () => {
      setPassword("");
      // What the account can see changed everywhere.
      queryClient.invalidateQueries();
    },
  });
  const changed = choice !== current;

  return (
    <section className="grid content-start gap-4 rounded-2xl border border-divider bg-surface p-5">
      <div>
        <h2 className="font-display text-xl tracking-wide text-white">Kids mode</h2>
        <p className="mt-1 text-sm text-text-secondary">
          For an account a child uses. With an age limit, this account sees only library titles rated for that age (ones with
          no rating are hidden too), and Explore and searching beyond the library are off.
        </p>
      </div>
      <div role="radiogroup" aria-label="Age limit" className="grid gap-2 sm:grid-cols-2">
        {CHOICES.map((c) => (
          <button
            key={String(c.value)}
            type="button"
            role="radio"
            aria-checked={choice === c.value}
            onClick={() => {
              setChoice(c.value);
              save.reset();
            }}
            className={`grid min-h-14 gap-0.5 rounded-lg border px-3.5 py-2 text-left transition ${
              choice === c.value ? "border-accent bg-accent-soft" : "border-divider-strong hover:bg-surface-hover"
            }`}
          >
            <span className="text-sm font-semibold text-white">{c.label}</span>
            <span className="text-xs text-text-tertiary">{c.detail}</span>
          </button>
        ))}
      </div>
      {changed && (
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate();
          }}
        >
          <PasswordField
            id="age-limit-password"
            label="This account's password"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
            hint="Needed to change the limit, so it can't be lifted by whoever is watching."
          />
          <button
            type="submit"
            disabled={save.isPending || !password}
            className="min-h-11 w-fit rounded-lg bg-accent px-5 py-2.5 text-sm font-bold text-black transition hover:brightness-110 disabled:opacity-50"
          >
            {save.isPending ? "Saving…" : choice === null ? "Lift the limit" : "Set the limit"}
          </button>
        </form>
      )}
      {save.error && (
        <p role="alert" className="rounded-lg border border-danger/40 bg-danger-soft px-3 py-2 text-sm text-danger">
          {save.error.message}
        </p>
      )}
      {save.isSuccess && !changed && (
        <p className="rounded-lg border border-live/30 bg-live/10 px-3 py-2 text-sm text-live">
          {current === null ? "No limit on this account now." : `This account is limited to ${current} and under.`}
        </p>
      )}
    </section>
  );
}
