// 开发者模式 (0.9.9) desktop QA. Every build and licence state has the switch in
// 设置 → 使用偏好 (decision of 2026-12-02); it is off by default and kept by the
// Go core. With it on, every clip on a shot card has a 提示词 button that opens
// the prompt sent to the video model (read-only, monospace, a copy button, how it
// was made); with it off the buttons are gone; a customer licence sees and uses
// the switch and the prompt dialog just the same. The video service and the
// language model are local fakes; nothing real is called.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { clipReply, requestText } from "./clip-llm";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const fixture = fs
  .readFileSync(path.resolve(import.meta.dirname, "fixture.png"))
  .toString("base64");
const clipBytes = fs.readFileSync(
  path.resolve(import.meta.dirname, "clip.mp4"),
);
let browser: Browser, page: Page, server: http.Server, root: string;
let canvasID = "";
const problems: string[] = [];
let sentPrompt = "";

type State = { on: boolean };
async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
const devState = () => go<State>("DeveloperMode");
async function openSettings() {
  await page.goto("http://wails.localhost/#/settings");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
}
async function openEditor() {
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(page.locator(".canvas-stage")).toBeVisible();
}
const prefs = () => page.locator(".preferences-panel");
const devSwitch = () => prefs().getByRole("switch", { name: "开发者模式" });
const shotCards = () => page.locator(".canvas-card.is-shot");
const clipsTab = () => shotCards().first().locator(".doc-view").nth(1);
const promptButton = () =>
  shotCards()
    .first()
    .getByRole("button", { name: /^提示词 · 片段 1$/ });
const promptDialog = () =>
  page.getByRole("dialog", { name: "发给视频模型的提示词" });
