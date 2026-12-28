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
  focusView,
  intersects,
  neighbourInDirection,
  newCardLongSide,
  pickTier,
  placeCards,
  resizeFromCorner,
  sameView,
  scaleCard,
  visibleRect,
  wheelFactor,
  wheelIntent,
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
import { bringView } from "../src/canvas/tour";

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

test("focusing cards puts them in the middle and keeps the zoom when they fit", () => {
  const size = { w: 1000, h: 600 };
  const card: Rect = { x: 3000, y: -2000, w: 200, h: 100 };
  const v = focusView({ x: 0, y: 0, k: 0.5 }, [card], size);
  expect(v.k).toBe(0.5);
  expect(screenOf(v, { x: 3100, y: -1950 })).toEqual({ x: 500, y: 300 });
  // A view that is already there stays.
  expect(focusView(v, [card], size)).toEqual(v);
});

test("focusing cards that do not fit at the current zoom zooms out to show them", () => {
  const size = { w: 1000, h: 600 };
  const cards: Rect[] = [
    { x: 0, y: 0, w: 400, h: 300 },
    { x: 2000, y: 1000, w: 400, h: 300 },
  ];
  const v = focusView({ x: 0, y: 0, k: 2 }, cards, size);
  expect(v.k).toBe(fitView(cards, size).k);
  expect(v.k).toBeLessThan(1);
  // Nothing to focus: the view stays.
  expect(focusView({ x: 5, y: 6, k: 2 }, [], size)).toEqual({
    x: 5,
    y: 6,
    k: 2,
  });
});

