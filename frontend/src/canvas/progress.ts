// 画布 (0.9.8): the progress ring of the 画布 item in the left rail. The program
// answers with the numbers of the current round of work (出图, 片段, 成片, see
// internal/core/canvas_progress.go); this file turns them into one ring and the
// lines that are said on hover. It does not touch the window, so it is tested
// without one.
import type { MessageKey } from "../i18n";

export type ProgressCount = { done: number; total: number };
export type CanvasProgress = {
  /** "idle" (no round), "running" or "done" (the round has just ended). */
  state: "idle" | "running" | "done";
  /** Names the round, so the page can tell one from the next. */
  round?: string;
  images: ProgressCount;
  clips: ProgressCount;
  films: ProgressCount & { fraction: number };
  /**
   * The same count of 出图 and 片段 for each 文字稿 card that has work in the
   * round (by its card id; the images of 生成图片 belong to none). A card says
   * its own part of the ring, not the whole round.
   */
  scripts?: Record<string, { images: ProgressCount; clips: ProgressCount }>;
};

/** How long the tick stays before the ring goes. */
export const TICK_MS = 1500;

const clamp01 = (n: number) =>
  Number.isFinite(n) ? Math.min(Math.max(n, 0), 1) : 0;

/**
 * How far the round is, from 0 to 1: each class that has work gets its own
 * fraction, and the classes are averaged with equal weight (not by count, so
 * forty images do not drown one film). A class with nothing in the round is left
 * out. Nothing at all is 0.
 */
export function ringFraction(p: CanvasProgress): number {
  const parts: number[] = [];
  if (p.images.total > 0) parts.push(clamp01(p.images.done / p.images.total));
  if (p.clips.total > 0) parts.push(clamp01(p.clips.done / p.clips.total));
  if (p.films.total > 0) parts.push(clamp01(p.films.fraction));
  if (parts.length === 0) return 0;
  return parts.reduce((a, b) => a + b, 0) / parts.length;
}

/** The ring's percent, a whole number. */
export const ringPercent = (p: CanvasProgress) =>
  Math.round(ringFraction(p) * 100);

/** One line of the hover text, as a message key and its values. */
export type ProgressLine = {
  key: MessageKey;
  vars: Record<string, string | number>;
};

/**
 * The lines said on hover and to a screen reader, one per class that has work:
 * 出图 12/40, 片段 3/20, 成片 合成中 45%. A film that is whole says so.
 */
export function progressLines(p: CanvasProgress): ProgressLine[] {
  const lines: ProgressLine[] = [];
  if (p.images.total > 0)
    lines.push({
      key: "shell.canvasProgress.images",
      vars: { done: p.images.done, total: p.images.total },
    });
  if (p.clips.total > 0)
    lines.push({
      key: "shell.canvasProgress.clips",
      vars: { done: p.clips.done, total: p.clips.total },
    });
  if (p.films.total > 0)
    lines.push(
      p.films.done >= p.films.total
        ? { key: "shell.canvasProgress.filmDone", vars: {} }
        : {
            key: "shell.canvasProgress.film",
            vars: { percent: Math.round(clamp01(p.films.fraction) * 100) },
          },
    );
  return lines;
}

/** What the rail shows: nothing, the ring, or the tick. */
export type RailMode = "hidden" | "running" | "done";

/**
 * The mode for the program's answer. A finished round shows its tick until the
 * page has shown it for TICK_MS (dismissed is that round's name); a round that
 * was already ticked is not shown again when the program still reports it.
 */
export function railMode(
  p: CanvasProgress | undefined,
  dismissed: string,
): RailMode {
  if (!p) return "hidden";
  if (p.state === "running") return "running";
  if (p.state === "done" && (p.round ?? "") !== dismissed) return "done";
  return "hidden";
}
