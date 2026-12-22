// 整理画布 (0.9.16): where every card goes when the canvas is tidied. Pure: it
// only answers new positions; sizes, contents, links and the order of the cards
// (z-order) stay as they are.
//
// - Each 文字稿 is a block: the script, its 镜头 in order in rows to its right
//   and its 成片 at the end of the first row (as a split puts them, so a canvas
//   fresh from a split does not move). The blocks are stacked.
// - An image linked as 角色图 / 参考图 goes under the card that uses it.
// - Loose images and 分组 go in rows below the blocks.
// - A 分组 and the cards in it move as one unit.
//
// The result depends only on sizes, links, shot order and the reading order of
// the cards, all of which the layout keeps, so a second run changes nothing.
import type { CanvasCard, CanvasLink, CanvasScriptCard } from "../api";
import { boundsOf, GAP, slideDown, type Rect, type Size } from "./geometry";
import { isCenterInGroup, isGroupCard, membersOfGroup } from "./group";
import {
  FILM_GAP,
  filmCardOf,
  isScript,
  SCRIPT_GAP,
  SCRIPT_SIZE,
  scriptFootprint,
  scriptRoom,
  SHOT_GAP,
  SHOTS_PER_ROW,
  shotsOf,
} from "./script";

/** What moves together: one card, or a 分组 with its cards. */
type Unit = Size & { cards: CanvasCard[]; box: Rect };
type Put = { unit: Unit; x: number; y: number };
type Layout = Size & { puts: Put[] };

/** Top to bottom, then left to right. */
function reading(a: Rect, b: Rect) {
  return Math.round(a.y) - Math.round(b.y) || Math.round(a.x) - Math.round(b.x);
}

/** The unit of every card, by card id. Groups that share a card are one unit. */
function unitsOf(cards: CanvasCard[]) {
  const parent = new Map(cards.map((c) => [c.id, c.id]));
  const root = (id: string): string => {
    const up = parent.get(id)!;
    if (up === id) return id;
    const top = root(up);
    parent.set(id, top);
    return top;
  };
  const groups = cards.filter(isGroupCard);
  for (const g of groups) {
    const inside = [
      ...membersOfGroup(cards, g),
      ...groups.filter((h) => h !== g && isCenterInGroup(h, g)),
    ];
    for (const c of inside) parent.set(root(c.id), root(g.id));
  }
  const sets = new Map<string, CanvasCard[]>();
  for (const c of cards) {
    const key = root(c.id);
    const set = sets.get(key);
    if (set) set.push(c);
    else sets.set(key, [c]);
  }
  const units = new Map<string, Unit>();
  for (const set of sets.values()) {
    const box = boundsOf(set)!;
    // A hair of rounding error must not count as one more unit of width.
    const unit = {
      cards: set,
      box,
      w: Math.ceil(box.w - 0.01),
      h: Math.ceil(box.h - 0.01),
    };
    for (const c of set) units.set(c.id, unit);
  }
  return units;
}

/** Units in rows, their tops level, no row wider than `maxRow` (one unit may be). */
function flow(units: Unit[], maxRow: number): Layout {
  const puts: Put[] = [];
  let x = 0;
  let y = 0;
  let rowH = 0;
  let w = 0;
  for (const unit of units) {
    if (x > 0 && x + unit.w > maxRow) {
      y += rowH + GAP;
      x = 0;
      rowH = 0;
    }
    puts.push({ unit, x, y });
    w = Math.max(w, x + unit.w);
    x += unit.w + GAP;
    rowH = Math.max(rowH, unit.h);
  }
  return { puts, w, h: puts.length ? y + rowH : 0 };
}

const shifted = (puts: Put[], dx: number, dy: number) =>
  puts.map((p) => ({ unit: p.unit, x: p.x + dx, y: p.y + dy }));

/**
 * The cards with their tidied positions (a card that stays is the same object),
 * or null when nothing would move. `keepClear` is room that is spoken for (the
 * places of pictures being drawn): the layout goes below it if it would cover it.
 */