test("bringing a card into view slides the least that shows it whole, and never zooms", () => {
  const size = { w: 1000, h: 600 };
  const room = { pad: 24, below: 64 };
  // Already whole, with its room: the very same view.
  const still: View = { x: 0, y: 0, k: 1 };
  expect(bringView(still, size, { x: 100, y: 100, w: 300, h: 200 }, room)).toBe(
    still,
  );
  // A sliver at the right edge: sideways only, its right edge 24 from the window's.
  const sliver = { x: 990, y: 100, w: 300, h: 200 };
  expect(bringView(still, size, sliver, room)).toEqual({
    x: -314,
    y: 0,
    k: 1,
  });
  // Too close to the bottom: the room kept under it (the toolbar is there).
  expect(
    bringView(still, size, { x: 100, y: 360, w: 300, h: 200 }, room),
  ).toEqual({ x: 0, y: -48, k: 1 });
  // Wholly off screen, on both axes, at half size.
  const half: View = { x: 10, y: 20, k: 0.5 };
  const off = { x: -2000, y: 3000, w: 340, h: 520 };
  const there = bringView(half, size, off, room);
  expect(there).toEqual({ x: 1024, y: -1248, k: 0.5 });
  expect(screenOf(there, off)).toEqual({ x: 24, y: 252 });
  // Taller than the window: its top goes to the pad, from below and from above.
  const tall = { x: 100, y: 50, w: 300, h: 900 };
  expect(bringView(still, size, tall, room)).toEqual({ x: 0, y: -26, k: 1 });
  const at = bringView({ x: 0, y: -500, k: 1 }, size, tall, room);
  expect(at).toEqual({ x: 0, y: -26, k: 1 });
  expect(bringView(at, size, tall, room)).toBe(at);
  // Wider than the window at this zoom: the left edge at the pad, the zoom kept.
  expect(
    bringView(
      { x: 0, y: 0, k: 2 },
      size,
      { x: 100, y: 20, w: 800, h: 100 },
      room,
    ),
  ).toEqual({ x: -176, y: 0, k: 2 });
  // The minimap lies over the bottom right corner: a tall card goes beside it,
  // 12 from its edge; a short one, with room over it, goes above it.
  const map = { x: 800, y: 400, w: 180, h: 120 };
  const fromRight = { x: 1500, y: 30, w: 300, h: 480 };
  expect(bringView(still, size, fromRight, room, map)).toEqual({
    x: -1012,
    y: 0,
    k: 1,
  });
  const short = { x: 1500, y: 300, w: 300, h: 150 };
  expect(bringView(still, size, short, room, map)).toEqual({
    x: -824,
    y: -62,
    k: 1,
  });
  // Already in view but under the minimap: it moves out. Clear of it: it stays.
  const hidden = { x: 650, y: 30, w: 300, h: 480 };
  expect(bringView(still, size, hidden, room, map)).toEqual({
    x: -162,
    y: 0,
    k: 1,
  });
  expect(
    bringView(still, size, { x: 100, y: 100, w: 300, h: 200 }, room, map),
  ).toBe(still);
  // No window yet: nothing to slide by.
  expect(bringView(still, { w: 0, h: 0 }, off, room)).toBe(still);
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

test("a Ctrl + wheel notch zooms like a plain notch; only small deltas are a pinch", () => {
  const plain = wheelFactor(-100);
  // A mouse wheel held with Ctrl: whole notches (pixels or lines), same step.
  expect(wheelFactor(-100, 0, true)).toBeCloseTo(plain, 10);
  expect(wheelFactor(-3, 1, true)).toBeCloseTo(wheelFactor(-3, 1), 10);
  expect(wheelFactor(-100, 0, true)).toBeLessThan(1.3);
  // A trackpad pinch: small pixel deltas, faster per pixel than the plain wheel.
  expect(wheelFactor(-4, 0, true)).toBeCloseTo(Math.exp(0.04), 10);
  expect(wheelFactor(-4, 0, true)).toBeGreaterThan(wheelFactor(-4));
  // The two meet without a jump of more than one step.
  expect(wheelFactor(-39, 0, true)).toBeGreaterThan(1);
  expect(sameView({ x: 1, y: 2, k: 3 }, { x: 1, y: 2, k: 3 })).toBe(true);
  expect(sameView({ x: 1, y: 2, k: 3 }, { x: 1, y: 2, k: 3.1 })).toBe(false);
});

const wheel = (deltaX: number, deltaY: number, deltaMode = 0, ctrl = false) =>
  wheelIntent({ deltaX, deltaY, deltaMode, ctrl });

test("a mouse wheel (lines, or a big pixel step) zooms around the cursor", () => {
  // Line and page modes are a mouse notch.
  expect(wheel(0, -3, 1)).toEqual({ kind: "zoom", factor: wheelFactor(-3, 1) });
  expect(wheel(0, 1, 2)).toEqual({ kind: "zoom", factor: wheelFactor(1, 2) });
  // A pixel notch is 100 or 120 and more; nothing a trackpad sends in one event.
  expect(wheel(0, -100)).toEqual({ kind: "zoom", factor: wheelFactor(-100) });
  expect(wheel(0, 120)).toEqual({ kind: "zoom", factor: wheelFactor(120) });
  expect(wheel(0, -300)).toEqual({ kind: "zoom", factor: wheelFactor(-300) });
});

test("a trackpad slide (small pixel steps, either direction) pans", () => {
  // The view follows the fingers: the canvas moves by the wheel delta.
  expect(wheel(0, -8)).toEqual({ kind: "pan", dx: 0, dy: -8 });
  expect(wheel(0, 39)).toEqual({ kind: "pan", dx: 0, dy: 39 });
  expect(wheel(-12, -5)).toEqual({ kind: "pan", dx: -12, dy: -5 });
  // A steady slide stays a pan however it is cut up: no mode to switch.
  expect(wheel(0, 40).kind).toBe("zoom");
});

test("any sideways part pans, in lines or in pixels, even with a big step", () => {
  expect(wheel(12, 0)).toEqual({ kind: "pan", dx: 12, dy: 0 });
  // Shift + wheel arrives as a sideways wheel.
  expect(wheel(100, 0)).toEqual({ kind: "pan", dx: 100, dy: 0 });
  expect(wheel(-120, 80)).toEqual({ kind: "pan", dx: -120, dy: 80 });
  // A tilt wheel in line mode: 16 pixels a line, as the zoom counts lines.
  expect(wheel(2, 0, 1)).toEqual({ kind: "pan", dx: 32, dy: 0 });
});

test("Ctrl always zooms: a pinch, or a mouse notch with Ctrl held", () => {
  expect(wheel(0, -4, 0, true)).toEqual({
    kind: "zoom",
    factor: wheelFactor(-4, 0, true),
  });
  expect(wheel(0, -100, 0, true)).toEqual({
    kind: "zoom",
    factor: wheelFactor(-100, 0, true),
  });
  // A pinch that drifts sideways is still a pinch.
  expect(wheel(3, -4, 0, true).kind).toBe("zoom");
});

test("a wheel that moves nothing pans by nothing", () => {
  expect(wheel(0, 0)).toEqual({ kind: "pan", dx: 0, dy: 0 });
});

test("a resize in whole numbers keeps the proportions as exactly as whole numbers allow", () => {
  const card: Rect = { x: 100, y: 200, w: 301, h: 199 };
  for (const corner of ["nw", "ne", "sw", "se"] as const) {
    for (const f of [0.37, 0.8, 1.013, 1.9, 2.77]) {
      const p = {
        x:
          corner === "nw" || corner === "sw"
            ? 100 + 301 - 301 * f
            : 100 + 301 * f,
        y:
          corner === "nw" || corner === "ne"
            ? 200 + 199 - 199 * f
            : 200 + 199 * f,
      };
      const r = resizeFromCorner(card, corner, p, true);
      expect(Number.isInteger(r.x) && Number.isInteger(r.y)).toBe(true);
      expect(Number.isInteger(r.w) && Number.isInteger(r.h)).toBe(true);
      // The short side follows the rounded long side, to within half a unit.
      expect(Math.abs(r.h - (r.w * 199) / 301)).toBeLessThanOrEqual(0.5);
      // The corner opposite to the one dragged did not move.
      const ax = corner === "nw" || corner === "sw" ? 401 : 100;
      const ay = corner === "nw" || corner === "ne" ? 399 : 200;
      expect(corner === "nw" || corner === "sw" ? r.x + r.w : r.x).toBe(ax);
      expect(corner === "nw" || corner === "ne" ? r.y + r.h : r.y).toBe(ay);
    }
  }
  // Pointing at the very corner is no change at all (a click on a handle).
  expect(resizeFromCorner(card, "se", { x: 401, y: 399 }, true)).toEqual(card);
});

test("the keyboard scales a card about its centre, in whole numbers, within the limits", () => {
  const card = { id: "a", x: 100, y: 100, w: 300, h: 200 };
  const bigger = scaleCard(card, 1.1);
  expect(bigger.w).toBe(330);
  expect(bigger.h).toBe(220);
  expect(bigger.x + bigger.w / 2).toBeCloseTo(250, 0);
  expect(bigger.y + bigger.h / 2).toBeCloseTo(200, 0);
  const smaller = scaleCard(card, 1 / 1.1);
  expect(smaller.w).toBe(273);
  expect(Math.abs(smaller.h - (273 * 2) / 3)).toBeLessThanOrEqual(0.5);
  // At the limits it stays put and returns the card itself (no history step).
  const tiny = { id: "t", x: 0, y: 0, w: MIN_CARD, h: MIN_CARD };
  expect(scaleCard(tiny, 0.5)).toBe(tiny);
  const huge = { id: "h", x: 0, y: 0, w: MAX_CARD, h: MAX_CARD / 2 };
  expect(scaleCard(huge, 2)).toBe(huge);
});

test("arrow keys move the focus to the nearest card that way", () => {
  const c = (id: string, x: number, y: number) => ({
    id,
    x,
    y,
    w: 100,
    h: 100,
  });
  const cards = [
    c("mid", 300, 300),
    c("left", 100, 300),
    c("right", 500, 310),
    c("up", 300, 100),
    c("down", 300, 500),
    c("far", 900, 300),
  ];
  const mid = cards[0];
  expect(neighbourInDirection(cards, mid, "left")?.id).toBe("left");
  expect(neighbourInDirection(cards, mid, "right")?.id).toBe("right");
  expect(neighbourInDirection(cards, mid, "up")?.id).toBe("up");
  expect(neighbourInDirection(cards, mid, "down")?.id).toBe("down");
  // Nothing further that way: no neighbour (the focus stays).
  expect(neighbourInDirection(cards, cards[5], "right")).toBeNull();
  // Sideways offset counts: a card straight ahead beats a nearer one far to the side.
  const side = [c("a", 0, 0), c("ahead", 400, 0), c("aside", 150, 400)];
  expect(neighbourInDirection(side, side[0], "right")?.id).toBe("ahead");
});

test("adding to a canvas of about 2000 cards stays fast", () => {
  // 50 x 40 cards in a grid with small gaps, so the middle is densely taken.
  const existing: Rect[] = [];
  for (let x = 0; x < 50; x++)
    for (let y = 0; y < 40; y++)
      existing.push({ x: x * 330, y: y * 330, w: 300, h: 300 });
  const sizes = Array.from({ length: 24 }, (_, i) => ({
    w: 300 - (i % 3) * 30,
    h: 220 + (i % 4) * 30,
  }));
  const center = { x: 25 * 330, y: 20 * 330 };
  const t0 = performance.now();
  const spots = placeCards(sizes, center, existing, 1200);
  const took = performance.now() - t0;
  expect(took).toBeLessThan(200);
  // Still correct: nothing lands on an existing card or on another new one.
  const placed = spots.map((p, i) => ({ ...p, ...sizes[i] }));
  for (const p of placed) {
    for (const e of existing) expect(intersects(p, e)).toBe(false);
  }
  for (let i = 0; i < placed.length; i++)
    for (let j = i + 1; j < placed.length; j++)
      expect(intersects(placed[i], placed[j])).toBe(false);
  // And the same for a search that finds nothing near: below everything.
  const t1 = performance.now();
  placeCards(sizes.slice(0, 4), { x: 0, y: 0 }, existing, 1200);
  expect(performance.now() - t1).toBeLessThan(200);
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
