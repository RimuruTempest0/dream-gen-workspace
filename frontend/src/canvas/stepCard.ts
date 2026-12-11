// The stepped 文字稿 card (0.9.13): the pure part of what the card itself keeps. The
// rules of the steps (done, current, the main button) are nextStep.ts's; here are
// only which step is open and the two small facts the one-line summaries need.
//
// Which step is open is the card's own state: the step the customer chose with 改
// comes first, else the current step. It is not in the canvas, not in the undo
// history and not copied with the card; a new current step takes the choice away.
import type { NextStep, StepKey } from "./nextStep";
import { clampShotCount, estimateShots, type Pace } from "./script";

export type StepState = "done" | "current" | "todo";

/** The step the customer chose with 改, and the current step it was chosen at. */
export type StepChoice = { key: StepKey; current: StepKey | null } | null;

/** Done, the one the way is at, or not its turn yet (dimmed, only its name, cannot be opened). */
export function stepStateOf(next: NextStep, key: StepKey): StepState {
  if (next.steps.find((s) => s.key === key)?.done) return "done";
  return key === next.current ? "current" : "todo";
}

/** A step can be opened when it is done or it is the current one. */
export function canOpen(next: NextStep, key: StepKey) {
  return stepStateOf(next, key) !== "todo";
}

/** The step the card shows open when nothing was chosen: the current one, and the last when all are done. */
function defaultOpen(next: NextStep): StepKey {
  return next.current ?? "film";
}

/** The one step that is open: the customer's choice while the way is still where it was, else the current step. */
export function openStepOf(next: NextStep, choice: StepChoice): StepKey {
  if (choice && choice.current === next.current && canOpen(next, choice.key))
    return choice.key;
  return defaultOpen(next);
}

/**
 * What 改 (or the button of the current step, while another one is open) does
 * to the choice: it opens that step, or, on the step that is open by choice,
 * puts the card back at the current step. A step that is not its turn changes
 * nothing.
 */
export function toggleChoice(
  next: NextStep,
  choice: StepChoice,
  key: StepKey,
): StepChoice {
  if (!canOpen(next, key)) return choice;
  const open = openStepOf(next, choice);
  if (key === open && choice && choice.key === key) return null;
  if (key === defaultOpen(next)) return null;
  return { key, current: next.current };
}

/** The first characters of a text on one line: whole characters, line breaks and runs of space as one space. */
export function scriptHead(text: string, n: number) {
  return [...text.replace(/\s+/g, " ").trim()].slice(0, n).join("");
}

/**
 * What the rhythm line of 拆成镜头 says: the 镜头数 asked for (moved to what
 * the text can be cut into), else what the pace is expected to make (a range,
 * or one number when both ends are alike). null for a text with nothing in it.
 */
export type Rhythm =
  | { kind: "count"; count: number }
  | { kind: "range"; lo: number; hi: number }
  | { kind: "one"; count: number };

export function rhythmOf(
  text: string,
  pace: Pace,
  asked: number,
): Rhythm | null {
  const fit = clampShotCount(text, asked);
  if (fit.value > 0) return { kind: "count", count: fit.value };
  const est = estimateShots(text, pace);
  if (!est) return null;
  return est.lo === est.hi
    ? { kind: "one", count: est.lo }
    : { kind: "range", lo: est.lo, hi: est.hi };
}
