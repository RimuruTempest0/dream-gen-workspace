// The history rules of the assistant's conversation and its trimming, the local
// words in five languages, what of a reply is read aloud and the order it is
// read in (0.9.18).
import { expect, test } from "@playwright/test";
import {
  asksForClick,
  isFiller,
  isNoise,
  isYes,
  localCommand,
  plainWords,
  type LocalCommand,
} from "../src/assist/commands";
import type { AssistSound, AssistTurn } from "../src/assist/contract";
import {
  createSpeechQueue,
  cutSentences,
  headline,
} from "../src/assist/speechQueue";
import {
  BLOCK_BYTES,
  blockBytes,
  clampRunes,
  historyProblem,
  newRequestID,
  trimTurns,
} from "../src/assist/turns";

const user = (text: string): AssistTurn => ({ role: "user", text });
const step = (id: string, size = 0): AssistTurn[] => [
  {
    role: "assistant",
    blocks: [
      { type: "text", text: "x".repeat(size) },
      { type: "tool_use", id, name: "arrange", input: {} },
    ],
  },
  { role: "tool", results: [{ id, content: "ok" }] },
];
const reply: AssistTurn = {
  role: "assistant",
  blocks: [{ type: "text", text: "done" }],
};
const exchange = (name: string, steps: number, size = 0): AssistTurn[] => [
  user(name),
  ...Array.from({ length: steps }, (_, i) => step(`${name}-${i}`, size)).flat(),
  reply,
];

test("a well formed history is what the Go side takes", () => {
  expect(historyProblem([user("a")])).toBe("");
  expect(historyProblem([user("a"), ...step("1")])).toBe("");
  expect(historyProblem([user("a"), user("b")])).toBe("");
  expect(historyProblem([user("a"), ...step("1"), user("b")])).toBe("");
  const [called, answered] = step("1");
  for (const bad of [
    [],
    [reply],
    [user(" ")],
    [user("x".repeat(2001))],
    [user("a"), reply],
    [user("a"), called],
    [user("a"), called, user("b")],
    [user("a"), answered],
    [user("a"), called, { role: "tool", results: [] }],
    [user("a"), called, { role: "tool", results: [{ id: "2", content: "" }] }],
    [
      user("a"),
      called,
      { role: "tool", results: [{ id: "1", content: "y".repeat(8001) }] },
    ],
    [user("a"), reply, reply, user("b")],
  ] as AssistTurn[][])
    expect(historyProblem(bad), JSON.stringify(bad).slice(0, 60)).not.toBe("");
});

test("old exchanges are dropped whole, down to 40 turns", () => {
  const turns = [
    ...exchange("one", 8),
    ...exchange("two", 8),
    ...exchange("three", 2),
    user("four"),
  ];
  const kept = trimTurns(turns);
  expect(kept.length).toBeLessThanOrEqual(40);
  expect(kept[0]).toEqual(user("two"));
  expect(kept).toEqual(turns.slice(18));
  expect(historyProblem(kept)).toBe("");
  const short = turns.slice(-5);
  expect(trimTurns(short)).toBe(short);
});

test("a running exchange that is too long loses its oldest steps, in pairs", () => {
  const turns = [user("task"), ...exchange("x", 24).slice(1, -1)];
  expect(turns).toHaveLength(49);
  const kept = trimTurns(turns);
  expect(kept).toHaveLength(39);
  expect(kept[0]).toEqual(user("task"));
  expect(kept.slice(1)).toEqual(turns.slice(11));
  expect(historyProblem(kept)).toBe("");
});

test("the size of the assistant blocks is kept too", () => {
  // < is six bytes in Go's JSON.
  expect(blockBytes([{ type: "text", text: "<>&" }])).toBe(
    blockBytes([{ type: "text", text: "abc" }]) + 15,
  );
  expect(blockBytes([{ type: "text", text: "汉" }])).toBe(
    blockBytes([{ type: "text", text: "a" }]) + 2,
  );
  const turns = [
    ...exchange("old", 3, 52_000),
    ...exchange("new", 2, 52_000),
    user("now"),
  ];
  const kept = trimTurns(turns);
  expect(kept[0]).toEqual(user("new"));
  expect(historyProblem(kept)).toBe("");
  const one = [user("big"), ...exchange("y", 8, 40_000).slice(1, -1)];
  expect(historyProblem(one)).toBe("too large");
  const trimmed = trimTurns(one);
  expect(historyProblem(trimmed)).toBe("");
  expect(
    trimmed.reduce(
      (sum, t) => (t.role === "assistant" ? sum + blockBytes(t.blocks) : sum),
      0,
    ),
  ).toBeLessThan(BLOCK_BYTES);
});

