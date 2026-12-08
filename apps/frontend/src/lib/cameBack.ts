/**
 * What the viewer last left Campfire to watch on a streaming service ("Watch on Netflix"), kept on
 * this device so that when they come back they can be asked how far they got (CameBackPrompt).
 * None of those services tells anyone what was watched, so asking is the one way of knowing that
 * works everywhere. The apps keep the same in `services/came_back.dart`.
 */

const KEY = "campfire_opened_elsewhere";
/** Back sooner than this and they've hardly watched anything: the question waits for next time. */
export const AWAY_MS = 10 * 60_000;
/** After this long the moment has passed; the title stays under Watching elsewhere. */
const FORGET_MS = 24 * 3_600_000;

export type OpenedElsewhere = { type: "movie" | "tv"; id: string; service: string; at: number };

export function noteOpenedElsewhere(opened: Omit<OpenedElsewhere, "at">): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...opened, at: Date.now() }));
  } catch {
    // No storage here: nothing is asked later, that's all.
  }
}

export function clearOpenedElsewhere(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing to clear.
  }
}

/** The title they left for, when it's time to ask about it; null otherwise. */
export function openedElsewhereToAsk(now: number = Date.now()): OpenedElsewhere | null {
  let raw: unknown;
  try {
    raw = JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
  const o = raw as Partial<OpenedElsewhere> | null;
  if (!o || (o.type !== "movie" && o.type !== "tv") || typeof o.id !== "string" || typeof o.service !== "string" || typeof o.at !== "number") {
    return null;
  }
  if (now - o.at > FORGET_MS) {
    clearOpenedElsewhere();
    return null;
  }
  return now - o.at >= AWAY_MS ? { type: o.type, id: o.id, service: o.service, at: o.at } : null;
}
