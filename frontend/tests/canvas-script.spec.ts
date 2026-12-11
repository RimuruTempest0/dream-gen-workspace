// 画布 (0.9.1): the pure parts of 文字稿 and 镜头, tested without a window: the
// fingerprint (the same vectors as the Go test), the stale mark, putting a split
// on the canvas as one step, deleting a script with its shots, finished image
// requests becoming candidates, and the undo history around them.
import { test, expect } from "@playwright/test";
import type {
  CanvasCard,
  CanvasScriptCard,
  CanvasShotCard,
  CanvasSplit,
  ShotImageState,
} from "../src/api";
import {
  UNSENT_GRACE_MS,
  UnsentTracker,
  addCandidates,
  applySplit,
  chosenOf,
  clampShotCount,
  estimateShots,
  fingerprint,
  forgetRequests,
  linkBetween,
  linkSlot,
  addLinks,
  MAX_REFERENCES,
  linkByDrop,
  linkMidpoint,
  linkTarget,
  mergeRequests,
  mergeRequestsCounted,
  narrationSeconds,
  ownStates,
  paceOf,
  pendingRequests,
  recordRequests,
  removeCards,
  SHOT_MAX_LINES,
  SHOT_MIN_LINES,
  shotCountOf,
  shotLinesFor,
  shotRange,
  shotSeconds,
  shotSize,
  shotsMaking,
  shotsOf,
  splitFits,
  splitStatus,
  stillMaking,
  latestRequestFailed,
  shotIdsWhere,
  staleScripts,
  textLines,
  unlink,
  updateStates,
  withSplitSettings,
  type Doc,
  type MergeGuard,
} from "../src/canvas/script";
import {
  commit,
  mapAll,
  redo,
  startHistory,
  undo,
} from "../src/canvas/history";

let n = 0;
const id = () => `id-${++n}`;
const script = (text: string, extra: Partial<CanvasScriptCard> = {}) =>
  ({
    id: "s1",
    kind: "script",
    x: 0,
    y: 0,
    w: 380,
    h: 560,
    text,
    ...extra,
  }) as CanvasScriptCard;
const shot = (i: number, extra: Partial<CanvasShotCard> = {}) =>
  ({
    id: `h${i}`,
    kind: "shot",
    x: 500,
    y: 0,
    w: 340,
    h: 600,
    scriptID: "s1",
    order: i,
    narration: `旁白${i}`,
    visual: `画面${i}`,
    seconds: 4,
    ...extra,
  }) as CanvasShotCard;
const image = (name: string): CanvasCard => ({
  id: name,
  kind: "image",
  x: 0,
  y: 700,
  w: 100,
  h: 100,
  assetID: `asset-${name}`,
});
/** A guard that believes "unsent" at once (or never), and has nothing being sent. */
const guard = (unsent = true, sending: string[] = []): MergeGuard => ({
  sending: new Set(sending),
  unsent: () => unsent,
});
const job = (extra: Partial<CanvasSplit> = {}): CanvasSplit => ({
  id: "job-1",
  canvasID: "c1",
  cardID: "s1",
  state: "done",
  startedAt: "2026-11-25T10:00:00Z",
  splitAt: fingerprint("甲。乙。丙。"),
  look: "短发女孩，暖色调",
  shots: [
    { narration: "甲。", visual: "画面甲", seconds: 3 },
    { narration: "乙。", visual: "画面乙", seconds: 3, check: true },
    { narration: "丙。", visual: "画面丙", seconds: 3 },
  ],
  ...extra,
});

test("the fingerprint is the same as the program's", () => {
  // The vectors of TestScriptFingerprint in internal/core/canvas_script_test.go.
  expect(fingerprint("")).toBe("0:811c9dc5");
  expect(fingerprint("a")).toBe("1:e40c292c");
  expect(fingerprint("你好，世界")).toBe("5:e57e15b6");
  expect(fingerprint("line1\nline2")).toBe("11:42270570");
  expect(fingerprint("Hello 😀 world")).toBe("13:33c044d0");
  // Line endings do not matter, anything else does.
  expect(fingerprint("a\r\nb")).toBe(fingerprint("a\nb"));
  expect(fingerprint("a\rb")).toBe(fingerprint("a\nb"));
  expect(fingerprint("a b")).not.toBe(fingerprint("a  b"));
});

test("a script is stale once its text is not the one that was split", () => {
  const text = "甲。乙。丙。";
  const cards: CanvasCard[] = [
    script(text, { splitAt: fingerprint(text) }),
    shot(1),
  ];
  expect(staleScripts(cards).size).toBe(0);
  cards[0] = script(text + "新的一句。", { splitAt: fingerprint(text) });
  expect([...staleScripts(cards)]).toEqual(["s1"]);
  // A script that was never split, or has no shots, is not stale.
  expect(staleScripts([script("x"), shot(1)]).size).toBe(0);
  expect(staleScripts([script("x", { splitAt: fingerprint("y") })]).size).toBe(
    0,
  );
});

