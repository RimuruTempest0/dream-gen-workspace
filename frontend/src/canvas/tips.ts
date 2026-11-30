// 画布 (0.9.6): the two one-time tips (小提示). Whether a tip may appear at all
// is the Go core's call (`pendingTips` of the 新手指引 state: empty while the
// switch is off, a tip leaves it once shown); this file only says which moment
// asks for which tip, and where the bubble goes.
import type { OnboardingTip } from "../onboarding";
import type { Rect, Size } from "./geometry";

/** A bubble goes at the next operation, or after this long (milliseconds). */
export const TIP_MS = 6000;
/** The box-select tip waits until the canvas has this many cards. */
export const TIP_BOX_MIN_CARDS = 3;

/** The bubble's width in pixels (the style sheet uses the same number). */
export const TIP_WIDTH = 240;
/** Room kept above the bottom edge for the zoom controls (no card to point at). */
const BOTTOM_GAP = 72;
const EDGE = 8;
const GAP = 12;

/** The first card lands on an empty canvas. */
export function tipOnCards(
  before: number,
  after: number,
  pending: readonly OnboardingTip[],
): OnboardingTip | null {
  return before === 0 && after > 0 && pending.includes("first-card")
    ? "first-card"
    : null;
}

/** The empty background was dragged to pan the view, with `cards` on the canvas. */
export function tipOnPan(
  cards: number,
  pending: readonly OnboardingTip[],
): OnboardingTip | null {
  return cards >= TIP_BOX_MIN_CARDS && pending.includes("box-select")
    ? "box-select"
    : null;
}

const clamp = (v: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(v, Math.max(lo, hi)));

/**
 * Where the bubble's top left goes in the stage (pixels). Beside the card
 * (right, then left, then under it), always inside the stage; without a card
 * it sits bottom centre, above the zoom controls.
 */
export function tipSpot(
  card: Rect | null,
  stage: Size,
  bubble: Size,
): { x: number; y: number } {
  if (!card) {
    return {
      x: clamp((stage.w - bubble.w) / 2, EDGE, stage.w - bubble.w - EDGE),
      y: clamp(
        stage.h - bubble.h - BOTTOM_GAP,
        EDGE,
        stage.h - bubble.h - EDGE,
      ),
    };
  }
  let x: number;
  let y: number;
  if (card.x + card.w + GAP + bubble.w <= stage.w - EDGE) {
    x = card.x + card.w + GAP;
    y = card.y;
  } else if (card.x - GAP - bubble.w >= EDGE) {
    x = card.x - GAP - bubble.w;
    y = card.y;
  } else {
    x = card.x;
    y = card.y + card.h + GAP;
  }
  return {
    x: clamp(x, EDGE, stage.w - bubble.w - EDGE),
    y: clamp(y, EDGE, stage.h - bubble.h - EDGE),
  };
}
