// 整理画布 (0.9.16): what the toolbar button does with the positions arrange.ts
// answers: one undo step, a fit, and a toast that can take it back.
import { useCallback, useRef, type MutableRefObject } from "react";
import type { CanvasGeneration } from "../api";
import { t } from "../i18n";
import { arrangeCards, tidyStep } from "./arrange";
import { fitView, type Size, type View } from "./geometry";
import { openSlots } from "./generate";
import { VIEW_MS } from "./useZoomGlide";
import type { Doc, History } from "./history";
import type { UndoOffer, UndoToast } from "./useUndoToast";

/** Where the keyboard goes from tidy's toast. */
const BUTTON = "[data-arrange]";

export function useArrange({
  hist,
  generations,
  ratio,
  size,
  change,
  glideTo,
  toast,
}: {
  hist: MutableRefObject<History>;
  generations: MutableRefObject<CanvasGeneration[]>;
  ratio: string;
  size: Size;
  change: (next: Doc) => void;
  glideTo: (view: View, ms?: number) => void;
  toast: UndoToast;
}) {
  // Where the last tidy stands: its toast is asked whether it is still up.
  const tidied = useRef<UndoOffer["step"] | null>(null);
  return useCallback(() => {
    const doc = hist.current.present;
    const cards = arrangeCards(
      doc.cards,
      doc.links,
      ratio,
      generations.current.flatMap(openSlots),
    );
    if (!cards) {
      // Already tidy, though maybe out of sight.
      glideTo(fitView(doc.cards, size), VIEW_MS);
      // A second press leaves the toast and its 撤销 as they are.
      if (tidied.current && toast.stands(tidied.current)) return;
      toast.say(t("canvas.arrange.already"), BUTTON);
      return;
    }
    change({ ...doc, cards });
    glideTo(fitView(cards, size), VIEW_MS);
    const after = cards.filter((c, i) => c !== doc.cards[i]);
    const ids = new Set(after.map((c) => c.id));
    const before = doc.cards.filter((c) => ids.has(c.id));
    const step = (history: History) => tidyStep(history, before, after);
    tidied.current = step;
    toast.offer({ message: t("canvas.arrange.done"), step, back: BUTTON });
  }, [hist, generations, ratio, size, change, glideTo, toast]);
}