test("a split goes on the canvas in one undoable step and leaves the rest alone", () => {
  const text = "甲。乙。丙。";
  const doc: Doc = {
    cards: [script(text, { x: 100, y: 50 }), image("i1"), image("i2")],
    links: [{ id: "l1", from: "i1", to: "s1", role: "character" }],
  };
  const after = applySplit(doc, job(), id, "9:16")!;
  expect(after).not.toBeNull();
  const s = after.cards.find((c) => c.id === "s1") as CanvasScriptCard;
  expect(s.look).toBe("短发女孩，暖色调");
  expect(s.splitAt).toBe(fingerprint(text));
  expect(s.text).toBe(text);
  const shots = shotsOf(after.cards, "s1");
  expect(
    shots.map((x) => [x.order, x.narration, x.visual, x.check ?? false]),
  ).toEqual([
    [1, "甲。", "画面甲", false],
    [2, "乙。", "画面乙", true],
    [3, "丙。", "画面丙", false],
  ]);
  // To the right of the script, in one row, not on top of one another.
  const size = shotSize("9:16", SHOT_MIN_LINES);
  expect(shots[0].x).toBeGreaterThan(s.x + s.w);
  expect(shots[1].x).toBe(shots[0].x + size.w + 24);
  expect(new Set(shots.map((x) => x.y)).size).toBe(1);
  expect(shots.every((x) => x.w === size.w && x.h === size.h)).toBe(true);
  // The images and the link of the character image stay.
  expect(after.cards.filter((c) => c.kind === "image")).toHaveLength(2);
  expect(after.links).toEqual(doc.links);
  // One step: undo takes all of it back, redo puts it again.
  const h = commit(startHistory(doc), after);
  expect(undo(h).present.cards).toHaveLength(3);
  expect(redo(undo(h)).present.cards).toHaveLength(6);
  // More than four shots start a second row.
  const many = applySplit(
    doc,
    job({
      shots: Array.from({ length: 6 }, (_, i) => ({
        narration: `${i}`,
        visual: "v",
        seconds: 3,
      })),
    }),
    id,
  )!;
  const rows = new Set(shotsOf(many.cards, "s1").map((x) => x.y));
  expect(rows.size).toBe(2);
});

test("splitting again replaces the shots and the links that ended at them", () => {
  const doc: Doc = {
    cards: [script("甲。乙。丙。"), shot(1), shot(2), image("i1")],
    links: [
      { id: "l1", from: "i1", to: "h1", role: "reference" },
      { id: "l2", from: "i1", to: "s1", role: "character" },
    ],
  };
  const after = applySplit(doc, job(), id)!;
  expect(shotsOf(after.cards, "s1")).toHaveLength(3);
  expect(after.cards.some((c) => c.id === "h1" || c.id === "h2")).toBe(false);
  expect(after.links.map((l) => l.id)).toEqual(["l2"]);
});

test("a 人物与画风 the customer wrote is kept when the shots are split again", () => {
  const doc: Doc = {
    cards: [script("甲。乙。丙。", { look: "我自己写的画风" })],
    links: [],
  };
  const after = applySplit(doc, job(), id)!;
  expect(
    (after.cards.find((c) => c.id === "s1") as CanvasScriptCard).look,
  ).toBe("我自己写的画风");
  // An empty one is filled in by the AI model's.
  const blank = applySplit(
    { cards: [script("甲。乙。丙。", { look: "  " })], links: [] },
    job(),
    id,
  )!;
  expect((blank.cards[0] as CanvasScriptCard).look).toBe("短发女孩，暖色调");
});

test("a split whose script is gone, or that failed, changes nothing", () => {
  const doc: Doc = { cards: [image("i1")], links: [] };
  expect(applySplit(doc, job(), id)).toBeNull();
  expect(
    applySplit(
      { cards: [script("x")], links: [] },
      job({ state: "failed", shots: undefined }),
      id,
    ),
  ).toBeNull();
  expect(
    applySplit({ cards: [script("x")], links: [] }, job({ shots: [] }), id),
  ).toBeNull();
});

test("deleting a script takes its shots and their links, deleting a shot only itself", () => {
  const doc: Doc = {
    cards: [script("x"), shot(1), shot(2), image("i1")],
    links: [
      { id: "l1", from: "i1", to: "h1", role: "reference" },
      { id: "l2", from: "i1", to: "s1", role: "character" },
    ],
  };
  const noScript = removeCards(doc, new Set(["s1"]));
  expect(noScript.cards.map((c) => c.id)).toEqual(["i1"]);
  expect(noScript.links).toEqual([]);
  const noShot = removeCards(doc, new Set(["h1"]));
  expect(noShot.cards.map((c) => c.id)).toEqual(["s1", "h2", "i1"]);
  expect(noShot.links.map((l) => l.id)).toEqual(["l2"]);
});

test("finished requests become candidates, unsent ones are forgotten, the rest wait", () => {
  const states = new Map<string, ShotImageState>([
    [
      "r-done",
      { requestID: "r-done", state: "done", assetIDs: ["a1", "a2"], failed: 0 },
    ],
    [
      "r-wait",
      { requestID: "r-wait", state: "waiting", assetIDs: [], failed: 0 },
    ],
    [
      "r-fail",
      {
        requestID: "r-fail",
        state: "failed",
        assetIDs: [],
        failed: 2,
        error: "x",
      },
    ],
    [
      "r-gone",
      { requestID: "r-gone", state: "unsent", assetIDs: [], failed: 0 },
    ],
  ]);
  const s = shot(1, { requests: ["r-done", "r-wait", "r-fail", "r-gone"] });
  const merged = mergeRequests(s, states, guard());
  expect(merged.candidates).toEqual(["a1", "a2"]);
  expect(merged.requests).toEqual(["r-wait", "r-fail"]);
  // A request being sent right now is not "unsent".
  const sending = mergeRequests(
    shot(1, { requests: ["r-gone"] }),
    states,
    guard(true, ["r-gone"]),
  );
  expect(sending.requests).toEqual(["r-gone"]);
  // Unknown to the lookup: kept. Nothing to do: the same card comes back.
  expect(
    mergeRequests(shot(1, { requests: ["r-new"] }), states, guard()).requests,
  ).toEqual(["r-new"]);
  const plain = shot(1);
  expect(mergeRequests(plain, states, guard())).toBe(plain);
  // When the last request is done, the list is gone from the card.
  const last = mergeRequests(
    shot(1, { requests: ["r-done"] }),
    states,
    guard(),
  );
  expect(last.requests).toBeUndefined();
  // The same images arriving twice are not added twice.
  expect(
    mergeRequests({ ...merged, requests: ["r-done"] }, states, guard())
      .candidates,
  ).toEqual(["a1", "a2"]);
});

