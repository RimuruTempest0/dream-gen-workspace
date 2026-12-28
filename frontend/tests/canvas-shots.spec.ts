// 画布 (0.9.1) desktop QA: 文字稿, 镜头 and 候选图. A script is written on the
// canvas, cut into shots by a fake AI model, a scene description is edited,
// images are drawn by a fake image service (the confirmation names the number
// of images), a candidate is chosen, and everything is still there after the
// canvas is opened again, also when the page was left while the AI model or the
// image service was still working. Five languages, 明 and 暗, and the
// accessibility check. Nothing real is called and nothing is billed.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import { addPicture } from "./picture-menu";
import { openStep } from "./script-card";
import AxeBuilder from "@axe-core/playwright";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const docs = path.resolve(import.meta.dirname, "../../docs");
const fixture = fs
  .readFileSync(path.resolve(import.meta.dirname, "fixture.png"))
  .toString("base64");
let browser: Browser, page: Page, server: http.Server, root: string;
let canvasID = "";
const problems: string[] = [];

// What the fake services were asked and how they answer.
const llmRequests: string[] = [];
const imageRequests: { prompt: string; size: string; refs: number }[] = [];
let llmDelay = 0;
let imageDelay = 0;
let imageFails = false;
/** The next this many images are refused (the others of the same request are drawn). */
let failNext = 0;
/** The 成片 card the first split put on the canvas. */
let filmID = "";

const SCRIPT =
  "清晨的海边，风很轻。她沿着沙滩慢慢走。“每一个清晨，都是重新开始的机会。”";
const SENTENCES = [
  "清晨的海边，风很轻。",
  "她沿着沙滩慢慢走。",
  "“每一个清晨，都是重新开始的机会。”",
];

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const scriptCard = () => page.locator(".canvas-card.is-script");
const shotCards = () => page.locator(".canvas-card.is-shot");
/** An action of the 文字稿 card that is under 更多 (not the main button). */
async function fromMore(name: string) {
  await scriptCard().getByRole("button", { name: "更多" }).click();
  await page.getByRole("menuitem", { name }).click();
}
// An entry of the bottom toolbar's 图片 menu (0.9.21).
const addImage = (item: string) => addPicture(page, item);
// 显示全部卡片 in the zoom group (the toolbar has no such button).
const fitAll = () =>
  page
    .getByRole("group", { name: "缩放" })
    .getByRole("button", { name: "显示全部卡片" })
    .click();
const saved = () =>
  expect(page.locator(".canvas-status")).toHaveAttribute(
    "data-save-state",
    "saved",
    {
      timeout: 8000,
    },
  );
type Stored = {
  revision: number;
  ratio: string;
  imageConnectionID?: string;
  cards: Record<string, unknown>[];
  links: { id: string; from: string; to: string; role: string }[];
};
const stored = () => go<Stored>("GetCanvas", canvasID);
async function openEditor() {
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(page.locator(".canvas-stage")).toBeVisible();
}
/**
 * From now on, the pictures that come up with the app's arrival are counted (by
 * their class: this spec has reduced motion, where the arrival is a plain fade).
 */
const countArrivals = () =>
  page.evaluate(() => {
    const w = window as unknown as Record<string, number | boolean>;
    w.__arrivals = 0;
    if (w.__countingArrivals) return;
    w.__countingArrivals = true;
    document.addEventListener(
      "animationstart",
      (e) => {
        if ((e.target as Element).classList.contains("is-arrived"))
          (w.__arrivals as number)++;
      },
      true,
    );
  });
const arrivals = () =>
  page.evaluate(() => (window as unknown as Record<string, number>).__arrivals);
