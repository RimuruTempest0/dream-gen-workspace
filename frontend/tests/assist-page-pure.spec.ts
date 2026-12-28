// The pure parts of what the canvas page hands the assistant (0.9.18): what only
// the person may press, which of the canvas's own buttons are marked so, what
// the person did (read from the undo history) and how a card's work stands.
import { expect, test } from "@playwright/test";
import type { CanvasCard, ClipState, ShotImageState } from "../src/api";
import { cardActivity, type ActivityInput } from "../src/assist/activity";
import {
  isPersonOnly,
  isSecretName,
  type ControlFacts,
} from "../src/assist/controls";
import { commandKey, personActs } from "../src/assist/personLog";
import { typeOn } from "../src/assist/typing";
import {
  ACTION_MARKS,
  ADD_MARKS,
  PICTURE_MARKS,
  TOOLBAR_MARKS,
} from "../src/canvas/assistMarks";
import {
  amend,
  commit,
  redo,
  startHistory,
  undo,
  type Doc,
} from "../src/canvas/history";
import { gen, image, link, script } from "./assist-fake-page";

const plain: ControlFacts = {
  confirmButton: false,
  marked: false,
  personDialog: false,
  danger: false,
  link: false,
  file: false,
};

test("only the person presses what confirms, spends, deletes, exports, connects or leaves", () => {
  expect(isPersonOnly(plain)).toBe(false);
  for (const fact of Object.keys(plain) as (keyof ControlFacts)[])
    expect(isPersonOnly({ ...plain, [fact]: true }), fact).toBe(true);
});

test("a field named for a key or a password is not the assistant's to see", () => {
  for (const name of ["API Key", "密钥", "访问令牌", "Password", "api_key"])
    expect(isSecretName(name), name).toBe(true);
  for (const name of ["描述想要的画面", "Prompt", "镜头数"])
    expect(isSecretName(name), name).toBe(false);
});

test("the canvas's own buttons that delete or write outside are the person's", () => {
  const person = { "data-assist-person": true };
  for (const mark of [
    TOOLBAR_MARKS.delete,
    PICTURE_MARKS.import,
    ACTION_MARKS.delete,
    ACTION_MARKS.ungroup,
    ACTION_MARKS.save,
    ACTION_MARKS.copy,
    ADD_MARKS.import,
  ])
    expect(mark).toEqual(person);
  // What would select, focus or change the pointer mode is not shown at all.
  for (const mark of [
    TOOLBAR_MARKS.mode,
    TOOLBAR_MARKS.addScript,
    PICTURE_MARKS.imagegen,
    TOOLBAR_MARKS.videogen,
    TOOLBAR_MARKS.audiogen,
    TOOLBAR_MARKS.group,
    // What would take back or move the person's work, or the view.
    TOOLBAR_MARKS.undo,
    TOOLBAR_MARKS.redo,
    TOOLBAR_MARKS.arrange,
    TOOLBAR_MARKS.focus,
    ADD_MARKS.script,
    ADD_MARKS.imagegen,
  ])
    expect(mark).toEqual({ "data-assist-skip": true });
  expect(PICTURE_MARKS.pick).toEqual({ "data-assist-add": "pick" });
  // The 图片 button and 一次生成多张 are the assistant's to press.
  expect(TOOLBAR_MARKS.picture).toBeUndefined();
  expect(PICTURE_MARKS.generate).toBeUndefined();
});

const doc = (cards: CanvasCard[], links: Doc["links"] = []): Doc => ({
  cards,
  links,
});