test("a shot keeps at most eight candidates and never drops the chosen one", () => {
  const ids = Array.from({ length: 8 }, (_, i) => `a${i}`);
  const s = shot(1, { candidates: ids, chosen: "a0" });
  const more = addCandidates(s, ["b1", "b2"]);
  expect(more).toHaveLength(8);
  expect(more).toContain("a0");
  expect(more).toContain("b2");
  expect(more).not.toContain("a1");
  expect(chosenOf(shot(1, { candidates: ["x", "y"] }))).toBe("x");
  expect(chosenOf(shot(1, { candidates: ["x", "y"], chosen: "y" }))).toBe("y");
  expect(chosenOf(shot(1, { candidates: ["x"], chosen: "gone" }))).toBe("x");
  expect(chosenOf(shot(1))).toBe("");
});

test("requests are recorded before sending and forgotten when they were not queued", () => {
  const doc: Doc = {
    cards: [shot(1, { requests: ["old-failed"] }), shot(2), image("i1")],
    links: [],
  };
  const out = recordRequests(doc, [
    { cardID: "h1", requestID: "new-1", replaces: "old-failed" },
    { cardID: "h2", requestID: "new-2" },
  ]);
  expect(pendingRequests(out.cards)).toEqual(["new-1", "new-2"]);
  expect(recordRequests(doc, [])).toBe(doc);
  const back = forgetRequests(out, ["new-1"]);
  expect(pendingRequests(back.cards)).toEqual(["new-2"]);
  expect((back.cards[0] as CanvasShotCard).requests).toBeUndefined();
  // At most eight are kept, the oldest go.
  let many = doc;
  for (let i = 0; i < 10; i++)
    many = recordRequests(many, [{ cardID: "h2", requestID: `r${i}` }]);
  expect((many.cards[1] as CanvasShotCard).requests).toEqual(
    Array.from({ length: 8 }, (_, i) => `r${i + 2}`),
  );
});

test("images that arrive are in every undo step, so undoing never takes them back", () => {
  const start: Doc = { cards: [shot(1, { requests: ["r1"] })], links: [] };
  let h = startHistory(start);
  h = commit(h, {
    ...start,
    cards: [{ ...start.cards[0], visual: "改过的画面" } as CanvasCard],
  });
  const states = new Map<string, ShotImageState>([
    ["r1", { requestID: "r1", state: "done", assetIDs: ["a1"], failed: 0 }],
  ]);
  const merge = (d: Doc): Doc => ({
    ...d,
    cards: d.cards.map((c) =>
      c.kind === "shot" ? mergeRequests(c, states, guard()) : c,
    ),
  });
  h = mapAll(h, merge);
  expect((h.present.cards[0] as CanvasShotCard).candidates).toEqual(["a1"]);
  const undone = undo(h);
  expect((undone.present.cards[0] as CanvasShotCard).visual).toBe("画面1");
  expect((undone.present.cards[0] as CanvasShotCard).candidates).toEqual([
    "a1",
  ]);
  // Nothing to change: the same history.
  expect(mapAll(h, (d) => d)).toBe(h);
});

test("an image goes with a script as a character image and with a shot as a reference", () => {
  expect(linkBetween(image("i1"), script("x"))).toEqual({
    from: "i1",
    to: "s1",
    role: "character",
  });
  expect(linkBetween(shot(1), image("i1"))).toEqual({
    from: "i1",
    to: "h1",
    role: "reference",
  });
  expect(linkBetween(image("i1"), image("i2"))).toBeNull();
  expect(linkBetween(script("x"), shot(1))).toBeNull();
});

const linkOf = (from: string, to: string, role: string) => ({
  id: `l-${from}-${to}`,
  from,
  to,
  role,
});

test("a script's slot shows its character images, a shot's slot its reference images", () => {
  const doc: Doc = {
    cards: [script("x"), shot(1), image("i1"), image("i2")],
    links: [linkOf("i1", "s1", "character"), linkOf("i2", "h1", "reference")],
  };
  const s = linkSlot(doc, doc.cards[0])!;
  expect(s.role).toBe("character");
  expect(s.images).toEqual([
    { linkID: "l-i1-s1", cardID: "i1", assetID: "asset-i1" },
  ]);
  expect(s.room).toBe(MAX_REFERENCES - 1);
  const h = linkSlot(doc, doc.cards[1])!;
  expect(h.role).toBe("reference");
  expect(h.images.map((x) => x.cardID)).toEqual(["i2"]);
  // The character image of the script takes one of the shot's four places.
  expect(h.room).toBe(MAX_REFERENCES - 2);
  expect(h.shared).toBe(1);
  // Other cards have no slot.
  expect(linkSlot(doc, doc.cards[2])).toBeNull();
});

test("a slot is full at four images, the character images counted with the reference images of a shot", () => {
  const cards = [
    script("x"),
    shot(1),
    shot(2),
    ...["i1", "i2", "i3", "i4", "i5"].map(image),
  ];
  const doc: Doc = {
    cards,
    links: [
      linkOf("i1", "s1", "character"),
      linkOf("i2", "s1", "character"),
      linkOf("i3", "h1", "reference"),
      linkOf("i4", "h1", "reference"),
    ],
  };
  expect(linkSlot(doc, cards[0])!.room).toBe(2);
  // 2 character images + 2 reference images: no place left on the first shot;
  // the second shot still has the 2 the characters leave.
  expect(linkSlot(doc, cards[1])!.room).toBe(0);
  expect(linkSlot(doc, cards[2])!.room).toBe(2);
  // The same picture twice is one place (the program drops the second).
  const twice: Doc = {
    cards: [...cards, { ...image("i6"), assetID: "asset-i1" } as CanvasCard],
    links: [...doc.links, linkOf("i6", "h1", "reference")],
  };
  expect(linkSlot(twice, cards[1])!.room).toBe(0);
  expect(linkSlot(twice, cards[2])!.room).toBe(2);
});

