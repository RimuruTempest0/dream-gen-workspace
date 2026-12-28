// 文字稿 and 镜头 on the canvas (0.9.1): the pure parts. The page keeps no
// rules of its own for these cards; they live here so they can be tested without
// a browser, and the limits match internal/core/canvas.go.
import type {
  CanvasCard,
  CanvasFilmCard,
  CanvasLink,
  CanvasScriptCard,
  CanvasShotCard,
  CanvasSplit,
  ClipState,
  FilmState,
  ShotImageState,
} from "../api";
import { intersects, placeCards, slideDown, type Rect } from "./geometry";
import type { FrameKind } from "./frame";
import { addInputs, inputBetween, inputKind, isGenCard } from "./gen";

export const SCRIPT_MAX = 3000;
export const LOOK_MAX = 1000;
export const VISUAL_MAX = 1000;
export const MAX_SCRIPTS = 5;
export const MAX_SHOTS = 30;
export const MAX_CANDIDATES = 8;
export const MAX_REQUESTS = 8;
/** A canvas holds at most this many cards (internal/core/canvas.go). */
export const MAX_CARDS = 2000;
/** Images one request draws for a shot. */
export const IMAGES_PER_REQUEST = 2;
/** At most this many 参考图 go along with one image request. */
export const MAX_REFERENCES = 4;
/** The most images of finished requests that can be counted as failed on a shot. */
export const MAX_MISSED = MAX_REQUESTS * IMAGES_PER_REQUEST;

/** The size a new card has (canvas units); the page scales the contents with the card. */
export const SCRIPT_SIZE = { w: 380, h: 448 };
export const SHOT_SIZE = { w: 340, h: 600 };
/**
 * The part of a shot card that is not the pictures and not the lines of text
 * (the 旁白 and the 画面说明 show up to four lines each), the height of a line,
 * and the width of one picture.
 */
const SHOT_BASE_H = 188;
const LINE_H = 19.5;
const THUMB_W = 154;
/** The most lines the two texts of a shot card show together, and the least a card is made for. */
export const SHOT_MAX_LINES = 8;
export const SHOT_MIN_LINES = 6;

/**
 * How many lines a text takes in a shot card (at most four, which is as many as
 * are shown): about 24 wide characters or 44 narrow ones to a line.
 */
export function textLines(text: string, cap = 4) {
  let lines = 0;
  for (const paragraph of text.split("\n")) {
    let units = 0;
    for (const ch of paragraph) units += /[ -~]/.test(ch) ? 0.55 : 1;
    lines += Math.max(1, Math.ceil((units * 1.08) / 24));
  }
  return Math.min(cap, lines);
}

/**
 * The size of a new shot card for a 画面比例 such as "9:16": tall enough for
 * two pictures side by side in that proportion and for `lines` lines of text.
 */
export function shotSize(ratio: string, lines = SHOT_MAX_LINES) {
  const [a, b] = ratio.split(":").map(Number);
  const r = a > 0 && b > 0 ? b / a : 16 / 9;
  const thumb = Math.round(
    Math.min(THUMB_W * 2, Math.max(THUMB_W * 0.8, THUMB_W * r)),
  );
  return {
    w: SHOT_SIZE.w,
    h: Math.round(SHOT_BASE_H + lines * LINE_H) + thumb,
  };
}

/** The lines of text the cards of a split are made for: the fullest of them (they share a size). */
export function shotLinesFor(shots: { narration: string; visual: string }[]) {
  const most = Math.max(
    0,
    ...shots.map((s) => textLines(s.narration) + textLines(s.visual)),
  );
  return Math.min(SHOT_MAX_LINES, Math.max(SHOT_MIN_LINES, most));
}
/** Shots of a split are laid out this many to a row, right of the script. */
export const SHOTS_PER_ROW = 4;
export const SHOT_GAP = 24;
export const SCRIPT_GAP = 56;

export const isScript = (c: CanvasCard): c is CanvasScriptCard =>
  c.kind === "script";
export const isShot = (c: CanvasCard): c is CanvasShotCard => c.kind === "shot";
export const isFilm = (c: CanvasCard): c is CanvasFilmCard => c.kind === "film";

// ---- the fingerprint -----------------------------------------------------------------

