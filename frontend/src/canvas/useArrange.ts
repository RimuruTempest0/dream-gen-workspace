// 整理画布 (0.9.16): what the toolbar button does with the positions arrange.ts
// answers: one undo step, a fit, and a toast that can take it back.
import {
  createElement,
  useCallback,
  useEffect,
  useRef,
  type MouseEvent,
  type MutableRefObject,
} from "react";
import { App as AntApp, Button } from "antd";
import type { CanvasCard, CanvasGeneration } from "../api";
import { t } from "../i18n";
import { arrangeCards, tidyStep } from "./arrange";
import { fitView, type Size, type View } from "./geometry";
import { openSlots } from "./generate";
import type { Doc, History } from "./history";

const KEY = "canvas-arrange";

/** The last tidy that its toast can still take back. */
type Tidy = { before: CanvasCard[]; after: CanvasCard[]; open: boolean };

export function useArrange({
  hist,
  present,
  generations,
  ratio,
  size,
  change,
  undo,
  glideTo,
}: {
  hist: MutableRefObject<History>;
  /** The canvas as drawn: a change to it is when the toast may be stale. */
  present: Doc;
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
  const last = useRef<Tidy | null>(null);
  // The toast belongs to this editor. Left behind, its button would undo on a
  // page that is gone and save that page's old canvas over the new one.
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      notification.destroy(KEY);
    };
  }, [notification]);
  // Undone by Ctrl+Z or the toolbar: there is nothing left to offer.
  useEffect(() => {
    const tidy = last.current;
    if (tidy && tidyStep(hist.current, tidy.before, tidy.after) === "undone") {
      last.current = null;
      notification.destroy(KEY);
    }
  }, [present, hist, notification]);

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
      glideTo(fitView(doc.cards, size));
      // A second press leaves the toast and its 撤销 as they are.
      const tidy = last.current;
      if (
        tidy?.open &&
        tidyStep(hist.current, tidy.before, tidy.after) === "undo"
      )
        return;
      last.current = null;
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
    const tidy: Tidy = { before, after, open: true };
    last.current = tidy;
    const undoArrange = (e: MouseEvent<HTMLElement>) => {
      if (gone.current) return;
      // The button goes with the toast: the keyboard must not be left nowhere.
      const toast = e.currentTarget.closest(".ant-notification-notice");
      if (toast?.contains(document.activeElement))
        document
          .querySelector<HTMLElement>(
            e.detail === 0 ? "[data-arrange]" : ".canvas-stage",
          )
          ?.focus();
      // Only while tidying is still the last step: never take back a later one.
      const step = tidyStep(hist.current, before, after);
      last.current = null;
      if (step === "changed")
        notification.info({
          key: KEY,
          message: t("canvas.arrange.changedSince"),
          actions: null,
        });
      else {
        notification.destroy(KEY);
        if (step === "undo") undoRef.current();
      }
    };
    notification.success({
      key: KEY,
      message: t("canvas.arrange.done"),
      duration: 8,
      onClose: () => {
        tidy.open = false;
      },
      actions: createElement(
        Button,
        { size: "small", onClick: undoArrange },
        t("canvas.arrange.undo"),
      ),
    });
  }, [hist, generations, ratio, size, change, glideTo, notification]);
}
