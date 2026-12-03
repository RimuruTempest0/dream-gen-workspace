// Frames of a clip (0.9.2 / 0.9.11), cut out in the page: an offscreen video
// element seeks to the start or just before the end, or an already-loaded
// player video element is drawn on a canvas element and kept as a JPEG. The
// clip comes from the page's own address (/media/clip/...), so the canvas
// element is not tainted and can be read. No ffmpeg is needed.

export type FrameKind = "first" | "current" | "last";

/**
 * Just after the start when the clip is long enough, so setting currentTime
 * triggers a seek and lands on the first decoded frame; 0 for tiny clips.
 */
export function firstFrameTime(duration: number) {
  return duration > 0.01 ? 0.001 : 0;
}

/**
 * Just before the end, whatever the frame rate: a thousandth of a second short of
 * it lands on the last frame (the player rounds a time to the frame it falls in;
 * the end itself has no frame). A clip too short to have that is taken at its start.
 */
export function lastFrameTime(duration: number) {
  return duration > 0.01 ? duration - 0.001 : 0;
}

function drawVideoToJPEG(video: HTMLVideoElement): string {
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!w || !h) throw new Error("size");
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");
  ctx.drawImage(video, 0, 0, w, h);
  return canvas.toDataURL("image/jpeg", 0.92);
}

/** Capture the currently decoded frame of an in-DOM <video> element as JPEG. */
export function captureVideoFrame(video: HTMLVideoElement): string {
  if (video.readyState < 2) throw new Error("not_ready");
  return drawVideoToJPEG(video);
}

/** The JPEG of the first or last frame of a clip, as a data: address. */
export function captureClipFrame(
  clipID: string,
  kind: "first" | "last",
  timeoutMs = 20000,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    let over = false;
    const finish = (value: string | Error) => {
      if (over) return;
      over = true;
      window.clearTimeout(timer);
      video.removeAttribute("src");
      video.load();
      if (typeof value === "string") resolve(value);
      else reject(value);
    };
    const timer = window.setTimeout(
      () => finish(new Error("timeout")),
      timeoutMs,
    );
    const draw = () => {
      try {
        finish(drawVideoToJPEG(video));
      } catch (e) {
        finish(e instanceof Error ? e : new Error(String(e)));
      }
    };
    const drawWhenReady = () => {
      // The frame may not be decoded yet when the seek is over: wait for it.
      if (video.readyState < 2)
        video.addEventListener("canplay", draw, { once: true });
      else draw();
    };
    video.onerror = () => finish(new Error("video"));
    video.onloadedmetadata = () => {
      const d = video.duration;
      if (!Number.isFinite(d) || d <= 0) return finish(new Error("duration"));
      const target = kind === "first" ? firstFrameTime(d) : lastFrameTime(d);
      if (target === 0 && video.currentTime === 0) {
        drawWhenReady();
        return;
      }
      video.currentTime = target;
    };
    video.onseeked = drawWhenReady;
    video.src = `/media/clip/${encodeURIComponent(clipID)}`;
  });
}

/** The JPEG of the last frame of a clip, as a data: address. */
export function captureLastFrame(
  clipID: string,
  timeoutMs = 20000,
): Promise<string> {
  return captureClipFrame(clipID, "last", timeoutMs);
}
