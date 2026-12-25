// The 助手指针 (0.9.18): a drawn pointer with its "AI" mark and a few words about
// what it is about to do, a ripple when it acts, a ring round what it works on,
// the breathing frame of the stage while collaboration is on, and the note that
// says the person took over. It is only a drawing: nothing here moves the system cursor,
// sends a pointer or mouse event, takes the focus or can be pressed
// (pointer-events: none on all of it, assist.css). No React.
//
// Coordinates given to it are the window's (clientX, clientY, a
// getBoundingClientRect). What lies outside its root makes it wait at the edge.
import { t } from "../i18n";
import { motion } from "../tokens";
import type { AssistPhase } from "./contract";
import {
  clampPoint,
  glideMs,
  intentSide,
  intentSlide,
  keptIn,
  restPoint,
  INTENT_MAX,
  WORDS_MARGIN,
  type Point,
} from "./panelLogic";

/** What the pointer does at its spot: the ripple's kind. */
export type AssistAct = "point" | "press" | "type" | "drag" | "look";

export type RingRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type AssistPointer = {
  /** Glides there (jumps with reduced motion); resolves on arrival, or when
   * another move takes over. `intent` replaces the words; "" removes them;
   * left out, they stay. */
  moveTo(clientX: number, clientY: number, intent?: string): Promise<void>;
  act(kind: AssistAct): void;
  /** A ring round a rect of the window; null takes it away. With `ms` it goes
   * by itself after that long. */
  ring(rect: RingRect | null, label?: string, ms?: number): void;
  setPhase(phase: AssistPhase): void;
  /** Lights the stage's frame while collaboration is on. Its brightness and
   * breath follow the phase. */
  setLive(live: boolean): void;
  /** Back to its resting place and out of sight. */
  park(): void;
  /** The person took over: says so for a moment. */
  takeover(): void;
  /** A short line at the top of the stage, seen and read out, for a moment. */
  note(text: string): void;
  dispose(): void;
};

/** After a turn ends the pointer stays this long, so its last act is seen. */
const LINGER_MS = 900;
const TOAST_MS = 1800;
const RING_PAD = 6;
/** The breath is this much quicker while it thinks or acts, and dips to this
 * share of the frame's brightness. */
const BREATH_WORKING = 1.6;
const BREATH_LOW = 0.6;

// The arrow: its tip is at 2,2 of the box.
const ARROW =
  '<svg width="22" height="24" viewBox="0 0 22 24" focusable="false">' +
  '<path d="M2 2 L2 19.5 L6.8 15.4 L9.9 22 L13.6 20.3 L10.6 13.9 L17 13.4 Z"/>' +
  "</svg>";

const ms = (value: string) => Number.parseFloat(value) || 0;

function element(tag: string, className: string, parent: Element) {
  const el = document.createElement(tag);
  el.className = className;
  parent.appendChild(el);
  return el;
}

