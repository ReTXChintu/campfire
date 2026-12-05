/* eslint-disable react-refresh/only-export-components -- a context/hook module under lib/, like
   auth.tsx: the provider and its hook are meant to be imported together. */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { MusicTrack } from "./music";

/**
 * The music player: one <audio> for the whole app, so a song keeps playing from page to page. It
 * plays a queue (the list a song was picked from), moving on by itself at the end of each, and
 * tells the system what's playing (media keys, the lock screen). A video starting anywhere pauses it.
 */
type MusicPlayer = {
  queue: MusicTrack[];
  index: number;
  current: MusicTrack | null;
  playing: boolean;
  loading: boolean;
  position: number;
  duration: number;
  volume: number;
  failed: boolean;
  /** Plays [index] of [queue] (the list it was picked from); the same song again just toggles. */
  play: (queue: MusicTrack[], index: number) => void;
  toggle: () => void;
  next: () => void;
  previous: () => void;
  seek: (seconds: number) => void;
  setVolume: (volume: number) => void;
  close: () => void;
};

const PlayerContext = createContext<MusicPlayer | null>(null);

const VOLUME_KEY = "campfire.musicVolume";

export function MusicPlayerProvider({ children }: { children: ReactNode }) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [queue, setQueue] = useState<MusicTrack[]>([]);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [failed, setFailed] = useState(false);
  const [volume, setVolumeState] = useState(() => {
    const saved = Number(localStorage.getItem(VOLUME_KEY));
    return Number.isFinite(saved) && saved > 0 && saved <= 1 ? saved : 0.9;
  });
  const current = queue[index] ?? null;

  if (!audio.current && typeof Audio !== "undefined") audio.current = new Audio();

  // The song to play changed: load it and play.
  useEffect(() => {
    const el = audio.current;
    if (!el || !current?.streamUrl) return;
    setFailed(false);
    setPosition(0);
    setDuration(current.full ? (current.durationMs ?? 0) / 1000 : 30);
    el.src = current.streamUrl;
    el.volume = volume;
    setLoading(true);
    el.play().catch(() => setPlaying(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new song reloads
  }, [current?.id, current?.streamUrl]);

  const next = useCallback(() => {
    setIndex((i) => {
      // Songs with nothing to play are stepped over.
      for (let j = i + 1; j < queue.length; j++) if (queue[j].streamUrl) return j;
      return i;
    });
  }, [queue]);

  const previous = useCallback(() => {
    const el = audio.current;
    if (el && el.currentTime > 3) {
      el.currentTime = 0;
      return;
    }
    setIndex((i) => {
      for (let j = i - 1; j >= 0; j--) if (queue[j].streamUrl) return j;
      return i;
    });
  }, [queue]);

  useEffect(() => {
    const el = audio.current;
    if (!el) return;
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onTime = () => setPosition(el.currentTime);
    const onMeta = () => Number.isFinite(el.duration) && el.duration > 0 && setDuration(el.duration);
    const onWaiting = () => setLoading(true);
    const onPlaying = () => setLoading(false);
    const onError = () => {
      setFailed(true);
      setLoading(false);
      setPlaying(false);
    };
    const onEnded = () => {
      const last = !queue.slice(index + 1).some((t) => t.streamUrl);
      if (last) setPlaying(false);
      else next();
    };
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("timeupdate", onTime);
    el.addEventListener("loadedmetadata", onMeta);
    el.addEventListener("waiting", onWaiting);
    el.addEventListener("playing", onPlaying);
    el.addEventListener("error", onError);
    el.addEventListener("ended", onEnded);
    return () => {
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("timeupdate", onTime);
      el.removeEventListener("loadedmetadata", onMeta);
      el.removeEventListener("waiting", onWaiting);
      el.removeEventListener("playing", onPlaying);
      el.removeEventListener("error", onError);
      el.removeEventListener("ended", onEnded);
    };
  }, [queue, index, next]);

  // A video starting anywhere in the app pauses the music.
  useEffect(() => {
    const onMediaPlay = (event: Event) => {
      if (event.target instanceof HTMLVideoElement) audio.current?.pause();
    };
    document.addEventListener("play", onMediaPlay, true);
    return () => document.removeEventListener("play", onMediaPlay, true);
  }, []);

  const toggle = useCallback(() => {
    const el = audio.current;
    if (!el || !current) return;
    if (el.paused) el.play().catch(() => {});
    else el.pause();
  }, [current]);

  const play = useCallback(
    (list: MusicTrack[], at: number) => {
      const picked = list[at];
      if (!picked?.streamUrl) return;
      if (current && picked.id === current.id) {
        toggle();
        return;
      }
      setQueue(list);
      setIndex(at);
    },
    [current, toggle],
  );

  const seek = useCallback((seconds: number) => {
    const el = audio.current;
    if (el) el.currentTime = Math.max(0, seconds);
  }, []);

  const setVolume = useCallback((v: number) => {
    const clamped = Math.max(0, Math.min(1, v));
    setVolumeState(clamped);
    if (audio.current) audio.current.volume = clamped;
    localStorage.setItem(VOLUME_KEY, String(clamped));
  }, []);

  const close = useCallback(() => {
    const el = audio.current;
    if (el) {
      el.pause();
      el.removeAttribute("src");
      el.load();
    }
    setQueue([]);
    setIndex(0);
    setPlaying(false);
  }, []);

  // The system's own controls: media keys, the lock screen, headphones.
  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    const session = navigator.mediaSession;
    session.metadata = current
      ? new MediaMetadata({
          title: current.title,
          artist: current.artist,
          album: current.album ?? "",
          artwork: current.artworkUrl ? [{ src: current.artworkUrl, sizes: "600x600", type: "image/jpeg" }] : [],
        })
      : null;
    session.setActionHandler("play", current ? toggle : null);
    session.setActionHandler("pause", current ? toggle : null);
    session.setActionHandler("nexttrack", current ? next : null);
    session.setActionHandler("previoustrack", current ? previous : null);
  }, [current, toggle, next, previous]);

  const value = useMemo<MusicPlayer>(
    () => ({ queue, index, current, playing, loading, position, duration, volume, failed, play, toggle, next, previous, seek, setVolume, close }),
    [queue, index, current, playing, loading, position, duration, volume, failed, play, toggle, next, previous, seek, setVolume, close],
  );
  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}

export function useMusicPlayer(): MusicPlayer {
  const player = useContext(PlayerContext);
  if (!player) throw new Error("useMusicPlayer outside MusicPlayerProvider");
  return player;
}
