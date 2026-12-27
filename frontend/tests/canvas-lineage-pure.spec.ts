// 画布: which lineage lines show, which of them a selection lights and how one
// is drawn, tested without a window.
import { test, expect } from "@playwright/test";
import type { CanvasCard } from "../src/api";
import type { Rect } from "../src/canvas/geometry";
import {
  blockOut,
  lineageDrawing,
  lineageFamilies,
  lineagePath,
  ringOut,
  styledRect,
} from "../src/canvas/lineage";

const box = { x: 0, y: 0, w: 100, h: 100 };
const script = (id: string): CanvasCard => ({ ...box, id, kind: "script" });
const shot = (id: string, scriptID: string, order: number): CanvasCard => ({
  ...box,
  id,
  kind: "shot",
  scriptID,
  order,
  narration: "",
  visual: "",
  seconds: 3,
});
const film = (id: string, scriptID: string): CanvasCard => ({
  ...box,
  id,
  kind: "film",
  scriptID,
});

const cards: CanvasCard[] = [
  script("s1"),
  shot("h1", "s1", 1),
  shot("h2", "s1", 2),
  film("f1", "s1"),
  script("s2"),
  shot("h3", "s2", 1),
  script("unsplit"),
  script("filmed"),
  film("f4", "filmed"),
  { ...box, id: "i1", kind: "image", assetID: "a" },
  { ...box, id: "g1", kind: "group" },
];
const families = (...ids: string[]) => lineageFamilies(cards, new Set(ids));
/** The three families of the canvas above, those of these scripts lit. */
const every = (...lit: string[]) =>
  [
    { script: "s1", shots: ["h1", "h2"], film: "f1" },
    { script: "s2", shots: ["h3"] },
    { script: "filmed", shots: [], film: "f4" },
  ].map((f) => ({ ...f, lit: lit.includes(f.script) }));

test("every script with shots or a final video has its family, selected or not", () => {
  expect(families()).toEqual(every());
  // A picture, a group, a gone card or an unsplit script lights nothing.
  expect(families("i1", "g1", "gone", "unsplit")).toEqual(every());
  // A shot and a final video whose script is gone belong to no family.
  const lost = [shot("h", "none", 1), film("f", "none")];
  expect(lineageFamilies(lost, new Set(["h", "f"]))).toEqual([]);
});

test("the script, one of its shots or its final video lights the same family", () => {
  for (const id of ["s1", "h1", "h2", "f1"])
    expect(families(id)).toEqual(every("s1"));
  for (const id of ["filmed", "f4"])
    expect(families(id)).toEqual(every("filmed"));
  // Several cards: each script once, different scripts together.
  expect(families("s1", "h1", "h2", "f1")).toEqual(every("s1"));
  expect(families("h1", "h3", "i1")).toEqual(every("s1", "s2"));
});

test("hundreds of shots: one family, two arrows", () => {
  const many: CanvasCard[] = [script("s"), film("f", "s")];
  for (let i = 0; i < 600; i++) many.push(shot(`h${i}`, "s", i + 1));
  const found = lineageFamilies(many, new Set(["s"]));
  expect(found[0].shots).toHaveLength(600);
  const at = (id: string): Rect =>
    id === "s"
      ? { x: 0, y: 0, w: 380, h: 448 }
      : id === "f"
        ? { x: 2000, y: 0, w: 380, h: 640 }
        : {
            x: 436 + (Number(id.slice(1)) % 4) * 364,
            y: Math.floor(Number(id.slice(1)) / 4) * 624,
            w: 340,
            h: 600,
          };
  expect(
    lineageDrawing(found, many, at, new Set(["s"]), 1).arrows,
  ).toHaveLength(2);
});

