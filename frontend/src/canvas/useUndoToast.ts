// The canvas's toast with 撤销: what 整理画布 (useArrange) and a delete of
// several cards say when they have happened. One toast at a time, the newest in
// the place of the older. The editor holds it once, for both.
import {
  createElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type MouseEvent,
  type MutableRefObject,
} from "react";
import { App as AntApp, Button } from "antd";
import type { ArgsProps } from "antd/es/notification";
import { t } from "../i18n";
import type { Doc, History, StepState } from "./history";

const KEY = "canvas-arrange";
/** The toast's class (useCanvasKeyboard.ts lets Ctrl+Z through from inside it). */
export const TOAST_CLASS = "canvas-arrange-toast";
/** How long the toast with 撤销 stays when nobody is on it. */
const DONE_MS = 8000;
const STEP_MS = 200;
const STAGE = ".canvas-stage";

export type UndoOffer = {
  message: string;
  description?: string;
  /** Where the step stands in the history as it is now. */
  step: (history: History) => StepState;
  /**
   * Where the keyboard goes when the toast it was on is gone (after a pointer
   * press it goes to the stage, whatever this says).
   */
  back: string;
};

const toastEl = () => document.querySelector<HTMLElement>(`.${TOAST_CLASS}`);

export function useUndoToast({
  hist,
  present,
  undo,
}: {
  hist: MutableRefObject<History>;
  /** The canvas as drawn: a change to it is when the toast may be stale. */
  present: Doc;
  undo: () => void;
}) {
  const { notification } = AntApp.useApp();
  // The toast's button is pressed later: it needs the undo of that moment.
  const undoRef = useRef(undo);
  undoRef.current = undo;
  // The step the toast last offered to take back, and whether that toast is up.
  const last = useRef<{ step: UndoOffer["step"]; open: boolean } | null>(null);
  // Where the keyboard goes from the toast that is up.
  const back = useRef(STAGE);
  // The toast belongs to this editor. Left behind, its button would undo on a
  // page that is gone and save that page's old canvas over the new one.
  const gone = useRef(false);
  const timer = useRef(0);
  // What the user did last: a press of the pointer, or of a key.
  const byPointer = useRef(false);

  /**
   * The focus is in the toast, which is going. After a key it goes where the
   * toast says; after a pointer press to the stage, or a held Space (to pan)
   * would press the button again.
   */
  const keepFocus = useCallback(() => {
    if (toastEl()?.contains(document.activeElement))
      document
        .querySelector<HTMLElement>(byPointer.current ? STAGE : back.current)
        ?.focus();
  }, []);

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
    if (last.current?.step(hist.current) !== "undone") return;
    last.current = null;
    window.clearInterval(timer.current);
    keepFocus();
    notification.destroy(KEY);
  }, [present, hist, notification, keepFocus]);

  /** One toast at a time; however it is closed, the keyboard is not lost. */
  const show = useCallback(
    (
      kind: "info" | "success",
      backTo: string,
      props: Omit<ArgsProps, "key">,
    ) => {
      window.clearInterval(timer.current);
      back.current = backTo;
      notification[kind]({
        ...props,
        key: KEY,
        className: TOAST_CLASS,
        onClose: () => {
          if (gone.current) return;
          keepFocus();
          props.onClose?.();
        },
      });
    },
    [notification, keepFocus],
  );

  /** Words only, in the toast's place: it offers nothing any more. */
  const say = useCallback(
    (message: string, backTo: string) => {
      last.current = null;
      show("info", backTo, { message, actions: null });
    },
    [show],
  );

  const offer = useCallback(
    ({ message, description, step, back: backTo }: UndoOffer) => {
      const mine = { step, open: true };
      const takeBack = (e: MouseEvent<HTMLElement>) => {
        if (gone.current) return;
        // The button goes with the toast: the keyboard must not be left nowhere.
        const toast = e.currentTarget.closest(".ant-notification-notice");
        if (toast?.contains(document.activeElement))
          document
            .querySelector<HTMLElement>(e.detail === 0 ? backTo : STAGE)
            ?.focus();
        // Only while it is still the last step: never take back a later one.
        const state = step(hist.current);
        if (state === "changed") {
          say(t("canvas.arrange.changedSince"), backTo);
          return;
        }
        last.current = null;
        window.clearInterval(timer.current);
        notification.destroy(KEY);
        if (state === "undo") undoRef.current();
      };
      const closed = () => {
        mine.open = false;
        window.clearInterval(timer.current);
      };
      last.current = mine;
      show("success", backTo, {
        message,
        description,
        // Timed here: it must not go while the keyboard or the pointer is on it.
        duration: 0,
        onClose: closed,
        actions: createElement(
          Button,
          { size: "small", onClick: takeBack },
          t("canvas.arrange.undo"),
        ),
      });
      let left = DONE_MS;
      timer.current = window.setInterval(() => {
        const el = toastEl();
        if (el?.contains(document.activeElement) || el?.matches(":hover"))
          return;
        left -= STEP_MS;
        if (left > 0) return;
        closed();
        notification.destroy(KEY);
      }, STEP_MS);
    },
    [hist, notification, say, show],
  );

  /** The toast that offers to take back `step` is up, and still can. */
  const stands = useCallback(
    (step: UndoOffer["step"]) =>
      !!last.current?.open &&
      last.current.step === step &&
      step(hist.current) === "undo",
    [hist],
  );

  return useMemo(() => ({ offer, say, stands }), [offer, say, stands]);
}

export type UndoToast = ReturnType<typeof useUndoToast>;
