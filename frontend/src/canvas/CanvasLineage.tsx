// The lineage of the selection (文字稿 → 镜头 → 成片), inside the svg of the
// links layer and under the links: what lineage.ts says, drawn. It cannot be
// pressed or cut, and assistive technology has the same from the cards' names
// (a 镜头 and a 成片 name their script), so the svg it is in is hidden from it.
import { memo, useLayoutEffect, useMemo, useRef } from "react";
import type { CanvasCard } from "../api";
import type { Rect } from "./geometry";
import { lineageDrawing, lineageFamilies, styledRect } from "./lineage";

const make = (name: string, attrs: Record<string, string | number>) => {
  const el = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
};

/**
 * Memoised: a pan does not draw it again, a change of zoom does. A drag or a
 * resize writes the card elements without a render, so it watches those styles
 * and draws again before the next frame is painted; what is drawn comes and goes
 * with the cards' places, so it is built here and not by React. Limit: a card
 * far off screen is not rendered and a drag cannot write to it, so it counts
 * where the document has it until a multi-card drag is let go.
 */
export const CanvasLineage = memo(function CanvasLineage({
  cardAt,
  selected,
  zoom,
}: {
  cardAt: Map<string, CanvasCard>;
  selected: ReadonlySet<string>;
  zoom: number;
}) {
  const families = useMemo(
    () => lineageFamilies(cardAt.values(), selected),
    [cardAt, selected],
  );
  const group = useRef<SVGGElement>(null);

  useLayoutEffect(() => {
    const g = group.current;
    const layer = g?.ownerSVGElement?.parentElement;
    if (!g || !layer) return;
    const draw = () => {
      // Where the cards are on screen; one that is not rendered (far off
      // screen) is where the document says.
      const els = new Map<string, HTMLElement>();
      for (const el of layer.querySelectorAll<HTMLElement>(
        ":scope > [data-card]",
      ))
        els.set(el.dataset.card!, el);
      // Each card is read once a draw, however many families ask about it.
      const read = new Map<string, Rect>();
      const at = (id: string): Rect => {
        let rect = read.get(id);
        if (!rect) {
          const el = els.get(id);
          rect = (el && styledRect(el.style)) || cardAt.get(id)!;
          read.set(id, rect);
        }
        return rect;
      };
      const { rings, arrows } = lineageDrawing(
        families,
        cardAt.values(),
        at,
        selected,
        zoom,
      );
      g.replaceChildren(
        ...rings.map(({ id, rect }) =>
          make("rect", {
            "data-ring": id,
            x: rect.x,
            y: rect.y,
            width: rect.w,
            height: rect.h,
            rx: 9,
          }),
        ),
        ...arrows.map(({ from, to, d, head }) => {
          const arrow = make("g", { "data-from": from, "data-to": to });
          arrow.append(make("path", { class: "canvas-lineage-line", d }));
          if (head) {
            const tip = make("g", {
              transform: `translate(${head.x} ${head.y}) rotate(${head.angle})`,
            });
            tip.append(
              make("path", {
                class: "canvas-lineage-head",
                d: "M -8 -5 L 0 0 L -8 5",
              }),
            );
            arrow.append(tip);
          }
          return arrow;
        }),
      );
    };
    draw();
    if (!families.length) return;
    // Any card: one outside the family can be carried in among the shots.
    const watch = new MutationObserver((changes) => {
      if (changes.some((c) => (c.target as HTMLElement).dataset?.card)) draw();
    });
    watch.observe(layer, {
      subtree: true,
      attributes: true,
      attributeFilter: ["style"],
    });
    return () => watch.disconnect();
  }, [families, cardAt, selected, zoom]);

  return <g ref={group} className="canvas-lineage" />;
});
