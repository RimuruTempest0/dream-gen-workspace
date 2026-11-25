// 文字稿 and 镜头 on the canvas (0.9.1): the pure parts. The page keeps no
// rules of its own for these cards; they live here so they can be tested without
// a browser, and the limits match internal/core/canvas.go.
import type {
  CanvasCard,
  CanvasLink,
  CanvasScriptCard,
  CanvasShotCard,
  CanvasSplit,
  ShotImageState,
} from "../api";
import type { Rect } from "./geometry";

export const SCRIPT_MAX = 3000;
export const LOOK_MAX = 1000;
export const VISUAL_MAX = 1000;
export const MAX_SCRIPTS = 5;
export const MAX_SHOTS = 30;
export const MAX_CANDIDATES = 8;
export const MAX_REQUESTS = 8;
/** Images one request draws for a shot. */
export const IMAGES_PER_REQUEST = 2;
/** At most this many 参考图 go along with one image request. */
export const MAX_REFERENCES = 4;

/** The size a new card has (canvas units); the page scales the contents with the card. */
export const SCRIPT_SIZE = { w: 380, h: 460 };
export const SHOT_SIZE = { w: 340, h: 600 };
/** The part of a shot card that is not the pictures, and the width of one picture. */
const SHOT_FIXED_H = 296;
const THUMB_W = 154;

/**
 * The size of a new shot card for a 画面比例 such as "9:16": tall enough for two
 * pictures side by side in that proportion.
 */
export function shotSize(ratio: string) {
  const [a, b] = ratio.split(":").map(Number);
  const r = a > 0 && b > 0 ? b / a : 16 / 9;
  const thumb = Math.round(
    Math.min(THUMB_W * 2, Math.max(THUMB_W * 0.5, THUMB_W * r)),
  );
  return { w: SHOT_SIZE.w, h: SHOT_FIXED_H + thumb };
}
/** Shots of a split are laid out this many to a row, right of the script. */
export const SHOTS_PER_ROW = 4;
const SHOT_GAP = 24;
const SCRIPT_GAP = 56;

export const isScript = (c: CanvasCard): c is CanvasScriptCard =>
  c.kind === "script";
export const isShot = (c: CanvasCard): c is CanvasShotCard => c.kind === "shot";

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

/** The room a script needs: itself and, to its right, a row of shots. */
export function scriptFootprint() {
  return {
    w: SCRIPT_SIZE.w + SCRIPT_GAP + SHOTS_PER_ROW * (SHOT_SIZE.w + SHOT_GAP),
    h: SCRIPT_SIZE.h,
  };
}

// ---- putting a split on the canvas ----------------------------------------------------------

export type Doc = { cards: CanvasCard[]; links: CanvasLink[] };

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
  const old = new Set(shotsOf(doc.cards, script.id).map((c) => c.id));
  const x0 = script.x + script.w + SCRIPT_GAP;
  const size = shotSize(ratio);
  const shots: CanvasShotCard[] = job.shots.map((s, i) => ({
    id: newID(),
    kind: "shot",
    x: x0 + (i % SHOTS_PER_ROW) * (size.w + SHOT_GAP),
    y: script.y + Math.floor(i / SHOTS_PER_ROW) * (size.h + SHOT_GAP),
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
  };
  return {
    cards: [
      ...doc.cards
        .filter((c) => !old.has(c.id))
        .map((c) => (c.id === script.id ? next : c)),
      ...shots,
    ],
    links: doc.links.filter((l) => !old.has(l.from) && !old.has(l.to)),
  };
}

/**
 * The ids a delete takes with the cards asked for: a deleted script takes its
 * shots (a shot without its script cannot be saved), and the links that end at
 * any of them go too.
 */
export function withDependents(cards: CanvasCard[], ids: Set<string>) {
  const all = new Set(ids);
  for (const c of cards) if (isShot(c) && all.has(c.scriptID)) all.add(c.id);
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

/** Add images to a shot's candidates; the oldest that is not chosen make room. */
export function addCandidates(shot: CanvasShotCard, ids: string[]) {
  let list = [...(shot.candidates ?? [])];
  for (const id of ids) if (!list.includes(id)) list.push(id);
  const keep = chosenOf(shot);
  while (list.length > MAX_CANDIDATES) {
    const drop = list.findIndex((x) => x !== keep);
    list = list.filter((_, i) => i !== drop);
  }
  return list;
}

/**
 * The shot after the states of its image requests were looked up: finished
 * requests put their images in candidates and are forgotten; requests the
 * program never sent (it closed in between) are forgotten too. Others stay.
 * `sending` are the requests the page is just sending, which are not "unsent".
 * Returns the same card when nothing changed.
 */
export function mergeRequests(
  shot: CanvasShotCard,
  states: Map<string, ShotImageState>,
  sending: Set<string>,
): CanvasShotCard {
  const requests = shot.requests ?? [];
  if (!requests.length) return shot;
  let candidates = shot.candidates ?? [];
  const keep: string[] = [];
  for (const id of requests) {
    const st = states.get(id);
    if (!st || sending.has(id)) keep.push(id);
    else if (st.state === "done")
      candidates = addCandidates({ ...shot, candidates }, st.assetIDs);
    else if (st.state === "unsent") continue;
    else keep.push(id);
  }
  if (keep.length === requests.length && candidates === shot.candidates)
    return shot;
  const next: CanvasShotCard = { ...shot, candidates, requests: keep };
  if (!keep.length) delete next.requests;
  if (!candidates.length) delete next.candidates;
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
 * The link role between two selected cards: character (image to script) or
 * reference (image to shot), with the cards the right way round; null when the
 * two cards do not go together.
 */
export function linkBetween(a: CanvasCard, b: CanvasCard) {
  const [image, other] = a.kind === "image" ? [a, b] : [b, a];
  if (image.kind !== "image") return null;
  if (other.kind === "script")
    return { from: image.id, to: other.id, role: "character" };
  if (other.kind === "shot")
    return { from: image.id, to: other.id, role: "reference" };
  return null;
}

// ---- image requests on a shot -----------------------------------------------------------------------

/**
 * The document with image requests written on their shots, before the images are
 * asked for (so that a program that closes in between can still find them). A
 * request that replaces a failed one takes its place; no more than
 * MAX_REQUESTS are kept, the oldest go first.
 */
export function recordRequests(
  doc: Doc,
  reqs: { cardID: string; requestID: string; replaces?: string }[],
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
    for (const r of mine)
      if (!list.includes(r.requestID)) list.push(r.requestID);
    list = list.slice(-MAX_REQUESTS);
    return { ...c, requests: list };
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
