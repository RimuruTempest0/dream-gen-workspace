// The canvas of the hosted edition (托管版, 0.9.20). It runs on the provider's
// keys, so it has no AI 协作, no reading aloud or speech recognition and no new
// 音频卡片; and its customer has no video model to add or to look into, so the
// words send them to the provider. The upstreams are a node:http server in this
// file, which counts what reaches it.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { clipReply, requestText } from "./clip-llm";
import { callsSettled } from "./settle";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

// Each case reloads the page for five languages and two themes.
test.describe.configure({ mode: "serial", timeout: 240_000 });

const shots = process.env.CANVAS_SHOTS;
const fixture = fs
  .readFileSync(path.resolve(import.meta.dirname, "fixture.png"))
  .toString("base64");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "iw-hosted-canvas-"));

const LANGS = ["zh-CN", "en", "vi", "ja", "ko"];
type Table = Record<string, Record<string, string>>;
const table = (name: string): Table =>
  JSON.parse(
    fs.readFileSync(
      path.resolve(import.meta.dirname, `../src/i18n/messages/${name}.json`),
      "utf8",
    ),
  );
const canvasWords = table("canvas");
const audioWords = table("genAudio");
const videoWords = table("genVideo");
const fill = (text: string, values: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (_, n) => String(values[n]));

let browser: Browser, page: Page, server: http.Server, base: string;
/** The addresses asked for, in order. */
const asked: string[] = [];
const speechCalls = () => asked.filter((u) => u.startsWith("/v1/tools/"));

/** Six seconds of silence, as the speech service streams it. */
function reading() {
  const rate = 24000;
  const data = Buffer.alloc(6 * rate * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(0xffffffff, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(0xffffffff, 40);
  return Buffer.concat([head, data]);
}

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    ([n, a]) => (window.go!.main!.App as any)[n as string](...(a as [])),
    [name, args] as const,
  ) as Promise<T>;
}

async function shot(name: string) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(shots, `hosted-${name}.png`) });
}

const card = (id: string) => page.locator(`[data-card="${id}"]`);
const composer = () => page.locator(".canvas-composer[data-composer]");
const cost = () => composer().locator("[data-gen-cost]");
const send = () => composer().locator(".canvas-composer-send");
const toolbar = () => page.locator(".canvas-toolbar");
const tool = (name: string) =>
  toolbar().getByRole("button", { name, exact: true });
const confirmation = () => page.locator(".ant-modal-confirm");

type Card = Record<string, unknown> & { id: string };
type Doc = Record<string, unknown> & { cards: Card[] };

/** Saves these cards on the canvas and opens it afresh. */
async function open(canvasID: string, cards?: unknown[], zoom = 1) {
  await page.goto("http://wails.localhost/#/canvas");
  await expect(page.locator(".canvas-stage")).toHaveCount(0);
  if (cards) {
    const doc = await go<Doc>("GetCanvas", canvasID);
    await go("SaveCanvas", {
      ...doc,
      generations: [],
      links: [],
      viewport: { x: 40, y: 70, k: zoom },
      cards,
    });
  }
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(page.locator(".canvas-stage")).toBeVisible();
}

/** Selects one card by a press on its title row. */
async function pick(id: string) {
  await card(id).click({ position: { x: 14, y: 10 } });
  await expect(card(id)).toHaveClass(/is-selected/);
  await expect(composer()).toBeVisible();
}

async function language(lang: string) {
  await go("SetInterfaceLanguage", lang);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(page.locator(".canvas-stage")).toBeVisible();
}

/** axe in both themes; `ready` brings back what a reload takes away. */
async function scan(
  label: string,
  ready: () => Promise<unknown> = async () => {},
) {
  // (Dark last: the other specs and the program start with it.)
  for (const theme of ["light", "dark"]) {
    await go("SetAppearance", theme);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(page.locator(".canvas-stage")).toBeVisible();
    await ready();
    await page.waitForFunction(() =>
      document
        .getAnimations()
        .every((a) => a.effect?.getComputedTiming().endTime === Infinity),
    );
    const result = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(result.violations, `${label} ${theme}`).toEqual([]);
    await shot(`${label}-${theme}`);
  }
}