async function shot(name: string) {
  await page.screenshot({
    path: path.join(process.env.IW_SHOT_DIR ?? docs, name),
  });
}

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c.toString("latin1")));
    req.on("end", () => {
      const reply = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.url?.endsWith("/models"))
        return reply(200, { data: [{ id: "qa-image" }, { id: "qa-llm" }] });
      // The AI model: cuts the script after every full stop, verbatim.
      if (req.url === "/llm/v1/messages") {
        const text = String(
          JSON.parse(Buffer.from(raw, "latin1").toString("utf8")).messages[0]
            .content,
        );
        llmRequests.push(text);
        const script = text.split("文字稿：\n")[1] ?? "";
        const parts = script.match(/[^。！？]*[。！？]”?/g) ?? [script];
        const answer = {
          look: "二十多岁的女孩，白色毛衣，长发；暖色胶片感，清晨柔光",
          shots: parts
            .filter((p) => p.trim())
            .map((p) => ({
              narration: p.trim(),
              visual: `画面：${p.trim().slice(0, 8)}，镜头缓缓推进`,
            })),
        };
        return void setTimeout(
          () =>
            reply(200, {
              content: [{ type: "text", text: JSON.stringify(answer) }],
              usage: { input_tokens: 300, output_tokens: 200 },
            }),
          llmDelay,
        );
      }
      // The image service: draws the fixture, or refuses.
      if (req.url?.startsWith("/img/v1/images/")) {
        const edit = req.url.endsWith("/edits");
        let prompt = "",
          size = "",
          refs = 0;
        if (edit) {
          refs = (raw.match(/name="image(\[\])?"/g) ?? []).length;
          prompt = /name="prompt"\r\n\r\n([\s\S]*?)\r\n--/.exec(raw)?.[1] ?? "";
          prompt = Buffer.from(prompt, "latin1").toString("utf8");
          size = /name="size"\r\n\r\n([^\r]*)/.exec(raw)?.[1] ?? "";
        } else {
          const v = JSON.parse(Buffer.from(raw, "latin1").toString("utf8"));
          prompt = v.prompt;
          size = v.size;
        }
        imageRequests.push({ prompt, size, refs });
        return void setTimeout(() => {
          if (imageFails || failNext > 0) {
            failNext = Math.max(0, failNext - 1);
            return reply(400, { error: { message: "qa image refused" } });
          }
          reply(200, { data: [{ b64_json: fixture }] });
        }, imageDelay);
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
  await go("SetAppearance", "dark");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  // The view is read right after the fit and zoom buttons here: no glide (0.9.8).
  await page.emulateMedia({ reducedMotion: "reduce" });
  page.on("console", (m) => {
    if (m.text().startsWith("You are trying to use a blocker on a POP")) return;
    if (m.type() === "error" || m.type() === "warning")
      problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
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
  const c = await go<{ id: string }>("CreateCanvas", "出海边的视频");
  canvasID = c.id;
});
test.afterAll(async () => {
  await page.emulateMedia({ reducedMotion: null }).catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await browser?.close();
  server?.closeAllConnections?.();
  await new Promise<void>((r) => server?.close(() => r()));
});

test("a new script opens for writing and typing never reaches the canvas shortcuts", async () => {
  await openEditor();
  await page.getByRole("button", { name: "添加文字稿" }).click();
  await expect(scriptCard()).toHaveCount(1);
  const box = scriptCard().locator("textarea");
  await expect(box).toBeFocused();
  await box.fill("先写点");
  // Keys that mean something on the canvas mean text here.
  await page.keyboard.press("Space");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Delete");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Control+a");
  await expect(page.locator(".canvas-stage")).not.toHaveClass(/is-space/);
  await expect(scriptCard()).toHaveCount(1);
  await box.fill(SCRIPT);
  await expect(scriptCard()).toContainText(`${[...SCRIPT].length} / 3000`);
  // Escape ends the editing and puts the keyboard back on the card.
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  await expect(scriptCard()).toBeFocused();
  // The text is the first words of the done step 写旁白, one line.
  await expect(
    scriptCard().locator('[data-step="script"] [data-step-summary]'),
  ).toContainText("清晨的海边，风很");
  await saved();
  // Typing was one undo step: the text goes, the card stays; then the card goes.
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(scriptCard()).toHaveCount(1);
  await expect(
    scriptCard().locator(".doc-body.is-empty").first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(scriptCard()).toHaveCount(0);
  await page.getByRole("button", { name: "重做" }).click();
  await page.getByRole("button", { name: "重做" }).click();
  await expect(
    scriptCard().locator('[data-step="script"] [data-step-summary]'),
  ).toContainText("清晨的海边");
  await saved();
  expect((await stored()).cards[0]).toMatchObject({
    kind: "script",
    text: SCRIPT,
  });
});

test("Enter on the card edits the text, and the screen reader hears what it is", async () => {
  await scriptCard().focus();
  await page.keyboard.press("Enter");
  await expect(scriptCard().locator("textarea")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(scriptCard()).toBeFocused();
  await expect(scriptCard()).toHaveAttribute("aria-label", /^文字稿卡片 1/);
  await openStep(scriptCard(), "script");
  await expect(
    scriptCard().getByRole("button", { name: "编辑文字稿" }),
  ).toBeVisible();
  // 改 opened it for the look; put it back (shut) so the way's own step is open again.
  await scriptCard().locator('[data-step="script"] [data-step-toggle]').click();
  await expect(
    scriptCard().locator('[data-step="shots"][data-open="true"]'),
  ).toBeVisible();
  // Nothing was changed by looking.
  await saved();
});

test("splitting asks first, runs in the program, and lands as one undoable step", async () => {
  await scriptCard().getByRole("button", { name: "拆成镜头" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("用语言模型把这段文字稿拆成镜头");
  await expect(dialog).toContainText("不生成图片");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(dialog).toBeHidden();
  expect(llmRequests).toHaveLength(0);
  llmDelay = 1500;
  await scriptCard().getByRole("button", { name: "拆成镜头" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "拆成镜头" })
    .click();
  await expect(scriptCard()).toContainText("正在拆镜头");
  // The rest of the canvas can be used meanwhile.
  await expect(page.getByRole("button", { name: "添加文字稿" })).toBeEnabled();
  await expect(shotCards()).toHaveCount(3, { timeout: 15000 });
  llmDelay = 0;
  expect(llmRequests).toHaveLength(1);
  expect(llmRequests[0]).toContain(SCRIPT);
  expect(llmRequests[0]).toContain("逐字相同");
  // The narration is the script, cut; the look is filled in.
  const narrations = await shotCards().evaluateAll((els) =>
    els.map(
      (e) =>
        e.querySelector(".doc-field-narration .doc-body")?.textContent ?? "",
    ),
  );
  expect(narrations).toEqual(SENTENCES);
  expect(narrations.join("")).toBe(SCRIPT);
  await expect(scriptCard()).toContainText("二十多岁的女孩");
  await expect(scriptCard()).toContainText("共 3 个镜头");
  await expect(shotCards().first()).toContainText("镜头 1");
  await expect(shotCards().first()).toContainText(/约 \d+ 秒/);
  await expect(shotCards().first()).toContainText("画面：清晨的海边，风很，");
  await expect(shotCards().first()).toHaveAttribute(
    "aria-label",
    /^文字稿 1 · 镜头 1 卡片/,
  );
  // The 成片 card is there from the split on, at the end of the shot row, and
  // says what is still missing.
  const film = page.locator(".canvas-card.is-film");
  await expect(film).toHaveCount(1);
  await expect(film).toContainText("0/3 个镜头有片段");
  await expect(film.locator("[data-step]")).toHaveCount(6);
  await expect(
    film.locator('[data-step="shots"][data-done="true"]'),
  ).toHaveCount(1);
  await saved();
  const split = await stored();
  type Box = { id: string; x: number; y: number; w: number };
  const shotBoxes = split.cards.filter((c) => c.kind === "shot") as Box[];
  const filmBox = split.cards.find((c) => c.kind === "film") as Box;
  expect(filmBox.x).toBe(Math.max(...shotBoxes.map((c) => c.x + c.w)) + 56);
  expect(filmBox.y).toBe(shotBoxes[0].y);
  filmID = filmBox.id;
  // One step back takes the whole split away (the 成片 card too), and forward brings it again.
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(shotCards()).toHaveCount(0);
  await expect(film).toHaveCount(0);
  await expect(scriptCard()).not.toContainText("二十多岁的女孩");
  await page.getByRole("button", { name: "重做" }).click();
  await expect(shotCards()).toHaveCount(3);
  await expect(film).toHaveCount(1);
  await saved();
  const doc = await stored();
  expect(doc.cards.filter((c) => c.kind === "shot")).toHaveLength(3);
  expect(doc.cards.filter((c) => c.kind === "film")).toHaveLength(1);
  expect(
    (doc.cards.find((c) => c.kind === "script") as { splitAt: string }).splitAt,
  ).toMatch(/^\d+:[0-9a-f]{8}$/);
  // The fingerprint the page made is the one the program makes.
  expect(await go("ScriptFingerprint", SCRIPT)).toBe(
    (doc.cards.find((c) => c.kind === "script") as { splitAt: string }).splitAt,
  );
});

test("a scene description is edited in place; an empty one is not kept", async () => {
  const second = shotCards().nth(1);
  const body = second.locator(".doc-field-visual .doc-body");
  await body.dblclick();
  const box = second.locator("textarea");
  await expect(box).toBeFocused();
  await box.fill("");
  await expect(second.getByRole("alert")).toContainText("画面说明不能为空");
  await expect(box).toHaveAttribute("aria-invalid", "true");
  // Leaving it empty puts the old text back.
  await shotCards().first().locator(".doc-head").click();
  await expect(box).toBeHidden();
  await expect(body).toContainText("画面：她沿着沙滩慢慢走");
  await body.dblclick();
  await second.locator("textarea").fill("中景，她赤脚沿着沙滩走，海浪漫过脚背");
  await page.keyboard.press("Escape");
  await expect(body).toContainText("海浪漫过脚背");
  await saved();
  const doc = await stored();
  expect(
    (doc.cards.filter((c) => c.kind === "shot")[1] as { visual: string })
      .visual,
  ).toBe("中景，她赤脚沿着沙滩走，海浪漫过脚背");
  // The edit is one undo step, and the narration cannot be edited at all.
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(body).toContainText("画面：她沿着沙滩慢慢走");
  await page.getByRole("button", { name: "重做" }).click();
  await expect(body).toContainText("海浪漫过脚背");
  await expect(
    second.locator(".doc-field-narration").getByRole("button"),
  ).toHaveCount(0);
  await saved();
});

test("drawing asks how many images, shows the wait, and offers the candidates", async () => {
  imageDelay = 4000;
  const first = shotCards().first();
  await first.getByRole("button", { name: "出图", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("生成 2 张图片？");
  await expect(dialog).toContainText("1 个镜头 × 2 张");
  await expect(dialog).toContainText("QA 图片模型");
  await dialog.getByRole("button", { name: "取消" }).click();
  expect(imageRequests).toHaveLength(0);
  await first.getByRole("button", { name: "出图", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "生成" }).click();
  await expect(first).toContainText(/生成中 · 已等待/);
  await expect(first.getByRole("button", { name: "再出 2 张" })).toBeDisabled();
  // The request is on the card, saved, before the images exist.
  await expect
    .poll(async () => {
      const card = (await stored()).cards.find(
        (c) => c.kind === "shot" && (c.order as number) === 1,
      ) as { requests?: string[] };
      return card.requests?.length ?? 0;
    })
    .toBe(1);
  await countArrivals();
  await expect(first.locator(".doc-thumb[aria-pressed]")).toHaveCount(2, {
    timeout: 20000,
  });
  // Both arrived, as every picture made here does.
  await expect.poll(arrivals).toBe(2);
  imageDelay = 0;
  expect(imageRequests).toHaveLength(2);
  // Scene description with the look, the line against text, and the canvas's size.
  expect(imageRequests[0].prompt).toBe(
    "二十多岁的女孩，白色毛衣，长发；暖色胶片感，清晨柔光\n画面：清晨的海边，风很，镜头缓缓推进\n画面里不要出现字幕、标题或任何文字。",
  );
  expect(imageRequests[0].size).toBe("1024x1792");
  // None is chosen until one is picked, and the card asks for a pick.
  const thumbs = first.locator(".doc-thumb[aria-pressed]");
  await expect(thumbs.nth(0)).toHaveAttribute("aria-pressed", "false");
  await expect(thumbs.nth(1)).toHaveAttribute("aria-pressed", "false");
  await expect(first.locator("[data-pick-hint]")).toHaveText("点一张选用");
  await expect(first.getByRole("button", { name: "再出 2 张" })).toBeEnabled();
  await thumbs.nth(1).click();
  await expect(thumbs.nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(thumbs.nth(0)).toHaveAttribute("aria-pressed", "false");
  await expect(first.locator("[data-pick-hint]")).toHaveCount(0);
  await expect(thumbs.nth(1)).toHaveAccessibleName(/候选图 2.*已挑中/);
  // The chosen one is marked in words too, and the other one steps back.
  await expect(thumbs.nth(1).locator(".doc-chosen")).toContainText("已挑中");
  await expect(thumbs.nth(0).locator(".doc-chosen")).toHaveCount(0);
  await saved();
  const shot1 = (await stored()).cards.find(
    (c) => c.kind === "shot" && (c.order as number) === 1,
  ) as { candidates: string[]; chosen: string; requests?: string[] };
  expect(shot1.candidates).toHaveLength(2);
  expect(shot1.chosen).toBe(shot1.candidates[1]);
  expect(shot1.requests).toBeUndefined();
  // The images are in the project of the canvas.
  const c = await go<{ projectID: string }>("GetCanvas", canvasID);
  const page1 = await go<{ items: { id: string; projectID: string }[] }>(
    "ListAssets",
    c.projectID,
    0,
    50,
  );
  expect(page1.items.map((a) => a.id).sort()).toEqual(
    [...shot1.candidates].sort(),
  );
});

test("a picked candidate is one undo step, and images that arrive stay when undoing", async () => {
  const first = shotCards().first();
  const thumbs = first.locator(".doc-thumb[aria-pressed]");
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(thumbs.nth(1)).toHaveAttribute("aria-pressed", "false");
  await expect(first.locator("[data-pick-hint]")).toBeVisible();
  await expect(thumbs).toHaveCount(2);
  await page.getByRole("button", { name: "重做" }).click();
  await expect(thumbs.nth(1)).toHaveAttribute("aria-pressed", "true");
  // Undo as far as it goes: the images are still on the shot.
  for (let i = 0; i < 12; i++) {
    const undo = page.getByRole("button", { name: "撤销" });
    if (await undo.isDisabled()) break;
    await undo.click();
  }
  await expect(scriptCard()).toHaveCount(0);
  for (let i = 0; i < 12; i++) {
    const redo = page.getByRole("button", { name: "重做" });
    if (await redo.isDisabled()) break;
    await redo.click();
  }
  await expect(shotCards()).toHaveCount(3);
  await expect(thumbs).toHaveCount(2);
  await expect(thumbs.nth(1)).toHaveAttribute("aria-pressed", "true");
  // Undo and redo mounted them again: nothing arrives twice.
  await expect(first.locator("img.is-arrived")).toHaveCount(0);
  await saved();
});

test("a reference image goes into the drawing, and 'all shots' names the number", async () => {
  // An image on the canvas, linked to the second shot as its reference image.
  const asset = await go<{ id: string }>("ImportImage", "参考.png", fixture);
  await addImage("从作品添加");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "选择 参考.png" })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^添加 1 张/ })
    .click();
  const image = page.locator(".canvas-card:not(.is-doc)").last();
  await image.click();
  await shotCards()
    .nth(1)
    .locator(".doc-head")
    .click({ modifiers: ["Shift"] });
  await page.getByRole("button", { name: "设为参考图" }).click();
  await expect(page.locator(".canvas-links line.is-reference")).toHaveCount(1);
  await saved();
  const doc = await stored();
  expect(doc.links).toHaveLength(1);
  expect(doc.links[0].role).toBe("reference");
  expect(asset.id).toBeTruthy();
  // The same two cards offer to take the link away again.
  await expect(page.getByRole("button", { name: "取消连线" })).toBeVisible();
  // Draw the second shot: the image goes along (an edit request).
  const second = shotCards().nth(1);
  await second.getByRole("button", { name: "出图", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "生成" }).click();
  await expect(second.locator(".doc-thumb[aria-pressed]")).toHaveCount(2, {
    timeout: 20000,
  });
  expect(imageRequests.at(-1)!.refs).toBe(1);
  expect(imageRequests.at(-1)!.prompt).toContain("海浪漫过脚背");
  // "All shots": three shots, two images each; the first dialog is cancelled.
  const before = imageRequests.length;
  await scriptCard().getByRole("button", { name: "为全部镜头出图" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("生成 6 张图片？");
  await expect(dialog).toContainText("3 个镜头 × 2 张");
  await dialog.getByRole("button", { name: "取消" }).click();
  expect(imageRequests).toHaveLength(before);
});

test("Alt-dragging an image onto a script or shot links it and the image goes back; without Alt it only moves", async () => {
  await go("ImportImage", "角色.png", fixture);
  await addImage("从作品添加");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "选择 角色.png" })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^添加 1 张/ })
    .click();
  await fitAll();
  const image = page.locator(".canvas-card:not(.is-doc)").last();
  const imageID = (await image.getAttribute("data-card"))!;
  const shot3 = shotCards().nth(2);
  const shot3ID = (await shot3.getAttribute("data-card"))!;
  const scriptID = (await scriptCard().getAttribute("data-card"))!;
  const hint = page.locator(".canvas-link-hint");
  const centre = async (card: typeof image) => {
    const b = (await card.boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const place = async () => {
    const c = (await stored()).cards.find((c) => c.id === imageID)!;
    return { x: c.x, y: c.y };
  };
  const linksBefore = (await stored()).links.length;
  await saved();
  const home = await place();
  const homeBox = (await image.boundingBox())!;
  // The Alt key itself does nothing else (no window menu).
  await page.evaluate(() => {
    const w = window as unknown as { altKeys: boolean[] };
    w.altKeys = [];
    for (const type of ["keydown", "keyup"])
      window.addEventListener(type, (e) => {
        if ((e as KeyboardEvent).key === "Alt")
          w.altKeys.push(e.defaultPrevented);
      });
  });

  // 1. Without Alt the image is only moved, and the shot says what Alt would do.
  const from = await centre(image);
  const onShot = await centre(shot3);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + onShot.x) / 2, (from.y + onShot.y) / 2, {
    steps: 4,
  });
  await page.mouse.move(onShot.x, onShot.y, { steps: 4 });
  await expect(hint).toHaveCount(1);
  await expect(hint).toContainText("按住 Alt 松开：设为参考图");
  await expect(hint).not.toHaveClass(/is-armed/);
  await page.mouse.up();
  await expect(hint).toHaveCount(0);
  await saved();
  const moved = await place();
  expect(moved).not.toEqual(home);
  expect((await stored()).links).toHaveLength(linksBefore);
  await page.getByRole("button", { name: "撤销" }).click();
  await expect.poll(place).toEqual(home);

  // 2. With Alt held at the end: the link is made and the image is where it was.
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + onShot.x) / 2, (from.y + onShot.y) / 2, {
    steps: 4,
  });
  await page.mouse.move(onShot.x, onShot.y, { steps: 4 });
  await expect(hint).not.toHaveClass(/is-armed/);
  await page.keyboard.down("Alt");
  await expect(hint).toHaveClass(/is-armed/);
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await expect(hint).toHaveCount(0);
  await expect(page.locator(".canvas-links line.is-reference")).toHaveCount(2);
  const box = (await image.boundingBox())!;
  expect(box.x).toBeCloseTo(homeBox.x, 0);
  expect(box.y).toBeCloseTo(homeBox.y, 0);
  await saved();
  let doc = await stored();
  expect(doc.links).toHaveLength(linksBefore + 1);
  expect(doc.links.at(-1)).toMatchObject({
    from: imageID,
    to: shot3ID,
    role: "reference",
  });
  expect(await place()).toEqual(home);
  // One undo step takes the link away; redo brings it.
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(page.locator(".canvas-links line.is-reference")).toHaveCount(1);
  expect(await place()).toEqual(home);
  await page.getByRole("button", { name: "重做" }).click();
  await expect(page.locator(".canvas-links line.is-reference")).toHaveCount(2);

  // 3. A script takes it as a character image, and says so while dragging.
  const onScript = await centre(scriptCard());
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + onScript.x) / 2, (from.y + onScript.y) / 2, {
    steps: 4,
  });
  await page.mouse.move(onScript.x, onScript.y, { steps: 4 });
  await expect(hint).toContainText("按住 Alt 松开：设为角色图");
  await page.keyboard.down("Alt");
  await expect(hint).toHaveClass(/is-armed/);
  await page.keyboard.up("Alt");
  await expect(hint).not.toHaveClass(/is-armed/);
  await page.keyboard.down("Alt");
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await expect(page.locator(".canvas-links line.is-character")).toHaveCount(1);
  await saved();
  doc = await stored();
  expect(doc.links.at(-1)).toMatchObject({
    from: imageID,
    to: scriptID,
    role: "character",
  });
  expect(await place()).toEqual(home);
  // Every press and release of Alt was kept from the window menu.
  expect(
    (
      await page.evaluate(
        () => (window as never as { altKeys: boolean[] }).altKeys,
      )
    ).every(Boolean),
  ).toBe(true);

  // 4. Hovering a link shows a mark to cut it; clicking it cuts the link (the
  // character link: the middle of the other one is under another card).
  const mark = page.locator(
    `.canvas-link-x[data-link="${doc.links.at(-1)!.id}"]`,
  );
  await expect(mark).toHaveCSS("opacity", "0");
  const m = (await mark.boundingBox())!;
  await page.mouse.move(m.x + m.width / 2, m.y + m.height / 2);
  await expect(mark).toHaveCSS("opacity", "1");
  await page.mouse.click(m.x + m.width / 2, m.y + m.height / 2);
  await expect(page.locator(".canvas-links line.is-character")).toHaveCount(0);
  await saved();
  expect((await stored()).links).toHaveLength(linksBefore + 1);
  // It was one step: undo brings the link back.
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(page.locator(".canvas-links line.is-character")).toHaveCount(1);
  // The button on the toolbar is still there for the two selected cards.
  await image.click();
  // (With the whole canvas in the window this card is a face: a click on its
  // top-left corner selects it either way.)
  await shot3.click({ modifiers: ["Shift"], position: { x: 20, y: 12 } });
  await expect(page.getByRole("button", { name: "取消连线" })).toBeVisible();

  // Leave the canvas as it was: the image and its links go.
  await image.click();
  await page.keyboard.press("Delete");
  await expect(page.locator(".canvas-card:not(.is-doc)")).toHaveCount(1);
  await expect(page.locator(".canvas-links line.is-reference")).toHaveCount(1);
  await expect(page.locator(".canvas-links line.is-character")).toHaveCount(0);
  await saved();
  // 0.9.15: showing every card (above) made them faces. The checks after this
  // one read full cards, so the view goes back to the script and its three
  // shots at 80%.
  const now = await stored();
  const s = now.cards.find((c) => c.kind === "script") as {
    x: number;
    y: number;
  };
  await go("SaveCanvas", {
    ...now,
    viewport: { x: 28 - s.x * 0.8, y: 24 - s.y * 0.8, k: 0.8 },
  });
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(shotCards().first()).toBeVisible();
});

