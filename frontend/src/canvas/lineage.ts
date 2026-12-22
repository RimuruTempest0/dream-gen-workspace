// Which lineage lines (文字稿 → 镜头 → 成片) a selection shows, and the path of
// one line. Pure: nothing here is saved, and none of it is a link.
import type { CanvasCard } from "../api";
import type { Rect } from "./geometry";

export type LineageLine = { from: string; to: string };

/**
 * For every selected 文字稿, 镜头 or 成片 card, the lines of its whole script:
 * the script to each of its shots, and each shot to the 成片 card. A script
 * without shots goes straight to its 成片 card. A script shows its lines once,
 * however many of its cards are selected; other cards show none.
 */
export function lineageLines(
  cards: Iterable<CanvasCard>,
  selected: ReadonlySet<string>,
): LineageLine[] {
  if (!selected.size) return [];
  const all = [...cards];
  const scripts = new Set<string>();
  for (const c of all) {
    if (!selected.has(c.id)) continue;
    if (c.kind === "script") scripts.add(c.id);
    else if (c.kind === "shot" || c.kind === "film") scripts.add(c.scriptID);
  }
  if (!scripts.size) return [];
  const families = new Map<string, { shots: string[]; films: string[] }>();
  for (const c of all)
    if (c.kind === "script" && scripts.has(c.id))
      families.set(c.id, { shots: [], films: [] });
  for (const c of all) {
    if (c.kind === "shot") families.get(c.scriptID)?.shots.push(c.id);
    else if (c.kind === "film") families.get(c.scriptID)?.films.push(c.id);
  }
  const out: LineageLine[] = [];
  for (const [script, { shots, films }] of families) {
    for (const shot of shots) out.push({ from: script, to: shot });
    for (const film of films)
      for (const from of shots.length ? shots : [script])
        out.push({ from, to: film });
  }
  return out;
}

/** Where a line arrives: the tip of its arrowhead and the way it points (degrees). */
export type LineageHead = { x: number; y: number; angle: number };

/** A control point stays at least this far out from its card (canvas units). */
const BEND = 24;

/**
 * The curve from card a to card b. It leaves and arrives at the middle of the
 * sides that face each other: left to right first (the way a canvas is read),
 * else up and down. Cards that overlap are joined middle to middle, without an
 * arrowhead (it would be hidden under them).
 */
export function lineagePath(
  a: Rect,
  b: Rect,
): { d: string; head: LineageHead | null } {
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
    };
  }
  return { d: `M ${acx} ${acy} L ${bcx} ${bcy}`, head: null };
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
