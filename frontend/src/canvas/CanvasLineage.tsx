// The lineage of the scripts (文字稿 → 镜头 → 成片), inside the svg of the links
// layer and under the links: what lineage.ts says, drawn. The arrows are always
// there; a family with a selected card is marked data-lit and has the rings. It
// cannot be pressed or cut, and assistive technology has the same from the
// cards' names (a 镜头 and a 成片 name their script), so the svg it is in is
// hidden from it.
import { memo, useLayoutEffect, useMemo, useRef } from "react";
import type { CanvasCard } from "../api";
import { cardPlaces, watchCards } from "./cardStyles";
import { lineageDrawing, lineageFamilies } from "./lineage";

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
      const { rings, arrows } = lineageDrawing(
        families,
        cardAt.values(),
        cardPlaces(layer, cardAt),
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
        ...arrows.map(({ from, to, d, head, lit }) => {
          const arrow = make("g", { "data-from": from, "data-to": to });
          if (lit) arrow.setAttribute("data-lit", "");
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
    return watchCards(layer, draw);
  }, [families, cardAt, selected, zoom]);

  return <g ref={group} className="canvas-lineage" />;
});
