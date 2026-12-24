// 画布: the rules of linking by the handle (0.9.16), tested without a window.
import { test, expect } from "@playwright/test";
import type { CanvasCard } from "../src/api";
import {
  canLinkFrom,
  cardUnder,
  closedSlot,
  handleCramped,
  judgeLink,
  linkableKinds,
  sourceStanding,
} from "../src/canvas/connect";
import type { Doc } from "../src/canvas/history";
import { addFrameCard, linkByDrop, MAX_REFERENCES } from "../src/canvas/script";

const box = { x: 0, y: 0, w: 100, h: 100 };
const image = (id: string, assetID = id): CanvasCard => ({
  ...box,
  id,
  kind: "image",
  assetID,
});
const script: CanvasCard = { ...box, id: "s", kind: "script", text: "" };
const shot = {
  ...box,
  id: "h",
  kind: "shot",
  scriptID: "s",
  order: 1,
  visual: "",
  narration: "",
  seconds: 5,
} as CanvasCard;
const film = { ...box, id: "f", kind: "film", scriptID: "s" } as CanvasCard;
const group: CanvasCard = { ...box, id: "g", kind: "group" };

const many = [1, 2, 3, 4, 5].map((n) => image(`i${n}`));
const doc: Doc = {
  cards: [...many, script, shot, film, group],
  links: [],
};
const full = (to: string, role: "character" | "reference"): Doc => ({
  ...doc,
  links: many
    .slice(0, MAX_REFERENCES)
    .map((c) => ({ id: `l${c.id}`, from: c.id, to, role })),
});

test("an image, a script and a shot have a handle; a film and a group have none", () => {
  expect(doc.cards.filter(canLinkFrom).map((c) => c.kind)).not.toContain(
    "film",
  );
  expect(canLinkFrom(group)).toBe(false);
  for (const c of [many[0], script, shot]) expect(canLinkFrom(c)).toBe(true);
});

test("either end may be dragged: the image is always the link's from", () => {
  const link = { ok: true, from: "i1", to: "h", role: "reference" };
  expect(judgeLink(doc, "i1", "h")).toEqual(link);
  expect(judgeLink(doc, "h", "i1")).toEqual(link);
  expect(judgeLink(doc, "s", "i1")).toMatchObject({
    ok: true,
    from: "i1",
    to: "s",
    role: "character",
  });
});

test("what may not be linked says why", () => {
  const why = (a: string, b: string, d = doc) => {
    const v = judgeLink(d, a, b);
    return v.ok ? "" : v.why;
  };
  expect(why("i1", "i2")).toBe("pair");
  expect(why("i1", "f")).toBe("pair");
  expect(why("s", "h")).toBe("needImage");
  expect(why("h", "f")).toBe("needImage");
  expect(why("i1", "i1")).toBe("gone");
  expect(why("i1", "nowhere")).toBe("gone");
  expect(why("i1", "h", full("h", "reference"))).toBe("linked");
  expect(why("i5", "h", full("h", "reference"))).toBe("full");
  expect(why("h", "i5", full("h", "reference"))).toBe("full");
  const splitting = (id: string) => id === "s";
  expect(judgeLink(doc, "i1", "h", splitting)).toMatchObject({
    why: "splitting",
  });
  expect(judgeLink(doc, "h", "i1", splitting)).toMatchObject({
    why: "splitting",
  });
  // The script itself stays: its 角色图 can be linked while it is split.
  expect(judgeLink(doc, "i1", "s", splitting).ok).toBe(true);
});

test("the script's characters take places of a shot, and a counted picture takes none", () => {
  const d = full("s", "character");
  expect(judgeLink(d, "i5", "h")).toMatchObject({
    why: "full",
    shared: MAX_REFERENCES,
  });
  expect(judgeLink(d, "i1", "h").ok).toBe(true);
  const copy = { ...d, cards: [...d.cards, image("i6", "i1")] };
  expect(judgeLink(copy, "i6", "h").ok).toBe(true);
});

test("Alt-drop's link keeps to the same cap", () => {
  const d = full("h", "reference");
  expect(linkByDrop(d, many[4], shot, () => "x")).toBe(d);
  expect(linkByDrop(doc, many[4], shot, () => "x").links).toHaveLength(1);
});

