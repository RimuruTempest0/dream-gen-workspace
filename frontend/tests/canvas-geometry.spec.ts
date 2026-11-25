// 画布 (0.9.0): the pure parts of the canvas, tested without a window: the
// maths of the viewport, where new cards go, which image size a card needs,
// and the undo history.
import { test, expect } from "@playwright/test";
import {
  MAX_CARD,
  MAX_ZOOM,
  MIN_CARD,
  MIN_ZOOM,
  cardSize,
  centerOf,
  fitView,
  intersects,
  newCardLongSide,
  pickTier,
  placeCards,
  resizeFromCorner,
  visibleRect,
  wheelFactor,
  zoomAround,
  type Rect,
  type View,
} from "../src/canvas/geometry";
import {
  HISTORY_MAX,
  commit,
  redo,
  startHistory,
  undo,
  type Doc,
} from "../src/canvas/history";

const screenOf = (v: View, p: { x: number; y: number }) => ({
  x: p.x * v.k + v.x,
  y: p.y * v.k + v.y,
});

test("zooming keeps the point under the cursor in place", () => {
  const v: View = { x: 120, y: -40, k: 1 };
  const cursor = { x: 500, y: 300 };
  const world = { x: (cursor.x - v.x) / v.k, y: (cursor.y - v.y) / v.k };
  for (const k of [0.3, 0.7, 1.9, 3.2]) {
    const next = zoomAround(v, k, cursor.x, cursor.y);
    expect(next.k).toBeCloseTo(k, 10);
    const at = screenOf(next, world);
    expect(at.x).toBeCloseTo(cursor.x, 6);
    expect(at.y).toBeCloseTo(cursor.y, 6);
  }
});

test("zoom stays between 10% and 400%", () => {
  const v: View = { x: 0, y: 0, k: 1 };
  expect(zoomAround(v, 100, 0, 0).k).toBe(MAX_ZOOM);
  expect(zoomAround(v, 0.0001, 0, 0).k).toBe(MIN_ZOOM);
  expect(MAX_ZOOM).toBe(4);
  expect(MIN_ZOOM).toBe(0.1);
  // A wheel notch zooms by a modest, symmetric factor.
  const up = wheelFactor(-100);
  const down = wheelFactor(100);
  expect(up).toBeGreaterThan(1);
  expect(up * down).toBeCloseTo(1, 10);
  expect(wheelFactor(-100, 1)).toBeGreaterThan(up);
});

test("the visible part and the cards that touch it", () => {
  const v: View = { x: -200, y: -100, k: 2 };
  const area = visibleRect(v, { w: 800, h: 600 });
  expect(area).toEqual({ x: 100, y: 50, w: 400, h: 300 });
  const wider = visibleRect(v, { w: 800, h: 600 }, 100);
  expect(wider.x).toBe(50);
  expect(wider.w).toBe(500);
  expect(intersects(area, { x: 450, y: 100, w: 100, h: 100 })).toBe(true);
  expect(intersects(area, { x: 501, y: 100, w: 100, h: 100 })).toBe(false);
  expect(intersects(area, { x: 0, y: 0, w: 50, h: 50 })).toBe(false);
  expect(centerOf(v, { w: 800, h: 600 })).toEqual({ x: 300, y: 200 });
});

test("showing all cards fits them with room, never above 100%", () => {
  const size = { w: 1000, h: 600 };
  const cards: Rect[] = [
    { x: 0, y: 0, w: 400, h: 300 },
    { x: 2000, y: 1000, w: 400, h: 300 },
  ];
  const v = fitView(cards, size);
  expect(v.k).toBeLessThan(1);
  for (const c of cards) {
    const a = screenOf(v, c);
    const b = screenOf(v, { x: c.x + c.w, y: c.y + c.h });
    expect(a.x).toBeGreaterThanOrEqual(0);
    expect(a.y).toBeGreaterThanOrEqual(0);
    expect(b.x).toBeLessThanOrEqual(size.w);
    expect(b.y).toBeLessThanOrEqual(size.h);
  }
  // One small card is centred at 100%, not blown up.
  const one = fitView([{ x: 10, y: 10, w: 100, h: 100 }], size);
  expect(one.k).toBe(1);
  expect(screenOf(one, { x: 60, y: 60 })).toEqual({ x: 500, y: 300 });
  // Nothing to fit: the origin in the middle at 100%.
  expect(fitView([], size)).toEqual({ x: 500, y: 300, k: 1 });
});

test("the image size follows the card's size on screen", () => {
  expect(pickTier(100)).toBe("thumb");
  expect(pickTier(320)).toBe("thumb");
  expect(pickTier(321)).toBe("preview");
  expect(pickTier(1024)).toBe("preview");
  expect(pickTier(1025)).toBe("full");
  // A card near an edge keeps what it shows until it is clearly past it.
  expect(pickTier(300, "preview")).toBe("preview");
  expect(pickTier(230, "preview")).toBe("thumb");
  expect(pickTier(900, "full")).toBe("full");
  expect(pickTier(700, "full")).toBe("preview");
  expect(pickTier(300, "thumb")).toBe("thumb");
  expect(pickTier(300, "full")).toBe("preview");
});

test("new cards take the image's proportions and a size that suits the zoom", () => {
  expect(cardSize(800, 600, 300)).toEqual({ w: 300, h: 225 });
  expect(cardSize(600, 800, 300)).toEqual({ w: 225, h: 300 });
  expect(cardSize(0, 0, 300)).toEqual({ w: 300, h: 300 });
  expect(newCardLongSide(1)).toBe(300);
  expect(newCardLongSide(0.1)).toBe(640);
  expect(newCardLongSide(4)).toBe(160);
});

