// The assistant's conversation loop (0.9.18) with a scripted language model and
// canvas: the order of events and states, the tools one after another, steering,
// pause and stop, the limits, questions and approvals, speech in and out. Every
// history the loop sends is checked against the rules the Go side applies.
import { expect, test } from "@playwright/test";
import {
  ASSIST_LIMITS,
  type AssistCall,
  type AssistItem,
  type AssistOutcome,
  type AssistReply,
  type AssistRunContext,
  type AssistSettings,
  type AssistSound,
  type AssistStepInput,
  type AssistTurn,
  type AssistVoice,
} from "../src/assist/contract";
import {
  createAssistSession,
  type AssistSessionOptions,
} from "../src/assist/session";
import { historyProblem } from "../src/assist/turns";

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
}

const base = { inputTokens: 1, outputTokens: 1 };
const says = (text: string, stopReason = "end_turn"): AssistReply => ({
  ...base,
  blocks: [{ type: "text", text }],
  text,
  calls: [],
  stopReason,
});
const uses = (
  text: string,
  ...calls: [name: string, input?: Record<string, unknown>][]
): AssistReply => {
  const made = calls.map(([name, input], i) => ({
    id: `call_${++callCount}_${i}`,
    name,
    input: input ?? {},
  }));
  return {
    ...base,
    blocks: [
      ...(text ? [{ type: "text", text }] : []),
      ...made.map((c) => ({ type: "tool_use", ...c })),
    ],
    text,
    calls: made,
    stopReason: "tool_use",
  };
};
let callCount = 0;
const silentEnd: AssistReply = {
  ...base,
  blocks: [],
  text: "",
  calls: [],
  stopReason: "end_turn",
};

type Step = {
  input: AssistStepInput;
  delta(text: string): void;
  reply(reply: AssistReply): Promise<void>;
  fail(message: string): Promise<void>;
};

function harness(
  over: Partial<AssistSessionOptions> & {
    settings?: () => AssistSettings;
    run?: (
      call: AssistCall,
      context: AssistRunContext,
    ) => Promise<AssistOutcome>;
    /** Whether something is being made (left out: the world cannot tell). */
    working?: () => boolean;
  } = {},
) {
  const steps: Step[] = [];
  const cancelled: string[] = [];
  const problems: string[] = [];
  const spoken: { id: string; text: string }[] = [];
  const played: string[] = [];
  const phases: string[] = [];
  const ran: AssistCall[] = [];
  const transcripts: {
    id: string;
    wav: string;
    resolve(text: string): void;
    reject(error: unknown): void;
  }[] = [];
  const sleeps: { ms: number; done(): void }[] = [];
  const settings: AssistSettings = {
    available: true,
    blocked: "",
    lines: [],
    lineID: "l1",
    speech: "unknown",
    voice: "tide",
    speak: false,
    consent: true,
    sees: true,
  };
  let signature = "s0";
  let looks = 0;
  let takeover: (() => void) | undefined;
  let acted: (() => void) | undefined;
  let handlers: Parameters<AssistVoice["listen"]>[0] | undefined;
  let ids = 0;
  // Set holdSpeech to keep the sounds from arriving until ready() is called.
  const synthesis: { id: string; text: string; ready(): void }[] = [];
  const voice = {
    holdSpeech: false,
    listening: false,
    unlocked: 0,
    silenced: 0,
    disposed: false,
    listenError: "",
    /** The one text whose sound cannot be had. */
    noSound: "",
    async listen(next: Parameters<AssistVoice["listen"]>[0]) {
      if (voice.listenError) throw new Error(voice.listenError);
      handlers = next;
      voice.listening = true;
    },
    mute() {
      voice.listening = false;
    },
    async play(sound: AssistSound) {
      played.push(sound.wav);
    },
    silence() {
      voice.silenced++;
    },
    unlock() {
      voice.unlocked++;
    },
    dispose() {
      voice.disposed = true;
    },
  };
  const session = createAssistSession({
    canvasID: "c1",
    backend: {
      step(input, onDelta) {
        const wrong = historyProblem(input.turns);
        if (wrong) problems.push(wrong);
        const answer = deferred<AssistReply>();
        steps.push({
          input,
          delta: onDelta,
          reply: (r) => (answer.resolve(r), settle()),
          fail: (m) => (answer.reject(new Error(m)), settle()),
        });
        return answer.promise;
      },
      cancel: (id) => void cancelled.push(id),
      speak(id, text) {
        spoken.push({ id, text });
        if (text === voice.noSound)
          return Promise.reject(new Error("no sound"));
        const sound = deferred<AssistSound>();
        const ready = () => sound.resolve({ wav: text, seconds: 1 });
        if (voice.holdSpeech) synthesis.push({ id, text, ready });
        else ready();
        return sound.promise;
      },
      transcribe(id, wav) {
        const answer = deferred<string>();
        transcripts.push({
          id,
          wav,
          resolve: answer.resolve,
          reject: answer.reject,
        });
        return answer.promise;
      },
    },
    world: {
      observe: () => `{"look":${++looks}}`,
      signature: () => signature,
      ...(over.working ? { working: over.working } : {}),
      run: async (call, context) => {
        ran.push(call);
        return over.run
          ? over.run(call, context)
          : {
              ok: true,
              content: `{"ok":true,"n":${ran.length}}`,
              label: `did ${call.name}`,
              cards: ["k1"],
            };
      },
      setPhase: (phase) => void phases.push(phase),
      onTakeover(listener) {
        takeover = listener;
        return () => (takeover = undefined);
      },
      onAct(listener) {
        acted = listener;
        return () => (acted = undefined);
      },
    },
    voice,
    t: (key, params) =>
      params ? `${key} ${JSON.stringify(params)}` : String(key),
    settings: over.settings ?? (() => settings),
    newID: () => `id${++ids}`,
    sleep: (ms, signal) =>
      new Promise<void>((done) => {
        sleeps.push({ ms, done });
        signal.addEventListener("abort", () => done(), { once: true });
      }),
    graceMs: over.graceMs ?? 5000,
    ...(over.voice !== undefined ? { voice: over.voice } : {}),
  });
  const items = () => session.getState().items;
  const of = <K extends AssistItem["kind"]>(kind: K) =>
    items().filter((i) => i.kind === kind) as Extract<
      AssistItem,
      { kind: K }
    >[];
  return {
    session,
    steps,
    cancelled,
    problems,
    spoken,
    /** The texts asked to be synthesized, in order. */
    said: () => spoken.map((s) => s.text),
    synthesis,
    played,
    phases,
    ran,
    transcripts,
    sleeps,
    settings,
    voice,
    items,
    of,
    notes: () => of("note").map((n) => n.text),
    state: () => session.getState(),
    setSignature: (s: string) => (signature = s),
    takeover: () => takeover?.(),
    /** The person does something on the canvas. */
    act: () => acted?.(),
    heard: () => handlers!,
    async send(text: string) {
      session.send(text);
      await settle();
    },
    /** The last step asked for. */
    step: () => steps[steps.length - 1],
  };
}

const results = (turns: AssistTurn[]) =>
  turns.flatMap((t) => (t.role === "tool" ? t.results : []));
const roles = (turns: AssistTurn[]) => turns.map((t) => t.role).join(" ");

test("a message, the reply as it streams, its tool, the next step, the end", async () => {
  const h = harness();
  let changes = 0;
  const off = h.session.subscribe(() => changes++);
  const before = h.state();
  expect(h.state()).toBe(before);
  await h.send("  add a text card ");
  expect(h.steps).toHaveLength(1);
  expect(h.step().input).toEqual({
    requestID: "id1",
    canvasID: "c1",
    turns: [{ role: "user", text: "add a text card" }],
    observation: '{"look":1}',
  });
  expect(h.state()).toMatchObject({
    phase: "thinking",
    busy: true,
    steps: 1,
  });
  h.step().delta("I will ");
  h.step().delta("add");
  expect(h.of("assistant")).toMatchObject([
    { text: "I will add", streaming: true },
  ]);
  const first = uses("I will add one.", ["add_card", { kind: "script" }]);
  await h.step().reply(first);
  // The reply's text counts, not the pieces.
  expect(h.of("assistant")).toMatchObject([
    { text: "I will add one.", streaming: false },
  ]);
  expect(h.ran).toEqual(first.calls);
  expect(h.of("action")).toMatchObject([
    { tool: "add_card", label: "did add_card", state: "done", cards: ["k1"] },
  ]);
  expect(h.steps).toHaveLength(2);
  expect(h.step().input.observation).toBe('{"look":2}');
  expect(roles(h.step().input.turns)).toBe("user assistant tool");
  expect(h.step().input.turns[1]).toEqual({
    role: "assistant",
    blocks: first.blocks,
  });
  expect(results(h.step().input.turns)).toEqual([
    { id: first.calls[0].id, content: '{"ok":true,"n":1}' },
  ]);
  await h.step().reply(says("Done."));
  expect(h.state()).toMatchObject({ phase: "ready", busy: false, steps: 2 });
  expect(h.phases).toEqual(["thinking", "acting", "thinking", "ready"]);
  expect(h.items().map((i) => i.kind)).toEqual([
    "user",
    "assistant",
    "action",
    "assistant",
  ]);
  expect(h.problems).toEqual([]);
  expect(changes).toBeGreaterThan(4);
  off();
});

test("tools run one after another, with their pictures, refusals and errors", async () => {
  const waits: ReturnType<typeof deferred<AssistOutcome>>[] = [];
  const h = harness({
    run: () => {
      const d = deferred<AssistOutcome>();
      waits.push(d);
      return d.promise;
    },
  });
  await h.send("look and press");
  await h
    .step()
    .reply(uses("", ["look_at_image"], ["press"], ["connect"], ["arrange"]));
  expect(h.ran).toHaveLength(1);
  expect(h.of("action")).toMatchObject([
    { state: "running", label: "assistSession.tool.look_at_image" },
  ]);
  expect(h.state().phase).toBe("acting");
  waits[0].resolve({ ok: true, content: "seen", label: "a", image: "as1" });
  await settle();
  expect(h.ran).toHaveLength(2);
  waits[1].resolve({ ok: false, content: "refused", label: "", refused: true });
  await settle();
  waits[2].resolve({ ok: false, content: "no such card", label: "c" });
  await settle();
  waits[3].reject(new Error("broke"));
  await settle();
  expect(h.of("action").map((a) => a.state)).toEqual([
    "done",
    "refused",
    "failed",
    "failed",
  ]);
  // An outcome without words keeps the tool's own name.
  expect(h.of("action")[1].label).toBe("assistSession.tool.press");
  const sent = results(h.step().input.turns);
  expect(sent.map((r) => r.content)).toEqual([
    "seen",
    "refused",
    "no such card",
    '{"ok":false,"error":"broke"}',
  ]);
  expect(sent[0].image).toBe("as1");
  expect(sent[1]).not.toHaveProperty("image");
  expect(h.problems).toEqual([]);
});

test("a result longer than the limit is cut", async () => {
  const h = harness({
    run: async () => ({ ok: true, content: "x".repeat(9000), label: "" }),
  });
  await h.send("go");
  await h.step().reply(uses("", ["arrange"]));
  expect([...results(h.step().input.turns)[0].content]).toHaveLength(8000);
  expect(h.problems).toEqual([]);
});

test("an empty end after tool results finishes the turn quietly", async () => {
  const h = harness();
  await h.send("tidy");
  await h.step().reply(uses("", ["arrange"]));
  h.step().delta("");
  await h.step().reply(silentEnd);
  expect(h.state()).toMatchObject({ phase: "ready", busy: false });
  expect(h.items().map((i) => i.kind)).toEqual(["user", "action"]);
  await h.send("again");
  expect(roles(h.step().input.turns)).toBe("user assistant tool user");
  expect(h.problems).toEqual([]);
});

test("a reply cut at max_tokens without a call ends with a note", async () => {
  const h = harness();
  await h.send("write a lot");
  await h.step().reply({ ...says("Once upon", "max_tokens") });
  expect(h.notes()).toEqual(["assistSession.note.maxTokens"]);
  expect(h.state().phase).toBe("ready");
  // With a call it goes on.
  await h.send("go on writing");
  await h.step().reply({ ...uses("", ["arrange"]), stopReason: "max_tokens" });
  expect(h.steps).toHaveLength(3);
});

test("a failed step is not tried again; the next message goes on", async () => {
  const h = harness();
  await h.send("hello");
  h.step().delta("Half");
  await h.step().fail("no connection");
  await settle();
  expect(h.steps).toHaveLength(1);
  expect(h.of("note")).toMatchObject([
    { text: "no connection", tone: "error" },
  ]);
  expect(h.of("assistant")).toMatchObject([{ text: "Half", streaming: false }]);
  // The turn is paused, straight from thinking: never "ready" on the way.
  expect(h.state()).toMatchObject({ phase: "paused", busy: false });
  expect(h.phases).toEqual(["thinking", "paused"]);
  // 继续 sends the same history once more.
  h.session.resume();
  await settle();
  expect(h.steps).toHaveLength(2);
  expect(h.step().input.turns).toEqual(h.steps[0].input.turns);
  await h.step().fail("still none");
  expect(h.state()).toMatchObject({ phase: "paused", busy: false });
  expect(h.steps).toHaveLength(2);
  // A new message goes on as after any pause.
  await h.send("again");
  expect(roles(h.step().input.turns)).toBe("user user");
  expect(h.problems).toEqual([]);
});

