// 画布: "is any card in view?" (the 看不到卡片了 overlay). Pure functions only.
import type { Rect, Size, View } from "./geometry";

/**
 * A card counts as seen when at least this many screen pixels of it are in the
 * viewport, across and down. A sliver at the edge is not something a beginner
 * notices. A card smaller than this on screen (far zoomed out) has to be wholly
 * in view.
 */
export const MIN_SEEN_PX = 24;

/** How long the view has to be still before the overlay appears. */
export const QUIET_MS = 500;

/** Whether enough of one card (canvas units) shows in the viewport. */
export function isSeen(card: Rect, view: View, size: Size): boolean {
  const x = card.x * view.k + view.x;
  const y = card.y * view.k + view.y;
  const w = card.w * view.k;
  const h = card.h * view.k;
  const across = Math.min(x + w, size.w) - Math.max(x, 0);
  const down = Math.min(y + h, size.h) - Math.max(y, 0);
  // Half a pixel of give: the sums of a zoomed view are not exact.
  return (
    across > 0 &&
    down > 0 &&
    across >= Math.min(MIN_SEEN_PX, w) - 0.5 &&
    down >= Math.min(MIN_SEEN_PX, h) - 0.5
  );
}

/**
 * The customer cannot see any of their cards: the canvas has cards (groups are
 * cards too), and neither one of them nor a place kept for a picture that is
 * being made is in the viewport. False for an empty canvas and before the
 * viewport has been measured.
 */
export function cardsLost(
  cards: ReadonlyArray<Rect>,
  pending: ReadonlyArray<Rect>,
  view: View,
  size: Size,
): boolean {
  if (!cards.length || size.w <= 0 || size.h <= 0) return false;
  const seen = (r: Rect) => isSeen(r, view, size);
  return !cards.some(seen) && !pending.some(seen);
}
