// Pure action-derivation and anchor-positioning helpers for the floating selection bar (0.9.11).
import type { CanvasCard, CanvasLink } from "../api";
import type { MessageKey } from "../i18n";
import { isCopyableCard } from "./clipboard";
import { genResults, inputLinkBetween } from "./gen";
import { boundsOf, type Rect, type Size, type View } from "./geometry";
import { linkBetween } from "./script";
import { firstViewOf, savableOf } from "./viewer";

export type SelectionBarActionId =
  | "view"
  | "save"
  | "place"
  | "generate"
  | "link"
  | "rename"
  | "ungroup"
  | "group"
  | "copy"
  | "delete";

export type SelectionBarIcon =
  | "view"
  | "save"
  | "place"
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
  /** The words are on the button, not only in its tooltip. */
  words?: boolean;
  /** Why it cannot be used now; it stays in the Tab order and says so. */
  offKey?: MessageKey;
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

const GROUP_ACTION: SelectionBarAction = {
  id: "group",
  labelKey: "canvas.selectionBar.group",
  icon: "group",
};

const COPY_ACTION: SelectionBarAction = {
  id: "copy",
  labelKey: "canvas.selectionBar.copy",
  icon: "copy",
};

const VIEW_ACTION: SelectionBarAction = {
  id: "view",
  labelKey: "canvas.viewer.view",
  icon: "view",
  words: true,
};

const SAVE_ACTION: SelectionBarAction = {
  id: "save",
  labelKey: "canvas.viewer.save",
  icon: "save",
  words: true,
};

/** 放到画布上 (0.9.18): an image card of an 出图卡片's picture, beside it. */
const PLACE_ACTION: SelectionBarAction = {
  id: "place",
  labelKey: "canvas.make.place",
  icon: "place",
};

/** 看大图 and 保存到电脑 for one card (0.9.16; see viewer.ts). */
function pictureActions(card: CanvasCard): SelectionBarAction[] {
  if (!firstViewOf(card))
    return [{ ...VIEW_ACTION, offKey: "canvas.viewer.none" }];
  return savableOf(card) ? [VIEW_ACTION, SAVE_ACTION] : [VIEW_ACTION];
}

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
          ...pictureActions(card),
          {
            id: "generate",
            // It opens the window of the 图片 menu's fourth entry: one name.
            labelKey: "canvas.picture.many",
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
        return [...pictureActions(card), DELETE_ACTION];
      case "film":
        return [DELETE_ACTION];
      case "imagegen":
        return [
          ...(genResults(card).length
            ? [VIEW_ACTION, SAVE_ACTION, PLACE_ACTION]
            : []),
          COPY_ACTION,
          DELETE_ACTION,
        ];
      case "videogen":
      case "audiogen":
        return [
          ...(genResults(card).length ? [SAVE_ACTION] : []),
          COPY_ACTION,
          DELETE_ACTION,
        ];
    }
  }

  if (count === 2) {
    const spec = linkBetween(selectedCards[0], selectedCards[1]);
    if (spec) {
      // (Two 出图卡片 may be linked either way round.)
      const linked =
        spec.role === "input"
          ? !!inputLinkBetween(links, spec.from, spec.to)
          : links.some(
              (l) =>
                l.from === spec.from &&
                l.to === spec.to &&
                l.role === spec.role,
            );
      return [
        {
          id: "link",
          labelKey: linked
            ? "canvas.link.remove"
            : spec.role === "character"
              ? "canvas.link.character"
              : spec.role === "reference"
                ? "canvas.link.reference"
                : "canvas.link.input",
          icon: linked ? "unlink" : "link",
          active: linked,
        },
        GROUP_ACTION,
        COPY_ACTION,
        DELETE_ACTION,
      ];
    }
  }

  const actions: SelectionBarAction[] = [];
  const hasGroup = selectedCards.some((c) => c.kind === "group");
  if (!hasGroup) {
    actions.push(GROUP_ACTION);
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
  const b = boundsOf(cards);
  if (!b || stageSize.w <= 0 || stageSize.h <= 0) {
    return null;
  }

  const gap = options?.gap ?? SELECTION_BAR_GAP;
  const margin = options?.margin ?? SELECTION_BAR_MARGIN;
  const topSafe = options?.topSafe ?? margin;
  const k = view.k > 0 ? view.k : 1;

  const left = b.x * k + view.x;
  const top = b.y * k + view.y;
  const right = (b.x + b.w) * k + view.x;
  const bottom = (b.y + b.h) * k + view.y;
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

  return {
    x,
    y: clamp(belowY, topSafe, maxYStage),
    placement: "below",
  };
}