const calm = async () => {
  await settled();
  await page.waitForTimeout(600);
  await settled();
};
const settled = () =>
  page.waitForFunction(() => document.getAnimations().length === 0);

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c.toString("latin1")));
    req.on("end", () => {
      const reply = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      const url = req.url ?? "";
      if (url.startsWith("/vid/v1")) {
        const rest = url.slice("/vid/v1".length);
        if (rest === "/models")
          return reply(200, { data: [{ id: "h3-enhanced-fast" }] });
        if (rest === "/videos" && req.method === "POST") {
          sentPrompt = String(
            JSON.parse(Buffer.from(raw, "latin1").toString("utf8")).prompt,
          );
          return reply(200, { id: "vid_0", status: "queued" });
        }
        if (rest.endsWith("/content")) {
          res.writeHead(200, { "content-type": "video/mp4" });
          return void res.end(clipBytes);
        }
        if (rest.startsWith("/videos/"))
          return reply(200, {
            id: rest.slice("/videos/".length),
            status: "completed",
            video_url: "https://signed.example/secret?sig=1",
          });
      }
      if (url.startsWith("/img/v1/images/"))
        return reply(200, { data: [{ b64_json: fixture }] });
      if (url.startsWith("/llm/v1/models"))
        return reply(200, { data: [{ id: "qa-llm" }] });
      if (url === "/llm/v1/messages") {
        const text = requestText(
          JSON.parse(Buffer.from(raw, "latin1").toString("utf8")).messages[0]
            .content,
        );
        return reply(200, {
          content: [{ type: "text", text: clipReply(text) }],
          usage: { input_tokens: 900, output_tokens: 700 },
        });
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts().flatMap((c) => c.pages())[0];
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("ResetDesktopQA");
  await go("SetOnboardingQA", "auto-off", 0, []);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("SetQAVideoTimes", 300, 300, 1500);
  await go("SetAppearance", "dark");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  page.on("console", (m) => {
    if (m.text().startsWith("You are trying to use a blocker on a POP")) return;
    if (m.type() === "error" || m.type() === "warning")
      problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
});
test.afterAll(async () => {
  await go("SetAppearance", "system").catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  // Leave the QA instance as the next spec expects it: the open edition.
  await go("ResetDesktopQA").catch(() => {});
  await page?.reload();
  await page?.waitForFunction(() => !!window.go?.main?.App).catch(() => {});
  await browser?.close();
  server?.closeAllConnections?.();
  await new Promise<void>((r) => server?.close(() => r()));
});

test("the open edition has the switch under 使用偏好, off at first, kept by the Go core", async () => {
  await openSettings();
  await expect(devSwitch()).toBeVisible();
  await expect(devSwitch()).not.toBeChecked();
  expect(await devState()).toEqual({ on: false });
  await expect(prefs().getByText(/每个片段下可以展开查看/)).toBeVisible();
  await expect(devSwitch()).toHaveAccessibleDescription(
    /每个片段下可以展开查看/,
  );
  await devSwitch().click();
  await expect(devSwitch()).toBeChecked();
  expect(await devState()).toEqual({ on: true });
  // It is still on when the page is loaded again.
  await openSettings();
  await expect(devSwitch()).toBeChecked();
  await devSwitch().click();
  await expect(devSwitch()).not.toBeChecked();
  expect(await devState()).toEqual({ on: false });
  await openSettings();
  await expect(devSwitch()).not.toBeChecked();
});

test("the switch reads well in all five languages, in 明 and 暗, and passes the accessibility check", async () => {
  const table = JSON.parse(
    fs.readFileSync(
      path.resolve(import.meta.dirname, "../src/i18n/messages/settings.json"),
      "utf8",
    ),
  ) as Record<string, Record<string, string>>;
  for (const mode of ["dark", "light"] as const) {
    await go("SetAppearance", mode);
    for (const lang of ["zh-CN", "en", "vi", "ja", "ko"]) {
      await go("SetInterfaceLanguage", lang);
      await openSettings();
      const tr = table[lang];
      const sw = prefs().getByRole("switch", {
        name: tr["settings.developer.label"],
      });
      await expect(sw).toBeVisible();
      await expect(
        prefs().getByText(tr["settings.developer.hint"]),
      ).toBeVisible();
      await expect(sw).toHaveAccessibleDescription(
        tr["settings.developer.hint"],
      );
      await settled();
      const a11y = await new AxeBuilder({ page })
        .include(".preferences-panel")
        .analyze();
      expect(a11y.violations, `${lang} ${mode}`).toEqual([]);
    }
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "dark");
  // The page keeps the language it was showing until it is loaded again.
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
});

test("a canvas with one shot and a finished clip", async () => {
  await go("SaveConnection", {
    name: "QA 图片模型",
    baseURL: `${root}/img/v1`,
    model: "qa-image",
    key: "qa-img-key",
  });
  await go("SaveConnection", {
    kind: "llm",
    name: "QA 语言模型",
    baseURL: `${root}/llm/v1`,
    model: "qa-llm",
    key: "qa-llm-key",
  });
  await go("SaveConnection", {
    kind: "video",
    name: "QA 视频模型",
    baseURL: `${root}/vid/v1`,
    model: "h3-enhanced-fast",
    key: "qa-video-key",
  });
  const a1 = await go<{ id: string }>("ImportImage", "镜头一.png", fixture);
  const c = await go<{ id: string } & Record<string, unknown>>(
    "CreateCanvas",
    "看提示词的画布",
  );
  canvasID = c.id;
  const text = "清晨的海边，风很轻。";
  await go("SaveCanvas", {
    ...c,
    cards: [
      {
        id: "s1",
        kind: "script",
        x: 0,
        y: 0,
        w: 380,
        h: 520,
        text,
        look: "二十多岁的女孩，白色毛衣，长发；暖色胶片感",
        splitAt: await go("ScriptFingerprint", text),
      },
      {
        id: "h1",
        kind: "shot",
        x: 460,
        y: 0,
        w: 340,
        h: 520,
        scriptID: "s1",
        order: 1,
        narration: text,
        visual: "画面1：清晨的海边，镜头缓缓推进",
        seconds: 4,
        candidates: [a1.id],
      },
    ],
    links: [],
    viewport: { x: 28, y: 24, k: 1 },
  });
  await openEditor();
  await clipsTab().click();
  await shotCards().first().getByRole("button", { name: "生成片段" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "生成" }).click();
  await expect(shotCards().first().locator(".doc-clip-play")).toBeVisible({
    timeout: 20000,
  });
  expect(sentPrompt).toContain("prepared by the QA language model");
  await expect(page.locator(".canvas-status")).toHaveText("已保存", {
    timeout: 8000,
  });
});

test("with the switch off the card shows no prompt button", async () => {
  expect(await devState()).toEqual({ on: false });
  await openEditor();
  await clipsTab().click();
  await expect(shotCards().first().locator(".doc-clip-play")).toBeVisible();
  await expect(page.locator("[data-dev-prompts]")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /^提示词 · (片段|请求) \d+$/ }),
  ).toHaveCount(0);
});

test("with the switch on each clip has a collapsed prompt: read-only, monospace, with a copy button", async () => {
  await openSettings();
  await devSwitch().click();
  await expect(devSwitch()).toBeChecked();
  await openEditor();
  await clipsTab().click();
  const open = promptButton();
  await expect(open).toBeVisible();
  await expect(open).toHaveAttribute("aria-expanded", "false");
  // Collapsed: nothing of the prompt is on the page.
  await expect(promptDialog()).toHaveCount(0);
  await page.evaluate(() => {
    (window as unknown as { copied: string[] }).copied = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (s: string) =>
          (window as unknown as { copied: string[] }).copied.push(s),
      },
    });
  });
  await open.click();
  const dialog = promptDialog();
  await expect(dialog).toBeVisible();
  const prompt = dialog.locator(".dev-prompt").first();
  await expect(prompt).toContainText("prepared by the QA language model");
  await expect(prompt).toContainText("<d>[Chinese] 清晨的海边，风很轻。</d>");
  // It is exactly what the video service was sent.
  expect((await prompt.textContent())?.trim()).toBe(sentPrompt.trim());
  expect(await prompt.evaluate((e) => getComputedStyle(e).fontFamily)).toMatch(
    /Consolas|monospace/,
  );
  // Read-only: plain text, not a field.
  await expect(dialog.locator("textarea, input")).toHaveCount(0);
  await expect(dialog.locator(".dev-prompt").nth(1)).toContainText(
    "字幕, 文字, 标题, 水印, subtitles, captions, text",
  );
  await expect(dialog).toContainText("QA 语言模型 / qa-llm");
  await expect(dialog).toContainText("新准备的");
  await expect(dialog).toContainText("指令版本");
  await expect(dialog).not.toContainText("旧写法");
  await expect(open).toHaveAttribute("aria-expanded", "true");
  // The keyboard reaches the copy button and presses it.
  const copy = dialog.getByRole("button", { name: /^复制: 提示词/ });
  await copy.focus();
  await page.keyboard.press("Enter");
  await expect(copy).toHaveText("已复制");
  expect(
    await page.evaluate(
      () => (window as unknown as { copied: string[] }).copied,
    ),
  ).toEqual([sentPrompt]);
  // Escape closes it and the focus goes back to the button.
  await page.keyboard.press("Delete");
  await page.keyboard.press("Escape");
  await expect(promptDialog()).toHaveCount(0);
  await expect(open).toBeFocused();
  await expect(open).toHaveAttribute("aria-expanded", "false");
  // The keys of the dialog are not the canvas's: Delete did not remove a card.
  expect(
    (await go<{ cards: unknown[] }>("GetCanvas", canvasID)).cards,
  ).toHaveLength(2);
});

