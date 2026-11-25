// Canvas geometry (0.9.0). Pure functions only: the page keeps no maths of its
// own, so this file can be tested without a browser.
//
// A point on the canvas ("world") becomes a point on screen as
//   screen = world * k + (x, y)
// where {x, y, k} is the viewport saved with the canvas.

export type View = { x: number; y: number; k: number };
export type Rect = { x: number; y: number; w: number; h: number };
export type Size = { w: number; h: number };
export type Placed = Rect & { id: string };

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 4;
export const ZOOM_STEP = 1.25;
/** Smallest and largest long side of a card, in canvas units. */
export const MIN_CARD = 48;
export const MAX_CARD = 8000;
/** The space kept free around a card when new cards are placed. */
const GAP = 24;

export function clampZoom(k: number) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));
}

/** A new zoom level with the world point under (cx, cy) kept in place. */
export function zoomAround(
  view: View,
  k: number,
  cx: number,
  cy: number,
): View {
  const next = clampZoom(k);
  const ratio = next / view.k;
  return {
    x: cx - (cx - view.x) * ratio,
    y: cy - (cy - view.y) * ratio,
    k: next,
  };
}

/** Wheel movement (deltaY, in pixels) as a zoom factor. */
export function wheelFactor(deltaY: number, deltaMode = 0, ctrl = false) {
  const px =
    deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  // A pinch on a trackpad arrives as a ctrl+wheel with small deltas.
  const speed = ctrl ? 0.01 : 0.0015;
  return Math.exp(-Math.max(-300, Math.min(300, px)) * speed);
}

/** The part of the canvas a viewport of the given size shows. */
export function visibleRect(view: View, size: Size, margin = 0): Rect {
  const m = margin / view.k;
  return {
    x: -view.x / view.k - m,
    y: -view.y / view.k - m,
    w: size.w / view.k + 2 * m,
    h: size.h / view.k + 2 * m,
  };
}

export function intersects(a: Rect, b: Rect) {
  return (
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
  );
}