/** Nothing of a card is cut off at the size it has. */
async function fits(where: Locator, label: string) {
  const sizes = await where.evaluate((el) =>
    [".doc", ".doc-plan", "[data-step-body]"].map((q) => {
      const e = el.querySelector(q);
      return e ? [q, e.scrollHeight - e.clientHeight] : [q, 0];
    }),
  );
  for (const [what, over] of sizes)
    expect.soft(over, `${label}: ${what}`).toBeLessThanOrEqual(0);
}

const audio = (id: string, x: number, y: number, more: object = {}) => ({
  id,
  kind: "audiogen",
  x,
  y,
  w: 340,
  h: 150,
  ...more,
});
const videoGen = (id: string, x: number, y: number) => ({
  id,
  kind: "videogen",
  x,
  y,
  w: 320,
  h: 300,
  seconds: 5,
  prompt: "海边日出",
});
/** A 文字稿 card and its shots, with a chosen picture or with none. */
function story(picture: string, shotCount = 2) {
  return [
    {
      id: "story",
      kind: "script",
      x: 40,
      y: 40,
      w: 360,
      h: 448,
      text: "清晨的海边。渔船出港。",
      look: "清新写实",
    },
    ...Array.from({ length: shotCount }, (_, i) => ({
      id: `shot-${i + 1}`,
      kind: "shot",
      scriptID: "story",
      order: i + 1,
      x: 440 + i * 320,
      y: 40,
      w: 280,
      h: 440,
      narration: `清晨的海边第 ${i + 1} 镜。`,
      visual: "海边日出",
      seconds: 4,
      ...(picture ? { candidates: [picture], chosen: picture } : {}),
    })),
  ];
}

async function newCanvas(name: string) {
  return (await go<{ id: string }>("CreateCanvas", name)).id;
}

type Hosted = { file: string; code: string };

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    asked.push(req.url ?? "");
    const parts: Buffer[] = [];
    req.on("data", (c) => parts.push(c));
    req.on("end", () => {
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.url === "/v1/tools/tts") {
        res.writeHead(200, { "content-type": "audio/wav" });
        res.end(reading());
      } else if (req.url?.endsWith("/models"))
        json(200, { data: [{ id: "mock-image" }] });
      // A gateway that answered for a video model: may have been accepted.
      else if (req.url === "/v1/videos")
        json(502, { error: { message: "bad gateway" } });
      else if (req.url?.endsWith("/messages")) {
        // The hosted language model line writes the prompt of every clip.
        const text = requestText(
          JSON.parse(Buffer.concat(parts).toString("utf8")).messages[0].content,
        );
        json(200, {
          content: [{ type: "text", text: clipReply(text) }],
          usage: { input_tokens: 900, output_tokens: 700 },
        });
      } else json(200, { data: [{ b64_json: fixture }] });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  browser = await chromium.connectOverCDP(
    process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223",
  );
  page = browser.contexts().flatMap((c) => c.pages())[0];
  await page.waitForFunction(() => !!window.go?.main?.App);
});

test.afterAll(async () => {
  await go("ResetDesktopQA").catch(() => {});
  await page
    ?.evaluate(() => sessionStorage.removeItem("canvas-assist-open"))
    .catch(() => {});
  await page?.reload();
  await browser?.close();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(temp, { recursive: true, force: true });
});