test("a full or splitting card offers no new picture", () => {
  expect(closedSlot(full("h", "reference"), shot)).toMatchObject({
    why: "full",
  });
  expect(closedSlot(doc, shot, () => true)).toEqual({ why: "splitting" });
  expect(closedSlot(doc, shot)).toBeNull();
  expect(closedSlot(full("s", "character"), many[0])).toBeNull();
});

test("on blank canvas only what can be linked, never 生成图片 or 分组", () => {
  expect(linkableKinds(many[0])).toEqual(["script", "imagegen", "videogen"]);
  expect(linkableKinds(script)).toEqual([
    "imagegen",
    "videogen",
    "audiogen",
    "pick",
    "import",
  ]);
  expect(linkableKinds(shot)).toEqual(["pick", "import"]);
  expect(linkableKinds(film)).toEqual([]);
});

test("the card under the line's end: a taker first, else the top card; a group is background", () => {
  const p = { x: 50, y: 50 };
  const cards = [shot, image("top"), group];
  expect(cardUnder(cards, p, (c) => c.id === "h")?.id).toBe("h");
  expect(cardUnder(cards, p, () => false)?.id).toBe("top");
  expect(cardUnder([group], p, () => true)).toBeNull();
  expect(cardUnder(cards, { x: 500, y: 500 }, () => true)).toBeNull();
});

test("the handle moves inside beside a neighbour, and is not for the pointer on a small card", () => {
  const at = (id: string, x: number, y: number, w = 200, h = 150) =>
    ({ ...image(id), x, y, w, h }) as CanvasCard;
  const of = (cards: CanvasCard[], k = 1) =>
    cards
      .filter((c) => c.kind === "image")
      .map((c) => [c.id, handleCramped(c, cards, k)])
      .filter(([, how]) => how !== "");
  const pair = [at("a", 0, 0), at("b", 224, 0)];
  // The canvas's own gap (24) leaves room; 10 does not.
  expect(of(pair)).toEqual([]);
  expect(of([at("a", 0, 0), at("b", 210, 0)])).toEqual([["a", "inside"]]);
  // Zoomed out the same gap is smaller on screen: inside, until the card itself
  // is too small.
  expect(of(pair, 0.58)).toEqual([["a", "inside"]]);
  expect(of([at("a", 0, 0)], 0.3)).toEqual([["a", "off"]]);
  // A neighbour lying on the right side leaves no room inside either.
  expect(of([at("a", 0, 0), at("b", 190, 0)])).toEqual([["a", "off"]]);
  // A picture lying on a 文字稿 keeps its handle; a 分组 is background.
  const under = { ...script, x: -50, y: -50, w: 600, h: 500 } as CanvasCard;
  expect(of([under, at("a", 0, 0)])).toEqual([]);
  expect(of([at("a", 0, 0), { ...group, x: 190, w: 400 }])).toEqual([]);
  // Beside a card further down: nothing is in the way.
  expect(of([at("a", 0, 0), at("b", 210, 200)])).toEqual([]);
});

test("new pictures: a source that went, or a shot being split, is not linked", () => {
  const no = () => false;
  expect(sourceStanding(doc, "h", no)).toBe("ok");
  expect(sourceStanding(doc, "nowhere", no)).toBe("gone");
  expect(sourceStanding(doc, "h", () => true)).toBe("splitting");
  expect(sourceStanding(doc, "s", () => true)).toBe("ok");
});

test("the cut-out last frame keeps to the cap: a full next shot gets no link", () => {
  const next = { ...shot, id: "h2", order: 2 } as CanvasCard;
  const links = full("h2", "reference").links;
  const d: Doc = { cards: [...doc.cards, next], links };
  const frame = { ...box, id: "n", assetID: "new" };
  const res = addFrameCard(d, "h", "last", frame, "lx")!;
  expect(res.full?.id).toBe("h2");
  expect(res.to).toBeUndefined();
  expect(res.doc.links).toBe(d.links);
  expect(res.doc.cards).toHaveLength(d.cards.length + 1);
});
