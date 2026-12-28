import { expect, test } from "@playwright/test";
import type { CanvasCard, CanvasShotCard } from "../src/api";
import { deriveSelectionBarActions } from "../src/canvas/selectionBar";
import {
  allPicked,
  firstViewOf,
  nextToPick,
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

/** A shot of a script by its number: two pictures and no pick, unless said. */
const nth = (order: number, patch: Partial<CanvasShotCard> = {}) =>
  shot({ id: `h${order}`, order, candidates: ["a", "b"], ...patch });
const after = (cards: CanvasCard[], card: CanvasShotCard) =>
  nextToPick(cards, card)?.order ?? null;

test("the next shot to pick is the one after in number order, wrapping round, never itself", () => {
  const [one, two, three] = [nth(1), nth(2), nth(3)];
  // The order of the shots, not of the cards on the canvas.
  const cards = [three, one, two];
  expect(after(cards, one)).toBe(2);
  expect(after(cards, two)).toBe(3);
  expect(after(cards, three)).toBe(1);
  // One that is picked is passed over.
  expect(after([one, nth(2, { chosen: "b" }), three], one)).toBe(3);
  // Only this one is left (its pick is not in the cards yet): not itself.
  expect(
    after([one, nth(2, { chosen: "a" }), nth(3, { chosen: "a" })], one),
  ).toBeNull();
});

test("a shot with one picture, with a clip or with none asks for no pick; another script's shots are not looked at", () => {
  const one = nth(1, { chosen: "a" });
  const single = nth(2, { candidates: ["a"] });
  const clipped = nth(3, { clips: ["c"] });
  const bare = nth(4, { candidates: undefined });
  const other = nth(5, { id: "x", scriptID: "t" });
  const cards = [one, single, clipped, bare, other];
  expect(nextToPick(cards, one)).toBeNull();
  // A shot without pictures: there is nothing to pick, and it is not over either.
  expect(allPicked(cards, one)).toBe(false);
  expect(allPicked([one, single, clipped, other], one)).toBe(true);
});

test("all picked needs at least two shots, each with a picture and none waiting", () => {
  const one = nth(1, { chosen: "a" });
  expect(allPicked([one], one)).toBe(false);
  expect(allPicked([one, nth(2)], one)).toBe(false);
  expect(allPicked([one, nth(2, { chosen: "b" })], one)).toBe(true);
  expect(allPicked([one, nth(2, { candidates: [] })], one)).toBe(false);
});

test("pictures being made or failed are nothing to view", () => {
  const card = shot({ requests: ["r"], missed: 2 });
  expect(picturesOf(card)).toEqual([]);
  expect(firstViewOf(card)).toBe("");
  expect(savableOf(card)).toBe("");
});
