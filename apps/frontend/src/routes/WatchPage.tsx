import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { RoomAudioRenderer, RoomContext } from "@livekit/components-react";
import { ConnectionState, Room, RoomEvent, type Participant } from "livekit-client";
import { Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import VideoPlayer from "../components/VideoPlayer";
import DesktopAppRequiredNotice from "../components/DesktopAppRequiredNotice";
import LibraryPlayer from "../components/LibraryPlayer";
import EmbedPlayer from "../components/EmbedPlayer";
import PartyFollowBar from "../components/PartyFollowBar";
import StreamPlayer from "../components/StreamPlayer";
import Trailer from "../components/Trailer";
import ReactionOverlay, { type FloatingReaction } from "../components/ReactionOverlay";
import WatchPartyChat from "../components/WatchPartyChat";
import WatchPartyVideoGrid from "../components/WatchPartyVideoGrid";
import WatchPartyToastStack, { type WatchPartyToastData } from "../components/WatchPartyToast";
import { useVideo } from "../hooks/useCatalog";
import {
  leaveWatchParty,
  sendWatchPartyHeartbeat,
  useCreateWatchParty,
  useEndWatchParty,
  useGrantWatchPartyControl,
  useJoinWatchPartyToken,
  useUpdateWatchPartyState,
  useWatchParty,
  useWatchPartyParticipants,
} from "../hooks/useWatchParty";
import { useAuth } from "../lib/auth";
import { apiPost, apiPostKeepalive } from "../lib/api";
import { getDeviceId } from "../lib/deviceId";
import type {
  PlayerOption,
  WatchParty,
  WatchPartyJoinTokenResponse,
  WatchPartyParticipant,
  WatchPartySyncState,
} from "../lib/types";
import NotFoundPage from "./NotFoundPage";
import { PAGE_X } from "../lib/layout";
import { webPlayers } from "../lib/players";
import { followLeader, frameAnnounces, type FrameUpdate } from "../lib/partyFollow";
import { isTitleId } from "../lib/play";
import { otherVersion, titleWithVersion, versionHref } from "../lib/versions";
import SourcePanel from "../components/SourcePanel";
import NowPlayingInfo from "../components/NowPlayingInfo";

type PartyParticipant = {
  identity: string;
  name: string;
  isHost: boolean;
  isLocal: boolean;
};

// Quick reactions — the primary TV interaction (typed chat is secondary there); this same set is
// offered everywhere for consistency. Mirrors apps/mobile/lib/widgets/reaction_picker.dart.
const REACTION_EMOJIS = ["😂", "🔥", "👏", "❤️", "👍"];

type PlayerPick = { fileId: string | null; failed: string[]; chosen: string | null; startAt: number | null };
const NO_PICK: PlayerPick = { fileId: null, failed: [], chosen: null, startAt: null };

function extractPartyCode(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    return parsed.searchParams.get("party") ?? trimmed;
  } catch {
    return trimmed;
  }
}

// The server's stored state, as a sync target. effectivePositionSeconds is where the party is at
// the moment the server answered, so it's timed from *our* receipt of it — no clock comparison.
function toSyncState(party: WatchParty): WatchPartySyncState {
  return {
    type: "sync-state",
    kind: "snapshot",
    playing: party.playing,
    positionSeconds: party.effectivePositionSeconds,
    playbackRate: party.playbackRate,
    updatedAt: party.updatedAt,
    fileId: party.fileId,
    receivedAtMs: Date.now(),
  };
}

function zoryvaUrlAt(url: string, positionSeconds: number): string {
  if (!Number.isFinite(positionSeconds) || positionSeconds < 3) return url;
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== "zoryva.me" && parsed.hostname !== "www.zoryva.me") return url;
    parsed.searchParams.set("startAt", String(Math.floor(positionSeconds)));
    return parsed.toString();
  } catch {
    return url;
  }
}

function isSyncState(value: unknown): value is WatchPartySyncState {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<WatchPartySyncState>;
  return (
    candidate.type === "sync-state" &&
    typeof candidate.playing === "boolean" &&
    typeof candidate.positionSeconds === "number" &&
    typeof candidate.playbackRate === "number"
  );
}

