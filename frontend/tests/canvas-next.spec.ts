// 画布 (0.9.13) desktop QA: the stepped 文字稿 card. It lists the six 文字稿的步骤
// (写旁白, 拆成镜头, 让镜头像同一个故事, 出图, 生成片段, 拼成片) and opens only one:
// the way's own, or a done step chosen with 改. Each step has what it asks for and
// its button inside; a done step is one line. A missing 语言模型, 图片模型 or 视频模型
// is said in the main button's place with a link to that tab of 模型与连接; shots
// with pictures and no pick are named, and the shot card asks for a pick. Every
// state fits the card's default size. Fake services for the AI model, the images
// and the video; nothing real is called and nothing is billed.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { panTo } from "./pan-to";
import { clipReply, isClipRequest, requestText } from "./clip-llm";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { callsSettled, motionSettled } from "./settle";
test.describe.configure({ mode: "serial" });

const docs = path.resolve(import.meta.dirname, "../../docs");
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
/** The picture requests while they are left unanswered (null: answered at once). */
let heldImages: (() => void)[] | null = null;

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
/** The steps that are open (always one). */
const openSteps = () =>
  scriptCard()
    .locator('[data-next-progress] [data-open="true"]')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.step));
/** The names of the six steps as the card says them (without what is only for a screen reader). */
const names = () =>
  scriptCard()
    .locator(".doc-plan-name")
    .evaluateAll((els) =>
      els.map((e) =>
        [...e.childNodes]
          .filter((n) => !(n as Element).classList?.contains("sr-only"))
          .map((n) => n.textContent)
          .join("")
          .trim(),
      ),
    );
/** The card as it looks (a picture of it, for the docs; IW_SHOT_DIR sends them elsewhere to look at). */
async function shot(name: string) {
  await scriptCard().screenshot({
    path: path.join(process.env.IW_SHOT_DIR ?? docs, name),
  });
}
/** A picture only to look at (only where IW_SHOT_DIR says: a run adds nothing to the docs). */
async function peek(name: string) {
  if (process.env.IW_SHOT_DIR)
    await scriptCard().screenshot({
      path: path.join(process.env.IW_SHOT_DIR, name),
    });
}
/** Nothing of the card is cut off at its default size: not the card, not the list, not the open step. */
async function fits(label: string, soft = false) {
  const ex = soft ? expect.soft : expect;
  // The rows of the steps glide and the new body fades in after a change.
  await motionSettled(scriptCard());
  const r = await scriptCard().evaluate((el) => {
    const size = (e: Element | null) =>
      e ? [e.scrollHeight, e.clientHeight] : null;
    return {
      card: size(el.querySelector(".doc")),
      plan: size(el.querySelector(".doc-plan")),
      open: size(el.querySelector("[data-step-body]")),
      h: (el as HTMLElement).offsetHeight,
    };
  });
  ex(r.h, `${label}: the default size`).toBe(448);
  for (const [what, v] of Object.entries(r))
    if (Array.isArray(v))
      ex(v[0], `${label}: ${what} ${v}`).toBeLessThanOrEqual(v[1]);
}
const saved = () =>
  expect(page.locator(".canvas-status")).toHaveAttribute(
    "data-save-state",
    "saved",
    {
      timeout: 8000,
    },
  );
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
      if (url.startsWith("/img/v1/images/")) {
        const send = () => reply(200, { data: [{ b64_json: fixture }] });
        return void (heldImages ? heldImages.push(send) : send());
      }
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