test("cutting by runes, and request ids of the form Go takes", () => {
  expect(clampRunes("abc", 3)).toBe("abc");
  expect(clampRunes("abcd", 3)).toBe("ab…");
  expect(clampRunes("😀😀😀", 3)).toBe("😀😀😀");
  expect(clampRunes("😀😀😀😀", 3)).toBe("😀😀…");
  const ids = [newRequestID(), newRequestID()];
  expect(ids[0]).not.toBe(ids[1]);
  for (const id of ids) expect(id).toMatch(/^[0-9A-Za-z_-]{1,64}$/);
});

test("stop, pause and resume in five languages, punctuation aside", () => {
  const words: Record<LocalCommand, string[]> = {
    stop: ["停止。", "Stop!", "dừng lại", "ストップ！", "정지."],
    pause: ["暂停", "「pause」", "Tạm dừng…", "一時停止。", "일시정지"],
    resume: ["继续～", "Go on.", "TIẾP TỤC", "続けて。", "계속해"],
  };
  for (const [command, list] of Object.entries(words))
    for (const word of list) expect(localCommand(word), word).toBe(command);
  for (const other of [
    "",
    "。",
    "停止生成这张图",
    "stop the video at five seconds",
    "continue the story about the fox",
    "不要停",
  ])
    expect(localCommand(other), other).toBeNull();
  expect(plainWords("  Don't   Allow. ")).toBe("don't allow");
});

test("sentences are cut as they end, numbers stay whole", () => {
  expect(cutSentences("好的。我先看看！然后", false)).toEqual({
    pieces: ["好的。", "我先看看！"],
    rest: "然后",
  });
  expect(cutSentences("It costs 3.", false)).toEqual({
    pieces: [],
    rest: "It costs 3.",
  });
  expect(cutSentences("It costs 3.5 yuan. Then wait.", false)).toEqual({
    pieces: ["It costs 3.5 yuan."],
    rest: " Then wait.",
  });
  expect(cutSentences('He said "go." Now\n\nnext', false)).toEqual({
    pieces: ['He said "go."', "Now"],
    rest: "next",
  });
  expect(cutSentences("Wait... What?!\n。”", true).pieces).toEqual([
    "Wait...",
    "What?!",
  ]);
});

test("a full stop of a short form, a letter or a number ends no sentence", () => {
  const pieces = (text: string) => cutSentences(text, true).pieces;
  for (const one of [
    "I'll redo image card No. 3 with a wider view.",
    "Ask Dr. Li, e.g. About the light.",
    "Plan B. Comes later.",
    "It is approx. 5 seconds.",
    "See the next one. it goes on.",
    "That is 3 shots. 2 of them are short.",
  ])
    expect(pieces(one), one).toEqual([one]);
  expect(pieces("Done. Next I add two cards.")).toEqual([
    "Done.",
    "Next I add two cards.",
  ]);
  // (A letter at the end of a longer word is not one by itself.)
  expect(pieces("The card is 3D. Look.")).toEqual(["The card is 3D.", "Look."]);
  expect(pieces("共 3.5 秒。好了。")).toEqual(["共 3.5 秒。", "好了。"]);
  // While the text arrives, a stop with nothing after it yet ends it.
  expect(cutSentences("Done. ", false).pieces).toEqual(["Done."]);
});

test("no piece is longer than 500 runes", () => {
  const long = `${"字".repeat(400)}，${"字".repeat(700)}`;
  const cut = cutSentences(long, false);
  expect(cut.pieces.map((p) => [...p].length)).toEqual([401, 500]);
  expect([...cut.rest].length).toBe(200);
  const whole = cutSentences(`${"a ".repeat(600)}end.`, true).pieces;
  expect(whole.every((p) => [...p].length <= 500)).toBe(true);
  expect(whole.join(" ").replace(/\s+/g, "")).toBe(`${"a".repeat(600)}end.`);
  expect(cutSentences("😀a".repeat(600), true).pieces[0]).toBe(
    "😀a".repeat(250),
  );
});

test("what of a reply is read: its first sentence, with a short second one", () => {
  // Not before the sentence is whole; of one sentence, that one.
  expect(headline("Hello", false)).toEqual([]);
  expect(headline("It costs 3.", false)).toEqual([]);
  expect(headline("Hello", true)).toEqual(["Hello"]);
  expect(headline("Hello there. More", false)).toEqual(["Hello there."]);
  expect(headline("Hello there. More", true)).toEqual(["Hello there.", "More"]);
  expect(headline("画布整理好了。还有一句。再一句。", false)).toEqual([
    "画布整理好了。",
  ]);
  expect(headline("画布整理好了。还有一句。再一句。", true)).toEqual([
    "画布整理好了。",
    "还有一句。",
  ]);
  // Pieces with nothing to say are passed over.
  expect(headline("……\n好了。", true)).toEqual(["好了。"]);
  expect(headline("", true)).toEqual([]);
  expect(headline("——。", true)).toEqual([]);
});

