// 画布 0.9.18: the rules of 出图卡片, 视频卡片 and 音频卡片, without a window.
import { expect, test } from "@playwright/test";
import type { CanvasCard, CanvasLink } from "../src/api";
import { addRefusal, putGenCard } from "../src/canvas/addCard";
import { arrangeCards } from "../src/canvas/arrange";
import { buildCopyPayload, pasteCanvasPayload } from "../src/canvas/clipboard";
import { canLinkFrom, judgeLink, linkableKinds } from "../src/canvas/connect";
import {
  COMPOSER_BOTTOM,
  COMPOSER_REST,
  GEN_SIZE,
  addInputs,
  composerSpot,
  composerView,
  countOf,
  cutPrompt,
  emptySized,
  fitCard,
  genChosen,
  genInputs,
  genSlots,
  genStatus,
  hasEmptyInput,
  inputKind,
  isHeld,
  isRunning,
  judgeInput,
  latestProblem,
  mergeGenStates,
  newGenCard,
  nothingToSend,
  pictureOf,
  promptLength,
  ratioOf,
  recordGenRequest,
  secondsOf,
  sendKey,
  sentPrompt,
  withGenResults,
  withOptions,
  withoutMissed,
} from "../src/canvas/gen";
import type { GenKind, GenRequestState } from "../src/canvas/genDriver";
import type { Doc } from "../src/canvas/history";
import { linkBetween, linkByDrop, linkTarget } from "../src/canvas/script";
import { deriveSelectionBarActions } from "../src/canvas/selectionBar";
import pageText from "../src/i18n/messages/canvas.json" with { type: "json" };
import programText from "../../internal/i18n/messages/canvas.json" with { type: "json" };

const at = { x: 0, y: 0, w: 100, h: 100 };
const image = (id: string, assetID = `asset-${id}`): CanvasCard => ({
  ...at,
  id,
  kind: "image",
  assetID,
});
const script = (id: string, text = `words of ${id}`): CanvasCard => ({
  ...at,
  id,
  kind: "script",
  text,
});
const shot: CanvasCard = {
  ...at,
  id: "h",
  kind: "shot",
  scriptID: "s",
  order: 1,
  narration: "n",
  visual: "v",
  seconds: 5,
};
function gen(kind: GenKind, id: string, more: object = {}): CanvasCard {
  return { ...newGenCard(kind, id, { x: 0, y: 0 }), ...more } as CanvasCard;
}
const link = (from: string, to: string, role = "input"): CanvasLink => ({
  id: `${from}>${to}`,
  from,
  to,
  role,
});
const doc = (cards: CanvasCard[], links: CanvasLink[] = []): Doc => ({
  cards,
  links,
});
let next = 0;
const newID = () => `new-${++next}`;
const state = (
  requestID: string,
  kind: GenRequestState["state"],
  results: string[] = [],
): GenRequestState => ({ requestID, state: kind, results });
const states = (...list: GenRequestState[]) =>
  new Map(list.map((s) => [s.requestID, s]));

test("a new card has its kind's size and every option at its default", () => {
  expect(newGenCard("imagegen", "a", { x: 3, y: 4 })).toEqual({
    id: "a",
    kind: "imagegen",
    x: 3,
    y: 4,
    w: 320,
    h: 300,
  });
  expect(GEN_SIZE.audiogen).toEqual({ w: 340, h: 150 });
  expect(countOf(gen("imagegen", "a"))).toBe(1);
  expect(secondsOf(gen("videogen", "v"))).toBe(5);
  expect(ratioOf(gen("imagegen", "a"), "16:9")).toBe("16:9");
  expect(ratioOf(gen("imagegen", "a", { ratio: "1:1" }), "16:9")).toBe("1:1");
});

