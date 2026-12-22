// What the lineage of the selection (文字稿 → 镜头 → 成片) draws. Pure: nothing
// here is saved, and none of it is a link.
//
// A ring round each card says which cards belong together. At most two arrows
// per script say which came from which, between blocks and never shot by shot:
// the 文字稿 to the block of its shots, and that block to the 成片 card.
import type { CanvasCard } from "../api";
import type { Rect } from "./geometry";
import { boundsOfCards } from "./script";

export type Family = { script: string; shots: string[]; film?: string };

/**
 * The family of every selected 文字稿, 镜头 or 成片 card, each once. A script
 * with no shots and no 成片 card has nothing to show and is left out.
 */
export function lineageFamilies(
  cards: Iterable<CanvasCard>,
  selected: ReadonlySet<string>,
): Family[] {
  if (!selected.size) return [];
  const all = [...cards];
  const wanted = new Set<string>();
  for (const c of all) {
    if (!selected.has(c.id)) continue;
    if (c.kind === "script") wanted.add(c.id);
    else if (c.kind === "shot" || c.kind === "film") wanted.add(c.scriptID);
  }
  if (!wanted.size) return [];
  const families = new Map<string, Family>();
  for (const c of all)
    if (c.kind === "script" && wanted.has(c.id))
      families.set(c.id, { script: c.id, shots: [] });
  for (const c of all) {
    if (c.kind === "shot") families.get(c.scriptID)?.shots.push(c.id);
    else if (c.kind === "film") {
      const f = families.get(c.scriptID);
      if (f) f.film = c.id;
    }
  }
  return [...families.values()].filter((f) => f.shots.length || f.film);
}

/** Where a line arrives: the tip of its arrowhead and the way it points (degrees). */
export type LineageHead = { x: number; y: number; angle: number };

/** A control point stays at least this far out from its card (canvas units). */
const BEND = 24;

/**
 * The curve from rectangle a to rectangle b. It leaves and arrives at the middle
 * of the sides that face each other: left to right first (the way a canvas is
 * read), else up and down. Null when they overlap: no sides face each other.
 */
export function lineagePath(
  a: Rect,
  b: Rect,
): { d: string; head: LineageHead; length: number } | null {
  const acx = a.x + a.w / 2;
  const acy = a.y + a.h / 2;
  const bcx = b.x + b.w / 2;
  const bcy = b.y + b.h / 2;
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

/** Below this zoom the gaps are too small for a ring round every shot. */
export const BLOCK_RING_ZOOM = 0.5;
/** The arrowhead is 8 units long, scaled by 1 / zoom up to this much. */
const HEAD = 8;
export const HEAD_SCALE_MAX = 2.4;

/**
 * How far outside a card its ring runs, in canvas units: 5 screen pixels down
 * to a zoom of about 71%, then 7 units (so fewer pixels), to stay off the
 * neighbour.
 */
export const ringOut = (zoom: number) => Math.min(5 / zoom, 7);

const grow = (r: Rect, by: number): Rect => ({
  x: r.x - by,
  y: r.y - by,
  w: r.w + 2 * by,
  h: r.h + 2 * by,
});

export type LineageRing = { id: string; rect: Rect };
export type LineageArrow = {
  /** A card id, or "<script id>:shots" for the block of its shots. */
  from: string;
  to: string;
  d: string;
  /** Null when the line is shorter than the arrowhead. */
  head: LineageHead | null;
};

/**
 * The rings and arrows of some families, with their cards where `at` says.
 *
 * Rings: one round each card of a family, but not round a selected one (its
 * selection outline marks it); zoomed far out, one round all the shots
 * instead of one each. Arrows: script → shots → 成片 (script → 成片 while there
 * are no shots), ending just outside the rings. A pair that overlaps gets no
 * arrow; the rings carry it.
 */
export function lineageDrawing(
  families: Family[],
  at: (id: string) => Rect,
  selected: ReadonlySet<string>,
  zoom: number,
): { rings: LineageRing[]; arrows: LineageArrow[] } {
  const out = ringOut(zoom);
  const rings: LineageRing[] = [];
  const arrows: LineageArrow[] = [];
  const ring = (id: string) => {
    if (!selected.has(id)) rings.push({ id, rect: grow(at(id), out) });
  };
  const arrow = (from: string, a: Rect, to: string, b: Rect) => {
    const p = lineagePath(grow(a, out), grow(b, out));
    if (!p) return;
    const size = HEAD * Math.min(1 / zoom, HEAD_SCALE_MAX);
    arrows.push({ from, to, d: p.d, head: p.length >= size ? p.head : null });
  };
  for (const { script, shots, film } of families) {
    ring(script);
    const block = boundsOfCards(shots.map(at));
    const blockID = `${script}:shots`;
    if (block && zoom < BLOCK_RING_ZOOM)
      rings.push({ id: blockID, rect: grow(block, out) });
    else shots.forEach(ring);
    if (film) ring(film);
    if (block) {
      arrow(script, at(script), blockID, block);
      if (film) arrow(blockID, block, film, at(film));
    } else if (film) arrow(script, at(script), film, at(film));
  }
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
