import { expect, test } from "@playwright/test";
import {
  isCanvasModalOpen,
  resolveBlankPointerAction,
  resolvePointerShortcut,
  toolbarItems,
  toolbarLayout,
  type ToolbarButtonId,
  type ToolbarItem,
  type ToolbarState,
} from "../src/canvas/toolbar";

const IDLE: ToolbarState = {
  mode: "hand",
  canUndo: false,
  canRedo: false,
  selectedCount: 0,
  deletableCount: 0,
  busy: false,
};

/** The item list as one word per entry: the id of a button, "|" for a separator. */
function shape(items: ToolbarItem[]) {
  return items.map((i) => (i.kind === "separator" ? "|" : i.id));
}
function button(items: ToolbarItem[], id: ToolbarButtonId) {
  const found = items.find((i) => i.kind === "button" && i.id === id);
  if (!found || found.kind !== "button") throw new Error("no button " + id);
  return found;
}

test("toolbarItems lists the groups in their fixed order", () => {
  expect(shape(toolbarItems(IDLE))).toEqual([
    "mode",
    "undo",
    "redo",
    "focus",
    "arrange",
    "import",
    "|",
    "addScript",
    "pick",
    "imagegen",
    "videogen",
    "audiogen",
    "generate",
    "group",
    "|",
    "settings",
    "assist",
  ]);
});

test("toolbarItems has no fit-all button (the zoom controls keep it)", () => {
  const all = toolbarItems({ ...IDLE, selectedCount: 2, deletableCount: 2 });
  expect(shape(all)).not.toContain("fit");
});

test("toolbarItems makes focus available only with a selection", () => {
  expect(button(toolbarItems(IDLE), "focus").enabled).toBe(false);
  expect(
    button(toolbarItems({ ...IDLE, selectedCount: 1 }), "focus").enabled,
  ).toBe(true);
});

test("toolbarItems adds a separator and the delete button only for deletable selected cards", () => {
  expect(shape(toolbarItems(IDLE))).not.toContain("delete");
  // Cards are selected but none of them can be deleted: no delete button.
  expect(
    shape(toolbarItems({ ...IDLE, selectedCount: 2, deletableCount: 0 })),
  ).not.toContain("delete");
  const items = toolbarItems({ ...IDLE, selectedCount: 2, deletableCount: 1 });
  expect(shape(items).slice(-3)).toEqual(["assist", "|", "delete"]);
  const del = button(items, "delete");
  expect(del.danger).toBe(true);
  expect(del.enabled).toBe(true);
});

test("toolbarItems follows the undo and redo history", () => {
  const idle = toolbarItems(IDLE);
  expect(button(idle, "undo").enabled).toBe(false);
  expect(button(idle, "redo").enabled).toBe(false);
  const undoOnly = toolbarItems({ ...IDLE, canUndo: true });
  expect(button(undoOnly, "undo").enabled).toBe(true);
  expect(button(undoOnly, "redo").enabled).toBe(false);
  const redoOnly = toolbarItems({ ...IDLE, canRedo: true });
  expect(button(redoOnly, "undo").enabled).toBe(false);
  expect(button(redoOnly, "redo").enabled).toBe(true);
});

test("toolbarItems shows the pointer mode as a pressed toggle that offers the other mode key", () => {
  const hand = button(toolbarItems(IDLE), "mode");
  expect(hand.pressed).toBe(false);
  expect(hand.shortcut).toBe("V");
  const select = button(toolbarItems({ ...IDLE, mode: "select" }), "mode");
  expect(select.pressed).toBe(true);
  expect(select.shortcut).toBe("H");
  expect(button(toolbarItems(IDLE), "undo").pressed).toBeUndefined();
});

test("toolbarItems carries the keyboard shortcut shown in the tooltip", () => {
  const items = toolbarItems({ ...IDLE, selectedCount: 1, deletableCount: 1 });
  expect(button(items, "undo").shortcut).toBe("Ctrl+Z");
  expect(button(items, "redo").shortcut).toBe("Ctrl+Y");
  expect(button(items, "group").shortcut).toBe("Ctrl+G");
  expect(button(items, "delete").shortcut).toBe("Delete");
  expect(button(items, "generate").shortcut).toBeUndefined();
  expect(button(items, "settings").shortcut).toBeUndefined();
});

test("toolbarItems disables import (and marks it busy) while a transfer is under way", () => {
  const items = toolbarItems({ ...IDLE, busy: true });
  expect(button(items, "import").enabled).toBe(false);
  expect(button(items, "import").busy).toBe(true);
  expect(button(items, "group").enabled).toBe(true);
  expect(button(toolbarItems(IDLE), "import").enabled).toBe(true);
  expect(button(toolbarItems(IDLE), "import").busy).toBeFalsy();
});

test("toolbarItems tells the delete button how many cards it takes", () => {
  const items = toolbarItems({ ...IDLE, selectedCount: 3, deletableCount: 3 });
  expect(button(items, "delete").count).toBe(3);
});