test("the person's acts: added, deleted, moved, resized, edited, chose, linked", () => {
  const base = doc(
    [
      script("s", 0, 0, "old"),
      image("i", 400, 0),
      gen("imagegen", "g", 800, 0, { candidates: ["a", "b"], chosen: "a" }),
    ],
    [link("i", "g")],
  );
  const h = startHistory(base);
  const after = (next: Doc) => personActs(h, commit(h, next));
  const change = (id: string, patch: object) =>
    doc(
      base.cards.map((c) =>
        c.id === id ? ({ ...c, ...patch } as CanvasCard) : c,
      ),
      base.links,
    );

  expect(personActs(h, h)).toEqual([]);
  expect(after(change("i", { x: 500 }))).toEqual([
    { act: "moved", cardID: "i" },
  ]);
  expect(after(change("i", { w: 100, h: 100 }))).toEqual([
    { act: "resized", cardID: "i" },
  ]);
  expect(after(change("s", { text: "new" }))).toEqual([
    { act: "edited", cardID: "s" },
  ]);
  expect(after(change("g", { count: 2 }))).toEqual([
    { act: "edited", cardID: "g" },
  ]);
  expect(after(change("g", { chosen: "b" }))).toEqual([
    { act: "chose", cardID: "g" },
  ]);
  // A result that arrives brings its own choice and shape: no act of theirs.
  expect(
    after(change("g", { candidates: ["a", "b", "c"], chosen: "c", h: 500 })),
  ).toEqual([]);
  expect(after(doc([...base.cards, image("j")], base.links))).toEqual([
    { act: "added", cardID: "j" },
  ]);
  // A link that goes with its card is not said on its own.
  expect(after(doc(base.cards.filter((c) => c.id !== "i")))).toEqual([
    { act: "deleted", cardID: "i" },
  ]);
  expect(after(doc(base.cards))).toEqual([
    { act: "unlinked", cardID: "i", otherID: "g" },
  ]);
  expect(after(doc(base.cards, [...base.links, link("s", "g")]))).toEqual([
    { act: "linked", cardID: "s", otherID: "g" },
  ]);
});

test("the person's acts: undo, redo, a tidy-up, and typing that goes on", () => {
  const cards = Array.from({ length: 8 }, (_, i) => image(`i${i}`, i * 300, 0));
  const h = startHistory(doc(cards));
  const tidy = commit(h, doc(cards.map((c) => ({ ...c, y: 100 }))));
  expect(personActs(h, tidy)).toEqual([{ act: "arranged" }]);
  expect(personActs(tidy, undo(tidy))).toEqual([{ act: "undid" }]);
  expect(personActs(undo(tidy), redo(undo(tidy)))).toEqual([{ act: "redid" }]);
  const typed = commit(
    startHistory(doc([script("s", 0, 0, "a")])),
    doc([script("s", 0, 0, "ab")]),
  );
  const more = amend(typed, doc([script("s", 0, 0, "abc")]));
  expect(personActs(typed, more)).toEqual([{ act: "edited", cardID: "s" }]);
});

test("a text written in pieces is one undo step, whatever the person does between", () => {
  const before = doc([script("s", 0, 0, "old"), image("i", 400, 0)]);
  // The first piece: a step of its own.
  const older = new WeakSet<Doc>();
  let h = startHistory(before);
  for (const d of [...h.past, h.present]) older.add(d);
  const at = (text: string, x: number) =>
    doc([script("s", 0, 0, text), image("i", x, 0)]);
  h = commit(h, at("ab", 400));
  // The person moves a card, twice (a nudge keeps no session of its own).
  h = commit(h, at("ab", 500));
  h = typeOn(h, older, "s", "text", "ab", "abcd");
  h = commit(h, at("abcd", 510));
  h = typeOn(h, older, "s", "text", "abcd", "abcdef");
  expect(h.present).toEqual(at("abcdef", 510));
  h = undo(h);
  expect(h.present).toEqual(at("abcdef", 500));
  h = undo(h);
  expect(h.present).toEqual(at("abcdef", 400));
  h = undo(h);
  expect(h.present).toBe(before);
  expect(redo(h).present).toEqual(at("abcdef", 400));
  // A text from before that reads the same as a piece stays as it was.
  const same = startHistory(doc([script("s", 0, 0, "ab")]));
  const kept = new WeakSet<Doc>([same.present]);
  const written = typeOn(
    commit(same, doc([script("s", 0, 0, "ab"), image("i")])),
    kept,
    "s",
    "text",
    "ab",
    "abcd",
  );
  expect(written.past[0]).toBe(same.present);
  expect((written.present.cards[0] as { text?: string }).text).toBe("abcd");
});

const input = (more: Partial<ActivityInput> = {}): ActivityInput => ({
  generating: new Map(),
  images: new Map(),
  clips: new Map(),
  films: new Map(),
  busy: false,
  step: "",
  ...more,
});
const shot = (more: object): CanvasCard =>
  ({
    id: "h",
    kind: "shot",
    scriptID: "s",
    order: 1,
    narration: "",
    visual: "",
    seconds: 5,
    x: 0,
    y: 0,
    w: 260,
    h: 300,
    ...more,
  }) as CanvasCard;