test("linking pictures to a slot is one new document, skips what is linked and stops at the places left", () => {
  const cards = [
    script("x"),
    shot(1),
    ...["i1", "i2", "i3", "i4", "i5"].map(image),
  ];
  const doc: Doc = { cards, links: [linkOf("i1", "h1", "reference")] };
  // The same card again adds nothing (and the document is the same object).
  expect(addLinks(doc, "h1", ["i1"], id)).toBe(doc);
  const more = addLinks(doc, "h1", ["i1", "i2", "i3"], id);
  expect(more.cards).toBe(doc.cards);
  expect(more.links.map((l) => [l.from, l.to, l.role])).toEqual([
    ["i1", "h1", "reference"],
    ["i2", "h1", "reference"],
    ["i3", "h1", "reference"],
  ]);
  // Four places: one is taken, so only three of the next four go in.
  const full = addLinks(doc, "h1", ["i2", "i3", "i4", "i5"], id);
  expect(full.links.filter((l) => l.to === "h1")).toHaveLength(MAX_REFERENCES);
  expect(full.links.some((l) => l.from === "i5")).toBe(false);
  // A script takes character images.
  const chars = addLinks(doc, "s1", ["i2"], id);
  expect(chars.links.at(-1)).toMatchObject({
    from: "i2",
    to: "s1",
    role: "character",
  });
  // The ids are the caller's, one per new link, in order.
  let k = 0;
  const own = addLinks(doc, "h1", ["i2", "i3"], () => `link-${++k}`);
  expect(own.links.slice(-2).map((l) => l.id)).toEqual(["link-1", "link-2"]);
  expect(addLinks(doc, "h1", ["i1"], () => `link-${++k}`)).toBe(doc);
  expect(k).toBe(2);
  // A card that is not an image, or a target without a slot, adds nothing.
  expect(addLinks(doc, "h1", ["s1"], id)).toBe(doc);
  expect(addLinks(doc, "i2", ["i3"], id)).toBe(doc);
});

test("dropping an image on a card with Alt held finds the card that takes it", () => {
  const s = script("x", { x: 0, y: 0, w: 380, h: 560 });
  const h1 = shot(1, { x: 500, y: 0, w: 340, h: 600 });
  const i1 = image("i1");
  const i2 = { ...image("i2"), x: 480, y: 20 };
  const cards = [s, h1, i2, i1];
  expect(linkTarget(cards, i1, { x: 100, y: 100 })?.id).toBe("s1");
  expect(linkTarget(cards, i1, { x: 600, y: 300 })?.id).toBe("h1");
  // An image lying on the shot does not take another image: the shot below does.
  expect(linkTarget(cards, i1, { x: 500, y: 40 })?.id).toBe("h1");
  // Empty canvas, the card's own place, and cards that do not go together.
  expect(linkTarget(cards, i1, { x: 2000, y: 2000 })).toBeNull();
  expect(linkTarget(cards, i1, { x: 50, y: 750 })).toBeNull();
  expect(linkTarget(cards, s, { x: 600, y: 300 })).toBeNull();
});

test("a link made by dropping leaves the image where it was and is one undo step", () => {
  const i1 = image("i1");
  const doc: Doc = { cards: [script("x"), shot(1), i1], links: [] };
  const target = doc.cards[1];
  const linked = linkByDrop(doc, i1, target, () => "link-1");
  expect(linked.links).toEqual([
    { id: "link-1", from: "i1", to: "h1", role: "reference" },
  ]);
  // The cards are the very same ones: nothing moved.
  expect(linked.cards).toBe(doc.cards);
  expect(linked.cards[2]).toMatchObject({ x: 0, y: 700 });
  // A script takes it as a character image.
  expect(linkByDrop(doc, i1, doc.cards[0], () => "l2").links[0].role).toBe(
    "character",
  );
  // One undo step takes the link away and leaves the cards as they were.
  const h = commit(startHistory(doc), linked);
  expect(h.past.length).toBe(1);
  expect(undo(h).present).toBe(doc);
  // The same link twice is no new link, and no history step.
  expect(linkByDrop(linked, i1, target, () => "link-2")).toBe(linked);
  // Cards that do not go together make no link.
  expect(linkByDrop(doc, doc.cards[0], doc.cards[1], () => "x")).toBe(doc);
});

test("unlink takes one link away and nothing else", () => {
  const doc: Doc = {
    cards: [script("x"), shot(1), image("i1")],
    links: [
      { id: "a", from: "i1", to: "h1", role: "reference" },
      { id: "b", from: "i1", to: "s1", role: "character" },
    ],
  };
  const next = unlink(doc, "a");
  expect(next.links.map((l) => l.id)).toEqual(["b"]);
  expect(next.cards).toBe(doc.cards);
  expect(unlink(doc, "nope")).toBe(doc);
});

test("the mark to cut a link sits in the middle of what shows between the two cards", () => {
  const a = { x: 0, y: 0, w: 100, h: 100 };
  // Level: from a's edge (100) to b's edge (400).
  const level = linkMidpoint(a, { x: 400, y: 0, w: 300, h: 100 });
  expect(level.x).toBeCloseTo(250);
  expect(level.y).toBeCloseTo(50);
  // Slanting: centres (50,50) and (350,250), the line leaves a at 1/6 and enters b at 5/6.
  const m = linkMidpoint(a, { x: 300, y: 200, w: 100, h: 100 });
  expect(m.x).toBeCloseTo(200);
  expect(m.y).toBeCloseTo(150);
  // Cards that touch or overlap: nothing shows between them, the middle of the centres.
  const near = linkMidpoint(a, { x: 50, y: 0, w: 100, h: 100 });
  expect(near.x).toBeCloseTo(75);
  expect(near.y).toBeCloseTo(50);
});

test("a shot card is tall enough for two pictures of the canvas's proportion", () => {
  const tall = shotSize("9:16");
  const wide = shotSize("16:9");
  const square = shotSize("1:1");
  expect(tall.h).toBeGreaterThan(square.h);
  expect(square.h).toBeGreaterThan(wide.h);
  expect(tall.w).toBe(wide.w);
  expect(shotSize("nonsense").h).toBeGreaterThan(0);
});

