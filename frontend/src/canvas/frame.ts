// The last frame of a clip (0.9.2), cut out in the page: a video element that is
// not on the screen is put one frame before its end, drawn on a canvas element
// and kept as a JPEG. The clip comes from the page's own address (/media/clip/...),
// so the canvas element is not tainted and can be read. No ffmpeg is needed.

/**
 * Just before the end, whatever the frame rate: a thousandth of a second short of
 * it lands on the last frame (the player rounds a time to the frame it falls in;
 * the end itself has no frame). A clip too short to have that is taken at its start.
 */
export function lastFrameTime(duration: number) {
  return duration > 0.01 ? duration - 0.001 : 0;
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
    const draw = () => {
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
    video.onseeked = () => {
      // The frame may not be decoded yet when the seek is over: wait for it.
      if (video.readyState < 2)
        video.addEventListener("canplay", draw, { once: true });
      else draw();
    };
    video.src = `/media/clip/${encodeURIComponent(clipID)}`;
  });
}
