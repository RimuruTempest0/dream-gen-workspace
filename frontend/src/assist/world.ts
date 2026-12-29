// The assistant's world (spec 0.9.18 §5.1 to §5.4): what it sees of the canvas
// and how one tool call is carried out: checked, refused where the thing is the
// person's, shown with the assistant's own pointer, done through the page's
// functions (page.ts), and told back to the model (English, short) and to the
// panel (the interface language). It never confirms anything for the person.
// Pure: the canvas is the AssistPage, the pointer is handed in.
import type { CanvasCard } from "../api";
import {
  genChosen,
  genInputs,
  isGenCard,
  screenRect,
  secondsOf,
  type CanvasGenCard,
} from "../canvas/gen";
import { boundsOf, type Rect } from "../canvas/geometry";
import { membersOfGroup } from "../canvas/group";
import { chosenOf } from "../canvas/script";
import type { AssistAct } from "./AssistPointer";
import type {
  AssistCall,
  AssistOutcome,
  AssistRunContext,
  AssistText,
  AssistWorld,
} from "./contract";
import {
  buildObservation,
  canvasSignature,
  cardNames,
  createRefs,
  genOptions,
  inputRefs,
  inSight,
  MODEL_KIND,
  TEXT_SHOWN,
} from "./observation";
import type {
  AssistPage,
  Awaitable,
  ClientRect,
  GenDecision,
  PageControl,
  PersonAct,
  PressResult,
  WorldPointer,
} from "./page";
import {
  appendBase,
  checkTool,
  textOf,
  TOOL_LIMITS,
  type PlanSubject,
  type SizePlan,
  type ToolCommand,
  type ToolLookup,
} from "./tools";
import { clampRunes, runeCount, toolUses } from "./turns";

export type AssistWorldDeps = {
  page: AssistPage;
  /** The drawn pointer, or how to get it (it is made after the first render). */
  pointer: WorldPointer | null | (() => WorldPointer | null);
  t: AssistText;
  now?: () => number;
  /** Resolves early when the signal aborts. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
};

export const WORLD_TIMES = {
  /** The person has to have left the canvas alone this long before the view
   * is moved to the card that is worked on. */
  quiet: 2000,
  /** How long the ring stays on a card that was worked on. */
  ring: 1600,
  /** How long the ring and note of point_at stay. */
  pointing: 4000,
  /** Between the pieces of a text being written (at most 8 of them). */
  typing: 150,
} as const;

const TYPING_PIECES = 8;
const PIECE_RUNES = 20;
/** Cards a question or a label names before it only counts the rest. */
const NAMED = 4;

const REFUSED = "refused: only the person can press this";
const IN_USE = "the person is using this card";
const WITHDRAWN =
  "withdrawn: the turn ended while the confirmation was open, so it was closed; nothing was sent";
/** What follows WITHDRAWN where the call to make again is request_generation. */
const ASK_AGAIN =
  ". If the person still wants it, call request_generation again.";
const UNCHANGED =
  "unchanged: this card is exactly as it was for its last request (same prompt, pictures and options), so the result would differ only by chance. Change the card first, or call again with again true if the person asked for another try of the same card.";
// With nothing to show for the last request (dismissed, or held back and not
// sent) there is no result that another one would differ from.
const UNCHANGED_NO_RESULT =
  "unchanged: this card is exactly as it was for its last request (same prompt, pictures and options). Change the card first, or call again with again true if the person asked for another try of the same card: it is a new paid request.";
// After a request that brought nothing, "only by chance" would not be true.
const UNCHANGED_FAILED =
  "unchanged: this card is exactly as it was for its last request, and that request failed and brought no result. Nothing is wrong with the card. If the person wants it sent again, call again with again true: it is a new paid request.";
const UNCHANGED_UNKNOWN =
  "unchanged: this card is exactly as it was for its last request, whose result is unknown: it may have been made and charged. Do not send it again on your own. If the person asks for it, call again with again true: it is a new paid request.";
/** A prompt that starts with one of these was written for the video model's
 * form, whoever wrote it. */
const FORM_STARTS = [
  "integrated_multimodal_description:",
  "subject_definitions:",
];
const FORM_NOTE =
  "the text is on the card, but request_generation will refuse it until the form is right";
const LINKED_FORM =
  "a text is linked into this card: linked text is sent after the prompt and breaks the form. Put what matters from it into the prompt and disconnect it.";
const LINKED_TEXT =
  "blocked: a text is linked into this card, and linked text is sent after the prompt, which breaks the form this video model needs. Put what matters from it into the prompt and disconnect it, then ask again; ask the person first if they made that link.";
const WRONG_FORM = (problem: string) =>
  `blocked: the prompt does not have the form this video model needs: ${problem} Fix it with write_text, then ask again. If the person wants exactly their own words sent, leave them as they are: only they can send them, with the card's own send button.`;

/** A thing narrower than this share of the frame is no shape in the shot (the
 * small margin lets exactly a fiftieth pass, whatever the division rounds to). */
const SHAPE_SHARE = (1 / 50) * (1 - 1e-9);
const NO_PLAN =
  'blocked: a video you wrote needs a size plan. Pass view_m (how many metres the frame spans from left to right where the main subject is) and subjects (each thing the shot is about: name, size_m, shown_as "shape" or "point", and picture when a linked picture shows it, and object_words for a point); pass frames for linked pictures that are the frame the shot begins from or ends on. Take real sizes from what you know or ask the person; do not guess.';
const NOT_SAID =
  "blocked: nothing was said with this request. In the reply that calls request_generation, first tell the person in their language what the clip will show and what is heard, the real sizes you assumed and any picture you left unlinked and why; then call it again in that reply.";
/** What a prompt shows a thing as, when it shows it only as a point. */
const POINT_SHOWN =
  /\b(glint|dot|speck|spark|pinpoint|points? of light|streak|thin line|trail)s?\b/i;
/** The marks and set phrases of the prompt's form: they name nothing that is in
 * the shot, though a word of object_words may stand in them ([Shot 1]). */
const FORM_MARKS =
  /^[ \t]*(?:integrated_multimodal_description|subject_definitions|summary|retention_analysis|detailed_description|overall_soundscape|non_diegetic_music):|\[Shot \d+\]|<(?:Picture|Subject) \d+>|\b(?:static|tracking|arc) shot\b|\bthe shot begins\b/gim;
/** Spoken words: they are heard, and nothing of them is drawn. */
const SPOKEN = /<d>[\s\S]*?<\/d>/g;
/** Words drawn on screen, in straight double quotes on one line, as the
 * program's form check reads them (cardOutsideQuotes in
 * internal/core/assist_video_prompt.go): a quote directly after a digit is an
 * inch mark and opens nothing, and one left open on its line is no quote. */
const ON_SCREEN = /(?<!\p{Nd})"[^"\n]*"/gu;
/** A plural that English makes with "es" (boxes, ashes, echoes), at least
 * three letters before it: cut anywhere else, "bees" would find "be",
 * "planes" "plan" and "toes" "to". */
const ES_PLURAL = /.{3}(?<=s|x|z|ch|sh|o)es$/;
/** A plural in "ies" of a word in "y" (fireflies), at least two letters before
 * it: "ties" and "pies" have no such singular. */
const IES_PLURAL = /.{2}ies$/;
/** Letters or marks on both sides of a cut: the cut goes through a word.
 * (Chinese and the like may be cut anywhere.) */
const IN_WORD = /^[\x21-\x7e\u00c0-\u024f’]{2}$/;
/** How much of the prompt is quoted before and after a word found in it. */
const AROUND = 30;

