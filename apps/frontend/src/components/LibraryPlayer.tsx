import { useEffect, useRef, useState, type ComponentProps } from "react";
import { useQuery } from "@tanstack/react-query";
import { API_URL, apiGet } from "../lib/api";
import { canDrawPicture } from "../lib/hevc/usePicture";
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
 * over the file's own pictures and sound in pieces a browser takes. HEVC, which many browsers can't
 * decode, is decoded by the page instead (lib/hevc); what can't be played that way either, or not
 * fast enough, is left to the apps. */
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
  const [failed, setFailed] = useState<"failed" | "codec" | "slow" | null>(null);
  // Some browsers say they have HEVC and then can't start it.
  const [refused, setRefused] = useState(false);

  const isHevc = !!stream?.video?.startsWith("hvc1");
  const decodes = !!stream?.video && hasVideoCodec(stream.video) && !refused;
  const draws = isHevc && !decodes && canDrawPicture();
  const canPlay = !!stream?.url && (decodes || draws);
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
  const address = `${API_URL}${stream.url}`;
  return (
    <VideoPlayer
      key={draws ? "drawn" : "decoded"}
      {...player}
      seekMode="native"
      streamUrl={`${address}${draws ? "&sound=1" : ""}${startAudio != null ? `&audio=${startAudio}` : ""}`}
      library={{
        ...stream,
        pictureUrl: draws ? address.replace("/index.m3u8?", "/video/0/index.m3u8?") : null,
        onPictureFailed: (reason) => setFailed(reason === "slow" ? "slow" : reason === "file" ? "codec" : "failed"),
      }}
      onFailed={(position) => {
        if (isHevc && decodes && position == null) setRefused(true);
        else if (onFailed) onFailed(position);
        else setFailed("failed");
      }}
    />
  );
}
