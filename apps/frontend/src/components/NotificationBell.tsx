import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { targetHref, timeAgo, useMarkAllRead, useNotifications } from "../lib/notifications";

/** The bell in the top bar: a dot when something's new, and the inbox under it. Opening it marks
 * everything read; pressing an entry goes to what it's about. */
export default function NotificationBell() {
  const inbox = useNotifications(true);
  const markAllRead = useMarkAllRead();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  // What was unread when the panel opened stays highlighted while it's open.
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const ref = useRef<HTMLDivElement>(null);
  const unread = inbox.data?.unread ?? 0;
  const items = inbox.data?.items ?? [];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const toggle = () => {
    if (!open) {
      setFresh(new Set(items.filter((n) => !n.read).map((n) => n.id)));
      if (unread > 0) markAllRead.mutate();
    }
    setOpen(!open);
  };

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={toggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={unread > 0 ? `Notifications, ${unread} new` : "Notifications"}
        className="relative grid h-10 w-10 place-items-center rounded-full border border-divider-strong bg-[var(--bg-elevated)] text-text-secondary transition hover:border-text-tertiary hover:text-white"
      >
        <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9Z" />
          <path d="M10 20a2 2 0 0 0 4 0" />
        </svg>
        {unread > 0 && <span aria-hidden="true" className="absolute right-2 top-2 h-2.5 w-2.5 rounded-full border-2 border-black bg-accent" />}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Notifications"
          className="fixed inset-x-3 top-16 z-50 overflow-hidden rounded-xl border border-divider-strong bg-[var(--bg-elevated)] shadow-2xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-12 sm:w-[380px]"
        >
          <p className="border-b border-divider px-4 py-3 font-display text-lg tracking-wide text-white">Notifications</p>
          {items.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-text-secondary">
              Nothing yet. New episodes of what you watch, and news of your requests, show up here.
            </p>
          ) : (
            <ul className="max-h-[70vh] overflow-y-auto p-1.5">
              {items.map((n) => (
                <li key={n.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      navigate(targetHref(n.target));
                    }}
                    className="flex w-full items-start gap-3 rounded-lg px-2.5 py-2.5 text-left transition hover:bg-surface"
                  >
                    <span className="h-16 w-11 shrink-0 overflow-hidden rounded-md bg-surface">
                      {n.imageUrl && <img src={n.imageUrl} alt="" loading="lazy" className="h-full w-full object-cover" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-start gap-2">
                        <span className="min-w-0 flex-1 text-sm font-semibold text-white">{n.title}</span>
                        {fresh.has(n.id) && <span aria-label="New" className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent" />}
                      </span>
                      {n.body && <span className="mt-0.5 line-clamp-2 block text-xs text-text-secondary">{n.body}</span>}
                      <span className="mt-1 block text-[11px] text-text-tertiary">{timeAgo(n.createdAt)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
