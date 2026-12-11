// 画布 (0.9.13): the stepped 文字稿 card, tested without a window. Which step is
// open (the one the customer chose with 改, else the current one), which steps can
// be opened, and the two small facts the one-line summaries are made of.
import { test, expect } from "@playwright/test";
import type { CanvasScriptCard, CanvasShotCard } from "../src/api";
import type { NextStep, StepKey } from "../src/canvas/nextStep";
import { STEP_KEYS, nextStepOf } from "../src/canvas/nextStep";
import {
  canOpen,
  failedOf,
  nextLineOf,
  openStepOf,
  rhythmOf,
  scriptHead,
  stepStateOf,
  toggleChoice,
} from "../src/canvas/stepCard";

/** The answer of the next-step module, as far as the card reads it: the steps up to `doneTo` are done. */
const way = (doneTo: number): NextStep =>
  ({
    steps: STEP_KEYS.map((key, n) => ({
      key,
      done: n < doneTo,
      summary: null,
    })),
    current: STEP_KEYS[doneTo] ?? null,
  }) as NextStep;

test("a step is done, the current one, or not its turn yet", () => {
  const next = way(2);
  expect(STEP_KEYS.map((k) => stepStateOf(next, k))).toEqual([
    "done",
    "done",
    "current",
    "todo",
    "todo",
    "todo",
  ]);
});

test("the current step is the open one, until the customer chooses a step that is done", () => {
  const next = way(2);
  expect(openStepOf(next, null)).toBe("look");
  expect(openStepOf(next, { key: "script", current: "look" })).toBe("script");
  // Only one step is open at a time: the choice replaces the current step.
  expect(openStepOf(next, { key: "shots", current: "look" })).toBe("shots");
});

test("a choice is forgotten when the current step changes", () => {
  const choice = { key: "script" as StepKey, current: "shots" as StepKey };
  expect(openStepOf(way(1), choice)).toBe("script");
  // The program went on (the split came out): the new current step opens by itself.
  expect(openStepOf(way(2), choice)).toBe("look");
  // And back again (the text was changed): the choice made then is not the one now.
  expect(openStepOf(way(1), { key: "script", current: "look" })).toBe("shots");
});

test("a step that is not its turn yet cannot be opened, not even by a choice", () => {
  const next = way(1);
  expect(canOpen(next, "script")).toBe(true);
  expect(canOpen(next, "shots")).toBe(true);
  expect(canOpen(next, "look")).toBe(false);
  expect(openStepOf(next, { key: "film", current: "shots" })).toBe("shots");
});

test("when every step is done the last one is open, with the way to the film", () => {
  const next = way(6);
  expect(next.current).toBeNull();
  expect(openStepOf(next, null)).toBe("film");
  expect(openStepOf(next, { key: "images", current: null })).toBe("images");
  expect(STEP_KEYS.every((k) => canOpen(next, k))).toBe(true);
});

test("改 on a step opens it; on the open one it closes it again, back to the current step", () => {
  const next = way(2);
  let choice = toggleChoice(next, null, "script");
  expect(choice).toEqual({ key: "script", current: "look" });
  expect(openStepOf(next, choice)).toBe("script");
  // Another 改 moves the opening, it does not add one.
  choice = toggleChoice(next, choice, "shots");
  expect(openStepOf(next, choice)).toBe("shots");
  // The same 改 again puts it back.
  choice = toggleChoice(next, choice, "shots");
  expect(choice).toBeNull();
  expect(openStepOf(next, choice)).toBe("look");
  // The current step, shut while a choice is open, opens again with its own button.
  choice = toggleChoice(next, { key: "script", current: "look" }, "look");
  expect(openStepOf(next, choice)).toBe("look");
  // A step that is not its turn changes nothing.
  expect(toggleChoice(next, null, "film")).toBeNull();
  expect(
    toggleChoice(next, { key: "script", current: "look" }, "film"),
  ).toEqual({ key: "script", current: "look" });
});

test("the first words of a text: the first few characters, whole characters, on one line", () => {
  expect(scriptHead("清晨的海边，风很轻。她沿着沙滩慢慢走。", 8)).toBe(
    "清晨的海边，风很",
  );
  // A short text is all of it.
  expect(scriptHead("你好", 8)).toBe("你好");
  // Line breaks and runs of spaces are one space; the ends are trimmed.
  expect(scriptHead("  第一行\n\n第二行  ", 20)).toBe("第一行 第二行");
  // An emoji is one character, not two halves.
  expect(scriptHead("😀😀😀😀", 2)).toBe("😀😀");
  expect(scriptHead("", 8)).toBe("");
});

test("the rhythm line: the number asked for, else what the pace is expected to make", () => {
  const text = "海边的清晨。风很大。她走在沙滩上。海鸥飞过。浪花拍岸。";
  // A number asked for is the answer.
  expect(rhythmOf(text, "moderate", 3)).toEqual({ kind: "count", count: 3 });
  // A number the text cannot be cut into is moved to the nearest that can.
  const moved = rhythmOf(text, "moderate", 99);
  expect(moved?.kind).toBe("count");
  expect((moved as { count: number }).count).toBeLessThan(99);
  // Otherwise the estimate of the pace: a range, or one number when both ends are.
  const est = rhythmOf(text, "moderate", 0);
  expect(est && est.kind !== "count").toBe(true);
  const range = rhythmOf("一二三四五六七八九十。".repeat(30), "compact", 0);
  expect(range).not.toBeNull();
  // No text, no line.
  expect(rhythmOf("  ", "moderate", 0)).toBeNull();
});

