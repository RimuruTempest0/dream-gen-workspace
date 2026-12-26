import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import type { Size, View } from "./geometry";
import {
  MINIMAP_HEIGHT,
  MINIMAP_WIDTH,
  computeMinimapBounds,
  createMinimapTransform,
  isMinimapVisible,
  minimapCardOrder,
  viewFromMinimapPoint,
  viewportWorldRect,
  worldToMinimapRect,
  type MinimapTransform,
} from "./minimap";
import { useI18n } from "../i18n";

export type MinimapCard = {
  id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

export function Minimap({
  cards,
  view,
  stageSize,
  collapsed,
  onPanTo,
  onPanEnd,
}: {
  cards: ReadonlyArray<MinimapCard>;
  view: View;
  stageSize: Size;
  collapsed: boolean;
  onPanTo: (nextView: View) => void;
  onPanEnd?: () => void;
}) {
  const { t } = useI18n();
  const dragTransform = useRef<MinimapTransform | null>(null);

  if (!isMinimapVisible(cards.length, collapsed)) {
    return null;
  }

  const mapSize: Size = { w: MINIMAP_WIDTH, h: MINIMAP_HEIGHT };
  const bounds = computeMinimapBounds(cards, view, stageSize);
  const transform = createMinimapTransform(bounds, mapSize);
  const ordered = minimapCardOrder(cards);
  const vpRect = worldToMinimapRect(
    viewportWorldRect(view, stageSize),
    transform,
  );

  const pointOf = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(rect.width, e.clientX - rect.left)),
      y: Math.max(0, Math.min(rect.height, e.clientY - rect.top)),
    };
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragTransform.current = transform;
    const pt = pointOf(e);
    onPanTo(viewFromMinimapPoint(pt.x, pt.y, transform, view, stageSize));
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const active = dragTransform.current;
    if (!active) return;
    e.stopPropagation();
    const pt = pointOf(e);
    onPanTo(viewFromMinimapPoint(pt.x, pt.y, active, view, stageSize));
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragTransform.current) return;
    e.stopPropagation();
    dragTransform.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    onPanEnd?.();
  };

  return (
    <div
      className="canvas-minimap"
      role="region"
      aria-label={t("canvas.minimap.label")}
      style={{ width: MINIMAP_WIDTH, height: MINIMAP_HEIGHT }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      <svg
        className="canvas-minimap-svg"
        width={MINIMAP_WIDTH}
        height={MINIMAP_HEIGHT}
        viewBox={`0 0 ${MINIMAP_WIDTH} ${MINIMAP_HEIGHT}`}
        aria-hidden="true"
      >
        {ordered.map((card) => {
          const r = worldToMinimapRect(card, transform);
          const kindClass =
            card.kind === "group"
              ? "is-group"
              : card.kind === "image"
                ? "is-image"
                : "is-doc";
          return (
            <rect
              key={card.id}
              className={`canvas-minimap-card ${kindClass}`}
              x={r.x}
              y={r.y}
              width={Math.max(2, r.w)}
              height={Math.max(2, r.h)}
              rx={card.kind === "group" ? 2 : 1}
            />
          );
        })}
        <rect
          className="canvas-minimap-viewport"
          x={vpRect.x}
          y={vpRect.y}
          width={Math.max(4, vpRect.w)}
          height={Math.max(4, vpRect.h)}
          rx={2}
        />
      </svg>
    </div>
  );
}