test("options take only what their kind and the program accept, and leave defaults out", () => {
  const card = gen("imagegen", "a");
  expect(withOptions(card, { count: 3 })).toMatchObject({ count: 3 });
  expect(withOptions(card, { count: 5 })).toBeNull();
  expect(withOptions(card, { count: 1 })).toBeNull();
  expect(withOptions(card, { seconds: 8 })).toBeNull();
  expect(withOptions(card, { ratio: "nine" })).toBeNull();
  const wide = withOptions(card, { ratio: "16:9" })!;
  expect(withOptions(wide, { ratio: "" })).not.toHaveProperty("ratio");
  const video = gen("videogen", "v");
  expect(withOptions(video, { seconds: 15 })).toMatchObject({ seconds: 15 });
  expect(withOptions(video, { seconds: 2 })).toBeNull();
  const audio = gen("audiogen", "u");
  expect(withOptions(audio, { voice: "tide" })).toMatchObject({
    voice: "tide",
  });
  expect(withOptions(audio, { voice: "other" })).toBeNull();
  expect(withOptions(audio, { ratio: "1:1" })).toBeNull();
  expect(withOptions(image("i"), { count: 2 })).toBeNull();
});

test("a prompt is measured in characters, not in UTF-16 units", () => {
  expect(promptLength("a😀b")).toBe(3);
  expect(cutPrompt("a😀b", 2)).toBe("a😀");
  expect(cutPrompt("abc", 3)).toBe("abc");
});

test("pictures come from images and 出图卡片, texts from 文字稿, nothing else", () => {
  const kinds = ["image", "script", "shot", "film", "group", "imagegen"];
  const all = [...kinds, "videogen", "audiogen"];
  const table = all.flatMap((from) =>
    all.flatMap((to) => {
      const got = inputKind(from, to);
      return got ? [`${from}>${to}:${got}`] : [];
    }),
  );
  expect(table).toEqual([
    "image>imagegen:picture",
    "image>videogen:picture",
    "script>imagegen:text",
    "script>videogen:text",
    "script>audiogen:text",
    "imagegen>imagegen:picture",
    "imagegen>videogen:picture",
  ]);
});

test("linking refuses what cannot be taken, twice, past the caps and in a circle", () => {
  const pictures = Array.from({ length: 10 }, (_, i) => image(`i${i}`));
  const texts = [script("s1"), script("s2"), script("s3"), script("s4")];
  const cards = [
    ...pictures,
    ...texts,
    gen("imagegen", "a"),
    gen("imagegen", "b"),
    gen("imagegen", "c"),
    gen("videogen", "v"),
    gen("audiogen", "u"),
    shot,
  ];
  const why = (d: Doc, from: string, to: string) => {
    const v = judgeInput(d, from, to);
    return v.ok ? "ok" : v.why;
  };
  const empty = doc(cards);
  expect(why(empty, "v", "a")).toBe("cantTake");
  expect(why(empty, "i0", "u")).toBe("cantTake");
  expect(why(empty, "a", "u")).toBe("cantTake");
  expect(why(empty, "h", "a")).toBe("cantTake");
  expect(why(empty, "i0", "s1")).toBe("cantTake");
  expect(why(empty, "a", "a")).toBe("gone");
  expect(why(empty, "nobody", "a")).toBe("gone");
  // Four pictures into an 出图卡片, nine into a 视频卡片, three texts.
  const full = (to: string, n: number) =>
    addInputs(
      empty,
      to,
      pictures.slice(0, n).map((c) => c.id),
      newID,
    );
  expect(full("a", 10).links).toHaveLength(4);
  expect(why(full("a", 4), "i4", "a")).toBe("pictures");
  expect(why(full("a", 4), "i0", "a")).toBe("linked");
  expect(why(full("a", 4), "s1", "a")).toBe("ok");
  expect(full("v", 10).links).toHaveLength(9);
  const three = addInputs(empty, "u", ["s1", "s2", "s3", "s4"], newID);
  expect(three.links.map((l) => l.from)).toEqual(["s1", "s2", "s3"]);
  expect(why(three, "s4", "u")).toBe("texts");
  // a → b → c, then c → a would close the circle.
  const chain = doc(cards, [link("a", "b"), link("b", "c")]);
  expect(why(chain, "c", "a")).toBe("cycle");
  expect(why(chain, "b", "a")).toBe("cycle");
  expect(why(chain, "a", "c")).toBe("ok");
  expect(why(chain, "c", "v")).toBe("ok");
});

