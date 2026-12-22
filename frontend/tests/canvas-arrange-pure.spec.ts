// 整理画布 (0.9.16): the layout rule, without a browser.
import { expect, test } from "@playwright/test";
import type { CanvasCard, CanvasLink } from "../src/api";
import { arrangeCards, tidyStep } from "../src/canvas/arrange";
import {
  commit,
  mapAll,
  redo,
  startHistory,
  undo,
} from "../src/canvas/history";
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

test("fractional positions: a second run moves nothing, and a card on a group's edge stays in it", () => {
  const { cards, links } = messy();
  for (const shift of [0.001, 0.25, 0.499, 0.5, 0.501, 0.75, 0.999]) {
    const odd = cards.map((c, i) => ({
      ...c,
      x: c.x + shift * ((i % 3) - 1),
      y: c.y + shift * ((i % 5) - 2) * 0.5,
    }));
    const once = arrangeCards(odd, links) ?? odd;
    expect(arrangeCards(once, links), String(shift)).toBeNull();
  }
  // The card's centre is exactly on the group's right and bottom edges.
  const edge = [
    img("loose", 0.3, 0.7),
    group("g", 1000.1, 1000.2, 480, 360),
    img("on", 1380.1, 1285.2),
  ];
  const out = arrangeCards(edge, [])!;
  const c = byID(out);
  expect(isCenterInGroup(c.get("on")!, c.get("g")!)).toBe(true);
  for (const [i, card] of out.entries()) {
    expect(Number.isInteger(Math.round((card.x - edge[i].x) * 1e6) / 1e6)).toBe(
      true,
    );
  }
  expect(arrangeCards(out, [])).toBeNull();
});

test("a script not split yet keeps its room inside a group too", () => {
  const cards = [
    group("g", 0, 0, 900, 700),
    script("s1", 40, 60),
    img("in", 500, 100),
    img("loose", 2000, 0),
  ];
  const out = arrangeCards(cards, [])!;
  const c = byID(out);
  // Its split puts the shots right of it, past the group: the loose image
  // goes below that place, not just below the group.
  expect(c.get("loose")!.y).toBeGreaterThan(c.get("g")!.y + 700 + 600);
  expect(arrangeCards(out, [])).toBeNull();
});

test("thousands of scripts stay where the program can save them", () => {
  const cards = Array.from({ length: 2000 }, (_, i) =>
    script(`s${i}`, (i % 50) * 400, 999_000 - Math.floor(i / 50) * 10),
  );
  const out = arrangeCards(cards, [])!;
  for (const c of out) {
    expect(Math.abs(c.x)).toBeLessThanOrEqual(1_000_000);
    expect(Math.abs(c.y)).toBeLessThanOrEqual(1_000_000);
  }
  const rows = [...out].sort((a, b) => a.y - b.y || a.x - b.x);
  for (let i = 0; i < rows.length; i++)
    for (let j = i + 1; j < rows.length && rows[j].y < rows[i].y + 448; j++)
      expect(intersects(rows[i], rows[j])).toBe(false);
  expect(arrangeCards(out, [])).toBeNull();
});

test("tall loose images widen their rows instead of running off the canvas", () => {
  const cards = Array.from({ length: 600 }, (_, i) =>
    img(`i${i}`, (i % 20) * 10, i, 6000, 8000),
  );
  const out = arrangeCards(cards, [])!;
  for (const c of out) expect(Math.abs(c.y)).toBeLessThanOrEqual(1_000_000);
  expect(arrangeCards(out, [])).toBeNull();
});

test("the largest canvases are tidied well inside a second", () => {
  const timed = (name: string, cards: CanvasCard[], links: CanvasLink[]) => {
    const start = performance.now();
    arrangeCards(cards, links);
    const ms = performance.now() - start;
    console.log(`arrange ${name}: ${Math.round(ms)} ms`);
    expect(ms, name).toBeLessThan(1000);
  };
  const scripts = (n: number) =>
    Array.from({ length: n }, (_, i) => script(`s${i}`, i % 40, i));
  timed("1000 scripts", scripts(1000), []);
  timed("2000 scripts", scripts(2000), []);
  const cards = scripts(100);
  const links: CanvasLink[] = [];
  for (let i = 0; i < 900; i++) {
    cards.push(shot(`h${i}`, `s${i % 100}`, Math.floor(i / 100) + 1, i, i));
    cards.push(img(`i${i}`, i * 3, i * 7));
    for (let j = 0; j < 4; j++)
      links.push(link(`i${i}`, `h${(i + j * 7) % 900}`));
  }
  timed("100 scripts, 900 shots, 900 images, 3600 links", cards, links);
  const groups = Array.from({ length: 1000 }, (_, i) =>
    group(`g${i}`, (i % 30) * 600, Math.floor(i / 30) * 500),
  );
  for (let i = 0; i < 1000; i++)
    groups.push(
      img(`m${i}`, (i % 30) * 600 + 20, Math.floor(i / 30) * 500 + 60),
    );
  timed("1000 groups, 1000 images", groups, []);
});

