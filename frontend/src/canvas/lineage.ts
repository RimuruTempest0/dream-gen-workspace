// What the lineage of the scripts (文字稿 → 镜头 → 成片) draws. Pure: nothing
// here is saved, and none of it is a link.
//
// At most two arrows per script say which came from which: 文字稿 to the shots
// and the shots to the 成片 card. Every script with shots or a 成片 card has
// them all the time, quietly. The family of a selected card is lit: its arrows
// are drawn stronger, and dotted rings say which cards belong together: one
// round the 文字稿, one round the block of its shots, one round the 成片 card.
// While some other card sits among the shots, a ring round the block would take
// it in, so each shot gets its own.
import type { CanvasCard } from "../api";
import type { Rect } from "./geometry";
import { boundsOfCards } from "./script";

export type Family = {
  script: string;
  shots: string[];
  film?: string;
  /** One of its cards is selected. */
  lit: boolean;
};

/**
 * The family of every 文字稿 on the canvas. A script with no shots and no 成片
 * card has nothing to show and is left out.
 */
export function lineageFamilies(
  cards: Iterable<CanvasCard>,
  selected: ReadonlySet<string>,
): Family[] {
  const all = [...cards];
  const families = new Map<string, Family>();
  for (const c of all)
    if (c.kind === "script")
      families.set(c.id, { script: c.id, shots: [], lit: selected.has(c.id) });
  for (const c of all) {
    if (c.kind !== "shot" && c.kind !== "film") continue;
    const f = families.get(c.scriptID);
    if (!f) continue;
    if (c.kind === "shot") f.shots.push(c.id);
    else f.film = c.id;
    if (selected.has(c.id)) f.lit = true;
  }
  return [...families.values()].filter((f) => f.shots.length || f.film);
}

/** Where a line arrives: the tip of its arrowhead and the way it points (degrees). */
export type LineageHead = { x: number; y: number; angle: number };

const clamp = (v: number, min: number, max: number) =>
  Math.min(Math.max(v, min), max);

/** A control point stays at least this far out from its card (canvas units). */
const BEND = 24;

/**
 * The curve from rectangle a to rectangle b. It leaves and arrives at the middle
 * of the sides that face each other: left to right first (the way a canvas is
 * read), else up and down. Null when they overlap: no sides face each other.
 * The end at `slides` (a block of shots, which can be very long) is not the
 * middle of its side but the point on it level with the other card's centre.
 */
export function lineagePath(
  a: Rect,
  b: Rect,
  slides?: "a" | "b",
): { d: string; head: LineageHead; length: number } | null {
  let acx = a.x + a.w / 2;
  let acy = a.y + a.h / 2;
  let bcx = b.x + b.w / 2;
  let bcy = b.y + b.h / 2;
  if (slides === "a") {
    acx = clamp(bcx, a.x, a.x + a.w);
    acy = clamp(bcy, a.y, a.y + a.h);
  } else if (slides === "b") {
    bcx = clamp(acx, b.x, b.x + b.w);
    bcy = clamp(acy, b.y, b.y + b.h);
  }
  const right = b.x >= a.x + a.w;
  if (right || b.x + b.w <= a.x) {
    const s = right ? 1 : -1;
    const x1 = right ? a.x + a.w : a.x;
    const x2 = right ? b.x : b.x + b.w;
    const c = Math.max(BEND, Math.abs(x2 - x1) / 2) * s;
    return {
      d: `M ${x1} ${acy} C ${x1 + c} ${acy} ${x2 - c} ${bcy} ${x2} ${bcy}`,
      head: { x: x2, y: bcy, angle: right ? 0 : 180 },
      length: Math.hypot(x2 - x1, bcy - acy),
    };
  }
  const below = b.y >= a.y + a.h;
  if (below || b.y + b.h <= a.y) {
    const s = below ? 1 : -1;
    const y1 = below ? a.y + a.h : a.y;
    const y2 = below ? b.y : b.y + b.h;
    const c = Math.max(BEND, Math.abs(y2 - y1) / 2) * s;
    return {
      d: `M ${acx} ${y1} C ${acx} ${y1 + c} ${bcx} ${y2 - c} ${bcx} ${y2}`,
      head: { x: bcx, y: y2, angle: below ? 90 : -90 },
      length: Math.hypot(bcx - acx, y2 - y1),
    };
  }
  return null;
}

/** The arrowhead is 8 units long, scaled by 1 / zoom up to this much. */
const HEAD = 8;
export const HEAD_SCALE_MAX = 2.4;

/**
 * How far outside a card its ring runs, in canvas units: 5 screen pixels down
 * to a zoom of about 71%, then 7 units (so fewer pixels), to stay off the
 * neighbour.
 */
export const ringOut = (zoom: number) => Math.min(5 / zoom, 7);
/**
 * The ring round a block of shots runs further out, clear of the outline of a
 * selected shot at its edge (4 screen pixels): 8 pixels, at most 20 units.
 */