test("the references are numbered in link order, pictures and texts apart", () => {
  const cards = [
    image("i1"),
    script("s1"),
    gen("imagegen", "a", { candidates: ["x", "y"] }),
    gen("imagegen", "bare"),
    script("s2", ""),
    gen("videogen", "v"),
  ];
  const d = doc(cards, [
    link("s1", "v"),
    link("a", "v"),
    link("s2", "v"),
    link("i1", "v"),
    link("i1", "s1", "character"),
  ]);
  const { pictures, texts } = genInputs(d, "v");
  expect(pictures.map((p) => [p.n, p.assetID])).toEqual([
    [1, "y"],
    [2, "asset-i1"],
  ]);
  expect(texts.map((x) => [x.n, x.text])).toEqual([
    [1, "words of s1"],
    [2, ""],
  ]);
  expect(hasEmptyInput(d, "v")).toBe(true);
  expect(hasEmptyInput(doc(cards, [link("a", "v")]), "v")).toBe(false);
  expect(hasEmptyInput(doc(cards, [link("bare", "v")]), "v")).toBe(true);
  expect(pictureOf(gen("imagegen", "a", { candidates: ["x", "y"] }))).toBe("y");
  expect(
    pictureOf(gen("imagegen", "a", { candidates: ["x", "y"], chosen: "x" })),
  ).toBe("x");
});

test("the text sent is the prompt and then the linked texts", () => {
  const label = (n: number) => `Reference ${n}:`;
  const cards = [
    script("s1", "first"),
    script("s2", "second"),
    gen("imagegen", "a", { prompt: "a cat like @1" }),
    gen("audiogen", "u", { prompt: "read" }),
    gen("audiogen", "quiet"),
  ];
  const d = doc(cards, [
    link("s2", "a"),
    link("s1", "a"),
    link("s1", "u"),
    link("s2", "u"),
    link("s1", "quiet"),
  ]);
  expect(sentPrompt(cards[2], d, label)).toBe(
    "a cat like @1\n\nReference 1:\nsecond\n\nReference 2:\nfirst",
  );
  expect(sentPrompt(cards[3], d, label)).toBe("read\n\nfirst\n\nsecond");
  expect(sentPrompt(cards[4], d, label)).toBe("first");
  expect(nothingToSend(d, cards[4])).toBe(false);
  expect(nothingToSend(doc(cards), cards[4])).toBe(true);
});

test("the line above a linked text in the confirmation is the one that is sent", () => {
  // The page shows the words (canvas.make.sentRef); the program writes them
  // (canvas.gen.sentRef).
  const languages = ["zh-CN", "en", "vi", "ja", "ko"] as const;
  for (const language of languages) {
    expect(pageText[language]["canvas.make.sentRef"], language).toBe(
      programText[language]["canvas.gen.sentRef"],
    );
    expect(pageText[language]["canvas.make.sentRef"], language).toContain(
      "{n}",
    );
  }
});