test("a start that says nothing by itself is read with the sentence after it", () => {
  // Not before that sentence is whole.
  expect(headline("好。我来搭一", false)).toEqual([]);
  expect(headline("好。我来搭一个视频卡片。", false)).toEqual([
    "好。我来搭一个视频卡片。",
  ]);
  expect(headline("好的。画布整理好了。还有一句。", true)).toEqual([
    "好的。画布整理好了。",
    "还有一句。",
  ]);
  expect(headline("Hello. More", false)).toEqual([]);
  expect(headline("OK. I added two cards. Look.", true)).toEqual([
    "OK. I added two cards.",
    "Look.",
  ]);
  // The number of a list and an abbreviation are no sentences.
  expect(headline("1. Add a card. Then go.", true)).toEqual([
    "1. Add a card.",
    "Then go.",
  ]);
  expect(headline("Dr. Li is in. OK", false)).toEqual(["Dr. Li is in."]);
  // All there is, is read as it is.
  expect(headline("好了。", true)).toEqual(["好了。"]);
  // A start that still arrives and is already too long is cut like any other.
  const long = `好。${"字".repeat(30)}，${"字".repeat(40)}`;
  expect(headline(long, false)).toEqual([`好。${"字".repeat(30)}，`]);
});

test("two sentences are read when they weigh at most 90, a CJK character 2", () => {
  const both = (first: string, second: string) =>
    headline(`${first} ${second}`, true).length === 2;
  // Latin: 45 + 45, and one more.
  expect(both(`${"a".repeat(44)}.`, `B${"b".repeat(43)}.`)).toBe(true);
  expect(both(`${"a".repeat(44)}.`, `B${"b".repeat(44)}.`)).toBe(false);
  // Chinese, Japanese and Korean: a character weighs two.
  for (const character of ["字", "ア", "の", "가"]) {
    const sentence = (n: number) => `${character.repeat(n)}。`;
    expect(both(sentence(22), sentence(22)), character).toBe(true);
    expect(both(sentence(22), sentence(23)), character).toBe(false);
  }
});

test("a very long first sentence is cut at a comma, and only that piece is read", () => {
  // (Over 90: a first sentence of 45 Chinese characters is the longest read.)
  const start = `${"字".repeat(30)}，`;
  const long = `${start}${"字".repeat(40)}。短。`;
  expect(headline(long, true)).toEqual([start]);
  // Already in the stream, before it has ended.
  expect(headline(long.slice(0, 50), false)).toEqual([start]);
  expect(headline(long.slice(0, 40), false)).toEqual([]);
  const words = `${"word ".repeat(40)}end. Short.`;
  const [piece, more] = headline(words, true);
  expect(piece).toBe("word ".repeat(18).trim());
  expect(more).toBeUndefined();
  // One of exactly 45 characters is read whole, one more is cut.
  expect(headline(`${"字".repeat(44)}。`, true)).toEqual([
    `${"字".repeat(44)}。`,
  ]);
  expect(headline(`${"字".repeat(45)}。`, true)).toEqual(["字".repeat(45)]);
});

