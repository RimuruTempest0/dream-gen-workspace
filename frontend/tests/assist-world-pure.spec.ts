// The assistant's world (0.9.18) over a fake canvas page and pointer: every tool
// end to end, what is the person's stays theirs, the view rule, stop and
// takeover at any moment, and one whole task run by the real session.
import { expect, test } from "@playwright/test";
import type { CanvasCard, CanvasLink } from "../src/api";
import type {
  AssistOutcome,
  AssistReply,
  AssistSettings,
  AssistStepInput,
  AssistTurn,
} from "../src/assist/contract";
import type { CardActivity, PageControl } from "../src/assist/page";
import { createAssistSession } from "../src/assist/session";
import { historyProblem, trimTurns } from "../src/assist/turns";
import { createWorld, WORLD_TIMES } from "../src/assist/world";
import {
  deferred,
  fakePage,
  fakePointer,
  fakeSleep,
  gen,
  image,
  link,
  script,
  settle,
  words,
} from "./assist-fake-page";

const NOW = 1_000_000;

const SETTINGS: AssistSettings = {
  available: true,
  blocked: "",
  lines: [],
  lineID: "l",
  speech: "no",
  voice: "",
  speak: false,
  consent: true,
  sees: true,
};
const reply = (text: string): AssistReply => ({
  blocks: text ? [{ type: "text", text }] : [],
  text,
  calls: [],
  stopReason: "end_turn",
  inputTokens: 1,
  outputTokens: 1,
});

function harness(cards: CanvasCard[] = [], links: CanvasLink[] = []) {
  const f = fakePage(cards, links);
  const p = fakePointer();
  const s = fakeSleep();
  const world = createWorld({
    page: f.page,
    pointer: p.pointer,
    t: words,
    now: () => NOW,
    sleep: s.sleep,
  });
  // The refs are made at the first look, as in a turn.
  world.observe();
  let takeovers = 0;
  world.onTakeover(() => void takeovers++);
  let calls = 0;
  const approvals: { question: string; answer(yes: boolean): void }[] = [];
  // What the calls told of their waiting for the person, in order.
  const waits: boolean[] = [];
  // said: whether the reply that carries the call has words for the person.
  const start = (
    name: string,
    input: Record<string, unknown> = {},
    said?: boolean,
  ) => {
    const abort = new AbortController();
    const state: { out?: AssistOutcome } = {};
    const promise = world
      .run(
        { id: `call${++calls}`, name, input },
        {
          signal: abort.signal,
          approve: (question) => {
            const answer = deferred<boolean>();
            approvals.push({ question, answer: answer.resolve });
            abort.signal.addEventListener("abort", () => answer.resolve(false));
            return answer.promise;
          },
          waiting: (on) => void waits.push(on),
          ...(said === undefined ? {} : { said }),
        },
      )
      .then((out) => (state.out = out));
    return { abort, state, promise };
  };
  return {
    ...f,
    p,
    s,
    world,
    start,
    approvals,
    waits,
    takeovers: () => takeovers,
    run: (name: string, input: Record<string, unknown> = {}, said?: boolean) =>
      start(name, input, said).promise,
  };
}

const card = (h: ReturnType<typeof harness>, id: string) =>
  h.doc().cards.find((c) => c.id === id) as Record<string, any>;

// ---- the tools --------------------------------------------------------------

test("add_card: written, linked and placed in one undo step; nothing selected", async () => {
  const h = harness([image("i"), script("s", 300, 0, "words")]);
  h.state.selected.add("i");
  const out = await h.run("add_card", {
    kind: "image_gen",
    text: "a cat",
    near: "s1",
    link_from: ["i1", "s1"],
  });
  expect(out).toMatchObject({ ok: true, cards: ["new1"] });
  expect(out.content).toBe('{"card":"g1"}');
  expect(out.label).toBe(
    'assistWorld.label.add {"name":"assistWorld.name.imagegen {\\"n\\":1}"}',
  );
  expect(h.named("addCard")[0][1]).toEqual({
    kind: "imagegen",
    near: "s",
    text: "a cat",
    links: ["i", "s"],
  });
  expect(h.steps()).toBe(1);
  expect([...h.state.selected]).toEqual(["i"]);
  expect(h.p.moves[0].intent).toBe("assistWorld.intent.add");
  expect(h.p.acts).toContain("press");
  // The next look lists it under the ref the model was told.
  expect(h.world.observe()).toContain('"ref":"g1"');
});

test("add_card: the card's options with it, one undo step and one act", async () => {
  const h = harness();
  const out = await h.run("add_card", {
    kind: "video_gen",
    text: "a street",
    ratio: "16:9",
    seconds: 9,
  });
  expect(out).toMatchObject({ ok: true, content: '{"card":"v1"}' });
  expect(h.named("addCard")[0][1]).toEqual({
    kind: "videogen",
    text: "a street",
    options: { ratio: "16:9", seconds: 9 },
  });
  expect(h.named("setOptions")).toHaveLength(0);
  expect(card(h, "new1")).toMatchObject({ ratio: "16:9", seconds: 9 });
  expect(h.steps()).toBe(1);
  expect(h.p.acts).toEqual(["press", "point"]);
  // Refused before anything is added.
  expect(
    await h.run("add_card", { kind: "script", ratio: "1:1" }),
  ).toMatchObject({
    ok: false,
    content:
      "ratio is not an option of this card: a script card takes no options",
  });
  expect(h.named("addCard")).toHaveLength(1);
});

test("add_card: a link the page refuses is reported, a refused card too", async () => {
  const h = harness([script("s", 0, 0, "w")]);
  const out = await h.run("add_card", {
    kind: "audio_gen",
    link_from: ["s1"],
  });
  expect(JSON.parse(out.content)).toEqual({ card: "a1" });
  const refused = await h.run("add_card", {
    kind: "audio_gen",
    link_from: ["a1"],
  });
  expect(JSON.parse(refused.content)).toEqual({
    card: "a2",
    not_linked: [{ card: "a1", reason: "no: cantTake" }],
  });
  h.state.refuse.addCard = "the canvas is full";
  expect(await h.run("add_card", { kind: "script" })).toMatchObject({
    ok: false,
    content: "the canvas is full",
  });
});

