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
  addCandidates,
  applySplit,
  chosenOf,
  fingerprint,
  forgetRequests,
  linkBetween,
  mergeRequests,
  pendingRequests,
  recordRequests,
  removeCards,
  shotSize,
  shotsOf,
  staleScripts,
  type Doc,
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
  const size = shotSize("9:16");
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
  const merged = mergeRequests(s, states, new Set());
  expect(merged.candidates).toEqual(["a1", "a2"]);
  expect(merged.requests).toEqual(["r-wait", "r-fail"]);
  // A request being sent right now is not "unsent".
  const sending = mergeRequests(
    shot(1, { requests: ["r-gone"] }),
    states,
    new Set(["r-gone"]),
  );
  expect(sending.requests).toEqual(["r-gone"]);
  // Unknown to the lookup: kept. Nothing to do: the same card comes back.
  expect(
    mergeRequests(shot(1, { requests: ["r-new"] }), states, new Set()).requests,
  ).toEqual(["r-new"]);
  const plain = shot(1);
  expect(mergeRequests(plain, states, new Set())).toBe(plain);
  // When the last request is done, the list is gone from the card.
  const last = mergeRequests(
    shot(1, { requests: ["r-done"] }),
    states,
    new Set(),
  );
  expect(last.requests).toBeUndefined();
  // The same images arriving twice are not added twice.
  expect(
    mergeRequests({ ...merged, requests: ["r-done"] }, states, new Set())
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
      c.kind === "shot" ? mergeRequests(c, states, new Set()) : c,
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

test("a shot card is tall enough for two pictures of the canvas's proportion", () => {
  const tall = shotSize("9:16");
  const wide = shotSize("16:9");
  const square = shotSize("1:1");
  expect(tall.h).toBeGreaterThan(square.h);
  expect(square.h).toBeGreaterThan(wide.h);
  expect(tall.w).toBe(wide.w);
  expect(shotSize("nonsense").h).toBeGreaterThan(0);
});
