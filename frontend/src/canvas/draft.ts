// 帮我写旁白 (0.9.15): the rules of the small window in which the customer says
// what a video is about and the 语言模型 writes the narration. No window, no
// call: the length chosen, the idea's limits, and the state of the request as a
// reducer, so what a cancelled or late answer does is tested without a window.
// The request itself is made in Go (internal/core/canvas_draft.go), which keeps
// the same three lengths and the same reading speeds.
import { SCRIPT_MAX, narrationSeconds } from "./script";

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

/** The language of an idea, as the program names it ("" when it cannot be told). */
export type DraftLanguage =
  | "zh"
  | "Japanese"
  | "Korean"
  | "Vietnamese"
  | "English"
  | "";

// Letters no other Latin-script language uses (vietnameseOnly in video.go).
const VIETNAMESE_ONLY = "ăđơưĩũạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ";

/**
 * The language an idea is written in, the same decision as draftLanguage in
 * internal/core/canvas_draft.go (the tests of both use the same cases): the
 * script with the larger share wins, a Chinese, Japanese or Korean character
 * weighing as two letters; the Han characters of an idea with no kana or hangul
 * are Japanese in the Japanese interface and Chinese otherwise (`ui` is the
 * interface language); a tie, or no letters, names no language.
 */
export function draftLanguage(idea: string, ui: string): DraftLanguage {
  let han = 0;
  let kana = 0;
  let hangul = 0;
  let latin = 0;
  let ascii = 0;
  let vi = 0;
  for (const r of idea.toLowerCase()) {
    if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(r)) kana++;
    else if (/\p{Script=Hangul}/u.test(r)) hangul++;
    else if (/\p{Script=Han}/u.test(r)) han++;
    else if (/\p{L}/u.test(r)) {
      latin++;
      if (r.charCodeAt(0) < 128) ascii++;
      else if (VIETNAMESE_ONLY.includes(r)) vi++;
    }
  }
  let ja = 0;
  let ko = 0;
  let zh = 0;
  if (kana > 0) ja = 2 * (kana + han);
  else if (hangul > 0) ko = 2 * (hangul + han);
  else if (han > 0 && ui === "ja") ja = 2 * han;
  else zh = 2 * han;
  let best = latin;
  let name: DraftLanguage = "";
  if (latin > 0) {
    if (vi > 0) name = "Vietnamese";
    else if (ascii === latin) name = "English";
  }
  let tie = false;
  for (const [n, lang] of [
    [ja, "Japanese"],
    [ko, "Korean"],
    [zh, "zh"],
  ] as const) {
    if (n > best) {
      best = n;
      name = lang;
      tie = false;
    } else if (n === best && n > 0) tie = true;
  }
  return tie ? "" : name;
}

/**
 * The language a length is counted in: the idea's, and while there is no idea
 * yet, the interface's (so the hint under the lengths is right before typing).
 */
export function draftCountLanguage(idea: string, ui: string): DraftLanguage {
  if (idea.trim() === "") {
    switch (ui) {
      case "zh-CN":
        return "zh";
      case "ja":
        return "Japanese";
      case "ko":
        return "Korean";
      case "vi":
        return "Vietnamese";
      default:
        return "English";
    }
  }
  return draftLanguage(idea, ui);
}

/**
 * What a length asks for: that many characters (Chinese, Japanese, Korean) or
 * words (any other), at the speeds the canvas estimates a shot with.
 */
export function draftTarget(
  length: DraftLength,
  lang: DraftLanguage,
): { count: number; unit: "characters" | "words" } {
  const seconds = draftSeconds(length);
  return lang === "zh" || lang === "Japanese" || lang === "Korean"
    ? { count: Math.round(seconds * CJK_PER_SECOND), unit: "characters" }
    : { count: Math.round(seconds * WORDS_PER_SECOND), unit: "words" };
}

/** How many seconds a narration takes to say aloud (the canvas's own estimate, whole seconds). */
export function readingSeconds(text: string): number {
  return Math.max(1, Math.round(narrationSeconds(text)));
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
 * if this one fails or is cancelled. result: the narration, which can be edited
 * (`trimmed`: it was cut at a sentence end to fit a 文字稿).
 */
export type DraftState =
  | { kind: "form"; error?: string }
  | {
      kind: "waiting";
      id: string;
      at: number;
      prior: string;
      priorTrimmed: boolean;
    }
  | { kind: "result"; text: string; trimmed: boolean; error?: string };

export type DraftAction =
  | { type: "start"; id: string; at: number }
  | { type: "answer"; id: string; text: string; trimmed: boolean }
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
        priorTrimmed: state.kind === "result" && state.trimmed,
      };
    case "answer":
      if (state.kind !== "waiting" || state.id !== action.id) return state;
      return { kind: "result", text: action.text, trimmed: action.trimmed };
    case "fail":
      if (state.kind !== "waiting" || state.id !== action.id) return state;
      return state.prior
        ? {
            kind: "result",
            text: state.prior,
            trimmed: state.priorTrimmed,
            error: action.error,
          }
        : { kind: "form", error: action.error };
    case "cancel":
      if (state.kind !== "waiting" || state.id !== action.id) return state;
      return state.prior
        ? { kind: "result", text: state.prior, trimmed: state.priorTrimmed }
        : DRAFT_FORM;
    case "edit":
      return state.kind === "result"
        ? { kind: "result", text: action.text, trimmed: false }
        : state;
    case "back":
      return state.kind === "result" ? DRAFT_FORM : state;
    case "reset":
      return DRAFT_FORM;
  }
}
