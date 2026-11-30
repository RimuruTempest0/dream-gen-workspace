// 画布 (0.9.6): what the next step of a 文字稿 card is, tested without a window.
// The card (and, in ticket 05, the 成片 card) shows only what this says: which of
// 文字稿 → 镜头 → 出图 → 片段 → 成片 are done, the one main button, or why there is
// none and where to go.
import { test, expect } from "@playwright/test";
import type {
  CanvasFilmCard,
  CanvasScriptCard,
  CanvasShotCard,
} from "../src/api";
import {
  STEP_KEYS,
  needsPick,
  nextStepOf,
  scriptNextStep,
  type NextStepInput,
} from "../src/canvas/nextStep";

const script = (text = "海边的清晨。风很大。"): CanvasScriptCard => ({
  id: "s1",
  kind: "script",
  x: 0,
  y: 0,
  w: 380,
  h: 400,
  text,
});
const shot = (i: number, extra: Partial<CanvasShotCard> = {}): CanvasShotCard =>
  ({
    id: `h${i}`,
    kind: "shot",
    x: 0,
    y: 0,
    w: 340,
    h: 600,
    scriptID: "s1",
    order: i,
    narration: `旁白${i}`,
    visual: `画面${i}`,
    seconds: 4,
    ...extra,
  }) as CanvasShotCard;
// A shot with two pictures, the second one picked.
const drawn = (i: number, extra: Partial<CanvasShotCard> = {}) =>
  shot(i, { candidates: [`a${i}`, `b${i}`], chosen: `b${i}`, ...extra });
const clipped = (i: number, extra: Partial<CanvasShotCard> = {}) =>
  drawn(i, { clips: [`c${i}`], ...extra });

const all = { llm: true, image: true, video: true };
const input = (extra: Partial<NextStepInput> = {}): NextStepInput => ({
  script: script(),
  shots: [],
  stale: false,
  splitting: false,
  makingImages: new Set(),
  makingClips: new Set(),
  filmCard: false,
  filmMade: false,
  models: all,
  ...extra,
});
const done = (r: ReturnType<typeof nextStepOf>) =>
  r.steps.filter((s) => s.done).map((s) => s.key);

test("the progress is 文字稿, 镜头, 出图, 片段, 成片 in that order", () => {
  expect(STEP_KEYS).toEqual(["script", "shots", "images", "clips", "film"]);
  expect(nextStepOf(input()).steps.map((s) => s.key)).toEqual([...STEP_KEYS]);
});

test("without any text the main button is 写文字稿, and no model is asked for", () => {
  const r = nextStepOf(
    input({
      script: script("  \n "),
      models: { llm: false, image: false, video: false },
    }),
  );
  expect(r.main).toEqual({ kind: "action", action: "write", missing: [] });
  expect(done(r)).toEqual([]);
  expect(r.current).toBe("script");
});

test("with text and no shots the main button is 拆成镜头", () => {
  const r = nextStepOf(input());
  expect(r.main).toEqual({ kind: "action", action: "split", missing: [] });
  expect(done(r)).toEqual(["script"]);
  expect(r.current).toBe("shots");
});

test("splitting without a 语言模型 is blocked, with a way to the 语言模型 tab", () => {
  const r = nextStepOf(input({ models: { ...all, llm: false } }));
  expect(r.main).toEqual({ kind: "blocked", reason: "model", model: "llm" });
});

test("while a split runs the card says so and offers no button", () => {
  const r = nextStepOf(input({ splitting: true, shots: [shot(1)] }));
  expect(r.main).toEqual({ kind: "busy", what: "split" });
  expect(done(r)).toEqual(["script"]);
});

test("with shots and no pictures the main button is 为全部镜头出图, naming the shots without one", () => {
  const r = nextStepOf(input({ shots: [shot(1), shot(2), shot(3)] }));
  expect(r.main).toEqual({
    kind: "action",
    action: "draw",
    missing: [1, 2, 3],
  });
  expect(done(r)).toEqual(["script", "shots"]);
  expect(r.current).toBe("images");
  // Some are drawn: the button is the same, the list is the ones left.
  const some = nextStepOf(
    input({ shots: [drawn(1), shot(2), drawn(3)], models: all }),
  );
  expect(some.main).toEqual({ kind: "action", action: "draw", missing: [2] });
});