/** The line endings of a pasted text, made the same as the backend makes them. */
export function normalizeScript(text: string) {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

/**
 * Which text the shots were cut from: the number of characters and an FNV-1a
 * hash of the UTF-8 text, "12:9f8e7d6c". The same value as ScriptFingerprint in
 * internal/core/canvas_script.go (the test checks both against the same
 * vectors).
 */
export function fingerprint(text: string) {
  const norm = normalizeScript(text);
  let h = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(norm)) {
    h ^= byte;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${[...norm].length}:${h.toString(16).padStart(8, "0")}`;
}

// ---- how long a narration takes, and the 镜头节奏 (0.9.8) --------------------------

const CJK_PER_SECOND = 4.5; // Chinese, Japanese and Korean characters
const WORDS_PER_SECOND = 2.5; // words of other scripts
const STRONG_PAUSE = 0.5; // seconds: a sentence end or a line break
const WEAK_PAUSE = 0.25; // seconds: a comma or a colon
const STRONG_PUNCT = "。！？.!?；;…\n";
const WEAK_PUNCT = "，、,：:—–-";
const CJK =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]$/u;
const LETTER_OR_DIGIT = /^[\p{L}\p{Nd}]$/u;
const DIGIT = /^\p{Nd}$/u;
const MIN_SHOT_SECONDS = 3;
const MAX_SHOT_SECONDS = 15;

/** True for a point or comma between two digits (inNumber in canvas_script.go). */
function inNumberAt(runes: string[], i: number) {
  return (
    (runes[i] === "." || runes[i] === ",") &&
    i > 0 &&
    i + 1 < runes.length &&
    DIGIT.test(runes[i - 1]) &&
    DIGIT.test(runes[i + 1])
  );
}

/**
 * The seconds a narration takes to say aloud, the same as narrationSeconds in
 * internal/core/canvas_script.go (the tests check both against the same cases).
 */
export function narrationSeconds(text: string) {
  const runes = [...text];
  const inNumber = (i: number) => inNumberAt(runes, i);
  let cjk = 0;
  let words = 0;
  let strong = 0;
  let weak = 0;
  let inWord = false;
  runes.forEach((r, i) => {
    if (inNumber(i)) return; // the point in 3.5 or the comma in 1,200 is no pause
    if (CJK.test(r)) {
      cjk++;
      inWord = false;
    } else if (LETTER_OR_DIGIT.test(r)) {
      if (!inWord) words++;
      inWord = true;
    } else if ((r === "'" || r === "’") && inWord) {
      // don't, it's: one word
    } else if (STRONG_PUNCT.includes(r)) {
      strong++;
      inWord = false;
    } else if (WEAK_PUNCT.includes(r)) {
      weak++;
      inWord = false;
    } else {
      inWord = false;
    }
  });
  return (
    cjk / CJK_PER_SECOND +
    words / WORDS_PER_SECOND +
    strong * STRONG_PAUSE +
    weak * WEAK_PAUSE
  );
}

/** The estimate kept on a shot: whole seconds between 3 and 15. */
export function shotSeconds(text: string) {
  return Math.min(
    MAX_SHOT_SECONDS,
    Math.max(MIN_SHOT_SECONDS, Math.ceil(narrationSeconds(text) - 1e-9)),
  );
}

/** The 镜头节奏 a 文字稿 can be split at; 适中 is what an empty value means. */
export type Pace = "compact" | "moderate" | "relaxed";
export const PACES: Pace[] = ["compact", "moderate", "relaxed"];
export const DEFAULT_PACE: Pace = "moderate";

/** The pace of a script: no value (a script from before 0.9.8) or an unknown one is 适中. */
export function paceOf(card: CanvasScriptCard): Pace {
  return PACES.find((p) => p === card.pace) ?? DEFAULT_PACE;
}

/** The seconds one shot usually takes at a pace (paceBounds in canvas_script.go). */
const PACE_SECONDS: Record<Pace, { min: number; max: number }> = {
  compact: { min: 3, max: 6 },
  moderate: { min: 5, max: 12 },
  relaxed: { min: 8, max: 15 },
};

/**
 * What a script will be cut into at a pace, worked out from the time the text
 * takes to say aloud, held to the range the text can be cut into at all
 * (shotRange, so between 1 and 30): the least and the most shots and the
 * candidate pictures (IMAGES_PER_REQUEST for each of the most shots). null for a
 * text with nothing in it. The same numbers as shotEstimate in
 * internal/core/canvas_script.go; no 语言模型 is asked and nothing costs money.
 */
export function estimateShots(
  text: string,
  pace?: string,
): { lo: number; hi: number; images: number } | null {
  const range = shotRange(text);
  if (!range) return null;
  const { min, max } =
    PACE_SECONDS[PACES.find((p) => p === pace) ?? DEFAULT_PACE];
  const total = narrationSeconds(normalizeScript(text));
  const clamp = (n: number) => Math.min(range.hi, Math.max(range.lo, n));
  const lo = clamp(Math.ceil(total / max - 1e-9));
  const hi = Math.max(lo, clamp(Math.floor(total / min + 1e-9)));
  return { lo, hi, images: hi * IMAGES_PER_REQUEST };
}

// ---- the 镜头数 (0.9.8) -----------------------------------------------------------

/** The closing quotes, brackets and spaces that stay with the sentence they end. */
const CLOSERS = "”’\"')）」』 \t";
const EDGE_SPACE = /^\p{White_Space}+|\p{White_Space}+$/gu;
const EDGE_BLANK =
  /^[\p{White_Space}\u200B\u200C\u200D\u2060\uFEFF]+|[\p{White_Space}\u200B\u200C\u200D\u2060\uFEFF]+$/gu;

/** Cuts text after every character of marks (and the closers after it): the pieces joined are the text (pieces in canvas_script.go). */
function pieces(text: string, marks: string) {
  const runes = [...text];
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < runes.length; i++) {
    if (!marks.includes(runes[i]) || inNumberAt(runes, i)) continue;
    let j = i + 1;
    while (
      j < runes.length &&
      (marks.includes(runes[j]) || CLOSERS.includes(runes[j]))
    )
      j++;
    out.push(runes.slice(start, j).join(""));
    start = j;
    i = j - 1;
  }
  if (start < runes.length) out.push(runes.slice(start).join(""));
  return out;
}

/** Joins neighbouring pieces while the result still fits in the 15 seconds of a shot (packPieces). */
function packPieces(parts: string[]) {
  const out: string[] = [];
  let cur = "";
  for (const p of parts) {
    if (cur !== "" && narrationSeconds(cur + p) > MAX_SHOT_SECONDS) {
      out.push(cur);
      cur = "";
    }
    cur += p;
  }
  if (cur !== "") out.push(cur);
  return out;
}

/** How many parts a text falls into when it is cut only as much as 15 seconds a shot need: at sentence ends, and a sentence still too long at commas (breakLong). */
function leastShots(text: string) {
  const parts: string[] = [];
  for (const sentence of packPieces(pieces(text, STRONG_PUNCT))) {
    if (narrationSeconds(sentence) <= MAX_SHOT_SECONDS) parts.push(sentence);
    else parts.push(...packPieces(pieces(sentence, WEAK_PUNCT)));
  }
  return parts.filter((p) => p.replace(EDGE_SPACE, "") !== "").length;
}

/**
 * The least and the most shots a 文字稿 can be cut into, for the 镜头数 a
 * customer may ask for: the least is the parts the text falls into when cut only
 * as much as the 15 seconds of a shot need, the most is the pieces it has when
 * cut at every sentence end and comma, and never more than 30. null for a text
 * with nothing in it. The same numbers as shotRange in
 * internal/core/canvas_script.go (the tests check both against the same cases).
 */
export function shotRange(text: string): { lo: number; hi: number } | null {
  const norm = normalizeScript(text);
  if (norm.replace(EDGE_BLANK, "") === "") return null;
  const fine = pieces(norm, STRONG_PUNCT + WEAK_PUNCT).filter(
    (p) => p.replace(EDGE_BLANK, "") !== "",
  ).length;
  const lo = Math.min(MAX_SHOTS, Math.max(1, leastShots(norm)));
  return { lo, hi: Math.max(lo, Math.min(MAX_SHOTS, fine)) };
}

/**
 * A 镜头数 moved to the nearest the script can be cut into (clampShotCount in
 * canvas_script.go): moved says which end it was moved to ("low": the least a
 * 15-second shot allows, "high": the most the sentences and commas give, or 30),
 * and lo and hi are the range it was held to. Nothing asked (0, a negative or
 * not a number) stays 0; a fraction is cut down to whole shots.
 */
export function clampShotCount(
  text: string,
  asked: number,
): { value: number; moved: "" | "low" | "high"; lo: number; hi: number } {
  const n = Number.isFinite(asked) ? Math.floor(asked) : 0;
  if (n <= 0) return { value: 0, moved: "", lo: 0, hi: 0 };
  const { lo, hi } = shotRange(text) ?? { lo: 1, hi: MAX_SHOTS };
  if (n < lo) return { value: lo, moved: "low", lo, hi };
  if (n > hi) return { value: hi, moved: "high", lo, hi };
  return { value: n, moved: "", lo, hi };
}

/** The 镜头数 a script was asked for: 0 for none (a script from before 0.9.8, or a value no program writes). */
export function shotCountOf(card: CanvasScriptCard) {
  const n = card.shotCount;
  return n !== undefined && Number.isInteger(n) && n > 0
    ? Math.min(MAX_SHOTS, n)
    : 0;
}

/**
 * A script with a new 镜头节奏 and/or 镜头数 (a key left out stays as it is).
 * The defaults are written as nothing: 适中 and a 镜头数 of 0. Any other id
 * (or a card that is no script) changes nothing.
 */
export function withSplitSettings(
  doc: Doc,
  scriptID: string,
  set: { pace?: Pace; count?: number },
): Doc {
  return {
    ...doc,
    cards: doc.cards.map((c) => {
      if (c.id !== scriptID || !isScript(c)) return c;
      const next: CanvasScriptCard = { ...c };
      if (set.pace !== undefined) {
        next.pace = set.pace;
        if (set.pace === DEFAULT_PACE) delete next.pace;
      }
      if (set.count !== undefined) {
        next.shotCount = set.count;
        if (set.count <= 0) delete next.shotCount;
      }
      return next;
    }),
  };
}

/** The scripts whose text is no longer the text their shots were cut from. */
export function staleScripts(cards: CanvasCard[]): Set<string> {
  const split = new Set(cards.filter(isShot).map((c) => c.scriptID));
  const out = new Set<string>();
  for (const c of cards)
    if (isScript(c) && c.splitAt && split.has(c.id))
      if (fingerprint(c.text ?? "") !== c.splitAt) out.add(c.id);
  return out;
}

export function shotsOf(cards: CanvasCard[], scriptID: string) {
  return cards
    .filter(isShot)
    .filter((c) => c.scriptID === scriptID)
    .sort((a, b) => a.order - b.order);
}

// ---- adding a script ---------------------------------------------------------------------

export function newScriptCard(
  id: string,
  at: { x: number; y: number },
): CanvasScriptCard {
  return {
    id,
    kind: "script",
    x: at.x,
    y: at.y,
    w: SCRIPT_SIZE.w,
    h: SCRIPT_SIZE.h,
    text: "",
  };
}

/** The width of a row of `count` shots, and the height of `rows` rows of them. */
const rowWidth = (count: number) =>
  count * SHOT_SIZE.w + (count - 1) * SHOT_GAP;
const rowsHeight = (rows: number, h: number) =>
  rows * h + (rows - 1) * SHOT_GAP;

/**
 * The room a new script needs: itself and, to its right, a row of shots (which
 * are taller than the script for the usual tall pictures) and the 成片 card at
 * the end of the row (0.9.14).
 */
export function scriptFootprint(ratio = "9:16") {
  return {
    w:
      SCRIPT_SIZE.w +
      SCRIPT_GAP +
      rowWidth(SHOTS_PER_ROW) +
      FILM_GAP +
      FILM_SIZE.w,
    h: Math.max(SCRIPT_SIZE.h, shotSize(ratio).h, FILM_SIZE.h),
  };
}

/**
 * The room a script that is not split yet keeps (0.9.14): from its top left
 * corner, the card and the rows of shots and the 成片 card its split will put
 * to its right. The rows are enough for the 镜头数 asked for, else for the most
 * shots the text would be cut into at its pace (estimateShots), and at least
 * one. New cards keep clear of it, so the split has its place.
 */
export function scriptRoom(script: CanvasScriptCard, ratio = "9:16"): Rect {
  const foot = scriptFootprint(ratio);
  const shots =
    shotCountOf(script) ||
    estimateShots(script.text ?? "", paceOf(script))?.hi ||
    1;
  const rows = Math.ceil(shots / SHOTS_PER_ROW);
  return {
    x: script.x,
    y: script.y,
    w: script.w + foot.w - SCRIPT_SIZE.w,
    h: Math.max(script.h, foot.h, rowsHeight(rows, shotSize(ratio).h)),
  };
}

/**
 * What a new 文字稿 card and the cards of a split keep clear of: every card,
 * and the room of every script without shots (0.9.14).
 */
export function takenSpace(cards: CanvasCard[], ratio = "9:16"): Rect[] {
  const split = new Set(cards.filter(isShot).map((c) => c.scriptID));
  const rooms = cards
    .filter(isScript)
    .filter((c) => !split.has(c.id))
    .map((c) => scriptRoom(c, ratio));
  return [...cards, ...rooms];
}

/**
 * Where the toolbar's new 文字稿 card goes (its top left corner): its room
 * (scriptFootprint) centred on `center`, else straight down past what is taken
 * (takenSpace), so neither it nor its shots cover the cards and the shot rows
 * of the scripts already there. Down, as the rows of a split grow downwards:
 * a script above another would have its second row of shots run into it.
 */
export function newScriptSpot(
  cards: CanvasCard[],
  center: { x: number; y: number },
  ratio = "9:16",
) {
  const foot = scriptFootprint(ratio);
  const at = slideDown(
    { x: center.x - foot.w / 2, y: center.y - foot.h / 2, ...foot },
    takenSpace(cards, ratio),
  );
  return { x: Math.round(at.x), y: Math.round(at.y) };
}

// ---- putting a split on the canvas ----------------------------------------------------------

export type Doc = { cards: CanvasCard[]; links: CanvasLink[] };

/**
 * What a finished split job comes to on this canvas: "put" it on, "applied"
 * when its shots are on the canvas already (the card carries the job's id), or
 * "gone" when its script is no longer there.
 */
export function splitStatus(doc: Doc, job: CanvasSplit) {
  const script = doc.cards.find((c) => c.id === job.cardID && isScript(c)) as
    | CanvasScriptCard
    | undefined;
  if (!script) return "gone";
  return script.splitJob === job.id ? "applied" : "put";
}

/** Do the cards still fit within the canvas's limit once the job's shots replace the old ones? */
export function splitFits(doc: Doc, job: CanvasSplit) {
  const old = shotsOf(doc.cards, job.cardID).length;
  return doc.cards.length - old + (job.shots?.length ?? 0) <= MAX_CARDS;
}

/**
 * The canvas after a split job is put on it: the script gets its 人物与画风 and
 * the fingerprint of the text that was split, the shots it had before are
 * replaced (with the links that ended at them), and the new shots are laid out
 * to its right. Only the cards of this script change: whatever else the
 * customer did on the canvas meanwhile stays. null when the script is gone.
 */
export function applySplit(
  doc: Doc,
  job: CanvasSplit,
  newID: () => string,
  ratio = "9:16",
): Doc | null {
  const script = doc.cards.find((c) => c.id === job.cardID && isScript(c)) as
    | CanvasScriptCard
    | undefined;
  if (!script || job.state !== "done" || !job.shots?.length) return null;
  // A job that is on the canvas already is not put there again (it would
  // replace the shots, with what the customer did to them since).
  if (script.splitJob === job.id) return null;
  const old = new Set(shotsOf(doc.cards, script.id).map((c) => c.id));
  const size = shotSize(ratio, shotLinesFor(job.shots));
  // The shots and the 成片 card at the end of their first row go right of the
  // script, level with it; when other cards (or the room of a script not split
  // yet) are in the way, straight down past them (0.9.14). The script's own
  // old shots go and its own 成片 card is moved, so neither is in the way.
  const film = filmCardOf(doc.cards, script.id);
  const cols = Math.min(job.shots.length, SHOTS_PER_ROW);
  const rows = Math.ceil(job.shots.length / SHOTS_PER_ROW);
  const at = slideDown(
    {
      x: script.x + script.w + SCRIPT_GAP,
      y: script.y,
      w: rowWidth(cols) + FILM_GAP + FILM_SIZE.w,
      h: Math.max(rowsHeight(rows, size.h), FILM_SIZE.h),
    },
    takenSpace(
      doc.cards.filter(
        (c) => c.id !== script.id && c.id !== film?.id && !old.has(c.id),
      ),
      ratio,
    ),
  );
  const shots: CanvasShotCard[] = job.shots.map((s, i) => ({
    id: newID(),
    kind: "shot",
    x: at.x + (i % SHOTS_PER_ROW) * (size.w + SHOT_GAP),
    y: at.y + Math.floor(i / SHOTS_PER_ROW) * (size.h + SHOT_GAP),
    w: size.w,
    h: size.h,
    scriptID: script.id,
    order: i + 1,
    narration: s.narration,
    visual: s.visual,
    seconds: s.seconds,
    ...(s.check ? { check: true } : {}),
  }));
  // A 人物与画风 the customer wrote (or edited) is theirs: the one the AI model
  // wrote is only taken when the card has none.
  const next: CanvasScriptCard = {
    ...script,
    look: script.look?.trim() ? script.look : (job.look ?? ""),
    splitAt: job.splitAt,
    splitJob: job.id,
  };
  // The 镜头数 is the one the split was made for (the program may have moved it
  // to one the text can do); when the model's number is not it, the card says so.
  delete next.shotCount;
  delete next.shotGot;
  if (job.wanted) {
    next.shotCount = job.wanted;
    if (job.shots?.length !== job.wanted) next.shotGot = job.shots?.length;
  }
  // The 镜头节奏 it was cut at goes on the card with the shots, in this one step
  // (a setting chosen for a split that was asked about first is kept here, so it
  // never becomes a step the shots could disagree with).
  if (job.pace) {
    next.pace = job.pace;
    if (job.pace === DEFAULT_PACE) delete next.pace;
  }
  // The script's 成片 card stays where it is unless the new shots reach it:
  // then it goes to the end of their first row (with what it holds).
  const inTheWay =
    film &&
    shots.some((s) =>
      intersects(
        {
          x: s.x - SHOT_GAP,
          y: s.y - SHOT_GAP,
          w: s.w + 2 * SHOT_GAP,
          h: s.h + 2 * SHOT_GAP,
        },
        film,
      ),
    );
  const moved = (c: CanvasCard): CanvasCard =>
    c.id === script.id
      ? next
      : film && inTheWay && c.id === film.id
        ? { ...c, x: at.x + rowWidth(cols) + FILM_GAP, y: at.y }
        : c;
  return {
    cards: [...doc.cards.filter((c) => !old.has(c.id)).map(moved), ...shots],
    links: doc.links.filter((l) => !old.has(l.from) && !old.has(l.to)),
  };
}

/**
 * The ids a delete takes with the cards asked for: a deleted script takes its
 * shots and its 成片 card (neither can be saved without the script), and the
 * links that end at any of them go too.
 */
export function withDependents(cards: CanvasCard[], ids: Set<string>) {
  const all = new Set(ids);
  for (const c of cards)
    if ((isShot(c) || isFilm(c)) && all.has(c.scriptID)) all.add(c.id);
  return all;
}

export function removeCards(doc: Doc, ids: Set<string>): Doc {
  const all = withDependents(doc.cards, ids);
  return {
    cards: doc.cards.filter((c) => !all.has(c.id)),
    links: doc.links.filter((l) => !all.has(l.from) && !all.has(l.to)),
  };
}

// ---- candidate images ---------------------------------------------------------------------------

/** The image a shot shows as its own: the chosen one, else the first. */
export function chosenOf(shot: CanvasShotCard) {
  const c = shot.candidates ?? [];
  return shot.chosen && c.includes(shot.chosen) ? shot.chosen : (c[0] ?? "");
}

/**
 * Add images to a shot's candidates; when more than eight are there, the oldest
 * that are not the chosen one make room (`dropped` of them; they stay in 作品与素材).
 */
export function addCandidatesCounted(shot: CanvasShotCard, ids: string[]) {
  let list = [...(shot.candidates ?? [])];
  for (const id of ids) if (!list.includes(id)) list.push(id);
  const keep = chosenOf({ ...shot, candidates: list });
  let dropped = 0;
  while (list.length > MAX_CANDIDATES) {
    const drop = list.findIndex((x) => x !== keep);
    list = list.filter((_, i) => i !== drop);
    dropped++;
  }
  return { list, dropped };
}

export function addCandidates(shot: CanvasShotCard, ids: string[]) {
  return addCandidatesCounted(shot, ids).list;
}

/** What the page knows that keeps a request from being dropped as "unsent". */
export type MergeGuard = {
  /** Requests the page is just sending: never "unsent". */
  sending: Set<string>;
  /** The program said "unsent" in a row of answers and long enough after the request was made. */
  unsent: (id: string) => boolean;
};

/**
 * The shot after the states of its image requests were looked up: finished
 * requests put their images in candidates (the ones that failed are counted in
 * `missed`) and are forgotten; requests the program never sent (it closed in
 * between) are forgotten too, once the guard believes it. Others stay.
 * `dropped` is how many older candidates made room. The same card comes back
 * when nothing changed.
 */
export function mergeRequestsCounted(
  shot: CanvasShotCard,
  states: Map<string, ShotImageState>,
  guard: MergeGuard,
): { shot: CanvasShotCard; dropped: number } {
  const requests = shot.requests ?? [];
  if (!requests.length) return { shot, dropped: 0 };
  let candidates = shot.candidates ?? [];
  let missed = shot.missed ?? 0;
  let dropped = 0;
  const keep: string[] = [];
  for (const id of requests) {
    const st = states.get(id);
    if (!st || guard.sending.has(id)) keep.push(id);
    else if (st.state === "done") {
      const add = addCandidatesCounted({ ...shot, candidates }, st.assetIDs);
      candidates = add.list;
      dropped += add.dropped;
      missed = Math.min(MAX_MISSED, missed + st.failed);
    } else if (st.state === "unsent") {
      if (!guard.unsent(id)) keep.push(id);
    } else keep.push(id);
  }
  if (
    keep.length === requests.length &&
    candidates === shot.candidates &&
    missed === (shot.missed ?? 0)
  )
    return { shot, dropped: 0 };
  const next: CanvasShotCard = { ...shot, candidates, requests: keep };
  if (!keep.length) delete next.requests;
  if (!candidates.length) delete next.candidates;
  if (missed > 0) next.missed = missed;
  return { shot: next, dropped };
}

export function mergeRequests(
  shot: CanvasShotCard,
  states: Map<string, ShotImageState>,
  guard: MergeGuard,
): CanvasShotCard {
  return mergeRequestsCounted(shot, states, guard).shot;
}

/** Longer than this after a request was made, "unsent" answers may be believed. */
export const UNSENT_GRACE_MS = 30_000;

/**
 * Tells when an image request was surely never sent. The program answers
 * "unsent" for a request it has not queued *yet* too (the page writes the
 * request on the card, saves, then asks for the images), and answers to polls
 * may come in another order than they were asked, so one answer is not enough:
 * a request counts as unsent after two answers in a row and once it has been
 * known for the grace period (since the page made it, or first saw it).
 */
export class UnsentTracker {
  private known = new Map<string, number>();
  private strikes = new Map<string, number>();
  constructor(
    private grace = UNSENT_GRACE_MS,
    private now = () => Date.now(),
  ) {}
  /** Requests the page made or sees on the cards (the first time counts). */
  note(ids: Iterable<string>) {
    const at = this.now();
    for (const id of ids) if (!this.known.has(id)) this.known.set(id, at);
  }
  /** One answer of the program. */
  observe(states: Iterable<{ requestID: string; state: string }>) {
    for (const st of states) {
      if (st.state === "unsent")
        this.strikes.set(
          st.requestID,
          (this.strikes.get(st.requestID) ?? 0) + 1,
        );
      else this.strikes.delete(st.requestID);
    }
  }
  isUnsent(id: string) {
    const since = this.known.get(id);
    return (
      (this.strikes.get(id) ?? 0) >= 2 &&
      since !== undefined &&
      this.now() - since >= this.grace
    );
  }
  /** Requests that are no longer on any card. */
  prune(live: Set<string>) {
    for (const map of [this.known, this.strikes])
      for (const id of map.keys()) if (!live.has(id)) map.delete(id);
  }
}

/**
 * The known states after an answer: the objects of unchanged states are kept
 * (so cards that show them are not drawn again), states of requests that are no
 * longer on a card are dropped. The same map comes back when nothing changed.
 */
export function updateStates<T extends { requestID: string }>(
  old: Map<string, T>,
  fresh: T[],
  live: Set<string>,
) {
  const next = new Map<string, T>();
  let changed = false;
  for (const [id, st] of old) {
    if (live.has(id)) next.set(id, st);
    else changed = true;
  }
  for (const st of fresh) {
    if (!live.has(st.requestID)) continue;
    const was = old.get(st.requestID);
    if (was && JSON.stringify(was) === JSON.stringify(st)) continue;
    next.set(st.requestID, st);
    changed = true;
  }
  return changed ? next : old;
}

/** A request whose images are not all there yet (or that is not known yet). */
export const stillMaking = (
  states: Map<string, ShotImageState>,
  id: string,
) => {
  const s = states.get(id);
  return !s || s.state === "waiting";
};

/** The ids of the shots (of every script) that `fits`: the set a card reads, such as those waiting for images or clips, or whose last request failed. */
export function shotIdsWhere(
  cards: CanvasCard[],
  fits: (shot: CanvasShotCard) => boolean,
): Set<string> {
  const ids = new Set<string>();
  for (const c of cards) if (isShot(c) && fits(c)) ids.add(c.id);
  return ids;
}

/**
 * A shot's pictures (or clips) failed: its latest request failed and nothing
 * has come of the shot since. An earlier failure does not count once a later
 * request is under way, and a retry that went through is merged into the shot
 * and forgotten, which leaves the old failure on the shot beside a result.
 */
export function latestRequestFailed(
  requests: string[] | undefined,
  hasResult: boolean,
  failed: (id: string) => boolean,
) {
  const latest = requests?.[requests.length - 1];
  return !hasResult && latest !== undefined && failed(latest);
}

/** The shots of a script that still wait for images. */
export function shotsMaking(
  cards: CanvasCard[],
  scriptID: string,
  states: Map<string, ShotImageState>,
) {
  return shotsOf(cards, scriptID).filter((c) =>
    (c.requests ?? []).some((r) => stillMaking(states, r)),
  );
}

/**
 * The part of the states one shot needs. The map of the last call comes back
 * when it holds the same states, so a shot card is not drawn again because some
 * other shot's images changed.
 */
export function ownStates<T>(
  prev: Map<string, T> | undefined,
  requests: string[] | undefined,
  all: Map<string, T>,
) {
  const next = new Map<string, T>();
  for (const id of requests ?? []) {
    const st = all.get(id);
    if (st) next.set(id, st);
  }
  if (
    prev &&
    prev.size === next.size &&
    [...next].every(([id, st]) => prev.get(id) === st)
  )
    return prev;
  return next;
}

/** The request ids of all shots, for one look-up. */
export function pendingRequests(cards: CanvasCard[]) {
  return cards.filter(isShot).flatMap((c) => c.requests ?? []);
}

/** The smallest rectangle round some cards (for centring the view on them). */
export function boundsOfCards(cards: Rect[]): Rect | null {
  if (!cards.length) return null;
  const x0 = Math.min(...cards.map((c) => c.x));
  const y0 = Math.min(...cards.map((c) => c.y));
  const x1 = Math.max(...cards.map((c) => c.x + c.w));
  const y1 = Math.max(...cards.map((c) => c.y + c.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// ---- links ------------------------------------------------------------------------------------------

/**
 * What a link is: a 角色图 of a 文字稿 (character), a 参考图 of a 镜头
 * (reference), or what a card that generates is given (input, gen.ts).
 */
export type LinkRole = "character" | "reference" | "input";

/**
 * The link role between two cards: input (a picture or a text into a card that
 * generates; `a` gives when both ways go), character (image to script) or
 * reference (image to shot), with the cards the right way round; null when the
 * two cards do not go together.
 */
export function linkBetween(
  a: CanvasCard,
  b: CanvasCard,
): { from: string; to: string; role: LinkRole } | null {
  const input = inputBetween(a, b);
  if (input) return input;
  const [image, other] = a.kind === "image" ? [a, b] : [b, a];
  if (image.kind !== "image") return null;
  if (other.kind === "script")
    return { from: image.id, to: other.id, role: "character" };
  if (other.kind === "shot")
    return { from: image.id, to: other.id, role: "reference" };
  return null;
}

/** One picture in a slot of a card: the link, the image card and its asset. */
export type LinkedImage = { linkID: string; cardID: string; assetID: string };
export type LinkSlot = NonNullable<ReturnType<typeof linkSlot>>;

/**
 * The slot of a 文字稿 card (its 角色图) or a 镜头 card (its 参考图), 0.9.6:
 * the images linked to the card and how many more fit. The cap is the one the
 * program draws with (internal/core/canvas_images.go maxShotReferences): at most
 * MAX_REFERENCES pictures go along with a shot, the 角色图 of its script first,
 * then its own 参考图, the same picture counted once. So a script's slot holds
 * MAX_REFERENCES, and a shot's room is what the 角色图 of its script leave
 * (`shared` of them are counted). Null for the other cards.
 */
export function linkSlot(
  doc: Doc,
  card: CanvasCard,
  byID = new Map(doc.cards.map((c) => [c.id, c])),
) {
  const role =
    card.kind === "script"
      ? ("character" as const)
      : card.kind === "shot"
        ? ("reference" as const)
        : null;
  if (!role) return null;
  const imagesOf = (to: string, r: string): LinkedImage[] =>
    doc.links.flatMap((l) => {
      const from = byID.get(l.from);
      return l.to === to && l.role === r && from?.kind === "image"
        ? [{ linkID: l.id, cardID: from.id, assetID: from.assetID }]
        : [];
    });
  const images = imagesOf(card.id, role);
  const characters =
    card.kind === "shot" ? imagesOf(card.scriptID, "character") : [];
  const shared = new Set(characters.map((i) => i.assetID)).size;
  const counted = new Set([...characters, ...images].map((i) => i.assetID));
  return {
    role,
    images,
    /** How many places the 角色图 of the script take (a shot only). */
    shared,
    /** The pictures that take a place (each counted once). */
    counted,
    room: Math.max(0, MAX_REFERENCES - counted.size),
  };
}

/**
 * The document with the image cards `sourceIDs` linked to the card `targetID`
 * (as its 角色图 or 参考图), in that order, each new link with the next id from
 * `newID`. Links that exist are skipped, and only as many go in as the slot
 * has room for (a picture that is counted already takes no place). The same
 * object when nothing is added.
 */
export function addLinks(
  doc: Doc,
  targetID: string,
  sourceIDs: string[],
  newID: () => string,
): Doc {
  const target = doc.cards.find((c) => c.id === targetID);
  // A card that generates has no slot: its own rules and caps (gen.ts).
  if (target && isGenCard(target))
    return addInputs(doc, targetID, sourceIDs, newID);
  const slot = target && linkSlot(doc, target);
  if (!slot) return doc;
  const byID = new Map(doc.cards.map((c) => [c.id, c]));
  const counted = new Set(slot.counted);
  const have = new Set(slot.images.map((i) => i.cardID));
  const added: CanvasLink[] = [];
  for (const id of sourceIDs) {
    const from = byID.get(id);
    if (from?.kind !== "image" || have.has(id)) continue;
    if (!counted.has(from.assetID) && counted.size >= MAX_REFERENCES) continue;
    counted.add(from.assetID);
    have.add(id);
    added.push({
      id: newID(),
      from: id,
      to: targetID,
      role: slot.role,
    });
  }
  return added.length ? { ...doc, links: [...doc.links, ...added] } : doc;
}

/**
 * The card a card dragged to the world point p would link to: the topmost card
 * under p that takes it. An image goes to a script (as a character image), a
 * shot (as a reference image) or a card that generates; an 出图卡片 and a 文字稿
 * only to a card that generates. A card there that takes nothing does not block
 * the card below it.
 */
export function linkTarget(
  cards: CanvasCard[],
  dragged: CanvasCard,
  p: { x: number; y: number },
): CanvasCard | null {
  const image = dragged.kind === "image";
  if (!image && dragged.kind !== "imagegen" && dragged.kind !== "script")
    return null;
  for (let i = cards.length - 1; i >= 0; i--) {
    const c = cards[i];
    if (c.id === dragged.id) continue;
    if (p.x < c.x || p.y < c.y || p.x > c.x + c.w || p.y > c.y + c.h) continue;
    if (image ? linkBetween(dragged, c) : inputKind(dragged.kind, c.kind))
      return c;
  }
  return null;
}

/**
 * The document with the link an Alt-drop makes: the image to the card it was
 * dropped on. The cards are untouched (the image stays where it was), so this
 * is one history step. The same document comes back when the two do not go
 * together, are linked that way already or the slot is full (addLinks). Every
 * way of linking two cards that are there makes the link here.
 */
export function linkByDrop(
  doc: Doc,
  image: CanvasCard,
  target: CanvasCard,
  newID: () => string = () => crypto.randomUUID(),
): Doc {
  const spec = linkBetween(image, target);
  if (!spec) return doc;
  // As the slot's "+ 添加" does it: not twice, and no more than the slot holds.
  return addLinks(doc, spec.to, [spec.from], newID);
}

/** The document without one link (the same document when there is none such). */
export function unlink(doc: Doc, linkID: string): Doc {
  if (!doc.links.some((l) => l.id === linkID)) return doc;
  return { ...doc, links: doc.links.filter((l) => l.id !== linkID) };
}

/**
 * Where the mark to cut a link goes: the middle of the part of the line that
 * shows between the two cards (the line runs centre to centre, under the
 * cards). The middle of the two centres when the cards touch.
 */
export function linkMidpoint(a: Rect, b: Rect): { x: number; y: number } {
  const ax = a.x + a.w / 2;
  const ay = a.y + a.h / 2;
  const dx = b.x + b.w / 2 - ax;
  const dy = b.y + b.h / 2 - ay;
  // The share of the line a rectangle's half size takes up along it.
  const share = (r: Rect) =>
    Math.min(
      dx ? r.w / 2 / Math.abs(dx) : Infinity,
      dy ? r.h / 2 / Math.abs(dy) : Infinity,
    );
  const out = share(a);
  const into = 1 - share(b);
  const t = out < into ? (out + into) / 2 : 0.5;
  return { x: ax + dx * t, y: ay + dy * t };
}

// ---- image requests on a shot -----------------------------------------------------------------------

/**
 * The document with image requests written on their shots, before the images are
 * asked for (so that a program that closes in between can still find them). A
 * request that replaces a failed one takes its place; no more than
 * MAX_REQUESTS are kept: the oldest that are not being made go first (an image
 * that is being paid for is never forgotten), and the ones just made stay. Asking
 * for new images clears the count of images that failed before.
 */
export function recordRequests(
  doc: Doc,
  reqs: { cardID: string; requestID: string; replaces?: string }[],
  making: (id: string) => boolean = () => false,
): Doc {
  const by = new Map<string, typeof reqs>();
  for (const r of reqs) by.set(r.cardID, [...(by.get(r.cardID) ?? []), r]);
  let changed = false;
  const cards = doc.cards.map((c) => {
    const mine = by.get(c.id);
    if (!mine || c.kind !== "shot") return c;
    changed = true;
    let list = (c.requests ?? []).filter(
      (id) => !mine.some((r) => r.replaces === id),
    );
    const fresh = new Set(mine.map((r) => r.requestID));
    for (const r of mine)
      if (!list.includes(r.requestID)) list.push(r.requestID);
    while (list.length > MAX_REQUESTS) {
      const drop = list.findIndex((id) => !making(id) && !fresh.has(id));
      // Only requests being made are left: the oldest of them has to go.
      list.splice(drop < 0 ? 0 : drop, 1);
    }
    const next: CanvasShotCard = { ...c, requests: list };
    delete next.missed;
    return next;
  });
  return changed ? { ...doc, cards } : doc;
}

/** The document without some requests (they were never queued). */
export function forgetRequests(doc: Doc, ids: string[]): Doc {
  const drop = new Set(ids);
  let changed = false;
  const cards = doc.cards.map((c) => {
    if (c.kind !== "shot" || !c.requests?.some((id) => drop.has(id))) return c;
    changed = true;
    const next: CanvasShotCard = {
      ...c,
      requests: c.requests.filter((id) => !drop.has(id)),
    };
    if (!next.requests?.length) delete next.requests;
    return next;
  });
  return changed ? { ...doc, cards } : doc;
}

/** The number of candidate images on all shots of a document. */
export function candidateCount(doc: Doc) {
  return doc.cards.reduce(
    (n, c) => n + (c.kind === "shot" ? (c.candidates?.length ?? 0) : 0),
    0,
  );
}

// ---- 片段 (0.9.2) -------------------------------------------------------------------------------

/** A shot keeps at most this many clips (internal/core/canvas.go). */
export const MAX_CLIPS = 6;
/** At most this many 参考图 go along with one clip request. */
export const MAX_CLIP_REFERENCES = 9;
/** The 旁白声音 a canvas can be set to. */
export const VOICES = ["female", "male"] as const;
/** The 清晰度 each known line makes; a line that is not known offers 480p and 768p. */
const LINE_RESOLUTIONS: Record<string, string[]> = {
  "h3-enhanced-fast": ["480p", "768p"],
  "h3-turbo": ["480p", "608p"],
};
/**
 * The 清晰度 to offer for a line: what the line is known to make (h3-enhanced-fast
 * 480p and 768p; h3-turbo 480p and 608p; other lines 480p and 768p), plus the ones
 * named in `also` (the service's default, what is set now), so nothing already
 * chosen disappears from the list.
 */
export function resolutionsFor(model: string, ...also: (string | undefined)[]) {
  const known = LINE_RESOLUTIONS[model.toLowerCase()] ?? ["480p", "768p"];
  return [...new Set([...known, ...also.filter((r): r is string => !!r)])].sort(
    (a, b) => parseInt(a) - parseInt(b),
  );
}
/** Video models offered in the hosted edition: the built-in lines plus any active/default model. */
export function hostedVideoModels(...also: (string | undefined)[]): string[] {
  return [
    ...new Set([
      "h3-enhanced-fast",
      "h3-turbo",
      ...also.filter((m): m is string => !!m),
    ]),
  ];
}

/** The clip a shot shows as its own: the chosen one, else the newest. */
export function chosenClipOf(shot: CanvasShotCard) {
  const c = shot.clips ?? [];
  return shot.chosenClip && c.includes(shot.chosenClip)
    ? shot.chosenClip
    : (c[c.length - 1] ?? "");
}

/**
 * Add finished clips to a shot; when more than six are there, the oldest that are
 * not the chosen one make room (`dropped` of them; the files stay in the data folder).
 */
export function addClipsCounted(shot: CanvasShotCard, ids: string[]) {
  let list = [...(shot.clips ?? [])];
  for (const id of ids) if (!list.includes(id)) list.push(id);
  const keep = chosenClipOf({ ...shot, clips: list });
  let dropped = 0;
  while (list.length > MAX_CLIPS) {
    const drop = list.findIndex((x) => x !== keep);
    list = list.filter((_, i) => i !== drop);
    dropped++;
  }
  return { list, dropped };
}

/** The request ids of all shots' clips, for one look-up. */
export function pendingClipRequests(cards: CanvasCard[]) {
  return cards.filter(isShot).flatMap((c) => c.clipRequests ?? []);
}

/**
 * A clip request that is not over (or not known yet): being made, or an attempt
 * of it still asked about (a result that is "unknown" may yet come through). Such
 * a request is never dropped, and its shot is neither deleted nor split again.
 */
export const stillMakingClip = (states: Map<string, ClipState>, id: string) => {
  const s = states.get(id);
  return !s || s.state === "waiting" || !!s.watching;
};

/** The shots of a document that hold a clip request still alive. */
export function shotsHoldingClips(
  cards: CanvasCard[],
  states: Map<string, ClipState>,
) {
  return cards
    .filter(isShot)
    .filter((c) =>
      (c.clipRequests ?? []).some((r) => stillMakingClip(states, r)),
    );
}

/** The shots of a script that wait for a clip. */
export function shotsMakingClips(
  cards: CanvasCard[],
  scriptID: string,
  states: Map<string, ClipState>,
) {
  return shotsOf(cards, scriptID).filter((c) =>
    (c.clipRequests ?? []).some((r) => stillMakingClip(states, r)),
  );
}

/**
 * The shot after the states of its clip requests were looked up: finished
 * requests put their clip on the shot and are forgotten; requests the program
 * never queued (it closed in between) are forgotten too, once the guard believes
 * it. Failed and unknown ones stay to be shown. The same card comes back when
 * nothing changed.
 */
export function mergeClipRequests(
  shot: CanvasShotCard,
  states: Map<string, ClipState>,
  guard: MergeGuard,
): { shot: CanvasShotCard; dropped: number } {
  const requests = shot.clipRequests ?? [];
  if (!requests.length) return { shot, dropped: 0 };
  let clips = shot.clips ?? [];
  let added = false;
  let dropped = 0;
  const keep: string[] = [];
  for (const id of requests) {
    const st = states.get(id);
    if (!st || guard.sending.has(id)) keep.push(id);
    else if (st.state === "done" && (st.clipIDs?.length || st.clipID)) {
      // Every finished clip of the request goes on the shot; while another attempt
      // is still being asked about the request stays, to take that clip too.
      const add = addClipsCounted(
        { ...shot, clips },
        st.clipIDs?.length ? st.clipIDs : [st.clipID!],
      );
      if (
        add.list.length !== clips.length ||
        add.list.some((x, i) => x !== clips[i])
      ) {
        clips = add.list;
        added = true;
        dropped += add.dropped;
      }
      if (st.watching) keep.push(id);
    } else if (st.state === "unsent") {
      if (!guard.unsent(id)) keep.push(id);
    } else keep.push(id);
  }
  if (keep.length === requests.length && !added) return { shot, dropped: 0 };
  const next: CanvasShotCard = { ...shot, clips, clipRequests: keep };
  if (!keep.length) delete next.clipRequests;
  if (!clips.length) delete next.clips;
  return { shot: next, dropped };
}

/**
 * The document with clip requests written on their shots, before they are asked
 * for (so that a program that closes in between can still find them). A request
 * that replaces a failed one takes its place; no more than MAX_REQUESTS are kept:
 * the oldest that are not being made go first (a clip that is being paid for is
 * never forgotten), and the ones just made stay. A shot without a pick of its own
 * gets the picture the clip is drawn from (the first one) as its pick, so the
 * card shows what the clip used (the same step as the request).
 */
export function recordClipRequests(
  doc: Doc,
  reqs: { cardID: string; requestID: string; replaces?: string }[],
  making: (id: string) => boolean = () => false,
): Doc {
  const by = new Map<string, typeof reqs>();
  for (const r of reqs) by.set(r.cardID, [...(by.get(r.cardID) ?? []), r]);
  let changed = false;
  const cards = doc.cards.map((c) => {
    const mine = by.get(c.id);
    if (!mine || c.kind !== "shot") return c;
    changed = true;
    const list = (c.clipRequests ?? []).filter(
      (id) => !mine.some((r) => r.replaces === id),
    );
    const fresh = new Set(mine.map((r) => r.requestID));
    for (const r of mine)
      if (!list.includes(r.requestID)) list.push(r.requestID);
    while (list.length > MAX_REQUESTS) {
      const drop = list.findIndex((id) => !making(id) && !fresh.has(id));
      list.splice(drop < 0 ? 0 : drop, 1);
    }
    const used = chosenOf(c);
    return { ...c, clipRequests: list, ...(used ? { chosen: used } : {}) };
  });
  return changed ? { ...doc, cards } : doc;
}

/**
 * A clip request that was recorded and never went out (the program refused it, the
 * run was stopped, the save failed) is taken back, and the request it was to
 * replace is put back on its shot: that one may have been billed (结果未知), and the
 * card must keep its record. Never twice, and never a request that is not there.
 */
export function undoClipRequests(
  doc: Doc,
  reqs: { cardID: string; requestID: string; replaces?: string }[],
): Doc {
  const by = new Map<string, typeof reqs>();
  for (const r of reqs) by.set(r.cardID, [...(by.get(r.cardID) ?? []), r]);
  let changed = false;
  const cards = doc.cards.map((c) => {
    const mine = by.get(c.id);
    if (!mine || c.kind !== "shot") return c;
    const gone = new Set(mine.map((r) => r.requestID));
    const list = (c.clipRequests ?? []).filter((id) => !gone.has(id));
    for (const r of mine)
      if (r.replaces && !list.includes(r.replaces)) list.push(r.replaces);
    if (
      list.length === (c.clipRequests ?? []).length &&
      list.every((id, i) => id === c.clipRequests?.[i])
    )
      return c;
    changed = true;
    const next: CanvasShotCard = { ...c, clipRequests: list };
    if (!list.length) delete next.clipRequests;
    return next;
  });
  return changed ? { ...doc, cards } : doc;
}

/** The document without some clip requests (they were never queued, or are dismissed). */
export function forgetClipRequests(doc: Doc, ids: string[]): Doc {
  const drop = new Set(ids);
  let changed = false;
  const cards = doc.cards.map((c) => {
    if (c.kind !== "shot" || !c.clipRequests?.some((id) => drop.has(id)))
      return c;
    changed = true;
    const next: CanvasShotCard = {
      ...c,
      clipRequests: c.clipRequests.filter((id) => !drop.has(id)),
    };
    if (!next.clipRequests?.length) delete next.clipRequests;
    return next;
  });
  return changed ? { ...doc, cards } : doc;
}

/** The number of clips on all shots of a document. */
export function clipCount(doc: Doc) {
  return doc.cards.reduce(
    (n, c) => n + (c.kind === "shot" ? (c.clips?.length ?? 0) : 0),
    0,
  );
}

/** The shot after this one in the same script (the one a last frame goes to). */
export function nextShotOf(cards: CanvasCard[], shot: CanvasShotCard) {
  return shotsOf(cards, shot.scriptID).find((c) => c.order === shot.order + 1);
}

/** Only the last frame of a shot with a following shot auto-links as a reference. */
export function shouldAutoLinkFrame(kind: FrameKind, hasNext: boolean) {
  return kind === "last" && hasNext;
}

/** Desired center for a captured frame card before collision avoidance. */
export function frameCardCenter(
  shot: CanvasShotCard,
  next: CanvasShotCard | undefined,
  kind: FrameKind,
  size: { w: number; h: number },
): { x: number; y: number } {
  if (shouldAutoLinkFrame(kind, Boolean(next)) && next) {
    return { x: next.x + next.w / 2, y: next.y - size.h / 2 - 32 };
  }
  return {
    x: shot.x + shot.w + SHOT_GAP + size.w / 2,
    y: shot.y + size.h / 2,
  };
}

/** Place a captured frame card near the next shot (when auto-linked) or beside this shot. */
export function placeFrameCard(
  shot: CanvasShotCard,
  next: CanvasShotCard | undefined,
  kind: FrameKind,
  size: { w: number; h: number },
  existing: Rect[],
): { x: number; y: number } {
  const center = frameCardCenter(shot, next, kind, size);
  return placeCards([size], center, existing, size.w * 2)[0];
}

/**
 * The document with a picture cut out of a clip put on the canvas: linked as a
 * 参考图 to the next shot when kind is "last" and a next shot exists, otherwise
 * placed as an independent image card. Always one step in the undo history.
 */
export function addFrameCard(
  doc: Doc,
  shotID: string,
  kind: FrameKind,
  card: {
    id: string;
    assetID: string;
    x: number;
    y: number;
    w: number;
    h: number;
  },
  linkID: string,
): { doc: Doc; to?: CanvasShotCard; full?: CanvasShotCard } | null {
  const shot = doc.cards.find((c) => c.id === shotID);
  if (!shot || shot.kind !== "shot") return null;
  if (doc.cards.length + 1 > MAX_CARDS) return null;
  const next = nextShotOf(doc.cards, shot);
  const placed: Doc = {
    cards: [...doc.cards, { ...card, kind: "image" }],
    links: doc.links,
  };
  if (shouldAutoLinkFrame(kind, Boolean(next)) && next) {
    // The same cap as every link: a full slot leaves the picture unlinked.
    const linked = addLinks(placed, next.id, [card.id], () => linkID);
    return linked === placed
      ? { doc: placed, full: next }
      : { doc: linked, to: next };
  }
  return { doc: placed };
}

/**
 * The document with a picture cut out of a clip put on the canvas, linked as a
 * 参考图 to the next shot: one image card and one link, so one step in the undo
 * history. null when the shot has no next shot or the canvas has no room.
 */
export function addLastFrame(
  doc: Doc,
  shotID: string,
  card: {
    id: string;
    assetID: string;
    x: number;
    y: number;
    w: number;
    h: number;
  },
  linkID: string,
): { doc: Doc; to: CanvasShotCard } | null {
  const res = addFrameCard(doc, shotID, "last", card, linkID);
  if (!res?.to) return null;
  return { doc: res.doc, to: res.to };
}

/** Yuan as an estimate shows them: two decimals, three for a few fen ("1.28", "0.064"). */
export function yuan(v: number) {
  return v >= 1 || Math.abs(v * 100 - Math.round(v * 100)) < 1e-6
    ? v.toFixed(2)
    : v.toFixed(3);
}

// ---- 成片 (0.9.3) ------------------------------------------------------------------------

/** The size a new 成片 card has, and the limits of internal/core/canvas.go. */
export const FILM_SIZE = { w: 380, h: 640 };
export const MAX_FILMS = 3;
export const FILM_TITLE_MAX = 40;
export const DEFAULT_MUSIC_VOLUME = 30;
export const FILM_GAP = 56;

/** The 成片 card of a script (a script has at most one). */
export function filmCardOf(cards: CanvasCard[], scriptID: string) {
  return cards.filter(isFilm).find((c) => c.scriptID === scriptID);
}

export function newFilmCard(
  id: string,
  scriptID: string,
  at: { x: number; y: number },
): CanvasFilmCard {
  return {
    id,
    kind: "film",
    x: at.x,
    y: at.y,
    w: FILM_SIZE.w,
    h: FILM_SIZE.h,
    scriptID,
  };
}

/**
 * Where a new 成片 card of a script is wanted (0.9.6): at the end of the row
 * of shots, its top level with them, so the end of the way is seen at once.
 * With more than a row of shots it is the end of the first row. Returns the
 * middle of the card.
 */
export function filmSpot(cards: CanvasCard[], script: CanvasScriptCard) {
  const shots = shotsOf(cards, script.id);
  let left = script.x + script.w;
  let top = script.y;
  if (shots.length) {
    top = Math.min(...shots.map((s) => s.y));
    const band = Math.min(...shots.map((s) => s.h)) / 2;
    const row = shots.filter((s) => s.y - top < band);
    left = Math.max(...row.map((s) => s.x + s.w));
  }
  return {
    x: left + FILM_GAP + FILM_SIZE.w / 2,
    y: top + FILM_SIZE.h / 2,
  };
}

/**
 * The document with a 成片 card for the script, when it has none: at filmSpot
 * (moved off any card in the way). The card is what a split adds after its
 * shots, and what the script's button adds when the card was deleted. A script
 * that is not there, one that has a card already, or a canvas without room
 * (the shots matter more) gives the same document back.
 */
export function withFilmCard(doc: Doc, scriptID: string, newID: () => string) {
  const script = doc.cards.find((c) => c.id === scriptID && isScript(c)) as
    | CanvasScriptCard
    | undefined;
  if (!script || filmCardOf(doc.cards, scriptID)) return doc;
  if (doc.cards.length + 1 > MAX_CARDS) return doc;
  // Clear of the cards and of the room other scripts keep for their shots.
  const [spot] = placeCards(
    [FILM_SIZE],
    filmSpot(doc.cards, script),
    [script, ...takenSpace(doc.cards.filter((c) => c.id !== scriptID))],
    FILM_SIZE.w * 2,
  );
  return {
    ...doc,
    cards: [...doc.cards, newFilmCard(newID(), scriptID, spot)],
  };
}

/** The clip a shot would give a film: the chosen one, else the newest ("" when none). */
export const filmClipOf = (shot: CanvasShotCard) => chosenClipOf(shot);

/**
 * What a 成片 card says about its script's shots: how many there are, how many
 * have a clip, the numbers of the ones that have none, and about how long the
 * film will be (the seconds asked for every clip with a clip: 估计 + 1).
 */
export function filmShotStats(cards: CanvasCard[], scriptID: string) {
  const shots = shotsOf(cards, scriptID);
  const missing: number[] = [];
  let seconds = 0;
  for (const s of shots) {
    if (filmClipOf(s)) seconds += Math.min(15, Math.max(3, s.seconds + 1));
    else missing.push(s.order);
  }
  return {
    total: shots.length,
    withClip: shots.length - missing.length,
    missing,
    seconds,
  };
}

/** A film that is waiting or being made (a state not known yet counts as such). */
export const stillMakingFilm = (states: Map<string, FilmState>, id: string) => {
  const s = states.get(id);
  return !s || s.state === "queued" || s.state === "running";
};

/** All film ids written on 成片 cards, for one look-up. */
export function pendingFilms(cards: CanvasCard[]) {
  return cards.filter(isFilm).flatMap((c) => c.films ?? []);
}

/**
 * The film a card shows as its own: the one chosen since the last film was asked
 * for (see addFilm), else the newest finished.
 */
export function chosenFilmOf(
  card: CanvasFilmCard,
  states: Map<string, FilmState>,
) {
  const films = card.films ?? [];
  if (card.chosenFilm && films.includes(card.chosenFilm))
    return card.chosenFilm;
  for (let i = films.length - 1; i >= 0; i--)
    if (states.get(films[i])?.state === "done") return films[i];
  return "";
}

/**
 * Whether the film a card shows is to be called out of date. `outdated` are the
 * finished films that are not what 重拼 would make now (the program's answer).
 * An older film the person went back to, beside another finished one that does
 * match, is not called so: the changes are in that one already, and 重拼 would
 * only make it a second time. The newest finished film, which the card shows by
 * itself, is judged on its own.
 */
export function filmOutdated(
  card: CanvasFilmCard,
  states: Map<string, FilmState>,
  outdated: ReadonlySet<string>,
) {
  const shown = chosenFilmOf(card, states);
  if (!outdated.has(shown)) return false;
  const done = (card.films ?? []).filter(
    (id) => states.get(id)?.state === "done",
  );
  return (
    shown === done[done.length - 1] || done.every((id) => outdated.has(id))
  );
}

/** The film being made (or waiting) on a card, if any. */
export function filmInProgress(
  card: CanvasFilmCard,
  states: Map<string, FilmState>,
) {
  return (card.films ?? []).find((id) => stillMakingFilm(states, id)) ?? "";
}

/**
 * The document with a new film written on its 成片 card. Asking for a film ends
 * the choice among the old ones: the card's chosenFilm is taken away, so the new
 * film is the one shown (and exported) once it is done, and the newest finished
 * one until then. Films that failed, were canceled or are gone make way first;
 * when more than three would be kept, the oldest ones that are not the one shown
 * until now are let go (their files stay in the data folder). Applied to every
 * undo step (mapAll), so no undo brings the old choice back over the new film.
 */
export function addFilm(
  doc: Doc,
  cardID: string,
  filmID: string,
  states: Map<string, FilmState>,
): Doc {
  let changed = false;
  const cards = doc.cards.map((c) => {
    if (c.id !== cardID || !isFilm(c)) return c;
    changed = true;
    let list = (c.films ?? []).filter((id) => {
      const s = states.get(id);
      return (
        !s ||
        (s.state !== "failed" && s.state !== "canceled" && s.state !== "gone")
      );
    });
    if (!list.includes(filmID)) list.push(filmID);
    const keep = chosenFilmOf({ ...c, films: list }, states);
    while (list.length > MAX_FILMS) {
      const drop = list.findIndex((id) => id !== keep && id !== filmID);
      list = list.filter((_, i) => i !== drop);
    }
    const next: CanvasFilmCard = { ...c, films: list };
    delete next.chosenFilm;
    return next;
  });
  return changed ? { ...doc, cards } : doc;
}

/**
 * The document without the choice among a 成片 card's films: the film asked for
 * is done and is the one to show, also when an older one was chosen to be
 * watched while it was made (addFilm ends only the choice made before).
 */
export function unchooseFilm(doc: Doc, cardID: string): Doc {
  let changed = false;
  const cards = doc.cards.map((c) => {
    if (c.id !== cardID || !isFilm(c) || !c.chosenFilm) return c;
    changed = true;
    const next: CanvasFilmCard = { ...c };
    delete next.chosenFilm;
    return next;
  });
  return changed ? { ...doc, cards } : doc;
}

/** The document without a film on its card (it failed, was canceled, or the customer let it go). */
export function dropFilm(doc: Doc, cardID: string, filmID: string): Doc {
  let changed = false;
  const cards = doc.cards.map((c) => {
    if (c.id !== cardID || !isFilm(c) || !c.films?.includes(filmID)) return c;
    changed = true;
    const next: CanvasFilmCard = {
      ...c,
      films: c.films.filter((id) => id !== filmID),
    };
    if (!next.films?.length) delete next.films;
    if (c.chosenFilm === filmID) delete next.chosenFilm;
    return next;
  });
  return changed ? { ...doc, cards } : doc;
}

/** The 成片 cards of a delete's cards that have a film still being made. */
export function filmsMakingIn(
  cards: CanvasCard[],
  ids: Set<string>,
  states: Map<string, FilmState>,
) {
  return cards
    .filter(isFilm)
    .filter(
      (c) =>
        ids.has(c.id) &&
        (c.films ?? []).some((f) => stillMakingFilm(states, f)),
    );
}

/** Seconds as "1:05" for a film's length. */
export function clock(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** A file size as "12.3 MB" (or "850 KB"). */
export function megabytes(bytes: number) {
  return bytes >= 1 << 20
    ? `${(bytes / (1 << 20)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const RESERVED_WIN_NAMES = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "COM1",
  "COM2",
  "COM3",
  "COM4",
  "COM5",
  "COM6",
  "COM7",
  "COM8",
  "COM9",
  "LPT1",
  "LPT2",
  "LPT3",
  "LPT4",
  "LPT5",
  "LPT6",
  "LPT7",
  "LPT8",
  "LPT9",
]);

/** A safe Windows filename with extension for the export save dialog. */
export function safeExportFilename(
  canvasName: string,
  ext: "mp4" | "srt",
  fallback = "film",
) {
  let stem = "";
  for (const ch of canvasName) {
    const code = ch.charCodeAt(0);
    if (code < 32 || '<>:"/\\|?*'.includes(ch)) continue;
    stem += ch;
  }
  stem = stem.trim().replace(/[. ]+$/, "");
  if (!stem || RESERVED_WIN_NAMES.has(stem.toUpperCase())) stem = fallback;
  return `${stem}.${ext}`;
}
