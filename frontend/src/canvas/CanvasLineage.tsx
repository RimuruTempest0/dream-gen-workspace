// The lineage lines of the selection (文字稿 → 镜头 → 成片), inside the svg of
// the links layer and under the links. Drawn only: they cannot be pressed or
// cut, and assistive technology has the same from the cards' names (a 镜头 and
// a 成片 name their script), so the svg they are in is hidden from it.
import { memo, useLayoutEffect, useMemo, useRef } from "react";
import type { CanvasCard } from "../api";
import type { Rect } from "./geometry";
import {
  filmFeeders,
  filmPath,
  lineageLines,
  lineagePath,
  shotPath,
  styledRect,
} from "./lineage";

/** How far outside a card its family ring runs: 5 screen pixels, never near the rails. */
const OUT = "min(5px / var(--k), 7px)";

/**
 * A tree from the script to its shots and on to the 成片 card (lineage.ts), and
 * a dotted ring round every card of the family, which marks them where cards
 * lie over the lines.
 *
 * Memoised: a pan or a zoom does not draw it again (widths that keep their size
 * on screen are CSS, from --k). A drag or a resize writes the card elements
 * without a render, so the lines watch those styles and follow before the next
 * frame is painted. Limit: a card far off screen is not rendered and a drag
 * cannot write to it, so its end of a line stays where the document has it until
 * a multi-card drag is let go.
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
  const ends = useMemo(
    () => [...new Set(lines.flatMap((l) => [l.from, l.to]))],
    [lines],
  );
  const group = useRef<SVGGElement>(null);

  useLayoutEffect(() => {
    const g = group.current;
    const layer = g?.ownerSVGElement?.parentElement;
    if (!g || !layer) return;
    const watched = new Set(ends);
    // The shots of each 成片 card that has any.
    const fed = new Map<string, string[]>();
    for (const l of lines)
      if (
        cardAt.get(l.to)?.kind === "film" &&
        cardAt.get(l.from)?.kind === "shot"
      )
        fed.set(l.to, [...(fed.get(l.to) ?? []), l.from]);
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
      g.querySelectorAll<SVGRectElement>(":scope > rect").forEach((ring, i) => {
        const r = at(ends[i]);
        ring.style.setProperty("x", `calc(${r.x}px - ${OUT})`);
        ring.style.setProperty("y", `calc(${r.y}px - ${OUT})`);
        ring.style.setProperty("width", `calc(${r.w}px + 2 * ${OUT})`);
        ring.style.setProperty("height", `calc(${r.h}px + 2 * ${OUT})`);
      });
      const feeders = new Map(
        [...fed].map(([film, shots]) => [
          film,
          filmFeeders(
            shots.map((id) => ({ id, rect: at(id) })),
            at(film),
          ),
        ]),
      );
      g.querySelectorAll(":scope > g").forEach((edge, i) => {
        const [path, head] = edge.children as unknown as SVGElement[];
        const l = lines[i];
        const from = cardAt.get(l.from)!.kind;
        const to = cardAt.get(l.to)!.kind;
        const a = at(l.from);
        const b = at(l.to);
        const { d, head: tip } =
          from === "script" && to === "shot"
            ? shotPath(a, b)
            : from === "shot"
              ? feeders.get(l.to)!.has(l.from)
                ? filmPath(a, b)
                : { d: "", head: null }
              : lineagePath(a, b);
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
        changes.some((c) =>
          watched.has((c.target as HTMLElement).dataset.card!),
        )
      )
        draw();
    });
    watch.observe(layer, {
      subtree: true,
      attributes: true,
      attributeFilter: ["style"],
    });
    return () => watch.disconnect();
  }, [lines, ends, cardAt]);

  return (
    <g ref={group} className="canvas-lineage">
      {ends.map((id) => (
        <rect key={id} data-ring={id} rx={9} />
      ))}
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