test("drawing without an 图片模型 is blocked, with a way to the 图片模型 tab", () => {
  const r = nextStepOf(
    input({ shots: [shot(1)], models: { ...all, image: false } }),
  );
  expect(r.main).toEqual({ kind: "blocked", reason: "model", model: "image" });
});

test("while the pictures of a shot are being made the card waits", () => {
  const r = nextStepOf(
    input({
      shots: [drawn(1), shot(2), shot(3)],
      makingImages: new Set(["h2", "h3"]),
    }),
  );
  expect(r.main).toEqual({ kind: "busy", what: "images" });
  expect(r.current).toBe("images");
});

test("pictures that are not picked yet block the way on, naming the shots", () => {
  const r = nextStepOf(
    input({
      shots: [
        drawn(1),
        shot(2, { candidates: ["a2", "b2"] }),
        shot(3, { candidates: ["a3", "b3"] }),
      ],
    }),
  );
  expect(r.main).toEqual({ kind: "blocked", reason: "pick", shots: [2, 3] });
  expect(done(r)).toEqual(["script", "shots"]);
});

test("a shot with only one picture has nothing to pick", () => {
  expect(needsPick(shot(1, { candidates: ["a"] }))).toBe(false);
  expect(needsPick(shot(1))).toBe(false);
  expect(needsPick(shot(1, { candidates: ["a", "b"] }))).toBe(true);
  expect(needsPick(shot(1, { candidates: ["a", "b"], chosen: "a" }))).toBe(
    false,
  );
  // A pick that is no longer among the pictures is no pick.
  expect(needsPick(shot(1, { candidates: ["a", "b"], chosen: "z" }))).toBe(
    true,
  );
  const r = nextStepOf(
    input({ shots: [shot(1, { candidates: ["a"] }), drawn(2)] }),
  );
  expect(r.main).toMatchObject({ kind: "action", action: "clips" });
});

test("with every shot picked the main button is 为全部镜头生成片段, naming the shots without one", () => {
  const r = nextStepOf(input({ shots: [drawn(1), drawn(2)] }));
  expect(r.main).toEqual({ kind: "action", action: "clips", missing: [1, 2] });
  expect(done(r)).toEqual(["script", "shots", "images"]);
  expect(r.current).toBe("clips");
  const some = nextStepOf(input({ shots: [clipped(1), drawn(2), clipped(3)] }));
  expect(some.main).toEqual({ kind: "action", action: "clips", missing: [2] });
});

test("making clips without a 视频模型 is blocked, with a way to the 视频模型 tab", () => {
  const r = nextStepOf(
    input({ shots: [drawn(1)], models: { ...all, video: false } }),
  );
  expect(r.main).toEqual({ kind: "blocked", reason: "model", model: "video" });
});

test("while clips are being made the card waits", () => {
  const r = nextStepOf(
    input({ shots: [clipped(1), drawn(2)], makingClips: new Set(["h2"]) }),
  );
  expect(r.main).toEqual({ kind: "busy", what: "clips" });
  expect(r.current).toBe("clips");
});

test("with every clip there the main button goes to the 成片, and to the card when there is one", () => {
  const shots = [clipped(1), clipped(2)];
  const first = nextStepOf(input({ shots }));
  expect(first.main).toEqual({
    kind: "action",
    action: "film",
    missing: [],
    hasCard: false,
  });
  expect(done(first)).toEqual(["script", "shots", "images", "clips"]);
  expect(first.current).toBe("film");
  const card = nextStepOf(input({ shots, filmCard: true }));
  expect(card.main).toMatchObject({ action: "film", hasCard: true });
  expect(card.current).toBe("film");
  // A film that is made completes the progress; the button still goes to it.
  const made = nextStepOf(input({ shots, filmCard: true, filmMade: true }));
  expect(done(made)).toEqual([...STEP_KEYS]);
  expect(made.current).toBeNull();
  expect(made.main).toMatchObject({ action: "film", hasCard: true });
});

