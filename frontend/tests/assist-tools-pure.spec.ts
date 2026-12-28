// The arguments of the assistant's tools (0.9.18): a good call of every tool and
// each kind of bad one, refused in words the model can correct itself from.
import { expect, test } from "@playwright/test";
import type { CanvasCard } from "../src/api";
import { ASSIST_TOOLS, SESSION_TOOLS } from "../src/assist/contract";
import { checkTool, type ToolCommand } from "../src/assist/tools";
import { gen, image, script } from "./assist-fake-page";

const cards: Record<string, CanvasCard | "gone"> = {
  s1: script("s", 0, 0, "x".repeat(2999)),
  i1: image("i"),
  g1: gen("imagegen", "g", 0, 0, { prompt: "p".repeat(1999) }),
  v1: gen("videogen", "v"),
  a1: gen("audiogen", "a"),
  h1: {
    id: "h",
    kind: "shot",
    scriptID: "s",
    order: 1,
    narration: "",
    visual: "",
    seconds: 5,
    x: 0,
    y: 0,
    w: 1,
    h: 1,
  },
  b1: { id: "b", kind: "group", x: 0, y: 0, w: 1, h: 1 },
  g9: "gone",
};
const check = (name: string, input: unknown) =>
  checkTool(name, input, (ref) => cards[ref]);
const good = (name: string, input: unknown): ToolCommand => {
  const out = check(name, input);
  if (!out.ok) throw new Error(out.content);
  return out.cmd;
};
const bad = (name: string, input: unknown): string => {
  const out = check(name, input);
  expect(out.ok, `${name} ${JSON.stringify(input)}`).toBe(false);
  return out.ok ? "" : out.content;
};

const GOOD: Record<string, unknown> = {
  add_card: {
    kind: "video_gen",
    text: "a street",
    near: "s1",
    link_from: ["i1", "s1", "i1"],
    ratio: "16:9",
    seconds: 8,
  },
  write_text: { card: "s1", text: "hello" },
  set_options: { card: "g1", ratio: "", count: 4 },
  connect: { from: "i1", to: "g1" },
  disconnect: { from: "i1", to: "g1" },
  move_cards: { moves: [{ card: "i1", x: -10.5, y: 3 }] },
  arrange: {},
  point_at: { cards: ["i1", "g1"], note: "here" },
  delete_cards: { cards: ["i1"] },
  request_generation: { card: "a1" },
  press: { control: "c7" },
  type_text: { control: "c7", text: "" },
  press_key: { key: "Escape" },
  look_at_image: { card: "h1" },
  look_at_video: { card: "v1", at: 3.5 },
};

test("every tool of the contract that is not the session's has a good call", () => {
  const mine = ASSIST_TOOLS.filter((n) => !SESSION_TOOLS.includes(n));
  expect(Object.keys(GOOD).sort()).toEqual([...mine].sort());
  for (const name of mine) expect(good(name, GOOD[name]).tool).toBe(name);
  expect(good("add_card", GOOD.add_card)).toMatchObject({
    kind: "videogen",
    text: "a street",
    links: [cards.i1, cards.s1],
    patch: { ratio: "16:9", seconds: 8 },
  });
  expect(good("add_card", { kind: "group", text: "opening" })).toMatchObject({
    kind: "group",
    links: [],
    patch: {},
  });
  expect(good("request_generation", GOOD.request_generation)).toMatchObject({
    again: false,
  });
  expect(good("request_generation", { card: "a1", again: true })).toMatchObject(
    { again: true },
  );
  for (const again of ["true", 1, null])
    expect(bad("request_generation", { card: "a1", again })).toContain(
      "again must be true or false",
    );
  expect(good("write_text", GOOD.write_text)).toMatchObject({
    mode: "replace",
  });
  expect(good("set_options", { card: "v1", seconds: 3 })).toMatchObject({
    patch: { seconds: 3 },
  });
  expect(good("set_options", { card: "a1", voice: "stella" })).toMatchObject({
    patch: { voice: "stella" },
  });
});

test("what is no tool, no object, or has a field the tool does not take", () => {
  expect(bad("fly", {})).toContain('no tool "fly"');
  expect(bad("ask_user", { question: "?" })).toContain("no tool");
  expect(bad("toString", {})).toContain("no tool");
  for (const name of Object.keys(GOOD)) {
    for (const input of [null, "x", [1]]) bad(name, input);
    expect(bad(name, { ...(GOOD[name] as object), extra: 1 })).toContain(
      "unknown field extra",
    );
  }
});

