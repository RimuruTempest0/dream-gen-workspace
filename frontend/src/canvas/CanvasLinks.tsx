// The links layer of the canvas: the lines between cards, each with the button
// that cuts it, and the mark on the card an image being dragged would link to.
// Both sit inside the canvas layer, so they are in canvas units. Not memoised:
// it is drawn whenever the page is.
import type { CanvasCard, CanvasLink } from "../api";
import { useI18n } from "../i18n";
import { CanvasLineage } from "./CanvasLineage";
import { linkMidpoint, type LinkRole } from "./script";

export function CanvasLinks({
  links,
  cardAt,
  zoom,
  onCut,
  selected,
}: {
  links: CanvasLink[];
  cardAt: Map<string, CanvasCard>;
  /** The selected cards: their lineage lines are drawn under the links. */
  selected: ReadonlySet<string>;
  /** The zoom of the page's view: the cut button keeps its size on screen, and the lineage rings are chosen by it. */
  zoom: number;
  onCut: (id: string) => void;
}) {
  const { t } = useI18n();
  return (
    <svg className="canvas-links" aria-hidden="true">
      <CanvasLineage cardAt={cardAt} selected={selected} zoom={zoom} />
      {links.map((l) => {
        const a = cardAt.get(l.from);
        const b = cardAt.get(l.to);
        if (!a || !b) return null;
        const at = {
          x1: a.x + a.w / 2,
          y1: a.y + a.h / 2,
          x2: b.x + b.w / 2,
          y2: b.y + b.h / 2,
        };
        const mid = linkMidpoint(a, b);
        const r = 11 / zoom;
        return (
          <g key={l.id} className="canvas-link">
            <line className={`is-${l.role}`} {...at} />
            <line className="canvas-link-hit" {...at} />
            <g
              className="canvas-link-x"
              data-nodrag
              data-link={l.id}
              transform={`translate(${mid.x} ${mid.y})`}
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