test("a split makes its shot cards as tall as their texts need, all the same", () => {
  expect(textLines("清晨的海边，风很轻。")).toBe(1);
  expect(textLines("a".repeat(100))).toBe(3);
  expect(textLines("字".repeat(60))).toBe(3);
  expect(textLines("一行\n两行\n三行")).toBe(3);
  expect(textLines("字".repeat(1000))).toBe(4); // four lines are shown
  const short = [{ narration: "甲。", visual: "画面甲" }];
  const long = [
    ...short,
    { narration: "字".repeat(60), visual: "画".repeat(80) },
  ];
  expect(shotLinesFor(short)).toBe(SHOT_MIN_LINES);
  expect(shotLinesFor(long)).toBe(7);
  expect(
    shotLinesFor([{ narration: "字".repeat(500), visual: "画".repeat(500) }]),
  ).toBe(SHOT_MAX_LINES);
  expect(shotSize("9:16", shotLinesFor(short)).h).toBeLessThan(
    shotSize("9:16").h,
  );
  // The cards of one split share one size, made for the fullest of them.
  const after = applySplit(
    { cards: [script("x")], links: [] },
    job({
      shots: long.map((x) => ({ ...x, seconds: 3 })),
    }),
    id,
  )!;
  const tall = shotSize("9:16", 7).h;
  expect(shotsOf(after.cards, "s1").map((c) => c.h)).toEqual([tall, tall]);
});

// ---- review fixes -----------------------------------------------------------------------

test("a split job is put on the canvas once: the script carries its id", () => {
  const doc: Doc = { cards: [script("甲。乙。丙。")], links: [] };
  expect(splitStatus(doc, job())).toBe("put");
  const after = applySplit(doc, job(), id)!;
  expect((after.cards[0] as CanvasScriptCard).splitJob).toBe("job-1");
  // The same job found again (it was not dismissed): nothing is replaced, so
  // what the customer did to the shots since is safe.
  expect(splitStatus(after, job())).toBe("applied");
  expect(applySplit(after, job(), id)).toBeNull();
  const worked: Doc = {
    ...after,
    cards: after.cards.map((c) =>
      c.kind === "shot" && c.order === 2
        ? ({
            ...c,
            visual: "我改过的",
            candidates: ["a1"],
            chosen: "a1",
          } as CanvasCard)
        : c,
    ),
  };
  expect(splitStatus(worked, job())).toBe("applied");
  // A newer job of the same script is another job and does replace the shots.
  expect(splitStatus(worked, job({ id: "job-2" }))).toBe("put");
  expect(splitStatus({ cards: [image("i1")], links: [] }, job())).toBe("gone");
});

test("a split that would take the canvas past its card limit does not fit", () => {
  const filler = Array.from({ length: 1995 }, (_, i) => image(`f${i}`));
  const doc: Doc = { cards: [script("x"), ...filler], links: [] };
  expect(doc.cards).toHaveLength(1996);
  expect(splitFits(doc, job())).toBe(true); // 1996 + 3 = 1999
  expect(
    splitFits(
      doc,
      job({
        shots: Array.from({ length: 6 }, (_, i) => ({
          narration: `${i}`,
          visual: "v",
          seconds: 3,
        })),
      }),
    ),
  ).toBe(false);
  // The shots the script has now go away, which makes room.
  const withShots: Doc = {
    cards: [...doc.cards, shot(1), shot(2), shot(3)],
    links: [],
  };
  expect(splitFits(withShots, job())).toBe(true);
});

test("images that failed are counted on the shot and cleared when more are asked for", () => {
  const states = new Map<string, ShotImageState>([
    ["r1", { requestID: "r1", state: "done", assetIDs: ["a1"], failed: 1 }],
  ]);
  const merged = mergeRequests(shot(1, { requests: ["r1"] }), states, guard());
  expect(merged.candidates).toEqual(["a1"]);
  expect(merged.requests).toBeUndefined();
  expect(merged.missed).toBe(1);
  // Merging the same shot again changes nothing (no request is left).
  expect(mergeRequests(merged, states, guard())).toBe(merged);
  // Drawing more clears the note.
  const out = recordRequests({ cards: [merged], links: [] }, [
    { cardID: "h1", requestID: "r2" },
  ]);
  expect((out.cards[0] as CanvasShotCard).missed).toBeUndefined();
  expect((out.cards[0] as CanvasShotCard).requests).toEqual(["r2"]);
});

test("pushing candidates past eight keeps the chosen one and counts what made room", () => {
  const ids = Array.from({ length: 8 }, (_, i) => `a${i}`);
  const states = new Map<string, ShotImageState>([
    [
      "r1",
      { requestID: "r1", state: "done", assetIDs: ["b1", "b2"], failed: 0 },
    ],
  ]);
  const r = mergeRequestsCounted(
    shot(1, { candidates: ids, chosen: "a3", requests: ["r1"] }),
    states,
    guard(),
  );
  expect(r.dropped).toBe(2);
  expect(r.shot.candidates).toHaveLength(8);
  expect(r.shot.candidates).toContain("a3");
  expect(r.shot.candidates).toContain("b2");
  expect(r.shot.chosen).toBe("a3");
  // With nothing chosen the first one (the one shown) stays too.
  const first = addCandidates(shot(1, { candidates: ids }), ["b1"]);
  expect(first).toContain("a0");
  expect(first).toHaveLength(8);
  expect(mergeRequestsCounted(shot(1), states, guard()).dropped).toBe(0);
});

test("recording requests drops the oldest that are not being made, never one that is", () => {
  const eight = Array.from({ length: 8 }, (_, i) => `q${i}`);
  const doc: Doc = { cards: [shot(1, { requests: eight })], links: [] };
  // q0 is being made, q1 failed: the failed one goes, not the oldest.
  const out = recordRequests(
    doc,
    [{ cardID: "h1", requestID: "new" }],
    (rid) => rid === "q0",
  );
  expect((out.cards[0] as CanvasShotCard).requests).toEqual([
    "q0",
    ...eight.slice(2),
    "new",
  ]);
  // The ones just recorded are never the ones that make room.
  const two = recordRequests(
    { cards: [shot(1, { requests: eight.slice(0, 7) })], links: [] },
    [
      { cardID: "h1", requestID: "n1" },
      { cardID: "h1", requestID: "n2" },
    ],
    () => true,
  );
  expect((two.cards[0] as CanvasShotCard).requests).toContain("n1");
  expect((two.cards[0] as CanvasShotCard).requests).toContain("n2");
  expect((two.cards[0] as CanvasShotCard).requests).toHaveLength(8);
});