export function arrangeCards(
  cards: CanvasCard[],
  links: CanvasLink[],
  ratio = "9:16",
  keepClear: Rect[] = [],
): CanvasCard[] | null {
  if (!cards.length) return null;
  const units = unitsOf(cards);
  const unitOf = (c: CanvasCard) => units.get(c.id)!;
  const scripts = cards
    .filter(isScript)
    .sort(
      (a, b) =>
        reading(unitOf(a).box, unitOf(b).box) ||
        reading(a, b) ||
        a.id.localeCompare(b.id),
    );

  // Who goes where: every script's own unit first, so a 分组 holding a script
  // stands where the script does; then the shots and the 成片 card.
  const used = new Set<Unit>();
  const claim = (unit: Unit) => {
    if (used.has(unit)) return false;
    used.add(unit);
    return true;
  };
  const left = new Map<CanvasScriptCard, Unit>();
  for (const s of scripts) if (claim(unitOf(s))) left.set(s, unitOf(s));
  const blocks = scripts.map((script) => {
    const shots = shotsOf(cards, script.id);
    const cells = shots.map(unitOf).filter(claim);
    const film = filmCardOf(cards, script.id);
    return {
      script,
      split: shots.length > 0,
      left: left.get(script),
      cells,
      film: film && claim(unitOf(film)) ? unitOf(film) : undefined,
    };
  });

  // An image a card uses goes under it (the first that does, in layout order).
  const images = [...new Set(units.values())]
    .filter(
      (u) =>
        !used.has(u) && u.cards.length === 1 && u.cards[0].kind === "image",
    )
    .sort(
      (a, b) =>
        reading(a.box, b.box) || a.cards[0].id.localeCompare(b.cards[0].id),
    );
  const withRefs = (unit: Unit): Layout => {
    const ids = new Set(unit.cards.map((c) => c.id));
    const refs = images.filter(
      (u) =>
        links.some((l) => l.from === u.cards[0].id && ids.has(l.to)) &&
        claim(u),
    );
    const under = flow(refs, unit.w);
    return {
      puts: [{ unit, x: 0, y: 0 }, ...shifted(under.puts, 0, unit.h + GAP)],
      w: Math.max(unit.w, under.w),
      h: unit.h + (refs.length ? GAP + under.h : 0),
    };
  };

  const puts: Put[] = [];
  const placed: Rect[] = [];
  for (const block of blocks) {
    if (!block.left && !block.cells.length && !block.film) continue;
    const own: Put[] = [];
    const head = block.left && withRefs(block.left);
    if (head) own.push(...head.puts);
    const shotsX = (head ? head.w : SCRIPT_SIZE.w) + SCRIPT_GAP;
    const cells = block.cells.map(withRefs);
    const colW: number[] = [];
    cells.forEach((c, i) => {
      const col = i % SHOTS_PER_ROW;
      colW[col] = Math.max(colW[col] ?? 0, c.w);
    });
    let y = 0;
    let shotsH = 0;
    for (let i = 0; i < cells.length; i += SHOTS_PER_ROW) {
      const row = cells.slice(i, i + SHOTS_PER_ROW);
      let x = shotsX;
      row.forEach((c, col) => {
        own.push(...shifted(c.puts, x, y));
        x += colW[col] + SHOT_GAP;
      });
      shotsH = y + Math.max(...row.map((c) => c.h));
      y = shotsH + SHOT_GAP;
    }
    const rowsW =
      colW.reduce((n, w) => n + w, 0) + SHOT_GAP * (colW.length - 1);
    let w = Math.max(head?.w ?? 0, cells.length ? shotsX + rowsW : 0);
    let h = Math.max(head?.h ?? 0, shotsH);
    if (block.film) {
      const film = withRefs(block.film);
      const x = shotsX + (cells.length ? rowsW + FILM_GAP : 0);
      own.push(...shifted(film.puts, x, 0));
      w = Math.max(w, x + film.w);
      h = Math.max(h, film.h);
    }
    // A script not split yet keeps the room its shots will need.
    if (!block.split && block.left?.cards.length === 1) {
      const room = scriptRoom(block.script, ratio);
      w = Math.max(w, room.w);
      h = Math.max(h, room.h);
    }
    const at = slideDown({ x: 0, y: 0, w, h }, placed);
    placed.push({ ...at, w, h });
    puts.push(...shifted(own, at.x, at.y));
  }

  const rest = [...new Set(units.values())]
    .filter((u) => !used.has(u))
    .sort(
      (a, b) =>
        reading(a.box, b.box) || a.cards[0].id.localeCompare(b.cards[0].id),
    );
  const below = placed.length
    ? Math.max(...placed.map((r) => r.y + r.h)) + GAP
    : 0;
  puts.push(...shifted(flow(rest, scriptFootprint(ratio).w).puts, 0, below));

  // The layout starts where the cards start now, so the canvas does not drift.
  const now = boundsOf(cards)!;
  const size = boundsOf(
    puts.map((p) => ({ x: p.x, y: p.y, w: p.unit.w, h: p.unit.h })),
  )!;
  const at = slideDown({ x: now.x, y: now.y, w: size.w, h: size.h }, keepClear);

  const moved = new Map<string, CanvasCard>();
  for (const p of puts) {
    let dx = at.x + p.x - p.unit.box.x;
    let dy = at.y + p.y - p.unit.box.y;
    if (Math.abs(dx) < 0.01) dx = 0;
    if (Math.abs(dy) < 0.01) dy = 0;
    if (dx || dy)
      for (const c of p.unit.cards)
        moved.set(c.id, { ...c, x: c.x + dx, y: c.y + dy });
  }
  return moved.size ? cards.map((c) => moved.get(c.id) ?? c) : null;
}