export default function WatchPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { fileId } = useParams<{ fileId: string }>();
  const zoryvaProgressRef = useRef<{ fileId: string; positionSeconds: number; durationSeconds: number } | null>(null);
  const frameSavedAt = useRef(0);
  // Read from the long-lived room callbacks, which would otherwise see the fileId they mounted with.
  const fileIdRef = useRef(fileId);
  fileIdRef.current = fileId;
  const [searchParams, setSearchParams] = useSearchParams();
  const partyId = searchParams.get("party");
  const [joinCode, setJoinCode] = useState("");
  const [room, setRoom] = useState<Room | null>(null);
  const roomRef = useRef<Room | null>(null);
  const [participants, setParticipants] = useState<PartyParticipant[]>([]);
  const [connectionState, setConnectionState] = useState<ConnectionState>(ConnectionState.Disconnected);
  const [incomingSyncState, setIncomingSyncState] = useState<WatchPartySyncState | null>(null);
  const [audioReady, setAudioReady] = useState(false);
  const [micEnabled, setMicEnabled] = useState(false);
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [partyNotice, setPartyNotice] = useState<string | null>(null);
  // The party panel narrows the video (a docked side panel) instead of covering or stacking below
  // it — see design.html's desktop layout. Collapsed to a thin edge pill, never persisted.
  const [panelCollapsed, setPanelCollapsed] = useState(false);
  // Set right before we ourselves clear `party` from the URL (leave/end), so the room's
  // resulting Disconnected transition isn't mistaken for a kick/network drop and doesn't pop the
  // "you were disconnected" notice right after the user chose to leave.
  const intentionalDisconnectRef = useRef(false);

  // Answers to the "you're already watching on {device} — join from this device too?" /
  // "which device is main?" prompts join-token can respond with instead of joining outright (see
  // apps/backend/src/routes/watchParties.ts) — reset whenever the party being joined changes, so
  // a stale confirmation never silently carries over to a different party.
  const [joinConfirmed, setJoinConfirmed] = useState(false);
  const [joinChosenMainDeviceId, setJoinChosenMainDeviceId] = useState<string | undefined>(undefined);
  useEffect(() => {
    setJoinConfirmed(false);
    setJoinChosenMainDeviceId(undefined);
  }, [partyId]);

  const { data: video, isLoading, error } = useVideo(fileId!);
  // Which source is on, the ones that failed, and where to carry on from after a switch. Belongs to one
  // video, so another starts afresh.
  const [pick, setPick] = useState<PlayerPick>(NO_PICK);
  const picked = pick.fileId === fileId ? pick : NO_PICK;
  // As first answered: a background refetch must not change the player under the viewer.
  const playersRef = useRef<{ fileId: string; list: PlayerOption[] } | null>(null);
  if (video && playersRef.current?.fileId !== video.fileId) {
    playersRef.current = { fileId: video.fileId, list: webPlayers(video) };
  }
  const players = playersRef.current?.list ?? [];
  const sources = video?.sources ?? players;
  const asTitle = isTitleId(fileId ?? "");
  const watchParty = useWatchParty(partyId);
  const createWatchParty = useCreateWatchParty();
  const joinWatchPartyToken = useJoinWatchPartyToken(partyId, {
    confirmed: joinConfirmed,
    chosenMainDeviceId: joinChosenMainDeviceId,
  });
  const joinedParty =
    joinWatchPartyToken.data && "party" in joinWatchPartyToken.data ? joinWatchPartyToken.data.party : null;
  // A bad/expired party code 404s both queries — without this, the UI just sits on "Joining
  // party room..." forever with the invalid code still shown in the badge, no explanation.
  const partyLoadFailed = !!partyId && (watchParty.isError || joinWatchPartyToken.isError);
  // Everyone in a party plays from the party's source: the library's own file, kept in real sync,
  // unless it was started on another site's player ("follow along", lib/partyFollow.ts). Null
  // until the party has answered.
  const partyNow = watchParty.data ?? joinedParty;
  const partySource = !partyId ? null : partyNow ? (partyNow.source ?? "drive") : partyLoadFailed ? "drive" : null;
  // Nothing is tried by itself: it's the source picked here or in the title's details, the one the
  // episode before played from, or the only one there is.
  const lastSource = useRef<string | null>(null);
  const selected = partyId
    ? partySource
    : (picked.chosen ?? searchParams.get("source") ?? lastSource.current ?? (sources.length === 1 ? sources[0].id : null));
  useEffect(() => {
    if (selected) lastSource.current = selected;
  }, [selected]);
  const player = players.find((p) => p.id === selected);
  const failedHere = !partyId && selected !== null && (!player || picked.failed.includes(selected));
  const selectPlayer = (id: string, position: number | null) => {
    // Another version of the film is another file, with a length and a saved place of its own.
    const version = otherVersion(sources, id, fileId ?? "");
    if (version) {
      navigate(versionHref(version), { replace: true });
      return;
    }
    setPick({
      fileId: fileId ?? null,
      failed: picked.failed.filter((f) => f !== id),
      chosen: id,
      startAt: position ?? picked.startAt,
    });
  };
  const playerFailed = (id: string, position: number | null) =>
    setPick({
      fileId: fileId ?? null,
      failed: [...picked.failed.filter((f) => f !== id), id],
      chosen: id,
      startAt: position ?? picked.startAt,
    });
  useEffect(() => {
    // Leaving a party mid-film carries on from the source it was playing.
    // (Starting a party on the source already playing changes nothing, so its player isn't reloaded.)
    if (partyId && fileId && partySource) {
      setPick((current) =>
        current.fileId === fileId && current.chosen === partySource ? current : { ...NO_PICK, fileId, chosen: partySource },
      );
    }
  }, [partyId, fileId, partySource]);
  const updateWatchPartyState = useUpdateWatchPartyState(partyId);
  const endWatchParty = useEndWatchParty(partyId);

  const tokenResult = joinWatchPartyToken.data;
  const needsConfirmation = tokenResult?.requiresConfirmation === true;
  const needsRoleChoice = tokenResult?.requiresRoleChoice === true;
  const joinedTokenData: WatchPartyJoinTokenResponse | undefined =
    tokenResult && !tokenResult.requiresConfirmation && !tokenResult.requiresRoleChoice ? tokenResult : undefined;

  const party = watchParty.data ?? joinedTokenData?.party ?? null;
  const deviceRole = joinedTokenData?.deviceRole ?? "main";
  // A companion device never holds playback control, even the host's own — so `isHost` here means
  // specifically "this session may control playback," not just "this account owns the party."
  const isHost = (joinedTokenData?.isHost ?? party?.hostUserId === user?.userId) && deviceRole === "main";
  // An MKV plays here when the browser can decode what's in it, which its player finds out.
  const [mkv, setMkv] = useState<{ fileId: string; playable: boolean } | null>(null);
  const playsHere = video?.seekMode === "native" || (video?.seekMode === "raw" && mkv?.fileId === video.fileId ? mkv.playable : null);
  const syncEnabled = !!partyId && playsHere === true;
  // A party on another site's player. Campfire can hear that player but not command it, so the
  // party is "follow along" (lib/partyFollow.ts, PartyFollowBar) instead of synced.
  const following = !!partyId && !!party && (player?.kind === "frame" || player?.kind === "embed");

  // Backend-authoritative roster (who's allowed to do what), kept live via the "watch-party-control"
  // data-channel push (see handleDataReceived below) with this query's own refetch as a fallback —
  // separate from `participants` above, which is purely LiveKit's own room presence and only knows
  // display names/local-ness, not userId/deviceId/grant state.
  const watchPartyParticipants = useWatchPartyParticipants(partyId);
  const grantControl = useGrantWatchPartyControl(partyId);
  const backendParticipantsData = watchPartyParticipants.data;
  const backendParticipants = useMemo(() => backendParticipantsData ?? [], [backendParticipantsData]);
  const backendByIdentity = useMemo(() => {
    const map = new Map<string, WatchPartyParticipant>();
    for (const p of backendParticipants) map.set(`${p.role}-${p.userId}-${p.deviceId}`, p);
    return map;
  }, [backendParticipants]);
  // A "main" device with canControlPlayback — true for the host's main device and for any guest's
  // main device the host has granted control to; never true for a companion device.
  const controllerIdentities = useMemo(() => {
    const set = new Set<string>();
    for (const p of backendParticipants) {
      if (p.deviceRole === "main" && p.canControlPlayback) set.add(`${p.role}-${p.userId}-${p.deviceId}`);
    }
    return set;
  }, [backendParticipants]);
  // Falls back to the join-token response's own snapshot until the roster query has data (a brief
  // window right after connecting), so a host isn't momentarily shown as locked out of their own
  // party's controls.
  const canControlPlayback = !joinedTokenData
    ? false
    : watchPartyParticipants.data
      ? controllerIdentities.has(joinedTokenData.participantIdentity)
      : joinedTokenData.canControlPlayback;
  // handleDataReceived (inside the room-connect effect below) needs the *current* controller set,
  // but that effect only re-runs when the room itself changes — not on every roster update — so it
  // reads this ref instead of closing over the (necessarily stale) value from when it was created.
  const controllerIdentitiesRef = useRef(controllerIdentities);
  useEffect(() => {
    controllerIdentitiesRef.current = controllerIdentities;
  }, [controllerIdentities]);
  // The roster is first asked for before this device has joined, so it comes back without it: ask
  // again once it has, or a host would wait for the next refetch to be given its own controls.
  useEffect(() => {
    if (joinedTokenData && partyId) queryClient.invalidateQueries({ queryKey: ["watch-party-participants", partyId] });
  }, [joinedTokenData, partyId, queryClient]);
  // Following along, one device's player is the party's clock: this one, to begin with, when the
  // roster says so (the host's main device).
  const defaultLeads =
    following &&
    !!joinedTokenData &&
    followLeader(backendParticipants, party?.hostParticipantIdentity ?? null) === joinedTokenData.participantIdentity;
  const followOthers = useMemo(
    () =>
      participants
        .filter((p) => !p.isLocal && backendByIdentity.get(p.identity)?.deviceRole !== "companion")
        .map(({ identity, name }) => ({ identity, name })),
    [participants, backendByIdentity],
  );
  // The frame player's announcements go to the party's bar through this; the countdown's digits
  // are drawn into an element over the player.
  const followSink = useRef<((update: FrameUpdate) => void) | null>(null);
  const [followOverlay, setFollowOverlay] = useState<HTMLDivElement | null>(null);
  // Where a frame's player starts in a party, per party, title and source: where the party was on
  // coming in (not for whoever started it from a player already running), or where "Jump to" asked.
  const createdHere = useRef<string | null>(null);
  const joinAt = useRef<{ key: string; at: number | null } | null>(null);
  const [jump, setJump] = useState<{ key: string; at: number } | null>(null);
  const followBeats = useRef(2);

  // Join / control-change toasts — diffs each new roster snapshot against the previous one. Mirrors
  // apps/mobile/lib/widgets/watch_party_overlay.dart's `_diffParticipantsForToasts`.
  const [toasts, setToasts] = useState<WatchPartyToastData[]>([]);
  const nextToastIdRef = useRef(0);
  const previousParticipantsRef = useRef<WatchPartyParticipant[] | null>(null);
  const hasSeenInitialRosterRef = useRef(false);
  const pushToast = useCallback((message: string, control = false) => {
    const id = nextToastIdRef.current++;
    setToasts((prev) => [...prev, { id, message, control }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, control ? 6000 : 4000);
  }, []);
  useEffect(() => {
    previousParticipantsRef.current = null;
    hasSeenInitialRosterRef.current = false;
  }, [partyId]);
  useEffect(() => {
    const previous = previousParticipantsRef.current;
    previousParticipantsRef.current = backendParticipants;
    if (!hasSeenInitialRosterRef.current) {
      hasSeenInitialRosterRef.current = true;
      return;
    }
    if (!previous) return;
    const previousIdentities = new Set(previous.map((p) => `${p.role}-${p.userId}-${p.deviceId}`));
    for (const p of backendParticipants) {
      if (!previousIdentities.has(`${p.role}-${p.userId}-${p.deviceId}`)) {
        pushToast(`${p.deviceLabel} joined the party`);
      }
    }
    const myIdentity = joinedTokenData?.participantIdentity;
    if (!myIdentity) return;
    const wasMine = previous.find((p) => `${p.role}-${p.userId}-${p.deviceId}` === myIdentity);
    const isMine = backendParticipants.find((p) => `${p.role}-${p.userId}-${p.deviceId}` === myIdentity);
    if (wasMine && isMine && wasMine.canControlPlayback !== isMine.canControlPlayback) {
      pushToast(isMine.canControlPlayback ? "You were granted control" : "Your control was revoked", true);
    }
  }, [backendParticipants, joinedTokenData?.participantIdentity, pushToast]);

  // Quick reactions — ephemeral, no persistence, broadcast to everyone over the same LiveKit data
  // channel sync-state already uses. See design.html's "quick reactions" pattern.
  const [reactions, setReactions] = useState<FloatingReaction[]>([]);
  const nextReactionIdRef = useRef(0);
  const pushReaction = useCallback((emoji: string) => {
    const id = nextReactionIdRef.current++;
    setReactions((prev) => [...prev, { id, emoji, x: 15 + Math.random() * 70 }]);
    window.setTimeout(() => {
      setReactions((prev) => prev.filter((reaction) => reaction.id !== id));
    }, 2200);
  }, []);
  const sendReaction = useCallback(
    async (emoji: string) => {
      // LiveKit doesn't echo publishData back to its own sender, so show it locally right away.
      pushReaction(emoji);
      const currentRoom = roomRef.current;
      if (!currentRoom) return;
      const payload = new TextEncoder().encode(JSON.stringify({ type: "reaction", emoji }));
      await currentRoom.localParticipant.publishData(payload, { reliable: false, topic: "watch-party-reaction" });
    },
    [pushReaction],
  );

  const syncParticipants = useCallback((nextRoom: Room | null, hostIdentity: string | null) => {
    if (!nextRoom) {
      setParticipants([]);
      return;
    }

    const local = nextRoom.localParticipant
      ? [
          {
            identity: nextRoom.localParticipant.identity,
            name: nextRoom.localParticipant.name || "You",
            isHost: nextRoom.localParticipant.identity === hostIdentity,
            isLocal: true,
          },
        ]
      : [];
    const remote = Array.from(nextRoom.remoteParticipants.values()).map((participant) => ({
      identity: participant.identity,
      name: participant.name || "Guest",
      isHost: participant.identity === hostIdentity,
      isLocal: false,
    }));
    setParticipants([...local, ...remote]);
  }, []);

  useEffect(() => {
    if (!partyId || !party) return;
    if (party.fileId === fileId) return;
    navigate(`/watch/${party.fileId}?party=${partyId}`, { replace: true });
  }, [fileId, navigate, party, partyId]);

  useEffect(() => {
    if (!party) return;
    if (canControlPlayback) {
      // Following along, a device with control still has to learn where the party is on coming in;
      // after that its own announcements and the others' keep it current.
      if (following) setIncomingSyncState((current) => current ?? toSyncState(party));
      return;
    }
    setIncomingSyncState(toSyncState(party));
  }, [canControlPlayback, following, party]);

  useEffect(() => {
    const tokenData = joinedTokenData;
    if (!tokenData?.serverUrl || !tokenData.participantToken || !partyId) return;

    let cancelled = false;
    intentionalDisconnectRef.current = false;
    const nextRoom = new Room();
    roomRef.current = nextRoom;
    setRoom(nextRoom);
    setParticipants([]);
    setAudioReady(false);
    setMicEnabled(false);
    setCameraEnabled(false);
    setPartyNotice(null);

    const handleParticipantsChanged = () => {
      syncParticipants(nextRoom, tokenData.party.hostParticipantIdentity);
    };

    const handleDataReceived = (payload: Uint8Array, participant?: Participant, _kind?: unknown, topic?: string) => {
      // Host-broadcast roster update (see routes/watchParties.ts's control-grant route) — applies
      // regardless of sender identity, since it's sent server-side, not from a participant.
      if (topic === "watch-party-control") {
        try {
          const parsed = JSON.parse(new TextDecoder().decode(payload)) as { participants?: WatchPartyParticipant[] };
          if (parsed.participants) {
            queryClient.setQueryData(["watch-party-participants", partyId], parsed.participants);
          }
        } catch {
          // Ignore malformed payloads.
        }
        return;
      }
      // Ephemeral, from anyone — unlike sync-state, reactions aren't gated to whoever currently
      // holds playback control.
      if (topic === "watch-party-reaction") {
        try {
          const parsed = JSON.parse(new TextDecoder().decode(payload)) as { emoji?: string };
          if (typeof parsed.emoji === "string") pushReaction(parsed.emoji);
        } catch {
          // Ignore malformed payloads.
        }
        return;
      }
      // Only the sync topic carries playback state (status, chat history etc. share the channel).
      if (topic !== undefined && topic !== "watch-party-sync") return;
      // Sync-state broadcasts a granted guest sends now look identical to a host's — accept from
      // any current controller, not just the party's fixed host identity.
      if (!participant || !controllerIdentitiesRef.current.has(participant.identity)) return;
      try {
        const parsed = JSON.parse(new TextDecoder().decode(payload));
        if (!isSyncState(parsed)) return;
        // What the party plays, and from where, travels with its state. Our copy of the party is
        // kept in step, or the page would send us straight back to where it was.
        const movedTo = typeof parsed.fileId === "string" && parsed.fileId ? parsed.fileId : null;
        const newSource = parsed.source === undefined ? undefined : parsed.source || null;
        const known = queryClient.getQueryData<WatchParty>(["watch-party", partyId]);
        if (
          known &&
          ((movedTo && movedTo !== known.fileId) || (newSource !== undefined && newSource !== (known.source ?? null)))
        ) {
          queryClient.setQueryData<WatchParty>(["watch-party", partyId], {
            ...known,
            fileId: movedTo ?? known.fileId,
            source: newSource === undefined ? known.source : newSource,
            playing: parsed.playing,
            positionSeconds: parsed.positionSeconds,
            effectivePositionSeconds: parsed.positionSeconds,
            playbackRate: parsed.playbackRate,
          });
        }
        setIncomingSyncState({ ...parsed, receivedAtMs: Date.now(), self: false });
        // The party moved to another title (the leader went to the next episode) — follow it.
        if (movedTo && movedTo !== fileIdRef.current) navigate(`/watch/${movedTo}?party=${partyId}`, { replace: true });
      } catch {
        // Ignore non-sync payloads.
      }
    };

    let hasConnected = false;
    nextRoom.on(RoomEvent.ConnectionStateChanged, (state) => {
      setConnectionState(state);
      if (state === ConnectionState.Connected) {
        hasConnected = true;
        handleParticipantsChanged();
        return;
      }
      // A drop after we were actually connected — the host ended the party (its LiveKit room
      // gets closed server-side), we got removed, or the connection failed unrecoverably.
      // Whatever the cause, the party UI shouldn't keep sitting there looking live.
      if (state === ConnectionState.Disconnected && hasConnected && !intentionalDisconnectRef.current) {
        setPartyNotice("You were disconnected from the watch party.");
        setSearchParams({});
      }
    });
    nextRoom.on(RoomEvent.ParticipantConnected, handleParticipantsChanged);
    nextRoom.on(RoomEvent.ParticipantDisconnected, handleParticipantsChanged);
    nextRoom.on(RoomEvent.LocalTrackPublished, handleParticipantsChanged);
    nextRoom.on(RoomEvent.LocalTrackUnpublished, handleParticipantsChanged);
    nextRoom.on(RoomEvent.DataReceived, handleDataReceived);

    // Lets the backend's read-time staleness filter (~45s) know this device is still around —
    // without it, a session with no clean "leave" (killed tab, dropped network) would never
    // disappear from the participant roster / multi-device "is this user already connected"
    // check. See apps/backend/src/lib/watchPartySessions.ts.
    const heartbeatInterval = setInterval(() => sendWatchPartyHeartbeat(partyId), 20_000);

    void nextRoom
      .connect(tokenData.serverUrl, tokenData.participantToken)
      .then(() => {
        if (cancelled) return;
        setConnectionState(nextRoom.state);
        handleParticipantsChanged();
        if (!tokenData.canControlPlayback) setIncomingSyncState(toSyncState(tokenData.party));
      })
      .catch((connectError) => {
        console.error("Failed to connect watch party room", connectError);
        if (!cancelled) {
          setPartyNotice("Couldn't connect to the watch party room.");
          setSearchParams({});
        }
      });

    return () => {
      cancelled = true;
      clearInterval(heartbeatInterval);
      leaveWatchParty(partyId);
      nextRoom.removeAllListeners();
      nextRoom.disconnect();
      if (roomRef.current === nextRoom) roomRef.current = null;
      setRoom((current) => (current === nextRoom ? null : current));
      setParticipants([]);
      setConnectionState(ConnectionState.Disconnected);
      setAudioReady(false);
      setMicEnabled(false);
      setCameraEnabled(false);
    };
  }, [joinedTokenData, partyId, syncParticipants, setSearchParams, queryClient, pushReaction, navigate]);

  const inviteLink = useMemo(() => {
    if (!party || typeof window === "undefined") return null;
    return `${window.location.origin}/watch/${party.fileId}?party=${party.id}`;
  }, [party]);

  const handleCreateParty = async () => {
    if (!video) return;
    setPartyNotice(null);
    const created = await createWatchParty.mutateAsync({
      fileId: video.fileId,
      title: video.title,
      // Started from another site's player: the party plays there, following along.
      source: player?.kind === "frame" || player?.kind === "embed" ? player.id : null,
    });
    createdHere.current = created.id;
    setSearchParams({ party: created.id });
  };

  const handleJoinParty = () => {
    const code = extractPartyCode(joinCode);
    if (!code) return;
    setPartyNotice(null);
    setSearchParams({ party: code });
  };

  const handleCopyInvite = async () => {
    if (!inviteLink) return;
    await navigator.clipboard.writeText(inviteLink).catch(() => {});
  };

  const handleLeaveParty = () => {
    intentionalDisconnectRef.current = true;
    setPartyNotice(null);
    setSearchParams({});
  };

  const handleEndParty = async () => {
    intentionalDisconnectRef.current = true;
    await endWatchParty.mutateAsync().catch(() => {});
    setSearchParams({});
  };

  const handleToggleMic = async () => {
    const currentRoom = roomRef.current;
    if (!currentRoom) return;
    const nextValue = !micEnabled;
    await currentRoom.localParticipant.setMicrophoneEnabled(nextValue);
    setMicEnabled(nextValue);
    syncParticipants(currentRoom, party?.hostParticipantIdentity ?? null);
  };

  const handleToggleCamera = async () => {
    const currentRoom = roomRef.current;
    if (!currentRoom) return;
    const nextValue = !cameraEnabled;
    await currentRoom.localParticipant.setCameraEnabled(nextValue);
    setCameraEnabled(nextValue);
    syncParticipants(currentRoom, party?.hostParticipantIdentity ?? null);
  };

  const handleEnablePartyAudio = async () => {
    const currentRoom = roomRef.current;
    if (!currentRoom) return;
    await currentRoom.startAudio().catch(() => {});
    setAudioReady(true);
  };

  const handlePartySyncState = useCallback(
    async (state: WatchPartySyncState) => {
      if (!partyId || !canControlPlayback) return;
      setIncomingSyncState({ ...state, self: true });
      await updateWatchPartyState
        .mutateAsync({
          playing: state.playing,
          positionSeconds: state.positionSeconds,
          playbackRate: state.playbackRate,
        })
        .catch(() => {});

      const currentRoom = roomRef.current;
      if (!currentRoom) return;
      const payload = new TextEncoder().encode(
        JSON.stringify({ ...state, kind: "action", fileId: fileIdRef.current ?? null }),
      );
      await currentRoom.localParticipant.publishData(payload, { reliable: true, topic: "watch-party-sync" });
    },
    [canControlPlayback, partyId, updateWatchPartyState],
  );

  // Following along: what this device's player is doing becomes the party's state. Every action,
  // and every third heartbeat, also goes to the server, which is where a late joiner starts from.
  const announceFollow = useCallback(
    (now: { playing: boolean; positionSeconds: number }, kind: "action" | "heartbeat") => {
      if (!partyId) return;
      const state: WatchPartySyncState = {
        type: "sync-state",
        kind,
        playing: now.playing,
        positionSeconds: now.positionSeconds,
        playbackRate: 1,
        updatedAt: new Date().toISOString(),
        fileId: fileIdRef.current ?? null,
      };
      setIncomingSyncState({ ...state, receivedAtMs: Date.now(), self: true });
      if (kind === "action" || ++followBeats.current >= 3) {
        followBeats.current = 0;
        updateWatchPartyState.mutateAsync({ playing: now.playing, positionSeconds: now.positionSeconds, playbackRate: 1 }).catch(() => {});
      }
      roomRef.current?.localParticipant
        .publishData(new TextEncoder().encode(JSON.stringify(state)), { reliable: kind === "action", topic: "watch-party-sync" })
        .catch(() => {});
    },
    [partyId, updateWatchPartyState],
  );

  // Following along, the party goes to the next episode, or to another source, when someone with
  // control takes it there: the server's copy first, then everyone in the room.
  const movePartyTo = async (to: { fileId?: string; source?: string }) => {
    if (!partyId || !canControlPlayback) return;
    const moved = await updateWatchPartyState
      .mutateAsync({ playing: false, positionSeconds: 0, playbackRate: 1, ...to })
      .catch(() => null);
    if (!moved) {
      pushToast("Couldn't move the party. Try again.");
      return;
    }
    const state: WatchPartySyncState = {
      type: "sync-state",
      kind: "action",
      playing: false,
      positionSeconds: 0,
      playbackRate: 1,
      updatedAt: moved.updatedAt,
      fileId: moved.fileId,
      source: moved.source ?? null,
    };
    setIncomingSyncState({ ...state, receivedAtMs: Date.now(), self: true });
    roomRef.current?.localParticipant
      .publishData(new TextEncoder().encode(JSON.stringify(state)), { reliable: true, topic: "watch-party-sync" })
      .catch(() => {});
    if (to.fileId) navigate(`/watch/${to.fileId}?party=${partyId}`, { replace: true });
  };

  const watchPartySyncProp = useMemo(
    () =>
      partyId
        ? {
            enabled: syncEnabled,
            canControl: canControlPlayback,
            inboundState: incomingSyncState,
            onStateChange: handlePartySyncState,
          }
        : undefined,
    [partyId, syncEnabled, canControlPlayback, incomingSyncState, handlePartySyncState],
  );

  if (isLoading) {
    return (
      <div className={`w-full flex-1 ${PAGE_X} py-6`}>
        <div className="skeleton aspect-video w-full rounded-2xl" />
      </div>
    );
  }

  if (error || !video) return <NotFoundPage />;
  if (video.movedTo) return <Navigate to={`${video.movedTo}${window.location.search}`} replace />;

  const sourceName = sources.find((source) => source.id === selected)?.name ?? "that source";
  const videoTitle = titleWithVersion(video.title ?? "", video.version);
  const fullTitle = [video.seriesTitle, videoTitle].filter(Boolean).join(": ");
  /** Playing in another site's player, where a party follows along. */
  const followable = player?.kind === "frame" || player?.kind === "embed";
  const followKey = following ? `${partyId}:${video.fileId}:${selected}` : null;
  if (followKey && party && joinAt.current?.key !== followKey) {
    joinAt.current = { key: followKey, at: createdHere.current === partyId ? null : party.effectivePositionSeconds };
  }
  const followStart = followKey ? (jump?.key === followKey ? jump.at : (joinAt.current?.at ?? null)) : null;
  const frameStartAt = followStart ?? picked.startAt ?? video.initialPositionSeconds;
  // What every one of our own players takes, whichever source it plays from.
  const playerProps = {
    fileId: video.fileId,
    title: videoTitle,
    backHref: video.backHref,
    parentFolderId: video.parentFolderId,
    nextFileId: video.nextFileId,
    previousFileId: video.previousFileId,
    episodes: video.episodes,
    progressByFileId: video.progressByFileId,
    initialPositionSeconds: picked.startAt ?? video.initialPositionSeconds,
    initialCompleted: picked.startAt == null && video.initialCompleted,
    durationSeconds: video.durationSeconds,
    subtitles: video.subtitles,
    introStart: video.introStart,
    introEnd: video.introEnd,
    outroStart: video.outroStart,
    initialSubtitleSource: video.initialSubtitleSource,
    initialSubtitleIndex: video.initialSubtitleIndex,
    initialSubtitleLanguage: video.initialSubtitleLanguage,
    initialSubtitleTitle: video.initialSubtitleTitle,
    initialAudioLanguage: video.initialAudioLanguage,
    initialAudioTitle: video.initialAudioTitle,
    // A watch party keeps the subtitle behaviour it always had.
    startSubtitle: partyId ? null : (video.startSubtitle ?? null),
    upNext: video.upNext ?? null,
    suggestions: video.suggestions ?? [],
    sources: partyId
      ? undefined
      : {
          options: sources,
          selected: selected ?? "",
          onSelect: (id: string, position: number) => selectPlayer(id, position),
        },
  };

  return (
    <div className={`w-full flex-1 ${PAGE_X} py-6`}>
      <WatchPartyToastStack toasts={toasts} />

      <PartyRoomProvider room={partyId && !partyLoadFailed ? room : null} steady={followable}>
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
          <div className="relative min-w-0 flex-1">
            {/* What a browser opens, and an MKV in pieces; anything else (which would need the live
                ffmpeg remux) is handed off to the apps, which play any container via libmpv. */}
            {!partyId && (selected === null || failedHere) ? (
              <SourcePanel
                title={fullTitle}
                tmdb={video.tmdb ?? null}
                sources={sources}
                failed={selected === null ? null : { id: selected, name: sourceName }}
                onSelect={(id) => selectPlayer(id, null)}
              />
            ) : partyId && selected === null ? (
              <div className="skeleton aspect-video w-full rounded-2xl" />
            ) : partyId && selected !== "drive" && !player ? (
              <div className="grid aspect-video w-full place-items-center rounded-2xl border border-divider bg-surface p-6 text-center">
                <div>
                  <p className="text-lg font-semibold text-white">This party is playing from a source that isn't available here</p>
                  <p className="mt-1 text-sm text-text-secondary">Ask whoever started it to play it from another one.</p>
                </div>
              </div>
            ) : player?.kind === "embed" || player?.kind === "frame" ? (
              <>
                <EmbedPlayer
                  key={`${video.fileId}-${player.id}`}
                  url={player.kind === "frame" ? zoryvaUrlAt(player.url, frameStartAt) : player.url}
                  frame={player.kind === "frame" ? player.frame : undefined}
                  name={player.name}
                  title={video.title ?? "Video"}
                  // In a party the next episode and a change of source are the whole party's, so only
                  // someone with control is offered them.
                  nextFileId={following && !canControlPlayback ? null : video.nextFileId}
                  onNext={following && video.nextFileId ? () => movePartyTo({ fileId: video.nextFileId! }) : undefined}
                  overlayRef={following ? setFollowOverlay : undefined}
                  others={following && !canControlPlayback ? [] : sources.filter((source) => source.id !== player.id)}
                  onSelect={(id) => {
                    if (following) {
                      const version = otherVersion(sources, id, video.fileId);
                      movePartyTo(version ? { fileId: version, source: "drive" } : { source: id });
                      return;
                    }
                    const last = zoryvaProgressRef.current;
                    selectPlayer(id, last?.fileId === video.fileId ? last.positionSeconds : null);
                  }}
                  onFailed={() => (following ? pushToast(`${player.name} isn't loading here`) : playerFailed(player.id, null))}
                  onExit={() => {
                    const last = zoryvaProgressRef.current;
                    if (last?.fileId === video.fileId) {
                      apiPostKeepalive("/api/progress", {
                        fileId: video.fileId,
                        parentFolderId: video.parentFolderId,
                        positionSeconds: last.positionSeconds,
                        durationSeconds: last.durationSeconds,
                      });
                    }
                    navigate(video.backHref);
                  }}
                  onProgress={(progress) => {
                    followSink.current?.(progress);
                    if (!["timeupdate", "pause", "seeked", "ended"].includes(progress.event) || progress.duration <= 0) return;
                    const payload = {
                      fileId: video.fileId,
                      parentFolderId: video.parentFolderId,
                      positionSeconds: progress.currentTime,
                      durationSeconds: progress.duration,
                    };
                    zoryvaProgressRef.current = {
                      fileId: video.fileId,
                      positionSeconds: progress.currentTime,
                      durationSeconds: progress.duration,
                    };
                    // A player says where it is several times a second: as it plays, the place is saved
                    // every ten seconds; a pause, a skip or the end at once.
                    const now = Date.now();
                    if (progress.event === "timeupdate" && now - frameSavedAt.current < 10_000) return;
                    frameSavedAt.current = now;
                    apiPost("/api/progress", payload).catch(() => {});
                  }}
                />
                {following && followKey && (
                  <PartyFollowBar
                    key={followKey}
                    room={room}
                    sourceName={player.name}
                    announces={player.kind === "frame" && frameAnnounces(player.url)}
                    canControl={canControlPlayback}
                    defaultLeads={defaultLeads}
                    partyState={incomingSyncState}
                    controllers={controllerIdentities}
                    others={followOthers}
                    sink={followSink}
                    overlay={followOverlay}
                    announce={announceFollow}
                    onCatchUp={
                      player.kind === "frame" && zoryvaUrlAt(player.url, 60) !== player.url
                        ? (at) => setJump({ key: followKey, at })
                        : null
                    }
                    onNotice={pushToast}
                  />
                )}
              </>
            ) : player?.kind === "stream" ? (
              <StreamPlayer
                key={`${video.fileId}-${player.id}`}
                sourceId={player.id}
                {...playerProps}
                features={player.features}
                onFailed={(position) => playerFailed(player.id, position)}
              />
            ) : video.seekMode === "raw" ? (
              <LibraryPlayer
                key={`${video.fileId}-drive`}
                {...playerProps}
                startAudio={video.startAudio ?? null}
                features={player?.kind === "drive" ? player.features : undefined}
                onPlayable={(playable) => setMkv({ fileId: video.fileId, playable })}
                watchPartySync={watchPartySyncProp}
              />
            ) : video.seekMode !== "native" ? (
              <DesktopAppRequiredNotice
                title={video.title ?? "This video"}
                fileId={video.fileId}
                backHref={video.backHref}
              />
            ) : (
              <VideoPlayer
                key={`${video.fileId}-drive`}
                {...playerProps}
                seekMode={video.seekMode}
                features={player?.kind === "drive" ? player.features : undefined}
                // With nowhere else to go, its own message says what's wrong.
                onFailed={!partyId && sources.length > 1 ? (position) => playerFailed("drive", position) : undefined}
                watchPartySync={watchPartySyncProp}
              />
            )}
            {/* Floats over the video instead of sitting in its own row below it — see design.html. */}
            {partyId && !partyLoadFailed && room && (
              <div className="pointer-events-none absolute right-3 top-3 z-10 max-w-[70%] sm:max-w-[45%]">
                <div className="pointer-events-auto">
                  <WatchPartyVideoGrid />
                </div>
              </div>
            )}
            {partyId && !partyLoadFailed && <ReactionOverlay reactions={reactions} />}
          </div>

          {partyId && !partyLoadFailed && (
            <PartySidePanel
              collapsed={panelCollapsed}
              onToggleCollapsed={() => setPanelCollapsed((value) => !value)}
              room={room}
              connectionState={connectionState}
              syncEnabled={syncEnabled || following}
              micEnabled={micEnabled}
              audioReady={audioReady}
              cameraEnabled={cameraEnabled}
              onToggleMic={handleToggleMic}
              onEnablePartyAudio={handleEnablePartyAudio}
              onToggleCamera={handleToggleCamera}
              participants={participants}
              backendByIdentity={backendByIdentity}
              isHost={isHost}
              grantControl={grantControl}
              onSendReaction={sendReaction}
            />
          )}
        </div>
      </PartyRoomProvider>

      {!partyId && !failedHere && player?.kind === "drive" && (playsHere === false || video.seekMode === "restart") && sources.length > 1 && (
        <div className="mt-4">
          <SourcePanel
            title={fullTitle}
            tmdb={null}
            sources={sources.filter((source) => source.id !== "drive")}
            failed={null}
            onSelect={(id) => selectPlayer(id, null)}
          />
        </div>
      )}

      <NowPlayingInfo video={video} />
      {/* A series' trailer is on its own page, not under every episode. */}
      {!video.episode && <Trailer tmdb={video.tmdb} className="mt-6" />}

      <section
        // A party can be started on the library's own file (real sync) or on another site's player
        // (follow along); once in one, this stays, since it's also the way out.
        hidden={!partyId && (failedHere || !(player?.kind === "drive" ? !asTitle : followable))}
        className="mt-6 rounded-2xl border border-divider bg-surface p-4"
      >
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="max-w-2xl">
            <p className="text-xs uppercase tracking-[0.25em] text-white/45">Watch Party</p>
            <h2 className="mt-1 text-xl font-semibold text-white">
              {followable ? `Watch together from ${player?.name}` : "Watch together with voice chat and synced playback"}
            </h2>
            <p className="mt-2 text-sm text-white/60">
              {followable
                ? "Invite people into this room and talk over LiveKit. Campfire can't press play in this player, so it shows everyone where the party is and counts you all in together."
                : "Invite people into this room, talk over LiveKit, and keep native-mode playback aligned."}
            </p>
            {partyNotice && (
              <div className="mt-3 flex items-center gap-2 rounded-lg border border-amber-400/25 bg-amber-400/10 px-3 py-2 text-sm text-amber-200">
                <span>{partyNotice}</span>
                <button
                  type="button"
                  onClick={() => setPartyNotice(null)}
                  className="ml-auto text-xs font-semibold text-amber-200/70 hover:text-amber-100"
                >
                  Dismiss
                </button>
              </div>
            )}
            {partyLoadFailed && (
              <div className="mt-3 flex items-center gap-2 rounded-lg border border-red-400/25 bg-red-400/10 px-3 py-2 text-sm text-red-200">
                <span>This watch party link is invalid or has ended.</span>
                <button
                  type="button"
                  onClick={handleLeaveParty}
                  className="ml-auto text-xs font-semibold text-red-200/70 hover:text-red-100"
                >
                  Dismiss
                </button>
              </div>
            )}
            {needsConfirmation && tokenResult && "existingSession" in tokenResult && (
              <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-sm text-white/85">
                <span>
                  You're already watching this party on <strong>{tokenResult.existingSession.deviceLabel}</strong>. Join
                  from this device too?
                </span>
                <div className="ml-auto flex gap-2">
                  <button
                    type="button"
                    onClick={handleLeaveParty}
                    className="rounded-md border border-white/20 px-3 py-1.5 text-xs font-semibold text-white/80 hover:bg-white/10"
                  >
                    No
                  </button>
                  <button
                    type="button"
                    onClick={() => setJoinConfirmed(true)}
                    className="rounded-md bg-white px-3 py-1.5 text-xs font-semibold text-black hover:bg-white/90"
                  >
                    Join anyway
                  </button>
                </div>
              </div>
            )}
            {needsRoleChoice && tokenResult && "existingSession" in tokenResult && (
              <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-sm text-white/85">
                <span>
                  Which device should be the main screen (plays the movie, controls playback)? Your other device
                  becomes a voice/video/chat companion.
                </span>
                <div className="ml-auto flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setJoinConfirmed(true);
                      setJoinChosenMainDeviceId(getDeviceId());
                    }}
                    className="rounded-md bg-white px-3 py-1.5 text-xs font-semibold text-black hover:bg-white/90"
                  >
                    This device
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setJoinConfirmed(true);
                      // Any id other than this device's own — the backend only checks
                      // `chosenMainDeviceId === deviceId` (this device) vs. "anything else" (the
                      // other device), so a sentinel is enough; it never needs to actually match
                      // the other device's real id.
                      setJoinChosenMainDeviceId("other");
                    }}
                    className="rounded-md border border-white/20 px-3 py-1.5 text-xs font-semibold text-white/80 hover:bg-white/10"
                  >
                    {tokenResult.existingSession.deviceLabel}
                  </button>
                </div>
              </div>
            )}
          </div>

          {!partyId || partyLoadFailed ? (
            <div className="grid gap-3 sm:min-w-96">
              <button
                type="button"
                onClick={handleCreateParty}
                disabled={createWatchParty.isPending}
                className="rounded-lg bg-white px-4 py-2 text-sm font-semibold text-black transition hover:bg-white/90 disabled:cursor-not-allowed disabled:bg-white/30"
              >
                {createWatchParty.isPending ? "Starting..." : "Start Watch Party"}
              </button>
              <div className="flex gap-2">
                <input
                  value={joinCode}
                  onChange={(event) => setJoinCode(event.target.value)}
                  placeholder="Paste party code or invite link"
                  className="flex-1 rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-sm text-white outline-none placeholder:text-white/35 focus:border-white/30"
                />
                <button
                  type="button"
                  onClick={handleJoinParty}
                  className="rounded-lg border border-white/20 px-4 py-2 text-sm font-semibold text-white transition hover:bg-white/10"
                >
                  Join
                </button>
              </div>
            </div>
          ) : (
            <div className="grid gap-2 sm:min-w-96">
              <div className="flex w-fit items-center gap-2.5 rounded-lg border border-divider-strong bg-surface-hover px-3.5 py-2">
                <span className="text-base font-bold tracking-[0.25em] text-white">{partyId}</span>
                <button
                  type="button"
                  onClick={handleCopyInvite}
                  disabled={!inviteLink}
                  aria-label="Copy party code"
                  className="text-white/60 transition hover:text-white disabled:opacity-40"
                >
                  <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2}>
                    <rect x="9" y="9" width="12" height="12" rx="2" />
                    <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
                  </svg>
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleCopyInvite}
                  disabled={!inviteLink}
                  className="rounded-lg bg-white px-4 py-2 text-sm font-semibold text-black transition hover:bg-white/90 disabled:bg-white/40"
                >
                  Copy Invite Link
                </button>
                <button
                  type="button"
                  onClick={handleLeaveParty}
                  className="rounded-lg border border-white/20 px-4 py-2 text-sm font-semibold text-white transition hover:bg-white/10"
                >
                  Leave Party
                </button>
                {isHost && (
                  <button
                    type="button"
                    onClick={handleEndParty}
                    className="rounded-lg border border-red-400/30 px-4 py-2 text-sm font-semibold text-red-200 transition hover:bg-red-400/10"
                  >
                    End Party
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

      </section>
    </div>
  );
}

