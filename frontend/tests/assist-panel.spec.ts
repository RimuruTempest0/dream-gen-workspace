// 画布 desktop QA (0.9.18): the 「AI 协作」 panel and the drawn pointer. The panel
// is driven by a scripted stand-in for the conversation (assist-fake-session.ts);
// the only service is a local one that knows no language model (404) and reads
// nothing but silence, so nothing is paid.
import {
  test,
  expect,
  chromium,
  type Browser,
  type CDPSession,
  type Page,
  type Locator,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { installFakeSession, type FakeWindow } from "./assist-fake-session";
import { callsSettled, motionSettled } from "./settle";
import { glideMs } from "../src/assist/panelLogic";

test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const shots = process.env.CANVAS_SHOTS;
let browser: Browser, page: Page, screen: CDPSession;
let server: http.Server;
let port = 0;
/** The language model's requests while they are left unanswered (null: every
 * request is answered 404 at once). */
let unanswered: http.ServerResponse[] | null = null;
let canvasID = "";
let assets: { id: string }[] = [];
let lineA = "";
let lineB = "";
const problems: string[] = [];
/** What the program asked to have read. */
const spoken: string[] = [];
/** A tenth of a second of silence: 16-bit mono at 16 kHz. */
const silentWav = (() => {
  const file = Buffer.alloc(44 + 3200);
  file.write("RIFF", 0);
  file.writeUInt32LE(file.length - 8, 4);
  file.write("WAVEfmt ", 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(16000, 24);
  file.writeUInt32LE(32000, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write("data", 36);
  file.writeUInt32LE(3200, 40);
  return file;
})();

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
async function shot(name: string) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.waitForTimeout(450);
  // (A glide may still be under way; the breath and the loops are not waited for.)
  await motionSettled(page);
  await page.screenshot({ path: path.join(shots, `assist-${name}.png`) });
}
const resize = (width: number, height: number) =>
  screen.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });

const panel = () => page.locator(".assist-panel");
const toggle = () => page.locator("[data-assist-toggle]");
/** The keys that keep the once-only lines away: that chats are kept, and that
 * frames of a video are sent. */
const TOLD = "assist-history-told";
const FRAMES_TOLD = "assist-frames-told";
const toldKeys = () =>
  page.evaluate(
    (keys) => keys.map((key) => localStorage.getItem(key)),
    [TOLD, FRAMES_TOLD],
  );
const box = () => panel().locator("textarea.assist-input");
const sendButton = () => panel().locator(".assist-send");
const head = () => panel().locator(".assist-head");
const phase = () => panel().locator(".assist-phase");
const cards = () => page.locator(".canvas-card");
const card = (id: string) => page.locator(`[data-card="${id}"]`);
const pointer = () => page.locator(".assist-host .assist-pointer");
const ring = () => page.locator(".assist-host .assist-ring");
const frame = () => page.locator(".assist-host .assist-frame");
const toast = () => page.locator(".assist-host .assist-toast");
const button = (name: string) =>
  panel().getByRole("button", { name, exact: true });
/** The panel's own way out: collaboration stays on. */
const HIDE = "收起面板";
/** The 对话 switch: its name, and the word that can be seen on it. */
const talk = () => button("语音对话");
const talkWord = () =>
  panel().locator(".assist-talk [data-word]").filter({ visible: true });
const historyButton = () => button("历史对话");
const historyBox = () => panel().locator(".assist-history");
const rows = () => historyBox().locator(".assist-chat");
const endButton = () => page.locator(".canvas-assist-end");
const kept = () =>
  page.evaluate(() => sessionStorage.getItem("canvas-assist-open"));

const everyCall = () =>
  page.evaluate(() => (window as unknown as FakeWindow).__fake.calls);
/** What the panel asked the conversation to do. (That the person writes is told
 * beside it, and has a check of its own.) */
const calls = async () =>
  (await everyCall()).filter(([name]) => name !== "personTyping");
const lastCall = async () => (await calls()).at(-1);
const push = (...items: object[]) =>
  page.evaluate(
    (items) => (window as unknown as FakeWindow).__fake.push(...(items as [])),
    items,
  );
const set = (patch: object) =>
  page.evaluate(
    (patch) => (window as unknown as FakeWindow).__fake.set(patch),
    patch,
  );
/** Calls a method of the drawn pointer. */
const pointerDo = (method: string, ...args: unknown[]) =>
  page.evaluate(
    ({ method, args }) =>
      void (window as unknown as FakeWindow).__assistPanelQA!.pointer[method](
        ...args,
      ),
    { method, args },
  );

const settings = () =>
  go<{
    lineID: string;
    voice: string;
    speak: boolean;
    consent: boolean;
    speech: string;
  }>("AssistSettings");

/** The canvas opened afresh, with a scripted conversation or without one, and
 * the panel shown, unless asked for without it: then collaboration is off, or
 * on with the panel hidden (`hidden`). */
async function open(
  opts: {
    fake?: boolean;
    panel?: boolean;
    hidden?: boolean;
    id?: string;
    drawn?: number | "any";
    view?: { x: number; y: number; k: number };
    /** The once-only lines: true, as to someone who has read neither;
     * "frames", as to someone told only that chats are kept; "keep", as they
     * were left; else read. */
    notice?: true | "frames" | "keep";
  } = {},
) {
  const id = opts.id ?? canvasID;
  await page.goto("http://wails.localhost/#/canvas");
  // (A reload with a save still on its way would leave its reply unheard.)
  await callsSettled(page);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await page.evaluate(
    ({ hidden, notice, TOLD, FRAMES_TOLD }) => {
      if (hidden) sessionStorage.setItem("canvas-assist-open", "hidden");
      else sessionStorage.removeItem("canvas-assist-open");
      if (notice === "keep") return;
      if (notice === true) localStorage.removeItem(TOLD);
      else localStorage.setItem(TOLD, "1");
      if (notice) localStorage.removeItem(FRAMES_TOLD);
      else localStorage.setItem(FRAMES_TOLD, "1");
    },
    { hidden: !!opts.hidden, notice: opts.notice, TOLD, FRAMES_TOLD },
  );
  // The view is kept with the canvas: put it back where every check starts.
  const saved = await go<Record<string, unknown>>("GetCanvas", id);
  const viewport = opts.view ?? { x: 40, y: 60, k: 1 };
  await go("SaveCanvas", { ...saved, viewport });
  if (opts.fake ?? true) await page.evaluate(installFakeSession);
  await page.evaluate((id) => {
    window.location.hash = `#/canvas/${id}`;
  }, id);
  // (The third card lies far off the window: cards out of sight are not drawn.)
  if (opts.drawn === "any") await expect(cards().first()).toBeVisible();
  else await expect(cards()).toHaveCount(opts.drawn ?? 2);
  if (opts.panel ?? !opts.hidden) {
    await toggle().click();
    await expect(panel()).toBeVisible();
    // It slides in: what is measured next is where it comes to rest.
    await motionSettled(panel());
  }
}

async function consent() {
  // (A check run on its own has no line yet.)
  lineA ||= await newLine("QA 语言模型");
  await go("SetAssistSettings", {
    lineID: lineA,
    voice: "",
    speak: true,
    consent: true,
  });
}

/** One of everything a conversation can hold. */
const everything = () => [
  {
    kind: "user",
    id: "u1",
    text: "帮我把这段文字稿拆成镜头，画风要暖一点。",
    spoken: true,
  },
  {
    kind: "assistant",
    id: "a1",
    text: "好的，我先看一下这张文字稿，再加一张出图卡片。",
  },
  {
    kind: "action",
    id: "t1",
    tool: "add_card",
    label: "添加了出图卡片",
    state: "done",
    cards: ["far"],
  },
  {
    kind: "action",
    id: "t2",
    tool: "connect",
    label: "把文字稿连到出图卡片",
    state: "done",
  },
  {
    kind: "action",
    id: "t3",
    tool: "press",
    label: "确认生成图片",
    state: "refused",
  },
  {
    kind: "action",
    id: "t4",
    tool: "connect",
    label: "把图片连到文字稿",
    state: "failed",
  },
  {
    kind: "action",
    id: "t6",
    tool: "move_cards",
    label: "移动图片卡片",
    state: "stopped",
  },
  {
    kind: "question",
    id: "q1",
    question: "画面想要哪种感觉？",
    options: ["温暖的黄昏", "清晨的薄雾", "夜晚的霓虹"],
    purpose: "ask",
    state: "open",
  },
  {
    kind: "question",
    id: "q2",
    question: "要删掉这 2 张卡片吗？可以撤销。",
    options: [],
    purpose: "approve",
    state: "open",
  },
  { kind: "note", id: "n1", tone: "info", text: "我先停在这里，可以继续。" },
  {
    kind: "note",
    id: "n2",
    tone: "error",
    text: "语言模型服务暂时不可用，请稍后再试。",
  },
  {
    kind: "action",
    id: "t5",
    tool: "arrange",
    label: "整理画布",
    state: "running",
  },
  {
    kind: "assistant",
    id: "a2",
    text: "排好了，现在在看有没有漏掉的",
    streaming: true,
  },
];

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (unanswered && req.url === "/llm/v1/messages")
      return void unanswered.push(res);
    const missing = () => {
      res.statusCode = 404;
      res.end("not found");
    };
    if (req.url !== "/v1/tools/tts") return missing();
    // A check of a service without speech probes with 你好 and is told there is
    // none. Anything else is read: a failed step has a line of its own read, and
    // that must not leave the line of the other checks marked as silent.
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const { text } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (text === "你好") return missing();
      spoken.push(text);
      res.writeHead(200, { "content-type": "audio/wav" });
      res.end(silentWav);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as { port: number }).port;
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts()[0].pages()[0];
  screen = await browser.contexts()[0].newCDPSession(page);
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("ResetDesktopQA");
  await go("SetOnboardingQA", "auto-off", 0, []);
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "dark");
  await resize(1440, 860);
  await page.goto("http://wails.localhost/");
  await page.waitForFunction(() => !!window.go?.main?.App);
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("console", (m) => {
    if (m.text().startsWith("You are trying to use a blocker on a POP")) return;
    if (m.type() === "error" || m.type() === "warning") problems.push(m.text());
  });
  assets = await page.evaluate(async () => {
    const out: { id: string }[] = [];
    for (let i = 0; i < 2; i++) {
      const c = new OffscreenCanvas(400, 300);
      const g = c.getContext("2d")!;
      const sky = g.createLinearGradient(0, 0, 0, 300);
      sky.addColorStop(0, i ? "#33495c" : "#a8603c");
      sky.addColorStop(1, i ? "#8fa3a8" : "#e6b980");
      g.fillStyle = sky;
      g.fillRect(0, 0, 400, 300);
      g.fillStyle = "#f4e3c0";
      g.beginPath();
      g.arc(i ? 90 : 300, 100, 40, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = "#2b2420";
      g.fillRect(0, 225, 400, 75);
      const blob = await c.convertToBlob({ type: "image/png" });
      const b64: string = await new Promise((r) => {
        const fr = new FileReader();
        fr.onload = () => r(String(fr.result).split(",")[1]);
        fr.readAsDataURL(blob);
      });
      const asset = await window.go!.main!.App!.ImportImage(
        `assist-${i + 1}.png`,
        b64,
      );
      out.push({ id: (asset as { id: string }).id });
    }
    return out;
  });
  canvasID = (await go<{ id: string }>("CreateCanvas", "协作面板 QA")).id;
  const base = await go<Record<string, unknown>>("GetCanvas", canvasID);
  await go("SaveCanvas", {
    ...base,
    viewport: { x: 40, y: 60, k: 1 },
    links: [],
    cards: [
      {
        id: "story",
        kind: "script",
        x: 0,
        y: 0,
        w: 300,
        h: 354,
        text: "清晨，女孩推开窗，看见海面上的第一缕光。她决定出门走走。",
      },
      {
        id: "pic",
        kind: "image",
        x: 340,
        y: 40,
        w: 240,
        h: 180,
        assetID: assets[0].id,
      },
      {
        id: "far",
        kind: "image",
        x: 3200,
        y: 40,
        w: 240,
        h: 180,
        assetID: assets[1].id,
      },
    ],
  });
});

test.afterAll(async () => {
  await screen.send("Emulation.clearDeviceMetricsOverride").catch(() => {});
  await page.emulateMedia({ reducedMotion: null }).catch(() => {});
  await page.evaluate(() => sessionStorage.clear()).catch(() => {});
  await page.goto("http://wails.localhost/").catch(() => {});
  await go("DeleteCanvas", canvasID).catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await go("ResetDesktopQA").catch(() => {});
  await page.reload().catch(() => {});
  await browser?.close();
  server?.close();
  expect(problems).toEqual([]);
});

