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
/** An overlaid panel pushes the canvas's own controls aside only when this much
 * of the stage stays free; with less, it simply lies over them. */
export const OVERLAY_ROOM = 480;

/** What the panel leaves of the stage. `size`: where the canvas's own controls
 * are laid out, `covered` how wide they step aside (0: the panel is not over
 * them, or there is no room to). `seen`: the part that is really in sight. */
export function freeStage(
  stage: Size,
  open: boolean,
  overlay: boolean,
): { size: Size; covered: number; seen: Size } {
  if (!open || !overlay) return { size: stage, covered: 0, seen: stage };
  const seen = { w: Math.max(0, stage.w - PANEL_OVER), h: stage.h };
  return seen.w < OVERLAY_ROOM
    ? { size: stage, covered: 0, seen }
    : { size: seen, covered: PANEL_OVER, seen };
}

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
 * limits, so a short step is quick and a long one can be followed. */
export function glideMs(distance: number): number {
  if (distance < 2) return 0;
  return Math.round(Math.min(540, Math.max(220, 170 + distance * 0.38)));
}

/** Which side of the pointer its words go, so that they stay on the stage. */
export function intentSide(p: Point, size: Size) {
  return { left: p.x > size.w - 250, up: p.y > size.h - 100 };
}

/** Where the pointer rests when it has nothing to point at. */
export function restPoint(size: Size): Point {
  return clampPoint({ x: size.w - 96, y: size.h * 0.42 }, size);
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
