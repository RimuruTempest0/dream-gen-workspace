// 整理画布 (0.9.16): what the toolbar button does with the positions arrange.ts
// answers: one undo step, a fit, and a toast that can take it back.
import {
  createElement,
  useCallback,
  useRef,
  type MutableRefObject,
} from "react";
import { App as AntApp, Button } from "antd";
import type { CanvasCard, CanvasGeneration } from "../api";
import { t } from "../i18n";
import { arrangeCards } from "./arrange";
import { fitView, type Size, type View } from "./geometry";
import { openSlots } from "./generate";
import type { Doc, History } from "./history";

const KEY = "canvas-arrange";

/** Are all these cards on the canvas, at these places? */
function at(cards: CanvasCard[], places: CanvasCard[]) {
  const now = new Map(cards.map((c) => [c.id, c]));
  return places.every((p) => {
    const c = now.get(p.id);
    return !!c && c.x === p.x && c.y === p.y;
  });
}

export function useArrange({
  hist,
  generations,
  ratio,
  size,
  change,
  undo,
  glideTo,
}: {
  hist: MutableRefObject<History>;
  generations: MutableRefObject<CanvasGeneration[]>;
  ratio: string;
  size: Size;
  change: (next: Doc) => void;
  undo: () => void;
  glideTo: (view: View) => void;
}) {
  const { notification } = AntApp.useApp();
  // The toast's button is pressed later: it needs the undo of that moment.
  const undoRef = useRef(undo);
  undoRef.current = undo;
  return useCallback(() => {
    const doc = hist.current.present;
    const cards = arrangeCards(
      doc.cards,
      doc.links,
      ratio,
      generations.current.flatMap(openSlots),
    );
    if (!cards) {
      notification.info({
        key: KEY,
        message: t("canvas.arrange.already"),
        actions: null,
      });
      return;
    }
    change({ ...doc, cards });
    glideTo(fitView(cards, size));
    const after = cards.filter((c, i) => c !== doc.cards[i]);
    const ids = new Set(after.map((c) => c.id));
    const before = doc.cards.filter((c) => ids.has(c.id));
    const undoArrange = () => {
      const h = hist.current;
      // Only while tidying is still the last step: never take back a later one.
      const last = h.past[h.past.length - 1];
      if (last && at(h.present.cards, after) && at(last.cards, before)) {
        notification.destroy(KEY);
        undoRef.current();
      } else
        notification.info({
          key: KEY,
          message: t("canvas.arrange.changedSince"),
          actions: null,
        });
    };
    notification.success({
      key: KEY,
      message: t("canvas.arrange.done"),
      duration: 8,
      actions: createElement(
        Button,
        { size: "small", onClick: undoArrange },
        t("canvas.arrange.undo"),
      ),
    });
  }, [hist, generations, ratio, size, change, glideTo, notification]);
}
