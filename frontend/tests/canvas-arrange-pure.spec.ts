// 整理画布 (0.9.16): the layout rule, without a browser.
import { expect, test } from "@playwright/test";
import type { CanvasCard, CanvasLink } from "../src/api";
import { arrangeCards } from "../src/canvas/arrange";
import { intersects, type Rect } from "../src/canvas/geometry";
import { isCenterInGroup } from "../src/canvas/group";
import { applySplit } from "../src/canvas/script";

const img = (id: string, x: number, y: number, w = 200, h = 150) =>
  ({ id, kind: "image", x, y, w, h, assetID: `a-${id}` }) as CanvasCard;
const script = (id: string, x: number, y: number) =>
  ({
    id,
    kind: "script",
    x,
    y,
    w: 380,
    h: 448,
    text: "一段旁白。",
  }) as CanvasCard;
const shot = (id: string, of: string, order: number, x: number, y: number) =>
  ({
    id,
    kind: "shot",
    x,
    y,
    w: 340,
    h: 600,
    scriptID: of,
    order,
    narration: "旁白",
    visual: "画面",
    seconds: 5,
  }) as CanvasCard;
const film = (id: string, of: string, x: number, y: number) =>
  ({ id, kind: "film", x, y, w: 380, h: 640, scriptID: of }) as CanvasCard;
const group = (id: string, x: number, y: number, w = 480, h = 360) =>
  ({ id, kind: "group", x, y, w, h }) as CanvasCard;
const link = (from: string, to: string, role = "reference"): CanvasLink => ({
  id: `${from}-${to}`,
  from,
  to,
  role,
});

const byID = (cards: CanvasCard[]) => new Map(cards.map((c) => [c.id, c]));
/** A messy canvas with two scripts, shots out of place, links, groups. */
function messy() {
  const cards = [
    img("loose1", 40, 40),
    shot("s1b", "s1", 2, 100, 90),
    film("f1", "s1", 130, 20),
    script("s1", 500, 300),
    shot("s1a", "s1", 1, 120, 120),
    shot("s1c", "s1", 3, 90, 70),
    shot("s1d", "s1", 4, 80, 60),
    shot("s1e", "s1", 5, 70, 50),
    script("s2", -900, 2000),
    shot("s2a", "s2", 1, -880, 2010),
    img("char", 2000, 100, 300, 300),
    img("ref", 2100, 90, 640, 200),
    img("ref2", 10, 10),
    group("g", 3000, 3000),
    img("in1", 3040, 3060),
    img("in2", 3300, 3200, 260, 200),
    img("loose2", 45, 45),
  ];
  const links = [
    link("char", "s1", "character"),
    link("ref", "s1c"),
    link("ref2", "s1c"),
    link("ref", "s2a"),
  ];
  return { cards, links };
}

function overlaps(cards: CanvasCard[], groups: Set<string>) {
  const found: string[] = [];
  for (const [i, a] of cards.entries())
    for (const b of cards.slice(i + 1)) {
      // A group's own cards lie on it.
      if (groups.has(a.id) && groups.has(b.id)) continue;
      if (intersects(a, b)) found.push(`${a.id}/${b.id}`);
    }
  return found;
}

test("cards end up apart, with sizes, contents and order untouched", () => {
  const { cards, links } = messy();
  const frozen = JSON.stringify(cards);
  const out = arrangeCards(cards, links)!;
  expect(JSON.stringify(cards)).toBe(frozen);
  expect(out.map((c) => c.id)).toEqual(cards.map((c) => c.id));
  out.forEach((c, i) => {
    expect({ ...c, x: 0, y: 0 }).toEqual({ ...cards[i], x: 0, y: 0 });
  });
  expect(overlaps(out, new Set(["g", "in1", "in2"]))).toEqual([]);
  // The canvas stays where it was.
  expect(Math.min(...out.map((c) => c.x))).toBe(-900);
  expect(Math.min(...out.map((c) => c.y))).toBe(10);
});