test("a dragged card gives to a card that generates; old cards keep their rules", () => {
  const cards = [
    image("i"),
    script("s"),
    shot,
    gen("imagegen", "a"),
    gen("imagegen", "b"),
    gen("videogen", "v"),
    gen("audiogen", "u"),
  ];
  const d = doc(cards);
  const of = (from: string, to: string) => {
    const v = judgeLink(d, from, to);
    return v.ok ? `${v.from}>${v.to}:${v.role}` : v.why;
  };
  expect(of("i", "a")).toBe("i>a:input");
  expect(of("s", "u")).toBe("s>u:input");
  expect(of("a", "b")).toBe("a>b:input");
  expect(of("b", "a")).toBe("b>a:input");
  // Only forwards: an 出图卡片 dragged onto its picture is refused.
  expect(of("a", "i")).toBe("cantTake");
  expect(of("a", "s")).toBe("cantTake");
  expect(of("h", "a")).toBe("cantTake");
  // Between old cards the image is the source, whichever was dragged.
  expect(of("s", "i")).toBe("i>s:character");
  expect(of("i", "h")).toBe("i>h:reference");
  // Two selected cards have no direction: whichever way goes.
  expect(linkBetween(cards[3], cards[0])).toEqual({
    from: "i",
    to: "a",
    role: "input",
  });
  expect(linkBetween(cards[5], cards[6])).toBeNull();
  expect(linkByDrop(d, cards[0], cards[3], newID).links).toMatchObject([
    { from: "i", to: "a", role: "input" },
  ]);
  expect(cards.filter(canLinkFrom).map((c) => c.id)).toEqual([
    "i",
    "s",
    "h",
    "a",
    "b",
  ]);
  expect(linkableKinds(cards[0])).toEqual(["script", "imagegen", "videogen"]);
  expect(linkableKinds(cards[1])).toEqual([
    "imagegen",
    "videogen",
    "audiogen",
    "pick",
    "import",
  ]);
  expect(linkableKinds(cards[3])).toEqual(["imagegen", "videogen"]);
  expect(linkableKinds(cards[5])).toEqual([]);
});

test("Alt-drop finds the card that takes the dragged one", () => {
  const cards = [
    { ...image("i"), x: 500 },
    { ...script("s"), x: 700 },
    gen("imagegen", "a", { x: 0 }),
    { ...gen("videogen", "v"), x: 1000 },
  ] as CanvasCard[];
  const p = { x: 10, y: 10 };
  const on = (dragged: CanvasCard, x: number) =>
    linkTarget(cards, dragged, { x, y: 10 })?.id ?? null;
  expect(linkTarget(cards, cards[0], p)?.id).toBe("a");
  expect(on(cards[1], 10)).toBe("a");
  expect(on(cards[1], 510)).toBeNull();
  expect(on(cards[2], 1010)).toBe("v");
  expect(on(cards[2], 710)).toBeNull();
  expect(on(cards[3], 10)).toBeNull();
});

test("results: the newest shows unless one was picked, and a pick that went is forgotten", () => {
  const card = gen("videogen", "v", { clips: ["1", "2"] });
  expect(genChosen(card)).toBe("2");
  expect(genChosen(withGenResults(card, ["1", "2"], "1"))).toBe("1");
  expect(withGenResults(card, ["1", "2"], "9")).not.toHaveProperty(
    "chosenClip",
  );
  expect(withGenResults(card, [], "")).not.toHaveProperty("clips");
});

const guard = { sending: new Set<string>(), unsent: () => false };

test("finished requests put their results on the card and are forgotten", () => {
  const slots = genSlots("imagegen");
  const card = gen("imagegen", "a", {
    candidates: ["x"],
    chosen: "x",
    requests: ["r1", "r2", "r3"],
  });
  const got = states(
    state("r1", "done", ["y"]),
    // Partly made: what came is kept, the request stays to say why.
    state("r2", "failed", ["z"]),
    state("r3", "waiting"),
  );
  const out = mergeGenStates(slots, card, got, guard, false);
  expect(out.added).toEqual(["y", "z"]);
  expect(out.card).toMatchObject({
    candidates: ["x", "y", "z"],
    requests: ["r2", "r3"],
  });
  // The newest is shown, unless the person picked one since sending.
  expect(out.card).not.toHaveProperty("chosen");
  const kept = mergeGenStates(slots, card, got, guard, true);
  expect(kept.card).toMatchObject({ chosen: "x" });
  // Merged again: the same card.
  expect(mergeGenStates(slots, out.card, got, guard, false).card).toBe(
    out.card,
  );
});