test("a step that fails after a tool result: 继续 sends the history with that result", async () => {
  const h = harness();
  await h.send("tidy");
  await h.step().reply(uses("", ["arrange"]));
  await h.step().fail("no connection");
  expect(h.state()).toMatchObject({ phase: "paused", busy: false });
  h.session.resume();
  await settle();
  expect(h.steps).toHaveLength(3);
  expect(roles(h.step().input.turns)).toBe("user assistant tool");
  expect(h.step().input.turns).toEqual(h.steps[1].input.turns);
  // The tool is not run again.
  expect(h.ran).toHaveLength(1);
  expect(h.problems).toEqual([]);
});

test("after a failure 继续 typed or spoken does the same, the voice chat still on", async () => {
  const h = harness();
  await h.session.setMic(true);
  await h.send("do it");
  await h.step().fail("no connection");
  expect(h.state()).toMatchObject({ phase: "paused", mic: true });
  expect(h.voice.listening).toBe(true);
  await h.send("继续");
  expect(h.steps).toHaveLength(2);
  await h.step().fail("no connection");
  h.heard().onStart();
  h.heard().onUtterance("w");
  h.transcripts[0].resolve("继续");
  await settle();
  expect(h.steps).toHaveLength(3);
  expect(h.step().input.turns).toEqual([{ role: "user", text: "do it" }]);
  expect(h.state()).toMatchObject({ phase: "thinking", mic: true });
  expect(h.problems).toEqual([]);
});

test("at most 16 steps a message; 继续 takes another 16", async () => {
  const h = harness();
  await h.send("keep going");
  for (let i = 0; i < ASSIST_LIMITS.steps; i++)
    await h.step().reply(uses("", ["press", { control: `c${i}` }]));
  expect(h.steps).toHaveLength(16);
  expect(h.ran).toHaveLength(16);
  expect(h.state()).toMatchObject({ phase: "paused", busy: false });
  expect(h.notes()).toEqual(["assistSession.note.maxSteps"]);
  h.session.resume();
  await settle();
  expect(h.steps).toHaveLength(17);
  expect(h.state().steps).toBe(1);
  expect(h.problems).toEqual([]);
});

test("a long task is trimmed to 40 turns and stays well formed", async () => {
  const h = harness();
  for (let task = 0; task < 2; task++) {
    await h.send(`task ${task}`);
    for (let i = 0; i < 14; i++)
      await h.step().reply(uses("", ["press", { control: `c${i}` }]));
    await h.step().reply(says("ok"));
  }
  expect(Math.max(...h.steps.map((s) => s.input.turns.length))).toBeLessThan(
    41,
  );
  expect(h.step().input.turns[0]).toEqual({ role: "user", text: "task 1" });
  expect(h.problems).toEqual([]);
});

test("the same call with the same outcome three times ends the turn", async () => {
  const h = harness({
    run: async () => ({ ok: false, content: "switched off", label: "x" }),
  });
  await h.send("press it");
  const again = () => h.step().reply(uses("", ["press", { control: "c1" }]));
  await again();
  await again();
  await again();
  expect(h.ran).toHaveLength(3);
  expect(h.steps).toHaveLength(3);
  expect(h.notes()).toEqual(["assistSession.note.repeat"]);
  expect(h.state()).toMatchObject({ phase: "ready", busy: false });
  await h.send("why?");
  expect(results(h.step().input.turns)).toHaveLength(3);
  expect(h.problems).toEqual([]);
});

test("a canvas that changes is not a repetition", async () => {
  const h = harness({
    run: async () => ({ ok: true, content: "ok", label: "x" }),
  });
  await h.send("press it");
  for (let i = 0; i < 4; i++) {
    h.setSignature(`s${i}`);
    await h.step().reply(uses("", ["press", { control: "c1" }]));
  }
  expect(h.steps).toHaveLength(5);
  expect(h.notes()).toEqual([]);
});

test("calls after the repeated one in the same reply are not run", async () => {
  const h = harness({
    run: async () => ({ ok: false, content: "no", label: "x" }),
  });
  await h.send("go");
  await h.step().reply(uses("", ["press"], ["press"], ["press"], ["arrange"]));
  expect(h.ran).toHaveLength(3);
  await h.send("next");
  expect(results(h.step().input.turns)[3].content).toContain("not run");
  expect(h.problems).toEqual([]);
});

test("a new message while the model thinks cancels the step", async () => {
  const h = harness();
  await h.send("make a video");
  const first = h.step();
  first.delta("Sure");
  await h.send("no, a picture");
  expect(h.cancelled).toEqual(["id1"]);
  expect(h.steps).toHaveLength(2);
  expect(h.step().input.turns).toEqual([
    { role: "user", text: "make a video" },
    { role: "user", text: "no, a picture" },
  ]);
  // What still comes from the old step is dropped.
  first.delta(" thing");
  await first.reply(uses("late", ["arrange"]));
  expect(h.ran).toEqual([]);
  expect(h.of("assistant")).toMatchObject([{ text: "Sure", streaming: false }]);
  expect(h.phases).not.toContain("ready");
  expect(h.state().busy).toBe(true);
  expect(h.problems).toEqual([]);
});

test("a new message while a tool runs: its result is kept, the rest is not run", async () => {
  const running = deferred<AssistOutcome>();
  let aborted = false;
  const h = harness({
    run: (_, context) => {
      context.signal.addEventListener("abort", () => (aborted = true));
      return running.promise;
    },
  });
  await h.send("build it");
  await h.step().reply(uses("", ["add_card"], ["connect"]));
  await h.send("stop that, do this");
  expect(aborted).toBe(true);
  // The next step waits for the running tool to say how it went.
  expect(h.steps).toHaveLength(1);
  running.resolve({ ok: true, content: '{"card":"g1"}', label: "added" });
  await settle();
  expect(h.steps).toHaveLength(2);
  expect(roles(h.step().input.turns)).toBe("user assistant tool user");
  expect(results(h.step().input.turns).map((r) => r.content)).toEqual([
    '{"card":"g1"}',
    "not run: the person sent a new message",
  ]);
  expect(h.ran).toHaveLength(1);
  expect(h.of("action")).toMatchObject([{ state: "done", label: "added" }]);
  expect(h.problems).toEqual([]);
});

test("a tool that does not answer when interrupted is given up on", async () => {
  const running = deferred<AssistOutcome>();
  const h = harness({ run: () => running.promise, graceMs: 150 });
  await h.send("generate");
  await h.step().reply(uses("", ["request_generation"]));
  await h.send("wait");
  h.session.send("never mind");
  await new Promise((r) => setTimeout(r, 400));
  await settle();
  expect(h.step().input.turns.at(-1)).toEqual({
    role: "user",
    text: "never mind",
  });
  expect(results(h.step().input.turns)[0].content).toContain("interrupted");
  expect(h.of("action")[0].state).toBe("stopped");
  running.resolve({ ok: true, content: "confirmed", label: "asked" });
  await settle();
  // The row still learns how it ended.
  expect(h.of("action")[0]).toMatchObject({ state: "done", label: "asked" });
  expect(h.problems).toEqual([]);
});

test("what did not work because the person paused is stopped, not failed", async () => {
  for (const paused of [true, false]) {
    const running = deferred<AssistOutcome>();
    const h = harness({ run: () => running.promise });
    await h.send("do it");
    await h.step().reply(uses("", ["arrange"]));
    if (paused) h.session.pause();
    running.resolve({ ok: false, content: "not done", label: "tidy" });
    await settle();
    expect(h.of("action")[0]).toMatchObject({
      state: paused ? "stopped" : "failed",
      label: "tidy",
    });
    // What the model is told is what the tool said, either way.
    if (paused) {
      h.session.resume();
      await settle();
    }
    expect(results(h.step().input.turns)[0].content).toBe("not done");
    expect(h.problems).toEqual([]);
  }
});

test("stop ends the turn and leaves a history the next message can use", async () => {
  const running = deferred<AssistOutcome>();
  const h = harness({ run: () => running.promise });
  await h.send("do two things");
  await h.step().reply(uses("", ["arrange"], ["arrange"]));
  h.session.stop();
  expect(h.state()).toMatchObject({ phase: "ready", busy: false });
  running.resolve({ ok: true, content: "tidied", label: "tidied" });
  await settle();
  expect(h.steps).toHaveLength(1);
  expect(h.notes()).toEqual(["assistSession.note.stopped"]);
  await h.send("and now?");
  expect(results(h.step().input.turns).map((r) => r.content)).toEqual([
    "tidied",
    "not run: the person pressed stop",
  ]);
  expect(h.problems).toEqual([]);
});

test("pause and resume look at the canvas again and replay nothing", async () => {
  const running = deferred<AssistOutcome>();
  const h = harness({ run: () => running.promise });
  await h.send("do two things");
  await h.step().reply(uses("", ["arrange"], ["add_card"]));
  h.session.pause();
  expect(h.state()).toMatchObject({ phase: "paused", busy: false });
  expect(h.phases.at(-1)).toBe("paused");
  running.resolve({ ok: true, content: "tidied", label: "tidied" });
  await settle();
  expect(h.steps).toHaveLength(1);
  h.session.resume();
  await settle();
  expect(h.ran).toHaveLength(1);
  expect(h.steps).toHaveLength(2);
  expect(h.step().input.observation).toBe('{"look":2}');
  expect(roles(h.step().input.turns)).toBe("user assistant tool");
  expect(results(h.step().input.turns)[1].content).toBe(
    "not run: the person paused",
  );
  expect(h.problems).toEqual([]);
});

test("paused before the reply: resume asks again; resume is nothing otherwise", async () => {
  const h = harness();
  h.session.resume();
  h.session.pause();
  expect(h.steps).toHaveLength(0);
  expect(h.state().phase).toBe("ready");
  // Paused before the message even reached the history.
  h.session.send("hello");
  h.session.pause();
  await settle();
  expect(h.steps).toHaveLength(0);
  h.session.resume();
  await settle();
  expect(h.step().input.turns).toEqual([{ role: "user", text: "hello" }]);
  expect(h.problems).toEqual([]);
});

test("taking over pauses a running turn and nothing else", async () => {
  const h = harness();
  h.takeover();
  expect(h.items()).toEqual([]);
  await h.send("go");
  h.takeover();
  expect(h.state().phase).toBe("paused");
  expect(h.notes()).toEqual(["assistSession.note.takeover"]);
  expect(h.cancelled).toEqual(["id1"]);
  h.takeover();
  expect(h.notes()).toHaveLength(1);
});

test("ask_user waits, and a typed message answers it", async () => {
  const h = harness();
  await h.send("make pictures");
  const reply = uses("One question.", [
    "ask_user",
    { question: "Which ratio?", options: ["9:16", "16:9", 7] },
  ]);
  await h.step().reply(reply);
  expect(h.state()).toMatchObject({ phase: "asking", busy: true });
  expect(h.of("question")).toMatchObject([
    {
      question: "Which ratio?",
      options: ["9:16", "16:9"],
      purpose: "ask",
      state: "open",
    },
  ]);
  expect(h.of("action")).toEqual([]);
  await h.send("the tall one");
  expect(h.of("question")).toMatchObject([
    { state: "answered", answer: "the tall one" },
  ]);
  expect(h.of("user").map((u) => u.text)).toEqual([
    "make pictures",
    "the tall one",
  ]);
  expect(roles(h.step().input.turns)).toBe("user assistant tool");
  expect(results(h.step().input.turns)[0].content).toBe(
    '{"answer":"the tall one"}',
  );
  expect(h.cancelled).toEqual([]);
  expect(h.problems).toEqual([]);
});

test("an option answers a question, an empty answer skips it", async () => {
  const h = harness();
  await h.send("go");
  await h
    .step()
    .reply(
      uses(
        "",
        ["ask_user", { question: "a?" }],
        ["ask_user", { question: "b?" }],
      ),
    );
  h.session.answer("nonsense", "x");
  h.session.answer(h.of("question")[0].id, "yes please");
  await settle();
  h.session.answer(h.of("question")[1].id, "");
  await settle();
  expect(h.of("question").map((q) => q.state)).toEqual(["answered", "dropped"]);
  expect(results(h.step().input.turns).map((r) => r.content)).toEqual([
    '{"answer":"yes please"}',
    "skipped",
  ]);
  // A question without words is the model's mistake.
  await h.step().reply(uses("", ["ask_user", {}]));
  expect(results(h.step().input.turns).at(-1)!.content).toContain('"ok":false');
  expect(h.problems).toEqual([]);
});

test("an approval: yes, no, the word typed, and a message that is neither", async () => {
  const answers: boolean[] = [];
  const h = harness({
    run: async (_, context) => {
      const yes = await context.approve("Delete 2 cards?");
      answers.push(yes);
      return { ok: yes, content: yes ? "ok" : "declined", label: "x" };
    },
  });
  await h.send("delete them");
  const open = () => h.of("question").at(-1)!;
  const ask = () => h.step().reply(uses("", ["delete_cards", { n: ++asked }]));
  let asked = 0;
  await ask();
  expect(open()).toMatchObject({
    purpose: "approve",
    options: ["assistSession.allow", "assistSession.deny"],
  });
  expect(h.state().phase).toBe("asking");
  h.session.answer(open().id, "assistSession.allow");
  await settle();
  await ask();
  h.session.answer(open().id, "assistSession.deny");
  await settle();
  await ask();
  h.session.answer(open().id, "yes");
  await settle();
  await ask();
  await h.send("assistSession.allow");
  await ask();
  // Anything else is a new message: the answer is no.
  await h.send("delete only one");
  expect(answers).toEqual([true, false, true, true, false]);
  expect(open().state).toBe("dropped");
  expect(h.step().input.turns.at(-1)).toEqual({
    role: "user",
    text: "delete only one",
  });
  expect(h.problems).toEqual([]);
});

