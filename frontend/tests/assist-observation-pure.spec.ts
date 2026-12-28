// What the language model is told of the canvas (0.9.18): every card kind, refs
// that stay and are never used again, the size limit with honest notes, controls,
// and the fingerprint.
import { expect, test } from "@playwright/test";
import type { CanvasCard, CanvasLink } from "../src/api";
import {
  buildObservation,
  canvasSignature,
  createRefs,
  type ObservationInput,
} from "../src/assist/observation";
import type { PageControl } from "../src/assist/page";
import { gen, image, link, script, words } from "./assist-fake-page";

const input = (
  cards: CanvasCard[],
  links: CanvasLink[] = [],
  more: Partial<ObservationInput> = {},
): ObservationInput => ({
  name: "Canvas A",
  ratio: "9:16",
  cards,
  links,
  view: { x: 0, y: 0, k: 1 },
  area: { w: 1000, h: 700 },
  selected: new Set(),
  inUse: new Set(),
  activity: () => ({ state: "idle" }),
  controls: [],
  dialog: null,
  person: [],
  ...more,
});
const look = (i: ObservationInput, refs = createRefs()) =>
  JSON.parse(buildObservation(i, refs, words));
type Seen = Record<string, any>;
const byRef = (o: Seen, ref: string) =>
  o.cards.find((c: Seen) => c.ref === ref);

const shot: CanvasCard = {
  id: "h",
  kind: "shot",
  scriptID: "s",
  order: 3,
  narration: "she walks",
  visual: "a street",
  seconds: 5,
  candidates: ["a1", "a2"],
  chosen: "a2",
  x: 2000,
  y: 0,
  w: 340,
  h: 600,
};
const film: CanvasCard = {
  id: "f",
  kind: "film",
  scriptID: "s",
  films: ["x"],
  x: 0,
  y: 2000,
  w: 380,
  h: 640,
};
const group: CanvasCard = {
  id: "b",
  kind: "group",
  title: "opening",
  x: 0,
  y: 0,
  w: 480,
  h: 360,
};

