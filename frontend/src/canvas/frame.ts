// The last frame of a clip (0.9.2), cut out in the page: a video element that is
// not on the screen is put one frame before its end, drawn on a canvas element
// and kept as a JPEG. The clip comes from the page's own address (/media/clip/...),
// so the canvas element is not tainted and can be read. No ffmpeg is needed.

/** One frame before the end (the clips are 24 frames a second). */
export function lastFrameTime(duration: number, fps = 24) {
  return Math.max(0, duration - 1 / fps);
}

/** The JPEG of the last frame of a clip, as a data: address. */
export function captureLastFrame(
  clipID: string,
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
    video.onerror = () => finish(new Error("video"));
    video.onloadedmetadata = () => {
      const d = video.duration;
      if (!Number.isFinite(d) || d <= 0) return finish(new Error("duration"));
      video.currentTime = lastFrameTime(d);
    };
    video.onseeked = () => {
      try {
        const w = video.videoWidth;
        const h = video.videoHeight;
        if (!w || !h) return finish(new Error("size"));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) return finish(new Error("canvas"));
        ctx.drawImage(video, 0, 0, w, h);
        finish(canvas.toDataURL("image/jpeg", 0.92));
      } catch (e) {
        finish(e instanceof Error ? e : new Error(String(e)));
      }
    };
    video.src = `/media/clip/${encodeURIComponent(clipID)}`;
  });
}
