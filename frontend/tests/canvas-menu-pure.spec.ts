// 画布: the rules of the canvas menu, tested without a window.
import { test, expect } from "@playwright/test";
import {
  addMenuItems,
  isBlankDoubleClick,
  isMenuKey,
  placeMenu,
} from "../src/canvas/menu";

test("the add menu has eight items in one order", () => {
  expect(addMenuItems().map((i) => i.kind)).toEqual([
    "script",
    "imagegen",
    "videogen",
    "audiogen",
    "pick",
    "import",
    "generate",
    "group",
  ]);
});

test("`kinds` leaves only those, in the menu's order; none is an empty menu", () => {
  expect(addMenuItems(["generate", "script"]).map((i) => i.kind)).toEqual([
    "script",
    "generate",
  ]);
  expect(addMenuItems([])).toEqual([]);
});

test("the Menu key and Shift+F10 open a menu, and nothing else does", () => {
  const key = (k: string, mods: Record<string, boolean> = {}) => ({
    key: k,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...mods,
  });
  expect(isMenuKey(key("ContextMenu"))).toBe(true);
  expect(isMenuKey(key("F10", { shiftKey: true }))).toBe(true);
  expect(isMenuKey(key("F10"))).toBe(false);
  expect(isMenuKey(key("F10", { shiftKey: true, ctrlKey: true }))).toBe(false);
  expect(isMenuKey(key("ContextMenu", { altKey: true }))).toBe(false);
  expect(isMenuKey(key("F9", { shiftKey: true }))).toBe(false);
});

test("the menu is at the point, or turned back from the window's edges", () => {
  const menu = { w: 200, h: 180 };
  const area = { w: 1000, h: 700 };
  expect(placeMenu({ x: 100, y: 100 }, menu, area)).toEqual({ x: 100, y: 100 });
  // Right and bottom edge: to the left of and above the point.
  expect(placeMenu({ x: 900, y: 650 }, menu, area)).toEqual({ x: 700, y: 470 });
  // Never outside, also for a point that is outside the window.
  expect(placeMenu({ x: -50, y: 2000 }, menu, area)).toEqual({ x: 8, y: 512 });
  // A window smaller than the menu: its top left corner stays in.
  expect(placeMenu({ x: 50, y: 50 }, menu, { w: 150, h: 100 })).toEqual({
    x: 8,
    y: 8,
  });
});

test("a double click is two presses on blank canvas, neither a drag", () => {
  const press = (x: number, blank = true) => ({ x, y: 10, blank });
  const end = { x: 10, y: 10 };
  expect(isBlankDoubleClick([press(10), press(10)], end)).toBe(true);
  expect(isBlankDoubleClick([press(10, false), press(10)], end)).toBe(false);
  expect(isBlankDoubleClick([press(10), press(10, false)], end)).toBe(false);
  expect(isBlankDoubleClick([press(10)], end)).toBe(false);
  // The second press was dragged away before it was let go.
  expect(isBlankDoubleClick([press(10), press(10)], { x: 30, y: 10 })).toBe(
    false,
  );
});

test("the hosted edition offers no audio card, on blank canvas or from a link", () => {
  expect(addMenuItems(undefined, true).map((i) => i.kind)).toEqual(
    addMenuItems()
      .map((i) => i.kind)
      .filter((k) => k !== "audiogen"),
  );
  expect(
    addMenuItems(["videogen", "audiogen"], true).map((i) => i.kind),
  ).toEqual(["videogen"]);
});