test("a key that commands, against one that only moves or is held", () => {
  const key = (key: string, more: object = {}) => ({
    key,
    ctrlKey: false,
    metaKey: false,
    ...more,
  });
  for (const name of ["Delete", "Backspace", "Enter"]) {
    expect(commandKey(key(name), false), name).toBe(true);
    // In a field it is part of their typing, which is heard as such.
    expect(commandKey(key(name), true), name).toBe(false);
  }
  for (const [name, more] of [
    ["z", { ctrlKey: true }],
    ["v", { metaKey: true }],
    ["a", { ctrlKey: true }],
    ["Enter", { ctrlKey: true }],
    ["ArrowLeft", { ctrlKey: true }],
  ] as const)
    for (const inField of [false, true])
      expect(commandKey(key(name, more), inField), name).toBe(true);
  for (const name of [
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    " ",
    "Tab",
    "Shift",
    "Alt",
    "Escape",
    "v",
  ])
    expect(commandKey(key(name), false), name).toBe(false);
  // Held by itself, or with another that is only held.
  expect(commandKey(key("Control", { ctrlKey: true }), false)).toBe(false);
  expect(commandKey(key("Meta", { metaKey: true }), false)).toBe(false);
  expect(commandKey(key("Shift", { ctrlKey: true }), false)).toBe(false);
});

test("how a card's work stands", () => {
  expect(cardActivity(gen("imagegen", "g"), input())).toEqual({
    state: "idle",
  });
  expect(
    cardActivity(
      gen("imagegen", "g", 0, 0, { requests: ["r"] }),
      input({
        generating: new Map([
          ["r", { requestID: "r", state: "waiting", results: [] }],
        ]),
      }),
    ),
  ).toEqual({ state: "working" });
  expect(
    cardActivity(script("s"), input({ busy: true, step: "shots" })),
  ).toEqual({ state: "working", step: "shots" });
  expect(cardActivity(shot({}), input())).toEqual({
    state: "idle",
    clip: "idle",
  });
  const images = new Map<string, ShotImageState>([
    ["r", { requestID: "r", state: "waiting", assetIDs: [], failed: 0 }],
  ]);
  const clips = new Map<string, ClipState>([
    ["v", { requestID: "v", state: "unknown", resends: 0 }],
  ]);
  expect(
    cardActivity(
      shot({ requests: ["r"], clipRequests: ["v"] }),
      input({ images, clips }),
    ),
  ).toEqual({ state: "working", clip: "unknown" });
  expect(
    cardActivity(shot({ candidates: ["a"], clips: ["c"] }), input()),
  ).toEqual({ state: "done", clip: "done" });
  // Pictures held back with none being made: paused, not working.
  const held = (requestID: string, paused?: string): ShotImageState => ({
    requestID,
    state: "waiting",
    assetIDs: [],
    failed: 0,
    ...(paused ? { paused } : {}),
  });
  const waiting = (...list: ShotImageState[]) =>
    cardActivity(
      shot({ requests: list.map((s) => s.requestID) }),
      input({ images: new Map(list.map((s) => [s.requestID, s])) }),
    ).state;
  expect(waiting(held("a", "quota"))).toBe("paused");
  expect(waiting(held("a", "quota"), held("b"))).toBe("working");
});

test("a card that failed says why, in the words the card shows; an unknown one does not", () => {
  const asked = (state: "failed" | "unknown", error?: string) =>
    cardActivity(
      gen("videogen", "v", 0, 0, { clipRequests: ["r"] }),
      input({
        generating: new Map([
          ["r", { requestID: "r", state, results: [], error }],
        ]),
      }),
    );
  expect(asked("failed", "no money left")).toEqual({
    state: "failed",
    error: "no money left",
  });
  expect(asked("failed")).toEqual({ state: "failed" });
  expect(asked("unknown", "the connection was cut")).toEqual({
    state: "unknown",
  });
});

test("what the newest request brought is told beside its state", () => {
  const asked = (
    requests: {
      requestID: string;
      state: "waiting" | "failed" | "unknown";
      results: string[];
      recover?: { label: string; note: string };
    }[],
  ) =>
    cardActivity(
      gen("videogen", "v", 0, 0, {
        clipRequests: requests.map((r) => r.requestID),
      }),
      input({
        generating: new Map(requests.map((r) => [r.requestID, r])),
      }),
    );
  const request = (requestID: string, results: string[]) => ({
    requestID,
    state: "failed" as const,
    results,
  });
  expect(asked([request("r", ["c"])])).toEqual({
    state: "failed",
    brought: ["c"],
  });
  // Of the newest request only, not of one before it.
  expect(asked([request("r", ["c"]), request("s", [])])).toEqual({
    state: "failed",
  });
  expect(
    asked([{ ...request("r", []), recover: { label: "a", note: "b" } }]),
  ).toEqual({ state: "failed", recoverable: true });
});
