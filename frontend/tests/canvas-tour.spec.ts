// 画布 (0.9.6): the 新手指引 tour, tested without a window: when it starts, which
// of the four steps the canvas is at (decided by what the customer did, never by a
// "next" button), where the bubble goes and what is brought into view.
import { test, expect } from "@playwright/test";
import {
  TOUR_STEPS,
  bubbleSpot,
  revealView,
  tourOnOpen,
  tourProgress,
  type TourCard,
} from "../src/canvas/tour";

const script = (id: string, text = ""): TourCard => ({
  id,
  kind: "script",
  text,
});
const shot = (id: string, scriptID: string): TourCard => ({
  id,
  kind: "shot",
  scriptID,
});
const image = (id: string): TourCard => ({ id, kind: "image" });

test("the tour has four steps", () => {
  expect(TOUR_STEPS).toBe(4);
});

test("an empty canvas waits for the first 文字稿 card (step 1)", () => {
  expect(
    tourProgress({ cards: [], baseIds: [], scriptId: "", reached4: false }),
  ).toEqual({ step: 1, scriptId: "" });
});

test("a new 文字稿 card moves to step 2, and text on it to step 3", () => {
  const empty = tourProgress({
    cards: [script("s1")],
    baseIds: [],
    scriptId: "",
    reached4: false,
  });
  expect(empty).toEqual({ step: 2, scriptId: "s1" });
  const typed = tourProgress({
    cards: [script("s1", "海边的清晨。")],
    baseIds: [],
    scriptId: "s1",
    reached4: false,
  });
  expect(typed).toEqual({ step: 3, scriptId: "s1" });
});

test("blanks do not count as text", () => {
  const p = tourProgress({
    cards: [script("s1", "  \n ")],
    baseIds: [],
    scriptId: "s1",
    reached4: false,
  });
  expect(p.step).toBe(2);
});

test("shots of that script move to step 4; shots of another script do not", () => {
  const cards = [script("s1", "a。b。"), shot("k1", "s1"), shot("k2", "s1")];
  expect(
    tourProgress({ cards, baseIds: [], scriptId: "s1", reached4: false }).step,
  ).toBe(4);
  const other = [script("s1", "a。b。"), script("s2", "x"), shot("k1", "s2")];
  expect(
    tourProgress({
      cards: other,
      baseIds: [],
      scriptId: "s1",
      reached4: false,
    }).step,
  ).toBe(3);
});

test("step 4 stays once it was reached, even if the shots go away", () => {
  const p = tourProgress({
    cards: [script("s1", "a。")],
    baseIds: [],
    scriptId: "s1",
    reached4: true,
  });
  expect(p.step).toBe(4);
});

test("pictures put on the canvas do not count as the 文字稿 card", () => {
  const p = tourProgress({
    cards: [image("i1")],
    baseIds: [],
    scriptId: "",
    reached4: false,
  });
  expect(p).toEqual({ step: 1, scriptId: "" });
});

test("on a canvas that already has cards only a new 文字稿 card starts the walk", () => {
  const cards = [script("old", "text"), shot("k", "old"), image("i")];
  expect(
    tourProgress({
      cards,
      baseIds: ["old", "k", "i"],
      scriptId: "",
      reached4: false,
    }),
  ).toEqual({ step: 1, scriptId: "" });
  expect(
    tourProgress({
      cards: [...cards, script("new")],
      baseIds: ["old", "k", "i"],
      scriptId: "",
      reached4: false,
    }),
  ).toEqual({ step: 2, scriptId: "new" });
});

test("the card the walk follows going away sends it back to step 1", () => {
  const p = tourProgress({
    cards: [],
    baseIds: [],
    scriptId: "s1",
    reached4: false,
  });
  expect(p).toEqual({ step: 1, scriptId: "" });
});

test("the tour starts on an empty canvas when the core says show", () => {
  expect(tourOnOpen({ show: true, emptyAtOpen: true, remembered: false })).toBe(
    "start",
  );
  expect(
    tourOnOpen({ show: false, emptyAtOpen: true, remembered: false }),
  ).toBeNull();
});

