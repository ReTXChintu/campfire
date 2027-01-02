import { useEffect, useRef, useState, type ComponentProps } from "react";
import { useQuery } from "@tanstack/react-query";
import { API_URL, apiGet } from "../lib/api";
import { hasVideoCodec } from "../lib/mediaFormat";
import DesktopAppRequiredNotice from "./DesktopAppRequiredNotice";
import VideoPlayer from "./VideoPlayer";

/** See apps/backend/src/routes/webStream.ts. */
type WebStream = {
  url: string | null;
  video: string | null;
  audio: { n: number; title: string | null }[];
  subtitles: number[];
};

/** Plays a library file a browser can't open itself (an MKV) in Campfire's player: the server hands
 * over the file's own pictures and sound in pieces a browser takes. What's inside still has to be
 * something this browser can decode; when it isn't, the apps are offered instead. */
export default function LibraryPlayer({
  startAudio,
  onFailed,
  onPlayable,
  ...player
}: {
  startAudio: number | null;
  /** Told whether it plays here, once that's known. */
  onPlayable: (playable: boolean) => void;
} & Omit<ComponentProps<typeof VideoPlayer>, "streamUrl" | "seekMode" | "library">) {
  const { fileId, title, backHref } = player;
  const { data: stream, isError } = useQuery({
    queryKey: ["web-stream", fileId],
    queryFn: () => apiGet<WebStream>(`/api/web-stream/${encodeURIComponent(fileId)}`),
    // The address expires, so it's never reused — and never swapped under what's playing.
    gcTime: 0,
    staleTime: Infinity,
    retry: 1,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const [failed, setFailed] = useState<"failed" | "codec" | null>(null);

  const canPlay = !!stream?.url && !!stream.video && hasVideoCodec(stream.video);
  const playable = stream ? canPlay && !failed : isError ? false : null;
  const tell = useRef(onPlayable);
  useEffect(() => {
    tell.current = onPlayable;
  });
  useEffect(() => {
    if (playable != null) tell.current(playable);
  }, [playable]);

  if (playable === null) return <div className="skeleton aspect-video w-full rounded-2xl" aria-busy="true" />;
  if (!stream?.url || !playable) {
    return (
      <DesktopAppRequiredNotice
        title={title}
        fileId={fileId}
        backHref={backHref}
        reason={failed ?? (isError ? "failed" : stream?.url ? "codec" : "file")}
      />
    );
  }
  return (
    <VideoPlayer
      {...player}
      seekMode="native"
      streamUrl={`${API_URL}${stream.url}${startAudio != null ? `&audio=${startAudio}` : ""}`}
      library={stream}
      // Some browsers say they have HEVC and then can't start it.
      onFailed={onFailed ?? ((position) => setFailed(position == null && stream.video?.startsWith("hvc1") ? "codec" : "failed"))}
    />
  );
}
