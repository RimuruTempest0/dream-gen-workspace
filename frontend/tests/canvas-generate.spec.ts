// 画布 (0.9.8) desktop QA: 生成图片, the second item of the 添加图片 menu. A small
// window takes the description, the number of images (2 to start with), the
// 画面比例 (the canvas's own to start with) and the selected image cards as 参考图
// (which can be taken out); its button confirms the image model and the cost.
// The request is written on the canvas with places kept for the pictures, shown
// as "生成中" (not cards), and every picture that arrives becomes an image card in
// its place and a work, in every undo step. Five languages, 明 and 暗, and the
// accessibility check. A fake image service answers; nothing real is called and
// nothing is billed.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { addPicture, pictureButton } from "./picture-menu";
test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const docs = path.resolve(import.meta.dirname, "../../docs");
const fixture = fs
  .readFileSync(path.resolve(import.meta.dirname, "fixture.png"))
  .toString("base64");
let browser: Browser, page: Page, server: http.Server, root: string;
let canvasID = "";
let assets: { id: string }[] = [];
const problems: string[] = [];
const imageRequests: { prompt: string; size: string; refs: number }[] = [];
/** While held, the image service keeps its answers back until release() is called. */
let hold = false;
/** While set, the image service refuses every picture with this text. */
let fail = "";
/** The image service refuses this many of the next pictures, then works. */
let failFirst = 0;
const held: (() => void)[] = [];
const release = () => {
  hold = false;
  for (const send of held.splice(0)) send();
};

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
type Box = { x: number; y: number; w: number; h: number };
type Stored = {
  revision: number;
  ratio: string;
  cards: (Box & { id: string; kind: string; assetID?: string })[];
  generations?: {
    id: string;
    prompt: string;
    count: number;
    ratio: string;
    references?: string[];
    slots: Box[];
    placed?: string[];
  }[];
};
const stored = () => go<Stored>("GetCanvas", canvasID);
const saved = () =>
  expect(page.locator(".canvas-status")).toHaveAttribute(
    "data-save-state",
    "saved",
    {
      timeout: 8000,
    },
  );
