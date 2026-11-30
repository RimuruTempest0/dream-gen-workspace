// 画布 (0.9.6): the one-time tips (小提示) as a small bubble on the canvas. The
// Go core decides whether a tip may appear (see onboarding.ts) and remembers
// that it did; this hook asks at the two moments and shows the bubble, and the
// layer draws it. The bubble goes at the next operation or after TIP_MS, and it
// is read out by screen readers (the layer is a polite live region that is
// always in the page, so the text added to it is announced).
//
// `suppressed` is an input for the 新手指引 tour: while it is true no tip
// appears (the moment is not used up, the tip stays pending) and one that is
// showing goes away.
import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { useOnboarding, type OnboardingTip } from "../onboarding";
import type { Rect, Size, View } from "./geometry";
import { TIP_MS, TIP_WIDTH, tipOnCards, tipOnPan, tipSpot } from "./tips";

/** A tip on the canvas; `card` is the card it points at (canvas units), if any. */
export type TipShown = { id: OnboardingTip; card: Rect | null };

/** The bubble is about this tall; only used to keep it inside the stage. */
const BUBBLE_HEIGHT = 64;

export function useCanvasTips(suppressed: boolean) {
  const onboarding = useOnboarding();
  const [tip, setTip] = useState<TipShown | null>(null);
  const pending = useRef<readonly OnboardingTip[]>([]);
  pending.current = onboarding.state?.pendingTips ?? [];
  const mark = useRef(onboarding.markTip);
  mark.current = onboarding.markTip;
  const muted = useRef(suppressed);
  muted.current = suppressed;
  // A tip asked for twice before the core's answer comes back shows once.
  const asked = useRef(new Set<OnboardingTip>());

  useEffect(() => {
    if (suppressed) setTip(null);
  }, [suppressed]);

  const offer = useCallback((id: OnboardingTip | null, card: Rect | null) => {
    if (!id || muted.current || asked.current.has(id)) return;
    asked.current.add(id);
    setTip({ id, card });
    mark.current(id).catch(() => {});
  }, []);

  return {
    tip,
    dismiss: useCallback(() => setTip(null), []),
    /** The number of cards changed; `first` is the card that now leads the canvas. */
    cardsChanged: useCallback(
      (before: number, after: number, first: Rect | null) =>
        offer(tipOnCards(before, after, pending.current), first),
      [offer],
    ),
    /** The empty background was dragged to pan the view. */
    panned: useCallback(
      (cards: number) => offer(tipOnPan(cards, pending.current), null),
      [offer],
    ),
  };
}

function Bubble({
  tip,
  view,
  size,
  onDone,
}: {
  tip: TipShown;
  view: View;
  size: Size;
  onDone: () => void;
}) {
  const { t } = useI18n();
  useEffect(() => {
    const timer = window.setTimeout(onDone, TIP_MS);
    // The next operation: a press, a key or the wheel, anywhere.
    const events = ["pointerdown", "keydown", "wheel"] as const;
    for (const name of events)
      document.addEventListener(name, onDone, { capture: true, passive: true });
    return () => {
      window.clearTimeout(timer);
      for (const name of events)
        document.removeEventListener(name, onDone, { capture: true });
    };
  }, [tip, onDone]);
  const screen = tip.card && {
    x: tip.card.x * view.k + view.x,
    y: tip.card.y * view.k + view.y,
    w: tip.card.w * view.k,
    h: tip.card.h * view.k,
  };
  const spot = tipSpot(screen, size, { w: TIP_WIDTH, h: BUBBLE_HEIGHT });
  return (
    <div
      className="canvas-tip"
      data-tip={tip.id}
      style={{ left: spot.x, top: spot.y }}
    >
      {t(
        tip.id === "first-card"
          ? "canvas.tip.firstCard"
          : "canvas.tip.boxSelect",
      )}
    </div>
  );
}

export function CanvasTipLayer({
  tip,
  view,
  size,
  onDone,
}: {
  tip: TipShown | null;
  view: View;
  size: Size;
  onDone: () => void;
}) {
  return (
    <div
      className="canvas-tip-layer"
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {tip && (
        <Bubble
          key={tip.id}
          tip={tip}
          view={view}
          size={size}
          onDone={onDone}
        />
      )}
    </div>
  );
}
