// 出图卡片, 视频卡片 and 音频卡片 (0.9.18): the pure part. Sizes, limits and
// defaults, what may be linked into them (the "input" links), the text that is
// sent, what happens to the request ids and results on a card, and where the
// composer goes. The limits match internal/core/canvas.go. No React, no text
// table: it can be tested without a browser.
import type {
  CanvasAudioGenCard,
  CanvasCard,
  CanvasImageGenCard,
  CanvasLink,
  CanvasVideoGenCard,
} from "../api";
import type { GenKind, GenRequestState } from "./genDriver";
import type { Doc } from "./history";
import type { Rect, Size, View } from "./geometry";

export type CanvasGenCard =
  | CanvasImageGenCard
  | CanvasVideoGenCard
  | CanvasAudioGenCard;

export const GEN_KINDS: readonly GenKind[] = [
  "imagegen",
  "videogen",
  "audiogen",
];
export const isGenKind = (kind: string): kind is GenKind =>
  (GEN_KINDS as readonly string[]).includes(kind);
export const isGenCard = (card: CanvasCard): card is CanvasGenCard =>
  isGenKind(card.kind);

// ---- limits and defaults ----------------------------------------------------------------------------

/** At most this many cards of each of the three kinds on a canvas. */
export const MAX_GEN_CARDS = 60;
export const GEN_PROMPT_MAX: Record<GenKind, number> = {
  imagegen: 2000,
  // (The video model's prompt form, with pictures linked in, is long.)
  videogen: 6000,
  audiogen: 3000,
};
export const GEN_MAX_COUNT = 4;
export const GEN_MIN_SECONDS = 3;
export const GEN_MAX_SECONDS = 15;
export const GEN_DEFAULT_SECONDS = 5;
export const GEN_RATIOS = ["9:16", "16:9", "1:1", "3:4", "4:3"] as const;
export const GEN_VOICES = ["", "stella", "tide"] as const;
/** The most results a card keeps: pictures, videos, recordings. */
export const GEN_MAX_RESULTS: Record<GenKind, number> = {
  imagegen: 24,
  videogen: 6,
  audiogen: 12,
};
/** The most request ids a card holds. */
export const GEN_MAX_REQUESTS = 8;
/** The most pictures an 出图卡片 counts as not having come (`missed`). */
export const GEN_MAX_MISSED = GEN_MAX_REQUESTS * GEN_MAX_COUNT;
/** Pictures that may be linked into a card (an 音频卡片 takes none), and 文字稿. */
export const GEN_MAX_PICTURES: Record<GenKind, number> = {
  imagegen: 4,
  videogen: 9,
  audiogen: 0,
};
export const GEN_MAX_TEXTS = 3;

// ---- sizes ------------------------------------------------------------------------------------------

/** The title row of a card, in the card's own units. */
export const GEN_HEAD = 36;
/**
 * The size a new card has (canvas units). The width is also the width the card
 * is laid out at; the page scales the contents with the card.
 */
export const GEN_SIZE: Record<GenKind, Size> = {
  imagegen: { w: 320, h: 300 },
  videogen: { w: 320, h: 300 },
  audiogen: { w: 340, h: 150 },
};

export function newGenCard(
  kind: GenKind,
  id: string,
  spot: { x: number; y: number },
): CanvasGenCard {
  return {
    id,
    kind,
    x: spot.x,
    y: spot.y,
    w: GEN_SIZE[kind].w,
    h: GEN_SIZE[kind].h,
  };
}

/** "16:9" as a number (width over height); 9:16 when it is no ratio. */
export function aspectOf(ratio: string) {
  const [a, b] = ratio.split(":").map(Number);
  return a > 0 && b > 0 ? a / b : 9 / 16;
}

/**
 * The card as tall as a picture or video of this shape needs at its width (an
 * 音频卡片 keeps its size). The same object when nothing changes.
 */
