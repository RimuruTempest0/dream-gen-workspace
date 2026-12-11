// The stepped 文字稿 card (0.9.13): the pure part of what the card itself keeps. The
// rules of the steps (done, current, the main button) are nextStep.ts's; here are
// only which step is open and the two small facts the one-line summaries need.
//
// Which step is open is the card's own state: the step the customer chose with 改
// comes first, else the current step. It is not in the canvas, not in the undo
// history and not copied with the card; a new current step takes the choice away.
import { atImages, type NextStep, type StepKey } from "./nextStep";
import {
  IMAGES_PER_REQUEST,
  clampShotCount,
  estimateShots,
  type Pace,
} from "./script";

export type StepState = "done" | "current" | "todo";

/** The step the customer chose with 改, and the current step it was chosen at. */
export type StepChoice = { key: StepKey; current: StepKey | null } | null;

/** A step of the answer, by its key. */
export function stepByKey(next: NextStep, key: StepKey) {
  return next.steps.find((s) => s.key === key);
}

/** Done, the one the way is at, or not its turn yet (dimmed, only its name, cannot be opened). */
export function stepStateOf(next: NextStep, key: StepKey): StepState {
  if (stepByKey(next, key)?.done) return "done";
  return key === next.current ? "current" : "todo";
}

/** A step can be opened when it is done or it is the current one. */
export function canOpen(next: NextStep, key: StepKey) {
  return stepStateOf(next, key) !== "todo";
}

/** The step the way is at, whose part holds the main button: the current one, and the last when all are done. */
export function mainStepOf(next: NextStep): StepKey {
  return next.current ?? "film";
}

/** The one step that is open: the customer's choice while the way is still where it was, else the current step. */
export function openStepOf(next: NextStep, choice: StepChoice): StepKey {
  if (choice && choice.current === next.current && canOpen(next, choice.key))
    return choice.key;
  return mainStepOf(next);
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
  if (key === mainStepOf(next)) return null;
  return { key, current: next.current };
}

/** The characters of a text as it is shown on one line: line breaks and runs of space as one space, trimmed. */
const oneLine = (text: string) => [...text.replace(/\s+/g, " ").trim()];

/** The first characters of a text on one line: whole characters, line breaks and runs of space as one space. */
export function scriptHead(text: string, n: number) {
  return oneLine(text).slice(0, n).join("");
}

/** The first n characters of a text on one line, and whether the rest was left out. */
export function scriptLead(text: string, n: number) {
  const chars = oneLine(text);
  return { head: chars.slice(0, n).join(""), cut: chars.length > n };
}

/**
 * The light line on the words a step brings is said in the step that is open,
 * except on 写旁白 (no new word), and on 人物与画风 once a 角色图 is linked
 * (the customer knows both).
 */
export function showsTerm(key: StepKey, linkedImages: number) {
  return !(key === "script" || (key === "look" && linkedImages > 0));
}

/** A time per picture as the card says it: to 10 seconds under 90 seconds, else to minutes. */
export function roundPerImage(ms: number): {
  unit: "seconds" | "minutes";
  n: number;
} {
  const seconds = ms / 1000;
  if (seconds < 90)
    return { unit: "seconds", n: Math.max(10, Math.round(seconds / 10) * 10) };
  return { unit: "minutes", n: Math.round(seconds / 60) };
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

/**
 * What the 下一步 line above the main button says: what the button does, and a
 * time only where there is a ground for it. 出图: how many shots, how many
 * candidates each, and what one picture usually takes (only when there is a
 * record of it). 生成片段: a fixed saying (the card holds its words). 拆成镜头
 * and 拼成片: only what they do (the card holds the words), never a time. Nothing
 * is said where there is no button (work under way, a missing model, a pick
 * still to make, a text still to write) or nothing is left to do.
 */
export type NextLine =
  | {
      kind: "images";
      /** The shots the button draws for. */
      shots: number;
      /** Candidate pictures each. */
      per: number;
      time: ReturnType<typeof roundPerImage> | null;
    }
  | { kind: "clips" }
  | { kind: "split" }
  | { kind: "film" }
  | null;

export function nextLineOf(next: NextStep, shotCount: number): NextLine {
  const main = next.main;
  if (main.kind !== "action") return null;
  if (main.action === "split") return { kind: "split" };
  // The button of the last step also takes to a film that is made or being made.
  if (main.action === "film")
    return next.current === "film" && !next.running ? { kind: "film" } : null;
  if (main.action === "draw")
    return {
      kind: "images",
      shots: main.missing.length || shotCount,
      per: IMAGES_PER_REQUEST,
      time:
        next.timing.kind === "perImage" ? roundPerImage(next.timing.ms) : null,
    };
  if (main.action === "clips") return { kind: "clips" };
  return null;
}

/**
 * The shots that failed, to be written in the step they belong to: pictures
 * while the way is at 出图 (the step 让镜头像同一个故事 holds its button too, and
 * a round of pictures may have failed there), clips while it is at 生成片段.
 * null when none failed. The numbers are in the order of the shots.
 */
export type FailedShots = { kind: "images" | "clips"; shots: number[] } | null;

export function failedOf(next: NextStep): FailedShots {
  const kind = atImages(next.current)
    ? "images"
    : next.current === "clips"
      ? "clips"
      : null;
  if (!kind) return null;
  const shots = next.failed[kind];
  return shots.length ? { kind, shots } : null;
}
