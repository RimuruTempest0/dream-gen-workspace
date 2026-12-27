// The rules of the canvas menu (right-click, double-click, Menu key), without a
// window: what the add menu offers, which keys open a menu, where it is drawn
// and what counts as a double press.
import type { MessageKey } from "../i18n";
import type { GenKind } from "./genDriver";
import { DRAG_SLOP } from "./geometry";

/** What the add menu can put on the canvas (a NewCard of useAddCards by its kind). */
export type AddKind =
  | "script"
  | GenKind
  | "pick"
  | "import"
  | "generate"
  | "group";

const ADD_ITEMS: ReadonlyArray<{
  kind: AddKind;
  labelKey: MessageKey;
  /** A second line that says what it does. */
  noteKey?: MessageKey;
}> = [
  { kind: "script", labelKey: "canvas.addScript" },
  { kind: "imagegen", labelKey: "canvas.make.imagegen" },
  { kind: "videogen", labelKey: "canvas.make.videogen" },
  { kind: "audiogen", labelKey: "canvas.make.audiogen" },
  { kind: "pick", labelKey: "canvas.add" },
  { kind: "import", labelKey: "canvas.import" },
  // The window of the 图片 menu's fourth entry, under the same name and words.
  {
    kind: "generate",
    labelKey: "canvas.picture.many",
    noteKey: "canvas.picture.manyNote",
  },
  { kind: "group", labelKey: "canvas.addGroup" },
];

/**
 * The add menu's items, in their one order; `kinds` leaves only those. The
 * hosted edition makes no audio.
 */
export function addMenuItems(kinds?: ReadonlyArray<AddKind>, hosted = false) {
  const all = hosted
    ? ADD_ITEMS.filter((i) => i.kind !== "audiogen")
    : ADD_ITEMS;
  return kinds ? all.filter((i) => kinds.includes(i.kind)) : all;
}

/** The Menu key, or Shift + F10. */
export function isMenuKey(e: {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}) {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  return e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey);
}

export const MENU_MARGIN = 8;

/**
 * The top left corner of the menu (window pixels): at the point; to the left of
 * it or above it when there is no room, and never outside the window.
 */
export function placeMenu(
  point: { x: number; y: number },
  menu: { w: number; h: number },
  area: { w: number; h: number },
  margin = MENU_MARGIN,
) {
  const axis = (at: number, size: number, room: number) => {
    const before = at + size + margin > room ? at - size : at;
    return Math.max(margin, Math.min(before, room - size - margin));
  };
  return {
    x: axis(point.x, menu.w, area.w),
    y: axis(point.y, menu.h, area.h),
  };
}

export type Press = { x: number; y: number; blank: boolean };

/** A double click opens the add menu: both presses on blank canvas, neither a drag. */
export function isBlankDoubleClick(
  presses: ReadonlyArray<Press>,
  end: { x: number; y: number },
) {
  const [first, second] = presses.slice(-2);
  return (
    !!second &&
    first.blank &&
    second.blank &&
    Math.hypot(end.x - second.x, end.y - second.y) < DRAG_SLOP
  );
}