test("wait waits for the seconds asked and can be cut short", async () => {
  const h = harness();
  await h.send("generate and watch");
  await h.step().reply(uses("", ["wait", { seconds: 7, reason: "pictures" }]));
  expect(h.state().phase).toBe("waiting");
  expect(h.sleeps.map((s) => s.ms)).toEqual([7000]);
  expect(h.of("action")).toMatchObject([
    {
      tool: "wait",
      state: "running",
      label: 'assistSession.tool.wait {"reason":"pictures"}',
    },
  ]);
  h.sleeps[0].done();
  await settle();
  expect(results(h.step().input.turns)[0].content).toBe('{"waited":7}');
  await h.step().reply(uses("", ["wait", { seconds: 21 }]));
  expect(h.sleeps).toHaveLength(1);
  expect(results(h.step().input.turns)[1].content).toContain('"ok":false');
  await h.step().reply(uses("", ["wait", { seconds: 2 }]));
  await h.send("enough");
  expect(results(h.step().input.turns)[2].content).toBe(
    "interrupted: the person sent a new message",
  );
  expect(h.ran).toEqual([]);
  expect(h.problems).toEqual([]);
});

test("a wait the person cuts short reads stopped, not done", async () => {
  for (const cut of ["pause", "stop"] as const) {
    const h = harness();
    await h.send("generate and watch");
    await h.step().reply(uses("", ["wait", { seconds: 7, reason: "video" }]));
    expect(h.of("action")).toMatchObject([{ state: "running" }]);
    h.session[cut]();
    await settle();
    expect(h.of("action"), cut).toMatchObject([
      { tool: "wait", state: "stopped" },
    ]);
    expect(h.problems).toEqual([]);
  }
});

const NOT_WAITED =
  "not waited: nothing on the canvas is being made, and wait is only for that. If the next step is the person's, say which one and end your turn.";

test("wait waits only while something is being made", async () => {
  let working = false;
  const h = harness({ working: () => working });
  await h.send("watch");
  await h.step().reply(uses("", ["wait", { seconds: 7, reason: "ratio" }]));
  expect(results(h.step().input.turns)[0].content).toBe(NOT_WAITED);
  expect(h.sleeps).toEqual([]);
  expect(h.of("action")).toEqual([]);
  expect(h.phases).not.toContain("waiting");
  // The seconds are checked first.
  await h.step().reply(uses("", ["wait", { seconds: 21 }]));
  expect(results(h.step().input.turns)[1].content).toContain(
    "seconds must be a number from 1 to 20",
  );
  working = true;
  await h.step().reply(uses("", ["wait", { seconds: 7, reason: "video" }]));
  expect(h.state().phase).toBe("waiting");
  h.sleeps[0].done();
  await settle();
  expect(results(h.step().input.turns)[2].content).toBe('{"waited":7}');
  expect(h.problems).toEqual([]);
});

test("a wait that was refused three times ends the turn", async () => {
  const h = harness({ working: () => false });
  await h.send("watch");
  for (let i = 0; i < 3; i++)
    await h.step().reply(uses("", ["wait", { seconds: 20, reason: "video" }]));
  expect(h.steps).toHaveLength(3);
  expect(h.notes()).toEqual(["assistSession.note.repeat"]);
  expect(h.state().busy).toBe(false);
});

test("a call is told whether its reply has words for the person", async () => {
  const said: (boolean | undefined)[] = [];
  const h = harness({
    run: async (call, context) => {
      said.push(context.said);
      return { ok: true, content: `${call.name} ${said.length}`, label: "x" };
    },
  });
  await h.send("go");
  await h.step().reply(uses("", ["request_generation"]));
  await h.step().reply(uses("  \n", ["request_generation"]));
  await h
    .step()
    .reply(uses("The clip is ten seconds.", ["arrange"], ["arrange"]));
  expect(said).toEqual([false, false, true, true]);
});

test("stop, pause and resume words in five languages ask the model nothing", async () => {
  for (const [pause, resume, stop] of [
    ["暂停。", "继续！", "停止"],
    ["Pause.", " continue ", "Stop!"],
    ["Tạm dừng", "Tiếp tục.", "Dừng lại"],
    ["ちょっと待って", "続けて。", "ストップ！"],
    ["잠깐", "계속해", "멈춰."],
  ]) {
    const h = harness();
    await h.send("do something");
    await h.send(pause);
    expect(h.state().phase, pause).toBe("paused");
    expect(h.steps, pause).toHaveLength(1);
    await h.send(resume);
    expect(h.state().phase, resume).toBe("thinking");
    expect(h.steps, resume).toHaveLength(2);
    expect(h.step().input.turns, resume).toHaveLength(1);
    await h.send(stop);
    expect(h.state().phase, stop).toBe("ready");
    expect(h.steps, stop).toHaveLength(2);
    expect(h.of("user")).toHaveLength(4);
    // With nothing under way they ask nothing either, except 继续.
    await h.send(stop);
    await h.send(pause);
    expect(h.steps).toHaveLength(2);
    await h.send(resume);
    expect(h.steps).toHaveLength(3);
  }
});

test("a suggestion is never a command, and too long a message is refused", async () => {
  const h = harness();
  await h.send("a");
  h.session.send("stop", "suggestion");
  await settle();
  expect(h.steps).toHaveLength(2);
  h.session.send("x".repeat(2001));
  expect(h.of("note")).toMatchObject([
    { text: 'assistSession.note.tooLong {"max":2000}', tone: "error" },
  ]);
  expect(h.steps).toHaveLength(2);
  expect(h.cancelled).toHaveLength(1);
});

test("reset forgets everything, also what a running turn would still write", async () => {
  const running = deferred<AssistOutcome>();
  const h = harness({ run: () => running.promise });
  await h.send("go");
  await h.step().reply(uses("Going.", ["arrange"]));
  h.session.reset();
  expect(h.state()).toMatchObject({
    phase: "ready",
    busy: false,
    items: [],
    steps: 0,
  });
  running.resolve({ ok: true, content: "late", label: "late" });
  await settle();
  expect(h.items()).toEqual([]);
  expect(h.steps).toHaveLength(1);
  await h.send("new talk");
  expect(h.step().input.turns).toEqual([{ role: "user", text: "new talk" }]);
});

test("dispose ends everything and releases the voice", async () => {
  const h = harness();
  await h.session.setMic(true);
  await h.send("go");
  h.session.dispose();
  expect(h.cancelled).toEqual(["id1"]);
  expect(h.voice.disposed).toBe(true);
  expect(h.state()).toMatchObject({ phase: "ready", busy: false, mic: false });
  h.takeover();
  await h.send("more");
  expect(h.steps).toHaveLength(1);
});

// ---- speech -----------------------------------------------------------------------

/** A loudspeaker whose sounds play until they are stopped or ended. */
function holding(h: ReturnType<typeof harness>) {
  const stopped: string[] = [];
  let finish: (() => void) | undefined;
  h.voice.play = (sound?: AssistSound, signal?: AbortSignal) => {
    h.played.push(sound!.wav);
    return new Promise<void>((done) => {
      finish = done;
      signal!.addEventListener("abort", () => {
        stopped.push(sound!.wav);
        done();
      });
    });
  };
  return {
    stopped,
    async end() {
      finish!();
      await settle();
    },
  };
}

/** A session that reads aloud. */
function reading(over: Parameters<typeof harness>[0] = {}) {
  const h = harness(over);
  h.settings.speak = true;
  return h;
}

test("of a turn of four steps only the start and the result are read", async () => {
  const h = reading();
  expect(h.state().speak).toBe(true);
  await h.send("make it");
  // The same turn read 7 sentences up to 0.9.21: every one of them.
  await h.step().reply(uses("好的，我先看看。然后动手。", ["arrange"]));
  await h.step().reply(uses("第二步。", ["press", { control: "a" }]));
  await h.step().reply(uses("第三步。", ["press", { control: "b" }]));
  await h.step().reply(says("都排好了。可以开始了。其余不读。"));
  expect(h.said()).toEqual(["好的，我先看看。", "都排好了。", "可以开始了。"]);
  expect(h.played).toEqual(h.said());
  // All of it is shown.
  expect(h.of("assistant").map((i) => i.text)).toEqual([
    "好的，我先看看。然后动手。",
    "第二步。",
    "第三步。",
    "都排好了。可以开始了。其余不读。",
  ]);
  expect(h.state().speechError).toBe("");
});

test("the opening is read from the stream before the step has answered", async () => {
  const h = reading();
  await h.send("hi");
  h.step().delta("Hello there");
  h.step().delta(". I will");
  await settle();
  expect(h.said()).toEqual(["Hello there."]);
  expect(h.played).toEqual(["Hello there."]);
  h.step().delta(" look. ");
  await settle();
  expect(h.said()).toEqual(["Hello there."]);
  await h.step().reply(uses("Hello there. I will look.", ["arrange"]));
  // A later reply of the turn is not read while it arrives either.
  h.step().delta("Looking at it. ");
  await settle();
  expect(h.said()).toEqual(["Hello there."]);
});

test("a reply of tool calls only leaves the opening to the next reply with words", async () => {
  const h = reading();
  await h.send("tidy up");
  await h.step().reply(uses("", ["arrange"]));
  h.step().delta("我来整理一下画布。");
  await settle();
  expect(h.said()).toEqual(["我来整理一下画布。"]);
  await h.step().reply(uses("我来整理一下画布。", ["arrange"]));
  // And the one after it is in the middle of the turn.
  await h.step().reply(uses("再排一次。", ["arrange"]));
  expect(h.said()).toEqual(["我来整理一下画布。"]);
});

test("a question follows the sentence that leads to it, and what she says to the answer opens again", async () => {
  const h = reading();
  const sound = holding(h);
  await h.send("做一个视频");
  h.step().delta("我先问一下你的想法。");
  await settle();
  await h.step().reply(
    uses("我先问一下你的想法。", [
      "ask_user",
      {
        question: "要一个单镜头，还是带旁白的成片？",
        options: ["单镜头", "成片"],
      },
    ]),
  );
  // The question waits behind its lead; nothing is cut.
  expect(h.said()).toEqual([
    "我先问一下你的想法。",
    "要一个单镜头，还是带旁白的成片？",
  ]);
  expect(h.played).toEqual(["我先问一下你的想法。"]);
  await sound.end();
  expect(h.played).toEqual([
    "我先问一下你的想法。",
    "要一个单镜头，还是带旁白的成片？",
  ]);
  expect(sound.stopped).toEqual([]);
  h.session.answer(h.of("question")[0].id, "单镜头");
  await settle();
  expect(sound.stopped).toEqual(["要一个单镜头，还是带旁白的成片？"]);
  // Her first words after the answer are read, the step after that is not.
  await h.step().reply(uses("好，那就做一个镜头。", ["add_card"]));
  await h.step().reply(uses("再设置一下时长。", ["set_options"]));
  expect(h.said().slice(2)).toEqual(["好，那就做一个镜头。"]);
});

test("继续 and going on after a noise open a turn anew", async () => {
  const h = reading();
  await h.session.setMic(true);
  await h.send("do it");
  await h.step().reply(uses("First.", ["arrange"]));
  h.session.pause();
  h.session.resume();
  await settle();
  h.step().delta("Here again. ");
  await settle();
  expect(h.said()).toEqual(["First.", "Here again."]);
  h.heard().onStart();
  h.heard().onUtterance("noise");
  h.transcripts[0].resolve("");
  await settle();
  h.step().delta("Once more. ");
  await settle();
  expect(h.said()).toEqual(["First.", "Here again.", "Once more."]);
});

test("a turn whose first reply is its last: the second sentence is added when short", async () => {
  const h = reading();
  const turn = async (text: string, streams = true) => {
    const before = h.spoken.length;
    await h.send("hi");
    if (streams) h.step().delta(text);
    await h.step().reply(says(text));
    return h.said().slice(before);
  };
  expect(await turn("One thing. Two things. Three things.")).toEqual([
    "One thing.",
    "Two things.",
  ]);
  const long = "And then " + "a good deal more, ".repeat(6).trim() + ".";
  expect(await turn(`One thing. ${long}`)).toEqual(["One thing."]);
  // From a service that does not stream.
  expect(await turn("Four things. Five things.", false)).toEqual([
    "Four things.",
    "Five things.",
  ]);
  expect(await turn("Six", false)).toEqual(["Six"]);
  // A start that says nothing by itself is read with what follows it.
  expect(await turn("OK. I added two cards. Have a look.")).toEqual([
    "OK. I added two cards.",
    "Have a look.",
  ]);
});

test("the second sentence follows an opening that is still being read", async () => {
  const h = reading();
  const sound = holding(h);
  await h.send("hi");
  h.step().delta("One thing. ");
  await settle();
  await h.step().reply(says("One thing. Two things."));
  expect(h.said()).toEqual(["One thing.", "Two things."]);
  expect(h.played).toEqual(["One thing."]);
  expect(h.state().reading).toBe(true);
  await sound.end();
  expect(h.played).toEqual(["One thing.", "Two things."]);
  await sound.end();
  expect(sound.stopped).toEqual([]);
  expect(h.state().reading).toBe(false);
});

