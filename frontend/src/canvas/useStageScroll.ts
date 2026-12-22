// The stage hides what reaches past it, but the browser still scrolls it to
// show what gets the keyboard's focus (a button or a field of a card partly
// outside the window, a link handle). The pointer's maths know nothing of a
// scroll: every later drag, drop and menu would land off. So the stage keeps no
// scroll offset, and the view pans by as much instead: what was to be shown is.
// The browser cannot scroll left or up, so what Tab reaches off those sides is
// brought in by the view too.
import {
  useEffect,
  useRef,
  type MutableRefObject,
  type RefObject,
} from "react";
import type { View } from "./geometry";

/** Room left between the window edge and what Tab brought in. */
const EDGE = 8;

export function useStageScroll(
  stage: RefObject<HTMLElement | null>,
  view: MutableRefObject<View>,
  moveView: (next: View) => void,
) {
  const move = useRef(moveView);
  move.current = moveView;
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const pan = (x: number, y: number) => {
      if (!x && !y) return;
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
    // The focus was moved by Tab (not by a press: that must not move the view).
    let tabbed = false;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Tab") tabbed = true;
    };
    const press = () => {
      tabbed = false;
    };
    const focus = (e: FocusEvent) => {
      back();
      const target = e.target as HTMLElement;
      // A card has its own rule (focusCard in CanvasEditor).
      if (!tabbed || target === el || target.dataset.card !== undefined) return;
      const s = el.getBoundingClientRect();
      const r = target.getBoundingClientRect();
      const by = (from: number, to: number, min: number, max: number) =>
        from < min ? from - min : to > max ? to - max : 0;
      pan(
        by(r.left, r.right, s.left + EDGE, s.right - EDGE),
        by(r.top, r.bottom, s.top + EDGE, s.bottom - EDGE),
      );
    };
    el.addEventListener("scroll", back);
    el.addEventListener("focusin", focus);
    document.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", press, true);
    back();
    return () => {
      el.removeEventListener("scroll", back);
      el.removeEventListener("focusin", focus);
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("pointerdown", press, true);
    };
  }, [stage, view]);
}
