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
import http from "node:http";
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
  const next = dialog().getByRole("button", { name: "上一张" });
  const at = (await next.boundingBox())!;
  await page.keyboard.press("ArrowLeft");
  await expect(dialog()).toContainText("镜头 1（1 / 2）");
  await expect(dialog()).toContainText("原图 180 × 320 像素");
  // Another shape, the same window: the buttons stay under the pointer.
  expect((await next.boundingBox())!.y).toBeCloseTo(at.y, 0);
  if (process.env.CANVAS_SHOTS)
    await page.screenshot({
      path: path.join(process.env.CANVAS_SHOTS, "viewer-candidate-dark.png"),
    });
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
  // It does nothing now, so the pointer does not light it up.
  const look = () =>
    done.evaluate((e) => {
      const s = getComputedStyle(e);
      return [s.color, s.borderTopColor, s.backgroundColor];
    });
  await page.mouse.move(0, 0);
  const resting = await look();
  await done.hover();
  expect(await look()).toEqual(resting);
  await page.mouse.down();
  expect(await look()).toEqual(resting);
  await page.mouse.up();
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

test("an enlarged picture with nothing beside it still lets → change picture", async () => {
  await viewButton(0).click();
  await expect(dialog().getByRole("status")).toContainText("180 × 320");
  await dialog().locator("img").click();
  const toggle = dialog().getByRole("button", { name: "实际大小" });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  // Every text the line under the picture takes while the next one comes.
  await dialog()
    .getByRole("status")
    .evaluate((e) => {
      const said: string[] = ((window as any).said = []);
      new MutationObserver(() => {
        const text = e.textContent!.trim();
        if (text && said.at(-1) !== text) said.push(text);
      }).observe(e, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    });
  await page.keyboard.press("ArrowRight");
  await expect(dialog()).toContainText("镜头 1（2 / 2）");
  await expect(dialog().getByRole("status")).toContainText("270 × 480");
  expect(await page.evaluate(() => (window as any).said)).toEqual([
    "候选图 2 / 2 · 原图 270 × 480 像素",
  ]);
  await page.keyboard.press("Escape");
  await closed();
});

test("with the control that opened it gone, the focus goes to the card", async () => {
  await viewButton(0).click();
  await expect(dialog()).toBeVisible();
  await viewButton(0).evaluate((e) => (e.style.display = "none"));
  await page.keyboard.press("Escape");
  await closed();
  await expect(shotCard()).toBeFocused();
  await shotCard()
    .locator(".doc-view-large")
    .first()
    .evaluate((e) => (e.style.display = ""));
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
    // The bar fades in: its contrast is read when it is all there.
    await expect(bar()).toHaveCSS("opacity", "1");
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

// A 16:9 canvas with three wide candidates, and a fake AI model to cut the
// script again while the window is open.
const WIDE_SCRIPT = "清晨的海边，风很轻。";
let server: http.Server;
let wideID = "";
let wide: { id: string; b64: string }[] = [];
let llmDelay = 0;

async function openWide() {
  await page.goto(`${new URL(page.url()).origin}/#/canvas/${wideID}`);
  await page.reload();
  await expect(page.locator('[data-card="wide-1"] .doc-thumb')).toHaveCount(3);
}
const wideCard = () => page.locator('[data-card="wide-1"]');
const wideThumb = (i: number) => wideCard().locator(".doc-thumb").nth(i);
const wideView = (i: number) => wideCard().locator(".doc-view-large").nth(i);
const title = () => page.locator(".ant-modal-title");

test("three candidates on a 16:9 canvas: a click chooses, the icon opens", async () => {
  server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const answer = {
        look: "暖色胶片感",
        shots: [{ narration: WIDE_SCRIPT, visual: "海边，镜头缓缓推进" }],
      };
      setTimeout(() => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            content: [{ type: "text", text: JSON.stringify(answer) }],
            usage: { input_tokens: 30, output_tokens: 20 },
          }),
        );
      }, llmDelay);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  await go("SetAppearance", "dark");
  await go("SaveConnection", {
    kind: "llm",
    name: "QA 语言模型",
    baseURL: `http://127.0.0.1:${(server.address() as { port: number }).port}/llm/v1`,
    model: "qa-llm",
    key: "qa-llm-key",
  });
  wide = await seed([
    [2400, 1350],
    [1600, 900],
    [1280, 720],
  ]);
  const created = await go<{ id: string; revision: number }>(
    "CreateCanvas",
    "Viewer QA 16:9",
  );
  wideID = created.id;
  await go("SaveCanvas", {
    id: wideID,
    name: "Viewer QA 16:9",
    revision: created.revision,
    ratio: "16:9",
    viewport: { x: 30, y: 90, k: 0.8 },
    cards: [
      {
        id: "script-1",
        kind: "script",
        x: 20,
        y: 20,
        w: 380,
        h: 448,
        text: WIDE_SCRIPT,
        splitAt: await go("ScriptFingerprint", WIDE_SCRIPT),
      },
      {
        ...shot("wide-1", 1, 430, { candidates: wide.map((a) => a.id) }),
        h: 467,
      },
    ],
    links: [],
  });
  await openWide();
  // The icon keeps a 24 px square of the design and leaves the middle free.
  await expect(wideView(0)).toHaveText("");
  await expect(wideView(0)).toHaveAccessibleName("看大图：候选图 1");
  await wideThumb(1).click();
  await expect(wideThumb(1)).toHaveAttribute("aria-pressed", "true");
  await expect(dialog()).toHaveCount(0);
  await wideView(2).click();
  await expect(title()).toHaveText("镜头 1（3 / 3）");
  await expect(dialog().getByRole("status")).toHaveText(
    "候选图 3 / 3 · 原图 1,280 × 720 像素",
  );
  await expect(dialog().locator("img")).toHaveAccessibleName(
    "镜头 1 · 候选图 3",
  );
  await expect(wideThumb(1)).toHaveAttribute("aria-pressed", "true");
  const box = (await dialog().locator("img").boundingBox())!;
  const stage = (await dialog().locator(".image-viewer").boundingBox())!;
  expect(box.width).toBeLessThanOrEqual(stage.width + 1);
  expect(box.height).toBeLessThanOrEqual(stage.height + 1);
  const a11y = await new AxeBuilder({ page })
    .include(".image-viewer-modal")
    .analyze();
  expect(a11y.violations).toEqual([]);
});