test("unknown stays; a request never sent is forgotten once that is believed", () => {
  const slots = genSlots("videogen");
  const card = gen("videogen", "v", { clipRequests: ["r1", "r2"] });
  const got = states(state("r1", "unknown"), state("r2", "unsent"));
  expect(mergeGenStates(slots, card, got, guard, false).card).toBe(card);
  const believed = { ...guard, unsent: () => true };
  expect(mergeGenStates(slots, card, got, believed, false).card).toMatchObject({
    clipRequests: ["r1"],
  });
  const busy = { sending: new Set(["r2"]), unsent: () => true };
  expect(mergeGenStates(slots, card, got, busy, false).card).toBe(card);
});

test("over the cap the oldest result that is not picked makes room", () => {
  const slots = genSlots("videogen");
  const clips = ["1", "2", "3", "4", "5", "6"];
  const card = gen("videogen", "v", {
    clips,
    chosenClip: "1",
    clipRequests: ["r"],
  });
  const got = states(state("r", "done", ["7"]));
  expect(mergeGenStates(slots, card, got, guard, true).card).toMatchObject({
    clips: ["1", "3", "4", "5", "6", "7"],
    chosenClip: "1",
  });
});

test("a new request lets the failed ones go, keeps the unknown ones and at most eight", () => {
  const slots = genSlots("audiogen");
  const card = gen("audiogen", "u", { audioRequests: ["bad", "lost"] });
  const got = states(state("bad", "failed"), state("lost", "unknown"));
  expect(recordGenRequest(slots, card, "new", got)).toMatchObject({
    audioRequests: ["lost", "new"],
  });
  const many = gen("audiogen", "u", {
    audioRequests: ["1", "2", "3", "4", "5", "6", "7", "8"],
  });
  expect(recordGenRequest(slots, many, "9", new Map())).toMatchObject({
    audioRequests: ["2", "3", "4", "5", "6", "7", "8", "9"],
  });
});

test("a card is busy until its requests answer, then says what did not come", () => {
  const card = gen("imagegen", "a", { requests: ["r1", "r2"] });
  expect(isRunning(card, new Map())).toBe(true);
  expect(genStatus(card, new Map())).toBe("working");
  const waiting = states(state("r1", "failed"), state("r2", "waiting"));
  expect(isRunning(card, waiting)).toBe(true);
  expect(latestProblem(card, waiting)).toBeNull();
  const unknown = states(state("r1", "failed"), state("r2", "unknown"));
  expect(isRunning(card, unknown)).toBe(false);
  expect(genStatus(card, unknown)).toBe("unknown");
  // Only the latest request speaks: an older failure beside a later one does not.
  expect(latestProblem(card, unknown)?.requestID).toBe("r2");
  expect(genStatus(gen("imagegen", "a"), new Map())).toBeNull();
  expect(genStatus(gen("imagegen", "a", { candidates: ["x"] }), unknown)).toBe(
    "done",
  );
});

test("a card takes its height from its picture at its own width", () => {
  const card = gen("imagegen", "a", { w: 640, h: 600 });
  // 36 of title and 320 x 320 of picture, twice as big.
  expect(fitCard(card, 1)).toMatchObject({ w: 640, h: 712 });
  const fitted = fitCard(card, 1);
  expect(fitCard(fitted, 1)).toBe(fitted);
  const audio = gen("audiogen", "u");
  expect(fitCard(audio, 1)).toBe(audio);
  expect(fitCard(card, NaN)).toBe(card);
  expect(emptySized(fitted)).toMatchObject({ w: 640, h: 600 });
});

