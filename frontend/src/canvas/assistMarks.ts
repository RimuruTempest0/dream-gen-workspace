// What the 协作助手 may do with the canvas's own buttons (0.9.18, spec §5.2; read
// by assist/controls.ts). Person: only the person may press it (it deletes,
// writes a file or the clipboard). Skip: not shown to the assistant at all (it
// has a tool of its own, or the button would change the person's selection,
// focus or pointer mode). Add: pressed through the page, so that the selection
// stays as it is. Pure.
import type { AddKind } from "./menu";
import type { SelectionBarActionId } from "./selectionBar";
import type { PictureEntryId, ToolbarButtonId } from "./toolbar";

export type AssistMark =
  | { "data-assist-person": true }
  | { "data-assist-skip": true }
  | { "data-assist-add": "pick" };

const person: AssistMark = { "data-assist-person": true };
const skip: AssistMark = { "data-assist-skip": true };

export const TOOLBAR_MARKS: Partial<Record<ToolbarButtonId, AssistMark>> = {
  mode: skip,
  // They would take back, or move, what the person is working on.
  undo: skip,
  redo: skip,
  arrange: skip,
  // It moves the view.
  focus: skip,
  addScript: skip,
  videogen: skip,
  audiogen: skip,
  group: skip,
  delete: person,
};

/** The entries of the toolbar's 图片 menu. The button that opens it, and 一次
 * 生成多张 (a window with its own paid button), are the assistant's to press. */
export const PICTURE_MARKS: Partial<Record<PictureEntryId, AssistMark>> = {
  pick: { "data-assist-add": "pick" },
  import: person,
  imagegen: skip,
};

/** The selection bar, and the right-click menu of a card. */
export const ACTION_MARKS: Partial<Record<SelectionBarActionId, AssistMark>> = {
  delete: person,
  ungroup: person,
  save: person,
  copy: person,
  group: skip,
  rename: skip,
};

/** A line under a menu entry's name: what it does, or why it is off. It is not
 * part of the name the assistant reads and says (assist/controls.ts tells it as
 * the entry's state). */
export const noteMark = (says: "about" | "off") => ({
  "data-assist-note": says,
});

/** The add menu: what it adds is selected, which the assistant leaves alone. */
export const ADD_MARKS: Partial<Record<AddKind, AssistMark>> = {
  script: skip,
  imagegen: skip,
  videogen: skip,
  audiogen: skip,
  pick: skip,
  import: person,
  group: skip,
};