test("an empty card opens 写旁白, and says what the card makes and that the words are read as they are", async () => {
  await openEditor();
  await page.getByRole("button", { name: "添加文字稿" }).click();
  await expect(scriptCard().locator("textarea")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(scriptCard().locator(".doc-kind")).toHaveText(
    "文字稿 · 做一段带旁白的视频",
  );
  // All six steps are listed, with their names.
  expect(await names()).toEqual([
    "写旁白",
    "拆成镜头",
    "让镜头像同一个故事",
    "出图",
    "生成片段",
    "拼成片",
  ]);
  await expect(
    scriptCard().getByRole("list", { name: "文字稿的步骤" }),
  ).toBeVisible();
  expect(await doneSteps()).toEqual([]);
  // Only 写旁白 is open: the one the way is at.
  expect(await openSteps()).toEqual(["script"]);
  await expect(step("script")).toHaveAttribute("aria-current", "step");
  await expect(step("script")).toHaveAttribute("data-state", "current");
  for (const key of ["shots", "look", "images", "clips", "film"]) {
    await expect(step(key)).toHaveAttribute("data-state", "todo");
    await expect(step(key)).toHaveAttribute("data-open", "false");
    // Not its turn yet: only the name, nothing to press, and said so to a screen reader.
    await expect(step(key).locator("button")).toHaveCount(0);
    await expect(step(key)).toContainText("还没轮到");
  }
  await expect(step("look")).toContainText("可选");
  // The words that stay on this step.
  await expect(scriptCard().locator('[data-step-note="script"]')).toHaveText(
    "这段话会一字不改地念出来",
  );
  // 写旁白 brings no new word, and with nothing to press there is no 下一步 line.
  await expect(scriptCard().locator("[data-term]")).toHaveCount(0);
  await expect(scriptCard().locator("[data-next-line]")).toHaveCount(0);
  await expect(main()).toHaveCount(1);
  await expect(main()).toHaveAttribute("data-next-main", "write");
  await expect(main()).toHaveText("写文字稿");
  await fits("an empty card");
  await shot("canvas-step-script.png");
  // The button goes to the text.
  await main().click();
  await expect(scriptCard().locator("textarea")).toBeFocused();
  // A step being written in is open, and the box fits the card.
  await fits("the text being written");
  await scriptCard().locator("textarea").fill(SCRIPT);
  await page.keyboard.press("Escape");
  await saved();
});

test("a written script is shut into one line, and 拆成镜头 is open (with no 语言模型 it points to that tab)", async () => {
  expect(await doneSteps()).toEqual(["script"]);
  expect(await openSteps()).toEqual(["shots"]);
  await expect(step("shots")).toHaveAttribute("aria-current", "step");
  await expect(step("script")).toContainText("已完成");
  // The line: the first words and how many characters.
  const chars = [...SCRIPT].length;
  await expect(step("script").locator("[data-step-summary]")).toHaveText(
    `清晨的海边，风很… · ${chars} 字`,
  );
  // 拆成镜头 shows one line of rhythm and the estimate, and 调整.
  await expect(scriptCard().locator("[data-rhythm-line]")).toHaveText(
    /^适中 · 约 \d+(～\d+)? 个镜头$/,
  );
  await expect(scriptCard().locator(".doc-pace")).toHaveCount(0);
  // The words this step brings are explained, in this step only; no estimate is made up for the split.
  await expect(scriptCard().locator("[data-term]")).toHaveCount(1);
  await expect(scriptCard().locator('[data-term="shots"]')).toContainText(
    "镜头是文字稿拆出来的一段",
  );
  await expect(scriptCard().locator('[data-term="shots"]')).toContainText(
    "镜头节奏",
  );
  await expect(scriptCard().locator("[data-next-line]")).toHaveCount(0);
  await fits("写旁白 done, 拆成镜头 open");
  await shot("canvas-step-shots.png");
  await expect(main()).toHaveAttribute("data-next-main", "model");
  await expect(main()).toHaveAttribute("data-next-model", "llm");
  await expect(main()).toHaveText("先添加一个语言模型 →");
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

test("调整 opens the shot pacing and the number of shots, and the rest of the step stays", async () => {
  const adjust = scriptCard().locator("[data-adjust]");
  await expect(adjust).toHaveAttribute("aria-expanded", "false");
  await adjust.click();
  await expect(adjust).toHaveAttribute("aria-expanded", "true");
  await expect(scriptCard().locator(".doc-pace")).toBeVisible();
  await expect(scriptCard().locator("[data-count-input]")).toBeVisible();
  await expect(main()).toHaveText("拆成镜头");
  await fits("拆成镜头 with 调整 open");
  await shot("canvas-step-adjust.png");
  await adjust.click();
  await expect(scriptCard().locator(".doc-pace")).toHaveCount(0);
});

test("splitting is the main button; the split leaves the way at 让镜头像同一个故事, open, and it says it is optional", async () => {
  await main().click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "拆成镜头" })
    .click();
  await expect(shotCards()).toHaveCount(3, { timeout: 15000 });
  expect(await doneSteps()).toEqual(["script", "shots"]);
  // The way goes on by itself: 让镜头像同一个故事 opens, 拆成镜头 is one line.
  await expect(step("look")).toHaveAttribute("aria-current", "step");
  expect(await openSteps()).toEqual(["look"]);
  await expect(step("shots").locator("[data-step-summary]")).toHaveText(
    "共 3 个镜头 · 适中",
  );
  await expect(scriptCard().locator('[data-step-note="look"]')).toHaveText(
    "可选：不填也能出图，只是前后镜头的人可能长得不一样",
  );
  // 人物与画风 and the 角色图 slot are in this step, written as they were.
  await expect(scriptCard().locator('[data-field="look"]')).toContainText(
    "二十多岁的女孩",
  );
  await expect(scriptCard().locator(".doc-slot")).toBeVisible();
  await expect(scriptCard().locator("[data-term]")).toHaveCount(1);
  await expect(scriptCard().locator('[data-term="look"]')).toContainText(
    "角色图",
  );
  // The main button is 为全部镜头出图 (or the way to the 图片模型), in this step.
  await expect(main()).toHaveAttribute("data-next-model", "image");
  // With no model there is no button to say anything about.
  await expect(scriptCard().locator("[data-next-line]")).toHaveCount(0);
  await expect(main()).toHaveText("先添加一个图片模型 →");
  await expect(
    scriptCard().locator('[data-step-body="look"] [data-next-main]'),
  ).toHaveCount(1);
  await fits("让镜头像同一个故事 open");
  await shot("canvas-step-look.png");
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
  // The 下一步 line says what the button does. This canvas has drawn nothing
  // yet, so there is no record of how long a picture takes and no time is written.
  await expect(scriptCard().locator("[data-next-line]")).toHaveText(
    "下一步：为 3 个镜头各出 2 张候选图",
  );
  await expect(
    scriptCard().locator('[data-step-body="look"] [data-next-line]'),
  ).toHaveCount(1);
  await fits("让镜头像同一个故事 with the 下一步 line");
  await shot("canvas-step-look-next.png");
});

test("改 opens one done step and shuts the one that was open; the current step comes back with its own button", async () => {
  expect(await openSteps()).toEqual(["look"]);
  // Done steps have 改; the one that is open has none; the later ones have nothing.
  await expect(step("script").locator("[data-step-toggle]")).toHaveText("改");
  await expect(step("shots").locator("[data-step-toggle]")).toHaveText("改");
  await expect(step("look").locator("[data-step-toggle]")).toHaveCount(0);
  await expect(step("images").locator("button")).toHaveCount(0);
  await step("shots").locator("[data-step-toggle]").click();
  expect(await openSteps()).toEqual(["shots"]);
  await expect(step("shots").locator("[data-step-toggle]")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(step("shots").locator("[data-step-toggle]")).toHaveText("收起");
  // The step the way is at is shut, with a way back; the button of the way is not shown.
  await expect(step("look").locator("[data-step-toggle]")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(main()).toHaveCount(0);
  // The note on words goes with the step that is open: 拆成镜头's, not 让镜头...'s.
  await expect(scriptCard().locator("[data-term]")).toHaveCount(1);
  await expect(scriptCard().locator('[data-term="shots"]')).toBeVisible();
  await expect(scriptCard().locator("[data-next-line]")).toHaveCount(0);
  await fits("拆成镜头 opened by 改");
  await shot("canvas-step-edit.png");
  // Another 改 moves the opening.
  await step("script").locator("[data-step-toggle]").click();
  expect(await openSteps()).toEqual(["script"]);
  await expect(scriptCard().locator('[data-field="text"]')).toContainText(
    "清晨的海边",
  );
  await fits("写旁白 opened by 改");
  // The current step is opened with its own button, and the choice is gone.
  await step("look").locator("[data-step-toggle]").click();
  expect(await openSteps()).toEqual(["look"]);
  await expect(step("look").locator("[data-step-toggle]")).toHaveCount(0);
  await expect(main()).toHaveText("为全部镜头出图");
  // The same 改 twice closes it again.
  await step("shots").locator("[data-step-toggle]").click();
  await step("shots").locator("[data-step-toggle]").click();
  expect(await openSteps()).toEqual(["look"]);
});

test("keyboard: Tab reaches 改 and 调整, and Enter and Space press them", async () => {
  const toggle = step("script").locator("[data-step-toggle]");
  await toggle.focus();
  await expect(toggle).toBeFocused();
  await page.keyboard.press("Enter");
  expect(await openSteps()).toEqual(["script"]);
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Space");
  expect(await openSteps()).toEqual(["look"]);
  await step("shots").locator("[data-step-toggle]").focus();
  await page.keyboard.press("Space");
  const adjust = scriptCard().locator("[data-adjust]");
  await adjust.focus();
  await page.keyboard.press("Enter");
  await expect(adjust).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Space");
  await expect(adjust).toHaveAttribute("aria-expanded", "false");
  // The next control in the order is the next step's (a step that is done).
  await adjust.focus();
  await page.keyboard.press("Tab");
  await expect(step("look").locator("[data-step-toggle]")).toBeFocused();
  await step("look").locator("[data-step-toggle]").click();
  expect(await openSteps()).toEqual(["look"]);
});

test("pictures that are not picked are named in 出图, which opens by itself; each shot asks for a pick", async () => {
  await main().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("生成 6 张图片？");
  await dialog.getByRole("button", { name: "生成" }).click();
  for (let i = 0; i < 3; i++)
    await expect(
      shotCards().nth(i).locator(".doc-thumb[aria-pressed]"),
    ).toHaveCount(2, { timeout: 30000 });
  // Once the pictures began the step is one line, and 出图 is open.
  await expect(step("look").locator("[data-step-summary]")).toContainText(
    "人物与画风已写 · 角色图 0 张",
  );
  expect(await openSteps()).toEqual(["images"]);
  await expect(main()).toHaveAttribute("data-next-main", "pick");
  await expect(main()).toHaveText("去挑图（还剩 3 个）");
  await expect(main()).toHaveClass(/ant-btn-primary/);
  const left = scriptCard().locator("[data-next-pick]");
  await expect(left).toHaveText("镜头 1、2、3 还没挑图");
  await expect(
    scriptCard().locator('[data-step-body="images"] [data-next-main]'),
  ).toHaveCount(1);
  expect(await doneSteps()).toEqual(["script", "shots", "look"]);
  await fits("出图 with shots to pick");
  await shot("canvas-step-images.png");
  // The button and the line, in the other languages: they share one row.
  const pickWords: Record<string, [string, string]> = {
    en: ["Pick images (3 left)", "Still to pick an image: shots 1, 2, 3"],
    vi: ["Đi chọn ảnh (còn 3)", "Cảnh quay 1, 2, 3 chưa chọn ảnh"],
    ja: ["画像を選ぶ（残り 3）", "ショット 1、2、3 はまだ画像を選んでいません"],
    ko: [
      "이미지 고르기 (3개 남음)",
      "샷 1, 2, 3의 이미지를 아직 고르지 않았습니다",
    ],
  };
  for (const [lang, [button, line]] of Object.entries(pickWords)) {
    await go("SetInterfaceLanguage", lang);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(main(), lang).toHaveText(button);
    await expect(left, lang).toHaveText(line);
    await fits(`shots to pick (${lang})`);
    await peek(`pick-${lang}.png`);
  }
  for (const mode of ["light", "dark"]) {
    await go("SetAppearance", mode);
    await go("SetInterfaceLanguage", "zh-CN");
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(main()).toHaveText("去挑图（还剩 3 个）");
    await peek(`pick-zh-CN-${mode}.png`);
    const r = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(r.violations, mode).toEqual([]);
  }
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
  await expect(main()).toHaveText("去挑图（还剩 2 个）");
  await expect(left).toHaveText("镜头 1、3 还没挑图");
  // The button goes to the first shot left, and only goes there.
  await panTo(main());
  await main().click();
  await expect(shotCards().nth(0)).toBeFocused();
  await expect(shotCards().nth(0).locator("[data-pick-hint]")).toHaveCount(1);
  await shotCards().nth(0).locator(".doc-thumb[aria-pressed]").nth(0).click();
  await expect(main()).toHaveText("去挑图（还剩 1 个）");
  await panTo(main());
  await main().click();
  await expect(shotCards().nth(2)).toBeFocused();
  await shotCards().nth(2).locator(".doc-thumb[aria-pressed]").nth(1).click();
  await expect(page.locator("[data-pick-hint]")).toHaveCount(0);
  await expect(left).toHaveCount(0);
  await saved();
  await backToScript();
});

test("a shot that comes to need a pick shows its 候选图, and so does one that 去挑图 or 下一个 goes to", async () => {
  const c = await go<{ id: string } & Record<string, unknown>>(
    "CreateCanvas",
    "挑图看得见",
  );
  await go("SaveCanvas", {
    ...c,
    cards: [
      {
        id: "s1",
        kind: "script",
        x: 0,
        y: 0,
        w: 380,
        h: 448,
        text: SCRIPT,
        splitAt: await go("ScriptFingerprint", SCRIPT),
      },
      ...[1, 2].map((i) => ({
        id: `h${i}`,
        kind: "shot",
        x: 440 + (i - 1) * 360,
        y: 0,
        w: 340,
        h: 600,
        scriptID: "s1",
        order: i,
        narration: `旁白${i}。`,
        visual: `画面${i}：清晨的海边，镜头缓缓推进`,
        seconds: 4,
      })),
    ],
    links: [],
    viewport: { x: 28, y: 24, k: 1 },
  });
  await page.goto(`http://wails.localhost/#/canvas/${c.id}`);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  // The two views of a shot card: 候选图, then 片段.
  const view = (i: number, n: 0 | 1) =>
    shotCards().nth(i).locator(".doc-view").nth(n);
  const shows = async (i: number, n: 0 | 1) =>
    expect(view(i, n)).toHaveAttribute("aria-pressed", "true");
  // Left on an empty 片段 before the pictures arrive.
  for (const i of [0, 1]) {
    await view(i, 1).click();
    await shows(i, 1);
  }
  await main().click();
  await page.getByRole("dialog").getByRole("button", { name: "生成" }).click();
  for (const i of [0, 1]) {
    await expect(view(i, 0)).toHaveAttribute("aria-pressed", "true", {
      timeout: 30000,
    });
    await expect(
      shotCards().nth(i).locator(".doc-thumb[aria-pressed]"),
    ).toHaveCount(2);
    await expect(shotCards().nth(i).locator("[data-pick-hint]")).toBeVisible();
  }
  // Switched to 片段 after they came: 去挑图 brings the 候选图 back, on the shot
  // it goes to and no other.
  for (const i of [0, 1]) await view(i, 1).click();
  await expect(main()).toHaveText("去挑图（还剩 2 个）");
  await main().click();
  await expect(shotCards().nth(0)).toBeFocused();
  await shows(0, 0);
  await shows(1, 1);
  // Each press counts, also a second one to the same shot.
  await view(0, 1).click();
  await shows(0, 1);
  await main().click();
  await shows(0, 0);
  // 看大图's 下一个 does the same for the shot it takes the window to.
  await shotCards()
    .nth(0)
    .getByRole("button", { name: "看大图：候选图 1" })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "用这张" }).click();
  await shows(1, 1);
  await dialog.getByRole("button", { name: "下一个：镜头 2" }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await shows(1, 0);
  await expect(shotCards().nth(1).locator("[data-pick-hint]")).toBeVisible();
  await saved();
  await openEditor();
});

test("a 视频模型 that only 一键做成视频 needs is a quiet link, and the step's own button stays the solid one", async () => {
  // A script of its own, not split yet: there are models to write and draw with,
  // none to make clips with.
  const c = await go<{ id: string } & Record<string, unknown>>(
    "CreateCanvas",
    "还缺视频模型",
  );
  await go("SaveCanvas", {
    ...c,
    cards: [
      {
        id: "s1",
        kind: "script",
        x: 0,
        y: 0,
        w: 380,
        h: 448,
        text: SCRIPT,
      },
    ],
    links: [],
    viewport: { x: 28, y: 24, k: 1 },
  });
  await page.goto(`http://wails.localhost/#/canvas/${c.id}`);
  await expect(scriptCard()).toBeVisible();
  const link = scriptCard().locator('[data-auto-model="video"]');
  await expect(link).toHaveText("先添加一个视频模型 →");
  await expect(link).toHaveClass(/is-quiet/);
  await expect(link).toHaveAttribute("href", "#/settings?tab=video");
  await expect(link).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(link).toHaveCSS("text-decoration-line", "underline");
  await expect(link).toHaveCSS("height", "24px");
  await expect(main()).toHaveAttribute("data-next-main", "split");
  await expect(main()).toHaveClass(/ant-btn-primary/);
  await fits("the quiet way to a 视频模型");
  for (const mode of ["light", "dark"]) {
    await go("SetAppearance", mode);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(link).toBeVisible();
    await link.hover();
    await expect(link).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await link.focus();
    await peek(`quiet-link-${mode}.png`);
    const r = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(r.violations, mode).toEqual([]);
  }
  await openEditor();
});

test("with every shot picked 出图 is one line and 生成片段 opens (with no 视频模型 it points to that tab)", async () => {
  await expect(step("images").locator("[data-step-summary]")).toHaveText(
    "3/3 个镜头已选好图",
  );
  expect(await openSteps()).toEqual(["clips"]);
  await expect(main()).toHaveAttribute("data-next-model", "video");
  await expect(main()).toHaveText("先添加一个视频模型 →");
  expect(await doneSteps()).toEqual(["script", "shots", "look", "images"]);
  await expect(step("clips")).toHaveAttribute("aria-current", "step");
  await fits("生成片段 open");
  await shot("canvas-step-clips.png");
  await panTo(main());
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
  // The 下一步 line of 生成片段 is the fixed saying (no number of its own).
  const line = scriptCard().locator('[data-next-line="clips"]');
  await expect(line).toContainText("每个片段通常要 3–6 分钟，几个同时生成");
  await expect(line).toContainText("一个镜头通常一两分钟");
  await expect(scriptCard().locator('[data-term="clips"]')).toContainText(
    "片段是一个镜头生成出来的一段视频",
  );
  await fits("生成片段 with the 下一步 line");
  await shot("canvas-step-clips-next.png");
});

test("clips, then 去拼成片 (在本机拼接) goes to the 成片 card the split put; a deleted one is put again", async () => {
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
  // Only the film is left: the step's own button is the solid one, and 一键做成
  // 视频 is not offered beside it.
  await expect(main()).toHaveClass(/ant-btn-primary/);
  await expect(scriptCard().locator("[data-auto-start]")).toHaveCount(0);
  expect(await openSteps()).toEqual(["film"]);
  await expect(scriptCard().locator('[data-step-note="film"]')).toHaveText(
    "在本机拼接，不调用模型",
  );
  await expect(step("clips").locator("[data-step-summary]")).toHaveText(
    "3/3 个镜头有片段",
  );
  expect(await doneSteps()).toEqual([
    "script",
    "shots",
    "look",
    "images",
    "clips",
  ]);
  await expect(step("film")).toHaveAttribute("aria-current", "step");
  await fits("拼成片 open");
  await shot("canvas-step-film.png");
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

test("a done step that is not the way's own says so and points to 更多 for another round", async () => {
  await step("images").locator("[data-step-toggle]").click();
  expect(await openSteps()).toEqual(["images"]);
  await expect(scriptCard().locator('[data-step-note="images"]')).toHaveText(
    "3/3 个镜头已选好图",
  );
  await expect(scriptCard().locator('[data-step-body="images"]')).toContainText(
    "想再来一轮或重做，用下面的“更多”",
  );
  await fits("出图 opened by 改");
  await step("images").locator("[data-step-toggle]").click();
  expect(await openSteps()).toEqual(["film"]);
});

test("a text changed after the split takes the way back to 拆成镜头, which opens by itself and says to split again", async () => {
  await step("script").locator("[data-step-toggle]").click();
  await scriptCard().getByRole("button", { name: "编辑文字稿" }).click();
  const box = scriptCard().locator("textarea");
  await box.press("Control+End");
  await box.pressSequentially("海面很静。");
  await page.keyboard.press("Escape");
  expect(await openSteps()).toEqual(["shots"]);
  await expect(scriptCard().locator("[data-step-stale]")).toHaveText(
    "旁白改过了，现在的镜头对不上，要重新拆一次",
  );
  await expect(main()).toHaveAttribute("data-next-main", "split");
  await expect(main()).toHaveText("重新拆镜头");
  expect(await doneSteps()).toEqual(["script"]);
  await expect(step("shots")).toHaveAttribute("aria-current", "step");
  await fits("the way back at 拆成镜头 (stale)");
  await shot("canvas-step-stale.png");
  // The later steps are not their turn again.
  for (const key of ["look", "images", "clips", "film"])
    await expect(step(key)).toHaveAttribute("data-state", "todo");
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
  // Back to a split that matches the text, so the steps and the button are the ones to see.
  await step("script").locator("[data-step-toggle]").click();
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
    // The three states of a step are told apart in both appearances: a check
    // with no ring, a ring in the primary colour, and a dashed ring (todo has
    // none of the others).
    const rings = await scriptCard()
      .locator(".doc-plan-no")
      .evaluateAll((els) =>
        els.map((e) => {
          const s = getComputedStyle(e);
          return `${s.borderTopStyle}/${s.borderTopWidth}/${s.backgroundColor}`;
        }),
      );
    // Done (1-5) share one look; the current one (6) differs from them.
    expect(new Set(rings.slice(0, 5)).size).toBe(1);
    expect(rings[5]).not.toBe(rings[0]);
    await shot(`canvas-step-film-${mode}.png`);
    // A step that is open and the way's own (6) after one that was chosen.
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(results.violations, mode).toEqual([]);
    // Every step open in turn, and the accessibility check of each.
    for (const key of ["script", "shots", "look", "images", "clips"]) {
      await step(key).locator("[data-step-toggle]").click();
      expect(await openSteps()).toEqual([key]);
      await fits(`${key} open (${mode})`);
      const r = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      expect(r.violations, `${mode} ${key}`).toEqual([]);
    }
  }
  await go("SetAppearance", "dark");
  const want: Record<
    string,
    { progress: string; steps: string[]; main: string; title: string }
  > = {
    en: {
      progress: "Script steps",
      title: "Script · make a video with narration",
      steps: [
        "Write the narration",
        "Split into shots",
        "Make the shots look like one story",
        "Images",
        "Make clips",
        "Put the video together",
      ],
      main: "Go make the final video",
    },
    vi: {
      progress: "Các bước của kịch bản",
      title: "Kịch bản · Làm một video có lời dẫn",
      steps: [
        "Viết lời dẫn",
        "Tách thành cảnh quay",
        "Cảnh quay như một câu chuyện",
        "Tạo ảnh",
        "Tạo clip",
        "Ghép thành video",
      ],
      main: "Đi ghép video hoàn chỉnh",
    },
    ja: {
      progress: "原稿のステップ",
      title: "原稿 · ナレーション付きの動画を作る",
      steps: [
        "ナレーションを書く",
        "ショットに分ける",
        "ショットをひとつの物語らしくする",
        "画像を作る",
        "クリップを作る",
        "動画にまとめる",
      ],
      main: "完成動画を作りに行く",
    },
    ko: {
      progress: "대본 단계",
      title: "대본 · 내레이션이 있는 영상 만들기",
      steps: [
        "내레이션 쓰기",
        "샷으로 나누기",
        "샷을 하나의 이야기처럼 만들기",
        "이미지 만들기",
        "클립 만들기",
        "영상으로 잇기",
      ],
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
    await expect(scriptCard().locator(".doc-kind")).toHaveText(w.title);
    expect(await names(), lang).toEqual(w.steps);
    await expect(main()).toHaveText(w.main);
    await shot(`canvas-step-film-${lang}.png`);
    // The words of the card, without what the script and the model wrote (in Chinese).
    const words = [
      await scriptCard().locator(".doc-kind").innerText(),
      await scriptCard().locator('[data-step-body="film"]').innerText(),
      ...(await scriptCard().locator(".doc-plan-name").allInnerTexts()),
      ...(await scriptCard().locator("[data-step-toggle]").allInnerTexts()),
      await scriptCard().locator(".doc-foot").innerText(),
    ].join("\n");
    if (lang !== "ja") expect(words, lang).not.toMatch(han);
    expect(words).not.toMatch(/canvas\.|\{[a-z]+\}/);
    // The lines of the done steps are in the language too (but for the script's own words).
    const sums = await scriptCard()
      .locator("[data-step-summary]")
      .allInnerTexts();
    for (const s of sums.slice(1))
      if (lang !== "ja") expect(s, lang).not.toMatch(han);
    // The other steps' open parts, and the check of each.
    for (const key of ["shots", "look"]) {
      await step(key).locator("[data-step-toggle]").click();
      await fits(`${key} open (${lang})`);
      const body = await scriptCard()
        .locator(`[data-step-body="${key}"]`)
        .innerText();
      expect(body).not.toMatch(/canvas\.|\{[a-z]+\}/);
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      expect(results.violations, `${lang} ${key}`).toEqual([]);
    }
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
});

test("the 下一步 line and the notes on words: the time of a picture only when there is a record, five languages, light and dark, and they fit the card", async () => {
  // The pictures drawn above are this image model's record, on this computer.
  const timing = await go<{ medianMS?: number; samples?: number }>(
    "CanvasImageTiming",
    canvasID,
  );
  expect(timing.samples ?? 0).toBeGreaterThan(0);
  expect(timing.medianMS ?? 0).toBeGreaterThan(0);
  // Another canvas: three shots, none drawn yet.
  const asset = await go<{ id: string }>("ImportImage", "镜头.png", fixture);
  const c = await go<{ id: string } & Record<string, unknown>>(
    "CreateCanvas",
    "还没出图的一天",
  );
  const shotAt = (i: number, drawn: boolean, clipped = false) => ({
    id: `h${i}`,
    kind: "shot",
    x: 460 + (i - 1) * 360,
    y: 0,
    w: 340,
    h: 520,
    scriptID: "s1",
    order: i,
    narration: `旁白${i}`,
    visual: `画面${i}：清晨的海边，镜头缓缓推进`,
    seconds: 4,
    ...(drawn ? { candidates: [asset.id], chosen: asset.id } : {}),
    ...(clipped ? { clips: [`clip-${i}`] } : {}),
  });
  // stage: "unsplit" has no shots yet, false has shots with no pictures, true has pictures, "clipped" has pictures and clips.
  const put = async (
    stage: boolean | "unsplit" | "clipped",
    linked = false,
  ) => {
    const drawn = stage === true || stage === "clipped";
    const now = await go<{ revision: number } & Record<string, unknown>>(
      "GetCanvas",
      c.id,
    );
    await go("SaveCanvas", {
      ...now,
      cards: [
        {
          id: "s1",
          kind: "script",
          x: 0,
          y: 0,
          w: 380,
          h: 448,
          text: SCRIPT,
          look: "二十多岁的女孩，白色毛衣，长发；暖色胶片感",
        },
        ...(stage === "unsplit"
          ? []
          : [1, 2, 3].map((i) => shotAt(i, drawn, stage === "clipped"))),
        // A picture of the person, linked to the script as its 角色图.
        ...(linked
          ? [
              {
                id: "i1",
                kind: "image",
                x: 0,
                y: 500,
                w: 200,
                h: 150,
                assetID: asset.id,
              },
            ]
          : []),
      ],
      links: linked
        ? [{ id: "l1", from: "i1", to: "s1", role: "character" }]
        : [],
      viewport: { x: 28, y: 24, k: 1 },
    });
  };
  const open = async () => {
    await page.goto(`http://wails.localhost/#/canvas/${c.id}`);
    await expect(page.locator(".canvas-stage")).toBeVisible();
    await callsSettled(page);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(scriptCard()).toBeVisible();
  };
  const raw = /canvas\.|\{[a-z]+\}/;
  const han = /[一-鿿]/;
  const check = async (label: string, lang: string) => {
    const words = [
      ...(await scriptCard().locator("[data-term]").allInnerTexts()),
      ...(await scriptCard().locator("[data-next-line]").allInnerTexts()),
    ].join("\n");
    expect(words, label).not.toMatch(raw);
    if (lang !== "ja" && lang !== "zh-CN")
      expect(words, label).not.toMatch(han);
    // Soft: all the languages are measured in one run.
    await fits(label, true);
    const r = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(r.violations, label).toEqual([]);
  };

  // ---- Nothing drawn: the way is at 让镜头像同一个故事, and the line has the time ----
  await put(false);
  await open();
  expect(await openSteps()).toEqual(["look"]);
  await expect(main()).toHaveAttribute("data-next-main", "draw");
  const line = scriptCard().locator('[data-next-line="images"]');
  await expect(line).toHaveText(
    /^下一步：为 3 个镜头各出 2 张候选图，每张通常约 \d+ (秒|分钟)$/,
  );
  // To 10 seconds under 90 seconds: the number is a multiple of ten.
  const said = (await line.innerText()).match(/约 (\d+) (秒|分钟)/)!;
  if (said[2] === "秒") expect(Number(said[1]) % 10).toBe(0);
  await expect(scriptCard().locator("[data-term]")).toHaveCount(1);
  await shot("canvas-step-look-timing.png");

  const nothing: Record<string, RegExp> = {
    en: /^Next: 3 shots × 2 candidate images, usually about \d+ (seconds|minutes) each$/,
    vi: /^Bước tiếp theo: 3 cảnh quay × 2 ảnh ứng viên, mỗi ảnh thường khoảng \d+ (giây|phút)$/,
    ja: /^次の操作：3 個のショット × 候補画像 2 枚（1 枚あたり通常約 \d+ (秒|分)）$/,
    ko: /^다음 단계: 샷 3개 × 후보 이미지 2장, 한 장에 보통 약 \d+(초|분)$/,
  };
  for (const mode of ["dark", "light"]) {
    await go("SetAppearance", mode);
    await go("SetInterfaceLanguage", "zh-CN");
    await open();
    await check(`look with the line (zh-CN, ${mode})`, "zh-CN");
    await shot(`canvas-step-look-next-${mode}.png`);
  }
  await go("SetAppearance", "dark");
  for (const [lang, re] of Object.entries(nothing)) {
    await go("SetInterfaceLanguage", lang);
    await open();
    await expect(scriptCard().locator("[data-next-line]"), lang).toHaveText(re);
    await shot(`canvas-step-look-next-${lang}.png`);
    await check(`look with the line (${lang})`, lang);
  }

  // ---- A 角色图 is linked: the word is known by now, its note is gone, and the step still fits ----
  await put(false, true);
  for (const lang of ["zh-CN", "en", "vi", "ja", "ko"]) {
    await go("SetInterfaceLanguage", lang);
    await open();
    expect(await openSteps(), lang).toEqual(["look"]);
    await expect(
      scriptCard().locator('[data-step-body="look"] .doc-slot-thumb'),
      lang,
    ).toHaveCount(1);
    await expect(scriptCard().locator("[data-term]"), lang).toHaveCount(0);
    await check(`look with a 角色图 (${lang})`, lang);
  }

  // ---- All drawn and picked: 生成片段 and its fixed saying ----
  await put(true);
  for (const lang of ["zh-CN", "en", "vi", "ja", "ko"]) {
    await go("SetInterfaceLanguage", lang);
    await open();
    expect(await openSteps(), lang).toEqual(["clips"]);
    await expect(
      scriptCard().locator('[data-next-line="clips"]'),
      lang,
    ).toBeVisible();
    await shot(`canvas-step-clips-next-${lang}.png`);
    await check(`clips with the line (${lang})`, lang);
  }

  // ---- 拆成镜头 and 拼成片: the line says what the button does, and never a time ----
  const says: Record<string, { split: string; film: string }> = {
    "zh-CN": {
      split: "下一步：语言模型把旁白切成镜头，每个镜头配一段画面说明",
      film: "下一步：在本机把片段拼成成片",
    },
    en: {
      split:
        "Next: The language model cuts the narration into shots and writes a visual description for each",
      film: "Next: Joins the clips into the final video on this computer",
    },
    vi: {
      split:
        "Bước tiếp theo: Mô hình ngôn ngữ tách lời dẫn thành các cảnh quay và viết một mô tả hình ảnh cho mỗi cảnh",
      film: "Bước tiếp theo: Ghép các clip thành video hoàn chỉnh ngay trên máy này",
    },
    ja: {
      split:
        "次の操作：言語モデルがナレーションをショットに分け、ショットごとに画面の説明を付けます",
      film: "次の操作：このパソコン上でクリップをつなぎ、完成動画にします",
    },
    ko: {
      split:
        "다음 단계: 언어 모델이 내레이션을 샷으로 나누고, 샷마다 화면 설명을 하나씩 붙입니다",
      film: "다음 단계: 이 컴퓨터에서 클립을 이어 붙여 완성 영상을 만듭니다",
    },
  };
  for (const [stage, key, want] of [
    ["unsplit", "split", "shots"],
    ["clipped", "film", "film"],
  ] as const) {
    await put(stage);
    for (const lang of ["zh-CN", "en", "vi", "ja", "ko"]) {
      await go("SetInterfaceLanguage", lang);
      await open();
      expect(await openSteps(), `${stage} ${lang}`).toEqual([want]);
      await expect(
        scriptCard().locator(`[data-next-line="${key}"]`),
        `${stage} ${lang}`,
      ).toHaveText(says[lang][key]);
      await expect(main(), `${stage} ${lang}`).toHaveAttribute(
        "data-next-main",
        key === "split" ? "split" : "film",
      );
      await shot(`canvas-step-${key}-next-${lang}.png`);
      await check(`${key} with the line (${lang})`, lang);
    }
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
});

test("after 停下 with pictures to pick, 继续一键做成视频 is the one solid button on the card", async () => {
  const c = await go<{ id: string } & Record<string, unknown>>(
    "CreateCanvas",
    "停下以后挑图",
  );
  await go("SaveCanvas", {
    ...c,
    cards: [
      {
        id: "s1",
        kind: "script",
        x: 0,
        y: 0,
        w: 380,
        h: 448,
        text: SCRIPT,
        splitAt: await go("ScriptFingerprint", SCRIPT),
      },
      ...[1, 2].map((i) => ({
        id: `h${i}`,
        kind: "shot",
        x: 440 + (i - 1) * 360,
        y: 0,
        w: 340,
        h: 600,
        scriptID: "s1",
        order: i,
        narration: `旁白${i}。`,
        visual: `画面${i}：清晨的海边，镜头缓缓推进`,
        seconds: 4,
      })),
    ],
    links: [],
    viewport: { x: 28, y: 24, k: 1 },
  });
  await page.goto(`http://wails.localhost/#/canvas/${c.id}`);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  heldImages = [];
  try {
    await scriptCard().locator("[data-auto-start]").click();
    await page.getByRole("dialog").locator(".ant-btn-primary").click();
    // Stopped while the pictures are being made: what was sent still comes.
    await expect.poll(() => heldImages!.length).toBeGreaterThan(0);
    await scriptCard().locator("[data-auto-stop]").click();
    await expect(scriptCard().locator("[data-auto-stopped]")).toBeVisible();
  } finally {
    const held = heldImages;
    heldImages = null;
    for (const send of held) send();
  }
  await expect(scriptCard().locator("[data-auto-wait]")).toHaveCount(0, {
    timeout: 30000,
  });
  await expect(main()).toHaveAttribute("data-next-main", "pick", {
    timeout: 30000,
  });
  const resume = scriptCard().locator("[data-auto-resume]");
  await expect(resume).toHaveClass(/ant-btn-primary/);
  await expect(main()).not.toHaveClass(/ant-btn-primary/);
  await expect(scriptCard().locator(".ant-btn-primary")).toHaveCount(1);
  await fits("stopped, with shots to pick");
  await peek("stopped-pick.png");
  // 继续 pressed where nothing can join the film and no download is offered: the
  // line gives way to words with no button, so 去挑图 is the solid one.
  await go("StartTestComponent", "");
  try {
    await resume.click();
    await expect(scriptCard().locator('[data-component="none"]')).toBeVisible();
    await expect(resume).toHaveCount(0);
    await expect(main()).toHaveClass(/ant-btn-primary/);
    await expect(scriptCard().locator(".ant-btn-primary")).toHaveCount(1);
    await motionSettled(scriptCard());
    await peek("stopped-no-component.png");
  } finally {
    await go("StopTestComponent");
  }
});

test("no errors or warnings were logged while all of this was used", async () => {
  expect(problems).toEqual([]);
});
