// 画布 (0.9.11) desktop QA: card grouping (group cards, Ctrl+G, toolbar button,
// center-point containment, drag snapshot without picking up passed-over cards,
// resize detach, double-click inline rename, dissolve-only delete, undo/redo,
// persistence on reopen, 5 languages, light/dark modes, and accessibility).
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
let browser: Browser;
let page: Page;
let canvasID = "";
let assets: { id: string; name: string; w: number; h: number }[] = [];
const problems: string[] = [];

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}

async function seed(count: number) {
  return page.evaluate(async (count) => {
    const out: { id: string; name: string; w: number; h: number }[] = [];
    for (let i = 0; i < count; i++) {
      const n = i + 1;
      const w = 300;
      const h = 200;
      const c = new OffscreenCanvas(w, h);
      const g = c.getContext("2d")!;
      g.fillStyle = `hsl(${(n * 67) % 360} 50% 45%)`;
      g.fillRect(0, 0, w, h);
      const blob = await c.convertToBlob({ type: "image/png" });
      const b64: string = await new Promise((r) => {
        const fr = new FileReader();
        fr.onload = () => r(String(fr.result).split(",")[1]);
        fr.readAsDataURL(blob);
      });
      const name = `group-qa-${n}.png`;
      const asset = await window.go!.main!.App!.ImportImage(name, b64);
      out.push({ id: (asset as { id: string }).id, name, w, h });
    }
    return out;
  }, count);
}

type Stored = {
  id: string;
  revision: number;
  cards: Array<{
    id: string;
    kind: string;
    x: number;
    y: number;
    w: number;
    h: number;
    title?: string;
    assetID?: string;
    text?: string;
  }>;
  links: Array<{ id: string; from: string; to: string; role: string }>;
  [key: string]: unknown;
};

async function openCanvas() {
  await page.evaluate((id) => {
    window.location.hash = `#/canvas/${id}`;
  }, canvasID);
  await page.locator(".canvas-stage").waitFor();
}

test.beforeAll(async () => {
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts()[0].pages()[0];
  page.on("pageerror", (e) => problems.push(String(e)));
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "dark");
  // The saved language and appearance reach the page on a reload; the spec
  // before this one may have left it in another language.
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  assets = await seed(3);
  const created = await go<Stored>("CreateCanvas", "分组 QA");
  canvasID = created.id;
});

test.afterAll(async () => {
  if (canvasID) await go("DeleteCanvas", canvasID).catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await browser?.close();
  expect(problems).toEqual([]);
});

test("toolbar button creates empty group and Ctrl+G wraps selected cards", async () => {
  // Seed two image cards and a script card, plus one passerby image card far right
  const base = await go<Stored>("GetCanvas", canvasID);
  base.cards = [
    {
      id: "img1",
      kind: "image",
      x: 100,
      y: 120,
      w: 200,
      h: 140,
      assetID: assets[0].id,
    },
    {
      id: "sc1",
      kind: "script",
      x: 340,
      y: 120,
      w: 260,
      h: 220,
      text: "一段文字稿",
    },
    {
      id: "passerby",
      kind: "image",
      x: 900,
      y: 120,
      w: 200,
      h: 140,
      assetID: assets[1].id,
    },
  ];
  base.links = [{ id: "l1", from: "img1", to: "sc1", role: "character" }];
  await go("SaveCanvas", base);

  await openCanvas();

  // 1. Click "新建分组" with nothing selected -> creates empty group
  await page.getByRole("button", { name: "新建分组" }).click();
  await expect(page.locator(".canvas-card.is-group")).toHaveCount(1);

  // Undo removes empty group
  await page.keyboard.press("Control+z");
  await expect(page.locator(".canvas-card.is-group")).toHaveCount(0);

  // 2. Select img1 + sc1, press Ctrl+G -> wraps them in a group
  await page.locator('[data-card="img1"]').click();
  await page.locator('[data-card="sc1"]').click({ modifiers: ["Shift"] });
  await page.keyboard.press("Control+g");
  await expect(page.locator(".canvas-card.is-group")).toHaveCount(1);

  // Pressing Ctrl+G when only the group is selected does not nest and shows notice
  await page.keyboard.press("Control+g");
  await expect(page.locator(".canvas-card.is-group")).toHaveCount(1);
  await expect(
    page.getByText("分组不能嵌套，请先取消选中分组或选择其他卡片"),
  ).toBeVisible();
});

test("double-click title renames inline with Esc cancel and Enter 1-step undo", async () => {
  const group = page.locator(".canvas-card.is-group").first();
  const titlebar = group.locator(".canvas-group-titlebar");
  await titlebar.dblclick();

  const input = group.locator(".canvas-group-input");
  await expect(input).toBeFocused();
  await input.fill("临时名字");
  await input.press("Escape");
  await expect(group.locator(".canvas-group-title")).toHaveText("未命名分组");

  await titlebar.dblclick();
  await expect(input).toBeFocused();
  await input.fill("第一幕参考");
  await input.press("Enter");
  await expect(group.locator(".canvas-group-title")).toHaveText("第一幕参考");

  await page.keyboard.press("Control+z");
  await expect(group.locator(".canvas-group-title")).toHaveText("未命名分组");
  await page.keyboard.press("Control+y");
  await expect(group.locator(".canvas-group-title")).toHaveText("第一幕参考");
});

