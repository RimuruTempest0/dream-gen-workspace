// 画布 (0.9.6) desktop QA: the next step of a 文字稿 card. Its foot is one line of
// progress (文字稿 → 镜头 → 出图 → 片段 → 成片, what is done ticked) and one main
// button that changes with the state; the other actions are under 更多. A missing
// 语言模型, 图片模型 or 视频模型 is said in the main button's place with a link to
// that tab of 模型与连接; shots with pictures and no pick are named, and the shot
// card asks for a pick. Fake services for the AI model, the images and the video;
// nothing real is called and nothing is billed.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { clipReply, isClipRequest, requestText } from "./clip-llm";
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

const SCRIPT =
  "清晨的海边，风很轻。她沿着沙滩慢慢走。“每一个清晨，都是重新开始的机会。”";

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
const scriptCard = () => page.locator(".canvas-card.is-script");
const shotCards = () => page.locator(".canvas-card.is-shot");
const filmCards = () => page.locator(".canvas-card.is-film");
const main = () => scriptCard().locator("[data-next-main]");
const step = (key: string) =>
  scriptCard().locator(`[data-next-progress] [data-step="${key}"]`);
const doneSteps = () =>
  scriptCard()
    .locator('[data-next-progress] [data-done="true"]')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.step));
const saved = () =>
  expect(page.locator(".canvas-status")).toHaveText("已保存", {
    timeout: 8000,
  });
