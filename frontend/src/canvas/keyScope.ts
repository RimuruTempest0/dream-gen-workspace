// Whose keys and pastes these are: not the canvas's while something is being
// typed, or while a window is open over it.
import { isCanvasModalOpen } from "./toolbar";

/** The windows of the editor that are open (or drawn) over the canvas. */
export type CanvasWindows = {
  picker: boolean;
  conflict: boolean;
  asking: boolean;
  settings: boolean;
};

// A target that is no element (the document, the window) is not typing.
export const typing = (el: EventTarget | null) =>
  el instanceof Element &&
  !!el.closest("input, textarea, select, [contenteditable='true']");

export const hasOpenCanvasModal = (l: CanvasWindows) =>
  isCanvasModalOpen(
    l.picker || l.conflict || l.asking || l.settings,
    document.querySelectorAll(".ant-modal-wrap"),
  );