export function fitCard<T extends CanvasCard>(card: T, aspect: number): T {
  if (card.kind !== "imagegen" && card.kind !== "videogen") return card;
  if (!(aspect > 0) || !Number.isFinite(aspect)) return card;
  const base = GEN_SIZE[card.kind].w;
  const shape = Math.min(3, Math.max(1 / 3, aspect));
  const h = Math.round(((GEN_HEAD + base / shape) * card.w) / base);
  return Math.abs(h - card.h) <= 1 ? card : { ...card, h };
}

/** The card at its empty size again, at the width it has (a copy of a card). */
export function emptySized<T extends CanvasCard>(card: T): T {
  if (!isGenKind(card.kind)) return card;
  const size = GEN_SIZE[card.kind];
  return { ...card, h: Math.round((size.h * card.w) / size.w) };
}

// ---- options ----------------------------------------------------------------------------------------

export const countOf = (card: CanvasCard) =>
  card.kind === "imagegen" && card.count ? card.count : 1;
export const secondsOf = (card: CanvasCard) =>
  card.kind === "videogen" && card.seconds ? card.seconds : GEN_DEFAULT_SECONDS;
export const ratioOf = (card: CanvasCard, canvasRatio: string) =>
  (card.kind === "imagegen" || card.kind === "videogen") && card.ratio
    ? card.ratio
    : canvasRatio;
export const promptOf = (card: CanvasCard) =>
  isGenCard(card) ? (card.prompt ?? "") : "";

/** A prompt is measured in characters as the program counts them (code points). */
export const promptLength = (text: string) => [...text].length;
export function cutPrompt(text: string, max: number) {
  const chars = [...text];
  return chars.length > max ? chars.slice(0, max).join("") : text;
}

/**
 * The card with these options. Only the options of its kind are taken, and only
 * values the program accepts; a default is left out. Null when nothing changes.
 */