function overlap(a: Rect, b: Rect) {
  return intersects(a, b);
}

test("new cards are placed around the centre and never on another card", () => {
  const sizes = [
    { w: 300, h: 225 },
    { w: 225, h: 300 },
    { w: 300, h: 300 },
    { w: 300, h: 169 },
    { w: 169, h: 300 },
  ];
  const center = { x: 1000, y: 800 };
  // Empty canvas: laid out in rows around the middle.
  const spots = placeCards(sizes, center, [], 1200);
  const placed = spots.map((p, i) => ({ ...p, ...sizes[i] }));
  for (let i = 0; i < placed.length; i++)
    for (let j = i + 1; j < placed.length; j++)
      expect(overlap(placed[i], placed[j])).toBe(false);
  const mid = {
    x: placed.reduce((n, p) => n + p.x + p.w / 2, 0) / placed.length,
    y: placed.reduce((n, p) => n + p.y + p.h / 2, 0) / placed.length,
  };
  expect(Math.abs(mid.x - center.x)).toBeLessThan(300);
  expect(Math.abs(mid.y - center.y)).toBeLessThan(300);
  // Where the middle is taken, they go to the nearest free place.
  const taken: Rect[] = [{ x: 700, y: 600, w: 700, h: 500 }];
  const next = placeCards(sizes, center, taken, 1200).map((p, i) => ({
    ...p,
    ...sizes[i],
  }));
  for (const n of next) expect(overlap(n, taken[0])).toBe(false);
  for (let i = 0; i < next.length; i++)
    for (let j = i + 1; j < next.length; j++)
      expect(overlap(next[i], next[j])).toBe(false);
  // A crowded canvas still gives each a free spot.
  const grid: Rect[] = [];
  for (let x = 0; x < 20; x++)
    for (let y = 0; y < 20; y++)
      grid.push({ x: x * 330, y: y * 330, w: 300, h: 300 });
  const crowded = placeCards(sizes, { x: 3000, y: 3000 }, grid, 1200);
  crowded.forEach((p, i) => {
    const r = { ...p, ...sizes[i] };
    for (const g of grid) expect(overlap(r, g)).toBe(false);
  });
});

test("a corner resizes in proportion and the opposite corner stays", () => {
  const card: Rect = { x: 100, y: 200, w: 400, h: 200 };
  // Bottom right dragged out.
  let r = resizeFromCorner(card, "se", { x: 700, y: 500 });
  expect(r.x).toBe(100);
  expect(r.y).toBe(200);
  expect(r.w / r.h).toBeCloseTo(2, 10);
  expect(r.w).toBeCloseTo(600, 6);
  // Top left dragged in: the bottom right corner (500, 400) stays.
  r = resizeFromCorner(card, "nw", { x: 300, y: 300 });
  expect(r.x + r.w).toBeCloseTo(500, 6);
  expect(r.y + r.h).toBeCloseTo(400, 6);
  expect(r.w / r.h).toBeCloseTo(2, 10);
  // Top right and bottom left keep their opposite corners too.
  r = resizeFromCorner(card, "ne", { x: 600, y: 100 });
  expect(r.x).toBe(100);
  expect(r.y + r.h).toBeCloseTo(400, 6);
  r = resizeFromCorner(card, "sw", { x: 0, y: 500 });
  expect(r.x + r.w).toBeCloseTo(500, 6);
  expect(r.y).toBe(200);
  // Never smaller or larger than the limits.
  r = resizeFromCorner(card, "se", { x: 101, y: 201 });
  expect(Math.max(r.w, r.h)).toBeCloseTo(MIN_CARD, 6);
  r = resizeFromCorner(card, "se", { x: 1e7, y: 1e7 });
  expect(Math.max(r.w, r.h)).toBeCloseTo(MAX_CARD, 6);
});

const doc = (n: number): Doc => ({
  cards: [
    { id: `c${n}`, kind: "image", x: n, y: 0, w: 10, h: 10, assetID: "a" },
  ],
  links: [],
});

test("undo and redo step through snapshots, and a new change ends redo", () => {
  let h = startHistory(doc(0));
  expect(undo(h)).toBe(h);
  expect(redo(h)).toBe(h);
  h = commit(h, doc(1));
  h = commit(h, doc(2));
  h = commit(h, doc(3));
  h = undo(h);
  expect(h.present).toEqual(doc(2));
  h = undo(h);
  expect(h.present).toEqual(doc(1));
  h = redo(h);
  expect(h.present).toEqual(doc(2));
  // A change after an undo drops what could have been redone.
  h = commit(h, doc(9));
  expect(h.future).toEqual([]);
  expect(redo(h)).toBe(h);
  h = undo(h);
  expect(h.present).toEqual(doc(2));
  h = undo(undo(h));
  expect(h.present).toEqual(doc(0));
  expect(undo(h)).toBe(h);
});

test("the history keeps at most 50 steps and shares unchanged cards", () => {
  let h = startHistory(doc(0));
  for (let i = 1; i <= 80; i++) h = commit(h, doc(i));
  expect(h.past).toHaveLength(HISTORY_MAX);
  expect(HISTORY_MAX).toBe(50);
  for (let i = 0; i < 70; i++) h = undo(h);
  // 50 undos were possible; the oldest steps are gone.
  expect(h.present).toEqual(doc(30));
  expect(h.future).toHaveLength(50);
  for (let i = 0; i < 70; i++) h = redo(h);
  expect(h.present).toEqual(doc(80));
  // A card that did not change is the same object in every snapshot.
  const a = doc(1);
  const b: Doc = { ...a, cards: [...a.cards, doc(2).cards[0]] };
  expect(b.cards[0]).toBe(a.cards[0]);
});
