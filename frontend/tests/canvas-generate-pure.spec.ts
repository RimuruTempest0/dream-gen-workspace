// 生成图片 (0.9.8): the pure parts, tested without a window: where the places for
// the pictures go (they keep clear of every card and of the places of other
// requests), and how the pictures that arrive become cards in those places.
import { test, expect } from "@playwright/test";
import type { CanvasCard, CanvasGeneration, ShotImageState } from "../src/api";
import { intersects, visibleRect, type Rect } from "../src/canvas/geometry";
import {
  generationProblem,
  MAX_GENERATION_COUNT,
  MAX_GENERATION_PROMPT,
  MAX_GENERATIONS,
  mergeGenerations,
  openSlots,
  pendingGenerationIds,
  reserveSlots,
  retryCount,
  reuseSlots,
  slotSize,
  stillGenerating,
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

test("with a canvas point, the places are kept round it", () => {
  const slots = reserveSlots({
    count: 2,
    size: "1024x1024",
    view,
    area,
    at: { x: 3000, y: 2000 },
    cards: [],
    generations: [],
  });
  expect(slots).toEqual([
    { x: 2688, y: 1850, w: 300, h: 300 },
    { x: 3012, y: 1850, w: 300, h: 300 },
  ]);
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

test("the limits of a request are the program's (maxGenerationCount, maxGenerationRunes, maxCanvasGenerations in canvas_generate.go)", () => {
  // One request holds at most as many pictures as the queue draws at once.
  expect(MAX_GENERATION_COUNT).toBe(20);
  expect(MAX_GENERATION_PROMPT).toBe(2000);
  expect(MAX_GENERATIONS).toBe(20);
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

test("when all are there the request is over", () => {
  const g = gen("g1", 2);
  const r = merge([g], [state("g1", "done", ["a1", "a2"])]);
  expect(r.made.map((c) => (c.kind === "image" ? c.assetID : ""))).toEqual([
    "a1",
    "a2",
  ]);
  expect(r.generations).toEqual([]);
  expect(pendingGenerationIds(r.generations)).toEqual([]);
});

test("a request that failed stays on the canvas, to be retried or ignored", () => {
  const list = [gen("g1", 2)];
  const r = merge(list, [state("g1", "failed", [], { error: "余额不足" })]);
  expect(r.generations).toBe(list); // nothing changed: the same list
  expect(r.made).toEqual([]);
});

test("a request nothing is known of is kept, and one never sent is kept and told apart once it is believed", () => {
  const g = gen("g1", 2);
  expect(merge([g], []).generations).toEqual([g]);
  expect(merge([g], [state("g1", "unsent")]).generations).toEqual([g]);
  const sending = { sending: new Set(["g1"]), unsent: () => true };
  const r0 = merge([g], [state("g1", "unsent")], [], sending);
  expect(r0.generations).toEqual([g]);
  expect(r0.unsent).toEqual([]);
  const believed = { sending: new Set<string>(), unsent: () => true };
  const r = merge([g], [state("g1", "unsent")], [], believed);
  expect(r.generations).toEqual([g]);
  expect(r.unsent).toEqual(["g1"]);
  expect(merge([g], [state("g1", "unsent")]).unsent).toEqual([]);
});

test("images that came when others did not: the places of the ones that did not stay, to be retried or ignored", () => {
  const done = state("g1", "done", ["a1"], {
    failed: 2,
    error: "内容审核没通过",
  });
  const r = merge([gen("g1", 3)], [done]);
  expect(r.made).toHaveLength(1);
  expect(r.generations).toHaveLength(1);
  expect(r.generations[0].placed).toEqual(["a1"]);
  expect(openSlots(r.generations[0])).toHaveLength(2);
  // A retry asks for just the missing images, into the same places.
  expect(retryCount(r.generations[0])).toBe(2);
  expect(reuseSlots(r.generations[0], 2, "9:16")).toEqual(
    r.generations[0].slots.slice(1),
  );
  // Asked again, nothing is put on twice and the list stays as it is.
  const again = merge(r.generations, [done]);
  expect(again.made).toEqual([]);
  expect(again.generations).toBe(r.generations);
  // A request whose pictures all came is over.
  const whole = merge([gen("g2", 2)], [state("g2", "done", ["a1", "a2"])]);
  expect(whole.generations).toEqual([]);
});

test("a request that is done with no failure gives up the places no picture came for", () => {
  const r = merge([gen("g1", 3)], [state("g1", "done", ["a1"])]);
  expect(r.made).toHaveLength(1);
  expect(r.generations).toEqual([]);
});

test("what is wrong with a request that is not going on", () => {
  expect(generationProblem(undefined, false)).toBeNull();
  expect(generationProblem(state("g", "waiting"), false)).toBeNull();
  expect(generationProblem(state("g", "done", ["a"]), false)).toBeNull();
  // Done, but some of the images did not come: the places left say why.
  expect(
    generationProblem(
      state("g", "done", ["a"], { failed: 2, error: "内容审核没通过" }),
      false,
    ),
  ).toEqual({ kind: "short", failed: 2, error: "内容审核没通过" });
  expect(
    generationProblem(state("g", "failed", [], { error: "余额不足" }), false),
  ).toEqual({ kind: "failed", error: "余额不足" });
  expect(generationProblem(state("g", "failed"), false)).toEqual({
    kind: "failed",
    error: "",
  });
  // Never sent: only once it is believed (the first answers may come too early).
  expect(generationProblem(state("g", "unsent"), false)).toBeNull();
  expect(generationProblem(state("g", "unsent"), true)).toEqual({
    kind: "unsent",
  });
  // Held back (for example when the program was closed): still waiting, but not going on.
  expect(
    generationProblem(
      state("g", "waiting", [], { paused: "退出时暂停" }),
      false,
    ),
  ).toEqual({ kind: "paused", reason: "退出时暂停" });
});

test("a picture is being made until it arrives or something is wrong with its request", () => {
  const made = (
    states: ShotImageState[],
    unsent: string[] = [],
    g = gen("g", 2),
  ) =>
    stillGenerating([g], new Map(states.map((s) => [s.requestID, s])), unsent);
  // Just sent, nothing known of it yet; then waiting, with one picture here.
  expect(made([])).toBe(true);
  expect(made([state("g", "waiting")])).toBe(true);
  expect(made([state("g", "waiting", ["a1"])], [], gen("g", 2, ["a1"]))).toBe(
    true,
  );
  expect(made([state("g", "failed")])).toBe(false);
  expect(made([state("g", "done", ["a1"], { failed: 1 })])).toBe(false);
  expect(made([state("g", "waiting", [], { paused: "退出时暂停" })])).toBe(
    false,
  );
  // "unsent" is the answer too while the request is on its way: it counts
  // until it is believed.
  expect(made([state("g", "unsent")])).toBe(true);
  expect(made([state("g", "unsent")], ["g"])).toBe(false);
  // Every place taken, or no request at all.
  expect(made([], [], gen("g", 1, ["a1"]))).toBe(false);
  expect(stillGenerating([], new Map(), [])).toBe(false);
  // One that stands still does not hide one that goes on.
  expect(
    stillGenerating(
      [gen("x", 1), gen("g", 1)],
      new Map([["x", state("x", "failed")]]),
      [],
    ),
  ).toBe(true);
});

test("a retry takes the same places when it asks for as many images in the same ratio", () => {
  const g = gen("g1", 3);
  expect(retryCount(g)).toBe(3);
  expect(reuseSlots(g, 3, "9:16")).toEqual(g.slots);
  expect(reuseSlots(g, 2, "9:16")).toBeNull();
  expect(reuseSlots(g, 3, "16:9")).toBeNull();
  // Pictures that already came are cards: only the places still open are drawn again.
  const part = gen("g1", 3, ["a1"]);
  expect(retryCount(part)).toBe(2);
  expect(reuseSlots(part, 2, "9:16")).toEqual(part.slots.slice(1));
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