test("a request is unsent only after two answers in a row and the grace period", () => {
  let now = 1_000_000;
  const t = new UnsentTracker(UNSENT_GRACE_MS, () => now);
  const unsent = (rid: string): ShotImageState => ({
    requestID: rid,
    state: "unsent",
    assetIDs: [],
    failed: 0,
  });
  t.note(["r1"]);
  t.observe([unsent("r1")]);
  t.observe([unsent("r1")]);
  // Two answers, but the request is young: it may still be on its way.
  expect(t.isUnsent("r1")).toBe(false);
  now += UNSENT_GRACE_MS - 1;
  expect(t.isUnsent("r1")).toBe(false);
  now += 1;
  expect(t.isUnsent("r1")).toBe(true);
  // One answer that says something else starts the count again.
  t.observe([{ ...unsent("r1"), state: "waiting" }]);
  expect(t.isUnsent("r1")).toBe(false);
  t.observe([unsent("r1")]);
  expect(t.isUnsent("r1")).toBe(false);
  t.observe([unsent("r1")]);
  expect(t.isUnsent("r1")).toBe(true);
  // A request first seen now (the page was opened in the middle of sending)
  // gets its grace from this moment.
  t.note(["r2"]);
  t.observe([unsent("r2"), unsent("r2")]);
  expect(t.isUnsent("r2")).toBe(false);
  now += UNSENT_GRACE_MS;
  expect(t.isUnsent("r2")).toBe(true);
  // Unknown requests and forgotten ones are never "unsent".
  expect(t.isUnsent("never-seen")).toBe(false);
  t.prune(new Set(["r1"]));
  expect(t.isUnsent("r2")).toBe(false);
  // And the guard keeps a young request on the card whatever one answer says.
  const young = new UnsentTracker(UNSENT_GRACE_MS, () => now);
  young.note(["r3"]);
  young.observe([unsent("r3")]);
  const states = new Map([["r3", unsent("r3")]]);
  const kept = mergeRequests(shot(1, { requests: ["r3"] }), states, {
    sending: new Set(),
    unsent: (x) => young.isUnsent(x),
  });
  expect(kept.requests).toEqual(["r3"]);
});

test("states keep their objects when nothing changed, and a shot gets only its own", () => {
  const st = (rid: string, state: ShotImageState["state"]): ShotImageState => ({
    requestID: rid,
    state,
    assetIDs: [],
    failed: 0,
  });
  const old = new Map([
    ["a", st("a", "waiting")],
    ["b", st("b", "failed")],
  ]);
  const live = new Set(["a", "b"]);
  // The same answer again: the same map comes back.
  expect(updateStates(old, [st("a", "waiting")], live)).toBe(old);
  const next = updateStates(old, [st("a", "done")], live);
  expect(next).not.toBe(old);
  expect(next.get("b")).toBe(old.get("b"));
  expect(next.get("a")?.state).toBe("done");
  // States of requests that left the cards are dropped.
  expect(updateStates(next, [], new Set(["a"])).has("b")).toBe(false);
  // A shot's own states are the same map until one of them changes.
  const mine = ownStates(undefined, ["a"], next);
  expect([...mine.keys()]).toEqual(["a"]);
  const other = updateStates(next, [st("b", "waiting")], live);
  expect(ownStates(mine, ["a"], other)).toBe(mine);
  const changed = updateStates(other, [st("a", "failed")], live);
  expect(ownStates(mine, ["a"], changed)).not.toBe(mine);
});

test("the shots of a script that wait for images are known from their requests", () => {
  const cards: CanvasCard[] = [
    script("x"),
    shot(1, { requests: ["r-wait"] }),
    shot(2, { requests: ["r-failed"] }),
    shot(3, { requests: ["r-unknown"] }),
    shot(4),
  ];
  const states = new Map<string, ShotImageState>([
    [
      "r-wait",
      { requestID: "r-wait", state: "waiting", assetIDs: [], failed: 0 },
    ],
    [
      "r-failed",
      { requestID: "r-failed", state: "failed", assetIDs: [], failed: 2 },
    ],
  ]);
  expect(shotsMaking(cards, "s1", states).map((c) => c.id)).toEqual([
    "h1",
    "h3",
  ]);
  expect(shotsMaking(cards, "other", states)).toEqual([]);
});

test("the shots whose requests fit a question are one set, whichever question", () => {
  const cards: CanvasCard[] = [
    script("x"),
    shot(1, { requests: ["r-wait"] }),
    shot(2, { requests: ["r-failed"] }),
    shot(3, { requests: ["r-unknown"] }),
    shot(4),
  ];
  const states = new Map<string, ShotImageState>([
    [
      "r-wait",
      { requestID: "r-wait", state: "waiting", assetIDs: [], failed: 0 },
    ],
    [
      "r-failed",
      { requestID: "r-failed", state: "failed", assetIDs: [], failed: 2 },
    ],
  ]);
  expect(
    shotIdsWhere(cards, (s) =>
      (s.requests ?? []).some((r) => stillMaking(states, r)),
    ),
  ).toEqual(new Set(["h1", "h3"]));
  expect(
    shotIdsWhere(cards, (s) =>
      (s.requests ?? []).some((r) => states.get(r)?.state === "failed"),
    ),
  ).toEqual(new Set(["h2"]));
  // Only shots are asked: a script card has no requests.
  expect(shotIdsWhere(cards, () => true)).toEqual(
    new Set(["h1", "h2", "h3", "h4"]),
  );
});

