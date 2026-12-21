// 帮我写旁白 (0.9.15): the rules of the small window in which the customer says
// what a video is about and the 语言模型 writes the narration. No window, no
// call: the length chosen, the idea's limits, and the state of the request as a
// reducer, so what a cancelled or late answer does is tested without a window.
// The request itself is made in Go (internal/core/canvas_draft.go), which keeps
// the same three lengths and the same reading speeds.
import { SCRIPT_MAX } from "./script";

/** How many characters the idea may have (the same as the program's). */
export const DRAFT_IDEA_MAX = 200;

/** The three lengths: how long the narration takes to say aloud. */
export const DRAFT_LENGTHS = [
  { key: "short", seconds: 15 },
  { key: "medium", seconds: 30 },
  { key: "long", seconds: 60 },
] as const;
export type DraftLength = (typeof DRAFT_LENGTHS)[number]["key"];
export const DEFAULT_DRAFT_LENGTH: DraftLength = "medium";

/** The ideas the customer can tap instead of thinking of one (text keys canvas.draft.example.N). */
export const DRAFT_EXAMPLES = [1, 2, 3, 4] as const;

// The speeds the canvas estimates how long a narration takes with (script.ts and
// narrationSeconds in internal/core/canvas_script.go).
const CJK_PER_SECOND = 4.5;
const WORDS_PER_SECOND = 2.5;

/** The seconds of a length. */
export function draftSeconds(length: DraftLength): number {
  return DRAFT_LENGTHS.find((l) => l.key === length)!.seconds;
}

/** Whether a text is written in Chinese, Japanese or Korean (counted in characters, not words). */
export function isCjkText(text: string): boolean {
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(
    text,
  );
}

/**
 * What a length asks for: that many characters (Chinese, Japanese, Korean) or
 * words (any other), at the speeds the canvas estimates a shot with. `cjk` says
 * which: it is the idea's language, or the interface language while there is no
 * idea yet.
 */
export function draftTarget(
  length: DraftLength,
  cjk: boolean,
): { count: number; unit: "characters" | "words" } {
  const seconds = draftSeconds(length);
  return cjk
    ? { count: Math.round(seconds * CJK_PER_SECOND), unit: "characters" }
    : { count: Math.round(seconds * WORDS_PER_SECOND), unit: "words" };
}

/** The idea as it is sent: trimmed. */
export function ideaOf(idea: string): string {
  return idea.trim();
}

/** What is wrong with an idea, if anything: it has to be there and not longer than the limit. */
export function ideaProblem(idea: string): "empty" | "long" | null {
  const n = [...ideaOf(idea)].length;
  if (n === 0) return "empty";
  return n > DRAFT_IDEA_MAX ? "long" : null;
}

/** A narration the customer may put on the card: something to say, within a 文字稿's limit. */
export function narrationUsable(text: string): boolean {
  const n = [...text].length;
  return text.trim() !== "" && n <= SCRIPT_MAX;
}

/** A name for one request (the program lets it be cancelled by it). */
export function newDraftRequestID(): string {
  return `draft-${crypto.randomUUID()}`;
}

// ---- the state of the window --------------------------------------------------------

/**
 * form: the idea is being written (error: the last try failed, said until the
 * next one). waiting: asked at `at` (the time, in ms); `prior` is the narration
 * the customer already had in the window and asked to write again, which stays
 * if this one fails or is cancelled. result: the narration, which can be edited.
 */
export type DraftState =
  | { kind: "form"; error?: string }
  | { kind: "waiting"; id: string; at: number; prior: string }
  | { kind: "result"; text: string; error?: string };

export type DraftAction =
  | { type: "start"; id: string; at: number }
  | { type: "answer"; id: string; text: string }
  | { type: "fail"; id: string; error: string }
  | { type: "cancel"; id: string }
  | { type: "edit"; text: string }
  | { type: "back" }
  | { type: "reset" };

export const DRAFT_FORM: DraftState = { kind: "form" };

/**
 * The window's state after something happened. An answer, a failure or a
 * cancel for a request that is not the one being waited for (it was cancelled,
 * or another was asked since) changes nothing: a late answer never shows up.
 */
export function draftReducer(
  state: DraftState,
  action: DraftAction,
): DraftState {
  switch (action.type) {
    case "start":
      return {
        kind: "waiting",
        id: action.id,
        at: action.at,
        prior: state.kind === "result" ? state.text : "",
      };
    case "answer":
      if (state.kind !== "waiting" || state.id !== action.id) return state;
      return { kind: "result", text: action.text };
    case "fail":
      if (state.kind !== "waiting" || state.id !== action.id) return state;
      return state.prior
        ? { kind: "result", text: state.prior, error: action.error }
        : { kind: "form", error: action.error };
    case "cancel":
      if (state.kind !== "waiting" || state.id !== action.id) return state;
      return state.prior ? { kind: "result", text: state.prior } : DRAFT_FORM;
    case "edit":
      return state.kind === "result"
        ? { kind: "result", text: action.text }
        : state;
    case "back":
      return state.kind === "result" ? DRAFT_FORM : state;
    case "reset":
      return DRAFT_FORM;
  }
}
