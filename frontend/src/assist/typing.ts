// A text the assistant writes shows piece by piece and is still one undo step,
// whatever the person does between two pieces (spec 0.9.18 §5.1): the first
// piece is a step of its own, and each later one is written into every snapshot
// that holds the piece before it, the person's later steps among them. Pure.
import type { CanvasCard } from "../api";
import { mapAll, type Doc, type History } from "../canvas/history";

/** `older` are the snapshots from before the first piece: they keep their text,
 * also one that happens to read the same as a piece. */
export function typeOn(
  h: History,
  older: WeakSet<Doc>,
  cardID: string,
  field: "text" | "prompt",
  was: string,
  value: string,
): History {
  return mapAll(h, (d) => {
    if (older.has(d)) return d;
    const card = d.cards.find((c) => c.id === cardID);
    if (!card || (card as Record<string, unknown>)[field] !== was) return d;
    return {
      ...d,
      cards: d.cards.map((c) =>
        c === card ? ({ ...c, [field]: value } as CanvasCard) : c,
      ),
    };
  });
}
