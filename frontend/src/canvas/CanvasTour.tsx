// 画布 (0.9.6): the 新手指引 tour as a layer over the canvas. Whether it shows is
// the Go core's call (`show` of the onboarding state), and so is the counting:
// one start when it shows on an empty canvas, one "done" when step 4 ends. The
// steps follow what the customer does (see tour.ts), never a "next" button, and
// nothing in it draws an image or makes a clip; the one thing it waits for that
// costs a request is the split, which the customer starts with the card's own
// button. It never takes the pointer away from the canvas: only the bubble is
// pressable, the highlight is a ring.
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Link } from "react-router-dom";
import { Button } from "antd";
import { useI18n, type MessageKey } from "../i18n";
import { modelTabPath } from "../modelConnections";
import { useOnboarding } from "../onboarding";
import { bubbleSpot } from "./bubble";
import type { Rect, Size } from "./geometry";
import {
  TOUR_BUBBLE,
  TOUR_QUIET_MS,
  TOUR_STEPS,
  tourMemory,
  tourOnOpen,
  tourProgress,
  tourRemember,
  type TourCard,
  type TourMemory,
  type TourStep,
} from "./tour";

export type TourNow = { step: TourStep; scriptId: string; replay: boolean };

/** The text field the customer is editing, if any (the page's own state). */
export type TourEditing = { id: string; field: string } | null;

const newWalk = (replay: boolean, baseIds: string[]): TourMemory => ({
  replay,
  baseIds,
  scriptId: "",
  reached3: false,
  reached4: false,
});

/**
 * The walk in progress (or null), and how it starts and ends. `cards` are the
 * canvas's cards now; `emptyAtOpen` says the canvas had none when it was opened;
 * `editing` is the field being edited, so that step 2 does not end under the
 * customer's hands.
 */
export function useCanvasTour(
  canvasId: string,
  cards: readonly TourCard[],
  emptyAtOpen: boolean,
  editing: TourEditing,
) {
  const onboarding = useOnboarding();
  const { state, fresh } = onboarding;
  const [walk, setWalk] = useState<TourMemory | null>(
    () => tourMemory.get(canvasId) ?? null,
  );
  const cardsRef = useRef(cards);
  cardsRef.current = cards;
  const onboardingRef = useRef(onboarding);
  onboardingRef.current = onboarding;
  // The canvas whose start was decided for this visit: it is decided once, so a
  // walk that ends does not begin again because the state moved.
  const decidedFor = useRef("");

  // A new walk starts when an empty canvas opens and the core says show (asked
  // after the page opened: the cached state may be from the last visit); one
  // that was going on (the customer went to the settings and came back) goes on.
  // The memory is what makes a second run of this effect (StrictMode) a no-op.
  useEffect(() => {
    if (decidedFor.current === canvasId) return;
    if (tourMemory.get(canvasId)) {
      decidedFor.current = canvasId;
      return;
    }
    if (!emptyAtOpen) {
      decidedFor.current = canvasId;
      return;
    }
    if (!fresh || !state) return;
    decidedFor.current = canvasId;
    if (
      tourOnOpen({ show: state.show, emptyAtOpen, remembered: false }) !==
      "start"
    )
      return;
    const started = newWalk(false, []);
    tourMemory.set(canvasId, started);
    setWalk(started);
    void onboardingRef.current.start().catch(() => {});
  }, [canvasId, emptyAtOpen, fresh, state]);

  // The customer is typing in a 文字稿's text until they stop for a moment, leave
  // the box or use the sample. The quiet is noted against the exact text it
  // followed, so a new letter is "typing" in the same render it arrives in.
  const editingTextOf = editing?.field === "text" ? editing.id : "";
  const editedText = cards.find((c) => c.id === editingTextOf)?.text ?? "";
  const editedKey = `${editingTextOf}\n${editedText}`;
  const [quietKey, setQuietKey] = useState("");
  useEffect(() => {
    if (!editingTextOf) return;
    const timer = window.setTimeout(
      () => setQuietKey(editedKey),
      TOUR_QUIET_MS,
    );
    return () => window.clearTimeout(timer);
  }, [editingTextOf, editedKey]);
  const typingId = quietKey === editedKey ? "" : editingTextOf;

  const progress = walk
    ? tourProgress({
        cards,
        baseIds: walk.baseIds,
        scriptId: walk.scriptId,
        typingId,
        reached3: walk.reached3,
        reached4: walk.reached4,
      })
    : null;
  const step = progress?.step;
  const followedId = progress?.scriptId;
  // What was reached is kept (in the memory too, for a return to the page).
  useEffect(() => {
    if (!walk || step === undefined || followedId === undefined) return;
    const next = tourRemember(walk, { step, scriptId: followedId });
    if (next === walk) return;
    tourMemory.set(canvasId, next);
    setWalk(next);
  }, [canvasId, walk, step, followedId]);

  const end = useCallback(() => {
    tourMemory.clear(canvasId);
    setWalk(null);
  }, [canvasId]);
  // A walk that began on an empty canvas and was left for pictures instead of a
  // 文字稿: it is over (the start was counted, as a skip is).
  const lost = !!walk && !walk.replay && step === 1 && cards.length > 0;
  useEffect(() => {
    if (lost) end();
  }, [lost, end]);

  const tour: TourNow | null =
    walk && progress && !lost ? { ...progress, replay: walk.replay } : null;
  return {
    tour,
    /** The customer skips: the start was counted already, nothing else is. */
    skip: end,
    /** Step 4's "知道了": one full walk (only the first-use walk is recorded). */
    finish: useCallback(() => {
      const replay = walk?.replay ?? true;
      end();
      if (!replay) void onboardingRef.current.done().catch(() => {});
    }, [walk, end]),
    /** The "?" menu: walk it again, counting nothing and changing no switch. */
    replay: useCallback(() => {
      const again = newWalk(
        true,
        cardsRef.current.map((c) => c.id),
      );
      tourMemory.set(canvasId, again);
      setWalk(again);
    }, [canvasId]),
  };
}

