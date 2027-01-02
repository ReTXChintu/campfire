import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, Link } from "react-router-dom";
import throttle from "lodash.throttle";
import type {
  ProbeResult,
  ConvertedSubtitle,
  PlayerFeatures,
  StartSubtitle,
  WatchPartySyncState,
} from "../lib/types";
import { languageName } from "../lib/languageNames";
import { API_URL, apiGet, apiPost, apiPostKeepalive } from "../lib/api";
import { useMediaToken } from "../lib/mediaToken";
import EpisodesPanel from "./EpisodesPanel";
import LockBanner from "./LockBanner";
import TrackSettingsMenu from "./TrackSettingsMenu";
import PlayerMenu, { type MenuView, type SourceOption } from "./PlayerMenu";
import type { QualitySelection } from "./QualitySection";
import {
  PlayIcon,
  PauseIcon,
  SkipNextIcon,
  SkipPreviousIcon,
  Replay10Icon,
  Forward10Icon,
  SettingsIcon,
  ListIcon,
  FullscreenIcon,
  FullscreenExitIcon,
  VolumeHighIcon,
  VolumeMuteIcon,
  ChevronLeftIcon,
  PipIcon,
  CaptionsIcon,
  SourceIcon,
} from "./player-icons";
import { UpNextCard, UpNextEndScreen } from "./UpNext";
import TrickplayPreview from "./TrickplayPreview";
import { useTrickplay } from "../lib/trickplay";
import type { PictureFailure } from "../lib/hevc/picture";
import { usePicture } from "../lib/hevc/usePicture";
import { useHls } from "../lib/useHls";
import { ALL_FEATURES } from "../lib/players";
import {
  type UpNextItem,
  UP_NEXT_STREAK_LIMIT,
  bumpAutoplayStreak,
  getAutoplayStreak,
  loadAutoplay,
  resetAutoplayStreak,
  saveAutoplay,
  upNextAt,
} from "../lib/upNext";

type EpisodeProgress = { positionSeconds: number; completed: boolean };

type Props = {
  fileId: string;
  title: string;
  backHref: string;
  parentFolderId: string;
  nextFileId: string | null;
  previousFileId: string | null;
  episodes: { id: string; name: string }[];
  progressByFileId: Record<string, EpisodeProgress>;
  initialPositionSeconds: number;
  initialCompleted: boolean;
  seekMode: "native" | "restart";
  durationSeconds: number | null;
  subtitles: ConvertedSubtitle[];
  introStart: number | null;
  introEnd: number | null;
  outroStart: number | null;
  initialSubtitleSource: "off" | "external" | "restart" | null;
  initialSubtitleIndex: number | null;
  initialSubtitleLanguage: string | null;
  initialSubtitleTitle: string | null;
  initialAudioLanguage: string | null;
  initialAudioTitle: string | null;
  /** Where the server says to start (this video's pick, the series' last pick, the viewer's
   * profile languages, the admin default — in that order). An embedded
   * pick can only be shown from a `library` stream; elsewhere, or with none, the initialSubtitle*
   * logic decides. */
  startSubtitle?: StartSubtitle | null;
  /** The up-next card's choice and the end screen's "more like this" (lib/upNext.ts); absent from
   * an older backend, which keeps the plain "Next Episode" button. */
  upNext?: UpNextItem | null;
  suggestions?: UpNextItem[];
  /** An HLS address to play instead of the Drive file (a video host — see StreamPlayer). Goes with
   * `seekMode="native"`: it's just as directly seekable. */
  streamUrl?: string | null;
  /** Set when that address is the library's own file (LibraryPlayer): its tracks by their number in
   * it, in the order the stream lists them. */
  library?: {
    audio: { n: number; title: string | null }[];
    subtitles: number[];
    /** Set when this browser can't decode the picture: it's drawn from here, and the address above
     * is the sound alone (see lib/hevc). */
    pictureUrl?: string | null;
    onPictureFailed?: (reason: PictureFailure, positionSeconds: number) => void;
  } | null;
  /** Which controls to show; everything by default. */
  features?: PlayerFeatures;
  /** The ways this title can be played, for the source menu. */
  sources?: { options: SourceOption[]; selected: string; onSelect: (id: string, positionSeconds: number) => void };
  /** It can't start, or can't carry on. Null when it never got anywhere. */
  onFailed?: (positionSeconds: number | null) => void;
  watchPartySync?: {
    enabled: boolean;
    // Whether *this* session currently drives playback for the party — the host's main device
    // always does, and so does any guest's main device the host has granted control to (see
    // WatchPage.tsx's `canControlPlayback`). Not the same as "is the host" — a granted guest gets
    // identical rights here.
    canControl: boolean;
    inboundState: WatchPartySyncState | null;
    onStateChange?: (state: WatchPartySyncState) => void | Promise<void>;
  };
};

const SAVE_INTERVAL_MS = 10_000;
const MIN_RESUME_SECONDS = 5;
const SKIP_SECONDS = 10;
const HIDE_CONTROLS_MS = 3000;
const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
// Captions inside a hosted stream are numbered from here, clear of the uploaded ones.
const STREAM_CAPTION_BASE = 1000;

// Auto-mode quality heuristic — same constants and shape as the mobile players' (kept in sync by
// hand, no shared code across TS/Dart): react to buffering events, not real throughput/segment
// measurement (there are no segments, it's one continuous stream). See the effect below for the
// full algorithm; this is deliberately MVP-realistic, not broadcast-grade ABR.
const AUTO_WINDOW_MS = 30_000; // sliding window for counting buffering events
const AUTO_STEP_DOWN_EVENT_COUNT = 2; // ≥2 buffering events within the window → step down
const AUTO_STALL_MS = 4_000; // one buffering stall this long → step down immediately
const AUTO_SUSTAINED_MS = 180_000; // this long with zero buffering events → eligible to step up
const AUTO_COOLDOWN_MS = 60_000; // minimum gap between automatic changes (anti-oscillation)
const AUTO_QUALITY_STORAGE_KEY = "campfire-auto-quality-ceiling";

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function isBuffered(video: HTMLVideoElement, targetLocalSeconds: number): boolean {
  const ranges = video.buffered;
  for (let i = 0; i < ranges.length; i++) {
    if (targetLocalSeconds >= ranges.start(i) && targetLocalSeconds <= ranges.end(i)) return true;
  }
  return false;
}

// `lock()` isn't in TypeScript's DOM lib (the API isn't Baseline yet) and isn't implemented at all
// on iOS (Safari or Chrome-on-iOS, both WebKit — Apple doesn't expose it to web content), only on
// Android Chrome/Firefox/Samsung Internet. Feature-detected and best-effort on purpose: on
// unsupported browsers this is a silent no-op, fullscreen itself works exactly the same either way.
type OrientationLock = ScreenOrientation & { lock?: (type: string) => Promise<void> };

async function lockLandscape(): Promise<void> {
  const orientation = screen.orientation as OrientationLock | undefined;
  if (!orientation?.lock) return;
  await orientation.lock("landscape").catch(() => {});
}

function unlockOrientation(): void {
  (screen.orientation as OrientationLock | undefined)?.unlock?.();
}

/**
 * One player for both playback modes. Native MP4 (post-Converter content) is properly
 * Range-seekable, so the browser's own <video> element handles seeking/buffering directly. MKV
 * ("restart" mode, pre-conversion content) is a live, non-seekable ffmpeg remux with no real
 * duration/byte-range info of its own — every seek/track-change restarts the stream at a new `t`
 * via a `src` change, tracked as `baseOffsetSeconds` + the video element's own `currentTime`. All
 * the visual chrome (seek bar, buttons, panels) is shared; only src/seek/subtitle mechanics branch
 * on `seekMode`, via the `isNative` flag below.
 *
 * `src`/subtitle-track URLs point at the backend origin (`API_URL`, cross-origin from this SPA) and
 * carry a scoped media token (see lib/mediaToken.ts) — a plain <video>/<track> element can't send
 * an Authorization header, so this is how they still hit an auth-gated route.
 */
