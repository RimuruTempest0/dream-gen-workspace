// Canvas geometry (0.9.0). Pure functions only: the page keeps no maths of its
// own, so this file can be tested without a browser.
//
// A point on the canvas ("world") becomes a point on screen as
//   screen = world * k + (x, y)
// where {x, y, k} is the viewport saved with the canvas.

/** A press that moved this far (screen pixels) is a drag. */
export const DRAG_SLOP = 3;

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
export const GAP = 24;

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
  // Already there (the wheel at a limit): the same view, not one a rounding off.
  if (next === view.k) return view;
  const ratio = next / view.k;
  return {
    x: cx - (cx - view.x) * ratio,
    y: cy - (cy - view.y) * ratio,
    k: next,
  };
}

/** How long a zoom by the wheel, a button, a key or the percentage glides. */
export const ZOOM_MS = 150;

/** Ease-out (cubic): quick to start, settling softly. t from 0 to 1. */
export function easeOut(t: number) {
  const u = 1 - Math.min(1, Math.max(0, t));
  return 1 - u * u * u;
}

/** The glide time: none when the system asks for reduced motion. */
export const zoomDuration = (reducedMotion: boolean) =>
  reducedMotion ? 0 : ZOOM_MS;

/**
 * The view `elapsed` ms into a glide from one view to another. Zoom is eased as
 * a ratio (a step in at 200% and one out of 50% feel alike) and the position
 * follows the zoom, so the screen point that does not move between the two
 * views (the cursor or the middle of the viewport, when the target came from
 * zoomAround) does not move during the glide either. With the same zoom at both
 * ends it is a plain eased pan. A duration of 0 is already there.
 */
export function animateView(
  from: View,
  to: View,
  elapsed: number,
  duration = ZOOM_MS,
): View {
  if (duration <= 0 || elapsed >= duration) return to;
  if (elapsed <= 0) return from;
  const e = easeOut(elapsed / duration);
  const k = from.k * Math.pow(to.k / from.k, e);
  // How far along the way the zoom is; with no zoom change, the eased time.
  const p = to.k === from.k ? e : (k - from.k) / (to.k - from.k);
  return {
    x: from.x + (to.x - from.x) * p,
    y: from.y + (to.y - from.y) * p,
    k,
  };
}

/**
 * Where a glide is heading after one more zoom step: the zoom of `target`
 * times `factor` (within the limits), with the canvas point that is under
 * (cx, cy) in `view` (what the customer sees now) staying there. Pass the
 * view itself as `target` when nothing glides.
 */
export function pushZoom(
  view: View,
  target: View,
  factor: number,
  cx: number,
  cy: number,
): View {
  const k = clampZoom(target.k * factor);
  // Already at that zoom (the wheel at a limit): the same target.
  if (k === target.k) return target;
  return {
    x: cx - ((cx - view.x) / view.k) * k,
    y: cy - ((cy - view.y) / view.k) * k,
    k,
  };
}

/**
 * A pixel wheel step below this comes from a trackpad (a pinch with Ctrl, a
 * two-finger slide without), not from a mouse wheel notch (about 100 pixels).
 */
export const TRACKPAD_MAX_DELTA = 40;

/**
 * A trackpad pinch (Ctrl with small pixel steps): it follows the fingers at
 * once. A mouse notch with Ctrl, in pixels or lines, is a wheel step and glides.
 */
export const isPinch = (deltaY: number, deltaMode: number, ctrl: boolean) =>
  ctrl && deltaMode === 0 && Math.abs(deltaY) < TRACKPAD_MAX_DELTA;

/** A wheel delta in pixels (line and page steps are converted). */
const wheelPixels = (delta: number, deltaMode: number) =>
  deltaMode === 1 ? delta * 16 : deltaMode === 2 ? delta * 400 : delta;

/**
 * Wheel movement (deltaY, in pixels or lines) as a zoom factor. A pinch on a
 * trackpad arrives as ctrl + wheel with small pixel deltas and zooms faster per
 * pixel. A mouse wheel held with Ctrl sends whole notches (about 100 pixels, or
 * lines) and zooms like the plain wheel: one notch is one step either way.
 */
export function wheelFactor(deltaY: number, deltaMode = 0, ctrl = false) {
  const px = wheelPixels(deltaY, deltaMode);
  const speed = isPinch(px, deltaMode, ctrl) ? 0.01 : 0.0015;
  return Math.exp(-Math.max(-300, Math.min(300, px)) * speed);
}

export type WheelIntent =
  | { kind: "zoom"; factor: number }
  | { kind: "pan"; dx: number; dy: number };

