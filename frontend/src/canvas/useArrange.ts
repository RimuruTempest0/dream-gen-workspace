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
import type { ArgsProps } from "antd/es/notification";
import type { CanvasCard, CanvasGeneration } from "../api";
import { t } from "../i18n";
import { arrangeCards, tidyStep } from "./arrange";
import { fitView, type Size, type View } from "./geometry";
import { openSlots } from "./generate";
import { VIEW_MS } from "./useZoomGlide";
import type { Doc, History } from "./history";

const KEY = "canvas-arrange";
/** The toast's class (useCanvasKeyboard.ts lets Ctrl+Z through from inside it). */
export const TOAST_CLASS = "canvas-arrange-toast";
/** How long the toast with 撤销 stays when nobody is on it. */
const DONE_MS = 8000;
const STEP_MS = 200;

const toastEl = () => document.querySelector<HTMLElement>(`.${TOAST_CLASS}`);

/**
 * The focus is in the toast, which is going. After a key it goes to 整理画布;
 * after a pointer press to the stage, or a held Space (to pan) would press the
 * button again.
 */
function keepFocus(byPointer: boolean) {
  if (toastEl()?.contains(document.activeElement))
    document
      .querySelector<HTMLElement>(
        byPointer ? ".canvas-stage" : "[data-arrange]",
      )
      ?.focus();
}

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
  glideTo: (view: View, ms?: number) => void;
}) {
  const { notification } = AntApp.useApp();
  // The toast's button is pressed later: it needs the undo of that moment.
  const undoRef = useRef(undo);
  undoRef.current = undo;
  const last = useRef<Tidy | null>(null);
  // The toast belongs to this editor. Left behind, its button would undo on a
  // page that is gone and save that page's old canvas over the new one.
  const gone = useRef(false);
  const timer = useRef(0);
  // What the user did last: a press of the pointer, or of a key.
  const byPointer = useRef(false);
  useEffect(() => {
    gone.current = false;
    const pointer = () => {
      byPointer.current = true;
    };
    const key = () => {
      byPointer.current = false;
    };
    document.addEventListener("pointerdown", pointer, true);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", pointer, true);
      document.removeEventListener("keydown", key, true);
      gone.current = true;
      window.clearInterval(timer.current);
      notification.destroy(KEY);
    };
  }, [notification]);
  // Undone by Ctrl+Z or the toolbar: there is nothing left to offer.
  useEffect(() => {
    const tidy = last.current;
    if (tidy && tidyStep(hist.current, tidy.before, tidy.after) === "undone") {
      last.current = null;
      window.clearInterval(timer.current);
      keepFocus(byPointer.current);
      notification.destroy(KEY);
    }
  }, [present, hist, notification]);
  /** One toast at a time; however it is closed, the keyboard is not lost. */
  const show = useCallback(
    (kind: "info" | "success", props: Omit<ArgsProps, "key">) => {
      window.clearInterval(timer.current);
      notification[kind]({
        ...props,
        key: KEY,
        className: TOAST_CLASS,
        onClose: () => {
          if (gone.current) return;
          keepFocus(byPointer.current);
          props.onClose?.();
        },
      });
    },
    [notification],
  );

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
      const tidy = last.current;
      if (
        tidy?.open &&
        tidyStep(hist.current, tidy.before, tidy.after) === "undo"
      )
        return;
      last.current = null;
      show("info", {
        message: t("canvas.arrange.already"),
        actions: null,
      });
      return;
    }
    change({ ...doc, cards });
    glideTo(fitView(cards, size), VIEW_MS);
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
        show("info", {
          message: t("canvas.arrange.changedSince"),
          actions: null,
        });
      else {
        window.clearInterval(timer.current);
        notification.destroy(KEY);
        if (step === "undo") undoRef.current();
      }
    };
    const closed = () => {
      tidy.open = false;
      window.clearInterval(timer.current);
    };
    show("success", {
      message: t("canvas.arrange.done"),
      // Timed here: it must not go while the keyboard or the pointer is on it.
      duration: 0,
      onClose: closed,
      actions: createElement(
        Button,
        { size: "small", onClick: undoArrange },
        t("canvas.arrange.undo"),
      ),
    });
    let left = DONE_MS;
    timer.current = window.setInterval(() => {
      const el = toastEl();
      if (el?.contains(document.activeElement) || el?.matches(":hover")) return;
      left -= STEP_MS;
      if (left > 0) return;
      closed();
      notification.destroy(KEY);
    }, STEP_MS);
  }, [hist, generations, ratio, size, change, glideTo, show, notification]);
}