test("a request failed only counts while it is the latest and nothing came of the shot since: a retry that went through is not a failed shot", () => {
  const failed = (id: string) => id.startsWith("bad");
  // The latest request failed and the shot has nothing: it failed.
  expect(latestRequestFailed(["bad1"], false, failed)).toBe(true);
  expect(latestRequestFailed(["ok0", "bad1"], false, failed)).toBe(true);
  // A retry (a later request) is under way, or came through: the earlier failure is not the shot's.
  expect(latestRequestFailed(["bad1", "wait2"], false, failed)).toBe(false);
  // The retry succeeded and was merged away, so only the old failure is left
  // on the shot, which now has its picture: not failed.
  expect(latestRequestFailed(["bad1"], true, failed)).toBe(false);
  // No requests, no failure.
  expect(latestRequestFailed([], false, failed)).toBe(false);
  expect(latestRequestFailed(undefined, false, failed)).toBe(false);
});

test("the time a narration takes is the same as the program's", () => {
  // The cases of TestNarrationSeconds in internal/core/canvas_script_test.go.
  const cases: [string, number][] = [
    ["好", 3],
    ["每一个清晨，都是重新开始的机会。", 4],
    ["字".repeat(45), 10],
    ["字".repeat(200), 15],
    ["Every morning is a chance to start again.", 4],
    ["It costs 3.5 million, or 1,200 each.", 4],
    ["don't stop", 3],
  ];
  for (const [text, seconds] of cases) expect(shotSeconds(text)).toBe(seconds);
  expect(narrationSeconds("每一个清晨，都是重新开始的机会。")).toBeCloseTo(
    14 / 4.5 + 0.25 + 0.5,
    6,
  );
  expect(narrationSeconds("一，二。")).toBeGreaterThan(
    narrationSeconds("一二"),
  );
  expect(narrationSeconds("一二三四五六七八九十一二三四五六七八")).toBeCloseTo(
    4,
    6,
  );
});

test("the shot estimate is the same as the program's", () => {
  // The vectors of TestShotEstimate in internal/core/canvas_script_test.go.
  const long = "字".repeat(450) + "。"; // 100.5 seconds, nothing to cut at
  const sea = "清晨的海边，风很轻。".repeat(36); // 91 seconds, 8–30 shots can be done
  const piece = "字".repeat(30); // 6.67 seconds
  const commas = `${piece}，`.repeat(3) + "完。"; // 21.5 seconds, 2–4 shots can be done
  const cases: [string, string, number, number][] = [
    ["好", "", 1, 1],
    ["每一个清晨，都是重新开始的机会。", "", 1, 1],
    [sea, "", 8, 18],
    [sea, "moderate", 8, 18],
    [sea, "compact", 16, 30],
    [sea, "relaxed", 8, 11], // 7 would be fewer than the text can be cut into
    [long, "", 1, 1],
    [long, "compact", 1, 1],
    ["字".repeat(3000), "relaxed", 1, 1],
    [commas, "compact", 4, 4], // 7 would be more than the commas give
    [commas, "", 2, 4],
    [commas, "relaxed", 2, 2],
    ["word ".repeat(250) + ".", "", 1, 1],
    ["第一句。第二句。", "relaxed", 1, 1],
  ];
  for (const [text, pace, lo, hi] of cases) {
    const got = estimateShots(text, pace);
    expect([got?.lo, got?.hi]).toEqual([lo, hi]);
  }
  // A candidate picture count: two for each of the most shots.
  expect(estimateShots(sea, "")?.images).toBe(36);
  // Nothing written, nothing to estimate.
  expect(estimateShots("", "")).toBeNull();
  expect(estimateShots("  \n ", "compact")).toBeNull();
  // Always inside the range the text can be cut into (so inside 1–30), and the
  // low end never passes the high end.
  for (let len = 1; len <= 3000; len += 7) {
    const text =
      "字，".repeat(Math.floor(len / 2)) +
      "好。".repeat(Math.floor(len / 6)) +
      "字";
    const range = shotRange(text)!;
    for (const pace of ["", "compact", "relaxed"] as const) {
      const got = estimateShots(text, pace)!;
      expect(got.lo).toBeGreaterThanOrEqual(range.lo);
      expect(got.hi).toBeLessThanOrEqual(range.hi);
      expect(got.lo).toBeLessThanOrEqual(got.hi);
    }
  }
});

test("a script with no 镜头节奏 is 适中, and a longer pace means fewer shots", () => {
  expect(paceOf(script("稿"))).toBe("moderate");
  expect(paceOf(script("稿", { pace: "compact" }))).toBe("compact");
  expect(paceOf(script("稿", { pace: "relaxed" }))).toBe("relaxed");
  // An unknown value (a newer program wrote it) reads as 适中.
  expect(paceOf(script("稿", { pace: "odd" as never }))).toBe("moderate");
  const text = "清晨的海边风很轻。".repeat(36); // 82 seconds, 6–30 shots can be done
  const tight = estimateShots(text, "compact")!;
  const mid = estimateShots(text, "moderate")!;
  const loose = estimateShots(text, "relaxed")!;
  expect(tight.lo).toBeGreaterThan(mid.lo);
  expect(mid.lo).toBeGreaterThan(loose.lo);
  expect(tight.hi).toBeGreaterThan(mid.hi);
  expect(mid.hi).toBeGreaterThan(loose.hi);
});

test("the range of shots a script can be cut into is the same as the program's", () => {
  // The vectors of TestShotRange in internal/core/canvas_shotcount_test.go.
  const piece = "字".repeat(30); // 6.67 seconds
  const cases: [string, number, number][] = [
    ["好", 1, 1],
    ["第一句。第二句。", 1, 2],
    ["清晨的海边，风很轻。".repeat(36), 8, 30],
    ["清晨的海边风很轻。".repeat(36), 6, 30],
    ["好。".repeat(40), 2, 30],
    [`${piece}，`.repeat(3) + "完。", 2, 4],
    ["字".repeat(3000), 1, 1],
    ["word ".repeat(250) + ".", 1, 1],
    ["It costs 3.5 million.", 1, 1],
    ["一，二，三，四。", 1, 4],
    ["第一行\n第二行\n第三行", 1, 3],
    ["“好。”“好。”“好。”", 1, 3],
  ];
  for (const [text, lo, hi] of cases) {
    const got = shotRange(text);
    expect([got?.lo, got?.hi]).toEqual([lo, hi]);
  }
  for (const blank of ["", "  \n ", "﻿​"]) expect(shotRange(blank)).toBeNull();
  // The least never passes the most, and the most is never over 30.
  for (let len = 1; len <= 3000; len += 11) {
    const got = shotRange("字，".repeat(len >> 1) + "好。".repeat(len / 6));
    if (!got) continue;
    expect(got.lo).toBeGreaterThanOrEqual(1);
    expect(got.lo).toBeLessThanOrEqual(got.hi);
    expect(got.hi).toBeLessThanOrEqual(30);
  }
});

