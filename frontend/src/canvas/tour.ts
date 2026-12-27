// 画布 (0.9.6): the 新手指引 tour, the pure part. Four steps lead the customer to
// a first 文字稿 and its shots; a step is done when the customer has done what it
// asks (a card on the canvas, text on it, shots under it), never by a "next"
// button, so the step is worked out from the cards. Whether the tour shows at
// all, and how starts are counted, is the Go core's call (see onboarding.ts).
import { clampZoom, type Rect, type Size, type View } from "./geometry";

/** 1 点文字稿入口, 2 写下文字, 3 拆成镜头, 4 看第 ③ 步与“下一步”那行. */
export const TOUR_STEPS = 4;
export type TourStep = 1 | 2 | 3 | 4;

/** The part of a card the tour looks at (a canvas card has all of it). */
export type TourCard = {
  id: string;
  kind: string;
  text?: string;
  scriptID?: string;
};

/** The walk moves on from step 2 when the customer has typed nothing for this long (milliseconds). */
export const TOUR_QUIET_MS = 1500;

export type TourInput = {
  cards: readonly TourCard[];
  /** The ids of the cards that were on the canvas when the walk began. */
  baseIds: readonly string[];
  /** The 文字稿 card the walk follows ("" until one is put on the canvas). */
  scriptId: string;
  /**
   * The 文字稿 card whose text the customer is typing in right now ("" when
   * none, or when they stopped for TOUR_QUIET_MS, left the box or used the
   * sample): step 2 does not end under their hands.
   */
  typingId?: string;
  /** Step 3 was shown and the text is still there: a correction does not take the walk back. */
  reached3?: boolean;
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
  const written =
    !!(card.text ?? "").trim() &&
    (input.typingId !== card.id || !!input.reached3);
  const step: TourStep =
    shots || (input.reached4 && card.id === input.scriptId)
      ? 4
      : written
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

/**
 * What the walk keeps of where the canvas is now (the followed card, whether
 * step 3 or 4 was reached). The same object comes back when nothing changed.
 */
export function tourRemember(
  walk: TourMemory,
  now: { step: TourStep; scriptId: string },
): TourMemory {
  const reached4 = now.step === 4 ? true : now.scriptId ? walk.reached4 : false;
  const reached3 =
    now.step === 3 ? true : now.step === 4 ? walk.reached3 : false;
  return walk.scriptId === now.scriptId &&
    walk.reached3 === reached3 &&
    walk.reached4 === reached4
    ? walk
    : { ...walk, scriptId: now.scriptId, reached3, reached4 };
}

/** A walk in progress, kept while the page is left and opened again. */
export type TourMemory = {
  /** Walked again from the "?" menu: nothing is counted, no switch changes. */
  replay: boolean;
  baseIds: string[];
  scriptId: string;
  reached3: boolean;
  reached4: boolean;
};
const memory = new Map<string, TourMemory>();
export const tourMemory = {
  get: (canvasId: string) => memory.get(canvasId),
  set: (canvasId: string, m: TourMemory) => void memory.set(canvasId, m),
  clear: (canvasId: string) => void memory.delete(canvasId),
};

/** The bubble's size in pixels (the style sheet uses the same width). */
export const TOUR_BUBBLE: Size = { w: 320, h: 190 };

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
  return bringView(view, size, rect, room);
}

/** The room left between a card and what lies over a corner of the window. */
const BESIDE = 12;

/**
 * Like revealView, but the zoom is never changed: on each axis the view slides
 * the least that shows `rect` whole with `pad` around it and `below` under it.
 * A rect too large for that room starts at the pad (its left or top edge).
 * Where it would end under `over` (the minimap, in window pixels) it goes
 * beside or above it, whichever is nearer and has the room. The same object
 * comes back when nothing has to move.
 */
export function bringView(
  view: View,
  size: Size,
  rect: Rect,
  room: { pad: number; below: number },
  over?: Rect,
): View {
  const { pad, below } = room;
  if (size.w <= 0 || size.h <= 0) return view;
  const k = view.k;
  const left = rect.x * k + view.x;
  const right = left + rect.w * k;
  const top = rect.y * k + view.y;
  const bottom = top + rect.h * k + below;
  const slide = (lo: number, hi: number, min: number, max: number) =>
    lo < min || hi - lo > max - min ? min - lo : hi > max ? max - hi : 0;
  let dx = slide(left, right, pad, size.w - pad);
  let dy = slide(top, bottom, pad, size.h - pad);
  if (
    over &&
    right + dx > over.x &&
    left + dx < over.x + over.w &&
    top + dy + rect.h * k > over.y &&
    top + dy < over.y + over.h
  ) {
    const aside = over.x - BESIDE - (right + dx);
    const above = over.y - BESIDE - (top + dy + rect.h * k);
    const fitsAside = left + dx + aside >= pad;
    const fitsAbove = top + dy + above >= pad;
    if (fitsAbove && (!fitsAside || above > aside)) dy += above;
    else if (fitsAside) dx += aside;
  }
  return dx === 0 && dy === 0
    ? view
    : { ...view, x: view.x + dx, y: view.y + dy };
}
