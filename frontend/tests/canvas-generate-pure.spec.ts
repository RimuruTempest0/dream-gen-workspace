// 生成图片 (0.9.8): the pure parts, tested without a window: where the places for
// the pictures go (they keep clear of every card and of the places of other
// requests), and how the pictures that arrive become cards in those places.
import { test, expect } from "@playwright/test";
import type { CanvasCard, CanvasGeneration, ShotImageState } from "../src/api";
import { intersects, visibleRect, type Rect } from "../src/canvas/geometry";
import {
  MAX_GENERATION_COUNT,
  mergeGenerations,
  openSlots,
  pendingGenerationIds,
  reserveSlots,
  slotSize,
} from "../src/canvas/generate";

const card = (id: string, x: number, y: number, w = 300, h = 400): CanvasCard =>
  ({ id, kind: "image", x, y, w, h, assetID: `asset-${id}` }) as CanvasCard;
const view = { x: 0, y: 0, k: 1 };
const area = { w: 1200, h: 800 };
const rectOf = (s: { x: number; y: number; w: number; h: number }): Rect => s;

test("a place has the proportions of the size the service is asked for", () => {
  const tall = slotSize("1024x1792", 400);
  expect(tall.h).toBe(400);
  expect(tall.w / tall.h).toBeCloseTo(1024 / 1792, 1);
  const wide = slotSize("1792x1024", 400);
  expect(wide.w).toBe(400);
  expect(wide.h / wide.w).toBeCloseTo(1024 / 1792, 1);
  const unknown = slotSize("auto", 300);
  expect(unknown).toEqual({ w: 300, h: 300 });
});

test("places are kept near the middle of the view, one for each picture", () => {
  const slots = reserveSlots({
    count: 3,
    size: "1024x1024",
    view,
    area,
    cards: [],
    generations: [],
  });
  expect(slots).toHaveLength(3);
  const sight = visibleRect(view, area);
  for (const s of slots) {
    expect(intersects(rectOf(s), sight)).toBe(true);
    expect(s.w).toBeGreaterThan(0);
    expect(s.h).toBeGreaterThan(0);
  }
  // Not on top of each other.
  for (let i = 0; i < slots.length; i++)
    for (let j = i + 1; j < slots.length; j++)
      expect(intersects(rectOf(slots[i]), rectOf(slots[j]))).toBe(false);
});

test("places keep clear of the cards that are there", () => {
  // A wall of cards over the middle of the view.
  const cards = [card("a", 300, 150, 600, 500), card("b", 100, 100, 200, 200)];
  const slots = reserveSlots({
    count: 4,
    size: "1024x1536",
    view,
    area,
    cards,
    generations: [],
  });
  for (const s of slots)
    for (const c of cards) expect(intersects(rectOf(s), c)).toBe(false);
});

test("places keep clear of the places another request holds", () => {
  const first = reserveSlots({
    count: 2,
    size: "1024x1024",
    view,
    area,
    cards: [],
    generations: [],
  });
  const other: CanvasGeneration = {
    id: "g1",
    prompt: "x",
    count: 2,
    ratio: "1:1",
    slots: first,
  };
  const second = reserveSlots({
    count: 2,
    size: "1024x1024",
    view,
    area,
    cards: [],
    generations: [other],
  });
  for (const s of second)
    for (const f of first) expect(intersects(rectOf(s), f)).toBe(false);
});

test("a place that was filled is free again for the next request", () => {
  const first = reserveSlots({
    count: 1,
    size: "1024x1024",
    view,
    area,
    cards: [],
    generations: [],
  });
  const done: CanvasGeneration = {
    id: "g1",
    prompt: "x",
    count: 1,
    ratio: "1:1",
    slots: first,
    placed: ["asset-1"],
  };
  // The picture is a card there now; the place is a card's, so it is still kept clear.
  const second = reserveSlots({
    count: 1,
    size: "1024x1024",
    view,
    area,
    cards: [card("made", first[0].x, first[0].y, first[0].w, first[0].h)],
    generations: [done],
  });
  expect(intersects(rectOf(second[0]), rectOf(first[0]))).toBe(false);
  expect(openSlots(done)).toEqual([]);
});

