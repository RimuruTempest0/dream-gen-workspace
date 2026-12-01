// 画布缩放平滑 (0.9.8): the pure maths of the zoom glide, tested without a
// window. The mouse wheel, the buttons, the keys and the percentage glide for
// about 150 ms; a trackpad pinch and a slide do not.
import { test, expect } from "@playwright/test";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  ZOOM_MS,
  animateView,
  easeOut,
  gridStep,
  gridStyle,
  isPinch,
  pushZoom,
  viewTransform,
  zoomAround,
  zoomDuration,
  type View,
} from "../src/canvas/geometry";

const worldAt = (v: View, p: { x: number; y: number }) => ({
  x: (p.x - v.x) / v.k,
  y: (p.y - v.y) / v.k,
});

test("a glide starts at the start view and ends exactly on the target", () => {
  const from: View = { x: 120, y: -40, k: 1 };
  const to = zoomAround(from, 2.5, 500, 300);
  expect(animateView(from, to, 0)).toEqual(from);
  expect(animateView(from, to, ZOOM_MS)).toEqual(to);
  // Past the end it stays on the target; before the start, on the start.
  expect(animateView(from, to, ZOOM_MS * 3)).toEqual(to);
  expect(animateView(from, to, -20)).toEqual(from);
  // It takes about 150 ms.
  expect(ZOOM_MS).toBe(150);
});

test("the glide eases out: fast first, slow at the end, never going back", () => {
  expect(easeOut(0)).toBe(0);
  expect(easeOut(1)).toBe(1);
  // Past the halfway of the movement already at the halfway of the time.
  expect(easeOut(0.5)).toBeGreaterThan(0.75);
  let last = -1;
  for (let i = 0; i <= 30; i++) {
    const e = easeOut(i / 30);
    expect(e).toBeGreaterThanOrEqual(last);
    last = e;
  }
  const from: View = { x: 0, y: 0, k: 1 };
  const to = zoomAround(from, 3, 400, 250);
  const quarter = animateView(from, to, ZOOM_MS / 4).k;
  const half = animateView(from, to, ZOOM_MS / 2).k;
  expect(quarter).toBeGreaterThan(1);
  expect(half).toBeGreaterThan(quarter);
  // Zoom is felt as a ratio: past half of it at half the time, short of the end.
  expect(Math.log(half)).toBeGreaterThan(Math.log(3) / 2);
  expect(half).toBeLessThan(3);
});

test("the point under the anchor does not move during the glide", () => {
  const from: View = { x: 120, y: -40, k: 1.3 };
  for (const [k, cx, cy] of [
    [3.1, 500, 300],
    [0.2, 40, 700],
    [1, 0, 0],
  ]) {
    const to = zoomAround(from, k, cx, cy);
    const w = worldAt(from, { x: cx, y: cy });
    for (const ms of [0, 10, 37, 75, 120, 150]) {
      const v = animateView(from, to, ms);
      expect(w.x * v.k + v.x).toBeCloseTo(cx, 6);
      expect(w.y * v.k + v.y).toBeCloseTo(cy, 6);
    }
  }
});

test("a glide to the same zoom is a plain pan, and any target is reached", () => {
  const from: View = { x: 0, y: 0, k: 2 };
  const to: View = { x: 100, y: -60, k: 2 };
  const mid = animateView(from, to, ZOOM_MS / 2);
  expect(mid.k).toBe(2);
  expect(mid.x).toBeGreaterThan(50);
  expect(mid.x).toBeLessThan(100);
  expect(mid.y / mid.x).toBeCloseTo(-0.6, 10);
  // A fit-all target: zoom and place both change; the end is exact.
  const fit: View = { x: 333, y: 21, k: 0.4 };
  expect(animateView(from, fit, ZOOM_MS)).toEqual(fit);
  const half = animateView(from, fit, ZOOM_MS / 2);
  expect(half.k).toBeLessThan(2);
  expect(half.k).toBeGreaterThan(0.4);
});

