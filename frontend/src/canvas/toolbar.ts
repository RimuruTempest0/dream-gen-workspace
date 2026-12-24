// Pure helpers for the bottom floating canvas toolbar (its items and layout)
// and the pointer mode.

export type PointerMode = "hand" | "select";

export type ToolbarButtonId =
  | "mode"
  | "undo"
  | "redo"
  | "focus"
  | "arrange"
  | "import"
  | "addScript"
  | "pick"
  | "imagegen"
  | "videogen"
  | "audiogen"
  | "generate"
  | "group"
  | "settings"
  | "assist"
  | "delete";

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
  /** The AI 协作 panel is open. */
  assistOpen?: boolean;
};

export type ToolbarButton = {
  kind: "button";
  id: ToolbarButtonId;
  enabled: boolean;
  /** Set for the toggles only: true while box select is on, or the panel open. */
  pressed?: boolean;
  danger?: boolean;
  /** The import button while a transfer is under way: it shows it. */
  busy?: boolean;
  /** Why the button is off, said with it. */
  reason?: ToolbarState["arrangeBlocked"];
  /** The delete button: how many cards it takes. */
  count?: number;
  /** The key shown (faint) after the name in the tooltip. */
  shortcut?: string;
};

export type ToolbarItem = ToolbarButton | { kind: "separator"; id: string };

/**
 * The buttons and separators of the bottom toolbar, in the order they are
 * drawn: mode, history, focus, tidy and import; then what to add; then settings
 * and the AI 协作 panel; and the delete button last, only while there is something
 * to delete.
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
    button("focus", state.selectedCount > 0),
    button("arrange", !state.arrangeBlocked, { reason: state.arrangeBlocked }),
    button("import", !state.busy, { busy: state.busy }),
    separator("add"),
    button("addScript"),
    button("pick"),
    button("imagegen"),
    button("videogen"),
    button("audiogen"),
    button("generate"),
    button("group", true, { shortcut: "Ctrl+G" }),
    separator("settings"),
    button("settings"),
    button("assist", true, { pressed: !!state.assistOpen }),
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

export type ToolbarLayoutInput = {
  stageWidth: number;
  /** The width all the buttons need on one row (borders included). */
  contentWidth: number;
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

/**
 * Places the bar: centered on the stage when that leaves the zoom controls
 * clear; else centered in the free space to their left; and when even that is
 * too narrow, as wide as the free space, scrolling sideways. Null until the
 * stage and the bar have been measured.
 */
export function toolbarLayout({
  stageWidth,
  contentWidth,
  zoomWidth,
  margin = 16,
  gap = 12,
}: ToolbarLayoutInput): ToolbarLayout | null {
  if (stageWidth <= 0 || contentWidth <= 0) return null;
  const freeLeft = margin;
  const freeRight = stageWidth - margin - zoomWidth - gap;
  const freeWidth = Math.max(0, Math.floor(freeRight - freeLeft));
  const widest = Math.floor(2 * (freeRight - stageWidth / 2));
  if (contentWidth <= widest) {
    return {
      left: Math.round((stageWidth - contentWidth) / 2),
      width: contentWidth,
      scrolls: false,
    };
  }
  if (contentWidth <= freeWidth) {
    return {
      left: Math.round(freeLeft + (freeWidth - contentWidth) / 2),
      width: contentWidth,
      scrolls: false,
    };
  }
  return { left: freeLeft, width: freeWidth, scrolls: true };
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