/** A canvas whose request_generation opens a confirmation and waits for it,
 * or, with `opens` false, is refused before any window. */
function confirming(opens: () => boolean = () => true) {
  const windows: { click(): void }[] = [];
  const h = reading({
    run: (call, context) => {
      // (A deletion asks on a card in the panel, not in a window.)
      if (call.name === "delete_cards")
        return context.approve("删除这两张卡片？").then((yes) => ({
          ok: yes,
          content: yes ? "ok" : "declined",
          label: "x",
        }));
      if (call.name !== "request_generation" && call.name !== "press")
        return Promise.resolve({ ok: true, content: "ok", label: "x" });
      if (!opens())
        return Promise.resolve({
          ok: false,
          content: "blocked: the prompt has the wrong form",
          label: "x",
        });
      const d = deferred<AssistOutcome>();
      context.waiting!(true);
      windows.push({
        click() {
          context.waiting!(false);
          d.resolve({ ok: true, content: "confirmed", label: "x" });
        },
      });
      return d.promise;
    },
  });
  const sound = holding(h);
  return {
    h,
    sound,
    windows,
    /** The person clicks in the window that is open. */
    async click() {
      windows.at(-1)!.click();
      await settle();
    },
  };
}

test("the request to confirm is said when the window is there: the reply's sentence, or the fixed line", async () => {
  const { h, sound, click } = confirming();
  await h.send("make a picture");
  await h.step().reply(uses("好的。", ["add_card"]));
  await h
    .step()
    .reply(uses("现在请你确认一下。还有一句。", ["request_generation"]));
  // Its first sentence. The opening is nearly at its end (the sounds here
  // last a second), so it ends and the sentence follows it.
  expect(h.said()).toEqual(["好的。", "现在请你确认一下。"]);
  expect(sound.stopped).toEqual([]);
  expect(h.played).toEqual(["好的。"]);
  await sound.end();
  expect(h.played).toEqual(["好的。", "现在请你确认一下。"]);
  expect(h.state().reading).toBe(true);
  await click();
  // What asked for the click is not read on after it.
  expect(sound.stopped).toEqual(["现在请你确认一下。"]);
  expect(h.state().reading).toBe(false);
  // With no words of its own: the line that says what is waited for.
  await h.step().reply(uses("", ["request_generation"]));
  expect(h.said().at(-1)).toBe("assistSession.say.confirm");
  expect(h.state().reading).toBe(true);
  await click();
  expect(sound.stopped.at(-1)).toBe("assistSession.say.confirm");
  await h.step().reply(says("好了。"));
  expect(h.said()).toEqual([
    "好的。",
    "现在请你确认一下。",
    "assistSession.say.confirm",
    "好了。",
  ]);
});

test("a request_generation that opens no window says nothing and cuts nothing", async () => {
  const { h, sound } = confirming(() => false);
  await h.send("make a video");
  h.step().delta("我先写提示词。");
  await settle();
  await h.step().reply(uses("我先写提示词。", ["add_card"]));
  await h
    .step()
    .reply(uses("现在请你确认一下。", ["request_generation", { card: "g1" }]));
  expect(h.said()).toEqual(["我先写提示词。"]);
  expect(sound.stopped).toEqual([]);
  expect(h.state().reading).toBe(true);
  // Without words it is silent too.
  await h.step().reply(uses("", ["request_generation", { card: "g2" }]));
  expect(h.said()).toEqual(["我先写提示词。"]);
  expect(sound.stopped).toEqual([]);
});

test("two windows of one reply are each asked for", async () => {
  const { h, click } = confirming();
  await h.send("make two");
  await h.step().reply(uses("", ["add_card"]));
  await h
    .step()
    .reply(
      uses(
        "请确认第一张。",
        ["request_generation", { card: "g1" }],
        ["request_generation", { card: "g2" }],
      ),
    );
  expect(h.said()).toEqual(["请确认第一张。"]);
  await click();
  expect(h.said()).toEqual(["请确认第一张。", "assistSession.say.confirm"]);
  await click();
});

test("a window she opened by a press is announced, and the person's click stops it", async () => {
  const { h, sound, click } = confirming();
  await h.send("press it");
  await h.step().reply(uses("", ["arrange"]));
  await h.step().reply(uses("我点一下。", ["press", { control: "c1" }]));
  // The opening has been said: it is what announces the window.
  expect(h.said()).toEqual(["我点一下。"]);
  await click();
  await h.step().reply(uses("再点一下。", ["press", { control: "c2" }]));
  expect(h.said()).toEqual(["我点一下。", "assistSession.say.decide"]);
  expect(h.state().reading).toBe(true);
  await click();
  expect(sound.stopped.at(-1)).toBe("assistSession.say.decide");
  expect(h.state().reading).toBe(false);
});

test("a first reply that asks for a generation is read once", async () => {
  const { h, sound, click } = confirming();
  await h.send("generate");
  h.step().delta("Please confirm. ");
  await settle();
  // One that asks for the click is not read from the stream.
  expect(h.said()).toEqual([]);
  await h.step().reply(uses("Please confirm. ", ["request_generation"]));
  expect(h.said()).toEqual(["Please confirm."]);
  await click();
  expect(sound.stopped).toEqual(["Please confirm."]);
  await h.step().reply(says("Done."));
  // Without words, at the start of a turn as well.
  await h.send("again");
  await h.step().reply(uses("", ["request_generation"]));
  expect(h.said()).toEqual([
    "Please confirm.",
    "Done.",
    "assistSession.say.confirm",
  ]);
  await click();
  // From a service that does not stream the sentence waits for the window too.
  await h.step().reply(says("Done again."));
  await h.send("once more");
  await h.step().reply(uses("Confirm, please.", ["request_generation"]));
  expect(h.said().slice(-2)).toEqual(["Done again.", "Confirm, please."]);
});

test("at her window the click is asked for in so many words: after a sentence that does not, in place of a long one", async () => {
  // A short sentence about the card: it is read, and the request follows it.
  const short = confirming();
  await short.h.session.setMic(true);
  await short.h.send("make a video");
  await short.h.step().reply(uses("", ["add_card"]));
  await short.h
    .step()
    .reply(uses("卡片改好了，还是十秒。别的只显示。", ["request_generation"]));
  expect(short.h.said()).toEqual([
    "卡片改好了，还是十秒。",
    "assistSession.say.confirmToo",
  ]);
  expect(short.h.played).toEqual(["卡片改好了，还是十秒。"]);
  await short.sound.end();
  expect(short.h.played).toEqual([
    "卡片改好了，还是十秒。",
    "assistSession.say.confirmToo",
  ]);
  // After a noise only the request is said again.
  await speak(short.h, "嘶");
  expect(short.h.said().slice(2)).toEqual(["assistSession.say.confirmToo"]);
  await short.click();

  // A long sentence is not read there at all: the fixed line asks.
  const long = confirming();
  await long.h.send("make a video");
  await long.h.step().reply(uses("", ["add_card"]));
  await long.h
    .step()
    .reply(
      uses(`卡片改好了，画面里是${"很多很多".repeat(8)}的战舰。`, [
        "request_generation",
      ]),
    );
  expect(long.h.said()).toEqual(["assistSession.say.confirm"]);
  await long.click();

  // An opening that is being read and does not ask: the request follows it.
  const first = confirming();
  await first.h.send("again");
  first.h.step().delta("同一张卡片再来一次。");
  await settle();
  await first.h
    .step()
    .reply(uses("同一张卡片再来一次。", ["request_generation"]));
  expect(first.h.said()).toEqual([
    "同一张卡片再来一次。",
    "assistSession.say.confirmToo",
  ]);
  expect(first.h.played).toEqual(["同一张卡片再来一次。"]);
  expect(first.sound.stopped).toEqual([]);
  await first.sound.end();
  expect(first.h.played).toEqual([
    "同一张卡片再来一次。",
    "assistSession.say.confirmToo",
  ]);
  await first.click();

  // One that was read to its end before the window: the request by itself.
  const over = confirming();
  await over.h.send("again");
  over.h.step().delta("同一张卡片再来一次。");
  await settle();
  await over.sound.end();
  await over.h
    .step()
    .reply(uses("同一张卡片再来一次。", ["request_generation"]));
  expect(over.h.said()).toEqual([
    "同一张卡片再来一次。",
    "assistSession.say.confirmToo",
  ]);
  await over.click();
  for (const each of [short, long, first, over])
    expect(each.h.problems).toEqual([]);
});

test("asked again after a refusal, the window is announced by what the first asking said, not by the repair", async () => {
  let open = false;
  const { h, click } = confirming(() => open);
  const ask = (words: string, card = "v1") =>
    uses(words, ["request_generation", { card }]);
  await h.send("make a video");
  await h.step().reply(uses("", ["add_card"]));
  await h
    .step()
    .reply(ask("这段十秒的视频写好了，是一笔付费请求。画面只显示。"));
  // Refused: nobody is asked for a click.
  expect(h.said()).toEqual([]);
  await h.step().reply(ask("词表里的一个词撞上了，我去掉再试。"));
  expect(h.said()).toEqual([]);
  open = true;
  await h.step().reply(ask("这次把镜头那一句也改了。"));
  expect(h.said()).toEqual([
    "这段十秒的视频写好了，是一笔付费请求。",
    "assistSession.say.confirmToo",
  ]);
  await click();
  // The window was there: the next asking for this card is a new one, and
  // another card has its own.
  await h.step().reply(ask("另一张卡片也写好了。", "v2"));
  expect(h.said().slice(2)).toEqual([
    "另一张卡片也写好了。",
    "assistSession.say.confirmToo",
  ]);
  await click();
  await h.step().reply(ask("再来一次。"));
  expect(h.said().slice(4)).toEqual([
    "再来一次。",
    "assistSession.say.confirmToo",
  ]);
  await click();

  // A first asking without a word leaves nothing: the next one's words count.
  open = false;
  const quiet = confirming(() => open);
  await quiet.h.send("make a video");
  await quiet.h.step().reply(uses("", ["add_card"]));
  await quiet.h.step().reply(ask(""));
  open = true;
  await quiet.h.step().reply(ask("这段视频写好了。"));
  expect(quiet.h.said()).toEqual([
    "这段视频写好了。",
    "assistSession.say.confirmToo",
  ]);
  await quiet.click();
  expect(h.problems).toEqual([]);
  expect(quiet.h.problems).toEqual([]);
});

test("the confirmation is still asked for aloud when the sentence about it was cut", async () => {
  const { h, sound } = confirming();
  await h.send("generate");
  h.step().delta("Here is your picture. ");
  await settle();
  // They act while the sentence sounds, before the reply is whole.
  h.act();
  await h.step().reply(uses("Here is your picture. ", ["request_generation"]));
  expect(sound.stopped).toEqual(["Here is your picture."]);
  expect(h.played).toEqual([
    "Here is your picture.",
    "assistSession.say.confirm",
  ]);
  expect(h.state().reading).toBe(true);

  // A sentence that asks for the click waits for its window: what they do
  // before that is there takes nothing from it.
  const waits = confirming();
  await waits.h.send("generate");
  waits.h.step().delta("Please confirm. ");
  await settle();
  waits.h.act();
  expect(waits.h.played).toEqual([]);
  await waits.h.step().reply(uses("Please confirm. ", ["request_generation"]));
  expect(waits.h.played).toEqual(["Please confirm."]);
});

test("an opening that asks for the click is not read before there is a window", async () => {
  // Refused: there is no window, and nobody is told of one.
  const { h } = confirming(() => false);
  await h.send("make a video");
  h.step().delta("请在弹出的窗口里点确认。");
  await settle();
  await h
    .step()
    .reply(
      uses("请在弹出的窗口里点确认。", ["request_generation", { card: "v1" }]),
    );
  await h.step().reply(silentEnd);
  expect(h.said()).toEqual([]);

  // Before a question of hers it is read once the reply is whole.
  const asked = reading();
  await asked.send("make a video");
  asked.step().delta("请确认一下：横屏还是竖屏？");
  await settle();
  expect(asked.said()).toEqual([]);
  await asked
    .step()
    .reply(
      uses("请确认一下：横屏还是竖屏？", [
        "ask_user",
        { question: "横屏还是竖屏？" },
      ]),
    );
  expect(asked.said()).toEqual(["请确认一下：横屏还是竖屏？"]);

  // So it is when the reply is all there is.
  const result = reading();
  await result.send("how do I go on?");
  result.step().delta("点击卡片上的“生成”。");
  await settle();
  expect(result.said()).toEqual([]);
  await result.step().reply(says("点击卡片上的“生成”。"));
  expect(result.said()).toEqual(["点击卡片上的“生成”。"]);
});

test("the request to confirm is said even when her own sentence cannot be read", async () => {
  // A sentence that does not ask for the click, and one that does by itself.
  for (const words of ["这段视频写好了。", "写好了，请确认一下。"]) {
    const { h, sound, click } = confirming();
    h.voice.noSound = words;
    await h.send("make a video");
    await h.step().reply(uses("好的。", ["add_card"]));
    await sound.end();
    await h.step().reply(uses(words, ["request_generation", { card: "v1" }]));
    expect(h.said().slice(0, 2), words).toEqual(["好的。", words]);
    expect(h.played, words).toEqual(["好的。", "assistSession.say.confirmToo"]);
    expect(h.state().speechError, words).toBe("no sound");
    await click();
  }
});

