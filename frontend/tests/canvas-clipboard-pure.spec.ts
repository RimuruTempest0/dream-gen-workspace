import { expect, test } from "@playwright/test";
import type { CanvasCard, CanvasLink } from "../src/api";
import {
  CANVAS_CLIPBOARD_MARKER,
  PASTE_STEP,
  buildCopyPayload,
  classifyPasteInput,
  pasteCanvasPayload,
  pasteTextAsScript,
} from "../src/canvas/clipboard";
import { MAX_CARDS, MAX_SCRIPTS, SCRIPT_MAX } from "../src/canvas/script";

const img = (
  id: string,
  x: number,
  y: number,
  w = 200,
  h = 120,
): CanvasCard => ({
  id,
  kind: "image",
  x,
  y,
  w,
  h,
  assetID: `asset-${id}`,
});

const script = (
  id: string,
  x: number,
  y: number,
  extra: Partial<Extract<CanvasCard, { kind: "script" }>> = {},
): CanvasCard => ({
  id,
  kind: "script",
  x,
  y,
  w: 360,
  h: 280,
  text: "第一句。第二句。",
  look: "暖色调写实",
  pace: "compact",
  shotCount: 4,
  splitAt: "fp-old",
  splitJob: "job-old",
  shotGot: 3,
  ...extra,
});

const shot = (id: string, scriptID: string, x = 400, y = 0): CanvasCard => ({
  id,
  kind: "shot",
  scriptID,
  order: 1,
  narration: "第一句。",
  visual: "画面",
  seconds: 4,
  x,
  y,
  w: 240,
  h: 360,
});

const film = (id: string, scriptID: string, x = 700, y = 0): CanvasCard => ({
  id,
  kind: "film",
  scriptID,
  x,
  y,
  w: 240,
  h: 360,
  title: "成片",
});

const grp = (
  id: string,
  x: number,
  y: number,
  w = 500,
  h = 400,
  title = "参考区",
): CanvasCard => ({
  id,
  kind: "group",
  x,
  y,
  w,
  h,
  title,
});

let seq = 0;
const nextId = () => `new-${++seq}`;

test("copying only shot or film cards refuses without payload", () => {
  const s1 = script("s1", 0, 0);
  const sh1 = shot("sh1", "s1");
  const f1 = film("f1", "s1");

  expect(buildCopyPayload([s1, sh1, f1], [], new Set(["sh1"]))).toEqual({
    kind: "refused",
    reason: "non-copyable-only",
  });
  expect(buildCopyPayload([s1, sh1, f1], [], new Set(["sh1", "f1"]))).toEqual({
    kind: "refused",
    reason: "non-copyable-only",
  });
});

test("copying mixed selection copies copyable cards and reports skipped non-copyable count", () => {
  const i1 = img("i1", 10, 20);
  const sh1 = shot("sh1", "s1");
  const f1 = film("f1", "s1");

  const res = buildCopyPayload([i1, sh1, f1], [], new Set(["i1", "sh1", "f1"]));
  expect(res.kind).toBe("copied");
  if (res.kind !== "copied") return;
  expect(res.skippedCount).toBe(2);
  expect(res.payload.cards).toHaveLength(1);
  expect(res.payload.cards[0].card.kind).toBe("image");
  expect(res.payload.marker).toContain(CANVAS_CLIPBOARD_MARKER);
});

test("copying a script card keeps text/look/pace/shotCount/size and clears splitAt/splitJob/shotGot", () => {
  const s1 = script("s1", 50, 60);
  const sh1 = shot("sh1", "s1");
  const f1 = film("f1", "s1");

  const res = buildCopyPayload([s1, sh1, f1], [], new Set(["s1"]));
  expect(res.kind).toBe("copied");
  if (res.kind !== "copied") return;
  expect(res.skippedCount).toBe(0);
  expect(res.payload.cards).toHaveLength(1);
  const copied = res.payload.cards[0].card;
  expect(copied.kind).toBe("script");
  if (copied.kind !== "script") return;
  expect(copied.text).toBe("第一句。第二句。");
  expect(copied.look).toBe("暖色调写实");
  expect(copied.pace).toBe("compact");
  expect(copied.shotCount).toBe(4);
  expect(copied.w).toBe(360);
  expect(copied.h).toBe(280);
  expect(copied.splitAt).toBeUndefined();
  expect(copied.splitJob).toBeUndefined();
  expect(copied.shotGot).toBeUndefined();
});