test("the composer sits under its card, above it or along the bottom, inside the stage", () => {
  const stage = { w: 1000, h: 800 };
  const box = { w: 520, h: 200 };
  expect(composerSpot({ x: 300, y: 100, w: 300, h: 200 }, stage, box)).toEqual({
    x: 190,
    y: 312,
  });
  // No room below: above the selection bar.
  expect(composerSpot({ x: 300, y: 400, w: 300, h: 300 }, stage, box)).toEqual({
    x: 190,
    y: 134,
  });
  // Neither: beside the card, level with its top, clear of its handle.
  expect(composerSpot({ x: 0, y: 100, w: 100, h: 650 }, stage, box)).toEqual({
    x: 124,
    y: 100,
  });
  // Less room there than it is wide: narrowed, but never under 380.
  expect(composerSpot({ x: 452, y: 100, w: 100, h: 650 }, stage, box)).toEqual({
    x: 576,
    y: 100,
    w: 412,
  });
  // No room on the right: on the left, against the card.
  expect(composerSpot({ x: 600, y: 100, w: 320, h: 650 }, stage, box)).toEqual({
    x: 56,
    y: 100,
  });
  // A card above the window: the composer beside it stays on the stage.
  expect(composerSpot({ x: 0, y: -300, w: 100, h: 1000 }, stage, box).y).toBe(
    12,
  );
  // No room at either side: along the bottom, clear of the toolbar, over it.
  expect(composerSpot({ x: 340, y: 100, w: 320, h: 650 }, stage, box)).toEqual({
    x: 240,
    y: 800 - COMPOSER_BOTTOM - 200,
  });
  expect(composerSpot({ x: 980, y: 100, w: 300, h: 200 }, stage, box).x).toBe(
    1000 - 12 - 520,
  );
});

test("a composer that grows keeps the side chosen at its resting height", () => {
  const at = (
    card: { x: number; y: number; w: number; h: number },
    h: number,
  ) => composerSpot(card, { w: 1208, h: 825 }, { w: 520, h }, COMPOSER_REST);
  // Under a new card: more rows, a reference, the @ list. Held on the stage,
  // over the card's foot, and never beside it.
  const fresh = { x: 444, y: 235, w: 320, h: 300 };
  expect(at(fresh, 147)).toEqual({ x: 344, y: 547 });
  expect(at(fresh, 201)).toEqual({ x: 344, y: 825 - COMPOSER_BOTTOM - 201 });
  expect(at(fresh, 320)).toEqual({ x: 344, y: 825 - COMPOSER_BOTTOM - 320 });
  // Above a low card: it grows upward and stops under the stage's edge.
  const low = { x: 444, y: 300, w: 320, h: 420 };
  expect(at(low, 148)).toEqual({ x: 344, y: 86 });
  expect(at(low, 320)).toEqual({ x: 344, y: 12 });
  // Beside a tall card: the same x however high it gets.
  const tall = { x: 100, y: 100, w: 320, h: 605 };
  expect(at(tall, 148)).toEqual({ x: 444, y: 100 });
  expect(at(tall, 700)).toEqual({ x: 444, y: 37 });
});

test("a new card is brought into the window with room for its composer, never zoomed", () => {
  const stage = { w: 1000, h: 800 };
  const view = { x: 0, y: 0, k: 1 };
  expect(
    composerView(view, stage, { x: 300, y: 100, w: 320, h: 300 }, 200),
  ).toBe(view);
  const low = composerView(
    view,
    stage,
    { x: 300, y: 400, w: 320, h: 300 },
    200,
  );
  expect(low.k).toBe(1);
  expect(400 + low.y + 300 + 12 + 200).toBeLessThanOrEqual(800 - 88);
  // A card taller than the room keeps its top in sight.
  const tall = composerView(view, stage, { x: 0, y: 0, w: 320, h: 900 }, 200);
  expect(tall.y).toBeGreaterThan(0);
});