test("without a language model the panel says why and leads to 系统 → 连接", async () => {
  await open();
  await expect(toggle()).toHaveAttribute("aria-expanded", "true");
  await expect(panel()).toContainText("协作助手现在用不了");
  const reason = (await go<{ blocked: string }>("AssistSettings")).blocked;
  expect(reason).not.toBe("");
  await expect(panel()).toContainText(reason);
  await expect(box()).toHaveCount(0);
  await expect(phase()).toHaveCount(0);
  await shot("dark-unavailable");
  await panel().getByRole("link", { name: "去“系统 → 连接”" }).click();
  await expect(page).toHaveURL(/#\/settings/);
});

test("first open: what is sent and to whom, until 开始使用 saves the consent", async () => {
  const save = (name: string) =>
    go<{ id: string }>("SaveConnection", {
      kind: "llm",
      name,
      baseURL: `http://127.0.0.1:${port}/llm/v1`,
      model: "qa-llm",
      key: "qa-key",
      mode: "claude",
      authMode: "api-key",
    });
  lineA = (await save("QA 语言模型")).id;
  lineB = (await save("QA 备用模型")).id;
  await go("SetAssistSettings", {
    lineID: lineA,
    voice: "",
    speak: true,
    consent: false,
  });
  await open({ notice: true });
  await expect(panel()).toContainText("开始之前");
  await expect(panel()).toContainText("“QA 语言模型”");
  for (const term of [
    "发给谁、发什么",
    "费用",
    "花钱由你决定",
    "对话保存在这台电脑上",
  ])
    await expect(panel().getByText(term, { exact: true })).toBeVisible();
  await expect(panel()).toContainText("语音对话开着时");
  await expect(panel()).toContainText("从视频里截的几帧画面");
  await expect(box()).toHaveCount(0);
  const start = button("开始使用");
  await expect(start).toHaveAttribute("data-assist-person", "true");
  await expect(start).toBeFocused();
  await shot("dark-disclosure");
  await start.click();
  await expect(panel()).toContainText("接着做，或开始新的");
  await expect(box()).toBeFocused();
  expect((await settings()).consent).toBe(true);
  await expect(phase()).toHaveText("等待指令");
  // Who agreed to these words has just read them: no line comes.
  await expect(panel().locator(".assist-told")).toHaveCount(0);
  expect(await toldKeys()).toEqual(["1", "1"]);
});

test("the welcome's three ideas fill the box and send nothing; on a canvas with a 文字稿 the first goes on with it", async () => {
  await consent();
  await open();
  await expect(panel()).toContainText("你好，我是协作助手");
  await expect(panel().locator(".assist-welcome-title")).toHaveText(
    "接着做，或开始新的",
  );
  const ideas = panel().locator("[data-assist-idea]");
  await expect(ideas).toHaveCount(3);
  await expect(ideas.locator("strong")).toHaveText([
    "接着做这条视频",
    "把一段故事拆成镜头",
    "做几张图片素材",
  ]);
  await expect(ideas.first().locator("span")).toHaveText(
    "看看做到哪一步，再往下做",
  );
  await shot("dark-welcome");
  await ideas.nth(1).click();
  await expect(box()).toBeFocused();
  await expect(box()).toHaveValue(/帮我把一段故事拆成镜头.*确认/);
  expect(await calls()).toEqual([]);
  // Sent as it is, it says it came from a suggestion.
  await page.keyboard.press("Enter");
  expect(await lastCall()).toEqual([
    "send",
    expect.stringContaining("拆成镜头"),
    "suggestion",
  ]);
});

test("a card never wipes typed words: they stay first, and only a card's own words give way", async () => {
  await consent();
  await open();
  const idea = (id: string) =>
    panel().locator(`[data-assist-idea="${id}"]`).click();
  const goOn =
    "看看这块画布上的视频做到哪一步了，告诉我下一步，然后帮我接着做。有几条视频时先问我接哪一条；要花钱的步骤留给我来点。";
  const pictures =
    "帮我做几张图片素材。先和我确认画什么、什么风格、比例和张数。";
  await box().fill("主角是一只猫");
  await idea("continue");
  await expect(box()).toBeFocused();
  await expect(box()).toHaveValue(`主角是一只猫\n${goOn}`);
  await idea("pictures");
  await expect(box()).toHaveValue(`主角是一只猫\n${pictures}`);
  // Also after the panel was away: it still knows which words are the card's.
  await button(HIDE).click();
  await expect(panel()).toHaveCount(0);
  await toggle().click();
  await idea("continue");
  await expect(box()).toHaveValue(`主角是一只猫\n${goOn}`);
  expect(await calls()).toEqual([]);
  // A card whose words do not fit after the typed ones puts none of them in:
  // half of them would say another thing. The box says why, until it changes.
  const tooLong = panel().locator(".assist-foot .assist-line-note");
  const long = "长".repeat(1990);
  await box().fill(`${long}\n${goOn}`.slice(0, 1990));
  const typed = await box().inputValue();
  await idea("pictures");
  await expect(box()).toBeFocused();
  await expect(box()).toHaveValue(typed);
  await expect(tooLong).toHaveText("一条消息最多 2,000 个字。");
  await expect(tooLong).toHaveAttribute("role", "alert");
  await shot("dark-idea-too-long");
  await page.keyboard.press("Backspace");
  await expect(tooLong).toHaveCount(0);
  // The words of the card picked before are still known as its own.
  await box().fill("");
  await idea("pictures");
  await box().fill(`${"长".repeat(1900)}\n${pictures}`);
  await idea("continue");
  await expect(box()).toHaveValue(`${"长".repeat(1900)}\n${goOn}`);
  await expect(tooLong).toHaveCount(0);
  await box().fill(`主角是一只猫\n${goOn}`);
  // With words of the person in it, it is their message.
  await page.keyboard.press("Enter");
  expect(await lastCall()).toEqual(["send", `主角是一只猫\n${goOn}`, "typed"]);
  await button("新对话").click();
  // Words added after a card's are the person's: all of it stays.
  await idea("pictures");
  await page.keyboard.type("要暖色。");
  await idea("continue");
  await expect(box()).toHaveValue(`${pictures}要暖色。\n${goOn}`);
});

test("without a 文字稿 the welcome offers to begin, not to carry on", async () => {
  await consent();
  await onFreshCanvas("欢迎 QA", async (id) => {
    const saved = await go<Record<string, unknown>>("GetCanvas", id);
    await go("SaveCanvas", {
      ...saved,
      cards: [
        {
          id: "only",
          kind: "image",
          x: 0,
          y: 0,
          w: 240,
          h: 180,
          assetID: assets[0].id,
        },
      ],
    });
    await open({ id, drawn: 1 });
    await expect(panel().locator(".assist-welcome-title")).toHaveText(
      "从一个想法开始",
    );
    await expect(panel().locator("[data-assist-idea] strong")).toHaveText([
      "搭一条做视频的画布",
      "把一段故事拆成镜头",
      "做几张图片素材",
    ]);
  });
});

test("with no stand-in the real conversation is mounted: what is sent is shown, and a service that fails is said", async () => {
  await consent();
  await open({ fake: false });
  await expect(talk()).not.toHaveAttribute("aria-disabled", "true");
  spoken.length = 0;
  await box().fill("帮我整理一下");
  await page.keyboard.press("Enter");
  // (This spec's language model answers 404.)
  const list = panel().getByRole("log");
  await expect(list.locator(".assist-user")).toContainText("帮我整理一下");
  await expect(list.locator(".assist-note.is-error")).toHaveCount(1);
  // The failure is said too, in its one line.
  await expect.poll(() => spoken).toEqual(["出了点问题，详情在面板里。"]);
  await expect(box()).toHaveValue("");
  // The turn is paused, not over: 继续 is in the head and where 发送 was.
  await expect(phase()).toHaveText("已暂停");
  await expect(
    head().getByRole("button", { name: "继续", exact: true }),
  ).toBeVisible();
  await expect(sendButton()).toHaveAttribute("data-assist-send", "resume");
  await shot("dark-failed");
  // It sends the same words once more; the service still fails.
  await page.waitForTimeout(700);
  await sendButton().click();
  await expect(list.locator(".assist-note.is-error")).toHaveCount(2);
  await expect(list.locator(".assist-user")).toHaveCount(1);
  await expect(phase()).toHaveText("已暂停");
});

test("Enter sends, Shift+Enter breaks the line, an input method keeps its Enter, 2000 at most", async () => {
  await open();
  await box().fill("第一行");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("第二行");
  await expect(box()).toHaveValue("第一行\n第二行");
  // While composing, Enter only picks the candidate.
  await box().dispatchEvent("keydown", {
    key: "Enter",
    code: "Enter",
    keyCode: 229,
    isComposing: true,
    bubbles: true,
  });
  expect(await calls()).toEqual([]);
  await page.keyboard.press("Enter");
  expect(await lastCall()).toEqual(["send", "第一行\n第二行", "typed"]);
  await expect(box()).toHaveValue("");
  // Nothing to send: the button says so, and does nothing.
  await expect(sendButton()).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Enter");
  expect((await calls()).length).toBe(1);
  await box().fill("长".repeat(2100));
  expect((await box().inputValue()).length).toBe(2000);
  await expect(panel().locator(".assist-count")).toHaveText("2,000 / 2,000");
  // What is typed stays while the panel is closed.
  await box().fill("半句话");
  await button(HIDE).click();
  await expect(panel()).toHaveCount(0);
  await expect(toggle()).toBeFocused();
  await expect(toggle()).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await expect(box()).toHaveValue("半句话");
});

test("every kind of item is shown, and questions and approvals are answered", async () => {
  await open();
  await push(...everything());
  const log = panel().getByRole("log");
  await expect(log).toHaveAttribute("aria-busy", "true");
  await expect(panel().locator(".assist-welcome")).toHaveCount(0);
  await expect(log.locator(".assist-user")).toContainText("说的");
  await expect(log.locator(".assist-caret")).toHaveCount(1);
  await expect(log.locator(".assist-action.is-refused")).toContainText(
    "只能由你来点",
  );
  await expect(log.locator(".assist-action.is-failed")).toContainText("没做成");
  await expect(log.getByRole("alert")).toContainText("暂时不可用");
  await expect(log.locator(".assist-note.is-info")).not.toHaveAttribute(
    "role",
    "alert",
  );
  await expect(log.getByRole("button", { name: /^在画布上看看/ })).toHaveCount(
    1,
  );
  await shot("dark-items");
  // The buttons only the person may press carry the mark.
  const approval = log.locator('[data-question="q2"]');
  for (const name of ["允许", "不允许"])
    await expect(
      approval.getByRole("button", { name, exact: true }),
    ).toHaveAttribute("data-assist-person", "true");

  await log
    .locator('[data-question="q1"]')
    .getByRole("button", { name: "清晨的薄雾" })
    .click();
  expect(await lastCall()).toEqual(["answer", "q1", "清晨的薄雾"]);
  await expect(log.locator('[data-question="q1"]')).toContainText(
    "你的回答：清晨的薄雾",
  );
  await expect(box()).toBeFocused();
  await approval.getByRole("button", { name: "允许", exact: true }).click();
  expect(await lastCall()).toEqual(["answer", "q2", "yes"]);
  await expect(approval).toContainText("你已允许");

  const ask = (id: string, options: string[] = []) => ({
    kind: "question",
    id,
    question: `问题 ${id}`,
    options,
    purpose: "ask",
    state: "open",
  });
  await push(ask("q3", ["下雨", "放晴"]), ask("q4"), {
    ...ask("q5"),
    purpose: "approve",
  });
  // The card has no field of its own: an answer of one's own is typed below.
  const third = log.locator('[data-question="q3"]');
  await expect(log.locator(".assist-card").getByRole("textbox")).toHaveCount(0);
  await third.getByRole("button", { name: "放晴" }).click();
  expect(await lastCall()).toEqual(["answer", "q3", "放晴"]);
  await log
    .locator('[data-question="q4"]')
    .getByRole("button", { name: "跳过" })
    .click();
  expect(await lastCall()).toEqual(["answer", "q4", ""]);
  await expect(log.locator('[data-question="q4"]')).toContainText("已跳过");
  await log
    .locator('[data-question="q5"]')
    .getByRole("button", { name: "不允许" })
    .click();
  expect(await lastCall()).toEqual(["answer", "q5", ""]);
  await expect(log.locator('[data-question="q5"]')).toContainText("你没有允许");
});

test("a question is answered in the one box, which says so", async () => {
  await consent();
  await open();
  const question = (
    id: string,
    purpose: "ask" | "approve",
    options: string[],
  ) => ({
    kind: "question",
    id,
    question: `问题 ${id}`,
    options,
    purpose,
    state: "open",
  });
  await push(
    { kind: "user", id: "u1", text: "开始吧" },
    question("c1", "ask", ["9:16", "16:9"]),
  );
  await box().focus();
  await set({ phase: "asking", busy: true });
  // The keyboard is not moved by the question.
  await expect(box()).toBeFocused();
  await expect(box()).toHaveAttribute(
    "placeholder",
    "在这里回答，或点上面的选项",
  );
  // With nothing typed the button stops the turn, as ever.
  await expect(sendButton()).toHaveAttribute("data-assist-send", "stop");
  await page.keyboard.type("4:3");
  await expect(sendButton()).toHaveAttribute("data-assist-send", "send");
  await expect(sendButton()).toHaveAccessibleName("回答");
  await expect(panel().locator(".assist-stop")).toBeVisible();
  await sendButton().hover();
  await expect(panel().locator(".ant-tooltip:visible")).toHaveText("回答");
  await box().press("Enter");
  expect(await lastCall()).toEqual(["send", "4:3", "typed"]);

  // The last open one is the one being asked.
  await push(question("c2", "ask", []));
  await expect(box()).toHaveAttribute("placeholder", "在这里回答");
  await push(question("c3", "approve", ["允许", "不允许"]));
  await expect(box()).toHaveAttribute(
    "placeholder",
    "点“允许”或“不允许”；说别的就先不做",
  );
  await box().fill("先等一下再说");
  await expect(sendButton()).toHaveAccessibleName("发送");
  await box().fill("");
  await set({ phase: "thinking", busy: true });
  await expect(box()).toHaveAttribute("placeholder", "继续说，我会按新的来");
});

test("the list follows what is new, and 回到最新 comes back to it", async () => {
  await open();
  await push(...everything());
  const scroll = panel().locator(".assist-scroll");
  const fromEnd = () =>
    scroll.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  await expect.poll(fromEnd).toBeLessThanOrEqual(2);
  await expect(button("回到最新")).toHaveCount(0);
  await scroll.hover();
  await page.mouse.wheel(0, -2000);
  await expect(button("回到最新")).toBeVisible();
  // New words do not drag the reader away.
  await push({ kind: "assistant", id: "late", text: "又做好了一步。" });
  expect(await fromEnd()).toBeGreaterThan(100);
  await button("回到最新").click();
  await expect.poll(fromEnd).toBeLessThanOrEqual(2);
  await expect(button("回到最新")).toHaveCount(0);
});

test("while a turn runs: 停止, steering, 暂停 with the take-over note, 继续, 新对话", async () => {
  await open();
  await push({ kind: "user", id: "u1", text: "开始吧" });
  await set({ phase: "thinking", busy: true });
  await expect(phase()).toHaveText("正在想");
  await expect(frame()).toHaveClass(/is-on/);
  await expect(sendButton()).toHaveAttribute("data-assist-send", "stop");
  await expect(box()).toHaveAttribute("placeholder", "继续说，我会按新的来");
  await box().fill("改成黄昏");
  await expect(sendButton()).toHaveAttribute("data-assist-send", "send");
  await expect(panel().locator(".assist-stop")).toBeVisible();
  await page.keyboard.press("Enter");
  expect(await lastCall()).toEqual(["send", "改成黄昏", "typed"]);
  // (Past the moment in which a press was still meant for 发送.)
  await page.waitForTimeout(500);
  await sendButton().click();
  expect(await lastCall()).toEqual(["stop"]);
  await expect(frame()).not.toHaveClass(/is-on/);

  await set({ phase: "acting", busy: true });
  await expect(phase()).toHaveText("正在操作");
  await head().getByRole("button", { name: "暂停" }).click();
  expect(await lastCall()).toEqual(["pause"]);
  await expect(toast()).toHaveText("你已接管 · AI 已暂停");
  await expect(phase()).toHaveText("已暂停");
  await expect(pointer()).toHaveClass(/is-paused/);
  // Paused with nothing typed, 继续 is where 发送 is.
  const paused = "按“继续”接着做，或者告诉我要改什么";
  await expect(sendButton()).toHaveAttribute("data-assist-send", "resume");
  await expect(sendButton()).toHaveAccessibleName("继续");
  await expect(sendButton()).not.toHaveAttribute("aria-disabled", "true");
  await expect(box()).toHaveAttribute("placeholder", paused);
  await shot("dark-paused");
  await box().fill("改成清晨");
  await expect(sendButton()).toHaveAttribute("data-assist-send", "send");
  await expect(sendButton()).toHaveAccessibleName("发送");
  await box().fill("");
  await expect(sendButton()).toHaveAttribute("data-assist-send", "resume");
  const before = (await calls()).length;
  await box().press("Enter");
  expect((await calls()).length).toBe(before);
  // Long after the pause, the typed words gone: 发送 has only just become 继续
  // and waits a moment; the head's button was 继续 all along, and does not.
  await page.waitForTimeout(700);
  await box().fill("再想想");
  await box().fill("");
  await sendButton().click();
  expect((await calls()).length).toBe(before);
  await head().getByRole("button", { name: "继续" }).click();
  expect(await lastCall()).toEqual(["resume"]);
  await set({ phase: "paused", busy: false });
  // (Past the moment in which a press was still meant for what was there.)
  await page.waitForTimeout(700);
  await sendButton().click();
  expect(await lastCall()).toEqual(["resume"]);
  await expect(toast()).toHaveText("", { timeout: 4000 });

  // A press meant for 停止, landing as the button becomes 继续, asks nothing.
  await expect(sendButton()).toHaveAttribute("data-assist-send", "stop");
  const asked = (await calls()).length;
  const pressed = await page.evaluate(async () => {
    (window as unknown as FakeWindow).__fake.set({
      phase: "paused",
      busy: false,
    });
    await new Promise((r) => requestAnimationFrame(r));
    const button = document.querySelector<HTMLElement>(".assist-send")!;
    button.click();
    return button.dataset.assistSend;
  });
  expect(pressed).toBe("resume");
  expect((await calls()).length).toBe(asked);
  // The head's 暂停 turns into 继续 in its place when a step fails, and waits
  // the same moment: a press meant for 暂停 sends no request either.
  const headPressed = await page.evaluate(async () => {
    const fake = (window as unknown as FakeWindow).__fake;
    fake.set({ phase: "thinking", busy: true });
    await new Promise((r) => requestAnimationFrame(r));
    const button = document.querySelector<HTMLElement>(".assist-pause")!;
    const before = button.textContent;
    fake.set({ phase: "paused", busy: false });
    await new Promise((r) => requestAnimationFrame(r));
    button.click();
    return [before, button.textContent];
  });
  expect(headPressed).toEqual(["暂停", "继续"]);
  expect((await calls()).length).toBe(asked);
  await page.waitForTimeout(700);
  await head().getByRole("button", { name: "继续" }).click();
  expect(await lastCall()).toEqual(["resume"]);

  await button("新对话").click();
  expect(await lastCall()).toEqual(["reset"]);
  await expect(panel()).toContainText("接着做，或开始新的");
  await expect(box()).toBeFocused();
});

const headResume = () => head().getByRole("button", { name: "继续" });
/** Enter held on a button past the guard: the keyboard repeats it. */
const holdEnter = async (button: Locator) => {
  await button.focus();
  await page.keyboard.down("Enter");
  await page.waitForTimeout(600);
  // (A key already down comes again as a repeat.)
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
};

for (const [how, press] of [
  ["a double click on 继续", () => sendButton().dblclick()],
  ["a double click on the head's 继续", () => headResume().dblclick()],
  ["Enter held on 继续", () => holdEnter(sendButton())],
  ["Enter held on the head's 继续", () => holdEnter(headResume())],
] as const)
  test(`${how} leaves the turn it resumed running`, async () => {
    await consent();
    await onFreshCanvas(`继续 ${how}`, async (id) => {
      await open({ id, drawn: 0, fake: false });
      const log = panel().getByRole("log");
      await box().fill("帮我整理一下");
      await page.keyboard.press("Enter");
      // (This spec's service answers 404: the turn is paused.)
      await expect(sendButton()).toHaveAttribute("data-assist-send", "resume");
      await page.waitForTimeout(700);
      unanswered = [];
      try {
        await press();
        await expect.poll(() => unanswered!.length).toBe(1);
        await page.waitForTimeout(600);
        await expect(sendButton()).toHaveAttribute("data-assist-send", "stop");
        await expect(sendButton()).toHaveAccessibleName("停止");
        await expect(phase()).toHaveText("正在想");
        await expect(log).not.toContainText("已停下");
        expect(unanswered.length).toBe(1);
        // Meant as 停止, later: it stops.
        await sendButton().click();
        await expect(log).toContainText("已停下");
        await expect(phase()).toHaveText("等待指令");
        await expect(headResume()).toHaveCount(0);
      } finally {
        for (const res of unanswered) res.destroy();
        unanswered = null;
      }
    });
  });

test("a double click on 发送 leaves the turn it started running", async () => {
  await consent();
  await onFreshCanvas("发送 双击", async (id) => {
    await open({ id, drawn: 0, fake: false });
    const log = panel().getByRole("log");
    await box().fill("帮我整理一下");
    unanswered = [];
    try {
      await sendButton().dblclick();
      await expect.poll(() => unanswered!.length).toBe(1);
      await page.waitForTimeout(600);
      await expect(sendButton()).toHaveAttribute("data-assist-send", "stop");
      await expect(phase()).toHaveText("正在想");
      await expect(log).not.toContainText("已停下");
      expect(unanswered.length).toBe(1);
      // Meant as 停止, later: it stops.
      await sendButton().click();
      await expect(log).toContainText("已停下");
    } finally {
      for (const res of unanswered) res.destroy();
      unanswered = null;
    }
  });
});

test("a double click on 回答 leaves the turn that takes the answer running", async () => {
  await consent();
  await open();
  // As the conversation does with an answer: it goes on with its turn.
  await page.evaluate(() => {
    const w = window as unknown as FakeWindow;
    const session = w.__assistPanelQA!.session as {
      send(text: string, source: string): void;
    };
    const send = session.send;
    session.send = (text, source) => {
      send(text, source);
      w.__fake.set({ phase: "thinking", busy: true });
    };
  });
  await push(
    { kind: "user", id: "u1", text: "开始吧" },
    {
      kind: "question",
      id: "q1",
      question: "要几个镜头？",
      options: [],
      purpose: "ask",
      state: "open",
    },
  );
  await set({ phase: "asking", busy: true });
  await box().fill("四个");
  await expect(sendButton()).toHaveAccessibleName("回答");
  await sendButton().dblclick();
  expect(await calls()).toEqual([["send", "四个", "typed"]]);
  await expect(sendButton()).toHaveAttribute("data-assist-send", "stop");
  await page.waitForTimeout(500);
  await sendButton().click();
  expect(await lastCall()).toEqual(["stop"]);
});

test("a sound while the turn is paused leaves both 继续 where they are", async () => {
  await consent();
  await onFreshCanvas("暂停 出声", async (id) => {
    await open({ id, drawn: 0, fake: false });
    await box().fill("帮我整理一下");
    await page.keyboard.press("Enter");
    // (This spec's service answers 404: the turn is paused.)
    await expect(sendButton()).toHaveAttribute("data-assist-send", "resume");
    // What is heard is written down when the test says, and is no words.
    await page.evaluate(() => {
      const app = window.go!.main!.App as unknown as Record<string, unknown>;
      const w = window as unknown as { __noise?: () => void };
      const real = app.AssistTranscribe;
      app.AssistTranscribe = () =>
        new Promise<string>((done) => {
          w.__noise = () => {
            app.AssistTranscribe = real;
            done("");
          };
        });
    });
    await talk().click();
    await expect(talk()).toHaveAttribute("aria-pressed", "true");
    // (Past the moment a press was still meant for what the pause took.)
    await page.waitForTimeout(700);
    expect(
      await page.evaluate(() =>
        (
          window as unknown as { __assistQA: { utter(wav: string): boolean } }
        ).__assistQA.utter("AAAA"),
      ),
    ).toBe(true);
    await expect(phase()).toHaveText("正在听");
    await expect(headResume()).toBeVisible();
    await expect(sendButton()).toHaveAttribute("data-assist-send", "resume");
    await expect(sendButton()).not.toHaveAttribute("aria-disabled", "true");
    await shot("dark-paused-listening");
    await page.evaluate(() =>
      (window as unknown as { __noise: () => void }).__noise(),
    );
    await expect(phase()).toHaveText("已暂停");
    // Neither button left: a press at once goes through.
    unanswered = [];
    try {
      await headResume().click();
      await expect.poll(() => unanswered!.length).toBe(1);
      await page.waitForTimeout(500);
      await talk().click();
      await sendButton().click();
      await expect(panel().getByRole("log")).toContainText("已停下");
    } finally {
      for (const res of unanswered) res.destroy();
      unanswered = null;
    }
  });
});

test("a stopped step says 已停下 and is not drawn as a failure, in both themes", async () => {
  await consent();
  try {
    for (const mode of ["light", "dark"] as const) {
      await go("SetAppearance", mode);
      await open();
      await expect(page.locator("html")).toHaveAttribute("data-mode", mode);
      await shot(`${mode}-welcome-started`);
      await push(...everything().slice(0, 7));
      const log = panel().getByRole("log");
      const stopped = log.locator(".assist-action.is-stopped");
      await expect(stopped.locator(".assist-action-state")).toHaveText(
        "已停下",
      );
      await expect(stopped.locator(".assist-action-state")).toBeVisible();
      const colour = (of: string) =>
        log.locator(of).evaluate((el) => getComputedStyle(el).color);
      const danger = await colour(".assist-action.is-failed > svg");
      for (const part of ["> svg", ".assist-action-state"])
        expect(
          await colour(`.assist-action.is-stopped ${part}`),
          `${mode} ${part}`,
        ).not.toBe(danger);
      // As quiet as the row's own words.
      expect(await colour(".assist-action.is-stopped > svg")).toBe(
        await colour(".assist-action.is-stopped"),
      );
      await shot(`${mode}-stopped`);
      await push({
        kind: "note",
        id: "down",
        tone: "error",
        text: "语言模型服务暂时不可用，请稍后再试。",
      });
      await set({ phase: "paused", busy: false });
      await expect(sendButton()).toHaveAttribute("data-assist-send", "resume");
      await shot(`${mode}-paused`);
      // A question with options, then one that needs a yes or a no.
      await push(everything()[7]);
      await set({ phase: "asking", busy: true });
      await shot(`${mode}-asking`);
      await push(everything()[8]);
      await shot(`${mode}-approving`);
    }
  } finally {
    await go("SetAppearance", "dark");
  }
});

test("语音对话 and reading aloud; the settings window", async () => {
  await consent();
  await open();
  const mic = talk();
  const tip = () => panel().locator(".ant-tooltip:visible");
  await expect(mic).toHaveAttribute("aria-pressed", "false");
  await expect(talkWord()).toHaveText("对话");
  await expect(panel().locator(".assist-levels i")).toHaveCount(0);
  await mic.hover();
  await expect(tip()).toHaveText("语音对话：直接说，说完自动发送");
  const at = await mic.boundingBox();
  await shot("dark-talk-off");
  await mic.click();
  expect(await lastCall()).toEqual(["setMic", true]);
  await expect(mic).toHaveAttribute("aria-pressed", "true");
  await expect(talkWord()).toHaveText("对话中");
  await expect(tip()).toHaveText("结束语音对话");
  await expect(phase()).toHaveText("正在听");
  await expect(panel().locator(".assist-levels i")).toHaveCount(3);
  // The pill is where it was and as wide: nothing moved at the press.
  expect(await mic.boundingBox()).toEqual(at);
  // The bars keep their place and are scaled (the fake level is 0.7).
  const bar = panel().locator(".assist-levels i").nth(1);
  await expect(bar).toHaveCSS("height", "14px");
  await expect(bar).toHaveCSS("transform", /^matrix\(1, 0, 0, 0\.785/);
  await shot("dark-talk-on");
  await mic.click();
  expect(await lastCall()).toEqual(["setMic", false]);
  // With no room for the word the pill is its icon; the name stays.
  const foot = panel().locator(".assist-box-foot");
  await foot.evaluate((el) => (el.style.width = "240px"));
  await expect(talkWord()).toHaveCount(0);
  await expect.poll(async () => (await mic.boundingBox())!.width).toBe(30);
  await expect(mic).toHaveAccessibleName("语音对话");
  await shot("dark-talk-icon-only");
  await foot.evaluate((el) => (el.style.width = ""));
  await expect(talkWord()).toHaveText("对话");
  // Words being written down are shown where they will land, in the list.
  await set({ transcribing: true });
  await expect(
    panel().locator(".assist-scroll .assist-transcribing"),
  ).toHaveText("正在识别…");
  await set({ transcribing: false });
  // A closed panel keeps no voice chat going.
  await mic.click();
  await button(HIDE).click();
  expect(await lastCall()).toEqual(["setMic", false]);
  await toggle().click();
  await expect(mic).toHaveAttribute("aria-pressed", "false");

  const speak = button("朗读");
  await expect(speak).toHaveAttribute("aria-pressed", "true");
  // While a sound plays, three moving bars stand in the loudspeaker's box.
  // (The panel has just been opened again: measured where it comes to rest.)
  await motionSettled(panel());
  const whole = await speak.boundingBox();
  const glyph = await speak.locator("svg").boundingBox();
  await set({ reading: true });
  const bars = speak.locator(".assist-reading i");
  await expect(bars).toHaveCount(3);
  await expect(speak.locator("svg")).toHaveCount(0);
  expect(await speak.boundingBox()).toEqual(whole);
  expect(await speak.locator(".assist-reading").boundingBox()).toEqual(glyph);
  await expect(speak).toHaveAccessibleName("朗读");
  await expect(bars.first()).toHaveCSS("animation-name", "assist-reading");
  await shot("dark-reading");
  // With reduced motion they stand still, at different heights.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(bars.first()).toHaveCSS("animation-name", "none");
  const heights = await bars.evaluateAll((all) =>
    all.map((bar) => Math.round(bar.getBoundingClientRect().height)),
  );
  expect(new Set(heights).size).toBe(3);
  await page.emulateMedia({ reducedMotion: null });
  // The press does what it did: reading off at once.
  await speak.click();
  expect(await lastCall()).toEqual(["setSpeak", false]);
  await expect(speak.locator(".assist-reading")).toHaveCount(0);
  await set({ reading: false });
  await expect(speak).toHaveAttribute("aria-pressed", "false");
  await expect.poll(async () => (await settings()).speak).toBe(false);

  const open2 = button("协作助手设置");
  await open2.focus();
  await page.keyboard.press("Enter");
  const window2 = page.locator(".assist-settings");
  await expect(window2).toBeVisible();
  // Drawn inside the panel, so a press in it is a press in the panel.
  expect(
    await window2.evaluate(
      (el) => !!el.closest(".assist-panel[data-assist-ui]"),
    ),
  ).toBe(true);
  await expect(
    window2.getByRole("combobox", { name: "语言模型" }),
  ).toBeFocused();
  await shot("dark-settings");
  await page.keyboard.press("Escape");
  await expect(window2).toBeHidden();
  await expect(open2).toBeFocused();
  await open2.click();
  // (The window takes the keyboard to its first field when it has finished
  // opening, which would close a list opened before that.)
  await expect(
    window2.getByRole("combobox", { name: "语言模型" }),
  ).toBeFocused();
  const pickOption = async (field: string, option: string) => {
    // (The select's own field lies under the shown value.)
    await window2
      .locator(".ant-select")
      .filter({ has: page.getByRole("combobox", { name: field }) })
      .click();
    await page
      .locator(".ant-select-dropdown:visible .ant-select-item-option")
      .filter({ hasText: option })
      .click();
  };
  await pickOption("声音", "女声");
  await expect.poll(async () => (await settings()).voice).toBe("stella");
  await pickOption("语言模型", "QA 备用模型");
  await expect.poll(async () => (await settings()).lineID).toBe(lineB);
  await window2.getByRole("switch", { name: "朗读助手的话" }).click();
  await expect.poll(async () => (await settings()).speak).toBe(true);
  expect(await lastCall()).toEqual(["setSpeak", true]);
  await page.keyboard.press("Escape");
  await expect(window2).toBeHidden();
  // The box's own line says the same, and switches it back.
  const line = panel().locator(".assist-box .assist-line");
  await expect(line).toContainText("QA 备用模型");
  await line.click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option")
    .filter({ hasText: "QA 语言模型" })
    .click();
  await expect.poll(async () => (await settings()).lineID).toBe(lineA);
});

test("the conversation is told once for each start of writing, and at every paste", async () => {
  await consent();
  await open();
  const told = async () =>
    (await everyCall()).filter(([name]) => name === "personTyping").length;
  await box().click();
  await page.keyboard.type("你好吗");
  expect(await told()).toBe(1);
  // Emptied, the next letter starts anew; so it does after sending.
  await box().fill("");
  await page.keyboard.type("he");
  expect(await told()).toBe(2);
  await page.keyboard.press("Enter");
  await expect(box()).toHaveValue("");
  await page.keyboard.type("x");
  expect(await told()).toBe(3);
  // A paste, also among words that are there.
  await box().evaluate((el) => {
    const data = new DataTransfer();
    data.setData("text/plain", "粘贴");
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(await told()).toBe(4);
  // An input method: from its first stroke, and once.
  await box().fill("");
  const before = await told();
  for (const text of ["n", "ni", "nih"])
    await screen.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  await screen.send("Input.insertText", { text: "你好" });
  await expect(box()).toHaveValue("你好");
  expect(await told()).toBe(before + 1);
  // While a sound plays, every change silences it, also among words that are
  // there; once none plays, only a new start of writing is told.
  await set({ reading: true });
  await expect(panel().locator(".assist-reading")).toHaveCount(1);
  const playing = await told();
  await page.keyboard.type("ab");
  await page.keyboard.press("Backspace");
  expect(await told()).toBe(playing + 3);
  await box().fill("");
  await page.keyboard.type("c");
  expect(await told()).toBe(playing + 5);
  await set({ reading: false });
  await expect(panel().locator(".assist-reading")).toHaveCount(0);
  await page.keyboard.type("de");
  expect(await told()).toBe(playing + 5);
});

test("a service without speech turns 语音对话 and reading off, and says why", async () => {
  await go("SetAssistSettings", {
    lineID: lineB,
    voice: "",
    speak: true,
    consent: true,
  });
  // The local service answers 404: it has no speech.
  await page.evaluate(() =>
    window.go!.main!.App!.AssistSpeak("qa-no-speech", "你好", "").then(
      () => "spoke",
      () => "failed",
    ),
  );
  expect((await settings()).speech).toBe("no");
  await open();
  const why = "这个语言模型服务没有语音功能，请打字";
  for (const name of ["语音对话", "朗读"]) {
    // The one before has gone, so what is seen is this button's own.
    await box().focus();
    await page.mouse.move(0, 0);
    await expect(panel().locator(".ant-tooltip:visible")).toHaveCount(0);
    await expect(button(name)).toHaveAttribute("aria-disabled", "true");
    await button(name).click({ force: true });
    await button(name).hover();
    await expect(
      panel().locator(".ant-tooltip:visible").filter({ hasText: why }),
    ).toBeVisible();
  }
  expect(await calls()).toEqual([]);
  await set({ speechError: "没能读出来，可以继续打字。" });
  await expect(panel().getByRole("alert")).toHaveText(
    "没能读出来，可以继续打字。",
  );
  await consent();
});

test("keys and pastes in the panel never reach the canvas", async () => {
  await open();
  await card("story").click({ position: { x: 14, y: 10 } });
  await expect(card("story")).toHaveClass(/is-selected/);
  const mode = page.locator(".canvas-mode-btn");
  const before = (await card("story").boundingBox())!;
  const keys = [
    "Delete",
    "Backspace",
    "Control+a",
    "v",
    "ArrowRight",
    "Control+z",
    "Escape",
    "Control+g",
    "1",
  ];
  const unharmed = async () => {
    await expect(cards()).toHaveCount(2);
    await expect(page.locator(".canvas-card.is-selected")).toHaveCount(1);
    await expect(mode).toHaveAttribute("data-pointer-mode", "hand");
    expect(await card("story").boundingBox()).toEqual(before);
  };
  // A press on words of the panel puts the keyboard in the panel.
  await panel().locator(".assist-welcome-title").click();
  expect(
    await page.evaluate(
      () => !!document.activeElement?.closest(".assist-panel"),
    ),
  ).toBe(true);
  for (const key of keys) await page.keyboard.press(key);
  await unharmed();
  // The same with the keyboard on one of its buttons.
  await button(HIDE).focus();
  for (const key of keys) await page.keyboard.press(key);
  await unharmed();
  const paste = (selector: string) =>
    page.evaluate((selector) => {
      const data = new DataTransfer();
      data.setData("text/plain", "贴进来的一段话");
      document.querySelector(selector)!.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, selector);
  await paste('.assist-panel [data-assist-idea="continue"]');
  await page.waitForTimeout(300);
  await expect(cards()).toHaveCount(2);
  // (The same paste on the canvas does make a card: the check means something.)
  await paste(".canvas-stage");
  await expect(cards()).toHaveCount(3);
  await page
    .locator(".canvas-toolbar")
    .getByRole("button", { name: "撤销" })
    .click();
  await expect(cards()).toHaveCount(2);
  // A button that goes away after it was pressed leaves the keyboard in the
  // panel, so Delete still does not reach the selected card.
  await card("story").click({ position: { x: 14, y: 10 } });
  await push({
    kind: "question",
    id: "k1",
    question: "继续吗？",
    options: ["继续"],
    purpose: "ask",
    state: "open",
  });
  await panel().getByRole("button", { name: "继续", exact: true }).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Delete");
  await expect(box()).toBeFocused();
  await expect(cards()).toHaveCount(2);
});

test("看看 brings the cards into view and rings them, the selection as it was", async () => {
  await open();
  await card("story").click({ position: { x: 14, y: 10 } });
  await push({
    kind: "action",
    id: "t1",
    tool: "add_card",
    label: "添加了一张图片",
    state: "done",
    cards: ["far"],
  });
  await expect(card("far")).toHaveCount(0);
  // Where the view was when the ring was first drawn (with the glide on).
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const layer = () =>
    page
      .locator(".canvas-layer")
      .evaluate((el) => getComputedStyle(el).transform);
  await page.evaluate(() => {
    const w = window as unknown as { __ringAt: string };
    w.__ringAt = "";
    const look = () => {
      const r = document.querySelector<HTMLElement>(".assist-ring");
      if (r && !r.hidden)
        w.__ringAt = getComputedStyle(
          document.querySelector(".canvas-layer")!,
        ).transform;
      else requestAnimationFrame(look);
    };
    look();
  });
  await panel()
    .getByRole("button", { name: "在画布上看看：添加了一张图片" })
    .click();
  await expect(card("far")).toBeInViewport();
  await expect(ring()).toBeVisible();
  // It is drawn where the cards came to rest, once they had.
  expect(
    await page.evaluate(
      () => (window as unknown as { __ringAt: string }).__ringAt,
    ),
  ).toBe(await layer());
  await page.emulateMedia({ reducedMotion: null });
  await expect(card("story")).toHaveCount(0);
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(0);
  const around = (await ring().boundingBox())!;
  const at = (await card("far").boundingBox())!;
  expect(around.x).toBeLessThanOrEqual(at.x);
  expect(around.x + around.width).toBeGreaterThanOrEqual(at.x + at.width);
  expect(around.y + around.height).toBeGreaterThanOrEqual(at.y + at.height);
  // It goes by itself.
  await expect(ring()).toBeHidden({ timeout: 4000 });
  // The selection itself was not changed: the card is still selected when the
  // view returns to it.
  await page.getByRole("button", { name: "显示全部卡片" }).click();
  await expect(card("story")).toHaveClass(/is-selected/);
});

test("the pointer: glides, acts, rings, waits at the edge and parks; it cannot be pressed", async () => {
  await open();
  const host = (await page.locator(".assist-host").boundingBox())!;
  const target = (await card("pic").boundingBox())!;
  const x = target.x + target.width / 2;
  const y = target.y + target.height / 2;
  await set({ phase: "acting", busy: true });
  // At home until it has somewhere to go.
  await expect(frame()).toHaveClass(/is-on/);
  await expect(pointer()).toBeHidden();
  await pointerDo("moveTo", x, y, "把图片连到出图卡片");
  await expect(pointer()).toBeVisible();
  const tip = async () => {
    const b = (await pointer().boundingBox())!;
    return { x: Math.round(b.x), y: Math.round(b.y) };
  };
  await expect.poll(tip).toEqual({ x: Math.round(x), y: Math.round(y) });
  await expect(page.locator(".assist-intent")).toHaveText("把图片连到出图卡片");
  await expect(page.locator(".assist-pointer-badge")).toHaveText("AI");
  await pointerDo("act", "press");
  await expect(pointer()).toHaveAttribute("data-act", "press");
  await pointerDo(
    "ring",
    {
      left: target.x,
      top: target.y,
      width: target.width,
      height: target.height,
    },
    "这张图",
  );
  await expect(page.locator(".assist-ring-label")).toHaveText("这张图");
  await shot("dark-pointer");
  // Nothing of it takes a press: what is under it gets it.
  expect(
    await page.evaluate(
      ({ x, y }) =>
        document
          .elementFromPoint(x, y)
          ?.closest("[data-card]")
          ?.getAttribute("data-card"),
      { x: x + 4, y: y + 6 },
    ),
  ).toBe("pic");
  expect(
    await page.evaluate(() => document.activeElement?.closest(".assist-layer")),
  ).toBeNull();
  // Far outside the stage: it waits at the edge nearest.
  await pointerDo("moveTo", -500, 5000, "在那边");
  await expect.poll(async () => (await tip()).x).toBe(Math.round(host.x) + 6);
  const low = await tip();
  expect(low.y).toBeLessThan(host.y + host.height);
  expect(low.y).toBeGreaterThan(host.y + host.height - 60);
  // Its words turn to stay on the stage.
  await pointerDo("moveTo", 5000, 5000);
  await expect(pointer()).toHaveClass(/is-left/);
  const words = (await page.locator(".assist-intent").boundingBox())!;
  expect(words.x + words.width).toBeLessThanOrEqual(host.x + host.width);
  expect(words.y + words.height).toBeLessThanOrEqual(host.y + host.height);
  await pointerDo("park");
  await expect(pointer()).toBeHidden();
  await expect(ring()).toBeHidden();
  await set({ phase: "ready", busy: false });
  await expect(frame()).not.toHaveClass(/is-on/);
});

/** How many animations and transitions the element's subtree holds. */
const animationsOf = (selector: string) =>
  page
    .locator(selector)
    .evaluate((el) => el.getAnimations({ subtree: true }).length);
/** The frame's breath, as the browser runs it. */
const breath = () =>
  page.locator(".assist-frame > i").evaluate((el) =>
    el.getAnimations().map((a) => ({
      state: a.playState,
      rate: a.playbackRate,
      length: a.effect!.getTiming().duration,
    })),
  );

test("the pointer travels calmly and halts where it is drawn when the person takes over", async () => {
  await consent();
  await open();
  const host = (await page.locator(".assist-host").boundingBox())!;
  await set({ phase: "acting", busy: true });
  await pointerDo("moveTo", host.x + 40, host.y + 40);
  await motionSettled(page);
  const travel = () =>
    pointer().evaluate((el) =>
      el
        .getAnimations()
        .filter(
          (a) =>
            "transform" in (a.effect as KeyframeEffect).getKeyframes()[0] &&
            a.playState === "running",
        )
        .map((a) => a.effect!.getTiming()),
    );
  const far = { x: host.x + host.width - 80, y: host.y + host.height - 80 };
  for (const [n, stop] of [
    () => set({ phase: "paused", busy: false }),
    () => pointerDo("takeover"),
    // 停止: the turn is over.
    () => set({ phase: "ready", busy: false }),
    // The person begins to speak, which stops the turn.
    () => set({ phase: "listening", busy: true }),
  ].entries()) {
    await set({ phase: "acting", busy: true });
    await pointerDo("moveTo", host.x + 40, host.y + 40);
    await expect.poll(async () => (await travel()).length).toBe(0);
    await pointerDo("moveTo", far.x, far.y, "在那边");
    const [timing] = await travel();
    // As long as the distance asks, on its own gentle curve.
    const distance = Math.hypot(far.x - host.x - 40, far.y - host.y - 40);
    expect(
      Math.abs(Number(timing.duration) - glideMs(distance)),
    ).toBeLessThanOrEqual(1);
    expect(Number(timing.duration)).toBeGreaterThan(700);
    expect(timing.easing).toBe("cubic-bezier(0.45, 0, 0.2, 1)");
    await page.waitForTimeout(250);
    await stop();
    expect(await travel()).toEqual([]);
    // Speaking also takes the words about what will not happen.
    if (n === 3) await expect(page.locator(".assist-intent")).toHaveText("");
    const at = (await pointer().boundingBox())!;
    // Part of the way, and it stays there.
    expect(at.x).toBeGreaterThan(host.x + 45);
    expect(at.x).toBeLessThan(far.x - 20);
    await page.waitForTimeout(300);
    expect(await pointer().boundingBox()).toEqual(at);
  }

  // Arrived already, speaking takes the words of the act all the same.
  await set({ phase: "acting", busy: true });
  await pointerDo("moveTo", host.x + 40, host.y + 40, "正在写文字稿 1");
  await expect.poll(async () => (await travel()).length).toBe(0);
  await expect(page.locator(".assist-intent")).toHaveText("正在写文字稿 1");
  await set({ phase: "listening", busy: true });
  await expect(page.locator(".assist-intent")).toHaveText("");
  await expect(pointer()).toBeVisible();

  // The ring marks a place of the stage: the person's own pan takes it away.
  const to = (await card("pic").boundingBox())!;
  const around = {
    left: to.x,
    top: to.y,
    width: to.width,
    height: to.height,
  };
  await pointerDo("ring", around, "这张图");
  await expect(ring()).toBeVisible();
  await page.mouse.move(host.x + 30, host.y + 30);
  await page.mouse.wheel(0, 40);
  await expect(ring()).toBeHidden();
  await pointerDo("ring", around);
  await expect(ring()).toBeVisible();
  await page.mouse.down();
  await page.mouse.move(host.x + 90, host.y + 60, { steps: 4 });
  await expect(ring()).toBeHidden();
  await page.mouse.up();

  // The ring goes by a fade, not at once. (A turn under way: after one, the
  // pointer parks by itself and takes the ring with it.)
  await set({ phase: "acting", busy: true });
  await pointerDo("ring", around);
  await motionSettled(page);
  expect(
    await page.evaluate(() => {
      (window as unknown as FakeWindow).__assistPanelQA!.pointer.ring(null);
      const el = document.querySelector<HTMLElement>(".assist-ring")!;
      return { hidden: el.hidden, fading: el.getAnimations().length };
    }),
  ).toEqual({ hidden: false, fading: 1 });
  await expect(ring()).toBeHidden();
  // The note keeps its words while it fades, so the pill does not shrink.
  await expect(toast()).toHaveText("", { timeout: 4000 });
  expect(
    await toast().evaluate(
      (el) =>
        new Promise<string>((done) => {
          new MutationObserver((_, watch) => {
            if (el.classList.contains("is-on")) return;
            watch.disconnect();
            done(el.textContent!);
          }).observe(el, { attributes: true });
          (window as unknown as FakeWindow).__assistPanelQA!.pointer.note(
            "记一笔",
          );
        }),
    ),
  ).toBe("记一笔");
  await expect(toast()).toHaveText("");
});

test("once it thinks, the pointer's words go with the ring of the act", async () => {
  await consent();
  await open();
  const words = page.locator(".assist-intent");
  const at = (await card("pic").boundingBox())!;
  const around = {
    left: at.x,
    top: at.y,
    width: at.width,
    height: at.height,
  };
  const goTo = (said: string) =>
    pointerDo("moveTo", at.x + 30, at.y + 30, said);
  /** An act under way: its words, and a ring that lasts `ms`. */
  const actOn = async (said: string, ms?: number) => {
    await set({ phase: "acting", busy: true });
    await pointerDo("ring", null);
    await expect(ring()).toBeHidden();
    await goTo(said);
    if (ms) await pointerDo("ring", around, "", ms);
  };
  const think = () => set({ phase: "thinking", busy: true });

  // While it acts they stay, ring or none.
  await actOn("正在点“整理画布”", 300);
  await expect(ring()).toBeHidden();
  await page.waitForTimeout(1900);
  await expect(words).toHaveText("正在点“整理画布”");

  // Thinking: they last as long as the ring, and no longer.
  await actOn("正在写文字稿 1", 1200);
  await think();
  await expect(ring()).toBeVisible();
  await expect(words).toHaveText("正在写文字稿 1");
  await expect(ring()).toBeHidden();
  await expect(words).toBeHidden();
  await expect(words).toHaveText("");
  // The pointer itself stays where it was.
  await expect(pointer()).toBeVisible();

  // What is said after that keeps its own words when the old ring goes.
  await actOn("正在调整出图卡片 1的选项", 900);
  await think();
  await goTo("看这里");
  await expect(ring()).toBeHidden();
  await page.waitForTimeout(400);
  await expect(words).toHaveText("看这里");

  // No ring to go with: a moment more.
  await actOn("正在填写“镜头数”");
  await think();
  await page.waitForTimeout(900);
  await expect(words).toHaveText("正在填写“镜头数”");
  await expect(words).toHaveText("", { timeout: 2000 });

  // New words, or the next phase, end that wait.
  await actOn("正在点“图片”");
  await think();
  await goTo("看这里");
  await page.waitForTimeout(1900);
  await expect(words).toHaveText("看这里");
  await actOn("正在点“生成”");
  await think();
  await set({ phase: "acting", busy: true });
  await page.waitForTimeout(1900);
  await expect(words).toHaveText("正在点“生成”");
  await shot("dark-pointer-pressing");

  // Waiting is as thinking: the words of the act go with its ring, or a moment
  // later when it has none.
  const wait = () => set({ phase: "waiting", busy: true });
  const ask = () => set({ phase: "asking", busy: true });
  await actOn("正在写文字稿 1", 900);
  await wait();
  await expect(words).toHaveText("正在写文字稿 1");
  await expect(ring()).toBeHidden();
  await expect(words).toHaveText("");
  await actOn("正在点“生成”");
  await wait();
  await expect(words).toHaveText("", { timeout: 2500 });

  // Asking: what was done is no longer said, under a question of another thing.
  await actOn("正在填写“镜头数”", 900);
  await pointerDo("act", "type");
  await ask();
  await expect(ring()).toBeHidden();
  await expect(words).toHaveText("");
  await actOn("正在点“图片”");
  await pointerDo("act", "press");
  await ask();
  await expect(words).toHaveText("", { timeout: 2500 });
  // A line drawn between two cards ends by pointing at the second one.
  await actOn("连线");
  await pointerDo("act", "drag");
  await pointerDo("moveTo", at.x + 60, at.y + 30);
  await pointerDo("act", "point");
  await ask();
  await expect(words).toHaveText("", { timeout: 2500 });

  // Words that only point at what is asked about stay; the ring of the act
  // before is not theirs, and takes nothing with it as it goes.
  await actOn("正在点“生成”", 900);
  await pointerDo("act", "press");
  await goTo("要删除这里");
  await ask();
  await expect(ring()).toBeHidden();
  await page.waitForTimeout(1900);
  await expect(words).toHaveText("要删除这里");
  // Asked again in the same words (a second 删除 in one reply): the press the
  // first one ended with is not what they say.
  await set({ phase: "acting", busy: true });
  await pointerDo("act", "press");
  await goTo("要删除这里");
  await ask();
  await page.waitForTimeout(1900);
  await expect(words).toHaveText("要删除这里");
  // With a ring of their own, they stay as long as it does.
  await actOn("看这里");
  await pointerDo("act", "point");
  await pointerDo("ring", around, "", 900);
  await ask();
  await expect(words).toHaveText("看这里");
  await expect(ring()).toBeHidden();
  await expect(words).toHaveText("");
});

test("no frame and no 协作中 before the person has agreed", async () => {
  await consent();
  await go("SetAssistSettings", {
    lineID: lineA,
    voice: "",
    speak: true,
    consent: false,
  });
  await open({ panel: false });
  await expect(toggle()).toHaveText("开启协作");
  await expect(toggle()).toHaveAttribute("aria-expanded", "false");
  await expect(endButton()).toHaveCount(0);
  await toggle().click();
  await expect(panel().locator("[data-assist-start]")).toBeVisible();
  const dark = async () => {
    await expect(toggle()).toHaveText("开启协作");
    await expect(endButton()).toHaveCount(0);
    await expect(frame()).not.toHaveClass(/is-live/);
    await expect(frame()).toHaveCSS("opacity", "0");
    expect(await breath()).toEqual([]);
  };
  await expect(toggle()).toHaveAttribute("aria-expanded", "true");
  await dark();
  // Hidden there, nothing was ever on.
  await button(HIDE).click();
  await expect(toggle()).toHaveAttribute("aria-expanded", "false");
  await expect(toggle()).toBeFocused();
  expect(await kept()).toBe("");
  await dark();
  // The same from the header.
  await toggle().click();
  await expect(panel()).toBeVisible();
  await toggle().click();
  await expect(panel()).toHaveCount(0);
  expect(await kept()).toBe("");
  // 开始使用 is what lights the frame.
  await toggle().click();
  await panel().locator("[data-assist-start]").click();
  await expect(toggle()).toHaveText("AI 协作中");
  await expect(toggle()).toHaveAccessibleName("AI 协作中");
  await expect(endButton()).toHaveText("结束协作");
  await expect(frame()).toHaveClass(/is-live/);
  await expect(frame()).toHaveCSS("opacity", "0.65");
  expect(await kept()).toBe("1");
});

test("the frame says the state; hiding the panel keeps it, 结束协作 takes it away", async () => {
  await consent();
  try {
    for (const mode of ["dark", "light"] as const) {
      await go("SetAppearance", mode);
      await resize(1440, 860);
      await open();
      await expect(page.locator("html")).toHaveAttribute("data-mode", mode);
      // The pictures show a breathing frame at its brightest; a paused one as
      // the pause left it.
      const picture = async (what: string) => {
        await page.mouse.move(10, 300);
        await motionSettled(page);
        await page.locator(".assist-frame > i").evaluate((el) =>
          el.getAnimations().forEach((a) => {
            if (a.playState === "running") a.currentTime = 0;
          }),
        );
        await shot(`${mode}-frame-${what}`);
      };
      // A pause at the lowest point of the breath, the dimmest it can come.
      const pauseAtLowest = async () => {
        // (It runs on from there: the pause follows at once.)
        expect(
          await page.locator(".assist-frame > i").evaluate((el) => {
            el.getAnimations()[0].currentTime = 2000;
            return Number(getComputedStyle(el).opacity);
          }),
        ).toBeCloseTo(0.6, 2);
        await set({ phase: "paused", busy: false });
        await expect(frame()).toHaveCSS("opacity", "0.3");
        await expect.poll(async () => (await breath())[0].state).toBe("paused");
        // The line comes to full strength and holds there.
        await expect(frame().locator("i")).toHaveCSS("opacity", "1");
      };
      // Calm: it waits for the person.
      await expect(frame()).toHaveClass(/is-live/);
      await expect(frame()).toHaveCSS("opacity", "0.65");
      await expect
        .poll(breath)
        .toEqual([{ state: "running", rate: 1, length: 4000 }]);
      // Six pixels inside the stage, round, and nothing to press.
      const stage = (await page.locator(".canvas-stage").boundingBox())!;
      const edge = (await frame().boundingBox())!;
      expect(edge).toEqual({
        x: stage.x + 6,
        y: stage.y + 6,
        width: stage.width - 12,
        height: stage.height - 12,
      });
      await expect(frame().locator("i")).toHaveCSS("border-radius", "12px");
      await expect(frame().locator("i")).toHaveCSS("pointer-events", "none");
      await push({ kind: "user", id: "u1", text: "开始吧" });
      await picture("calm");
      // Files held over the canvas draw their frame inside this one.
      const files = await page.evaluateHandle(() => {
        const data = new DataTransfer();
        data.items.add(new File(["x"], "a.png", { type: "image/png" }));
        return data;
      });
      await page
        .locator(".canvas-stage")
        .dispatchEvent("dragover", { dataTransfer: files });
      const drop = page.locator(".canvas-drop-frame");
      await expect(drop).toBeVisible();
      await motionSettled(drop);
      const inner = (await drop.boundingBox())!;
      expect(inner.x - edge.x).toBe(10);
      expect(inner.y - edge.y).toBe(10);
      await picture("drop");
      await page
        .locator(".canvas-stage")
        .dispatchEvent("dragleave", { dataTransfer: files });
      await expect(drop).toHaveCount(0);
      // Full while it works, and quicker without starting over.
      const started = await page
        .locator(".assist-frame > i")
        .evaluate((el) => el.getAnimations()[0].startTime);
      await set({ phase: "thinking", busy: true });
      await expect(frame()).toHaveCSS("opacity", "1");
      await expect.poll(async () => (await breath())[0].rate).toBe(1.6);
      expect(
        await page.evaluate(
          () =>
            document.querySelector(".assist-frame > i")!.getAnimations().length,
        ),
      ).toBe(1);
      expect(started).not.toBeNull();
      // Only the frame breathes: the dot of the panel and the pointer's mark
      // are still.
      await expect(panel().locator(".assist-phase")).toHaveText("正在想");
      expect(
        await panel()
          .locator(".assist-phase")
          .evaluate((el) => getComputedStyle(el, "::before").animationName),
      ).toBe("none");
      await expect(page.locator(".assist-pointer-badge")).toHaveCSS(
        "animation-name",
        "none",
      );
      await picture("working");
      // Dim and still while paused.
      await pauseAtLowest();
      await picture("paused");

      // The panel hidden: the mode, the frame and the header stay.
      await set({ phase: "ready", busy: false });
      await button(HIDE).click();
      await expect(panel()).toHaveCount(0);
      await expect(toggle()).toBeFocused();
      await expect(toggle()).toHaveAttribute("aria-expanded", "false");
      await expect(toggle()).toHaveText("AI 协作中");
      await expect(endButton()).toBeVisible();
      await expect(frame()).toHaveClass(/is-live/);
      await expect(frame()).toHaveCSS("opacity", "0.65");
      expect(await kept()).toBe("hidden");
      await picture("hidden-calm");
      await set({ phase: "acting", busy: true });
      await expect(frame()).toHaveCSS("opacity", "1");
      // What changes every few seconds is not written in the header.
      await expect(toggle()).toHaveText("AI 协作中");
      await picture("hidden-working");
      await pauseAtLowest();
      await expect(toggle()).toHaveText("AI 协作中 · 已暂停");
      await expect(toggle()).toHaveAccessibleName("AI 协作中 · 已暂停");
      await picture("hidden-paused");
      await set({ phase: "asking", busy: true });
      await expect(toggle()).toHaveText("AI 协作中 · 等你回答");
      await expect(page.locator("[data-assist-waiting]")).toHaveText(
        "AI 协作中 · 等你回答",
      );
      await picture("hidden-asking");
    }

    // 结束协作: the turn, the microphone, then the switch is as at first.
    await set({ phase: "ready", busy: false });
    await toggle().click();
    await box().fill("半句话");
    await page.evaluate(
      () => ((window as unknown as FakeWindow).__fake.calls.length = 0),
    );
    await endButton().focus();
    await page.keyboard.press("Enter");
    expect(await calls()).toEqual([["stop"], ["setMic", false]]);
    await expect(panel()).toHaveCount(0);
    await expect(endButton()).toHaveCount(0);
    await expect(toggle()).toBeFocused();
    await expect(toggle()).toHaveText("开启协作");
    await expect(toggle()).toHaveAttribute("aria-expanded", "false");
    await expect(frame()).not.toHaveClass(/is-live/);
    await expect(frame()).toHaveCSS("opacity", "0");
    await expect.poll(breath).toEqual([]);
    expect(await kept()).toBe("");
    await motionSettled(page);
    await shot("light-frame-ended");
    // The conversation and what was typed are still there.
    await toggle().click();
    await motionSettled(panel());
    await expect(box()).toHaveValue("半句话");
    await expect(panel().locator(".assist-user")).toContainText("开始吧");

    // Over a narrow canvas the frame stays round what the panel leaves.
    await go("SetAppearance", "dark");
    await resize(800, 600);
    await expect
      .poll(async () => (await panel().boundingBox())!.width)
      .toBe(340);
    const over = (await panel().boundingBox())!;
    const edge = (await frame().boundingBox())!;
    expect(Math.round(edge.x + edge.width)).toBe(Math.round(over.x - 6));
    await motionSettled(page);
    // The zoom controls and the map stand clear of the line (2 px wide), on
    // both sides.
    for (const what of [".canvas-zoom", ".canvas-minimap"]) {
      const b = (await page.locator(what).boundingBox())!;
      expect(edge.x + edge.width - 2 - (b.x + b.width), what).toBeGreaterThan(
        4,
      );
      expect(b.x - (edge.x + 2), what).toBeGreaterThan(4);
    }
    // And none of the controls is cut for it.
    expect(
      await page
        .locator(".canvas-zoom")
        .evaluate(
          (el) =>
            [el, ...el.querySelectorAll("button")].filter(
              (x) => x.scrollWidth > x.clientWidth,
            ).length,
        ),
    ).toBe(0);
    await shot("dark-frame-800-over");
    await button(HIDE).click();
    await motionSettled(page);
    await shot("dark-frame-800-hidden");
  } finally {
    await go("SetAppearance", "dark");
    await resize(1440, 860);
  }
});

test("an answer that comes to a hidden panel is said on the header's switch", async () => {
  await consent();
  await open();
  const news = "AI 协作中 · 有新回复";
  const status = page.locator("[data-assist-waiting]");
  const dot = toggle().locator(".canvas-assist-live");
  const nothing = async () => {
    await expect(toggle()).toHaveText("AI 协作中");
    await expect(dot).toHaveAttribute("data-held", "");
    await expect(status).toHaveText("");
  };
  const said = async () => {
    await expect(toggle()).toHaveText(news);
    await expect(toggle()).toHaveAccessibleName(news);
    await expect(dot).toHaveAttribute("data-held", "news");
    await expect(status).toHaveText(news);
  };
  const turn = async (phase: "acting" | "ready") =>
    set({ phase, busy: phase !== "ready" });

  // With the panel out, what comes is read there.
  await push({ kind: "user", id: "u1", text: "帮我看看这张图" });
  await nothing();
  await turn("acting");
  await button(HIDE).click();
  await nothing();
  await push({ kind: "assistant", id: "a1", text: "看好了，可以直接用。" });
  // (Not while the turn still runs.)
  await nothing();
  await turn("ready");
  await said();
  // Neither opened for it, nor a note over the canvas.
  await expect(panel()).toHaveCount(0);
  await expect(toast()).toHaveText("");
  // A new turn takes it back, and its end says it again.
  await turn("acting");
  await nothing();
  await turn("ready");
  await said();
  // Opened: it has been seen.
  await toggle().click();
  await expect(panel()).toBeVisible();
  await expect(toggle()).toHaveText("AI 协作中");
  await expect(status).toHaveText("");
  // Hidden again with nothing new, also after a turn that added nothing.
  await button(HIDE).click();
  await nothing();
  await turn("acting");
  await turn("ready");
  await nothing();

  // What hiding the panel itself writes (the real conversation notes a
  // sentence cut off by the microphone going) is no news.
  await toggle().click();
  await expect(panel()).toBeVisible();
  await page.evaluate(() => {
    const w = window as unknown as FakeWindow;
    w.__assistPanelQA!.session.setMic = async () => {
      // (Only as the panel closes.)
      if (document.querySelector(".assist-panel:not(.is-leaving)")) return;
      w.__fake.push({
        kind: "note",
        id: "n1",
        tone: "info",
        text: "语音对话已关闭",
      });
    };
  });
  await set({ mic: true });
  await button(HIDE).click();
  await expect(panel()).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      (window as unknown as FakeWindow).__fake.state.items.map((i) => i.id),
    ),
  ).toContain("n1");
  await nothing();

  // A canvas opened with the panel hidden starts from what it holds then.
  await open({ hidden: true });
  await turn("acting");
  await turn("ready");
  await nothing();
  await push({ kind: "assistant", id: "a2", text: "图片做好了。" });
  await said();
});

test("a turn that stops to wait behind a hidden panel is told; the person's own takeover is not told twice", async () => {
  await consent();
  await open({ hidden: true });
  const status = page.locator("[data-assist-waiting]");
  const paused = "AI 协作中 · 已暂停";
  await set({ phase: "thinking", busy: true });
  await expect(status).toHaveText("");
  // A step failed.
  await push({
    kind: "note",
    id: "n1",
    tone: "error",
    text: "语言模型服务暂时不可用，请稍后再试。",
  });
  await set({ phase: "paused", busy: false });
  await expect(toggle()).toHaveText(paused);
  await expect(status).toHaveText(paused);
  await set({ phase: "acting", busy: true });
  await expect(status).toHaveText("");
  // Taken over: the pause and its note come together, as the conversation says
  // them, and the pointer has spoken for it.
  await page.evaluate(() => {
    const fake = (window as unknown as FakeWindow).__fake;
    fake.set({ phase: "paused", busy: false });
    fake.push({
      kind: "note",
      id: "n2",
      tone: "info",
      text: "你已接管，AI 已暂停。改好后按“继续”或再发一句话，我接着做。",
    });
  });
  await expect(toggle()).toHaveText(paused);
  await expect(status).toHaveText("");
});

test("a note from the assistant stands below a banner at the top of the stage", async () => {
  await consent();
  try {
    for (const [width, height] of [
      [1440, 860],
      [800, 600],
    ]) {
      await resize(1440, 860);
      await open();
      await resize(width, height);
      const note = toast();
      const at = async () => (await note.boundingBox())!;
      await pointerDo("note", "已经暂停");
      await expect(note).toHaveClass(/is-on/);
      const free = (await at()).y;
      // Saving fails: the reason lies over the top of the stage (at 800 it is
      // at the foot, until a composer is out).
      await page.evaluate(() => {
        const app = window.go!.main!.App as unknown as Record<string, unknown>;
        app.SaveCanvas = async () => {
          throw new Error("磁盘已满");
        };
      });
      await page
        .locator(".canvas-stage")
        .hover({ position: { x: 60, y: 200 } });
      await page.mouse.wheel(0, 40);
      const banner = page.locator(".canvas-banner");
      await expect(banner).toBeVisible({ timeout: 8000 });
      await pointerDo("note", "已经暂停");
      await motionSettled(page);
      const b = (await banner.boundingBox())!;
      if (width === 1440) {
        await expect
          .poll(async () => (await at()).y)
          .toBeGreaterThanOrEqual(b.y + b.height);
        await shot("dark-note-banner");
      } else expect((await at()).y).toBeCloseTo(free, 0);
    }
  } finally {
    await resize(1440, 860);
  }
});

test("with reduced motion the pointer jumps and nothing breathes", async () => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  try {
    await open();
    await set({ phase: "thinking", busy: true });
    await expect(frame()).toHaveClass(/is-on/);
    const to = (await card("pic").boundingBox())!;
    await pointerDo("moveTo", to.x + 10, to.y + 10);
    const b = (await pointer().boundingBox())!;
    expect(Math.round(b.x)).toBe(Math.round(to.x + 10));
    expect(Math.round(b.y)).toBe(Math.round(to.y + 10));
    // What is drawn by a Web Animation fades in the short time too.
    await motionSettled(page);
    expect(
      await page.evaluate(
        (to) => {
          (window as unknown as FakeWindow).__assistPanelQA!.pointer.ring(to);
          return document
            .querySelector(".assist-ring")!
            .getAnimations()
            .map((a) => a.effect!.getTiming().duration);
        },
        { left: to.x, top: to.y, width: to.width, height: to.height },
      ),
    ).toEqual([120]);
    // No breath (a Web Animation, which animationName does not show) and no
    // loop anywhere in the drawing; the frame still says the state.
    await expect(frame()).toHaveCSS("opacity", "1");
    await motionSettled(page);
    expect(await animationsOf(".assist-host")).toBe(0);
    await set({ phase: "paused", busy: false });
    await expect(frame()).toHaveCSS("opacity", "0.3");
    await motionSettled(page);
    expect(await animationsOf(".assist-host")).toBe(0);
  } finally {
    await page.emulateMedia({ reducedMotion: null });
  }
});

// ---- the pointer's home (0.9.21) ----------------------------------------------

const home = () => panel().locator(".assist-home");
/** Shortens what the pointer waits after a turn, from the next turn's end. */
const waits = (times: { words?: number; dim?: number; home?: number }) =>
  page.evaluate((times) => {
    (window as unknown as FakeWindow).__assistPanelQA!.times = times;
  }, times);
/** The end of a turn, with what is waited out after it from the start. */
async function turnOver() {
  await set({ phase: "thinking", busy: true });
  await set({ phase: "ready", busy: false });
}
const tipOf = async () => {
  const b = (await pointer().boundingBox())!;
  return { x: Math.round(b.x), y: Math.round(b.y) };
};
const middleOf = async (id: string) => {
  const b = (await card(id).boundingBox())!;
  return {
    x: Math.round(b.x + b.width / 2),
    y: Math.round(b.y + b.height / 2),
  };
};
/** Moves the pointer and reads, in the same moment, where it is drawn: where
 * the glide starts from. */
const setOff = (to: { x: number; y: number }) =>
  page.evaluate((to) => {
    const el = document.querySelector<HTMLElement>(
      ".assist-host .assist-pointer",
    )!;
    const body = el.querySelector(".assist-pointer-body")!;
    const before = el.getBoundingClientRect();
    const stood = { hidden: el.hidden, x: before.left, y: before.top };
    void (window as unknown as FakeWindow).__assistPanelQA!.pointer.moveTo(
      to.x,
      to.y,
      "看这里",
    );
    const at = el.getBoundingClientRect();
    const middle = (selector: string) => {
      const r = document.querySelector(selector)?.getBoundingClientRect();
      return r && { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    };
    const svg = document
      .querySelector(".assist-home svg")
      ?.getBoundingClientRect();
    return {
      stood,
      x: at.left,
      y: at.top,
      width: body.getBoundingClientRect().width,
      mark: getComputedStyle(el.querySelector(".assist-pointer-badge")!)
        .opacity,
      words: getComputedStyle(el.querySelector(".assist-intent")!).opacity,
      small: el.classList.contains("is-small"),
      dim: el.classList.contains("is-dim"),
      travelling: el
        .getAnimations()
        .some(
          (a) =>
            "transform" in (a.effect as KeyframeEffect).getKeyframes()[0] &&
            a.playState !== "finished",
        ),
      // The home drawing's tip, and the middle of the switch's mark.
      home: svg && {
        x: svg.left + (svg.width * 2) / 22,
        y: svg.top + (svg.height * 2) / 24,
        width: svg.width,
      },
      mode: middle("[data-assist-toggle] .canvas-assist-icon")!,
    };
  }, to);
/** Where the glide under way ends, in the window. */
const headsFor = () =>
  pointer().evaluate((el) => {
    const host = el.closest(".assist-host")!.getBoundingClientRect();
    const to = new DOMMatrix((el as HTMLElement).style.transform);
    return {
      x: host.left + to.m41,
      y: host.top + to.m42,
      clip: getComputedStyle(el.parentElement!).overflow,
    };
  });
/** Notes whether a flight to or from home is ever begun from here on. */
const watchFlights = () =>
  pointer().evaluate((el) => {
    const w = window as unknown as { __flew: boolean };
    w.__flew = false;
    new MutationObserver(() => {
      if (el.classList.contains("is-small")) w.__flew = true;
    }).observe(el, { attributes: true });
  });
const flew = () =>
  page.evaluate(() => (window as unknown as { __flew: boolean }).__flew);
const near = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(Math.abs(a.x - b.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(1);
};
/** Resolves in the frame in which the flight home has begun: it lasts less
 * than a second, too short for a check that looks again now and then. */
const flying = () =>
  page.waitForFunction(() =>
    document
      .querySelector(".assist-host .assist-pointer")
      ?.classList.contains("is-small"),
  );
/** Resolves once the flight home has visibly left where it started. */
const underWay = () =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        let from: DOMRect | undefined;
        const look = () => {
          const el = document.querySelector(".assist-host .assist-pointer")!;
          if (el.classList.contains("is-small")) {
            const at = el.getBoundingClientRect();
            from ??= at;
            if (Math.hypot(at.x - from.x, at.y - from.y) > 12) return resolve();
          }
          requestAnimationFrame(look);
        };
        look();
      }),
  );
/** Keeps where the pointer is drawn in the frame it begins to fade out; null
 * while it has not. */
const watchFade = () =>
  pointer().evaluate((el) => {
    const w = window as unknown as { __faded: { x: number; y: number } | null };
    w.__faded = null;
    new MutationObserver(() => {
      if (w.__faded || !el.classList.contains("is-leaving")) return;
      const at = el.getBoundingClientRect();
      w.__faded = { x: Math.round(at.x), y: Math.round(at.y) };
    }).observe(el, { attributes: true });
  });
const fadedAt = () =>
  page.evaluate(
    () =>
      (window as unknown as { __faded: { x: number; y: number } | null })
        .__faded,
  );

test("the pointer waits at home beside the name, sets out from it, stays after the turn, dims and glides back", async () => {
  await consent();
  try {
    for (const [width, height] of [
      [1440, 860],
      [800, 600],
    ]) {
      await resize(width, height);
      await open();
      await expect(home()).toBeVisible();
      await expect(home()).toHaveAttribute("aria-hidden", "true");
      await expect(home()).not.toHaveClass(/is-away/);
      expect(await home().evaluate((el) => (el as HTMLElement).tabIndex)).toBe(
        -1,
      );
      // Beside the name, on its line, and the head no higher for it.
      const name = (await head().locator("h2").boundingBox())!;
      const drawing = (await home().locator("svg").boundingBox())!;
      expect(drawing.width).toBeCloseTo(18, 1);
      expect(drawing.x).toBeGreaterThanOrEqual(name.x + name.width);
      expect(
        Math.abs(drawing.y + drawing.height / 2 - (name.y + name.height / 2)),
      ).toBeLessThan(2);
      expect((await head().boundingBox())!.height).toBeLessThan(56);
      await home().hover();
      await expect(page.getByRole("tooltip")).toHaveText(
        "协作鼠标在这里待命，助手动手时从这里出发",
      );
      await page.mouse.move(10, 300);

      // It stays at home while the assistant only thinks or talks.
      await set({ phase: "thinking", busy: true });
      await expect(frame()).toHaveClass(/is-on/);
      await expect(pointer()).toBeHidden();
      await set({ phase: "acting", busy: true });
      await expect(pointer()).toBeHidden();
      await expect(home()).not.toHaveClass(/is-away/);
      await shot(`dark-home-${width}`);

      // Its first move: from exactly on the drawing, at its size, no mark.
      // (The text card: over a narrow canvas the panel lies over the picture.)
      const to = await middleOf("story");
      const start = await setOff(to);
      expect(start.stood.hidden).toBe(true);
      near(start, start.home!);
      expect(start.width).toBeCloseTo(start.home!.width, 1);
      expect(start.mark).toBe("0");
      // Nor its words, over the panel's head: they come on the way.
      expect(start.words).toBe("0");
      expect(start.travelling).toBe(true);
      await expect(home()).toHaveClass(/is-away/);
      await expect.poll(tipOf).toEqual(to);
      await expect(page.locator(".assist-intent")).toHaveCSS("opacity", "1");
      await expect(page.locator(".assist-pointer-body")).toHaveCSS(
        "scale",
        "none",
      );
      await expect(page.locator(".assist-pointer-badge")).toHaveCSS(
        "opacity",
        "1",
      );

      // The turn over, it stays; only its words go (the program's own waits).
      await set({ phase: "ready", busy: false });
      await expect(page.locator(".assist-intent")).toHaveText("");
      await expect(pointer()).toBeVisible();
      await expect(pointer()).not.toHaveClass(/is-dim/);
      await expect(pointer()).toHaveCSS("opacity", "1");
      expect(await tipOf()).toEqual(to);
      await home().hover();
      await expect(page.getByRole("tooltip")).toHaveText(
        "协作鼠标在画布上，闲下来会回到这里",
      );
      await page.mouse.move(10, 300);
      await shot(`dark-resting-${width}`);

      await waits({ words: 100, dim: 300, home: 60000 });
      await turnOver();
      await expect(pointer()).toHaveClass(/is-dim/);
      await expect(pointer()).toHaveCSS("opacity", "0.45");
      await shot(`dark-dimmed-${width}`);

      // Long idle: home, at full strength, shrinking, and across the panel.
      await waits({ words: 100, dim: 100, home: 500 });
      await turnOver();
      await flying();
      const going = await headsFor();
      expect(going.clip).toBe("visible");
      await expect(pointer()).not.toHaveClass(/is-dim/);
      await expect(home()).toHaveClass(/is-away/);
      const tip = await home()
        .locator("svg")
        .evaluate((el) => {
          const r = el.getBoundingClientRect();
          return {
            x: r.left + (r.width * 2) / 22,
            y: r.top + (r.height * 2) / 24,
          };
        });
      near(going, tip);
      await expect(pointer()).toBeHidden();
      await expect(home()).not.toHaveClass(/is-away/);
    }
  } finally {
    await resize(1440, 860);
  }
});

test("new work wakes the resting pointer where it stands, and turns it round on its way home", async () => {
  await consent();
  await open();
  const pic = await middleOf("pic");
  const story = await middleOf("story");
  await waits({ words: 100, dim: 200, home: 60000 });
  await set({ phase: "acting", busy: true });
  await pointerDo("moveTo", pic.x, pic.y);
  await expect.poll(tipOf).toEqual(pic);
  await set({ phase: "ready", busy: false });
  await expect(pointer()).toHaveClass(/is-dim/);
  // Thinking is not work on the canvas: it rests on.
  await set({ phase: "thinking", busy: true });
  await expect(pointer()).toHaveClass(/is-dim/);
  await set({ phase: "acting", busy: true });
  await expect(pointer()).not.toHaveClass(/is-dim/);
  await expect(pointer()).toHaveCSS("opacity", "1");
  expect(await tipOf()).toEqual(pic);
  // A move goes on from where it stands.
  await set({ phase: "ready", busy: false });
  await expect(pointer()).toHaveClass(/is-dim/);
  const on = await setOff(story);
  expect(on.dim).toBe(false);
  near(on, on.stood);
  await expect.poll(tipOf).toEqual(story);

  // On its way home a move turns it round from where it is drawn.
  await waits({ words: 100, dim: 100, home: 300 });
  await turnOver();
  await flying();
  await waits({ words: 100, dim: 60000, home: 60000 });
  await underWay();
  const turned = await setOff(pic);
  expect(turned.stood.hidden).toBe(false);
  near(turned, turned.stood);
  expect(turned.small).toBe(false);
  await expect.poll(tipOf).toEqual(pic);
  await expect(home()).toHaveClass(/is-away/);
  await page.waitForTimeout(1200);
  await expect(pointer()).toBeVisible();

  // Acting, with nowhere named to go, also calls it back onto the stage.
  await waits({ words: 100, dim: 100, home: 300 });
  await turnOver();
  await underWay();
  await set({ phase: "acting", busy: true });
  await expect(pointer()).not.toHaveClass(/is-small/);
  const host = (await page.locator(".assist-host").boundingBox())!;
  await expect
    .poll(async () => (await tipOf()).x)
    .toBeLessThanOrEqual(host.x + host.width);
  await page.waitForTimeout(1200);
  await expect(pointer()).toBeVisible();
  await expect(home()).toHaveClass(/is-away/);
});

test("at rest the pointer goes with the canvas, under the stage's edge and back", async () => {
  await consent();
  await open();
  const host = (await page.locator(".assist-host").boundingBox())!;
  await waits({ words: 100, dim: 60000, home: 60000 });
  await set({ phase: "acting", busy: true });
  const to = await middleOf("pic");
  await pointerDo("moveTo", to.x, to.y);
  await expect.poll(tipOf).toEqual(to);
  await set({ phase: "ready", busy: false });
  /** How far the tip is from the picture's middle, as shares of the card. */
  const off = async () => {
    const c = (await card("pic").boundingBox())!;
    const t = (await pointer().boundingBox())!;
    return Math.max(
      Math.abs((t.x - c.x) / c.width - 0.5),
      Math.abs((t.y - c.y) / c.height - 0.5),
    );
  };
  const drag = async (dx: number, dy: number) => {
    const from = { x: host.x + 30, y: host.y + host.height - 200 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + dx, from.y + dy, { steps: 6 });
    await page.mouse.up();
  };
  const before = (await card("pic").boundingBox())!;
  await drag(120, 40);
  await expect
    .poll(async () => (await card("pic").boundingBox())!.x)
    .toBeCloseTo(before.x + 120, 0);
  await expect.poll(off).toBeLessThan(0.02);
  // A zoom too, in every frame of its glide and not only where it ends.
  const strayed = page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const el = document.querySelector(".assist-host .assist-pointer")!;
        const picture = document.querySelector('[data-card="pic"]')!;
        const until = performance.now() + 800;
        let worst = 0;
        const look = () => {
          const c = picture.getBoundingClientRect();
          const t = el.getBoundingClientRect();
          worst = Math.max(
            worst,
            Math.abs((t.left - c.left) / c.width - 0.5),
            Math.abs((t.top - c.top) / c.height - 0.5),
          );
          if (performance.now() < until) requestAnimationFrame(look);
          else resolve(worst);
        };
        look();
      }),
  );
  await page.getByRole("button", { name: "放大", exact: true }).click();
  expect(await strayed).toBeLessThan(0.02);
  await expect
    .poll(async () => (await card("pic").boundingBox())!.width)
    .toBeGreaterThan(before.width * 1.1);
  await motionSettled(page);
  await expect.poll(off).toBeLessThan(0.02);

  // Past the edge it is not drawn (nor over the panel), its place kept.
  const far = host.x + host.width + 40 - (await tipOf()).x;
  await drag(far, 0);
  await expect(pointer()).toHaveClass(/is-off/);
  await expect(pointer()).toBeHidden();
  await expect(home()).toHaveClass(/is-away/);
  await drag(-far, 0);
  await expect(pointer()).toBeVisible();
  await expect.poll(off).toBeLessThan(0.02);
  await expect(page.locator(".assist-flight")).toHaveCSS("overflow", "hidden");

  // While it only thinks too: the cards may be moved under it then.
  await set({ phase: "thinking", busy: true });
  await drag(-60, -20);
  await expect.poll(off).toBeLessThan(0.02);
  await drag(far + 60, 0);
  await expect(pointer()).toHaveClass(/is-off/);
  await drag(-far - 60, 0);
  await expect(pointer()).toBeVisible();
  await expect.poll(off).toBeLessThan(0.02);
  // And a narrower window does not push it off what it points at.
  await drag(host.x + host.width - 10 - (await tipOf()).x, 0);
  const view = await page.evaluate(() => ({
    w: window.innerWidth,
    h: window.innerHeight,
  }));
  await resize(view.w - 60, view.h);
  await expect(pointer()).toHaveClass(/is-off/);
  await resize(view.w, view.h);
  await expect(pointer()).not.toHaveClass(/is-off/);
  await expect.poll(off).toBeLessThan(0.02);
  await set({ phase: "ready", busy: false });
  expect(await off()).toBeLessThan(0.02);

  // Left out there, it is simply at home when its time comes: no flight.
  await drag(far, 0);
  await expect(pointer()).toHaveClass(/is-off/);
  await watchFlights();
  await waits({ words: 100, dim: 100, home: 400 });
  await turnOver();
  await expect(home()).not.toHaveClass(/is-away/);
  await expect(pointer()).toBeHidden();
  expect(await flew()).toBe(false);
});

