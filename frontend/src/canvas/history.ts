// Undo and redo for the canvas (0.9.0): snapshots of what the customer has laid
// out (cards and links, not the viewport). Snapshots share their unchanged
// cards, so 50 steps cost little. One drag, resize or add is one step: the
// page commits once, when the gesture ends.
import type { CanvasCard, CanvasLink } from "../api";

export type Doc = { cards: CanvasCard[]; links: CanvasLink[] };
export const HISTORY_MAX = 50;

export type History = { present: Doc; past: Doc[]; future: Doc[] };

export function startHistory(present: Doc): History {
  return { present, past: [], future: [] };
}

/** A new present; the old one becomes an undo step (the oldest falls off). */
export function commit(h: History, next: Doc, max = HISTORY_MAX): History {
  return {
    present: next,
    past: [...h.past, h.present].slice(-max),
    future: [],
  };
}

export function undo(h: History): History {
  const previous = h.past[h.past.length - 1];
  if (!previous) return h;
  return {
    present: previous,
    past: h.past.slice(0, -1),
    future: [h.present, ...h.future],
  };
}

export function redo(h: History): History {
  const next = h.future[0];
  if (!next) return h;
  return {
    present: next,
    past: [...h.past, h.present].slice(-HISTORY_MAX),
    future: h.future.slice(1),
  };
}

/** The present changed again as part of the same step (a run of arrow-key nudges). */
export function amend(h: History, next: Doc): History {
  return { ...h, present: next, future: [] };
}

/**
 * A change the program makes by itself (images that arrived for a shot) is made
 * in every step, so undoing something the customer did never takes it back.
 */
export function mapAll(h: History, f: (d: Doc) => Doc): History {
  const present = f(h.present);
  if (present === h.present) return h;
  return { present, past: h.past.map(f), future: h.future.map(f) };
}