async function openEditor() {
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(page.locator(".canvas-stage")).toBeVisible();
}
/** Going to the 成片 card moves the view: back to the script, as it was. */
async function backToScript() {
  const now = await go<{
    cards: { kind: string; x: number; y: number }[];
  }>("GetCanvas", canvasID);
  const at = now.cards.find((c) => c.kind === "script")!;
  await go("SaveCanvas", {
    ...now,
    viewport: { x: 28 - at.x, y: 24 - at.y, k: 1 },
  });
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(scriptCard()).toBeVisible();
}
const tabSelected = (name: string) =>
  expect(page.getByRole("tab", { name, selected: true })).toBeVisible();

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
      if (url.endsWith("/models"))
        return reply(200, {
          data: [{ id: "qa-image" }, { id: "qa-llm" }, { id: "h3-turbo" }],
        });
      if (url === "/llm/v1/messages") {
        const text = requestText(
          JSON.parse(Buffer.from(raw, "latin1").toString("utf8")).messages[0]
            .content,
        );
        // The prompt of a clip is written by the same language model.
        if (isClipRequest(text))
          return reply(200, {
            content: [{ type: "text", text: clipReply(text) }],
            usage: { input_tokens: 900, output_tokens: 700 },
          });
        const script = text.split("文字稿：\n")[1] ?? "";
        const parts = script.match(/[^。！？]*[。！？]”?/g) ?? [script];
        return reply(200, {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                look: "二十多岁的女孩，白色毛衣，长发；暖色胶片感",
                shots: parts
                  .filter((p) => p.trim())
                  .map((p) => ({
                    narration: p.trim(),
                    visual: `画面：${p.trim().slice(0, 8)}，镜头缓缓推进`,
                  })),
              }),
            },
          ],
          usage: { input_tokens: 300, output_tokens: 200 },
        });
      }
      if (url.startsWith("/img/v1/images/"))
        return reply(200, { data: [{ b64_json: fixture }] });
      if (url.startsWith("/vid/v1")) {
        const rest = url.slice("/vid/v1".length);
        if (rest === "/videos" && req.method === "POST")
          return reply(200, { id: `vid_${Date.now()}`, status: "queued" });
        if (rest.endsWith("/content")) {
          res.writeHead(200, { "content-type": "video/mp4" });
          return void res.end(clipBytes);
        }
        if (rest.startsWith("/videos/"))
          return reply(200, {
            id: rest.slice("/videos/".length),
            status: "completed",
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
  await page.evaluate(async () => window.go!.main!.App!.ResetDesktopQA());
  // The 新手指引 has its own tests (canvas-onboarding.spec.ts); here it stays away.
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
  // No model of any kind yet: the next steps say which one to add.
  const c = await go<{ id: string }>("CreateCanvas", "出海边的视频");
  canvasID = c.id;
});
test.afterAll(async () => {
  await go("SetAppearance", "system").catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await browser?.close();
  server?.closeAllConnections?.();
  await new Promise<void>((r) => server?.close(() => r()));
});

test("a script without text says 写文字稿, and the progress starts at 文字稿", async () => {
  await openEditor();
  await page.getByRole("button", { name: "添加文字稿" }).click();
  await expect(scriptCard().locator("textarea")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(main()).toHaveCount(1);
  await expect(main()).toHaveAttribute("data-next-main", "write");
  await expect(main()).toHaveText("写文字稿");
  const labels = await scriptCard()
    .locator("[data-next-progress] [data-step]")
    .allInnerTexts();
  expect(labels).toEqual([
    "文字稿",
    "镜头",
    "统一人物",
    "出图",
    "片段",
    "成片",
  ]);
  expect(await doneSteps()).toEqual([]);
  await expect(step("script")).toHaveAttribute("aria-current", "step");
  await expect(scriptCard().getByRole("list", { name: "进度" })).toBeVisible();
  // The button goes to the text.
  await main().click();
  await expect(scriptCard().locator("textarea")).toBeFocused();
  await scriptCard().locator("textarea").fill(SCRIPT);
  await page.keyboard.press("Escape");
  await saved();
});

test("a text and no 语言模型: the main button's place says so and opens that tab", async () => {
  await expect(main()).toHaveAttribute("data-next-main", "model");
  await expect(main()).toHaveAttribute("data-next-model", "llm");
  await expect(main()).toHaveText("先添加一个语言模型 →");
  expect(await doneSteps()).toEqual(["script"]);
  await expect(step("shots")).toHaveAttribute("aria-current", "step");
  await expect(step("script")).toContainText("已完成");
  await main().click();
  await expect(page).toHaveURL(/#\/settings\?tab=llm$/);
  await tabSelected("语言模型");
  // The page asks for the tab, never a click on it.
  await expect(page.getByRole("heading", { name: "语言模型" })).toBeVisible();
  await go("SaveConnection", {
    kind: "llm",
    name: "QA 语言模型",
    baseURL: `${root}/llm/v1`,
    model: "qa-llm",
    key: "qa-llm-key",
  });
  await openEditor();
  await expect(main()).toHaveAttribute("data-next-main", "split");
  await expect(main()).toHaveText("拆成镜头");
});

test("splitting is the main button; with shots and no 图片模型 it points to that tab", async () => {
  await main().click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "拆成镜头" })
    .click();
  await expect(shotCards()).toHaveCount(3, { timeout: 15000 });
  await expect(main()).toHaveAttribute("data-next-model", "image");
  await expect(main()).toHaveText("先添加一个图片模型 →");
  expect(await doneSteps()).toEqual(["script", "shots"]);
  // 让镜头像同一个故事 is the step the split leaves it at (the button draws).
  await expect(step("look")).toHaveAttribute("aria-current", "step");
  // The other actions are under 更多, without the one the button is.
  await scriptCard().getByRole("button", { name: "更多" }).click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveText([
    "重新拆镜头",
    "为全部镜头再出一轮图",
    "为全部镜头生成片段",
    "查看成片",
  ]);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await main().click();
  await expect(page).toHaveURL(/#\/settings\?tab=image$/);
  await tabSelected("图片模型");
  await go("SaveConnection", {
    name: "QA 图片模型",
    baseURL: `${root}/img/v1`,
    model: "qa-image",
    key: "qa-img-key",
  });
  await openEditor();
  await expect(shotCards()).toHaveCount(3);
  await expect(main()).toHaveAttribute("data-next-main", "draw");
  await expect(main()).toHaveText("为全部镜头出图");
});

test("pictures that are not picked are named, and each shot asks for a pick", async () => {
  await main().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("生成 6 张图片？");
  await dialog.getByRole("button", { name: "生成" }).click();
  for (let i = 0; i < 3; i++)
    await expect(
      shotCards().nth(i).locator(".doc-thumb[aria-pressed]"),
    ).toHaveCount(2, { timeout: 30000 });
  await expect(main()).toHaveAttribute("data-next-main", "pick");
  await expect(main()).toHaveText("镜头 1、2、3 还没挑图");
  expect(await doneSteps()).toEqual(["script", "shots", "look"]);
  for (let i = 0; i < 3; i++) {
    const card = shotCards().nth(i);
    await expect(card.locator("[data-pick-hint]")).toHaveText("点一张选用");
    // Nothing is marked as chosen until one is.
    await expect(card.locator('.doc-thumb[aria-pressed="true"]')).toHaveCount(
      0,
    );
  }
  // Picking one takes the hint off that shot and the shot off the list.
  await shotCards().nth(1).locator(".doc-thumb[aria-pressed]").nth(1).click();
  await expect(shotCards().nth(1).locator("[data-pick-hint]")).toHaveCount(0);
  await expect(
    shotCards().nth(1).locator('.doc-thumb[aria-pressed="true"]'),
  ).toHaveCount(1);
  await expect(main()).toHaveText("镜头 1、3 还没挑图");
  await shotCards().nth(0).locator(".doc-thumb[aria-pressed]").nth(0).click();
  await shotCards().nth(2).locator(".doc-thumb[aria-pressed]").nth(1).click();
  await expect(page.locator("[data-pick-hint]")).toHaveCount(0);
  await saved();
});

test("with every shot picked and no 视频模型 the button points to that tab", async () => {
  await expect(main()).toHaveAttribute("data-next-model", "video");
  await expect(main()).toHaveText("先添加一个视频模型 →");
  expect(await doneSteps()).toEqual(["script", "shots", "look", "images"]);
  await expect(step("clips")).toHaveAttribute("aria-current", "step");
  await main().click();
  await expect(page).toHaveURL(/#\/settings\?tab=video$/);
  await tabSelected("视频模型");
  await go("SaveConnection", {
    kind: "video",
    name: "QA 视频模型",
    baseURL: `${root}/vid/v1`,
    model: "h3-enhanced-fast",
    key: "qa-video-key",
  });
  await openEditor();
  await expect(shotCards()).toHaveCount(3);
  await expect(main()).toHaveAttribute("data-next-main", "clips");
  await expect(main()).toHaveText("为全部镜头生成片段");
});

test("clips, then 去拼成片 goes to the 成片 card the split put; a deleted one is put again", async () => {
  // The 成片 card has been there since the split.
  await expect(filmCards()).toHaveCount(1);
  await main().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("生成 3 个片段？");
  await dialog.getByRole("button", { name: "生成" }).click();
  await expect(main()).toHaveAttribute("data-next-main", "film", {
    timeout: 40000,
  });
  await expect(main()).toHaveText("去拼成片");
  expect(await doneSteps()).toEqual([
    "script",
    "shots",
    "look",
    "images",
    "clips",
  ]);
  await expect(step("film")).toHaveAttribute("aria-current", "step");
  // The card shows the same way and makes 拼成片 its main button.
  await expect(filmCards().locator('[data-next-main="film"]')).toHaveText(
    "拼成片",
  );
  await expect(filmCards()).toContainText("3/3 个镜头有片段");
  await saved();
  // The button only takes to the card: it selects it and makes no second one.
  await main().click();
  await expect(filmCards()).toHaveCount(1);
  await expect(filmCards()).toHaveClass(/is-selected/);
  await saved();
  await backToScript();
  await expect(main()).toHaveText("去拼成片");
  // Deleted, the card is put again by the same button.
  // The button took the view to the card; the card is selected: delete it.
  await main().click();
  await expect(filmCards()).toHaveClass(/is-selected/);
  await filmCards().locator(".doc-head").click();
  await page.keyboard.press("Delete");
  await expect(filmCards()).toHaveCount(0);
  await saved();
  await backToScript();
  await main().click();
  await expect(filmCards()).toHaveCount(1);
  await saved();
  await backToScript();
});

test("a text changed after the split takes the progress back to 镜头", async () => {
  await scriptCard().getByRole("button", { name: "编辑文字稿" }).click();
  const box = scriptCard().locator("textarea");
  await box.press("Control+End");
  await box.pressSequentially("海面很静。");
  await page.keyboard.press("Escape");
  await expect(main()).toHaveAttribute("data-next-main", "split");
  await expect(main()).toHaveText("重新拆镜头");
  expect(await doneSteps()).toEqual(["script"]);
  await expect(step("shots")).toHaveAttribute("aria-current", "step");
  // 更多 keeps the rest, and 重新拆镜头 is the button now, not in the menu.
  await scriptCard().getByRole("button", { name: "更多" }).click();
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
    "为全部镜头再出一轮图",
    "为全部镜头生成片段",
    "查看成片",
  ]);
  await page.keyboard.press("Escape");
  await saved();
});

test("更多 works with the keyboard, and a press in its menu is not a press on the canvas", async () => {
  const more = scriptCard().getByRole("button", { name: "更多" });
  await more.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  const selected = await page.locator(".canvas-card.is-selected").count();
  await menu.getByRole("menuitem", { name: "为全部镜头再出一轮图" }).click();
  // Choosing it asks first; nothing was sent, and no card was selected or moved.
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("生成 6 张图片？");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(selected);
  await expect(more).toBeFocused();
});

test("both appearances and the five languages, with the accessibility check", async () => {
  // Back to a split that matches the text, so the progress and the button are the ones to see.
  await scriptCard().getByRole("button", { name: "编辑文字稿" }).click();
  await scriptCard().locator("textarea").fill(SCRIPT);
  await page.keyboard.press("Escape");
  await saved();
  for (const mode of ["dark", "light"]) {
    await go("SetAppearance", mode);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(scriptCard()).toBeVisible();
    await expect(main()).toHaveAttribute("data-next-main", "film");
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(results.violations, mode).toEqual([]);
  }
  await go("SetAppearance", "dark");
  const want: Record<
    string,
    { progress: string; steps: string[]; main: string }
  > = {
    en: {
      progress: "Progress",
      steps: ["Script", "Shots", "Same look", "Images", "Clips", "Final video"],
      main: "Go make the final video",
    },
    vi: {
      progress: "Tiến độ",
      steps: [
        "Kịch bản",
        "Cảnh quay",
        "Đồng nhất",
        "Ảnh",
        "Clip",
        "Video hoàn chỉnh",
      ],
      main: "Đi ghép video hoàn chỉnh",
    },
    ja: {
      progress: "進み具合",
      steps: ["原稿", "ショット", "統一感", "画像", "クリップ", "完成動画"],
      main: "完成動画を作りに行く",
    },
    ko: {
      progress: "진행 상황",
      steps: ["대본", "샷", "통일감", "이미지", "클립", "완성 영상"],
      main: "완성 영상 만들러 가기",
    },
  };
  const han = /[一-鿿]/;
  for (const [lang, w] of Object.entries(want)) {
    await go("SetInterfaceLanguage", lang);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(scriptCard()).toBeVisible();
    await expect(scriptCard().locator("[data-next-progress]")).toHaveAttribute(
      "aria-label",
      w.progress,
    );
    const labels = await scriptCard()
      .locator("[data-next-progress] [data-step]")
      .evaluateAll((els) =>
        els.map((e) =>
          [...e.childNodes]
            .filter((n) => !(n as Element).classList?.contains("sr-only"))
            .map((n) => n.textContent)
            .join("")
            .trim(),
        ),
      );
    expect(labels, lang).toEqual(w.steps);
    await expect(main()).toHaveText(w.main);
    const foot = await scriptCard().locator(".doc-foot").innerText();
    if (lang !== "ja") expect(foot, lang).not.toMatch(han);
    expect(foot).not.toMatch(/canvas\.|\{[a-z]+\}/);
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(results.violations, lang).toEqual([]);
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
});

test("no errors or warnings were logged while all of this was used", async () => {
  expect(problems).toEqual([]);
});