// A script and the shots of a split, four to a row, and the 成片 card after the
// first row (the places applySplit gives).
const layout = (shots: number, moved: Record<string, Partial<Rect>> = {}) => {
  const rects: Record<string, Rect> = {
    s: { x: 0, y: 0, w: 380, h: 448 },
    f: { x: 1924, y: 0, w: 380, h: 640 },
  };
  const ids = Array.from({ length: shots }, (_, i) => `h${i}`);
  ids.forEach((id, i) => {
    rects[id] = {
      x: 436 + (i % 4) * 364,
      y: Math.floor(i / 4) * 624,
      w: 340,
      h: 600,
    };
  });
  for (const [id, to] of Object.entries(moved))
    rects[id] = { ...box, ...rects[id], ...to };
  return {
    family: [{ script: "s", shots: ids, film: "f", lit: true }],
    // Every card with a place; `x` is one outside the family.
    cards: Object.keys(rects).map(
      (id): CanvasCard => ({ ...box, id, kind: "image", assetID: "a" }),
    ),
    at: (id: string) => rects[id],
  };
};
const draw = (
  l: ReturnType<typeof layout>,
  zoom = 1,
  selected: string[] = ["s"],
) => lineageDrawing(l.family, l.cards, l.at, new Set(selected), zoom);
const ends = (d: string) => {
  const n = d.match(/-?[\d.]+/g)!.map(Number);
  return { from: n.slice(0, 2), to: n.slice(-2) };
};
const between = (l: ReturnType<typeof layout>) =>
  draw(l).arrows.map((a) => ({ pair: `${a.from}>${a.to}`, ...ends(a.d) }));

test("one, two and three rows: an arrow into the block of shots and one out of it", () => {
  // At 100% a card's ring is 5 out, the block's 8; the arrows end on the rings.
  expect(between(layout(3))).toEqual([
    { pair: "s>s:shots", from: [385, 224], to: [428, 224] },
    { pair: "s:shots>f", from: [1512, 320], to: [1919, 320] },
  ]);
  expect(between(layout(6))).toEqual([
    { pair: "s>s:shots", from: [385, 224], to: [428, 224] },
    { pair: "s:shots>f", from: [1876, 320], to: [1919, 320] },
  ]);
  expect(between(layout(10))).toEqual([
    { pair: "s>s:shots", from: [385, 224], to: [428, 224] },
    { pair: "s:shots>f", from: [1876, 320], to: [1919, 320] },
  ]);
});

test("the end at the block slides to be level with the other card, within the block", () => {
  // Thirty shots, eight rows: short level arrows, not down to the middle.
  for (const a of between(layout(30))) expect(a.from[1]).toBe(a.to[1]);
  // A script beside the block but far below its first row: clamped to it.
  const low = between(layout(3, { s: { y: 2000, x: -200 } }))[0];
  expect(low.pair).toBe("s>s:shots");
  expect(low.to[1]).toBe(608);
});

test("no arrow ends under a card outside the family", () => {
  const pairs = (l: ReturnType<typeof layout>) => between(l).map((a) => a.pair);
  // Over the block's left edge, its centre just outside: the ring stays whole.
  const edge = layout(3, { x: { x: 380, y: 180 } });
  expect(draw(edge).rings.map((r) => r.id)).toEqual(["s:shots", "f"]);
  expect(pairs(edge)).toEqual(["s:shots>f"]);
  // Over the end at the 成片 card.
  expect(pairs(layout(3, { x: { x: 1870, y: 270 } }))).toEqual(["s>s:shots"]);
  // A ring each: the same for the arrow to the nearest shot.
  const each = layout(6, {
    x: { x: 1300, y: 800 },
    y: { x: 380, y: 250 },
  });
  expect(draw(each).rings).toHaveLength(7);
  expect(pairs(each)).toEqual(["h3>f"]);
  // A group frame covers nothing.
  edge.cards.find((c) => c.id === "x")!.kind = "group";
  expect(pairs(edge)).toEqual(["s>s:shots", "s:shots>f"]);
});

test("another script's shots among the shots: a ring each, for both", () => {
  const rects: Record<string, Rect> = {
    s: { x: 0, y: 0, w: 380, h: 448 },
    t: { x: 0, y: 2000, w: 380, h: 448 },
  };
  const shots = { s: ["s0", "s1", "s2"], t: ["t0", "t1", "t2"] };
  // Two splits shuffled into one row, turn and turn about.
  [0, 1, 2].forEach((i) => {
    rects[`s${i}`] = { x: 436 + i * 728, y: 0, w: 340, h: 600 };
    rects[`t${i}`] = { x: 800 + i * 728, y: 0, w: 340, h: 600 };
  });
  const all: CanvasCard[] = [
    script("s"),
    script("t"),
    ...shots.s.map((id, i) => shot(id, "s", i + 1)),
    ...shots.t.map((id, i) => shot(id, "t", i + 1)),
  ];
  const drawn = lineageDrawing(
    lineageFamilies(all, new Set(["s", "t"])),
    all,
    (id) => rects[id],
    new Set(["s", "t"]),
    1,
  );
  expect(drawn.rings.map((r) => r.id)).toEqual([...shots.s, ...shots.t]);
  expect(drawn.arrows.map((a) => `${a.from}>${a.to}`)).toEqual([
    "s>s0",
    "t>t0",
  ]);
});