test("with the panel hidden it sets out from the header's switch and fades into it", async () => {
  await consent();
  await open({ hidden: true });
  await expect(panel()).toHaveCount(0);
  const to = await middleOf("pic");
  await set({ phase: "acting", busy: true });
  const start = await setOff(to);
  expect(start.stood.hidden).toBe(true);
  near(start, start.mode);
  expect(start.mark).toBe("0");
  await expect.poll(tipOf).toEqual(to);
  await shot("dark-hidden-resting");

  await waits({ words: 100, dim: 100, home: 300 });
  await turnOver();
  await flying();
  near(await headsFor(), start.mode);
  // It fades as it arrives there.
  await page.waitForFunction(() =>
    document
      .querySelector(".assist-host .assist-pointer")
      ?.classList.contains("is-leaving"),
  );
  await expect(pointer()).toBeHidden();

  // Out again, and the panel shown: the drawing says it is on the canvas.
  await set({ phase: "acting", busy: true });
  await pointerDo("moveTo", to.x, to.y);
  await toggle().click();
  await expect(home()).toHaveClass(/is-away/);
});

test("paused it stays as it is; 结束协作 fades it out where it is", async () => {
  await consent();
  await open();
  await waits({ words: 100, dim: 300, home: 600 });
  const to = await middleOf("pic");
  await set({ phase: "acting", busy: true });
  await pointerDo("moveTo", to.x, to.y);
  await expect.poll(tipOf).toEqual(to);
  await set({ phase: "paused", busy: false });
  await expect(pointer()).toHaveCSS("opacity", "0.56");
  await page.waitForTimeout(1200);
  await expect(pointer()).toBeVisible();
  await expect(pointer()).not.toHaveClass(/is-dim/);
  await expect(home()).toHaveClass(/is-away/);
  expect(await tipOf()).toEqual(to);
  // Stopped there, the waits begin again. (Home late enough that the dim one
  // is seen.)
  await waits({ words: 100, dim: 300, home: 60000 });
  await set({ phase: "ready", busy: false });
  await expect(pointer()).toHaveClass(/is-dim/);

  await waits({ words: 100, dim: 60000, home: 60000 });
  await set({ phase: "acting", busy: true });
  await watchFlights();
  await watchFade();
  await endButton().click();
  await expect(panel()).toHaveCount(0);
  await expect(pointer()).toBeHidden();
  expect(await flew()).toBe(false);
  near((await fadedAt())!, to);
  await toggle().click();
  await expect(home()).toBeVisible();
  await expect(home()).not.toHaveClass(/is-away/);
});

