// 历史对话 (0.9.21) without a window: reading a kept list back (kept.ts), and the
// keeper that writes the panel's conversation, lists and reopens what was kept
// (chats.ts) with a store of the test's own.
import { expect, test } from "@playwright/test";
import {
  createChatKeeper,
  flushChats,
  type ChatStore,
  type ChatSummary,
  type ChatToKeep,
} from "../src/assist/chats";
import {
  ASSIST_LIMITS,
  type AssistItem,
  type AssistSession,
  type AssistState,
} from "../src/assist/contract";
import {
  CHAT_TITLE_RUNES,
  chatCount,
  chatTitle,
  keptItems,
  wordsOf,
} from "../src/assist/kept";
import { historyProblem } from "../src/assist/turns";

const user = (id: string, text: string): AssistItem => ({
  kind: "user",
  id,
  text,
});
const says = (id: string, text: string): AssistItem => ({
  kind: "assistant",
  id,
  text,
});
const asked = (
  id: string,
  question: string,
  answer?: string,
  purpose: "ask" | "approve" = "ask",
): AssistItem => ({
  kind: "question",
  id,
  question,
  options: ["甲", "乙"],
  purpose,
  ...(answer === undefined
    ? { state: "dropped" }
    : { state: "answered", answer }),
});

test("a kept list is read back whole where it can be, and nothing in it is under way", () => {
  expect(keptItems(null)).toEqual([]);
  expect(keptItems({ kind: "user" })).toEqual([]);
  const read = keptItems([
    null,
    "words",
    [1],
    { kind: "someday", text: "?" },
    { kind: "user", id: "a", text: "   " },
    { kind: "user", id: "b", text: 7 },
    { kind: "user", id: "c", text: "开始", spoken: "yes" },
    { kind: "assistant", id: "d", text: "好", streaming: true },
    { kind: "action", id: "e", label: "" },
    {
      kind: "action",
      id: "f",
      tool: 3,
      label: "整理画布",
      state: "running",
      cards: ["k1", 2],
    },
    { kind: "action", id: "g", label: "确认", state: "refused", cards: "k" },
    { kind: "question", id: "h", question: "继续吗？", state: "open" },
    { kind: "question", id: "i", question: "" },
    { kind: "note", id: "j", text: "停了", tone: "loud" },
    { kind: "user", id: "k", text: "长".repeat(ASSIST_LIMITS.message + 50) },
  ]);
  expect(read.map((i) => i.kind)).toEqual([
    "user",
    "assistant",
    "action",
    "action",
    "question",
    "note",
    "user",
  ]);
  expect(read[0]).toEqual({ kind: "user", id: "k7", text: "开始" });
  expect(read[1]).toEqual({ kind: "assistant", id: "k8", text: "好" });
  // An act that was running was cut off: stopped, not failed.
  expect(read[2]).toEqual({
    kind: "action",
    id: "k10",
    tool: "",
    label: "整理画布",
    state: "stopped",
    cards: ["k1"],
  });
  expect(read[3]).toMatchObject({ state: "refused" });
  expect(read[3]).not.toHaveProperty("cards");
  // An open question was dropped.
  expect(read[4]).toEqual({
    kind: "question",
    id: "k12",
    question: "继续吗？",
    options: [],
    purpose: "ask",
    state: "dropped",
  });
  expect(read[5]).toMatchObject({ tone: "info" });
  const long = read[6] as Extract<AssistItem, { kind: "user" }>;
  expect([...long.text]).toHaveLength(ASSIST_LIMITS.message);
});

test("how an act went is read back as it was; what is not known reads as failed", () => {
  const read = keptItems(
    ["done", "failed", "refused", "stopped", "running", "someday", 3].map(
      (state) => ({ kind: "action", label: "整理画布", state }),
    ),
  );
  expect(read.map((i) => i.kind === "action" && i.state)).toEqual([
    "done",
    "failed",
    "refused",
    "stopped",
    "stopped",
    "failed",
    "failed",
  ]);
});

test("a row whose label says how it went is read back so, and only then", () => {
  const read = keptItems([
    {
      kind: "action",
      label: "没有请求生成：视频卡片 1",
      state: "failed",
      plain: true,
    },
    { kind: "action", label: "整理画布", state: "failed" },
    { kind: "action", label: "整理画布", state: "failed", plain: "yes" },
  ]);
  expect(read.map((i) => i.kind === "action" && i.plain)).toEqual([
    true,
    undefined,
    undefined,
  ]);
});