test("every card kind with its own fields, from the document", () => {
  const cards = [
    script("s", 0, 0, "Once upon a time"),
    image("i", 400, 0),
    gen("imagegen", "g", 0, 500, {
      prompt: "a cat @1",
      count: 2,
      candidates: ["p1", "p2"],
    }),
    gen("videogen", "v", 400, 500, { seconds: 8, ratio: "16:9" }),
    gen("audiogen", "a", 800, 0, { voice: "tide" }),
    shot,
    film,
    group,
  ];
  const links = [link("s", "g"), link("i", "g"), link("i", "s", "character")];
  const seen = look(
    input(cards, links, {
      selected: new Set(["g"]),
      inUse: new Set(["s"]),
      activity: (id) =>
        id === "g"
          ? { state: "working" }
          : id === "s"
            ? { state: "idle", step: "images" }
            : id === "h"
              ? { state: "done", clip: "unknown" }
              : { state: id === "f" ? "done" : "idle" },
      dialog: { title: "Generate 2 pictures?", personOnly: true },
      person: [
        { act: "moved", cardID: "g" },
        { act: "edited", cardID: "s" },
        { act: "edited", cardID: "s" },
        { act: "linked", cardID: "i", otherID: "g" },
        { act: "declined" },
        { act: "confirmed", title: "Replace the text?" },
        { act: "deleted", cardID: "gone-before-it-was-seen" },
      ],
    }),
  );
  expect(seen.canvas).toEqual({
    name: "Canvas A",
    ratio: "9:16",
    cards: 8,
    view: { x: 0, y: 0, w: 1000, h: 700, zoom: 1 },
  });
  expect(byRef(seen, "s1")).toEqual({
    ref: "s1",
    kind: "script",
    name: 'assistWorld.name.script {"n":1}',
    x: 0,
    y: 0,
    w: 380,
    h: 448,
    inView: true,
    inUse: true,
    text: "Once upon a time",
    step: "images",
  });
  expect(byRef(seen, "i1")).toMatchObject({
    kind: "image",
    name: 'assistWorld.name.image {"n":2}',
    inView: true,
  });
  expect(byRef(seen, "g1")).toMatchObject({
    kind: "image_gen",
    prompt: "a cat @1",
    options: { ratio: "9:16", count: 2 },
    results: 2,
    state: "working",
    inputs: ["i1", "s1"],
    selected: true,
  });
  expect(byRef(seen, "v1")).toMatchObject({
    kind: "video_gen",
    options: { ratio: "16:9", seconds: 8 },
    results: 0,
    state: "idle",
  });
  expect(byRef(seen, "a1")).toMatchObject({
    kind: "audio_gen",
    options: { voice: "tide" },
  });
  expect(byRef(seen, "h1")).toMatchObject({
    kind: "shot",
    of: "s1",
    order: 3,
    visual: "a street",
    narration: "she walks",
    pictures: 2,
    picked: true,
    clip: "unknown",
    state: "done",
    inView: false,
  });
  expect(byRef(seen, "f1")).toMatchObject({
    kind: "film",
    of: "s1",
    films: 1,
    state: "done",
    inView: false,
  });
  expect(byRef(seen, "b1")).toMatchObject({ kind: "group", name: "opening" });
  expect(seen.links).toEqual([
    ["s1", "g1", "input"],
    ["i1", "g1", "input"],
    ["i1", "s1", "character"],
  ]);
  expect(seen.dialog).toEqual({
    title: "Generate 2 pictures?",
    personOnly: true,
  });
  expect(seen.person).toEqual([
    "moved g1",
    "edited s1",
    "linked i1 to g1",
    "declined a confirmation",
    "confirmed: Replace the text?",
    "deleted a card",
  ]);
  expect(seen.notes).toEqual([]);
});

test("why a card failed, cut; how many videos or recordings there are", () => {
  const why = "the service refused it ".repeat(20);
  const cards = [
    gen("videogen", "v", 0, 0, { clips: ["c1", "c2"] }),
    gen("audiogen", "a", 400, 0, { audios: ["s1"] }),
    gen("imagegen", "g", 800, 0, { candidates: ["p"] }),
    gen("videogen", "w", 0, 320),
  ];
  const activity = (id: string) =>
    id === "w"
      ? { state: "failed" as const, error: why }
      : id === "a"
        ? { state: "unknown" as const }
        : { state: "done" as const };
  const seen = look(input(cards, [], { activity }));
  expect(byRef(seen, "v1")).toMatchObject({ results: 2, versions: 2 });
  expect(byRef(seen, "a1")).toMatchObject({ versions: 1, state: "unknown" });
  expect(byRef(seen, "a1")).not.toHaveProperty("error");
  expect(byRef(seen, "g1")).not.toHaveProperty("versions");
  expect(byRef(seen, "v2")).not.toHaveProperty("versions");
  expect(byRef(seen, "v2").error).toBe(`${why.slice(0, 159)}…`);
  expect([...byRef(seen, "v2").error]).toHaveLength(160);
  expect(byRef(seen, "v2").errorChars).toBe(why.length);
  // In a canvas too large for whole texts the reason is cut with the others.
  const many = [
    gen("videogen", "w", 0, 0),
    ...Array.from({ length: 100 }, (_, i) =>
      script(`c${i}`, 0, 0, "long words ".repeat(100)),
    ),
  ];
  const small = look(input(many, [], { activity }));
  expect([...byRef(small, "v1").error].length).toBeLessThanOrEqual(80);
  // The fingerprint sees another reason.
  const sign = (error: string) =>
    canvasSignature({
      ratio: "9:16",
      cards,
      links: [],
      view: { x: 0, y: 0, k: 1 },
      controls: [],
      dialog: null,
      activity: () => ({ state: "failed", error }),
    });
  expect(sign("one")).not.toBe(sign("two"));
});

