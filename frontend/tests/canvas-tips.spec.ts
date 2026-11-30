// 画布 (0.9.6): the one-time tips, tested without a window: when each tip is
// asked for, and where its bubble goes.
import { test, expect } from "@playwright/test";
import {
  TIP_BOX_MIN_CARDS,
  tipOnCards,
  tipOnPan,
  tipSpot,
} from "../src/canvas/tips";

const both = ["first-card", "box-select"] as const;

test("the first-card tip comes when the canvas goes from none to some cards", () => {
  expect(tipOnCards(0, 1, both)).toBe("first-card");
  expect(tipOnCards(0, 5, both)).toBe("first-card");
  expect(tipOnCards(1, 2, both)).toBeNull();
  expect(tipOnCards(3, 2, both)).toBeNull();
  expect(tipOnCards(1, 0, both)).toBeNull();
  expect(tipOnCards(0, 0, both)).toBeNull();
});

test("the first-card tip needs to be pending, which the core clears when the switch is off or it was shown", () => {
  expect(tipOnCards(0, 1, [])).toBeNull();
  expect(tipOnCards(0, 1, ["box-select"])).toBeNull();
  expect(tipOnCards(0, 1, ["first-card"])).toBe("first-card");
});

test("the box-select tip comes on a background drag with 3 or more cards", () => {
  expect(TIP_BOX_MIN_CARDS).toBe(3);
  expect(tipOnPan(2, both)).toBeNull();
  expect(tipOnPan(3, both)).toBe("box-select");
  expect(tipOnPan(40, both)).toBe("box-select");
  expect(tipOnPan(3, [])).toBeNull();
  expect(tipOnPan(3, ["first-card"])).toBeNull();
});

const stage = { w: 1000, h: 600 };
const bubble = { w: 240, h: 60 };

test("the bubble sits to the right of the card, top aligned", () => {
  const spot = tipSpot({ x: 100, y: 120, w: 200, h: 150 }, stage, bubble);
  expect(spot).toEqual({ x: 312, y: 120 });
});

test("the bubble goes to the left when the right side has no room", () => {
  const spot = tipSpot({ x: 700, y: 120, w: 200, h: 150 }, stage, bubble);
  expect(spot).toEqual({ x: 448, y: 120 });
});

test("the bubble goes under the card when neither side has room", () => {
  const spot = tipSpot({ x: 20, y: 100, w: 960, h: 200 }, stage, bubble);
  expect(spot.y).toBe(312);
  expect(spot.x).toBeGreaterThanOrEqual(8);
  expect(spot.x + bubble.w).toBeLessThanOrEqual(stage.w - 8);
});

test("the bubble stays inside the stage", () => {
  const low = tipSpot({ x: 100, y: 580, w: 100, h: 100 }, stage, bubble);
  expect(low.y + bubble.h).toBeLessThanOrEqual(stage.h - 8);
  const high = tipSpot({ x: 100, y: -300, w: 100, h: 100 }, stage, bubble);
  expect(high.y).toBeGreaterThanOrEqual(8);
  const tiny = tipSpot(
    { x: 0, y: 0, w: 50, h: 50 },
    { w: 200, h: 300 },
    bubble,
  );
  expect(tiny.x).toBeGreaterThanOrEqual(0);
});

test("a tip without a card goes bottom centre, above the zoom controls", () => {
  const spot = tipSpot(null, stage, bubble);
  expect(spot.x).toBe(380);
  expect(spot.y).toBe(600 - 60 - 72);
});