test("the wheel and a drag over the open window leave the canvas where it is", async () => {
  const layer = () =>
    page
      .locator(".canvas-layer")
      .evaluate((e) => (e as HTMLElement).style.transform);
  const before = await layer();
  const img = (await dialog().locator("img").boundingBox())!;
  for (const [x, y] of [
    [img.x + img.width / 2, img.y + img.height / 2],
    [8, 8],
  ]) {
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, 400);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -400);
    await page.keyboard.up("Control");
  }
  await page.mouse.move(img.x + 20, img.y + 20);
  await page.mouse.down();
  await page.mouse.move(img.x + 200, img.y + 120, { steps: 4 });
  await page.mouse.up();
  await expect(dialog()).toBeVisible();
  expect(await layer()).toBe(before);
});

test("实际大小 is a button, and the enlarged picture scrolls with the arrows", async () => {
  const toggle = dialog().getByRole("button", { name: "实际大小" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  const area = dialog().getByRole("region", {
    name: "放大的图片（方向键滚动）",
  });
  await area.focus();
  await expect(area).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await expect
    .poll(() => area.evaluate((e) => e.scrollLeft > 0 && e.scrollTop > 0))
    .toBe(true);
  await page.keyboard.press("ArrowLeft");
  await expect(title()).toHaveText("镜头 1（3 / 3）");
  // Outside the area the arrows change the picture again.
  await toggle.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(title()).toHaveText("镜头 1（2 / 3）");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  // The click on the picture still does the same as the button.
  await dialog().locator("img").click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  // Wider than the window: → scrolls it, the picture stays.
  const from = await area.evaluate((e) => e.scrollLeft);
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(() => area.evaluate((e) => e.scrollLeft))
    .toBeGreaterThan(from);
  await expect(title()).toHaveText("镜头 1（2 / 3）");
  await page.keyboard.press("Escape");
  await closed();
});

test("saving by keyboard keeps the keyboard in the window, and a failed write is said", async () => {
  await wideView(0).click();
  const save = dialog().getByRole("button", { name: "保存到电脑" });
  await page.evaluate(() => {
    const w = window as any;
    w.pickerBefore = window.go!.main!.App!.ChooseExportPath;
    window.go!.main!.App!.ChooseExportPath = (async (name: string) => {
      w.offered = name;
      return new Promise<string>((r) => (w.answer = r));
    }) as never;
  });
  await save.focus();
  await page.keyboard.press("Enter");
  await expect(save).toHaveAttribute("aria-disabled", "true");
  await expect(save).toHaveAttribute("aria-busy", "true");
  await expect(save).toBeFocused();
  await page.evaluate(() => (window as any).answer(""));
  await expect(save).not.toHaveAttribute("aria-disabled", "true");
  await expect(save).toBeFocused();
  // The name offered is the shot's, with the candidate's number.
  expect(await page.evaluate(() => (window as any).offered)).toBe(
    "镜头 1-1.png",
  );
  await expect(page.getByText("操作未完成")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await closed();
  await wideView(0).click();
  await page.evaluate(
    (p) => {
      window.go!.main!.App!.ChooseExportPath = async () => p;
    },
    path.join(output, "missing-folder", "x.png"),
  );
  await save.click();
  await expect(page.getByText("操作未完成", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    window.go!.main!.App!.ChooseExportPath = (window as any).pickerBefore;
  });
  // The keyboard is still in the window: Esc closes it.
  await expect(save).toBeFocused();
  await page.keyboard.press("Escape");
  await closed();
  await page.locator(".ant-notification-notice-close").click();
});

test("the window's own words fit in five languages", async () => {
  for (const code of ["en", "vi", "ja", "ko", "zh-CN"]) {
    await go("SetInterfaceLanguage", code);
    await openWide();
    await wideView(1).click();
    // Numbers are grouped the interface language's way.
    await expect(dialog().getByRole("status")).toContainText(
      /1[.,\s]?600 × 900/,
    );
    const clipped = await page
      .locator(
        ".image-viewer-modal .ant-btn, .image-viewer-modal .ant-modal-title, .image-viewer-modal p, .viewer-footer",
      )
      .evaluateAll((els) =>
        els
          .filter((e) => e.scrollWidth > e.clientWidth + 1)
          .map((e) => e.textContent),
      );
    expect(clipped, code).toEqual([]);
    await page.keyboard.press("Escape");
    await closed();
  }
});

test("after 用这张, 下一个：镜头 N walks the shots that wait, and says when all are picked", async () => {
  await go("SetAppearance", "dark");
  const created = await go<{ id: string; revision: number }>(
    "CreateCanvas",
    "Viewer QA 三镜",
  );
  const two = [assets[1].id, assets[2].id];
  await go("SaveCanvas", {
    id: created.id,
    name: "Viewer QA 三镜",
    revision: created.revision,
    ratio: "9:16",
    viewport: { x: 30, y: 90, k: 0.8 },
    cards: [
      {
        id: "script-1",
        kind: "script",
        x: 20,
        y: 20,
        w: 380,
        h: 448,
        text: WIDE_SCRIPT,
        splitAt: await go("ScriptFingerprint", WIDE_SCRIPT),
      },
      shot("t-1", 1, 430, { candidates: two }),
      shot("t-2", 2, 800, { candidates: two }),
      shot("t-3", 3, 1170, { candidates: two }),
    ],
    links: [],
  });
  const openThree = async () => {
    await page.goto(`${new URL(page.url()).origin}/#/canvas/${created.id}`);
    await page.reload();
    // (A narrow window draws only the cards near it: the first shot is one.)
    await expect(
      page.locator('[data-card="t-1"] .doc-thumb').first(),
    ).toBeVisible();
  };
  const picks = async () => {
    const doc = await go<Stored>("GetCanvas", created.id);
    return ["t-1", "t-2", "t-3"].map(
      (id) => doc.cards.find((c) => c.id === id)?.chosen ?? "",
    );
  };
  /** The picks of the three shots, written where the canvas is kept. */
  const keep = async (chosen: readonly string[]) => {
    const doc = await go<{ cards: { id: string; chosen?: string }[] }>(
      "GetCanvas",
      created.id,
    );
    await go("SaveCanvas", {
      ...doc,
      cards: doc.cards.map((c) => {
        const at = ["t-1", "t-2", "t-3"].indexOf(c.id);
        return at < 0 ? c : { ...c, chosen: chosen[at] || undefined };
      }),
    });
  };
  await openThree();
  const opener = page.locator('[data-card="t-1"] .doc-view-large').first();
  const choose = dialog().getByRole("button", { name: "用这张" });
  const done = dialog().getByRole("button", { name: "已挑中" });
  const next = dialog().getByRole("button", { name: /^下一个：/ });
  await opener.click();
  await expect(title()).toHaveText("镜头 1（1 / 2）");
  // Nothing to go on to before there is a pick.
  await expect(next).toHaveCount(0);
  const before = (await choose.boundingBox())!;
  await choose.click();
  await expect(done).toBeFocused();
  await expect(next).toHaveText("下一个：镜头 2");
  await expect(next).toHaveClass(/ant-btn-primary/);
  await expect(done).not.toHaveClass(/ant-btn-primary/);
  // It comes in before 已挑中, which keeps its right edge: nothing under the
  // pointer moves. (Never on by itself: still the same shot.)
  const after = (await done.boundingBox())!;
  expect(after.x + after.width).toBeCloseTo(before.x + before.width, 0);
  expect((await next.boundingBox())!.x).toBeLessThan(after.x);
  await expect(title()).toHaveText("镜头 1（1 / 2）");
  if (process.env.CANVAS_SHOTS)
    await page.screenshot({
      path: path.join(process.env.CANVAS_SHOTS, "viewer-next-dark.png"),
    });
  await next.click();
  await expect(title()).toHaveText("镜头 2（1 / 2）");
  await expect(choose).toBeFocused();
  // The same by keyboard, to the last one.
  await page.keyboard.press("Enter");
  await expect(done).toBeFocused();
  await expect(next).toHaveText("下一个：镜头 3");
  await next.focus();
  await page.keyboard.press("Enter");
  await expect(title()).toHaveText("镜头 3（1 / 2）");
  await expect(choose).toBeFocused();
  await expect(dialog()).not.toContainText("镜头都挑好了");
  await page.keyboard.press("Enter");
  await expect(done).toBeFocused();
  await expect(next).toHaveCount(0);
  const all = dialog().getByText("镜头都挑好了", { exact: true });
  await expect(all).toBeVisible();
  await expect(all).not.toHaveAttribute("role", /.*/);
  await expect(done).toHaveAccessibleDescription("镜头都挑好了");
  if (process.env.CANVAS_SHOTS)
    await page.screenshot({
      path: path.join(process.env.CANVAS_SHOTS, "viewer-all-picked-dark.png"),
    });
  // Esc gives the keyboard back to what opened the window.
  await page.keyboard.press("Escape");
  await closed();
  await expect(opener).toBeFocused();
  await expect.poll(picks).toEqual([two[0], two[0], two[0]]);
  // Each pick was one undo step.
  const undo = page.getByRole("button", { name: "撤销" });
  for (const left of [
    [two[0], two[0], ""],
    [two[0], "", ""],
    ["", "", ""],
  ]) {
    await undo.click();
    await expect.poll(picks).toEqual(left);
  }
  await expect(undo).toBeDisabled();

  // Where 已挑中 is the shorter word (ko, ja), the button keeps its width: its
  // left edge does not leave the pointer, which 下一个 would then lie under.
  const own = dialog().locator(".canvas-viewer-choose");
  try {
    for (const code of ["ko", "ja", "zh-CN"]) {
      await go("SetInterfaceLanguage", code);
      await keep(["", "", ""]);
      await openThree();
      await opener.click();
      await expect(dialog().locator("img")).toBeVisible();
      await page.waitForTimeout(400);
      const was = (await own.boundingBox())!;
      if (process.env.CANVAS_SHOTS)
        await page.screenshot({
          path: path.join(process.env.CANVAS_SHOTS, `viewer-use-${code}.png`),
        });
      await own.click();
      await expect(own).toHaveAttribute("aria-disabled", "true");
      await expect(dialog().locator(".viewer-actions .ant-btn")).toHaveCount(3);
      const is = (await own.boundingBox())!;
      expect(is.x, code).toBeLessThanOrEqual(was.x + 0.5);
      expect(is.width, code).toBeCloseTo(was.width, 0);
      if (process.env.CANVAS_SHOTS)
        await page.screenshot({
          path: path.join(process.env.CANVAS_SHOTS, `viewer-used-${code}.png`),
        });
      await page.keyboard.press("Escape");
      await closed();
    }
  } finally {
    await go("SetInterfaceLanguage", "zh-CN");
    await keep(["", "", ""]);
    await openThree();
  }

  // The footer wraps cleanly in the narrowest window, in the longest words, in
  // both appearances.
  const size = page.viewportSize();
  try {
    await page.setViewportSize({ width: 800, height: 600 });
    for (const [code, mode] of [
      ["vi", "light"],
      ["vi", "dark"],
      ["en", "dark"],
      ["ja", "dark"],
      ["ko", "dark"],
      ["zh-CN", "light"],
    ]) {
      await go("SetInterfaceLanguage", code);
      await go("SetAppearance", mode);
      // With the next shot's button, and with the longer line of all picked.
      for (const [what, chosen] of [
        ["next", [two[0], "", ""]],
        ["all-picked", [two[0], two[0], two[0]]],
      ] as const) {
        await keep(chosen);
        await openThree();
        await page
          .locator('[data-card="t-1"] .doc-view-large')
          .first()
          .dispatchEvent("click");
        await expect(dialog().locator("img")).toBeVisible();
        await expect(
          dialog().locator(
            what === "next"
              ? ".viewer-actions .ant-btn-primary"
              : ".canvas-viewer-done",
          ),
        ).toBeVisible();
        // (The window opens with a short growth: looked at when it is all there.)
        await page.waitForTimeout(400);
        const bad = await dialog()
          .locator(".viewer-footer")
          .evaluate((el) => {
            const room = el.getBoundingClientRect();
            return [...el.querySelectorAll<HTMLElement>(".ant-btn, span[id]")]
              .filter((b) => {
                const r = b.getBoundingClientRect();
                return (
                  b.scrollWidth > b.clientWidth + 1 ||
                  r.left < room.left - 1 ||
                  r.right > room.right + 1 ||
                  r.bottom > window.innerHeight
                );
              })
              .map((b) => b.textContent);
          });
        expect(bad, `${what} ${code} ${mode}`).toEqual([]);
        if (process.env.CANVAS_SHOTS)
          await page.screenshot({
            path: path.join(
              process.env.CANVAS_SHOTS,
              `viewer-${what}-narrow-${code}-${mode}.png`,
            ),
          });
        const r = await new AxeBuilder({ page })
          .include(".image-viewer-modal")
          .analyze();
        expect(r.violations, `${what} ${code} ${mode}`).toEqual([]);
        await page.keyboard.press("Escape");
        await closed();
      }
    }
  } finally {
    if (size) await page.setViewportSize(size);
    await go("SetInterfaceLanguage", "zh-CN");
    await go("SetAppearance", "dark");
  }
  await openWide();
});

test("a split that lands closes the window for good; 用这张 is off meanwhile", async () => {
  llmDelay = 6000;
  const script = page.locator('[data-card="script-1"]');
  await script.getByRole("button", { name: "更多" }).click();
  await page.getByRole("menuitem", { name: "重新拆镜头" }).click();
  await dialog().getByRole("button", { name: "拆成镜头" }).click();
  await expect(wideCard()).toContainText("正在重新拆镜头");
  await closed();
  await wideView(0).click();
  const choose = dialog().getByRole("button", { name: "用这张" });
  await expect(choose).toHaveAttribute("aria-disabled", "true");
  await expect(choose).toHaveAccessibleDescription(/正在重新拆镜头/);
  await expect(dialog()).toContainText("这个镜头会被换掉");
  await choose.click({ force: true });
  await expect(dialog().getByRole("button", { name: "已挑中" })).toHaveCount(0);
  // The shot goes: the window closes, the keyboard goes to the canvas.
  await expect(wideCard()).toHaveCount(0, { timeout: 20000 });
  await closed();
  await expect(page.locator(".canvas-stage")).toBeFocused();
  await page.keyboard.press("Control+z");
  await expect(wideCard()).toHaveCount(1);
  await expect(dialog()).toHaveCount(0);
  llmDelay = 0;
  server.closeAllConnections?.();
  await new Promise<void>((r) => server.close(() => r()));
});
