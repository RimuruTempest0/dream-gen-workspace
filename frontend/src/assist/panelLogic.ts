// Pure rules of the assistant's panel and pointer (0.9.18): what Enter means in
// the composer, the size of a message, what an approval card answers, when the
// list follows new messages, where the pointer may go and how long it takes, and
// how the view brings cards into sight. Nothing here touches the page.
import { ASSIST_LIMITS, type AssistItem, type AssistPhase } from "./contract";
import {
  boundsOf,
  focusView,
  visibleRect,
  type Rect,
  type Size,
  type View,
} from "../canvas/geometry";

/** The panel: docked beside the canvas, or over its right edge. */
export const PANEL_DOCKED = 380;
export const PANEL_OVER = 340;
/** Window widths below this overlay the panel instead of docking it. */
export const OVERLAY_QUERY = "(max-width: 1099.98px)";
/** With less than this left beside an overlaid panel, the zoom controls and the
 * minimap do not fit beside the toolbar: they go to the top. */
export const OVERLAY_ROOM = 480;

/** What the panel leaves of the stage. `area`: the part in sight, where the
 * canvas lays out its controls and moves its view to. `aside`: the panel lies
 * over the stage, so the controls step aside; `tight`: so little is left that
 * they have to stack. */
export function freeStage(
  stage: Size,
  open: boolean,
  overlay: boolean,
): { area: Size; aside: boolean; tight: boolean } {
  if (!open || !overlay) return { area: stage, aside: false, tight: false };
  const area = { w: Math.max(0, stage.w - PANEL_OVER), h: stage.h };
  return { area, aside: true, tight: area.w < OVERLAY_ROOM };
}

/** What changed for those who agreed to the words before the first turn when
 * those did not say it, each told once: the key in localStorage and the line,
 * the older first. */
const NOTICES = [
  { key: "assist-history-told", line: "assist.history.notice" },
  { key: "assist-frames-told", line: "assist.frames.notice" },
] as const;
export type Notice = (typeof NOTICES)[number];

/** Those the person has not been told. */
export const untoldNotices = (told: (key: string) => boolean): Notice[] =>
  NOTICES.filter((notice) => !told(notice.key));

/** The keys that are written once they have read them, or agreed to the words
 * as they are now. */
export const noticeKeys: string[] = NOTICES.map((notice) => notice.key);

/** Enter sends; Shift + Enter is a new line; while an input method is composing
 * (Chinese, Japanese, Korean) Enter only confirms the candidate. */
export function sendsOnKey(e: {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  isComposing: boolean;
  keyCode: number;
}): boolean {
  if (e.key !== "Enter") return false;
  if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
  // 229: the key an input method swallowed (Safari and some IMEs report only it).
  return !e.isComposing && e.keyCode !== 229;
}

/** At most the longest message, counted in characters as the program does. */
export function clampMessage(text: string): string {
  if (text.length <= ASSIST_LIMITS.message) return text;
  const chars = [...text];
  return chars.length <= ASSIST_LIMITS.message
    ? text
    : chars.slice(0, ASSIST_LIMITS.message).join("");
}

export const messageLength = (text: string) => [...text].length;

/** What an approval card answers with: the question's own first option for yes
 * and second for no when the session gave them, else "yes" and "". */
export function approvalAnswer(
  item: Extract<AssistItem, { kind: "question" }>,
  allow: boolean,
): string {
  return allow ? (item.options[0] ?? "yes") : (item.options[1] ?? "");
}

/** Whether an answered approval said yes. */
export function approved(
  item: Extract<AssistItem, { kind: "question" }>,
): boolean {
  return item.answer === approvalAnswer(item, true);
}

/** The list follows new messages while it is scrolled (nearly) to the end. */
export function atEnd(el: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}): boolean {
  return el.scrollHeight - el.clientHeight - el.scrollTop <= 32;
}

/** A turn that can be paused is one that is working. */
export const canPause = (phase: AssistPhase, busy: boolean) =>
  busy && phase !== "paused";

// ---- the pointer ------------------------------------------------------------

export type Point = { x: number; y: number };

/** Room kept between the pointer and the edge of the stage: the tip may come
 * close to the left and top, the badge below and to the right of it must fit. */
export const POINTER_MARGIN = { left: 6, top: 6, right: 44, bottom: 44 };

/** A point kept inside the stage: what is aimed at out of view makes the pointer
 * wait at the nearest edge. */
