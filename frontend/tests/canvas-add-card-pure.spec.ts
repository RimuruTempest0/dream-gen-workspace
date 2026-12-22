// 画布 (0.9.16): where a new card goes, with and without a canvas point, and what
// is put on the canvas with it. With no point it is where it has always been
// (round the middle of the window); with a point it is round that point, and
// never on top of a card. A link asked for goes in with the card, as one step.
import { test, expect } from "@playwright/test";
import type { Asset, CanvasCard } from "../src/api";
import {
  addRefusal,
  emptyGroupAt,
  imageCardsAt,
  putCards,
  scriptSpotAt,
} from "../src/canvas/addCard";
import { intersects } from "../src/canvas/geometry";
import { GROUP_DEFAULT_SIZE } from "../src/canvas/group";
import { commit, startHistory, undo, type Doc } from "../src/canvas/history";
import { MAX_CARDS, MAX_SCRIPTS, newScriptCard } from "../src/canvas/script";

const view = { x: 0, y: 0, k: 1 };
const area = { w: 1200, h: 800 };
const at = { x: 3000, y: 2000 };
const zoomed = { x: -300, y: -100, k: 0.5 };
const asset = { id: "a1", width: 400, height: 400 } as Asset;
let n = 0;
const newID = () => `id-${++n}`;

const image = (id: string, x = 0, y = 0, w = 300, h = 300): CanvasCard =>
  ({ id, kind: "image", x, y, w, h, assetID: `asset-${id}` }) as CanvasCard;
const script = (id: string) => newScriptCard(id, { x: 0, y: 0 });
const group = (id: string): CanvasCard =>
  ({ id, kind: "group", x: 0, y: 0, w: 300, h: 300 }) as CanvasCard;

const centre = (r: { x: number; y: number; w: number; h: number }) => ({
  x: Math.round(r.x + r.w / 2),
  y: Math.round(r.y + r.h / 2),
});

const spot = (
  middle: boolean,
  opts: { view?: typeof view; cards?: CanvasCard[]; at?: typeof at } = {},
) =>
  scriptSpotAt({
    cards: opts.cards ?? [],
    ratio: "9:16",
    view: opts.view ?? view,
    area,
    middle,
    at: opts.at,
  });

test("a 文字稿 with no point: left of the middle from the toolbar, in the middle from the entry", () => {
  expect(spot(false)).toEqual({ x: 60, y: 80 });
  expect(spot(true)).toEqual({ x: 410, y: 176 });
});

test("panned and zoomed, with a card over the middle, a 文字稿 and an image keep clear of it", () => {
  const cards = [image("wall", 700, 700, 1400, 600)];
  expect(spot(false, { view: zoomed, cards })).toEqual({ x: 720, y: 1324 });
  expect(spot(true, { view: zoomed, cards })).toEqual({ x: 1610, y: 206 });
  const [made] = imageCardsAt([asset], cards, zoomed, area, () => "i");
  expect(made).toMatchObject({ x: 1500, y: -50, w: 600, h: 600 });
});

test("with a point, the 文字稿 itself is centred on it, however it was asked", () => {
  expect(spot(false, { at })).toEqual({ x: 2810, y: 1776 });
  expect(spot(true, { at })).toEqual({ x: 2810, y: 1776 });
});

test("an image card goes to the middle of the window, or round the point", () => {
  const [plain] = imageCardsAt([asset], [], view, area, newID);
  expect(plain).toMatchObject({ x: 450, y: 250, w: 300, h: 300 });
  const [there] = imageCardsAt([asset], [], view, area, newID, at);
  expect(centre(there)).toEqual(at);
});

test("a card at a taken point goes beside it, not on it", () => {
  const [first] = imageCardsAt([asset], [], view, area, newID, at);
  const [second] = imageCardsAt([asset], [first], view, area, newID, at);
  expect(intersects(first, second)).toBe(false);
});

test("an empty group goes to the middle of the window, or round the point", () => {
  const none: CanvasCard[] = [];
  expect(centre(emptyGroupAt(none, view, area))).toEqual({ x: 600, y: 400 });
  const there = emptyGroupAt(none, view, area, at);
  expect(centre(there)).toEqual(at);
  expect({ w: there.w, h: there.h }).toEqual({
    w: GROUP_DEFAULT_SIZE.w,
    h: GROUP_DEFAULT_SIZE.h,
  });
});

test("a link goes in with the card, and one undo takes both away", () => {
  const doc: Doc = { cards: [script("s")], links: [] };
  const put = putCards(doc, [image("i")], "s", newID)!;
  expect(put.ids).toEqual(["i"]);
  expect(put.doc.links).toMatchObject([
    { from: "i", to: "s", role: "character" },
  ]);
  const back = undo(commit(startHistory(doc), put.doc)).present;
  expect(back.cards.map((c) => c.id)).toEqual(["s"]);
  expect(back.links).toEqual([]);
});

test("a new 文字稿 is linked from an image card", () => {
  const doc: Doc = { cards: [image("i")], links: [] };
  const put = putCards(doc, [script("s")], "i", newID)!;
  expect(put.doc.links).toMatchObject([
    { from: "i", to: "s", role: "character" },
  ]);
});

test("cards that do not go together are added without a link", () => {
  const doc: Doc = { cards: [image("a")], links: [] };
  const put = putCards(doc, [image("b")], "a", newID)!;
  expect(put.doc.cards.map((c) => c.id)).toEqual(["a", "b"]);
  expect(put.doc.links).toEqual([]);
  // Nor is a card that has gone by the time they land.
  expect(putCards(doc, [image("c")], "gone", newID)!.doc.links).toEqual([]);
});

test("only as many pictures are linked as the slot holds; all are added", () => {
  const doc: Doc = { cards: [script("s")], links: [] };
  const made = ["1", "2", "3", "4", "5"].map((id) => image(id));
  const put = putCards(doc, made, "s", newID)!;
  expect(put.doc.cards).toHaveLength(6);
  expect(put.doc.links.map((l) => l.from)).toEqual(["1", "2", "3", "4"]);
});

test("cards that do not fit are refused: null, and nothing is linked", () => {
  const full: Doc = {
    cards: Array.from({ length: MAX_CARDS }, (_, i) => group(`g${i}`)),
    links: [],
  };
  expect(addRefusal(full.cards, 1)).toBe("cards-max");
  expect(putCards(full, [image("i")], undefined, newID)).toBeNull();
  const scripts: Doc = {
    cards: Array.from({ length: MAX_SCRIPTS }, (_, i) => script(`s${i}`)),
    links: [],
  };
  expect(addRefusal(scripts.cards, 1, 1)).toBe("scripts-max");
  expect(putCards(scripts, [script("more")], undefined, newID)).toBeNull();
  expect(putCards(scripts, [image("i")], undefined, newID)).not.toBeNull();
});