/** The place in the text, with what is around it, cut at word boundaries. */
function quoted(text: string, at: number, length: number) {
  const found = at + length;
  let start = Math.max(0, at - AROUND);
  let end = Math.min(text.length, found + AROUND);
  const inWord = (cut: number) => IN_WORD.test(text.slice(cut - 1, cut + 1));
  while (start < at && inWord(start)) start++;
  while (end > found && inWord(end)) end--;
  const part = text.slice(start, end).trim();
  return `"${start > 0 ? "…" : ""}${part}${end < text.length ? "…" : ""}"`;
}

/** Why its words keep a thing planned as a point from being one: a video model
 * draws what is named. ("" when they do not.) */
function pointRefusal(prompt: string, subjects: readonly PlanSubject[]) {
  const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
  const text = oneLine(prompt);
  // Searched without what names nothing that is drawn: spoken words, words on
  // screen and the form's own marks. Each is blanked character for character,
  // so that a place found here is the same place in the text that is quoted.
  const blank = (part: string) => part.replace(/\S/g, "#");
  const searched = oneLine(
    prompt
      .replace(SPOKEN, blank)
      .replace(ON_SCREEN, blank)
      .replace(FORM_MARKS, blank),
  );
  for (const { name, shownAs, objectWords = [] } of subjects) {
    if (shownAs !== "point") continue;
    const found = objectWords.flatMap((word) => {
      // A word declared in the plural names the thing in the singular too.
      // Only the word as declared takes a plural ending: a singular cut from
      // it with its ending back is that word again, or another one ("bases",
      // "bas", "bass").
      const singulars: string[] = [];
      if (word.length > 2 && word.endsWith("s") && !word.endsWith("ss")) {
        singulars.push(word.slice(0, -1));
        if (ES_PLURAL.test(word)) singulars.push(word.slice(0, -2));
        if (IES_PLURAL.test(word)) singulars.push(`${word.slice(0, -3)}y`);
      }
      const match = new RegExp(
        `\\b(?:${[`${word}(?:es|s)?`, ...singulars].join("|")})\\b`,
        "i",
      ).exec(searched);
      return match ? [{ word, at: match.index, length: match[0].length }] : [];
    });
    if (found.length) {
      const first = found.reduce((a, b) => (b.at < a.at ? b : a));
      const words = found.map((f) => `"${f.word}"`).join(", ");
      return `blocked: ${name} is planned as a point, but the prompt still names it as an object (${quoted(text, first.at, first.length)}). In this shot it is only a dot, a glint or a thin streak, and what it does to the large things: take ${words} out of the prompt, with every word about its shape, its surface or how near it is, then ask again. If a word names one of the large things, leave it out of object_words instead.`;
    }
    if (!POINT_SHOWN.test(searched))
      return `blocked: ${name} is planned as a point, but the prompt shows no dot, glint or streak for it. Write what is seen of it (a pinpoint glint of light, the hair-thin straight streak it draws) and what it does to the large things, then ask again.`;
  }
  return "";
}
/** A number of metres for a sentence: three digits, never an exponent. */
const figure = (n: number) =>
  n.toLocaleString("en-US", {
    useGrouping: false,
    maximumSignificantDigits: 3,
  });

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      resolve();
    };
    const timer = setTimeout(end, ms);
    signal.addEventListener("abort", end, { once: true });
  });
}

/** Whether two rects of the window have any part in common. */
const meets = (a: ClientRect, b: ClientRect) =>
  a.left < b.left + b.width &&
  b.left < a.left + a.width &&
  a.top < b.top + b.height &&
  b.top < a.top + a.height;

const ABORTED = Symbol("aborted");

/** The promise, or ABORTED as soon as the signal says so; what comes late is
 * ignored (also a late failure). */
