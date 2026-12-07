import type { WatchPartyParticipant, WatchPartySyncState } from "./types";

/**
 * "Follow along" watch parties: a party playing in another site's player (an any-player source or an
 * embed), which Campfire can hear but not command. One device leads, its player's position is the
 * party's clock, and everyone else is told how far off theirs is and presses play, pause and skip
 * themselves. The library's own files keep the real sync they always had (VideoPlayer).
 *
 * Who leads: the host's main device to begin with, then whichever device with control last did
 * something the party wasn't already doing (`movesParty`). Only that device sends heartbeats.
 *
 * The apps do the same in `services/party_follow.dart`: the two must stay in step, since they share
 * a room.
 */

/** Within this of the party counts as in sync: players differ by their own buffering and ads. */
export const IN_SYNC_SECONDS = 5;
/** A position this far from where the player should have got to by itself is a skip. */
const SEEK_JUMP_SECONDS = 3;
/** A player that has stopped announcing isn't assumed to have played on for longer than this. */
const MAX_COAST_SECONDS = 10;

/** Where this device's player is, as last announced. */
export type LocalPlayback = { positionSeconds: number; playing: boolean; atMs: number };
/** What a frame's player announces (EmbedPlayer's `onProgress`). */
export type FrameUpdate = { event: string; currentTime: number; duration: number };
export type FollowChange = "none" | "play" | "pause" | "seek";
/** How this device stands to the party; also what it tells the others (the roster's pill). */
export type FollowHealth = "synced" | "behind" | "ahead" | "paused" | "waiting";

export function positionAt(local: LocalPlayback, nowMs: number): number {
  if (!local.playing) return local.positionSeconds;
  return local.positionSeconds + Math.min(MAX_COAST_SECONDS, Math.max(0, nowMs - local.atMs) / 1000);
}

/** Where the party is now. A state is timed from when it arrived here, never by the sender's clock. */
export function partyPositionAt(state: WatchPartySyncState, nowMs: number): number {
  if (!state.playing) return state.positionSeconds;
  const elapsed = Math.max(0, nowMs - (state.receivedAtMs ?? nowMs)) / 1000;
  return state.positionSeconds + elapsed * state.playbackRate;
}

/** Folds a player's announcement into where it is, and says what the viewer just did, if anything. */
export function applyUpdate(
  prev: LocalPlayback | null,
  update: FrameUpdate,
  nowMs: number,
): { local: LocalPlayback; change: FollowChange } {
  const expected = prev ? positionAt(prev, nowMs) : null;
  let playing = prev?.playing ?? false;
  if (update.event === "pause" || update.event === "ended") playing = false;
  else if (update.event === "play" || update.event === "playing") playing = true;
  else if (update.event === "timeupdate" && prev) {
    // Not every player says "play": time moving on at about the speed of a clock means it is. A
    // paused player dragged to another spot moves further than the clock did.
    const moved = update.currentTime - prev.positionSeconds;
    const passed = Math.max(0, nowMs - prev.atMs) / 1000;
    if (moved > 0.05 && moved <= passed * 2 + 1) playing = true;
  }
  const local = { positionSeconds: Math.max(0, update.currentTime), playing, atMs: nowMs };
  let change: FollowChange = "none";
  if (prev ? playing !== prev.playing : playing) change = playing ? "play" : "pause";
  else if (update.event === "seeked" || (expected !== null && Math.abs(update.currentTime - expected) > SEEK_JUMP_SECONDS)) {
    change = "seek";
  }
  return { local, change };
}

/** Whether something a device with control just did is the party's business: pressing play when the
 * party is already playing, or skipping to where the party is, is only catching up. */
export function movesParty(
  change: FollowChange,
  local: LocalPlayback,
  party: WatchPartySyncState | null,
  nowMs: number,
): boolean {
  if (change === "none") return false;
  if (!party) return true;
  if (change === "play") return !party.playing;
  if (change === "pause") return party.playing;
  return Math.abs(local.positionSeconds - partyPositionAt(party, nowMs)) > IN_SYNC_SECONDS;
}

/** Whether a player at this address tells Campfire where it is as it plays (EmbedPlayer hears it).
 * A party on one that doesn't has the countdown and the room, and no clock. */
export function frameAnnounces(url: string): boolean {
  try {
    const { hostname } = new URL(url);
    return hostname === "zoryva.me" || hostname === "www.zoryva.me";
  } catch {
    return false;
  }
}

export const identityOf = (p: WatchPartyParticipant) => `${p.role}-${p.userId}-${p.deviceId}`;

