import { useLayoutEffect, useState } from "react";
import type { RefObject } from "react";

/**
 * The width of an element in whole pixels (rounded up, plus `extra`, such as
 * the borders of a box measured from the inside), kept up to date as it
 * resizes. 0 until it has been measured.
 */
export function useElementWidth(
  ref: RefObject<HTMLElement | null>,
  extra = 0,
): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = Math.ceil(el.getBoundingClientRect().width) + extra;
      setWidth((prev) => (prev === w ? prev : w));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, extra]);
  return width;
}