test("an image service that refuses shows why, and a retry replaces the failed request", async () => {
  imageFails = true;
  const third = shotCards().nth(2);
  await third.getByRole("button", { name: "出图", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "生成" }).click();
  await expect(third).toContainText("出图失败", { timeout: 20000 });
  await expect(third).toContainText("qa image refused");
  imageFails = false;
  await third.getByRole("button", { name: "重试" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "生成" }).click();
  await expect(third.locator(".doc-thumb[aria-pressed]")).toHaveCount(2, {
    timeout: 20000,
  });
  await expect(third).not.toContainText("出图失败");
  await saved();
  const card = (await stored()).cards.find(
    (c) => c.kind === "shot" && (c.order as number) === 3,
  ) as { requests?: string[]; candidates: string[] };
  expect(card.requests).toBeUndefined();
  expect(card.candidates).toHaveLength(2);
});

test("leaving the page does not lose the images or a split that were still being made", async () => {
  // Images: the page is left while the image service is still drawing.
  imageDelay = 2500;
  const first = shotCards().first();
  await first.getByRole("button", { name: "再出 2 张" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "生成" }).click();
  await expect(first).toContainText("生成中");
  await saved();
  await page.getByRole("button", { name: "返回画布列表" }).click();
  await expect(
    page.getByRole("heading", { name: "画布", level: 1 }),
  ).toBeVisible();
  await wait(3500);
  imageDelay = 0;
  await countArrivals();
  await openEditor();
  const thumbs = shotCards().first().locator(".doc-thumb[aria-pressed]");
  await expect(thumbs).toHaveCount(4, { timeout: 15000 });
  // Made while the person was away: simply there.
  await expect(thumbs.locator("img")).toHaveCount(4);
  await page.waitForTimeout(300);
  expect(await arrivals()).toBe(0);
  await saved();
  // The chosen one is still the one that was picked (the second of the first two).
  const shot1 = (await stored()).cards.find(
    (c) => c.kind === "shot" && (c.order as number) === 1,
  ) as { candidates: string[]; chosen: string; requests?: string[] };
  expect(shot1.candidates).toHaveLength(4);
  expect(shot1.chosen).toBe(shot1.candidates[1]);
  expect(shot1.requests).toBeUndefined();

  // The split: the text is changed, the shots are marked, and a new split is
  // started and the page is left before the AI model answers.
  await openStep(scriptCard(), "script");
  await scriptCard().getByRole("button", { name: "编辑文字稿" }).click();
  const box = scriptCard().locator("textarea");
  await box.press("Control+End");
  await box.pressSequentially("海面很静。");
  await page.keyboard.press("Escape");
  await expect(shotCards().first()).toContainText("文字稿已改，旁白可能对不上");
  await expect(
    scriptCard().getByRole("button", { name: "重新拆镜头" }),
  ).toBeVisible();
  llmDelay = 2500;
  await scriptCard().getByRole("button", { name: "重新拆镜头" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("重新拆会丢掉已出的图和片段");
  await expect(dialog).toContainText("替换现有的 3 个镜头");
  await dialog.getByRole("button", { name: "拆成镜头" }).click();
  await expect(scriptCard()).toContainText("正在拆镜头");
  await saved();
  await page.getByRole("button", { name: "返回画布列表" }).click();
  await expect(
    page.getByRole("heading", { name: "画布", level: 1 }),
  ).toBeVisible();
  await wait(3500);
  llmDelay = 0;
  expect(llmRequests).toHaveLength(2);
  await openEditor();
  // The result was waiting; it is put on the canvas, replacing the old shots.
  await expect(shotCards()).toHaveCount(4, { timeout: 15000 });
  await expect(shotCards().last()).toContainText("海面很静。");
  // The 成片 card it had stays (the same one), and no second one comes.
  expect(
    (await stored()).cards.filter((c) => c.kind === "film").map((c) => c.id),
  ).toEqual([filmID]);
  await expect(shotCards().first()).not.toContainText("文字稿已改");
  // The text matches the shots again: splitting is no longer the main button.
  await expect(scriptCard().locator('[data-next-main="split"]')).toHaveCount(0);
  await expect(
    scriptCard().getByRole("button", { name: "更多" }),
  ).toBeVisible();
  await saved();
  // And it is not applied a second time on the next visit.
  await page.getByRole("button", { name: "返回画布列表" }).click();
  await openEditor();
  await expect(shotCards()).toHaveCount(4);
  expect(await go<unknown[]>("ListSplits", canvasID)).toHaveLength(0);
  // The old images are still in the works.
  const c = await go<{ projectID: string }>("GetCanvas", canvasID);
  const works = await go<{ total: number }>("ListAssets", c.projectID, 0, 50);
  expect(works.total).toBeGreaterThanOrEqual(8);
});

test("deleting a script takes its shots with it, and undo brings them all back", async () => {
  await scriptCard().locator(".doc-head").click();
  await page.keyboard.press("Delete");
  await expect(shotCards()).toHaveCount(0);
  await expect(scriptCard()).toHaveCount(0);
  await saved();
  expect((await stored()).cards.filter((c) => c.kind !== "image")).toHaveLength(
    0,
  );
  // (The toast of so large a delete has a 撤销 of its own: the toolbar's here.)
  await page
    .locator(".canvas-toolbar")
    .getByRole("button", { name: "撤销" })
    .click();
  await expect(shotCards()).toHaveCount(4);
  await expect(scriptCard()).toHaveCount(1);
  await saved();
});

test("生成设置 shows the line, changes the ratio, and is kept with the canvas", async () => {
  await page.getByRole("button", { name: "生成设置" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("图片模型")).toBeVisible();
  await expect(dialog).toContainText("QA 图片模型");
  await expect(dialog.getByLabel("画面比例")).toBeVisible();
  await expect(dialog).toContainText("画面比例改了，只影响之后出的图");
  await dialog.getByText("竖屏 9:16").click();
  await page.getByTitle("横屏 16:9").click();
  await dialog.getByRole("button", { name: "确定" }).click();
  await expect(dialog).toBeHidden();
  await saved();
  const doc = await stored();
  expect(doc.ratio).toBe("16:9");
  expect(doc.imageConnectionID).toBeTruthy();
  // The next drawing uses the wide size.
  const before = imageRequests.length;
  // (The shots of the second split have no images yet.)
  await shotCards()
    .first()
    .getByRole("button", { name: "出图", exact: true })
    .click();
  await page.getByRole("dialog").getByRole("button", { name: "生成" }).click();
  await expect.poll(() => imageRequests.length).toBe(before + 2);
  expect(imageRequests.at(-1)!.size).toBe("1792x1024");
  await expect(
    shotCards().first().locator(".doc-thumb[aria-pressed]"),
  ).toHaveCount(2, { timeout: 20000 });
  await saved();
  // Back to the tall picture for the rest.
  await page.getByRole("button", { name: "生成设置" }).click();
  await page.getByRole("dialog").getByText("横屏 16:9").click();
  await page.getByTitle("竖屏 9:16").click();
  await page.getByRole("dialog").getByRole("button", { name: "确定" }).click();
  await saved();
  expect((await stored()).ratio).toBe("9:16");
});

test("long texts stay inside their cards", async () => {
  const long = "很长的一句话，".repeat(430);
  await openStep(scriptCard(), "script");
  await scriptCard().getByRole("button", { name: "编辑文字稿" }).click();
  await scriptCard().locator("textarea").fill(long.slice(0, 2999));
  await page.keyboard.press("Escape");
  await shotCards()
    .first()
    .getByRole("button", { name: "编辑画面说明" })
    .click();
  await shotCards()
    .first()
    .locator("textarea")
    .fill("很长的画面说明".repeat(120));
  await page.keyboard.press("Escape");
  // The long text is one short line when 写旁白 is shut, and fills its box when it is open.
  await expect(
    scriptCard().locator('[data-step="script"] [data-step-summary]'),
  ).toContainText("2999 字");
  await openStep(scriptCard(), "script");
  await expect(scriptCard()).toContainText("2999 / 3000");
  // 0.9.15: no longer "show every card": that would make faces, and these checks
  // read the inside of full cards. The script and its shots are in the
  // window at 80%.
  const onCanvas = (await stored()).cards.filter(
    (c) => c.kind === "shot",
  ).length;
  expect(onCanvas).toBeGreaterThan(0);
  await expect(scriptCard()).toHaveCount(1);
  await expect(shotCards()).toHaveCount(onCanvas);
  await expect(page.locator("[data-face]")).toHaveCount(0);
  for (const sel of [".canvas-card.is-script", ".canvas-card.is-shot"]) {
    const bad = await page.locator(sel).evaluateAll((els) =>
      els.flatMap((el) => {
        const card = el.getBoundingClientRect();
        return [...el.querySelectorAll(".doc *")]
          .filter((n) => {
            const r = n.getBoundingClientRect();
            return (
              r.width > 0 &&
              (r.right > card.right + 1 ||
                r.bottom > card.bottom + 1 ||
                r.left < card.left - 1)
            );
          })
          .map((n) => n.className);
      }),
    );
    expect(bad, sel).toEqual([]);
  }
  await saved();
});

test("both appearances and the five languages, with the accessibility check", async () => {
  // Back to a normal script for the pictures.
  await openStep(scriptCard(), "script");
  await scriptCard().getByRole("button", { name: "编辑文字稿" }).click();
  await scriptCard()
    .locator("textarea")
    .fill(SCRIPT + "海面很静。");
  await page.keyboard.press("Escape");
  await shotCards()
    .first()
    .getByRole("button", { name: "编辑画面说明" })
    .click();
  await shotCards()
    .first()
    .locator("textarea")
    .fill("远景，清晨的海边，浪很小，天边泛白");
  await page.keyboard.press("Escape");
  await saved();
  // The view: the script and its first two shots at full size.
  const now = await stored();
  const s = now.cards.find((c) => c.kind === "script") as {
    x: number;
    y: number;
  };
  await go("SaveCanvas", {
    ...now,
    viewport: { x: 28 - s.x, y: 24 - s.y, k: 1 },
  });
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(shotCards().first()).toBeVisible();
  for (const mode of ["dark", "light"]) {
    await go("SetAppearance", mode);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(scriptCard()).toBeVisible();
    await expect(
      shotCards().first().locator(".doc-thumb[aria-pressed]").first(),
    ).toBeVisible();
    await page.waitForTimeout(400);
    await shot(`canvas-script-${mode}.png`);
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(results.violations, mode).toEqual([]);
  }
  await go("SetAppearance", "dark");
  const want: Record<string, { script: string; shot: RegExp; split: string }> =
    {
      en: {
        script: "Script card 1",
        shot: /^Script 1 · Shot 1 card/,
        split: "Split again",
      },
      vi: {
        script: "Thẻ kịch bản 1",
        shot: /^Kịch bản 1 · Thẻ cảnh quay 1/,
        split: "Tách",
      },
      ja: {
        script: "原稿カード 1",
        shot: /^原稿 1 · ショット 1 のカード/,
        split: "ショット",
      },
      ko: {
        script: "대본 카드 1",
        shot: /^대본 1 · 샷 1 카드/,
        split: "샷",
      },
    };
  const han = /[一-鿿]/;
  for (const [lang, w] of Object.entries(want)) {
    await go("SetInterfaceLanguage", lang);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(scriptCard()).toBeVisible();
    await expect(scriptCard()).toHaveAttribute(
      "aria-label",
      new RegExp("^" + w.script),
    );
    await expect(shotCards().first()).toHaveAttribute("aria-label", w.shot);
    const text = await page.locator(".canvas-editor").innerText();
    // Only what the customer wrote may be Chinese: the script, the look and the scene texts.
    const chrome = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          ".canvas-bar-actions *, .canvas-status *, .doc-head *, .doc-label *, .doc-foot *, .doc-stale",
        ),
      ]
        .filter((e) => e.children.length === 0)
        .map((e) => e.textContent ?? "")
        .join(" "),
    );
    // Japanese is written with Han characters too; the others must have none.
    if (lang !== "ja") expect(chrome, lang).not.toMatch(han);
    expect(text).not.toMatch(/canvas\.|\{[a-z]+\}/);
    await shot(`canvas-script-${lang}.png`);
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(results.violations, lang).toEqual([]);
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("SetAppearance", "dark");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
});

test("one image of two failing is said on the shot, and drawing again clears it", async () => {
  const fourth = shotCards().nth(3);
  failNext = 1;
  await fourth.getByRole("button", { name: "出图", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "生成" }).click();
  await expect(fourth).toContainText("有 1 张没生成成功", { timeout: 20000 });
  await expect(fourth.locator(".doc-thumb[aria-pressed]")).toHaveCount(1);
  await saved();
  let card = (await stored()).cards.find(
    (c) => c.kind === "shot" && (c.order as number) === 4,
  ) as { candidates: string[]; missed?: number; requests?: string[] };
  expect(card.candidates).toHaveLength(1);
  expect(card.missed).toBe(1);
  expect(card.requests).toBeUndefined();
  // Retrying is drawing again; the note goes with the new request.
  await fourth.getByRole("button", { name: "重试" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "生成" }).click();
  await expect(fourth.locator(".doc-thumb[aria-pressed]")).toHaveCount(3, {
    timeout: 20000,
  });
  await expect(fourth).not.toContainText("没生成成功");
  await saved();
  card = (await stored()).cards.find(
    (c) => c.kind === "shot" && (c.order as number) === 4,
  ) as { candidates: string[]; missed?: number };
  expect(card.missed).toBeUndefined();
});

test("candidates that arrive while the card shows 片段: to pick from, they are shown; with one picked, they are simply there on 画面", async () => {
  const third = shotCards().nth(2);
  const views = third.locator(".doc-views .doc-view");
  const draw = async (name: string) => {
    await third.getByRole("button", { name, exact: true }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "生成" })
      .click();
  };
  imageDelay = 2500;
  await draw("出图");
  // The waiting row has the sign every waiting place breathes, not a spinner
  // (still here: this spec has reduced motion).
  const waiting = third.locator(".doc-thumb.is-waiting");
  await expect(waiting).toContainText("生成中");
  await expect(waiting.locator("svg")).toHaveCSS("animation-name", "none");
  await expect(waiting.locator(".anticon-loading")).toHaveCount(0);
  await views.nth(1).click();
  await expect(third.locator(".doc-thumbs")).toBeHidden();
  // Two to pick from and none picked: the card comes back to them.
  await expect(views.nth(0)).toHaveAttribute("aria-pressed", "true", {
    timeout: 20000,
  });
  await expect(third.locator(".doc-thumbs img")).toHaveCount(2);
  await expect(third.locator("[data-pick-hint]")).toBeVisible();
  // One is picked: more come in behind 片段, which stays in front, and their
  // pictures are read.
  await third.locator(".doc-thumb[aria-pressed]").first().click();
  await expect(third.locator("[data-pick-hint]")).toHaveCount(0);
  await draw("再出 2 张");
  await expect(waiting).toContainText("生成中");
  await views.nth(1).click();
  await expect(third.locator(".doc-thumbs img")).toHaveCount(4, {
    timeout: 20000,
  });
  imageDelay = 0;
  await expect(third.locator(".doc-thumbs")).toBeHidden();
  await expect(views.nth(1)).toHaveAttribute("aria-pressed", "true");
  await page.evaluate(() => {
    const w = window as unknown as { __late: number };
    w.__late = 0;
    document.addEventListener(
      "animationstart",
      (e) => {
        if ((e.target as Element).closest(".doc-thumbs")) w.__late++;
      },
      true,
    );
  });
  await views.nth(0).click();
  await expect(third.locator(".doc-thumbs img").first()).toBeVisible();
  await page.waitForTimeout(300);
  expect(
    await page.evaluate(() => (window as unknown as { __late: number }).__late),
  ).toBe(0);
  await expect(
    third.locator("img.is-arrived, img.is-waited, .doc-thumbs .is-entering"),
  ).toHaveCount(0);
  await saved();
});