test("copy and paste take the prompt and the options, never results or requests", () => {
  const card = gen("imagegen", "a", {
    prompt: "p",
    count: 2,
    ratio: "1:1",
    candidates: ["x"],
    requests: ["r"],
    missed: 1,
    h: 356,
  });
  const audio = gen("audiogen", "u", {
    voice: "tide",
    audios: ["1"],
    audioRequests: ["2"],
  });
  const links = [link("i", "a")];
  const copied = buildCopyPayload(
    [image("i"), card, audio],
    links,
    new Set(["i", "a", "u"]),
  );
  if (copied.kind !== "copied") throw new Error(copied.kind);
  const pasted = pasteCanvasPayload(doc([]), copied.payload, newID);
  if (!pasted.ok) throw new Error(pasted.reason);
  const [, a, u] = pasted.doc.cards;
  expect(Object.keys(a).sort()).toEqual(
    ["count", "h", "id", "kind", "prompt", "ratio", "w", "x", "y"].sort(),
  );
  expect(a.h).toBe(300);
  expect(u).toMatchObject({ kind: "audiogen", voice: "tide" });
  expect(u).not.toHaveProperty("audios");
  expect(pasted.doc.links).toMatchObject([{ role: "input" }]);

  const sixty = Array.from({ length: 60 }, (_, i) => gen("imagegen", `g${i}`));
  expect(pasteCanvasPayload(doc(sixty), copied.payload, newID)).toEqual({
    ok: false,
    reason: "gen-max",
  });
});

test("sixty of a kind is the most, and a new card is linked to what it can take", () => {
  const sixty = Array.from({ length: 60 }, (_, i) => gen("videogen", `v${i}`));
  expect(addRefusal(sixty, 1, 0, { videogen: 1 })).toBe("gen-max");
  expect(addRefusal(sixty, 1, 0, { imagegen: 1 })).toBeNull();
  const view = { x: 0, y: 0, k: 1 };
  const area = { w: 1000, h: 700 };
  expect(putGenCard(doc(sixty), "videogen", view, area, newID)).toBeNull();

  const pictures = [1, 2, 3, 4, 5].map((n) => ({
    ...image(`i${n}`),
    x: n * 120,
  }));
  const put = putGenCard(
    doc(pictures),
    "imagegen",
    view,
    area,
    newID,
    pictures.map((c) => c.id),
  )!;
  expect(put.doc.links.map((l) => l.from)).toEqual(["i1", "i2", "i3", "i4"]);
  // To the right of the pictures it is made from.
  expect(put.card.x).toBeGreaterThan(700);
});

test("the selection bar: a picture can be seen, saved and put on the canvas", () => {
  const ids = (c: CanvasCard) =>
    deriveSelectionBarActions([c], []).map((a) => a.id);
  expect(ids(gen("imagegen", "a"))).toEqual(["copy", "delete"]);
  expect(ids(gen("imagegen", "a", { candidates: ["x"] }))).toEqual([
    "view",
    "save",
    "place",
    "copy",
    "delete",
  ]);
  expect(ids(gen("videogen", "v", { clips: ["1"] }))).toEqual([
    "save",
    "copy",
    "delete",
  ]);
  expect(ids(gen("audiogen", "u"))).toEqual(["copy", "delete"]);
  const two = [gen("imagegen", "a"), gen("imagegen", "b")];
  expect(deriveSelectionBarActions(two, [])[0].labelKey).toBe(
    "canvas.link.input",
  );
  // Linked the other way round: offered to be taken off, not linked again.
  expect(deriveSelectionBarActions(two, [link("b", "a")])[0].id).toBe("link");
  expect(deriveSelectionBarActions(two, [link("b", "a")])[0].labelKey).toBe(
    "canvas.link.remove",
  );
});

test("tidying keeps the pictures of a card that generates under it, and settles", () => {
  const cards: CanvasCard[] = [
    { ...image("i"), x: 900, y: 40 },
    gen("imagegen", "a", { x: 100, y: 500 }),
    { ...image("loose"), x: 400, y: 900 },
  ];
  const links = [link("i", "a")];
  const tidy = arrangeCards(cards, links)!;
  const of = (id: string) => tidy.find((c) => c.id === id)!;
  expect(of("i").y).toBeGreaterThanOrEqual(of("a").y + of("a").h);
  expect(of("i").x).toBe(of("a").x);
  expect(arrangeCards(tidy, links)).toBeNull();
});