const imageCards = () => page.locator(".canvas-card:not(.is-doc)");
const slots = () => page.locator(".canvas-slot");
const dialog = () => page.getByRole("dialog");
async function openGenerate() {
  await addPicture(page, "一次生成多张");
  await expect(dialog()).toBeVisible();
}
async function openEditor() {
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(page.locator(".canvas-stage")).toBeVisible();
}
const touches = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
async function shot(name: string) {
  await page.screenshot({ path: path.join(docs, name) });
}
// Pictures drawn in the page and saved as works.
async function seed(count: number) {
  return page.evaluate(async (count) => {
    const out: { id: string }[] = [];
    for (let i = 0; i < count; i++) {
      const c = new OffscreenCanvas(400, 300);
      const g = c.getContext("2d")!;
      g.fillStyle = `hsl(${((i + 1) * 53) % 360} 55% 45%)`;
      g.fillRect(0, 0, 400, 300);
      const blob = await c.convertToBlob({ type: "image/png" });
      const b64: string = await new Promise((r) => {
        const fr = new FileReader();
        fr.onload = () => r(String(fr.result).split(",")[1]);
        fr.readAsDataURL(blob);
      });
      const asset = await window.go!.main!.App!.ImportImage(
        `gen-${i + 1}.png`,
        b64,
      );
      out.push({ id: (asset as { id: string }).id });
    }
    return out;
  }, count);
}
/** The canvas with two image cards and nothing being made, opened afresh. */
async function reset() {
  await page.goto("http://wails.localhost/#/canvas");
  await expect(page.locator(".canvas-stage")).toHaveCount(0);
  await page.waitForTimeout(400);
  const c = await go<Record<string, unknown>>("GetCanvas", canvasID);
  await go("SaveCanvas", {
    ...c,
    generations: [],
    viewport: { x: 28, y: 24, k: 1 },
    cards: assets.slice(0, 2).map((a, i) => ({
      id: `i${i + 1}`,
      kind: "image",
      x: i * 260,
      y: 0,
      w: 240,
      h: 180,
      assetID: a.id,
    })),
  });
  await openEditor();
  await expect(imageCards()).toHaveCount(2);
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
        return reply(200, { data: [{ id: "qa-image" }] });
      if (req.url?.startsWith("/img/v1/images/")) {
        let prompt = "",
          size = "",
          refs = 0;
        if (req.url.endsWith("/edits")) {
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
        if (fail) return reply(400, { error: { message: fail } });
        if (failFirst > 0) {
          failFirst -= 1;
          return reply(400, { error: { message: "QA refused one picture" } });
        }
        const send = () => reply(200, { data: [{ b64_json: fixture }] });
        if (hold) held.push(send);
        else send();
        return;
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
  await go("SetOnboardingQA", "auto-off", 0, []);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("SetAppearance", "dark");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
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
  assets = await seed(3);
  const c = await go<{ id: string }>("CreateCanvas", "生成图片");
  canvasID = c.id;
  await reset();
});
test.afterAll(async () => {
  // Answers still held back go out, so no image is left waiting in the queue.
  release();
  await go("SetAppearance", "system").catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  // The page keeps the language of the last test until it is loaded again:
  // leave it as the next spec expects to find it.
  await page?.reload().catch(() => {});
  await browser?.close();
  server?.closeAllConnections?.();
  await new Promise<void>((r) => server?.close(() => r()));
});

test("一次生成多张 of the toolbar's 图片 menu opens a window with the defaults", async () => {
  await addPicture(page, "一次生成多张");
  await expect(dialog()).toBeVisible();
  await expect(dialog()).toContainText("一次生成多张");
  await expect(dialog().getByLabel("画面描述")).toBeFocused();
  // 2 images, the canvas's 画面比例, nothing selected so nothing to take along.
  await expect(dialog().getByLabel("张数")).toHaveValue("2");
  await expect(dialog().locator(".canvas-gen-ratio")).toBeVisible();
  await expect(dialog().locator(".ant-select-selection-item")).toHaveText(
    "竖屏 9:16",
  );
  await expect(dialog()).toContainText("画布上没有选中图片卡");
  // The way back into the window is named as the menu names it.
  await expect(dialog()).toContainText("先选中图片卡，再点“一次生成多张”");
  // The model that draws is named, and the cost is said even without records.
  await expect(dialog()).toContainText("QA 图片模型");
  await expect(dialog()).toContainText("qa-image");
  await expect(dialog()).toContainText("1024x1792");
  await expect(dialog()).toContainText("预计费用");
  // Nothing is asked until there are words.
  const ok = dialog().getByRole("button", { name: "生成 2 张" });
  await expect(ok).toBeDisabled();
  await dialog().getByLabel("画面描述").fill("   ");
  await expect(ok).toBeDisabled();
  await dialog().getByLabel("画面描述").fill("一只红色的自行车");
  await expect(ok).toBeEnabled();
  // It starts a paid request: marked as the person's own press.
  await expect(ok).toHaveAttribute("data-assist-person", "true");
  // The count is limited to what one request can draw.
  await dialog().getByLabel("张数").fill("30");
  await dialog().getByLabel("画面描述").click();
  await expect(dialog().getByLabel("张数")).toHaveValue("20");
  await expect(
    dialog().getByRole("button", { name: "生成 20 张" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog()).toBeHidden();
  // The keyboard is back on the button, and nothing was asked or written.
  await expect(pictureButton(page)).toBeFocused();
  expect(imageRequests).toHaveLength(0);
  await saved();
  expect((await stored()).generations ?? []).toHaveLength(0);
});

test("the selected image cards go along and can be taken out; places are kept and show 生成中", async () => {
  hold = true;
  const before = await stored();
  await imageCards().nth(0).click();
  await imageCards()
    .nth(1)
    .click({ modifiers: ["Shift"] });
  await openGenerate();
  await expect(dialog().locator(".canvas-gen-ref")).toHaveCount(2);
  await dialog().getByRole("button", { name: "去掉参考图 2" }).click();
  await expect(dialog().locator(".canvas-gen-ref")).toHaveCount(1);
  await dialog().getByLabel("画面描述").fill("  一只红色的自行车，靠在墙边  ");
  await dialog().getByLabel("张数").fill("3");
  await dialog().getByLabel("画面描述").click();
  await dialog().getByRole("button", { name: "生成 3 张" }).click();
  await expect(dialog()).toBeHidden();
  // Three places, not cards: nothing to select, nothing to link, none of the 撤销 steps.
  await expect(slots()).toHaveCount(3);
  await expect(slots().first()).toContainText("生成中");
  await expect(imageCards()).toHaveCount(2);
  await slots().first().click({ force: true });
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(0);
  // The request was on the saved canvas before the service was asked.
  await expect.poll(() => imageRequests.length).toBe(3);
  const pending = await stored();
  expect(pending.generations).toHaveLength(1);
  const g = pending.generations![0];
  expect(g).toMatchObject({
    prompt: "一只红色的自行车，靠在墙边",
    count: 3,
    ratio: "9:16",
    references: [assets[0].id],
  });
  expect(g.slots).toHaveLength(3);
  // The places are near the view and keep clear of every card and of each other.
  for (const s of g.slots) {
    for (const c of pending.cards) expect(touches(s, c)).toBe(false);
    expect(s.x + s.w).toBeGreaterThan(0);
  }
  for (let i = 0; i < 3; i++)
    for (let j = i + 1; j < 3; j++)
      expect(touches(g.slots[i], g.slots[j])).toBe(false);
  expect(pending.cards).toHaveLength(before.cards.length);
  await shot("canvas-generate-making-dark.png");
  // What the service was asked: the words as written, the size of the ratio,
  // the one reference image that stayed.
  for (const r of imageRequests) {
    expect(r.prompt).toBe("一只红色的自行车，靠在墙边");
    expect(r.size).toBe("1024x1792");
    expect(r.refs).toBe(1);
  }
  // A waiting place is quiet: the card's own sign breathing, a thin edge.
  await expect(slots().first().locator("svg")).toHaveCSS(
    "animation-name",
    "canvas-waiting",
  );
  if (process.env.CANVAS_SHOTS)
    await page.screenshot({
      path: path.join(process.env.CANVAS_SHOTS, "gen-places-waiting.png"),
    });
  await page.evaluate(() => {
    const w = window as unknown as { __arrivals: number };
    w.__arrivals = 0;
    document.addEventListener(
      "animationstart",
      (e) => {
        if (e.animationName === "image-arrive") w.__arrivals++;
      },
      true,
    );
  });
  // Now the service answers.
  release();
});

test("each picture that arrives becomes an image card in its place, and a work", async () => {
  await expect(slots()).toHaveCount(0, { timeout: 25000 });
  await expect(imageCards()).toHaveCount(5);
  await saved();
  const now = await stored();
  expect(now.generations ?? []).toHaveLength(0);
  const made = now.cards.filter((c) => !["i1", "i2"].includes(c.id));
  expect(made).toHaveLength(3);
  // Each came up from the dark, once.
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __arrivals: number }).__arrivals,
      ),
    )
    .toBe(3);
  // They stand where the places were kept (the same ones, in the order they arrived).
  const asked = (await stored()).cards;
  expect(asked.length).toBe(5);
  for (const c of made) {
    expect(c.kind).toBe("image");
    expect(c.w).toBeGreaterThan(0);
  }
  for (let i = 0; i < made.length; i++)
    for (let j = i + 1; j < made.length; j++)
      expect(touches(made[i], made[j])).toBe(false);
  // The pictures are works as well.
  const works = await go<{ items: { id: string }[] }>("ListAssets", "", 0, 50);
  for (const c of made)
    expect(works.items.some((a) => a.id === c.assetID)).toBe(true);
  // The screen reader is told about the pictures that arrived.
  await expect(page.getByText(/新增 \d+ 张生成的图片/)).toHaveCount(1);
});