function until<T>(
  value: Awaitable<T>,
  signal: AbortSignal,
): Promise<T | typeof ABORTED> {
  return new Promise((resolve, reject) => {
    const abort = () => resolve(ABORTED);
    Promise.resolve(value).then(
      (result) => {
        signal.removeEventListener("abort", abort);
        resolve(result);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

/** A tool call of the conversation, as the history holds it. (A model may give
 * the same id to two calls: what was asked tells them apart.) */
const callKey = ({ id, name, input }: AssistCall) =>
  JSON.stringify([id, name, input]);

/** Words of a card that the assistant has had whole, and the calls (callKey)
 * of the conversation that together gave them to it. */
type Known = { text: string; calls: string[] };

/** One tool call being carried out. */
type Op = {
  /** The turn was ended, or the person took over. */
  signal: AbortSignal;
  context: AssistRunContext;
  /** The call's name in the undo history. */
  id: string;
  /** callKey of the call. */
  call: string;
  /** False while the person is being asked: their answer is no takeover. */
  armed: boolean;
  cards: Set<string>;
  control: string;
  takenOver: boolean;
};

export function createWorld(deps: AssistWorldDeps): AssistWorld {
  const { page, t } = deps;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? abortableSleep;
  const pointer = () =>
    typeof deps.pointer === "function" ? deps.pointer() : deps.pointer;
  const refs = createRefs();
  const takeovers = new Set<() => void>();
  // Calls run: a call's own name in the undo history, whatever id the model
  // gave it (one may come twice).
  let calls = 0;
  // What the person did, until a reply shows that the model was told.
  let unheard: PersonAct[] = [];
  // The prompt the assistant itself last wrote on a card, as it stood then.
  const wrote = new Map<string, string>();
  // The 视频卡片 it added itself.
  const itsOwn = new Set<string>();
  // The prompt of a card it was refused for because it asked without a word.
  const unsaid = new Map<string, string>();
  // The canvas state it was last given.
  let lastState = "";
  // The text of a card as the assistant last had the whole of it, as long as
  // what the model is sent still holds the calls that gave it: what it wrote,
  // and what it read once a reply shows that the result reached it. Until then
  // what it read waits in `reading`: a call of the same reply as the reading
  // was made up before a word of it was seen.
  const seen = new Map<string, Known>();
  const reading = new Map<string, Known>();
  const know = (
    into: Map<string, Known>,
    id: string,
    text: string,
    calls: string[],
  ) => {
    (into === seen ? reading : seen).delete(id);
    into.set(id, { text, calls });
  };

  // ---- the canvas -------------------------------------------------------------

  const cards = () => {
    const all = page.doc().cards;
    refs.assign(all);
    return all;
  };
  const byID = (id: string) => cards().find((c) => c.id === id);
  const lookup: ToolLookup = (ref) => {
    const id = refs.id(ref);
    return id === undefined ? undefined : (byID(id) ?? "gone");
  };
  const ref = (id: string) => refs.known(id) ?? "a card";
  const name = (id: string) => cardNames(cards(), t)(id);
  const names = (ids: string[]) => {
    const all = cardNames(cards(), t);
    const some = ids.slice(0, NAMED).map(all).join(t("assistWorld.list.sep"));
    return ids.length > NAMED
      ? t("assistWorld.list.more", { names: some, count: ids.length })
      : some;
  };

  // ---- outcomes ---------------------------------------------------------------

  const done = (
    content: string,
    label: string,
    ids?: string[],
  ): AssistOutcome => ({
    ok: true,
    content,
    label,
    ...(ids ? { cards: ids } : {}),
  });
  const fail = (
    content: string,
    label = "",
    ids?: string[],
  ): AssistOutcome => ({
    ok: false,
    content,
    label,
    ...(ids ? { cards: ids } : {}),
  });
  const OK = JSON.stringify({ ok: true });

  /** Why the tool stops here, when it has to. */
  const stopped = (op: Op, what = "nothing was changed", label = "") =>
    op.signal.aborted
      ? fail(
          `${op.takenOver ? "the person took over" : "stopped"}: ${what}`,
          label,
        )
      : null;

  /** A window that needs the person is open: nothing is changed under it. */
  const dialogBlock = (label = "") => {
    const dialog = page.dialog();
    return dialog?.personOnly
      ? fail(`the person has a dialog open: ${dialog.title}`, label)
      : null;
  };
  const useBlock = (ids: string[], label = "") => {
    const used = page.inUse();
    const hit = ids.find((id) => used.has(id));
    return hit === undefined
      ? null
      : fail(`${IN_USE} (${ref(hit)})`, label, [hit]);
  };
  /** What has to hold before cards are changed, asked before the pointer goes
   * there and again when it has arrived. */
  const block = (op: Op, ids: string[], label: string) => {
    const early = stopped(op, undefined, label) ?? dialogBlock(label);
    if (early) return early;
    const all = cards();
    if (ids.some((id) => !all.some((c) => c.id === id)))
      return fail("the card is no longer on the canvas", label);
    return useBlock(ids, label);
  };

  // ---- the pointer ------------------------------------------------------------

  /** A rect of the canvas as a rect of the window. */
  function onScreen(rect: Rect) {
    const area = page.area();
    const r = screenRect(rect, page.view());
    return {
      left: area.left + r.x,
      top: area.top + r.y,
      width: r.w,
      height: r.h,
    };
  }

  /** Where to point at a rect: the middle of what of it is in sight, else its
   * own middle (the pointer then waits at the nearest edge). */
  function aim(rect: ClientRect) {
    const area = page.area();
    const middle = (from: number, size: number, lo: number, span: number) => {
      const a = Math.max(from, lo);
      const b = Math.min(from + size, lo + span);
      return b > a ? (a + b) / 2 : from + size / 2;
    };
    return {
      x: middle(rect.left, rect.width, area.left, area.width),
      y: middle(rect.top, rect.height, area.top, area.height),
    };
  }

  const visible = (card: CanvasCard) => {
    const area = page.area();
    return inSight(card, page.view(), { w: area.width, h: area.height });
  };

  /** `intent`: what the pointer says from here on; left out on a further move
   * of the same act, which keeps what it says. */
  async function glide(op: Op, x: number, y: number, intent?: string) {
    // A move wakes the pointer: one that was stopped stays where it is.
    if (op.signal.aborted) return;
    const moving = pointer()?.moveTo(x, y, intent);
    if (moving) await until(moving, op.signal);
  }

  async function glideToRect(op: Op, rect: ClientRect, intent?: string) {
    const at = aim(rect);
    await glide(op, at.x, at.y, intent);
  }

  /** With no card to point at: the middle of what is in sight. */
  async function glideToMiddle(op: Op, intent?: string) {
    const area = page.area();
    await glide(
      op,
      area.left + area.width / 2,
      area.top + area.height / 2,
      intent,
    );
  }

  /** Acts where the pointer is, with the ring on the card when it is in sight. */
  function mark(op: Op, kind: AssistAct, id?: string) {
    if (op.signal.aborted) return;
    pointer()?.act(kind);
    const card = id === undefined ? undefined : byID(id);
    if (card && visible(card))
      pointer()?.ring(onScreen(card), "", WORLD_TIMES.ring);
  }

  /**
   * To the first of these cards. When one of them is out of sight the view goes
   * to them only if the person has left the canvas alone for a while.
   */
  async function show(op: Op, ids: string[], intent?: string) {
    if (op.signal.aborted) return;
    const targets = ids.flatMap((id) => byID(id) ?? []);
    if (!targets.length) return glideToMiddle(op, intent);
    if (
      targets.some((c) => !visible(c)) &&
      now() - page.lastTouch() >= WORLD_TIMES.quiet
    )
      page.reveal(targets.map((c) => c.id));
    const first = byID(targets[0].id);
    if (first) await glideToRect(op, onScreen(first), intent);
  }

  // ---- asking the person -------------------------------------------------------

  /** Waits for the person's answer; what they press meanwhile is no takeover. */
  async function theirs<T>(op: Op, answer: Promise<T>) {
    op.armed = false;
    try {
      return await until(answer, op.signal);
    } finally {
      op.armed = true;
    }
  }

  // ---- the form of a video prompt -----------------------------------------------

  /** What is wrong with the form of this prompt on this 视频卡片, with what is
   * linked in now; "" for nothing, for another card, and when it cannot be
   * asked (or the turn is over): then nothing is held against the prompt. */
  async function formProblem(op: Op, id: string, prompt: string) {
    const card = byID(id);
    if (card?.kind !== "videogen") return "";
    try {
      const said = await until(
        page.checkVideoPrompt(
          prompt,
          genInputs(page.doc(), id).pictures.length,
          secondsOf(card),
        ),
        op.signal,
      );
      return said === ABORTED ? "" : said;
    } catch {
      return "";
    }
  }

  /** A text is linked into a 视频卡片 whose video model needs the form: it is
   * sent behind the last field. (An empty prompt is wrong only for such a
   * model.) */
  const linkedTextBreaks = async (op: Op, id: string) =>
    genInputs(page.doc(), id).texts.length > 0 &&
    !!(await formProblem(op, id, ""));

  /** What a tool that wrote a prompt adds to its result. */
  async function formFields(op: Op, id: string, prompt: string) {
    const form = (await linkedTextBreaks(op, id))
      ? LINKED_FORM
      : await formProblem(op, id, prompt);
    return form ? { form, note: FORM_NOTE } : {};
  }

  /** The prompt of a 视频卡片 that the assistant answers for: one it wrote, one
   * of the form whoever wrote it, or none at all on a card it added itself
   * (what is sent then is what was linked in, which nobody wrote for a video
   * model). A prompt in the person's own words is theirs (undefined): never
   * checked, sent as written. */
  function ownVideoPrompt(id: string) {
    const card = byID(id);
    if (card?.kind !== "videogen") return undefined;
    const prompt = card.prompt ?? "";
    return wrote.get(id) === prompt ||
      (!prompt.trim() && itsOwn.has(id)) ||
      FORM_STARTS.some((start) => prompt.trimStart().startsWith(start))
      ? prompt
      : undefined;
  }

  /** Why the form of its prompt keeps a 视频卡片 from being offered for payment
   * ("" when it does not). */
  async function formRefusal(op: Op, id: string) {
    const prompt = ownVideoPrompt(id);
    if (prompt === undefined) return "";
    if (await linkedTextBreaks(op, id)) return LINKED_TEXT;
    const problem = await formProblem(op, id, prompt);
    return problem ? WRONG_FORM(problem) : "";
  }

  // ---- the size plan of a video --------------------------------------------------

  /** A prompt of the six sections says itself which pictures are frames of the
   * shot; why it and the plan disagree ("" when they do not, and for a prompt of
   * another form). The pictures are numbered as the card links them. */
  function frameRefusal(prompt: string, linked: string[], frames: string[]) {
    if (!/^\s*subject_definitions:/m.test(prompt)) return "";
    const called = linked.map((_, i) =>
      new RegExp(`<Picture ${i + 1}> is the (first|last) frame`).test(prompt),
    );
    const planned = linked.map((picture) => frames.includes(picture));
    const full = new Set(frames).size >= TOOL_LIMITS.frames;
    // The plan is full and the prompt calls no more pictures frames than a clip
    // has, but not the same ones: the plan lists one that the prompt does not
    // call a frame, and that one makes way, whichever of the two is linked
    // first.
    if (full && called.filter(Boolean).length <= TOOL_LIMITS.frames) {
      const missing = linked.findIndex((_, i) => called[i] && !planned[i]);
      const wrong = linked.findIndex((_, i) => planned[i] && !called[i]);
      if (missing >= 0 && wrong >= 0)
        return `blocked: the prompt makes <Picture ${missing + 1}> a frame of the shot, but the size plan does not: pass ${ref(linked[missing])} in frames in place of ${ref(linked[wrong])}, which the prompt does not call a frame.`;
    }
    for (const [i, picture] of linked.entries()) {
      const n = i + 1;
      if (planned[i] && !called[i])
        return `blocked: the size plan calls ${ref(picture)} a frame of the shot, but the prompt does not: write "<Picture ${n}> is the first frame of [Shot 1], showing ..." in subject_definitions and begin the shot from it, or "<Picture ${n}> is the last frame of [Shot 1], showing ..." and end the shot on it; or name it as the picture of a subject instead.`;
      if (planned[i] || !called[i]) continue;
      const made = `blocked: the prompt makes <Picture ${n}> a frame of the shot, but`;
      // (With the plan full, the prompt calls more pictures frames than a clip
      // has: the other case was answered above.)
      return full
        ? `${made} a clip has at most two frame pictures, its first and its last: make <Picture ${n}> the picture of a subject in subject_definitions, or disconnect it.`
        : `${made} the size plan does not: pass ${ref(picture)} in frames.`;
    }
    return "";
  }

  /** Why its size plan keeps a video the assistant wrote from being offered for
   * payment ("" when it does not). The program does the division: the model
   * knows the sizes, and does not divide them unasked. */
  function planRefusal(id: string, { viewM, subjects, frames }: SizePlan) {
    const prompt = ownVideoPrompt(id);
    if (prompt === undefined) return "";
    if (viewM === undefined || !subjects) return NO_PLAN;
    const linked = genInputs(page.doc(), id).pictures.map((p) => p.card.id);
    const named = [...subjects.flatMap((s) => s.picture ?? []), ...frames].map(
      (c) => c.id,
    );
    const stray = named.find((picture) => !linked.includes(picture));
    if (stray !== undefined)
      return `blocked: ${ref(stray)} is not a picture linked into this card.`;
    const idle = linked.find((picture) => !named.includes(picture));
    if (idle !== undefined)
      return `blocked: ${ref(idle)} is linked into this card but the size plan gives it no job. Name it as the picture of a subject or in frames, or disconnect it.`;
    const large = (sizeM: number) => sizeM / viewM >= SHAPE_SHARE;
    // A picture that is a frame of the shot, or that also shows something large
    // enough, stays linked whatever small thing names it.
    const needed = [
      ...frames,
      ...subjects.flatMap((s) => (large(s.sizeM) ? (s.picture ?? []) : [])),
    ].map((c) => c.id);
    for (const { name, sizeM, shownAs, picture } of subjects) {
      if (large(sizeM)) continue;
      // The picture that is linked only to show this small thing.
      const unlink =
        picture && !needed.includes(picture.id) ? picture.id : undefined;
      if (unlink === undefined && shownAs === "point") continue;
      const n = (viewM / sizeM).toLocaleString("en-US", {
        useGrouping: false,
        maximumFractionDigits: 0,
      });
      // Just under the limit the number rounds to 50, which would not be under.
      const share = n === "50" ? "under 1/50" : `1/${n}`;
      const small = `blocked: ${name} is ${figure(sizeM)} m in a view ${figure(viewM)} m wide, ${share} of the frame: too small to be a shape.`;
      // (Told only to disconnect, or "never a labelled subject", it has left
      // the thing out of the plan altogether, and nothing was held against
      // the prompt any more.)
      const stays =
        'it stays in subjects, with shown_as "point" and its object_words.';
      if (unlink === undefined)
        return `${small} Write it as a dot, a glint or a thin streak, give it no size in the frame, and ask again: ${stays}`;
      const apart = `Disconnect ${ref(unlink)} from this card (a picture that shows it large makes the video model draw it large)`;
      return shownAs === "point"
        ? `${small} ${apart} and ask again without that picture: ${stays}`
        : `${small} ${apart}, write it as a dot, a glint or a thin streak, never as a named thing in the prompt, and ask again: ${stays}`;
    }
    return (
      pointRefusal(prompt, subjects) ||
      frameRefusal(
        prompt,
        linked,
        frames.map((c) => c.id),
      )
    );
  }

  /** Whether the assistant was shown only a part of this text of a card: it is
   * longer than a canvas state ever shows, or the state it was last given cut
   * it (on a large canvas texts are cut harder) or only named the card. */
  function sawPart(id: string, text: string): boolean {
    if (!text) return false;
    if (runeCount(text) > TEXT_SHOWN) return true;
    try {
      const listed = (
        JSON.parse(lastState).cards as Record<string, unknown>[]
      ).find((c) => c.ref === refs.known(id));
      // (A card that is not listed in full has no place.)
      return (
        !listed ||
        !("x" in listed) ||
        "textChars" in listed ||
        "promptChars" in listed
      );
    } catch {
      return false;
    }
  }

  // ---- the tools --------------------------------------------------------------

  async function addCard(
    op: Op,
    cmd: Extract<ToolCommand, { tool: "add_card" }>,
  ): Promise<AssistOutcome> {
    const plain = t("assistWorld.label.add", {
      name: t(`assistWorld.kind.${cmd.kind}`),
    });
    const sources = cmd.links.map((c) => c.id);
    const near = cmd.near?.id;
    const early = stopped(op, undefined, plain) ?? dialogBlock(plain);
    if (early) return early;
    if (near) op.cards.add(near);
    await show(op, near ? [near] : [], t("assistWorld.intent.add"));
    const late = stopped(op, undefined, plain) ?? dialogBlock(plain);
    if (late) return late;
    mark(op, "press");
    const result = page.addCard({
      kind: cmd.kind,
      ...(near && byID(near) ? { near } : {}),
      ...(cmd.text ? { text: cmd.text } : {}),
      ...(sources.length ? { links: sources } : {}),
      ...(Object.keys(cmd.patch).length ? { options: cmd.patch } : {}),
    });
    if (!result.ok) return fail(result.reason, plain);
    const card = byID(result.id);
    const made = card ? refs.of(card) : "";
    // (As the card holds it, before the person can have touched it.)
    const prompt = card?.kind === "videogen" && cmd.text ? card.prompt : "";
    if (card?.kind === "videogen") itsOwn.add(card.id);
    if (card && prompt) wrote.set(card.id, prompt);
    if (card && cmd.text) know(seen, card.id, textOf(card), [op.call]);
    if (card) {
      op.cards.add(card.id);
      await show(op, [card.id]);
      mark(op, "point", card.id);
    }
    const form = prompt ? await formFields(op, result.id, prompt) : {};
    return done(
      JSON.stringify({
        card: made,
        ...(result.refused.length
          ? {
              not_linked: result.refused.map((r) => ({
                card: ref(r.from),
                reason: r.reason,
              })),
            }
          : {}),
        ...form,
      }),
      card && card.kind !== "group"
        ? t("assistWorld.label.add", { name: name(card.id) })
        : plain,
      [result.id],
    );
  }

  async function writeText(
    op: Op,
    { card, text, mode }: Extract<ToolCommand, { tool: "write_text" }>,
  ): Promise<AssistOutcome> {
    const id = card.id;
    const its = name(id);
    const label = t("assistWorld.label.write", { name: its });
    const read = () => {
      const c = byID(id);
      return c ? textOf(c) : undefined;
    };
    /** A long text it would replace having seen only how it begins. */
    const unseen = () => {
      const now = read() ?? "";
      const length = runeCount(now);
      return mode === "replace" &&
        sawPart(id, now) &&
        seen.get(id)?.text !== now
        ? fail(
            // (Read and written in one reply: it wrote before it had the text.)
            reading.get(id)?.text === now
              ? `you asked for this card's text (${length} characters) in this same reply and wrote before you had it: look at what read_text returned, then write again in your next reply`
              : `you have seen only the beginning of this card's text (${length} characters): call read_text first, so that nothing of it is lost when you replace it`,
            label,
            [id],
          )
        : null;
    };
    const early = block(op, [id], label) ?? unseen();
    if (early) return early;
    op.cards.add(id);
    await show(op, [id], t("assistWorld.intent.write", { name: its }));
    const late = block(op, [id], label) ?? unseen();
    if (late) return late;
    mark(op, "type", id);
    const before = read()!;
    // Where what it will know of the whole goes. Words added to a long text
    // keep what it had of that text: nothing, when it has not seen it whole;
    // words read and not yet received stay so.
    const added = mode === "append" && sawPart(id, before);
    const into = added
      ? [seen, reading].find((m) => m.get(id)?.text === before)
      : seen;
    const calls = [...(added ? (into?.get(id)?.calls ?? []) : []), op.call];
    const base = mode === "append" ? appendBase(before) : "";
    const letters = [...text];
    const pieces = Math.min(
      TYPING_PIECES,
      Math.max(1, Math.ceil(letters.length / PIECE_RUNES)),
    );
    let written = 0;
    let last = "";
    const partly = (why: string) =>
      fail(
        `${why} after ${written} of ${letters.length} characters were written; the card holds only that part`,
        label,
        [id],
      );
    for (let i = 1; i <= pieces; i++) {
      if (i > 1) {
        await sleep(WORLD_TIMES.typing, op.signal);
        if (op.signal.aborted)
          return partly(op.takenOver ? "the person took over" : "stopped");
        const current = read();
        if (current === undefined) return partly("the card was removed");
        if (page.inUse().has(id)) return partly(IN_USE);
        if (current !== last) return partly("the person changed the card");
        if (page.dialog()?.personOnly)
          return partly("the person opened a dialog");
      }
      const upTo = Math.ceil((letters.length * i) / pieces);
      const result = page.writeText(
        id,
        base + letters.slice(0, upTo).join(""),
        op.id,
      );
      if (!result.ok)
        return written
          ? partly(result.reason)
          : fail(result.reason, label, [id]);
      written = upTo;
      last = read() ?? "";
      // (Also a part, when it stops half way: those words are its own too.)
      if (card.kind === "videogen") wrote.set(id, last);
      if (into) know(into, id, last, calls);
    }
    if (card.kind !== "videogen") return done(OK, label, [id]);
    const form = await formFields(op, id, last);
    return done(JSON.stringify({ ok: true, ...form }), label, [id]);
  }

  /** The texts of a card that the canvas state can cut, under its names. */
  function textsOf(card: CanvasCard): [string, string | undefined][] {
    if (card.kind === "shot")
      return [
        ["visual", card.visual],
        ["narration", card.narration],
      ];
    if (card.kind === "script") return [["text", card.text]];
    if (!isGenCard(card)) return [];
    return [
      ["prompt", card.prompt],
      ["error", page.activity(card.id).error],
    ];
  }

  async function readText(
    op: Op,
    { card }: Extract<ToolCommand, { tool: "read_text" }>,
  ): Promise<AssistOutcome> {
    const id = card.id;
    const its = name(id);
    const label = t("assistWorld.label.read", { name: its });
    const notRead = () => stopped(op, "the card was not read", label);
    const early = notRead();
    if (early) return early;
    op.cards.add(id);
    await show(op, [id], t("assistWorld.intent.read", { name: its }));
    const late = notRead();
    if (late) return late;
    const now = byID(id);
    if (!now) return fail("the card is no longer on the canvas", label);
    mark(op, "look", id);
    // (It has them when the next reply arrives: heard().)
    reading.set(id, { text: textOf(now), calls: [op.call] });
    // Plain text, not JSON, and nothing cut: it is what the card holds.
    const parts = textsOf(now).flatMap(([part, text]) =>
      text
        ? [
            `the ${part === "prompt" ? "text" : part} of ${ref(id)} (${runeCount(text)} characters):\n${text}`,
          ]
        : [],
    );
    return done(parts.join("\n\n") || "this card has no text", label, [id]);
  }

  async function setOptions(
    op: Op,
    { card, patch }: Extract<ToolCommand, { tool: "set_options" }>,
  ): Promise<AssistOutcome> {
    const id = card.id;
    const its = name(id);
    const label = t("assistWorld.label.options", { name: its });
    const early = block(op, [id], label);
    if (early) return early;
    op.cards.add(id);
    await show(op, [id], t("assistWorld.intent.options", { name: its }));
    const late = block(op, [id], label);
    if (late) return late;
    mark(op, "press", id);
    const result = page.setOptions(id, patch);
    return result.ok ? done(OK, label, [id]) : fail(result.reason, label, [id]);
  }

  async function linkCards(
    op: Op,
    {
      tool,
      from,
      to,
    }: Extract<ToolCommand, { tool: "connect" | "disconnect" }>,
  ): Promise<AssistOutcome> {
    const both = [from.id, to.id];
    const label = t(`assistWorld.label.${tool}`, {
      from: name(from.id),
      to: name(to.id),
    });
    // A picture linked to a 文字稿 or 镜头 goes from the picture, whichever way
    // it was asked for; with a card that generates the direction is what it is.
    const eitherWay = !isGenCard(from) && !isGenCard(to);
    const receiver = eitherWay && to.kind === "image" ? from.id : to.id;
    const linkOf = () =>
      page
        .doc()
        .links.find(
          (l) =>
            (l.from === from.id && l.to === to.id) ||
            (eitherWay && l.from === to.id && l.to === from.id),
        );
    const missing = () =>
      fail(`there is no link from ${ref(from.id)} to ${ref(to.id)}`, label);
    const guard = () =>
      block(op, [receiver], label) ??
      (both.every(byID)
        ? tool === "disconnect" && !linkOf()
          ? missing()
          : null
        : fail("the card is no longer on the canvas", label));
    const early = guard();
    if (early) return early;
    op.cards.add(from.id).add(to.id);
    await show(op, both, t(`assistWorld.intent.${tool}`));
    const mid = guard();
    if (mid) return mid;
    mark(op, "drag", from.id);
    const target = byID(to.id);
    if (target) await glideToRect(op, onScreen(target));
    const late = guard();
    if (late) return late;
    const result =
      tool === "connect"
        ? page.link(from.id, to.id)
        : page.unlink(linkOf()!.id);
    if (!result.ok) return fail(result.reason, label, both);
    mark(op, "point", to.id);
    return done(OK, label, both);
  }

  async function moveCards(
    op: Op,
    { moves }: Extract<ToolCommand, { tool: "move_cards" }>,
  ): Promise<AssistOutcome> {
    const ids = moves.map((m) => m.card.id);
    const label = t("assistWorld.label.move", { count: ids.length });
    // A 分组 takes its members along, so they must be free too.
    const touched = () => {
      const all = cards();
      return [
        ...ids,
        ...all
          .filter((c) => c.kind === "group" && ids.includes(c.id))
          .flatMap((g) => membersOfGroup(all, g).map((c) => c.id)),
      ];
    };
    const early = block(op, touched(), label);
    if (early) return early;
    for (const id of touched()) op.cards.add(id);
    await show(op, ids, t("assistWorld.intent.move"));
    const late = block(op, touched(), label);
    if (late) return late;
    mark(op, "drag", ids[0]);
    const result = page.move(
      moves.map((m) => ({ id: m.card.id, x: m.x, y: m.y })),
    );
    if (!result.ok) return fail(result.reason, label, ids);
    const first = byID(ids[0]);
    if (first) {
      await glideToRect(op, onScreen(first));
      mark(op, "point", first.id);
    }
    return done(OK, label, ids);
  }

  async function arrange(op: Op): Promise<AssistOutcome> {
    const label = t("assistWorld.label.arrange");
    const guard = () => {
      const early = stopped(op, undefined, label) ?? dialogBlock(label);
      if (early) return early;
      const used = page.inUse();
      const busy = cards().find((c) => used.has(c.id));
      return busy
        ? fail(
            `the person is using a card (${ref(busy.id)}); arranging would move it`,
            label,
            [busy.id],
          )
        : null;
    };
    const early = guard();
    if (early) return early;
    await glideToMiddle(op, t("assistWorld.intent.arrange"));
    const late = guard();
    if (late) return late;
    mark(op, "press");
    const result = page.arrange();
    return result.ok ? done(OK, label) : fail(result.reason, label);
  }

  async function pointAt(
    op: Op,
    { cards: targets, note }: Extract<ToolCommand, { tool: "point_at" }>,
  ): Promise<AssistOutcome> {
    const ids = targets.map((c) => c.id);
    const label = t("assistWorld.label.point", { names: names(ids) });
    const early = stopped(op, undefined, label);
    if (early) return early;
    // The one tool that moves the view whatever the person is doing. It takes no
    // card over: a press on what it points at is what was asked for.
    page.reveal(ids);
    const present = cards().filter((c) => ids.includes(c.id));
    if (!present.length)
      return fail("the card is no longer on the canvas", label);
    const rect = onScreen(boundsOf(present)!);
    // The note is on the ring, which stays for a while: once is enough.
    await glideToRect(op, rect, t("assistWorld.intent.point"));
    const late = stopped(op, "the cards were brought into view", label);
    if (late) return late;
    pointer()?.act("point");
    pointer()?.ring(rect, note, WORLD_TIMES.pointing);
    return done(OK, label, ids);
  }

  async function deleteCards(
    op: Op,
    { cards: targets }: Extract<ToolCommand, { tool: "delete_cards" }>,
  ): Promise<AssistOutcome> {
    const ids = targets.map((c) => c.id);
    const counted = (count: number) => t("assistWorld.label.delete", { count });
    const early = stopped(op) ?? dialogBlock(counted(ids.length));
    if (early) return early;
    const plan = page.removalPlan(ids);
    if (!plan.ok) return fail(plan.reason, counted(ids.length), ids);
    const all = plan.ids;
    const label = counted(all.length);
    const busy = block(op, all, label);
    if (busy) return busy;
    for (const id of all) op.cards.add(id);
    await show(op, ids, t("assistWorld.intent.delete"));
    const late = block(op, all, label);
    if (late) return late;
    const question = t("assistWorld.delete.question", {
      count: all.length,
      names: names(all),
    });
    const allowed = await theirs(op, op.context.approve(question));
    const ended = stopped(op, "nothing was deleted", label);
    if (allowed === ABORTED || ended) return ended!;
    if (!allowed)
      return done("declined", t("assistWorld.label.deleteDeclined"), ids);
    // The canvas went on while they were deciding.
    const after = block(op, all, label);
    if (after) return after;
    const again = page.removalPlan(ids);
    if (!again.ok) return fail(again.reason, label, ids);
    if (
      again.ids.length !== all.length ||
      again.ids.some((id) => !all.includes(id))
    )
      return fail(
        "the canvas changed while the person was deciding, so nothing was deleted; look at it again",
        label,
      );
    const gone = all.map(ref);
    mark(op, "press");
    const result = page.remove(ids);
    return result.ok
      ? done(JSON.stringify({ ok: true, deleted: gone }), label)
      : fail(result.reason, label, ids);
  }

  async function requestGeneration(
    op: Op,
    { card, again, plan }: Extract<ToolCommand, { tool: "request_generation" }>,
  ): Promise<AssistOutcome> {
    const id = card.id;
    const its = name(id);
    const label = t("assistWorld.label.generate", { name: its });
    /** The person was not asked, or what they were asked was taken back:
     * nothing failed, and the row says in a sentence of its own what was. */
    const notAsked = (
      content: string,
      row: "checked" | "blocked" | "unchanged" | "withdrawn",
    ): AssistOutcome => ({
      ...fail(
        content,
        t(`assistWorld.label.${row}`, { name: its }),
        // (A card that has gone cannot be shown.)
        byID(id) ? [id] : undefined,
      ),
      plain: true,
    });
    /** What keeps the card from being offered now (see block): no window was
     * opened, so nothing failed either. A turn that was stopped stays that. */
    const barred = (what?: string) => {
      const halted = stopped(op, what, label);
      if (halted) return halted;
      const no = block(op, [id], label);
      return no && notAsked(no.content, "blocked");
    };
    const early = barred();
    if (early) return early;
    op.cards.add(id);
    await show(op, [id], t("assistWorld.intent.generate"));
    const late = barred();
    if (late) return late;
    mark(op, "point", id);
    // A video prompt in the wrong form is not offered for payment, nor is one
    // whose size plan does not hold.
    const wrongForm = await formRefusal(op, id);
    // The check took a moment.
    const moved = barred("no confirmation was opened and nothing was sent");
    if (moved) return moved;
    const refusal = wrongForm || planRefusal(id, plan);
    if (refusal) return notAsked(refusal, "checked");
    const current = byID(id) as CanvasGenCard;
    const sent = {
      card: ref(id),
      kind: MODEL_KIND[current.kind],
      prompt: clampRunes(current.prompt ?? "", 400),
      options: genOptions(current, page.info().ratio),
      inputs: inputRefs(page.doc(), id, refs),
    };
    // A video of hers is not offered without words: the person would be asked
    // to pay with nothing said about the clip. Once for a prompt: a model that
    // cannot put words and a call in one reply is not locked out.
    const prompt = ownVideoPrompt(id);
    const quiet =
      prompt !== undefined &&
      op.context.said === false &&
      unsaid.get(id) !== prompt;
    let held = false;
    let opened = false;
    let waiting = false;
    let decision: GenDecision;
    try {
      const asked = page.requestGeneration(id, {
        signal: op.signal,
        // An unchanged card is not asked about again, unless another try of it
        // is what the person asked for. Words are asked for only here, where
        // the window would open.
        planned: ({ repeat }) => {
          if (repeat && !again) return false;
          held = quiet;
          return !held;
        },
        // Until its window is there a press on the card or Escape is still a
        // takeover: from here on they are the person's answer.
        opening() {
          opened = true;
          op.armed = false;
          if (!op.signal.aborted) {
            waiting = true;
            op.context.waiting?.(true);
          }
          const at = aim(onScreen(current));
          void glide(op, at.x, at.y, t("assistWorld.intent.decide"));
        },
      });
      const first = await until(asked, op.signal);
      if (first !== ABORTED) decision = first;
      else if (!opened)
        return stopped(
          op,
          "no confirmation was opened and nothing was sent",
          label,
        )!;
      // The signal closes the window; a 确认 that came first stands.
      else decision = await asked;
    } finally {
      if (waiting) op.context.waiting?.(false);
    }
    if (decision === "withdrawn")
      return notAsked(WITHDRAWN + ASK_AGAIN, "withdrawn");
    // (The page's word for a window that planned() kept closed.)
    if (decision === "unchanged" && held) {
      unsaid.set(id, prompt!);
      return notAsked(NOT_SAID, "checked");
    }
    if (decision === "unchanged") {
      // What became of the request it is unchanged since.
      const { state, brought, recoverable } = page.activity(id);
      const why =
        state === "unknown"
          ? UNCHANGED_UNKNOWN
          : state === "failed" && !brought && !recoverable
            ? UNCHANGED_FAILED
            : state === "idle" || state === "paused"
              ? UNCHANGED_NO_RESULT
              : UNCHANGED;
      return notAsked(why, "unchanged");
    }
    if (decision === "confirmed")
      return done(
        `confirmed: ${JSON.stringify(sent)}`,
        t("assistWorld.label.confirmed", { name: its }),
        [id],
      );
    if (decision === "declined")
      return done("declined", t("assistWorld.label.declined", { name: its }), [
        id,
      ]);
    return notAsked(`blocked: ${decision.blocked}`, "blocked");
  }

  // ---- controls ---------------------------------------------------------------

  /** The control as it is now, when the assistant may use it; else why not. */
  function usable(
    control: string,
    label: (c: PageControl) => string,
  ): { c: PageControl } | { no: AssistOutcome } {
    const c = page.controls().find((x) => x.id === control);
    if (!c)
      return {
        no: fail(
          `there is no control ${control.slice(0, 40)} now: use the ids in the newest canvas_state`,
        ),
      };
    if (c.personOnly || c.secret)
      return {
        no: {
          ok: false,
          refused: true,
          content: REFUSED,
          label: t("assistWorld.label.personOnly", { control: c.name }),
        },
      };
    const its = label(c);
    const dialog = dialogBlock(its);
    if (dialog) return { no: dialog };
    const used = c.cardID ? useBlock([c.cardID], its) : null;
    if (used) return { no: used };
    if (c.off)
      return {
        no: fail(
          `this control is switched off${c.state ? `: ${c.state}` : ""}`,
          its,
        ),
      };
    return { c };
  }

  /**
   * What only the person may press is shown to them: the pointer goes to it and
   * rings it, and the refusal stands. The control is not taken over, so their
   * press on it is no takeover. A secret field is left unmarked, and so is a
   * control that is switched off (their press would do nothing), and anything
   * while a window is open, or off the stage (the header's buttons): no ring
   * can be drawn there, and 这个 would mean nothing.
   */
  async function theirsToPress(
    op: Op,
    control: string,
    refusal: AssistOutcome,
  ): Promise<AssistOutcome> {
    const c = page.controls().find((x) => x.id === control);
    if (!c?.personOnly || c.secret || c.off || page.dialog()) return refusal;
    const rect = page.controlRect(control);
    if (!rect || !meets(rect, page.area())) return refusal;
    await glideToRect(op, rect, t("assistWorld.intent.personOnly"));
    const there = page.controlRect(control);
    // (They may have pressed it on the way, and a window opened.)
    if (!op.signal.aborted && there && !page.dialog())
      pointer()?.ring(there, "", WORLD_TIMES.pointing);
    return { ...refusal, ...(c.cardID ? { cards: [c.cardID] } : {}) };
  }

  /** Points at a control and checks it again on arrival. */
  async function reach(
    op: Op,
    control: string,
    label: (c: PageControl) => string,
    intent: (c: PageControl) => string,
  ): Promise<{ c: PageControl } | { no: AssistOutcome }> {
    const early = stopped(op);
    if (early) return { no: early };
    const first = usable(control, label);
    if ("no" in first)
      return { no: await theirsToPress(op, control, first.no) };
    op.control = control;
    if (first.c.cardID) op.cards.add(first.c.cardID);
    const rect = page.controlRect(control);
    if (rect) await glideToRect(op, rect, intent(first.c));
    const late = stopped(op, undefined, label(first.c));
    if (late) return { no: late };
    const second = usable(control, label);
    if ("no" in second) return second;
    const there = page.controlRect(control);
    if (there) pointer()?.ring(there, "", WORLD_TIMES.ring);
    return second;
  }

  /** After a press: what the app asked of the person, if it asked anything. */
  async function pressed(
    op: Op,
    press: Awaitable<PressResult>,
    label: string,
  ): Promise<AssistOutcome> {
    const result = await until(press, op.signal);
    if (result === ABORTED)
      return stopped(op, "while it was being pressed; look again", label)!;
    if (!result.ok) return fail(result.reason, label);
    if (!result.decision) return done(OK, label);
    op.context.waiting?.(true);
    try {
      let decision = await theirs(op, result.decision);
      // The page closes the window as the signal aborts; a 确认 that came first
      // stands.
      if (decision === ABORTED) decision = await result.decision;
      if (decision === "withdrawn") return fail(WITHDRAWN, label);
      return done(
        JSON.stringify({
          ok: true,
          person: decision,
          ...(decision === "confirmed"
            ? { note: "the canvas state shows what became of it" }
            : {}),
        }),
        label,
      );
    } finally {
      op.context.waiting?.(false);
    }
  }

  async function press(op: Op, control: string): Promise<AssistOutcome> {
    const label = (c: PageControl) =>
      t("assistWorld.label.press", { control: c.name });
    const found = await reach(op, control, label, (c) =>
      t("assistWorld.intent.press", { control: c.name }),
    );
    if ("no" in found) return found.no;
    pointer()?.act("press");
    return pressed(op, page.pressControl(control, op.signal), label(found.c));
  }

  async function typeText(
    op: Op,
    control: string,
    text: string,
  ): Promise<AssistOutcome> {
    const label = (c: PageControl) =>
      t("assistWorld.label.type", { control: c.name });
    const found = await reach(op, control, label, (c) =>
      t("assistWorld.intent.type", { control: c.name }),
    );
    if ("no" in found) return found.no;
    const its = label(found.c);
    if (!found.c.fillable) return fail("this control is not a text field", its);
    pointer()?.act("type");
    // The box under a card takes its prompt this way too.
    const itsCard = () => (found.c.cardID ? byID(found.c.cardID) : undefined);
    const promptNow = () => {
      const card = itsCard();
      return card?.kind === "videogen" ? card.prompt : undefined;
    };
    const before = promptNow();
    const out = await pressed(op, page.typeInto(control, text, op.signal), its);
    // It knows the whole of what it typed, whoever had written that before.
    const held = itsCard();
    if (held && textOf(held) === text) know(seen, held.id, text, [op.call]);
    // Words that were there already and were not typed again stay the person's.
    if (promptNow() === text && (out.ok || before !== text))
      wrote.set(found.c.cardID!, text);
    return out;
  }

  async function pressKey(
    op: Op,
    key: "Escape" | "Enter",
  ): Promise<AssistOutcome> {
    const label = t("assistWorld.label.key", { key });
    const early = stopped(op, undefined, label) ?? dialogBlock(label);
    if (early) return early;
    pointer()?.act("press");
    return pressed(op, page.pressKey(key, op.signal), label);
  }

  async function lookAt(
    op: Op,
    { card }: Extract<ToolCommand, { tool: "look_at_image" }>,
  ): Promise<AssistOutcome> {
    const id = card.id;
    const label = t("assistWorld.label.look", { name: name(id) });
    const picture =
      card.kind === "image"
        ? card.assetID
        : card.kind === "imagegen"
          ? genChosen(card)
          : card.kind === "shot"
            ? chosenOf(card)
            : "";
    if (!picture) return fail("this card has no picture yet", label, [id]);
    // As for a video: not pointed at for a model that would not be shown it.
    if (!page.sees())
      return fail("this language model cannot see pictures", label, [id]);
    op.cards.add(id);
    await show(op, [id], t("assistWorld.intent.look"));
    const late = stopped(op, "the picture was not looked at", label);
    if (late) return late;
    mark(op, "look", id);
    return {
      ...done(`the picture of ${ref(id)} is attached`, label, [id]),
      image: picture,
    };
  }

  async function lookAtVideo(
    op: Op,
    { card, at }: Extract<ToolCommand, { tool: "look_at_video" }>,
  ): Promise<AssistOutcome> {
    const id = card.id;
    const label = t("assistWorld.label.lookVideo", { name: name(id) });
    const notLooked = () => stopped(op, "the video was not looked at", label);
    // The card's chosen video, else its newest finished one.
    const clip = genChosen(card);
    if (!clip)
      return fail(
        page.activity(id).state === "working"
          ? "the video of this card is still being made"
          : "this card has no finished video yet",
        label,
        [id],
      );
    // Frames no one would be shown are not made.
    if (!page.sees())
      return fail("this language model cannot see pictures", label, [id]);
    op.cards.add(id);
    await show(op, [id], t("assistWorld.intent.lookVideo"));
    const early = notLooked();
    if (early) return early;
    mark(op, "look", id);
    const frames = await until(
      page.captureClip(clip, at, op.signal),
      op.signal,
    );
    if (frames === ABORTED) return notLooked()!;
    const late = notLooked();
    if (late) return late;
    if (!frames.ok) return fail(frames.reason, label, [id]);
    // A stop while the program takes the picture leaves it in memory: no result
    // names it, so nothing is sent, and newer pictures push it out.
    const kept = await until(page.keepPicture(frames.data), op.signal);
    if (kept === ABORTED) return notLooked()!;
    if (!kept.ok) return fail(kept.reason, label, [id]);
    const times = frames.times.map((time) => `${time.toFixed(1)} s`);
    const video = `the ${Math.round(frames.duration * 10) / 10} s video of ${ref(id)}`;
    // Not to be taken for what another request was to give. A failed request
    // whose video can still be had stays on the card, also after a later one
    // has finished and is forgotten: it need not be the newest.
    const { state, brought, recoverable } = page.activity(id);
    const other =
      state === "working"
        ? "This is the card's earlier video: its newest request is still being made."
        : state !== "failed"
          ? ""
          : recoverable
            ? "A request of this card failed and its video can still be downloaded; this video is not that one."
            : "This is the card's earlier video: its newest request failed.";
    const earlier = other && !brought?.includes(clip) ? ` ${other}` : "";
    return {
      ...done(
        at === undefined
          ? `4 frames of ${video} are attached as one picture: ${times.slice(0, -1).join(", ")} and ${times.at(-1)}, left to right, top to bottom. Frames do not show motion or sound. Small details may be lost at this size: pass at for one larger frame (at 0 is the first frame).${earlier}`
          : `the frame at ${times[0]} of ${video} is attached${earlier && `.${earlier}`}`,
        label,
        [id],
      ),
      image: kept.id,
    };
  }

  function carry(op: Op, cmd: ToolCommand): Promise<AssistOutcome> {
    switch (cmd.tool) {
      case "add_card":
        return addCard(op, cmd);
      case "write_text":
        return writeText(op, cmd);
      case "read_text":
        return readText(op, cmd);
      case "set_options":
        return setOptions(op, cmd);
      case "connect":
      case "disconnect":
        return linkCards(op, cmd);
      case "move_cards":
        return moveCards(op, cmd);
      case "arrange":
        return arrange(op);
      case "point_at":
        return pointAt(op, cmd);
      case "delete_cards":
        return deleteCards(op, cmd);
      case "request_generation":
        return requestGeneration(op, cmd);
      case "press":
        return press(op, cmd.control);
      case "type_text":
        return typeText(op, cmd.control, cmd.text);
      case "press_key":
        return pressKey(op, cmd.key);
      case "look_at_image":
        return lookAt(op, cmd);
      case "look_at_video":
        return lookAtVideo(op, cmd);
    }
  }

  /** A request_generation that the check of its arguments refuses (a size plan
   * that is none, an unknown card): the person was not asked, and the row says
   * that, with the card's name when the call names one. */
  function unchecked(content: string, ref: unknown): AssistOutcome {
    const card = typeof ref === "string" ? lookup(ref) : undefined;
    return {
      ...(card && card !== "gone"
        ? fail(
            content,
            t("assistWorld.label.checked", { name: name(card.id) }),
            [card.id],
          )
        : fail(content, t("assistWorld.label.checkedCall"))),
      plain: true,
    };
  }

  async function run(
    call: AssistCall,
    context: AssistRunContext,
  ): Promise<AssistOutcome> {
    if (context.signal.aborted) return fail("stopped: nothing was changed");
    const stop = new AbortController();
    const abort = () => stop.abort();
    // Kept after the call: the page holds this signal for a confirmation that
    // may still be on its way, and a later 停止 has to reach it. (The turn's
    // signal goes with the turn.)
    context.signal.addEventListener("abort", abort, { once: true });
    const op: Op = {
      signal: stop.signal,
      context,
      id: `${++calls}:${call.id}`,
      call: callKey(call),
      armed: true,
      cards: new Set(),
      control: "",
      takenOver: false,
    };
    let off = () => {};
    try {
      off = page.onPersonInput((input) => {
        if (!op.armed || op.signal.aborted) return;
        const mine =
          input.kind === "escape" ||
          (input.kind === "press" &&
            ((input.cardID !== undefined && op.cards.has(input.cardID)) ||
              (input.controlID !== undefined &&
                input.controlID === op.control)));
        if (!mine) return;
        op.takenOver = true;
        stop.abort();
        pointer()?.takeover();
        pointer()?.ring(null);
        for (const listener of [...takeovers]) listener();
      });
      const checked = checkTool(call.name, call.input, lookup);
      if (!checked.ok)
        return call.name === "request_generation"
          ? unchecked(checked.content, call.input?.card)
          : fail(checked.content);
      return await carry(op, checked.cmd);
    } catch (error) {
      return fail(
        `the canvas could not do that: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      off();
    }
  }

  return {
    observe() {
      try {
        const doc = page.doc();
        const area = page.area();
        unheard = [...unheard, ...page.takePersonActs()].slice(-50);
        lastState = buildObservation(
          {
            ...page.info(),
            cards: doc.cards,
            links: doc.links,
            view: page.view(),
            area: { w: area.width, h: area.height },
            selected: page.selection(),
            inUse: page.inUse(),
            activity: (id) => page.activity(id),
            controls: page.controls(),
            dialog: page.dialog(),
            person: unheard,
          },
          refs,
          t,
        );
        return lastState;
      } catch {
        return JSON.stringify({ notes: ["the canvas could not be read"] });
      }
    },
    heard() {
      unheard = [];
      // What was read went with that step.
      for (const [id, known] of reading) seen.set(id, known);
      reading.clear();
    },
    sending(turns) {
      // Old turns are trimmed away: what only they held it no longer has.
      const there = new Set(
        turns.flatMap((turn) =>
          turn.role === "assistant" ? toolUses(turn.blocks).map(callKey) : [],
        ),
      );
      for (const known of [seen, reading])
        for (const [id, { calls }] of known)
          if (!calls.every((call) => there.has(call))) known.delete(id);
    },
    signature() {
      try {
        const doc = page.doc();
        return canvasSignature({
          view: page.view(),
          controls: page.controls(),
          ratio: page.info().ratio,
          cards: doc.cards,
          links: doc.links,
          activity: (id) => page.activity(id),
          dialog: page.dialog(),
        });
      } catch {
        return "";
      }
    },
    working() {
      // (Pictures asked for from the toolbar are no cards until they are there.)
      return (
        page.generating() ||
        page.doc().cards.some((c) => {
          const { state, clip } = page.activity(c.id);
          return state === "working" || clip === "working";
        })
      );
    },
    run,
    forget() {
      seen.clear();
      reading.clear();
      unsaid.clear();
    },
    setPhase(phase) {
      pointer()?.setPhase(phase);
    },
    onTakeover(listener) {
      takeovers.add(listener);
      return () => void takeovers.delete(listener);
    },
    onAct(listener) {
      return page.onPersonInput((input) => {
        if (input.kind === "act") listener();
      });
    },
  };
}