test("taken over before it is on the canvas, it goes back home", async () => {
  await consent();
  await open();
  await waits({ words: 100, dim: 60000, home: 60000 });
  const to = await middleOf("story");
  await set({ phase: "acting", busy: true });
  // (In one go: it is still on the home drawing, off the canvas.)
  await page.evaluate((to) => {
    const w = window as unknown as FakeWindow;
    void w.__assistPanelQA!.pointer.moveTo(to.x, to.y, "看这里");
    w.__assistPanelQA!.pointer.takeover();
    w.__fake.set({ phase: "paused", busy: false });
  }, to);
  await expect(toast()).toContainText("你已接管");
  await expect(pointer()).toBeHidden();
  await expect(home()).not.toHaveClass(/is-away/);
});

test("a home that goes during the flight is not landed on; with none in sight it fades where it is", async () => {
  await consent();
  await open();
  await waits({ words: 100, dim: 60000, home: 60000 });
  const to = await middleOf("story");
  await set({ phase: "acting", busy: true });
  await pointerDo("moveTo", to.x, to.y);
  await expect.poll(tipOf).toEqual(to);
  await waits({ words: 100, dim: 100, home: 300 });
  await turnOver();
  await flying();
  await watchFade();
  // The panel is put away on the way there: no drawing to land on.
  await page.evaluate(
    (close) => (document.querySelector(close) as HTMLElement).click(),
    CLOSE,
  );
  await expect(pointer()).toBeHidden();
  expect(await fadedAt()).not.toBeNull();

  // Called out again while it fades there, it is whole: not the small one that
  // was flying home.
  await open();
  await waits({ words: 100, dim: 60000, home: 60000 });
  await set({ phase: "acting", busy: true });
  await pointerDo("moveTo", to.x, to.y);
  await expect.poll(tipOf).toEqual(to);
  await waits({ words: 100, dim: 100, home: 300 });
  await turnOver();
  await flying();
  await waits({ words: 100, dim: 60000, home: 60000 });
  const again = await page.evaluate(
    ({ close, to }) =>
      new Promise<{ fading: boolean; small: boolean }>((done) => {
        const el = document.querySelector<HTMLElement>(
          ".assist-host .assist-pointer",
        )!;
        new MutationObserver((_, watch) => {
          if (!el.classList.contains("is-leaving")) return;
          watch.disconnect();
          const fading = el.classList.contains("is-small");
          void (
            window as unknown as FakeWindow
          ).__assistPanelQA!.pointer.moveTo(to.x, to.y, "看这里");
          done({ fading, small: el.classList.contains("is-small") });
        }).observe(el, { attributes: true });
        (document.querySelector(close) as HTMLElement).click();
      }),
    { close: CLOSE, to },
  );
  expect(again).toEqual({ fading: true, small: false });
  await expect(pointer()).toBeVisible();
  await expect(page.locator(".assist-pointer-badge")).toHaveCSS("opacity", "1");
  await expect(page.locator(".assist-intent")).toHaveCSS("opacity", "1");

  // Neither the drawing nor the switch's mark: it is simply there, at its
  // resting place, and later leaves from where it stands.
  await open({ hidden: true });
  await page
    .locator("[data-assist-toggle] .canvas-assist-icon")
    .evaluate((el) => ((el as HTMLElement).style.display = "none"));
  const host = (await page.locator(".assist-host").boundingBox())!;
  const pic = await middleOf("pic");
  await waits({ words: 100, dim: 60000, home: 60000 });
  await set({ phase: "acting", busy: true });
  const start = await setOff(pic);
  expect(start.stood.hidden).toBe(true);
  expect(start.small).toBe(false);
  near(start, { x: host.x + host.width - 96, y: host.y + host.height * 0.42 });
  await expect.poll(tipOf).toEqual(pic);
  await watchFlights();
  await watchFade();
  await waits({ words: 100, dim: 100, home: 300 });
  await turnOver();
  await expect(pointer()).toBeHidden();
  expect(await flew()).toBe(false);
  near((await fadedAt())!, pic);
});