export const blockOut = (zoom: number) => Math.min(8 / zoom, 20);

const grow = (r: Rect, by: number): Rect => ({
  x: r.x - by,
  y: r.y - by,
  w: r.w + 2 * by,
  h: r.h + 2 * by,
});

const contains = (r: Rect, x: number, y: number) =>
  x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
/** How far apart two rectangles are; 0 when they touch. */
const apart = (a: Rect, b: Rect) =>
  Math.hypot(
    Math.max(0, b.x - a.x - a.w, a.x - b.x - b.w),
    Math.max(0, b.y - a.y - a.h, a.y - b.y - b.h),
  );

export type LineageRing = { id: string; rect: Rect };
export type LineageArrow = {
  /** A card id, or "<script id>:shots" for the block of its shots. */
  from: string;
  to: string;
  d: string;
  /** Null when the line is shorter than the arrowhead. */
  head: LineageHead | null;
  /** Its family has a selected card. */
  lit: boolean;
};

/**
 * The rings and arrows of some families, with their cards where `at` says.
 * `cards` is everything on the canvas: a card outside the family (a group frame
 * aside) with its centre inside the block of shots is among them.
 *
 * Rings: of the lit families only, round the 文字稿, the shots and the 成片 card,
 * but not round a selected card (its selection outline marks it). The shots
 * share one ring round their block; with a card among them, one each instead.
 * Arrows: of every family, script → shots → 成片 (script → 成片 while there are
 * no shots), between the block, or with a card among them the shot nearest the
 * other end. They end where the rings run, drawn or not, so selecting a card
 * moves nothing. A pair that overlaps gets no arrow. Nor does one whose tip
 * would be under a card outside the family: it would read as pointing at that
 * card. The arrows of the lit families come last, to be drawn above the others.
 */
export function lineageDrawing(
  families: Family[],
  cards: Iterable<CanvasCard>,
  at: (id: string) => Rect,
  selected: ReadonlySet<string>,
  zoom: number,
): { rings: LineageRing[]; arrows: LineageArrow[] } {
  const out = ringOut(zoom);
  const things = [...cards].filter((c) => c.kind !== "group");
  const rings: LineageRing[] = [];
  const arrows: LineageArrow[] = [];
  type End = { id: string; rect: Rect; block?: boolean };
  const card = (id: string): End => ({ id, rect: grow(at(id), out) });
  const arrow = (from: End, to: End, others: CanvasCard[], lit: boolean) => {
    const p = lineagePath(
      from.rect,
      to.rect,
      from.block ? "a" : to.block ? "b" : undefined,
    );
    if (!p || others.some((c) => contains(at(c.id), p.head.x, p.head.y)))
      return;
    const size = HEAD * Math.min(1 / zoom, HEAD_SCALE_MAX);
    arrows.push({
      from: from.id,
      to: to.id,
      d: p.d,
      head: p.length >= size ? p.head : null,
      lit,
    });
  };
  for (const { script, shots, film, lit } of families) {
    const ring = (id: string) => {
      if (lit && !selected.has(id)) rings.push({ id, rect: grow(at(id), out) });
    };
    ring(script);
    const own = new Set([script, film, ...shots]);
    const others = things.filter((c) => !own.has(c.id));
    const block = boundsOfCards(shots.map(at));
    if (!block) {
      if (film) {
        ring(film);
        arrow(card(script), card(film), others, lit);
      }
      continue;
    }
    const mixed = others.some((c) => {
      const r = at(c.id);
      return contains(block, r.x + r.w / 2, r.y + r.h / 2);
    });
    const whole = {
      id: `${script}:shots`,
      rect: grow(block, blockOut(zoom)),
      block: true,
    };
    if (mixed) shots.forEach(ring);
    else if (lit) rings.push(whole);
    if (film) ring(film);
    const nearest = (to: string): End => {
      if (!mixed) return whole;
      const r = at(to);
      return card(
        shots.reduce((a, b) => (apart(at(b), r) < apart(at(a), r) ? b : a)),
      );
    };
    arrow(card(script), nearest(script), others, lit);
    if (film) arrow(nearest(film), card(film), others, lit);
  }
  arrows.sort((a, b) => Number(a.lit) - Number(b.lit));
  return { rings, arrows };
}

/**
 * Where a card element is now, from the styles a drag or a resize writes
 * straight to it; null when they do not say.
 */
export function styledRect(style: {
  transform: string;
  width: string;
  height: string;
}): Rect | null {
  const at = /translate\(\s*(-?[\d.e+-]+)px(?:\s*,\s*(-?[\d.e+-]+)px)?/.exec(
    style.transform,
  );
  const w = parseFloat(style.width);
  const h = parseFloat(style.height);
  if (!at || !(w >= 0) || !(h >= 0)) return null;
  return { x: Number(at[1]), y: Number(at[2] ?? 0), w, h };
}