test("托管版没有 AI 协作和音频生成；画布上原有的音频卡片能播放、保存、删除，发送时说明原因", async () => {
  const hosted = await go<Hosted>("StartTestHosted", base, base, 2);

  // The open edition first: an assistant with its panel out, and a recording.
  await go("SaveConnection", {
    kind: "llm",
    name: "我自己的语言模型",
    baseURL: base,
    model: "mock-llm",
    key: "my-own-key",
    mode: "compatible",
    authMode: "api-key",
  });
  const canvasID = await newCanvas("托管版音频");
  await open(canvasID, [
    audio("heard", 40, 40, { prompt: "你好", audioRequests: ["qa-read-1"] }),
    // (Beside it: the composer under one card must not cover the other.)
    audio("empty", 660, 40),
  ]);
  const plan = await go<{ token: string; blocked: string }>(
    "PlanCardAudio",
    canvasID,
    "heard",
  );
  expect(plan.blocked).toBe("");
  await go("GenerateCardAudio", canvasID, "heard", "qa-read-1", plan.token);
  await expect(card("heard").locator(".canvas-gen-audio")).toBeVisible();
  await expect
    .poll(async () => {
      const doc = await go<Doc>("GetCanvas", canvasID);
      return (doc.cards[0].audios as string[] | undefined)?.length;
    })
    .toBe(1);
  await expect(tool("音频生成")).toBeVisible();
  const separators = await toolbar().getByRole("separator").count();
  await page.locator("[data-assist-toggle]").click();
  await expect(page.locator(".assist-panel")).toBeVisible();
  expect(speechCalls()).toHaveLength(1);

  // The licence file makes it the hosted edition; the panel was left open.
  await go("ImportCustomerFile", hosted.file);

  const absent = async () => {
    await expect(card("heard").locator(".canvas-gen-audio")).toBeVisible();
    await expect(page.locator("[data-assist-toggle]")).toHaveCount(0);
    await expect(page.locator(".canvas-assist-mode")).toHaveCount(0);
    await expect(page.locator(".assist-panel")).toHaveCount(0);
    await expect(page.locator(".assist-frame.is-live")).toHaveCount(0);
    await expect(tool("视频生成")).toBeVisible();
    await expect(tool("音频生成")).toHaveCount(0);
    await expect(toolbar().getByRole("separator")).toHaveCount(separators);
    expect(
      await go<{ available: boolean; hosted: boolean; blocked: string }>(
        "AssistSettings",
      ),
    ).toMatchObject({
      available: false,
      hosted: true,
      blocked: "托管版暂不提供 AI 协作。",
    });
    await expect(
      go("AssistSpeak", "qa-hosted-say", "你好", ""),
    ).rejects.toThrow(/托管版暂不提供朗读和语音识别/);
    expect(
      await go<{ token: string; blocked: string }>(
        "PlanCardAudio",
        canvasID,
        "heard",
      ),
    ).toMatchObject({ token: "", blocked: "托管版暂不提供音频生成" });
  };
  // The hosted edition keeps no conversations: nothing is reported to the
  // program for the close to wait for, and nothing is written. (Watched from
  // before the canvas is opened, with the licence already known.)
  await page.goto("http://wails.localhost/#/canvas");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await callsSettled(page);
  await page.evaluate(() => {
    const app = window.go!.main!.App as unknown as Record<
      string,
      (...a: unknown[]) => Promise<unknown>
    >;
    const calls: unknown[][] = [];
    (window as unknown as { __chatCalls: unknown }).__chatCalls = calls;
    for (const name of ["SetAssistChatPending", "SaveAssistChat"]) {
      const real = app[name];
      app[name] = (...a) => {
        calls.push([name, a[0]]);
        return real(...a);
      };
    }
  });
  const chatCalls = () =>
    page.evaluate(
      () => (window as unknown as { __chatCalls: unknown }).__chatCalls,
    );
  await page.evaluate((id) => (location.hash = `#/canvas/${id}`), canvasID);
  await absent();
  await callsSettled(page);
  expect(await chatCalls()).toEqual([]);
  // (Leaving the canvas is when what waits is written.)
  await page.evaluate(() => (location.hash = "#/canvas"));
  await expect(page.locator(".canvas-stage")).toHaveCount(0);
  await callsSettled(page);
  expect(await chatCalls()).toEqual([]);
  await open(canvasID);

  // The card with a recording plays it and can save it; sending says why not.
  const player = card("heard").locator(".canvas-gen-audio");
  await player.getByRole("button", { name: "播放", exact: true }).click();
  await expect(
    player.getByRole("button", { name: "暂停", exact: true }),
  ).toBeVisible();
  await player.getByRole("button", { name: "暂停", exact: true }).click();
  await pick("heard");
  await expect(cost()).toHaveText("托管版暂不提供音频生成");
  await expect(send()).toHaveAttribute("aria-disabled", "true");
  // (A press on the dimmed button: nothing is asked.)
  await send().click({ force: true });
  await expect(confirmation()).toHaveCount(0);
  await expect(
    page.locator(".canvas-selection-bar").getByRole("button", { name: /保存/ }),
  ).toBeVisible();
  const recording = (
    (await go<Doc>("GetCanvas", canvasID)).cards[0].audios as string[]
  )[0];
  const saved = path.join(temp, "heard.wav");
  await go("ExportAudioToPath", recording, saved);
  expect(fs.statSync(saved).size).toBeGreaterThan(44);
  await shot("audio-recording");

  // An empty one says it at once, in the card and in its composer.
  await expect(card("empty").locator(".gen-empty")).toContainText(
    "托管版暂不提供音频生成",
  );
  await pick("empty");
  await expect(cost()).toHaveText("托管版暂不提供音频生成");
  await expect(send()).toHaveAttribute("aria-disabled", "true");

  // Five languages.
  for (const lang of LANGS) {
    await language(lang);
    await expect(card("empty").locator(".gen-empty")).toContainText(
      audioWords[lang]["genAudio.hosted"],
    );
    await pick("empty");
    await expect(cost()).toHaveText(audioWords[lang]["genAudio.hosted"]);
    await expect(page.locator("[data-assist-toggle]")).toHaveCount(0);
    await shot(`audio-${lang}`);
  }
  await language("zh-CN");
  await scan("audio", () => pick("empty"));

  // It is deleted like any card.
  await pick("empty");
  await card("empty").click({ position: { x: 14, y: 10 } });
  await page.keyboard.press("Delete");
  await expect(card("empty")).toHaveCount(0);

  // Activated: the same.
  await go("Activate", hosted.code);
  await open(canvasID);
  await absent();

  // Nothing to add one with: blank canvas and its menu (which the 新手指引,
  // started by the first empty canvas, would keep shut).
  await go("SetOnboardingQA", "off", 0, []);
  const blank = await newCanvas("托管版空画布");
  await open(blank);
  await expect(page.locator("[data-entry-gen]")).toHaveCount(2);
  await expect(page.locator('[data-entry-gen="audiogen"]')).toHaveCount(0);
  await shot("blank");
  await page.locator(".canvas-stage").click({
    button: "right",
    position: { x: 60, y: 60 },
  });
  const menu = page.locator(".canvas-menu");
  await expect(menu.getByRole("menuitem", { name: "视频生成" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "音频生成" })).toHaveCount(0);
  await shot("menu");
  await page.keyboard.press("Escape");

  // Not one request for speech since the licence came.
  expect(speechCalls()).toHaveLength(1);
});

