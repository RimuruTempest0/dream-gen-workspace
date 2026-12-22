import { expect, test } from "@playwright/test";
import type { CanvasCard, CanvasLink } from "../src/api";
import {
  computeSelectionBarPosition,
  deriveSelectionBarActions,
} from "../src/canvas/selectionBar";

const img = (id: string, x = 0, y = 0, w = 200, h = 200): CanvasCard => ({
  id,
  kind: "image",
  x,
  y,
  w,
  h,
  assetID: `asset-${id}`,
});

const script = (id: string, x = 300, y = 0, w = 320, h = 240): CanvasCard => ({
  id,
  kind: "script",
  x,
  y,
  w,
  h,
  text: "hello",
  look: "",
  pace: "moderate",
  shotCount: 3,
});

const shot = (
  id: string,
  scriptID = "s1",
  x = 300,
  y = 300,
  w = 280,
  h = 200,
): CanvasCard => ({
  id,
  kind: "shot",
  x,
  y,
  w,
  h,
  scriptID,
  order: 1,
  narration: "n",
  visual: "v",
  seconds: 5,
});

const film = (
  id: string,
  scriptID = "s1",
  x = 650,
  y = 0,
  w = 320,
  h = 240,
): CanvasCard => ({
  id,
  kind: "film",
  x,
  y,
  w,
  h,
  scriptID,
});

const group = (id: string, x = 0, y = 0, w = 500, h = 400): CanvasCard => ({
  id,
  kind: "group",
  x,
  y,
  w,
  h,
  title: "Scene 1",
});

test("deriveSelectionBarActions returns empty list when nothing is selected", () => {
  expect(deriveSelectionBarActions([], [])).toEqual([]);
});

test("deriveSelectionBarActions for single image offers view, save, generate, copy, delete", () => {
  const actions = deriveSelectionBarActions([img("i1")], []);
  expect(actions.map((a) => a.id)).toEqual([
    "view",
    "save",
    "generate",
    "copy",
    "delete",
  ]);
  expect(actions[0].words).toBe(true);
  expect(actions[1].words).toBe(true);
  expect(actions[2].labelKey).toBe("canvas.generateImage");
  expect(actions[4].danger).toBe(true);
});

test("deriveSelectionBarActions for 1 image + 1 script toggles character link and includes group and copy", () => {
  const c1 = img("i1");
  const c2 = script("s1");

  const unlinked = deriveSelectionBarActions([c1, c2], []);
  expect(unlinked.map((a) => a.id)).toEqual([
    "link",
    "group",
    "copy",
    "delete",
  ]);
  expect(unlinked[0].labelKey).toBe("canvas.link.character");
  expect(unlinked[0].icon).toBe("link");
  expect(unlinked[0].active).toBe(false);

  const links: CanvasLink[] = [
    { id: "l1", from: "i1", to: "s1", role: "character" },
  ];
  const linked = deriveSelectionBarActions([c1, c2], links);
  expect(linked.map((a) => a.id)).toEqual(["link", "group", "copy", "delete"]);
  expect(linked[0].labelKey).toBe("canvas.link.remove");
  expect(linked[0].icon).toBe("unlink");
  expect(linked[0].active).toBe(true);
});

test("deriveSelectionBarActions for 1 image + 1 shot toggles reference link and includes group and copy", () => {
  const c1 = img("i1");
  const c2 = shot("sh1");

  const unlinked = deriveSelectionBarActions([c1, c2], []);
  expect(unlinked.map((a) => a.id)).toEqual([
    "link",
    "group",
    "copy",
    "delete",
  ]);
  expect(unlinked[0].labelKey).toBe("canvas.link.reference");

  const links: CanvasLink[] = [
    { id: "l1", from: "i1", to: "sh1", role: "reference" },
  ];
  const linked = deriveSelectionBarActions([c1, c2], links);
  expect(linked.map((a) => a.id)).toEqual(["link", "group", "copy", "delete"]);
  expect(linked[0].labelKey).toBe("canvas.link.remove");
  expect(linked[0].icon).toBe("unlink");
});

test("deriveSelectionBarActions for single group offers rename and ungroup", () => {
  const actions = deriveSelectionBarActions([group("g1")], []);
  expect(actions.map((a) => a.id)).toEqual(["rename", "ungroup"]);
});

test("deriveSelectionBarActions for single script offers copy and delete", () => {
  const actions = deriveSelectionBarActions([script("s1")], []);
  expect(actions.map((a) => a.id)).toEqual(["copy", "delete"]);
});

