// The history rules of the assistant's conversation and its trimming, the local
// words in five languages, and the sentence cutting of what is read aloud
// (0.9.18).
import { expect, test } from "@playwright/test";
import {
  localCommand,
  plainWords,
  type LocalCommand,
} from "../src/assist/commands";
import type { AssistSound, AssistTurn } from "../src/assist/contract";
import { createSpeechQueue, cutSentences } from "../src/assist/speechQueue";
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
  expect(cutSentences("Wait... what?!\n。”", true).pieces).toEqual([
    "Wait...",
    "what?!",
  ]);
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

function queue(over: { enabled?: () => boolean } = {}) {
  const asked: string[] = [];
  const cancelled: string[] = [];
  const played: string[] = [];
  const errors: string[] = [];
  const answers = new Map<
    string,
    { resolve(): void; reject(e: Error): void }
  >();
  const ends: (() => void)[] = [];
  let n = 0;
  const speech = createSpeechQueue({
    enabled: over.enabled ?? (() => true),
    synthesize: (_, text) => {
      asked.push(text);
      return new Promise<AssistSound>((resolve, reject) =>
        answers.set(text, {
          resolve: () => resolve({ wav: text, seconds: 1 }),
          reject,
        }),
      );
    },
    cancel: (id) => void cancelled.push(id),
    play: (sound, signal) => {
      played.push(sound.wav);
      return new Promise<void>((end) => {
        ends.push(end);
        signal.addEventListener("abort", () => end());
      });
    },
    silence: () => {},
    newID: () => `s${++n}`,
    onError: (e) => void errors.push((e as Error).message),
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return {
    speech,
    asked,
    cancelled,
    played,
    errors,
    async sound(text: string) {
      answers.get(text)!.resolve();
      await settle();
    },
    async fail(text: string) {
      answers.get(text)!.reject(new Error(`no ${text}`));
      await settle();
    },
    async end() {
      ends.shift()!();
      await settle();
    },
  };
}

test("one is read at a time, in order, the next fetched meanwhile", async () => {
  const q = queue();
  q.speech.begin();
  q.speech.stream("A. B. C. ");
  expect(q.asked).toEqual(["A."]);
  await q.sound("A.");
  expect(q.played).toEqual(["A."]);
  expect(q.asked).toEqual(["A.", "B."]);
  await q.sound("B.");
  expect(q.played).toEqual(["A."]);
  await q.end();
  expect(q.played).toEqual(["A.", "B."]);
  await q.end();
  await q.sound("C.");
  await q.end();
  expect(q.played).toEqual(["A.", "B.", "C."]);
  expect(q.speech.pending()).toBe(false);
  q.speech.say("D.");
  expect(q.asked).toContain("D.");
});

test("the whole reply counts: the rest of it, or all of it", async () => {
  const q = queue();
  q.speech.newReply();
  q.speech.stream("One. Tw");
  q.speech.finish("One. Two and a half.");
  await q.sound("One.");
  await q.end();
  await q.sound("Two and a half.");
  await q.end();
  // No piece came (a service that does not stream).
  q.speech.newReply();
  q.speech.finish("Three. Four.");
  await q.sound("Three.");
  await q.end();
  await q.sound("Four.");
  await q.end();
  expect(q.played).toEqual(["One.", "Two and a half.", "Three.", "Four."]);
});

test("barge-in drops what waits and cancels what is being fetched", async () => {
  const q = queue();
  q.speech.say("A. B. C. ");
  await q.sound("A.");
  q.speech.clear();
  expect(q.speech.pending()).toBe(false);
  expect(q.cancelled).toEqual(["s2"]);
  await q.sound("B.");
  expect(q.played).toEqual(["A."]);
  q.speech.say("After.");
  await q.sound("After.");
  expect(q.played).toEqual(["A.", "After."]);
});

test("a failure is told once, then quiet until the next turn", async () => {
  const q = queue();
  q.speech.begin();
  q.speech.say("A. B. ");
  await q.fail("A.");
  q.speech.say("C.");
  expect(q.errors).toEqual(["no A."]);
  expect(q.asked).toEqual(["A."]);
  q.speech.begin();
  q.speech.say("D.");
  expect(q.asked).toEqual(["A.", "D."]);
});

test("nothing is asked for while reading is off", () => {
  let on = false;
  const q = queue({ enabled: () => on });
  q.speech.say("A.");
  q.speech.stream("B. ");
  expect(q.asked).toEqual([]);
  on = true;
  q.speech.finish("B. C.");
  expect(q.asked).toEqual(["C."]);
});