test("two generations asked in one reply: neither has a repair read at its window, or the sentence twice", async () => {
  for (const [first, second, refused] of [
    [true, false, "g2"],
    [false, true, "g1"],
  ] as const) {
    const open = [first, second, true];
    const { h, click } = confirming(() => open.shift()!);
    await h.send("make two");
    await h.step().reply(uses("", ["add_card"]));
    await h
      .step()
      .reply(
        uses(
          "两段都写好了。",
          ["request_generation", { card: "g1" }],
          ["request_generation", { card: "g2" }],
        ),
      );
    await click();
    // The one that was refused is mended and asked for again.
    await h
      .step()
      .reply(
        uses("改了格式再请求。", ["request_generation", { card: refused }]),
      );
    expect(h.said(), refused).toEqual([
      "两段都写好了。",
      "assistSession.say.confirmToo",
      "assistSession.say.confirm",
    ]);
    await click();
    expect(h.problems).toEqual([]);
  }
});

test("both refused in one reply and mended one at a time: the sentence is read at one window only", async () => {
  const open = [false, false, true, true];
  const { h, click } = confirming(() => open.shift()!);
  await h.send("make two");
  await h.step().reply(uses("", ["add_card"]));
  await h
    .step()
    .reply(
      uses(
        "两段都写好了。",
        ["request_generation", { card: "g1" }],
        ["request_generation", { card: "g2" }],
      ),
    );
  for (const card of ["g1", "g2"]) {
    await h
      .step()
      .reply(uses("改了格式再请求。", ["request_generation", { card }]));
    await click();
  }
  expect(h.said()).toEqual([
    "两段都写好了。",
    "assistSession.say.confirmToo",
    "assistSession.say.confirm",
  ]);
  expect(h.problems).toEqual([]);
});

test("a window reads what was said of its own card, not of the reply's first one", async () => {
  // g1 was refused with its sentence; a later reply asks for both, and the
  // first of the two is refused.
  for (const [pair, heard] of [
    // g2 is new: its window reads what this reply says.
    [["g1", "g2"], "再加一段清晨的。"],
    // g2 is new and refused: g1's window reads g1's own first sentence.
    [["g2", "g1"], "港口夜景这段写好了。"],
  ] as const) {
    const open = [false, false, true];
    const { h, click } = confirming(() => open.shift()!);
    await h.send("make a video");
    await h.step().reply(uses("", ["add_card"]));
    await h
      .step()
      .reply(
        uses("港口夜景这段写好了。", ["request_generation", { card: "g1" }]),
      );
    await h
      .step()
      .reply(
        uses(
          "再加一段清晨的。",
          ["request_generation", { card: pair[0] }],
          ["request_generation", { card: pair[1] }],
        ),
      );
    expect(h.said(), pair[0]).toEqual([heard, "assistSession.say.confirmToo"]);
    await click();
    expect(h.problems).toEqual([]);
  }
});

test("what she said with the request is over when they answer a card of the same reply", async () => {
  for (const [words, tool, question, answer] of [
    [
      "请确认删除这两张旧卡片。",
      "delete_cards",
      "删除这两张卡片？",
      "assistSession.allow",
    ],
    ["请确认一下：横屏还是竖屏？", "ask_user", "横屏还是竖屏？", "横屏"],
  ] as const) {
    const { h, click } = confirming();
    await h.send("make a video");
    h.step().delta(words);
    await settle();
    await h
      .step()
      .reply(
        uses(
          words,
          [tool, { question }],
          ["request_generation", { card: "v1" }],
        ),
      );
    h.session.answer(h.of("question")[0].id, answer);
    await settle();
    // The window is asked for in so many words, not by what they have answered.
    expect(h.said(), tool).toEqual([question, "assistSession.say.confirm"]);
    await click();
    expect(h.problems).toEqual([]);
  }
});

test("after a yes to a deletion, the repair of a refused request is not read as its first words", async () => {
  // The deletion is asked in the reply that asks for the generation, or in a
  // later one: either way the window gets the plain request.
  for (const same of [true, false]) {
    const open = [false, true];
    const { h, click } = confirming(() => open.shift()!);
    await h.send("make a video");
    await h.step().reply(uses("", ["add_card"]));
    if (same)
      await h
        .step()
        .reply(
          uses(
            "旧卡片删掉，新的一段写好了。",
            ["delete_cards"],
            ["request_generation", { card: "v1" }],
          ),
        );
    else {
      await h
        .step()
        .reply(
          uses("港口夜景这段写好了。", ["request_generation", { card: "v1" }]),
        );
      await h.step().reply(uses("", ["delete_cards"]));
    }
    h.session.answer(h.of("question")[0].id, "assistSession.allow");
    await settle();
    await h
      .step()
      .reply(
        uses("词表里的一个词撞上了，我去掉再试。", [
          "request_generation",
          { card: "v1" },
        ]),
      );
    expect(h.said(), String(same)).toEqual([
      "删除这两张卡片？",
      "assistSession.say.confirm",
    ]);
    await click();
    expect(h.problems).toEqual([]);
  }
});

test("after a noise a sentence that cannot be read does not leave the window silent", async () => {
  const words = "写好了，请确认一下。";
  const request = "assistSession.say.confirmToo";
  // Her sentence asks for the click. Its sound fails from the start, or only
  // when it is asked for again; "early": the cough is there before the sound
  // of the request that stands for it.
  for (const [from, heard] of [
    ["start", [request, request]],
    ["repeat", [words, request]],
    ["early", [request]],
  ] as const) {
    const { h, click } = confirming();
    if (from !== "repeat") h.voice.noSound = words;
    h.voice.holdSpeech = from === "early";
    await h.session.setMic(true);
    await h.send("make a video");
    await h.step().reply(uses(words, ["request_generation", { card: "v1" }]));
    h.voice.noSound = words;
    await speak(h, "嘶");
    if (from === "early") {
      h.synthesis.at(-1)!.ready();
      await settle();
    }
    expect(h.played, from).toEqual(heard);
    await click();
  }
});

test("a request_generation that names no card leaves no words for a later one", async () => {
  const open = [false, true];
  const { h, click } = confirming(() => open.shift()!);
  await h.send("make a video");
  await h.step().reply(uses("", ["add_card"]));
  await h.step().reply(uses("卡片还没指明。", ["request_generation"]));
  await h.step().reply(uses("这次写好了。", ["request_generation"]));
  expect(h.said()).toEqual(["这次写好了。", "assistSession.say.confirmToo"]);
  await click();
});

// ---- a spoken yes, noises, the end of a turn --------------------------------------

/** One utterance, written down as `text`. */
async function speak(h: ReturnType<typeof harness>, text: string) {
  speakInto(h).resolve(text);
  await settle();
}

test("a spoken yes leaves her confirmation open and says where to click, once", async () => {
  for (const yes of [
    "确认",
    "好的，生成吧",
    "嗯 好",
    "OK.",
    "はい、お願いします。",
  ]) {
    const { h, click } = confirming();
    await h.session.setMic(true);
    await h.send("generate");
    await h.step().reply(uses("", ["request_generation"]));
    await speak(h, yes);
    expect(h.state().phase, yes).toBe("asking");
    expect(h.steps, yes).toHaveLength(1);
    expect(h.cancelled, yes).toEqual([]);
    expect(h.of("user").at(-1), yes).toMatchObject({ text: yes, spoken: true });
    expect(h.notes(), yes).toEqual(["assistSession.say.click"]);
    expect(h.said(), yes).toEqual([
      "assistSession.say.confirm",
      "assistSession.say.click",
    ]);
    // A second one is shown and nothing more.
    await speak(h, yes);
    expect(h.of("user"), yes).toHaveLength(3);
    expect(h.notes(), yes).toHaveLength(1);
    expect(h.said(), yes).toHaveLength(2);
    expect(h.steps, yes).toHaveLength(1);
    await click();
    expect(h.steps, yes).toHaveLength(2);
    expect(h.problems).toEqual([]);
  }
});

test("a yes begun at her window is no message when the click came before it was written down", async () => {
  const { h, click } = confirming();
  await h.session.setMic(true);
  await h.send("generate");
  await h.step().reply(uses("", ["request_generation"]));
  const words = speakInto(h);
  // Recognition is slow: the window is gone and the turn goes on by then.
  await click();
  words.resolve("确认");
  await settle();
  expect(h.of("user").at(-1)).toMatchObject({ text: "确认", spoken: true });
  expect(h.steps).toHaveLength(2);
  expect(h.cancelled).toEqual([]);
  expect(h.notes()).toEqual([]);
  expect(h.said()).toEqual(["assistSession.say.confirm"]);
  await h.step().reply(says("好了。"));
  // Also when the turn has ended meanwhile: no step is paid for it.
  await h.send("again");
  await h.step().reply(uses("", ["request_generation"]));
  const late = speakInto(h);
  await click();
  await h.step().reply(says("好了。"));
  late.resolve("好的");
  await settle();
  expect(h.steps).toHaveLength(4);
  expect(h.state().phase).toBe("ready");
  expect(h.problems).toEqual([]);
});

test("after such a yes, a turn that a cough stopped goes on", async () => {
  const { h, click } = confirming();
  await h.session.setMic(true);
  await h.send("generate");
  await h.step().reply(uses("", ["request_generation"]));
  const words = speakInto(h);
  await click();
  const cough = speakInto(h);
  words.resolve("确认");
  cough.resolve("咳");
  await settle();
  expect(h.of("user").at(-1)).toMatchObject({ text: "确认" });
  // The step that was stopped is asked for again, with no new message.
  expect(h.steps).toHaveLength(3);
  expect(h.step().input.turns.at(-1)!.role).toBe("tool");
  expect(h.state().busy).toBe(true);
  await h.step().reply(says("好了。"));
  expect(h.state().phase).toBe("ready");
  expect(h.problems).toEqual([]);
});

test("once they have acted, a window that is still there is not spoken of", async () => {
  for (const sound of ["嘶", "好的"]) {
    const { h, click } = confirming();
    await h.session.setMic(true);
    await h.send("generate");
    await h.step().reply(uses("", ["request_generation"]));
    // Their click: the window stays until the request is sent.
    h.act();
    await speak(h, sound);
    expect(h.said(), sound).toEqual(["assistSession.say.confirm"]);
    expect(h.notes(), sound).toEqual([]);
    expect(h.state().phase, sound).toBe("asking");
    expect(h.steps, sound).toHaveLength(1);
    await click();
  }
});

test("a no, or a yes with a wish, is a new message while her confirmation is open", async () => {
  for (const words of ["不要", "好的，把时长改成八秒", "确认一下价格"]) {
    const { h } = confirming();
    await h.session.setMic(true);
    await h.send("generate");
    await h.step().reply(uses("", ["request_generation"]));
    await speak(h, words);
    expect(h.state().phase, words).not.toBe("asking");
    expect(h.of("user").at(-1)!.text, words).toBe(words);
    expect(h.notes(), words).toEqual([]);
  }
});

test("a yes is a message with no confirmation open, and typed it always is", async () => {
  const h = harness();
  await h.session.setMic(true);
  await h.send("do it");
  await speak(h, "确认");
  expect(h.steps).toHaveLength(2);
  expect(h.step().input.turns.at(-1)).toEqual({ role: "user", text: "确认" });

  const typed = confirming();
  await typed.h.send("generate");
  await typed.h.step().reply(uses("", ["request_generation"]));
  typed.h.session.send("确认");
  await settle();
  expect(typed.h.state().phase).not.toBe("asking");
  expect(typed.h.notes()).toEqual([]);

  // A question open: the old rules hold.
  const asked = harness();
  await asked.session.setMic(true);
  await asked.send("go");
  await asked.step().reply(uses("", ["ask_user", { question: "Which?" }]));
  await speak(asked, "好的");
  expect(asked.of("question")).toMatchObject([
    { state: "answered", answer: "好的" },
  ]);
});

test("a noise is no message and answers no question", async () => {
  const h = harness();
  await h.session.setMic(true);
  for (const noise of ["。", "…", "嘶", "咳咳。", "Ahem.", "嗯，咳", "콜록"])
    await speak(h, noise);
  expect(h.steps).toEqual([]);
  expect(h.items()).toEqual([]);
  await h.send("go");
  await h.step().reply(uses("", ["ask_user", { question: "Shall I?" }]));
  // Also one that began while the question was open.
  for (const noise of ["。", "嘶", "啧"]) await speak(h, noise);
  expect(h.of("question")).toMatchObject([{ state: "open" }]);
  expect(h.of("user")).toHaveLength(1);
  // A filler alone still answers it.
  await speak(h, "嗯");
  expect(h.of("question")).toMatchObject([{ state: "answered" }]);
});

test("after a noise the open question is said again, once", async () => {
  const h = reading();
  const sound = holding(h);
  await h.session.setMic(true);
  await h.send("go");
  await h.step().reply(uses("", ["ask_user", { question: "Which one?" }]));
  expect(h.played).toEqual(["Which one?"]);
  await speak(h, "嘶");
  expect(sound.stopped).toEqual(["Which one?"]);
  expect(h.played).toEqual(["Which one?", "Which one?"]);
  await speak(h, "");
  expect(h.played).toEqual(["Which one?", "Which one?"]);
  expect(h.state().phase).toBe("asking");

  // Words that could not be written down are not nothing said.
  const failed = reading();
  await failed.session.setMic(true);
  await failed.send("go");
  await failed.step().reply(uses("", ["ask_user", { question: "Which?" }]));
  speakInto(failed).reject(new Error("cannot hear"));
  await settle();
  expect(failed.said()).toEqual(["Which?"]);
});