const find = (selector: string) =>
  document.querySelector<HTMLElement>(selector);
const cardEl = (id: string) =>
  find(`[data-card="${CSS.escape(id)}"]`) as HTMLElement | null;
/** The button or link to press inside `el` (or `el` itself, or the card). */
const controlIn = (el: HTMLElement) =>
  el.matches("button, a, [tabindex]")
    ? el
    : (el.querySelector<HTMLElement>("button:not(:disabled), a") ?? el);

/** What the layer needs to know to word and equip a step. */
type StepContext = {
  llm: boolean;
  splitting: boolean;
  t: ReturnType<typeof useI18n>["t"];
  onSample: () => void;
  onFinish: () => void;
  doneButton: RefObject<HTMLButtonElement | null>;
};

type StepSpec = {
  /** The element the step points at (null when it is not on the page, e.g. off screen). */
  target: (scriptId: string) => HTMLElement | null;
  /**
   * Puts the keyboard on what the step points at, never while the customer is
   * typing in it. False means "not yet, ask again" (the target is not drawn).
   */
  focus: (
    target: HTMLElement | null,
    typing: boolean,
    active: HTMLElement | null,
    ctx: StepContext,
  ) => boolean;
  /** Another element the ring takes in with the target (the ring is the box around both). */
  also?: (scriptId: string) => HTMLElement | null;
  /** The sentence of the bubble. */
  text: (ctx: Pick<StepContext, "llm" | "splitting">) => MessageKey;
  /** The buttons of the bubble. */
  actions: (ctx: StepContext) => ReactNode;
};