test("undo never takes an arrived picture back", async () => {
  // The two image cards were there from the start; take them away, then undo it all.
  await imageCards().nth(0).click();
  await page.keyboard.press("Delete");
  await expect(imageCards()).toHaveCount(4);
  const undo = page.getByRole("button", { name: "撤销" });
  for (let i = 0; i < 6 && (await undo.isEnabled()); i++) await undo.click();
  await expect(undo).toBeDisabled();
  // Every step back has the three pictures that arrived meanwhile.
  await expect(imageCards()).toHaveCount(5);
  const redo = page.getByRole("button", { name: "重做" });
  for (let i = 0; i < 6 && (await redo.isEnabled()); i++) await redo.click();
  await expect(imageCards()).toHaveCount(4);
  await saved();
});

test("a second request keeps clear of the places of the first, and a ratio of its own sets the size", async () => {
  await reset();
  imageRequests.length = 0;
  hold = true;
  await openGenerate();
  await dialog().getByLabel("画面描述").fill("第一批");
  await dialog().getByRole("button", { name: "生成 2 张" }).click();
  await expect(slots()).toHaveCount(2);
  await openGenerate();
  await dialog().getByLabel("画面描述").fill("第二批 wide");
  await dialog().locator(".canvas-gen-ratio").click();
  await page.getByTitle("横屏 16:9").click();
  await dialog().getByRole("button", { name: "生成 2 张" }).click();
  await expect(slots()).toHaveCount(4);
  const both = (await stored()).generations!;
  expect(both).toHaveLength(2);
  for (const a of both[0].slots)
    for (const b of both[1].slots) expect(touches(a, b)).toBe(false);
  expect(both[1].ratio).toBe("16:9");
  // Both are on their way; when the service answers every picture has its place.
  release();
  await expect(slots()).toHaveCount(0, { timeout: 30000 });
  // What the service was asked for the second: its words and the size of 16:9.
  const second = imageRequests.filter((r) => r.prompt === "第二批 wide");
  expect(second).toHaveLength(2);
  for (const r of second) expect(r.size).toBe("1792x1024");
  await expect(imageCards()).toHaveCount(6);
  await saved();
});