test("copying a group includes copyable cards whose center is inside, preserving relative coordinates", () => {
  const g1 = grp("g1", 100, 100, 500, 400, "人物参考");
  const iIn = img("i-in", 120, 140, 100, 100); // center (170, 190) -> inside
  const sIn = script("s-in", 250, 160); // center (430, 300) -> inside
  const shIn = shot("sh-in", "s-in", 150, 150); // inside, but shot is not copyable
  const iOut = img("i-out", 620, 140, 100, 100); // center (670, 190) -> outside
  const links: CanvasLink[] = [
    {
      id: "l1",
      From: "i-in",
      To: "s-in",
      Role: "character",
    } as unknown as CanvasLink,
  ];
  // Use real CanvasLink shape
  const realLinks: CanvasLink[] = [
    { id: "l1", from: "i-in", to: "s-in", role: "character" },
    { id: "l2", from: "i-out", to: "s-in", role: "reference" },
  ];
  void links;

  const res = buildCopyPayload(
    [g1, iIn, sIn, shIn, iOut],
    realLinks,
    new Set(["g1"]),
  );
  expect(res.kind).toBe("copied");
  if (res.kind !== "copied") return;
  expect(res.payload.cards.map((c) => c.card.kind)).toEqual([
    "group",
    "image",
    "script",
  ]);
  expect(res.payload.links).toHaveLength(1);
  expect(res.payload.links[0]).toEqual({
    fromSourceId: "i-in",
    toSourceId: "s-in",
    role: "character",
  });

  const pasted = pasteCanvasPayload(
    { cards: [g1, iIn, sIn, shIn, iOut], links: realLinks },
    res.payload,
    nextId,
  );
  expect(pasted.ok).toBe(true);
  if (!pasted.ok) return;
  const added = pasted.doc.cards.filter((c) => pasted.addedIds.includes(c.id));
  expect(added).toHaveLength(3);
  const newG = added[0];
  const newI = added[1];
  const newS = added[2];
  expect(newG.x - g1.x).toBe(PASTE_STEP);
  expect(newG.y - g1.y).toBe(PASTE_STEP);
  expect(newI.x - newG.x).toBe(iIn.x - g1.x);
  expect(newI.y - newG.y).toBe(iIn.y - g1.y);
  expect(newS.x - newG.x).toBe(sIn.x - g1.x);
  expect(newS.y - newG.y).toBe(sIn.y - g1.y);
});

test("repeated paste staggers offset by PASTE_STEP each time", () => {
  const i1 = img("i1", 10, 20);
  const res = buildCopyPayload([i1], [], new Set(["i1"]));
  expect(res.kind).toBe("copied");
  if (res.kind !== "copied") return;

  const p1 = pasteCanvasPayload(
    { cards: [i1], links: [] },
    res.payload,
    nextId,
  );
  expect(p1.ok).toBe(true);
  if (!p1.ok) return;
  expect(p1.doc.cards[1].x).toBe(10 + PASTE_STEP);
  expect(p1.doc.cards[1].y).toBe(20 + PASTE_STEP);

  const p2 = pasteCanvasPayload(
    p1.doc,
    { ...res.payload, pasteCount: p1.nextPasteCount },
    nextId,
  );
  expect(p2.ok).toBe(true);
  if (!p2.ok) return;
  expect(p2.doc.cards[2].x).toBe(10 + PASTE_STEP * 2);
  expect(p2.doc.cards[2].y).toBe(20 + PASTE_STEP * 2);
});

