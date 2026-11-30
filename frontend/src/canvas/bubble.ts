// 画布 (0.9.6): where a bubble goes beside the thing it points at. The two
// bubbles of the canvas (the one-time tips and the 新手指引 tour) share it, and so
// the room they keep to the stage edge, to the target, and to the zoom controls.
import type { Rect, Size } from "./geometry";

/** Room kept to the stage edge, and between a bubble and its target (pixels). */
export const EDGE = 8;
export const GAP = 12;
/** Room kept above the bottom edge for the zoom controls (no target to point at). */
export const BOTTOM_GAP = 72;

export type Side = "below" | "above" | "right" | "left";

const clamp = (v: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(v, Math.max(lo, hi)));

/**
 * Where the bubble's top left goes (stage pixels): on the first side of the
 * target where it fits whole; with none, on `fallback` (the first side asked
 * for when not given). The bubble is aligned with the target's start and never
 * leaves the stage. Without a target it sits bottom centre, above the zoom
 * controls.
 */
export function bubbleSpot(
  target: Rect | null,
  stage: Size,
  bubble: Size,
  order: readonly Side[],
  fallback: Side = order[0] ?? "below",
): { x: number; y: number } {
  if (!target) {
    return {
      x: clamp((stage.w - bubble.w) / 2, EDGE, stage.w - bubble.w - EDGE),
      y: clamp(
        stage.h - bubble.h - BOTTOM_GAP,
        EDGE,
        stage.h - bubble.h - EDGE,
      ),
    };
  }
  const at = (side: Side) => {
    switch (side) {
      case "below":
        return { x: target.x, y: target.y + target.h + GAP };
      case "above":
        return { x: target.x, y: target.y - GAP - bubble.h };
      case "right":
        return { x: target.x + target.w + GAP, y: target.y };
      default:
        return { x: target.x - GAP - bubble.w, y: target.y };
    }
  };
  const fits = (side: Side, p: { x: number; y: number }) =>
    side === "below" || side === "above"
      ? p.y >= EDGE && p.y + bubble.h <= stage.h - EDGE
      : p.x >= EDGE && p.x + bubble.w <= stage.w - EDGE;
  const p = at(order.find((s) => fits(s, at(s))) ?? fallback);
  return {
    x: clamp(p.x, EDGE, stage.w - bubble.w - EDGE),
    y: clamp(p.y, EDGE, stage.h - bubble.h - EDGE),
  };
}