test("cards that are not there, and kinds a tool does not work on", () => {
  expect(bad("write_text", { card: "x1", text: "a" })).toContain(
    'no card with ref "x1"',
  );
  expect(bad("write_text", { card: "g9", text: "a" })).toContain(
    "no longer on the canvas",
  );
  expect(bad("write_text", { card: 3, text: "a" })).toContain(
    "card must be a string",
  );
  expect(bad("write_text", { card: "h1", text: "a" })).toContain(
    "h1 is a card of kind shot",
  );
  expect(bad("set_options", { card: "s1", ratio: "1:1" })).toContain(
    "s1 is a card of kind script",
  );
  expect(bad("request_generation", { card: "i1" })).toContain(
    "i1 is a card of kind image",
  );
  expect(bad("look_at_image", { card: "v1" })).toContain("video_gen");
});

test("look_at_video takes a video_gen card, and a second of it or none", () => {
  expect(good("look_at_video", { card: "v1" })).toEqual({
    tool: "look_at_video",
    card: cards.v1,
  });
  for (const at of [0, 3.5, 600])
    expect(good("look_at_video", { card: "v1", at })).toMatchObject({ at });
  for (const at of [-0.1, 600.5, "3", null, NaN, Infinity])
    expect(bad("look_at_video", { card: "v1", at })).toBe(
      "at must be a number of seconds from 0 to 600",
    );
  expect(bad("look_at_video", { card: "g1" })).toBe(
    "look_at_video works on video_gen cards with a finished video; g1 is a card of kind image_gen",
  );
  for (const card of ["s1", "i1", "h1", "a1", "b1"])
    expect(bad("look_at_video", { card })).toContain("is a card of kind");
  expect(bad("look_at_video", {})).toContain("card must be a string");
});

test("add_card", () => {
  expect(bad("add_card", {})).toContain("kind must be a string");
  expect(bad("add_card", { kind: "shot" })).toContain("kind must be one of");
  expect(bad("add_card", { kind: "image_gen", text: 1 })).toContain("text");
  expect(
    bad("add_card", { kind: "image_gen", text: "x".repeat(2001) }),
  ).toContain("at most 2000");
  good("add_card", { kind: "audio_gen", text: "x".repeat(3000) });
  expect(bad("add_card", { kind: "script", text: "x".repeat(3001) })).toContain(
    "at most 3000",
  );
  expect(bad("add_card", { kind: "group", text: "x".repeat(81) })).toContain(
    "at most 80",
  );
  expect(bad("add_card", { kind: "script", link_from: ["i1"] })).toContain(
    "link_from is only for",
  );
  expect(bad("add_card", { kind: "image_gen", link_from: "i1" })).toContain(
    "list of 1 to 12",
  );
  expect(bad("add_card", { kind: "image_gen", near: "x1" })).toContain("near");
});

test("add_card takes the options of its kind, checked as set_options does", () => {
  // Each option on each kind that has it.
  const has: [string, Record<string, unknown>][] = [
    ["image_gen", { ratio: "1:1", count: 4 }],
    ["image_gen", { ratio: "" }],
    ["video_gen", { ratio: "3:4", seconds: 15 }],
    ["audio_gen", { voice: "tide" }],
    ["audio_gen", { voice: "" }],
  ];
  for (const [kind, patch] of has)
    expect(good("add_card", { kind, ...patch })).toMatchObject({ patch });
  // Each kind that does not have it, with the list of what it takes.
  const takes: Record<string, string> = {
    script: "a script card takes no options",
    group: "a group card takes no options",
    image_gen: "a image_gen card takes ratio and count",
    video_gen: "a video_gen card takes ratio and seconds",
    audio_gen: "a audio_gen card takes voice",
  };
  const not: Record<string, string[]> = {
    script: ["ratio", "count", "seconds", "voice"],
    group: ["ratio", "count", "seconds", "voice"],
    image_gen: ["seconds", "voice"],
    video_gen: ["count", "voice"],
    audio_gen: ["ratio", "count", "seconds"],
  };
  const value: Record<string, unknown> = {
    ratio: "1:1",
    count: 2,
    seconds: 5,
    voice: "tide",
  };
  for (const [kind, keys] of Object.entries(not))
    for (const key of keys)
      expect(bad("add_card", { kind, [key]: value[key] })).toBe(
        `${key} is not an option of this card: ${takes[kind]}`,
      );
  // Bad values are refused in set_options' words.
  for (const [card, kind, patch] of [
    ["g1", "image_gen", { count: 0 }],
    ["g1", "image_gen", { count: "2" }],
    ["g1", "image_gen", { ratio: "2:1" }],
    ["g1", "image_gen", { ratio: 1 }],
    ["v1", "video_gen", { seconds: 16 }],
    ["a1", "audio_gen", { voice: "bob" }],
    ["a1", "audio_gen", { count: 2 }],
  ] as const)
    expect(bad("add_card", { kind, ...patch })).toBe(
      bad("set_options", { card, ...patch }),
    );
});

