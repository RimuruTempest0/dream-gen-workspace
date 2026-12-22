// 画布: the rule behind 看不到卡片了, tested without a window.
import { test, expect } from "@playwright/test";
import { MIN_SEEN_PX, cardsLost, isSeen } from "../src/canvas/offscreen";

const size = { w: 800, h: 600 };
const at = (x: number, y: number, k = 1) => ({ x, y, k });
const card = { x: 0, y: 0, w: 200, h: 100 };

test("a card well inside the viewport is seen, one far away is not", () => {
  expect(isSeen(card, at(100, 100), size)).toBe(true);
  expect(isSeen(card, at(2000, 100), size)).toBe(false);
  expect(isSeen(card, at(100, -2000), size)).toBe(false);
});

test("a few pixels at an edge do not count; MIN_SEEN_PX do", () => {
  expect(MIN_SEEN_PX).toBe(24);
  // Left, right, top and bottom edge: `n` screen pixels of the card are inside.
  const edges = [
    (n: number) => at(n - 200, 100),
    (n: number) => at(size.w - n, 100),
    (n: number) => at(100, n - 100),
    (n: number) => at(100, size.h - n),
  ];
  for (const view of edges) {
    expect(isSeen(card, view(0), size)).toBe(false);
    expect(isSeen(card, view(5), size)).toBe(false);
    expect(isSeen(card, view(23), size)).toBe(false);
    expect(isSeen(card, view(24), size)).toBe(true);
  }
});

test("the pixels are screen pixels: the zoom counts", () => {
  // At 200% 24 screen pixels are 12 canvas units of the card.
  expect(isSeen(card, at(24 - 400, 100, 2), size)).toBe(true);
  expect(isSeen(card, at(23 - 400, 100, 2), size)).toBe(false);
});

test("a card smaller than the minimum on screen has to be wholly in view", () => {
  // At 10% the card is 20 by 10 screen pixels.
  expect(isSeen(card, at(100, 100, 0.1), size)).toBe(true);
  expect(isSeen(card, at(0, 0, 0.1), size)).toBe(true);
  expect(isSeen(card, at(-3, 100, 0.1), size)).toBe(false);
  expect(isSeen(card, at(100, size.h - 6, 0.1), size)).toBe(false);
});

test("an empty canvas and an unmeasured viewport are never lost", () => {
  expect(cardsLost([], [], at(5000, 5000), size)).toBe(false);
  expect(cardsLost([card], [], at(5000, 5000), { w: 0, h: 0 })).toBe(false);
});

test("lost only when no card at all is seen; groups are cards", () => {
  const group = { x: 3000, y: 0, w: 500, h: 400 };
  expect(cardsLost([card, group], [], at(100, 100), size)).toBe(false);
  // Only the group is in view.
  expect(cardsLost([card, group], [], at(-2900, 100), size)).toBe(false);
  expect(cardsLost([card, group], [], at(100, 3000), size)).toBe(true);
});

test("a place kept for a picture that is being made counts as something in view", () => {
  const slot = { x: 3000, y: 0, w: 300, h: 300 };
  expect(cardsLost([card], [slot], at(-2900, 100), size)).toBe(false);
  // It does not make an empty canvas lost or not: that stays the empty state's.
  expect(cardsLost([], [slot], at(5000, 0), size)).toBe(false);
});
