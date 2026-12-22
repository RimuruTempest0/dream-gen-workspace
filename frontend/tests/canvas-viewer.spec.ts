// 画布 (0.9.16) desktop QA: 看大图 and 保存到电脑 for an image card and for a
// shot's 候选图, from the selection bar and from each candidate, by mouse and by
// keyboard, in five languages, 明 and 暗. Nothing real is called or billed.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import fs from "node:fs";
import path from "node:path";

test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
let browser: Browser;
let page: Page;
let canvasID = "";
let output = "";
/** Imported pictures: 300 × 200, 180 × 320 and 270 × 480, with their bytes. */
let assets: { id: string; b64: string }[] = [];
const problems: string[] = [];

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}

async function seed(sizes: [number, number][]) {
  return page.evaluate(async (sizes) => {
    const out: { id: string; b64: string }[] = [];
    for (const [i, [w, h]] of sizes.entries()) {
      const c = new OffscreenCanvas(w, h);
      const g = c.getContext("2d")!;
      g.fillStyle = `hsl(${(i * 97) % 360} 55% 45%)`;
      g.fillRect(0, 0, w, h);
      const blob = await c.convertToBlob({ type: "image/png" });
      const b64: string = await new Promise((r) => {
        const fr = new FileReader();
        fr.onload = () => r(String(fr.result).split(",")[1]);
        fr.readAsDataURL(blob);
      });
      const asset = await window.go!.main!.App!.ImportImage(
        `viewer-qa-${i + 1}.png`,
        b64,
      );
      out.push({ id: (asset as { id: string }).id, b64 });
    }
    return out;
  }, sizes);
}

const shot = (id: string, order: number, x: number, patch: object) => ({
  id,
  kind: "shot",
  x,
  y: 20,
  w: 340,
  h: 600,
  scriptID: "script-1",
  order,
  narration: "清晨的海边，风很轻。",
  visual: "她沿着沙滩慢慢走",
  seconds: 5,
  ...patch,
});

async function open() {
  await page.goto(`${new URL(page.url()).origin}/#/canvas/${canvasID}`);
  await page.reload();
  await expect(page.locator(".canvas-card")).toHaveCount(4);
}

const bar = () => page.locator(".canvas-selection-bar");
const dialog = () => page.getByRole("dialog");
const imageCard = () => page.locator('[data-card="img-1"]');
const shotCard = () => page.locator('[data-card="shot-1"]');
const thumb = (i: number) => shotCard().locator(".doc-thumb").nth(i);
const viewButton = (i: number) => shotCard().locator(".doc-view-large").nth(i);
const inDialog = () =>
  page.evaluate(() => !!document.activeElement?.closest(".ant-modal-wrap"));
const closed = () => expect(page.locator(".ant-modal-wrap")).toHaveCount(0);
type Stored = { cards: { id: string; chosen?: string }[] };
const chosen = async () =>
  (await go<Stored>("GetCanvas", canvasID)).cards.find((c) => c.id === "shot-1")
    ?.chosen ?? "";

