// The 协作鼠标 (0.9.18): a drawn pointer with its "AI" mark and a few words about
// what it is about to do, a ripple when it acts, a ring round what it works on,
// the breathing frame of the stage while collaboration is on, and the note that
// says the person took over. It is only a drawing: nothing here moves the system cursor,
// sends a pointer or mouse event, takes the focus or can be pressed
// (pointer-events: none on all of it, assist.css). No React.
//
// Where it is (0.9.21): at home (the small drawing beside 「AI 协作」, or the
// header switch's mark while the panel is hidden) until it has something to do
// on the canvas. It stays where it last was when the turn is over: its words
// go, then it dims, and left long enough it glides home. While it rests, the
// canvas's view carries it (follow), so that it stays on what it pointed at.
//
// Coordinates given to it are the window's (clientX, clientY, a
// getBoundingClientRect). What lies outside its root makes it wait at the edge.
import { t } from "../i18n";
import { motion } from "../tokens";
import type { View } from "../canvas/geometry";
import type { AssistPhase } from "./contract";
import {
  carried,
  clampPoint,
  glideMs,
  intentSide,
  intentSlide,
  keptIn,
  onStage,
  restPoint,
  INTENT_MAX,
  POINTER_TIMES,
  WORDS_MARGIN,
  type Point,
  type PointerTimes,
} from "./panelLogic";

/** What the pointer does at its spot: the ripple's kind. */
export type AssistAct = "point" | "press" | "type" | "drag" | "look";

export type RingRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

/** The place in the window where its tip rests at home. `drawn`: on the home
 * drawing, which it lands on; else on the header switch's mark, where it fades. */
export type PointerHome = { x: number; y: number; drawn: boolean };

export type AssistPointer = {
  /** Glides there (jumps with reduced motion); resolves on arrival, or when
   * another move takes over. `intent` replaces the words; "" removes them;
   * left out, they stay. Words given are said anew, the same ones again
   * included: a further move of one act leaves them out. */
  moveTo(clientX: number, clientY: number, intent?: string): Promise<void>;
  act(kind: AssistAct): void;
  /** A ring round a rect of the window; null takes it away. With `ms` it goes
   * by itself after that long. */
  ring(rect: RingRect | null, label?: string, ms?: number): void;
  setPhase(phase: AssistPhase): void;
  /** Lights the stage's frame while collaboration is on. Its brightness and
   * breath follow the phase. */
  setLive(live: boolean): void;
  /** Collaboration is over: it fades out where it is, and counts as at home. */
  park(): void;
  /** The canvas's view as the page shows it: a resting pointer goes with it. */
  follow(view: View): void;
  /** Whether it is out of its home: on the canvas, or on a flight. */
  away(): boolean;
  /** Told when away() changes. */
  subscribe(listener: () => void): () => void;
  /** The person took over: says so for a moment. */
  takeover(): void;
  /** A short line at the top of the stage, seen and read out, for a moment. */
  note(text: string): void;
  dispose(): void;
};

const TOAST_MS = 1800;
/** How long the words of an act with no ring stay once it thinks. */
const SPENT_MS = 1600;
const RING_PAD = 6;
/** The breath is this much quicker while it thinks or acts, and dips to this
 * share of the frame's brightness. */
const BREATH_WORKING = 1.6;
const BREATH_LOW = 0.6;

/** The arrow, drawn in a box of 22 by 24 with its tip at 2,2 (the home drawing
 * in the panel's head is the same one, smaller). */
export const ARROW_PATH =
  "M2 2 L2 19.5 L6.8 15.4 L9.9 22 L13.6 20.3 L10.6 13.9 L17 13.4 Z";
const ARROW =
  '<svg width="22" height="24" viewBox="0 0 22 24" focusable="false">' +
  `<path d="${ARROW_PATH}"/></svg>`;

const ms = (value: string) => Number.parseFloat(value) || 0;

function element(tag: string, className: string, parent: Element) {
  const el = document.createElement(tag);
  el.className = className;
  parent.appendChild(el);
  return el;
}