test("pasteCanvasPayload enforces 2000-card limit and 5-script limit", () => {
  const i1 = img("i1", 0, 0);
  const copiedImg = buildCopyPayload([i1], [], new Set(["i1"]));
  expect(copiedImg.kind).toBe("copied");
  if (copiedImg.kind !== "copied") return;

  const fullCards = Array.from({ length: MAX_CARDS }, (_, idx) =>
    img(`fill-${idx}`, idx, 0),
  );
  const overCards = pasteCanvasPayload(
    { cards: fullCards, links: [] },
    copiedImg.payload,
    nextId,
  );
  expect(overCards).toEqual({ ok: false, reason: "cards-max" });

  const s1 = script("s1", 0, 0);
  const copiedScript = buildCopyPayload([s1], [], new Set(["s1"]));
  expect(copiedScript.kind).toBe("copied");
  if (copiedScript.kind !== "copied") return;

  const fiveScripts = Array.from({ length: MAX_SCRIPTS }, (_, idx) =>
    script(`sc-${idx}`, idx * 400, 0),
  );
  const overScripts = pasteCanvasPayload(
    { cards: fiveScripts, links: [] },
    copiedScript.payload,
    nextId,
  );
  expect(overScripts).toEqual({ ok: false, reason: "scripts-max" });
});

test("pasteTextAsScript enforces 3000-rune limit without truncation and 5-script / 2000-card limits", () => {
  const spot = { x: 100, y: 200 };
  expect(
    pasteTextAsScript({ cards: [], links: [] }, "   \n\t ", spot, nextId),
  ).toEqual({
    ok: false,
    reason: "empty",
  });

  // 3000 runes (including surrogate-pair emoji = 1 rune each) succeeds
  const exact = "字".repeat(SCRIPT_MAX - 1) + "🎬";
  const okRes = pasteTextAsScript(
    { cards: [], links: [] },
    exact,
    spot,
    nextId,
  );
  expect(okRes.ok).toBe(true);
  if (!okRes.ok) return;
  const created = okRes.doc.cards[0];
  expect(created.kind).toBe("script");
  if (created.kind === "script") {
    expect(created.text).toBe(exact);
  }

  // 3001 runes rejects without truncating
  const tooLong = "字".repeat(SCRIPT_MAX + 1);
  expect(
    pasteTextAsScript({ cards: [], links: [] }, tooLong, spot, nextId),
  ).toEqual({
    ok: false,
    reason: "text-too-long",
    length: SCRIPT_MAX + 1,
    max: SCRIPT_MAX,
  });

  // 5-script limit
  const fiveScripts = Array.from({ length: MAX_SCRIPTS }, (_, idx) =>
    script(`sc-${idx}`, idx * 400, 0),
  );
  expect(
    pasteTextAsScript(
      { cards: fiveScripts, links: [] },
      "新文字稿",
      spot,
      nextId,
    ),
  ).toEqual({ ok: false, reason: "scripts-max" });
});

test("classifyPasteInput disambiguates image > matching internal canvas payload > plain text > none", () => {
  const i1 = img("i1", 0, 0);
  const copied = buildCopyPayload([i1], [], new Set(["i1"]));
  if (copied.kind !== "copied") throw new Error("expected copied");

  expect(
    classifyPasteInput({
      hasImage: true,
      text: copied.payload.marker,
      memoryPayload: copied.payload,
    }),
  ).toBe("image");

  expect(
    classifyPasteInput({
      hasImage: false,
      text: copied.payload.marker,
      memoryPayload: copied.payload,
    }),
  ).toBe("canvas");

  // External text or stale marker without matching memory payload falls back to text
  expect(
    classifyPasteInput({
      hasImage: false,
      text: copied.payload.marker,
      memoryPayload: null,
    }),
  ).toBe("text");

  expect(
    classifyPasteInput({
      hasImage: false,
      text: "一段外部文字",
      memoryPayload: copied.payload,
    }),
  ).toBe("text");

  expect(
    classifyPasteInput({
      hasImage: false,
      text: "   ",
      memoryPayload: copied.payload,
    }),
  ).toBe("none");
});