test("with reduced motion the pointer is there or not there, and its home still says which", async () => {
  await consent();
  await page.emulateMedia({ reducedMotion: "reduce" });
  try {
    await open();
    await waits({ words: 100, dim: 100, home: 500 });
    const to = await middleOf("pic");
    await set({ phase: "acting", busy: true });
    const start = await setOff(to);
    // At once where it points, whole: no glide, no growing.
    near(start, to);
    expect(start.travelling).toBe(false);
    expect(start.small).toBe(false);
    expect(start.mark).toBe("1");
    await expect(home()).toHaveClass(/is-away/);
    await watchFlights();
    await set({ phase: "ready", busy: false });
    await expect(home()).not.toHaveClass(/is-away/);
    await expect(pointer()).toBeHidden();
    expect(await flew()).toBe(false);
  } finally {
    await page.emulateMedia({ reducedMotion: null });
  }
});

/** A press, and what it set going one frame later. */
const press = (selector: string) =>
  page.evaluate(async (selector) => {
    (document.querySelector(selector) as HTMLElement).click();
    await new Promise((done) => requestAnimationFrame(done));
    const panel = document.querySelector<HTMLElement>(".assist-panel");
    const stage = document.querySelector(".canvas-stage")!;
    return {
      stage: Math.round(stage.getBoundingClientRect().width),
      moving: (panel?.getAnimations() ?? []).map(
        (a) => (a as CSSTransition).transitionProperty,
      ),
      leaving: !!panel?.classList.contains("is-leaving"),
      inert: !!panel?.inert,
      // How far it reaches past the canvas's right edge: it is on its way.
      beyond: panel
        ? Math.round(
            panel.getBoundingClientRect().right -
              panel.parentElement!.getBoundingClientRect().right,
          )
        : 0,
    };
  }, selector);
const TOGGLE = "[data-assist-toggle]";
const CLOSE = `.assist-panel [aria-label="${HIDE}"]`;

test("the panel slides in and out, the layout changing once; what it holds goes at the press", async () => {
  await consent();
  await open({ panel: false });
  // Every width the stage takes from here.
  await page.evaluate(async () => {
    const w = window as unknown as { __widths: number[] };
    w.__widths = [];
    new ResizeObserver(([e]) =>
      w.__widths.push(Math.round(e.contentRect.width)),
    ).observe(document.querySelector(".canvas-stage")!);
    await new Promise((done) => setTimeout(done, 100));
  });
  const widths = () =>
    page.evaluate(() =>
      (window as unknown as { __widths: number[] }).__widths.splice(0),
    );
  const [full] = await widths();

  // In: the stage has its width from the first frame; only the panel moves.
  const coming = await press(TOGGLE);
  expect(coming).toMatchObject({
    stage: full - 380,
    moving: ["translate"],
    leaving: false,
    inert: false,
  });
  expect(coming.beyond).toBeGreaterThan(0);
  // A picture with the slide held part of the way.
  const held = (at: number) =>
    panel().evaluate(
      (el, at) =>
        el.getAnimations().forEach((a) => {
          a.pause();
          a.currentTime = at;
        }),
      at,
    );
  const goOn = () =>
    panel().evaluate((el) => el.getAnimations().forEach((a) => a.play()));
  if (shots) {
    await held(40);
    await page.screenshot({
      path: path.join(shots, "assist-dark-sliding.png"),
    });
    await goOn();
  }
  await motionSettled(panel());
  expect(
    await panel().evaluate(
      (el) =>
        el.getBoundingClientRect().right -
        el.parentElement!.getBoundingClientRect().right,
    ),
  ).toBe(0);
  expect(await widths()).toEqual([full - 380]);

  // Out: the stage is whole under it at once, and the voice chat and the
  // reading are let go at the press, with the panel still on its way.
  await talk().click();
  await panel().evaluate((el) => (el.dataset.qa = "first"));
  await page.evaluate(
    () => ((window as unknown as FakeWindow).__fake.calls.length = 0),
  );
  const going = await press(CLOSE);
  expect(going).toMatchObject({
    stage: full,
    moving: ["translate"],
    leaving: true,
    inert: true,
  });
  expect(await calls()).toEqual([["setMic", false]]);
  if (shots) {
    // (No wait: a panel that has not left in time is taken away.)
    await held(30);
    await page.screenshot({
      path: path.join(shots, "assist-dark-leaving.png"),
    });
    await goOn();
  }
  await expect(panel()).toHaveCount(0);
  await expect(toggle()).toBeFocused();
  expect(await widths()).toEqual([full]);

  // Pressed again on its way out, it turns back: the same one, with its words.
  await toggle().click();
  await motionSettled(panel());
  await box().fill("半句话");
  await panel().evaluate((el) => (el.dataset.qa = "kept"));
  expect((await press(TOGGLE)).leaving).toBe(true);
  expect((await press(TOGGLE)).leaving).toBe(false);
  await expect(box()).toBeFocused();
  await expect(box()).toHaveValue("半句话");
  await motionSettled(panel());
  // (Past the time after which a panel that left is taken away.)
  await page.waitForTimeout(600);
  await expect(panel()).toHaveAttribute("data-qa", "kept");

  // A canvas opened with the panel as it was left: it is just there.
  await page.evaluate(() => (window.location.hash = "#/canvas"));
  await expect(panel()).toHaveCount(0);
  await page.evaluate(
    (id) => (window.location.hash = `#/canvas/${id}`),
    canvasID,
  );
  await expect(panel()).toBeVisible();
  expect(
    await panel().evaluate((el) => ({
      moving: el.getAnimations().length,
      slides: el.classList.contains("slides"),
    })),
  ).toEqual({ moving: 0, slides: false });

  // Reduced motion: it fades where it stands, and leaves the same way.
  await page.emulateMedia({ reducedMotion: "reduce" });
  try {
    await button(HIDE).click();
    await expect(panel()).toHaveCount(0);
    const faded = await press(TOGGLE);
    expect(faded).toMatchObject({ moving: ["opacity"], beyond: 0 });
    await motionSettled(panel());
    expect(await press(CLOSE)).toMatchObject({
      moving: ["opacity"],
      beyond: 0,
      leaving: true,
    });
    await expect(panel()).toHaveCount(0);
  } finally {
    await page.emulateMedia({ reducedMotion: null });
  }
});

test("a thinking row where the answer will land; what comes fades in, what was said does not again", async () => {
  await consent();
  await open();
  const thinking = panel().locator(".assist-thinking");
  const fresh = panel().locator(".assist-item.is-new");
  const changed = panel().locator(".assist-action > svg.is-changed");
  const animation = (at: ReturnType<typeof panel>) =>
    at.evaluate((el) => getComputedStyle(el).animationName);
  await push({ kind: "user", id: "u1", text: "开始吧" });
  await expect(thinking).toHaveCount(0);
  await set({ phase: "thinking", busy: true });
  await expect(thinking).toHaveText("正在想");
  // It is not something that was said.
  await expect(panel().locator(".assist-item")).toHaveCount(1);
  await motionSettled(panel());
  await shot("dark-thinking");
  await push({
    kind: "assistant",
    id: "a1",
    text: "先看一下画布。",
    streaming: true,
  });
  await expect(thinking).toHaveCount(0);
  await expect(fresh).toHaveCount(2);
  // Answered once: a later step of the turn brings no row back.
  await set({ phase: "thinking", busy: true });
  await expect(thinking).toHaveCount(0);
  expect(await animation(fresh.first())).toBe("assist-item-in");

  await push(
    {
      kind: "action",
      id: "t1",
      tool: "arrange",
      label: "整理画布",
      state: "running",
    },
    {
      kind: "question",
      id: "q1",
      question: "继续吗？",
      options: ["继续"],
      purpose: "ask",
      state: "open",
    },
  );
  await expect(changed).toHaveCount(0);
  await page.evaluate(() => {
    const fake = (window as unknown as FakeWindow).__fake;
    fake.set({
      items: fake.state.items.map((i) =>
        i.id === "t1" && i.kind === "action" ? { ...i, state: "done" } : i,
      ),
    });
  });
  await expect(changed).toHaveCount(1);
  await panel().getByRole("button", { name: "跳过" }).click();
  await expect(panel().locator(".assist-card-said.is-new")).toHaveText(
    "已跳过",
  );

  // Hidden and shown again: all of it is there, and none of it comes anew.
  await button(HIDE).click();
  await expect(panel()).toHaveCount(0);
  await toggle().click();
  await expect(panel().locator(".assist-item")).toHaveCount(4);
  await expect(fresh).toHaveCount(0);
  await expect(changed).toHaveCount(0);
  await expect(panel().locator(".assist-card-said.is-new")).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: "reduce" });
  try {
    await push({ kind: "assistant", id: "a9", text: "好了。" });
    expect(await animation(fresh)).toBe("fade-in");
  } finally {
    await page.emulateMedia({ reducedMotion: null });
  }
});

test("what was said never moves back down from one step of a turn to the next", async () => {
  await consent();
  await open();
  // A list longer than the panel, kept at its end.
  await push(
    ...Array.from({ length: 30 }, (_, i) => ({
      kind: "assistant",
      id: `old${i}`,
      text: `第 ${i + 1} 句。`,
    })),
    { kind: "user", id: "u1", text: "开始吧" },
  );
  const tops: number[] = [];
  const look = async () => {
    await motionSettled(panel());
    tops.push((await panel().locator(".assist-bubble").boundingBox())!.y);
  };
  const step = async (n: number) => {
    await set({ phase: "thinking", busy: true });
    await look();
    await set({ phase: "acting" });
    await push({
      kind: "action",
      id: `step${n}`,
      tool: "arrange",
      label: "整理画布",
      state: "running",
    });
    await look();
  };
  for (const n of [1, 2, 3]) await step(n);
  // Upwards only, as the list grows.
  expect(tops).toEqual([...tops].sort((a, b) => b - a));
  await expect(panel().locator(".assist-thinking")).toHaveCount(0);
});