test.beforeAll(async () => {
  output = fs.mkdtempSync(
    path.resolve(import.meta.dirname, "../../.tools/qa-viewer-"),
  );
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts()[0].pages()[0];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console: ${m.text()}`);
  });
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("ResetDesktopQA");
  await go("SetOnboardingQA", "auto-off", 0, []);
  await go("SetAppearance", "dark");
  await go("SetInterfaceLanguage", "zh-CN");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  assets = await seed([
    [300, 200],
    [180, 320],
    [270, 480],
  ]);
  const created = await go<{ id: string; revision: number }>(
    "CreateCanvas",
    "Viewer QA",
  );
  canvasID = created.id;
  await go("SaveCanvas", {
    id: canvasID,
    name: "Viewer QA",
    revision: created.revision,
    ratio: "9:16",
    viewport: { x: 30, y: 90, k: 0.8 },
    cards: [
      {
        id: "img-1",
        kind: "image",
        x: 20,
        y: 40,
        w: 220,
        h: 147,
        assetID: assets[0].id,
      },
      {
        id: "script-1",
        kind: "script",
        x: 20,
        y: 260,
        w: 220,
        h: 260,
        text: "清晨的海边，风很轻。",
      },
      shot("shot-1", 1, 270, { candidates: [assets[1].id, assets[2].id] }),
      // Its pictures failed: there is nothing of it to view.
      shot("shot-2", 2, 640, { missed: 2 }),
    ],
    links: [],
  });
  await open();
});

test.afterAll(async () => {
  await page.emulateMedia({ reducedMotion: null }).catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await browser?.close();
  if (output) fs.rmSync(output, { recursive: true, force: true });
  expect(problems).toEqual([]);
});

test("an image card is viewed large from the bar and focus comes back", async () => {
  await imageCard().click();
  const view = bar().getByRole("button", { name: "看大图", exact: true });
  await expect(view).toHaveText("看大图");
  await expect(
    bar().getByRole("button", { name: "保存到电脑", exact: true }),
  ).toHaveText("保存到电脑");
  await view.click();
  await expect(dialog()).toContainText("原图 300 × 200 像素");
  // One picture: nothing to walk through and nothing to choose.
  await expect(dialog().getByRole("button", { name: "下一张" })).toHaveCount(0);
  await expect(dialog().getByRole("button", { name: "用这张" })).toHaveCount(0);
  // Whole inside the window.
  const box = (await dialog().locator("img").boundingBox())!;
  const height = await page.evaluate(() => window.innerHeight);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(height);
  await page.locator(".ant-modal-close").click();
  await closed();
  await expect(view).toBeFocused();
  // By keyboard, closed with Esc; the canvas keys stay out of the window.
  await page.keyboard.press("Enter");
  await expect(dialog()).toBeVisible();
  await expect.poll(inDialog).toBe(true);
  await page.keyboard.press("Delete");
  await page.keyboard.press("Escape");
  await closed();
  await expect(view).toBeFocused();
  await expect(imageCard()).toHaveCount(1);
});

test("保存到电脑 writes the picture where the customer says, and nowhere else", async () => {
  const save = bar().getByRole("button", { name: "保存到电脑", exact: true });
  await page.evaluate(() => {
    (window as any).pickerBefore = window.go!.main!.App!.ChooseExportPath;
    window.go!.main!.App!.ChooseExportPath = async () => "";
  });
  await save.click();
  await expect(save).toBeEnabled();
  expect(fs.readdirSync(output)).toEqual([]);
  const file = path.join(output, "one.png");
  await page.evaluate((p) => {
    window.go!.main!.App!.ChooseExportPath = async () => p;
  }, file);
  await save.click();
  await expect(page.getByText("图片已保存", { exact: true })).toBeVisible();
  expect(fs.readFileSync(file).toString("base64")).toBe(assets[0].b64);
  expect(fs.readdirSync(output)).toEqual(["one.png"]);
});

test("a candidate is viewed without being chosen, and chosen in the window as one undo step", async () => {
  await viewButton(1).click();
  await expect(dialog()).toContainText("镜头 1（2 / 2）");
  await expect(dialog()).toContainText("原图 270 × 480 像素");
  await expect(thumb(1)).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("ArrowLeft");
  await expect(dialog()).toContainText("镜头 1（1 / 2）");
  await expect(dialog()).toContainText("原图 180 × 320 像素");
  // 保存到电脑 in the window saves the picture that is shown.
  const file = path.join(output, "two.png");
  await page.evaluate((p) => {
    window.go!.main!.App!.ChooseExportPath = async () => p;
  }, file);
  await dialog().getByRole("button", { name: "保存到电脑" }).click();
  await expect.poll(() => fs.existsSync(file)).toBe(true);
  expect(fs.readFileSync(file).toString("base64")).toBe(assets[1].b64);
  await page.evaluate(() => {
    window.go!.main!.App!.ChooseExportPath = (window as any).pickerBefore;
  });
  await dialog().getByRole("button", { name: "用这张" }).click();
  const done = dialog().getByRole("button", { name: "已挑中" });
  await expect(done).toHaveAttribute("aria-disabled", "true");
  await expect(done).toBeFocused();
  await page.keyboard.press("Escape");
  await closed();
  await expect(viewButton(1)).toBeFocused();
  await expect(thumb(0)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(chosen).toBe(assets[1].id);
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(thumb(0)).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("button", { name: "撤销" })).toBeDisabled();
  // A single click on the candidate still chooses it.
  await thumb(1).click();
  await expect(thumb(1)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(chosen).toBe(assets[2].id);
});

test("the keyboard reaches a candidate's 看大图 and stays in the window", async () => {
  await shotCard().focus();
  await thumb(0).focus();
  await page.keyboard.press("Tab");
  await expect(viewButton(0)).toBeFocused();
  await expect(viewButton(0)).toHaveAccessibleName("看大图：候选图 1");
  await page.keyboard.press("Enter");
  await expect(dialog()).toContainText("镜头 1（1 / 2）");
  await expect.poll(inDialog).toBe(true);
  // Going to the last one greys 下一张: the keyboard moves to 上一张.
  await dialog().getByRole("button", { name: "下一张" }).focus();
  await page.keyboard.press("Enter");
  await expect(dialog().getByRole("button", { name: "上一张" })).toBeFocused();
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press("Tab");
    expect(await inDialog()).toBe(true);
  }
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("Shift+Tab");
    expect(await inDialog()).toBe(true);
  }
  await page.keyboard.press("Escape");
  await closed();
  await expect(viewButton(0)).toBeFocused();
});

test("a shot with no finished picture says so instead of opening", async () => {
  await page.locator('[data-card="shot-2"] .doc-head').click();
  const view = bar().getByRole("button", { name: "看大图", exact: true });
  await expect(view).toHaveAttribute("aria-disabled", "true");
  await expect(view).toHaveAccessibleDescription(/这个镜头还没有画好的图片/);
  await view.focus();
  await expect(page.getByRole("tooltip")).toContainText(
    "这个镜头还没有画好的图片",
  );
  await page.keyboard.press("Enter");
  await expect(dialog()).toHaveCount(0);
  await expect(bar().getByRole("button", { name: "保存到电脑" })).toHaveCount(
    0,
  );
  await expect(
    page.locator('[data-card="shot-2"] .doc-view-large'),
  ).toHaveCount(0);
});

test("five languages fit, and light and dark pass axe", async () => {
  const langs = [
    ["en", "View large"],
    ["vi", "Xem ảnh lớn"],
    ["ja", "大きく表示"],
    ["ko", "크게 보기"],
    ["zh-CN", "看大图"],
  ] as const;
  const clipped = (selector: string) =>
    page
      .locator(selector)
      .evaluateAll(
        (els) =>
          els.filter(
            (e) =>
              e.scrollWidth > e.clientWidth + 1 ||
              e.scrollHeight > e.clientHeight + 1,
          ).length,
      );
  for (const [code, words] of langs) {
    await go("SetInterfaceLanguage", code);
    await open();
    await expect(viewButton(0)).toHaveText(words);
    expect(await clipped(".doc-view-large"), code).toBe(0);
    await imageCard().click();
    await expect(bar().getByRole("button", { name: words })).toBeVisible();
    expect(await clipped(".canvas-selection-bar .ant-btn"), code).toBe(0);
  }
  for (const mode of ["light", "dark"]) {
    await go("SetAppearance", mode);
    await open();
    await imageCard().click();
    const onBar = await new AxeBuilder({ page })
      .include(".canvas-selection-bar")
      .include('[data-card="shot-1"] .doc-thumbs')
      .analyze();
    expect(onBar.violations, mode).toEqual([]);
    await viewButton(0).click();
    await expect(dialog()).toContainText("像素");
    const inWindow = await new AxeBuilder({ page })
      .include(".image-viewer-modal")
      .analyze();
    expect(inWindow.violations, mode).toEqual([]);
    await page.keyboard.press("Escape");
    await closed();
  }
});
