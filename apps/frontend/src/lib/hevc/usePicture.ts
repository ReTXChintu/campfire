import { useEffect, useRef, type RefObject } from "react";
import type { Picture, PictureFailure } from "./picture";

/** Whether this browser could run the decoder at all; how fast is found out by playing. */
export const canDrawPicture = () =>
  typeof WebAssembly === "object" && typeof Worker === "function" && typeof WebGL2RenderingContext === "function";

/** Draws a library file's picture from `url` on `canvasRef`, in time with the sound in `videoRef`.
 * Does nothing without an address. See picture.ts. */
export function usePicture(
  videoRef: RefObject<HTMLVideoElement | null>,
  canvasRef: RefObject<HTMLCanvasElement | null>,
  url: string | null,
  startAt: number,
  /** From useHls: what the stream's player took off the file's own times. */
  shift: number,
  onFailed: (reason: PictureFailure) => void,
) {
  const picture = useRef<Picture | null>(null);
  const latest = useRef({ startAt, shift, onFailed });
  useEffect(() => {
    latest.current = { startAt, shift, onFailed };
    picture.current?.setShift(shift);
  });
  useEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!url || !video || !canvas) return;
    let gone = false;
    import("./picture").then(
      ({ Picture }) => {
        if (gone) return;
        // Jumped already, in the moment that took to load.
        const at = video.currentTime > 0 ? video.currentTime : latest.current.startAt;
        picture.current = new Picture(video, canvas, url, at, (reason) => latest.current.onFailed(reason));
        picture.current.setShift(latest.current.shift);
      },
      () => !gone && latest.current.onFailed("network"),
    );
    return () => {
      gone = true;
      picture.current?.destroy();
      picture.current = null;
    };
  }, [url, videoRef, canvasRef]);
}