test("the rhythm line follows the pace: a slower pace is not more shots than a quicker one", () => {
  const text = "这是一个很长的故事。".repeat(40);
  const hi = (pace: "compact" | "moderate" | "relaxed") => {
    const r = rhythmOf(text, pace, 0);
    if (!r || r.kind === "count") throw new Error("a range was expected");
    return r.kind === "one" ? r.count : r.hi;
  };
  expect(hi("compact")).toBeGreaterThanOrEqual(hi("moderate"));
  expect(hi("moderate")).toBeGreaterThanOrEqual(hi("relaxed"));
});

// What the 下一步 line says: it is made from the answer of the next-step module and
// the shots that are there, not from the card.
const scriptCard = (): CanvasScriptCard => ({
  id: "s1",
  kind: "script",
  x: 0,
  y: 0,
  w: 380,
  h: 448,
  text: "海边的清晨。风很大。",
});
const shotCard = (i: number, extra: Partial<CanvasShotCard> = {}) =>
  ({
    id: `h${i}`,
    kind: "shot",
    x: 0,
    y: 0,
    w: 340,
    h: 600,
    scriptID: "s1",
    order: i,
    narration: "旁白",
    visual: "画面",
    seconds: 4,
    ...extra,
  }) as CanvasShotCard;
const nextFor = (
  shots: CanvasShotCard[],
  extra: Partial<Parameters<typeof nextStepOf>[0]> = {},
) =>
  nextStepOf({
    script: scriptCard(),
    shots,
    stale: false,
    splitting: false,
    makingImages: new Set(),
    makingClips: new Set(),
    filmCard: false,
    filmMade: false,
    models: { llm: true, image: true, video: true },
    ...extra,
  });
const four = [1, 2, 3, 4].map((i) => shotCard(i));
const withImages = (i: number) =>
  shotCard(i, { candidates: [`a${i}`, `b${i}`], chosen: `a${i}` });

test("the 下一步 line of 出图 names the shots and the candidates each, with the time one picture usually takes (to 10 seconds under 90 seconds)", () => {
  const line = nextLineOf(nextFor(four, { imageMs: 41_000 }), 4);
  expect(line).toEqual({
    kind: "images",
    shots: 4,
    per: 2,
    time: { unit: "seconds", n: 40 },
  });
  // From 90 seconds on, to minutes.
  expect(nextLineOf(nextFor(four, { imageMs: 125_000 }), 4)).toMatchObject({
    time: { unit: "minutes", n: 2 },
  });
});

test("the 下一步 line of 出图 writes no time without a record, and none that is made up", () => {
  for (const imageMs of [undefined, null, 0])
    expect(nextLineOf(nextFor(four, { imageMs }), 4)).toEqual({
      kind: "images",
      shots: 4,
      per: 2,
      time: null,
    });
});

test("the 下一步 line of 出图 counts the shots that still have no picture", () => {
  const shots = [withImages(1), withImages(2), shotCard(3), shotCard(4)];
  expect(nextLineOf(nextFor(shots, { imageMs: 30_000 }), 4)).toMatchObject({
    kind: "images",
    shots: 2,
  });
});

test("the 下一步 line of 生成片段 is the fixed saying, with no number of its own", () => {
  const shots = [1, 2].map(withImages);
  expect(nextLineOf(nextFor(shots, { imageMs: 41_000 }), 2)).toEqual({
    kind: "clips",
  });
});

test("there is no 下一步 line where there is no button, nor an estimate: the split, the film, work under way, a missing model, a pick to make", () => {
  // No shots yet: the split has no estimate.
  expect(nextLineOf(nextFor([]), 0)).toBeNull();
  // Under way.
  expect(
    nextLineOf(nextFor(four, { makingImages: new Set(["h1"]) }), 4),
  ).toBeNull();
  expect(nextLineOf(nextFor([], { splitting: true }), 0)).toBeNull();
  // A model is missing: the link stands in the button's place.
  expect(
    nextLineOf(
      nextFor(four, { models: { llm: true, image: false, video: true } }),
      4,
    ),
  ).toBeNull();
  // Shots with pictures and no pick.
  const unpicked = [1, 2].map((i) =>
    shotCard(i, { candidates: [`a${i}`, `b${i}`] }),
  );
  expect(nextLineOf(nextFor(unpicked), 2)).toBeNull();
  // The film: no estimate.
  const clipped = [1, 2].map((i) => ({
    ...withImages(i),
    clips: [`c${i}`],
  }));
  expect(nextLineOf(nextFor(clipped, { filmCard: true }), 2)).toBeNull();
});

test("the failed shots are written in the step they belong to: pictures in the step the way is at while it draws, clips in 生成片段, in the order of the shots", () => {
  const failedImages = new Set(["h4", "h2"]);
  // 出图 is under way, or waits for another round: the step the way is at names them.
  expect(failedOf(nextFor(four, { failedImages }))).toEqual({
    kind: "images",
    shots: [2, 4],
  });
  const some = [withImages(1), shotCard(2), withImages(3), shotCard(4)];
  expect(failedOf(nextFor(some, { failedImages: new Set(["h4"]) }))).toEqual({
    kind: "images",
    shots: [4],
  });
  // Clips: in 生成片段.
  const drawn = [1, 2, 3].map(withImages);
  expect(
    failedOf(nextFor(drawn, { failedClips: new Set(["h3", "h1"]) })),
  ).toEqual({ kind: "clips", shots: [1, 3] });
  // A failure of the other kind is not written here.
  expect(failedOf(nextFor(drawn, { failedImages }))).toBeNull();
  expect(failedOf(nextFor(four, { failedClips: new Set(["h1"]) }))).toBeNull();
  // Nothing failed, nothing is said.
  expect(failedOf(nextFor(four))).toBeNull();
});