for (const mode of ["dark", "light"] as const) {
  test(`the prompt dialog and the button pass the accessibility check in ${mode}`, async () => {
    await go("SetAppearance", mode);
    await openEditor();
    await clipsTab().click();
    await expect(promptButton()).toBeVisible();
    await calm();
    const card = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(card.violations).toEqual([]);
    await promptButton().click();
    await expect(promptDialog()).toBeVisible();
    await calm();
    const dialog = await new AxeBuilder({ page })
      .include(".ant-modal-wrap")
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(dialog.violations).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(promptDialog()).toHaveCount(0);
  });
}

test("a clip made before 0.9.9 shows the saved prompt marked 旧写法", async () => {
  await openEditor();
  await clipsTab().click();
  await page.evaluate(() => {
    const app = window.go!.main!.App as Record<string, unknown>;
    app.ClipPromptDetail = async () => ({
      requestID: "old",
      status: "succeeded",
      prompt: "短发女孩在雨中跑步",
      negativePrompt: "字幕, 文字, 标题, 水印, subtitles, captions, text",
      connection: "",
      model: "",
      reused: false,
      version: "",
      legacy: true,
    });
  });
  await promptButton().click();
  const dialog = promptDialog();
  await expect(dialog).toContainText("旧写法");
  await expect(dialog.locator(".dev-prompt").first()).toHaveText(
    "短发女孩在雨中跑步",
  );
  await expect(dialog).not.toContainText("指令版本");
  await page.keyboard.press("Escape");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
});

