// 画布 (0.9.14): where a new 文字稿 card and the shots and 成片 card of a split
// go when the canvas has other cards. A script not split yet keeps the room its
// row of shots and its 成片 card will take; a new script keeps clear of that
// room, and a split's shots and 成片 card keep clear of every other card and
// room (moved down past whatever is in the way, the same way every time).
// Nothing that is on the canvas already is moved.
import { test, expect } from "@playwright/test";
import type {
  CanvasCard,
  CanvasFilmCard,
  CanvasScriptCard,
  CanvasSplit,
} from "../src/api";
import {
  FILM_SIZE,
  SCRIPT_SIZE,
  applySplit,
  estimateShots,
  filmCardOf,
  newScriptCard,
  newScriptSpot,
  scriptFootprint,
  scriptRoom,
  shotsOf,
  takenSpace,
  withFilmCard,
  type Doc,
} from "../src/canvas/script";
import { slideDown, type Rect } from "../src/canvas/geometry";

let n = 0;
const newID = () => `id-${++n}`;
const job = (cardID: string, count: number): CanvasSplit => ({
  id: `job-${cardID}-${count}`,
  canvasID: "c1",
  cardID,
  state: "done",
  startedAt: "2026-12-11T10:00:00Z",
  splitAt: "x",
  shots: Array.from({ length: count }, (_, i) => ({
    narration: `旁白${i + 1}`,
    visual: "画面",
    seconds: 3,
  })),
});
const image = (id: string, r: Rect): CanvasCard =>
  ({ id, kind: "image", ...r, assetID: id }) as CanvasCard;

/** Two cards cover some of the same canvas (touching edges do not count). */
const overlap = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
function overlaps(cards: CanvasCard[]) {
  const out: string[] = [];
  for (let i = 0; i < cards.length; i++)
    for (let j = i + 1; j < cards.length; j++)
      if (overlap(cards[i], cards[j]))
        out.push(`${cards[i].id} × ${cards[j].id}`);
  return out;
}

/** What the toolbar's 文字稿 button does, from the same view each time. */
const VIEW_WISH = { x: 0, y: 0 };
function addScript(doc: Doc, id: string, text = ""): Doc {
  const spot = newScriptSpot(doc.cards, VIEW_WISH);
  return {
    ...doc,
    cards: [...doc.cards, { ...newScriptCard(id, spot), text }],
  };
}
/** What the editor does with a finished split: the shots, then the 成片 card. */
function split(doc: Doc, scriptID: string, count: number): Doc {
  const after = applySplit(doc, job(scriptID, count), newID)!;
  expect(after).not.toBeNull();
  return withFilmCard(after, scriptID, newID);
}
const card = (doc: Doc, id: string) => doc.cards.find((c) => c.id === id)!;

test("a script not split yet keeps the room of a row of shots and its 成片 card", () => {
  const s = newScriptCard("a", { x: 100, y: 50 });
  const foot = scriptFootprint();
  expect(scriptRoom(s)).toEqual({ x: 100, y: 50, w: foot.w, h: foot.h });
  // The row of four shots and the 成片 card after it fit in the room.
  expect(foot.w).toBeGreaterThanOrEqual(
    SCRIPT_SIZE.w + 56 + 4 * 340 + 3 * 24 + 56 + FILM_SIZE.w,
  );
  expect(foot.h).toBeGreaterThanOrEqual(FILM_SIZE.h);
  // Taken: the room of a script without shots, only the cards of one with them.
  const doc = split({ cards: [s], links: [] }, "a", 3);
  const b = newScriptCard("b", { x: 100, y: 2000 });
  const taken = takenSpace([...doc.cards, b]);
  expect(taken).toContainEqual(scriptRoom(b));
  expect(taken).not.toContainEqual(scriptRoom(s));
  expect(taken).toHaveLength(doc.cards.length + 2);
});

