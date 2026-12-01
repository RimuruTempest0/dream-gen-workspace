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
    centerOf(p.view, p.area),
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

/** A request that ended without pictures to show: why, or that it was never sent. */
export type LostGeneration = { id: string; error: string; unsent: boolean };

/**
 * The requests after the states of their images were looked up. Pictures that
 * arrived become image cards in the next places (`made`, to be added in every
 * undo step); a request whose images are all there, or that failed or was never
 * sent (once the guard believes it), is over. `cut` counts the pictures that
 * found the canvas full (they stay in 作品与素材). The same list comes back when
 * nothing changed.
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
  lost: LostGeneration[];
  cut: number;
} {
  const made: CanvasCard[] = [];
  const lost: LostGeneration[] = [];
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
      if (guard.unsent(g.id)) {
        lost.push({ id: g.id, error: "", unsent: true });
        changed = true;
      } else next.push(g);
      continue;
    }
    if (st.state === "failed") {
      lost.push({ id: g.id, error: st.error ?? "", unsent: false });
      changed = true;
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
    if (st.state === "done") {
      changed = true; // every picture is there; the places never filled are given up
      continue;
    }
    if (placed.length !== (g.placed?.length ?? 0)) {
      changed = true;
      next.push({ ...g, placed });
    } else next.push(g);
  }
  return { generations: changed ? next : gens, made, lost, cut };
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