/** Only mounts the LiveKit room context (and its single audio renderer) once, for whichever of the
 * video's floating camera strip / the side panel's chat happen to need it — avoids double-mounting
 * RoomAudioRenderer across the two.
 *
 * With `steady` the page under it is the same tree with a room or without one, so the player isn't
 * taken down and put back when the room arrives: another site's player would load again from the
 * start. (Without it the library's own player is remounted on joining, as it always was.) */
function PartyRoomProvider({ room, steady, children }: { room: Room | null; steady: boolean; children: ReactNode }) {
  if (steady) {
    return (
      <RoomContext.Provider value={room ?? undefined}>
        {room && <RoomAudioRenderer />}
        {children}
      </RoomContext.Provider>
    );
  }
  if (!room) return <>{children}</>;
  return (
    <RoomContext.Provider value={room}>
      <RoomAudioRenderer />
      {children}
    </RoomContext.Provider>
  );
}

type PartySidePanelProps = {
  collapsed: boolean;
  onToggleCollapsed: () => void;
  room: Room | null;
  connectionState: ConnectionState;
  syncEnabled: boolean;
  micEnabled: boolean;
  audioReady: boolean;
  cameraEnabled: boolean;
  onToggleMic: () => void;
  onEnablePartyAudio: () => void;
  onToggleCamera: () => void;
  participants: PartyParticipant[];
  backendByIdentity: Map<string, WatchPartyParticipant>;
  isHost: boolean;
  grantControl: ReturnType<typeof useGrantWatchPartyControl>;
  onSendReaction: (emoji: string) => void;
}

