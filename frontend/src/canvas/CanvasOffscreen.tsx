// 画布: when the canvas has cards and none is in view, say so and offer the way
// back. The overlay lives inside the stage (the wheel still works over it). It
// appears only after the view has been still for a moment and no pointer is
// held, and goes as soon as a card is in view or the view moves. It is read out
// once until a card has been in view again.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { Button } from "antd";
import { useI18n } from "../i18n";
import type { Rect, Size, View } from "./geometry";
import { QUIET_MS, backView, cardsLost } from "./offscreen";

/** True while a pointer button is down anywhere: a press may become a drag. */
function usePointerHeld() {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const down = () => setHeld(true);
    const up = () => setHeld(false);
    // blur without capture: only the window losing focus (its release will not
    // be heard), not the element the press took the focus from.
    const events = [
      ["pointerdown", down, true],
      ["pointerup", up, true],
      ["pointercancel", up, true],
      ["blur", up, false],
    ] as const;
    for (const [name, on, capture] of events)
      window.addEventListener(name, on, capture);
    return () => {
      for (const [name, on, capture] of events)
        window.removeEventListener(name, on, capture);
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
    // data-nodrag: a press on the notice is not a press on the canvas.
    <div ref={box} className="canvas-offscreen-box" data-nodrag>
      <p>{t("canvas.offscreen.title")}</p>
      <Button
        type="primary"
        // It moves the view and takes the keyboard: the person's.
        data-assist-skip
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
  /** Take the view there (where the cards are). */
  onBack: (to: View) => void;
}) {
  const { t } = useI18n();
  const held = usePointerHeld();
  const lost = cardsLost(cards, pending, view, size);
  const blocked = moving || suppressed || !lost;
  const [quiet, setQuiet] = useState(false);
  // The full wait starts over when the pointer is let go.
  useEffect(() => {
    if (blocked) {
      setQuiet(false);
      return;
    }
    if (held) return;
    const timer = window.setTimeout(() => setQuiet(true), QUIET_MS);
    return () => window.clearTimeout(timer);
  }, [blocked, held, view, size]);
  const on = quiet && !blocked;
  // Searching with the arrow keys shows the notice after every pause; it is
  // read out only the first time until a card has been in view.
  const [told, setTold] = useState(false);
  useEffect(() => {
    if (on) return () => setTold(true);
  }, [on]);
  useEffect(() => {
    if (!lost) setTold(false);
  }, [lost]);
  return (
    <div className="canvas-offscreen">
      {/* Always in the page, so the text put into it is announced (a status
          is a polite live region of its own). */}
      <span className="sr-only" role="status">
        {on && !told ? t("canvas.offscreen.said") : ""}
      </span>
      {on && (
        <Box stage={stage} onBack={() => onBack(backView(cards, view, size))} />
      )}
    </div>
  );
}
