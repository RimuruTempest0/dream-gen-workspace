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
import type {
  CanvasCard,
  CanvasLink,
  CanvasScriptCard,
  CanvasShotCard,
} from "../api";
import { boundsOf, GAP, slideDown, type Rect, type Size } from "./geometry";
import { isCenterInGroup, isGroupCard, membersOfGroup } from "./group";
import {
  FILM_GAP,
  isFilm,
  isScript,
  isShot,
  SCRIPT_GAP,
  SCRIPT_SIZE,
  scriptFootprint,
  scriptRoom,
  SHOT_GAP,
  SHOTS_PER_ROW,
} from "./script";
import type { History } from "./history";

/** What moves together: one card, or a 分组 with its cards. */
type Unit = Size & { cards: CanvasCard[]; box: Rect };
type Put = { unit: Unit; x: number; y: number };
type Layout = Size & { puts: Put[] };

/** The program refuses to save a card further out (internal/core/canvas.go). */
const LIMIT = 1_000_000;
/** How tall the blocks, or the loose cards, may get before rows widen. */
const TALL = 900_000;

/**
 * Top to bottom, then left to right. Cards of a tidied row may be half a unit
 * apart in height, so that much counts as level.
 */
function reading(a: Rect, b: Rect) {
  const down = a.y - b.y;
  return Math.abs(down) > 1.01 ? down : a.x - b.x;
}

/**
 * The offset to a place, in whole units, so a card and the 分组 around it move
 * by exactly the same amount. Within half a unit is in place already.
 */
const offset = (d: number) => (Math.abs(d) <= 0.501 ? 0 : Math.round(d));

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

/** Items in rows, their tops level, no row wider than `maxRow` (one item may be). */
function flow<T extends Size>(items: T[], maxRow: number) {
  const puts: { item: T; x: number; y: number }[] = [];
  let x = 0;
  let y = 0;
  let rowH = 0;
  let w = 0;
  for (const item of items) {
    if (x > 0 && x + item.w > maxRow) {
      y += rowH + GAP;
      x = 0;
      rowH = 0;
    }
    puts.push({ item, x, y });
    w = Math.max(w, x + item.w);
    x += item.w + GAP;
    rowH = Math.max(rowH, item.h);
  }
  return { puts, w, h: puts.length ? y + rowH : 0 };
}

/**
 * The same, with the rows widened as far as it takes to stay inside the canvas
 * (thousands of cards). Rows, not columns: the reading order stays.
 */
