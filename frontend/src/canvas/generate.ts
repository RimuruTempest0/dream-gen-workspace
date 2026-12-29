// 生成图片 on the canvas (0.9.8): the pure parts. A request is written on the
// canvas with the places kept for its pictures (not cards: they cannot be
// selected or linked); each picture that arrives becomes an image card in the
// next place. The limits match internal/core/canvas_generate.go.
import type {
  CanvasCard,
  CanvasGeneration,
  CanvasSlot,
  ShotImageState,
} from "../api";
import {
  cardSize,
  centerOf,
  newCardLongSide,
  placeCards,
  type Rect,
  type Size,
  type View,
} from "./geometry";
import { MAX_CARDS, type MergeGuard } from "./script";

/** Pictures one request draws, at most (the queue's limit for one request). */
export const MAX_GENERATION_COUNT = 20;
export const DEFAULT_GENERATION_COUNT = 2;
export const MAX_GENERATION_PROMPT = 2000;
/** Requests that can be under way on one canvas. */
export const MAX_GENERATIONS = 20;

/**
 * A place for a picture of the size the service is asked for ("1024x1792"):
 * the picture's own proportions, `long` canvas units on the long side.
 */
export function slotSize(size: string, long: number): Size {
  const m = /^(\d+)x(\d+)$/.exec(size);
  return cardSize(m ? Number(m[1]) : 0, m ? Number(m[2]) : 0, long);
}

/** The places of a request that no picture has taken yet. */
export function openSlots(g: CanvasGeneration): CanvasSlot[] {
  return g.slots.slice(g.placed?.length ?? 0);
}

/** The request ids to look up. */
export function pendingGenerationIds(gens: CanvasGeneration[]) {
  return gens.map((g) => g.id);
}

/**
 * The places for a new request: laid out round the middle of the view, each
 * moved clear of every card and of the places other requests still hold.
 */
export function reserveSlots(p: {
  count: number;
  size: string;
  view: View;
  area: Size;
  /** A canvas point to place them round, instead of the middle of the view. */
  at?: { x: number; y: number };
  cards: Rect[];
  generations: CanvasGeneration[];
}): CanvasSlot[] {
  const long = newCardLongSide(p.view.k);
  const one = slotSize(p.size, long);
  const sizes = Array.from({ length: p.count }, () => one);
  const taken: Rect[] = [
    ...p.cards,
    ...p.generations.flatMap((g) => openSlots(g)),
  ];
  const spots = placeCards(
    sizes,
    p.at ?? centerOf(p.view, p.area),
    taken,
    Math.max(long * 2, (p.area.w / p.view.k) * 0.8),
  );
  return spots.map((s, i) => ({
    x: s.x,
    y: s.y,
    w: sizes[i].w,
    h: sizes[i].h,
  }));
}

/**
 * What is wrong with a request that is not going on, for its places to say (the
 * places stay on the canvas until the customer retries or ignores them): it
 * failed (`error` is why, from the image queue), it came to some pictures but
 * not all (`short`: `failed` of them did not come), it was never sent (only when
 * `unsent` says it is believed), or it is held back (`reason`, for example the
 * program was closed while it waited). Null when nothing is wrong.
 */
export type GenerationProblem =
  | { kind: "failed"; error: string }
  | { kind: "short"; failed: number; error: string }
  | { kind: "unsent" }
  | { kind: "paused"; reason: string };

export function generationProblem(
  st: ShotImageState | undefined,
  unsent: boolean,
): GenerationProblem | null {
  if (!st) return null;
  if (st.state === "failed") return { kind: "failed", error: st.error ?? "" };
  if (st.state === "done" && st.failed > 0)
    return { kind: "short", failed: st.failed, error: st.error ?? "" };
  if (st.state === "unsent") return unsent ? { kind: "unsent" } : null;
  if (st.state === "waiting" && st.paused)
    return { kind: "paused", reason: st.paused };
  return null;
}

