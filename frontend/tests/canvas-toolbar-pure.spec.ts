import { expect, test } from "@playwright/test";
import {
  isCanvasModalOpen,
  resolveBlankPointerAction,
  resolvePointerShortcut,
  toolbarLayout,
} from "../src/canvas/toolbar";

test("toolbarLayout centers when there is plenty of room", () => {
  const layout = toolbarLayout({
    stageWidth: 1200,
    toolbarWidth: 420,
    zoomWidth: 210,
  });
  expect(layout.mode).toBe("centered");
  expect(layout.compact).toBe(false);
});

test("toolbarLayout shifts left to avoid ZoomControls on narrow stages", () => {
  // Stage 700, zoom 210 + margin 16 => zoomLeft = 474.
  // Centered 420 => right edge = 350 + 210 = 560 > 474 - 12 (462).
  const layout = toolbarLayout({
    stageWidth: 700,
    toolbarWidth: 420,
    zoomWidth: 210,
  });
  expect(layout.mode).toBe("left");
  if (layout.mode === "left") {
    expect(layout.left).toBe(16);
    expect(layout.maxWidth).toBe(446); // 700 - 16 - 210 - 12 - 16
  }
  expect(layout.compact).toBe(false);
});

test("toolbarLayout enables compact mode when available width is smaller than toolbarWidth", () => {
  const layout = toolbarLayout({
    stageWidth: 620,
    toolbarWidth: 420,
    zoomWidth: 210,
  });
  expect(layout.mode).toBe("left");
  if (layout.mode === "left") {
    expect(layout.maxWidth).toBe(366);
  }
  expect(layout.compact).toBe(true);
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