export function withOptions(
  card: CanvasCard,
  patch: {
    count?: number;
    ratio?: string;
    seconds?: number;
    voice?: string;
  },
): CanvasCard | null {
  if (!isGenCard(card)) return null;
  const next = { ...card } as Record<string, unknown>;
  const put = (key: string, value: unknown, fallback: unknown) => {
    if (value === fallback) delete next[key];
    else next[key] = value;
  };
  const whole = (v: number, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  if (
    card.kind === "imagegen" &&
    patch.count !== undefined &&
    whole(patch.count, 1, GEN_MAX_COUNT)
  )
    put("count", patch.count, 1);
  if (
    (card.kind === "imagegen" || card.kind === "videogen") &&
    patch.ratio !== undefined &&
    (patch.ratio === "" || /^[1-9]\d?:[1-9]\d?$/.test(patch.ratio))
  )
    put("ratio", patch.ratio, "");
  if (
    card.kind === "videogen" &&
    patch.seconds !== undefined &&
    whole(patch.seconds, GEN_MIN_SECONDS, GEN_MAX_SECONDS)
  )
    put("seconds", patch.seconds, GEN_DEFAULT_SECONDS);
  if (
    card.kind === "audiogen" &&
    patch.voice !== undefined &&
    (GEN_VOICES as readonly string[]).includes(patch.voice)
  )
    put("voice", patch.voice, "");
  return JSON.stringify(next) === JSON.stringify(card)
    ? null
    : (next as CanvasCard);
}

// ---- where results and requests live ----------------------------------------------------------------

/** The result ids of a card: pictures, videos or recordings, oldest first. */
export function genResults(card: CanvasCard): string[] {
  if (card.kind === "imagegen") return card.candidates ?? [];
  if (card.kind === "videogen") return card.clips ?? [];
  if (card.kind === "audiogen") return card.audios ?? [];
  return [];
}

/** The result the card shows: the chosen one, else the newest ("" with none). */
export function genChosen(card: CanvasCard): string {
  const all = genResults(card);
  const pick =
    card.kind === "imagegen"
      ? card.chosen
      : card.kind === "videogen"
        ? card.chosenClip
        : card.kind === "audiogen"
          ? card.chosenAudio
          : "";
  return pick && all.includes(pick) ? pick : (all[all.length - 1] ?? "");
}

export function genRequests(card: CanvasCard): string[] {
  if (card.kind === "imagegen") return card.requests ?? [];
  if (card.kind === "videogen") return card.clipRequests ?? [];
  if (card.kind === "audiogen") return card.audioRequests ?? [];
  return [];
}

const FIELDS = {
  imagegen: ["candidates", "chosen", "requests"],
  videogen: ["clips", "chosenClip", "clipRequests"],
  audiogen: ["audios", "chosenAudio", "audioRequests"],
} as const;

/** The card with these results and this pick ("" means the newest). */
export function withGenResults(
  card: CanvasCard,
  results: string[],
  chosen: string,
): CanvasCard {
  if (!isGenCard(card)) return card;
  const [list, pick] = FIELDS[card.kind];
  const next = { ...card } as Record<string, unknown>;
  if (results.length) next[list] = results;
  else delete next[list];
  if (chosen && results.includes(chosen)) next[pick] = chosen;
  else delete next[pick];
  return next as CanvasCard;
}

export function withGenRequests(
  card: CanvasCard,
  requests: string[],
): CanvasCard {
  if (!isGenCard(card)) return card;
  const key = FIELDS[card.kind][2];
  const next = { ...card } as Record<string, unknown>;
  if (requests.length) next[key] = requests;
  else delete next[key];
  return next as CanvasCard;
}

/** The field methods of one kind's driver (genDriver.ts), by the names above. */
export const genSlots = (kind: GenKind) => ({
  kind,
  results: genResults,
  chosen: genChosen,
  requests: genRequests,
  withResults: withGenResults,
  withRequests: withGenRequests,
});
export type GenSlots = ReturnType<typeof genSlots>;

// ---- requests ---------------------------------------------------------------------------------------

/**
 * A request of this card is still being made (or nothing is known about it yet):
 * the card is not sent again, deleted or undone away.
 */
export function isRunning(
  card: CanvasCard,
  states: ReadonlyMap<string, GenRequestState>,
) {
  return genRequests(card).some((id) => {
    const s = states.get(id);
    return !s || s.state === "waiting" || s.state === "unsent";
  });
}

/**
 * Some of a request is held back, not sent yet: the card may be sent again, but
 * not deleted or undone away (those pictures could still be sent and charged,
 * with no card to land on).
 */
export function isHeld(
  card: CanvasCard,
  states: ReadonlyMap<string, GenRequestState>,
) {
  return genRequests(card).some((id) => states.get(id)?.state === "paused");
}

/** The waiting request the card shows the time of (the latest one). */
export function waitingRequest(
  card: CanvasCard,
  states: ReadonlyMap<string, GenRequestState>,
): GenRequestState | null {
  const ids = genRequests(card);
  for (let i = ids.length - 1; i >= 0; i--) {
    const s = states.get(ids[i]);
    if (s?.state === "waiting") return s;
  }
  return null;
}

/**
 * What the card has to say about a request: a held-back one first (it waits for
 * the person), else what did not come of the latest one (failed or 结果未知);
 * null when a request is still under way or the latest one is fine.
 */
export function latestProblem(
  card: CanvasCard,
  states: ReadonlyMap<string, GenRequestState>,
): GenRequestState | null {
  if (isRunning(card, states)) return null;
  const ids = genRequests(card);
  const held = ids.find((id) => states.get(id)?.state === "paused");
  if (held) return states.get(held)!;
  const last = states.get(ids[ids.length - 1] ?? "");
  return last && (last.state === "failed" || last.state === "unknown")
    ? last
    : null;
}

/** What a card's title row and simple face say about it. */
export function genStatus(
  card: CanvasCard,
  states: ReadonlyMap<string, GenRequestState>,
): "working" | "paused" | "unknown" | "failed" | "done" | null {
  if (isRunning(card, states)) return "working";
  const problem = latestProblem(card, states);
  if (problem)
    return problem.state === "unknown" || problem.state === "paused"
      ? problem.state
      : "failed";
  return genResults(card).length ? "done" : null;
}

/**
 * The card with a new request written on it (before it is sent). Failed ones
 * are let go, except one whose result can still be had for nothing (`recover`);
 * so is the one a 重试 replaces, unless it is 结果未知: that stays, its result may
 * still come. No more than GEN_MAX_REQUESTS are kept, the oldest going first.
 */
export function recordGenRequest(
  slots: GenSlots,
  card: CanvasCard,
  requestID: string,
  states: ReadonlyMap<string, GenRequestState>,
  replaces = "",
): CanvasCard {
  const kept = slots.requests(card).filter((id) => {
    const s = states.get(id);
    if (id === requestID) return false;
    if (id === replaces) return s?.state === "unknown";
    return s?.state !== "failed" || !!s.recover;
  });
  return slots.withRequests(
    card,
    [...kept, requestID].slice(-GEN_MAX_REQUESTS),
  );
}

export function forgetGenRequest(
  slots: GenSlots,
  card: CanvasCard,
  requestID: string,
): CanvasCard {
  const have = slots.requests(card);
  return have.includes(requestID)
    ? slots.withRequests(
        card,
        have.filter((id) => id !== requestID),
      )
    : card;
}

/**
 * The card after the states of its requests were looked up. Results go on the
 * card (also the ones a failed or unknown request did bring); a finished request
 * is forgotten (the pictures of it that did not come are counted in `missed`);
 * one the program never got is forgotten once `unsent` believes it; failed,
 * unknown and paused ones stay to be shown. When results arrive the newest
 * is shown, unless the person picked one since sending (`keepChosen`). Over the
 * cap the oldest that is not picked makes room. The same card comes back when
 * nothing changed.
 */
export function mergeGenStates(
  slots: GenSlots,
  card: CanvasCard,
  states: ReadonlyMap<string, GenRequestState>,
  guard: { sending: ReadonlySet<string>; unsent: (id: string) => boolean },
  keepChosen: boolean,
): { card: CanvasCard; added: string[] } {
  const requests = slots.requests(card);
  if (!requests.length) return { card, added: [] };
  const had = slots.results(card);
  let results = had;
  let missed = 0;
  const keep: string[] = [];
  for (const id of requests) {
    const st = states.get(id);
    if (!st || guard.sending.has(id)) {
      keep.push(id);
      continue;
    }
    for (const r of st.results)
      if (!results.includes(r)) results = [...results, r];
    if (st.state === "done") {
      missed += st.missed ?? 0;
      continue;
    }
    if (st.state === "unsent" && guard.unsent(id)) continue;
    keep.push(id);
  }
  const added = results.filter((r) => !had.includes(r));
  let next = card;
  if (added.length) {
    const picked =
      "chosen" in card || "chosenClip" in card || "chosenAudio" in card;
    const chosen = keepChosen && picked ? slots.chosen(card) : "";
    const max = GEN_MAX_RESULTS[slots.kind];
    while (results.length > max) {
      const drop = results.findIndex((x) => x !== chosen);
      results = results.filter((_, i) => i !== drop);
    }
    next = slots.withResults(next, results, chosen);
  }
  if (keep.length !== requests.length) next = slots.withRequests(next, keep);
  if (missed > 0 && next.kind === "imagegen")
    next = {
      ...next,
      missed: Math.min(GEN_MAX_MISSED, (next.missed ?? 0) + missed),
    };
  return { card: next, added };
}

/** The card with no pictures counted as not come. The same card with none. */
export function withoutMissed<T extends CanvasCard>(card: T): T {
  if (!("missed" in card) || card.kind !== "imagegen") return card;
  const next = { ...card };
  delete (next as { missed?: number }).missed;
  return next;
}

// ---- input links ------------------------------------------------------------------------------------

export type InputKind = "picture" | "text";

/** What an "input" link from a card of one kind gives a card of another. */
export function inputKind(from: string, to: string): InputKind | "" {
  if (
    (from === "image" || from === "imagegen") &&
    (to === "imagegen" || to === "videogen")
  )
    return "picture";
  return from === "script" && isGenKind(to) ? "text" : "";
}

/** The picture a card gives: an image card's own, an 出图卡片's shown one. */
export function pictureOf(card: CanvasCard): string {
  if (card.kind === "image") return card.assetID;
  return card.kind === "imagegen" ? genChosen(card) : "";
}

export type GenInput = {
  /** Its number among the pictures, or among the texts, from 1. */
  n: number;
  linkID: string;
  card: CanvasCard;
  /** The picture ("" while the card has none) or the text. */
  assetID: string;
  text: string;
};

/** What is linked into a card, in the order of the links. */
export function genInputs(doc: Doc, cardID: string) {
  const byID = new Map(doc.cards.map((c) => [c.id, c]));
  const target = byID.get(cardID);
  const pictures: GenInput[] = [];
  const texts: GenInput[] = [];
  if (!target) return { pictures, texts };
  for (const l of doc.links) {
    if (l.to !== cardID || l.role !== "input") continue;
    const card = byID.get(l.from);
    if (!card) continue;
    const kind = inputKind(card.kind, target.kind);
    if (kind === "picture")
      pictures.push({
        n: pictures.length + 1,
        linkID: l.id,
        card,
        assetID: pictureOf(card),
        text: "",
      });
    else if (kind === "text")
      texts.push({
        n: texts.length + 1,
        linkID: l.id,
        card,
        assetID: "",
        text: card.kind === "script" ? (card.text ?? "") : "",
      });
  }
  return { pictures, texts };
}

/** A linked card has nothing to give yet (no picture, an empty 文字稿). */
export function hasEmptyInput(doc: Doc, cardID: string) {
  const { pictures, texts } = genInputs(doc, cardID);
  return pictures.some((p) => !p.assetID) || texts.some((t) => !t.text.trim());
}

/** Nothing to send: no prompt and no linked text. */
export function nothingToSend(doc: Doc, card: CanvasCard) {
  return (
    !promptOf(card).trim() &&
    !genInputs(doc, card.id).texts.some((t) => t.text.trim())
  );
}

/**
 * The text that is sent. Pictures and videos: the prompt as written (`@1` stays),
 * then every linked text under its number (`label` gives the line above it).
 * Audio: the words to read aloud, with no numbers.
 */
export function sentPrompt(
  card: CanvasCard,
  doc: Doc,
  label: (n: number) => string,
) {
  const { texts } = genInputs(doc, card.id);
  const blocks = [
    promptOf(card),
    ...texts
      .filter((t) => t.text.trim())
      .map((t) =>
        card.kind === "audiogen" ? t.text : `${label(t.n)}\n${t.text}`,
      ),
  ];
  return blocks.filter((b) => b.trim()).join("\n\n");
}

export type InputRefusal =
  /** The same card, or one that is gone. */
  | { why: "gone" }
  /** The other card takes nothing from this one. */
  | { why: "cantTake" }
  | { why: "linked" }
  | { why: "pictures"; max: number }
  | { why: "texts"; max: number }
  | { why: "cycle" };

export type InputSpec = { from: string; to: string; role: "input" };

export type InputVerdict =
  | ({ ok: true } & InputSpec)
  | ({ ok: false } & InputRefusal);

/** Whether pictures already go from `from` to `to` through 出图卡片. */
function reaches(doc: Doc, from: string, to: string) {
  const chain = new Set(
    doc.cards.filter((c) => c.kind === "imagegen").map((c) => c.id),
  );
  const seen = new Set<string>();
  const next = [from];
  while (next.length) {
    const at = next.pop()!;
    if (at === to) return true;
    if (seen.has(at)) continue;
    seen.add(at);
    for (const l of doc.links)
      if (l.role === "input" && l.from === at && chain.has(l.to))
        next.push(l.to);
  }
  return false;
}

/** May `fromID` be linked into `toID` (one direction only)? */
export function judgeInput(
  doc: Doc,
  fromID: string,
  toID: string,
): InputVerdict {
  const byID = new Map(doc.cards.map((c) => [c.id, c]));
  const from = byID.get(fromID);
  const to = byID.get(toID);
  if (!from || !to || from === to) return { ok: false, why: "gone" };
  const kind = inputKind(from.kind, to.kind);
  if (!kind || !isGenKind(to.kind)) return { ok: false, why: "cantTake" };
  const into = doc.links.filter((l) => l.role === "input" && l.to === toID);
  if (into.some((l) => l.from === fromID)) return { ok: false, why: "linked" };
  const same = into.filter(
    (l) => inputKind(byID.get(l.from)?.kind ?? "", to.kind) === kind,
  ).length;
  const max = kind === "picture" ? GEN_MAX_PICTURES[to.kind] : GEN_MAX_TEXTS;
  if (same >= max)
    return { ok: false, why: kind === "picture" ? "pictures" : "texts", max };
  if (
    from.kind === "imagegen" &&
    to.kind === "imagegen" &&
    reaches(doc, toID, fromID)
  )
    return { ok: false, why: "cycle" };
  return { ok: true, from: fromID, to: toID, role: "input" };
}

/**
 * The input link two cards would have, `a` giving when both ways go (two
 * 出图卡片); null when neither gives the other anything.
 */
export function inputBetween(a: CanvasCard, b: CanvasCard): InputSpec | null {
  if (inputKind(a.kind, b.kind)) return { from: a.id, to: b.id, role: "input" };
  if (inputKind(b.kind, a.kind)) return { from: b.id, to: a.id, role: "input" };
  return null;
}

/** The input link there is between two cards, whichever way it goes. */
export function inputLinkBetween(
  links: readonly CanvasLink[],
  a: string,
  b: string,
) {
  return links.find(
    (l) =>
      l.role === "input" &&
      ((l.from === a && l.to === b) || (l.from === b && l.to === a)),
  );
}

/**
 * The document with these cards linked into `targetID`, in their order; what may
 * not be linked is left out. The same object when nothing is added.
 */
export function addInputs(
  doc: Doc,
  targetID: string,
  sourceIDs: string[],
  newID: () => string,
): Doc {
  let next = doc;
  for (const id of sourceIDs) {
    const v = judgeInput(next, id, targetID);
    if (v.ok)
      next = {
        ...next,
        links: [
          ...next.links,
          { id: newID(), from: id, to: targetID, role: "input" },
        ],
      };
  }
  return next;
}

// ---- what a request is made of ----------------------------------------------------------------------

/**
 * Everything of the canvas that decides what a card sends and what it costs: the
 * prompt, the options, the linked pictures and texts in order, and the canvas's
 * 生成设置 with its 画面比例 (`lines`). The same string: the same request. Where
 * the card lies, its own results and its requests are no part of it.
 */
export function sendKey(doc: Doc, card: CanvasCard, lines: string) {
  const { pictures, texts } = genInputs(doc, card.id);
  return JSON.stringify([
    card.kind,
    promptOf(card),
    countOf(card),
    "ratio" in card ? (card.ratio ?? "") : "",
    secondsOf(card),
    card.kind === "audiogen" ? (card.voice ?? "") : "",
    pictures.map((p) => p.assetID),
    texts.map((t) => t.text),
    lines,
  ]);
}

// ---- the composer -----------------------------------------------------------------------------------

/** The composer's width on screen, and the room it keeps from the stage's edges. */
export const COMPOSER_W = 520;
export const COMPOSER_GAP = 12;
export const COMPOSER_MARGIN = 12;
/** The toolbar lies along the bottom of the stage: the composer stays above it. */
export const COMPOSER_BOTTOM = 88;
/** Beside a card: clear of its link handle (a 26 px round on its edge). */
export const COMPOSER_SIDE = 24;
/** The narrowest it gets beside a card; less room, and it goes over the card. */
export const COMPOSER_SIDE_MIN = 380;
/** Its height at rest (three rows of the prompt), and what the references add. */
export const COMPOSER_REST = 148;
export const COMPOSER_REFS = 56;
/** The room the selection bar takes above a card. */
const BAR_H = 54;

/** A card's place on screen (stage pixels). */
export const screenRect = (card: Rect, view: View): Rect => ({
  x: card.x * view.k + view.x,
  y: card.y * view.k + view.y,
  w: card.w * view.k,
  h: card.h * view.k,
});

/**
 * Where the composer goes (stage pixels): centred under its card; above the
 * selection bar when there is no room below; else beside the card, narrowed to
 * the room there is (`w`); else along the bottom, over the card. Always inside
 * the stage. Which of these is chosen by `rest`, the height it has at rest, not
 * by the height it has grown to: typing in it never makes it change sides.
 */
export function composerSpot(
  card: Rect,
  stage: Size,
  box: Size,
  rest = box.h,
): { x: number; y: number; w?: number } {
  const x = Math.max(
    COMPOSER_MARGIN,
    Math.min(
      card.x + card.w / 2 - box.w / 2,
      stage.w - COMPOSER_MARGIN - box.w,
    ),
  );
  const floor = stage.h - COMPOSER_BOTTOM - box.h;
  const below = card.y + card.h + COMPOSER_GAP;
  const above = card.y - BAR_H - COMPOSER_GAP - box.h;
  const lowest = stage.h - COMPOSER_BOTTOM - rest;
  const atRest = card.y - BAR_H - COMPOSER_GAP - rest;
  const fits = below <= lowest && below >= COMPOSER_MARGIN;
  const over = atRest >= COMPOSER_MARGIN && atRest <= lowest;
  if (!fits && !over) {
    // Over the card would cover what was just made: beside it, right first.
    const least = Math.min(box.w, COMPOSER_SIDE_MIN);
    const right = card.x + card.w + COMPOSER_SIDE;
    const left = card.x - COMPOSER_SIDE;
    const roomRight = stage.w - COMPOSER_MARGIN - right;
    const roomLeft = left - COMPOSER_MARGIN;
    const side =
      right >= COMPOSER_MARGIN && roomRight >= least
        ? "right"
        : left <= stage.w - COMPOSER_MARGIN && roomLeft >= least
          ? "left"
          : "";
    if (side) {
      const w = Math.floor(
        Math.min(box.w, side === "right" ? roomRight : roomLeft),
      );
      const spot = {
        x: Math.round(side === "right" ? right : left - w),
        // Level with the card's top, never under the toolbar or off the stage.
        y: Math.round(Math.max(COMPOSER_MARGIN, Math.min(card.y, floor))),
      };
      return w < box.w ? { ...spot, w } : spot;
    }
  }
  // Grown past the room it was chosen for: it stays there, held on the stage.
  const y = !fits && over ? above : Math.min(below, floor);
  return {
    x: Math.round(x),
    y: Math.round(Math.max(COMPOSER_MARGIN, y)),
  };
}

/**
 * The view moved (never zoomed) so that a new card is in the window with its
 * composer under it, as far as the two fit. The same view when they do already.
 */
export function composerView(
  view: View,
  stage: Size,
  card: Rect,
  composerHeight: number,
): View {
  if (stage.w <= 0 || stage.h <= 0) return view;
  const r = screenRect(card, view);
  const top = BAR_H + COMPOSER_MARGIN;
  const floor = stage.h - COMPOSER_BOTTOM - composerHeight - COMPOSER_GAP;
  let dy = 0;
  if (r.y + r.h > floor) dy = floor - (r.y + r.h);
  // The card's top (with the bar over it) matters more than the composer.
  if (r.y + dy < top) dy = top - r.y;
  let dx = 0;
  if (r.x < COMPOSER_MARGIN || r.x + r.w > stage.w - COMPOSER_MARGIN)
    dx = stage.w / 2 - (r.x + r.w / 2);
  return dx || dy ? { x: view.x + dx, y: view.y + dy, k: view.k } : view;
}
