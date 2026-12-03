import { expect, test } from "@playwright/test";
import {
  computeMinimapBounds,
  createMinimapTransform,
  isMinimapVisible,
  minimapCardOrder,
  minimapToWorldPoint,
  viewFromMinimapPoint,
  viewportWorldRect,
  worldToMinimapRect,
} from "../src/canvas/minimap";

test("viewportWorldRect converts view and stage size to world coordinates", () => {
  // screen = world * k + (x, y) => world = (screen - (x, y)) / k
  const rect = viewportWorldRect(
    { x: -200, y: 100, k: 2 },
    { w: 1000, h: 600 },
  );
  expect(rect).toEqual({
    x: 100,
    y: -50,
    w: 500,
    h: 300,
  });
});

test("computeMinimapBounds computes joint bounding box of cards and viewport", () => {
  const cards = [
    { x: -300, y: -150, w: 200, h: 120 },
    { x: 900, y: 500, w: 250, h: 180 },
  ];
  // Viewport at (0, 0, k=1) with stage 800x600 => world rect {x:0, y:0, w:800, h:600}
  const bounds = computeMinimapBounds(
    cards,
    { x: 0, y: 0, k: 1 },
    { w: 800, h: 600 },
  );
  expect(bounds).toEqual({
    x: -300,
    y: -150,
    w: 1450, // 1150 - (-300)
    h: 830, // 680 - (-150)
  });
});

test("computeMinimapBounds falls back to viewport when cards are empty", () => {
  const bounds = computeMinimapBounds(
    [],
    { x: 100, y: 50, k: 0.5 },
    { w: 800, h: 600 },
  );
  expect(bounds).toEqual({
    x: -200,
    y: -100,
    w: 1600,
    h: 1200,
  });
});

test("createMinimapTransform and worldToMinimapRect / minimapToWorldPoint map proportionally", () => {
  // Bounds 1000x500 mapped into 220x120 with padding 10 => inner 200x100 => scale = 0.2
  const bounds = { x: 100, y: 50, w: 1000, h: 500 };
  const transform = createMinimapTransform(bounds, { w: 220, h: 120 }, 10);
  expect(transform.scale).toBeCloseTo(0.2, 6);
  expect(transform.offsetX).toBeCloseTo(10, 6);
  expect(transform.offsetY).toBeCloseTo(10, 6);

  const cardRect = worldToMinimapRect(
    { x: 200, y: 150, w: 300, h: 200 },
    transform,
  );
  expect(cardRect.x).toBeCloseTo(30, 6); // 10 + (200 - 100) * 0.2
  expect(cardRect.y).toBeCloseTo(30, 6); // 10 + (150 - 50) * 0.2
  expect(cardRect.w).toBeCloseTo(60, 6);
  expect(cardRect.h).toBeCloseTo(40, 6);

  const worldPt = minimapToWorldPoint(30, 30, transform);
  expect(worldPt.x).toBeCloseTo(200, 6);
  expect(worldPt.y).toBeCloseTo(150, 6);
});

test("createMinimapTransform centers narrower axis inside minimap", () => {
  // Bounds 500x500 into inner 200x100 => scale = 0.2, content 100x100 => offsetX = 10 + 50 = 60
  const bounds = { x: 0, y: 0, w: 500, h: 500 };
  const transform = createMinimapTransform(bounds, { w: 220, h: 120 }, 10);
  expect(transform.scale).toBeCloseTo(0.2, 6);
  expect(transform.offsetX).toBeCloseTo(60, 6);
  expect(transform.offsetY).toBeCloseTo(10, 6);
});

test("viewFromMinimapPoint centers target world point in stage and preserves zoom", () => {
  const bounds = { x: 0, y: 0, w: 1000, h: 500 };
  const transform = createMinimapTransform(bounds, { w: 220, h: 120 }, 10);
  // Click at minimap (110, 60) => world (500, 250)
  const next = viewFromMinimapPoint(
    110,
    60,
    transform,
    { x: 0, y: 0, k: 1.5 },
    { w: 900, h: 600 },
  );
  // stageCenter (450, 300) = world (500, 250) * 1.5 + (x, y)
  expect(next.k).toBe(1.5);
  expect(next.x).toBeCloseTo(450 - 500 * 1.5, 6); // -300
  expect(next.y).toBeCloseTo(300 - 250 * 1.5, 6); // -75
});

test("isMinimapVisible hides on empty canvas or when collapsed", () => {
  expect(isMinimapVisible(0, false)).toBe(false);
  expect(isMinimapVisible(0, true)).toBe(false);
  expect(isMinimapVisible(3, true)).toBe(false);
  expect(isMinimapVisible(3, false)).toBe(true);
});

test("minimapCardOrder places groups before other cards", () => {
  const ordered = minimapCardOrder([
    { id: "img-1", kind: "image" },
    { id: "grp-1", kind: "group" },
    { id: "scr-1", kind: "script" },
  ]);
  expect(ordered.map((c) => c.id)).toEqual(["grp-1", "img-1", "scr-1"]);
});
