// 画布 (0.9.6): the 新手指引 tour, the pure part. Four steps lead the customer to
// a first 文字稿 and its shots; a step is done when the customer has done what it
// asks (a card on the canvas, text on it, shots under it), never by a "next"
// button, so the step is worked out from the cards. Whether the tour shows at
// all, and how starts are counted, is the Go core's call (see onboarding.ts).
import { clampZoom, type Rect, type Size, type View } from "./geometry";

/** 1 点文字稿入口, 2 写下文字, 3 拆成镜头, 4 看进度与主按钮. */
export const TOUR_STEPS = 4;
export type TourStep = 1 | 2 | 3 | 4;

/** The part of a card the tour looks at (a canvas card has all of it). */
export type TourCard = {
  id: string;
  kind: string;
  text?: string;
  scriptID?: string;
};

export type TourInput = {
  cards: readonly TourCard[];
  /** The ids of the cards that were on the canvas when the walk began. */
  baseIds: readonly string[];
  /** The 文字稿 card the walk follows ("" until one is put on the canvas). */
  scriptId: string;
  /** Step 4 was reached: it stays until the customer ends it. */
  reached4: boolean;
};

/**
 * Which step the canvas is at, and which 文字稿 card the walk follows. The card
 * is the first script that was not on the canvas when the walk began; when it
 * goes away the walk is back at step 1.
 */
export function tourProgress(input: TourInput): {
  step: TourStep;
  scriptId: string;
} {
  const old = new Set(input.baseIds);
  let card = input.cards.find(
    (c) => c.kind === "script" && c.id === input.scriptId,
  );
  card ??= input.cards.find((c) => c.kind === "script" && !old.has(c.id));
  if (!card) return { step: 1, scriptId: "" };
  const shots = input.cards.some(
    (c) => c.kind === "shot" && c.scriptID === card.id,
  );
  const step: TourStep =
    shots || (input.reached4 && card.id === input.scriptId)
      ? 4
      : (card.text ?? "").trim()
        ? 3
        : 2;
  return { step, scriptId: card.id };
}

/**
 * What to do when a canvas opens: "start" a new walk (the core says show and
 * the canvas is empty), "resume" one that was going on (the customer left for
 * the settings and came back: no new count), or nothing.
 */
export function tourOnOpen(o: {
  show: boolean;
  emptyAtOpen: boolean;
  remembered: boolean;
}): "start" | "resume" | null {
  if (o.remembered) return "resume";
  return o.show && o.emptyAtOpen ? "start" : null;
}

/** A walk in progress, kept while the page is left and opened again. */
export type TourMemory = {
  /** Walked again from the "?" menu: nothing is counted, no switch changes. */
  replay: boolean;
  baseIds: string[];
  scriptId: string;
  reached4: boolean;
};
const memory = new Map<string, TourMemory>();
export const tourMemory = {
  get: (canvasId: string) => memory.get(canvasId),
  set: (canvasId: string, m: TourMemory) => void memory.set(canvasId, m),
  clear: (canvasId: string) => void memory.delete(canvasId),
};

/** The bubble's size in pixels (the style sheet uses the same width). */
export const TOUR_BUBBLE: Size = { w: 320, h: 150 };
const EDGE = 8;
const GAP = 12;

export type Side = "below" | "above" | "right" | "left";

/**
 * Where the bubble's top left goes (stage pixels): on the first side of the
 * target where it fits whole; with none, the first side asked for, pushed back
 * inside the stage. The bubble is aligned with the target's start and never
 * leaves the stage.
 */
export function bubbleSpot(
  target: Rect,
  stage: Size,
  bubble: Size,
  order: readonly Side[],
): { x: number; y: number } {
  const at = (side: Side) => {
    switch (side) {
      case "below":
        return { x: target.x, y: target.y + target.h + GAP };
      case "above":
        return { x: target.x, y: target.y - GAP - bubble.h };
      case "right":
        return { x: target.x + target.w + GAP, y: target.y };
      default:
        return { x: target.x - GAP - bubble.w, y: target.y };
    }
  };
  const fits = (side: Side, p: { x: number; y: number }) =>
    side === "below" || side === "above"
      ? p.y >= EDGE && p.y + bubble.h <= stage.h - EDGE
      : p.x >= EDGE && p.x + bubble.w <= stage.w - EDGE;
  const side = order.find((s) => fits(s, at(s))) ?? order[0] ?? "below";
  const p = at(side);
  const pin = (v: number, size: number, room: number) =>
    Math.max(EDGE, Math.min(v, room - size - EDGE));
  return { x: pin(p.x, bubble.w, stage.w), y: pin(p.y, bubble.h, stage.h) };
}

/**
 * The view that shows `rect` whole, with `pad` pixels around it and `below`
 * pixels of room under it (for the bubble). A view that already does is
 * returned as it is; otherwise the view slides the least it must, and zooms out
 * (never in) only when the card does not fit at the current zoom.
 */
export function revealView(
  view: View,
  size: Size,
  rect: Rect,
  room: { pad: number; below: number },
): View {
  const { pad, below } = room;
  if (size.w <= 0 || size.h <= 0) return view;
  const fitsAt = (k: number) =>
    rect.w * k <= size.w - 2 * pad && rect.h * k + below <= size.h - 2 * pad;
  if (!fitsAt(view.k)) {
    const k = clampZoom(
      Math.min(
        (size.w - 2 * pad) / rect.w,
        (size.h - 2 * pad - below) / rect.h,
        view.k,
      ),
    );
    const top = (size.h - (rect.h * k + below)) / 2;
    return {
      k,
      x: size.w / 2 - (rect.x + rect.w / 2) * k,
      y: top - rect.y * k,
    };
  }
  const k = view.k;
  const left = rect.x * k + view.x;
  const right = left + rect.w * k;
  const top = rect.y * k + view.y;
  const bottom = top + rect.h * k + below;
  const slide = (lo: number, hi: number, min: number, max: number) =>
    lo < min ? min - lo : hi > max ? max - hi : 0;
  const dx = slide(left, right, pad, size.w - pad);
  const dy = slide(top, bottom, pad, size.h - pad);
  return dx === 0 && dy === 0
    ? view
    : { ...view, x: view.x + dx, y: view.y + dy };
}