test("a split waits for images being made, and while it runs its shots cannot be drawn or edited", async () => {
  // The first shot in view again: reaching the fourth moved the view.
  const now = await stored();
  const s = now.cards.find((c) => c.kind === "script") as {
    x: number;
    y: number;
  };
  await go("SaveCanvas", {
    ...now,
    viewport: { x: 28 - s.x, y: 24 - s.y, k: 1 },
  });
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  const first = shotCards().first();
  imageDelay = 2500;
  await first.getByRole("button", { name: "再出 2 张" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "生成" }).click();
  await expect(first).toContainText("生成中");
  // Splitting now would replace the shots the images are for: refused, with the reason.
  const before = llmRequests.length;
  await fromMore("重新拆镜头");
  await expect(page.getByText("有 1 个镜头还在出图")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(llmRequests).toHaveLength(before);
  await expect(first.locator(".doc-thumb[aria-pressed]")).toHaveCount(4, {
    timeout: 20000,
  });
  imageDelay = 0;
  // A split that runs: the shots it will replace say so and cannot be used.
  llmDelay = 3500;
  await fromMore("重新拆镜头");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "拆成镜头" })
    .click();
  await expect(scriptCard()).toContainText("正在拆镜头");
  for (const card of [first, shotCards().nth(1)]) {
    await expect(card).toContainText("正在重新拆镜头");
    await expect(
      card.getByRole("button", { name: /^(出图|再出 2 张)$/ }),
    ).toBeDisabled();
    await expect(
      card.getByRole("button", { name: "编辑画面说明" }),
    ).toBeDisabled();
  }
  await expect(
    first.locator(".doc-thumb[aria-pressed]").first(),
  ).toBeDisabled();
  // The main button is the split that runs; the rest under 更多 cannot be used.
  await expect(scriptCard().locator('[data-next-main="busy"]')).toBeVisible();
  await scriptCard().getByRole("button", { name: "更多" }).click();
  await expect(
    page.getByRole("menuitem", { name: "为全部镜头再出一轮图" }),
  ).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  llmDelay = 0;
  // The new shots take their place and are free to use.
  await expect(shotCards().first()).not.toContainText("正在重新拆镜头", {
    timeout: 20000,
  });
  await expect(shotCards()).toHaveCount(4);
  await expect(
    shotCards().first().getByRole("button", { name: "出图", exact: true }),
  ).toBeEnabled();
  await saved();
  expect(await go<unknown[]>("ListSplits", canvasID)).toHaveLength(0);
});

test("no errors or warnings were logged while all of this was used", async () => {
  expect(problems).toEqual([]);
});