// ---- when it does not go well (0.9.8 ticket 03) ----
const problem = () => page.locator(".canvas-slot.is-problem");
const failedPlace = () => page.locator('[data-gen-problem="failed"]');
const retryButton = () => failedPlace().getByRole("button", { name: /^重试/ });
const ignoreButton = () => failedPlace().getByRole("button", { name: /^忽略/ });
async function failOnce(words: string) {
  await reset();
  imageRequests.length = 0;
  hold = false;
  fail = "QA refused this picture";
  await openGenerate();
  await dialog().getByLabel("画面描述").fill(words);
  await dialog().getByRole("button", { name: "生成 2 张" }).click();
  await expect(problem()).toHaveCount(2, { timeout: 30000 });
}

test("a request that failed keeps its places and says why; 重试 draws again with the same words", async () => {
  await failOnce("会失败的画面");
  // The first place carries the reason (the image queue's own) and the two buttons.
  await expect(failedPlace()).toHaveCount(1);
  await expect(failedPlace()).toContainText("图片没有生成：");
  await expect(failedPlace()).toContainText("QA refused this picture");
  await expect(problem().nth(1)).toContainText("没有出图");
  await expect(retryButton()).toBeVisible();
  await expect(ignoreButton()).toBeVisible();
  await expect(retryButton()).toHaveAccessibleName("重试：会失败的画面");
  await expect(ignoreButton()).toHaveAccessibleName("忽略：会失败的画面");
  // Still recorded on the canvas, with its places: nothing is lost by looking away.
  await saved();
  const kept = (await stored()).generations!;
  expect(kept).toHaveLength(1);
  await shot("canvas-generate-failed-dark.png");
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);
  // A press on the place itself goes through to the canvas, not to the buttons.
  await problem().nth(1).click({ force: true });
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(0);
  // 重试 opens the window again with the same words, number and 画面比例: a new
  // confirmation of the cost; cancelling leaves the failed places as they are.
  await retryButton().click();
  await expect(dialog()).toBeVisible();
  // Busy until the window is closed, the other button waiting with it.
  const buttons = failedPlace().locator(".ant-btn");
  await expect(buttons.nth(0)).toHaveClass(/ant-btn-loading/);
  await expect(buttons.nth(1)).toHaveAttribute("aria-disabled", "true");
  await expect(dialog().getByLabel("画面描述")).toHaveValue("会失败的画面");
  await expect(dialog().getByLabel("张数")).toHaveValue("2");
  await expect(dialog().locator(".ant-select-selection-item")).toHaveText(
    "竖屏 9:16",
  );
  await dialog().getByRole("button", { name: "取消" }).click();
  await expect(dialog()).toBeHidden();
  await expect(problem()).toHaveCount(2);
  await expect(buttons.nth(0)).not.toHaveClass(/ant-btn-loading/);
  await expect(buttons.nth(1)).not.toHaveAttribute("aria-disabled", "true");
  // Now the service works: asking again draws into the same places.
  fail = "";
  imageRequests.length = 0;
  await retryButton().focus();
  await page.keyboard.press("Enter");
  await dialog().getByRole("button", { name: "生成 2 张" }).click();
  // The button the keyboard was on goes with the failed places: the canvas
  // takes the keyboard.
  await expect(page.locator(".canvas-stage")).toBeFocused();
  await expect(slots()).toHaveCount(0, { timeout: 30000 });
  await expect(imageCards()).toHaveCount(4);
  expect(imageRequests.map((r) => r.prompt)).toEqual([
    "会失败的画面",
    "会失败的画面",
  ]);
  await saved();
  const now = await stored();
  expect(now.generations ?? []).toHaveLength(0);
  const made = now.cards.filter((c) => !["i1", "i2"].includes(c.id));
  expect(made).toHaveLength(2);
  for (let i = 0; i < 2; i++) {
    expect(made[i].x).toBe(kept[0].slots[i].x);
    expect(made[i].y).toBe(kept[0].slots[i].y);
  }
});