test("nothing moves under the hand while a turn runs, in five languages", async () => {
  await consent();
  const head = panel().locator(".assist-head");
  const pauseButton = panel().locator(".assist-pause");
  const at = async (selector: string) =>
    (await panel().locator(selector).boundingBox())!;
  /** The head's height, and what stands in it, for the message. */
  const headNow = () =>
    head.evaluate((el) => ({
      height: el.getBoundingClientRect().height,
      parts: Array.from(el.children)
        .map((c) => Math.round(c.getBoundingClientRect().width))
        .join(" "),
    }));
  try {
    for (const lang of ["zh-CN", "en", "vi", "ja", "ko"]) {
      await go("SetInterfaceLanguage", lang);
      for (const [width, height] of [
        [1440, 860],
        [800, 600],
      ]) {
        const what = `${lang} ${width}`;
        await resize(width, height);
        await open();
        await push({ kind: "user", id: "u1", text: "开始吧" });
        const ready = await headNow();
        for (const [phase, busy] of [
          ["thinking", true],
          ["acting", true],
          ["asking", true],
          ["waiting", true],
          ["paused", false],
          ["listening", false],
        ] as const) {
          await set({ phase, busy });
          await expect(panel().locator(".assist-phase")).toHaveAttribute(
            "data-phase",
            phase,
          );
          const now = await headNow();
          expect(now.height, `${what} ${phase}: ${now.parts}`).toBe(
            ready.height,
          );
          expect(await clipped(), `${what} ${phase}`).toEqual([]);
          if (phase !== "listening") {
            await expect(pauseButton, what).toBeInViewport({ ratio: 1 });
            // Over the canvas an icon of the same name; beside it, in words.
            await expect(pauseButton).toHaveAccessibleName(/\S/);
            expect((await pauseButton.textContent())!.length > 0, what).toBe(
              width > 1100,
            );
          }
          if (phase === "asking" && ["vi", "ja"].includes(lang)) {
            await motionSettled(panel());
            await shot(`dark-head-${lang}-${width}`);
          }
        }

        // The box is as tall while it waits for an answer, or is paused, as
        // while it thinks: every placeholder fits its two lines. (A field is
        // sized when its words change, not its placeholder: typing and
        // emptying it lays the placeholder out.)
        const boxNow = async () => {
          await box().fill("改");
          await box().fill("");
          await motionSettled(panel());
          return (await at(".assist-box")).height;
        };
        await set({ phase: "thinking", busy: true });
        const thinkingBox = await boxNow();
        // (A third line would be some 22 px; two lines of words round to a
        // pixel more than two empty ones.)
        const sameBox = async (state: string) => {
          expect(
            Math.abs((await boxNow()) - thinkingBox),
            `${what} ${state}`,
          ).toBeLessThan(3);
          if (!shots) return;
          fs.mkdirSync(shots, { recursive: true });
          await panel()
            .locator(".assist-foot")
            .screenshot({
              path: path.join(
                shots,
                `assist-box-${lang}-${width}-${state}.png`,
              ),
            });
        };
        for (const [n, purpose, options] of [
          [1, "ask", ["甲", "乙"]],
          [2, "ask", []],
          [3, "approve", ["甲", "乙"]],
        ] as const) {
          await push({
            kind: "question",
            id: `h${n}`,
            question: "问题",
            options,
            purpose,
            state: "open",
          });
          await set({ phase: "thinking", busy: true });
          const running = await at(".assist-box");
          await set({ phase: "asking" });
          // At the press of the phase alone, and with the placeholder laid out.
          expect(await at(".assist-box"), `${what} h${n}`).toEqual(running);
          await sameBox(`h${n}`);
        }
        await set({ phase: "paused", busy: false });
        await expect(sendButton()).toHaveAttribute(
          "data-assist-send",
          "resume",
        );
        await sameBox("paused");

        // The first typed letter brings 停止 and pushes nothing along.
        await set({ phase: "thinking", busy: true });
        const before = [await at(".assist-talk"), await at(".assist-speak")];
        await box().fill("改");
        await expect(panel().locator(".assist-stop")).toBeVisible();
        expect(
          [await at(".assist-talk"), await at(".assist-speak")],
          what,
        ).toEqual(before);
        // Everything of the row on one line, with the word on the pill.
        await expect(talkWord(), what).toHaveCount(1);
        expect(await oneLine(), what).toBe(true);
        expect(await clipped(), what).toEqual([]);
        // Words being written down do not move the box.
        await motionSettled(panel());
        const foot = await at(".assist-box");
        await set({ transcribing: true });
        await expect(panel().locator(".assist-transcribing")).toBeVisible();
        expect(await at(".assist-box"), what).toEqual(foot);
        if (lang === "zh-CN" && width === 800) {
          await motionSettled(panel());
          await shot("dark-over-800-listening");
        }
        await set({ transcribing: false });
        // The pill stays under the press that opens the voice chat.
        const pill = await at(".assist-talk");
        const picture = async (state: string) => {
          if (!shots) return;
          await page.mouse.move(10, 10);
          await motionSettled(panel());
          await panel()
            .locator(".assist-foot")
            .screenshot({
              path: path.join(
                shots,
                `assist-foot-${lang}-${width}-${state}.png`,
              ),
            });
        };
        await picture("off-typed");
        await panel().locator(".assist-talk").click();
        await expect(panel().locator(".assist-levels")).toBeVisible();
        expect(await at(".assist-talk"), what).toEqual(pill);
        await expect(talkWord(), what).toHaveCount(1);
        expect(await oneLine(), what).toBe(true);
        await picture("on");
        await panel().locator(".assist-talk").click();
        await box().fill("");
        // The bars of a sound take the loudspeaker's place: the same button,
        // as large and by the same name.
        const speaker = panel().locator(".assist-speak");
        const spoken = (await speaker.getAttribute("aria-label"))!;
        const still = await at(".assist-speak");
        await set({ reading: true });
        await expect(speaker.locator(".assist-reading i")).toHaveCount(3);
        expect(await at(".assist-speak"), what).toEqual(still);
        await expect(speaker, what).toHaveAccessibleName(spoken);
        await set({ reading: false });
        await expect(speaker.locator(".assist-reading")).toHaveCount(0);
      }
    }
  } finally {
    await go("SetInterfaceLanguage", "zh-CN");
    await resize(1440, 860);
  }
});

test("the panel's buttons under the pointer and pressed, in both themes", async () => {
  await consent();
  try {
    for (const mode of ["dark", "light"] as const) {
      await go("SetAppearance", mode);
      await open();
      await push(...everything());
      await set({ phase: "thinking", busy: true });
      await box().fill("改成黄昏");
      const under = async (selector: string, name: string) => {
        await panel().locator(selector).first().hover();
        await motionSettled(panel());
        await shot(`${mode}-hover-${name}`);
        await page.mouse.down();
        await motionSettled(panel());
        await shot(`${mode}-press-${name}`);
        // Let go off the button: nothing is done.
        await page.mouse.move(10, 10);
        await page.mouse.up();
      };
      await under(".assist-send", "send");
      await under(".assist-pause", "pause");
      await under(".assist-head .assist-icon", "new");
      // A button that is on answers the pointer as well.
      const reading = panel().locator(".assist-speak");
      await expect(reading).toHaveAttribute("aria-pressed", "true");
      await motionSettled(panel());
      const ground = () =>
        reading.evaluate((el) => getComputedStyle(el).backgroundColor);
      const rest = await ground();
      await under(".assist-speak", "speak");
      await reading.hover();
      await expect.poll(ground).not.toBe(rest);
      expect(await calls()).toEqual([]);
    }
  } finally {
    await go("SetAppearance", "dark");
  }
});

/** Boxes of the canvas's own controls, and whether any two overlap. */
async function controls() {
  const of = async (selector: string) =>
    (await page.locator(selector).boundingBox())!;
  const boxes = {
    toolbar: await of(".canvas-toolbar"),
    zoom: await of(".canvas-zoom"),
    minimap: await of(".canvas-minimap"),
  };
  const all = Object.values(boxes);
  const overlap = all.some((a, i) =>
    all.some(
      (b, j) =>
        i < j &&
        a.x < b.x + b.width &&
        b.x < a.x + a.width &&
        a.y < b.y + b.height &&
        b.y < a.y + a.height,
    ),
  );
  return { ...boxes, overlap };
}

test("docked in a wide window, over the canvas in a narrow one; the controls keep clear", async () => {
  await consent();
  await open({ panel: false });
  const stage = () => page.locator(".canvas-stage").boundingBox();
  const full = (await stage())!;
  expect((await controls()).overlap).toBe(false);
  // With the panel closed the bar is in the middle of the stage at the width
  // the program opens with, and selecting a card (delete joins it at the right
  // end) does not move it.
  const first = page.locator(".canvas-toolbar-btn").first();
  const restAt = (await first.boundingBox())!;
  await expect
    .poll(async () => {
      const bar = (await page.locator(".canvas-toolbar").boundingBox())!;
      return Math.abs(bar.x + bar.width / 2 - (full.x + full.width / 2));
    })
    .toBeLessThanOrEqual(1);
  await card("story").click({ position: { x: 14, y: 10 } });
  await expect(page.locator(".canvas-toolbar .canvas-remove")).toBeVisible();
  expect((await first.boundingBox())!.x).toBe(restAt.x);
  await page.keyboard.press("Escape");
  const title = page.locator(".canvas-title");
  const titleAt = (await title.boundingBox())!;
  await toggle().click();
  await motionSettled(panel());
  await expect.poll(async () => (await panel().boundingBox())!.width).toBe(380);
  await expect.poll(async () => (await stage())!.width).toBe(full.width - 380);
  // The header is as wide as before: docking does not make it the narrow one.
  await expect(page.locator(".canvas-bar")).not.toHaveClass(/is-narrow/);
  expect(await title.boundingBox()).toEqual(titleAt);
  let now = await controls();
  expect(now.overlap).toBe(false);
  // At the width the program opens with, the whole toolbar is still in sight.
  await expect
    .poll(() =>
      page
        .locator(".canvas-toolbar")
        .evaluate((el) => el.scrollWidth - el.clientWidth),
    )
    .toBeLessThanOrEqual(0);
  await expect(toggle()).toBeInViewport({ ratio: 1 });
  const docked = (await panel().boundingBox())!;
  for (const b of [now.toolbar, now.zoom, now.minimap])
    expect(b.x + b.width).toBeLessThanOrEqual(docked.x);
  try {
    // Under 1100 the panel lies over the right edge; here the controls still
    // have room beside it.
    await resize(1090, 760);
    await expect
      .poll(async () => (await panel().boundingBox())!.width)
      .toBe(340);
    const over = (await panel().boundingBox())!;
    const s = (await stage())!;
    expect(Math.round(over.x + over.width)).toBe(Math.round(s.x + s.width));
    await expect.poll(async () => (await controls()).overlap).toBe(false);
    now = await controls();
    for (const b of [now.toolbar, now.zoom, now.minimap])
      expect(b.x + b.width).toBeLessThanOrEqual(over.x + 1);
    await shot("dark-over-1090");
    // The smallest window the program allows: the panel fits and nothing
    // scrolls sideways.
    await resize(800, 600);
    await expect
      .poll(async () => (await panel().boundingBox())!.width)
      .toBe(340);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    const small = (await panel().boundingBox())!;
    expect(small.x + small.width).toBeLessThanOrEqual(800);
    await expect(box()).toBeInViewport();
    await expect(sendButton()).toBeInViewport();
    await expect(button(HIDE)).toBeInViewport();
    expect((await controls()).overlap).toBe(false);
    await shot("dark-over-800");
    // The pointer stays clear of the panel.
    const ground = (await page.locator(".assist-host").boundingBox())!;
    expect(ground.x + ground.width).toBeLessThanOrEqual(small.x + 1);
    await button(HIDE).click();
    await expect(panel()).toHaveCount(0);
    expect((await controls()).overlap).toBe(false);
  } finally {
    await resize(1440, 860);
  }
});

test("opened and worked by the keyboard alone", async () => {
  await open({ panel: false });
  await toggle().focus();
  await page.keyboard.press("Enter");
  await expect(box()).toBeFocused();
  // Every control of the panel is reached by Tab from its start.
  await panel().focus();
  const reached = new Set<string>();
  for (let i = 0; i < 24; i++) {
    await page.keyboard.press("Tab");
    const name = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el?.closest(".assist-panel")) return "";
      return (
        el.getAttribute("aria-label") ??
        el.getAttribute("data-assist-idea") ??
        el.tagName
      );
    });
    if (name) reached.add(name);
  }
  for (const name of [
    "历史对话",
    "新对话",
    "协作助手设置",
    HIDE,
    "continue",
    "story",
    "pictures",
    "给协作助手的话",
    "语言模型",
    "语音对话",
    "朗读",
    "发送",
  ])
    expect([...reached], name).toContain(name);
  await button(HIDE).focus();
  await page.keyboard.press("Enter");
  await expect(panel()).toHaveCount(0);
  await expect(toggle()).toBeFocused();
});

/** Whether the controls under the box stand in one line. */
const oneLine = () =>
  panel()
    .locator(".assist-box-foot")
    .evaluate((row) => {
      const middles = Array.from(row.children, (c) => {
        const r = c.getBoundingClientRect();
        return r.top + r.height / 2;
      });
      return (
        Math.max(...middles) - Math.min(...middles) <= 1 &&
        row.scrollWidth <= row.clientWidth
      );
    });

/** Elements of the panel that stick out of it or cut their own words. */
const clipped = () =>
  panel().evaluate((root) => {
    const edge = root.getBoundingClientRect();
    return Array.from(root.querySelectorAll<HTMLElement>("*"))
      .filter((el) => {
        if (el.closest(".sr-only, .ant-select, textarea, .ant-input"))
          return false;
        const r = el.getBoundingClientRect();
        if (!r.width) return false;
        if (r.right > edge.right + 1 || r.left < edge.left - 1) return true;
        return (
          el.scrollWidth > el.clientWidth + 1 &&
          el.clientWidth > 0 &&
          getComputedStyle(el).overflowX !== "visible"
        );
      })
      .map((el) => `${el.tagName}.${el.getAttribute("class")}`);
  });

test("five languages, without clipping", async () => {
  try {
    for (const lang of ["zh-CN", "en", "vi", "ja", "ko"]) {
      await go("SetInterfaceLanguage", lang);
      for (const [width, height] of [
        [1440, 860],
        [800, 600],
      ]) {
        await resize(width, height);
        await go("SetAssistSettings", {
          lineID: lineA,
          voice: "",
          speak: true,
          consent: false,
        });
        await open();
        await expect(panel().locator("[data-assist-start]")).toBeVisible();
        expect(await clipped(), `${lang} ${width} disclosure`).toEqual([]);
        if (lang === "en" && width === 1440) await shot("dark-en-disclosure");
        await panel().locator("[data-assist-start]").click();
        await expect(panel().locator("[data-assist-idea]")).toHaveCount(3);
        expect(await clipped(), `${lang} ${width} welcome`).toEqual([]);
        if (lang === "en" && width === 1440) await shot("dark-en-welcome");
        await push(...everything());
        await set({ phase: "asking", busy: true });
        await expect(panel().locator(".assist-card").first()).toBeVisible();
        expect(await clipped(), `${lang} ${width} items`).toEqual([]);
        if (lang === "en" && width === 800) await shot("dark-en-over-800");
        if (lang === "vi" && width === 800) await shot("dark-vi-over-800");
      }
    }
  } finally {
    await go("SetInterfaceLanguage", "zh-CN");
    await resize(1440, 860);
  }
});

/** The header in one row, the switch (with 结束协作 beside it, when on) whole at
 * its right end, nothing under it. */
async function headerHolds(what: string) {
  await expect(toggle(), what).toBeInViewport({ ratio: 1 });
  if (await endButton().count())
    await expect(endButton(), what).toBeInViewport({ ratio: 1 });
  await expect
    .poll(
      () =>
        page.locator(".canvas-bar").evaluate((bar) => {
          const box = bar.getBoundingClientRect();
          const group = bar.querySelector(".canvas-assist-mode")!;
          const mode = group.getBoundingClientRect();
          const left = bar.querySelector(".canvas-bar-left")!;
          return {
            oneRow: box.height < 72,
            atTheEnd: box.right - mode.right <= 17,
            clear: Array.from(left.children).every(
              (el) => el.getBoundingClientRect().right <= mode.left,
            ),
            whole: Array.from(group.querySelectorAll("button")).every(
              (b) => b.scrollWidth <= b.clientWidth,
            ),
          };
        }),
      { message: what },
    )
    .toEqual({ oneRow: true, atTheEnd: true, clear: true, whole: true });
}

test("the switch stands at the header's right end, in one row in five languages", async () => {
  // Five languages at three widths, the canvas opened twice for each.
  test.setTimeout(150000);
  await consent();
  const name = (await go<{ name: string }>("GetCanvas", canvasID)).name;
  const rename = (to: string) => go("RenameCanvas", canvasID, to);
  // A picture without the pointer resting on the switch.
  const picture = async (file: string) => {
    await page.mouse.move(400, 70);
    await motionSettled(page);
    await shot(file);
  };
  try {
    // A long title is what the header has to give way with.
    const long = "一个名字很长很长的画布，用来看标题栏怎么让位".repeat(2);
    await rename(long);
    for (const lang of ["zh-CN", "en", "vi", "ja", "ko"]) {
      await go("SetInterfaceLanguage", lang);
      for (const [width, height] of [
        [1440, 860],
        [1000, 700],
        [800, 600],
      ]) {
        await resize(width, height);
        // Off.
        await open({ panel: false });
        await expect(page.locator(".canvas-title")).toHaveText(long);
        await expect(toggle()).toHaveAttribute("aria-expanded", "false");
        await headerHolds(`${lang} ${width} off`);
        const off = (await toggle().textContent())!;
        // On, the panel hidden.
        await open({ hidden: true });
        await expect(endButton()).toBeVisible();
        await expect(toggle()).not.toHaveText(off);
        await headerHolds(`${lang} ${width} on`);
        const words = (await toggle().textContent())!;
        // 结束协作 is a word; in the narrow header an icon of the same name.
        const name = (await endButton().getAttribute("aria-label")) ?? "";
        expect(!!name, `${lang} ${width}`).toBe(width < 1100);
        expect(name || (await endButton().textContent())).toBeTruthy();
        // Paused, then a question waiting, in the panel that is not shown.
        for (const [phase, held] of [
          ["paused", "paused"],
          ["asking", "asking"],
        ] as const) {
          await set({ phase, busy: phase === "asking" });
          await expect(toggle()).toContainText(`${words} · `);
          await expect(toggle().locator(".canvas-assist-live")).toHaveAttribute(
            "data-held",
            held,
          );
          await headerHolds(`${lang} ${width} ${phase}`);
        }
        await expect(page.locator("[data-assist-waiting]")).toHaveText(
          (await toggle().textContent())!,
        );
        if (lang === "vi" && width === 800) await picture("header-vi-800");
        // Then an answer that has come to it.
        await set({ phase: "ready", busy: false });
        await push({ kind: "assistant", id: "a1", text: "好了。" });
        await expect(toggle().locator(".canvas-assist-live")).toHaveAttribute(
          "data-held",
          "news",
        );
        await expect(toggle()).toContainText(`${words} · `);
        await headerHolds(`${lang} ${width} news`);
        await expect(page.locator("[data-assist-waiting]")).toHaveText(
          (await toggle().textContent())!,
        );
        if (width === 800 && ["en", "vi", "ja"].includes(lang))
          await picture(`header-${lang}-800-news`);
      }
    }
    await go("SetInterfaceLanguage", "zh-CN");
    await rename(name);
    for (const mode of ["dark", "light"] as const) {
      await go("SetAppearance", mode);
      for (const [width, height] of [
        [1440, 860],
        [1000, 700],
        [800, 600],
      ]) {
        await resize(width, height);
        await open({ panel: false });
        await expect(page.locator("html")).toHaveAttribute("data-mode", mode);
        await picture(`header-${mode}-${width}`);
        await open({ hidden: true });
        await expect(endButton()).toBeVisible();
        await picture(`header-${mode}-${width}-on`);
        await set({ phase: "asking", busy: true });
        await expect(toggle()).toContainText("等你回答");
        await picture(`header-${mode}-${width}-waiting`);
        await set({ phase: "ready", busy: false });
        await push({ kind: "assistant", id: "a1", text: "好了。" });
        await expect(toggle()).toContainText("有新回复");
        await picture(`header-${mode}-${width}-news`);
      }
      // The panel out: the switch says so.
      await resize(1440, 860);
      await open();
      await expect(toggle()).toHaveAttribute("aria-expanded", "true");
      await picture(`header-${mode}-open`);
    }
  } finally {
    await rename(name);
    await go("SetAppearance", "system");
    await go("SetInterfaceLanguage", "zh-CN");
    await resize(1440, 860);
  }
});

test("a second press where the switch was pressed neither ends nor restarts collaboration", async () => {
  await consent();
  const middle = (b: { x: number; y: number; width: number; height: number }) =>
    b.y + b.height / 2;
  try {
    // (In English and Japanese the words are longer off than on.)
    for (const lang of ["zh-CN", "en", "ja"]) {
      await go("SetInterfaceLanguage", lang);
      for (const [width, height] of [
        [1440, 860],
        [800, 600],
      ]) {
        const what = `${lang} ${width}`;
        await resize(width, height);
        await open({ panel: false });
        const off = (await toggle().boundingBox())!;
        for (const x of [
          off.x + 4,
          off.x + off.width / 2,
          off.x + off.width - 4,
        ]) {
          await page.mouse.dblclick(x, middle(off));
          await expect(endButton(), what).toBeVisible();
          expect(await kept(), what).not.toBe("");
          // The switch covers where it was; 结束协作 stands clear of it.
          const on = (await toggle().boundingBox())!;
          const end = (await endButton().boundingBox())!;
          expect(on.x, what).toBeLessThanOrEqual(off.x + 0.5);
          expect(end.x + end.width, what).toBeLessThanOrEqual(off.x);
          for (const at of [end.x + end.width / 2, end.x + end.width - 4]) {
            await page.mouse.dblclick(at, middle(end));
            await expect(endButton(), what).toHaveCount(0);
            expect(await kept(), what).toBe("");
            await page.mouse.click(x, middle(off));
            await expect(endButton(), what).toBeVisible();
          }
          // A second press of its own only hides the panel.
          await page.mouse.click(x, middle(off));
          await expect(endButton(), what).toBeVisible();
          await endButton().click();
          await expect(panel()).toHaveCount(0);
        }
      }
    }
  } finally {
    await go("SetInterfaceLanguage", "zh-CN");
    await resize(1440, 860);
  }
});