test("the film button needs no model", () => {
  const r = nextStepOf(
    input({
      shots: [clipped(1)],
      models: { llm: false, image: false, video: false },
    }),
  );
  expect(r.main).toMatchObject({ kind: "action", action: "film" });
});

test("a text changed after the split takes the progress back to 镜头", () => {
  const shots = [clipped(1), clipped(2)];
  const r = nextStepOf(
    input({ shots, stale: true, filmCard: true, filmMade: true }),
  );
  expect(done(r)).toEqual(["script"]);
  expect(r.current).toBe("shots");
  expect(r.main).toEqual({ kind: "action", action: "split", missing: [] });
  // And with no 语言模型 it says so.
  const blocked = nextStepOf(
    input({ shots, stale: true, models: { ...all, llm: false } }),
  );
  expect(blocked.main).toEqual({
    kind: "blocked",
    reason: "model",
    model: "llm",
  });
});

test("a text emptied after the split is 写文字稿 again", () => {
  const r = nextStepOf(
    input({ script: script(""), shots: [drawn(1)], stale: true }),
  );
  expect(r.main).toEqual({ kind: "action", action: "write", missing: [] });
  expect(done(r)).toEqual([]);
});

test("shots are named by their number, in order, whatever order they arrive in", () => {
  const r = nextStepOf(input({ shots: [shot(3), shot(1), shot(2)] }));
  expect(r.main).toMatchObject({ missing: [1, 2, 3] });
});

test("the next step of a script is worked out from the cards of the canvas, ignoring other scripts' cards", () => {
  const other = shot(1, { id: "o1", scriptID: "s2" });
  const filmCard: CanvasFilmCard = {
    id: "f1",
    kind: "film",
    x: 0,
    y: 0,
    w: 380,
    h: 640,
    scriptID: "s1",
  };
  const ctx = {
    stale: false,
    splitting: false,
    makingImages: new Set<string>(),
    makingClips: new Set<string>(),
    filmMade: false,
    models: all,
  };
  const cards = [script(), other, clipped(1), clipped(2)];
  const first = scriptNextStep(cards, script(), ctx);
  expect(first.main).toMatchObject({ action: "film", hasCard: false });
  const withCard = scriptNextStep([...cards, filmCard], script(), ctx);
  expect(withCard.main).toMatchObject({ action: "film", hasCard: true });
  // The other script's shot has nothing drawn: it does not hold this one back.
  expect(done(withCard)).toEqual(["script", "shots", "images", "clips"]);
});

test("a shot that already has a clip counts as picked, so a canvas from 0.9.5 is not stuck at 还没挑图", () => {
  // 0.9.5 never wrote the pick: it made the clip from the first picture.
  const old = (i: number, extra: Partial<CanvasShotCard> = {}) =>
    shot(i, { candidates: [`a${i}`, `b${i}`], ...extra });
  expect(needsPick(old(1))).toBe(true);
  expect(needsPick(old(1, { clips: ["c1"] }))).toBe(false);
  // A request in flight (or whose result is unknown) used a picture too.
  expect(needsPick(old(1, { clipRequests: ["r1"] }))).toBe(false);
  const r = nextStepOf(
    input({
      shots: [old(1, { clips: ["c1"] }), old(2, { clips: ["c2"] })],
      filmCard: true,
    }),
  );
  expect(done(r)).toEqual(["script", "shots", "images", "clips"]);
  expect(r.current).toBe("film");
  expect(r.main).toMatchObject({ action: "film", hasCard: true });
  // A shot with neither a pick nor a clip is still waiting for one.
  const mixed = nextStepOf(
    input({ shots: [old(1, { clips: ["c1"] }), old(2)] }),
  );
  expect(mixed.main).toEqual({ kind: "blocked", reason: "pick", shots: [2] });
});