export function clampPoint(p: Point, size: Size): Point {
  const m = POINTER_MARGIN;
  return {
    x: Math.min(Math.max(p.x, m.left), Math.max(m.left, size.w - m.right)),
    y: Math.min(Math.max(p.y, m.top), Math.max(m.top, size.h - m.bottom)),
  };
}

/** How long a glide over this distance takes (ms): longer for farther, within
 * limits, calm enough to be followed. Every act waits for the arrival, so the
 * far end is kept under a second. Its curve is motion.glide (tokens.ts). */
export function glideMs(distance: number): number {
  if (distance < 2) return 0;
  return Math.round(Math.min(900, Math.max(360, 300 + distance * 0.5)));
}

/** The largest the pointer's words get (assist.css): three lines. */
export const INTENT_MAX: Size = { w: 260, h: 62 };
/** Where they start beside the tip: right of the "AI" mark or left of the tip,
 * and how far down; and the room kept to the stage's edge. */
export const INTENT_AT = { right: 44, left: 8, down: 17 };
export const WORDS_MARGIN = 8;

/** Which side of the pointer its words go, so that they stay on the stage.
 * `box` is what the words measure. */
export function intentSide(p: Point, size: Size, box: Size = INTENT_MAX) {
  return {
    left: p.x + INTENT_AT.right + box.w > size.w - WORDS_MARGIN,
    up: p.y + INTENT_AT.down + box.h > size.h - WORDS_MARGIN,
  };
}

/** A narrow stage, where neither side holds the words: how far from the tip
 * they start so that they are whole on the stage (they then stand under or over
 * the pointer). Null when a side does. */
export function intentSlide(p: Point, size: Size, box: Size): number | null {
  if (!intentSide(p, size, box).left) return null;
  if (p.x - INTENT_AT.left - box.w >= WORDS_MARGIN) return null;
  return keptIn(p.x - box.w / 2, box.w, size.w) - p.x;
}

/** The left edge of a label of this width, moved as little as keeps it on a
 * stage of that width. */
export function keptIn(x: number, width: number, stage: number): number {
  return Math.max(WORDS_MARGIN, Math.min(x, stage - WORDS_MARGIN - width));
}

/** Where the pointer rests when it has nothing to point at. */
export function restPoint(size: Size): Point {
  return clampPoint({ x: size.w - 96, y: size.h * 0.42 }, size);
}

/** After a turn (ms): when its words and ring go, when it dims, and when it
 * goes home. */
export type PointerTimes = { words: number; dim: number; home: number };
export const POINTER_TIMES: PointerTimes = {
  words: 900,
  dim: 5000,
  home: 45000,
};

/** A place of the stage that rests on the canvas, after the view has moved
 * from `before` to `view`. */
export function carried(p: Point, before: View, view: View): Point {
  const by = view.k / before.k;
  return {
    x: view.x + (p.x - before.x) * by,
    y: view.y + (p.y - before.y) * by,
  };
}

/** Whether a tip there is on the stage. */
export const onStage = (p: Point, size: Size) =>
  p.x >= 0 && p.y >= 0 && p.x <= size.w && p.y <= size.h;

/** The arrow's tip in a drawing of it shown in this box (its own box is 22 by
 * 24 with the tip at 2,2). */
export function arrowTip(box: {
  left: number;
  top: number;
  width: number;
  height: number;
}): Point {
  return {
    x: box.left + (box.width * 2) / 22,
    y: box.top + (box.height * 2) / 24,
  };
}

// ---- showing cards (the 看看 chip) ---------------------------------------------

/** The view that shows these cards (unchanged when they are all in sight), and
 * the rect around them on the stage in that view. Null when there are none. */
export function showPlan(
  view: View,
  cards: readonly Rect[],
  size: Size,
): { view: View; rect: Rect; moved: boolean } | null {
  const box = boundsOf(cards);
  if (!box) return null;
  const seen = visibleRect(view, size, 0);
  const inside =
    box.x >= seen.x &&
    box.y >= seen.y &&
    box.x + box.w <= seen.x + seen.w &&
    box.y + box.h <= seen.y + seen.h;
  const next = inside ? view : focusView(view, [...cards], size);
  return {
    view: next,
    moved: !inside,
    rect: {
      x: next.x + box.x * next.k,
      y: next.y + box.y * next.k,
      w: box.w * next.k,
      h: box.h * next.k,
    },
  };
}
