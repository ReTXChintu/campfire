export function bytes(n: number): string {
  if (n >= 1e12) return `${(n / 1e12).toFixed(1)} TB`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(n / 1e6))} MB`;
}

export function timeLeft(seconds: number): string {
  if (!Number.isFinite(seconds)) return "";
  if (seconds < 90) return "about a minute left";
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `about ${minutes} minutes left`;
  const hours = Math.round(minutes / 60);
  return `about ${hours} hours left`;
}

const two = (n: number) => String(n).padStart(2, "0");
/** "S01 E04 · The Kingsroad", or a film's name and version. */
export function uploadName(u: { kind: "movie" | "tv"; title: string; season: number | null; episode: number | null; episodeName: string | null; version: string | null }): string {
  if (u.kind === "movie") return [u.title, u.version].filter(Boolean).join(" · ");
  return [`S${two(u.season!)} E${two(u.episode!)}`, u.episodeName].filter(Boolean).join(" · ");
}