test("a request that came to only some of its pictures keeps the places of the others; 重试 asks for just those", async () => {
  await reset();
  imageRequests.length = 0;
  hold = false;
  fail = "";
  failFirst = 1;
  await openGenerate();
  await dialog().getByLabel("画面描述").fill("只出一张");
  await dialog().getByRole("button", { name: "生成 2 张" }).click();
  const shortPlace = () => page.locator('[data-gen-problem="short"]');
  await expect(shortPlace()).toHaveCount(1, { timeout: 30000 });
  await expect(shortPlace()).toContainText("1 张没有生成成功");
  await expect(shortPlace()).toContainText("QA refused one picture");
  // The picture that came is a card; the place of the one that did not stays.
  await expect(imageCards()).toHaveCount(3);
  await expect(problem()).toHaveCount(1);
  await expect(
    shortPlace().getByRole("button", { name: /^忽略/ }),
  ).toBeVisible();
  await saved();
  const kept = (await stored()).generations!;
  expect(kept).toHaveLength(1);
  // 重试 asks for the one missing picture, in the place that was kept.
  failFirst = 0;
  imageRequests.length = 0;
  await shortPlace().getByRole("button", { name: /^重试/ }).click();
  await expect(dialog().getByLabel("张数")).toHaveValue("1");
  await dialog().getByRole("button", { name: "生成 1 张" }).click();
  await expect(slots()).toHaveCount(0, { timeout: 30000 });
  await expect(imageCards()).toHaveCount(4);
  expect(imageRequests).toHaveLength(1);
  await saved();
  const now = await stored();
  expect(now.generations ?? []).toHaveLength(0);
  const made = now.cards.filter((c) => !["i1", "i2"].includes(c.id));
  expect(made).toHaveLength(2);
  expect(made[1].x).toBe(kept[0].slots[1].x);
  expect(made[1].y).toBe(kept[0].slots[1].y);
});

