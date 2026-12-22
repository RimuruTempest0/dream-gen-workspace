// 画布 (0.9.16): where a new card goes, with and without a canvas point. With no
// point it is where it has always been (round the middle of the window); with a
// point it is round that point, and never on top of a card.
import { test, expect } from "@playwright/test";
import type { Asset, CanvasCard } from "../src/api";
import {
  emptyGroupAt,
  imageCardsAt,
  scriptSpotAt,
} from "../src/canvas/addCard";
import { intersects } from "../src/canvas/geometry";
import { GROUP_DEFAULT_SIZE } from "../src/canvas/group";
import { SCRIPT_SIZE } from "../src/canvas/script";

const view = { x: 0, y: 0, k: 1 };
const area = { w: 1200, h: 800 };
const at = { x: 3000, y: 2000 };
const asset = { id: "a1", width: 400, height: 400 } as Asset;
let n = 0;
const newID = () => `id-${++n}`;

const centre = (r: { x: number; y: number; w: number; h: number }) => ({
  x: Math.round(r.x + r.w / 2),
  y: Math.round(r.y + r.h / 2),
});

test("an image card goes to the middle of the window, or round the point", () => {
  const [plain] = imageCardsAt([asset], [], view, area, newID);
  expect(centre(plain)).toEqual({ x: 600, y: 400 });
  const [there] = imageCardsAt([asset], [], view, area, newID, at);
  expect(centre(there)).toEqual(at);
});

test("a card at a taken point goes beside it, not on it", () => {
  const [first] = imageCardsAt([asset], [], view, area, newID, at);
  const [second] = imageCardsAt([asset], [first], view, area, newID, at);
  expect(intersects(first, second)).toBe(false);
});

test("a 文字稿 goes left of the middle, in the middle, or round the point", () => {
  const where = (middle: boolean, point?: typeof at) => ({
    ...scriptSpotAt({
      cards: [],
      ratio: "9:16",
      view,
      area,
      middle,
      at: point,
    }),
    ...SCRIPT_SIZE,
  });
  const toolbar = where(false);
  const entry = where(true);
  expect(toolbar.x).toBeLessThan(entry.x);
  // With a point, the 文字稿 itself is what is put there, however it was asked.
  expect(where(false, at)).toEqual(where(true, at));
  expect(Math.abs(centre(where(false, at)).x - at.x)).toBeLessThan(
    SCRIPT_SIZE.w,
  );
});

test("an empty group goes to the middle of the window, or round the point", () => {
  const none: CanvasCard[] = [];
  expect(centre(emptyGroupAt(none, view, area))).toEqual({ x: 600, y: 400 });
  const there = emptyGroupAt(none, view, area, at);
  expect(centre(there)).toEqual(at);
  expect({ w: there.w, h: there.h }).toEqual({
    w: GROUP_DEFAULT_SIZE.w,
    h: GROUP_DEFAULT_SIZE.h,
  });
});
