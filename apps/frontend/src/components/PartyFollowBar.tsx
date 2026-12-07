import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { createPortal } from "react-dom";
import { RoomEvent, type Participant, type Room } from "livekit-client";
import {
  applyUpdate,
  clock,
  followView,
  movesParty,
  partyPositionAt,
  positionAt,
  rosterLine,
  type FollowHealth,
  type FrameUpdate,
  type LocalPlayback,
} from "../lib/partyFollow";
import type { WatchPartySyncState } from "../lib/types";

const STATUS_TOPIC = "watch-party-status";
const FOLLOW_TOPIC = "watch-party-follow";
const HEARTBEAT_MS = 5000;
const STATUS_MS = 4000;
const COUNTDOWN_SECONDS = 3;
/** A device that has said nothing for this long isn't taken to be in any state. */
const STATUS_STALE_MS = 15_000;
/** A reloaded player takes about this long to start, and the party plays on meanwhile. */
const RELOAD_LEAD_SECONDS = 4;
const HEALTHS: FollowHealth[] = ["synced", "behind", "ahead", "paused", "waiting"];

let audio: AudioContext | null = null;
/** A short tone; silent where the browser won't play one yet. */
function tone(frequency: number, ms: number) {
  try {
    audio ??= new AudioContext();
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.frequency.value = frequency;
    oscillator.connect(gain);
    gain.connect(audio.destination);
    const start = audio.currentTime;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.2, start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + ms / 1000);
    oscillator.start(start);
    oscillator.stop(start + ms / 1000 + 0.02);
  } catch {
    // No sound: the bar and the countdown still say it.
  }
}

/**
 * A watch party on another site's player (lib/partyFollow.ts): says where the party is and how far
 * off this device is, lets whoever has control count everyone in, and tells the party what this
 * device's player does when it is the one leading. It can't press anything in the player itself.
 */