test("a second run moves nothing", () => {
  const { cards, links } = messy();
  const out = arrangeCards(cards, links)!;
  expect(arrangeCards(out, links)).toBeNull();
  // Positions off the whole numbers, too.
  const odd = cards.map((c) => ({ ...c, x: c.x + 0.3, y: c.y - 0.7 }));
  const once = arrangeCards(odd, links)!;
  expect(arrangeCards(once, links)).toBeNull();
});

test("shots follow their script in order, in rows of four, the film after them", () => {
  const { cards, links } = messy();
  const c = byID(arrangeCards(cards, links)!);
  const [s1, a, b, d, e, f] = ["s1", "s1a", "s1b", "s1d", "s1e", "f1"].map(
    (id) => c.get(id)!,
  );
  const third = c.get("s1c")!;
  expect(a.x).toBeGreaterThan(s1.x + s1.w);
  expect([a.y, b.y, third.y, d.y]).toEqual([s1.y, s1.y, s1.y, s1.y]);
  expect(b.x).toBeGreaterThan(a.x);
  expect(third.x).toBeGreaterThan(b.x);
  expect(d.x).toBeGreaterThan(third.x);
  expect(e.x).toBe(a.x);
  expect(e.y).toBeGreaterThan(a.y + a.h);
  expect(f.y).toBe(s1.y);
  expect(f.x).toBeGreaterThan(d.x + d.w);
});

test("scripts are stacked in the order they were, without touching", () => {
  const { cards, links } = messy();
  const c = byID(arrangeCards(cards, links)!);
  // s1 was above s2.
  const bottom = Math.max(
    ...["s1", "s1a", "s1e", "f1", "char", "ref", "ref2"].map(
      (id) => c.get(id)!.y + c.get(id)!.h,
    ),
  );
  expect(c.get("s2")!.y).toBeGreaterThan(bottom);
  expect(c.get("s2")!.x).toBe(c.get("s1")!.x);
});

test("a reference goes under the card that uses it, loose ones and groups below", () => {
  const { cards, links } = messy();
  const c = byID(arrangeCards(cards, links)!);
  const under = (image: string, user: string) => {
    expect(c.get(image)!.y).toBeGreaterThan(c.get(user)!.y + c.get(user)!.h);
    expect(c.get(image)!.y).toBeLessThan(c.get("s2")!.y);
  };
  under("char", "s1");
  under("ref", "s1c");
  under("ref2", "s1c");
  expect(c.get("char")!.x).toBe(c.get("s1")!.x);
  // Linked twice: with the first user only; the later shot stays in its row.
  expect(c.get("ref")!.y).toBeLessThan(c.get("s2")!.y);
  const lowest = c.get("s2a")!.y + c.get("s2a")!.h;
  for (const id of ["loose1", "loose2", "g", "in1", "in2"])
    expect(c.get(id)!.y).toBeGreaterThan(lowest);
});

test("a group moves as one unit and its cards keep their places", () => {
  const { cards, links } = messy();
  const c = byID(arrangeCards(cards, links)!);
  const was = byID(cards);
  const g = c.get("g")!;
  for (const id of ["in1", "in2"]) {
    expect(c.get(id)!.x - g.x).toBe(was.get(id)!.x - was.get("g")!.x);
    expect(c.get(id)!.y - g.y).toBe(was.get(id)!.y - was.get("g")!.y);
    expect(isCenterInGroup(c.get(id)!, g)).toBe(true);
  }
  for (const id of ["loose1", "loose2"])
    expect(isCenterInGroup(c.get(id)!, g)).toBe(false);
});