test("switching it off makes the buttons disappear at once, and it stays off", async () => {
  await openEditor();
  await clipsTab().click();
  await expect(promptButton()).toBeVisible();
  await openSettings();
  await devSwitch().click();
  await expect(devSwitch()).not.toBeChecked();
  expect(await devState()).toEqual({ on: false });
  // Back on the canvas without loading the page again.
  await page.evaluate((id) => {
    window.location.hash = `#/canvas/${id}`;
  }, canvasID);
  await expect(page.locator(".canvas-stage")).toBeVisible();
  await clipsTab().click();
  await expect(shotCards().first().locator(".doc-clip-play")).toBeVisible();
  await expect(page.locator("[data-dev-prompts]")).toHaveCount(0);
  await openEditor();
  await clipsTab().click();
  await expect(shotCards().first().locator(".doc-clip-play")).toBeVisible();
  await expect(page.locator("[data-dev-prompts]")).toHaveCount(0);
});

test("a customer licence has the switch and the prompt dialog just the same", async () => {
  const stub = http.createServer((req, res) => {
    req.resume();
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ data: [{ id: "mock-image" }] }));
  });
  await new Promise<void>((r) => stub.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(stub.address() as { port: number }).port}/v1`;
  try {
    const hosted = await go<{ file: string }>("StartTestHosted", base, base, 2);
    expect(hosted.file).toBeTruthy();
    expect(await devState()).toEqual({ on: false });
    await go("SetDeveloperMode", true);
    expect(await devState()).toEqual({ on: true });
    expect(
      await go<{ mode: string }>("ImportCustomerFile", hosted.file),
    ).toMatchObject({
      mode: "trial",
    });
    // The value saved before the licence file still counts.
    expect(await devState()).toEqual({ on: true });
    await openSettings();
    await expect(prefs()).toBeVisible();
    await expect(
      prefs().getByRole("switch", { name: "新手指引" }),
    ).toBeVisible();
    await expect(devSwitch()).toBeVisible();
    await expect(devSwitch()).toBeChecked();
    await devSwitch().click();
    await expect(devSwitch()).not.toBeChecked();
    expect(await devState()).toEqual({ on: false });
    await devSwitch().click();
    await expect(devSwitch()).toBeChecked();
    expect(await devState()).toEqual({ on: true });
    await page.waitForTimeout(800);
    const a11y = await new AxeBuilder({ page })
      .include(".preferences-panel")
      .analyze();
    expect(a11y.violations).toEqual([]);
    // The core hands out the prompt of the clip made earlier, and the dialog shows it.
    await openEditor();
    await clipsTab().click();
    await expect(promptButton()).toBeVisible();
    await promptButton().click();
    const dialog = promptDialog();
    await expect(dialog).toBeVisible();
    expect(
      (await dialog.locator(".dev-prompt").first().textContent())?.trim(),
    ).toBe(sentPrompt.trim());
    await page.keyboard.press("Escape");
    await expect(promptDialog()).toHaveCount(0);
  } finally {
    stub.closeAllConnections();
    await new Promise<void>((r) => stub.close(() => r()));
  }
});

test("nothing was reported to the console", async () => {
  expect(problems).toEqual([]);
});