test("going on starts from the words alone, in a history the Go side takes", () => {
  const items: AssistItem[] = [
    says("a0", "还没人说话时的话"),
    user("u1", "搭一条画布"),
    says("a1", "先看一下。"),
    { kind: "action", id: "t1", tool: "arrange", label: "整理", state: "done" },
    { kind: "note", id: "n1", text: "提示", tone: "info" },
    says("a2", "好了。"),
    asked("q1", "画风？", "水彩"),
    says("a3", "用水彩。"),
    asked("q2", "删掉吗？", "甲", "approve"),
    asked("q3", "几个镜头？"),
    // Typed: the answer also stands as the person's message after the question.
    asked("q4", "多长？", "一分钟"),
    user("u2", " 一分钟 "),
    says("a4", "记下了。"),
  ];
  const turns = wordsOf(items);
  const text = (t: string) => ({ type: "text", text: t });
  expect(turns).toEqual([
    { role: "user", text: "搭一条画布" },
    {
      role: "assistant",
      blocks: [text("先看一下。"), text("好了。"), text("画风？")],
    },
    { role: "user", text: "水彩" },
    { role: "assistant", blocks: [text("用水彩。"), text("多长？")] },
    { role: "user", text: " 一分钟 " },
    { role: "assistant", blocks: [text("记下了。")] },
  ]);
  expect(historyProblem([...turns, { role: "user", text: "接着做" }])).toBe("");
  expect(wordsOf([says("a", "只有助手")])).toEqual([]);
  // A very long one is within the limits of a step, from a message of the person.
  const long = Array.from({ length: 60 }, (_, i) => [
    user(`u${i}`, `第 ${i} 条`),
    says(`a${i}`, "好"),
  ]).flat();
  const cut = wordsOf(long);
  expect(cut.length).toBeLessThanOrEqual(ASSIST_LIMITS.turns);
  expect(cut[0].role).toBe("user");
});

test("a conversation is listed under the person's first words, on one line", () => {
  expect(chatTitle([says("a", "你好")])).toBe("");
  expect(chatTitle([user("u", "  帮我\n\n整理  一下 ")])).toBe(
    "帮我 整理 一下",
  );
  const long = chatTitle([user("u", "长".repeat(200))]);
  expect([...long]).toHaveLength(CHAT_TITLE_RUNES);
  expect(long.endsWith("…")).toBe(true);
  expect(
    chatCount([user("u", "a"), says("a", "b"), asked("q", "c", "d")]),
  ).toBe(2);
});

// ---- the keeper --------------------------------------------------------------

/** The list of a session, moved by hand. */
function fakeSession() {
  const listeners = new Set<() => void>();
  let items: AssistItem[] = [];
  let resets = 0;
  let n = 0;
  const set = (next: AssistItem[]) => {
    items = next;
    for (const l of [...listeners]) l();
  };
  const session = {
    getState: () => ({ items }) as AssistState,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    reset() {
      resets++;
      set([]);
    },
    restore(kept: AssistItem[]) {
      set(kept.map((item) => ({ ...item, id: `r${++n}` })));
    },
  } as unknown as AssistSession;
  return {
    session,
    say: (...more: AssistItem[]) => set([...items, ...more]),
    items: () => items,
    resets: () => resets,
    /** A change of the state that leaves the list as it is. */
    stir: () => set(items),
  };
}