/**
 * What a wheel event means (0.9.6). Stateless, so there is no mode to switch:
 * - Ctrl held (a trackpad pinch, or a mouse notch with Ctrl): zoom.
 * - Any sideways part, or a small pixel step (a trackpad two-finger slide):
 *   pan, in both directions, by the wheel delta in pixels.
 * - Otherwise (a mouse notch: line or page mode, or a big pixel step): zoom
 *   around the cursor.
 */
export function wheelIntent(e: {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrl: boolean;
}): WheelIntent {
  const zoom = (): WheelIntent => ({
    kind: "zoom",
    factor: wheelFactor(e.deltaY, e.deltaMode, e.ctrl),
  });
  if (e.ctrl) return zoom();
  if (
    e.deltaX !== 0 ||
    (e.deltaMode === 0 && Math.abs(e.deltaY) < TRACKPAD_MAX_DELTA)
  )
    return {
      kind: "pan",
      dx: wheelPixels(e.deltaX, e.deltaMode),
      dy: wheelPixels(e.deltaY, e.deltaMode),
    };
  return zoom();
}

export function sameView(a: View, b: View) {
  return a.x === b.x && a.y === b.y && a.k === b.k;
}

/** The CSS transform that puts the canvas layer where the view says. */
export const viewTransform = (v: View) =>
  `translate(${v.x}px, ${v.y}px) scale(${v.k})`;

/** Spacing of the background dots in canvas units: coarser when zoomed out. */
export function gridStep(k: number) {
  let step = 32;
  while (step * k < 14) step *= 4;
  return step;
}