test("the room has as many rows as the 镜头数 asked for, else as the text would most be cut into", () => {
  const s = newScriptCard("a", { x: 0, y: 0 });
  const one = scriptRoom(s).h;
  // 36 sentences of about 2.5 seconds: at 适中 at most 18 shots, five rows.
  const text = "清晨的海边，风很轻。".repeat(36);
  expect(estimateShots(text)!.hi).toBe(18);
  const rows = (n: number) => n * 579 + (n - 1) * 24;
  expect(scriptRoom({ ...s, text }).h).toBeGreaterThanOrEqual(rows(5));
  // A 镜头数 asked for decides: 6 shots are two rows.
  const asked = scriptRoom({ ...s, text, shotCount: 6 }).h;
  expect(asked).toBeGreaterThanOrEqual(rows(2));
  expect(asked).toBeLessThan(rows(3));
  expect(one).toBeLessThan(rows(2));
});

test("slideDown keeps the wished spot when it is free, else moves below what is in the way", () => {
  const want = { x: 0, y: 0, w: 100, h: 100 };
  expect(slideDown(want, [])).toEqual({ x: 0, y: 0 });
  expect(slideDown(want, [{ x: 500, y: 0, w: 50, h: 50 }])).toEqual({
    x: 0,
    y: 0,
  });
  // In the way, then another right below it: past both, a gap from the last.
  const at = slideDown(want, [
    { x: 50, y: 50, w: 50, h: 200 },
    { x: 0, y: 260, w: 30, h: 100 },
  ]);
  expect(at.x).toBe(0);
  expect(at.y).toBeGreaterThanOrEqual(360);
  expect(overlap({ ...want, ...at }, { x: 0, y: 260, w: 30, h: 100 })).toBe(
    false,
  );
});

test("a second script from the toolbar keeps clear of the first one's shot row", () => {
  let doc: Doc = { cards: [], links: [] };
  doc = addScript(doc, "a");
  doc = addScript(doc, "b");
  const a = card(doc, "a") as CanvasScriptCard;
  const b = card(doc, "b") as CanvasScriptCard;
  expect(overlap(scriptRoom(a), scriptRoom(b))).toBe(false);
  // Below it (the rows of a split grow downwards), in line with it.
  expect(b.y).toBeGreaterThanOrEqual(a.y + scriptRoom(a).h);
  expect(b.x).toBe(a.x);
  // The same canvas and view give the same place.
  expect(addScript(doc, "c").cards.at(-1)).toEqual(
    addScript(doc, "c").cards.at(-1),
  );
});

test("two scripts added and then split never cover each other's cards", () => {
  for (const [first, second] of [
    ["a", "b"],
    ["b", "a"],
  ])
    for (const counts of [
      [3, 3],
      [4, 6],
      [8, 3],
      [12, 9],
    ]) {
      let doc: Doc = { cards: [], links: [] };
      doc = addScript(doc, "a");
      doc = addScript(doc, "b");
      doc = split(doc, first, counts[0]);
      doc = split(doc, second, counts[1]);
      expect(overlaps(doc.cards), `${first}${second} ${counts}`).toEqual([]);
      expect(shotsOf(doc.cards, "a")).toHaveLength(
        first === "a" ? counts[0] : counts[1],
      );
      expect(filmCardOf(doc.cards, "a")).toBeTruthy();
      expect(filmCardOf(doc.cards, "b")).toBeTruthy();
    }
});

test("scripts written before the next is added keep their shots level with them, split in either order", () => {
  const texts: Record<string, string> = {
    a: "清晨的海边，风很轻。".repeat(12),
    b: "夜里的城市，灯还亮着。".repeat(24),
  };
  for (const order of [
    ["a", "b"],
    ["b", "a"],
  ]) {
    let doc: Doc = { cards: [], links: [] };
    doc = addScript(doc, "a", texts.a);
    doc = addScript(doc, "b", texts.b);
    for (const id of order) doc = split(doc, id, estimateShots(texts[id])!.hi);
    expect(overlaps(doc.cards), order.join("")).toEqual([]);
    for (const id of ["a", "b"]) {
      const s = card(doc, id);
      const shots = shotsOf(doc.cards, id);
      expect(shots.length).toBeGreaterThan(4);
      expect(shots[0].x).toBe(s.x + s.w + 56);
      expect(shots[0].y, `${order.join("")} ${id}`).toBe(s.y);
    }
  }
});