test("the toast's 撤销: still the last step, undone already, or changed since", () => {
  const { cards, links } = messy();
  const tidied = arrangeCards(cards, links)!;
  const after = tidied.filter((c, i) => c !== cards[i]);
  const ids = new Set(after.map((c) => c.id));
  const before = cards.filter((c) => ids.has(c.id));
  const start = startHistory({ cards, links });
  const tidy = commit(start, { cards: tidied, links });
  const step = (h: typeof tidy) => tidyStep(h, before, after);
  expect(step(tidy)).toBe("undo");
  // Ctrl+Z or the toolbar took it back; redo brings it, and the offer, back.
  expect(step(undo(tidy))).toBe("undone");
  expect(step(redo(undo(tidy)))).toBe("undo");
  // Something else was done since.
  const later = commit(tidy, { cards: tidied.slice(1), links });
  expect(step(later)).toBe("changed");
  expect(step(undo(later))).toBe("undo");

  // A picture arrives: it is in every step, so 撤销 keeps it and moves the rest.
  const arrived = mapAll(tidy, (d) => ({
    ...d,
    cards: [...d.cards, img("new", 5000, 5000)],
  }));
  expect(step(arrived)).toBe("undo");
  const back = undo(arrived).present.cards;
  expect(back.slice(0, -1)).toEqual(cards);
  expect(back.at(-1)).toEqual(img("new", 5000, 5000));
});

test("every script not split yet in one group keeps its room", () => {
  const cards = [
    group("g", 0, 0, 500, 1100),
    script("s1", 40, 60),
    script("s2", 40, 560),
    img("loose", 2000, 0),
  ];
  const out = arrangeCards(cards, [])!;
  const c = byID(out);
  // The second script's shots go below the first's: the loose image below both.
  const room = 600;
  expect(c.get("loose")!.y).toBeGreaterThan(c.get("g")!.y + 2 * room);
  const one = byID(
    arrangeCards(
      cards.filter((x) => x.id !== "s2"),
      [],
    )!,
  );
  expect(c.get("loose")!.y).toBeGreaterThan(one.get("loose")!.y);
  expect(arrangeCards(out, [])).toBeNull();
});

test("2000 random canvases, fractional places and reserved slots: a second run moves nothing", () => {
  let seed = 12345;
  const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const num = (lo: number, hi: number) => lo + rand((hi - lo) * 1000) / 1000;
  for (let round = 0; round < 2000; round++) {
    const cards: CanvasCard[] = [];
    const links: CanvasLink[] = [];
    // Few distinct places, so rows that are level within a unit happen often.
    const at = () =>
      rand(3)
        ? ([num(-800, 800), num(-800, 800)] as const)
        : ([rand(4) * 200 + num(0, 2), rand(4) * 200 + num(0, 2)] as const);
    for (let s = 0; s < rand(4); s++) {
      cards.push(script(`s${s}`, ...at()));
      for (let i = 0; i < rand(5); i++)
        cards.push(shot(`s${s}-${i}`, `s${s}`, i + 1, ...at()));
      if (rand(2)) cards.push(film(`f${s}`, `s${s}`, ...at()));
    }
    for (let i = 0; i < 1 + rand(7); i++) {
      const to = cards[rand(Math.max(1, cards.length))];
      cards.push(img(`i${i}`, ...at(), num(50, 500), num(50, 500)));
      if (to?.kind === "script" || to?.kind === "shot")
        links.push(link(`i${i}`, to.id));
    }
    for (let i = 0; i < rand(3); i++)
      cards.push(group(`g${i}`, ...at(), num(200, 900), num(200, 900)));
    const slots: Rect[] = Array.from({ length: rand(3) }, () => ({
      x: num(-900, 900),
      y: num(-900, 900),
      w: num(100, 600),
      h: num(100, 600),
    }));
    const out = arrangeCards(cards, links, "9:16", slots) ?? cards;
    const again = arrangeCards(out, links, "9:16", slots);
    expect(again, `round ${round}`).toBeNull();
  }
});

test("two unsplit scripts in a group: split in either order, the shots stay above the loose row", () => {
  const cards = [
    group("g", 0, 0, 500, 1100),
    script("s1", 40, 60),
    script("s2", 40, 560),
    img("loose", 2000, 0),
  ];
  const tidy = arrangeCards(cards, [])!;
  const loose = byID(tidy).get("loose")!;
  const job = (cardID: string) =>
    ({
      id: `j-${cardID}`,
      cardID,
      canvasID: "c1",
      startedAt: "2026-01-01T00:00:00Z",
      state: "done",
      splitAt: "2026-01-01T00:00:00Z",
      shots: [{ narration: "旁白", visual: "画面", seconds: 5 }],
    }) as Parameters<typeof applySplit>[1];
  for (const order of [
    ["s1", "s2"],
    ["s2", "s1"],
  ]) {
    let n = 0;
    let doc = { cards: tidy, links: [] as CanvasLink[] };
    for (const id of order)
      doc = applySplit(doc, job(id), () => `${id}-shot${n++}`)!;
    for (const c of doc.cards.filter((c) => c.kind === "shot"))
      expect(c.y + c.h, `${order} ${c.id}`).toBeLessThanOrEqual(loose.y);
  }
});

test("a script outside a group does not reorder the two inside it", () => {
  const cards = [
    group("g", -139, -611, 369, 1157),
    script("s0", 1, 200),
    script("s1", 0, 202),
    script("s3", 200, 201),
  ];
  const out = arrangeCards(cards, []) ?? cards;
  expect(arrangeCards(out, [])).toBeNull();
});

test("loose cards in one place are ordered by id, however they are stacked", () => {
  const cards = [img("b", 0, 0), img("a", 0, 0)];
  const places = (list: CanvasCard[]) => {
    const c = byID(arrangeCards(list, [])!);
    return ["a", "b"].map((id) => [c.get(id)!.x, c.get(id)!.y]);
  };
  expect(places(cards)).toEqual(places([...cards].reverse()));
});
