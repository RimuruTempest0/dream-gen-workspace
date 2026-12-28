// Pure helpers for the bottom floating canvas toolbar (its items and layout)
// and the pointer mode.

export type PointerMode = "hand" | "select";

export type ToolbarButtonId =
  | "mode"
  | "undo"
  | "redo"
  | "focus"
  | "arrange"
  | "addScript"
  | "picture"
  | "videogen"
  | "audiogen"
  | "group"
  | "settings"
  | "delete";

/** The ways to put pictures on the canvas: the 图片 button's menu. */
export type PictureEntryId = "pick" | "import" | "imagegen" | "generate";

/** What the bar asks the page to do (图片 itself only opens its menu). */
export type ToolbarAction =
  | Exclude<ToolbarButtonId, "picture">
  | PictureEntryId;

export type ToolbarState = {
  mode: PointerMode;
  canUndo: boolean;
  canRedo: boolean;
  selectedCount: number;
  /** How many of the selected cards a delete would take. */
  deletableCount: number;
  /** An import or another transfer is under way. */
  busy: boolean;
  /** Why 整理画布 cannot run now (none: it can). */
  arrangeBlocked?: "empty" | "editing" | "autopilot";
  /** The hosted edition: it makes no audio. */
  hosted?: boolean;
};

export type ToolbarButton = {
  kind: "button";
  id: ToolbarButtonId;
  enabled: boolean;
  /** Set for the toggles only: true while box select is on. */
  pressed?: boolean;
  danger?: boolean;
  /** The 图片 button while a transfer is under way: it shows it. */
  busy?: boolean;
  /** Why the button is off, said with it ("selection": no card is selected). */
  reason?: ToolbarState["arrangeBlocked"] | "selection";
  /** The delete button: how many cards it takes. */
  count?: number;
  /** The key shown (faint) after the name in the tooltip. */
  shortcut?: string;
};

export type ToolbarItem = ToolbarButton | { kind: "separator"; id: string };

/**
 * The buttons and separators of the bottom toolbar, in the order they are
 * drawn: mode, history, focus and tidy; then what to add; then settings; and the
 * delete button last, only while there is something to delete.
 */
export function toolbarItems(state: ToolbarState): ToolbarItem[] {
  const button = (
    id: ToolbarButtonId,
    enabled = true,
    extra: Partial<ToolbarButton> = {},
  ): ToolbarItem => ({ kind: "button", id, enabled, ...extra });
  const separator = (id: string): ToolbarItem => ({ kind: "separator", id });
  const items: ToolbarItem[] = [
    button("mode", true, {
      pressed: state.mode === "select",
      // The key that switches to the other mode.
      shortcut: state.mode === "hand" ? "V" : "H",
    }),
    button("undo", state.canUndo, { shortcut: "Ctrl+Z" }),
    button("redo", state.canRedo, { shortcut: "Ctrl+Y" }),
    button("focus", state.selectedCount > 0, {
      reason: state.selectedCount > 0 ? undefined : "selection",
    }),
    button("arrange", !state.arrangeBlocked, { reason: state.arrangeBlocked }),
    separator("add"),
    button("addScript"),
    // Never off: only one entry of its menu waits for a transfer.
    button("picture", true, { busy: state.busy }),
    button("videogen"),
    ...(state.hosted ? [] : [button("audiogen")]),
    button("group", true, { shortcut: "Ctrl+G" }),
    separator("settings"),
    button("settings"),
  ];
  if (state.deletableCount > 0) {
    items.push(
      separator("delete"),
      button("delete", true, {
        danger: true,
        count: state.deletableCount,
        shortcut: "Delete",
      }),
    );
  }
  return items;
}

/** The entries of the 图片 menu in their one order; importing waits its turn. */
export function pictureEntries(busy: boolean) {
  const ids: PictureEntryId[] = ["pick", "import", "imagegen", "generate"];
  return ids.map((id) => ({ id, enabled: !(busy && id === "import") }));
}

/**
 * Where the 图片 menu goes (window pixels): above the bar, centred on its button,
 * and inside the stage however far the bar is pushed or scrolled.
 */
export function pictureMenuPlace({
  button,
  barTop,
  stage,
  menu,
  gap = 8,
  margin = 8,
}: {
  button: { left: number; width: number };
  barTop: number;
  stage: { left: number; top: number; width: number };
  menu: { w: number; h: number };
  gap?: number;
  margin?: number;
}) {
  const centred = button.left + button.width / 2 - menu.w / 2;
  const last = stage.left + stage.width - margin - menu.w;
  return {
    left: Math.round(Math.max(stage.left + margin, Math.min(centred, last))),
    top: Math.round(Math.max(stage.top + margin, barTop - gap - menu.h)),
  };
}