test("write_text: typed in a few pieces within 1.2 s, one undo step; append", async () => {
  const h = harness([gen("imagegen", "g", 0, 0, { prompt: "old" })]);
  const text = "长".repeat(500);
  const out = await h.run("write_text", { card: "g1", text });
  expect(out).toMatchObject({ ok: true, content: '{"ok":true}', cards: ["g"] });
  const writes = h.named("writeText");
  expect(writes).toHaveLength(8);
  expect((writes[0][2] as string).length).toBeLessThan(500);
  expect(new Set(writes.map((w) => w[3])).size).toBe(1);
  expect(h.s.asked.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(1200);
  expect(card(h, "g").prompt).toBe(text);
  expect(h.steps()).toBe(1);
  expect(h.p.acts).toContain("type");
  await h.run("write_text", { card: "g1", text: "more", mode: "append" });
  expect(card(h, "g").prompt).toBe(`${text}\nmore`);
  expect(h.steps()).toBe(2);
});

test("write_text stops when the person changes the card under it", async () => {
  const h = harness([script("s")]);
  h.s.state.hold = true;
  const run = h.start("write_text", { card: "s1", text: "x".repeat(100) });
  await settle();
  h.change({
    ...h.doc(),
    cards: [{ ...script("s"), text: "mine" } as CanvasCard],
  });
  h.s.wake();
  await run.promise;
  expect(run.state.out!.ok).toBe(false);
  expect(run.state.out!.content).toContain(
    "the person changed the card after 20 of 100",
  );
  expect(card(h, "s").text).toBe("mine");
});

test("set_options, connect and disconnect, with the page's reasons", async () => {
  const h = harness([
    image("i"),
    gen("videogen", "v", 300, 0),
    script("s", 700, 0),
  ]);
  expect((await h.run("set_options", { card: "v1", seconds: 9 })).ok).toBe(
    true,
  );
  expect(card(h, "v").seconds).toBe(9);
  const made = await h.run("connect", { from: "i1", to: "v1" });
  expect(made).toMatchObject({ ok: true, cards: ["i", "v"] });
  expect(h.doc().links).toEqual([link("i", "v")]);
  expect(h.p.acts).toContain("drag");
  const again = await h.run("connect", { from: "i1", to: "v1" });
  expect(again).toMatchObject({ ok: false, content: "no: linked" });
  // A picture and a 文字稿: the link goes from the picture, asked either way.
  await h.run("connect", { from: "s1", to: "i1" });
  expect(h.doc().links[1]).toMatchObject({ from: "i", to: "s" });
  expect((await h.run("disconnect", { from: "s1", to: "i1" })).ok).toBe(true);
  expect(h.doc().links).toEqual([link("i", "v")]);
  const none = await h.run("disconnect", { from: "v1", to: "i1" });
  expect(none).toMatchObject({
    ok: false,
    content: "there is no link from v1 to i1",
  });
});

test("move_cards and arrange: one step each, not under the person's hands", async () => {
  const group: CanvasCard = {
    id: "b",
    kind: "group",
    x: 0,
    y: 0,
    w: 480,
    h: 360,
  };
  const h = harness([group, image("i", 10, 10), image("j", 700, 0)]);
  h.state.inUse.add("i");
  // A group takes its members along, so a member in use holds the group.
  for (const [name, input] of [
    ["move_cards", { moves: [{ card: "b1", x: 900, y: 0 }] }],
    [
      "move_cards",
      {
        moves: [
          { card: "i2", x: 0, y: 0 },
          { card: "i1", x: 1, y: 1 },
        ],
      },
    ],
    ["arrange", {}],
  ] as const) {
    const out = await h.run(name, input);
    expect(out.ok, name).toBe(false);
    expect(out.content).toContain("the person is using");
  }
  expect(h.steps()).toBe(0);
  h.state.inUse.clear();
  const moved = await h.run("move_cards", {
    moves: [{ card: "i2", x: 50, y: 60 }],
  });
  expect(moved).toMatchObject({ ok: true, cards: ["j"] });
  expect(card(h, "j")).toMatchObject({ x: 50, y: 60 });
  expect(h.p.acts).toContain("drag");
  expect(h.steps()).toBe(1);
  expect((await h.run("arrange")).ok).toBe(true);
  expect(h.steps()).toBe(2);
  h.state.refuse.arrange = "a card is being edited";
  expect(await h.run("arrange")).toMatchObject({
    ok: false,
    content: "a card is being edited",
  });
  // Arranging is no reason to move the view.
  expect(h.named("reveal")).toHaveLength(0);
});

test("delete_cards asks first; declined deletes nothing", async () => {
  const h = harness([image("i"), image("j", 300, 0)]);
  const no = h.start("delete_cards", { cards: ["i1"] });
  await settle();
  expect(h.approvals[0].question).toContain('"count":1');
  expect(h.approvals[0].question).toContain("assistWorld.name.image");
  expect(h.named("remove")).toHaveLength(0);
  h.approvals[0].answer(false);
  await no.promise;
  expect(no.state.out).toMatchObject({ ok: true, content: "declined" });
  expect(h.doc().cards).toHaveLength(2);

  const yes = h.start("delete_cards", { cards: ["i1", "i2"] });
  await settle();
  h.approvals[1].answer(true);
  await yes.promise;
  expect(JSON.parse(yes.state.out!.content)).toEqual({
    ok: true,
    deleted: ["i1", "i2"],
  });
  expect(h.doc().cards).toEqual([]);
  expect(h.steps()).toBe(1);
});

test("delete_cards: dependents are named in the question, a refusal asks nothing", async () => {
  const shot: CanvasCard = {
    id: "h",
    kind: "shot",
    scriptID: "s",
    order: 1,
    narration: "",
    visual: "",
    seconds: 5,
    x: 500,
    y: 0,
    w: 340,
    h: 600,
  };
  const h = harness([script("s"), shot]);
  h.state.refuse.remove = "a video is still being made";
  expect(await h.run("delete_cards", { cards: ["s1"] })).toMatchObject({
    ok: false,
    content: "a video is still being made",
  });
  expect(h.approvals).toHaveLength(0);
  h.state.refuse = {};
  const run = h.start("delete_cards", { cards: ["s1"] });
  await settle();
  expect(h.approvals[0].question).toContain('"count":2');
  // The canvas changed while they were deciding: not what they allowed.
  h.change({
    ...h.doc(),
    cards: [...h.doc().cards, { ...shot, id: "h2", order: 2 }],
  });
  h.approvals[0].answer(true);
  await run.promise;
  expect(run.state.out!.ok).toBe(false);
  expect(h.named("remove")).toHaveLength(0);
});

test("request_generation opens the person's confirmation and reports what they chose", async () => {
  const h = harness(
    [
      script("s", 0, 0, "w"),
      gen("imagegen", "g", 400, 0, { prompt: "a cat", count: 2 }),
    ],
    [link("s", "g")],
  );
  const ask = async (
    answer: "confirmed" | "declined" | { blocked: string },
  ) => {
    const run = h.start("request_generation", { card: "g1" });
    await settle();
    // Nothing is decided until the person does.
    expect(run.state.out).toBeUndefined();
    h.state.generation!.resolve(answer);
    return run.promise;
  };
  const yes = await ask("confirmed");
  expect(yes.ok).toBe(true);
  expect(yes.content.startsWith("confirmed: ")).toBe(true);
  expect(JSON.parse(yes.content.slice("confirmed: ".length))).toEqual({
    card: "g1",
    kind: "image_gen",
    prompt: "a cat",
    options: { ratio: "9:16", count: 2 },
    inputs: ["s1"],
  });
  expect(yes.label).toContain("assistWorld.label.confirmed");
  const no = await ask("declined");
  expect(no).toMatchObject({ ok: true, content: "declined" });
  const blocked = await ask({ blocked: "no image model" });
  expect(blocked).toMatchObject({
    ok: false,
    content: "blocked: no image model",
  });
  expect(h.p.moves.some((m) => m.intent === "assistWorld.intent.decide")).toBe(
    true,
  );
});

const WITHDRAWN =
  "withdrawn: the turn ended while the confirmation was open, so it was closed; nothing was sent";

test("request_generation: the turn ends with the window open: it is closed, nothing is sent", async () => {
  const h = harness([gen("imagegen", "g")]);
  const run = h.start("request_generation", { card: "g1" });
  await settle();
  // Escape or a press in the person's own window is their answer, no takeover.
  h.input({ kind: "escape" });
  h.input({ kind: "press", cardID: "g" });
  expect(h.takeovers()).toBe(0);
  expect(h.state.window).toBe(true);
  expect(h.waits).toEqual([true]);
  run.abort.abort();
  await run.promise;
  expect(run.state.out).toMatchObject({
    ok: false,
    content: `${WITHDRAWN}. If the person still wants it, call request_generation again.`,
  });
  expect(run.state.out!.label).toContain("assistWorld.label.withdrawn");
  expect(run.state.out!.plain).toBe(true);
  expect(h.state.window).toBe(false);
  expect(h.waits).toEqual([true, false]);
  expect(h.named("requestGeneration")).toHaveLength(1);
});

test("request_generation: the person's 确认 that came before the turn ended stands", async () => {
  const h = harness([gen("imagegen", "g", 0, 0, { prompt: "a cat" })]);
  const run = h.start("request_generation", { card: "g1" });
  await settle();
  // Pressed, and being sent, when the turn ends.
  h.state.confirmed = true;
  run.abort.abort();
  await settle();
  expect(run.state.out).toBeUndefined();
  expect(h.waits).toEqual([true]);
  h.state.generation!.resolve("confirmed");
  await run.promise;
  expect(run.state.out!.ok).toBe(true);
  expect(run.state.out!.content.startsWith("confirmed: ")).toBe(true);
  expect(h.waits).toEqual([true, false]);
});

test("request_generation: the wait for the person is told, and its end in every outcome", async () => {
  for (const how of ["confirmed", "declined", "blocked", "failed"] as const) {
    const h = harness([gen("imagegen", "g")]);
    const run = h.start("request_generation", { card: "g1" });
    await settle();
    expect(h.waits, how).toEqual([true]);
    if (how === "failed") h.state.generation!.reject(new Error("closed"));
    else
      h.state.generation!.resolve(
        how === "blocked" ? { blocked: "not saved" } : how,
      );
    await run.promise;
    expect(h.waits, how).toEqual([true, false]);
  }
});

test("request_generation: an unchanged card is not sent again unless another try is asked for", async () => {
  const h = harness([gen("videogen", "v", 0, 0, { prompt: "a street" })]);
  h.state.repeat = true;
  h.state.activity.set("v", { state: "done" });
  const unchanged = await h.run("request_generation", { card: "v1" });
  expect(unchanged).toMatchObject({
    ok: false,
    content:
      "unchanged: this card is exactly as it was for its last request (same prompt, pictures and options), so the result would differ only by chance. Change the card first, or call again with again true if the person asked for another try of the same card.",
  });
  expect(unchanged.label).toContain("assistWorld.label.unchanged");
  expect(unchanged.plain).toBe(true);
  expect(h.state.window).toBe(false);
  expect(h.waits).toEqual([]);
  expect(h.p.moves.map((m) => m.intent)).not.toContain(
    "assistWorld.intent.decide",
  );
  // Asked for: the person is asked.
  const again = h.start("request_generation", { card: "v1", again: true });
  await settle();
  expect(h.state.window).toBe(true);
  h.state.generation!.resolve("declined");
  expect((await again.promise).content).toBe("declined");
  // A changed card is asked about as ever.
  h.state.repeat = false;
  const changed = h.start("request_generation", { card: "v1" });
  await settle();
  expect(h.state.window).toBe(true);
  h.state.generation!.resolve("confirmed");
  expect((await changed.promise).ok).toBe(true);
});

test("unchanged: what became of the last request is said truly", async () => {
  const h = harness([gen("videogen", "v", 0, 0, { prompt: "a street" })]);
  h.state.repeat = true;
  const said = async (activity: CardActivity) => {
    h.state.activity.set("v", activity);
    const out = await h.run("request_generation", { card: "v1" });
    expect(out.ok).toBe(false);
    expect(out.label).toContain("assistWorld.label.unchanged");
    expect(h.state.window).toBe(false);
    return out.content;
  };
  expect(await said({ state: "failed", error: "refused" })).toBe(
    "unchanged: this card is exactly as it was for its last request, and that request failed and brought no result. Nothing is wrong with the card. If the person wants it sent again, call again with again true: it is a new paid request.",
  );
  expect(await said({ state: "unknown" })).toBe(
    "unchanged: this card is exactly as it was for its last request, whose result is unknown: it may have been made and charged. Do not send it again on your own. If the person asks for it, call again with again true: it is a new paid request.",
  );
  const unknownWithSome = await said({ state: "unknown", brought: ["p"] });
  expect(unknownWithSome).toContain("whose result is unknown");
  // It brought something, or what it made can still be had for nothing: not
  // "brought no result".
  for (const activity of [
    { state: "failed", brought: ["p"] },
    { state: "failed", recoverable: true },
    { state: "done" },
  ] as const)
    expect(await said({ ...activity } as CardActivity)).toContain(
      "so the result would differ only by chance",
    );
  // A dismissed request leaves the card idle, and a held back one was not
  // sent: no result is spoken of.
  for (const state of ["idle", "paused"] as const)
    expect(await said({ state })).toBe(
      "unchanged: this card is exactly as it was for its last request (same prompt, pictures and options). Change the card first, or call again with again true if the person asked for another try of the same card: it is a new paid request.",
    );
});

// ---- the form of a video prompt ----------------------------------------------

const PROBLEM = "The prompt has none of the field names of form A.";
const NOTE =
  "the text is on the card, but request_generation will refuse it until the form is right";
const REFUSED_FORM = `blocked: the prompt does not have the form this video model needs: ${PROBLEM} Fix it with write_text, then ask again. If the person wants exactly their own words sent, leave them as they are: only they can send them, with the card's own send button.`;
const REFUSED_TEXT =
  "blocked: a text is linked into this card, and linked text is sent after the prompt, which breaks the form this video model needs. Put what matters from it into the prompt and disconnect it, then ask again; ask the person first if they made that link.";
const LINKED_FORM =
  "a text is linked into this card: linked text is sent after the prompt and breaks the form. Put what matters from it into the prompt and disconnect it.";
const FORM_PROMPT = "integrated_multimodal_description: [Shot 1] A street.";

/** A size plan that holds for a card with no picture linked in. */
const PLAN = {
  view_m: 10,
  subjects: [{ name: "street", size_m: 8, shown_as: "shape" }],
};

/** request_generation on v1 up to the person's window, which they close. (The
 * plan is read only for a video the assistant answers for.) */
async function offered(
  h: ReturnType<typeof harness>,
  plan: Record<string, unknown> = PLAN,
) {
  const run = h.start("request_generation", { card: "v1", ...plan });
  await settle();
  expect(run.state.out, "the window is open").toBeUndefined();
  expect(h.state.window).toBe(true);
  h.state.generation!.resolve("declined");
  expect((await run.promise).content).toBe("declined");
}

/** request_generation on v1 that is turned down before anything opens. */
async function refused(
  h: ReturnType<typeof harness>,
  content: string,
  plan: Record<string, unknown> = {},
) {
  const asked = h.named("requestGeneration").length;
  const out = await h.run("request_generation", { card: "v1", ...plan });
  // (The row says in a sentence of its own that nothing was requested.)
  expect(out).toMatchObject({ ok: false, content, cards: ["v"], plain: true });
  expect(out.label).toContain("assistWorld.label.checked");
  expect(h.named("requestGeneration")).toHaveLength(asked);
  expect(h.state.window).toBe(false);
  expect(h.waits).not.toContain(true);
}

test("write_text on a video card says at once that the form is wrong; the text is written either way", async () => {
  const h = harness(
    [gen("videogen", "v", 0, 0, { seconds: 8 }), image("i", 400, 0)],
    [link("i", "v")],
  );
  h.state.formAnswer = PROBLEM;
  const wrong = await h.run("write_text", { card: "v1", text: "a street" });
  expect(wrong).toMatchObject({ ok: true, cards: ["v"] });
  expect(JSON.parse(wrong.content)).toEqual({
    ok: true,
    form: PROBLEM,
    note: NOTE,
  });
  expect(card(h, "v").prompt).toBe("a street");
  // The whole prompt, the pictures linked now, the card's seconds.
  await h.run("write_text", { card: "v1", text: "at dusk", mode: "append" });
  expect(h.named("checkVideoPrompt").at(-1)!.slice(1)).toEqual([
    "a street\nat dusk",
    1,
    8,
  ]);
  h.state.formAnswer = "";
  const right = await h.run("write_text", { card: "v1", text: FORM_PROMPT });
  expect(right.content).toBe('{"ok":true}');
  expect(card(h, "v").prompt).toBe(FORM_PROMPT);
  // A check that cannot be made changes nothing.
  h.state.formAnswer = new Error("no program");
  const unknown = await h.run("write_text", { card: "v1", text: "a lane" });
  expect(unknown).toMatchObject({ ok: true, content: '{"ok":true}' });
  expect(card(h, "v").prompt).toBe("a lane");
});

test("add_card of a video card with text is checked too; no other card is", async () => {
  const h = harness([image("i")]);
  h.state.formAnswer = PROBLEM;
  const wrong = await h.run("add_card", {
    kind: "video_gen",
    text: "a street",
    link_from: ["i1"],
  });
  expect(JSON.parse(wrong.content)).toEqual({
    card: "v1",
    form: PROBLEM,
    note: NOTE,
  });
  // The pictures linked into the new card, and the usual seconds.
  expect(h.named("checkVideoPrompt")).toEqual([
    ["checkVideoPrompt", "a street", 1, 5],
  ]);
  h.state.formAnswer = "";
  const right = await h.run("add_card", { kind: "video_gen", text: "a lane" });
  expect(right.content).toBe('{"card":"v2"}');

  h.state.formAnswer = PROBLEM;
  const before = h.named("checkVideoPrompt").length;
  expect((await h.run("add_card", { kind: "video_gen" })).content).toBe(
    '{"card":"v3"}',
  );
  const picture = await h.run("add_card", { kind: "image_gen", text: "a cat" });
  expect(picture.content).toBe('{"card":"g1"}');
  expect(
    (await h.run("write_text", { card: "g1", text: "a dog" })).content,
  ).toBe('{"ok":true}');
  expect(h.named("checkVideoPrompt")).toHaveLength(before);
});

test("write_text and add_card say at once that a linked text breaks the form", async () => {
  const h = harness(
    [gen("videogen", "v"), script("s", 400, 0, "words")],
    [link("s", "v")],
  );
  // Also when the prompt itself has something wrong: the link comes first.
  for (const problem of ["", PROBLEM]) {
    h.state.formAnswer = problem;
    const out = await h.run("write_text", { card: "v1", text: FORM_PROMPT });
    expect(JSON.parse(out.content)).toEqual({
      ok: true,
      form: LINKED_FORM,
      note: NOTE,
    });
  }
  const added = await h.run("add_card", {
    kind: "video_gen",
    text: FORM_PROMPT,
    link_from: ["s1"],
  });
  expect(JSON.parse(added.content)).toEqual({
    card: "v2",
    form: LINKED_FORM,
    note: NOTE,
  });
  // A video model that needs no form: nothing is held against the link.
  h.state.videoForm = false;
  h.state.formAnswer = "";
  const free = await h.run("write_text", { card: "v1", text: "a street" });
  expect(free.content).toBe('{"ok":true}');
});

test("request_generation: a prompt the assistant wrote in the wrong form is not offered", async () => {
  const h = harness([gen("videogen", "v")]);
  h.state.formAnswer = PROBLEM;
  await h.run("write_text", { card: "v1", text: "a street" });
  await refused(h, REFUSED_FORM);
  // Before the unchanged-card guard, and again true changes nothing.
  h.state.repeat = true;
  const again = await h.run("request_generation", { card: "v1", again: true });
  expect(again.content).toBe(REFUSED_FORM);
  await refused(h, REFUSED_FORM);
  h.state.repeat = false;
  // Put right: offered.
  h.state.formAnswer = "";
  await h.run("write_text", { card: "v1", text: FORM_PROMPT });
  await offered(h);
  // Also one that add_card wrote.
  h.state.formAnswer = PROBLEM;
  await h.run("add_card", { kind: "video_gen", text: "a lane" });
  const added = await h.run("request_generation", { card: "v2" });
  expect(added.content).toBe(REFUSED_FORM);
});

test("request_generation: the person's own words are never checked, a field name at the start is", async () => {
  const h = harness([gen("videogen", "v", 0, 0, { prompt: "一条街道" })]);
  h.state.formAnswer = PROBLEM;
  await offered(h);
  expect(h.named("checkVideoPrompt")).toHaveLength(0);

  // Words they changed after the assistant wrote are theirs again.
  await h.run("write_text", { card: "v1", text: "a street" });
  const theirs = (prompt: string) =>
    h.change({
      ...h.doc(),
      cards: h
        .doc()
        .cards.map((c) => (c.id === "v" ? ({ ...c, prompt } as typeof c) : c)),
    });
  theirs("a street, and rain");
  const checks = h.named("checkVideoPrompt").length;
  await offered(h);
  expect(h.named("checkVideoPrompt")).toHaveLength(checks);

  // A prompt of the form, whoever wrote it, is checked.
  for (const start of [
    "\n  integrated_multimodal_description: x",
    "subject_definitions:\n<Subject 1>",
  ]) {
    theirs(start);
    const out = await h.run("request_generation", { card: "v1" });
    expect(out.content, start).toBe(REFUSED_FORM);
  }
  // A check that cannot be made holds nothing back.
  h.state.formAnswer = new Error("no program");
  await offered(h);
});

test("request_generation: what type_text typed into a video card's box is the assistant's too", async () => {
  const h = harness([gen("videogen", "v")]);
  h.state.formAnswer = PROBLEM;
  h.state.controls = [
    {
      id: "c1",
      role: "textbox",
      name: "Prompt",
      where: "composer",
      cardID: "v",
      fillable: true,
    },
  ];
  const put = (prompt: string) =>
    h.change({
      ...h.doc(),
      cards: h.doc().cards.map((c) => ({ ...c, prompt }) as typeof c),
    });
  h.page.typeInto = (_, text) => {
    put(text);
    return { ok: true };
  };
  await h.run("type_text", { control: "c1", text: "a street" });
  await refused(h, REFUSED_FORM);

  // Stopped once the words were in the box: they are still the assistant's.
  h.page.typeInto = (_, text) => {
    put(text);
    return new Promise<never>(() => {});
  };
  const run = h.start("type_text", { control: "c1", text: "a lane" });
  await settle();
  run.abort.abort();
  await run.promise;
  expect(run.state.out).toMatchObject({ ok: false });
  await refused(h, REFUSED_FORM);

  // Nothing was typed, and the person had written just those words: theirs.
  put("一条街道");
  h.page.typeInto = () => ({ ok: false, reason: "they are typing" });
  const out = await h.run("type_text", { control: "c1", text: "一条街道" });
  expect(out.ok).toBe(false);
  await offered(h);
});

test("request_generation: the form is checked with the pictures linked now", async () => {
  const h = harness([gen("videogen", "v"), image("i", 400, 0)]);
  await h.run("write_text", { card: "v1", text: FORM_PROMPT });
  await h.run("connect", { from: "i1", to: "v1" });
  h.state.formAnswer = PROBLEM;
  await refused(h, REFUSED_FORM);
  expect(h.named("checkVideoPrompt").at(-1)!.slice(1)).toEqual([
    FORM_PROMPT,
    1,
    5,
  ]);
});

test("request_generation: a linked text breaks the form of a prompt, not of the person's words", async () => {
  const h = harness(
    [gen("videogen", "v"), script("s", 400, 0, "words")],
    [link("s", "v")],
  );
  await h.run("write_text", { card: "v1", text: FORM_PROMPT });
  // Before the form check: also a prompt of the right form, and a wrong one.
  await refused(h, REFUSED_TEXT);
  h.state.formAnswer = PROBLEM;
  await refused(h, REFUSED_TEXT);
  // A video model that needs no form: offered as today.
  h.state.videoForm = false;
  h.state.formAnswer = "";
  await offered(h);

  const own = harness(
    [
      gen("videogen", "v", 0, 0, { prompt: "一条街道" }),
      script("s", 400, 0, "words"),
    ],
    [link("s", "v")],
  );
  own.state.formAnswer = PROBLEM;
  await offered(own);
});

test("request_generation: a video card it added and left without words is its own", async () => {
  // What would be sent is the linked text, which nobody wrote for a video
  // model: it is checked as the assistant's own.
  const h = harness([script("s", 400, 0, "一段旁白")]);
  const added = await h.run("add_card", {
    kind: "video_gen",
    link_from: ["s1"],
  });
  expect(added.content).toBe('{"card":"v1"}');
  const out = await h.run("request_generation", { card: "v1" });
  expect(out).toMatchObject({ ok: false, content: REFUSED_TEXT, plain: true });
  expect(out.label).toContain("assistWorld.label.checked");
  expect(h.named("requestGeneration")).toHaveLength(0);
  expect(h.waits).toEqual([]);
  // On a line that needs no form it is asked for its size plan, as any video
  // of its own is.
  h.state.videoForm = false;
  expect((await h.run("request_generation", { card: "v1" })).content).toBe(
    NO_PLAN,
  );
  await offered(h);

  // The person's own card with nothing but a linked text is theirs: offered as
  // it is, without a plan.
  const theirs = harness(
    [gen("videogen", "v"), script("s", 400, 0, "一段旁白")],
    [link("s", "v")],
  );
  await offered(theirs, {});
});

test("request_generation: what the page will not ask is a row of its own, not a failure of hers", async () => {
  const h = harness([gen("videogen", "v", 0, 0, { prompt: "一条街道" })]);
  const run = h.start("request_generation", { card: "v1" });
  await settle();
  h.state.generation!.resolve({ blocked: "这张卡片还在生成" });
  const out = await run.promise;
  expect(out).toMatchObject({
    ok: false,
    content: "blocked: 这张卡片还在生成",
    plain: true,
  });
  expect(out.label).toContain("assistWorld.label.blocked");
});

test("request_generation: what keeps it from asking at all is a row that says nothing was requested", async () => {
  type Harness = ReturnType<typeof harness>;
  const remove = (h: Harness) =>
    h.change({ ...h.doc(), cards: h.doc().cards.filter((c) => c.id !== "v") });
  const barred: [string, (h: Harness) => void, string, string[] | undefined][] =
    [
      [
        "in use",
        (h) => h.state.inUse.add("v"),
        "the person is using this card (v1)",
        ["v"],
      ],
      [
        "a dialog of theirs",
        (h) =>
          (h.state.dialog = { title: "Leave the page?", personOnly: true }),
        "the person has a dialog open: Leave the page?",
        ["v"],
      ],
      // (No card is left to show.)
      ["gone", remove, "the card is no longer on the canvas", undefined],
    ];
  // It happens before the call starts, on the pointer's way to the card, or
  // while the form of the prompt is checked.
  const when: [string, (h: Harness, happen: () => void) => void][] = [
    ["before", (_, happen) => happen()],
    [
      "on the way",
      (h, happen) =>
        (h.p.pointer.moveTo = () => {
          happen();
          return Promise.resolve();
        }),
    ],
    [
      "during the check",
      (h, happen) =>
        (h.page.checkVideoPrompt = async () => {
          happen();
          return "";
        }),
    ],
  ];
  for (const [what, make, content, cards] of barred)
    for (const [at, arrange] of when) {
      // (A card that has gone before the call is an unknown card to it.)
      if (what === "gone" && at === "before") continue;
      const h = harness([gen("videogen", "v", 0, 0, { prompt: FORM_PROMPT })]);
      arrange(h, () => make(h));
      const out = await h.run("request_generation", { card: "v1" });
      expect(out, `${what} ${at}`).toEqual({
        ok: false,
        content,
        label:
          'assistWorld.label.blocked {"name":"assistWorld.name.videogen {\\"n\\":1}"}',
        plain: true,
        ...(cards ? { cards } : {}),
      });
      expect(h.named("requestGeneration")).toHaveLength(0);
      expect(h.waits).toEqual([]);
    }
});

test("request_generation: a call the check refuses says so in its row, with the card's name when there is one", async () => {
  const h = harness([gen("videogen", "v", 0, 0, { prompt: "a street" })]);
  const point = { name: "probe", size_m: 1, shown_as: "point" };
  for (const [plan, content] of [
    [
      { view_m: 0 },
      "view_m must be a number of metres, more than 0 and at most 1e13",
    ],
    [
      { view_m: "10" },
      "view_m must be a number of metres, more than 0 and at most 1e13",
    ],
    [{ subjects: [point] }, "subjects[0].object_words: for a thing shown"],
    [{ frames: ["v1", "v1", "v1"] }, "frames must be a list of at most 2 refs"],
  ] as const) {
    const out = await h.run("request_generation", { card: "v1", ...plan });
    expect(out).toMatchObject({
      ok: false,
      plain: true,
      label:
        'assistWorld.label.checked {"name":"assistWorld.name.videogen {\\"n\\":1}"}',
      cards: ["v"],
    });
    expect(out.content.startsWith(content), out.content).toBe(true);
  }
  // No card to name.
  for (const [input, content] of [
    [
      { card: "v9" },
      'card: there is no card with ref "v9"; use the refs in the newest canvas_state',
    ],
    [{ card: 3 }, "card must be a string"],
    [{}, "card must be a string"],
  ] as const)
    expect(await h.run("request_generation", { ...input })).toEqual({
      ok: false,
      content,
      label: "assistWorld.label.checkedCall",
      plain: true,
    });
  expect(h.named("requestGeneration")).toHaveLength(0);
  // Another tool's refusal is as it was.
  expect(await h.run("set_options", { card: "v9" })).toEqual({
    ok: false,
    content:
      'card: there is no card with ref "v9"; use the refs in the newest canvas_state',
    label: "",
  });
});

test("request_generation: stopped while the form is checked: no window", async () => {
  const h = harness([gen("videogen", "v", 0, 0, { prompt: FORM_PROMPT })]);
  h.page.checkVideoPrompt = () => new Promise<string>(() => {});
  const run = h.start("request_generation", { card: "v1" });
  await settle();
  expect(run.state.out).toBeUndefined();
  run.abort.abort();
  await run.promise;
  expect(run.state.out).toMatchObject({
    ok: false,
    content: "stopped: no confirmation was opened and nothing was sent",
  });
  expect(h.named("requestGeneration")).toHaveLength(0);
});

// ---- the size plan of a video --------------------------------------------------

const NO_PLAN =
  'blocked: a video you wrote needs a size plan. Pass view_m (how many metres the frame spans from left to right where the main subject is) and subjects (each thing the shot is about: name, size_m, shown_as "shape" or "point", and picture when a linked picture shows it, and object_words for a point); pass frames for linked pictures that are the frame the shot begins from or ends on. Take real sizes from what you know or ask the person; do not guess.';
/** A prompt of the form that shows a point as one. */
const DOT_PROMPT =
  "integrated_multimodal_description: [Shot 1] A pinpoint glint of light crosses a street.";
const tooSmall = (name: string, size: string, view: string, n: number) =>
  `blocked: ${name} is ${size} m in a view ${view} m wide, 1/${n} of the frame: too small to be a shape.`;
const STAYS =
  'it stays in subjects, with shown_as "point" and its object_words.';
/** Said for a thing planned as a shape, and for one planned as a point. */
const UNLINK = (ref: string, shown = "shape") =>
  `Disconnect ${ref} from this card (a picture that shows it large makes the video model draw it large)${
    shown === "point"
      ? " and ask again without that picture:"
      : ", write it as a dot, a glint or a thin streak, never as a named thing in the prompt, and ask again:"
  } ${STAYS}`;
const AS_POINT = `Write it as a dot, a glint or a thin streak, give it no size in the frame, and ask again: ${STAYS}`;
const thing = (
  name: string,
  size_m: number,
  shown_as = "shape",
  picture?: string,
) => ({
  name,
  size_m,
  shown_as,
  ...(shown_as === "point" ? { object_words: ["probe"] } : {}),
  ...(picture ? { picture } : {}),
});

/** A video card with a prompt of the form and two pictures linked (i1, i2),
 * and a third picture that is not (i3). */
const fleet = (prompt = DOT_PROMPT) =>
  harness(
    [
      gen("videogen", "v", 0, 0, { prompt }),
      image("i", 400, 0),
      image("j", 700, 0),
      image("k", 1000, 0),
    ],
    [link("i", "v"), link("j", "v")],
  );

test("size plan: a video the assistant wrote is not offered without one", async () => {
  const h = fleet();
  const { view_m, subjects } = PLAN;
  for (const plan of [{}, { view_m }, { subjects }, { frames: ["i1", "i2"] }])
    await refused(h, NO_PLAN, plan);
  // One that write_text wrote, in whatever words.
  const own = harness([gen("videogen", "v")]);
  await own.run("write_text", { card: "v1", text: "a street" });
  await refused(own, NO_PLAN);
  own.state.repeat = true;
  await refused(own, NO_PLAN, { again: true });
  own.state.repeat = false;
  await offered(own);
});

test("size plan: every picture it names is linked, and every linked picture has a job", async () => {
  const h = fleet();
  const view = { view_m: 100 };
  await refused(h, "blocked: i3 is not a picture linked into this card.", {
    ...view,
    subjects: [thing("ship", 50, "shape", "i3")],
  });
  await refused(h, "blocked: v1 is not a picture linked into this card.", {
    ...view,
    subjects: [thing("ship", 50)],
    frames: ["v1"],
  });
  const noJob = (ref: string) =>
    `blocked: ${ref} is linked into this card but the size plan gives it no job. Name it as the picture of a subject or in frames, or disconnect it.`;
  await refused(h, noJob("i1"), { ...view, subjects: [thing("ship", 50)] });
  await refused(h, noJob("i2"), {
    ...view,
    subjects: [thing("ship", 50, "shape", "i1")],
  });
  // A frame of the shot needs no size; both frames can be.
  await offered(h, {
    ...view,
    subjects: [thing("ship", 50, "shape", "i1")],
    frames: ["i2"],
  });
  await offered(h, {
    ...view,
    subjects: [thing("ship", 50)],
    frames: ["i1", "i2"],
  });
});

test("size plan: the program divides, and a thing under a fiftieth is no shape", async () => {
  const h = fleet();
  const frames = ["i2"];
  // With its picture, whatever it is said to be shown as.
  for (const shown of ["shape", "point"])
    await refused(
      h,
      `${tooSmall("probe", "3.5", "5000", 1429)} ${UNLINK("i1", shown)}`,
      {
        view_m: 5000,
        subjects: [thing("probe", 3.5, shown, "i1")],
        frames,
      },
    );
  // Without one, as a shape. The first that fails is the one named.
  const own = harness([gen("videogen", "v", 0, 0, { prompt: DOT_PROMPT })]);
  for (const [size, view, n, sizeSaid, viewSaid] of [
    [0.004, 2, 500, "0.004", "2"],
    [12000000, 1e9, 83, "12000000", "1000000000"],
    [1234.5678, 5000000, 4050, "1230", "5000000"],
    [1e-7, 1e-4, 1000, "0.0000001", "0.0001"],
    [3.4999, 1200, 343, "3.5", "1200"],
  ] as const)
    await refused(
      own,
      `${tooSmall("probe", sizeSaid, viewSaid, n)} ${AS_POINT}`,
      {
        view_m: view,
        subjects: [
          thing("sea", view),
          thing("probe", size),
          thing("speck", size / 10),
        ],
      },
    );
  // Exactly a fiftieth is a shape, however the division rounds.
  for (const [size, view] of [
    [100, 5000],
    [0.07, 3.5],
    [0.7, 35],
    [2e11, 1e13],
  ])
    await offered(own, { view_m: view, subjects: [thing("thing", size)] });
  // As a point, with no picture: the person is asked.
  await offered(own, {
    view_m: 5000,
    subjects: [thing("fleet", 1200), thing("probe", 3.5, "point")],
  });
  expect(own.named("requestGeneration")).toHaveLength(5);
});

test("size plan: a picture with another job is not to be disconnected for a small thing", async () => {
  // (One canvas for what is refused, one for what reaches the person.)
  const no = fleet();
  const yes = fleet();
  const view = { view_m: 5000 };
  const small = tooSmall("probe", "3.5", "5000", 1429);
  // The frame of the shot shows the small thing too.
  await offered(yes, {
    ...view,
    subjects: [thing("probe", 3.5, "point", "i1")],
    frames: ["i1", "i2"],
  });
  await refused(no, `${small} ${AS_POINT}`, {
    ...view,
    subjects: [thing("probe", 3.5, "shape", "i1")],
    frames: ["i1", "i2"],
  });
  // One picture shows the large thing and the small one, in either order.
  const both = (shown: string) => [
    thing("probe", 3.5, shown, "i1"),
    thing("fleet", 1200, "shape", "i1"),
  ];
  for (const subjects of [both("point"), both("point").reverse()])
    await offered(yes, { ...view, subjects, frames: ["i2"] });
  await refused(no, `${small} ${AS_POINT}`, {
    ...view,
    subjects: both("shape"),
    frames: ["i2"],
  });
  // A picture that only small things name has no other job.
  await refused(no, `${small} ${UNLINK("i1", "point")}`, {
    ...view,
    subjects: [
      thing("probe", 3.5, "point", "i1"),
      thing("speck", 1, "point", "i1"),
      thing("fleet", 1200, "shape", "i2"),
    ],
  });
});

test("size plan: just under a fiftieth is not written as a fiftieth", async () => {
  const h = harness([gen("videogen", "v", 0, 0, { prompt: FORM_PROMPT })]);
  for (const [size, said] of [
    [1.99, "under 1/50"],
    [1.97, "1/51"],
  ] as const)
    await refused(
      h,
      `blocked: probe is ${size} m in a view 100 m wide, ${said} of the frame: too small to be a shape. ${AS_POINT}`,
      { view_m: 100, subjects: [thing("probe", size)] },
    );
});

test("size plan: the person's own words and other cards are not gated", async () => {
  const h = harness(
    [
      gen("videogen", "v", 0, 0, { prompt: "一条街道" }),
      image("i", 400, 0),
      gen("imagegen", "g", 700, 0, { prompt: FORM_PROMPT }),
    ],
    [link("i", "v")],
  );
  await offered(h, {});
  // A plan that would not hold is not looked at.
  await offered(h, { view_m: 5000, subjects: [thing("probe", 3.5)] });
  // What the assistant wrote on a picture card, and whatever it passes.
  await h.run("write_text", { card: "g1", text: "a cat" });
  const run = h.start("request_generation", {
    card: "g1",
    view_m: -1,
    subjects: "none",
    frames: ["x9"],
  });
  await settle();
  expect(h.state.window).toBe(true);
  h.state.generation!.resolve("confirmed");
  expect((await run.promise).ok).toBe(true);
});

test("size plan: after a linked text and a wrong form, before the unchanged card", async () => {
  const h = harness(
    [gen("videogen", "v"), script("s", 400, 0, "words")],
    [link("s", "v")],
  );
  await h.run("write_text", { card: "v1", text: FORM_PROMPT });
  h.state.formAnswer = PROBLEM;
  h.state.repeat = true;
  await refused(h, REFUSED_TEXT);
  await h.run("disconnect", { from: "s1", to: "v1" });
  await refused(h, REFUSED_FORM);
  h.state.formAnswer = "";
  await refused(h, NO_PLAN);
  const unchanged = await h.run("request_generation", { card: "v1", ...PLAN });
  expect(unchanged.content.startsWith("unchanged: ")).toBe(true);
  // What is sent on says nothing of the plan.
  h.state.repeat = false;
  const run = h.start("request_generation", { card: "v1", ...PLAN });
  await settle();
  h.state.generation!.resolve("confirmed");
  const yes = await run.promise;
  expect(yes.content.startsWith("confirmed: ")).toBe(true);
  expect(
    Object.keys(JSON.parse(yes.content.slice("confirmed: ".length))),
  ).toEqual(["card", "kind", "prompt", "options", "inputs"]);
});

// ---- a thing planned as a point ------------------------------------------------

const PROBE = "水滴探测器（远景中只见一点闪光）";
const probePlan = (object_words = ["probe", "teardrop"]) => ({
  view_m: 20000,
  subjects: [
    thing("舰队", 1200),
    { name: PROBE, size_m: 3.5, shown_as: "point", object_words },
  ],
});
const stillNamed = (quote: string, words: string) =>
  `blocked: ${PROBE} is planned as a point, but the prompt still names it as an object (${quote}). In this shot it is only a dot, a glint or a thin streak, and what it does to the large things: take ${words} out of the prompt, with every word about its shape, its surface or how near it is, then ask again. If a word names one of the large things, leave it out of object_words instead.`;
const NO_DOT = `blocked: ${PROBE} is planned as a point, but the prompt shows no dot, glint or streak for it. Write what is seen of it (a pinpoint glint of light, the hair-thin straight streak it draws) and what it does to the large things, then ask again.`;
const SHOT = "integrated_multimodal_description: [Shot 1] ";

/** A video card whose prompt the assistant has just written. */
async function wrote(prompt: string) {
  const h = harness([gen("videogen", "v")]);
  await h.run("write_text", { card: "v1", text: prompt });
  return h;
}

test("point: the thing itself is not named, as in the rehearsal", async () => {
  const h = await wrote(
    `${SHOT}A mirror-polished teardrop probe, no longer than one of the warships, enters from the left edge and its surface flashes.`,
  );
  // The first place found is quoted, cut between words; the words that were
  // found are listed.
  await refused(
    h,
    stillNamed(
      '"…[Shot 1] A mirror-polished teardrop probe, no longer than one of…"',
      '"probe", "teardrop"',
    ),
    probePlan(),
  );
  // Told, it put a glint in front and kept the name.
  await h.run("write_text", {
    card: "v1",
    text: `${SHOT}A single sharp glint of reflected light, the mirror-polished teardrop probe, far too small to show a shape, enters.`,
  });
  await refused(
    h,
    stillNamed(
      '"…light, the mirror-polished teardrop probe, far too small to show…"',
      '"teardrop"',
    ),
    probePlan(["teardrop"]),
  );
  await h.run("write_text", {
    card: "v1",
    text: `${SHOT}A pinpoint glint of light enters at the left edge and draws one hair-thin straight streak across the formation.`,
  });
  await offered(h, probePlan());
});

test("point: a whole word, in any case and in the plural; not a part of another", async () => {
  for (const [prompt, quote] of [
    [
      "Two PROBES\ncross as  a glint.",
      '"…[Shot 1] Two PROBES cross as a glint."',
    ],
    ["A glint of a Probe.", '"…[Shot 1] A glint of a Probe."'],
    ["远处一个probe的glint。", '"…[Shot 1] 远处一个probe的glint。"'],
  ]) {
    const h = await wrote(SHOT + prompt);
    await refused(h, stillNamed(quote, '"probe"'), probePlan(["probe"]));
  }
  // "es" too.
  const fish = await wrote(`${SHOT}Fishes, a glint each.`);
  await refused(
    fish,
    stillNamed('"…[Shot 1] Fishes, a glint each."', '"fish"'),
    probePlan(["fish"]),
  );
  const h = await wrote(
    `${SHOT}The hull is probed by a glint of an antiprobe.`,
  );
  await offered(h, probePlan(["probe"]));
});

test("point: the prompt has to show a dot, a glint or a streak", async () => {
  const h = await wrote(
    `${SHOT}The warships burst one after another, pointedly.`,
  );
  await refused(h, NO_DOT, probePlan());
  for (const seen of [
    "a dot",
    "two Specks",
    "sparks",
    "a pinpoint",
    "a point of light",
    "two points of light",
    "streaks",
    "a thin line",
    "trails",
    "a glint",
  ]) {
    await h.run("write_text", { card: "v1", text: `${SHOT}Far off, ${seen}.` });
    await offered(h, probePlan());
  }
});

test("point: after the sizes, each point in the order of the plan, never the person's words", async () => {
  const h = await wrote(`${SHOT}A probe and a drone glint.`);
  // A size that does not hold is told first.
  await refused(h, `${tooSmall("舰队", "1", "5000", 5000)} ${AS_POINT}`, {
    view_m: 5000,
    subjects: [thing("舰队", 1), thing("probe", 3.5, "point")],
  });
  const point = (name: string, word: string) => ({
    name,
    size_m: 1,
    shown_as: "point",
    object_words: [word],
  });
  const named = await h.run("request_generation", {
    card: "v1",
    view_m: 5000,
    subjects: [point("B", "drone"), point("A", "probe")],
  });
  expect(named.content).toContain("blocked: B is planned as a point");
  expect(named.content).toContain('take "drone" out of the prompt');
  const own = harness([
    gen("videogen", "v", 0, 0, { prompt: "a probe in the dark" }),
  ]);
  await offered(own, probePlan());
});

test("point: the marks and set phrases of the form name nothing", async () => {
  // Each word stands only in the form: a label, a field name, a camera term.
  const h = await wrote(
    [
      "subject_definitions:",
      "<Subject 1> is the sea in <Picture 1>.",
      "summary:",
      "The shot begins from <Picture 1>.",
      "detailed_description:",
      "[Shot 1] A glint. The camera holds a static shot.",
      "[Shot 2] At 00:02.000, a tracking shot, then an arc shot.",
    ].join("\n"),
  );
  await offered(h, probePlan(["shot", "picture", "subject", "summary"]));
  // The same word outside them is found, and quoted from the prompt as written.
  const named = await wrote(`${SHOT}A glint.\n\nThe shot climbs.`);
  await refused(
    named,
    stillNamed('"…[Shot 1] A glint. The shot climbs."', '"shot"'),
    probePlan(["shot"]),
  );
});

test("point: spoken words and words drawn on screen are not searched", async () => {
  const said = (words: string) =>
    `(S1) says in an off-screen voiceover: <d>[English] ${words}</d>`;
  const glint = `${SHOT}A pinpoint glint of light draws a thin streak.`;
  const h = await wrote(`${glint} ${said("The probe has arrived.")}`);
  await offered(h, probePlan(["probe"]));
  // Also over two lines, and words on screen: after an inch mark is closed too.
  for (const rest of [
    said("The probe\nhas arrived."),
    'A sign reading "PROBE" stands.',
    'A sign reading "probe 7" stands.',
    'Two signs: "the probe" and "probe".',
  ]) {
    await h.run("write_text", { card: "v1", text: `${glint} ${rest}` });
    await offered(h, probePlan(["probe"]));
  }
  // Outside the speech the word is still found, and quoted at its own place.
  const outside = await wrote(
    `${SHOT}A glint. <d>[English] The probe has arrived.</d> Then the probe turns.`,
  );
  await refused(
    outside,
    stillNamed('"…has arrived.</d> Then the probe turns."', '"probe"'),
    probePlan(["probe"]),
  );
});

test("point: what is only spoken or written on screen shows no point", async () => {
  const h = await wrote(
    `${SHOT}The warships burst. (S1) says: <d>[English] Look, a streak!</d>`,
  );
  await refused(h, NO_DOT, probePlan());
  await h.run("write_text", {
    card: "v1",
    text: `${SHOT}The warships burst under a sign reading "SPARK".`,
  });
  await refused(h, NO_DOT, probePlan());
});

test("point: an inch mark opens no quote, and a quote left open hides nothing", async () => {
  const h = await wrote(
    `${SHOT}A glint on a 12" plate beside the probe, 6" across.`,
  );
  await refused(
    h,
    stillNamed('"…on a 12" plate beside the probe, 6" across."', '"probe"'),
    probePlan(["probe"]),
  );
  for (const rest of [
    'He holds a "sign, and the probe turns.',
    'A "gate.\nThe probe turns. A "door.',
  ]) {
    await h.run("write_text", { card: "v1", text: `${SHOT}A glint. ${rest}` });
    const out = await h.run("request_generation", {
      card: "v1",
      ...probePlan(["probe"]),
    });
    expect(out.content, rest).toContain('take "probe" out of the prompt');
  }
});

test("point: a word declared in the plural finds its singular", async () => {
  for (const [word, prompt, quote] of [
    ["drones", "A glint: a drone.", '"…[Shot 1] A glint: a drone."'],
    ["drones", "A glint of drones.", '"…[Shot 1] A glint of drones."'],
    ["boxes", "A glint, a box.", '"…[Shot 1] A glint, a box."'],
    ["fireflies", "A glint, a firefly.", '"…[Shot 1] A glint, a firefly."'],
    ["bases", "A glint, a base.", '"…[Shot 1] A glint, a base."'],
  ]) {
    const h = await wrote(SHOT + prompt);
    // The words are listed as they were declared.
    await refused(h, stillNamed(quote, `"${word}"`), probePlan([word]));
  }
  // A word that ends in "ss" is no plural.
  const h = await wrote(`${SHOT}A glint on a glas pane.`);
  await offered(h, probePlan(["glass"]));
});

test("point: a plural is not cut down to another word", async () => {
  for (const [word, rest] of [
    ["bees", "A glint can be seen over the field."],
    ["planes", "A wide plan view of a glint."],
    ["canes", "A glint can cross the field."],
    ["toes", "A glint moves to the left."],
    // (A singular cut from the word takes no ending again: "bas", "bass".)
    ["bases", "A glint over a low bass rumble."],
    ["ties", "A glint over a ty."],
    // (Two letters: nothing is cut from them.)
    ["as", "A glint over a field."],
    // (Nothing of it is left without "es": it must not match anything.)
    ["es", "A glint over the field."],
  ]) {
    const h = await wrote(SHOT + rest);
    await offered(h, probePlan([word]));
  }
  const h = await wrote(`${SHOT}A glint beside a plane.`);
  await refused(
    h,
    stillNamed('"…[Shot 1] A glint beside a plane."', '"planes"'),
    probePlan(["planes"]),
  );
});

// ---- the frames of the plan and of the prompt ----------------------------------

const SIX = (line: string) =>
  `subject_definitions:\n<Subject 1> is the ship in <Picture 1>.\n${line}\nsummary:\nA wide shot.`;
const ships = (frames: string[]) => ({
  view_m: 100,
  subjects: [thing("ship", 50, "shape", "i1"), thing("sea", 90, "shape", "i2")],
  frames,
});

test("frames: a frame of the plan is a frame of the prompt, and the other way round", async () => {
  const notInPrompt = (ref: string, n: number) =>
    `blocked: the size plan calls ${ref} a frame of the shot, but the prompt does not: write "<Picture ${n}> is the first frame of [Shot 1], showing ..." in subject_definitions and begin the shot from it, or "<Picture ${n}> is the last frame of [Shot 1], showing ..." and end the shot on it; or name it as the picture of a subject instead.`;
  const notInPlan = (ref: string, n: number) =>
    `blocked: the prompt makes <Picture ${n}> a frame of the shot, but the size plan does not: pass ${ref} in frames.`;
  for (const which of ["first", "last"]) {
    const h = fleet(
      SIX(`<Picture 2> is the ${which} frame of [Shot 1], showing the sea.`),
    );
    await refused(h, notInPlan("i2", 2), ships([]));
    await refused(h, notInPrompt("i1", 1), ships(["i1", "i2"]));
    await offered(h, ships(["i2"]));
  }
  const none = fleet(SIX("<Picture 2> is the sea."));
  await refused(none, notInPrompt("i2", 2), ships(["i2"]));
  await offered(none, ships([]));
  // A prompt of the other form says nothing of frames.
  for (const prompt of [DOT_PROMPT, `${SHOT}<Picture 1> is the first frame.`]) {
    const plain = fleet(prompt);
    await offered(plain, ships(["i2"]));
    await offered(plain, ships([]));
  }
});

test("frames: a third picture called a frame is told that a clip has only two", async () => {
  const prompt = SIX(
    [
      "<Picture 1> is the first frame of [Shot 1], showing the quay.",
      "<Picture 2> is the last frame of [Shot 1], showing the sea.",
      "<Picture 3> is the first frame of [Shot 2], showing the ship.",
    ].join("\n"),
  );
  const h = harness(
    [
      gen("videogen", "v", 0, 0, { prompt }),
      image("i", 400, 0),
      image("j", 700, 0),
      image("k", 1000, 0),
    ],
    [link("i", "v"), link("j", "v"), link("k", "v")],
  );
  const plan = (frames: string[]) => ({
    view_m: 100,
    subjects: ["i1", "i2", "i3"].map((ref) => thing(ref, 50, "shape", ref)),
    frames,
  });
  await refused(
    h,
    "blocked: the prompt makes <Picture 3> a frame of the shot, but a clip has at most two frame pictures, its first and its last: make <Picture 3> the picture of a subject in subject_definitions, or disconnect it.",
    plan(["i1", "i2"]),
  );
  // With room in the plan it is told to put it there.
  for (const frames of [["i1"], ["i1", "i1"]])
    await refused(
      h,
      "blocked: the prompt makes <Picture 2> a frame of the shot, but the size plan does not: pass i2 in frames.",
      plan(frames),
    );
  // The prompt calls two pictures frames, rightly, and the plan lists a wrong
  // one of the three: it is the plan that is to change, whichever of the two
  // is linked first. Here it is the plan's wrong one.
  await h.run("write_text", {
    card: "v1",
    text: SIX(
      [
        "<Picture 2> is the first frame of [Shot 1], showing the sea.",
        "<Picture 3> is the last frame of [Shot 1], showing the quay.",
      ].join("\n"),
    ),
  });
  await refused(
    h,
    "blocked: the prompt makes <Picture 3> a frame of the shot, but the size plan does not: pass i3 in frames in place of i1, which the prompt does not call a frame.",
    plan(["i1", "i2"]),
  );
  // And here the one the prompt calls a frame.
  await h.run("write_text", {
    card: "v1",
    text: prompt.replace(
      "<Picture 3> is the first frame of [Shot 2], showing the ship.",
      "<Picture 3> is the ship.",
    ),
  });
  await refused(
    h,
    "blocked: the prompt makes <Picture 1> a frame of the shot, but the size plan does not: pass i1 in frames in place of i3, which the prompt does not call a frame.",
    plan(["i2", "i3"]),
  );
  await offered(h, plan(["i1", "i2"]));
});

// ---- not without a word --------------------------------------------------------

const NOT_SAID =
  "blocked: nothing was said with this request. In the reply that calls request_generation, first tell the person in their language what the clip will show and what is heard, the real sizes you assumed and any picture you left unlinked and why; then call it again in that reply.";

/** request_generation on v1, without words, that opens the person's window. */
async function offeredQuietly(h: ReturnType<typeof harness>) {
  const run = h.start("request_generation", { card: "v1", ...PLAN }, false);
  await settle();
  expect(run.state.out, "the window is open").toBeUndefined();
  expect(h.state.window).toBe(true);
  h.state.generation!.resolve("declined");
  expect((await run.promise).content).toBe("declined");
}

async function refusedQuietly(h: ReturnType<typeof harness>) {
  const out = await h.run("request_generation", { card: "v1", ...PLAN }, false);
  expect(out).toMatchObject({
    ok: false,
    content: NOT_SAID,
    cards: ["v"],
    plain: true,
  });
  expect(out.label).toContain("assistWorld.label.checked");
  expect(h.state.window).toBe(false);
}

test("a video it wrote is not offered without words, once for a prompt", async () => {
  const h = await wrote(FORM_PROMPT);
  await refusedQuietly(h);
  expect(h.waits).toEqual([]);
  // A model that cannot put words and a call in one reply is not locked out.
  await offeredQuietly(h);
  await offeredQuietly(h);
  // Another prompt is another video.
  await h.run("write_text", { card: "v1", text: `${FORM_PROMPT} At dusk.` });
  await refusedQuietly(h);
  // With words it is offered at once.
  await h.run("write_text", { card: "v1", text: `${FORM_PROMPT} At dawn.` });
  const run = h.start("request_generation", { card: "v1", ...PLAN }, true);
  await settle();
  expect(h.state.window).toBe(true);
  h.state.generation!.resolve("declined");
  await run.promise;
  // Another conversation has been told nothing.
  await refusedQuietly(h);
  await offeredQuietly(h);
  h.world.forget!();
  await refusedQuietly(h);
});

test("words are asked for only where the window would open", async () => {
  const h = await wrote(FORM_PROMPT);
  // What is wrong with it is told first.
  h.state.formAnswer = PROBLEM;
  const wrong = await h.run("request_generation", { card: "v1" }, false);
  expect(wrong.content).toBe(REFUSED_FORM);
  h.state.formAnswer = "";
  const plan = await h.run("request_generation", { card: "v1" }, false);
  expect(plan.content).toBe(NO_PLAN);
  // An unchanged card is said to be unchanged.
  h.state.repeat = true;
  const same = await h.run(
    "request_generation",
    { card: "v1", ...PLAN },
    false,
  );
  expect(same.content.startsWith("unchanged: ")).toBe(true);
  // Another try of it, asked for, is offered: with words, like any other.
  const again = await h.run(
    "request_generation",
    { card: "v1", again: true, ...PLAN },
    false,
  );
  expect(again.content).toBe(NOT_SAID);
});

test("words are never asked for the person's prompt, an image card or an audio card", async () => {
  const h = harness([
    gen("videogen", "v", 0, 0, { prompt: "一条街道" }),
    gen("imagegen", "g", 400, 0),
    gen("audiogen", "a", 800, 0),
  ]);
  await offeredQuietly(h);
  await h.run("write_text", { card: "g1", text: "a cat" });
  await h.run("write_text", { card: "a1", text: "a line" });
  for (const card of ["g1", "a1"]) {
    const run = h.start("request_generation", { card }, false);
    await settle();
    expect(h.state.window, card).toBe(true);
    h.state.generation!.resolve("declined");
    expect((await run.promise).content).toBe("declined");
  }
});

// ---- what there is to wait for -------------------------------------------------

test("working: a generation, the pictures or clips of a card are being made", () => {
  const h = harness([gen("imagegen", "g"), script("s", 400, 0, "words")]);
  expect(h.world.working!()).toBe(false);
  for (const activity of [
    { state: "done" },
    { state: "paused" },
    { state: "unknown" },
    { state: "failed", clip: "failed" },
  ] as const) {
    h.state.activity.set("g", { ...activity });
    expect(h.world.working!()).toBe(false);
  }
  h.state.activity.set("s", { state: "working" });
  expect(h.world.working!()).toBe(true);
  h.state.activity.set("s", { state: "done", clip: "working" });
  expect(h.world.working!()).toBe(true);
});

test("wait: pictures asked for from the toolbar are waited for, though no card is working", async () => {
  for (const generating of [true, false]) {
    const f = fakePage([gen("imagegen", "g")]);
    f.state.generating = generating;
    const s = fakeSleep();
    const world = createWorld({
      page: f.page,
      pointer: fakePointer().pointer,
      t: words,
      sleep: s.sleep,
    });
    expect(world.working!()).toBe(generating);
    const inputs: AssistStepInput[] = [];
    const slept = fakeSleep();
    const session = createAssistSession({
      canvasID: "c",
      world,
      voice: null,
      t: words,
      settings: () => SETTINGS,
      sleep: slept.sleep,
      backend: {
        async step(input) {
          inputs.push(input);
          if (inputs.length > 1) return reply("done");
          const call = { id: "w", name: "wait", input: { seconds: 5 } };
          return {
            ...reply(""),
            blocks: [{ type: "tool_use", ...call }],
            calls: [call],
            stopReason: "tool_use",
          };
        },
        cancel: () => {},
        speak: async () => ({ wav: "", seconds: 0 }),
        transcribe: async () => "",
      },
    });
    session.send("when the pictures are there, look at them");
    await settle();
    const results = inputs[1].turns.flatMap((turn) =>
      turn.role === "tool" ? turn.results : [],
    );
    expect(slept.asked, `${generating}`).toEqual(generating ? [5000] : []);
    expect(results[0].content.startsWith("not waited: ")).toBe(!generating);
    session.dispose();
  }
});

test("a confirmation that press opened is told as a wait, and as withdrawn when it is closed", async () => {
  const h = harness([gen("imagegen", "g")]);
  h.state.controls = [
    { id: "c1", role: "button", name: "Draw", where: "toolbar" },
  ];
  // As the page does it: the signal closes the window it opened, unless the
  // person has confirmed it.
  let confirmed = false;
  let answer = deferred<"confirmed" | "declined" | "withdrawn">();
  h.page.pressControl = (_id, signal) => {
    answer = deferred();
    signal!.addEventListener("abort", () => {
      if (!confirmed) answer.resolve("withdrawn");
    });
    return { ok: true, decision: answer.promise };
  };
  const run = h.start("press", { control: "c1" });
  await settle();
  expect(h.waits).toEqual([true]);
  run.abort.abort();
  await run.promise;
  expect(run.state.out).toMatchObject({ ok: false, content: WITHDRAWN });
  expect(h.waits).toEqual([true, false]);
  h.waits.length = 0;
  const second = h.start("press", { control: "c1" });
  await settle();
  confirmed = true;
  second.abort.abort();
  await settle();
  expect(second.state.out).toBeUndefined();
  answer.resolve("confirmed");
  await second.promise;
  expect(second.state.out!.content).toBe(
    '{"ok":true,"person":"confirmed","note":"the canvas state shows what became of it"}',
  );
  expect(h.waits).toEqual([true, false]);
});

test("press, type_text and press_key over the page's controls", async () => {
  const h = harness([gen("imagegen", "g")]);
  const controls: PageControl[] = [
    { id: "c1", role: "button", name: "Tidy", where: "toolbar" },
    {
      id: "c2",
      role: "textbox",
      name: "Search",
      where: "dialog",
      fillable: true,
    },
    {
      id: "c3",
      role: "button",
      name: "Send",
      where: "composer",
      cardID: "g",
      off: true,
      state: "no prompt",
    },
  ];
  h.state.controls = controls;
  expect(await h.run("press", { control: "c1" })).toMatchObject({
    ok: true,
    content: '{"ok":true}',
    label: 'assistWorld.label.press {"control":"Tidy"}',
  });
  expect(h.p.acts).toContain("press");
  expect((await h.run("press", { control: "c9" })).content).toContain(
    "no control c9",
  );
  expect((await h.run("press", { control: "c3" })).content).toBe(
    "this control is switched off: no prompt",
  );
  expect((await h.run("type_text", { control: "c2", text: "cat" })).ok).toBe(
    true,
  );
  expect(h.named("typeInto")).toEqual([["typeInto", "c2", "cat"]]);
  expect((await h.run("type_text", { control: "c1", text: "a" })).content).toBe(
    "this control is not a text field",
  );
  expect((await h.run("press_key", { key: "Escape" })).ok).toBe(true);

  // A press that opens an app confirmation waits for the person.
  const decision = deferred<"confirmed" | "declined">();
  h.state.press = { ok: true, decision: decision.promise };
  const run = h.start("press", { control: "c1" });
  await settle();
  expect(run.state.out).toBeUndefined();
  decision.resolve("declined");
  await run.promise;
  expect(JSON.parse(run.state.out!.content)).toEqual({
    ok: true,
    person: "declined",
  });
  h.state.press = { ok: false, reason: "you are typing" };
  expect(await h.run("press_key", { key: "Enter" })).toMatchObject({
    ok: false,
    content: "you are typing",
  });
});

test("what only the person may press is refused, in any way", async () => {
  const h = harness();
  h.state.controls = [
    {
      id: "c1",
      role: "button",
      name: "Confirm",
      where: "dialog",
      personOnly: true,
    },
    {
      id: "c2",
      role: "textbox",
      name: "Key",
      where: "dialog",
      secret: true,
      fillable: true,
    },
    { id: "c3", role: "button", name: "Cancel", where: "dialog" },
  ];
  h.state.dialog = { title: "Generate?", personOnly: true };
  for (const [name, input] of [
    ["press", { control: "c1" }],
    ["press", { control: "c2" }],
    ["type_text", { control: "c2", text: "sk" }],
  ] as const) {
    const out = await h.run(name, input);
    expect(out).toMatchObject({
      ok: false,
      refused: true,
      content: "refused: only the person can press this",
    });
  }
  // Nor may their window be answered another way.
  for (const [name, input] of [
    ["press", { control: "c3" }],
    ["press_key", { key: "Enter" }],
    ["press_key", { key: "Escape" }],
  ] as const)
    expect((await h.run(name, input)).content).toBe(
      "the person has a dialog open: Generate?",
    );
  expect(h.state.calls).toEqual([]);
});

const theirs = (id: string, more: Partial<PageControl> = {}): PageControl => ({
  id,
  role: "button",
  name: "Send",
  where: "composer",
  personOnly: true,
  ...more,
});

test("what only the person may press is shown to them, once, and nothing is pressed", async () => {
  const h = harness([gen("imagegen", "g")]);
  h.state.controls = [
    theirs("c1", { cardID: "g" }),
    theirs("c2", { name: "Back", where: "header" }),
    theirs("c3", {
      role: "textbox",
      name: "Key",
      secret: true,
      fillable: true,
    }),
  ];
  const lasted: unknown[] = [];
  const ring = h.p.pointer.ring;
  h.p.pointer.ring = (rect, label, ms) => {
    lasted.push(ms);
    ring(rect, label, ms);
  };
  const out = await h.run("press", { control: "c1" });
  expect(out).toEqual({
    ok: false,
    refused: true,
    content: "refused: only the person can press this",
    label: 'assistWorld.label.personOnly {"control":"Send"}',
    cards: ["g"],
  });
  expect(h.p.moves).toEqual([
    { x: 520, y: 720, intent: "assistWorld.intent.personOnly" },
  ]);
  expect(h.p.rings).toEqual([
    { left: 500, top: 700, width: 40, height: 40, label: "" },
  ]);
  expect(lasted).toEqual([WORLD_TIMES.pointing]);
  expect(h.p.acts).toEqual([]);
  // Of no card: none to look at.
  const back = await h.run("type_text", { control: "c2", text: "a" });
  expect(back).toMatchObject({ refused: true });
  expect(back).not.toHaveProperty("cards");
  expect(h.p.moves).toHaveLength(2);
  expect(h.p.rings).toHaveLength(2);

  // A secret is not marked, and nothing is while any window is open.
  h.p.moves.length = 0;
  h.p.rings.length = 0;
  expect((await h.run("press", { control: "c3" })).refused).toBe(true);
  expect(
    (await h.run("type_text", { control: "c3", text: "sk" })).refused,
  ).toBe(true);
  for (const personOnly of [true, false]) {
    h.state.dialog = { title: "Settings", personOnly };
    expect((await h.run("press", { control: "c1" })).refused).toBe(true);
  }
  expect(h.p.moves).toEqual([]);
  expect(h.p.rings).toEqual([]);
  expect(h.p.acts).toEqual([]);
  expect(h.state.calls).toEqual([]);
});

test("what is theirs but switched off is refused, not shown as theirs to press", async () => {
  const h = harness([gen("imagegen", "g")]);
  h.state.controls = [theirs("c1", { cardID: "g", off: true })];
  const out = await h.run("press", { control: "c1" });
  expect(out).toEqual({
    ok: false,
    refused: true,
    content: "refused: only the person can press this",
    label: 'assistWorld.label.personOnly {"control":"Send"}',
  });
  expect(h.p.moves).toEqual([]);
  expect(h.p.rings).toEqual([]);
});

test("their press during the glide to what is theirs is no takeover", async () => {
  const h = harness([gen("imagegen", "g")]);
  h.state.controls = [theirs("c1", { cardID: "g" })];
  // A pointer that arrives when it is let.
  let arrive = deferred<void>();
  h.p.pointer.moveTo = () => arrive.promise;
  const run = h.start("press", { control: "c1" });
  await settle();
  expect(run.state.out).toBeUndefined();
  h.input({ kind: "press", cardID: "g", controlID: "c1" });
  // It has moved meanwhile: the ring goes where it is on arrival.
  const moved = { left: 640, top: 600, width: 40, height: 40 };
  h.page.controlRect = () => moved;
  arrive.resolve();
  await run.promise;
  expect(h.takeovers()).toBe(0);
  expect(h.p.state.takeovers).toBe(0);
  expect(run.state.out).toMatchObject({ refused: true, cards: ["g"] });
  expect(h.p.rings).toEqual([{ ...moved, label: "" }]);

  // 停止 on the way: the same answer, and no ring.
  arrive = deferred<void>();
  const stopped = h.start("press", { control: "c1" });
  await settle();
  stopped.abort.abort();
  await stopped.promise;
  expect(stopped.state.out).toMatchObject({ refused: true });
  expect(h.p.rings).toHaveLength(1);
});

test("what is theirs off the stage is not pointed at, and no ring under a window", async () => {
  const h = harness([gen("imagegen", "g")]);
  h.state.controls = [theirs("c1", { name: "Back", where: "header" })];
  // Above the stage, which begins at 50: no ring could be drawn there.
  h.page.controlRect = () => ({ left: 120, top: 8, width: 32, height: 32 });
  const out = await h.run("press", { control: "c1" });
  expect(out).toEqual({
    ok: false,
    refused: true,
    content: "refused: only the person can press this",
    label: 'assistWorld.label.personOnly {"control":"Back"}',
  });
  expect(h.p.moves).toEqual([]);
  expect(h.p.rings).toEqual([]);

  // In the stage, and pressed by them on the way: a confirmation is open.
  h.page.controlRect = () => ({ left: 500, top: 700, width: 40, height: 40 });
  const arrive = deferred<void>();
  h.p.pointer.moveTo = () => arrive.promise;
  const run = h.start("press", { control: "c1" });
  await settle();
  h.state.dialog = { title: "Leave?", personOnly: true };
  arrive.resolve();
  await run.promise;
  expect(run.state.out).toMatchObject({ refused: true });
  expect(h.p.rings).toEqual([]);
});

test("the moves of press, type_text, write_text and set_options carry the control's or card's name", async () => {
  const h = harness([gen("imagegen", "g")]);
  h.state.controls = [
    { id: "c1", role: "button", name: "Tidy", where: "toolbar" },
    {
      id: "c2",
      role: "textbox",
      name: "Search",
      where: "toolbar",
      fillable: true,
    },
  ];
  const said = async (name: string, input: Record<string, unknown>) => {
    h.p.moves.length = 0;
    await h.run(name, input);
    return h.p.moves[0].intent;
  };
  const its = JSON.stringify({ name: 'assistWorld.name.imagegen {"n":1}' });
  expect(await said("press", { control: "c1" })).toBe(
    'assistWorld.intent.press {"control":"Tidy"}',
  );
  expect(await said("type_text", { control: "c2", text: "cat" })).toBe(
    'assistWorld.intent.type {"control":"Search"}',
  );
  expect(await said("write_text", { card: "g1", text: "a" })).toBe(
    `assistWorld.intent.write ${its}`,
  );
  expect(await said("set_options", { card: "g1", count: 2 })).toBe(
    `assistWorld.intent.options ${its}`,
  );
});

test("a further move of one tool call keeps the pointer's words", async () => {
  const h = harness([image("i"), gen("videogen", "v", 300, 0)]);
  const said = async (name: string, input: Record<string, unknown>) => {
    h.p.moves.length = 0;
    expect((await h.run(name, input)).ok).toBe(true);
    return h.p.moves.map((m) => m.intent);
  };
  expect(await said("add_card", { kind: "image_gen" })).toEqual([
    "assistWorld.intent.add",
    undefined,
  ]);
  expect(await said("connect", { from: "i1", to: "v1" })).toEqual([
    "assistWorld.intent.connect",
    undefined,
  ]);
  expect(
    await said("move_cards", { moves: [{ card: "i1", x: 0, y: 0 }] }),
  ).toEqual(["assistWorld.intent.move", undefined]);
});

test("look_at_image attaches the picture's asset", async () => {
  const h = harness([
    image("i"),
    gen("imagegen", "g", 300, 0, { candidates: ["p1", "p2"], chosen: "p1" }),
    gen("imagegen", "g2", 700, 0),
  ]);
  expect(await h.run("look_at_image", { card: "i1" })).toMatchObject({
    ok: true,
    image: "asset-i",
    content: "the picture of i1 is attached",
  });
  expect((await h.run("look_at_image", { card: "g1" })).image).toBe("p1");
  const none = await h.run("look_at_image", { card: "g2" });
  expect(none).toMatchObject({
    ok: false,
    content: "this card has no picture yet",
  });
  expect(none.image).toBeUndefined();

  // A model that is not shown pictures: said before the pointer goes there.
  h.state.sees = false;
  h.p.moves.length = 0;
  const blind = await h.run("look_at_image", { card: "i1" });
  expect(blind).toMatchObject({
    ok: false,
    content: "this language model cannot see pictures",
  });
  expect(blind.image).toBeUndefined();
  expect(h.p.moves).toEqual([]);
});

const clips = () =>
  gen("videogen", "v", 0, 0, { clips: ["c1", "c2"], chosenClip: "c1" });

test("look_at_video: four frames of the chosen video, or the one asked for", async () => {
  const h = harness([clips()]);
  const sheet = await h.run("look_at_video", { card: "v1" });
  expect(sheet).toMatchObject({
    ok: true,
    content:
      "4 frames of the 10 s video of v1 are attached as one picture: 1.0 s, 3.7 s, 6.3 s and 9.0 s, left to right, top to bottom. Frames do not show motion or sound. Small details may be lost at this size: pass at for one larger frame (at 0 is the first frame).",
    image: "kept-1",
    cards: ["v"],
  });
  expect(sheet.label).toContain("assistWorld.label.lookVideo");
  expect(h.p.moves[0].intent).toBe("assistWorld.intent.lookVideo");
  expect(h.p.acts).toEqual(["look"]);
  const one = await h.run("look_at_video", { card: "v1", at: 3.5 });
  expect(one).toMatchObject({
    ok: true,
    content: "the frame at 3.5 s of the 10 s video of v1 is attached",
    image: "kept-1",
  });
  expect(h.named("captureClip")).toEqual([
    ["captureClip", "c1", undefined],
    ["captureClip", "c1", 3.5],
  ]);
  expect(h.named("keepPicture")).toHaveLength(2);
  // It changes nothing and asks nothing.
  expect(h.steps()).toBe(0);
  expect(h.approvals).toHaveLength(0);
  expect(h.waits).toEqual([]);

  // With nothing chosen, the newest.
  const newest = harness([gen("videogen", "v", 0, 0, { clips: ["c1", "c2"] })]);
  await newest.run("look_at_video", { card: "v1" });
  expect(newest.named("captureClip")[0][1]).toBe("c2");
});

test("look_at_video: an earlier video is not passed off as the newest request's", async () => {
  const h = harness([clips()]);
  const ends = async (activity: CardActivity, at?: number) => {
    h.state.activity.set("v", activity);
    const out = await h.run("look_at_video", {
      card: "v1",
      ...(at === undefined ? {} : { at }),
    });
    return out.content;
  };
  const EARLIER = " This is the card's earlier video: its newest request ";
  expect(await ends({ state: "working" })).toMatch(
    new RegExp(
      `\\(at 0 is the first frame\\)\\.${EARLIER}is still being made\\.$`,
    ),
  );
  expect(await ends({ state: "failed" }, 0)).toBe(
    `the frame at 0.0 s of the 10 s video of v1 is attached.${EARLIER}failed.`,
  );
  // at 0 is asked for as it is, not taken for no at.
  expect(h.named("captureClip").at(-1)!.slice(1)).toEqual(["c1", 0]);
  // A failed request whose video can still be had stays on the card, also after
  // a later one has finished: it is not called the newest.
  expect(await ends({ state: "failed", recoverable: true }, 2)).toBe(
    "the frame at 2.0 s of the 10 s video of v1 is attached. A request of this card failed and its video can still be downloaded; this video is not that one.",
  );
  // The shown video is one the newest request brought, or nothing is under way.
  for (const activity of [
    { state: "working", brought: ["c1"] },
    { state: "done" },
    { state: "unknown" },
  ] as const)
    expect(await ends({ ...activity } as CardActivity, 2)).toBe(
      "the frame at 2.0 s of the 10 s video of v1 is attached",
    );
});

// ---- reading a text ----------------------------------------------------------

const LONG = "长".repeat(500);
const UNSEEN = (n: number) =>
  `you have seen only the beginning of this card's text (${n} characters): call read_text first, so that nothing of it is lost when you replace it`;
/** For a write of the same reply as the reading. */
const TOO_SOON = (n: number) =>
  `you asked for this card's text (${n} characters) in this same reply and wrote before you had it: look at what read_text returned, then write again in your next reply`;

test("read_text: the whole text of a card, plain, and it changes nothing", async () => {
  const prompt = `<Picture 1>\n{"a":1}\n${"x".repeat(5000)}`;
  const shot: CanvasCard = {
    id: "h",
    kind: "shot",
    scriptID: "s",
    order: 1,
    narration: "the sea at dawn",
    visual: "a slow push in",
    seconds: 4,
    x: 800,
    y: 0,
    w: 340,
    h: 600,
  };
  const h = harness([
    gen("videogen", "v", 0, 0, { prompt }),
    script("s", 400, 0, LONG),
    shot,
    gen("imagegen", "g", 1200, 0),
  ]);
  const out = await h.run("read_text", { card: "v1" });
  expect(out).toEqual({
    ok: true,
    content: `the text of v1 (${prompt.length} characters):\n${prompt}`,
    label:
      'assistWorld.label.read {"name":"assistWorld.name.videogen {\\"n\\":1}"}',
    cards: ["v"],
  });
  expect(h.p.moves[0].intent).toContain("assistWorld.intent.read");
  expect(h.p.acts).toEqual(["look"]);
  expect(h.approvals).toHaveLength(0);
  expect(h.steps()).toBe(0);
  expect((await h.run("read_text", { card: "s1" })).content).toBe(
    `the text of s1 (500 characters):\n${LONG}`,
  );
  expect((await h.run("read_text", { card: "h1" })).content).toBe(
    "the visual of h1 (14 characters):\na slow push in\n\nthe narration of h1 (15 characters):\nthe sea at dawn",
  );
  expect(await h.run("read_text", { card: "g1" })).toMatchObject({
    ok: true,
    content: "this card has no text",
  });
  // Why a card failed is cut in the canvas state too.
  h.state.activity.set("v", { state: "failed", error: "no such model" });
  expect((await h.run("read_text", { card: "v1" })).content).toBe(
    `the text of v1 (${prompt.length} characters):\n${prompt}\n\nthe error of v1 (13 characters):\nno such model`,
  );
  // A card the person is typing in may be read; a stopped call reads nothing.
  h.state.inUse.add("s");
  expect((await h.run("read_text", { card: "s1" })).ok).toBe(true);
  h.p.state.hold = true;
  const run = h.start("read_text", { card: "s1" });
  await settle();
  run.abort.abort();
  await run.promise;
  expect(run.state.out).toMatchObject({
    ok: false,
    content: "stopped: the card was not read",
  });
});

test("write_text does not replace a long text that was not seen whole", async () => {
  const h = harness([
    script("s", 0, 0, LONG),
    gen("videogen", "v", 400, 0, { prompt: LONG }),
    script("t", 800, 0, "x".repeat(400)),
  ]);
  for (const ref of ["s1", "v1"]) {
    const out = await h.run("write_text", { card: ref, text: "new" });
    expect(out, ref).toMatchObject({ ok: false, content: UNSEEN(500) });
  }
  expect(h.named("writeText")).toHaveLength(0);
  expect(h.p.moves).toEqual([]);
  // What the canvas state shows whole is never refused.
  expect((await h.run("write_text", { card: "s2", text: "new" })).ok).toBe(
    true,
  );
  // Read, and a reply later, it may be replaced.
  await h.run("read_text", { card: "s1" });
  h.world.heard!();
  expect((await h.run("write_text", { card: "s1", text: "new" })).ok).toBe(
    true,
  );
  // Words added at the end lose nothing, and show nothing of what was there.
  expect(
    (
      await h.run("write_text", {
        card: "v1",
        text: "and rain",
        mode: "append",
      })
    ).ok,
  ).toBe(true);
  expect(await h.run("write_text", { card: "v1", text: "new" })).toMatchObject({
    ok: false,
    content: UNSEEN(509),
  });
});

test("write_text: on a canvas so large that texts are cut harder, a shorter text is unseen too", async () => {
  const some = "短".repeat(300);
  const many = Array.from({ length: 80 }, (_, i) =>
    script(`x${i}`, 400 * i, 600, "长".repeat(400)),
  );
  const h = harness([
    script("s", 0, 0, some),
    script("w", 400, 0, "全".repeat(30)),
    ...many,
  ]);
  // What it was last given shows only the start of the one, all of the other.
  const state = JSON.parse(h.world.observe());
  expect(state.notes).toContain("long texts are cut short");
  expect(state.cards[0]).toMatchObject({ ref: "s1", textChars: 300 });
  expect(state.cards[1]).toMatchObject({ ref: "s2", text: "全".repeat(30) });
  expect((await h.run("write_text", { card: "s2", text: "new" })).ok).toBe(
    true,
  );
  expect(await h.run("write_text", { card: "s1", text: "new" })).toMatchObject({
    ok: false,
    content: UNSEEN(300),
  });
  await h.run("read_text", { card: "s1" });
  h.world.heard!();
  expect((await h.run("write_text", { card: "s1", text: "new" })).ok).toBe(
    true,
  );
  // On a small canvas such a text is whole in the canvas state.
  const small = harness([script("s", 0, 0, some)]);
  expect((await small.run("write_text", { card: "s1", text: "new" })).ok).toBe(
    true,
  );
});

test("write_text: what it wrote or read counts until the text changes", async () => {
  const h = harness([script("s"), gen("imagegen", "g", 400, 0)]);
  const theirs = (id: string, field: string, text: string) =>
    h.change({
      ...h.doc(),
      cards: h
        .doc()
        .cards.map((c) =>
          c.id === id ? ({ ...c, [field]: text } as typeof c) : c,
        ),
    });
  const replace = async (ref: string) =>
    (await h.run("write_text", { card: ref, text: LONG })).ok;
  // Its own words, written by write_text, added to, or by add_card.
  expect(await replace("s1")).toBe(true);
  expect(await replace("s1")).toBe(true);
  await h.run("write_text", { card: "s1", text: "more", mode: "append" });
  expect(await replace("s1")).toBe(true);
  await h.run("add_card", { kind: "video_gen", text: LONG });
  expect(await replace("v1")).toBe(true);
  // The person changed it: unseen again, until it is read again.
  theirs("s", "text", `${LONG}!`);
  expect(await replace("s1")).toBe(false);
  await h.run("read_text", { card: "s1" });
  h.world.heard!();
  expect(await replace("s1")).toBe(true);
  theirs("g", "prompt", `${LONG}?`);
  await h.run("read_text", { card: "g1" });
  h.world.heard!();
  theirs("g", "prompt", `${LONG}??`);
  expect(await replace("g1")).toBe(false);
  // Another conversation has read nothing.
  h.world.forget!();
  expect(await replace("s1")).toBe(false);
  expect(await replace("v1")).toBe(false);
});

test("the session: what read_text returns is not had by a call of the same reply", async () => {
  const f = fakePage([script("s", 0, 0, LONG)]);
  const world = createWorld({
    page: f.page,
    pointer: fakePointer().pointer,
    t: words,
  });
  let n = 0;
  const uses = (...names: ("read_text" | "write_text")[]): AssistReply => {
    const calls = names.map((name) => ({
      id: `t${++n}`,
      name,
      input: { card: "s1", ...(name === "write_text" ? { text: "new" } : {}) },
    }));
    return {
      ...reply(""),
      blocks: calls.map((c) => ({ type: "tool_use", ...c })),
      calls,
      stopReason: "tool_use",
    };
  };
  // Asked to read first, it answers with the reading and the writing at once.
  const replies = [
    uses("read_text", "write_text"),
    uses("write_text"),
    reply("done"),
  ];
  const results: string[][] = [];
  const session = createAssistSession({
    canvasID: "c",
    world,
    voice: null,
    t: words,
    settings: () => SETTINGS,
    backend: {
      async step(input) {
        const last = input.turns.at(-1)!;
        if (last.role === "tool")
          results.push(last.results.map((r) => r.content));
        return replies.shift()!;
      },
      cancel: () => {},
      speak: async () => ({ wav: "", seconds: 0 }),
      transcribe: async () => "",
    },
  });
  session.send("change one thing");
  for (let i = 0; i < 6; i++) await settle();
  expect(results).toEqual([
    [`the text of s1 (500 characters):\n${LONG}`, TOO_SOON(500)],
    ['{"ok":true}'],
  ]);
  session.dispose();
});

test("write_text: what only trimmed turns held it no longer has", async () => {
  const h = harness([script("s"), gen("imagegen", "g", 400, 0)]);
  h.change({
    ...h.doc(),
    cards: h
      .doc()
      .cards.map((c) =>
        c.id === "g" ? ({ ...c, prompt: LONG } as typeof c) : c,
      ),
  });
  /** One message of the person with one call, as the history keeps them. */
  const exchange = async (
    id: string,
    name: string,
    input: Record<string, unknown>,
  ): Promise<AssistTurn[]> => {
    const call = { id, name, input };
    const out = await h.world.run(call, {
      signal: new AbortController().signal,
      approve: async () => true,
    });
    expect(out.ok, id).toBe(true);
    h.world.heard!();
    return [
      { role: "user", text: id },
      { role: "assistant", blocks: [{ type: "tool_use", ...call }] },
      { role: "tool", results: [{ id, content: out.content }] },
    ];
  };
  const talk = Array.from({ length: 20 }, (): AssistTurn[] => [
    { role: "user", text: "more talk" },
    { role: "assistant", blocks: [{ type: "text", text: "yes" }] },
  ]).flat();
  const refused = async (card: string) =>
    (await h.run("write_text", { card, text: "new" })).content.startsWith(
      "you have seen only the beginning",
    );

  // What it added to its own text rests on both calls.
  const wrote = await exchange("a", "write_text", { card: "s1", text: LONG });
  const added = await exchange("b", "write_text", {
    card: "s1",
    text: "more",
    mode: "append",
  });
  const read = await exchange("c", "read_text", { card: "g1" });
  h.world.sending!([...wrote, ...added, ...read]);
  // The first message is gone: with it the beginning of s1.
  const sent = trimTurns([...wrote, ...added, ...read, ...talk.slice(0, 34)]);
  expect(sent[0]).toEqual(added[0]);
  h.world.sending!(sent);
  expect(await refused("s1")).toBe(true);
  // Another call under the same id is not the one that read g1.
  const other = { type: "tool_use", id: "c", name: "read_text" };
  const later = trimTurns([
    ...read,
    ...talk,
    { role: "user", text: "again" },
    { role: "assistant", blocks: [{ ...other, input: { card: "s1" } }] },
    { role: "tool", results: [{ id: "c", content: "" }] },
  ]);
  expect(later).not.toContain(read[1]);
  h.world.sending!(later);
  expect(await refused("g1")).toBe(true);
  // Read in a turn that is still sent, it may be replaced.
  h.world.sending!(await exchange("d", "read_text", { card: "g1" }));
  expect(await refused("g1")).toBe(false);
});

test("write_text: a text that type_text typed is its own", async () => {
  const h = harness([gen("imagegen", "g")]);
  h.state.controls = [
    {
      id: "c1",
      role: "textbox",
      name: "Prompt",
      where: "composer",
      cardID: "g",
      fillable: true,
    },
  ];
  h.page.typeInto = (_, text) => {
    h.change({
      ...h.doc(),
      cards: h.doc().cards.map((c) => ({ ...c, prompt: text }) as typeof c),
    });
    return { ok: true };
  };
  await h.run("type_text", { control: "c1", text: LONG });
  expect((await h.run("write_text", { card: "g1", text: "new" })).ok).toBe(
    true,
  );
});

test("look_at_video: no finished video, or a line that cannot see, captures nothing", async () => {
  const h = harness([gen("videogen", "v")]);
  expect(await h.run("look_at_video", { card: "v1" })).toMatchObject({
    ok: false,
    content: "this card has no finished video yet",
  });
  h.state.activity.set("v", { state: "working" });
  expect(await h.run("look_at_video", { card: "v1" })).toMatchObject({
    ok: false,
    content: "the video of this card is still being made",
  });
  expect(h.state.calls).toEqual([]);

  const blind = harness([clips()]);
  blind.state.sees = false;
  const out = await blind.run("look_at_video", { card: "v1" });
  expect(out).toMatchObject({
    ok: false,
    content: "this language model cannot see pictures",
  });
  expect(out.image).toBeUndefined();
  expect(blind.state.calls).toEqual([]);
  expect(blind.p.moves).toEqual([]);
});

test("look_at_video: a capture that fails or is stopped keeps nothing", async () => {
  const failing = harness([clips()]);
  failing.state.frames = { ok: false, reason: "no frames" };
  const failed = await failing.run("look_at_video", { card: "v1" });
  expect(failed).toMatchObject({ ok: false, content: "no frames" });
  expect(failed.image).toBeUndefined();
  expect(failing.named("keepPicture")).toEqual([]);

  const full = harness([clips()]);
  full.state.refuse.keep = "too big";
  const refused = await full.run("look_at_video", { card: "v1" });
  expect(refused).toMatchObject({ ok: false, content: "too big" });
  expect(refused.image).toBeUndefined();

  for (const how of ["stop", "escape", "press"] as const) {
    const h = harness([clips()]);
    const frames = deferred<{ ok: false; reason: string }>();
    h.state.frames = frames.promise;
    const run = h.start("look_at_video", { card: "v1" });
    await settle();
    expect(h.named("captureClip"), how).toHaveLength(1);
    if (how === "stop") run.abort.abort();
    else if (how === "escape") h.input({ kind: "escape" });
    else h.input({ kind: "press", cardID: "v" });
    await run.promise;
    // The capture is told to give up.
    expect(h.state.capture!.aborted, how).toBe(true);
    expect(run.state.out, how).toMatchObject({
      ok: false,
      content: `${how === "stop" ? "stopped" : "the person took over"}: the video was not looked at`,
    });
    expect(run.state.out!.image, how).toBeUndefined();
    expect(h.named("keepPicture"), how).toEqual([]);
  }

  // Stopped while the program takes the picture: the result names none.
  const late = harness([clips()]);
  const keeping = deferred<{ ok: true; id: string }>();
  late.state.keeping = keeping.promise;
  const run = late.start("look_at_video", { card: "v1" });
  await settle();
  expect(late.named("keepPicture")).toHaveLength(1);
  run.abort.abort();
  await run.promise;
  keeping.resolve({ ok: true, id: "kept-1" });
  expect(run.state.out).toMatchObject({
    ok: false,
    content: "stopped: the video was not looked at",
  });
  expect(run.state.out!.image).toBeUndefined();
});

test("a card the person is using is left alone", async () => {
  const h = harness([image("i"), gen("imagegen", "g", 300, 0)]);
  h.state.inUse.add("g");
  for (const [name, input] of [
    ["write_text", { card: "g1", text: "a" }],
    ["set_options", { card: "g1", count: 2 }],
    ["connect", { from: "i1", to: "g1" }],
    ["delete_cards", { cards: ["g1"] }],
    ["request_generation", { card: "g1" }],
  ] as const) {
    const out = await h.run(name, input);
    expect(out.ok, name).toBe(false);
    expect(out.content).toBe("the person is using this card (g1)");
  }
  expect(h.state.calls).toEqual([]);
  expect(h.approvals).toHaveLength(0);
  // Looking and pointing change nothing.
  expect((await h.run("point_at", { cards: ["g1"] })).ok).toBe(true);
});

test("under a window that needs the person, nothing is changed", async () => {
  const h = harness([image("i"), gen("imagegen", "g", 300, 0)]);
  h.state.dialog = { title: "Delete?", personOnly: true };
  for (const [name, input] of [
    ["add_card", { kind: "script" }],
    ["write_text", { card: "g1", text: "a" }],
    ["set_options", { card: "g1", count: 2 }],
    ["connect", { from: "i1", to: "g1" }],
    ["move_cards", { moves: [{ card: "i1", x: 0, y: 0 }] }],
    ["arrange", {}],
    ["delete_cards", { cards: ["g1"] }],
    ["request_generation", { card: "g1" }],
  ] as const)
    expect((await h.run(name, input)).content, name).toBe(
      "the person has a dialog open: Delete?",
    );
  expect(h.state.calls).toEqual([]);
  // A plain window of the app holds nothing up.
  h.state.dialog = { title: "Settings", personOnly: false };
  expect((await h.run("set_options", { card: "g1", count: 2 })).ok).toBe(true);
});

test("a model's mistake and a page that throws are outcomes, never throws", async () => {
  const h = harness([image("i")]);
  expect(await h.run("write_text", { card: "z9", text: "a" })).toMatchObject({
    ok: false,
    label: "",
  });
  expect((await h.run("zoom")).content).toContain('no tool "zoom"');
  h.page.move = () => {
    throw new Error("boom");
  };
  expect(
    await h.run("move_cards", { moves: [{ card: "i1", x: 0, y: 0 }] }),
  ).toMatchObject({ ok: false, content: "the canvas could not do that: boom" });
  expect(h.listening()).toBe(0);
});

test("request_generation: stopped or taken over while the cost is worked out, no window", async () => {
  for (const how of ["stop", "escape", "press"] as const) {
    const h = harness([gen("imagegen", "g")]);
    h.state.planning = true;
    const run = h.start("request_generation", { card: "g1" });
    await settle();
    expect(h.named("requestGeneration")).toHaveLength(1);
    // Nothing to decide yet: the pointer does not say there is.
    expect(h.p.moves.map((m) => m.intent)).not.toContain(
      "assistWorld.intent.decide",
    );
    if (how === "stop") run.abort.abort();
    else if (how === "escape") h.input({ kind: "escape" });
    else h.input({ kind: "press", cardID: "g" });
    await run.promise;
    expect(h.waits, how).toEqual([]);
    expect(run.state.out!.content, how).toBe(
      `${how === "stop" ? "stopped" : "the person took over"}: no confirmation was opened and nothing was sent`,
    );
    expect(h.takeovers(), how).toBe(how === "stop" ? 0 : 1);
    // The page is told the same: it opens nothing when the plan arrives.
    expect(h.state.turn!.signal.aborted, how).toBe(true);
  }
});

test("what the person did is told again until a reply shows the model had it", async () => {
  const h = harness([image("i")]);
  const person = () => JSON.parse(h.world.observe()).person;
  h.state.acts.push({ act: "moved", cardID: "i" });
  expect(person()).toEqual(["moved i1"]);
  // The step was stopped or failed: the next one carries it, and what is new.
  h.state.acts.push({ act: "undid" });
  expect(person()).toEqual(["moved i1", "undid a change"]);
  h.world.heard!();
  expect(person()).toEqual([]);
});

test("the session: a steered step tells the person's acts again, an answered one does not", async () => {
  const f = fakePage([image("i")]);
  const world = createWorld({
    page: f.page,
    pointer: fakePointer().pointer,
    t: words,
  });
  const told: string[][] = [];
  let answer = false;
  const session = createAssistSession({
    canvasID: "c",
    world,
    voice: null,
    t: words,
    settings: () => SETTINGS,
    backend: {
      async step(input) {
        told.push(JSON.parse(input.observation).person);
        // The first reply never comes.
        if (!answer) return new Promise<AssistReply>(() => {});
        return reply(`ok`);
      },
      cancel: () => {},
      speak: async () => ({ wav: "", seconds: 0 }),
      transcribe: async () => "",
    },
  });
  f.state.acts.push({ act: "moved", cardID: "i" });
  session.send("first");
  await settle();
  answer = true;
  session.send("second");
  await settle();
  session.send("third");
  await settle();
  expect(told).toEqual([["moved i1"], ["moved i1"], []]);
  session.dispose();
});

test("presses that change the view or a window do not count as nothing happening", async () => {
  const f = fakePage([image("i")]);
  const world = createWorld({
    page: f.page,
    pointer: fakePointer().pointer,
    t: words,
  });
  // (The same button each time: the next picture of a window.)
  f.state.controls = [
    { id: "c1", role: "button", name: "Next", where: "dialog" },
  ];
  let picture = 0;
  f.state.dialog = { title: "Pictures", personOnly: false, content: "0" };
  f.page.pressControl = () => {
    f.state.dialog = { ...f.state.dialog!, content: String(++picture) };
    return { ok: true };
  };
  let steps = 0;
  const session = createAssistSession({
    canvasID: "c",
    world,
    voice: null,
    t: words,
    settings: () => SETTINGS,
    backend: {
      async step() {
        if (++steps > 4) return reply("done");
        const call = {
          id: `p${steps}`,
          name: "press",
          input: { control: "c1" },
        };
        return {
          ...reply(""),
          blocks: [{ type: "tool_use", ...call }],
          calls: [call],
          stopReason: "tool_use",
        };
      },
      cancel: () => {},
      speak: async () => ({ wav: "", seconds: 0 }),
      transcribe: async () => "",
    },
  });
  session.send("next, four times");
  for (let i = 0; i < 6; i++) await settle();
  expect(steps).toBe(5);
  expect(picture).toBe(4);
  session.dispose();
});

test("type_text that opens a confirmation tells what the person chose", async () => {
  const h = harness([gen("imagegen", "g")]);
  h.state.controls = [
    { id: "c1", role: "textbox", name: "Count", where: "card", fillable: true },
  ];
  const decision = deferred<"confirmed" | "declined">();
  h.page.typeInto = () => ({ ok: true, decision: decision.promise });
  const run = h.start("type_text", { control: "c1", text: "8" });
  await settle();
  expect(run.state.out).toBeUndefined();
  decision.resolve("declined");
  await run.promise;
  expect(JSON.parse(run.state.out!.content)).toEqual({
    ok: true,
    person: "declined",
  });
});

test("the signal a press keeps still follows the turn after the tool has returned", async () => {
  const h = harness([gen("imagegen", "g")]);
  h.state.controls = [
    { id: "c1", role: "button", name: "Send", where: "composer" },
    { id: "c2", role: "textbox", name: "Count", where: "card", fillable: true },
  ];
  const kept: AbortSignal[] = [];
  h.page.pressControl = (_id, signal) => (kept.push(signal!), { ok: true });
  h.page.typeInto = (_id, _text, signal) => (kept.push(signal!), { ok: true });
  h.page.pressKey = (_key, signal) => (kept.push(signal!), { ok: true });
  for (const [name, input] of [
    ["press", { control: "c1" }],
    ["type_text", { control: "c2", text: "8" }],
    ["press_key", { key: "Enter" }],
  ] as const) {
    const run = h.start(name, input);
    await run.promise;
    expect(run.state.out!.ok, name).toBe(true);
    // Its confirmation may still be on the way; 停止 comes later.
    run.abort.abort();
  }
  expect(kept.map((s) => s.aborted)).toEqual([true, true, true]);
});

// ---- the view ---------------------------------------------------------------

test("the view moves to a card out of sight only when the person has left the canvas alone", async () => {
  const h = harness([image("i", 5000, 0)]);
  h.state.touched = NOW - WORLD_TIMES.quiet + 1;
  await h.run("set_options", { card: "i1" });
  await h.run("look_at_image", { card: "i1" });
  expect(h.named("reveal")).toHaveLength(0);
  // It waits at the edge: the point is off the stage and the pointer clamps it.
  expect(h.p.moves[0].x).toBeGreaterThan(
    h.state.area.left + h.state.area.width,
  );
  // No ring on what cannot be seen.
  expect(h.p.rings.filter(Boolean)).toHaveLength(0);
  h.state.touched = NOW - WORLD_TIMES.quiet;
  await h.run("look_at_image", { card: "i1" });
  expect(h.named("reveal")).toEqual([["reveal", ["i"]]]);
  expect(h.p.moves.at(-1)!.x).toBeLessThan(
    h.state.area.left + h.state.area.width,
  );
  expect(h.p.rings.filter(Boolean)).toHaveLength(1);
});

test("point_at always brings the cards into view, rings them and says the note", async () => {
  const h = harness([image("i", 5000, 0), image("j", 5300, 0)]);
  h.state.touched = NOW;
  const out = await h.run("point_at", {
    cards: ["i1", "i2"],
    note: "these two",
  });
  expect(out).toMatchObject({
    ok: true,
    content: '{"ok":true}',
    cards: ["i", "j"],
  });
  expect(h.named("reveal")).toHaveLength(1);
  // The note is said once, on the ring.
  expect(h.p.moves[0].intent).toBe("assistWorld.intent.point");
  expect(h.p.rings.at(-1)).toMatchObject({ width: 500, label: "these two" });
  expect(h.steps()).toBe(0);
});

// ---- stop and takeover --------------------------------------------------------

test("stopped during a glide: at once, nothing changed", async () => {
  const h = harness([image("i"), gen("imagegen", "g", 300, 0)]);
  h.p.state.hold = true;
  for (const [name, input] of [
    ["add_card", { kind: "script", near: "i1" }],
    ["write_text", { card: "g1", text: "a" }],
    ["connect", { from: "i1", to: "g1" }],
    ["arrange", {}],
  ] as const) {
    const run = h.start(name, input);
    await settle();
    expect(run.state.out, name).toBeUndefined();
    run.abort.abort();
    await settle();
    expect(run.state.out!.content, name).toBe("stopped: nothing was changed");
  }
  expect(h.state.calls).toEqual([]);
});

test("a pointer that was stopped is not moved again", async () => {
  const h = harness([image("i"), gen("imagegen", "g", 300, 0)]);
  h.p.state.hold = true;
  // A line has two ends: stopped on the way to the first, it goes to neither.
  const linking = h.start("connect", { from: "i1", to: "g1" });
  await settle();
  linking.abort.abort();
  await settle();
  expect(linking.state.out!.content).toBe("stopped: nothing was changed");
  expect(h.p.moves).toHaveLength(1);
  expect(h.p.acts).toEqual([]);
  expect(h.state.calls).toEqual([]);

  // Nor does a page that opens its window late move it.
  h.p.moves.length = 0;
  h.p.state.hold = false;
  h.state.planning = true;
  const asking = h.start("request_generation", { card: "g1" });
  await settle();
  asking.abort.abort();
  await asking.promise;
  h.state.turn!.opening();
  await settle();
  expect(h.p.moves).toHaveLength(1);
});

test("stopped while typing or while waiting: at once, with what happened", async () => {
  const h = harness([gen("imagegen", "g")]);
  h.s.state.hold = true;
  const typing = h.start("write_text", { card: "g1", text: "x".repeat(100) });
  await settle();
  typing.abort.abort();
  await settle();
  expect(typing.state.out!.content).toBe(
    "stopped after 20 of 100 characters were written; the card holds only that part",
  );
  expect(card(h, "g").prompt).toBe("x".repeat(20));

  const asking = h.start("delete_cards", { cards: ["g1"] });
  await settle();
  asking.abort.abort();
  await settle();
  expect(asking.state.out!.content).toBe("stopped: nothing was deleted");
  expect(h.doc().cards).toHaveLength(1);

  h.state.controls = [
    { id: "c1", role: "button", name: "Go", where: "toolbar" },
  ];
  h.state.press = deferred<{ ok: true }>().promise;
  const pressing = h.start("press", { control: "c1" });
  await settle();
  pressing.abort.abort();
  await settle();
  expect(pressing.state.out!.content).toContain(
    "stopped: while it was being pressed",
  );

  const before = h.start("arrange");
  before.abort.abort();
  await before.promise;
  const late = new AbortController();
  late.abort();
  expect(
    await h.world.run(
      { id: "x", name: "arrange", input: {} },
      { signal: late.signal, approve: async () => true },
    ),
  ).toMatchObject({ ok: false, content: "stopped: nothing was changed" });
});

test("a press on the card being worked on, or Escape, takes over", async () => {
  for (const input of [
    { kind: "press", cardID: "g" },
    { kind: "escape" },
  ] as const) {
    const h = harness([gen("imagegen", "g"), image("i", 400, 0)]);
    h.p.state.hold = true;
    const run = h.start("write_text", { card: "g1", text: "a" });
    await settle();
    // Working elsewhere is not a takeover.
    h.input({ kind: "press", cardID: "i" });
    h.input({ kind: "press", controlID: "c9" });
    h.input({ kind: "press" });
    await settle();
    expect(run.state.out).toBeUndefined();
    h.input(input);
    await run.promise;
    expect(run.state.out!.content).toBe(
      "the person took over: nothing was changed",
    );
    expect(h.takeovers()).toBe(1);
    expect(h.p.state.takeovers).toBe(1);
    expect(h.named("writeText")).toHaveLength(0);
    // Once the tool is over nothing is listened to.
    expect(h.listening()).toBe(0);
    h.input(input);
    expect(h.takeovers()).toBe(1);
  }
});

test("an act of the person is told on, during a call or not, and takes nothing over", async () => {
  const h = harness([gen("imagegen", "g")]);
  let acts = 0;
  const off = h.world.onAct(() => void acts++);
  // With no call running.
  h.input({ kind: "act" });
  expect(acts).toBe(1);
  h.p.state.hold = true;
  const run = h.start("write_text", { card: "g1", text: "a" });
  await settle();
  // (A press and Escape are not acts by themselves: the page tells those.)
  h.input({ kind: "press", cardID: "elsewhere" });
  h.input({ kind: "act" });
  await settle();
  expect(acts).toBe(2);
  expect(run.state.out).toBeUndefined();
  expect(h.takeovers()).toBe(0);
  h.input({ kind: "escape" });
  await run.promise;
  expect(acts).toBe(2);
  expect(h.takeovers()).toBe(1);
  off();
  h.input({ kind: "act" });
  expect(acts).toBe(2);
  expect(h.listening()).toBe(0);
});

test("a press on the control being pressed takes over", async () => {
  const h = harness();
  h.state.controls = [
    { id: "c1", role: "button", name: "Go", where: "toolbar" },
  ];
  h.p.state.hold = true;
  const run = h.start("press", { control: "c1" });
  await settle();
  h.input({ kind: "press", controlID: "c1" });
  await run.promise;
  expect(run.state.out!.content).toContain("the person took over");
  expect(h.named("pressControl")).toHaveLength(0);
});

test("the phase goes to the pointer; with no pointer yet the tools still work", async () => {
  const h = harness();
  h.world.setPhase("thinking");
  expect(h.p.phases).toEqual(["thinking"]);
  const f = fakePage([image("i")]);
  const world = createWorld({ page: f.page, pointer: () => null, t: words });
  world.observe();
  world.setPhase("ready");
  const out = await world.run(
    { id: "1", name: "look_at_image", input: { card: "i1" } },
    { signal: new AbortController().signal, approve: async () => true },
  );
  expect(out.image).toBe("asset-i");
});

// ---- with the real session ----------------------------------------------------

test("a whole task: the session, this world and a scripted model", async () => {
  const f = fakePage([image("i")]);
  const p = fakePointer();
  const world = createWorld({
    page: f.page,
    pointer: p.pointer,
    t: words,
    sleep: fakeSleep().sleep,
  });
  const inputs: AssistStepInput[] = [];
  let n = 0;
  const call = (name: string, input: Record<string, unknown>) => ({
    id: `t${++n}`,
    name,
    input,
  });
  const uses = (...calls: ReturnType<typeof call>[]): AssistReply => ({
    blocks: calls.map((c) => ({ type: "tool_use", ...c })),
    text: "",
    calls,
    stopReason: "tool_use",
    inputTokens: 1,
    outputTokens: 1,
  });
  const script_ = [
    uses(call("add_card", { kind: "script", text: "A day at the sea" })),
    uses(
      call("add_card", { kind: "image_gen", near: "s1" }),
      call("write_text", { card: "g1", text: "waves at dawn" }),
      call("connect", { from: "s1", to: "g1" }),
      call("connect", { from: "i1", to: "g1" }),
      call("set_options", { card: "g1", count: 2 }),
    ),
    uses(call("request_generation", { card: "g1" })),
    uses(call("delete_cards", { cards: ["i1"] })),
    {
      ...uses(),
      text: "done",
      blocks: [{ type: "text", text: "done" }],
      stopReason: "end_turn",
    },
  ];
  const settings: AssistSettings = {
    available: true,
    blocked: "",
    lines: [],
    lineID: "l",
    speech: "no",
    voice: "",
    speak: false,
    consent: true,
    sees: true,
  };
  const session = createAssistSession({
    canvasID: "c",
    world,
    voice: null,
    t: words,
    settings: () => settings,
    backend: {
      async step(input) {
        expect(historyProblem(input.turns)).toBe("");
        inputs.push(input);
        return script_[inputs.length - 1];
      },
      cancel: () => {},
      speak: async () => ({ wav: "", seconds: 0 }),
      transcribe: async () => "",
    },
  });
  session.send("make a picture of the sea");
  await settle();
  // The person's window is open: the turn waits for them.
  expect(session.getState().busy).toBe(true);
  expect(inputs).toHaveLength(3);
  f.state.generation!.resolve("confirmed");
  await settle();
  const question = session.getState().items.find((i) => i.kind === "question")!;
  expect(question).toMatchObject({ purpose: "approve", state: "open" });
  session.answer(question.id, "assistSession.allow");
  await settle();
  expect(session.getState()).toMatchObject({ busy: false, phase: "ready" });
  expect(inputs).toHaveLength(5);
  expect(f.doc().cards.map((c) => c.kind)).toEqual(["script", "imagegen"]);
  const made = f.doc().cards[1] as Record<string, any>;
  expect(made).toMatchObject({ prompt: "waves at dawn", count: 2 });
  expect(f.doc().links).toHaveLength(1);
  // add, add, write, connect, connect, options, delete: one step each.
  expect(f.steps()).toBe(7);
  const results = inputs[4].turns.flatMap((turn) =>
    turn.role === "tool" ? turn.results : [],
  );
  expect(results.map((r) => r.content).slice(0, 2)).toEqual([
    '{"card":"s1"}',
    '{"card":"g1"}',
  ]);
  expect(results.at(-2)!.content.startsWith("confirmed: ")).toBe(true);
  expect(results.at(-1)!.content).toBe('{"ok":true,"deleted":["i1"]}');
  expect(
    session
      .getState()
      .items.flatMap((i) => (i.kind === "action" ? [i.state] : [])),
  ).toEqual(Array(8).fill("done"));
  // Every step was told the canvas as it was then.
  expect(JSON.parse(inputs[4].observation).cards).toHaveLength(2);
  expect(p.phases).toContain("acting");
  session.dispose();
});

test("the session is paused by the world's takeover, and the history stays whole", async () => {
  const f = fakePage([gen("imagegen", "g")]);
  const p = fakePointer();
  p.state.hold = true;
  const world = createWorld({ page: f.page, pointer: p.pointer, t: words });
  const inputs: AssistStepInput[] = [];
  const calls = [
    { id: "a", name: "write_text", input: { card: "g1", text: "a" } },
  ];
  const session = createAssistSession({
    canvasID: "c",
    world,
    voice: null,
    t: words,
    settings: () => ({
      available: true,
      blocked: "",
      lines: [],
      lineID: "l",
      speech: "no",
      voice: "",
      speak: false,
      consent: true,
      sees: true,
    }),
    backend: {
      async step(input) {
        expect(historyProblem(input.turns)).toBe("");
        inputs.push(input);
        return {
          blocks:
            inputs.length === 1
              ? calls.map((c) => ({ type: "tool_use", ...c }))
              : [{ type: "text", text: "ok" }],
          text: "",
          calls: inputs.length === 1 ? calls : [],
          stopReason: inputs.length === 1 ? "tool_use" : "end_turn",
          inputTokens: 1,
          outputTokens: 1,
        };
      },
      cancel: () => {},
      speak: async () => ({ wav: "", seconds: 0 }),
      transcribe: async () => "",
    },
  });
  session.send("write it");
  await settle();
  f.input({ kind: "press", cardID: "g" });
  await settle();
  expect(session.getState()).toMatchObject({ phase: "paused", busy: false });
  p.state.hold = false;
  session.resume();
  await settle();
  const result = inputs[1].turns.flatMap((turn) =>
    turn.role === "tool" ? turn.results : [],
  );
  expect(result).toEqual([
    { id: "a", content: "the person took over: nothing was changed" },
  ]);
  session.dispose();
});