test("a wheel step during a glide pushes the target on and goes on from where the view is", () => {
  const from: View = { x: 50, y: 30, k: 1 };
  const cursor = { x: 420, y: 260 };
  // First notch: the target comes from the view itself.
  const first = pushZoom(from, from, 1.16, cursor.x, cursor.y);
  expect(first.k).toBeCloseTo(1.16, 10);
  // 60 ms in, a second notch at the same spot.
  const now = animateView(from, first, 60);
  const second = pushZoom(now, first, 1.16, cursor.x, cursor.y);
  // The target moved on from the old target (1.16 x 1.16), not from the view.
  expect(second.k).toBeCloseTo(1.16 * 1.16, 10);
  // The new glide begins on the view the customer sees: no jump.
  expect(animateView(now, second, 0)).toEqual(now);
  // And the content under the cursor stays under it all the way.
  const w = worldAt(now, cursor);
  for (const ms of [0, 30, 90, 150]) {
    const v = animateView(now, second, ms);
    expect(w.x * v.k + v.x).toBeCloseTo(cursor.x, 6);
    expect(w.y * v.k + v.y).toBeCloseTo(cursor.y, 6);
  }
  // A notch the other way turns the target back.
  expect(pushZoom(now, first, 1 / 1.16, cursor.x, cursor.y).k).toBeCloseTo(
    1,
    10,
  );
});

test("a pushed target stops at the zoom limits", () => {
  const v: View = { x: 0, y: 0, k: 3.9 };
  const t = pushZoom(v, v, 2, 100, 100);
  expect(t.k).toBe(MAX_ZOOM);
  expect(pushZoom(t, t, 2, 100, 100)).toEqual(t);
  const low: View = { x: 0, y: 0, k: 0.11 };
  expect(pushZoom(low, low, 0.1, 5, 5).k).toBe(MIN_ZOOM);
});

test("with reduced motion the view goes straight to the target", () => {
  expect(zoomDuration(false)).toBe(ZOOM_MS);
  expect(zoomDuration(true)).toBe(0);
  const from: View = { x: 0, y: 0, k: 1 };
  const to = zoomAround(from, 2, 100, 100);
  expect(animateView(from, to, 0, zoomDuration(true))).toEqual(to);
  expect(animateView(from, to, 5, 0)).toEqual(to);
});

test("only a trackpad pinch skips the glide", () => {
  // Ctrl with small pixel steps: a pinch.
  expect(isPinch(-4, 0, true)).toBe(true);
  expect(isPinch(39, 0, true)).toBe(true);
  // A mouse notch with Ctrl, in pixels or lines, glides like the plain wheel.
  expect(isPinch(-100, 0, true)).toBe(false);
  expect(isPinch(-3, 1, true)).toBe(false);
  // Without Ctrl it is never a pinch.
  expect(isPinch(-4, 0, false)).toBe(false);
  expect(isPinch(-100, 0, false)).toBe(false);
});

test("the layer and the dots behind it are put where the view says", () => {
  const v: View = { x: -120.5, y: 40, k: 0.5 };
  expect(viewTransform(v)).toBe("translate(-120.5px, 40px) scale(0.5)");
  // The dots are 32 units apart, 16 pixels at 50 %, and start half a step back.
  expect(gridStep(0.5)).toBe(32);
  expect(gridStyle(v)).toEqual({
    backgroundSize: "16px 16px",
    backgroundPosition: "-128.5px 32px",
  });
  // Zoomed far out the dots get coarser: never closer than 14 pixels.
  expect(gridStep(1)).toBe(32);
  expect(gridStep(0.25)).toBe(128);
  expect(gridStep(MIN_ZOOM)).toBe(512);
  expect(gridStep(MIN_ZOOM) * MIN_ZOOM).toBeGreaterThanOrEqual(14);
});