test("refs stay the same and are never used for another card", () => {
  const refs = createRefs();
  const a = gen("imagegen", "a");
  const b = gen("imagegen", "b");
  const list = (cards: CanvasCard[]) =>
    look(input(cards), refs).cards.map((c: Seen) => c.ref);
  expect(list([a, b])).toEqual(["g1", "g2"]);
  expect(list([b])).toEqual(["g2"]);
  expect(list([b, gen("imagegen", "c")])).toEqual(["g2", "g3"]);
  // Undone back: its own ref again.
  expect(list([a, b])).toEqual(["g1", "g2"]);
  expect(refs.id("g3")).toBe("c");
  expect(refs.known("a")).toBe("g1");
  // What the person did to a card that is gone still names it.
  const seen = look(
    input([b], [], { person: [{ act: "deleted", cardID: "a" }] }),
    refs,
  );
  expect(seen.person).toEqual(["deleted g1"]);
});

/** A canvas of long 文字稿 in a long row: most of them far from the view. */
const long = (count: number) =>
  Array.from({ length: count }, (_, i) =>
    script(`c${i}`, i * 500, 0, `长文字😀 "${i}" \n`.repeat(300)),
  );
const counted = (notes: string[], pattern: RegExp) => {
  const note = notes.find((n) => pattern.test(n));
  return note ? Number(note.match(/^\d+/)![0]) : 0;
};

test("200 long cards: valid JSON within the limit, the near ones whole, the notes true", () => {
  const cards = long(200);
  const controls: PageControl[] = Array.from({ length: 30 }, (_, i) => ({
    id: `c${i}`,
    role: "button",
    name: `button ${i}`,
    where: "toolbar",
    state: "off: nothing on the canvas",
  }));
  const json = buildObservation(
    input(cards, [], { controls }),
    createRefs(),
    words,
  );
  expect(json.length).toBeLessThanOrEqual(24000);
  expect([...json].length).toBeLessThanOrEqual(24000);
  const seen = JSON.parse(json);
  expect(seen.canvas.cards).toBe(200);
  const whole = seen.cards.filter((c: Seen) => "x" in c);
  const stubs = seen.cards.filter((c: Seen) => !("x" in c));
  expect(stubs.length).toBeGreaterThan(0);
  expect(Object.keys(stubs[0])).toEqual(["ref", "kind", "name"]);
  // The ones in view are the ones kept whole.
  expect(byRef(seen, "s1").text).toContain("长文字");
  expect(byRef(seen, "s2").text.endsWith("…")).toBe(true);
  expect(byRef(seen, "s1").textChars).toBeGreaterThan(400);
  expect(whole.length).toBeGreaterThan(5);
  expect(seen.notes).toContain(
    "control states are left out: the canvas is large",
  );
  expect(seen.notes).toContain("long texts are cut short");
  expect(seen.controls.every((c: Seen) => !("state" in c))).toBe(true);
  expect(counted(seen.notes, /listed by ref, kind and name only/)).toBe(
    stubs.length,
  );
  expect(seen.cards.length + counted(seen.notes, /are not listed/)).toBe(200);
});

test("2000 cards and their links: what does not fit is counted", () => {
  const cards = long(2000);
  const links = cards.slice(1).map((c, i) => link(cards[i].id, c.id, "input"));
  const json = buildObservation(input(cards, links), createRefs(), words);
  expect(json.length).toBeLessThanOrEqual(24000);
  const seen = JSON.parse(json);
  const unlisted = counted(seen.notes, /of 2000 cards are not listed/);
  expect(unlisted).toBeGreaterThan(0);
  expect(seen.cards.length + unlisted).toBe(2000);
  expect(seen.links.length + counted(seen.notes, /links are not listed/)).toBe(
    1999,
  );
  // Even here the cards in sight are whole.
  expect(byRef(seen, "s1").text).toContain("长文字");
  expect(byRef(seen, "s2").x).toBe(500);
});

