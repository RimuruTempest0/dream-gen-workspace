// Where a delete stands, for the toast that offers to take it back: pure, without
// a window.
import { expect, test } from "@playwright/test";
import type { CanvasCard } from "../src/api";
import {
  commit,
  removeStep,
  startHistory,
  undo,
  type Doc,
} from "../src/canvas/history";

const card = (id: string, x = 0): CanvasCard => ({
  id,
  kind: "image",
  x,
  y: 0,
  w: 10,
  h: 10,
  assetID: "a",
});
const doc = (...cards: CanvasCard[]): Doc => ({ cards, links: [] });
const all = doc(card("a"), card("b"), card("c"));
const deleted = () => commit(startHistory(all), doc(card("c")));

test("removeStep: right after the delete it can be taken back", () => {
  expect(removeStep(deleted(), ["a", "b"])).toBe("undo");
});

test("removeStep: taken back already when every card is there again", () => {
  expect(removeStep(undo(deleted()), ["a", "b"])).toBe("undone");
});

test("removeStep: by id, so a card that moved since is still the card", () => {
  const back = commit(deleted(), doc(card("a", 50), card("b"), card("c")));
  expect(removeStep(back, ["b", "a"])).toBe("undone");
});

test("removeStep: after another change it is not the last step any more", () => {
  const moved = commit(deleted(), doc(card("c", 80)));
  expect(removeStep(moved, ["a", "b"])).toBe("changed");
  // Taken back, that change leaves the delete the last step again.
  expect(removeStep(undo(moved), ["a", "b"])).toBe("undo");
});

test("removeStep: only some of the cards there is a change too", () => {
  const some = commit(deleted(), doc(card("a"), card("c")));
  expect(removeStep(some, ["a", "b"])).toBe("changed");
});

test("removeStep: a step that did not take them all cannot bring them back", () => {
  const twice = commit(
    commit(startHistory(all), doc(card("b"), card("c"))),
    doc(card("c")),
  );
  expect(removeStep(twice, ["a", "b"])).toBe("changed");
  expect(removeStep(startHistory(doc(card("c"))), ["a", "b"])).toBe("changed");
});