test("after a noise the request to confirm is said again, once; a result is not", async () => {
  const { h, click } = confirming();
  await h.session.setMic(true);
  await h.send("generate");
  await h.step().reply(uses("请确认这一张。", ["request_generation"]));
  await speak(h, "嘶");
  await speak(h, "。");
  expect(h.said()).toEqual(["请确认这一张。", "请确认这一张。"]);
  await click();
  await h.step().reply(says("好了。"));
  await speak(h, "嘶");
  expect(h.said()).toEqual(["请确认这一张。", "请确认这一张。", "好了。"]);
});

test("a turn that ends with an empty reply reads what was said with its last call", async () => {
  const h = reading();
  const end = async () => h.step().reply(silentEnd);
  await h.send("tidy");
  await h.step().reply(uses("", ["arrange"]));
  await h.step().reply(uses("我先排一下。", ["arrange", { n: 1 }]));
  await h.step().reply(uses("都排好了。", ["arrange", { n: 2 }]));
  expect(h.said()).toEqual(["我先排一下。"]);
  await end();
  expect(h.said()).toEqual(["我先排一下。", "都排好了。"]);

  // Words that were the opening, and were read, are not read again.
  await h.send("again");
  await h.step().reply(uses("排好了。", ["arrange"]));
  await end();
  expect(h.said().slice(2)).toEqual(["排好了。"]);

  // Nor after a turn that was interrupted.
  for (const way of ["stop", "pause"] as const) {
    await h.send("once more");
    await h.step().reply(uses("", ["arrange", { way }]));
    await h.step().reply(uses("做完了。", ["arrange", { way, n: 1 }]));
    const before = h.said().length;
    h.session[way]();
    await h.step().reply(silentEnd);
    expect(h.said(), way).toHaveLength(before);
  }
});

test("the words before a click or an answer are not read at the end", async () => {
  const { h, click } = confirming();
  await h.send("make it");
  await h.step().reply(uses("", ["add_card"]));
  await h.step().reply(uses("请确认一下。", ["request_generation"]));
  await click();
  await h.step().reply(silentEnd);
  expect(h.said()).toEqual(["请确认一下。"]);

  // A press that opened a window, too.
  await h.send("press it");
  await h.step().reply(uses("", ["add_card"]));
  await h.step().reply(uses("我点生成。", ["press", { control: "c" }]));
  await click();
  await h.step().reply(silentEnd);
  expect(h.said().slice(1)).toEqual(["我点生成。"]);

  const asked = reading();
  await asked.send("go");
  await asked.step().reply(uses("", ["arrange"]));
  await asked
    .step()
    .reply(uses("还要问一下。", ["ask_user", { question: "Which?" }]));
  const before = asked.said().length;
  asked.session.answer(asked.of("question")[0].id, "A");
  await settle();
  await asked.step().reply(silentEnd);
  expect(asked.said()).toHaveLength(before);
});

test("what she said before they answered her question is not read at a later window", async () => {
  let open = false;
  const { h, click } = confirming(() => open);
  await h.send("make a video");
  await h.step().reply(uses("", ["add_card"]));
  // Refused: the words are kept for the window.
  await h
    .step()
    .reply(
      uses("港口夜景这段写好了，十秒。", [
        "request_generation",
        { card: "v1" },
      ]),
    );
  await h.step().reply(uses("", ["ask_user", { question: "白天还是晚上？" }]));
  h.session.answer(h.of("question")[0].id, "白天，八秒");
  await settle();
  await h.step().reply(uses("", ["write_text", { card: "v1", text: "day" }]));
  open = true;
  await h
    .step()
    .reply(uses("改成白天了，八秒。", ["request_generation", { card: "v1" }]));
  expect(h.said()).toEqual([
    "白天还是晚上？",
    "改成白天了，八秒。",
    "assistSession.say.confirmToo",
  ]);
  await click();
  expect(h.problems).toEqual([]);
});

test("after they refuse her, what she said with the request is not read at the end", async () => {
  const h = reading({
    run: async (call, context) => {
      if (call.name !== "delete_cards")
        return { ok: true, content: "ok", label: "x" };
      const yes = await context.approve("删除这两张卡片？");
      return { ok: yes, content: yes ? "ok" : "declined", label: "x" };
    },
  });
  await h.send("delete them");
  await h.step().reply(uses("好的，我先看看。", ["arrange"]));
  await h.step().reply(uses("我把这两张卡片删掉。", ["delete_cards"]));
  h.session.answer(h.of("question")[0].id, "assistSession.deny");
  await settle();
  await h.step().reply(silentEnd);
  expect(h.said()).toEqual(["好的，我先看看。", "删除这两张卡片？"]);
  expect(h.state().phase).toBe("ready");
  expect(h.problems).toEqual([]);
});

test("a question before a deletion follows the sentence that leads to it", async () => {
  const { h } = approving();
  h.settings.speak = true;
  const sound = holding(h);
  await h.send("delete them");
  h.step().delta("I will delete two cards. ");
  await settle();
  await h
    .step()
    .reply(uses("I will delete two cards. ", ["delete_cards", { n: 1 }]));
  expect(sound.stopped).toEqual([]);
  await sound.end();
  expect(h.played).toEqual(["I will delete two cards.", "Delete?"]);
});

test("an answer lets a turn that was muted by failures speak again", async () => {
  const h = reading();
  let broken = true;
  h.voice.play = async (sound?: AssistSound) => {
    if (broken) throw new Error("no sound here");
    h.played.push(sound!.wav);
  };
  await h.send("go");
  await h.step().reply(uses("One.", ["arrange"]));
  // The question is the second failure in a row: the turn is quiet.
  await h.step().reply(uses("", ["ask_user", { question: "Which?" }]));
  broken = false;
  h.session.answer(h.of("question")[0].id, "A");
  await settle();
  await h.step().reply(says("Done."));
  expect(h.played.at(-1)).toBe("Done.");
});

test("a question is read in whole", async () => {
  const h = reading();
  await h.send("go");
  await h
    .step()
    .reply(uses("", ["ask_user", { question: "Two ratios. Which one?" }]));
  expect(h.said()).toEqual(["Two ratios.", "Which one?"]);
});

test("typing silences what is read and nothing else", async () => {
  const h = reading();
  const sound = holding(h);
  await h.send("go");
  h.step().delta("Hello there. ");
  await settle();
  const silenced = h.voice.silenced;
  h.session.personTyping();
  expect(h.voice.silenced).toBeGreaterThan(silenced);
  expect(sound.stopped).toEqual(["Hello there."]);
  expect(h.state()).toMatchObject({
    phase: "thinking",
    busy: true,
    reading: false,
  });
  expect(h.cancelled).toEqual([]);
  // The turn goes on, and what of the silenced reply is left stays unread.
  await h.step().reply(says("Hello there. World."));
  expect(h.said()).toEqual(["Hello there."]);
  // A sound still being made is cancelled.
  h.voice.holdSpeech = true;
  await h.send("again");
  h.step().delta("Much more. ");
  await settle();
  h.session.personTyping();
  expect(h.cancelled).toEqual([h.synthesis[0].id]);
  h.synthesis[0].ready();
  await settle();
  expect(h.played).toEqual(["Hello there."]);
  expect(h.state().busy).toBe(true);
});

test("what the person does on the canvas stops the reading and nothing else", async () => {
  const running = deferred<AssistOutcome>();
  const h = reading({ run: () => running.promise });
  const sound = holding(h);
  await h.send("go");
  // Nothing is read yet: nothing changes.
  const before = h.state();
  h.act();
  expect(h.state()).toEqual(before);
  // One sentence is read and the next one waits behind it.
  h.step().delta("Hello there. ");
  await settle();
  await h.step().reply(uses("Hello there. ", ["arrange"]));
  expect(h.state()).toMatchObject({ phase: "acting", reading: true });
  h.act();
  expect(sound.stopped).toEqual(["Hello there."]);
  expect(h.state()).toMatchObject({
    phase: "acting",
    busy: true,
    reading: false,
  });
  expect(h.cancelled).toEqual([]);
  // The turn goes on, and what is said after the act is read as usual.
  running.resolve({ ok: true, content: "ok", label: "x" });
  await settle();
  await h.step().reply(says("All done. Have a look."));
  expect(h.played).toEqual(["Hello there.", "All done."]);
  // The second sentence is fetched while the first is read; the act drops both.
  h.act();
  await settle();
  expect(sound.stopped).toEqual(["Hello there.", "All done."]);
  expect(h.played).toEqual(["Hello there.", "All done."]);
  expect(h.state()).toMatchObject({ phase: "ready", reading: false });
  expect(h.notes()).toEqual([]);

  // A sound still being made is cancelled.
  h.voice.holdSpeech = true;
  await h.send("again");
  h.step().delta("Much more. ");
  await settle();
  h.act();
  expect(h.cancelled).toEqual([h.synthesis[0].id]);
  h.synthesis[0].ready();
  await settle();
  expect(h.played).toEqual(["Hello there.", "All done."]);
  expect(h.state().busy).toBe(true);
});

test("an act leaves an open question open, to be answered", async () => {
  const h = reading();
  const sound = holding(h);
  await h.send("go");
  await h
    .step()
    .reply(uses("", ["ask_user", { question: "Two ratios. Which one?" }]));
  expect(h.played).toEqual(["Two ratios."]);
  h.act();
  await settle();
  expect(sound.stopped).toEqual(["Two ratios."]);
  expect(h.played).toEqual(["Two ratios."]);
  expect(h.state()).toMatchObject({ phase: "asking", reading: false });
  expect(h.of("question")).toMatchObject([{ state: "open" }]);
  h.session.answer(h.of("question")[0].id, "the wide one");
  await settle();
  expect(h.of("question")).toMatchObject([
    { state: "answered", answer: "the wide one" },
  ]);
  expect(h.steps).toHaveLength(2);
  expect(h.problems).toEqual([]);
});

test("a sound that arrives after its turn was ended is not played", async () => {
  for (const way of ["message", "pause", "stop"] as const) {
    const h = reading();
    h.voice.holdSpeech = true;
    await h.send("go");
    h.step().delta("Hello there. ");
    await settle();
    if (way === "message") await h.send("something else");
    else h.session[way]();
    expect(h.cancelled, way).toContain(h.synthesis[0].id);
    h.synthesis[0].ready();
    await settle();
    expect(h.played, way).toEqual([]);
    expect(h.state().reading, way).toBe(false);
  }
});

test("继续 drops what is still being read", async () => {
  const h = reading();
  const sound = holding(h);
  await h.send("go");
  await h.step().fail("no connection");
  h.session.resume();
  await settle();
  expect(sound.stopped).toEqual(["assistSession.say.problem"]);
  h.step().delta("Here again. ");
  await settle();
  expect(h.played).toEqual(["assistSession.say.problem", "Here again."]);
});

test("when she stops by herself she says so: the same call again and again, or 16 steps", async () => {
  const h = reading({
    run: async () => ({ ok: false, content: "switched off", label: "x" }),
  });
  await h.send("press it");
  for (let i = 0; i < 3; i++)
    await h.step().reply(uses("", ["press", { control: "c1" }]));
  expect(h.notes()).toEqual(["assistSession.note.repeat"]);
  expect(h.said()).toEqual(["assistSession.say.stopped"]);

  const long = reading();
  await long.send("keep going");
  for (let i = 0; i < ASSIST_LIMITS.steps; i++)
    await long.step().reply(uses("", ["press", { control: `c${i}` }]));
  expect(long.notes()).toEqual(["assistSession.note.maxSteps"]);
  expect(long.said()).toEqual(["assistSession.say.stopped"]);
});

test("the line about a failed step that cannot be read is left out without a word", async () => {
  const h = reading();
  h.voice.play = async () => {
    throw new Error("no sound here");
  };
  await h.send("go");
  await h.step().fail("no connection");
  expect(h.said()).toEqual(["assistSession.say.problem"]);
  // The step's own failure is told; that its line could not be read is not.
  expect(h.state()).toMatchObject({ speechError: "", reading: false });
  expect(h.notes()).toEqual(["no connection"]);
});

test("a failed step is said in one line, once; an ended turn says nothing", async () => {
  const h = reading();
  await h.send("go");
  h.step().delta("Half of it. ");
  await h.step().fail("no connection");
  expect(h.said()).toEqual(["Half of it.", "assistSession.say.problem"]);
  // A turn that breaks among its tools says so too.
  h.setSignature({
    toString: () => {
      throw new Error("broken canvas");
    },
  } as unknown as string);
  await h.send("again");
  await h.step().reply(uses("", ["arrange"]));
  expect(h.said().slice(2)).toEqual(["assistSession.say.problem"]);
  h.setSignature("s1");
  // What fails after the person ended the turn is not their concern.
  await h.send("once more");
  const old = h.step();
  h.session.stop();
  await old.fail("too late");
  expect(h.said()).toHaveLength(3);
});

