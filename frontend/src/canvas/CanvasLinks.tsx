// The links layer of the canvas: the lines between cards, each with the button
// that cuts it, and the mark on the card an image being dragged would link to.
// Both sit inside the canvas layer, so they are in canvas units. Not memoised:
// it is drawn whenever the page is. A drag or a resize renders nothing, so the
// lines of a card being moved are written straight to the elements.
import { useLayoutEffect, useRef } from "react";
import type { CanvasCard, CanvasLink } from "../api";
import { useI18n } from "../i18n";
import { CanvasLineage } from "./CanvasLineage";
import { cardPlaces, watchCards } from "./cardStyles";
import type { Rect } from "./geometry";
import { linkMidpoint, type LinkRole } from "./script";

/** The two ends of a link's line: the middles of its cards. */
const ends = (a: Rect, b: Rect) => ({
  x1: a.x + a.w / 2,
  y1: a.y + a.h / 2,
  x2: b.x + b.w / 2,
  y2: b.y + b.h / 2,
});
/** Where the cut button stands. */
const cutAt = (a: Rect, b: Rect) => {
  const mid = linkMidpoint(a, b);
  return `translate(${mid.x} ${mid.y})`;
};

export function CanvasLinks({
  links,
  cardAt,
  zoom,
  onCut,
  selected,
}: {
  links: CanvasLink[];
  cardAt: Map<string, CanvasCard>;
  /** The selected cards: their lineage lines are drawn under the links, and their links come forward. */
  selected: ReadonlySet<string>;
  /** The zoom of the page's view: the cut button keeps its size on screen, and the lineage rings are chosen by it. */
  zoom: number;
  onCut: (id: string) => void;
}) {
  const { t } = useI18n();
  const svg = useRef<SVGSVGElement>(null);

  // The links follow their cards while they are dragged or resized. Drawn again
  // from the cards' styles whenever the links or the cards change too: a card
  // that was put back has the place React last drew, so React writes nothing.
  useLayoutEffect(() => {
    const layer = svg.current?.parentElement;
    if (!layer || !links.length) return;
    const draw = (moved?: ReadonlySet<string>) => {
      const at = cardPlaces(layer, cardAt);
      for (const g of svg.current!.querySelectorAll<SVGGElement>(
        ":scope > .canvas-link",
      )) {
        const from = g.dataset.from!;
        const to = g.dataset.to!;
        if (moved && !moved.has(from) && !moved.has(to)) continue;
        const a = at(from);
        const b = at(to);
        const now = Object.entries(ends(a, b));
        for (const line of g.querySelectorAll("line"))
          for (const [k, v] of now) line.setAttribute(k, String(v));
        g.querySelector(".canvas-link-x")!.setAttribute(
          "transform",
          cutAt(a, b),
        );
      }
    };
    draw();
    return watchCards(layer, draw);
  }, [links, cardAt]);

  return (
    <svg ref={svg} className="canvas-links" aria-hidden="true">
      <CanvasLineage cardAt={cardAt} selected={selected} zoom={zoom} />
      {links.map((l) => {
        const a = cardAt.get(l.from);
        const b = cardAt.get(l.to);
        if (!a || !b) return null;
        const at = ends(a, b);
        const r = 11 / zoom;
        return (
          <g
            key={l.id}
            className={
              selected.has(l.from) || selected.has(l.to)
                ? "canvas-link is-lit"
                : "canvas-link"
            }
            data-from={l.from}
            data-to={l.to}
          >
            <line className={`is-${l.role}`} {...at} />
            <line className="canvas-link-hit" {...at} />
            <g
              className="canvas-link-x"
              data-nodrag
              data-link={l.id}
              transform={cutAt(a, b)}
              onClick={() => onCut(l.id)}
            >
              <title>{t("canvas.link.remove")}</title>
              <circle r={r} />
              <path
                d={`M ${-r * 0.4} ${-r * 0.4} L ${r * 0.4} ${r * 0.4} M ${r * 0.4} ${-r * 0.4} L ${-r * 0.4} ${r * 0.4}`}
              />
            </g>
          </g>
        );
      })}
    </svg>
  );
}

// The card an image being dragged would link to: its role, and whether Alt is
// down (the target is lit up) or not yet (it only says how).
export type LinkHint = {
  id: string;
  role: LinkRole;
  armed: boolean;
  /** Why letting go would link nothing (the slot is full, linked already). */
  off?: string;
};

export function LinkDropHint({
  hint,
  cardAt,
}: {
  hint: LinkHint;
  cardAt: Map<string, CanvasCard>;
}) {
  const { t } = useI18n();
  const c = cardAt.get(hint.id);
  if (!c) return null;
  return (
    <div
      className={
        "canvas-link-hint" +
        (hint.off ? " is-off" : hint.armed ? " is-armed" : "")
      }
      aria-hidden="true"
      style={{
        transform: `translate(${c.x}px, ${c.y}px)`,
        width: c.w,
        height: c.h,
      }}
    >
      <span>
        {hint.off ||
          t(
            hint.role === "character"
              ? "canvas.link.dropCharacter"
              : hint.role === "reference"
                ? "canvas.link.dropReference"
                : "canvas.link.dropInput",
          )}
      </span>
    </div>
  );
}
