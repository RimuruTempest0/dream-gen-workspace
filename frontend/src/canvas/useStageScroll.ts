// The stage hides what reaches past it, but the browser still scrolls it to
// show what gets the keyboard's focus (a button or a field of a card partly
// outside the window, a link handle). The pointer's maths know nothing of a
// scroll: every later drag, drop and menu would land off. So the stage keeps no
// scroll offset, and the view pans by as much instead: what was to be shown is.
// The browser cannot scroll left or up, so what Tab reaches off those sides is
// brought in by the view too. While the view is gliding, it is left to glide:
// where it ends was chosen by whoever set it off.
import {
  useEffect,
  useRef,
  type MutableRefObject,
  type RefObject,
} from "react";
import type { View } from "./geometry";
import { useTabbed } from "./useTabbed";

/** Room left between the window edge and what Tab brought in. */
const EDGE = 8;
/** What lies on the bottom of the canvas and hides what is under it. */
const BARS = ".canvas-toolbar, .canvas-zoom, .canvas-minimap";

/** How far the view must move on one axis to bring [from, to] into [min, max]. */
function by(from: number, to: number, min: number, max: number) {
  // Longer than the room: its start, unless it fills the room already.
  if (to - from > max - min) return from <= min && to >= max ? 0 : from - min;
  return from < min ? from - min : to > max ? to - max : 0;
}

export function useStageScroll(
  stage: RefObject<HTMLElement | null>,
  view: MutableRefObject<View>,
  moveView: (next: View) => void,
  isGliding: () => boolean,
) {
  const move = useRef(moveView);
  move.current = moveView;
  const tabbed = useTabbed();
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const pan = (x: number, y: number) => {
      // (moveView would stop a glide where it is.)
      if ((!x && !y) || isGliding()) return;
      const v = view.current;
      move.current({ x: v.x - x, y: v.y - y, k: v.k });
    };
    // (Not heard from inside: scroll events do not bubble.)
    const back = () => {
      const { scrollLeft: x, scrollTop: y } = el;
      el.scrollLeft = 0;
      el.scrollTop = 0;
      pan(x, y);
    };
    // A wheel turn after Tab: the user has looked elsewhere.
    const wheel = () => {
      tabbed.current = false;
    };
    const focus = (e: FocusEvent) => {
      back();
      // Moved here by Tab, not by a press or by the program. One focus a Tab.
      const byTab = tabbed.current;
      tabbed.current = false;
      const target = e.target as HTMLElement;
      // Only what lies on the layer moves with the view. A card has its own
      // rule (focusCard in CanvasEditor).
      if (
        !byTab ||
        !target.closest(".canvas-layer") ||
        target.dataset.card !== undefined
      )
        return;
      const s = el.getBoundingClientRect();
      const r = target.getBoundingClientRect();
      // A panel lying over the stage (the assistant's) hides what is under it.
      // (One on its way out does not: it is as good as gone.)
      const over = document.querySelector(
        ".assist-panel.is-over:not(.is-leaving)",
      );
      const right = over ? over.getBoundingClientRect().left : s.right;
      let bottom = s.bottom;
      for (const bar of el.querySelectorAll(BARS)) {
        const b = bar.getBoundingClientRect();
        if (b.width && b.left < r.right && b.right > r.left)
          bottom = Math.min(bottom, b.top);
      }
      pan(
        by(r.left, r.right, s.left + EDGE, right - EDGE),
        by(r.top, r.bottom, s.top + EDGE, bottom - EDGE),
      );
    };
    el.addEventListener("scroll", back);
    el.addEventListener("focusin", focus);
    el.addEventListener("wheel", wheel, { passive: true });
    back();
    return () => {
      el.removeEventListener("scroll", back);
      el.removeEventListener("focusin", focus);
      el.removeEventListener("wheel", wheel);
    };
  }, [stage, view, isGliding, tabbed]);
}
