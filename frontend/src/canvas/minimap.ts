// Pure coordinate mapping and visibility helpers for the canvas minimap.
import type { Rect, Size, View } from "./geometry";

export const MINIMAP_WIDTH = 184;
export const MINIMAP_HEIGHT = 120;
export const MINIMAP_PADDING = 8;
export const MINIMAP_STORAGE_KEY = "canvas-minimap-collapsed";

export type MinimapTransform = {
  bounds: Rect;
  scale: number;
  offsetX: number;
  offsetY: number;
};

/** Converts the current canvas view and stage size to a world-space rectangle. */
export function viewportWorldRect(view: View, stageSize: Size): Rect {
  const k = view.k > 0 ? view.k : 1;
  const w = Math.max(0, stageSize.w) / k;
  const h = Math.max(0, stageSize.h) / k;
  return {
    x: -view.x / k,
    y: -view.y / k,
    w,
    h,
  };
}

/**
 * Computes the joint bounding box of all canvas cards and the current viewport.
 * Falls back to the viewport (or a 1x1 box if stage size is zero) when empty.
 */
export function computeMinimapBounds(
  cards: ReadonlyArray<Rect>,
  view: View,
  stageSize: Size,
): Rect {
  const vp = viewportWorldRect(view, stageSize);
  const hasStage = vp.w > 0 && vp.h > 0;

  let minX = hasStage ? vp.x : Infinity;
  let minY = hasStage ? vp.y : Infinity;
  let maxX = hasStage ? vp.x + vp.w : -Infinity;
  let maxY = hasStage ? vp.y + vp.h : -Infinity;

  for (const card of cards) {
    if (card.x < minX) minX = card.x;
    if (card.y < minY) minY = card.y;
    if (card.x + card.w > maxX) maxX = card.x + card.w;
    if (card.y + card.h > maxY) maxY = card.y + card.h;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return { x: 0, y: 0, w: 1, h: 1 };
  }

  return {
    x: minX,
    y: minY,
    w: Math.max(1, maxX - minX),
    h: Math.max(1, maxY - minY),
  };
}

/**
 * Builds the proportional world-to-minimap transform centered inside `mapSize`
 * with `padding` pixels on each edge.
 */
export function createMinimapTransform(
  bounds: Rect,
  mapSize: Size,
  padding = MINIMAP_PADDING,
): MinimapTransform {
  const innerW = Math.max(1, mapSize.w - padding * 2);
  const innerH = Math.max(1, mapSize.h - padding * 2);
  const bw = Math.max(1, bounds.w);
  const bh = Math.max(1, bounds.h);
  const scale = Math.min(innerW / bw, innerH / bh);
  const offsetX = padding + (innerW - bw * scale) / 2;
  const offsetY = padding + (innerH - bh * scale) / 2;
  return { bounds, scale, offsetX, offsetY };
}

/** Maps a world-space rectangle into minimap pixel coordinates. */
export function worldToMinimapRect(rect: Rect, t: MinimapTransform): Rect {
  return {
    x: t.offsetX + (rect.x - t.bounds.x) * t.scale,
    y: t.offsetY + (rect.y - t.bounds.y) * t.scale,
    w: rect.w * t.scale,
    h: rect.h * t.scale,
  };
}

/** Maps a minimap pixel coordinate back into world-space coordinates. */
export function minimapToWorldPoint(
  mx: number,
  my: number,
  t: MinimapTransform,
): { x: number; y: number } {
  const scale = t.scale > 0 ? t.scale : 1;
  return {
    x: t.bounds.x + (mx - t.offsetX) / scale,
    y: t.bounds.y + (my - t.offsetY) / scale,
  };
}

/**
 * Computes a target canvas viewport centered on the world point corresponding
 * to `(mx, my)` inside the minimap, preserving `currentView.k`.
 */
export function viewFromMinimapPoint(
  mx: number,
  my: number,
  t: MinimapTransform,
  currentView: View,
  stageSize: Size,
): View {
  const world = minimapToWorldPoint(mx, my, t);
  const k = currentView.k > 0 ? currentView.k : 1;
  return {
    x: stageSize.w / 2 - world.x * k,
    y: stageSize.h / 2 - world.y * k,
    k,
  };
}

/** Returns true when the minimap body should be rendered. */
export function isMinimapVisible(
  cardCount: number,
  collapsed: boolean,
): boolean {
  return cardCount > 0 && !collapsed;
}

/** Orders cards so group frames render underneath content cards. */
export function minimapCardOrder<T extends { kind: string }>(
  cards: ReadonlyArray<T>,
): T[] {
  const groups: T[] = [];
  const rest: T[] = [];
  for (const card of cards) {
    if (card.kind === "group") {
      groups.push(card);
    } else {
      rest.push(card);
    }
  }
  return [...groups, ...rest];
}