function fakeStore() {
  const kept = new Map<string, ChatToKeep>();
  const saves: ChatToKeep[] = [];
  const fail = { save: 0, remove: 0 };
  /** What the keeper told about something waiting to be written. */
  const waits: boolean[] = [];
  let slow: Promise<void> | undefined;
  let release = () => {};
  /** The writes from here on wait for release(). */
  const hold = () => {
    slow = new Promise<void>((done) => (release = done));
  };
  let ids = 0;
  const summary = (chat: ChatToKeep): ChatSummary => ({
    id: chat.id,
    title: chat.title,
    count: chat.count,
    createdAt: "",
    updatedAt: "",
  });
  const store: ChatStore = {
    list: async () => [...kept.values()].map(summary),
    load: async (_, id) => {
      const chat = kept.get(id);
      if (!chat) throw new Error("gone");
      return chat.items;
    },
    pending: (on) => void waits.push(on),
    save: async (chat) => {
      await slow;
      saves.push(chat);
      if (fail.save-- > 0) throw new Error("disk full");
      const id = chat.id || `c${++ids}`;
      kept.set(id, { ...chat, id });
      return summary({ ...chat, id });
    },
    remove: async (_, id) => {
      if (fail.remove-- > 0) throw new Error("locked");
      kept.delete(id);
    },
  };
  const texts = (id: string) =>
    (JSON.parse(kept.get(id)!.items) as { text: string }[]).map((i) => i.text);
  return {
    store,
    kept,
    saves,
    fail,
    texts,
    waits,
    hold,
    release: () => release(),
  };
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

function keeping(delay = 10) {
  const s = fakeSession();
  const f = fakeStore();
  const keeper = createChatKeeper({
    canvasID: "canvas",
    session: s.session,
    store: f.store,
    delay,
    longest: delay * 4,
  });
  return { ...s, ...f, keeper };
}

test("a change is written a moment later, and the next goes to the same record", async () => {
  const k = keeping();
  let told = 0;
  k.keeper.subscribe(() => told++);
  // Nothing of the person yet: nothing to list it under.
  k.say(says("a0", "你好"));
  await wait(40);
  expect(k.saves).toEqual([]);
  k.say(user("u1", "开始"));
  k.say(says("a1", "好"));
  expect(k.saves).toEqual([]);
  await wait(40);
  expect(k.saves).toHaveLength(1);
  expect(k.saves[0]).toMatchObject({
    id: "",
    canvasID: "canvas",
    title: "开始",
    count: 3,
  });
  expect(k.keeper.current()).toBe("c1");
  expect(told).toBe(1);
  k.say(says("a2", "做完了"));
  await wait(40);
  expect(k.saves.map((c) => c.id)).toEqual(["", "c1"]);
  // What leaves the list as it is writes nothing.
  k.stir();
  await wait(40);
  expect(k.saves).toHaveLength(2);
});

test("changes that never pause are written all the same", async () => {
  const k = keeping(30);
  k.say(user("u1", "开始"));
  for (let i = 0; i < 20; i++) {
    await wait(10);
    k.say(says(`a${i}`, "…"));
  }
  expect(k.saves.length).toBeGreaterThan(0);
  k.keeper.dispose();
});

test("新对话 writes what waited and starts another; opening one writes nothing back", async () => {
  const k = keeping(1000);
  k.say(user("u1", "第一段"), says("a1", "好"));
  k.session.reset();
  expect(k.keeper.current()).toBe("");
  k.say(user("u2", "第二段"));
  // The list has what is in the panel, written first.
  expect((await k.keeper.list()).map((c) => c.title)).toEqual([
    "第一段",
    "第二段",
  ]);
  expect(k.keeper.current()).toBe("c2");
  const written = k.saves.length;
  k.say(says("a2", "等一下"));
  expect(await k.keeper.open("c1")).toBe(true);
  // The one in the panel is not shown anew.
  expect(await k.keeper.open("c1")).toBe(false);
  // What had not been written yet went to the one that was left.
  expect(k.texts("c2")).toEqual(["第二段", "等一下"]);
  expect(k.keeper.current()).toBe("c1");
  expect(k.items().map((i) => i.id)).toEqual(["r1", "r2"]);
  await wait(20);
  await k.keeper.list();
  expect(k.saves).toHaveLength(written + 1);
  // Going on with it keeps the one record.
  k.say(user("u3", "接着做"));
  await k.keeper.list();
  expect(k.saves.at(-1)).toMatchObject({ id: "c1", count: 3 });
  expect(k.kept.size).toBe(2);
});

test("forgetting the one in the panel empties the panel; another leaves it alone", async () => {
  const k = keeping(1000);
  k.say(user("u1", "第一段"));
  k.session.reset();
  k.say(user("u2", "第二段"));
  await k.keeper.list();
  await k.keeper.remove("c1");
  expect([...k.kept.keys()]).toEqual(["c2"]);
  expect(k.resets()).toBe(1);
  // With a change still waiting: it must not come back.
  k.say(says("a2", "好"));
  await k.keeper.remove("c2");
  expect(k.resets()).toBe(2);
  expect(k.items()).toEqual([]);
  expect(k.keeper.current()).toBe("");
  await wait(20);
  expect(await k.keeper.list()).toEqual([]);
  k.say(user("u3", "新的"));
  expect((await k.keeper.list()).map((c) => c.id)).toEqual(["c3"]);
});

test("a failed write is let go and the next one is whole; a failed removal keeps it", async () => {
  const k = keeping();
  k.fail.save = 1;
  k.say(user("u1", "开始"));
  await wait(40);
  expect(k.kept.size).toBe(0);
  expect(k.keeper.current()).toBe("");
  k.say(says("a1", "好"));
  await wait(40);
  expect(k.texts("c1")).toEqual(["开始", "好"]);
  k.fail.remove = 1;
  await expect(k.keeper.remove("c1")).rejects.toThrow("locked");
  expect(k.resets()).toBe(0);
  k.say(says("a2", "还在"));
  await wait(40);
  expect(k.texts("c1")).toEqual(["开始", "好", "还在"]);
  expect(k.keeper.current()).toBe("c1");
});

test("a record that cannot be read leaves the panel as it is, and 新对话 overtakes an open", async () => {
  const k = keeping(1000);
  k.say(user("u1", "第一段"));
  k.session.reset();
  k.say(user("u2", "第二段"));
  await k.keeper.list();
  k.kept.set("bad", { ...k.kept.get("c1")!, id: "bad", items: "[{}]" });
  await expect(k.keeper.open("bad")).rejects.toThrow();
  await expect(k.keeper.open("nowhere")).rejects.toThrow("gone");
  expect(k.keeper.current()).toBe("c2");
  expect(k.items().map((i) => i.kind)).toEqual(["user"]);
  const late = k.keeper.open("c1");
  k.session.reset();
  expect(await late).toBe(false);
  expect(k.items()).toEqual([]);
  expect(k.keeper.current()).toBe("");
  // One that is let go shows nothing either, whatever was done meanwhile.
  const dropped = k.keeper.open("c1");
  k.keeper.cancelOpen();
  k.say(user("u3", "不等了"));
  expect(await dropped).toBe(false);
  expect(k.items().map((i) => i.id)).toEqual(["u3"]);
  expect(k.keeper.current()).toBe("");
});

test("leaving the canvas writes what waits, and nothing after", async () => {
  const k = keeping(1000);
  k.say(user("u1", "开始"));
  k.keeper.dispose();
  k.say(says("a1", "之后"));
  await wait(20);
  expect(k.texts("c1")).toEqual(["开始"]);
  expect(k.saves).toHaveLength(1);
});

test("the program is told while something waits to be written, and until it is", async () => {
  // (What the cases before left waiting is written first.)
  await flushChats();
  const k = keeping(1000);
  // How things stand is said as the keeper begins.
  expect(k.waits).toEqual([false]);
  // Nothing of the person yet: nothing would be written.
  k.say(says("a0", "你好"));
  expect(k.waits).toEqual([false]);
  k.say(user("u1", "开始"));
  k.say(says("a1", "好"));
  expect(k.waits).toEqual([false, true]);
  // Told to write now; under way is still waiting.
  k.hold();
  const written = flushChats();
  await wait(5);
  expect(k.waits).toEqual([false, true]);
  k.release();
  await written;
  expect(k.waits).toEqual([false, true, false]);
  expect(k.texts("c1")).toEqual(["你好", "开始", "好"]);
  // Nothing waits: nothing more is said.
  k.stir();
  await flushChats();
  expect(k.waits).toEqual([false, true, false]);
  // A canvas that was left is waited for until its write is done.
  k.hold();
  k.say(says("a2", "再见"));
  k.keeper.dispose();
  expect(k.waits).toEqual([false, true, false, true]);
  const left = flushChats();
  k.release();
  await left;
  expect(k.waits).toEqual([false, true, false, true, false]);
  expect(k.texts("c1").at(-1)).toBe("再见");
});

test("a write that fails is not waited for, nor one of a conversation that is forgotten", async () => {
  await flushChats();
  const k = keeping(1000);
  k.fail.save = 1;
  k.say(user("u1", "开始"));
  await flushChats();
  expect(k.waits).toEqual([false, true, false]);
  k.say(says("a1", "好"));
  await flushChats();
  expect(k.waits).toEqual([false, true, false, true, false]);
  // Deleted with a change still waiting: there is nothing left to write.
  k.say(says("a2", "还在"));
  await k.keeper.remove("c1");
  expect(k.waits).toEqual([false, true, false, true, false, true, false]);
  k.keeper.dispose();
});