/** Every save is refused until it is allowed again. */
const failSaves = (fail: boolean) =>
  page.evaluate((fail) => {
    const app = window.go!.main!.App as unknown as Record<
      string,
      (...a: unknown[]) => Promise<unknown>
    >;
    const w = window as unknown as { __save?: (typeof app)[string] };
    w.__save ??= app.SaveCanvas;
    const real = w.__save;
    app.SaveCanvas = fail
      ? async () => {
          throw new Error("磁盘已满");
        }
      : real;
  }, fail);

test("a failed save keeps 立即重试 whole beside the switch, in one row", async () => {
  await consent();
  const name = (await go<{ name: string }>("GetCanvas", canvasID)).name;
  const status = page.locator(".canvas-status");
  const retry = status.getByRole("button");
  try {
    const long = "一个名字很长很长的画布，用来看标题栏怎么让位".repeat(2);
    await go("RenameCanvas", canvasID, long);
    for (const lang of ["zh-CN", "en", "vi", "ja", "ko"]) {
      await go("SetInterfaceLanguage", lang);
      // The narrow header, and the wide one at its narrowest.
      for (const [width, height] of [
        [800, 600],
        [1224, 800],
        [1240, 800],
      ]) {
        const what = `${lang} ${width} save failed`;
        await resize(width, height);
        // Collaboration on, the panel hidden: the header at its fullest.
        await open({ hidden: true });
        await failSaves(true);
        // Zooming is a change to save.
        const stage = (await page.locator(".canvas-stage").boundingBox())!;
        await page.mouse.move(stage.x + 40, stage.y + 40);
        await page.mouse.wheel(0, 40);
        await expect(retry, what).toBeVisible({ timeout: 8000 });
        await set({ phase: "asking", busy: true });
        await expect(
          toggle().locator('.canvas-assist-live[data-held="asking"]'),
        ).toBeVisible();
        await expect(endButton()).toBeVisible();
        await headerHolds(what);
        await expect
          .poll(
            () =>
              page.locator(".canvas-bar").evaluate((bar) => {
                const status = bar.querySelector(".canvas-status")!;
                const box = status.getBoundingClientRect();
                const button = status.querySelector("button")!;
                const r = button.getBoundingClientRect();
                const words = status.querySelector(
                  ":scope > span:not(.anticon)",
                )!;
                return {
                  inTheStatus:
                    r.left >= box.left - 0.5 && r.right <= box.right + 0.5,
                  whole: button.scrollWidth <= button.clientWidth + 1,
                  // The words give way, but something of them is left.
                  said: words.clientWidth >= 24,
                };
              }),
            { message: what },
          )
          .toEqual({ inTheStatus: true, whole: true, said: true });
        // The narrow header shows what holds and keeps the sentence as the name.
        const sentence = (await toggle().textContent())!;
        await expect(toggle()).toHaveAccessibleName(sentence);
        expect(await toggle().locator(".sr-only").count(), what).toBe(
          width < 1100 ? 1 : 0,
        );
        if (width === 800 && ["en", "vi", "ko"].includes(lang)) {
          await page.mouse.move(400, 70);
          await motionSettled(page);
          await shot(`header-${lang}-800-failed`);
        }
        await failSaves(false);
        await retry.click();
        await expect(status).toHaveClass(/is-saved/);
      }
    }
  } finally {
    await failSaves(false);
    await go("RenameCanvas", canvasID, name);
    await go("SetInterfaceLanguage", "zh-CN");
    await resize(1440, 860);
  }
});

test("light and dark, with no accessibility violations", async () => {
  await consent();
  try {
    for (const lang of ["zh-CN", "en"]) {
      await go("SetInterfaceLanguage", lang);
      for (const mode of ["light", "dark"] as const) {
        await go("SetAppearance", mode);
        await resize(1440, 860);
        await open();
        await expect(page.locator("html")).toHaveAttribute("data-mode", mode);
        const axe = async (what: string) => {
          // (Words half way through their fade would be measured faint.)
          await motionSettled(panel());
          const found = await new AxeBuilder({ page })
            .include(".assist-panel")
            .include(".canvas-toolbar")
            .include(".canvas-bar")
            .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
            .analyze();
          expect(found.violations, `${lang} ${mode} ${what}`).toEqual([]);
        };
        await expect(panel().locator("[data-assist-idea]")).toHaveCount(3);
        await axe("welcome");
        await shot(`${mode}-${lang}-welcome`);
        await push(...everything());
        await set({ phase: "acting", busy: true });
        const at = (await card("pic").boundingBox())!;
        await pointerDo(
          "moveTo",
          at.x + at.width / 2,
          at.y + at.height / 2,
          lang === "en" ? "Linking the picture" : "把图片连到出图卡片",
        );
        await pointerDo("ring", {
          left: at.x,
          top: at.y,
          width: at.width,
          height: at.height,
        });
        await page.mouse.move(10, 10);
        await axe("conversation");
        await shot(`${mode}-${lang}-docked`);
        await panel()
          .locator(".assist-scroll")
          .evaluate((el) => (el.scrollTop = 0));
        await shot(`${mode}-${lang}-docked-top`);
        await resize(1090, 720);
        await expect
          .poll(async () => (await panel().boundingBox())!.width)
          .toBe(340);
        await shot(`${mode}-${lang}-over`);
      }
    }
  } finally {
    await go("SetInterfaceLanguage", "zh-CN");
    await go("SetAppearance", "dark");
    await resize(1440, 860);
  }
});

/** A language model line of its own, at the local service that has no speech. */
async function newLine(name: string) {
  return (
    await go<{ id: string }>("SaveConnection", {
      kind: "llm",
      name,
      baseURL: `http://127.0.0.1:${port}/llm/v1`,
      model: "qa-llm",
      key: "qa-key",
      mode: "claude",
      authMode: "api-key",
    })
  ).id;
}
const useLine = (lineID: string) =>
  go("SetAssistSettings", { lineID, voice: "", speak: true, consent: true });

test("an open microphone goes off when the line turns out to have no speech, and can always be switched off", async () => {
  await useLine(await newLine("QA 语音试验"));
  await open();
  const mic = talk();
  await mic.click();
  await expect(mic).toHaveAttribute("aria-pressed", "true");
  // The first reading finds that the service has no speech (404).
  await page.evaluate(() =>
    window.go!.main!.App!.AssistSpeak("qa-mic-off", "你好", "").then(
      () => "spoke",
      () => "failed",
    ),
  );
  await set({ speechError: "没能读出来，可以继续打字。" });
  await expect.poll(lastCall).toEqual(["setMic", false]);
  await expect(mic).toHaveAttribute("aria-pressed", "false");
  // Off, it says why, to the keyboard and to a screen reader too.
  const why = "这个语言模型服务没有语音功能，请打字";
  await expect(mic).toHaveAttribute("aria-disabled", "true");
  await expect(mic).toHaveAccessibleDescription(why);
  await box().focus();
  await mic.focus();
  await expect(
    panel().locator(".ant-tooltip:visible").filter({ hasText: why }),
  ).toBeVisible();
  // Should the conversation still hold it open, the button closes it.
  await page.evaluate(() => {
    const w = window as unknown as FakeWindow;
    (w.__assistPanelQA!.session as { setMic: unknown }).setMic = async (
      on: boolean,
    ) => void w.__fake.calls.push(["setMic", on]);
    w.__fake.calls.length = 0;
  });
  await set({ mic: true });
  await expect.poll(async () => (await calls()).length).toBe(1);
  await expect(mic).not.toHaveAttribute("aria-disabled", "true");
  await mic.click();
  expect(await calls()).toEqual([
    ["setMic", false],
    ["setMic", false],
  ]);
});

test("only what waits for the person is announced; 看看 says when the cards are gone", async () => {
  await consent();
  await open();
  const said = panel().locator("[data-assist-announce]");
  await expect(phase()).not.toHaveAttribute("role", "status");
  await expect(said).toHaveAttribute("role", "status");
  for (const quiet of ["thinking", "acting", "waiting", "listening"]) {
    await set({ phase: quiet, busy: true });
    await expect(phase()).toHaveAttribute("data-phase", quiet);
    await expect(said).toHaveText("");
  }
  await set({ phase: "asking", busy: true });
  await expect(said).toHaveText("等你回答");
  await set({ phase: "paused", busy: false });
  await expect(said).toHaveText("已暂停");
  await push({
    kind: "action",
    id: "g1",
    tool: "add_card",
    label: "添加了一张卡片",
    state: "done",
    cards: ["gone"],
  });
  await panel()
    .getByRole("button", { name: "在画布上看看：添加了一张卡片" })
    .click();
  await expect(toast()).toHaveText("这些卡片已经不在画布上了");
  await expect(ring()).toBeHidden();
});

test("a note of 40 characters is read whole, beside the pointer and on the ring", async () => {
  await consent();
  const note = [
    ..."这三张图片的画风不太一样，你更喜欢哪一张？我建议先把第二张放到最前面，再继续做后面的镜头。",
  ]
    .slice(0, 40)
    .join("");
  expect([...note].length).toBe(40);
  /** The label shows all of its words, on the stage the panel leaves free. */
  const whole = async (selector: string, what: string) => {
    const label = page.locator(selector);
    await expect(label).toHaveText(note);
    await expect
      .poll(
        () =>
          label.evaluate((el) => {
            const host = el.closest(".assist-host")!.getBoundingClientRect();
            const r = el.getBoundingClientRect();
            return [
              el.scrollWidth - el.clientWidth,
              el.scrollHeight - el.clientHeight,
              Math.max(0, Math.round(host.left - r.left)),
              Math.max(0, Math.round(r.right - host.right)),
              Math.max(0, Math.round(host.top - r.top)),
              Math.max(0, Math.round(r.bottom - host.bottom)),
            ].map((n) => Math.max(0, n));
          }),
        { message: what },
      )
      .toEqual([0, 0, 0, 0, 0, 0]);
  };
  try {
    for (const [width, height] of [
      [1440, 860],
      [800, 600],
    ]) {
      await resize(width, height);
      await open();
      await set({ phase: "acting", busy: true });
      const host = (await page.locator(".assist-host").boundingBox())!;
      const spots = [
        ["left", host.x + 20, host.y + 20],
        ["middle", host.x + host.width / 2, host.y + host.height / 2],
        ["corner", host.x + host.width, host.y + host.height],
      ] as const;
      for (const [name, x, y] of spots) {
        await pointerDo("moveTo", x, y, note);
        await whole(".assist-intent", `${width} pointer ${name}`);
        // The words do not lie over the tip they belong to. (Both are read in
        // one go: the pointer may still be gliding.)
        const covered = await pointer().evaluate((el) => {
          const tip = el.getBoundingClientRect();
          const words = el
            .querySelector(".assist-intent")!
            .getBoundingClientRect();
          const x = tip.left + 2;
          const y = tip.top + 2;
          return (
            x >= words.left &&
            x <= words.right &&
            y >= words.top &&
            y <= words.bottom
          );
        });
        expect(covered, `${width} ${name}: words over the tip`).toBe(false);
      }
      await shot(`dark-note-${width}`);
      for (const [name, left, top] of [
        ["top left", host.x + 10, host.y + 10],
        ["low right", host.x + host.width - 90, host.y + host.height - 90],
      ] as const) {
        await pointerDo("ring", { left, top, width: 80, height: 60 }, note);
        await whole(".assist-ring-label", `${width} ring ${name}`);
      }
      await shot(`dark-ring-${width}`);
    }
  } finally {
    await resize(1440, 860);
  }
});

/** Whether a press at the middle of the element reaches it (or what is in it). */
const reachable = (selector: string) =>
  page.locator(selector).evaluateAll((all) =>
    all.map((el) => {
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(
        r.left + r.width / 2,
        r.top + r.height / 2,
      );
      return !!at && el.contains(at);
    }),
  );

test("over a narrow canvas the composer, its send button and the zoom controls stay in reach", async () => {
  await consent();
  const id = (await go<{ id: string }>("CreateCanvas", "窄窗口 QA")).id;
  const base = await go<Record<string, unknown>>("GetCanvas", id);
  await go("SaveCanvas", {
    ...base,
    viewport: { x: 40, y: 60, k: 1 },
    links: [],
    cards: [0, 1, 2].map((i) => ({
      id: `gen${i + 1}`,
      kind: "imagegen",
      x: i * 380,
      y: 0,
      w: 320,
      h: 300,
      prompt: "海边的清晨",
    })),
  });
  try {
    for (const [width, height] of [
      [1000, 700],
      [900, 640],
      [800, 600],
    ]) {
      await resize(width, height);
      await open({ id, drawn: "any" });
      await card("gen1").click({ position: { x: 14, y: 10 } });
      const composer = page.locator("[data-composer]");
      await expect(composer).toBeVisible();
      const over = (await panel().boundingBox())!;
      await expect
        .poll(async () => {
          const c = (await composer.boundingBox())!;
          return Math.round(c.x + c.width - over.x);
        })
        .toBeLessThanOrEqual(0);
      await expect
        .poll(() => reachable(".canvas-composer-send"), {
          message: `${width} send`,
        })
        .toEqual([true]);
      await expect
        .poll(
          async () =>
            (await reachable(".canvas-zoom button")).filter((ok) => !ok).length,
          { message: `${width} zoom` },
        )
        .toBe(0);
      expect((await controls()).overlap, `${width} overlap`).toBe(false);
      const stage = (await page.locator(".canvas-stage").boundingBox())!;
      for (const b of Object.values(await controls()).filter(
        (b) => typeof b === "object",
      )) {
        const box = b as { x: number; width: number };
        expect(box.x, `${width} left edge`).toBeGreaterThanOrEqual(stage.x);
        expect(box.x + box.width, `${width} panel`).toBeLessThanOrEqual(
          over.x + 1,
        );
      }
      await shot(`dark-composer-${width}`);
    }
  } finally {
    await resize(1440, 860);
    await page.goto("http://wails.localhost/#/canvas");
    await callsSettled(page);
    await go("DeleteCanvas", id);
  }
});

test("with the panel over the canvas, the view's own moves keep cards out from under it", async () => {
  await consent();
  const id = (await go<{ id: string }>("CreateCanvas", "看得见 QA")).id;
  const empty = (await go<{ id: string }>("CreateCanvas", "空画布 QA")).id;
  const base = await go<Record<string, unknown>>("GetCanvas", id);
  await go("SaveCanvas", {
    ...base,
    viewport: { x: 40, y: 60, k: 1 },
    links: [],
    cards: [
      ...[0, 1, 2].map((i) => ({
        id: `gen${i + 1}`,
        kind: "imagegen",
        x: i * 380,
        y: 0,
        w: 320,
        h: 300,
      })),
      {
        id: "words",
        kind: "script",
        x: 0,
        y: 340,
        w: 300,
        h: 354,
        text: "清晨，女孩推开窗。",
      },
    ],
  });
  try {
    await resize(1090, 760);
    await open({ id, drawn: "any" });
    const over = (await panel().boundingBox())!;
    const rightmost = async () => {
      const all = await cards().evaluateAll((els) =>
        els.map((el) => el.getBoundingClientRect().right),
      );
      return all.length === 4 ? Math.round(Math.max(...all) - over.x) : 9999;
    };
    await card("gen1").click({ position: { x: 14, y: 10 } });
    await page.getByRole("button", { name: "显示全部卡片" }).click();
    await expect.poll(rightmost).toBeLessThanOrEqual(0);
    await shot("dark-fit-1090");

    // Tab to a button of a card that lies under the panel: it is brought out.
    await open({ id, drawn: "any", view: { x: 420, y: -300, k: 1 } });
    await expect(card("words")).toBeVisible();
    await card("words").focus();
    const focused = () =>
      page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        return el.tagName === "BUTTON" && el.closest('[data-card="words"]')
          ? el.getBoundingClientRect().right
          : 0;
      });
    let right = 0;
    for (let i = 0; i < 12 && !right; i++) {
      await page.keyboard.press("Tab");
      right = await focused();
    }
    expect(right, "a button of the card takes the keyboard").toBeGreaterThan(0);
    await expect
      .poll(async () => (await focused()) - over.x)
      .toBeLessThanOrEqual(0);

    // An empty canvas: its ways in are not under the panel.
    await open({ id: empty, drawn: 0 });
    const panelAt = (await panel().boundingBox())!;
    await expect
      .poll(() =>
        page
          .locator(".canvas-blank button")
          .evaluateAll((els) =>
            Math.round(
              Math.max(...els.map((el) => el.getBoundingClientRect().right)),
            ),
          ),
      )
      .toBeLessThanOrEqual(Math.round(panelAt.x));
  } finally {
    await resize(1440, 860);
    await page.goto("http://wails.localhost/#/canvas");
    await callsSettled(page);
    await go("DeleteCanvas", id);
    await go("DeleteCanvas", empty);
  }
});

/** A canvas of its own, so that kept conversations of other cases do not get in
 * the way; gone afterwards. */
async function onFreshCanvas(
  name: string,
  check: (id: string) => Promise<void>,
) {
  const id = (await go<{ id: string }>("CreateCanvas", name)).id;
  try {
    await check(id);
  } finally {
    await page.goto("http://wails.localhost/#/canvas");
    await callsSettled(page);
    await go("DeleteCanvas", id);
  }
}

const chats = (id: string) =>
  go<{ id: string; title: string; count: number }[]>("AssistChats", id);

/** A kept conversation, written as the panel writes it. */
const keep = (canvasID: string, words: string, reply = "好的。") =>
  go<{ id: string }>("SaveAssistChat", {
    id: "",
    canvasID,
    title: words,
    count: 2,
    items: JSON.stringify([
      { kind: "user", id: "i1", text: words },
      { kind: "assistant", id: "i2", text: reply },
    ]),
  });