export function createPointer(
  root: HTMLElement,
  findHome: () => PointerHome | null = () => null,
  /** Shorter waits than the program's, for desktop QA. */
  times: () => Partial<PointerTimes> | undefined = () => undefined,
): AssistPointer {
  const layer = element("div", "assist-layer", root);
  layer.setAttribute("data-assist-ui", "");
  // Two elements, so that the fade between states and the breath never fight
  // over one opacity.
  const frame = element("div", "assist-frame", layer);
  const glow = element("i", "", frame);
  const ringEl = element("div", "assist-ring", layer);
  const ringLabel = element("span", "assist-ring-label", ringEl);
  // The pointer has a layer of its own, which does not clip: from and to its
  // home it crosses out of the stage, onto the panel.
  const flight = element("div", "assist-flight", root);
  flight.setAttribute("data-assist-ui", "");
  const pointer = element("div", "assist-pointer", flight);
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
  /** Its tip on the stage (where it is going, during a glide). */
  let at: Point | null = null;
  let glide: Animation | null = null;
  let arrived: (() => void) | null = null;
  let disposed = false;
  let linger = 0;
  let dimTimer = 0;
  let homeTimer = 0;
  let leaveTimer = 0;
  let ringTimer = 0;
  let toastTimer = 0;
  let glideTimer = 0;
  let spentTimer = 0;
  /** It thinks, waits or asks, and what it says is about the act before: it
   * goes with that act's ring. */
  let spent = false;
  /** What is said now is about something done (pressed, typed, dragged, looked
   * at), not only a pointing at what is asked about. */
  let acted = false;
  /** A ring was put since what is said now was: it is these words' own. */
  let ringed = false;
  let live = false;
  let working = false;
  let phaseNow: AssistPhase = "ready";
  let breath: Animation | null = null;
  let breathTimer = 0;
  let ringOut: Animation | null = null;
  let ringOutTimer = 0;
  let seen: View | null = null;
  let out = false;
  /** The number of the flight home under way; 0 when there is none. */
  let homing = 0;
  let flights = 0;
  const listeners = new Set<() => void>();
  pointer.hidden = true;
  ringEl.hidden = true;

  const size = () => ({ w: root.clientWidth, h: root.clientHeight });
  const translate = (p: Point) => `translate3d(${p.x}px, ${p.y}px, 0)`;
  /** A place in the window, as one on the stage. */
  const local = (x: number, y: number): Point => {
    const r = root.getBoundingClientRect();
    return { x: x - r.left, y: y - r.top };
  };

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
    const p = pointer.getBoundingClientRect();
    return local(p.left, p.top);
  }

  function settle() {
    window.clearTimeout(glideTimer);
    glide?.cancel();
    glide = null;
    const done = arrived;
    arrived = null;
    done?.();
  }

  function setOut(next: boolean) {
    if (next === out) return;
    out = next;
    for (const listener of [...listeners]) listener();
  }

  /** Carried by the canvas, it goes under the stage's edge like what it points
   * at; past it, it is not drawn, and its place is kept. */
  function underEdge(on: boolean) {
    flight.classList.toggle("is-clipped", on);
    pointer.classList.toggle("is-off", on && !!at && !onStage(at, size()));
  }

  /** The waits after a turn are over, or not to run. */
  function still() {
    window.clearTimeout(linger);
    window.clearTimeout(dimTimer);
    window.clearTimeout(homeTimer);
  }

  /** The turn is over: what it said goes, then it dims, then it goes home. */
  function rest() {
    still();
    const wait = { ...POINTER_TIMES, ...times() };
    linger = window.setTimeout(() => {
      words("");
      wipeRing();
    }, wait.words);
    if (!out || homing) return;
    dimTimer = window.setTimeout(
      () => pointer.classList.add("is-dim"),
      wait.dim,
    );
    homeTimer = window.setTimeout(goHome, wait.home);
  }

  /** At home: the home drawing is what is seen. */
  function stow() {
    window.clearTimeout(leaveTimer);
    window.clearTimeout(dimTimer);
    window.clearTimeout(homeTimer);
    homing = 0;
    at = null;
    pointer.hidden = true;
    pointer.classList.remove("is-leaving", "is-small", "is-dim", "is-off");
    flight.classList.remove("is-clipped");
    setOut(false);
  }

  /** Fades out where it is; it counts as at home from here on. */
  function fadeAway() {
    homing = 0;
    if (glide) {
      place(drawnAt());
      settle();
    }
    window.clearTimeout(leaveTimer);
    pointer.classList.add("is-leaving");
    leaveTimer = window.setTimeout(stow, ms(motion.base));
    setOut(false);
  }

  /** The flight home is off: it is the stage's pointer again. */
  function stay() {
    homing = 0;
    window.clearTimeout(leaveTimer);
    pointer.classList.remove("is-small", "is-leaving");
  }

  /** A glide under way stops where it is drawn: the person has taken over, or
   * the turn is paused or stopped. Off the stage there is nowhere to stop: on
   * its way home it goes on, and still on its way out of it, having done
   * nothing yet, it goes back. */
  function halt() {
    if (!glide) return;
    const here = drawnAt();
    if (!onStage(here, size())) {
      if (!homing) flyHome();
      return;
    }
    if (homing) stay();
    place(here);
    settle();
  }

  /** New work: it wakes where it stands, at full strength. */
  function wake() {
    still();
    window.clearTimeout(leaveTimer);
    // (is-small: a flight home that faded on its way leaves it on.)
    pointer.classList.remove("is-leaving", "is-paused", "is-dim", "is-small");
    if (pointer.hidden) return;
    // Carried out of sight: it comes in from the edge nearest.
    if (flight.classList.contains("is-clipped") && at && !onStage(at, size()))
      place(clampPoint(at, size()));
    underEdge(false);
    if (homing) {
      const here = drawnAt();
      stay();
      place(here);
      settle();
    }
    setOut(true);
  }

  /** How long the pointer and the ring take to fade in. (Web Animations do not
   * see the stylesheet's rule for reduced motion.) */
  const fadeIn = () => ms(reduced.matches ? motion.instant : motion.base);

  /** Out of its home: exactly on the home drawing and at its size, without its
   * mark, both of which come on the way. With no home to be seen (or without
   * movement) it is simply there, at its resting place. */
  function appear() {
    if (!pointer.hidden) return setOut(true);
    const home = reduced.matches ? null : findHome();
    pointer.hidden = false;
    if (home) {
      pointer.classList.add("is-small");
      place(local(home.x, home.y));
      // (The small size is taken as drawn: the growth starts from it.)
      void pointer.offsetWidth;
      pointer.classList.remove("is-small");
    } else place(restPoint(size()));
    if (!home?.drawn)
      pointer.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: fadeIn(),
        easing: motion.ease,
      });
    setOut(true);
  }

  function travel(to: Point): Promise<void> {
    const start = drawnAt();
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

  /** The 45 s are over. */
  function goHome() {
    if (!out || homing || phaseNow !== "ready") return;
    flyHome();
  }

  /** Home by a flight; with no home to be seen (or without movement) it fades
   * where it is. */
  function flyHome() {
    words("");
    wipeRing();
    // Carried out of sight: there is no flight to see.
    if (pointer.classList.contains("is-off")) return stow();
    const home = reduced.matches ? null : findHome();
    if (!home) return fadeAway();
    const to = local(home.x, home.y);
    const from = drawnAt();
    window.clearTimeout(dimTimer);
    underEdge(false);
    // It arrives solid, as the home drawing is.
    pointer.classList.remove("is-dim");
    pointer.classList.add("is-small");
    const flightHome = (homing = ++flights);
    const arrival = travel(to);
    if (!home.drawn)
      leaveTimer = window.setTimeout(
        () => pointer.classList.add("is-leaving"),
        Math.max(
          0,
          glideMs(Math.hypot(to.x - from.x, to.y - from.y)) - ms(motion.base),
        ),
      );
    void arrival.then(() => {
      if (disposed || homing !== flightHome) return;
      // The panel or the window may have changed on the way: it does not
      // vanish on a place that is its home no longer.
      if (!home.drawn) return stow();
      const now = findHome();
      const there = now?.drawn ? local(now.x, now.y) : null;
      if (there && Math.hypot(there.x - to.x, there.y - to.y) <= 2) stow();
      else fadeAway();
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
    if (spent) words("");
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

  // A smaller stage (the window, the panel): while it acts or glides it stays on
  // it; at rest, thinking included, it stays on what it pointed at, under the
  // new edge if need be.
  const watch = new ResizeObserver(() => {
    if (!at || pointer.hidden || homing) return;
    if (phaseNow === "acting" || glide) return place(clampPoint(at, size()));
    place(at);
    underEdge(true);
  });
  watch.observe(root);

  return {
    moveTo(clientX, clientY, intentText) {
      if (disposed) return Promise.resolve();
      wake();
      if (intentText !== undefined) {
        window.clearTimeout(spentTimer);
        spent = false;
        // What was done under the words before is not about these.
        acted = ringed = false;
        words(intentText);
      }
      appear();
      const arrival = travel(clampPoint(local(clientX, clientY), size()));
      if (phaseNow === "ready") rest();
      return arrival;
    },
    act(kind) {
      if (disposed) return;
      wake();
      const fromHome = pointer.hidden;
      appear();
      // With nothing to point at it still comes onto the stage.
      if (fromHome) void travel(restPoint(size()));
      else if (at && !onStage(at, size())) void travel(clampPoint(at, size()));
      if (phaseNow === "ready") rest();
      if (kind !== "point") acted = true;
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
      ringed = true;
      const { x, y } = local(rect.left - RING_PAD, rect.top - RING_PAD);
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
      // (The same phase may be told twice: by the page and by the world.)
      if (phase !== phaseNow) {
        window.clearTimeout(spentTimer);
        // While it asks, words that only point at what is asked about stay
        // (until their own ring goes, when they have one).
        spent =
          phase === "thinking" ||
          phase === "waiting" ||
          (phase === "asking" && (acted || ringed));
        if (spent && (ringEl.hidden || ringOut))
          spentTimer = window.setTimeout(() => words(""), SPENT_MS);
      }
      phaseNow = phase;
      // Nothing is waited out while a turn is under way.
      still();
      layer.dataset.phase = phase;
      working = phase === "thinking" || phase === "acting";
      frame.classList.toggle("is-on", working);
      pointer.classList.toggle("is-paused", phase === "paused");
      breathe();
      if (phase === "acting") {
        // (At home it stays until it has somewhere to go.)
        if (pointer.hidden) return;
        wake();
        if (at && !onStage(at, size())) void travel(clampPoint(at, size()));
      } else if (phase === "paused") {
        halt();
        pointer.classList.remove("is-dim");
        words("");
        wipeRing();
      } else if (phase === "listening") {
        // The person began to speak, which stops the turn: the words about what
        // will not happen go, and a glide under way stops too. (A pointer on
        // its way home goes on home.)
        if (!homing) {
          words("");
          halt();
        }
      } else if (phase === "ready") {
        // Stopped. (Not while it waits, asking: it may be on its way to the
        // confirmation the person is to answer.)
        if (!homing) halt();
        rest();
      }
    },
    setLive(next) {
      if (disposed || next === live) return;
      live = next;
      frame.classList.toggle("is-live", live);
      breathe();
    },
    park() {
      if (disposed) return;
      still();
      words("");
      wipeRing();
      if (!pointer.hidden) fadeAway();
    },
    follow(view) {
      const before = seen;
      seen = { x: view.x, y: view.y, k: view.k };
      if (disposed || !before || !at || pointer.hidden) return;
      // (Thinking is not work on the canvas: the cards may move under it then.)
      if (phaseNow === "acting" || glide || homing) return;
      if (before.x === view.x && before.y === view.y && before.k === view.k)
        return;
      place(carried(at, before, view));
      underEdge(true);
    },
    away: () => out,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    takeover() {
      halt();
      say(t("assist.pointer.takeover"));
    },
    note: say,
    dispose() {
      if (disposed) return;
      disposed = true;
      watch.disconnect();
      still();
      window.clearTimeout(leaveTimer);
      window.clearTimeout(ringTimer);
      window.clearTimeout(toastTimer);
      window.clearTimeout(breathTimer);
      window.clearTimeout(spentTimer);
      reduced.removeEventListener("change", breathe);
      stopBreath();
      keepRing();
      settle();
      listeners.clear();
      layer.remove();
      flight.remove();
    },
  };
}
