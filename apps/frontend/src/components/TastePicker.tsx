import { useEffect, useState } from "react";
import { useAuth } from "../lib/auth";
import { GENRES, SERVICES, TASTE_LANGUAGES } from "../lib/browse";
import { NO_TASTE, useSaveTaste, type TasteChoice } from "../lib/taste";

function Toggle({ on, label, onClick }: { on: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`inline-flex min-h-10 items-center gap-1.5 rounded-full border px-4 text-sm font-semibold transition ${
        on
          ? "border-accent bg-accent text-black"
          : "border-divider-strong text-white hover:border-white hover:bg-surface-hover"
      }`}
    >
      {on && (
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={3} aria-hidden="true">
          <path d="m5 12 5 5 9-10" />
        </svg>
      )}
      {label}
    </button>
  );
}

function Group<T extends string | number>({
  title,
  hint,
  options,
  value,
  onChange,
}: {
  title: string;
  hint: string;
  options: { id: T; label: string }[];
  value: T[];
  onChange: (next: T[]) => void;
}) {
  return (
    <fieldset className="grid gap-3">
      <legend className="mb-1">
        <span className="block font-semibold text-white">{title}</span>
        <span className="block text-sm text-text-secondary">{hint}</span>
      </legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <Toggle
            key={o.id}
            label={o.label}
            on={value.includes(o.id)}
            onClick={() => onChange(value.includes(o.id) ? value.filter((v) => v !== o.id) : [...value, o.id])}
          />
        ))}
      </div>
    </fieldset>
  );
}

/** The three questions: genres, languages, services. Any can be left empty. */
export default function TastePicker({ value, onChange }: { value: TasteChoice; onChange: (next: TasteChoice) => void }) {
  return (
    <div className="grid gap-7">
      <Group
        title="Genres you enjoy"
        hint="Home puts these first, and For you starts from them."
        options={GENRES}
        value={value.genres}
        onChange={(genres) => onChange({ ...value, genres })}
      />
      <Group
        title="Languages you watch in"
        hint="Films and series in these come up sooner."
        options={TASTE_LANGUAGES}
        value={value.languages}
        onChange={(languages) => onChange({ ...value, languages })}
      />
      <Group
        title="Services you have"
        hint="What they stream comes first, Explore starts filtered to them, and a title on one opens there before it plays here."
        options={SERVICES}
        value={value.services}
        onChange={(services) => onChange({ ...value, services })}
      />
    </div>
  );
}

/**
 * Asked once, after signing up (or the first time an existing viewer opens Home after this came
 * in): their taste. "Not now" saves an empty answer so it isn't asked again; Settings changes it.
 */
export function TasteWelcome() {
  const { user } = useAuth();
  const save = useSaveTaste();
  const [choice, setChoice] = useState<TasteChoice>(NO_TASTE);
  // Only a backend that knows about tastes says null (an older one leaves the field out).
  const open = user?.taste === null && !save.isSuccess;

  useEffect(() => {
    if (!open) return;
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = before;
    };
  }, [open]);

  if (!open) return null;
  const picked = choice.genres.length + choice.languages.length + choice.services.length;
  return (
    <div className="fixed inset-0 z-50 grid place-items-center p-4" role="dialog" aria-modal="true" aria-labelledby="taste-title">
      <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" />
      <div className="relative flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-divider-strong bg-[var(--bg-elevated)] shadow-2xl">
        <div className="border-b border-divider px-6 pt-6 pb-4">
          <h2 id="taste-title" className="font-display text-3xl tracking-wide text-white">
            Make Campfire yours
          </h2>
          <p className="mt-1 text-sm text-text-secondary">
            Pick what you like and Home, For you and Explore will follow. You can change it any time in Settings.
          </p>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
          <TastePicker value={choice} onChange={setChoice} />
        </div>
        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-divider px-6 py-4">
          {save.isError && (
            <p role="alert" className="mr-auto text-sm text-danger">
              That didn't save. Try again.
            </p>
          )}
          <button
            type="button"
            disabled={save.isPending}
            onClick={() => save.mutate(NO_TASTE)}
            className="min-h-11 rounded-lg px-4 text-sm font-semibold text-text-secondary transition hover:text-white disabled:opacity-50"
          >
            Not now
          </button>
          <button
            type="button"
            disabled={save.isPending || picked === 0}
            onClick={() => save.mutate(choice)}
            className="min-h-11 rounded-lg bg-accent px-6 text-sm font-bold text-black transition hover:brightness-110 disabled:opacity-50"
          >
            {save.isPending ? "Saving…" : "Done"}
          </button>
        </div>
      </div>
    </div>
  );
}