export type ToolbarLayoutInput = {
  stageWidth: number;
  /** The width all the buttons but delete need on one row (borders included). */
  contentWidth: number;
  /** What the delete button and its separator add while something is selected. */
  extra?: number;
  /** The delete button is in the bar now. */
  deleting?: boolean;
  /** The zoom controls in the bottom right corner. */
  zoomWidth: number;
  margin?: number;
  gap?: number;
};

export type ToolbarLayout = {
  left: number;
  width: number;
  /** The buttons do not all fit: the bar scrolls sideways. */
  scrolls: boolean;
};

/** The nearest the bar with delete may come to the zoom controls rather than leave the middle. */
const SNUG = 8;

/**
 * Places the bar. Its left edge never depends on the selection: the room delete
 * needs is kept for it, and the button joins at the right end. Centered on the
 * stage when that leaves the zoom controls clear (moved left by no more than
 * delete needs); else centered in the free space to their left; and when even
 * that is too narrow, as wide as the free space, scrolling sideways. Null until
 * the stage and the bar have been measured.
 */
export function toolbarLayout({
  stageWidth,
  contentWidth,
  extra = 0,
  deleting = false,
  zoomWidth,
  margin = 16,
  gap = 12,
}: ToolbarLayoutInput): ToolbarLayout | null {
  if (stageWidth <= 0 || contentWidth <= 0) return null;
  const width = contentWidth + (deleting ? extra : 0);
  // With delete, selected or not.
  const full = contentWidth + extra;
  const freeLeft = margin;
  const freeRight = stageWidth - margin - zoomWidth - gap;
  const freeWidth = Math.max(0, Math.floor(freeRight - freeLeft));
  const widest = Math.floor(2 * (freeRight - stageWidth / 2));
  if (contentWidth <= widest) {
    const left = Math.min(
      Math.round((stageWidth - contentWidth) / 2),
      Math.floor(freeRight + gap - Math.min(gap, SNUG) - full),
    );
    if (left >= freeLeft) return { left, width, scrolls: false };
  }
  if (full <= freeWidth) {
    return {
      left: Math.round(freeLeft + (freeWidth - full) / 2),
      width,
      scrolls: false,
    };
  }
  return {
    left: freeLeft,
    width: Math.min(width, freeWidth),
    scrolls: width > freeWidth,
  };
}

export type BlankPointerInput = {
  pointerMode: PointerMode;
  shiftKey: boolean;
  spaceHeld: boolean;
  middleButton: boolean;
};

export type BlankPointerAction = {
  kind: "pan" | "box";
  replaceSelection: boolean;
};

/**
 * Resolves what dragging or clicking on empty canvas space does for the active
 * pointer mode and modifier keys.
 */
export function resolveBlankPointerAction({
  pointerMode,
  shiftKey,
  spaceHeld,
  middleButton,
}: BlankPointerInput): BlankPointerAction {
  if (middleButton || spaceHeld) {
    return { kind: "pan", replaceSelection: false };
  }
  if (pointerMode === "select") {
    return { kind: "box", replaceSelection: !shiftKey };
  }
  if (shiftKey) {
    return { kind: "box", replaceSelection: false };
  }
  return { kind: "pan", replaceSelection: false };
}

export type PointerShortcutInput = {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  editing: boolean;
  modalOpen: boolean;
};

/**
 * Maps H / V shortcuts to pointer mode changes when no modifier is held and
 * neither text editing nor a modal dialog is active.
 */
export function resolvePointerShortcut({
  key,
  ctrlKey,
  metaKey,
  altKey,
  editing,
  modalOpen,
}: PointerShortcutInput): PointerMode | null {
  if (ctrlKey || metaKey || altKey || editing || modalOpen) return null;
  const lower = key.toLowerCase();
  if (lower === "h") return "hand";
  if (lower === "v") return "select";
  return null;
}

/**
 * Returns true when any React modal flag is active or any `.ant-modal-wrap`
 * element is visible in the DOM (Ant Design keeps closed modals mounted with
 * `display: none` unless `destroyOnHidden` is set).
 */
export function isCanvasModalOpen(
  reactOpen: boolean,
  modalWraps: Iterable<Element>,
  getDisplay: (el: Element) => string = (el) => getComputedStyle(el).display,
): boolean {
  if (reactOpen) return true;
  for (const el of modalWraps) {
    if (getDisplay(el) !== "none") return true;
  }
  return false;
}
