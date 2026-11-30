// 画布 (0.9.6): the 新手指引 tour as a layer over the canvas. Whether it shows is
// the Go core's call (`show` of the onboarding state), and so is the counting:
// one start when it shows on an empty canvas, one "done" when step 4 ends. The
// steps follow what the customer does (see tour.ts), never a "next" button, and
// nothing in it draws an image or makes a clip; the one thing it waits for that
// costs a request is the split, which the customer starts with the card's own
// button. It never takes the pointer away from the canvas: only the bubble is
// pressable, the highlight is a ring.
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "antd";
import { call } from "../api";
import { useI18n } from "../i18n";
import { modelTabPath } from "../modelConnections";
import { useOnboarding, type OnboardingState } from "../onboarding";
import type { Rect, Size } from "./geometry";
import {
  TOUR_BUBBLE,
  TOUR_STEPS,
  bubbleSpot,
  tourMemory,
  tourOnOpen,
  tourProgress,
  type TourCard,
  type TourMemory,
  type TourStep,
} from "./tour";

export type TourNow = { step: TourStep; scriptId: string; replay: boolean };

/**
 * The walk in progress (or null), and how it starts and ends. `cards` are the
 * canvas's cards now; `emptyAtOpen` says the canvas had none when it was opened.
 */
export function useCanvasTour(
  canvasId: string,
  cards: readonly TourCard[],
  emptyAtOpen: boolean,
) {
  const onboarding = useOnboarding();
  const [mem, setMem] = useState<TourMemory | null>(
    () => tourMemory.get(canvasId) ?? null,
  );
  const mounted = useRef(true);
  const cardsRef = useRef(cards);
  cardsRef.current = cards;
  const counting = useRef(onboarding);
  counting.current = onboarding;

  // A new walk starts when an empty canvas opens and the core says show; one
  // that was going on (the customer went to the settings and came back) goes on.
  useEffect(() => {
    mounted.current = true;
    const how = tourOnOpen({
      show: false,
      emptyAtOpen,
      remembered: !!tourMemory.get(canvasId),
    });
    if (how === "resume" || !emptyAtOpen) return;
    // Asked straight from the core: the cached state may be from the last visit.
    void call<OnboardingState>("OnboardingState")
      .then((st) => {
        if (tourMemory.get(canvasId)) return;
        if (
          tourOnOpen({ show: st.show, emptyAtOpen, remembered: false }) !==
          "start"
        )
          return;
        const m: TourMemory = {
          replay: false,
          baseIds: [],
          scriptId: "",
          reached4: false,
        };
        tourMemory.set(canvasId, m);
        void counting.current.start().catch(() => {});
        if (mounted.current) setMem(m);
      })
      .catch(() => {});
    return () => {
      mounted.current = false;
    };
  }, [canvasId, emptyAtOpen]);

  const base = mem
    ? tourProgress({
        cards,
        baseIds: mem.baseIds,
        scriptId: mem.scriptId,
        reached4: mem.reached4,
      })
    : null;
  // What was reached is kept (in the memory too, for a return to the page).
  useEffect(() => {
    if (!mem || !base) return;
    mem.scriptId = base.scriptId;
    if (base.step === 4) mem.reached4 = true;
    else if (!base.scriptId) mem.reached4 = false;
  });

  const end = useCallback(() => {
    tourMemory.clear(canvasId);
    setMem(null);
  }, [canvasId]);
  // A walk that began on an empty canvas and was left for pictures instead of a
  // 文字稿: it is over (the start was counted, as a skip is).
  const lost = !!mem && !mem.replay && base?.step === 1 && cards.length > 0;
  useEffect(() => {
    if (lost) end();
  }, [lost, end]);

  const tour: TourNow | null =
    mem && base && !lost ? { ...base, replay: mem.replay } : null;
  return {
    tour,
    /** The customer skips: the start was counted already, nothing else is. */
    skip: end,
    /** Step 4's "知道了": one full walk (only the first-use walk is recorded). */
    finish: useCallback(() => {
      const replay = mem?.replay ?? true;
      end();
      if (!replay) void counting.current.done().catch(() => {});
    }, [mem, end]),
    /** The "?" menu: walk it again, counting nothing and changing no switch. */
    replay: useCallback(() => {
      const m: TourMemory = {
        replay: true,
        baseIds: cardsRef.current.map((c) => c.id),
        scriptId: "",
        reached4: false,
      };
      tourMemory.set(canvasId, m);
      setMem(m);
    }, [canvasId]),
  };
}