/** The dots behind the canvas for a view: their size and where they start. */
export function gridStyle(v: View) {
  const step = gridStep(v.k) * v.k;
  return {
    backgroundSize: `${step}px ${step}px`,
    backgroundPosition: `${v.x - step / 2}px ${v.y - step / 2}px`,
  };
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

export function boundsOf(rects: readonly Rect[]): Rect | null {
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

/**
 * The viewport that brings the rects to the middle of the window: the zoom
 * stays as it is, unless the rects would not fit then (the zoom a fit gives).
 * No rects: the view stays.
 */
export function focusView(
  view: View,
  rects: Rect[],
  size: Size,
  padding = 72,
): View {
  const b = boundsOf(rects);
  if (!b) return view;
  const k = Math.min(view.k, fitView(rects, size, padding).k);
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

/**
 * Rectangles in a grid of cells, so "does anything touch this?" looks at a few
 * cells instead of every card. A rectangle that would fill many cells (a very
 * large card) is kept in a short list that is always checked.
 */
const CELL = 512;
const MAX_CELLS = 64;
const CELL_OFFSET = 100_000;
class RectIndex {
  private cells = new Map<number, Rect[]>();
  private big: Rect[] = [];
  constructor(rects: Rect[]) {
    for (const r of rects) this.add(r);
  }
  private span(r: Rect) {
    return {
      x0: Math.floor(r.x / CELL),
      x1: Math.floor((r.x + r.w) / CELL),
      y0: Math.floor(r.y / CELL),
      y1: Math.floor((r.y + r.h) / CELL),
    };
  }
  private key(cx: number, cy: number) {
    return (cx + CELL_OFFSET) * 400_003 + (cy + CELL_OFFSET);
  }
  add(r: Rect) {
    const s = this.span(r);
    if ((s.x1 - s.x0 + 1) * (s.y1 - s.y0 + 1) > MAX_CELLS) {
      this.big.push(r);
      return;
    }
    for (let cx = s.x0; cx <= s.x1; cx++)
      for (let cy = s.y0; cy <= s.y1; cy++) {
        const k = this.key(cx, cy);
        const list = this.cells.get(k);
        if (list) list.push(r);
        else this.cells.set(k, [r]);
      }
  }
  touches(r: Rect) {
    for (const o of this.big) if (intersects(r, o)) return true;
    const s = this.span(r);
    // A query this large would visit too many cells: call it taken.
    if ((s.x1 - s.x0 + 1) * (s.y1 - s.y0 + 1) > MAX_CELLS * 4) return true;
    for (let cx = s.x0; cx <= s.x1; cx++)
      for (let cy = s.y0; cy <= s.y1; cy++) {
        const list = this.cells.get(this.key(cx, cy));
        if (list) for (const o of list) if (intersects(r, o)) return true;
      }
    return false;
  }
}

function free(r: Rect, others: RectIndex) {
  return !others.touches({
    x: r.x - GAP,
    y: r.y - GAP,
    w: r.w + 2 * GAP,
    h: r.h + 2 * GAP,
  });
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
  const taken = new RectIndex(existing);
  let bounds = boundsOf(existing);
  return sizes.map((s, i) => {
    const want = wanted[i];
    const at = nearestFree({ ...want, ...s }, taken, bounds);
    const placed = { x: at.x, y: at.y, w: s.w, h: s.h };
    taken.add(placed);
    bounds = boundsOf(bounds ? [bounds, placed] : [placed]);
    return { x: Math.round(at.x), y: Math.round(at.y) };
  });
}

/**
 * Where a block of cards wished at `want` goes (0.9.14): there when it is
 * free, else straight down past whatever is in the way, a gap below it. It
 * keeps its x, so a split's shots stay to the right of their script; the
 * same cards always give the same place.
 */
export function slideDown(want: Rect, taken: Rect[]): { x: number; y: number } {
  let y = want.y;
  for (;;) {
    const r = {
      x: want.x - GAP,
      y: y - GAP,
      w: want.w + 2 * GAP,
      h: want.h + 2 * GAP,
    };
    const hit = taken.filter((o) => intersects(r, o));
    if (!hit.length) return { x: want.x, y };
    // Always further down: with fractions, bottom + GAP - GAP can come out a
    // hair above the bottom and meet the same card for ever.
    y = Math.max(y + 0.001, Math.max(...hit.map((o) => o.y + o.h)) + GAP);
  }
}

/** Rings of candidate places searched around the wished one before giving up. */
const MAX_RINGS = 40;

function nearestFree(
  r: Rect,
  others: RectIndex,
  bounds: Rect | null,
): { x: number; y: number } {
  if (free(r, others)) return { x: r.x, y: r.y };
  const step = Math.max(24, Math.round(Math.min(r.w, r.h) / 4));
  // Rings of candidate positions around the wished one, nearest first.
  for (let ring = 1; ring <= MAX_RINGS; ring++) {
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
  return { x: r.x, y: bounds ? bounds.y + bounds.h + GAP : r.y };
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
  whole = false,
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
  return scaledRect(card, corner, scale, whole);
}

/**
 * The card scaled about the corner that stays put. With whole = true the sizes
 * are whole numbers and the proportions are kept as exactly as whole numbers
 * allow: the long side is rounded, the short side follows from it (not rounded
 * on its own), and the fixed corner does not move.
 */
function scaledRect(
  card: Rect,
  corner: Corner,
  scale: number,
  whole: boolean,
): Rect {
  const ax = corner === "nw" || corner === "sw" ? card.x + card.w : card.x;
  const ay = corner === "nw" || corner === "ne" ? card.y + card.h : card.y;
  let w = card.w * scale;
  let h = card.h * scale;
  if (whole) {
    if (card.w >= card.h) {
      w = Math.max(1, Math.round(w));
      h = Math.max(1, Math.round((w * card.h) / card.w));
    } else {
      h = Math.max(1, Math.round(h));
      w = Math.max(1, Math.round((h * card.w) / card.h));
    }
  }
  return {
    x: corner === "nw" || corner === "sw" ? ax - w : ax,
    y: corner === "nw" || corner === "ne" ? ay - h : ay,
    w,
    h,
  };
}

/**
 * The card made bigger or smaller by a factor about its centre (a keyboard
 * resize): whole numbers, proportions kept, between the smallest and largest
 * card. Returns the card itself when nothing changes.
 */
export function scaleCard<T extends Rect>(card: T, factor: number): T {
  const long = Math.max(card.w, card.h);
  const scale = Math.min(MAX_CARD / long, Math.max(MIN_CARD / long, factor));
  const r = scaledRect(card, "nw", scale, true);
  if (r.w === card.w && r.h === card.h) return card;
  return {
    ...card,
    x: Math.round(card.x + (card.w - r.w) / 2),
    y: Math.round(card.y + (card.h - r.h) / 2),
    w: r.w,
    h: r.h,
  };
}

export type Direction = "left" | "right" | "up" | "down";
/**
 * The card nearest to `from` in a direction (for moving the focus with the
 * arrow keys): it lies that way from the centre of `from`, the smallest
 * distance wins, and a sideways offset counts double. null when there is none.
 */
export function neighbourInDirection<T extends Rect & { id: string }>(
  cards: T[],
  from: T,
  dir: Direction,
): T | null {
  const cx = from.x + from.w / 2;
  const cy = from.y + from.h / 2;
  const horizontal = dir === "left" || dir === "right";
  let best: T | null = null;
  let bestScore = Infinity;
  for (const c of cards) {
    if (c.id === from.id) continue;
    const dx = c.x + c.w / 2 - cx;
    const dy = c.y + c.h / 2 - cy;
    const along =
      dir === "left" ? -dx : dir === "right" ? dx : dir === "up" ? -dy : dy;
    if (along <= 0) continue;
    const score = along + 2 * Math.abs(horizontal ? dy : dx);
    if (score < bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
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