test("a shot dragged down grows the block and adds no arrow", () => {
  for (const down of [40, 200]) {
    const arrows = between(layout(3, { h1: { y: down } }));
    expect(arrows.map((a) => a.pair)).toEqual(["s>s:shots", "s:shots>f"]);
    expect(arrows[0].to).toEqual([428, 224]);
  }
});

test("the script right of, below or inside the shots; the film below them", () => {
  // Right of the shots (and past the film): the arrow points left.
  const right = draw(layout(3, { s: { x: 3000 } })).arrows[0];
  expect(right.head).toMatchObject({ x: 1512, angle: 180 });
  const below = draw(layout(3, { s: { x: 700, y: 1000 } })).arrows[0];
  expect(below.head).toMatchObject({ y: 608, angle: -90 });
  const under = draw(layout(6, { f: { x: 900, y: 1500 } })).arrows[1];
  expect(under.head).toMatchObject({ x: 1090, y: 1495, angle: 90 });
  // Inside the block, or on it: no arrow for that pair, the rings carry it.
  expect(
    between(layout(6, { s: { x: 1200, y: 700 } })).map((a) => a.pair),
  ).toEqual(["s:shots>f"]);
  expect(between(layout(6, { f: { x: 1600 } })).map((a) => a.pair)).toEqual([
    "s>s:shots",
  ]);
});

test("a single shot, and no shots yet", () => {
  expect(between(layout(1)).map((a) => a.pair)).toEqual([
    "s>s:shots",
    "s:shots>f",
  ]);
  expect(between(layout(0))).toEqual([
    { pair: "s>f", from: [385, 224], to: [1919, 320] },
  ]);
});

test("rings: one round the block of shots at every zoom, none round a selected card", () => {
  for (const zoom of [0.15, 0.45, 1, 3]) {
    const ids = (selected: string[]) =>
      draw(layout(3), zoom, selected).rings.map((r) => r.id);
    expect(ids(["s"])).toEqual(["s:shots", "f"]);
    // A selected shot has its outline inside the block's ring.
    expect(ids(["h1"])).toEqual(["s", "s:shots", "f"]);
  }
  expect(draw(layout(3)).rings[0].rect).toEqual({
    x: 428,
    y: -8,
    w: 1084,
    h: 616,
  });
  // A card's ring: 5 screen pixels, never more than 7 units. The block's: 8
  // pixels, never more than 20, clear of a selection outline (4 pixels).
  expect([ringOut(1), ringOut(0.3)]).toEqual([5, 7]);
  expect([blockOut(1), blockOut(0.3)]).toEqual([8, 20]);
  for (const zoom of [0.3, 0.45, 1, 2])
    expect(blockOut(zoom) * zoom - 1).toBeGreaterThan(4);
});

/** The same canvas, its family worked out from the selection. */
const chosen = (l: ReturnType<typeof layout>, selected: string[]) => {
  const [{ shots }] = l.family;
  const all: CanvasCard[] = [
    script("s"),
    ...shots.map((id, i) => shot(id, "s", i + 1)),
    film("f", "s"),
    ...l.cards.filter((c) => c.id === "x" || c.id === "y"),
  ];
  const set = new Set(selected);
  return lineageDrawing(lineageFamilies(all, set), all, l.at, set, 1);
};

test("nothing selected: the arrows are there, quiet, and no ring is", () => {
  for (const l of [
    layout(0),
    layout(6),
    // With a card among the shots, where a lit family has a ring each.
    layout(6, { x: { x: 1300, y: 800 } }),
  ]) {
    const rest = chosen(l, []);
    expect(rest.rings).toEqual([]);
    expect(rest.arrows.length).toBeGreaterThan(0);
    expect(rest.arrows.every((a) => !a.lit)).toBe(true);
    const lit = chosen(l, ["s"]);
    expect(lit.rings.length).toBeGreaterThan(0);
    expect(lit.arrows.every((a) => a.lit)).toBe(true);
  }
});

test("selecting a card moves no arrow", () => {
  for (const zoom of [0.15, 1, 3])
    for (const l of [
      layout(0),
      layout(1),
      layout(6),
      layout(6, { x: { x: 1300, y: 800 } }),
    ]) {
      const ends = (selected: string[], lit: boolean) =>
        lineageDrawing(
          [{ ...l.family[0], lit }],
          l.cards,
          l.at,
          new Set(selected),
          zoom,
        ).arrows.map(({ from, to, d, head }) => ({ from, to, d, head }));
      const rest = ends([], false);
      for (const id of ["s", "f", ...l.family[0].shots])
        expect(ends([id], true), id).toEqual(rest);
    }
});