test("a card far down the document but in view is kept before far ones", () => {
  const cards = long(300);
  cards[299] = script("near", 10, 10, "here I am");
  const seen = look(input(cards));
  const near = seen.cards.find((c: Seen) => c.text === "here I am");
  expect(near).toMatchObject({ inView: true });
  // Document order is kept in the list.
  expect(seen.cards[seen.cards.length - 1]).toEqual(near);
});

test("controls: never a secret one, the person's marked, at most 60", () => {
  const controls: PageControl[] = [
    ...Array.from({ length: 70 }, (_, i) => ({
      id: `t${i}`,
      role: "button",
      name: `tool ${i}`,
      where: "toolbar",
    })),
    {
      id: "key",
      role: "textbox",
      name: "API key",
      where: "dialog",
      secret: true,
      state: "sk-secret",
    },
    {
      id: "ok",
      role: "button",
      name: "Confirm",
      where: "dialog",
      personOnly: true,
      cardID: "g",
    },
  ];
  const json = buildObservation(
    input([gen("imagegen", "g")], [], { controls }),
    createRefs(),
    words,
  );
  expect(json).not.toContain("API key");
  expect(json).not.toContain("sk-secret");
  const seen = JSON.parse(json);
  expect(seen.controls).toHaveLength(60);
  // The dialog's come first, so they are not the ones left out.
  expect(seen.controls[0]).toEqual({
    id: "ok",
    role: "button",
    name: "Confirm",
    where: "dialog",
    card: "g1",
    personOnly: true,
  });
  expect(seen.notes).toContain("11 controls are not listed");
});

test("the fingerprint changes with what an observation would show", () => {
  const cards = [gen("imagegen", "g"), script("s", 0, 0, "text")];
  const states = new Map<string, "idle" | "working">();
  const button: PageControl = {
    id: "c1",
    role: "button",
    name: "Next",
    where: "dialog",
  };
  const other: PageControl = { ...button, id: "c2", name: "Close" };
  const sign = (more: Partial<Parameters<typeof canvasSignature>[0]> = {}) =>
    canvasSignature({
      ratio: "9:16",
      cards,
      links: [],
      activity: (id) => ({ state: states.get(id) ?? "idle" }),
      dialog: null,
      view: { x: 0, y: 0, k: 1 },
      controls: [button, other],
      ...more,
    });
  const first = sign();
  expect(sign()).toBe(first);
  expect(sign({ cards: structuredClone(cards) })).toBe(first);
  expect(sign({ cards: [cards[0]] })).not.toBe(first);
  expect(sign({ cards: [{ ...cards[0], x: 1 }, cards[1]] })).not.toBe(first);
  expect(
    sign({ cards: [cards[0], { ...cards[1], text: "other" } as CanvasCard] }),
  ).not.toBe(first);
  expect(sign({ links: [link("s", "g")] })).not.toBe(first);
  expect(sign({ ratio: "1:1" })).not.toBe(first);
  expect(sign({ dialog: { title: "Sure?", personOnly: true } })).not.toBe(
    first,
  );
  // The view, a control's words or standing, and what a window shows.
  expect(sign({ view: { x: 0, y: 0, k: 0.8 } })).not.toBe(first);
  expect(sign({ view: { x: 40, y: 0, k: 1 } })).not.toBe(first);
  expect(sign({ controls: [button] })).not.toBe(first);
  expect(sign({ controls: [{ ...button, off: true }, other] })).not.toBe(first);
  // Not their order or their ids.
  expect(sign({ controls: [{ ...other, id: "c9" }, button] })).toBe(first);
  const open = { title: "Sure?", personOnly: false, content: "1 / 3" };
  expect(sign({ dialog: open })).not.toBe(
    sign({ dialog: { ...open, content: "2 / 3" } }),
  );
  states.set("g", "working");
  expect(sign()).not.toBe(first);
});
