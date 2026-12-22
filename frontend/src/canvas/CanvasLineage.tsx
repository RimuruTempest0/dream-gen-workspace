// The lineage lines of the selection (文字稿 → 镜头 → 成片), inside the svg of
// the links layer and under the links. Drawn only: they cannot be pressed or
// cut, and assistive technology has the same from the cards' names (a 镜头 and
// a 成片 name their script), so the svg they are in is hidden from it.
import { memo, useLayoutEffect, useMemo, useRef } from "react";
import type { CanvasCard } from "../api";
import type { Rect } from "./geometry";
import { lineageLines, lineagePath, styledRect } from "./lineage";

/**
 * Memoised: a pan or a zoom does not draw it again. A drag or a resize writes
 * the card elements without a render, so the lines watch those styles and
 * follow before the next frame is painted.
 */
export const CanvasLineage = memo(function CanvasLineage({
  cardAt,
  selected,
}: {
  cardAt: Map<string, CanvasCard>;
  selected: ReadonlySet<string>;
}) {
  const lines = useMemo(
    () => lineageLines(cardAt.values(), selected),
    [cardAt, selected],
  );
  const group = useRef<SVGGElement>(null);

  useLayoutEffect(() => {
    const g = group.current;
    const layer = g?.ownerSVGElement?.parentElement;
    if (!g || !layer) return;
    const ends = new Set(lines.flatMap((l) => [l.from, l.to]));
    const draw = () => {
      // Where the cards are on screen; one that is not rendered (far off
      // screen) is where the document says.
      const els = new Map<string, HTMLElement>();
      for (const el of layer.querySelectorAll<HTMLElement>(
        ":scope > [data-card]",
      ))
        els.set(el.dataset.card!, el);
      const at = (id: string): Rect => {
        const el = els.get(id);
        return (el && styledRect(el.style)) || cardAt.get(id)!;
      };
      lines.forEach((l, i) => {
        const [path, head] = g.children[i].children as unknown as SVGElement[];
        const { d, head: tip } = lineagePath(at(l.from), at(l.to));
        path.setAttribute("d", d);
        head.style.display = tip ? "" : "none";
        if (tip)
          head.setAttribute(
            "transform",
            `translate(${tip.x} ${tip.y}) rotate(${tip.angle})`,
          );
      });
    };
    draw();
    if (!lines.length) return;
    const watch = new MutationObserver((changes) => {
      if (
        changes.some((c) => ends.has((c.target as HTMLElement).dataset.card!))
      )
        draw();
    });
    watch.observe(layer, {
      subtree: true,
      attributes: true,
      attributeFilter: ["style"],
    });
    return () => watch.disconnect();
  }, [lines, cardAt]);

  return (
    <g ref={group} className="canvas-lineage">
      {lines.map((l) => (
        <g key={`${l.from} ${l.to}`} data-from={l.from} data-to={l.to}>
          <path className="canvas-lineage-line" />
          <g>
            <path className="canvas-lineage-head" d="M -8 -5 L 0 0 L -8 5" />
          </g>
        </g>
      ))}
    </g>
  );
});