test("托管版无视频线路：文字稿卡片和一键做成视频说授权不含视频线路，不给添加链接", async () => {
  const hosted = await go<Hosted>("StartTestHosted", base, base, 5);
  await go("ImportCustomerFile", hosted.file);
  const picture = (await go<{ id: string }>("ImportImage", "s.png", fixture))
    .id;
  const words = (lang: string) =>
    canvasWords[lang]["canvas.clips.hostedNoVideo"];
  const note = () => card("story").locator("[data-no-video-line]");
  const noLink = async () => {
    await expect(page.locator('a[data-next-model="video"]')).toHaveCount(0);
    await expect(page.locator('a[data-auto-model="video"]')).toHaveCount(0);
    await expect(card("story").locator('a[href*="tab=video"]')).toHaveCount(0);
  };

  // Pictures to come: the step's button, and in the footer 一键做成视频's place.
  const drawing = await newCanvas("托管版缺图");
  await open(drawing, story(""));
  await expect(card("story").locator('[data-next-main="draw"]')).toBeVisible();
  await expect(note()).toHaveText(words("zh-CN"));
  await expect(note()).toHaveAttribute("data-auto-model", "video");
  await noLink();
  for (const lang of LANGS) {
    await language(lang);
    await expect(note()).toHaveText(words(lang));
    await noLink();
    await fits(card("story"), `draw ${lang}`);
    await shot(`no-video-draw-${lang}`);
  }
  await language("zh-CN");
  await scan("no-video-draw");

  // Pictures chosen: the clips are next, and the card says why they cannot be.
  const clips = await newCanvas("托管版缺视频线路");
  await open(clips, [...story(picture), videoGen("film", 40, 520)]);
  await expect(note()).toHaveText(words("zh-CN"));
  await expect(note()).toHaveAttribute("data-next-model", "video");
  await noLink();
  for (const lang of LANGS) {
    await language(lang);
    await expect(note()).toHaveText(words(lang));
    await noLink();
    await fits(card("story"), `clips ${lang}`);
    await shot(`no-video-clips-${lang}`);
  }
  await language("zh-CN");
  await scan("no-video-clips");
  await pick("film");
  await expect(cost()).toHaveText(words("zh-CN"));

  // Zoomed out: the card's simple face.
  await open(clips, story(picture), 0.45);
  const need = card("story").locator('[data-face-need="model"]');
  for (const lang of LANGS) {
    await language(lang);
    await expect(need).toHaveText(
      canvasWords[lang]["canvas.overview.needModel.videoHosted"],
    );
    await shot(`no-video-face-${lang}`);
  }
  await language("zh-CN");

  // Activated, still without a video line.
  await go("Activate", hosted.code);
  await open(clips, story(picture));
  await expect(note()).toHaveText(words("zh-CN"));
  await noLink();
});

