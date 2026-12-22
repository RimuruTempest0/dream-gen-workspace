// 画布: which lineage lines a selection shows and how one is drawn, tested
// without a window.
import { test, expect } from "@playwright/test";
import type { CanvasCard } from "../src/api";
import { lineageLines, lineagePath, styledRect } from "../src/canvas/lineage";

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
const lines = (...ids: string[]) =>
  lineageLines(cards, new Set(ids)).map((l) => `${l.from}>${l.to}`);

const first = ["s1>h1", "s1>h2", "h1>f1", "h2>f1"];

test("the script, one of its shots and its final video show the same lines", () => {
  for (const id of ["s1", "h1", "h2", "f1"]) expect(lines(id)).toEqual(first);
});

test("several cards: each script once, different scripts together", () => {
  expect(lines("s1", "h1", "h2", "f1")).toEqual(first);
  expect(lines("h1", "h3", "i1")).toEqual([...first, "s2>h3"]);
});

test("nothing selected, a picture or a group: no lines", () => {
  expect(lines()).toEqual([]);
  expect(lines("i1", "g1")).toEqual([]);
  expect(lines("gone")).toEqual([]);
});

test("a script not split has no lines; with a final video it goes straight to it", () => {
  expect(lines("unsplit")).toEqual([]);
  expect(lines("filmed")).toEqual(["filmed>f4"]);
  expect(lines("f4")).toEqual(["filmed>f4"]);
});

test("a shot or a final video whose script is not there shows nothing", () => {
  const lost = [shot("h", "none", 1), film("f", "none")];
  expect(lineageLines(lost, new Set(["h", "f"]))).toEqual([]);
});

test("hundreds of shots: a line each way, in one pass", () => {
  const many: CanvasCard[] = [script("s"), film("f", "s")];
  for (let i = 0; i < 600; i++) many.push(shot(`h${i}`, "s", i + 1));
  const out = lineageLines(many, new Set(many.map((c) => c.id)));
  expect(out).toHaveLength(1200);
});

test("the curve leaves and arrives at the sides that face each other", () => {
  const at = (x: number, y: number) => ({ x, y, w: 100, h: 100 });
  const from = at(0, 0);
  const right = lineagePath(from, at(300, 40));
  expect(right.d).toBe("M 100 50 C 200 50 200 90 300 90");
  expect(right.head).toEqual({ x: 300, y: 90, angle: 0 });
  expect(lineagePath(from, at(-300, 0)).head).toEqual({
    x: -200,
    y: 50,
    angle: 180,
  });
  expect(lineagePath(from, at(20, 300)).head).toEqual({
    x: 70,
    y: 300,
    angle: 90,
  });
  expect(lineagePath(from, at(0, -300)).head).toEqual({
    x: 50,
    y: -200,
    angle: -90,
  });
  // Far apart is still a finite path.
  expect(lineagePath(from, at(1e6, -1e6)).d).not.toMatch(/NaN|Infinity/);
});

test("cards that overlap or sit on each other: a plain line, no arrowhead", () => {
  for (const to of [box, { x: 50, y: 50, w: 100, h: 100 }]) {
    const p = lineagePath(box, to);
    expect(p.head).toBeNull();
    expect(p.d).not.toMatch(/NaN|Infinity/);
  }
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
