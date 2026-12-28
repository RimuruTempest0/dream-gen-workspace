// The sun and moon in the top-left corner as numbers (0.9.22): the two states,
// the way from one to the other, and what is drawn of them.
import { test, expect } from "@playwright/test";
import {
  blend,
  leanState,
  markShape,
  restState,
  timing,
  transition,
  type MarkState,
} from "../src/themeMarkShape";

const steps = Array.from({ length: 101 }, (_, i) => i / 100);
const values = (s: MarkState) => [s.phase, s.radius, s.turn, ...s.rays];
const toLight = (p: number) => transition("dark", "light", p);
const toDark = (p: number) => transition("light", "dark", p);
const distance = (x: number, y: number) => Math.hypot(x - 14, y - 14);

test("暗 is the moon and 明 the sun", () => {
  expect(restState("dark")).toMatchObject({
    phase: 0.36,
    radius: 12.5,
    rays: [0, 0, 0, 0, 0, 0, 0, 0],
  });
  expect(restState("light")).toEqual({
    phase: -1,
    radius: 6.5,
    rays: [1, 1, 1, 1, 1, 1, 1, 1],
    turn: 0,
  });
  expect(markShape(restState("dark")).rays.filter(Boolean)).toHaveLength(0);
  const sun = markShape(restState("light"));
  expect(sun.radius).toBe(6.5);
  // Eight strokes from 9.25 to 12.5, every 45 degrees from 12 o'clock.
  expect(sun.rays).toHaveLength(8);
  sun.rays.forEach((ray, k) => {
    expect(ray).not.toBeNull();
    expect(distance(ray!.x1, ray!.y1)).toBeCloseTo(9.25, 2);
    expect(distance(ray!.x2, ray!.y2)).toBeCloseTo(12.5, 2);
    const angle = Math.atan2(ray!.x2 - 14, 14 - ray!.y2) * (180 / Math.PI);
    expect((angle + 360) % 360).toBeCloseTo(k * 45, 1);
  });
});

test("a change starts and ends on its two states", () => {
  for (const [from, to] of [
    ["dark", "light"],
    ["light", "dark"],
  ] as const) {
    expect(transition(from, to, 0)).toEqual(restState(from));
    expect(transition(from, to, 1)).toEqual(restState(to));
  }
});

test("every value moves one way only", () => {
  for (const move of [toLight, toDark]) {
    const first = values(move(0));
    const last = values(move(1));
    let before = first;
    for (const p of steps) {
      const now = values(move(p));
      now.forEach((v, i) => {
        const way = Math.sign(last[i] - first[i]);
        expect((v - before[i]) * way).toBeGreaterThanOrEqual(0);
      });
      before = now;
    }
  }
});

test("the rays come out one after another and go back in the other order", () => {
  for (const p of steps) {
    const out = toLight(p).rays;
    const back = toDark(p).rays;
    for (let k = 1; k < 8; k++) {
      // Clockwise from the top: a ray never leads the one before it.
      expect(out[k]).toBeLessThanOrEqual(out[k - 1]);
      // Going back, the last to come out is the first to go.
      expect(back[k]).toBeLessThanOrEqual(back[k - 1]);
    }
  }
  // They are staggered, and the last is complete only when the movement ends.
  const half = toLight(0.5).rays;
  expect(half[0]).toBeGreaterThan(half[4]);
  expect(half[7]).toBe(0);
  expect(toLight(0.99).rays[7]).toBeLessThan(1);
  expect(toDark(0.01).rays[7]).toBeLessThan(1);
  expect(toDark(0.01).rays[6]).toBe(1);
});

test("the two directions are mirror images", () => {
  const out = timing("light");
  const back = timing("dark");
  const spans = (t: typeof out) => [t.phase, t.radius, t.turn, ...t.rays];
  spans(out).forEach(([start, end], i) => {
    expect(spans(back)[i][0]).toBeCloseTo(1 - end, 6);
    expect(spans(back)[i][1]).toBeCloseTo(1 - start, 6);
  });
  // So a part that rests in a state at one moment of the way there rests in it
  // at the mirrored moment of the way back.
  const sun = values(restState("light"));
  const moon = values(restState("dark"));
  for (let i = 0; i < 200; i++) {
    const p = (i + 0.5) / 200;
    const a = values(toDark(p));
    const b = values(toLight(1 - p));
    a.forEach((v, n) => {
      expect(v === sun[n]).toBe(b[n] === sun[n]);
      expect(v === moon[n]).toBe(b[n] === moon[n]);
    });
  }
});

test("a ray that is all but drawn back fades instead of leaving a speck", () => {
  const at = (out: number) =>
    markShape({ ...restState("light"), rays: Array<number>(8).fill(out) })
      .rays[0];
  expect(at(0)).toBeNull();
  expect(at(1)!.opacity).toBe(1);
  expect(at(0.8)!.opacity).toBe(1);
  // A tenth of 3.25 units.
  expect(at(0.1)!.opacity).toBeCloseTo(0.325, 3);
});

test("no ray reaches past the moon's ring and nothing is NaN", () => {
  for (const move of [toLight, toDark]) {
    for (const p of steps) {
      const state = move(p);
      for (const v of values(state)) expect(Number.isFinite(v)).toBe(true);
      const shape = markShape(state);
      expect(`${shape.lit}${shape.shade}`).not.toContain("NaN");
      expect(Number.isFinite(shape.radius)).toBe(true);
      for (const ray of shape.rays) {
        if (!ray) continue;
        for (const v of Object.values(ray))
          expect(Number.isFinite(v)).toBe(true);
        expect(distance(ray.x2, ray.y2)).toBeLessThanOrEqual(12.501);
        // Nor into the disc's ring, also while the disc is still large.
        expect(distance(ray.x1, ray.y1)).toBeGreaterThan(state.radius + 2.7);
      }
    }
  }
});

test("a change in mid-movement starts from where the mark is", () => {
  for (const p of [0.1, 0.25, 0.5, 0.75]) {
    for (const [there, back] of [
      ["light", "dark"],
      ["dark", "light"],
    ] as const) {
      const at = transition(back, there, p);
      expect(transition(at, back, 0)).toEqual(at);
      expect(transition(at, back, 1)).toEqual(restState(back));
      // It moves at once: no stretch at the front in which nothing happens.
      expect(transition(at, back, 0.03)).not.toEqual(at);
    }
  }
});

test("under the pointer the mark leans towards where a click would take it", () => {
  const moon = leanState("dark");
  expect(moon.phase).toBeCloseTo(0.22, 6);
  expect(moon).toMatchObject({ radius: 12.5, rays: restState("dark").rays });
  const sun = leanState("light");
  expect(sun.phase).toBeCloseTo(-0.86, 6);
  expect(sun.turn).toBe(-22.5);
  // The rays draw in by a fifth of their length.
  const ray = markShape(sun).rays[0]!;
  expect(distance(ray.x2, ray.y2) - distance(ray.x1, ray.y1)).toBeCloseTo(
    0.8 * 3.25,
    2,
  );
  expect(blend(restState("light"), sun, 0)).toEqual(restState("light"));
  expect(blend(restState("light"), sun, 1)).toEqual(sun);
  // A click from the leaned mark goes on from there.
  expect(transition(sun, "dark", 0)).toEqual(sun);
  expect(transition(sun, "dark", 1)).toEqual(restState("dark"));
});