test("a canvas with content does not start it, however the switch stands", () => {
  expect(
    tourOnOpen({ show: true, emptyAtOpen: false, remembered: false }),
  ).toBeNull();
});

test("coming back to a walk that was going on continues it without counting again", () => {
  expect(
    tourOnOpen({ show: false, emptyAtOpen: false, remembered: true }),
  ).toBe("resume");
  expect(tourOnOpen({ show: true, emptyAtOpen: true, remembered: true })).toBe(
    "resume",
  );
});

const stage = { w: 1000, h: 600 };
const bubble = { w: 300, h: 120 };

test("the bubble goes under the target when there is room", () => {
  const target = { x: 300, y: 200, w: 240, h: 150 };
  expect(bubbleSpot(target, stage, bubble, ["below", "above"])).toEqual({
    x: 300,
    y: 200 + 150 + 12,
  });
});

test("the bubble goes above when there is no room below", () => {
  const target = { x: 300, y: 400, w: 240, h: 150 };
  expect(bubbleSpot(target, stage, bubble, ["below", "above"])).toEqual({
    x: 300,
    y: 400 - 12 - 120,
  });
});

test("the bubble goes beside the target when above and below are taken", () => {
  const tall = { x: 100, y: 10, w: 240, h: 580 };
  const spot = bubbleSpot(tall, stage, bubble, ["below", "above", "right"]);
  expect(spot.x).toBe(100 + 240 + 12);
});

test("the bubble always stays inside the stage", () => {
  const target = { x: 900, y: 580, w: 200, h: 100 };
  const spot = bubbleSpot(target, stage, bubble, ["below", "right", "left"]);
  expect(spot.x).toBeGreaterThanOrEqual(0);
  expect(spot.y).toBeGreaterThanOrEqual(0);
  expect(spot.x + bubble.w).toBeLessThanOrEqual(stage.w);
  expect(spot.y + bubble.h).toBeLessThanOrEqual(stage.h);
});

test("a card that is in view (with its bubble room) leaves the view alone", () => {
  const view = { x: 0, y: 0, k: 1 };
  const card = { x: 100, y: 50, w: 300, h: 300 };
  expect(revealView(view, stage, card, { pad: 24, below: 140 })).toEqual(view);
});

test("a card off to the right is brought into view without changing the zoom", () => {
  const view = { x: 0, y: 0, k: 1 };
  const card = { x: 1200, y: 50, w: 300, h: 300 };
  const next = revealView(view, stage, card, { pad: 24, below: 140 });
  expect(next.k).toBe(1);
  const left = card.x * next.k + next.x;
  expect(left).toBeGreaterThanOrEqual(24);
  expect(left + card.w * next.k).toBeLessThanOrEqual(stage.w - 24);
});

test("a card cut off at the bottom leaves room for the bubble under it", () => {
  const view = { x: 0, y: 0, k: 1 };
  const card = { x: 100, y: 300, w: 300, h: 400 };
  const next = revealView(view, stage, card, { pad: 24, below: 140 });
  const bottom = (card.y + card.h) * next.k + next.y;
  expect(bottom + 140).toBeLessThanOrEqual(stage.h - 24 + 0.5);
  expect(card.y * next.k + next.y).toBeGreaterThanOrEqual(24 - 0.5);
});

test("a card too big for the stage zooms out until it fits", () => {
  const view = { x: 0, y: 0, k: 1 };
  const card = { x: 0, y: 0, w: 1400, h: 1200 };
  const next = revealView(view, stage, card, { pad: 24, below: 140 });
  expect(next.k).toBeLessThan(1);
  expect(card.w * next.k).toBeLessThanOrEqual(stage.w - 48 + 0.5);
  expect(card.h * next.k + 140).toBeLessThanOrEqual(stage.h - 48 + 0.5);
});