export function createPointer(root: HTMLElement): AssistPointer {
  const layer = element("div", "assist-layer", root);
  layer.setAttribute("data-assist-ui", "");
  // Two elements, so that the fade between states and the breath never fight
  // over one opacity.
  const frame = element("div", "assist-frame", layer);
  const glow = element("i", "", frame);
  const ringEl = element("div", "assist-ring", layer);
  const ringLabel = element("span", "assist-ring-label", ringEl);
  const pointer = element("div", "assist-pointer", layer);
  const ripple = element("i", "assist-ripple", pointer);
  const body = element("div", "assist-pointer-body", pointer);
  body.innerHTML = ARROW;
  const badge = element("span", "assist-pointer-badge", body);
  badge.textContent = "AI";
  const intent = element("em", "assist-intent", pointer);
  for (const el of [frame, ringEl, pointer])
    el.setAttribute("aria-hidden", "true");
  // The one part a screen reader hears.
  const toast = element("div", "assist-toast", layer);
  toast.setAttribute("role", "status");
  toast.setAttribute("aria-live", "polite");

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  let at: Point | null = null;
  let glide: Animation | null = null;
  let arrived: (() => void) | null = null;
  let disposed = false;
  let linger = 0;
  let ringTimer = 0;
  let toastTimer = 0;
  let glideTimer = 0;
  let live = false;
  let working = false;
  let breath: Animation | null = null;
  let breathTimer = 0;
  let ringOut: Animation | null = null;
  let ringOutTimer = 0;
  pointer.hidden = true;
  ringEl.hidden = true;

  const size = () => ({ w: root.clientWidth, h: root.clientHeight });
  const translate = (p: Point) => `translate3d(${p.x}px, ${p.y}px, 0)`;

  /** A label is at most this wide, and never wider than the stage. */
  const widest = () =>
    `${Math.min(INTENT_MAX.w, size().w - 2 * WORDS_MARGIN)}px`;

  function place(p: Point) {
    at = p;
    pointer.style.transform = translate(p);
    intent.style.maxWidth = widest();
    const box = { w: intent.offsetWidth, h: intent.offsetHeight };
    const side = intentSide(p, size(), box);
    const slide = intentSlide(p, size(), box);
    intent.style.left = slide === null ? "" : `${slide}px`;
    pointer.classList.toggle("is-slid", slide !== null);
    pointer.classList.toggle("is-left", side.left);
    pointer.classList.toggle("is-up", side.up);
  }

  /** Where it is drawn now, part of the way through a glide included. */
  function drawnAt(): Point {
    const r = root.getBoundingClientRect();
    const p = pointer.getBoundingClientRect();
    return { x: p.left - r.left, y: p.top - r.top };
  }

  function settle() {
    window.clearTimeout(glideTimer);
    glide?.cancel();
    glide = null;
    const done = arrived;
    arrived = null;
    done?.();
  }

  /** A glide under way stops where it is drawn: the person has taken over, or
   * the turn is paused or stopped. */
  function halt() {
    if (!glide) return;
    place(drawnAt());
    settle();
  }

  /** How long the pointer and the ring take to fade in. (Web Animations do not
   * see the stylesheet's rule for reduced motion.) */
  const fadeIn = () => ms(reduced.matches ? motion.instant : motion.base);

  function stopBreath() {
    breath?.cancel();
    breath = null;
  }

  /** Paused: the line comes to its full strength and stays, so that the dim
   * frame is as plain whenever in the cycle the pause came. */
  function holdBreath(held: Animation) {
    if (held.playState !== "running") return;
    const from = getComputedStyle(glow).opacity;
    held.pause();
    held.currentTime = 0;
    glow.animate([{ opacity: from }, { opacity: 1 }], {
      duration: ms(motion.layout),
      easing: motion.ease,
    });
  }

  /** The frame breathes while collaboration is on: quicker while it works (by
   * the playback rate, which keeps the place in the cycle), still while paused,
   * not at all with reduced motion. */
  function breathe() {
    window.clearTimeout(breathTimer);
    if (reduced.matches) return stopBreath();
    if (!live) {
      // Held until the frame has faded out, so that it does not brighten.
      breath?.pause();
      breathTimer = window.setTimeout(stopBreath, ms(motion.base));
      return;
    }
    breath ??= glow.animate(
      [
        { opacity: 1, easing: "ease-in-out" },
        { opacity: BREATH_LOW, easing: "ease-in-out" },
        { opacity: 1 },
      ],
      { duration: ms(motion.breath), iterations: Infinity },
    );
    if (layer.dataset.phase === "paused") return holdBreath(breath);
    breath.updatePlaybackRate(working ? BREATH_WORKING : 1);
    breath.play();
  }
  reduced.addEventListener("change", breathe);

  function appear() {
    if (!pointer.hidden) {
      pointer.classList.remove("is-gone");
      return;
    }
    pointer.hidden = false;
    pointer.classList.remove("is-gone");
    place(at ?? restPoint(size()));
    pointer.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: fadeIn(),
      easing: motion.ease,
    });
  }

  function travel(to: Point): Promise<void> {
    const from = pointer.hidden ? null : drawnAt();
    appear();
    const start = from ?? at ?? restPoint(size());
    settle();
    const duration = glideMs(Math.hypot(to.x - start.x, to.y - start.y));
    place(to);
    if (!duration) return Promise.resolve();
    if (reduced.matches) {
      // No glide: it is there, and fades in.
      pointer.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: ms(motion.instant),
      });
      return Promise.resolve();
    }
    glide = pointer.animate(
      [{ transform: translate(start) }, { transform: translate(to) }],
      { duration, easing: motion.glide },
    );
    return new Promise<void>((resolve) => {
      arrived = resolve;
      // A window that draws no frames (minimised) still arrives.
      glideTimer = window.setTimeout(settle, duration + 80);
    });
  }

  /** A ring on its way out stays where it is. */
  function keepRing() {
    window.clearTimeout(ringOutTimer);
    ringOut?.cancel();
    ringOut = null;
  }

  function hideRing() {
    keepRing();
    ringEl.hidden = true;
    ringLabel.textContent = "";
  }

  function wipeRing() {
    window.clearTimeout(ringTimer);
    if (ringEl.hidden || ringOut) return;
    ringOut = ringEl.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: ms(motion.instant),
      easing: motion.ease,
      fill: "forwards",
    });
    // (A timer: a window that draws no frames finishes no animation.)
    ringOutTimer = window.setTimeout(hideRing, ms(motion.instant));
  }

  function words(text: string) {
    intent.textContent = text;
    intent.hidden = !text;
  }
  words("");

  function park() {
    if (disposed) return;
    window.clearTimeout(linger);
    words("");
    wipeRing();
    if (pointer.hidden) return;
    void travel(restPoint(size())).then(() => {
      // Something else may have called it back on the way.
      if (!disposed && at && pointer.classList.contains("is-leaving")) {
        pointer.classList.remove("is-leaving");
        pointer.classList.add("is-gone");
        pointer.hidden = true;
      }
    });
    pointer.classList.add("is-leaving");
  }

  function awake() {
    window.clearTimeout(linger);
    pointer.classList.remove("is-leaving", "is-paused");
  }

  function say(text: string) {
    if (disposed) return;
    window.clearTimeout(toastTimer);
    toast.textContent = text;
    toast.classList.add("is-on");
    toastTimer = window.setTimeout(() => {
      toast.classList.remove("is-on");
      // Emptied when it has faded: the pill does not shrink while it goes.
      toastTimer = window.setTimeout(
        () => (toast.textContent = ""),
        ms(motion.base),
      );
    }, TOAST_MS);
  }

  // A smaller stage (the window, the panel): it stays on it.
  const watch = new ResizeObserver(() => {
    if (at && !pointer.hidden) place(clampPoint(at, size()));
  });
  watch.observe(root);

  return {
    moveTo(clientX, clientY, intentText) {
      if (disposed) return Promise.resolve();
      awake();
      if (intentText !== undefined) words(intentText);
      const r = root.getBoundingClientRect();
      return travel(
        clampPoint({ x: clientX - r.left, y: clientY - r.top }, size()),
      );
    },
    act(kind) {
      if (disposed) return;
      awake();
      appear();
      pointer.dataset.act = kind;
      const duration = ms(motion.layout);
      if (reduced.matches) {
        ripple.animate([{ opacity: 0.9 }, { opacity: 0 }], {
          duration: ms(motion.instant),
        });
        return;
      }
      const wave = (from: number, to: number, delay = 0) =>
        ripple.animate(
          [
            { opacity: 0.9, transform: `scale(${from})` },
            { opacity: 0, transform: `scale(${to})` },
          ],
          { duration, delay, easing: motion.ease },
        );
      if (kind === "press" || kind === "drag") {
        body.animate(
          [
            { transform: "scale(1)" },
            { transform: "scale(0.86)" },
            { transform: "scale(1)" },
          ],
          { duration: ms(motion.base), easing: motion.ease },
        );
        wave(0.35, 1.9);
      } else if (kind === "look") {
        wave(0.45, 1.7);
        wave(0.45, 2.3, ms(motion.instant));
      } else wave(0.55, 1.65);
    },
    ring(rect, label = "", forMs) {
      if (disposed) return;
      window.clearTimeout(ringTimer);
      if (!rect) {
        wipeRing();
        return;
      }
      const r = root.getBoundingClientRect();
      const x = rect.left - r.left - RING_PAD;
      const y = rect.top - r.top - RING_PAD;
      ringEl.style.transform = translate({ x, y });
      ringEl.style.width = `${rect.width + 2 * RING_PAD}px`;
      ringEl.style.height = `${rect.height + 2 * RING_PAD}px`;
      ringLabel.textContent = label;
      ringLabel.hidden = !label;
      const fresh = ringEl.hidden || !!ringOut;
      keepRing();
      ringEl.hidden = false;
      if (label) {
        ringLabel.style.maxWidth = widest();
        // Kept on the stage sideways; near the top it goes under the ring.
        const width = ringLabel.offsetWidth;
        ringLabel.style.left = `${keptIn(x, width, size().w) - x - 2}px`;
        ringEl.classList.toggle("is-below", y < ringLabel.offsetHeight + 12);
      }
      if (fresh)
        ringEl.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: fadeIn(),
          easing: motion.ease,
        });
      if (forMs) ringTimer = window.setTimeout(wipeRing, forMs);
    },
    setPhase(phase) {
      if (disposed) return;
      window.clearTimeout(linger);
      layer.dataset.phase = phase;
      working = phase === "thinking" || phase === "acting";
      frame.classList.toggle("is-on", working);
      pointer.classList.toggle("is-paused", phase === "paused");
      breathe();
      // Paused or stopped. (Not while it waits: it may be on its way to the
      // confirmation the person is to answer.)
      if (phase === "paused" || phase === "ready") halt();
      // The person began to speak, which stops the turn: a glide under way, and
      // the words about what will not happen, stop too. (A pointer already on
      // its way out goes on out.)
      if (
        phase === "listening" &&
        glide &&
        !pointer.classList.contains("is-leaving")
      ) {
        words("");
        halt();
      }
      if (working) {
        awake();
        appear();
      } else if (phase === "paused") {
        words("");
        wipeRing();
      } else if (phase === "ready") {
        linger = window.setTimeout(park, LINGER_MS);
      }
    },
    setLive(next) {
      if (disposed || next === live) return;
      live = next;
      frame.classList.toggle("is-live", live);
      breathe();
    },
    park,
    takeover() {
      halt();
      say(t("assist.pointer.takeover"));
    },
    note: say,
    dispose() {
      if (disposed) return;
      disposed = true;
      watch.disconnect();
      window.clearTimeout(linger);
      window.clearTimeout(ringTimer);
      window.clearTimeout(toastTimer);
      window.clearTimeout(breathTimer);
      reduced.removeEventListener("change", breathe);
      stopBreath();
      keepRing();
      settle();
      layer.remove();
    },
  };
}