test("what a confirmation was for changes with what is sent, and only with that", () => {
  const cards = [
    image("i", "pic"),
    script("s", "words"),
    gen("imagegen", "a", { prompt: "p" }),
  ];
  const links = [link("i", "a"), link("s", "a")];
  const key = (more: object = {}, others = cards, lines = "9:16") =>
    sendKey(
      doc(
        others.map((c) =>
          c.id === "a" ? ({ ...c, ...more } as CanvasCard) : c,
        ),
        links,
      ),
      { ...others[2], ...more } as CanvasCard,
      lines,
    );
  const asked = key();
  // Where the card lies, what it has and what it waits for are not sent.
  expect(
    key({ x: 50, h: 400, candidates: ["x"], requests: ["r"], missed: 1 }),
  ).toBe(asked);
  expect(key({ prompt: "other" })).not.toBe(asked);
  expect(key({ count: 4 })).not.toBe(asked);
  expect(key({ ratio: "1:1" })).not.toBe(asked);
  expect(key({}, [image("i", "new"), cards[1], cards[2]])).not.toBe(asked);
  expect(key({}, [cards[0], script("s", "more"), cards[2]])).not.toBe(asked);
  expect(key({}, cards, "16:9")).not.toBe(asked);
});

test("a paused request holds its card and speaks first", () => {
  const card = gen("imagegen", "a", { requests: ["held", "later"] });
  const got = states(state("held", "paused"), state("later", "failed"));
  expect(isRunning(card, got)).toBe(false);
  expect(isHeld(card, got)).toBe(true);
  expect(latestProblem(card, got)?.requestID).toBe("held");
  expect(genStatus(card, got)).toBe("paused");
  // It stays on the card until the person says.
  expect(
    mergeGenStates(genSlots("imagegen"), card, got, guard, false).card,
  ).toBe(card);
});

test("a retry takes the place of its request, but never of an unknown one", () => {
  const slots = genSlots("imagegen");
  const card = gen("imagegen", "a", { requests: ["held", "lost"] });
  const got = states(state("held", "paused"), state("lost", "unknown"));
  expect(recordGenRequest(slots, card, "new", got)).toMatchObject({
    requests: ["held", "lost", "new"],
  });
  expect(recordGenRequest(slots, card, "new", got, "held")).toMatchObject({
    requests: ["lost", "new"],
  });
  expect(recordGenRequest(slots, card, "new", got, "lost")).toMatchObject({
    requests: ["held", "lost", "new"],
  });
});

test("a result that can still be had for nothing is kept when the card is sent again", () => {
  const card = gen("videogen", "v", { clipRequests: ["paid", "bad"] });
  const got = states(
    {
      ...state("paid", "failed"),
      recover: { label: "again", note: "free" },
    },
    state("bad", "failed"),
  );
  expect(
    recordGenRequest(genSlots("videogen"), card, "new", got),
  ).toMatchObject({ clipRequests: ["paid", "new"] });
});

test("the pictures of a finished request that did not come are counted on the card", () => {
  const slots = genSlots("imagegen");
  const card = gen("imagegen", "a", { requests: ["r1", "r2"], missed: 1 });
  const got = states(
    { ...state("r1", "done", ["x"]), missed: 2 },
    state("r2", "waiting"),
  );
  const out = mergeGenStates(slots, card, got, guard, false).card;
  expect(out).toMatchObject({ missed: 3, requests: ["r2"] });
  // Merged again, nothing is counted twice.
  expect(mergeGenStates(slots, out, got, guard, false).card).toBe(out);
  const full = gen("imagegen", "a", { requests: ["r1"], missed: 31 });
  expect(mergeGenStates(slots, full, got, guard, false).card).toMatchObject({
    missed: 32,
  });
  expect(withoutMissed(out)).not.toHaveProperty("missed");
});