function fit<T extends Size>(items: T[], maxRow: number) {
  let out = flow(items, maxRow);
  for (let wide = Math.max(maxRow, 1024); out.h > TALL && wide < LIMIT; ) {
    wide *= 2;
    out = flow(items, wide);
  }
  return out;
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
  const shotsBy = new Map<string, CanvasShotCard[]>();
  for (const c of cards.filter(isShot)) {
    const list = shotsBy.get(c.scriptID);
    if (list) list.push(c);
    else shotsBy.set(c.scriptID, [c]);
  }
  const filmBy = new Map(cards.filter(isFilm).map((c) => [c.scriptID, c]));
  const owned = scripts.map((script) => {
    const shots = (shotsBy.get(script.id) ?? []).sort(
      (a, b) => a.order - b.order,
    );
    const cells = shots.map(unitOf).filter(claim);
    const film = filmBy.get(script.id);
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
  // Looked up by the card a link ends at: thousands of links stay quick.
  const imageAt = new Map(images.map((u, i) => [u.cards[0].id, i]));
  const linkedTo = new Map<string, number[]>();
  for (const l of links) {
    const i = imageAt.get(l.from);
    if (i === undefined) continue;
    const list = linkedTo.get(l.to);
    if (list) list.push(i);
    else linkedTo.set(l.to, [i]);
  }
  const withRefs = (unit: Unit): Layout => {
    const refs = unit.cards
      .flatMap((c) => linkedTo.get(c.id) ?? [])
      .sort((a, b) => a - b)
      .map((i) => images[i])
      .filter(claim);
    const under = flow(refs, unit.w);
    return {
      puts: [
        { unit, x: 0, y: 0 },
        ...under.puts.map((p) => ({
          unit: p.item,
          x: p.x,
          y: unit.h + GAP + p.y,
        })),
      ],
      w: Math.max(unit.w, under.w),
      h: unit.h + (refs.length ? GAP + under.h : 0),
    };
  };

  const blocks: Layout[] = [];
  for (const block of owned) {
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
    // A script not split yet keeps the room its shots will need: where its
    // split would put them, which in a 分组 is past the group's other cards.
    if (!block.split && head && block.left?.cards.includes(block.script)) {
      const { script, left: unit } = block;
      const x = script.x - unit.box.x;
      const y = script.y - unit.box.y;
      const room = scriptRoom(script, ratio);
      const want = {
        x: x + script.w + SCRIPT_GAP,
        y,
        w: room.w - script.w - SCRIPT_GAP,
        h: room.h,
      };
      const taken = [
        ...unit.cards
          .filter((c) => c !== script)
          .map((c) => ({ ...c, x: c.x - unit.box.x, y: c.y - unit.box.y })),
        ...head.puts
          .slice(1)
          .map((p) => ({ x: p.x, y: p.y, w: p.unit.w, h: p.unit.h })),
      ];
      const at = slideDown(want, taken);
      w = Math.max(w, Math.ceil(at.x + want.w - 0.01));
      h = Math.max(h, Math.ceil(at.y + want.h - 0.01));
    }
    blocks.push({ puts: own, w, h });
  }
  // One block to a row, in the order of the scripts.
  const stacked = fit(blocks, 0);
  const puts: Put[] = stacked.puts.flatMap((p) =>
    shifted(p.item.puts, p.x, p.y),
  );

  const rest = [...new Set(units.values())]
    .filter((u) => !used.has(u))
    .sort(
      (a, b) =>
        reading(a.box, b.box) || a.cards[0].id.localeCompare(b.cards[0].id),
    );
  const loose = fit(rest, scriptFootprint(ratio).w);
  const below = blocks.length ? stacked.h + GAP : 0;
  for (const p of loose.puts)
    puts.push({ unit: p.item, x: p.x, y: below + p.y });

  // The layout starts where the cards start now, so the canvas does not drift:
  // counted from the first unit, so a second run finds the very same start.
  const now = boundsOf(cards)!;
  const first = puts[0].unit.box;
  const size = boundsOf(
    puts.map((p) => ({ x: p.x, y: p.y, w: p.unit.w, h: p.unit.h })),
  )!;
  const clear = slideDown(
    {
      x: first.x + offset(now.x - first.x),
      y: first.y + offset(now.y - first.y),
      w: size.w,
      h: size.h,
    },
    keepClear,
  );
  const inside = (v: number, long: number) =>
    Math.max(-LIMIT, Math.min(v, LIMIT - long));
  const at = { x: inside(clear.x, size.w), y: inside(clear.y, size.h) };

  const moved = new Map<string, CanvasCard>();
  for (const p of puts) {
    const dx = offset(at.x + p.x - p.unit.box.x);
    const dy = offset(at.y + p.y - p.unit.box.y);
    if (dx || dy)
      for (const c of p.unit.cards)
        moved.set(c.id, { ...c, x: c.x + dx, y: c.y + dy });
  }
  return moved.size ? cards.map((c) => moved.get(c.id) ?? c) : null;
}

/**
 * Where the tidy step stands, for the toast that offers to take it back: still
 * the last step ("undo"), taken back already ("undone"), or followed by other
 * changes ("changed"). `before` and `after` are the cards that moved.
 */
export function tidyStep(
  history: History,
  before: CanvasCard[],
  after: CanvasCard[],
): "undo" | "undone" | "changed" {
  const at = (cards: CanvasCard[], places: CanvasCard[]) => {
    const now = new Map(cards.map((c) => [c.id, c]));
    return places.every((p) => {
      const c = now.get(p.id);
      return !!c && c.x === p.x && c.y === p.y;
    });
  };
  const last = history.past[history.past.length - 1];
  if (at(history.present.cards, before)) return "undone";
  return last && at(history.present.cards, after) && at(last.cards, before)
    ? "undo"
    : "changed";
}
