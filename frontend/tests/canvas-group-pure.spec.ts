import { expect, test } from "@playwright/test";
import type { CanvasCard, CanvasLink } from "../src/api";
import {
  GROUP_PAD,
  GROUP_TITLE_H,
  GROUP_TITLE_MAX,
  boundsForGroup,
  dissolveGroups,
  isCenterInGroup,
  membersOfGroup,
  normalizeGroupTitle,
  resizeGroupFromCorner,
  resolveGroupAction,
} from "../src/canvas/group";

const img = (
  id: string,
  x: number,
  y: number,
  w = 200,
  h = 100,
): CanvasCard => ({
  id,
  kind: "image",
  x,
  y,
  w,
  h,
  assetID: `a-${id}`,
});

const grp = (
  id: string,
  x: number,
  y: number,
  w = 400,
  h = 300,
  title?: string,
): CanvasCard => ({
  id,
  kind: "group",
  x,
  y,
  w,
  h,
  ...(title !== undefined ? { title } : {}),
});

test("isCenterInGroup checks card center point against group bounds", () => {
  const group = { x: 100, y: 100, w: 300, h: 200 }; // x: [100, 400], y: [100, 300]
  // Center at (150, 150) -> inside, even though top-left is outside
  expect(isCenterInGroup({ x: 50, y: 50, w: 200, h: 200 }, group)).toBe(true);
  // Center at (100, 100) -> on boundary, included
  expect(isCenterInGroup({ x: 50, y: 50, w: 100, h: 100 }, group)).toBe(true);
  // Center at (99, 150) -> outside
  expect(isCenterInGroup({ x: 49, y: 100, w: 100, h: 100 }, group)).toBe(false);
  // Center at (401, 200) -> outside
  expect(isCenterInGroup({ x: 351, y: 150, w: 100, h: 100 }, group)).toBe(
    false,
  );
});

test("membersOfGroup filters out nested groups and only includes non-group cards whose centers are inside", () => {
  const gOuter = grp("g-outer", 0, 0, 500, 400);
  const gInner = grp("g-inner", 50, 50, 200, 200);
  const cIn = img("c-in", 100, 100, 100, 100); // center (150, 150) -> inside
  const cEdgeOut = img("c-out", 460, 100, 100, 100); // center (510, 150) -> outside
  const members = membersOfGroup([gOuter, gInner, cIn, cEdgeOut], gOuter);
  expect(members.map((m) => m.id)).toEqual(["c-in"]);
});

test("boundsForGroup wraps non-group cards with titlebar height and padding", () => {
  const c1 = img("c1", 100, 200, 150, 100); // right 250, bottom 300
  const c2 = img("c2", 300, 150, 100, 200); // right 400, bottom 350
  const gOther = grp("g1", -500, -500, 900, 900);
  const rect = boundsForGroup([c1, c2, gOther]);
  expect(rect).toEqual({
    x: 100 - GROUP_PAD,
    y: 150 - GROUP_PAD - GROUP_TITLE_H,
    w: 400 - 100 + GROUP_PAD * 2,
    h: 350 - 150 + GROUP_PAD * 2 + GROUP_TITLE_H,
  });
  expect(boundsForGroup([gOther])).toBeNull();
});

test("resolveGroupAction handles empty selection, non-group selection, and group-only selection", () => {
  const c1 = img("c1", 10, 20, 100, 80);
  const g1 = grp("g1", 0, 0, 300, 200);
  const cards = [c1, g1];

  expect(resolveGroupAction(cards, new Set())).toEqual({ kind: "empty" });
  expect(resolveGroupAction(cards, new Set(["g1"]))).toEqual({
    kind: "only-groups",
  });
  const wrap = resolveGroupAction(cards, new Set(["c1", "g1"]));
  expect(wrap.kind).toBe("wrap");
  if (wrap.kind === "wrap") {
    expect(wrap.members.map((m) => m.id)).toEqual(["c1"]);
    expect(wrap.rect).toEqual({
      x: 10 - GROUP_PAD,
      y: 20 - GROUP_PAD - GROUP_TITLE_H,
      w: 100 + GROUP_PAD * 2,
      h: 80 + GROUP_PAD * 2 + GROUP_TITLE_H,
    });
  }
});

test("dissolveGroups removes only the group frame and preserves inner cards and links", () => {
  const g1 = grp("g1", 0, 0, 600, 500, "角色");
  const c1 = img("c1", 40, 80);
  const s1: CanvasCard = {
    id: "s1",
    kind: "script",
    x: 300,
    y: 80,
    w: 240,
    h: 300,
    text: "hello",
  };
  const links: CanvasLink[] = [
    { id: "l1", from: "c1", to: "s1", role: "character" },
  ];
  const next = dissolveGroups({ cards: [g1, c1, s1], links }, new Set(["g1"]));
  expect(next.cards.map((c) => c.id)).toEqual(["c1", "s1"]);
  expect(next.links).toEqual(links);
});

test("normalizeGroupTitle strips control chars, trims, and caps at 80 runes", () => {
  expect(normalizeGroupTitle("  第一幕\n角色  ")).toBe("第一幕 角色");
  const long = "组".repeat(95);
  expect([...normalizeGroupTitle(long)].length).toBe(GROUP_TITLE_MAX);
});

test("resizeGroupFromCorner resizes width and height independently while keeping opposite corner fixed", () => {
  const start = { x: 100, y: 100, w: 400, h: 300 };
  // Dragging se to (650, 420) expands w to 550 and h to 320, keeping (100, 100) fixed
  expect(resizeGroupFromCorner(start, "se", { x: 650, y: 420 })).toEqual({
    x: 100,
    y: 100,
    w: 550,
    h: 320,
  });
  // Dragging nw clamps to minimum size while keeping se (500, 400) fixed
  expect(resizeGroupFromCorner(start, "nw", { x: 490, y: 390 })).toEqual({
    x: 500 - 180,
    y: 400 - 120,
    w: 180,
    h: 120,
  });
});