test("deriveSelectionBarActions for a shot without pictures or a film", () => {
  const actions = deriveSelectionBarActions([shot("sh1")], []);
  expect(actions.map((a) => a.id)).toEqual(["view", "delete"]);
  expect(actions[0].offKey).toBe("canvas.viewer.none");
  expect(deriveSelectionBarActions([film("f1")], []).map((a) => a.id)).toEqual([
    "delete",
  ]);
});

test("deriveSelectionBarActions for multi-select (>=2) without groups offers group, copy (if copyable), delete", () => {
  const twoImages = deriveSelectionBarActions([img("i1"), img("i2")], []);
  expect(twoImages.map((a) => a.id)).toEqual(["group", "copy", "delete"]);

  const twoShots = deriveSelectionBarActions([shot("sh1"), shot("sh2")], []);
  expect(twoShots.map((a) => a.id)).toEqual(["group", "delete"]);
});

test("deriveSelectionBarActions for multi-select containing a group omits group action", () => {
  const withGroup = deriveSelectionBarActions([group("g1"), img("i1")], []);
  expect(withGroup.map((a) => a.id)).toEqual(["copy", "delete"]);

  const groupAndShot = deriveSelectionBarActions(
    [group("g1"), shot("sh1")],
    [],
  );
  expect(groupAndShot.map((a) => a.id)).toEqual(["copy", "delete"]);
});

test("computeSelectionBarPosition centers above selection bounding box when space allows", () => {
  const pos = computeSelectionBarPosition(
    [{ x: 300, y: 200, w: 200, h: 150 }],
    { x: 0, y: 0, k: 1 },
    { w: 1200, h: 800 },
    { w: 160, h: 40 },
  );
  // centerX = 400 -> left = 400 - 80 = 320
  // aboveY = 200 - 12 - 40 = 148
  expect(pos).toEqual({
    x: 320,
    y: 148,
    placement: "above",
  });
});

test("computeSelectionBarPosition flips below when selection is too close to top of stage", () => {
  const pos = computeSelectionBarPosition(
    [{ x: 300, y: 20, w: 200, h: 100 }],
    { x: 0, y: 0, k: 1 },
    { w: 1200, h: 800 },
    { w: 160, h: 40 },
  );
  // aboveY = 20 - 12 - 40 = -32 (< 12 margin) -> flip below: 120 + 12 = 132
  expect(pos).toEqual({
    x: 320,
    y: 132,
    placement: "below",
  });
});

test("computeSelectionBarPosition clamps horizontally and vertically inside stage viewport", () => {
  // Selection off top-left corner and partially off-screen
  const topLeft = computeSelectionBarPosition(
    [{ x: -100, y: -100, w: 120, h: 120 }],
    { x: 0, y: 0, k: 1 },
    { w: 800, h: 600 },
    { w: 180, h: 40 },
  );
  // centerX = -40 -> clamped left = 12
  // aboveY = -152 -> flip below: 20 + 12 = 32
  expect(topLeft).toEqual({
    x: 12,
    y: 32,
    placement: "below",
  });

  // Selection near bottom-right corner
  const bottomRight = computeSelectionBarPosition(
    [{ x: 750, y: 550, w: 100, h: 100 }],
    { x: 0, y: 0, k: 1 },
    { w: 800, h: 600 },
    { w: 180, h: 40 },
  );
  // centerX = 800 -> left = 710 -> clamped to 800 - 12 - 180 = 608
  // aboveY = 550 - 12 - 40 = 498 (fits above!)
  expect(bottomRight).toEqual({
    x: 608,
    y: 498,
    placement: "above",
  });

  // Huge zoomed-in card taller than stage
  const huge = computeSelectionBarPosition(
    [{ x: 0, y: 0, w: 400, h: 800 }],
    { x: 0, y: 0, k: 1 },
    { w: 800, h: 600 },
    { w: 180, h: 40 },
  );
  // aboveY = -52, belowY = 812 -> clamped inside [12, 548]
  expect(huge).not.toBeNull();
  expect(huge!.x).toBe(110);
  expect(huge!.y).toBeGreaterThanOrEqual(12);
  expect(huge!.y).toBeLessThanOrEqual(548);
});

test("computeSelectionBarPosition returns null for empty selection or zero-sized stage", () => {
  expect(
    computeSelectionBarPosition(
      [],
      { x: 0, y: 0, k: 1 },
      { w: 800, h: 600 },
      { w: 160, h: 40 },
    ),
  ).toBeNull();
  expect(
    computeSelectionBarPosition(
      [{ x: 0, y: 0, w: 100, h: 100 }],
      { x: 0, y: 0, k: 1 },
      { w: 0, h: 600 },
      { w: 160, h: 40 },
    ),
  ).toBeNull();
});