test("write_text: the whole of what the card would hold is measured", () => {
  expect(bad("write_text", { card: "g1" })).toContain("text must be a string");
  expect(bad("write_text", { card: "g1", text: "a", mode: "add" })).toContain(
    "replace or append",
  );
  expect(bad("write_text", { card: "g1", text: "x".repeat(2001) })).toContain(
    "at most 2000",
  );
  // 1999 there, a new line and one more: 2001.
  expect(
    bad("write_text", { card: "g1", text: "a", mode: "append" }),
  ).toContain("2001 characters, at most 2000");
  expect(bad("write_text", { card: "v1", text: "", mode: "append" })).toContain(
    "must not be empty",
  );
  // Characters, not UTF-16 units.
  good("write_text", { card: "v1", text: "😀".repeat(6000) });
});

test("a video card's prompt may be 6000 characters, the other cards' as before", () => {
  const long = (n: number) => "x".repeat(n);
  good("write_text", { card: "v1", text: long(6000) });
  good("add_card", { kind: "video_gen", text: long(6000) });
  expect(bad("write_text", { card: "v1", text: long(6001) })).toBe(
    "text is too long: 6001 characters, at most 6000",
  );
  expect(bad("add_card", { kind: "video_gen", text: long(6001) })).toBe(
    "text is too long: 6001 characters, at most 6000",
  );
  expect(bad("add_card", { kind: "image_gen", text: long(2001) })).toBe(
    "text is too long: 2001 characters, at most 2000",
  );
  expect(bad("add_card", { kind: "audio_gen", text: long(3001) })).toContain(
    "at most 3000",
  );
});

test("set_options", () => {
  expect(bad("set_options", { card: "g1" })).toContain("nothing to set");
  expect(bad("set_options", { card: "g1", seconds: 5 })).toContain(
    "takes ratio and count",
  );
  expect(bad("set_options", { card: "a1", ratio: "1:1" })).toContain(
    "takes voice",
  );
  for (const count of [0, 5, 1.5, "2"])
    expect(bad("set_options", { card: "g1", count })).toContain("from 1 to 4");
  for (const seconds of [2, 16])
    expect(bad("set_options", { card: "v1", seconds })).toContain(
      "from 3 to 15",
    );
  expect(bad("set_options", { card: "g1", ratio: "2:1" })).toContain("9:16");
  expect(bad("set_options", { card: "a1", voice: "bob" })).toContain("tide");
});

test("links, moves, lists and keys", () => {
  expect(bad("connect", { from: "i1", to: "i1" })).toContain("two different");
  expect(bad("disconnect", { from: "i1" })).toContain("to must be a string");
  expect(bad("move_cards", { moves: [] })).toContain("1 to 20");
  expect(
    bad("move_cards", {
      moves: Array.from({ length: 21 }, () => ({ card: "i1", x: 0, y: 0 })),
    }),
  ).toContain("1 to 20");
  expect(bad("move_cards", { moves: [1] })).toContain("moves[0]");
  expect(
    bad("move_cards", { moves: [{ card: "i1", x: "1", y: 0 }] }),
  ).toContain("moves[0].x");
  expect(
    bad("move_cards", { moves: [{ card: "i1", x: 0, y: 2e6 }] }),
  ).toContain("moves[0].y");
  expect(
    bad("move_cards", {
      moves: [
        { card: "i1", x: 0, y: 0 },
        { card: "i1", x: 1, y: 1 },
      ],
    }),
  ).toContain("moved twice");
  expect(bad("point_at", { cards: Array(9).fill("i1") })).toContain("1 to 8");
  expect(bad("point_at", { cards: [] })).toContain("1 to 8");
  expect(bad("point_at", { cards: ["i1"], note: "x".repeat(41) })).toContain(
    "at most 40",
  );
  expect(bad("delete_cards", { cards: Array(21).fill("i1") })).toContain(
    "1 to 20",
  );
  expect(bad("press", { control: " " })).toContain("must not be empty");
  expect(bad("type_text", { control: "c1", text: "x".repeat(2001) })).toContain(
    "at most 2000",
  );
  expect(bad("press_key", { key: "Delete" })).toContain("Escape or Enter");
});