/** Who leads until someone with control does something: the host's main device, else the first
 * device given control, else the first main device. Every client works it out from the same roster. */
export function followLeader(participants: WatchPartyParticipant[], fallback: string | null): string | null {
  const mains = participants.filter((p) => p.deviceRole === "main");
  if (mains.length === 0) return fallback;
  const first = (list: WatchPartyParticipant[]) => list.map(identityOf).sort()[0] ?? null;
  return (
    first(mains.filter((p) => p.role === "host")) ??
    first(mains.filter((p) => p.canControlPlayback)) ??
    first(mains)
  );
}

/** 754 → "12:34", 3723 → "1:02:03". */
export function clock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** 42 → "42 s", 95 → "1 min 35 s", 600 → "10 min". */
export function span(seconds: number): string {
  const total = Math.max(1, Math.round(Math.abs(seconds)));
  if (total < 60) return `${total} s`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return s === 0 || m >= 10 ? `${m} min` : `${m} min ${s} s`;
}

export type FollowView = {
  health: FollowHealth;
  /** This device minus the party, in seconds; null while either isn't known. */
  drift: number | null;
  /** Where the party is now; null before its state has arrived. */
  partyPosition: number | null;
  headline: string;
  detail: string | null;
  /** Whether jumping to the party's position would help. */
  offerCatchUp: boolean;
};

/** What a follower is shown: where the party is, how far off this device is, and what to press. */
export function followView(local: LocalPlayback | null, party: WatchPartySyncState | null, nowMs: number): FollowView {
  if (!party) {
    return { health: "waiting", drift: null, partyPosition: null, headline: "Joining the party…", detail: null, offerCatchUp: false };
  }
  const partyPosition = partyPositionAt(party, nowMs);
  const at = clock(partyPosition);
  if (!local) {
    return party.playing
      ? {
          health: "waiting",
          drift: null,
          partyPosition,
          headline: `The party is playing, at ${at}`,
          detail: `Press play, then skip to ${at}.`,
          offerCatchUp: true,
        }
      : {
          health: "waiting",
          drift: null,
          partyPosition,
          headline: `The party is paused at ${at}`,
          detail: "Get your player there and wait: you'll hear when it starts.",
          offerCatchUp: partyPosition > SEEK_JUMP_SECONDS,
        };
  }
  const drift = positionAt(local, nowMs) - partyPosition;
  const off = Math.abs(drift) > IN_SYNC_SECONDS;
  const base = { drift, partyPosition };
  if (party.playing && local.playing) {
    if (!off) return { ...base, health: "synced", headline: "In sync with the party", detail: null, offerCatchUp: false };
    return drift < 0
      ? { ...base, health: "behind", headline: `You're ${span(drift)} behind`, detail: `Skip ahead to ${at}.`, offerCatchUp: true }
      : {
          ...base,
          health: "ahead",
          headline: `You're ${span(drift)} ahead`,
          detail: `Go back to ${at}, or pause for ${span(drift)}.`,
          offerCatchUp: true,
        };
  }
  if (party.playing) {
    return { ...base, health: "paused", headline: `The party is playing, at ${at}`, detail: off ? `Skip to ${at} and press play.` : "Press play.", offerCatchUp: off };
  }
  if (local.playing) {
    return { ...base, health: "ahead", headline: `The party is paused at ${at}`, detail: "Pause your player.", offerCatchUp: false };
  }
  return off
    ? {
        ...base,
        health: drift < 0 ? "behind" : "ahead",
        headline: `The party is paused at ${at}`,
        detail: `You're at ${clock(local.positionSeconds)}. Skip to ${at} to be ready.`,
        offerCatchUp: true,
      }
    : { ...base, health: "synced", headline: `Paused together at ${at}`, detail: null, offerCatchUp: false };
}

/** The others' states in a line, for whoever is leading: "Everyone's in sync", "Asha is behind". */
export function rosterLine(others: { name: string; health: FollowHealth | null }[]): string | null {
  if (others.length === 0) return "Nobody else is here yet.";
  const said = (h: FollowHealth | null) =>
    h === "behind" ? "is behind" : h === "ahead" ? "is ahead" : h === "paused" ? "is paused" : "hasn't started";
  const off = others.filter((o) => o.health !== "synced");
  if (off.length === 0) return others.length === 1 ? `${others[0].name} is in sync.` : "Everyone's in sync.";
  if (off.length <= 2) return off.map((o) => `${o.name} ${said(o.health)}`).join(", ") + ".";
  return `${others.length - off.length} of ${others.length} in sync.`;
}