test("while a confirmation is waited for, a sound leaves the turn running", async () => {
  const running = deferred<AssistOutcome>();
  let wait!: (on: boolean) => void;
  const h = reading({
    run: (_, context) => {
      wait = context.waiting!;
      return running.promise;
    },
  });
  const sound = holding(h);
  await h.session.setMic(true);
  await h.send("generate");
  h.step().delta("Confirm it. ");
  await settle();
  await h.step().reply(uses("Confirm it. ", ["press", { control: "c" }]));
  expect(h.state().phase).toBe("acting");
  wait(true);
  expect(h.state()).toMatchObject({ phase: "asking", busy: true });
  expect(h.phases.at(-1)).toBe("asking");
  h.heard().onStart();
  expect(sound.stopped).toEqual(["Confirm it."]);
  expect(h.state()).toMatchObject({ phase: "asking", busy: true });
  expect(h.cancelled).toEqual([]);
  h.heard().onUtterance("noise");
  h.transcripts[0].resolve("嘶");
  await settle();
  expect(h.steps).toHaveLength(1);
  expect(h.of("user")).toHaveLength(1);
  const silenced = h.voice.silenced;
  wait(false);
  expect(h.voice.silenced).toBeGreaterThan(silenced);
  expect(h.state().phase).toBe("acting");
  running.resolve({ ok: true, content: "confirmed", label: "x" });
  await settle();
  expect(h.steps).toHaveLength(2);
  // Said late by a call that is over, it changes nothing.
  wait(true);
  expect(h.state().phase).toBe("thinking");
  expect(h.problems).toEqual([]);
});

test("words said while a confirmation is waited for are a new message", async () => {
  const running = deferred<AssistOutcome>();
  let wait!: (on: boolean) => void;
  let aborted = false;
  const h = reading({
    run: (_, context) => {
      wait = context.waiting!;
      context.signal.addEventListener("abort", () => (aborted = true));
      return running.promise;
    },
  });
  await h.session.setMic(true);
  await h.send("generate");
  await h.step().reply(uses("", ["request_generation"]));
  wait(true);
  h.heard().onStart();
  h.heard().onUtterance("w");
  h.transcripts[0].resolve("先别做");
  await settle();
  expect(aborted).toBe(true);
  expect(h.state().phase).not.toBe("asking");
  // The withdrawn call says so; the new turn is left be.
  const silenced = h.voice.silenced;
  wait(false);
  expect(h.voice.silenced).toBe(silenced);
  running.resolve({ ok: false, content: "withdrawn", label: "x" });
  await settle();
  expect(h.step().input.turns.at(-1)).toEqual({
    role: "user",
    text: "先别做",
  });
  expect(h.problems).toEqual([]);
});

test("a breath is no message: a held turn goes on, and nothing is sent", async () => {
  const h = harness();
  await h.session.setMic(true);
  const speak = async (...texts: string[]) => {
    const from = h.transcripts.length;
    for (const _ of texts) speakInto(h);
    texts.forEach((text, i) => h.transcripts[from + i].resolve(text));
    await settle();
  };
  // With nothing under way.
  await speak("嘶。");
  expect(h.steps).toHaveLength(0);
  expect(h.items()).toEqual([]);
  await h.send("do it");
  await speak("嗯嗯");
  expect(h.steps).toHaveLength(2);
  expect(h.of("user").map((u) => u.text)).toEqual(["do it"]);
  expect(h.state().phase).toBe("thinking");
  // With words, only the words are the message.
  await speak("uh uh", "加一张卡片");
  expect(h.step().input.turns.at(-1)).toEqual({
    role: "user",
    text: "加一张卡片",
  });
  // Typed, it is a message like any other.
  await h.send("嗯");
  expect(h.step().input.turns.at(-1)).toEqual({ role: "user", text: "嗯" });
  expect(h.problems).toEqual([]);
});

test("an interjection answers a question that was open, not an approval", async () => {
  const h = harness();
  await h.session.setMic(true);
  await h.send("go");
  await h.step().reply(uses("", ["ask_user", { question: "Shall I?" }]));
  speakInto(h).resolve("嗯。");
  await settle();
  expect(h.of("question")).toMatchObject([
    { state: "answered", answer: "嗯。" },
  ]);
  // Begun before the question was there, it is a noise.
  h.session.pause();
  await settle();
  const words = speakInto(h);
  h.session.resume();
  await settle();
  await h.step().reply(uses("", ["ask_user", { question: "And this?" }]));
  words.resolve("嘶");
  await settle();
  expect(h.of("question")[1].state).toBe("open");

  // It is neither yes nor no: the approval stays open.
  const { h: other, answers } = approving();
  await other.session.setMic(true);
  await other.send("delete them");
  await other.step().reply(uses("", ["delete_cards"]));
  speakInto(other).resolve("嘶");
  await settle();
  expect(answers).toEqual([]);
  expect(other.of("question")).toMatchObject([{ state: "open" }]);
  expect(other.of("user")).toHaveLength(1);
  expect(other.state().phase).toBe("asking");
});

test("nothing is read when switched off or when the line has no speech", async () => {
  const h = harness();
  await h.send("hi");
  await h.step().reply(says("Hello."));
  h.settings.speak = true;
  h.settings.speech = "no";
  await h.send("hi");
  await h.step().reply(says("Hello."));
  expect(h.spoken).toEqual([]);
  h.settings.speech = "yes";
  h.session.setSpeak(false);
  expect(h.state().speak).toBe(false);
  await h.send("hi");
  await h.step().reply(says("Hello."));
  expect(h.spoken).toEqual([]);
  h.session.setSpeak(true);
  await h.send("hi");
  await h.step().reply(says("Hello."));
  expect(h.spoken.map((s) => s.text)).toEqual(["Hello."]);
  // Without a voice at all the session only types.
  const mute = harness({ voice: null });
  mute.settings.speak = true;
  await mute.send("hi");
  await mute.session.setMic(true);
  expect(mute.state().mic).toBe(false);
});

test("a closed panel is silent: what is read stops, and nothing more is read", async () => {
  const h = harness();
  h.settings.speak = true;
  const sound = holding(h);
  await h.send("hi");
  h.step().delta("One thing. Two things. Three things. ");
  await settle();
  expect(h.said()).toEqual(["One thing."]);
  expect(h.state().reading).toBe(true);
  h.session.setPanelOpen(false);
  expect(h.cancelled).toEqual([]);
  expect(h.voice.silenced).toBeGreaterThan(0);
  expect(sound.stopped).toEqual(["One thing."]);
  expect(h.state().reading).toBe(false);
  h.step().delta("Four. ");
  await h
    .step()
    .reply(uses("One thing. Two things. Three things. Four.", ["arrange"]));
  await h.step().reply(says("Five. Six."));
  expect(h.said()).toEqual(["One thing."]);
  // The choice to read aloud is the person's and stays.
  expect(h.state().speak).toBe(true);
  h.session.setPanelOpen(true);
  await h.send("again");
  await h.step().reply(says("Seven."));
  expect(h.said()).toEqual(["One thing.", "Seven."]);
});

test("a speech failure is one line and the task goes on", async () => {
  let fail = 0;
  const h = harness();
  h.settings.speak = true;
  h.voice.play = async () => {
    fail++;
    throw new Error("no sound here");
  };
  await h.send("hi");
  await h.step().reply(uses("One. Two. Three.", ["arrange"]));
  await h.step().reply(says("Four. Five."));
  // The result is tried all the same; a second failure in a row ends it.
  expect(fail).toBe(2);
  // The panel shows speechError; nothing is added to the list as well.
  expect(h.notes()).toEqual([]);
  expect(h.state()).toMatchObject({
    phase: "ready",
    speechError: "no sound here",
  });
  expect(h.ran).toHaveLength(1);
  // The next turn tries again.
  await h.send("again");
  expect(h.state().speechError).toBe("");
  await h.step().reply(says("Six."));
  expect(fail).toBe(3);
});

test("the microphone: what is said is sent like a typed message", async () => {
  const h = harness();
  await h.session.setMic(true);
  expect(h.state()).toMatchObject({ mic: true, phase: "ready" });
  expect(h.voice.unlocked).toBeGreaterThan(0);
  h.heard().onLevel(0.52);
  h.heard().onLevel(0.54);
  expect(h.state().micLevel).toBe(0.5);
  h.heard().onStart();
  expect(h.state().phase).toBe("listening");
  h.heard().onUtterance("wav1");
  expect(h.state()).toMatchObject({ phase: "listening", transcribing: true });
  h.transcripts[0].resolve("  add a card ");
  await settle();
  expect(h.of("user")).toMatchObject([{ text: "add a card", spoken: true }]);
  expect(h.state()).toMatchObject({ phase: "thinking", transcribing: false });
  await h.step().reply(says("ok"));
  // Nothing said, nothing happens.
  h.heard().onStart();
  h.heard().onUtterance("wav2");
  h.transcripts[1].resolve("");
  await settle();
  expect(h.steps).toHaveLength(1);
  expect(h.state()).toMatchObject({ phase: "ready", mic: true });
  await h.session.setMic(false);
  expect(h.state()).toMatchObject({ mic: false, micLevel: 0 });
  expect(h.voice.listening).toBe(false);
});

test("speaking stops the reading and the step, and the words steer", async () => {
  const h = harness();
  h.settings.speak = true;
  await h.session.setMic(true);
  await h.send("make a video");
  const silenced = h.voice.silenced;
  h.heard().onStart();
  expect(h.voice.silenced).toBeGreaterThan(silenced);
  expect(h.cancelled).toContain("id1");
  expect(h.state()).toMatchObject({ phase: "listening", busy: true });
  h.heard().onUtterance("a");
  // A second sentence before the first is written down: one message.
  h.heard().onStart();
  h.heard().onUtterance("b");
  h.transcripts[1].resolve("and short.");
  await settle();
  expect(h.steps).toHaveLength(1);
  h.transcripts[0].resolve("A picture,");
  await settle();
  expect(h.steps).toHaveLength(2);
  expect(h.step().input.turns.at(-1)).toEqual({
    role: "user",
    text: "A picture, and short.",
  });
  expect(h.problems).toEqual([]);
});

test("a noise that is no words lets the turn go on; words lost pause it", async () => {
  const h = harness();
  await h.session.setMic(true);
  await h.send("do it");
  h.heard().onStart();
  h.heard().onUtterance("noise");
  h.transcripts[0].resolve("");
  await settle();
  expect(h.steps).toHaveLength(2);
  expect(h.state().phase).toBe("thinking");
  h.heard().onStart();
  h.heard().onUtterance("words");
  h.transcripts[1].reject(new Error("cannot hear"));
  await settle();
  expect(h.steps).toHaveLength(2);
  expect(h.state()).toMatchObject({
    phase: "paused",
    speechError: "cannot hear",
    mic: true,
  });
  expect(h.notes()).toEqual([]);
  expect(h.problems).toEqual([]);
});

test("a sound while the turn is paused leaves it paused, apart from the phase", async () => {
  const h = harness();
  await h.session.setMic(true);
  await h.send("do it");
  // While it runs, nothing is paused.
  expect(h.state().paused).toBe(false);
  await h.step().fail("no connection");
  expect(h.state()).toMatchObject({ phase: "paused", paused: true });
  h.heard().onStart();
  expect(h.state()).toMatchObject({ phase: "listening", paused: true });
  h.heard().onUtterance("noise");
  expect(h.state()).toMatchObject({ phase: "listening", paused: true });
  // 继续 while the sound is being written down goes on at once.
  h.session.resume();
  await settle();
  expect(h.state()).toMatchObject({ paused: false, busy: true });
  h.transcripts[0].resolve("");
  await settle();
  await h.step().fail("still none");
  h.heard().onStart();
  h.heard().onUtterance("noise");
  h.transcripts[1].resolve("");
  await settle();
  expect(h.state()).toMatchObject({ phase: "paused", paused: true });
  h.session.stop();
  expect(h.state()).toMatchObject({ phase: "ready", paused: false });
});

test("spoken stop and continue", async () => {
  const h = harness();
  await h.session.setMic(true);
  const speak = async (text: string) => {
    h.heard().onStart();
    h.heard().onUtterance("w");
    h.transcripts.at(-1)!.resolve(text);
    await settle();
  };
  await h.send("do it");
  await speak("暂停。");
  expect(h.state()).toMatchObject({ phase: "paused", busy: false });
  await speak("继续");
  expect(h.state().phase).toBe("thinking");
  await speak("停止");
  expect(h.state()).toMatchObject({ phase: "ready", busy: false });
  expect(h.steps).toHaveLength(2);
});

test("a spoken answer closes the question without ending the turn", async () => {
  const h = harness();
  await h.session.setMic(true);
  await h.send("go");
  await h.step().reply(uses("", ["ask_user", { question: "Which?" }]));
  h.heard().onStart();
  expect(h.state().phase).toBe("asking");
  h.heard().onUtterance("w");
  h.transcripts[0].resolve("the first");
  await settle();
  expect(h.of("question")[0]).toMatchObject({
    state: "answered",
    answer: "the first",
  });
  expect(h.cancelled).toEqual([]);
  expect(h.steps).toHaveLength(2);
  expect(h.problems).toEqual([]);
});

test("typed words win over an utterance still being written down", async () => {
  const h = harness();
  await h.session.setMic(true);
  h.heard().onStart();
  h.heard().onUtterance("w");
  await h.send("typed");
  h.transcripts[0].resolve("spoken late");
  await settle();
  expect(h.of("user").map((u) => u.text)).toEqual(["typed"]);
  expect(h.steps).toHaveLength(1);
  expect(h.state().transcribing).toBe(false);
});