test("one request holds at most as many pictures as the queue draws at once", () => {
  expect(MAX_GENERATION_COUNT).toBe(20);
});

const gen = (
  id: string,
  count: number,
  placed: string[] = [],
): CanvasGeneration => ({
  id,
  prompt: "海边",
  count,
  ratio: "9:16",
  slots: Array.from({ length: count }, (_, i) => ({
    x: i * 400,
    y: 0,
    w: 300,
    h: 500,
  })),
  placed,
});
const state = (
  requestID: string,
  s: ShotImageState["state"],
  assetIDs: string[] = [],
  extra: Partial<ShotImageState> = {},
): ShotImageState => ({ requestID, state: s, assetIDs, failed: 0, ...extra });
const quiet = { sending: new Set<string>(), unsent: () => false };
let n = 0;
const newID = () => `card-${++n}`;
const merge = (
  gens: CanvasGeneration[],
  states: ShotImageState[],
  cards: CanvasCard[] = [],
  guard = quiet,
) =>
  mergeGenerations(
    cards,
    gens,
    new Map(states.map((s) => [s.requestID, s])),
    guard,
    newID,
  );

test("a picture that arrives becomes a card in the next place, the others keep waiting", () => {
  const g = gen("g1", 3);
  const r = merge([g], [state("g1", "waiting", ["a1"])]);
  expect(r.made).toHaveLength(1);
  expect(r.made[0]).toMatchObject({
    kind: "image",
    assetID: "a1",
    x: 0,
    y: 0,
    w: 300,
    h: 500,
  });
  expect(r.generations).toHaveLength(1);
  expect(r.generations[0].placed).toEqual(["a1"]);
  expect(openSlots(r.generations[0])).toHaveLength(2);
  // The same answer again puts nothing on twice.
  const again = merge(r.generations, [state("g1", "waiting", ["a1"])]);
  expect(again.made).toHaveLength(0);
  expect(again.generations).toBe(r.generations);
  // The next picture takes the next place.
  const next = merge(r.generations, [state("g1", "waiting", ["a1", "a2"])]);
  expect(next.made).toHaveLength(1);
  expect(next.made[0]).toMatchObject({ assetID: "a2", x: 400 });
});

test("when all are there the request is over, and places never filled are given up", () => {
  const g = gen("g1", 3);
  const r = merge([g], [state("g1", "done", ["a1", "a2"], { failed: 1 })]);
  expect(r.made.map((c) => c.assetID)).toEqual(["a1", "a2"]);
  expect(r.generations).toEqual([]);
  expect(r.lost).toEqual([]);
  expect(pendingGenerationIds(r.generations)).toEqual([]);
});

test("a request that failed is over and says why", () => {
  const r = merge(
    [gen("g1", 2)],
    [state("g1", "failed", [], { error: "余额不足" })],
  );
  expect(r.generations).toEqual([]);
  expect(r.lost).toEqual([{ id: "g1", error: "余额不足", unsent: false }]);
});

test("a request nothing is known of is kept, and one never sent goes only when it is believed", () => {
  const g = gen("g1", 2);
  expect(merge([g], []).generations).toEqual([g]);
  expect(merge([g], [state("g1", "unsent")]).generations).toEqual([g]);
  const sending = { sending: new Set(["g1"]), unsent: () => true };
  expect(merge([g], [state("g1", "unsent")], [], sending).generations).toEqual([
    g,
  ]);
  const believed = { sending: new Set<string>(), unsent: () => true };
  const r = merge([g], [state("g1", "unsent")], [], believed);
  expect(r.generations).toEqual([]);
  expect(r.lost).toEqual([{ id: "g1", error: "", unsent: true }]);
});

test("a full canvas takes no more cards, the pictures stay in 作品与素材", () => {
  const cards = Array.from({ length: 2000 }, (_, i) => card(`c${i}`, i, 0));
  const r = merge([gen("g1", 2)], [state("g1", "done", ["a1", "a2"])], cards);
  expect(r.made).toHaveLength(0);
  expect(r.cut).toBe(2);
  expect(r.generations).toEqual([]);
});

test("the pending requests are the ones still on the canvas", () => {
  expect(pendingGenerationIds([gen("g1", 1), gen("g2", 1)])).toEqual([
    "g1",
    "g2",
  ]);
});