export function boundsOf(rects: Rect[]): Rect | null {
  if (!rects.length) return null;
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const r of rects) {
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w);
    y1 = Math.max(y1, r.y + r.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The viewport that shows all rects with some room around; 100% at most. */
export function fitView(rects: Rect[], size: Size, padding = 72): View {
  const b = boundsOf(rects);
  if (!b || size.w <= 0 || size.h <= 0)
    return { x: size.w / 2, y: size.h / 2, k: 1 };
  const k = clampZoom(
    Math.min(
      1,
      Math.max(1, size.w - 2 * padding) / Math.max(1, b.w),
      Math.max(1, size.h - 2 * padding) / Math.max(1, b.h),
    ),
  );
  return {
    x: size.w / 2 - (b.x + b.w / 2) * k,
    y: size.h / 2 - (b.y + b.h / 2) * k,
    k,
  };
}

/** The world point at the centre of the viewport. */
export function centerOf(view: View, size: Size) {
  return {
    x: (size.w / 2 - view.x) / view.k,
    y: (size.h / 2 - view.y) / view.k,
  };
}

export type Tier = "thumb" | "preview" | "full";
/** Long sides (device pixels) up to which the thumbnail / preview is enough. */
export const THUMB_PX = 320;
export const PREVIEW_PX = 1024;
/**
 * Which size of an image a card needs: px is the card's long side on screen in
 * device pixels (canvas size × zoom × devicePixelRatio). The size a card already
 * shows is kept until the need drops clearly below its limit, so a card at the
 * edge does not flip back and forth.
 */
export function pickTier(px: number, shown?: Tier): Tier {
  const keep = 0.75;
  if (px > PREVIEW_PX) return "full";
  if (shown === "full" && px > PREVIEW_PX * keep) return "full";
  if (px > THUMB_PX) return "preview";
  if (shown && shown !== "thumb" && px > THUMB_PX * keep) return "preview";
  return "thumb";
}

/** The long side of a new card: about 300 screen pixels at the current zoom. */
export function newCardLongSide(k: number) {
  return Math.round(Math.min(640, Math.max(160, 300 / k)));
}

/** A card size with the image's own proportions (square when unknown). */
export function cardSize(
  width: number,
  height: number,
  longSide: number,
): Size {
  const ratio = width > 0 && height > 0 ? width / height : 1;
  const w = ratio >= 1 ? longSide : longSide * ratio;
  const h = ratio >= 1 ? longSide / ratio : longSide;
  return {
    w: Math.max(MIN_CARD / 4, Math.round(w)),
    h: Math.max(MIN_CARD / 4, Math.round(h)),
  };
}

function free(r: Rect, others: Rect[]) {
  const padded = {
    x: r.x - GAP,
    y: r.y - GAP,
    w: r.w + 2 * GAP,
    h: r.h + 2 * GAP,
  };
  return !others.some((o) => intersects(padded, o));
}

/**
 * Where to put new cards of the given sizes: laid out in rows around `center`,
 * and each one moved to the nearest free spot where it overlaps no card that
 * is there already or was placed before it. `maxRow` is the width of a row.
 */
export function placeCards(
  sizes: Size[],
  center: { x: number; y: number },
  existing: Rect[],
  maxRow: number,
): { x: number; y: number }[] {
  // Rows first, as one block centred on `center`.
  const rows: { index: number; w: number; h: number }[][] = [];
  let row: { index: number; w: number; h: number }[] = [];
  let rowW = 0;
  sizes.forEach((s, index) => {
    if (row.length && rowW + GAP + s.w > maxRow) {
      rows.push(row);
      row = [];
      rowW = 0;
    }
    rowW += (row.length ? GAP : 0) + s.w;
    row.push({ index, ...s });
  });
  if (row.length) rows.push(row);
  const rowWidths = rows.map(
    (r) => r.reduce((n, c) => n + c.w, 0) + GAP * (r.length - 1),
  );
  const rowHeights = rows.map((r) => Math.max(...r.map((c) => c.h)));
  const totalH =
    rowHeights.reduce((n, h) => n + h, 0) + GAP * (rows.length - 1);
  const wanted: { x: number; y: number }[] = [];
  let top = center.y - totalH / 2;
  rows.forEach((r, i) => {
    let left = center.x - rowWidths[i] / 2;
    for (const c of r) {
      wanted[c.index] = { x: left, y: top + (rowHeights[i] - c.h) / 2 };
      left += c.w + GAP;
    }
    top += rowHeights[i] + GAP;
  });
  // Then each one to a free spot.
  const taken: Rect[] = [...existing];
  return sizes.map((s, i) => {
    const want = wanted[i];
    const at = nearestFree({ ...want, ...s }, taken);
    taken.push({ x: at.x, y: at.y, w: s.w, h: s.h });
    return { x: Math.round(at.x), y: Math.round(at.y) };
  });
}

function nearestFree(r: Rect, others: Rect[]): { x: number; y: number } {
  if (free(r, others)) return { x: r.x, y: r.y };
  const step = Math.max(24, Math.round(Math.min(r.w, r.h) / 4));
  // Rings of candidate positions around the wished one, nearest first.
  for (let ring = 1; ring <= 60; ring++) {
    const found: { x: number; y: number; d: number }[] = [];
    for (let dx = -ring; dx <= ring; dx++) {
      for (let dy = -ring; dy <= ring; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
        const c = { x: r.x + dx * step, y: r.y + dy * step };
        if (free({ ...c, w: r.w, h: r.h }, others))
          found.push({ ...c, d: dx * dx + dy * dy });
      }
    }
    if (found.length) {
      found.sort((a, b) => a.d - b.d);
      return found[0];
    }
  }
  // A crowded canvas: below everything.
  const b = boundsOf(others);
  return { x: r.x, y: b ? b.y + b.h + GAP : r.y };
}

export type Corner = "nw" | "ne" | "sw" | "se";

/**
 * A card resized by dragging one corner to `point` (canvas units), keeping its
 * proportions; the opposite corner stays where it is.
 */
export function resizeFromCorner(
  card: Rect,
  corner: Corner,
  point: { x: number; y: number },
): Rect {
  const ax = corner === "nw" || corner === "sw" ? card.x + card.w : card.x;
  const ay = corner === "nw" || corner === "ne" ? card.y + card.h : card.y;
  const sx = Math.abs(point.x - ax) / card.w;
  const sy = Math.abs(point.y - ay) / card.h;
  const long = Math.max(card.w, card.h);
  const scale = Math.min(
    MAX_CARD / long,
    Math.max(MIN_CARD / long, Math.max(sx, sy)),
  );
  const w = card.w * scale;
  const h = card.h * scale;
  return {
    x: corner === "nw" || corner === "sw" ? ax - w : ax,
    y: corner === "nw" || corner === "ne" ? ay - h : ay,
    w,
    h,
  };
}

/** A rectangle from two corner points, in any direction. */
export function rectFrom(
  a: { x: number; y: number },
  b: { x: number; y: number },
): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  };
}
