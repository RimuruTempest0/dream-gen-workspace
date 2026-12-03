// Pure action-derivation and anchor-positioning helpers for the floating selection bar (0.9.11).
import type { CanvasCard, CanvasLink } from "../api";
import type { MessageKey } from "../i18n";
import { isCopyableCard } from "./clipboard";
import type { Rect, Size, View } from "./geometry";
import { linkBetween } from "./script";

export type SelectionBarActionId =
  | "generate"
  | "link"
  | "rename"
  | "ungroup"
  | "group"
  | "copy"
  | "delete";

export type SelectionBarIcon =
  | "generate"
  | "link"
  | "unlink"
  | "rename"
  | "ungroup"
  | "group"
  | "copy"
  | "delete";

export type SelectionBarAction = {
  id: SelectionBarActionId;
  labelKey: MessageKey;
  icon: SelectionBarIcon;
  danger?: boolean;
  active?: boolean;
};

export type SelectionBarPosition = {
  x: number;
  y: number;
  placement: "above" | "below";
};

export const SELECTION_BAR_GAP = 12;
export const SELECTION_BAR_MARGIN = 12;

const DELETE_ACTION: SelectionBarAction = {
  id: "delete",
  labelKey: "canvas.selectionBar.delete",
  icon: "delete",
  danger: true,
};

const COPY_ACTION: SelectionBarAction = {
  id: "copy",
  labelKey: "canvas.selectionBar.copy",
  icon: "copy",
};

/**
 * Derives the contextual action list for the current selection and existing links.
 */
export function deriveSelectionBarActions(
  selectedCards: ReadonlyArray<CanvasCard>,
  links: ReadonlyArray<CanvasLink>,
): SelectionBarAction[] {
  const count = selectedCards.length;
  if (count === 0) return [];

  if (count === 1) {
    const card = selectedCards[0];
    switch (card.kind) {
      case "image":
        return [
          {
            id: "generate",
            labelKey: "canvas.generateImage",
            icon: "generate",
          },
          COPY_ACTION,
          DELETE_ACTION,
        ];
      case "group":
        return [
          {
            id: "rename",
            labelKey: "canvas.selectionBar.rename",
            icon: "rename",
          },
          {
            id: "ungroup",
            labelKey: "canvas.selectionBar.ungroup",
            icon: "ungroup",
          },
        ];
      case "script":
        return [COPY_ACTION, DELETE_ACTION];
      case "shot":
      case "film":
        return [DELETE_ACTION];
    }
  }

  if (count === 2) {
    const spec = linkBetween(selectedCards[0], selectedCards[1]);
    if (spec) {
      const linked = links.some(
        (l) => l.from === spec.from && l.to === spec.to && l.role === spec.role,
      );
      return [
        {
          id: "link",
          labelKey: linked
            ? "canvas.link.remove"
            : spec.role === "character"
              ? "canvas.link.character"
              : "canvas.link.reference",
          icon: linked ? "unlink" : "link",
          active: linked,
        },
        DELETE_ACTION,
      ];
    }
  }

  const actions: SelectionBarAction[] = [];
  const hasGroup = selectedCards.some((c) => c.kind === "group");
  if (!hasGroup) {
    actions.push({
      id: "group",
      labelKey: "canvas.selectionBar.group",
      icon: "group",
    });
  }
  if (selectedCards.some(isCopyableCard)) {
    actions.push(COPY_ACTION);
  }
  actions.push(DELETE_ACTION);
  return actions;
}

function clamp(v: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(max, Math.max(min, v));
}

/**
 * Computes the stage-space top-left anchor `(x, y)` for the floating selection bar:
 * centered above the selection bounding box, flipping below when too close to the
 * top edge of the stage, and clamped inside the stage viewport.
 */
export function computeSelectionBarPosition(
  cards: ReadonlyArray<Rect>,
  view: View,
  stageSize: Size,
  barSize: Size,
  options?: { gap?: number; margin?: number; topSafe?: number },
): SelectionBarPosition | null {
  if (cards.length === 0 || stageSize.w <= 0 || stageSize.h <= 0) {
    return null;
  }

  const gap = options?.gap ?? SELECTION_BAR_GAP;
  const margin = options?.margin ?? SELECTION_BAR_MARGIN;
  const topSafe = options?.topSafe ?? margin;
  const k = view.k > 0 ? view.k : 1;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of cards) {
    if (c.x < minX) minX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.x + c.w > maxX) maxX = c.x + c.w;
    if (c.y + c.h > maxY) maxY = c.y + c.h;
  }

  const left = minX * k + view.x;
  const top = minY * k + view.y;
  const right = maxX * k + view.x;
  const bottom = maxY * k + view.y;
  const centerX = (left + right) / 2;

  const x = clamp(
    centerX - barSize.w / 2,
    margin,
    stageSize.w - margin - barSize.w,
  );

  const maxYStage = stageSize.h - margin - barSize.h;
  const aboveY = top - gap - barSize.h;
  const belowY = bottom + gap;

  if (aboveY >= topSafe) {
    return {
      x,
      y: clamp(aboveY, topSafe, maxYStage),
      placement: "above",
    };
  }

  if (belowY <= maxYStage) {
    return {
      x,
      y: clamp(belowY, topSafe, maxYStage),
      placement: "below",
    };
  }

  return {
    x,
    y: clamp(belowY, topSafe, maxYStage),
    placement: "below",
  };
}