const find = (selector: string) =>
  document.querySelector<HTMLElement>(selector);
const cardEl = (id: string) =>
  find(`[data-card="${CSS.escape(id)}"]`) as HTMLElement | null;

/** The element a step points at (null when it is not on the page, e.g. off screen). */
function targetOf(tour: TourNow): HTMLElement | null {
  if (tour.step === 1)
    return (
      find('[data-onboarding="entry-script"]') ??
      find('[data-onboarding="add-script"]')
    );
  const card = cardEl(tour.scriptId);
  if (!card) return null;
  if (tour.step === 3)
    return card.querySelector<HTMLElement>("[data-next-main]") ?? card;
  if (tour.step === 4)
    return card.querySelector<HTMLElement>(".doc-next") ?? card;
  return card;
}

/** Puts the keyboard on what the step points at (not while the customer is typing). */
function focusTarget(tour: TourNow, done: HTMLElement | null) {
  const active = document.activeElement as HTMLElement | null;
  const typing = active?.matches("textarea, input") ?? false;
  if (tour.step === 4) return done?.focus({ preventScroll: true });
  const el = targetOf(tour);
  if (!el) return false;
  if (tour.step === 2) {
    if (typing && el.contains(active)) return true;
    (el.querySelector<HTMLElement>("textarea") ?? el).focus({
      preventScroll: true,
    });
    return true;
  }
  if (tour.step === 3 && typing) return true;
  const control = el.matches("button, a, [tabindex]")
    ? el
    : (el.querySelector<HTMLElement>("button:not(:disabled), a") ?? el);
  control.focus({ preventScroll: true });
  return true;
}

type Measured = {
  ring: Rect | null;
  anchor: Rect | null;
  bubbleH: number;
  stage: Size;
};

const same = (a: Rect | null, b: Rect | null) =>
  a === b ||
  (!!a &&
    !!b &&
    Math.abs(a.x - b.x) < 0.5 &&
    Math.abs(a.y - b.y) < 0.5 &&
    Math.abs(a.w - b.w) < 0.5 &&
    Math.abs(a.h - b.h) < 0.5);