export default function VideoPlayer({
  fileId,
  title,
  backHref,
  parentFolderId,
  nextFileId,
  previousFileId,
  episodes,
  progressByFileId,
  initialPositionSeconds,
  initialCompleted,
  seekMode,
  durationSeconds,
  subtitles,
  introStart,
  introEnd,
  outroStart,
  initialSubtitleSource,
  initialSubtitleIndex,
  initialSubtitleLanguage,
  initialSubtitleTitle,
  initialAudioLanguage,
  initialAudioTitle,
  startSubtitle = null,
  upNext = null,
  suggestions = [],
  streamUrl = null,
  library = null,
  features = ALL_FEATURES,
  sources,
  onFailed,
  watchPartySync,
}: Props) {
  const isNative = seekMode === "native";
  const isStream = streamUrl != null;
  const resumeAt = !initialCompleted && initialPositionSeconds > MIN_RESUME_SECONDS ? initialPositionSeconds : -1;
  const syncEnabled = !!watchPartySync?.enabled && isNative;
  // Anyone without playback control can't seek/skip/change speed during a synced party — those
  // actions would silently desync them until the controller's next broadcast, with no indication
  // anything "failed".
  const locked = syncEnabled && watchPartySync?.canControl === false;

  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<HTMLTrackElement>(null);
  const appliedSubtitleDelayRef = useRef(0);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const applyingInboundSyncRef = useRef(false);
  // Set when a quality change is about to land on a resource with real Range/seek support of its
  // own — either the zero-transcode passthrough path (Original, on native content) or a specific
  // quality tier (a pre-generated rendition file, see lib/renditions.ts on the backend). Neither
  // has a `t=` URL param to resume at (a rendition file's `h=` branch in routes/stream.ts ignores
  // `t` entirely, same as passthrough always has), so the position captured at switch time has to
  // be re-applied manually once the reloaded element's metadata is ready (see handleLoadedMetadata
  // below). Unused for the one remaining case (true restart mode: a non-native container at
  // Original, no rendition involved), which still resumes via the `t=` param.
  const pendingSeekRef = useRef<number | null>(null);
  const navigate = useNavigate();

  const { data: mediaToken } = useMediaToken(fileId);
  // Made from the Drive file, which a hosted stream exists to spare.
  const trickplay = useTrickplay(isStream && !library ? null : fileId);

  const onFailedRef = useRef(onFailed);
  useEffect(() => {
    onFailedRef.current = onFailed;
  });
  const reportFailed = useCallback(() => {
    const at = videoRef.current?.currentTime ?? 0;
    onFailedRef.current?.(at > 0 ? at : null);
  }, []);
  const hls = useHls(videoRef, streamUrl, reportFailed, library ? resumeAt : -1, !!library);
  const pictureRef = useRef<HTMLCanvasElement>(null);
  const pictureUrl = library?.pictureUrl ?? null;
  usePicture(videoRef, pictureRef, pictureUrl, resumeAt, hls.shift, (reason) =>
    library?.onPictureFailed?.(reason, videoRef.current?.currentTime ?? 0),
  );
  const [streamHeight, setStreamHeight] = useState<number | null>(null);

  // "auto" starts unresolved (null) — see QualitySection/the Auto-mode heuristic — so it behaves
  // exactly like "original" until that adaptive logic actually seeds/adjusts it.
  const [qualitySelection, setQualitySelection] = useState<QualitySelection>("auto");
  const [autoResolvedHeight, setAutoResolvedHeight] = useState<number | null>(null);
  const effectiveHeight =
    qualitySelection === "auto"
      ? autoResolvedHeight
      : qualitySelection === "original"
        ? null
        : qualitySelection;
  // True only for real Range-seekable byte passthrough — native content at its own source
  // resolution.
  const usingPassthrough = isNative && effectiveHeight == null;
  // True for passthrough OR any specific quality tier — every tier the quality menu offers is a
  // pre-generated file with real Range support of its own (see lib/renditions.ts on the backend),
  // not a live re-encode, so it's just as directly seekable as passthrough. Only true restart mode
  // (a non-native container at Original, no rendition involved — the live ffmpeg remux) has no
  // real seeking and needs the reload-at-`t=` trick instead.
  const streamIsSeekable = usingPassthrough || effectiveHeight != null;

  const [baseOffsetSeconds, setBaseOffsetSeconds] = useState(
    !usingPassthrough && !initialCompleted && initialPositionSeconds > MIN_RESUME_SECONDS
      ? initialPositionSeconds
      : 0,
  );
  const [isBuffering, setIsBuffering] = useState(true);
  const [isPlaying, setIsPlaying] = useState(features.autoplay);
  const [displaySeconds, setDisplaySeconds] = useState(baseOffsetSeconds);
  // React's onChange for range inputs fires continuously while dragging (mirrors the native
  // `input` event, not `change`), so we track the live drag position separately and only commit
  // it — i.e. actually seek/restart — once the user releases.
  const [scrubValue, setScrubValue] = useState<number | null>(null);
  // Hover position on the seek bar, shown as a floating timestamp tooltip before/while dragging —
  // separate from scrubValue since it tracks pointer position even when not actively dragging.
  const [hoverSeconds, setHoverSeconds] = useState<number | null>(null);
  const [hoverPercent, setHoverPercent] = useState(0);

  // restart-mode only. Prefers a name match against probe.subtitleTracks once probe resolves (see
  // the effect below) — the raw index used here as the initial guess is only reliable when it came
  // from this exact video's own progress doc (a series-wide fallback from a sibling episode never
  // carries an index, only language/title — see initialSubtitleIndex's doc comment).
  const [audioIndex, setAudioIndex] = useState<number | null>(null);
  const [audioDelayMs, setAudioDelayMs] = useState(0);
  const [restartSubtitleIndex, setRestartSubtitleIndex] = useState<number | null>(
    initialSubtitleSource === "restart" ? initialSubtitleIndex : null,
  );
  const [subtitleDelayMs, setSubtitleDelayMs] = useState(0);
  const [probe, setProbe] = useState<ProbeResult | null>(null);

  // native-mode only — subtitles is available synchronously (a prop, not fetched), so this can
  // resolve by name right away instead of waiting on probe the way restart-mode/audio do.
  const [nativeSubtitleIndex, setNativeSubtitleIndex] = useState<number | null>(() => {
    if (startSubtitle?.source === "off") return null;
    if (startSubtitle?.source === "embedded" && library) {
      const at = library.subtitles.indexOf(startSubtitle.n);
      if (at >= 0) return STREAM_CAPTION_BASE + at;
    }
    if (startSubtitle?.source === "external" && subtitles.some((s) => s.index === startSubtitle.index)) {
      return startSubtitle.index;
    }
    if (initialSubtitleSource !== "external") return null;
    if (initialSubtitleLanguage == null && initialSubtitleTitle == null) {
      // No name recorded at all (older saved preference, or one with no language/title metadata
      // to match by) — the raw index is the only thing to go on, and only ever trustworthy for
      // this exact video anyway.
      return initialSubtitleIndex;
    }
    const match = subtitles.find((s) => s.language === initialSubtitleLanguage && s.title === initialSubtitleTitle);
    return match?.index ?? null; // named preference doesn't exist here — default (off)
  });
  const [nativeDuration, setNativeDuration] = useState<number | null>(null);

  // Remembered audio-track preference (see apps/backend/src/lib/progress.ts) — restart-mode only,
  // same as audioIndex itself. Matched against `probe.audioTracks` by language+title once probe
  // resolves (see the effect below), since a raw index isn't known until then. Kept as refs (not
  // state) because they're read-once inputs to that effect, not values the UI itself renders.
  const audioPreferenceRef = useRef({ language: initialAudioLanguage, title: initialAudioTitle });
  const audioPreferenceAppliedRef = useRef(initialAudioLanguage == null && initialAudioTitle == null);
  // Same idea, restart-mode subtitle — external-mode's equivalent is handled synchronously above
  // since `subtitles` doesn't need a probe fetch to be known.
  const subtitlePreferenceRef = useRef({ language: initialSubtitleLanguage, title: initialSubtitleTitle });
  const subtitlePreferenceAppliedRef = useRef(
    initialSubtitleSource !== "restart" || (initialSubtitleLanguage == null && initialSubtitleTitle == null),
  );
  // Whether there's a subtitle/audio preference worth sending on the next (periodic, position-
  // only) progress save — true from mount if one was already loaded (so periodic saves keep
  // confirming it, harmlessly), and set true the moment the user explicitly changes either this
  // session. An explicit change also force-saves immediately with fresh values (see
  // changeAudioTrack/changeSubtitleTrack/the native subtitle picker) rather than waiting on this.
  const subtitleTouchedRef = useRef(initialSubtitleSource != null);
  const audioTouchedRef = useRef(initialAudioLanguage != null || initialAudioTitle != null);

  const [speed, setSpeed] = useState(1);
  const [timeDisplayMode, setTimeDisplayMode] = useState<"total" | "remaining">("total");
  const [episodesOpen, setEpisodesOpen] = useState(false);
  const [menu, setMenu] = useState<MenuView | null>(null);
  const settingsOpen = menu != null;
  const [inPip, setInPip] = useState(false);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [showSkipIntro, setShowSkipIntro] = useState(false);
  const [showNextEpisode, setShowNextEpisode] = useState(false);

  // Passthrough: the browser knows real duration from the MP4 itself once metadata loads.
  // Everything else (restart mode, or any downscaled quality): Drive's own duration metadata can't
  // be trusted for MKV (it returns a truthy "0"), and a live re-encode has no reliable duration of
  // its own either, so ffprobe's real duration (once it loads) takes over from the server guess.
  const effectiveDuration = usingPassthrough
    ? (nativeDuration ?? durationSeconds)
    : (probe?.durationSeconds ?? durationSeconds);

  const getAbsolutePosition = useCallback(
    (video: HTMLVideoElement) => (usingPassthrough ? video.currentTime : baseOffsetSeconds + video.currentTime),
    [usingPassthrough, baseOffsetSeconds],
  );

  const currentAbsoluteSeconds = useCallback(
    () => (videoRef.current ? getAbsolutePosition(videoRef.current) : baseOffsetSeconds),
    [getAbsolutePosition, baseOffsetSeconds],
  );

  const emitWatchPartyState = useCallback(
    (input?: Partial<Omit<WatchPartySyncState, "type" | "updatedAt">>) => {
      if (!syncEnabled || !watchPartySync?.canControl || !watchPartySync.onStateChange || !videoRef.current) return;
      void watchPartySync.onStateChange({
        type: "sync-state",
        playing: input?.playing ?? !videoRef.current.paused,
        positionSeconds: input?.positionSeconds ?? getAbsolutePosition(videoRef.current),
        playbackRate: input?.playbackRate ?? speed,
        updatedAt: new Date().toISOString(),
      });
    },
    // Deliberately keyed on the individual fields we read, not the `watchPartySync` object
    // itself — that object is a fresh literal on every WatchPage render (participant join/leave,
    // mic toggle, connection-state change, ...), and depending on its reference would recreate
    // this callback — and every effect that lists it as a dependency below — on each of those
    // unrelated re-renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [getAbsolutePosition, speed, syncEnabled, watchPartySync?.canControl, watchPartySync?.onStateChange],
  );

  // Auto-hide the control overlay during playback, same as any streaming service — always
  // visible while paused, buffering, or a panel is open, hidden after inactivity while playing.
  // State updates live in the event handlers that cause each transition (play/pause/buffering,
  // panel open/close, mouse activity) rather than a reactive effect watching derived state, since
  // synchronously setState-ing inside an effect body causes an avoidable extra render pass.
  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    clearHideTimer();
    hideTimerRef.current = setTimeout(() => setControlsVisible(false), HIDE_CONTROLS_MS);
  }, [clearHideTimer]);

  useEffect(() => clearHideTimer, [clearHideTimer]);

  // Subtitle/audio fields for a progress-save call, built from current state — used by the
  // periodic/position-only save path and goToNext. An explicit track change instead force-saves
  // immediately with fresh values of its own (React state hasn't re-rendered with the new value
  // yet at the point a change handler runs), see changeAudioTrack/changeSubtitleTrack/the native
  // subtitle picker's onSelect. Omitting a field (vs. sending null) leaves it untouched server-side
  // (see apps/backend/src/lib/progress.ts) — that's why untouched preferences are left out here.
  const trackPreferenceFields = useCallback(() => {
    const fields: {
      subtitleSource?: "off" | "external" | "restart";
      subtitleIndex?: number | null;
      subtitleLanguage?: string | null;
      subtitleTitle?: string | null;
      audioLanguage?: string | null;
      audioTitle?: string | null;
    } = {};
    if (subtitleTouchedRef.current) {
      if (isStream) {
        // Saved when it's picked; its numbering means nothing to another player.
      } else if (isNative) {
        const track = nativeSubtitleIndex != null ? subtitles.find((s) => s.index === nativeSubtitleIndex) : null;
        fields.subtitleSource = nativeSubtitleIndex != null ? "external" : "off";
        fields.subtitleIndex = nativeSubtitleIndex;
        fields.subtitleLanguage = track?.language ?? null;
        fields.subtitleTitle = track?.title ?? null;
      } else {
        const track =
          restartSubtitleIndex != null ? probe?.subtitleTracks.find((t) => t.index === restartSubtitleIndex) : null;
        fields.subtitleSource = restartSubtitleIndex != null ? "restart" : "off";
        fields.subtitleIndex = restartSubtitleIndex;
        fields.subtitleLanguage = track?.language ?? null;
        fields.subtitleTitle = track?.title ?? null;
      }
    }
    if (audioTouchedRef.current && !isNative) {
      const track = audioIndex != null ? probe?.audioTracks.find((t) => t.index === audioIndex) : null;
      fields.audioLanguage = track?.language ?? null;
      fields.audioTitle = track?.title ?? null;
    }
    return fields;
  }, [isNative, isStream, nativeSubtitleIndex, restartSubtitleIndex, subtitles, audioIndex, probe]);

  const goToNext = useCallback((targetFileId?: string) => {
    const video = videoRef.current;
    const positionSeconds = effectiveDuration ?? (video ? getAbsolutePosition(video) : 0);
    apiPost("/api/progress", {
      fileId,
      parentFolderId,
      positionSeconds,
      durationSeconds: effectiveDuration ?? 0,
      ...trackPreferenceFields(),
    }).catch(() => {});
    const target = targetFileId ?? nextFileId;
    if (target) {
      navigate(`/watch/${target}`);
    }
  }, [fileId, parentFolderId, nextFileId, effectiveDuration, getAbsolutePosition, navigate, trackPreferenceFields]);

  // ---- Up next ------------------------------------------------------------------------------
  // In a watch party the party decides what plays next, so the card (and its autoplay) is a
  // solo-viewing thing; a party keeps the plain next-episode hop it always had.
  const upNextEnabled = upNext != null && !syncEnabled;
  const [autoplay, setAutoplay] = useState(loadAutoplay);
  const [upNextDismissed, setUpNextDismissed] = useState(false);
  const [endScreen, setEndScreen] = useState(false);
  const [upNextLeft, setUpNextLeft] = useState<number | null>(null);
  const [needsStillWatching, setNeedsStillWatching] = useState(() => getAutoplayStreak() >= UP_NEXT_STREAK_LIMIT);

  /** Someone is there: the run of unattended plays starts over. */
  const noteInteraction = () => {
    resetAutoplayStreak();
    if (needsStillWatching) setNeedsStillWatching(false);
  };

  const autoplayUpNext = useCallback(() => {
    if (!upNext) return;
    bumpAutoplayStreak();
    goToNext(upNext.fileId);
  }, [upNext, goToNext]);

  const playChosen = (item: UpNextItem) => {
    resetAutoplayStreak();
    goToNext(item.fileId);
  };

  const changeAutoplay = (on: boolean) => {
    setAutoplay(on);
    saveAutoplay(on);
  };

  // What `ended` does, read through a ref so the media-event effect below needn't re-subscribe
  // whenever any of this changes.
  const onEndedRef = useRef<() => void>(() => {});
  onEndedRef.current = () => {
    if (!upNextEnabled) {
      goToNext();
      return;
    }
    if (!upNextDismissed && autoplay && !needsStillWatching) {
      autoplayUpNext();
      return;
    }
    setEndScreen(true);
  };

  // Static, fully-loaded VTT text (not seek-position-dependent like the restart-mode subtitle
  // fetch) — build blob URLs once per subtitles prop change. Only relevant for native mode
  // (`subtitles` is always empty for restart-mode content).
  //
  // Deliberately a useEffect, not a useMemo: `URL.createObjectURL` must never run during server
  // rendering in an SSR app; kept as an effect here too since blob URLs are an external-registry
  // side effect either way, not a pure derivation.
  const [subtitleUrls, setSubtitleUrls] = useState<
    { index: number; label: string; srcLang: string; url: string }[]
  >([]);
  useEffect(() => {
    const urls = subtitles.map((s) => ({
      index: s.index,
      label: (s.language ? languageName(s.language) : null) ?? s.title ?? `Track ${s.index}`,
      srcLang: s.language ?? "en",
      url: URL.createObjectURL(new Blob([s.vtt], { type: "text/vtt" })),
    }));
    setSubtitleUrls(urls);
    return () => {
      urls.forEach((u) => URL.revokeObjectURL(u.url));
    };
  }, [subtitles]);

  // Drives which native <track> is actually rendered — a real CC menu instead of relying on the
  // `default` attribute/browser-native captions UI, which is inconsistently discoverable.
  useEffect(() => {
    if (!isNative) return;
    const video = videoRef.current;
    if (!video) return;
    // Only our own <track>s, which come first: a stream's are the player library's to switch.
    for (let i = 0; i < Math.min(video.textTracks.length, subtitleUrls.length); i++) {
      video.textTracks[i].mode = i === nativeSubtitleIndex ? "showing" : "hidden";
    }
  }, [isNative, nativeSubtitleIndex, subtitleUrls]);

  const { setSubtitle: setStreamCaption, subtitles: streamCaptions } = hls;
  useEffect(() => {
    if (!isStream) return;
    const index = nativeSubtitleIndex == null ? -1 : nativeSubtitleIndex - STREAM_CAPTION_BASE;
    setStreamCaption(index >= 0 ? index : -1);
  }, [isStream, nativeSubtitleIndex, streamCaptions, setStreamCaption]);

  // Probes audio/subtitle tracks (and, now, source resolution/available qualities — see
  // QualitySection) client-side so it never delays video start. Fetched for every video
  // regardless of seekMode now, not just restart-mode content, since the quality menu needs
  // sourceHeight/availableQualities either way.
  useEffect(() => {
    if (isStream) return;
    let cancelled = false;
    apiGet<ProbeResult>(`/api/probe/${fileId}`)
      .then((data) => {
        if (cancelled) return;
        setProbe(data);
        // Restart-mode audio track switching only (native content has no audio-track picker) —
        // match the remembered preference by language+title against this file's real ffprobe
        // stream list, now that it's known. Runs once per mount; a later reload (quality change,
        // skip) reuses whatever `audioIndex` is already set to, same as a manual pick would.
        if (!isNative && !audioPreferenceAppliedRef.current) {
          audioPreferenceAppliedRef.current = true;
          const { language, title } = audioPreferenceRef.current;
          const match = data.audioTracks.find((t) => t.language === language && t.title === title);
          if (match) setAudioIndex(match.index);
        }
        // Same idea for restart-mode subtitles — prefers a name match over whatever raw index
        // restartSubtitleIndex's initial state guessed, since name-matching also correctly handles
        // a series-wide fallback preference (no index of its own — see the doc comment on
        // initialSubtitleIndex) and is more robust than a raw index even for this exact video.
        if (!subtitlePreferenceAppliedRef.current) {
          subtitlePreferenceAppliedRef.current = true;
          const { language, title } = subtitlePreferenceRef.current;
          const match = data.subtitleTracks.find((t) => t.language === language && t.title === title);
          if (match) setRestartSubtitleIndex(match.index);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [fileId, isNative, isStream]);

  const src = useMemo(() => {
    // useHls attaches a stream itself.
    if (isStream || !mediaToken) return undefined;
    const params = new URLSearchParams();
    params.set("token", mediaToken);
    if (effectiveHeight != null) params.set("h", String(effectiveHeight));
    if (!streamIsSeekable) {
      if (baseOffsetSeconds > 0) params.set("t", String(Math.floor(baseOffsetSeconds)));
      if (!isNative) {
        if (audioIndex != null) params.set("audio", String(audioIndex));
        if (audioDelayMs !== 0) params.set("adelay", String(audioDelayMs));
      }
    }
    return `${API_URL}/api/stream/${fileId}?${params.toString()}`;
  }, [isStream, streamIsSeekable, isNative, fileId, baseOffsetSeconds, audioIndex, audioDelayMs, effectiveHeight, mediaToken]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const save = (positionSeconds: number) => {
      apiPost("/api/progress", {
        fileId,
        parentFolderId,
        positionSeconds,
        durationSeconds: effectiveDuration ?? 0,
        ...trackPreferenceFields(),
      }).catch(() => {});
    };

    const throttledSave = throttle(
      (positionSeconds: number) => save(positionSeconds),
      SAVE_INTERVAL_MS,
      { leading: false },
    );

    const handleTimeUpdate = () => {
      const absolute = getAbsolutePosition(video);
      setDisplaySeconds(absolute);
      throttledSave(absolute);
      setShowSkipIntro(introStart != null && introEnd != null && absolute >= introStart && absolute < introEnd);
      setShowNextEpisode(!upNextEnabled && outroStart != null && absolute >= outroStart && nextFileId != null);
    };

    const handlePlay = () => {
      setIsPlaying(true);
      scheduleHide();
      if (!applyingInboundSyncRef.current) emitWatchPartyState({ playing: true });
    };
    const handlePause = () => {
      setIsPlaying(false);
      save(getAbsolutePosition(video));
      clearHideTimer();
      setControlsVisible(true);
      if (!applyingInboundSyncRef.current) {
        emitWatchPartyState({ playing: false, positionSeconds: getAbsolutePosition(video) });
      }
    };

    const handleEnded = () => onEndedRef.current();

    const handlePageHide = () => {
      apiPostKeepalive("/api/progress", {
        fileId,
        parentFolderId,
        positionSeconds: getAbsolutePosition(video),
        durationSeconds: effectiveDuration ?? 0,
      });
    };

    const handleLoadStart = () => {
      setIsBuffering(true);
      clearHideTimer();
      setControlsVisible(true);
    };
    const handleWaiting = () => {
      setIsBuffering(true);
      clearHideTimer();
      setControlsVisible(true);
    };
    const handlePlaying = () => {
      setIsBuffering(false);
      if (!video.paused) scheduleHide();
    };
    const handleCanPlay = () => setIsBuffering(false);

    // A stream's length can arrive after its metadata.
    const handleDurationChange = () => {
      if (streamIsSeekable && Number.isFinite(video.duration) && video.duration > 0) setNativeDuration(video.duration);
    };
    // The library handles a stream's own errors (see useHls); this is a file, or a stream the browser plays itself.
    const handleError = () => {
      if (video.error && video.currentSrc && !video.currentSrc.startsWith("blob:")) reportFailed();
    };

    // Any seekable resource (passthrough or a specific quality tier) always starts serving from
    // byte 0, so resuming means seeking forward once real metadata is available (unlike true
    // restart mode, which starts the live stream at the right offset from its very first byte via
    // `t` in the src itself). A pending quality-switch-triggered seek (see changeQuality) takes
    // priority over the original server-provided resume position — it means the viewer already had
    // a newer position mid-session.
    const handleLoadedMetadata = () => {
      if (!streamIsSeekable) return;
      handleDurationChange();
      const pendingSeek = pendingSeekRef.current;
      // A hosted copy can be a shorter cut than the one the position was saved on.
      const pastEnd = isStream && Number.isFinite(video.duration) && initialPositionSeconds > video.duration - 5;
      if (pendingSeek != null) {
        pendingSeekRef.current = null;
        video.currentTime = pendingSeek;
      } else if (usingPassthrough && !initialCompleted && !pastEnd && initialPositionSeconds > MIN_RESUME_SECONDS) {
        video.currentTime = initialPositionSeconds;
      }
    };

    video.addEventListener("timeupdate", handleTimeUpdate);
    video.addEventListener("play", handlePlay);
    video.addEventListener("pause", handlePause);
    video.addEventListener("ended", handleEnded);
    video.addEventListener("loadstart", handleLoadStart);
    video.addEventListener("waiting", handleWaiting);
    video.addEventListener("playing", handlePlaying);
    video.addEventListener("canplay", handleCanPlay);
    video.addEventListener("loadedmetadata", handleLoadedMetadata);
    video.addEventListener("durationchange", handleDurationChange);
    video.addEventListener("error", handleError);
    window.addEventListener("pagehide", handlePageHide);

    return () => {
      throttledSave.cancel();
      video.removeEventListener("timeupdate", handleTimeUpdate);
      video.removeEventListener("play", handlePlay);
      video.removeEventListener("pause", handlePause);
      video.removeEventListener("ended", handleEnded);
      video.removeEventListener("loadstart", handleLoadStart);
      video.removeEventListener("waiting", handleWaiting);
      video.removeEventListener("playing", handlePlaying);
      video.removeEventListener("canplay", handleCanPlay);
      video.removeEventListener("loadedmetadata", handleLoadedMetadata);
      video.removeEventListener("durationchange", handleDurationChange);
      video.removeEventListener("error", handleError);
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, [
    fileId,
    parentFolderId,
    nextFileId,
    effectiveDuration,
    usingPassthrough,
    streamIsSeekable,
    initialCompleted,
    initialPositionSeconds,
    getAbsolutePosition,
    scheduleHide,
    clearHideTimer,
    goToNext,
    trackPreferenceFields,
    introStart,
    introEnd,
    outroStart,
    emitWatchPartyState,
    upNextEnabled,
    reportFailed,
    isStream,
  ]);

  // Browsers reset playbackRate to 1 whenever `src` changes, not just when the user picks a new
  // speed — reapply on every load, not only on the speed-button click.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const applyRate = () => {
      video.playbackRate = speed;
      video.preservesPitch = true;
    };
    applyRate();
    video.addEventListener("loadedmetadata", applyRate);
    return () => video.removeEventListener("loadedmetadata", applyRate);
  }, [speed, src, streamUrl]);

  useEffect(() => {
    if (!syncEnabled || !watchPartySync?.inboundState || !videoRef.current) return;
    const video = videoRef.current;
    const state = watchPartySync.inboundState;
    // Our own broadcast, echoed into state for display — never re-applied to ourselves.
    if (state.self) return;
    // A controller only takes other controllers' actions, never anyone's heartbeat.
    if (watchPartySync.canControl && state.kind === "heartbeat") return;
    // Elapsed since it arrived (plus a typical one-way hop), not since the sender's clock said —
    // that clock can be seconds off from this one.
    const elapsedSeconds =
      state.receivedAtMs !== undefined
        ? Math.max(0, Date.now() - state.receivedAtMs) / 1000 + 0.1
        : Math.max(0, Date.now() - Date.parse(state.updatedAt)) / 1000;
    const targetPosition = Math.max(
      0,
      state.positionSeconds + (state.playing ? elapsedSeconds * state.playbackRate : 0),
    );
    const drift = Math.abs(getAbsolutePosition(video) - targetPosition);
    // Heartbeats arrive every few seconds; seeking on each would stutter. Only real drift moves us.
    const seekThreshold = state.kind === "heartbeat" ? 1.5 : 0.4;

    applyingInboundSyncRef.current = true;
    if (drift > seekThreshold) {
      video.currentTime = targetPosition;
      setDisplaySeconds(targetPosition);
    }
    video.playbackRate = state.playbackRate;
    video.preservesPitch = true;
    setSpeed(state.playbackRate);

    if (state.playing) {
      if (video.paused) void video.play().catch(() => {});
    } else if (!video.paused) {
      video.pause();
    }

    const timeout = setTimeout(() => {
      applyingInboundSyncRef.current = false;
    }, 0);
    return () => clearTimeout(timeout);
    // Keyed on the actual inbound state, not the wrapping `watchPartySync` object (see the note
    // on `emitWatchPartyState` above) — otherwise this re-applies the same, increasingly stale
    // position on every unrelated WatchPage render, visibly re-seeking/replaying a guest's video.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncEnabled, watchPartySync?.canControl, watchPartySync?.inboundState]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = volume;
    video.muted = muted;
  }, [volume, muted]);

  useEffect(() => {
    // Covers every way fullscreen can end (this button, the OS's own exit gesture, Android back
    // button, ...) uniformly, not just the toggleFullscreen click path below.
    const handleFullscreenChange = () => {
      const nowFullscreen = !!document.fullscreenElement;
      setIsFullscreen(nowFullscreen);
      if (nowFullscreen) {
        lockLandscape();
      } else {
        unlockOrientation();
      }
    };
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", handleFullscreenChange);
  }, []);

  const showControls = () => {
    noteInteraction();
    setControlsVisible(true);
    const video = videoRef.current;
    if (video && !video.paused && !settingsOpen && !episodesOpen) scheduleHide();
  };

  const closePanels = () => {
    setMenu(null);
    setEpisodesOpen(false);
    const video = videoRef.current;
    if (video && !video.paused) {
      scheduleHide();
    } else {
      clearHideTimer();
      setControlsVisible(true);
    }
  };

  const openMenu = (view: MenuView) => {
    setEpisodesOpen(false);
    const opening = menu !== view;
    setMenu(opening ? view : null);
    if (opening) {
      clearHideTimer();
      setControlsVisible(true);
    }
  };

  const toggleEpisodes = () => {
    setMenu(null);
    const opening = !episodesOpen;
    setEpisodesOpen(opening);
    if (opening) {
      clearHideTimer();
      setControlsVisible(true);
    }
  };

  const togglePlay = () => {
    noteInteraction();
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) video.play();
    else video.pause();
  };

  // A picture drawn beside the video element doesn't go with it.
  const canPip = document.pictureInPictureEnabled === true && !pictureUrl;
  const togglePip = () => {
    const action = document.pictureInPictureElement ? document.exitPictureInPicture() : videoRef.current?.requestPictureInPicture();
    // Refused before anything has loaded.
    action?.catch(() => {});
  };
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const on = () => setInPip(true);
    const off = () => setInPip(false);
    video.addEventListener("enterpictureinpicture", on);
    video.addEventListener("leavepictureinpicture", off);
    return () => {
      video.removeEventListener("enterpictureinpicture", on);
      video.removeEventListener("leavepictureinpicture", off);
    };
  }, []);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) containerRef.current?.requestFullscreen();
    else document.exitFullscreen();
  };

  const commitSeek = () => {
    if (scrubValue == null || locked) return;
    if (streamIsSeekable) {
      if (videoRef.current) videoRef.current.currentTime = scrubValue;
      emitWatchPartyState({ positionSeconds: scrubValue });
    } else {
      setBaseOffsetSeconds(scrubValue);
    }
    setScrubValue(null);
  };

  // Drives the floating timestamp tooltip — computes the seconds a given pointer X position over
  // the seek bar corresponds to, from the track's own bounding rect (so it works regardless of
  // where on the page the bar is laid out).
  const updateHoverFromClientX = (clientX: number, rect: DOMRect) => {
    if (effectiveDuration == null) return;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    setHoverSeconds(ratio * effectiveDuration);
    setHoverPercent(ratio * 100);
  };

  const changeQuality = (value: QualitySelection) => {
    const nextEffectiveHeight =
      value === "auto" ? autoResolvedHeight : value === "original" ? null : value;
    const nextStreamIsSeekable = nextEffectiveHeight != null || (isNative && nextEffectiveHeight == null);
    const position = currentAbsoluteSeconds();
    if (nextStreamIsSeekable) {
      // No `t=` param exists on a seekable resource to resume at — re-apply the position by hand
      // once the reloaded element's metadata is ready (see handleLoadedMetadata).
      pendingSeekRef.current = position;
    } else {
      setBaseOffsetSeconds(position);
    }
    setQualitySelection(value);
  };

  // A stream switches quality by itself, without a reload.
  const changeStreamQuality = (value: QualitySelection) => {
    const height = typeof value === "number" ? value : null;
    setStreamHeight(height);
    hls.setHeight(height);
  };

  // Auto-mode's own quality changes reuse the exact same position-preserving reload mechanics as a
  // manual pick (changeQuality above) — the only difference is who decided the target height.
  const applyAutoChange = useCallback(
    (newHeight: number | null) => {
      const nextStreamIsSeekable = newHeight != null || isNative;
      const position = currentAbsoluteSeconds();
      if (nextStreamIsSeekable) {
        pendingSeekRef.current = position;
      } else {
        setBaseOffsetSeconds(position);
      }
      try {
        localStorage.setItem(AUTO_QUALITY_STORAGE_KEY, newHeight == null ? "original" : String(newHeight));
      } catch {
        // Unavailable (private mode, disabled) — Auto still works, just doesn't remember across sessions.
      }
      setAutoResolvedHeight(newHeight);
    },
    [isNative, currentAbsoluteSeconds],
  );

  // Seeds Auto's starting tier from this device's last learned ceiling once probe resolves (so a
  // known-weak device doesn't have to rediscover its ceiling via a rough patch on every video) —
  // clamped to this video's own ladder, since a remembered height might not apply to a
  // lower-resolution source. Only runs once per mount, before any buffering-driven adjustment has
  // had a chance to set autoResolvedHeight itself.
  useEffect(() => {
    if (qualitySelection !== "auto" || autoResolvedHeight != null || !probe) return;
    try {
      const stored = localStorage.getItem(AUTO_QUALITY_STORAGE_KEY);
      if (!stored || stored === "original") return; // no memory, or remembered "original" — already the default
      const storedHeight = Number(stored);
      const ladderHeights = probe.availableQualities.map((q) => q.height);
      if (Number.isFinite(storedHeight) && ladderHeights.includes(storedHeight)) {
        applyAutoChange(storedHeight);
      }
    } catch {
      // localStorage unavailable — fall back to the "start at Original" default.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qualitySelection, probe]);

  // The actual Auto-mode adaptive heuristic: steps quality down on buffering trouble, back up
  // after a sustained stretch of smooth playback, with a shared cooldown on both directions as the
  // whole anti-oscillation mechanism. Buffering is used as a single unified signal because it
  // already captures both hardware- and network-limited struggles without needing to tell them
  // apart. Own event listeners, independent of the main playback effect above, active only while
  // "Auto" is actually selected.
  useEffect(() => {
    if (qualitySelection !== "auto") return;
    const video = videoRef.current;
    if (!video) return;

    const ladderHeights = (probe?.availableQualities ?? []).map((q) => q.height);
    let stallStart: number | null = null;
    let bufferEventTimes: number[] = [];
    let lastChangeAt = Date.now();
    let stableSinceAt = Date.now();

    const stepDown = () => {
      const now = Date.now();
      if (now - lastChangeAt < AUTO_COOLDOWN_MS || ladderHeights.length === 0) return;
      const next =
        autoResolvedHeight == null
          ? ladderHeights[ladderHeights.length - 1]
          : ladderHeights[Math.max(0, ladderHeights.indexOf(autoResolvedHeight) - 1)];
      if (next === autoResolvedHeight) return;
      lastChangeAt = now;
      stableSinceAt = now;
      bufferEventTimes = [];
      applyAutoChange(next);
    };

    const stepUp = () => {
      const now = Date.now();
      if (now - lastChangeAt < AUTO_COOLDOWN_MS) return;
      if (now - stableSinceAt < AUTO_SUSTAINED_MS) return;
      if (autoResolvedHeight == null) return; // already at Original, nowhere higher to go
      const idx = ladderHeights.indexOf(autoResolvedHeight);
      const next = idx === -1 || idx === ladderHeights.length - 1 ? null : ladderHeights[idx + 1];
      lastChangeAt = now;
      stableSinceAt = now;
      applyAutoChange(next);
    };

    const handleWaitingForAuto = () => {
      const now = Date.now();
      stallStart = now;
      bufferEventTimes.push(now);
      bufferEventTimes = bufferEventTimes.filter((t) => now - t < AUTO_WINDOW_MS);
    };
    const handleRecoveredForAuto = () => {
      if (stallStart != null && Date.now() - stallStart >= AUTO_STALL_MS) {
        stepDown();
      } else if (bufferEventTimes.length >= AUTO_STEP_DOWN_EVENT_COUNT) {
        stepDown();
      }
      stallStart = null;
    };

    video.addEventListener("waiting", handleWaitingForAuto);
    video.addEventListener("playing", handleRecoveredForAuto);
    video.addEventListener("canplay", handleRecoveredForAuto);
    const interval = setInterval(() => {
      if (!video.paused) stepUp();
    }, AUTO_WINDOW_MS);

    return () => {
      video.removeEventListener("waiting", handleWaitingForAuto);
      video.removeEventListener("playing", handleRecoveredForAuto);
      video.removeEventListener("canplay", handleRecoveredForAuto);
      clearInterval(interval);
    };
  }, [qualitySelection, probe, autoResolvedHeight, applyAutoChange]);

  const changeNativeSubtitle = (index: number | null) => {
    setNativeSubtitleIndex(index);
    subtitleTouchedRef.current = true;
    const track = index != null ? subtitles.find((s) => s.index === index) : null;
    const streamTrack = index != null ? streamCaptions[index - STREAM_CAPTION_BASE] : undefined;
    apiPost("/api/progress", {
      fileId,
      parentFolderId,
      positionSeconds: currentAbsoluteSeconds(),
      durationSeconds: effectiveDuration ?? 0,
      // A file's own subtitles by their number in it, as the apps save them.
      subtitleSource: index == null ? "off" : library && streamTrack ? "embedded" : "external",
      subtitleIndex: library && streamTrack ? library.subtitles[streamTrack.index] : isStream && !library ? null : index,
      subtitleLanguage: track?.language ?? streamTrack?.language ?? null,
      subtitleTitle: track?.title ?? streamTrack?.label ?? null,
    }).catch(() => {});
  };

  const changeStreamAudio = (index: number) => {
    hls.setAudio(index);
    const track = library?.audio[index];
    if (!track) return;
    apiPost("/api/progress", {
      fileId,
      parentFolderId,
      positionSeconds: currentAbsoluteSeconds(),
      durationSeconds: effectiveDuration ?? 0,
      audioLanguage: hls.audioTracks[index]?.language ?? null,
      audioTitle: track.title,
    }).catch(() => {});
  };

  const changeAudioTrack = (index: number | null) => {
    setBaseOffsetSeconds(currentAbsoluteSeconds());
    setAudioIndex(index);
    audioTouchedRef.current = true;
    const track = index != null ? probe?.audioTracks.find((t) => t.index === index) : null;
    apiPost("/api/progress", {
      fileId,
      parentFolderId,
      positionSeconds: currentAbsoluteSeconds(),
      durationSeconds: effectiveDuration ?? 0,
      audioLanguage: track?.language ?? null,
      audioTitle: track?.title ?? null,
    }).catch(() => {});
  };

  const commitAudioDelay = (ms: number) => {
    setBaseOffsetSeconds(currentAbsoluteSeconds());
    setAudioDelayMs(ms);
  };

  function shiftCuesBy(deltaMs: number) {
    const textTrack = trackRef.current?.track;
    if (!textTrack?.cues) return;
    const deltaSeconds = deltaMs / 1000;
    for (const cue of Array.from(textTrack.cues) as VTTCue[]) {
      cue.startTime += deltaSeconds;
      cue.endTime += deltaSeconds;
    }
  }

  const changeSubtitleTrack = (index: number | null) => {
    // Subtitle extraction has to seek+restart just like the video does (MKV interleaves subtitle
    // packets throughout the whole container, so a full-track read is as slow as reading the
    // whole file) — turning subtitles on/switching tracks restarts at the current position so
    // newly loaded cues line up with `video.currentTime` immediately.
    setBaseOffsetSeconds(currentAbsoluteSeconds());
    setRestartSubtitleIndex(index);
    appliedSubtitleDelayRef.current = 0; // fresh cues load unshifted; reapplied in handleSubtitleTrackLoad
    subtitleTouchedRef.current = true;
    const track = index != null ? probe?.subtitleTracks.find((t) => t.index === index) : null;
    apiPost("/api/progress", {
      fileId,
      parentFolderId,
      positionSeconds: currentAbsoluteSeconds(),
      durationSeconds: effectiveDuration ?? 0,
      subtitleSource: index != null ? "restart" : "off",
      subtitleIndex: index,
      subtitleLanguage: track?.language ?? null,
      subtitleTitle: track?.title ?? null,
    }).catch(() => {});
  };

  const handleSubtitleTrackLoad = () => {
    const textTrack = trackRef.current?.track;
    if (textTrack) textTrack.mode = "showing";
    appliedSubtitleDelayRef.current = 0;
    shiftCuesBy(subtitleDelayMs);
    appliedSubtitleDelayRef.current = subtitleDelayMs;
  };

  const setSubtitleDelay = (ms: number) => {
    // Cheap in-memory cue arithmetic (at most a few hundred cues) — apply live on every tick,
    // unlike audio delay which must wait for release since it restarts ffmpeg.
    shiftCuesBy(ms - appliedSubtitleDelayRef.current);
    appliedSubtitleDelayRef.current = ms;
    setSubtitleDelayMs(ms);
  };

  const skip = (deltaSeconds: number) => {
    if (locked) return;
    const video = videoRef.current;
    if (!video) return;
    if (streamIsSeekable) {
      const target = Math.min(
        Math.max(0, video.currentTime + deltaSeconds),
        effectiveDuration ?? Number.POSITIVE_INFINITY,
      );
      video.currentTime = target;
      emitWatchPartyState({ positionSeconds: target });
      return;
    }
    const targetLocal = video.currentTime + deltaSeconds;
    if (targetLocal >= 0 && isBuffered(video, targetLocal)) {
      video.currentTime = targetLocal;
    } else {
      setBaseOffsetSeconds(Math.max(0, video.currentTime + baseOffsetSeconds + deltaSeconds));
    }
  };

  const changeSpeed = (nextSpeed: number) => {
    setSpeed(nextSpeed);
    emitWatchPartyState({ playbackRate: nextSpeed });
  };

  const cycleSpeed = () => {
    if (locked) return;
    const idx = SPEED_OPTIONS.indexOf(speed);
    changeSpeed(SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length]);
  };

  const upNextStart = upNextEnabled ? upNextAt(outroStart, effectiveDuration ?? null) : null;
  const inUpNextZone = upNextStart != null && displaySeconds >= upNextStart;
  const upNextCardVisible = upNextEnabled && inUpNextZone && !upNextDismissed && !endScreen && !locked;
  const countingDown = upNextCardVisible && autoplay && !needsStillWatching;

  // Seeking back out of the ending puts the end screen away again.
  useEffect(() => {
    if (endScreen && upNextStart != null && effectiveDuration != null && displaySeconds < effectiveDuration - 2) {
      setEndScreen(false);
    }
  }, [endScreen, upNextStart, effectiveDuration, displaySeconds]);

  // Through a ref: a new goToNext (say, after a subtitle change) mustn't restart the countdown.
  const autoplayUpNextRef = useRef(autoplayUpNext);
  useEffect(() => {
    autoplayUpNextRef.current = autoplayUpNext;
  }, [autoplayUpNext]);

  useEffect(() => {
    if (!countingDown || !upNext) {
      setUpNextLeft(null);
      return;
    }
    const tickMs = 100;
    let left = upNext.kind === "episode" ? 10 : 15;
    setUpNextLeft(left);
    const id = window.setInterval(() => {
      const video = videoRef.current;
      // Paused means "wait": it only counts down while playing, or once the title has ended.
      if (video && video.paused && !video.ended) return;
      left -= tickMs / 1000;
      if (left <= 0) {
        window.clearInterval(id);
        autoplayUpNextRef.current();
        return;
      }
      setUpNextLeft(left);
    }, tickMs);
    return () => window.clearInterval(id);
  }, [countingDown, upNext]);

  const watchAgain = () => {
    setEndScreen(false);
    setUpNextDismissed(false);
    const video = videoRef.current;
    if (!video) return;
    if (streamIsSeekable) video.currentTime = 0;
    else setBaseOffsetSeconds(0);
    video.play();
  };

  const shownSeconds = scrubValue ?? displaySeconds;
  const remainingSeconds =
    effectiveDuration != null ? Math.max(0, effectiveDuration - shownSeconds) : null;
  const progressPercent =
    effectiveDuration && effectiveDuration > 0
      ? Math.min(100, (shownSeconds / effectiveDuration) * 100)
      : 0;

  const shownHeight = isStream
    ? (streamHeight ?? hls.activeHeight)
    : qualitySelection === "auto" || qualitySelection === "original"
      ? (autoResolvedHeight ?? probe?.sourceHeight ?? null)
      : qualitySelection;
  const qualityLabel = shownHeight ? `${shownHeight}p` : "Quality";
  const iconButton = "text-white/90 transition hover:text-white";
  // A phone has no room for these; the settings menu holds all of them.
  const roomy = isNative && features.settings ? "hidden sm:block" : "";

  return (
    <div
      ref={containerRef}
      className="relative aspect-video w-full select-none overflow-hidden rounded-lg bg-black"
      onMouseMove={showControls}
      onMouseLeave={() => isPlaying && !settingsOpen && !episodesOpen && setControlsVisible(false)}
    >
      {/* Under the video element, which shows nothing but the subtitles then. */}
      {pictureUrl && <canvas ref={pictureRef} className="absolute inset-0 h-full w-full object-contain" aria-hidden />}
      <video ref={videoRef} src={src} autoPlay={features.autoplay} className="relative h-full w-full" onClick={togglePlay}>
        {isNative &&
          subtitleUrls.map((s) => (
            <track key={s.index} kind="subtitles" src={s.url} srcLang={s.srcLang} label={s.label} />
          ))}
        {!isNative && restartSubtitleIndex != null && mediaToken && (
          <track
            key={`${restartSubtitleIndex}-${Math.floor(baseOffsetSeconds)}`}
            ref={trackRef}
            kind="subtitles"
            src={`${API_URL}/api/subtitle/${fileId}?track=${restartSubtitleIndex}&t=${Math.floor(baseOffsetSeconds)}&token=${mediaToken}`}
            default
            onLoad={handleSubtitleTrackLoad}
          />
        )}
      </video>

      {/* Top bar: back + title, fades with the rest of the controls */}
      <div
        className={`absolute inset-x-0 top-0 flex items-center gap-3 bg-gradient-to-b from-black/80 to-transparent p-4 transition-opacity duration-300 ${
          controlsVisible ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      >
        {features.exit && (
          <Link to={backHref} className={iconButton} aria-label="Exit player">
            <ChevronLeftIcon className="h-7 w-7" />
          </Link>
        )}
        <h1 className="truncate text-sm font-medium text-white/90">{title}</h1>
      </div>

      {locked && (
        <div className="pointer-events-none absolute left-4 right-4 top-16 flex justify-start">
          <div className="pointer-events-auto max-w-sm">
            <LockBanner />
          </div>
        </div>
      )}

      {isBuffering && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="h-12 w-12 animate-spin rounded-full border-2 border-white/30 border-t-white" />
        </div>
      )}

      {!isPlaying && !isBuffering && (
        <button
          type="button"
          onClick={togglePlay}
          aria-label="Play"
          className="absolute inset-0 flex items-center justify-center"
        >
          <div className="rounded-full bg-black/50 p-5 transition hover:bg-black/70">
            <PlayIcon className="h-12 w-12 text-white" />
          </div>
        </button>
      )}

      {showSkipIntro && (
        <button
          type="button"
          onClick={() => {
            if (introEnd == null) return;
            if (streamIsSeekable) {
              if (videoRef.current) videoRef.current.currentTime = introEnd;
            } else {
              setBaseOffsetSeconds(introEnd);
            }
          }}
          className="absolute bottom-24 right-4 rounded-md border border-white/20 bg-black/70 px-4 py-2 text-sm font-semibold text-white backdrop-blur transition hover:bg-black/90"
        >
          Skip Intro
        </button>
      )}

      {upNextCardVisible && upNext && (
        <div className="absolute bottom-24 right-4 z-10">
          <UpNextCard
            item={upNext}
            secondsLeft={upNextLeft}
            askStillWatching={needsStillWatching}
            autoplay={autoplay}
            onAutoplayChange={changeAutoplay}
            onPlay={() => playChosen(upNext)}
            onDismiss={() => setUpNextDismissed(true)}
          />
        </div>
      )}

      {endScreen && upNextEnabled && (
        <UpNextEndScreen
          upNext={upNext}
          suggestions={suggestions}
          askStillWatching={needsStillWatching && !upNextDismissed}
          onPlay={playChosen}
          onReplay={watchAgain}
          onBack={() => navigate(backHref)}
        />
      )}

      {showNextEpisode && (
        <button
          type="button"
          onClick={() => goToNext()}
          className="absolute bottom-24 right-4 rounded-md border border-white/20 bg-black/70 px-4 py-2 text-sm font-semibold text-white backdrop-blur transition hover:bg-black/90"
        >
          Next Episode ›
        </button>
      )}

      <EpisodesPanel
        episodes={episodes}
        progressByFileId={progressByFileId}
        currentFileId={fileId}
        open={episodesOpen}
        onClose={closePanels}
      />

      {isNative ? (
        <PlayerMenu
          view={menu}
          onClose={closePanels}
          quality={
            // The library's file comes in the one quality it has.
            !features.quality || library
              ? null
              : isStream
                ? {
                    available: hls.heights.map((height) => ({ label: `${height}p`, height })),
                    original: null,
                    selection: streamHeight ?? "auto",
                    autoHeight: hls.activeHeight,
                    onSelect: changeStreamQuality,
                  }
                : {
                    available: probe?.availableQualities ?? [],
                    original: { height: probe?.sourceHeight ?? null },
                    selection: qualitySelection,
                    autoHeight: autoResolvedHeight,
                    onSelect: changeQuality,
                  }
          }
          captions={
            features.captions
              ? {
                  tracks: [
                    ...subtitleUrls.map((s) => ({ index: s.index, label: s.label })),
                    ...streamCaptions.map((s) => ({ index: STREAM_CAPTION_BASE + s.index, label: s.label })),
                  ],
                  selected: nativeSubtitleIndex,
                  onSelect: changeNativeSubtitle,
                }
              : null
          }
          audio={isStream ? { tracks: hls.audioTracks, selected: hls.audioIndex, onSelect: changeStreamAudio } : null}
          speed={locked ? null : { options: SPEED_OPTIONS, selected: speed, onSelect: changeSpeed }}
          source={
            sources && features.sourceMenu
              ? { ...sources, onSelect: (id) => sources.onSelect(id, currentAbsoluteSeconds()) }
              : null
          }
        />
      ) : (
        <TrackSettingsMenu
          probe={probe}
          audioIndex={audioIndex}
          subtitleIndex={restartSubtitleIndex}
          audioDelayMs={audioDelayMs}
          subtitleDelayMs={subtitleDelayMs}
          onSelectAudio={changeAudioTrack}
          onSelectSubtitle={changeSubtitleTrack}
          onCommitAudioDelay={commitAudioDelay}
          onSubtitleDelay={setSubtitleDelay}
          open={settingsOpen}
          onClose={closePanels}
          availableQualities={probe?.availableQualities ?? []}
          sourceHeight={probe?.sourceHeight ?? null}
          qualitySelection={qualitySelection}
          autoResolvedHeight={autoResolvedHeight}
          onSelectQuality={changeQuality}
        />
      )}

      {/* Bottom bar: seek bar + controls, fades during playback */}
      <div
        className={`absolute inset-x-0 bottom-0 flex flex-col gap-1.5 bg-gradient-to-t from-black/90 via-black/40 to-transparent px-4 pb-2 pt-12 transition-opacity duration-300 ${
          controlsVisible ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      >
        <div className="flex items-center gap-3">
          <span className="w-12 shrink-0 text-right text-xs tabular-nums text-white/70">
            {formatTime(shownSeconds)}
          </span>
          <div className="relative flex-1">
            {(hoverSeconds != null || scrubValue != null) && effectiveDuration != null && !locked && trickplay && mediaToken ? (
              // The frame where you'd land. Kept 98px (half its width) clear of each edge.
              <div
                className="pointer-events-none absolute bottom-full mb-3 -translate-x-1/2"
                style={{ left: `clamp(98px, ${scrubValue != null ? progressPercent : hoverPercent}%, calc(100% - 98px))` }}
              >
                <TrickplayPreview
                  fileId={fileId}
                  manifest={trickplay}
                  seconds={scrubValue ?? hoverSeconds ?? 0}
                  mediaToken={mediaToken}
                  label={formatTime(scrubValue ?? hoverSeconds ?? 0)}
                />
              </div>
            ) : (hoverSeconds != null || scrubValue != null) && effectiveDuration != null && !locked && (
              <div
                className="pointer-events-none absolute bottom-full mb-2 -translate-x-1/2 whitespace-nowrap rounded-md bg-black/90 px-2 py-1 text-xs font-semibold tabular-nums text-white shadow-lg"
                style={{ left: `${scrubValue != null ? progressPercent : hoverPercent}%` }}
              >
                {formatTime(scrubValue ?? hoverSeconds ?? 0)}
              </div>
            )}
            <input
              type="range"
              min={0}
              max={effectiveDuration ?? 0}
              step={1}
              value={Math.min(shownSeconds, effectiveDuration ?? shownSeconds)}
              disabled={effectiveDuration == null || locked}
              title={locked ? "You don't have playback control in this watch party" : undefined}
              onChange={(e) => setScrubValue(Number(e.target.value))}
              onMouseMove={(e) => updateHoverFromClientX(e.clientX, e.currentTarget.getBoundingClientRect())}
              onMouseLeave={() => setHoverSeconds(null)}
              onTouchStart={(e) => updateHoverFromClientX(e.touches[0].clientX, e.currentTarget.getBoundingClientRect())}
              onTouchMove={(e) => updateHoverFromClientX(e.touches[0].clientX, e.currentTarget.getBoundingClientRect())}
              onMouseUp={commitSeek}
              onTouchEnd={() => {
                commitSeek();
                setHoverSeconds(null);
              }}
              onKeyUp={commitSeek}
              style={{
                background: `linear-gradient(to right, white ${progressPercent}%, rgba(255,255,255,0.3) ${progressPercent}%)`,
              }}
              className="h-1 w-full cursor-pointer appearance-none rounded-full [&::-moz-range-thumb]:h-3 [&::-moz-range-thumb]:w-3 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-none [&::-moz-range-thumb]:bg-white [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white"
            />
          </div>
          <button
            type="button"
            onClick={() => setTimeDisplayMode((m) => (m === "total" ? "remaining" : "total"))}
            className="w-14 shrink-0 text-right text-xs tabular-nums text-white/70 hover:text-white"
          >
            {timeDisplayMode === "total"
              ? effectiveDuration != null
                ? formatTime(effectiveDuration)
                : "--:--"
              : remainingSeconds != null
                ? `-${formatTime(remainingSeconds)}`
                : "--:--"}
          </button>
        </div>

        <div className="flex items-center justify-between pb-1">
          <div className="flex items-center gap-3 sm:gap-4">
            <button
              type="button"
              onClick={() => previousFileId && navigate(`/watch/${previousFileId}`)}
              disabled={!previousFileId}
              aria-label="Previous episode"
              className={`${iconButton} disabled:opacity-30`}
            >
              <SkipPreviousIcon className="h-6 w-6" />
            </button>
            <button
              type="button"
              onClick={() => skip(-SKIP_SECONDS)}
              disabled={locked}
              title={locked ? "You don't have playback control in this watch party" : undefined}
              aria-label="Back 10 seconds"
              className={`${iconButton} disabled:opacity-30`}
            >
              <Replay10Icon className="h-7 w-7" />
            </button>
            <button
              type="button"
              onClick={togglePlay}
              aria-label={isPlaying ? "Pause" : "Play"}
              className={iconButton}
            >
              {isPlaying ? <PauseIcon className="h-8 w-8" /> : <PlayIcon className="h-8 w-8" />}
            </button>
            <button
              type="button"
              onClick={() => skip(SKIP_SECONDS)}
              disabled={locked}
              title={locked ? "You don't have playback control in this watch party" : undefined}
              aria-label="Forward 10 seconds"
              className={`${iconButton} disabled:opacity-30`}
            >
              <Forward10Icon className="h-7 w-7" />
            </button>
            <button
              type="button"
              onClick={() => nextFileId && navigate(`/watch/${nextFileId}`)}
              disabled={!nextFileId}
              aria-label="Next episode"
              className={`${iconButton} disabled:opacity-30`}
            >
              <SkipNextIcon className="h-6 w-6" />
            </button>

            {features.volume && (
              <div className="ml-1 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setMuted((m) => !m)}
                  aria-label={muted ? "Unmute" : "Mute"}
                  className={iconButton}
                >
                  {muted || volume === 0 ? (
                    <VolumeMuteIcon className="h-5 w-5" />
                  ) : (
                    <VolumeHighIcon className="h-5 w-5" />
                  )}
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={muted ? 0 : volume}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setVolume(v);
                    setMuted(v === 0);
                  }}
                  aria-label="Volume"
                  className="hidden w-20 accent-white sm:block"
                />
              </div>
            )}
          </div>

          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={cycleSpeed}
              disabled={locked}
              title={locked ? "You don't have playback control in this watch party" : undefined}
              className={`text-sm text-white/80 hover:text-white disabled:opacity-30 ${roomy}`}
            >
              {speed}x
            </button>
            {isNative && features.sourceMenu && sources && sources.options.length > 1 && (
              <button type="button" onClick={() => openMenu("source")} aria-label="Source" title="Source" className={`${iconButton} ${roomy}`}>
                <SourceIcon className="h-5 w-5" />
              </button>
            )}
            {isNative && features.captions && (
              <button
                type="button"
                onClick={() => openMenu("captions")}
                aria-label="Captions"
                title="Captions"
                className={`${nativeSubtitleIndex != null ? "text-amber" : iconButton} ${roomy}`}
              >
                <CaptionsIcon className="h-5 w-5" />
              </button>
            )}
            {isNative && features.quality && !library && (
              <button
                type="button"
                onClick={() => openMenu("quality")}
                aria-label="Quality"
                title="Quality"
                className="hidden text-sm text-white/80 hover:text-white sm:block"
              >
                {qualityLabel}
              </button>
            )}
            {features.settings && (
              <button type="button" onClick={() => openMenu("settings")} aria-label="Settings" title="Settings" className={iconButton}>
                <SettingsIcon className="h-5 w-5" />
              </button>
            )}
            {episodes.length > 0 && (
              <button type="button" onClick={toggleEpisodes} aria-label="Episodes" className={iconButton}>
                <ListIcon className="h-5 w-5" />
              </button>
            )}
            {features.pip && canPip && (
              <button
                type="button"
                onClick={togglePip}
                aria-label={inPip ? "Exit picture-in-picture" : "Picture-in-picture"}
                title="Picture-in-picture"
                className={inPip ? "text-amber" : iconButton}
              >
                <PipIcon className="h-5 w-5" />
              </button>
            )}
            {features.fullscreen && (
              <button
                type="button"
                onClick={toggleFullscreen}
                aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
                className={iconButton}
              >
                {isFullscreen ? <FullscreenExitIcon className="h-5 w-5" /> : <FullscreenIcon className="h-5 w-5" />}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
