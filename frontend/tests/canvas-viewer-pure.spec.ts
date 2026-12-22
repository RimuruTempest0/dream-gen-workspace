import { expect, test } from "@playwright/test";
import type { CanvasCard, CanvasShotCard } from "../src/api";
import { deriveSelectionBarActions } from "../src/canvas/selectionBar";
import {
  firstViewOf,
  picturesOf,
  savableOf,
  saveNameOf,
  shownChosen,
} from "../src/canvas/viewer";

const shot = (patch: Partial<CanvasShotCard>): CanvasShotCard => ({
  id: "sh",
  kind: "shot",
  x: 0,
  y: 0,
  w: 340,
  h: 600,
  scriptID: "s",
  order: 1,
  narration: "n",
  visual: "v",
  seconds: 5,
  ...patch,
});
const ids = (card: CanvasCard) =>
  deriveSelectionBarActions([card], []).map((a) => a.id);

test("an image card has its own picture to view and save", () => {
  const card: CanvasCard = {
    id: "i",
    kind: "image",
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    assetID: "a",
  };
  expect(picturesOf(card)).toEqual(["a"]);
  expect(firstViewOf(card)).toBe("a");
  expect(savableOf(card)).toBe("a");
});

test("a shot waiting for its pick can be viewed, not saved from the bar", () => {
  const card = shot({ candidates: ["a", "b"] });
  expect(picturesOf(card)).toEqual(["a", "b"]);
  expect(firstViewOf(card)).toBe("a");
  expect(savableOf(card)).toBe("");
  expect(shownChosen(card, "a")).toBe(false);
  expect(ids(card)).toEqual(["view", "delete"]);
});

test("a shot with a chosen picture opens at it and saves it", () => {
  const card = shot({ candidates: ["a", "b"], chosen: "b" });
  expect(firstViewOf(card)).toBe("b");
  expect(savableOf(card)).toBe("b");
  expect(shownChosen(card, "b")).toBe(true);
  expect(shownChosen(card, "a")).toBe(false);
  expect(ids(card)).toEqual(["view", "save", "delete"]);
});

test("a single candidate is the picture, as the card shows it", () => {
  const card = shot({ candidates: ["a"] });
  expect(savableOf(card)).toBe("a");
  expect(shownChosen(card, "a")).toBe(true);
});

test("a save from the canvas is named after the shot and the candidate", () => {
  const two = shot({ candidates: ["a", "b"] });
  expect(saveNameOf(two, "b", "镜头 1")).toBe("镜头 1-2");
  expect(saveNameOf(shot({ candidates: ["a"] }), "a", "镜头 1")).toBe("镜头 1");
  const image: CanvasCard = {
    id: "i",
    kind: "image",
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    assetID: "a",
  };
  expect(saveNameOf(image, "a", "镜头 1")).toBeUndefined();
});

test("pictures being made or failed are nothing to view", () => {
  const card = shot({ requests: ["r"], missed: 2 });
  expect(picturesOf(card)).toEqual([]);
  expect(firstViewOf(card)).toBe("");
  expect(savableOf(card)).toBe("");
});