export default function PartyFollowBar({
  room,
  sourceName,
  announces,
  canControl,
  defaultLeads,
  partyState,
  controllers,
  others,
  sink,
  overlay,
  announce,
  onCatchUp,
  onNotice,
}: {
  room: Room | null;
  sourceName: string;
  /** Whether this player tells Campfire where it is. One that doesn't gets the countdown alone. */
  announces: boolean;
  /** This device may move the party. */
  canControl: boolean;
  /** This device leads until someone with control does something (the host's main device). */
  defaultLeads: boolean;
  /** The party's latest state, timed from when it arrived. */
  partyState: WatchPartySyncState | null;
  /** Who may move the party or count it in. */
  controllers: Set<string>;
  /** The other people's players, for the leader's line: not this device, not voice-only ones. */
  others: { identity: string; name: string }[];
  /** Where the player's announcements are sent: set here, called by the page. */
  sink: MutableRefObject<((update: FrameUpdate) => void) | null>;
  /** The element over the player, for the countdown's digits. */
  overlay: HTMLElement | null;
  announce: (state: { playing: boolean; positionSeconds: number }, kind: "action" | "heartbeat") => void;
  /** Reloads the player at a position; null when this player can't be started at one. */
  onCatchUp: ((positionSeconds: number) => void) | null;
  onNotice: (message: string) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const localRef = useRef<LocalPlayback | null>(null);
  // "default": leads because the roster says so. "acted": did the last thing the party took up.
  const leadRef = useRef<"default" | "acted" | "no">(defaultLeads ? "default" : "no");
  const peersRef = useRef(new Map<string, { health: FollowHealth; at: number }>());
  const [countdownEnd, setCountdownEnd] = useState<number | null>(null);

  const partyRef = useRef(partyState);
  const canControlRef = useRef(canControl);
  const controllersRef = useRef(controllers);
  const announceRef = useRef(announce);
  const noticeRef = useRef(onNotice);
  useEffect(() => {
    partyRef.current = partyState;
    canControlRef.current = canControl;
    controllersRef.current = controllers;
    announceRef.current = announce;
    noticeRef.current = onNotice;
  });

  useEffect(() => {
    if (leadRef.current !== "acted") leadRef.current = defaultLeads ? "default" : "no";
  }, [defaultLeads]);
  useEffect(() => {
    if (!canControl) leadRef.current = "no";
  }, [canControl]);

  // Someone else moved the party: they lead now. A heartbeat from someone else only unseats a lead
  // this device never earned (the host coming back into a party that has moved on without it).
  const lastPlaying = useRef<boolean | null>(null);
  useEffect(() => {
    if (!partyState) return;
    const was = lastPlaying.current;
    lastPlaying.current = partyState.playing;
    if (partyState.self) return;
    if (partyState.kind === "action") leadRef.current = "no";
    else if (partyState.kind === "heartbeat" && leadRef.current === "default") leadRef.current = "no";
    if (was === null || was === partyState.playing || partyState.kind === "snapshot") return;
    const at = clock(partyState.positionSeconds);
    noticeRef.current(partyState.playing ? `The party is playing from ${at}: press play` : `The party paused at ${at}`);
    tone(partyState.playing ? 880 : 440, 220);
  }, [partyState]);

  // The player's announcements, from the page.
  useEffect(() => {
    sink.current = (update) => {
      const nowMs = Date.now();
      const first = localRef.current === null;
      const { local, change } = applyUpdate(localRef.current, update, nowMs);
      localRef.current = local;
      if (canControlRef.current && change !== "none") {
        if (leadRef.current !== "no" || movesParty(change, local, partyRef.current, nowMs)) {
          leadRef.current = "acted";
          announceRef.current({ playing: local.playing, positionSeconds: local.positionSeconds }, "action");
        }
      } else if (first && canControlRef.current && leadRef.current !== "no") {
        // The leader's player has spoken for the first time, without anything being pressed (it was
        // paused somewhere): that is where the party is.
        announceRef.current({ playing: local.playing, positionSeconds: local.positionSeconds }, "heartbeat");
      }
      if (first || change !== "none") setNow(nowMs);
    };
    return () => {
      sink.current = null;
    };
  }, [sink]);

  // Once a second: the line on screen. Every few: the leader's position to the party, and this
  // device's state to the roster.
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    const heartbeat = window.setInterval(() => {
      const local = localRef.current;
      if (!local || !canControlRef.current || leadRef.current === "no") return;
      announceRef.current({ playing: local.playing, positionSeconds: positionAt(local, Date.now()) }, "heartbeat");
    }, HEARTBEAT_MS);
    return () => {
      window.clearInterval(tick);
      window.clearInterval(heartbeat);
    };
  }, []);

  const leading = canControl && leadRef.current !== "no";
  const view = followView(localRef.current, partyState, now);
  const health: FollowHealth = !announces ? "waiting" : leading ? (localRef.current ? "synced" : "waiting") : view.health;
  const healthRef = useRef(health);
  useEffect(() => {
    healthRef.current = health;
  });
  // Coming to lead with a player that is already going (a party started mid-film, or control just
  // given): the party hears where it is at once, not at the next thing pressed.
  useEffect(() => {
    const local = localRef.current;
    if (leading && local) {
      announceRef.current({ playing: local.playing, positionSeconds: positionAt(local, Date.now()) }, "heartbeat");
    }
  }, [leading]);

  const startCountdown = useCallback((seconds: number) => {
    setCountdownEnd(Date.now() + seconds * 1000);
    tone(660, 120);
  }, []);

  useEffect(() => {
    if (!room) return;
    const send = () => {
      const payload = new TextEncoder().encode(JSON.stringify({ type: "status", health: healthRef.current }));
      room.localParticipant.publishData(payload, { reliable: false, topic: STATUS_TOPIC }).catch(() => {});
    };
    const status = window.setInterval(send, STATUS_MS);
    const onData = (payload: Uint8Array, participant?: Participant, _kind?: unknown, topic?: string) => {
      if (!participant || (topic !== STATUS_TOPIC && topic !== FOLLOW_TOPIC)) return;
      try {
        const message = JSON.parse(new TextDecoder().decode(payload));
        if (topic === STATUS_TOPIC) {
          if (HEALTHS.includes(message?.health)) peersRef.current.set(participant.identity, { health: message.health, at: Date.now() });
        } else if (message?.type === "countdown" && controllersRef.current.has(participant.identity)) {
          const seconds = Number(message.seconds);
          startCountdown(Number.isFinite(seconds) ? Math.min(10, Math.max(1, Math.round(seconds))) : COUNTDOWN_SECONDS);
        }
      } catch {
        // Not for this bar.
      }
    };
    room.on(RoomEvent.DataReceived, onData);
    return () => {
      window.clearInterval(status);
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room, startCountdown]);

  // The countdown: a digit a second with a tone each, then "Play!" on a longer, higher one.
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    if (countdownEnd === null) {
      setLeft(null);
      return;
    }
    let shown: number | null = null;
    const step = () => {
      const remaining = Math.ceil((countdownEnd - Date.now()) / 1000);
      if (remaining <= -2) {
        setCountdownEnd(null);
        return;
      }
      const value = Math.max(0, remaining);
      if (value === shown) return;
      if (shown !== null) tone(value === 0 ? 990 : 660, value === 0 ? 450 : 120);
      shown = value;
      setLeft(value);
    };
    step();
    const timer = window.setInterval(step, 100);
    return () => window.clearInterval(timer);
  }, [countdownEnd]);

  const countIn = () => {
    if (!canControl) return;
    const payload = new TextEncoder().encode(JSON.stringify({ type: "countdown", seconds: COUNTDOWN_SECONDS }));
    room?.localParticipant.publishData(payload, { reliable: true, topic: FOLLOW_TOPIC }).catch(() => {});
    startCountdown(COUNTDOWN_SECONDS);
  };

  let headline = view.headline;
  let detail = view.detail;
  if (left !== null) {
    headline = left > 0 ? `Press play in ${left}…` : "Press play now";
    detail = null;
  } else if (!announces) {
    headline = `${sourceName}'s player doesn't tell Campfire where it is`;
    detail = canControl ? "Count everyone in so you all press play together." : "Wait for the countdown, then press play.";
  } else if (leading) {
    headline = "You're leading: the party follows your player";
    const fresh = others.map((o) => {
      const peer = peersRef.current.get(o.identity);
      return { name: o.name, health: peer && now - peer.at < STATUS_STALE_MS ? peer.health : null };
    });
    detail = localRef.current ? rosterLine(fresh) : "Press play. The party's clock starts with your player.";
  }

  const dot =
    left !== null || health === "synced"
      ? "bg-live"
      : health === "behind" || health === "ahead"
        ? "bg-amber"
        : "bg-white/40";
  const catchUpTo =
    !leading && announces && left === null && onCatchUp && view.offerCatchUp && partyState && view.partyPosition !== null
      ? view.partyPosition + (partyState.playing ? RELOAD_LEAD_SECONDS : 0)
      : null;

  return (
    <section
      aria-label="Watch party"
      className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl border border-divider bg-surface px-4 py-3"
    >
      <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${dot}`} aria-hidden="true" />
      <div className="min-w-0 flex-1 basis-64" role="status">
        <p className="font-semibold text-white">{headline}</p>
        {detail && <p className="mt-0.5 text-sm text-text-secondary">{detail}</p>}
      </div>
      {catchUpTo !== null && (
        <button
          type="button"
          onClick={() => onCatchUp?.(catchUpTo)}
          title="Reloads the player at the party's position"
          className="min-h-11 rounded-lg border border-divider-strong px-4 text-sm font-semibold text-white transition hover:bg-surface-hover"
        >
          Jump to {clock(partyState ? partyPositionAt(partyState, now) : 0)}
        </button>
      )}
      {canControl && (
        <button
          type="button"
          onClick={countIn}
          disabled={left !== null}
          title="Everyone gets a 3-2-1 and presses play together"
          className="min-h-11 rounded-lg bg-accent px-4 text-sm font-bold text-black transition hover:brightness-110 disabled:opacity-50"
        >
          Count everyone in
        </button>
      )}
      {left !== null &&
        overlay &&
        createPortal(
          <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center rounded-2xl bg-black/40" aria-hidden="true">
            <span className="text-[clamp(4rem,18vw,11rem)] font-black leading-none text-white drop-shadow-[0_4px_24px_rgba(0,0,0,0.8)]">
              {left > 0 ? left : "Play!"}
            </span>
          </div>,
          overlay,
        )}
    </section>
  );
}