test("a split with room keeps its shots right of the script, level with it", () => {
  let doc: Doc = { cards: [], links: [] };
  doc = addScript(doc, "a");
  doc = addScript(doc, "b");
  doc = split(doc, "a", 3);
  doc = split(doc, "b", 3);
  for (const id of ["a", "b"]) {
    const s = card(doc, id);
    const shots = shotsOf(doc.cards, id);
    expect(shots[0].x).toBe(s.x + s.w + 56);
    expect(shots.every((h) => h.y === s.y)).toBe(true);
    expect(filmCardOf(doc.cards, id)!.y).toBe(s.y);
  }
});

test("shots that would land on other cards go down past them, and nothing else moves", () => {
  const s = newScriptCard("a", { x: 0, y: 0 });
  // An image right where the first shot would go, and one under it.
  const doc: Doc = {
    cards: [
      s,
      image("i1", { x: 500, y: 100, w: 300, h: 300 }),
      image("i2", { x: 900, y: 450, w: 300, h: 300 }),
    ],
    links: [],
  };
  const after = split(doc, "a", 3);
  expect(overlaps(after.cards)).toEqual([]);
  const shots = shotsOf(after.cards, "a");
  // Still to the right of the script, the first shot the same distance away.
  expect(shots[0].x).toBe(s.x + s.w + 56);
  expect(shots[0].y).toBeGreaterThan(750);
  // The cards that were there are where they were.
  for (const c of doc.cards)
    expect([card(after, c.id).x, card(after, c.id).y]).toEqual([c.x, c.y]);
  // Every time the same.
  const again = split(doc, "a", 3);
  expect(again.cards.map((c) => [c.x, c.y])).toEqual(
    after.cards.map((c) => [c.x, c.y]),
  );
});

test("a split keeps clear of the room of a script not split yet", () => {
  const a = newScriptCard("a", { x: 0, y: 0 });
  // b sits right under a: a split of a into two rows would run into b's room.
  const b = newScriptCard("b", { x: 0, y: scriptFootprint().h + 100 });
  const doc = split({ cards: [a, b], links: [] }, "a", 8);
  const placed = [
    ...shotsOf(doc.cards, "a"),
    filmCardOf(doc.cards, "a") as CanvasFilmCard,
  ];
  for (const c of placed) expect(overlap(c, scriptRoom(b))).toBe(false);
});

test("splitting again with more shots moves the script's own 成片 card off them", () => {
  let doc: Doc = { cards: [newScriptCard("a", { x: 0, y: 0 })], links: [] };
  doc = split(doc, "a", 2);
  const film = filmCardOf(doc.cards, "a")!;
  doc = {
    ...doc,
    cards: doc.cards.map((c) =>
      c.id === film.id ? ({ ...c, films: ["film-1"] } as CanvasCard) : c,
    ),
  };
  doc = split(doc, "a", 4);
  expect(overlaps(doc.cards)).toEqual([]);
  const moved = filmCardOf(doc.cards, "a")!;
  // The same card (with what it holds), at the end of the new row.
  expect(moved.id).toBe(film.id);
  expect(moved.films).toEqual(["film-1"]);
  const last = shotsOf(doc.cards, "a")[3];
  expect(moved.x).toBe(last.x + last.w + 56);
  expect(moved.y).toBe(last.y);
  // Fewer shots: the card is in nobody's way and stays.
  const fewer = split(doc, "a", 2);
  expect(filmCardOf(fewer.cards, "a")).toEqual(moved);
});