test("dragging group moves snapshot members without picking up passed-over cards", async () => {
  const group = page.locator(".canvas-card.is-group").first();
  const titlebar = group.locator(".canvas-group-titlebar");
  const imgBoxBefore = await page.locator('[data-card="img1"]').boundingBox();
  const passerBoxBefore = await page
    .locator('[data-card="passerby"]')
    .boundingBox();
  const tbBox = await titlebar.boundingBox();
  expect(imgBoxBefore && passerBoxBefore && tbBox).toBeTruthy();

  // Drag group right by 500px (passing over passerby) and down by 80px
  await page.mouse.move(tbBox!.x + 40, tbBox!.y + tbBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(tbBox!.x + 540, tbBox!.y + tbBox!.height / 2 + 80, {
    steps: 8,
  });
  await page.mouse.up();

  const imgBoxAfter = await page.locator('[data-card="img1"]').boundingBox();
  const passerBoxAfter = await page
    .locator('[data-card="passerby"]')
    .boundingBox();
  expect(Math.round(imgBoxAfter!.x - imgBoxBefore!.x)).toBeGreaterThan(400);
  expect(Math.round(passerBoxAfter!.x - passerBoxBefore!.x)).toBe(0);

  // 1 undo step restores group and its members
  await page.keyboard.press("Control+z");
  const imgBoxUndo = await page.locator('[data-card="img1"]').boundingBox();
  expect(Math.round(imgBoxUndo!.x - imgBoxBefore!.x)).toBe(0);
});

test("resizing group detaches card when center falls outside and deleting group only dissolves frame", async () => {
  const group = page.locator(".canvas-card.is-group").first();
  await group.locator(".canvas-group-titlebar").click();
  const se = group.locator('[data-handle="se"]');
  const seBox = await se.boundingBox();
  expect(seBox).toBeTruthy();

  // Shrink group width so sc1's center is outside
  await page.mouse.move(
    seBox!.x + seBox!.width / 2,
    seBox!.y + seBox!.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(seBox!.x - 320, seBox!.y, { steps: 6 });
  await page.mouse.up();

  // Drag group down: img1 moves, sc1 stays
  const scBefore = await page.locator('[data-card="sc1"]').boundingBox();
  const imgBefore = await page.locator('[data-card="img1"]').boundingBox();
  const tbBox = await group.locator(".canvas-group-titlebar").boundingBox();
  await page.mouse.move(tbBox!.x + 40, tbBox!.y + tbBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(tbBox!.x + 40, tbBox!.y + tbBox!.height / 2 + 120, {
    steps: 6,
  });
  await page.mouse.up();
  const scAfter = await page.locator('[data-card="sc1"]').boundingBox();
  const imgAfter = await page.locator('[data-card="img1"]').boundingBox();
  expect(Math.round(imgAfter!.y - imgBefore!.y)).toBeGreaterThan(80);
  expect(Math.round(scAfter!.y - scBefore!.y)).toBe(0);

  // Reopen canvas and verify group + positions persisted
  await page.waitForTimeout(800);
  await page.evaluate(() => {
    window.location.hash = "#/canvas";
  });
  await openCanvas();
  await expect(page.locator(".canvas-card.is-group")).toHaveCount(1);
  await expect(
    page.locator(".canvas-card.is-group .canvas-group-title"),
  ).toHaveText("第一幕参考");

  // Delete group -> dissolves only the frame; img1, sc1, and link stay
  await page.locator(".canvas-card.is-group .canvas-group-titlebar").click();
  await page.keyboard.press("Delete");
  await expect(page.locator(".canvas-card.is-group")).toHaveCount(0);
  await expect(page.locator('[data-card="img1"]')).toHaveCount(1);
  await expect(page.locator('[data-card="sc1"]')).toHaveCount(1);
  await expect(page.locator(".canvas-link")).toHaveCount(1);

  // Undo brings the group back
  await page.keyboard.press("Control+z");
  await expect(page.locator(".canvas-card.is-group")).toHaveCount(1);
});

test("five languages, light/dark themes, and accessibility", async () => {
  const locales = [
    { lang: "en", addGroup: "New group" },
    { lang: "vi", addGroup: "Nhóm mới" },
    { lang: "ja", addGroup: "新規グループ" },
    { lang: "ko", addGroup: "새 그룹" },
    { lang: "zh-CN", addGroup: "新建分组" },
  ];
  for (const { lang, addGroup } of locales) {
    await go("SetInterfaceLanguage", lang);
    await go("SetAppearance", "light");
    await page.reload();
    await page.locator(".canvas-stage").waitFor();
    await expect(page.getByRole("button", { name: addGroup })).toBeVisible();
  }
  const results = await new AxeBuilder({ page })
    .include(".canvas-editor")
    .analyze();
  expect(results.violations).toEqual([]);
});
