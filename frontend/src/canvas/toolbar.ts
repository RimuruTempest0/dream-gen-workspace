// Pure helpers for the bottom floating canvas toolbar layout and pointer mode.

export type PointerMode = "hand" | "select";

export type ToolbarLayoutInput = {
  stageWidth: number;
  toolbarWidth: number;
  zoomWidth: number;
  margin?: number;
  gap?: number;
};

export type ToolbarLayout =
  | { mode: "centered"; compact: false }
  | { mode: "left"; left: number; maxWidth: number; compact: boolean };

/**
 * Computes whether the bottom floating toolbar can sit centered or must shift
 * left to stay clear of the bottom-right ZoomControls.
 */
export function toolbarLayout({
  stageWidth,
  toolbarWidth,
  zoomWidth,
  margin = 16,
  gap = 12,
}: ToolbarLayoutInput): ToolbarLayout {
  if (stageWidth <= 0 || toolbarWidth <= 0) {
    return { mode: "centered", compact: false };
  }
  const zoomLeft = stageWidth - margin - zoomWidth;
  const centeredRight = (stageWidth + toolbarWidth) / 2;
  if (centeredRight <= zoomLeft - gap) {
    return { mode: "centered", compact: false };
  }
  const maxWidth = Math.max(0, Math.floor(zoomLeft - gap - margin));
  return {
    mode: "left",
    left: margin,
    maxWidth,
    compact: toolbarWidth > maxWidth,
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