/** Everything a step is: where it points, where the keyboard goes, what it says and offers. */
const STEPS: Record<TourStep, StepSpec> = {
  1: {
    target: () =>
      find('[data-onboarding="entry-script"]') ??
      find('[data-onboarding="add-script"]'),
    focus: (target) => {
      if (!target) return false;
      controlIn(target).focus({ preventScroll: true });
      return true;
    },
    text: () => "canvas.tour.step1",
    actions: () => null,
  },
  2: {
    target: (id) => cardEl(id),
    focus: (target, typing, active) => {
      if (!target) return false;
      if (typing && target.contains(active)) return true;
      (target.querySelector<HTMLElement>("textarea") ?? target).focus({
        preventScroll: true,
      });
      return true;
    },
    text: () => "canvas.tour.step2",
    actions: ({ t, onSample }) => (
      <Button size="small" onClick={onSample} data-tour="sample">
        {t("canvas.tour.sample")}
      </Button>
    ),
  },
  3: {
    target: (id) => {
      const card = cardEl(id);
      return card?.querySelector<HTMLElement>("[data-next-main]") ?? card;
    },
    focus: (target, typing) => {
      if (!target) return false;
      if (!typing) controlIn(target).focus({ preventScroll: true });
      return true;
    },
    text: ({ llm, splitting }) =>
      !llm
        ? "canvas.tour.step3Model"
        : splitting
          ? "canvas.tour.step3Busy"
          : "canvas.tour.step3",
    actions: ({ t, llm }) =>
      llm ? null : (
        <Link
          className="canvas-tour-link"
          to={modelTabPath("llm")}
          data-tour="model"
        >
          {t("canvas.next.model.llm")}
        </Link>
      ),
  },
  4: {
    // Step ③ (让镜头像同一个故事), where the 下一步 line and the main button are:
    // the step the way is at after the split. When the way has gone on, the
    // step that is open; a card that shows neither is pointed at whole.
    target: (id) => {
      const card = cardEl(id);
      return (
        card?.querySelector<HTMLElement>(
          '[data-step="look"][data-open="true"]',
        ) ??
        card?.querySelector<HTMLElement>('[data-step][data-open="true"]') ??
        card
      );
    },
    // The footer of the card is in the ring too: 一键做成视频 waits there once there are
    // shots. It is only shown, never pressed: the walk starts nothing.
    also: (id) => cardEl(id)?.querySelector<HTMLElement>(".doc-foot") ?? null,
    // The 知道了 button is the one thing to press (focus is its own, not the card's).
    focus: (_target, _typing, _active, { doneButton }) => {
      doneButton.current?.focus({ preventScroll: true });
      return true;
    },
    text: () => "canvas.tour.step4",
    actions: ({ t, onFinish, doneButton }) => (
      <Button
        ref={doneButton}
        size="small"
        type="primary"
        onClick={onFinish}
        data-tour="done"
      >
        {t("canvas.tour.done")}
      </Button>
    ),
  },
};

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

/** Pixels the highlight ring stands off the target. */
const RING_PAD = 6;
/** Where the bubble may go, best side first. */
const BUBBLE_SIDES = ["below", "above", "right", "left"] as const;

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
  const doneButton = useRef<HTMLButtonElement>(null);
  const [measured, setMeasured] = useState<Measured>({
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
        const spec = STEPS[tour.step];
        const one = rel(spec.target(tour.scriptId));
        const two = rel(spec.also?.(tour.scriptId) ?? null);
        const ring =
          one && two
            ? {
                x: Math.min(one.x, two.x),
                y: Math.min(one.y, two.y),
                w:
                  Math.max(one.x + one.w, two.x + two.w) -
                  Math.min(one.x, two.x),
                h:
                  Math.max(one.y + one.h, two.y + two.h) -
                  Math.min(one.y, two.y),
              }
            : one;
        // The bubble stands by the entry on step 1 and by the card after that.
        const anchor = tour.step === 1 ? ring : rel(cardEl(tour.scriptId));
        const bubbleH = bubble.current?.offsetHeight ?? TOUR_BUBBLE.h;
        setMeasured((old) =>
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

  const ctx: StepContext = {
    llm,
    splitting,
    t,
    onSample,
    onFinish,
    doneButton,
  };
  const text = tour ? t(STEPS[tour.step].text(ctx)) : "";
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
      const active = document.activeElement as HTMLElement | null;
      const typing = active?.matches("textarea, input") ?? false;
      const spec = STEPS[tour.step];
      if (
        spec.focus(spec.target(tour.scriptId), typing, active, ctx) ||
        tries > 12
      )
        window.clearInterval(timer);
    }, 80);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, scriptId, replay, tour !== null]);
  // The text changes under the same step (no model, splitting): read it again.
  const announcedOnce = useRef(false);
  useEffect(() => {
    if (!announcedOnce.current) {
      announcedOnce.current = true;
      return;
    }
    if (tour) announce(text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [llm, splitting]);

  if (!tour) return null;
  // Without a measured target the bubble sits bottom centre.
  const spot = bubbleSpot(
    measured.anchor,
    measured.stage,
    { w: TOUR_BUBBLE.w, h: measured.bubbleH },
    BUBBLE_SIDES,
  );
  return (
    <div ref={layer} className="canvas-tour-layer">
      {/* Keyed by the step, the ring and the words fade in anew; the bubble
          stays, with the keyboard in it. */}
      {measured.ring && (
        <div
          key={tour.step}
          className="canvas-tour-ring"
          aria-hidden="true"
          style={{
            left: measured.ring.x - RING_PAD,
            top: measured.ring.y - RING_PAD,
            width: measured.ring.w + 2 * RING_PAD,
            height: measured.ring.h + 2 * RING_PAD,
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
        <p key={`text${tour.step}`} className="canvas-tour-text">
          {text}
        </p>
        <div key={`actions${tour.step}`} className="canvas-tour-actions">
          {STEPS[tour.step].actions(ctx)}
        </div>
      </section>
    </div>
  );
}