test("two scripts, one lit: rings round its cards only, its arrows last", () => {
  const rects: Record<string, Rect> = {
    s: { x: 0, y: 0, w: 380, h: 448 },
    h: { x: 436, y: 0, w: 340, h: 600 },
    t: { x: 0, y: 2000, w: 380, h: 448 },
    k: { x: 436, y: 2000, w: 340, h: 600 },
  };
  const all = [script("s"), script("t"), shot("h", "s", 1), shot("k", "t", 1)];
  const set = new Set(["s"]);
  const drawn = lineageDrawing(
    lineageFamilies(all, set),
    all,
    (id) => rects[id],
    set,
    1,
  );
  expect(drawn.rings.map((r) => r.id)).toEqual(["s:shots"]);
  // The lit one is the first script's, and is still drawn above the other.
  expect(drawn.arrows.map((a) => [a.from, a.lit])).toEqual([
    ["t", false],
    ["s", true],
  ]);
});

test("a card among the shots: a ring each, and arrows to the nearest shot", () => {
  // In the empty half of the second row.
  const among = layout(6, { x: { x: 1300, y: 800 } });
  expect(draw(among).rings.map((r) => r.id)).toEqual([
    "h0",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "f",
  ]);
  expect(between(among)).toEqual([
    { pair: "s>h0", from: [385, 224], to: [431, 300] },
    { pair: "h3>f", from: [1873, 300], to: [1919, 320] },
  ]);
  expect(draw(among, 1, ["h3"]).rings.map((r) => r.id)).not.toContain("h3");
  // The film below: the shot above it, not the block.
  const under = layout(6, { x: { x: 1300, y: 800 }, f: { x: 900, y: 1500 } });
  expect(between(under)[1].pair).toBe("h5>f");
});

test("carried among the shots and out again: the ring of the block goes and comes back", () => {
  const ids = (at: Partial<Rect>) =>
    draw(layout(6, { x: at })).rings.map((r) => r.id);
  expect(ids({ x: 1300, y: 1400 })).toEqual(["s:shots", "f"]);
  expect(ids({ x: 1300, y: 800 })).toHaveLength(7);
  // Its centre decides: the edge alone over the block changes nothing.
  expect(ids({ x: 1300, y: 1200 })).toEqual(["s:shots", "f"]);
  // A group frame round the shots is not a card among them.
  const framed = layout(6, { x: { x: 1300, y: 800 } });
  framed.cards.find((c) => c.id === "x")!.kind = "group";
  expect(draw(framed).rings.map((r) => r.id)).toEqual(["s:shots", "f"]);
});

test("a line shorter than its arrowhead has none", () => {
  // The script's ring 4 units from the block's, then a full gap, at 100%.
  const near = draw(layout(3, { s: { x: 42, y: 76 } }));
  expect(near.arrows[0].head).toBeNull();
  expect(draw(layout(3)).arrows[0].head).not.toBeNull();
});

test("the curve leaves and arrives at the sides that face each other", () => {
  const at = (x: number, y: number) => ({ x, y, w: 100, h: 100 });
  const from = at(0, 0);
  const right = lineagePath(from, at(300, 40))!;
  expect(right.d).toBe("M 100 50 C 200 50 200 90 300 90");
  expect(right.head).toEqual({ x: 300, y: 90, angle: 0 });
  expect(lineagePath(from, at(-300, 0))!.head.angle).toBe(180);
  expect(lineagePath(from, at(20, 300))!.head.angle).toBe(90);
  expect(lineagePath(from, at(0, -300))!.head.angle).toBe(-90);
  expect(lineagePath(from, at(1e6, -1e6))!.d).not.toMatch(/NaN|Infinity/);
  // Overlapping: no sides face each other.
  expect(lineagePath(from, at(50, 50))).toBeNull();
});

test("the place a drag writes on a card element is read back", () => {
  const read = (transform: string) =>
    styledRect({ transform, width: "340px", height: "560.5px" });
  expect(read("translate(12px, -3.5px)")).toEqual({
    x: 12,
    y: -3.5,
    w: 340,
    h: 560.5,
  });
  expect(read("translate(7px)")).toEqual({ x: 7, y: 0, w: 340, h: 560.5 });
  expect(read("")).toBeNull();
});