export function CanvasTourLayer({
  tour,
  llm,
  splitting,
  onSkip,
  onFinish,
  onSample,
  announce,
}: {
  tour: TourNow | null;
  /** A 语言模型 exists (the split can work). */
  llm: boolean;
  /** The split of the followed 文字稿 is running. */
  splitting: boolean;
  onSkip: () => void;
  onFinish: () => void;
  onSample: () => void;
  announce: (text: string) => void;
}) {
  const { t } = useI18n();
  const layer = useRef<HTMLDivElement>(null);
  const bubble = useRef<HTMLElement>(null);
  const done = useRef<HTMLButtonElement>(null);
  const [m, setM] = useState<Measured>({
    ring: null,
    anchor: null,
    bubbleH: TOUR_BUBBLE.h,
    stage: { w: 0, h: 0 },
  });
  const step = tour?.step;
  const scriptId = tour?.scriptId;
  const replay = tour?.replay;

  // Measure the target in stage pixels, every frame while the walk is on (the
  // view moves, cards are dragged, the window changes size).
  useEffect(() => {
    if (!tour) return;
    let raf = 0;
    const read = () => {
      const box = layer.current?.getBoundingClientRect();
      if (box) {
        const rel = (el: HTMLElement | null): Rect | null => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return {
            x: r.left - box.left,
            y: r.top - box.top,
            w: r.width,
            h: r.height,
          };
        };
        const target = targetOf(tour);
        const ring = rel(target);
        const card = tour.step === 1 ? target : cardEl(tour.scriptId);
        const anchor = tour.step === 1 ? ring : rel(card);
        const bubbleH = bubble.current?.offsetHeight ?? TOUR_BUBBLE.h;
        setM((old) =>
          same(old.ring, ring) &&
          same(old.anchor, anchor) &&
          old.bubbleH === bubbleH &&
          old.stage.w === box.width &&
          old.stage.h === box.height
            ? old
            : {
                ring,
                anchor,
                bubbleH,
                stage: { w: box.width, h: box.height },
              },
        );
      }
      raf = requestAnimationFrame(read);
    };
    raf = requestAnimationFrame(read);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, scriptId, tour !== null]);

  const text = !tour
    ? ""
    : tour.step === 1
      ? t("canvas.tour.step1")
      : tour.step === 2
        ? t("canvas.tour.step2")
        : tour.step === 3
          ? t(
              !llm
                ? "canvas.tour.step3Model"
                : splitting
                  ? "canvas.tour.step3Busy"
                  : "canvas.tour.step3",
            )
          : t("canvas.tour.step4");
  const stepOf = tour
    ? t("canvas.tour.stepOf", { step: tour.step, total: TOUR_STEPS })
    : "";

  // Each step is read out, and the keyboard is put on what it points at.
  useEffect(() => {
    if (!tour) return;
    announce(`${t("canvas.tour.label")}. ${stepOf} ${text}`);
    let tries = 0;
    const timer = window.setInterval(() => {
      tries++;
      if (focusTarget(tour, done.current) !== false || tries > 12)
        window.clearInterval(timer);
    }, 80);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, scriptId, replay, tour !== null]);
  // The text changes under the same step (no model, splitting): read it again.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (tour) announce(text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [llm, splitting]);

  if (!tour) return null;
  const spot =
    m.anchor && m.stage.w > 0
      ? bubbleSpot(
          m.anchor,
          m.stage,
          { w: TOUR_BUBBLE.w, h: m.bubbleH },
          tour.step === 1
            ? ["below", "above", "right", "left"]
            : ["below", "above", "right", "left"],
        )
      : {
          x: Math.max(8, (m.stage.w - TOUR_BUBBLE.w) / 2),
          y: Math.max(8, m.stage.h - m.bubbleH - 72),
        };
  const PAD = 6;
  return (
    <div ref={layer} className="canvas-tour-layer">
      {m.ring && (
        <div
          className="canvas-tour-ring"
          aria-hidden="true"
          style={{
            left: m.ring.x - PAD,
            top: m.ring.y - PAD,
            width: m.ring.w + 2 * PAD,
            height: m.ring.h + 2 * PAD,
          }}
        />
      )}
      <section
        ref={bubble}
        className="canvas-tour"
        role="group"
        aria-label={t("canvas.tour.label")}
        data-tour-step={tour.step}
        style={{ left: spot.x, top: spot.y, width: TOUR_BUBBLE.w }}
        onKeyDown={(e) => {
          // Typing keys are not the canvas's; Escape here is "skip".
          e.stopPropagation();
          if (e.key === "Escape" && tour.step < TOUR_STEPS) onSkip();
        }}
      >
        <div className="canvas-tour-head">
          <span>{stepOf}</span>
          {tour.step < TOUR_STEPS && (
            <Button type="link" size="small" onClick={onSkip} data-tour="skip">
              {t("canvas.tour.skip")}
            </Button>
          )}
        </div>
        <p className="canvas-tour-text">{text}</p>
        <div className="canvas-tour-actions">
          {tour.step === 2 && (
            <Button size="small" onClick={onSample} data-tour="sample">
              {t("canvas.tour.sample")}
            </Button>
          )}
          {tour.step === 3 && !llm && (
            <Link
              className="canvas-tour-link"
              to={modelTabPath("llm")}
              data-tour="model"
            >
              {t("canvas.next.model.llm")}
            </Link>
          )}
          {tour.step === TOUR_STEPS && (
            <Button
              ref={done}
              size="small"
              type="primary"
              onClick={onFinish}
              data-tour="done"
            >
              {t("canvas.tour.done")}
            </Button>
          )}
        </div>
      </section>
    </div>
  );
}