// The zoom controls sit bottom right: 210 wide, 16 from the edge, 12 apart.
test("toolbarLayout centers on the stage when there is plenty of room", () => {
  expect(
    toolbarLayout({ stageWidth: 1200, contentWidth: 450, zoomWidth: 210 }),
  ).toEqual({ left: 375, width: 450, scrolls: false });
});

test("toolbarLayout centers in the free space left of the zoom controls when the stage center is too close", () => {
  // Free space is 16..562; centered on the stage the bar would end at 625.
  const layout = toolbarLayout({
    stageWidth: 800,
    contentWidth: 450,
    zoomWidth: 210,
  });
  expect(layout).toEqual({ left: 64, width: 450, scrolls: false });
  expect((layout?.left ?? 0) + (layout?.width ?? 0)).toBeLessThanOrEqual(
    800 - 16 - 210 - 12,
  );
});

test("toolbarLayout shrinks to the free width and scrolls when the content does not fit", () => {
  const layout = toolbarLayout({
    stageWidth: 620,
    contentWidth: 450,
    zoomWidth: 210,
  });
  expect(layout).toEqual({ left: 16, width: 366, scrolls: true });
  expect((layout?.left ?? 0) + (layout?.width ?? 0)).toBeLessThanOrEqual(
    620 - 16 - 210 - 12,
  );
});

test("toolbarLayout gives no layout before the stage and the bar are measured", () => {
  expect(
    toolbarLayout({ stageWidth: 0, contentWidth: 450, zoomWidth: 210 }),
  ).toBeNull();
  expect(
    toolbarLayout({ stageWidth: 800, contentWidth: 0, zoomWidth: 210 }),
  ).toBeNull();
});

test("resolveBlankPointerAction defaults to pan in hand mode and box in select mode", () => {
  expect(
    resolveBlankPointerAction({
      pointerMode: "hand",
      shiftKey: false,
      spaceHeld: false,
      middleButton: false,
    }),
  ).toEqual({ kind: "pan", replaceSelection: false });

  expect(
    resolveBlankPointerAction({
      pointerMode: "hand",
      shiftKey: true,
      spaceHeld: false,
      middleButton: false,
    }),
  ).toEqual({ kind: "box", replaceSelection: false });

  expect(
    resolveBlankPointerAction({
      pointerMode: "select",
      shiftKey: false,
      spaceHeld: false,
      middleButton: false,
    }),
  ).toEqual({ kind: "box", replaceSelection: true });

  expect(
    resolveBlankPointerAction({
      pointerMode: "select",
      shiftKey: true,
      spaceHeld: false,
      middleButton: false,
    }),
  ).toEqual({ kind: "box", replaceSelection: false });
});

test("resolveBlankPointerAction always pans with Space or middle mouse button", () => {
  expect(
    resolveBlankPointerAction({
      pointerMode: "select",
      shiftKey: false,
      spaceHeld: true,
      middleButton: false,
    }),
  ).toEqual({ kind: "pan", replaceSelection: false });

  expect(
    resolveBlankPointerAction({
      pointerMode: "select",
      shiftKey: true,
      spaceHeld: false,
      middleButton: true,
    }),
  ).toEqual({ kind: "pan", replaceSelection: false });
});

test("resolvePointerShortcut maps H and V only when unmodified and not editing or in modal", () => {
  expect(
    resolvePointerShortcut({
      key: "h",
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      editing: false,
      modalOpen: false,
    }),
  ).toBe("hand");

  expect(
    resolvePointerShortcut({
      key: "V",
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      editing: false,
      modalOpen: false,
    }),
  ).toBe("select");

  expect(
    resolvePointerShortcut({
      key: "v",
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      editing: false,
      modalOpen: false,
    }),
  ).toBeNull();

  expect(
    resolvePointerShortcut({
      key: "h",
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      editing: true,
      modalOpen: false,
    }),
  ).toBeNull();

  expect(
    resolvePointerShortcut({
      key: "v",
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      editing: false,
      modalOpen: true,
    }),
  ).toBeNull();
});

test("isCanvasModalOpen ignores hidden Ant Design modal wrappers left in DOM", () => {
  const hiddenWrap = { display: "none" } as unknown as Element;
  const visibleWrap = { display: "block" } as unknown as Element;
  const getDisplay = (el: Element) =>
    (el as unknown as { display: string }).display;

  expect(isCanvasModalOpen(false, [hiddenWrap], getDisplay)).toBe(false);
  expect(isCanvasModalOpen(false, [hiddenWrap, visibleWrap], getDisplay)).toBe(
    true,
  );
  expect(isCanvasModalOpen(true, [hiddenWrap], getDisplay)).toBe(true);
});

test("toolbarItems turns 整理画布 off with its reason while it cannot run", () => {
  expect(button(toolbarItems(IDLE), "arrange").enabled).toBe(true);
  for (const why of ["editing", "autopilot"] as const) {
    const off = button(
      toolbarItems({ ...IDLE, arrangeBlocked: why }),
      "arrange",
    );
    expect(off.enabled).toBe(false);
    expect(off.reason).toBe(why);
  }
});