test("托管版有视频线路：视频卡片不说费用，结果未知时请提供方核对", async () => {
  const hosted = await go<Hosted>(
    "StartTestHostedWithVideo",
    base,
    base,
    base,
    5,
    2,
  );
  await go("ImportCustomerFile", hosted.file);
  await go("SetQAVideoTimes", 20, 20, 50);
  const picture = (await go<{ id: string }>("ImportImage", "s.png", fixture))
    .id;
  const canvasID = await newCanvas("托管版视频");
  await open(canvasID, [videoGen("film", 60, 60)]);
  const trialCost = (lang: string) =>
    fill(videoWords[lang]["genVideo.hostedTrialCost"], { seconds: 5, left: 2 });
  await pick("film");
  await expect(cost()).toHaveText(trialCost("zh-CN"));
  for (const lang of LANGS) {
    await language(lang);
    await pick("film");
    await expect(cost()).toHaveText(trialCost(lang));
    await shot(`video-trial-${lang}`);
  }
  await language("zh-CN");
  await pick("film");
  await send().click();
  await expect(confirmation()).toContainText("生成 1 个 5 秒的视频");
  await expect(confirmation()).toContainText("本次消耗 1 个试用片段");
  await expect(confirmation()).not.toContainText("费用未知");
  await expect(confirmation()).not.toContainText("价目");
  await expect(confirmation()).not.toContainText("¥");
  await shot("video-confirm");
  await page.keyboard.press("Escape");
  await expect(confirmation()).toHaveCount(0);

  await go("Activate", hosted.code);
  await open(canvasID);
  await pick("film");
  await expect(cost()).toHaveText(
    fill(videoWords["zh-CN"]["genVideo.hostedCost"], { seconds: 5 }),
  );
  await scan("video");

  // A clip that may have been accepted: its reason sends to the provider.
  const clips = await newCanvas("托管版片段");
  await open(clips, story(picture, 1));
  const clipPlan = await go<{ token: string }>("PlanClips", clips, ["shot-1"]);
  const doc = await go<Doc>("GetCanvas", clips);
  await go("SaveCanvas", {
    ...doc,
    cards: doc.cards.map((c) =>
      c.id === "shot-1" ? { ...c, clipRequests: ["qa-clip-1"] } : c,
    ),
  });
  await go(
    "GenerateClips",
    clips,
    [{ cardID: "shot-1", requestID: "qa-clip-1" }],
    clipPlan.token,
  );
  await open(clips);
  const reason = card("shot-1").locator(".doc-clip-note.is-failed");
  await expect(reason).toContainText("请先联系提供方确认", { timeout: 15000 });
  await expect(reason).not.toContainText("后台");
  await shot("clip-maybe-accepted");

  // And one whose result is unknown: the card and the confirmation of 一键做成视频
  // (the state is handed to the page; making a real one takes a lost program).
  await page.evaluate(() => {
    const app = window.go!.main!.App as any;
    app.CanvasClipStates = async (ids: string[]) =>
      ids.map((requestID) => ({
        requestID,
        state: "unknown",
        watching: false,
        resends: 0,
        seconds: 4,
        error: "",
      }));
  });
  await page.evaluate(() => (location.hash = "#/canvas"));
  await expect(page.locator(".canvas-stage")).toHaveCount(0);
  await page.evaluate((id) => (location.hash = `#/canvas/${id}`), clips);
  await expect(reason).toContainText("请先联系提供方核对再重试");
  await expect(reason).not.toContainText("后台");
  await card("story").locator("[data-auto-start]").click();
  const retry = page.locator("[data-auto-confirm-retry-unknown]");
  await expect(retry).toContainText("请先联系提供方核对");
  await expect(retry).not.toContainText("后台");
  await shot("clip-unknown-confirm");
  await page.keyboard.press("Escape");
  expect(speechCalls()).toHaveLength(1);
});