test("groups that share a card, and a card hanging over a group's edge, stay together", () => {
  const cards = [
    img("loose", 0, 0),
    group("g1", 1000, 1000),
    group("g2", 1300, 1100),
    img("both", 1300, 1150),
    // Centre inside g2, its right side outside it.
    img("over", 1600, 1300, 300, 100),
  ];
  const out = arrangeCards(cards, [])!;
  const c = byID(out);
  const was = byID(cards);
  for (const id of ["g2", "both", "over"])
    expect([
      c.get(id)!.x - c.get("g1")!.x,
      c.get(id)!.y - c.get("g1")!.y,
    ]).toEqual([was.get(id)!.x - 1000, was.get(id)!.y - 1000]);
  expect(intersects(c.get("loose")!, c.get("g1")!)).toBe(false);
  expect(intersects(c.get("loose")!, c.get("over")!)).toBe(false);
  expect(arrangeCards(out, [])).toBeNull();
});

test("a group that holds a script stands where the script does", () => {
  const cards = [
    group("g", 800, 800, 600, 700),
    script("s1", 850, 860),
    shot("a", "s1", 1, 0, 0),
    shot("b", "s1", 2, 5, 5),
    img("loose", 20, 20),
  ];
  const out = arrangeCards(cards, [])!;
  const c = byID(out);
  const g = c.get("g")!;
  expect(c.get("s1")!.x - g.x).toBe(50);
  expect(c.get("a")!.x).toBeGreaterThan(g.x + g.w);
  expect(c.get("a")!.y).toBe(g.y);
  expect(c.get("loose")!.y).toBeGreaterThan(g.y + g.h);
  expect(arrangeCards(out, [])).toBeNull();
});

test("a canvas fresh from a split is tidy already", () => {
  let n = 0;
  const doc = applySplit(
    { cards: [script("s1", 100, 200)], links: [] },
    {
      id: "job",
      canvasID: "c",
      cardID: "s1",
      state: "done",
      startedAt: "",
      splitAt: "x",
      shots: Array.from({ length: 6 }, () => ({
        narration: "旁白",
        visual: "画面",
        seconds: 5,
      })),
    },
    () => `n${n++}`,
  )!;
  expect(arrangeCards(doc.cards, doc.links)).toBeNull();
});

test("a script not split yet keeps the room of its shots", () => {
  const cards = [script("s1", 0, 0), img("loose", 500, 0)];
  const c = byID(arrangeCards(cards, [])!);
  expect(c.get("loose")!.y).toBeGreaterThan(600);
});

test("places kept for pictures being drawn are kept clear", () => {
  const cards = [img("a", 0, 0), img("b", 900, 900)];
  const slot: Rect = { x: 150, y: 0, w: 300, h: 300 };
  const out = arrangeCards(cards, [], "9:16", [slot])!;
  for (const c of out) expect(intersects(c, slot)).toBe(false);
  expect(arrangeCards(out, [], "9:16", [slot])).toBeNull();
});

test("nothing to tidy: an empty canvas and a single card", () => {
  expect(arrangeCards([], [])).toBeNull();
  expect(arrangeCards([img("a", 37.5, -12)], [])?.[0].x ?? 37.5).toBeCloseTo(
    37.5,
    0,
  );
});

test("many cards: a second run still moves nothing", () => {
  let seed = 7;
  const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 40; round++) {
    const cards: CanvasCard[] = [];
    const links: CanvasLink[] = [];
    const at = () => [rand(4000) - 2000, rand(4000) - 2000] as const;
    for (let s = 0; s < 3; s++) {
      cards.push(script(`s${s}`, ...at()));
      for (let i = 0; i < rand(7); i++)
        cards.push(shot(`s${s}-${i}`, `s${s}`, i + 1, ...at()));
      if (rand(2)) cards.push(film(`f${s}`, `s${s}`, ...at()));
    }
    for (let i = 0; i < 8; i++) {
      cards.push(img(`i${i}`, ...at(), 100 + rand(500), 100 + rand(500)));
      const to = cards[rand(cards.length - 1)];
      if (to.kind === "script" || to.kind === "shot")
        links.push(link(`i${i}`, to.id));
    }
    for (let i = 0; i < 3; i++)
      cards.push(group(`g${i}`, ...at(), 200 + rand(900), 200 + rand(900)));
    const out = arrangeCards(cards, links) ?? cards;
    expect(arrangeCards(out, links)).toBeNull();
  }
});