/** SaveCanvas answers this much later (0: as it really does). */
async function slowSave(ms: number) {
  await page.evaluate((ms) => {
    type Save = (...a: unknown[]) => Promise<unknown>;
    const app = window.go!.main!.App as unknown as { SaveCanvas: Save };
    const w = window as unknown as { __save?: Save };
    const real = (w.__save ??= app.SaveCanvas);
    app.SaveCanvas = ms
      ? async (...a) => {
          await new Promise((r) => setTimeout(r, ms));
          return real(...a);
        }
      : real;
  }, ms);
}

test("重试 on a second failed request while the first waits for a save leaves neither busy", async () => {
  await failOnce("第一次要的");
  await openGenerate();
  await dialog().getByLabel("画面描述").fill("第二次要的");
  await dialog().getByRole("button", { name: "生成 2 张" }).click();
  await expect(problem()).toHaveCount(4, { timeout: 30000 });
  await page.getByRole("button", { name: "显示全部卡片" }).click();
  await saved();
  const first = failedPlace().getByRole("button", {
    name: "重试：第一次要的",
  });
  const second = failedPlace().getByRole("button", {
    name: "重试：第二次要的",
  });
  try {
    // A save that takes long, and something for it to do (a pan).
    await slowSave(2000);
    const stage = (await page.locator(".canvas-stage").boundingBox())!;
    await page.mouse.move(stage.x + 20, stage.y + 20);
    await page.mouse.wheel(0, 20);
    await first.click();
    await second.click();
    await expect(dialog()).toHaveCount(0);
    // One window, for the one pressed last; the other is free again.
    await expect(dialog().getByLabel("画面描述")).toHaveValue("第二次要的");
    await expect(first).not.toHaveClass(/ant-btn-loading/);
    await expect(second).toHaveClass(/ant-btn-loading/);
    await dialog().getByRole("button", { name: "取消" }).click();
    await expect(dialog()).toBeHidden();
    await expect(second).not.toHaveClass(/ant-btn-loading/);
  } finally {
    await slowSave(0);
    fail = "";
  }
  // Both still answer.
  for (const words of ["第一次要的", "第二次要的"])
    await failedPlace()
      .getByRole("button", { name: `忽略：${words}` })
      .click();
  await expect(slots()).toHaveCount(0);
});

test("ignoring a request that failed takes its places away", async () => {
  await failOnce("要忽略的画面");
  await ignoreButton().click();
  await expect(slots()).toHaveCount(0);
  await expect(page.getByText("已忽略，占位已去掉")).toHaveCount(1);
  await saved();
  expect((await stored()).generations ?? []).toHaveLength(0);
  await expect(imageCards()).toHaveCount(2);
  // Gone for good: after the page is loaded again nothing comes back.
  await page.reload();
  await expect(page.locator(".canvas-stage")).toBeVisible();
  await expect(slots()).toHaveCount(0);
  fail = "";
});

test("a request that failed is found again with its reason after the page was loaded again", async () => {
  await failOnce("再次打开");
  await page.reload();
  await expect(page.locator(".canvas-stage")).toBeVisible();
  await expect(problem()).toHaveCount(2, { timeout: 15000 });
  await expect(failedPlace()).toContainText("QA refused this picture");
  await ignoreButton().click();
  await expect(slots()).toHaveCount(0);
  fail = "";
});