test("历史对话 opens and closes by mouse and keyboard, the focus back on its button", async () => {
  await consent();
  await onFreshCanvas("历史 开关 QA", async (id) => {
    await open({ id, drawn: 0 });
    await expect(historyButton()).toHaveAttribute("aria-expanded", "false");
    await historyButton().click();
    await expect(historyBox()).toBeVisible();
    await expect(historyButton()).toHaveAttribute("aria-expanded", "true");
    await expect(historyBox()).toContainText(
      "还没有历史对话。和助手聊过的内容会自动保存在这台电脑上。",
    );
    await expect(historyBox()).toContainText(
      "只保存在这台电脑上，每块画布留最近 30 段。",
    );
    // No tooltip lies over the open window.
    await expect(panel().locator(".ant-tooltip:visible")).toHaveCount(0);
    await shot("dark-history-empty");
    // A press outside closes it.
    await box().click();
    await expect(historyBox()).toBeHidden();

    await historyButton().focus();
    await page.keyboard.press("Enter");
    await expect(historyBox()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(historyBox()).toBeHidden();
    await expect(historyButton()).toBeFocused();
    // With nothing to reach in it, Tab comes back to the button.
    await page.keyboard.press("Enter");
    await expect(historyBox()).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(historyBox()).toBeHidden();
    await expect(historyButton()).toBeFocused();

    // With rows: the first takes the keyboard, Tab past either end leaves.
    await keep(id, "第一段对话");
    await keep(id, "第二段对话");
    await page.keyboard.press("Enter");
    const first = rows().first().locator(".assist-chat-open");
    await expect(first).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(historyBox()).toBeHidden();
    await expect(historyButton()).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(first).toBeFocused();
    for (let i = 0; i < 3; i++) await page.keyboard.press("Tab");
    await expect(
      historyBox().getByRole("button", { name: "删除“第一段对话”" }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(historyBox()).toBeHidden();
    await expect(historyButton()).toBeFocused();
    // Opened and taken up by the keyboard alone.
    await page.keyboard.press("Enter");
    await expect(first).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(historyBox()).toBeHidden();
    await expect(box()).toBeFocused();
    await expect(panel().getByRole("log")).toContainText("第二段对话");
  });
});

test("a conversation that was held is listed, another one opened, 当前 marked", async () => {
  await consent();
  await onFreshCanvas("历史 打开 QA", async (id) => {
    await open({ id, drawn: 0 });
    const log = panel().getByRole("log");
    await push(
      { kind: "user", id: "u1", text: "帮我搭一条\n做视频的画布" },
      { kind: "assistant", id: "a1", text: "先问你几件事。" },
      {
        kind: "action",
        id: "t1",
        tool: "arrange",
        label: "整理画布",
        state: "running",
      },
    );
    await button("新对话").click();
    await push(
      { kind: "user", id: "u2", text: "把这段故事拆成镜头" },
      { kind: "assistant", id: "a2", text: "好的，故事是什么？" },
    );
    // The one in the panel is written before the list is read.
    await historyButton().click();
    await expect(rows().locator(".assist-chat-title")).toHaveText([
      "把这段故事拆成镜头",
      "帮我搭一条 做视频的画布",
    ]);
    const here = rows().first();
    await expect(here).toContainText("当前");
    await expect(here).toContainText("2 条消息");
    await expect(here.locator(".assist-chat-open")).toHaveAttribute(
      "aria-current",
      "true",
    );
    await expect(here.locator(".assist-chat-open")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await expect(rows().nth(1)).not.toContainText("当前");
    // The one that is shown cannot be pressed.
    await here.locator(".assist-chat-open").click({ force: true });
    await expect(historyBox()).toBeVisible();

    await rows().nth(1).locator(".assist-chat-open").click();
    await expect(historyBox()).toBeHidden();
    await expect(box()).toBeFocused();
    expect(await lastCall()).toEqual(["restore", 3]);
    await expect(log.locator(".assist-user")).toContainText("做视频的画布");
    await expect(log).toContainText("先问你几件事。");
    // What was under way then was cut off; all of it was said before.
    await expect(log.locator(".assist-action.is-stopped")).toContainText(
      "整理画布",
    );
    await expect(panel().locator(".assist-item.is-new")).toHaveCount(0);
    await historyButton().click();
    await expect(rows().nth(1)).toContainText("当前");
    // Reading one did not move it up.
    await expect(rows().locator(".assist-chat-title")).toHaveText([
      "把这段故事拆成镜头",
      "帮我搭一条 做视频的画布",
    ]);
    expect((await chats(id)).map((c) => c.count)).toEqual([2, 2]);
    await page.keyboard.press("Escape");

    // 新对话 and leaving the canvas keep them.
    await button("新对话").click();
    await expect(panel()).toContainText("从一个想法开始");
    await open({ id, drawn: 0 });
    await historyButton().click();
    await expect(rows()).toHaveCount(2);
    await expect(rows().filter({ hasText: "当前" })).toHaveCount(0);
  });
});

test("the real conversation is kept, taken up again, and the next message goes through", async () => {
  await consent();
  await onFreshCanvas("历史 真实 QA", async (id) => {
    await open({ id, drawn: 0, fake: false });
    const log = panel().getByRole("log");
    await box().fill("帮我看看这块画布");
    await page.keyboard.press("Enter");
    // (This spec's service answers 404 to everything.)
    const failed = log.locator(".assist-note.is-error");
    await expect(failed).toHaveCount(1);
    const why = (await failed.textContent())!;
    await button("新对话").click();
    await expect(log.locator(".assist-item")).toHaveCount(0);
    await historyButton().click();
    await expect(rows().locator(".assist-chat-title")).toHaveText([
      "帮我看看这块画布",
    ]);
    await rows().locator(".assist-chat-open").click();
    await expect(log.locator(".assist-item")).toHaveCount(2);
    await box().fill("接着做");
    await page.keyboard.press("Enter");
    // The same answer as before: the program took the history.
    await expect(failed).toHaveCount(2);
    await expect(failed.last()).toHaveText(why);
    await historyButton().click();
    await expect(rows()).toHaveCount(1);
    await expect(rows()).toContainText("当前");
    await page.keyboard.press("Escape");
  });
});

test("deleting takes two presses in the row; the one in the panel empties it", async () => {
  await consent();
  await onFreshCanvas("历史 删除 QA", async (id) => {
    for (const words of ["甲的对话", "乙的对话", "丙的对话"])
      await keep(id, words);
    await open({ id, drawn: 0 });
    await historyButton().click();
    await expect(rows()).toHaveCount(3);
    // (The window grows out of its button: measured once it is whole.)
    await motionSettled(panel());
    const row = rows().filter({ hasText: "丙的对话" });
    const bin = row.getByRole("button", { name: "删除“丙的对话”" });
    const yes = row.getByRole("button", { name: "删除", exact: true });
    const no = row.getByRole("button", { name: "取消" });
    const height = (await row.boundingBox())!.height;
    // Escape takes it back, and only that.
    await bin.click();
    await expect(no).toBeFocused();
    expect((await row.boundingBox())!.height).toBe(height);
    await shot("dark-history-delete-step");
    await page.keyboard.press("Escape");
    await expect(yes).toHaveCount(0);
    await expect(bin).toBeFocused();
    await expect(historyBox()).toBeVisible();
    // So does leaving the row.
    await bin.click();
    await page.mouse.move(10, 10);
    await expect(yes).toHaveCount(0);
    // And 取消, which stands where the bin was.
    await bin.click();
    const at = (await no.boundingBox())!;
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    await expect(yes).toHaveCount(0);
    expect(await chats(id)).toHaveLength(3);
    // By the keyboard: the focus goes on to the row that takes its place.
    await bin.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Shift+Tab");
    await expect(yes).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(rows()).toHaveCount(2);
    await expect(
      rows().filter({ hasText: "乙的对话" }).locator(".assist-chat-open"),
    ).toBeFocused();
    expect((await chats(id)).map((c) => c.title)).toEqual([
      "乙的对话",
      "甲的对话",
    ]);
    // The one in the panel takes the panel's list with it.
    // (Past the moment a press on a row was still meant for 删除.)
    await page.waitForTimeout(500);
    await rows()
      .filter({ hasText: "甲的对话" })
      .locator(".assist-chat-open")
      .click();
    await expect(panel().getByRole("log")).toContainText("甲的对话");
    await expect(historyBox()).toBeHidden();
    await historyButton().click();
    // (Pressed while the window is still growing, a row would then move from
    // under the pointer, which takes its question back.)
    await motionSettled(panel());
    for (const words of ["甲的对话", "乙的对话"]) {
      const one = rows().filter({ hasText: words });
      await one.getByRole("button", { name: `删除“${words}”` }).click();
      await one.getByRole("button", { name: "删除", exact: true }).click();
      await expect(one).toHaveCount(0);
      if (words === "甲的对话") {
        await expect(panel().locator(".assist-welcome")).toBeVisible();
        await expect(panel().locator(".assist-item")).toHaveCount(0);
      }
    }
    await expect(historyBox()).toContainText("还没有历史对话");
    await expect(historyBox()).toBeVisible();
    expect(await chats(id)).toEqual([]);
  });
});

test("a double click on 删除 takes one conversation away and opens none; nor does Enter held on it", async () => {
  await consent();
  await onFreshCanvas("历史 双击删除 QA", async (id) => {
    for (const words of ["甲的对话", "乙的对话", "丙的对话"])
      await keep(id, words);
    await open({ id, drawn: 0 });
    await historyButton().click();
    await expect(rows()).toHaveCount(3);
    await motionSettled(panel());
    const unchanged = async (left: number) => {
      await expect(rows()).toHaveCount(left);
      await expect(historyBox()).toBeVisible();
      expect(await calls()).toEqual([]);
      await expect(panel().locator(".assist-item")).toHaveCount(0);
    };
    // The second row: the one under it moves up where 删除 was pressed.
    const second = rows().nth(1);
    await second.getByRole("button", { name: "删除“乙的对话”" }).click();
    const yes = (await second
      .getByRole("button", { name: "删除", exact: true })
      .boundingBox())!;
    const at = { x: yes.x + yes.width / 2, y: yes.y + yes.height / 2 };
    await page.mouse.click(at.x, at.y);
    await page.waitForFunction(
      () => document.querySelectorAll(".assist-chat").length === 2,
    );
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    expect(
      await page.evaluate(
        ({ x, y }) =>
          document.elementFromPoint(x, y)?.closest("button")?.className,
        at,
      ),
    ).toBe("assist-chat-open");
    await unchanged(2);

    // Enter held on 删除: the keyboard goes on to the next row with it down.
    await rows()
      .first()
      .getByRole("button", { name: "删除“丙的对话”" })
      .focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.down("Enter");
    const next = rows()
      .filter({ hasText: "甲的对话" })
      .locator(".assist-chat-open");
    await expect(next).toBeFocused();
    await page.waitForTimeout(600);
    // (A key already down comes again as a repeat.)
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await unchanged(1);

    // A press of its own, later, opens it.
    await next.click();
    await expect(historyBox()).toBeHidden();
    expect(await lastCall()).toEqual(["restore", 2]);
  });
});

/** One call of a bound method stood in for: "refuse" fails it, "hold" keeps it
 * back until `letGo()`. The calls after it are the program's own again. */
const standIn = (name: string, how: "refuse" | "hold") =>
  page.evaluate(
    ({ name, how }) => {
      const app = window.go!.main!.App as unknown as Record<
        string,
        (...a: unknown[]) => Promise<unknown>
      >;
      const w = window as unknown as { __letGo?: () => void };
      const real = app[name];
      app[name] = async (...args) => {
        app[name] = real;
        if (how === "refuse") throw new Error("磁盘读不出");
        await new Promise<void>((done) => (w.__letGo = done));
        return real(...args);
      };
    },
    { name, how },
  );
const letGo = async () => {
  await page.evaluate(() =>
    (window as unknown as { __letGo: () => void }).__letGo(),
  );
  await callsSettled(page);
};

test("历史对话 says what failed, shows what loads, and never loses the keyboard to the canvas", async () => {
  await consent();
  await onFreshCanvas("历史 失败 QA", async (id) => {
    // A selected card: a Delete that reached the canvas would take it.
    const saved = await go<Record<string, unknown>>("GetCanvas", id);
    await go("SaveCanvas", {
      ...saved,
      cards: [
        {
          id: "story",
          kind: "script",
          x: 0,
          y: 0,
          w: 300,
          h: 354,
          text: "清晨。",
        },
      ],
    });
    const gone = await keep(id, "甲的对话");
    await keep(id, "乙的对话");
    await open({ id, drawn: 1 });
    await card("story").click({ position: { x: 14, y: 10 } });
    const keyboardInside = () =>
      page.evaluate(() => !!document.activeElement?.closest(".assist-history"));
    const notice = (words: string) =>
      page.locator(".ant-notification-notice").filter({ hasText: words });

    // The list cannot be read.
    await standIn("AssistChats", "refuse");
    await historyButton().focus();
    await page.keyboard.press("Enter");
    await expect(historyBox()).toContainText("没能读出历史对话");
    await expect(historyBox()).toContainText("磁盘读不出");
    const retry = historyBox().getByRole("button", { name: "重试" });
    await expect(retry).toBeFocused();
    await shot("dark-history-failed");
    // 重试 goes away at its own press: the keyboard waits on the window.
    await standIn("AssistChats", "hold");
    await page.keyboard.press("Enter");
    await expect(historyBox()).toContainText("正在载入");
    await expect(historyBox()).toBeFocused();
    await page.keyboard.press("Delete");
    await letGo();
    await expect(rows().first().locator(".assist-chat-open")).toBeFocused();
    await expect(cards()).toHaveCount(1);

    // One that is gone: its row goes, the keyboard stays in the window.
    await go("DeleteAssistChat", id, gone.id);
    await rows()
      .filter({ hasText: "甲的对话" })
      .locator(".assist-chat-open")
      .focus();
    await page.keyboard.press("Enter");
    await expect(notice("没能打开这段对话")).toBeVisible();
    await expect(rows()).toHaveCount(1);
    await expect.poll(keyboardInside).toBe(true);
    await page.keyboard.press("Delete");
    await expect(cards()).toHaveCount(1);
    await expect(panel().locator(".assist-item")).toHaveCount(0);

    // A removal that fails keeps the row and says why.
    const bin = rows().getByRole("button", { name: "删除“乙的对话”" });
    await standIn("DeleteAssistChat", "refuse");
    await bin.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    await expect(notice("没能删除这段对话")).toContainText("磁盘读不出");
    await expect(rows()).toHaveCount(1);
    await expect(bin).toBeFocused();

    // While one is read its row says so. Closing the window lets it go.
    await standIn("AssistChat", "hold");
    await rows().locator(".assist-chat-open").focus();
    await page.keyboard.press("Enter");
    await expect(rows()).toContainText("正在打开…");
    await shot("dark-history-opening");
    await page.keyboard.press("Escape");
    await expect(historyBox()).toBeHidden();
    await letGo();
    await expect(panel().locator(".assist-item")).toHaveCount(0);
    await historyButton().focus();
    await page.keyboard.press("Enter");
    await expect(rows()).toHaveCount(1);
    await expect(rows()).not.toContainText("正在打开");
    await expect(rows()).not.toContainText("当前");

    // A bin pressed while the window is still growing keeps its question.
    await page.keyboard.press("Escape");
    await expect(historyBox()).toBeHidden();
    await historyButton().click();
    await bin.evaluate((el: HTMLElement) => el.click());
    await motionSettled(panel());
    await expect(rows().getByRole("button", { name: "取消" })).toBeFocused();
    await page.keyboard.press("Escape");

    // Waited for, it opens.
    await standIn("AssistChat", "hold");
    await rows().locator(".assist-chat-open").click();
    await expect(rows()).toContainText("正在打开…");
    await letGo();
    await expect(historyBox()).toBeHidden();
    await expect(panel().getByRole("log")).toContainText("乙的对话");
    await expect(cards()).toHaveCount(1);
  });
});

test("the lines about what changed are shown until 知道了, and nothing moves when they go", async () => {
  await consent();
  await onFreshCanvas("历史 提示 QA", async (id) => {
    const line = panel().locator(".assist-told");
    const chats = "新：对话现在会保存在这台电脑上，可在“历史对话”里删除。";
    const frames =
      "新：助手现在能看视频卡片里做好的视频。它看的时候，会把从视频里截的几帧画面发给语言模型服务。";
    // Told only that chats are kept: the new line alone.
    await open({ id, drawn: 0, notice: "frames" });
    await expect(line.locator("p")).toHaveText([frames]);
    await shot("dark-frames-line");
    // Told of neither: both, the older first, in one box with one button.
    await open({ id, drawn: 0, notice: true });
    await expect(line).toHaveCount(1);
    await expect(line.locator("p")).toHaveText([chats, frames]);
    await expect(line.getByRole("button")).toHaveCount(1);
    await shot("dark-history-line");
    // Not read yet, it is there again the next time.
    await open({ id, drawn: 0, notice: "keep" });
    await expect(line).toBeVisible();
    const title = panel().locator(".assist-welcome-title");
    const at = await title.boundingBox();
    await line.getByRole("button", { name: "知道了" }).click();
    await expect(line).toBeHidden();
    await expect(box()).toBeFocused();
    expect(await title.boundingBox()).toEqual(at);
    expect(await toldKeys()).toEqual(["1", "1"]);
    await button(HIDE).click();
    await expect(panel()).toHaveCount(0);
    await toggle().click();
    await expect(panel().locator(".assist-welcome")).toBeVisible();
    await expect(line).toHaveCount(0);
    await open({ id, drawn: 0, notice: "keep" });
    await expect(panel().locator(".assist-welcome")).toBeVisible();
    await expect(line).toHaveCount(0);

    // Over a long conversation it stays at the top of the list, and its going
    // moves nothing either.
    await open({ id, drawn: 0, notice: true });
    await push(
      ...Array.from({ length: 30 }, (_, i) => ({
        kind: "assistant",
        id: `a${i}`,
        text: `第 ${i + 1} 句。`,
      })),
    );
    const list = (await panel().locator(".assist-scroll").boundingBox())!;
    await expect(line).toBeInViewport();
    expect((await line.boundingBox())!.y).toBeCloseTo(list.y, 0);
    await shot("dark-history-line-long");
    // A long conversation scrolls in its own place: the page never does.
    expect(
      await page.evaluate(
        () => document.documentElement.scrollHeight - window.innerHeight,
      ),
    ).toBeLessThanOrEqual(0);
    const last = panel().locator(".assist-item").last();
    await motionSettled(panel());
    const before = await last.boundingBox();
    await line.getByRole("button", { name: "知道了" }).click();
    await expect(line).toBeHidden();
    expect(await last.boundingBox()).toEqual(before);
    // Its empty place goes with the list it stood over: another one taken up…
    await keep(id, "另一段对话");
    await historyButton().click();
    await rows()
      .filter({ hasText: "另一段对话" })
      .locator(".assist-chat-open")
      .click();
    await expect(line).toHaveCount(0);
    // …or a list that begins where the welcome stood.
    await open({ id, drawn: 0, notice: true });
    await line.getByRole("button", { name: "知道了" }).click();
    await expect(line).toBeHidden();
    await push({ kind: "user", id: "u1", text: "开始" });
    await expect(line).toHaveCount(0);
  });
});

test("历史对话 in both themes, docked and over the canvas, with no accessibility violations", async () => {
  test.setTimeout(90000);
  await consent();
  try {
    await onFreshCanvas("历史 外观 QA", async (id) => {
      for (const words of [
        "帮我搭一条做视频的画布。动手前先和我确认：主题是什么、大约多长。",
        "把一段故事拆成镜头",
        "做几张图片素材",
        "整理一下画布",
      ])
        await keep(id, words);
      for (const mode of ["dark", "light"] as const) {
        await go("SetAppearance", mode);
        for (const [width, height] of [
          [1440, 860],
          [800, 600],
        ]) {
          const what = `${mode}-${width}`;
          await resize(width, height);
          await open({ id, drawn: 0, notice: true });
          await expect(page.locator("html")).toHaveAttribute("data-mode", mode);
          const axe = async (state: string) => {
            await motionSettled(panel());
            const found = await new AxeBuilder({ page })
              .include(".assist-panel")
              .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
              .analyze();
            expect(found.violations, `${what} ${state}`).toEqual([]);
          };
          await axe("line");
          await shot(`${what}-history-line`);
          await panel().getByRole("button", { name: "知道了" }).click();
          await expect(panel().locator(".assist-told")).toBeHidden();
          await historyButton().click();
          await expect(rows()).toHaveCount(4);
          await rows().first().locator(".assist-chat-open").click();
          await historyButton().click();
          await expect(rows().first()).toContainText("当前");
          await rows().nth(2).hover();
          // Whole within the panel, on the screen.
          await motionSettled(panel());
          const window_ = (await panel()
            .locator(".ant-popover:visible")
            .boundingBox())!;
          const side = (await panel().boundingBox())!;
          expect(window_.x, what).toBeGreaterThanOrEqual(side.x);
          expect(window_.x + window_.width, what).toBeLessThanOrEqual(
            side.x + side.width,
          );
          expect(window_.y + window_.height, what).toBeLessThanOrEqual(height);
          expect(await clipped(), what).not.toContain("DIV.assist-history");
          await axe("rows");
          await shot(`${what}-history-rows`);
          await rows()
            .nth(1)
            .getByRole("button", { name: /^删除“/ })
            .click();
          await axe("delete step");
          await shot(`${what}-history-delete`);
          await page.keyboard.press("Escape");
          await page.keyboard.press("Escape");
          await expect(historyBox()).toBeHidden();
          await talk().click();
          await page.mouse.move(10, 10);
          await axe("talking");
          await shot(`${what}-history-talking`);
          await talk().click();
        }
      }
      // Many of them scroll within the window.
      await go("SetAppearance", "dark");
      await resize(800, 600);
      for (let i = 0; i < 30; i++) await keep(id, `第 ${i + 1} 段对话`);
      await open({ id, drawn: 0 });
      await historyButton().click();
      await expect(rows()).toHaveCount(30);
      const scrolls = historyBox().locator(".assist-history-list");
      expect(
        await scrolls.evaluate((el) => el.scrollHeight > el.clientHeight + 100),
      ).toBe(true);
      await motionSettled(panel());
      const window_ = (await panel()
        .locator(".ant-popover:visible")
        .boundingBox())!;
      expect(window_.y + window_.height).toBeLessThanOrEqual(600);
      await shot("dark-800-history-30");
    });
    // The window in the other languages.
    await resize(800, 600);
    await onFreshCanvas("历史 语言 QA", async (id) => {
      await keep(id, "整理画布");
      // The fullest row there is: the one in the panel, its count two figures.
      await go("SaveAssistChat", {
        id: "",
        canvasID: id,
        title: "分镜",
        count: 12,
        items: JSON.stringify(
          Array.from({ length: 12 }, (_, i) => ({
            kind: i % 2 ? "assistant" : "user",
            id: `i${i}`,
            text: i ? "好。" : "分镜",
          })),
        ),
      });
      /** Every row's second line is whole and stops before what stands at the
       * row's end, as does the 当前 mark. */
      const rowsWhole = async (what: string) => {
        for (const row of await rows().all()) {
          const end = (await row
            .locator(".assist-chat-delete, .assist-chat-yes")
            .boundingBox())!;
          const found = await row.evaluate((li) => {
            const meta = li.querySelector(".assist-chat-meta")!;
            const parts = li.querySelectorAll(
              ".assist-chat-meta > *, .assist-chat-here",
            );
            return {
              over: meta.scrollWidth - meta.clientWidth,
              right: Math.max(
                ...Array.from(parts, (p) => p.getBoundingClientRect().right),
              ),
            };
          });
          expect(found.over, what).toBeLessThanOrEqual(1);
          expect(found.right, what).toBeLessThanOrEqual(end.x);
        }
      };
      for (const lang of ["zh-CN", "en", "vi", "ja", "ko"]) {
        await go("SetInterfaceLanguage", lang);
        await open({ id, drawn: 0, notice: true });
        await expect(panel().locator(".assist-told")).toBeVisible();
        expect(await clipped(), `${lang} line`).toEqual([]);
        await panel().locator(".assist-history-button").click();
        await expect(rows()).toHaveCount(2);
        await motionSettled(panel());
        await rows().first().locator(".assist-chat-open").click();
        await expect(historyBox()).toBeHidden();
        await panel().locator(".assist-history-button").click();
        await expect(rows().first().locator(".assist-chat-here")).toBeVisible();
        await motionSettled(panel());
        expect(await clipped(), `${lang} history`).toEqual([]);
        await rowsWhole(`${lang} history`);
        await shot(`dark-800-history-${lang}`);
        for (const nth of [1, 0]) {
          const row = rows().nth(nth);
          await row.locator(".assist-chat-delete").click();
          await expect(row.locator(".assist-chat-yes")).toBeVisible();
          await motionSettled(panel());
          expect(await clipped(), `${lang} delete`).toEqual([]);
          await rowsWhole(`${lang} delete ${nth}`);
          await shot(`dark-800-history-${lang}-delete${nth ? "-other" : ""}`);
          await page.keyboard.press("Escape");
        }
      }
    });
  } finally {
    await go("SetInterfaceLanguage", "zh-CN");
    await go("SetAppearance", "dark");
    await resize(1440, 860);
  }
});

test("closing the program waits for the conversation to be written", async () => {
  await consent();
  await onFreshCanvas("历史 关闭 QA", async (id) => {
    await open({ id, drawn: 0 });
    // So long that only the page's answer can quit within the waits below.
    await go("QACloseProbe", 30000);
    try {
      // The canvas is saved: what holds the close is the conversation.
      await expect(page.locator(".canvas-status")).toHaveAttribute(
        "data-save-state",
        "saved",
      );
      expect(await go("QACloseAttempt")).toBe(false);
      // A write that takes its time, so the close comes before it is done.
      await page.evaluate(() => {
        const app = window.go!.main!.App as unknown as Record<
          string,
          (...a: unknown[]) => Promise<unknown>
        >;
        const real = app.SaveAssistChat;
        (window as unknown as { __saveChat?: unknown }).__saveChat = real;
        app.SaveAssistChat = async (...a) => {
          await new Promise((done) => setTimeout(done, 1500));
          return real(...a);
        };
      });
      await push(
        { kind: "user", id: "u1", text: "这段故事讲什么？" },
        { kind: "assistant", id: "a1", text: "讲一只猫找到了家。" },
      );
      await expect
        .poll(() => go<boolean>("QACloseAttempt"), { intervals: [50] })
        .toBe(true);
      expect(await go<number>("QAQuitCount")).toBe(0);
      await expect.poll(() => go<number>("QAQuitCount")).toBe(1);
      // Written by the time the program would have gone.
      const list = await chats(id);
      expect(list.map((c) => c.count)).toEqual([2]);
      const chat = await go<{ items: string }>("AssistChat", id, list[0].id);
      expect(chat.items).toContain("讲一只猫找到了家。");
      // That quit goes through the close check again and is not held.
      expect(await go("QACloseAttempt")).toBe(false);
    } finally {
      await page.evaluate(() => {
        const real = (window as unknown as { __saveChat?: unknown }).__saveChat;
        if (real)
          (
            window.go!.main!.App as unknown as Record<string, unknown>
          ).SaveAssistChat = real;
      });
      await go("QACloseDone");
    }
  });
});