function queue(
  over: {
    enabled?: () => boolean;
    /** How long a sound lasts, by its text; 1 s when not said. */
    seconds?: (text: string) => number;
    /** With a clock: the time is `time`, and a wait ends when `tick()` says. */
    clock?: boolean;
  } = {},
) {
  const waits: (() => void)[] = [];
  const clock = { time: 0 };
  const asked: string[] = [];
  const cancelled: string[] = [];
  const played: string[] = [];
  const stopped: string[] = [];
  const sounds: boolean[] = [];
  const errors: string[] = [];
  /** How long each wait that was asked for lasts. */
  const limits: number[] = [];
  const answers = new Map<
    string,
    { resolve(): void; reject(e: Error): void }
  >();
  let finish: (() => void) | undefined;
  let n = 0;
  const speech = createSpeechQueue({
    enabled: over.enabled ?? (() => true),
    synthesize: (_, text) => {
      asked.push(text);
      return new Promise<AssistSound>((resolve, reject) =>
        answers.set(text, {
          resolve: () =>
            resolve({ wav: text, seconds: over.seconds?.(text) ?? 1 }),
          reject,
        }),
      );
    },
    clock: over.clock
      ? {
          now: () => clock.time,
          wait: (ms) => (
            limits.push(ms),
            new Promise<void>((done) => waits.push(done))
          ),
        }
      : undefined,
    cancel: (id) => void cancelled.push(id),
    play: (sound, signal) => {
      played.push(sound.wav);
      return new Promise<void>((end) => {
        finish = end;
        signal.addEventListener("abort", () => {
          stopped.push(sound.wav);
          end();
        });
      });
    },
    silence: () => {},
    newID: () => `s${++n}`,
    onError: (e) => void errors.push((e as Error).message),
    onSound: (on) => void sounds.push(on),
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return {
    speech,
    /** The clock: set clock.time; tick() ends the waits that were asked for. */
    clock,
    async tick() {
      waits.splice(0).forEach((done) => done());
      await settle();
    },
    asked,
    cancelled,
    played,
    /** What was cut short. */
    stopped,
    sounds,
    errors,
    limits,
    async sound(text: string) {
      answers.get(text)!.resolve();
      await settle();
    },
    async fail(text: string) {
      answers.get(text)!.reject(new Error(`no ${text}`));
      await settle();
    },
    /** The sound that is playing ends. */
    async end() {
      finish!();
      await settle();
    },
  };
}

test("one thing is read and one waits; a newer one takes the waiting one's place", async () => {
  const q = queue();
  q.speech.begin();
  q.speech.say(["A."], 2);
  await q.sound("A.");
  expect(q.played).toEqual(["A."]);
  q.speech.say(["B."], 2);
  q.speech.say(["C."], 2);
  // The request of the one that was replaced is cancelled.
  expect(q.asked).toEqual(["A.", "B.", "C."]);
  expect(q.cancelled).toEqual(["s2"]);
  await q.sound("B.");
  expect(q.played).toEqual(["A."]);
  await q.sound("C.");
  expect(q.stopped).toEqual(["A."]);
  expect(q.played).toEqual(["A.", "C."]);
  await q.end();
  expect(q.speech.pending()).toBe(false);
});

test("a result cuts a playing opening only once its own sound is there", async () => {
  const q = queue();
  q.speech.say(["Opening."], 1);
  await q.sound("Opening.");
  q.speech.say(["Result."], 2);
  expect(q.played).toEqual(["Opening."]);
  expect(q.stopped).toEqual([]);
  await q.sound("Result.");
  expect(q.stopped).toEqual(["Opening."]);
  expect(q.played).toEqual(["Opening.", "Result."]);
  await q.end();
  expect(q.sounds).toEqual([true, false]);
});

test("an opening that arrives while something is read or waits is dropped", async () => {
  const q = queue();
  q.speech.say(["A."], 2);
  expect(q.speech.say(["O."], 1)).toBeUndefined();
  await q.sound("A.");
  expect(q.speech.say(["O."], 1)).toBeUndefined();
  expect(q.asked).toEqual(["A."]);
  await q.end();
  expect(q.speech.say(["O."], 1)).toBeDefined();
  expect(q.speech.say(["P."], 1)).toBeUndefined();
  expect(q.asked).toEqual(["A.", "O."]);
});

test("the second sentence of a result is fetched while the first is read, and follows it", async () => {
  const q = queue();
  q.speech.say(["One.", "Two."], 2);
  expect(q.asked).toEqual(["One."]);
  await q.sound("One.");
  expect(q.asked).toEqual(["One.", "Two."]);
  await q.sound("Two.");
  await q.end();
  expect(q.played).toEqual(["One.", "Two."]);
  expect(q.stopped).toEqual([]);
  // No blink of the sound mark between the two.
  expect(q.sounds).toEqual([true]);
  await q.end();
  expect(q.sounds).toEqual([true, false]);
  expect(q.speech.pending()).toBe(false);
});

test("a sentence added to an opening follows it; after it, it is read alone; a silenced one is left", async () => {
  const q = queue();
  const waiting = q.speech.say(["A."], 1)!;
  q.speech.follow(waiting, "B.");
  expect(q.asked).toEqual(["A."]);
  await q.sound("A.");
  await q.sound("B.");
  await q.end();
  expect(q.played).toEqual(["A.", "B."]);
  await q.end();
  const playing = q.speech.say(["C."], 1)!;
  await q.sound("C.");
  q.speech.follow(playing, "D.");
  expect(q.asked).toEqual(["A.", "B.", "C.", "D."]);
  await q.sound("D.");
  await q.end();
  await q.end();
  expect(q.played).toEqual(["A.", "B.", "C.", "D."]);
  // Read to its end: the rest is read by itself.
  q.speech.follow(playing, "E.");
  await q.sound("E.");
  expect(q.played.at(-1)).toBe("E.");
  await q.end();
  const silenced = q.speech.say(["F."], 1)!;
  q.speech.clear();
  q.speech.follow(silenced, "G.");
  expect(q.asked.at(-1)).toBe("F.");
});

test("whether something of an item was or is being read", async () => {
  const q = queue();
  const first = q.speech.say(["A."], 2)!;
  expect(q.speech.told(first)).toBe(true);
  q.speech.clear();
  expect(q.speech.told(first)).toBe(false);
  const second = q.speech.say(["B."], 2)!;
  await q.sound("B.");
  await q.end();
  expect(q.speech.told(second)).toBe(true);
  expect(q.speech.told(undefined)).toBe(false);
});

test("barge-in drops what waits and cancels what is being fetched", async () => {
  const q = queue();
  q.speech.say(["A.", "B."], 2);
  await q.sound("A.");
  q.speech.say(["C."], 2);
  q.speech.clear();
  expect(q.speech.pending()).toBe(false);
  expect(q.cancelled).toEqual(["s3", "s2"]);
  expect(q.stopped).toEqual(["A."]);
  expect(q.sounds).toEqual([true, false]);
  await q.sound("B.");
  await q.sound("C.");
  expect(q.played).toEqual(["A."]);
  q.speech.say(["After."], 2);
  await q.sound("After.");
  expect(q.played).toEqual(["A.", "After."]);
});

test("a sound that is there only after the barge-in is never played", async () => {
  const q = queue();
  q.speech.say(["A."], 2);
  q.speech.clear();
  expect(q.cancelled).toEqual(["s1"]);
  await q.sound("A.");
  expect(q.played).toEqual([]);
  expect(q.sounds).toEqual([]);
});

test("one failure is told; two in a row and the queue is quiet until the next turn", async () => {
  const q = queue();
  q.speech.begin();
  q.speech.say(["A.", "B."], 2);
  await q.fail("A.");
  q.speech.say(["C."], 2);
  expect(q.asked).toEqual(["A.", "C."]);
  await q.fail("C.");
  q.speech.say(["D."], 2);
  expect(q.errors).toEqual(["no A."]);
  expect(q.asked).toEqual(["A.", "C."]);
  q.speech.begin();
  q.speech.say(["E."], 2);
  expect(q.asked).toEqual(["A.", "C.", "E."]);
  // A failure after that is told again.
  await q.fail("E.");
  expect(q.errors).toEqual(["no A.", "no E."]);
});

test("a sound that arrives ends the row of failures", async () => {
  const q = queue();
  for (const text of ["A.", "B.", "C."]) {
    q.speech.say([text], 2);
    await q.fail(text);
    q.speech.say([`${text} again`], 2);
    await q.sound(`${text} again`);
    await q.end();
  }
  expect(q.errors).toEqual(["no A."]);
  expect(q.played).toEqual(["A. again", "B. again", "C. again"]);
});

test("the question after a failed opening is read, and so is one already appended to it", async () => {
  const q = queue();
  const lead = q.speech.say(["Let me ask."], 1)!;
  await q.fail("Let me ask.");
  q.speech.after(lead, ["Which one?"]);
  await q.sound("Which one?");
  expect(q.played).toEqual(["Which one?"]);

  const early = queue();
  const waiting = early.speech.say(["Let me ask."], 1)!;
  early.speech.after(waiting, ["Which one?"]);
  await early.fail("Let me ask.");
  await early.sound("Which one?");
  expect(early.played).toEqual(["Which one?"]);

  // Also a question the failed sentence held.
  const held = queue();
  const both = held.speech.say(["好的。你要横的还是竖的？"], 1)!;
  held.speech.after(both, ["你要横的还是竖的?"]);
  await held.fail("好的。你要横的还是竖的？");
  await held.sound("你要横的还是竖的?");
  expect(held.played).toEqual(["你要横的还是竖的?"]);
});

test("a question with nothing to lead it whose first sentence fails: the rest is said", async () => {
  const q = queue();
  q.speech.after(undefined, ["Two ratios.", "Which one?"]);
  await q.fail("Two ratios.");
  expect(q.asked).toEqual(["Two ratios.", "Which one?"]);
  await q.sound("Which one?");
  expect(q.played).toEqual(["Which one?"]);
});

test("a failure of the newer sentence does not cut the one being read", async () => {
  const q = queue();
  q.speech.say(["A."], 2);
  await q.sound("A.");
  q.speech.say(["B."], 2);
  await q.fail("B.");
  expect(q.errors).toEqual(["no B."]);
  expect(q.stopped).toEqual([]);
  expect(q.sounds).toEqual([true]);
  expect(q.speech.pending()).toBe(true);
  await q.end();
  expect(q.speech.pending()).toBe(false);
});

test("an opening whose sound is not there in 6 s is not read; a line about a failure has 15", async () => {
  const q = queue({ clock: true });
  const opening = q.speech.say(["Opening."], 1)!;
  expect(q.limits).toEqual([6000]);
  q.clock.time = 6000;
  await q.tick();
  expect(q.cancelled).toEqual(["s1"]);
  expect(q.speech.pending()).toBe(false);
  expect(q.speech.told(opening)).toBe(false);
  await q.sound("Opening.");
  expect(q.played).toEqual([]);
  expect(q.errors).toEqual([]);

  q.speech.say(["Failed."], 2, true);
  expect(q.limits).toEqual([6000, 15_000]);
  await q.tick();
  expect(q.speech.pending()).toBe(false);

  // What the person must hear has no limit.
  q.speech.say(["Result."], 2);
  expect(q.limits).toEqual([6000, 15_000]);
  // Nor does an opening that has started, or that carries the result now.
  await q.sound("Result.");
  await q.end();
  q.speech.say(["In time."], 1);
  await q.sound("In time.");
  await q.tick();
  expect(q.stopped).toEqual([]);
  await q.end();
  const result = q.speech.say(["The result."], 1)!;
  q.speech.follow(result, "And more.");
  await q.tick();
  await q.sound("The result.");
  expect(q.played.at(-1)).toBe("The result.");
});

test("a question behind an opening that is late is read by itself", async () => {
  const q = queue({ clock: true });
  const lead = q.speech.say(["Let me ask."], 1)!;
  q.speech.after(lead, ["Which one?"]);
  await q.tick();
  expect(q.asked).toEqual(["Let me ask.", "Which one?"]);
  await q.sound("Which one?");
  expect(q.played).toEqual(["Which one?"]);
});

test("a question its lead holds is read once, punctuation and spaces aside", async () => {
  for (const [said, asked] of [
    ["好的。你要横的还是竖的？", "你要横的还是竖的?"],
    ["Which one ?", "which one?"],
    ["Say which one, please.", "Which one?"],
    // A short question, as the end of a sentence or all of one.
    ["好的。哪一张？", "哪一张？"],
    ["好的。可以吗？", "可以吗?"],
    ["Okay. Which?", "Which?"],
    ["好的，哪一张？", "哪一张？"],
  ]) {
    // While it is read, and once it has been.
    for (const read of [false, true]) {
      const q = queue();
      const lead = q.speech.say([said], 1)!;
      await q.sound(said);
      if (read) await q.end();
      q.speech.after(lead, [asked]);
      if (!read) await q.end();
      expect(q.asked, `${said} ${read}`).toEqual([said]);
    }
  }
  // A short question that a sentence only holds, or ends with, is still asked.
  for (const [said, asked] of [
    ["I will delete two cards.", "Delete?"],
    ["I will delete.", "Delete?"],
    ["先看看要删哪一张。", "哪一张？"],
  ]) {
    const other = queue();
    const lead = other.speech.say([said], 1)!;
    await other.sound(said);
    other.speech.after(lead, [asked]);
    expect(other.asked, said).toEqual([said, asked]);
  }
  // Stopped before it was through, the question is said.
  const q = queue();
  const lead = q.speech.say(["好的。要横的吗？"], 1)!;
  await q.sound("好的。要横的吗？");
  q.speech.clear();
  q.speech.after(lead, ["要横的吗？"]);
  expect(q.asked).toEqual(["好的。要横的吗？", "要横的吗？"]);
});

test("a replaced waiting sentence leaves no mark of a sound behind", async () => {
  const q = queue({ clock: true, seconds: () => 2 });
  q.speech.say(["One.", "Two."], 2);
  await q.sound("One.");
  await q.sound("Two.");
  q.clock.time = 1000;
  q.speech.say(["Newer."], 2);
  await q.sound("Newer.");
  // Replaced while it waited for the end of the sentence: what is read goes on.
  q.speech.say(["Newest."], 2);
  await q.end();
  expect(q.played).toEqual(["One.", "Two."]);
  expect(q.sounds).toEqual([true]);
  await q.end();
  expect(q.sounds).toEqual([true, false]);
});

test("a second sentence that fails is told when its turn comes", async () => {
  const q = queue();
  q.speech.say(["A.", "B."], 2);
  await q.sound("A.");
  await q.fail("B.");
  expect(q.errors).toEqual([]);
  await q.end();
  expect(q.errors).toEqual(["no B."]);
  expect(q.speech.pending()).toBe(false);
});

test("a sentence that is nearly at its end is let end, and the newer one follows it", async () => {
  const q = queue({ clock: true, seconds: () => 4 });
  q.speech.say(["Opening."], 1);
  await q.sound("Opening.");
  // 1.5 s of the 4 are left when the result's sound is there.
  q.clock.time = 2500;
  q.speech.say(["Result."], 2);
  await q.sound("Result.");
  expect(q.stopped).toEqual([]);
  expect(q.played).toEqual(["Opening."]);
  expect(q.speech.pending()).toBe(true);
  await q.end();
  expect(q.played).toEqual(["Opening.", "Result."]);
  expect(q.stopped).toEqual([]);
  // (No blink of the sound mark between the two.)
  expect(q.sounds).toEqual([true]);
  await q.end();
  expect(q.sounds).toEqual([true, false]);
});

test("a sentence with more than that left is cut as before", async () => {
  const q = queue({ clock: true, seconds: () => 4 });
  q.speech.say(["Opening."], 1);
  await q.sound("Opening.");
  q.clock.time = 2400;
  q.speech.say(["Result."], 2);
  await q.sound("Result.");
  expect(q.stopped).toEqual(["Opening."]);
  expect(q.played).toEqual(["Opening.", "Result."]);
});

test("of what is let end, no further sentence is read", async () => {
  const q = queue({ clock: true, seconds: () => 2 });
  q.speech.say(["One.", "Two."], 2);
  await q.sound("One.");
  await q.sound("Two.");
  q.clock.time = 1000;
  q.speech.say(["Newer."], 2);
  await q.sound("Newer.");
  expect(q.stopped).toEqual([]);
  await q.end();
  expect(q.played).toEqual(["One.", "Newer."]);
});

test("a sound that does not end when it should is cut after the wait", async () => {
  const q = queue({ clock: true, seconds: () => 2 });
  q.speech.say(["Stuck."], 1);
  await q.sound("Stuck.");
  q.clock.time = 1900;
  q.speech.say(["Result."], 2);
  await q.sound("Result.");
  expect(q.stopped).toEqual([]);
  await q.tick();
  expect(q.stopped).toEqual(["Stuck."]);
  expect(q.played).toEqual(["Stuck.", "Result."]);
});

test("a barge-in does not wait for the end of a sentence", async () => {
  const q = queue({ clock: true, seconds: () => 2 });
  q.speech.say(["Opening."], 1);
  await q.sound("Opening.");
  q.clock.time = 1900;
  q.speech.say(["Result."], 2);
  await q.sound("Result.");
  q.speech.clear();
  expect(q.stopped).toEqual(["Opening."]);
  await q.tick();
  expect(q.played).toEqual(["Opening."]);
  expect(q.speech.pending()).toBe(false);
});

test("a question follows what leads to it without a cut, and is said alone otherwise", async () => {
  const q = queue();
  const lead = q.speech.say(["Let me ask."], 1)!;
  await q.sound("Let me ask.");
  q.speech.after(lead, ["Which one?", "A or B?"]);
  // Fetched while the lead is read, and nothing is cut.
  expect(q.asked).toEqual(["Let me ask.", "Which one?"]);
  await q.sound("Which one?");
  await q.end();
  expect(q.played).toEqual(["Let me ask.", "Which one?"]);
  await q.sound("A or B?");
  await q.end();
  await q.end();
  expect(q.played).toEqual(["Let me ask.", "Which one?", "A or B?"]);
  expect(q.stopped).toEqual([]);
  // The lead has been read to its end: the question is what must be heard.
  q.speech.after(lead, ["Again?"]);
  await q.sound("Again?");
  expect(q.played.at(-1)).toBe("Again?");
  // With no lead, it cuts what is read.
  q.speech.after(undefined, ["And now?"]);
  await q.sound("And now?");
  expect(q.stopped).toEqual(["Again?"]);
  expect(q.played.at(-1)).toBe("And now?");
});

test("a question that its lead already says is not said twice", async () => {
  const q = queue();
  const lead = q.speech.say(["Which one?"], 1)!;
  q.speech.after(lead, ["Which one?"]);
  await q.sound("Which one?");
  await q.end();
  expect(q.asked).toEqual(["Which one?"]);
  expect(q.speech.pending()).toBe(false);
});

test("a quiet line that cannot be read is left out: no failure is told, and speech goes on", async () => {
  const q = queue();
  q.speech.begin();
  q.speech.say(["Something went wrong."], 2, true);
  await q.fail("Something went wrong.");
  expect(q.errors).toEqual([]);
  expect(q.speech.pending()).toBe(false);
  // It was not given up for the turn.
  q.speech.say(["Next."], 2);
  await q.sound("Next.");
  expect(q.played).toEqual(["Next."]);
  // What is being read is left alone by a quiet line that fails.
  q.speech.say(["Quiet."], 2, true);
  await q.fail("Quiet.");
  expect(q.stopped).toEqual([]);
  expect(q.sounds.at(-1)).toBe(true);
});

test("a sentence that is kept has no time limit, and its words are said should it fail", async () => {
  const q = queue({ clock: true });
  const opening = q.speech.say(["Let me open it."], 1)!;
  q.speech.keep(opening, ["Please confirm."]);
  await q.tick();
  expect(q.speech.pending()).toBe(true);
  await q.fail("Let me open it.");
  await q.sound("Please confirm.");
  expect(q.played).toEqual(["Please confirm."]);
  await q.end();
  // Heard, there is nothing more to say for it.
  const heard = q.speech.say(["Look."], 2)!;
  await q.sound("Look.");
  await q.end();
  q.speech.keep(heard, ["Please confirm."]);
  expect(q.speech.pending()).toBe(false);
});

test("nothing is asked for while reading is off", () => {
  let on = false;
  const q = queue({ enabled: () => on });
  expect(q.speech.say(["A."], 2)).toBeUndefined();
  expect(q.speech.say(["B."], 1)).toBeUndefined();
  expect(q.asked).toEqual([]);
  on = true;
  q.speech.say(["C."], 2);
  expect(q.asked).toEqual(["C."]);
});

test("sounds that are never words, alone or among interjections", () => {
  for (const noise of [
    "",
    "。",
    "…",
    "嘶",
    "嘶……",
    "咳咳咳。",
    "嗯，咳",
    "呼",
    "啧啧",
    "Ahem.",
    "uh, huh?",
    "Phew!",
    "khụ khụ",
    "Haiz…",
    "ゴホンゴホン",
    "はあ。",
    "콜록콜록",
    "에헴",
  ])
    expect(isNoise(noise), noise).toBe(true);
  for (const words of [
    "嗯",
    "uh",
    "1",
    "好",
    "呵呵好",
    "cough syrup",
    "咳，加一张卡片",
    "停止",
  ])
    expect(isNoise(words), words).toBe(false);
  // (A long run that is not one must still be seen as that at once.)
  expect(isNoise(`${"咳".repeat(60)}药`)).toBe(false);
});

test("a plain yes: one to three words of assent and interjections", () => {
  for (const yes of [
    "确认",
    "确定。",
    "好",
    "好的，生成吧",
    "好的生成吧",
    "嗯 好",
    "是的",
    "对对对",
    "OK",
    "没问题！",
    "Yes.",
    "Yeah, go ahead.",
    "Um, okay.",
    "Please do",
    "Vâng.",
    "Đồng ý, tạo đi",
    "Được rồi",
    "はい、お願いします。",
    "はいどうぞ",
    "네, 생성해 주세요.",
    "좋아요",
    "可以的",
    "确认吧。",
    "行吧",
    "好呀",
    "Yes, please.",
    "Please.",
  ])
    expect(isYes(yes), yes).toBe(true);
  for (const words of [
    "",
    "嗯",
    "不要",
    "不好",
    "好的，把时长改成八秒",
    "可以吗",
    "好好好好",
    "no",
    "yes but make it shorter",
    "going",
    "okay then what",
    "いいえ",
    "네가 해",
    "không",
  ])
    expect(isYes(words), words).toBe(false);
});

test("a sentence of hers that asks for the click itself, in five languages", () => {
  for (const asks of [
    "要生成一段十秒的视频，请确认。",
    "这是一次付费请求，请你点一下生成。",
    "One paid request: please confirm.",
    "Click Generate when you are ready.",
    "Bạn hãy xác nhận để tạo video này.",
    "生成してよいか確認してください。",
    "생성할지 확인해 주세요.",
  ])
    expect(asksForClick(asks), asks).toBe(true);
  for (const tells of [
    "卡片改好了，还是 16:9、10 秒，不写旁白。",
    "The card is ready: ten seconds, one paid request.",
    "",
  ])
    expect(asksForClick(tells), tells).toBe(false);
});

test("a spoken interjection, once or again, in five languages", () => {
  for (const noise of [
    "嗯嗯。",
    "嗯，啊",
    "喂！",
    "Uh uh.",
    "Um...",
    "Hmm",
    "Mm-hm",
    "えー、あの…",
    "うーん",
    "えーえー",
    "음.",
    "어어",
    "Ừ.",
    "ờ ờ",
    "À!",
  ])
    expect(isFiller(noise), noise).toBe(true);
  for (const words of [
    "",
    "。",
    "喂，帮我加一张卡片",
    "嗯好的",
    "啊哈哈",
    "um make it red",
    "uhuh",
    "oh no",
    "あのカード",
    "음악",
    "à mà thôi",
    "停止",
  ])
    expect(isFiller(words), words).toBe(false);
});
