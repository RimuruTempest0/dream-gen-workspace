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

// ---- frames for the assistant (look_at_video) ---------------------------------

const SHEET_PARTS = [0.1, 0.37, 0.63, 0.9];
/** A cell of the sheet is at most this wide. */
const CELL_WIDTH = 640;
const SHEET_GAP = 2;
/** The long side of one frame looked at by itself. */
const FRAME_SIDE = 1280;
const LOOK_TIMEOUT_MS = 15_000;

/** The times of the four frames of a sheet, inside a clip this long. */
export function sheetTimes(duration: number) {
  return SHEET_PARTS.map((part) => part * duration);
}

/**
 * Opens a clip offscreen, hands `work` its video and a way to seek in it, and
 * lets everything go afterwards. Fails on an abort or after 15 s.
 */
async function withClip<T>(
  clipID: string,
  signal: AbortSignal,
  work: (
    video: HTMLVideoElement,
    seek: (seconds: number) => Promise<void>,
  ) => Promise<T>,
): Promise<T> {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  let stop!: (error: Error) => void;
  const stopped = new Promise<never>((_resolve, reject) => (stop = reject));
  stopped.catch(() => {});
  const abort = () => stop(new Error("aborted"));
  const timer = window.setTimeout(
    () => stop(new Error("timeout")),
    LOOK_TIMEOUT_MS,
  );
  video.onerror = () => stop(new Error("video"));
  signal.addEventListener("abort", abort, { once: true });
  const next = (event: string) =>
    new Promise<void>((done) =>
      video.addEventListener(event, () => done(), { once: true }),
    );
  // "seeked" alone comes before the new frame can be drawn (a sheet then holds
  // blanks and the frame before): the video's own frame callback says when it
  // can. The first frame, shown as the clip loads, is not one asked for later.
  const painted = (seconds: number) =>
    new Promise<void>((done) => {
      const look: VideoFrameRequestCallback = (_now, frame) => {
        if (seconds < 0.2 || frame.mediaTime >= 0.1) done();
        else video.requestVideoFrameCallback(look);
      };
      video.requestVideoFrameCallback(look);
    });
  const seek = async (seconds: number) => {
    if (video.currentTime !== seconds) {
      const sought = next("seeked");
      const shown = painted(seconds);
      video.currentTime = seconds;
      await Promise.race([sought, stopped]);
      await Promise.race([shown, stopped]);
    }
    // The frame may not be decoded yet when the seek is over: wait for it.
    if (video.readyState < 2) await Promise.race([next("canplay"), stopped]);
  };
  try {
    if (signal.aborted) throw new Error("aborted");
    const ready = next("loadedmetadata");
    video.src = `/media/clip/${encodeURIComponent(clipID)}`;
    await Promise.race([ready, stopped]);
    const d = video.duration;
    if (!Number.isFinite(d) || d <= 0) throw new Error("duration");
    if (!video.videoWidth || !video.videoHeight) throw new Error("size");
    const out = await work(video, seek);
    if (signal.aborted) throw new Error("aborted");
    return out;
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    video.onerror = null;
    video.removeAttribute("src");
    video.load();
  }
}

function drawing(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");
  return { canvas, ctx };
}

/** The time in the top left corner of a cell, large enough to read at half
 * size. */
function stamp(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  cell: number,
) {
  const size = Math.max(22, Math.round(cell / 18));
  const pad = Math.round(size / 4);
  ctx.font = `600 ${size}px sans-serif`;
  ctx.textBaseline = "middle";
  ctx.fillStyle = "rgba(0, 0, 0, 0.72)";
  ctx.fillRect(x, y, ctx.measureText(text).width + pad * 2, size + pad * 2);
  ctx.fillStyle = "#fff";
  ctx.fillText(text, x + pad, y + pad + size / 2);
}

/**
 * Four frames of a clip, at 10%, 37%, 63% and 90% of its length, in one 2 x 2
 * JPEG (a data: address), each with its time.
 */
export function clipSheet(clipID: string, signal: AbortSignal) {
  return withClip(clipID, signal, async (video, seek) => {
    const w = Math.min(CELL_WIDTH, video.videoWidth);
    const h = Math.max(
      1,
      Math.round((w * video.videoHeight) / video.videoWidth),
    );
    const { canvas, ctx } = drawing(w * 2 + SHEET_GAP, h * 2 + SHEET_GAP);
    ctx.fillStyle = "#3a3a3a";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const times = sheetTimes(video.duration);
    for (const [i, time] of times.entries()) {
      await seek(time);
      const x = (i % 2) * (w + SHEET_GAP);
      const y = Math.floor(i / 2) * (h + SHEET_GAP);
      ctx.drawImage(video, x, y, w, h);
      stamp(ctx, `${time.toFixed(1)} s`, x, y, w);
    }
    return {
      data: canvas.toDataURL("image/jpeg", 0.85),
      times,
      duration: video.duration,
    };
  });
}

/** One frame of a clip at this time (kept inside the clip), as a JPEG. */
export function clipFrameAt(
  clipID: string,
  seconds: number,
  signal: AbortSignal,
) {
  return withClip(clipID, signal, async (video, seek) => {
    const time = Math.min(
      Math.max(seconds, firstFrameTime(video.duration)),
      lastFrameTime(video.duration),
    );
    await seek(time);
    const long = Math.max(video.videoWidth, video.videoHeight);
    const scale = Math.min(1, FRAME_SIDE / long);
    const w = Math.max(1, Math.round(video.videoWidth * scale));
    const h = Math.max(1, Math.round(video.videoHeight * scale));
    const { canvas, ctx } = drawing(w, h);
    ctx.drawImage(video, 0, 0, w, h);
    return {
      data: canvas.toDataURL("image/jpeg", 0.9),
      time,
      duration: video.duration,
    };
  });
}