test("托管版一张图失败：生成记录、镜头卡和弹出的提示里读不到线路地址", async () => {
  // The licence's image line is an address where nothing listens: Go's own
  // network error quotes all of it.
  const gone = http.createServer();
  await new Promise<void>((r) => gone.listen(0, "127.0.0.1", () => r()));
  const address = `127.0.0.1:${(gone.address() as { port: number }).port}`;
  await new Promise<void>((r) => gone.close(() => r()));

  const hosted = await go<Hosted>(
    "StartTestHosted",
    `http://${address}/v1`,
    base,
    5,
  );
  await go("ImportCustomerFile", hosted.file);
  await go("SetOnboardingQA", "off", 0, []);
  const canvasID = await newCanvas("托管版地址");
  await open(canvasID, story("", 1));
  const doc = await go<Doc>("GetCanvas", canvasID);
  await go("SaveCanvas", {
    ...doc,
    cards: doc.cards.map((c) =>
      c.id === "shot-1" ? { ...c, requests: ["qa-image-1"] } : c,
    ),
  });
  await go("GenerateShotImages", canvasID, [
    { cardID: "shot-1", requestID: "qa-image-1" },
  ]);
  await open(canvasID);

  const hidden = async (where: Locator) => {
    await expect(where).toContainText("[地址已隐藏]", { timeout: 20000 });
    await expect(where).not.toContainText(address);
    // (Nor in what a pointer reads there.)
    const titles = await where
      .locator("[title]")
      .evaluateAll((all) => all.map((e) => e.getAttribute("title")).join(" "));
    expect(titles).not.toContain(address);
  };
  await hidden(card("shot-1"));
  await shot("address-shot-card");

  await page.goto("http://wails.localhost/#/tasks");
  await page.getByRole("button", { name: "详情" }).first().click();
  const detail = page.getByRole("dialog");
  await hidden(detail);
  await shot("address-task-detail");

  // A refused call, as a toast would say it: through the window's own channel.
  const lines =
    await go<{ id: string; kind: string; baseURL: string }[]>(
      "ListConnections",
    );
  expect(JSON.stringify(lines)).not.toContain(address);
  const image = lines.find((c) => c.kind === "image")!;
  const refused = await go("ListConnectionModels", image.id).then(
    () => "",
    (e) => String(e),
  );
  expect(refused).toContain("[地址已隐藏]");
  expect(refused).not.toContain(address);
});