/** Docked side panel that narrows the video instead of covering or stacking below it, collapsible
 * to a thin edge pill — see design.html's desktop/web layout. */
function PartySidePanel(props: PartySidePanelProps) {
  const {
    collapsed,
    onToggleCollapsed,
    room,
    connectionState,
    syncEnabled,
    micEnabled,
    audioReady,
    cameraEnabled,
    onToggleMic,
    onEnablePartyAudio,
    onToggleCamera,
    participants,
    backendByIdentity,
    isHost,
    grantControl,
    onSendReaction,
  } = props;

  if (collapsed) {
    return (
      <button
        type="button"
        onClick={onToggleCollapsed}
        aria-label="Expand party panel"
        className="flex shrink-0 items-center justify-center gap-2 rounded-xl border border-divider-strong bg-surface-hover px-3 py-2 text-xs font-semibold text-white/70 transition hover:text-white lg:w-11 lg:flex-col lg:gap-3 lg:py-4"
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4 rotate-180 lg:rotate-90" fill="none" stroke="currentColor" strokeWidth={2}>
          <polyline points="15 18 9 12 15 6" />
        </svg>
        <span className="lg:[writing-mode:vertical-rl]">Party · {participants.length}</span>
      </button>
    );
  }

  return (
    <div className="flex w-full shrink-0 flex-col gap-3 rounded-xl border border-divider-strong bg-surface-hover/70 p-3 lg:w-80">
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-white/65">
          <span>{connectionState}</span>
          <span>•</span>
          <span>
            {participants.length} participant{participants.length === 1 ? "" : "s"}
          </span>
        </div>
        <button type="button" onClick={onToggleCollapsed} aria-label="Collapse party panel" className="text-white/50 transition hover:text-white">
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2}>
            <polyline points="9 18 15 12 9 6" />
          </svg>
        </button>
      </div>

      {!syncEnabled && <p className="text-xs text-amber-300">This browser can't play this video, so it isn't kept in step</p>}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onToggleMic}
          disabled={!room}
          className="rounded-full border border-white/20 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {micEnabled ? "Mute Mic" : "Unmute Mic"}
        </button>
        <button
          type="button"
          onClick={onEnablePartyAudio}
          disabled={!room}
          className="rounded-full border border-white/20 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {audioReady ? "Party Audio Ready" : "Enable Party Audio"}
        </button>
        <button
          type="button"
          onClick={onToggleCamera}
          disabled={!room}
          className="rounded-full border border-white/20 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {cameraEnabled ? "Turn Off Camera" : "Turn On Camera"}
        </button>
      </div>

      <div className="flex gap-1.5">
        {REACTION_EMOJIS.map((emoji) => (
          <button
            key={emoji}
            type="button"
            onClick={() => onSendReaction(emoji)}
            disabled={!room}
            className="flex-1 rounded-lg border border-divider-strong bg-surface-hover py-1.5 text-lg transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {emoji}
          </button>
        ))}
      </div>

      <div className="max-h-56 space-y-2 overflow-y-auto">
        {participants.length === 0 ? (
          <p className="text-sm text-white/45">Waiting for participants to join...</p>
        ) : (
          participants.map((participant) => {
            const backend = backendByIdentity.get(participant.identity);
            const hasControl = !!backend && backend.deviceRole === "main" && backend.canControlPlayback;
            // Host can grant/revoke any other main-device guest — never a companion device
            // (it can never hold control regardless, see setControlPermission server-side)
            // and never itself.
            const canGrantThisRow = isHost && !participant.isHost && backend && backend.deviceRole === "main";
            return (
              <div key={participant.identity} className="flex items-center justify-between gap-2 rounded-lg bg-white/5 px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-white">
                    {participant.name}
                    {participant.isLocal ? " (You)" : ""}
                  </p>
                  <p className="truncate text-xs text-white/45">{participant.identity}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {participant.isHost && (
                    <span className="rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2 py-1 text-xs font-semibold text-emerald-200">
                      Host
                    </span>
                  )}
                  {!participant.isHost && hasControl && (
                    <span className="rounded-full border border-sky-400/25 bg-sky-400/10 px-2 py-1 text-xs font-semibold text-sky-200">
                      Can control
                    </span>
                  )}
                  {canGrantThisRow && (
                    <button
                      type="button"
                      onClick={() =>
                        grantControl.mutate({
                          userId: backend!.userId,
                          deviceId: backend!.deviceId,
                          grant: !backend!.canControlPlayback,
                        })
                      }
                      disabled={grantControl.isPending}
                      className="rounded-md border border-white/20 px-2 py-1 text-xs font-semibold text-white/80 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {backend!.canControlPlayback ? "Revoke control" : "Grant control"}
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {room ? <WatchPartyChat /> : <p className="text-sm text-white/45">Joining party room...</p>}
    </div>
  );
}
