// 画布缩放平滑 (0.9.8): the zoom glide of the canvas editor. The wheel, the
// buttons, the keys and the percentage set a target view and one
// requestAnimationFrame loop walks the view there in about 150 ms. A far trip
// of the view (all cards, the selection, one card, back to the cards, tidy, the
// tour) takes VIEW_MS, so the eye can follow where it goes.
//
// A frame of the glide only moves the layer: its transform and the dots behind
// it are written straight to the elements (no state, no render of the cards, the
// zoom variable stays where it was), and the layer is told to be a compositor
// layer while the glide lasts. The page's own view state follows at a slower
// pace (so cards coming into view are drawn) and once more where the glide ends.
import {
  useCallback,
  useEffect,
  useRef,
  type MutableRefObject,
  type RefObject,
} from "react";
import { motion } from "../tokens";
import {
  ZOOM_MS,
  animateView,
  gridStyle,
  sameView,
  viewTransform,
  zoomDuration,
  type View,
} from "./geometry";

/** How long a far trip of the view takes: a change of view, not feedback. */
export const VIEW_MS = parseFloat(motion.layout);

/** How often the page's view state is brought up to date in the middle of a glide. */
export const GLIDE_COMMIT_MS = 100;

/** Put the layer and the dots behind it where `v` says, without a render. */
export function paintView(
  layer: HTMLElement | null,
  stage: HTMLElement | null,
  v: View,
) {
  if (layer) layer.style.transform = viewTransform(v);
  if (stage) Object.assign(stage.style, gridStyle(v));
}

type Glide = { from: View; to: View; start: number; ms: number };

export function useZoomGlide({
  view,
  layer,
  stage,
  putView,
  moved,
  commit,
  aimed,
}: {
  /** The live view: what the pointer maths read. */
  view: MutableRefObject<View>;
  layer: RefObject<HTMLElement | null>;
  stage: RefObject<HTMLElement | null>;
  /** A move that is no glide: shown in the next frame and saved. */
  putView: (next: View) => void;
  /** A glide frame moved the view: it is to be saved, and the zoom is not at rest. */
  moved: () => void;
  /** Bring the page's view state up to date (cards in view, the percentage). */
  commit: () => void;
  /** The zoom a glide is heading for, said when it starts; null when it ends. */
  aimed: (k: number | null) => void;
}) {
  const glide = useRef<Glide | null>(null);
  const frame = useRef(0);
  const lastCommit = useRef(0);

  /** Stop where the view is: the layer is let go and the page catches up. */
  const stopGlide = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    if (!glide.current) return;
    glide.current = null;
    if (layer.current) layer.current.style.willChange = "";
    commit();
    aimed(null);
  }, [layer, commit, aimed]);
  // Leaving the page ends the loop (nothing is left to catch up with).
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      glide.current = null;
    },
    [],
  );

  /** A move that is no glide (a pinch, a slide, a drag) stops one where it is. */
  const moveView = useCallback(
    (next: View) => {
      stopGlide();
      putView(next);
    },
    [stopGlide, putView],
  );

  const tick = useCallback(
    (now: number) => {
      const g = glide.current;
      if (!g) return;
      const elapsed = now - g.start;
      const next = animateView(g.from, g.to, elapsed, g.ms);
      if (!sameView(view.current, next)) {
        view.current = next;
        paintView(layer.current, stage.current, next);
        moved();
      }
      if (elapsed >= g.ms) {
        stopGlide();
        return;
      }
      if (now - lastCommit.current >= GLIDE_COMMIT_MS) {
        lastCommit.current = now;
        commit();
      }
      frame.current = requestAnimationFrame(tick);
    },
    [view, layer, stage, moved, commit, stopGlide],
  );

  /** Glide to `target` from where the view is now (at once with reduced motion). */
  const glideTo = useCallback(
    (target: View, ms: number = ZOOM_MS) => {
      const reduced = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      if (zoomDuration(reduced) === 0 || sameView(view.current, target)) {
        moveView(target);
        return;
      }
      cancelAnimationFrame(frame.current);
      if (!glide.current) {
        // The layer moves by its transform alone for as long as the glide lasts.
        if (layer.current) layer.current.style.willChange = "transform";
        lastCommit.current = performance.now();
      }
      glide.current = {
        from: view.current,
        to: target,
        start: performance.now(),
        ms,
      };
      aimed(target.k);
      frame.current = requestAnimationFrame(tick);
    },
    [view, layer, moveView, tick, aimed],
  );

  /** The view a zoom step starts from: the glide's target while one is under way. */
  const glideBase = useCallback(
    () => glide.current?.to ?? view.current,
    [view],
  );

  const isGliding = useCallback(() => glide.current !== null, []);

  return { glideTo, moveView, stopGlide, glideBase, isGliding };
}
