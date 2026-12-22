// 画布: when the canvas has cards and none is in view, say so and offer the way
// back. The overlay lives inside the stage (the wheel still works over it). It
// appears only after the view has been still for a moment and no pointer is
// held, and goes as soon as a card is in view or the view moves.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { Button } from "antd";
import { useI18n } from "../i18n";
import type { Rect, Size, View } from "./geometry";
import { QUIET_MS, cardsLost } from "./offscreen";

/** True while a pointer button is down anywhere: a press may become a drag. */
function usePointerHeld() {
  const held = useRef(false);
  useEffect(() => {
    const down = () => {
      held.current = true;
    };
    const up = () => {
      held.current = false;
    };
    const events = [
      ["pointerdown", down],
      ["pointerup", up],
      ["pointercancel", up],
      ["blur", up],
    ] as const;
    for (const [name, on] of events) window.addEventListener(name, on, true);
    return () => {
      for (const [name, on] of events)
        window.removeEventListener(name, on, true);
    };
  }, []);
  return held;
}

function Box({
  stage,
  onBack,
}: {
  stage: RefObject<HTMLElement | null>;
  onBack: () => void;
}) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  // The keyboard does not fall off the page when the overlay goes while it is on
  // the button: it moves to the canvas.
  useLayoutEffect(() => {
    const el = box.current;
    const canvas = stage.current;
    return () => {
      if (el?.contains(document.activeElement))
        canvas?.focus({ preventScroll: true });
    };
  }, [stage]);
  return (
    <div ref={box} className="canvas-offscreen-box">
      <p>{t("canvas.offscreen.title")}</p>
      <Button
        type="primary"
        onClick={() => {
          stage.current?.focus({ preventScroll: true });
          onBack();
        }}
      >
        {t("canvas.offscreen.back")}
      </Button>
    </div>
  );
}

export function CanvasOffscreen({
  cards,
  pending,
  view,
  size,
  moving,
  suppressed,
  stage,
  onBack,
}: {
  cards: ReadonlyArray<Rect>;
  /** Places kept for pictures being made: seeing one is not being lost. */
  pending: ReadonlyArray<Rect>;
  view: View;
  size: Size;
  /** A pan, a zoom or the fit animation is under way. */
  moving: boolean;
  /** Something else has the floor (the 新手指引, the save conflict). */
  suppressed: boolean;
  stage: RefObject<HTMLElement | null>;
  /** Bring the cards back (fit all). */
  onBack: () => void;
}) {
  const { t } = useI18n();
  const held = usePointerHeld();
  const blocked =
    moving || suppressed || !cardsLost(cards, pending, view, size);
  const [quiet, setQuiet] = useState(false);
  useEffect(() => {
    if (blocked) {
      setQuiet(false);
      return;
    }
    let timer = 0;
    const due = () => {
      if (held.current) timer = window.setTimeout(due, QUIET_MS);
      else setQuiet(true);
    };
    timer = window.setTimeout(due, QUIET_MS);
    return () => window.clearTimeout(timer);
  }, [blocked, view, size, held]);
  const on = quiet && !blocked;
  return (
    <div className="canvas-offscreen">
      {/* Always in the page, so the text put into it is announced (a status
          is a polite live region of its own). */}
      <span className="sr-only" role="status">
        {on ? t("canvas.offscreen.said") : ""}
      </span>
      {on && <Box stage={stage} onBack={onBack} />}
    </div>
  );
}