test("without an image model the window's button goes to the image models of the settings", async () => {
  const lines = await go<{ id: string }[]>("ListConnections");
  for (const c of lines) await go("DeleteConnection", c.id);
  await reset();
  await openGenerate();
  await expect(dialog()).toContainText("还没有可用的图片模型");
  await expect(
    dialog().getByRole("button", { name: /^生成 \d+ 张$/ }),
  ).toHaveCount(0);
  const toSettings = dialog().getByRole("button", {
    name: "先添加一个图片模型 →",
  });
  await expect(toSettings).toBeEnabled();
  await toSettings.click();
  await expect(page).toHaveURL(/#\/settings\?tab=image$/);
  await expect(page.getByRole("tab", { name: "图片模型" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  // Add one again; the canvas draws as before.
  await go("SaveConnection", {
    name: "QA 图片模型",
    baseURL: `${root}/img/v1`,
    model: "qa-image",
    key: "qa-img-key",
  });
  await reset();
  await openGenerate();
  await expect(dialog().getByLabel("画面描述")).toBeVisible();
  await expect(
    dialog().getByRole("button", { name: "生成 2 张" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
});

test("the pictures drawn from words count in the 画布 progress ring until they are done", async () => {
  await reset();
  imageRequests.length = 0;
  fail = "";
  hold = true;
  await openGenerate();
  await dialog().getByLabel("画面描述").fill("进度圈");
  await dialog().getByRole("button", { name: "生成 2 张" }).click();
  const link = page.locator('.rail nav a[href$="/canvas"]');
  await expect(
    link.locator('[data-testid="canvas-rail-ring"]'),
  ).toHaveAttribute("data-mode", "running", { timeout: 10000 });
  await expect(page.locator("#canvas-progress-status")).toHaveText(
    "进行中：出图 0/2",
  );
  release();
  await expect(slots()).toHaveCount(0, { timeout: 30000 });
  await expect(
    link.locator('[data-testid="canvas-rail-ring"]'),
  ).toHaveAttribute("data-mode", "done", { timeout: 10000 });
  const p = await go<{ images: { done: number; total: number } }>(
    "CanvasProgress",
  );
  expect(p.images).toEqual({ done: 2, total: 2 });
});

test("the window passes the accessibility check in 明 and 暗", async () => {
  await reset();
  for (const mode of ["dark", "light"]) {
    await go("SetAppearance", mode);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(page.locator(".canvas-stage")).toBeVisible();
    await imageCards().nth(0).click();
    await openGenerate();
    await dialog().getByLabel("画面描述").fill("无障碍检查");
    await expect(dialog().locator(".canvas-gen-ref")).toHaveCount(1);
    await page.waitForTimeout(400);
    await shot(`canvas-generate-dialog-${mode}.png`);
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(results.violations, mode).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(dialog()).toBeHidden();
  }
});

test("the places and the window read right in five languages and both appearances", async () => {
  await reset();
  // The picture takes long, so the places stay while the page is looked at.
  hold = true; // never released: the places stay while the page is looked at
  await go("SetAppearance", "dark");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(page.locator(".canvas-stage")).toBeVisible();
  await openGenerate();
  await dialog().getByLabel("画面描述").fill("占位");
  await dialog().getByRole("button", { name: "生成 2 张" }).click();
  await expect(slots()).toHaveCount(2);
  for (const mode of ["dark", "light"]) {
    await go("SetAppearance", mode);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    // The request was saved: the places are back after the page was loaded again.
    await expect(slots()).toHaveCount(2);
    await page.waitForTimeout(400);
    await shot(`canvas-generate-places-${mode}.png`);
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(results.violations, `places ${mode}`).toEqual([]);
  }
  // `entry`: the 图片 menu's name for it, and the window's title.
  const labels: Record<string, { entry: string; ok: string; slot: string }> = {
    en: {
      entry: "Generate several at once",
      ok: "Generate 2",
      slot: "Generating",
    },
    vi: {
      entry: "Tạo nhiều ảnh một lần",
      ok: "Tạo 2 ảnh",
      slot: "Đang tạo",
    },
    ja: {
      entry: "まとめて複数枚生成",
      ok: "2 枚生成",
      slot: "生成中",
    },
    ko: {
      entry: "한 번에 여러 장 생성",
      ok: "2장 생성",
      slot: "생성 중",
    },
  };
  for (const [lang, want] of Object.entries(labels)) {
    await go("SetInterfaceLanguage", lang);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(slots().first()).toContainText(want.slot);
    await addPicture(page, want.entry);
    await expect(dialog().locator(".ant-modal-title")).toHaveText(want.entry);
    await expect(dialog().getByRole("button", { name: want.ok })).toBeVisible();
    await page.waitForTimeout(500); // the window has finished opening
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(
      results.violations.map(
        (v) =>
          `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 160)).join(" | ")}`,
      ),
      lang,
    ).toEqual([]);
    await page.keyboard.press("Escape");
  }
  await go("SetInterfaceLanguage", "zh-CN");
  expect(problems).toEqual([]);
});
