// 画布 (0.9.8): the pure parts of the rail's progress ring, tested without a
// window: three classes become one ring with equal weight, the hover lines, and
// when the ring or the tick shows.
import { test, expect } from "@playwright/test";
import {
  railMode,
  progressLines,
  ringFraction,
  ringPercent,
  type CanvasProgress,
} from "../src/canvas/progress";

const none = { done: 0, total: 0 };
const progress = (extra: Partial<CanvasProgress> = {}): CanvasProgress => ({
  state: "running",
  round: "r1",
  images: none,
  clips: none,
  films: { ...none, fraction: 0 },
  ...extra,
});

test("a round with one class is that class's fraction", () => {
  expect(
    ringFraction(progress({ images: { done: 12, total: 40 } })),
  ).toBeCloseTo(0.3);
  expect(ringFraction(progress({ clips: { done: 1, total: 4 } }))).toBeCloseTo(
    0.25,
  );
  expect(
    ringFraction(progress({ films: { done: 0, total: 1, fraction: 0.45 } })),
  ).toBeCloseTo(0.45);
});

test("three classes weigh the same, whatever their counts", () => {
  const p = progress({
    images: { done: 20, total: 40 }, // 0.5, forty of them
    clips: { done: 3, total: 4 }, // 0.75
    films: { done: 0, total: 1, fraction: 0.25 },
  });
  // (0.5 + 0.75 + 0.25) / 3 — not (20 + 3 + ...) / (40 + 4 + 1).
  expect(ringFraction(p)).toBeCloseTo(0.5);
  expect(ringPercent(p)).toBe(50);
});

test("a class with no work is left out, not counted as zero or whole", () => {
  const p = progress({
    images: { done: 40, total: 40 },
    clips: { done: 0, total: 20 },
  });
  expect(ringFraction(p)).toBeCloseTo(0.5);
});

test("nothing in the round is zero; everything finished is whole", () => {
  expect(ringFraction(progress())).toBe(0);
  expect(ringPercent(progress())).toBe(0);
  const all = progress({
    state: "done",
    images: { done: 40, total: 40 },
    clips: { done: 20, total: 20 },
    films: { done: 1, total: 1, fraction: 1 },
  });
  expect(ringFraction(all)).toBe(1);
  expect(ringPercent(all)).toBe(100);
});

test("odd numbers from the program stay inside the ring", () => {
  const p = progress({
    images: { done: 50, total: 40 },
    films: { done: 0, total: 1, fraction: -2 },
  });
  expect(ringFraction(p)).toBeCloseTo(0.5);
  expect(ringFraction(progress({ clips: { done: 1, total: 0 } }))).toBe(0);
});

test("the hover lines are one per class with work", () => {
  expect(
    progressLines(
      progress({
        images: { done: 12, total: 40 },
        clips: { done: 3, total: 20 },
        films: { done: 0, total: 1, fraction: 0.45 },
      }),
    ),
  ).toEqual([
    {
      key: "shell.canvasProgress.images",
      vars: { done: 12, total: 40 },
    },
    { key: "shell.canvasProgress.clips", vars: { done: 3, total: 20 } },
    { key: "shell.canvasProgress.film", vars: { percent: 45 } },
  ]);
  expect(progressLines(progress())).toEqual([]);
  expect(
    progressLines(progress({ clips: { done: 2, total: 5 } })).map((l) => l.key),
  ).toEqual(["shell.canvasProgress.clips"]);
});

test("films are averaged and a whole film says so", () => {
  expect(
    progressLines(
      progress({ films: { done: 1, total: 2, fraction: 0.625 } }),
    )[0],
  ).toEqual({ key: "shell.canvasProgress.film", vars: { percent: 63 } });
  expect(
    progressLines(progress({ films: { done: 2, total: 2, fraction: 1 } })),
  ).toEqual([{ key: "shell.canvasProgress.filmDone", vars: {} }]);
});

test("the ring shows while running, the tick once, then nothing", () => {
  expect(railMode(undefined, "")).toBe("hidden");
  expect(railMode(progress({ state: "idle", round: undefined }), "")).toBe(
    "hidden",
  );
  expect(railMode(progress(), "")).toBe("running");
  const done = progress({ state: "done", round: "r1" });
  expect(railMode(done, "")).toBe("done");
  // The page has shown the tick for r1: the program still reports it, no more tick.
  expect(railMode(done, "r1")).toBe("hidden");
  // The next round is shown again.
  expect(railMode(progress({ round: "r2" }), "r1")).toBe("running");
  expect(railMode(progress({ state: "done", round: "r2" }), "r1")).toBe("done");
});