/**
 * Whether a picture asked for is still being made: a request has a place no
 * picture has taken and nothing wrong with it (`unsent` lists the requests
 * believed never sent). One just sent, of which nothing is known yet, counts.
 */
export function stillGenerating(
  gens: CanvasGeneration[],
  states: Map<string, ShotImageState>,
  unsent: string[],
) {
  return gens.some(
    (g) =>
      openSlots(g).length > 0 &&
      !generationProblem(states.get(g.id), unsent.includes(g.id)),
  );
}

/** How many pictures a retry asks for: the places no picture has taken. */
export function retryCount(g: CanvasGeneration) {
  return openSlots(g).length;
}

/**
 * The places a retry draws into: the open ones of the request it takes the place
 * of, when it asks for as many images in the same 画面比例 (so the places do not
 * move). Null when the places have to be kept anew.
 */
export function reuseSlots(
  old: CanvasGeneration,
  count: number,
  ratio: string,
): CanvasSlot[] | null {
  const open = openSlots(old);
  return count === open.length && ratio === old.ratio ? open : null;
}

/**
 * The requests after the states of their images were looked up. Pictures that
 * arrived become image cards in the next places (`made`, to be added in every
 * undo step); a request whose images are all there is over. A request that
 * failed, was never sent or is held back stays with its places, for the customer
 * to retry or ignore (`unsent` lists the ones the guard believes were never
 * sent); so does one that came to some pictures but not all: the places of the
 * ones that did not come stay with the reason (a retry asks for just those).
 * `cut` counts the pictures that found the canvas full (they stay in 作品与素材).
 * The same list comes back when nothing changed.
 */
export function mergeGenerations(
  cards: CanvasCard[],
  gens: CanvasGeneration[],
  states: Map<string, ShotImageState>,
  guard: MergeGuard,
  newID: () => string,
): {
  generations: CanvasGeneration[];
  made: CanvasCard[];
  unsent: string[];
  cut: number;
} {
  const made: CanvasCard[] = [];
  const unsent: string[] = [];
  let cut = 0;
  let changed = false;
  const next: CanvasGeneration[] = [];
  for (const g of gens) {
    const st = states.get(g.id);
    if (!st || guard.sending.has(g.id)) {
      next.push(g);
      continue;
    }
    if (st.state === "unsent") {
      if (guard.unsent(g.id)) unsent.push(g.id);
      next.push(g);
      continue;
    }
    if (st.state === "failed") {
      next.push(g);
      continue;
    }
    const placed = [...(g.placed ?? [])];
    for (const asset of st.assetIDs) {
      if (placed.includes(asset)) continue;
      const slot = g.slots[placed.length];
      if (!slot) break;
      if (cards.length + made.length >= MAX_CARDS) {
        cut++;
        placed.push(asset);
        continue;
      }
      made.push({
        id: newID(),
        kind: "image",
        x: slot.x,
        y: slot.y,
        w: slot.w,
        h: slot.h,
        assetID: asset,
      });
      placed.push(asset);
    }
    // Done: every picture is there. The places never filled are given up, unless
    // an image failed: then they stay, with the reason, to retry or ignore.
    if (st.state === "done" && !(st.failed > 0 && placed.length < g.count)) {
      changed = true;
      continue;
    }
    if (placed.length !== (g.placed?.length ?? 0)) {
      changed = true;
      next.push({ ...g, placed });
    } else next.push(g);
  }
  return { generations: changed ? next : gens, made, unsent, cut };
}

/** The cards that are not on the doc yet, added at the end (the same doc when none is). */
export function addMade<D extends { cards: CanvasCard[] }>(
  d: D,
  made: CanvasCard[],
): D {
  const have = new Set(d.cards.map((c) => c.id));
  const add = made.filter((c) => !have.has(c.id));
  return add.length ? { ...d, cards: [...d.cards, ...add] } : d;
}