test("a number of shots that cannot be done is moved to the nearest that can", () => {
  const text = "清晨的海边，风很轻。".repeat(36); // 8–30
  const cases: [number, number, string][] = [
    [0, 0, ""],
    [8, 8, ""],
    [12, 12, ""],
    [30, 30, ""],
    [3, 8, "low"],
    [1, 8, "low"],
    [31, 30, "high"],
    [500, 30, "high"],
  ];
  for (const [asked, value, moved] of cases) {
    const got = clampShotCount(text, asked);
    expect([got.value, got.moved]).toEqual([value, moved]);
    if (moved) expect([got.lo, got.hi]).toEqual([8, 30]);
  }
  // Two sentences can be two shots at the most.
  const two = clampShotCount("第一句。第二句。", 12);
  expect([two.value, two.moved, two.hi]).toEqual([2, "high", 2]);
  // Nothing written: only the 1–30 of any script.
  const none = clampShotCount("", 40);
  expect([none.value, none.moved]).toEqual([30, "high"]);
  // A decimal or a fraction is whole shots only; a negative asks for nothing.
  expect(clampShotCount(text, 12.7).value).toBe(12);
  expect(clampShotCount(text, -4).value).toBe(0);
  expect(clampShotCount(text, Number.NaN).value).toBe(0);
});

test("a script remembers the number of shots it was asked for", () => {
  expect(shotCountOf(script("稿"))).toBe(0);
  expect(shotCountOf(script("稿", { shotCount: 12 }))).toBe(12);
  // A value no program writes reads as nothing asked for.
  expect(shotCountOf(script("稿", { shotCount: -3 }))).toBe(0);
  expect(shotCountOf(script("稿", { shotCount: 99 }))).toBe(30);
  expect(shotCountOf(script("稿", { shotCount: 2.5 }))).toBe(0);
});

test("a split puts what was asked for and what came out on the card", () => {
  const doc = { cards: [script("甲。乙。丙。", { shotCount: 2 })], links: [] };
  // Asked for 2, got 3: the card says so.
  const off = applySplit(doc, job({ wanted: 2 }), id)!;
  const card = off.cards[0] as CanvasScriptCard;
  expect([card.shotCount, card.shotGot]).toEqual([2, 3]);
  // The number asked for is the one the program held it to, not what was typed.
  const moved = applySplit(
    { cards: [script("甲。乙。丙。", { shotCount: 9 })], links: [] },
    job({ wanted: 3 }),
    id,
  )!.cards[0] as CanvasScriptCard;
  expect([moved.shotCount, moved.shotGot]).toEqual([3, undefined]);
  // Got what was asked for: nothing to say.
  const same = applySplit(doc, job({ wanted: 3 }), id)!.cards[0];
  expect((same as CanvasScriptCard).shotGot).toBeUndefined();
  // A split with no number asked for leaves no count and no note, and a note
  // of an earlier split is gone.
  const plain = applySplit(
    { cards: [script("甲。乙。丙。", { shotGot: 4 })], links: [] },
    job(),
    id,
  )!.cards[0] as CanvasScriptCard;
  expect([plain.shotCount, plain.shotGot]).toEqual([undefined, undefined]);
});

test("a split puts the 镜头节奏 it was cut at on the card, in the same step as the shots", () => {
  const doc = {
    cards: [script("甲。乙。丙。", { pace: "compact", shotCount: 2 })],
    links: [],
  };
  // The customer chose 舒缓 for a script that was split at 紧凑: it is the job
  // that carries the choice, so the card and its shots cannot disagree.
  const slow = applySplit(doc, job({ pace: "relaxed", wanted: 2 }), id)!;
  const card = slow.cards[0] as CanvasScriptCard;
  expect([card.pace, card.shotCount]).toEqual(["relaxed", 2]);
  // 适中 is written as nothing.
  const plain = applySplit(doc, job({ pace: "moderate" }), id)!
    .cards[0] as CanvasScriptCard;
  expect("pace" in plain).toBe(false);
  // A job from before 0.9.8 has no pace: the card keeps its own.
  const old = applySplit(doc, job(), id)!.cards[0] as CanvasScriptCard;
  expect(old.pace).toBe("compact");
});

test("a new 镜头节奏 or 镜头数 for a script that is split is a card change: the defaults are written as nothing", () => {
  const doc = {
    cards: [
      script("甲。乙。丙。", { pace: "compact", shotCount: 2 }),
      script("别的。", { id: "s2", pace: "relaxed" }),
    ],
    links: [],
  };
  // A pace: the 镜头数 and the other script are left as they are.
  const slow = withSplitSettings(doc, "s1", { pace: "relaxed" });
  const s1 = slow.cards[0] as CanvasScriptCard;
  expect([s1.pace, s1.shotCount]).toEqual(["relaxed", 2]);
  expect((slow.cards[1] as CanvasScriptCard).pace).toBe("relaxed");
  // 适中 is written as nothing; so is a 镜头数 of 0.
  const plain = withSplitSettings(doc, "s1", { pace: "moderate", count: 0 });
  const p1 = plain.cards[0] as CanvasScriptCard;
  expect("pace" in p1).toBe(false);
  expect("shotCount" in p1).toBe(false);
  expect(withSplitSettings(doc, "s1", { count: 3 }).cards[0]).toMatchObject({
    pace: "compact",
    shotCount: 3,
  });
  // The original is not touched, and an id that is no script changes nothing.
  expect((doc.cards[0] as CanvasScriptCard).pace).toBe("compact");
  expect(withSplitSettings(doc, "nope", { pace: "relaxed" })).toEqual(doc);
});