test("a microphone that cannot open or goes away is one line", async () => {
  const h = harness();
  h.voice.listenError = "no microphone";
  await h.session.setMic(true);
  expect(h.state()).toMatchObject({
    mic: false,
    speechError: "no microphone",
  });
  h.voice.listenError = "";
  await h.session.setMic(true);
  expect(h.state().speechError).toBe("");
  await h.send("go");
  h.heard().onStart();
  h.heard().onError("unplugged");
  await settle();
  // The words are lost, so the turn that waited for them does not go on by
  // itself: the person decides.
  expect(h.state()).toMatchObject({ mic: false, phase: "paused" });
  expect(h.state().speechError).toBe("unplugged");
  expect(h.notes()).toEqual(["assistSession.note.micOff"]);
  expect(h.steps).toHaveLength(1);
  h.session.resume();
  await settle();
  expect(h.steps).toHaveLength(2);
  expect(h.problems).toEqual([]);
});

test("a turn that breaks among its tools leaves the history usable", async () => {
  const h = harness();
  await h.send("go");
  h.setSignature({
    toString: () => {
      throw new Error("broken canvas");
    },
  } as unknown as string);
  await h.step().reply(uses("", ["arrange"], ["arrange"]));
  expect(h.notes()).toEqual(["broken canvas"]);
  expect(h.state()).toMatchObject({ phase: "ready", busy: false });
  h.setSignature("s1");
  await h.send("again");
  expect(roles(h.step().input.turns)).toBe("user assistant tool user");
  expect(h.problems).toEqual([]);
});

test("answering a question stops the reading of it", async () => {
  const h = harness();
  h.settings.speak = true;
  await h.send("go");
  await h.step().reply(uses("", ["ask_user", { question: "Which one?" }]));
  expect(h.spoken.map((s) => s.text)).toEqual(["Which one?"]);
  const silenced = h.voice.silenced;
  h.session.answer(h.of("question")[0].id, "the first");
  expect(h.voice.silenced).toBeGreaterThan(silenced);
});

// ---- words and the question they were spoken for ----------------------------------

/** A tool that asks before it deletes; what the person answered is kept. */
function approving() {
  const answers: boolean[] = [];
  const h = harness({
    run: async (_, context) => {
      const yes = await context.approve("Delete?");
      answers.push(yes);
      return { ok: yes, content: yes ? "ok" : "declined", label: "x" };
    },
  });
  return { h, answers };
}

/** One utterance handed over to be written down; not written down yet. */
function speakInto(h: ReturnType<typeof harness>) {
  h.heard().onStart();
  h.heard().onUtterance("w");
  return h.transcripts.at(-1)!;
}

test("words spoken for one approval never answer the next one", async () => {
  for (const settleBy of ["click", "typed"]) {
    const { h, answers } = approving();
    await h.session.setMic(true);
    await h.send("delete two");
    await h
      .step()
      .reply(uses("", ["delete_cards", { n: 1 }], ["delete_cards", { n: 2 }]));
    const words = speakInto(h);
    // Recognition is slow: the person answers by hand meanwhile.
    if (settleBy === "click")
      h.session.answer(h.of("question")[0].id, "assistSession.allow");
    else h.session.send("assistSession.allow");
    await settle();
    expect(h.of("question"), settleBy).toHaveLength(2);
    words.resolve("assistSession.allow");
    await settle();
    expect(answers, settleBy).toEqual([true]);
    expect(h.of("question")[1].state, settleBy).toBe("open");
    expect(h.cancelled, settleBy).toContain(words.id);
    expect(h.state(), settleBy).toMatchObject({
      phase: "asking",
      transcribing: false,
    });
    expect(h.problems).toEqual([]);
  }
});

test("words begun with no question open never allow one that opens later", async () => {
  const { h, answers } = approving();
  await h.session.setMic(true);
  await h.send("delete them");
  h.session.pause();
  await settle();
  const words = speakInto(h);
  h.session.resume();
  await settle();
  await h.step().reply(uses("", ["delete_cards"]));
  expect(h.of("question")).toMatchObject([{ state: "open" }]);
  words.resolve("assistSession.allow");
  await settle();
  // The person had not seen it: it is declined, and the words are a message.
  expect(answers).toEqual([false]);
  expect(h.of("question")).toMatchObject([{ state: "dropped" }]);
  expect(h.step().input.turns.at(-1)).toEqual({
    role: "user",
    text: "assistSession.allow",
  });
  expect(h.problems).toEqual([]);
});

test("a spoken answer that arrives after a clicked one is dropped", async () => {
  const h = harness();
  await h.session.setMic(true);
  await h.send("go");
  await h.step().reply(uses("", ["ask_user", { question: "Which?" }]));
  const words = speakInto(h);
  h.session.answer(h.of("question")[0].id, "A");
  await settle();
  expect(h.steps).toHaveLength(2);
  words.resolve("A");
  await settle();
  expect(h.steps).toHaveLength(2);
  expect(h.cancelled).toEqual([words.id]);
  expect(h.of("user").map((u) => u.text)).toEqual(["go"]);
  expect(h.state()).toMatchObject({ phase: "thinking", transcribing: false });
  expect(h.problems).toEqual([]);
});

test("a recognition that no longer counts is cancelled", async () => {
  const ways: [string, (h: ReturnType<typeof harness>) => unknown][] = [
    ["reset", (h) => h.session.reset()],
    ["dispose", (h) => h.session.dispose()],
    ["stop", (h) => h.session.stop()],
    ["pause", (h) => h.session.pause()],
    ["mic off", (h) => h.session.setMic(false)],
    ["typed", (h) => h.session.send("something else")],
    ["typed stop", (h) => h.session.send("stop")],
    ["suggestion", (h) => h.session.send("an idea", "suggestion")],
    ["takeover", (h) => h.takeover()],
  ];
  for (const [name, way] of ways) {
    const h = harness();
    await h.session.setMic(true);
    await h.send("go");
    const words = speakInto(h);
    way(h);
    await settle();
    expect(h.cancelled, name).toContain(words.id);
    expect(h.state().transcribing, name).toBe(false);
    const steps = h.steps.length;
    words.resolve("too late");
    await settle();
    expect(h.steps, name).toHaveLength(steps);
    expect(
      h.of("user").map((u) => u.text),
      name,
    ).not.toContain("too late");
    expect(h.problems).toEqual([]);
  }
  // One that has been written down is not cancelled.
  const h = harness();
  await h.session.setMic(true);
  const first = speakInto(h);
  h.heard().onStart();
  first.resolve("done");
  await settle();
  h.session.reset();
  expect(h.cancelled).toEqual([]);
});

test("stop and pause with no turn running drop what is being written down", async () => {
  for (const act of ["stop", "pause"] as const) {
    const h = harness();
    await h.session.setMic(true);
    const words = speakInto(h);
    expect(h.state().phase).toBe("listening");
    h.session[act]();
    expect(h.state(), act).toMatchObject({
      phase: "ready",
      transcribing: false,
    });
    words.resolve("make a picture");
    await settle();
    expect(h.steps, act).toHaveLength(0);
    expect(h.items(), act).toEqual([]);
    // Also while the person is still speaking.
    h.heard().onStart();
    h.session[act]();
    expect(h.state().phase, act).toBe("ready");
    h.heard().onUtterance("w");
    await settle();
    expect(h.transcripts, act).toHaveLength(1);
  }
});

test("noises do not give a turn more than its 16 steps", async () => {
  const h = harness();
  await h.session.setMic(true);
  await h.send("keep going");
  const noise = async () => {
    speakInto(h).resolve("");
    await settle();
  };
  for (let i = 1; i <= 40 && h.state().busy; i++) {
    // Every fifth step is cut short by a noise, the rest run their tool.
    if (i % 5 === 0) await noise();
    else await h.step().reply(uses("", ["press", { control: `c${i}` }]));
  }
  expect(h.steps).toHaveLength(ASSIST_LIMITS.steps);
  expect(h.state()).toMatchObject({ phase: "paused", busy: false });
  expect(h.notes()).toEqual(["assistSession.note.maxSteps"]);
  // The person's own 继续 gives 16 new ones.
  h.session.resume();
  await settle();
  expect(h.steps).toHaveLength(ASSIST_LIMITS.steps + 1);
  expect(h.state().steps).toBe(1);
  expect(h.problems).toEqual([]);
});

test("noises do not start the count of repeated actions again", async () => {
  const h = harness({
    run: async () => ({ ok: false, content: "switched off", label: "x" }),
  });
  await h.session.setMic(true);
  await h.send("press it");
  const again = () => h.step().reply(uses("", ["press", { control: "c1" }]));
  await again();
  await again();
  speakInto(h).resolve("");
  await settle();
  expect(h.state().steps).toBe(4);
  await again();
  expect(h.ran).toHaveLength(3);
  expect(h.notes()).toEqual(["assistSession.note.repeat"]);
  expect(h.state().busy).toBe(false);
  expect(h.problems).toEqual([]);
});

test("waiting and pointing again and again are not a repetition", async () => {
  const h = harness({
    run: async () => ({ ok: true, content: "there", label: "x" }),
  });
  await h.send("generate and watch");
  for (let i = 0; i < 4; i++) {
    await h.step().reply(uses("", ["wait", { seconds: 20, reason: "video" }]));
    h.sleeps.at(-1)!.done();
    await settle();
    await h.step().reply(uses("", ["point_at", { cards: ["g1"] }]));
  }
  expect(h.steps).toHaveLength(9);
  expect(h.notes()).toEqual([]);
  expect(h.state().busy).toBe(true);
  expect(h.problems).toEqual([]);
});

test("the microphone off while words are written down does not go on by itself", async () => {
  for (const when of ["speaking", "writing down"]) {
    const h = harness();
    await h.session.setMic(true);
    await h.send("do it");
    h.heard().onStart();
    if (when === "writing down") h.heard().onUtterance("w");
    await h.session.setMic(false);
    await settle();
    expect(h.state(), when).toMatchObject({
      mic: false,
      phase: "paused",
      busy: false,
      transcribing: false,
    });
    expect(h.steps, when).toHaveLength(1);
    expect(h.notes(), when).toEqual(["assistSession.note.micOff"]);
    expect(h.problems).toEqual([]);
  }
  // With no turn waiting the person is told too, and nothing is paused.
  const h = harness();
  await h.session.setMic(true);
  speakInto(h);
  await h.session.setMic(false);
  expect(h.state()).toMatchObject({ phase: "ready", mic: false });
  expect(h.notes()).toEqual(["assistSession.note.micOff"]);
});

test("half of what was said could not be written down: the rest goes, and it says so", async () => {
  const h = harness();
  await h.session.setMic(true);
  const first = speakInto(h);
  const second = speakInto(h);
  first.reject(new Error("cannot hear"));
  await settle();
  second.resolve("in red");
  await settle();
  expect(h.step().input.turns).toEqual([{ role: "user", text: "in red" }]);
  expect(h.state().speechError).toBe("cannot hear");
});

test("a kept conversation is taken up: the next message goes on from its words", async () => {
  const h = harness();
  await h.send("add a card");
  await h.step().reply(uses("", ["add_card"]));
  const kept: AssistItem[] = [
    { kind: "user", id: "i1", text: "old question" },
    { kind: "assistant", id: "i2", text: "old answer" },
    {
      kind: "action",
      id: "i3",
      tool: "arrange",
      label: "tidied",
      state: "done",
    },
  ];
  h.session.restore(kept);
  await settle();
  expect(h.state()).toMatchObject({ phase: "ready", busy: false, steps: 0 });
  // The list as kept, under ids of this session's own.
  expect(h.items()).toMatchObject(
    kept.map(({ id: _, ...item }) => item as Record<string, unknown>),
  );
  const restored = h.items().map((i) => i.id);
  await h.send("and now?");
  expect(h.step().input.turns).toEqual([
    { role: "user", text: "old question" },
    { role: "assistant", blocks: [{ type: "text", text: "old answer" }] },
    { role: "user", text: "and now?" },
  ]);
  await h.step().reply(says("Now this."));
  // New items get ids that meet none of the restored ones.
  const all = h.items().map((i) => i.id);
  expect(all.slice(0, restored.length)).toEqual(restored);
  expect(new Set(all).size).toBe(restored.length + 2);
  expect(h.problems).toEqual([]);
});

test("what an ended turn still reports leaves the list as it is", async () => {
  const acting = deferred<AssistOutcome>();
  const h = harness({ run: () => acting.promise, graceMs: 1 });
  await h.send("press it");
  await h.step().reply(uses("", ["press"]));
  h.session.restore([{ kind: "user", id: "k1", text: "kept" }]);
  const taken = h.items();
  await new Promise((r) => setTimeout(r, 20));
  acting.resolve({ ok: true, content: "done", label: "pressed" });
  await settle();
  // (The same list, not an equal one: what listens would write it anew.)
  expect(h.items()).toBe(taken);
  // The same for a wait that was under way.
  await h.send("watch");
  await h.step().reply(uses("", ["wait", { seconds: 5, reason: "video" }]));
  h.session.reset();
  const empty = h.items();
  await settle();
  expect(h.items()).toBe(empty);
  expect(h.problems).toEqual([]);
});
