import { expect, test } from "@playwright/test";
import {
  isCanvasModalOpen,
  pictureEntries,
  pictureMenuPlace,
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
    "|",
    "addScript",
    "picture",
    "videogen",
    "audiogen",
    "group",
    "|",
    "settings",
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

test("toolbarItems says why focus is off: no card is selected", () => {
  expect(button(toolbarItems(IDLE), "focus").reason).toBe("selection");
  expect(
    button(toolbarItems({ ...IDLE, selectedCount: 1 }), "focus").reason,
  ).toBeUndefined();
});

test("toolbarItems adds a separator and the delete button only for deletable selected cards", () => {
  expect(shape(toolbarItems(IDLE))).not.toContain("delete");
  // Cards are selected but none of them can be deleted: no delete button.
  expect(
    shape(toolbarItems({ ...IDLE, selectedCount: 2, deletableCount: 0 })),
  ).not.toContain("delete");
  const items = toolbarItems({ ...IDLE, selectedCount: 2, deletableCount: 1 });
  expect(shape(items).slice(-3)).toEqual(["settings", "|", "delete"]);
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
  expect(button(items, "picture").shortcut).toBeUndefined();
  expect(button(items, "settings").shortcut).toBeUndefined();
});

test("the 图片 button shows a transfer and stays usable; only importing waits", () => {
  const items = toolbarItems({ ...IDLE, busy: true });
  expect(button(items, "picture").enabled).toBe(true);
  expect(button(items, "picture").busy).toBe(true);
  expect(button(items, "group").enabled).toBe(true);
  expect(button(toolbarItems(IDLE), "picture").busy).toBeFalsy();
  const usable = (busy: boolean) =>
    pictureEntries(busy).map((e) => [e.id, e.enabled]);
  expect(usable(false)).toEqual([
    ["pick", true],
    ["import", true],
    ["imagegen", true],
    ["generate", true],
  ]);
  expect(usable(true)).toEqual([
    ["pick", true],
    ["import", false],
    ["imagegen", true],
    ["generate", true],
  ]);
});

test("pictureMenuPlace puts the menu above the bar, centred on its button and inside the stage", () => {
  const stage = { left: 72, top: 56, width: 900 };
  const at = (left: number, menu = { w: 300, h: 240 }) =>
    pictureMenuPlace({
      button: { left, width: 32 },
      barTop: 700,
      stage,
      menu,
    });
  expect(at(500)).toEqual({ left: 366, top: 452 });
  // Near either edge of the stage (a pushed or scrolled bar): kept inside.
  expect(at(80).left).toBe(80);
  expect(at(950).left).toBe(72 + 900 - 8 - 300);
  // Never above the stage.
  expect(at(500, { w: 300, h: 900 }).top).toBe(64);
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

/** The same bar with nothing selected and with delete in it. */
function both(stageWidth: number, contentWidth: number, zoomWidth = 247) {
  const at = (deleting: boolean) =>
    toolbarLayout({
      stageWidth,
      contentWidth,
      extra: 49,
      deleting,
      zoomWidth,
    })!;
  return { rest: at(false), selected: at(true) };
}

test("toolbarLayout does not move the bar when delete joins it", () => {
  // Wide, the program's own window, centred in the free space, and scrolling.
  for (const stage of [1600, 1224, 1208, 1184, 1100, 900, 844, 620]) {
    const { rest, selected } = both(stage, 544);
    expect(selected.left, `left at ${stage}`).toBe(rest.left);
    expect(rest.width, `width at ${stage}`).toBeLessThanOrEqual(selected.width);
    expect(rest.left + rest.width).toBeLessThanOrEqual(stage - 16 - 247 - 8);
    expect(selected.left + selected.width).toBeLessThanOrEqual(
      stage - 16 - 247 - 8,
    );
  }
});

test("toolbarLayout stays centred at rest where delete fits, a little nearer the zoom controls", () => {
  expect(both(1224, 544)).toEqual({
    rest: { left: 340, width: 544, scrolls: false },
    selected: { left: 340, width: 593, scrolls: false },
  });
  // Delete ends 8 from the zoom controls rather than push the bar off centre.
  expect(both(1184, 544).selected).toEqual({
    left: 320,
    width: 593,
    scrolls: false,
  });
  // Still narrower: the bar stands a little left of centre, selected or not.
  const { rest } = both(1164, 544);
  expect(rest.left).toBe(1164 - 16 - 247 - 8 - 593);
});

test("toolbarLayout scrolls only the bar with delete when only that does not fit", () => {
  // Free space is 571 wide: 544 fits, 593 does not.
  expect(both(862, 544)).toEqual({
    rest: { left: 16, width: 544, scrolls: false },
    selected: { left: 16, width: 571, scrolls: true },
  });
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

test("the hosted edition has no audio card to add, and the groups stay", () => {
  const kinds = shape(toolbarItems({ ...IDLE, hosted: true }));
  expect(kinds).toEqual(
    shape(toolbarItems(IDLE)).filter((k) => k !== "audiogen"),
  );
  expect(kinds).not.toContain("audiogen");
});
