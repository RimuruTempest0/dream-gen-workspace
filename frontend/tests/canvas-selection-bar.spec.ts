// 画布 (0.9.11) desktop QA: floating selection bar above/below selected cards,
// contextual actions (single image, image+script link, group rename/ungroup,
// multi-select group/copy/delete), hide during interactions/modals,
// 5 languages, light/dark modes, and accessibility.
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
      g.fillStyle = `hsl(${(n * 97) % 360} 55% 45%)`;
      g.fillRect(0, 0, w, h);
      const blob = await c.convertToBlob({ type: "image/png" });
      const b64: string = await new Promise((r) => {
        const fr = new FileReader();
        fr.onload = () => r(String(fr.result).split(",")[1]);
        fr.readAsDataURL(blob);
      });
      const name = `selbar-qa-${n}.png`;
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
    assetID?: string;
    text?: string;
    title?: string;
  }>;
  links: Array<{ id: string; from: string; to: string; role: string }>;
};

// A dialog takes the keyboard when it has opened (after its animation); Esc pressed
// earlier goes to the page behind it.
async function modalHasKeyboard() {
  await expect
    .poll(() =>
      page.evaluate(() => !!document.activeElement?.closest(".ant-modal-wrap")),
    )
    .toBe(true);
}

async function openSeededCanvas() {
  const created = await go<{ id: string; revision: number }>(
    "CreateCanvas",
    "SelectionBar QA",
  );
  canvasID = created.id;
  await go("SaveCanvas", {
    id: canvasID,
    name: "SelectionBar QA",
    revision: created.revision,
    ratio: "16:9",
    viewport: { x: 120, y: 120, k: 1 },
    cards: [
      {
        id: "img-1",
        kind: "image",
        x: 40,
        y: 120,
        w: 220,
        h: 150,
        assetID: assets[0].id,
      },
      {
        id: "img-2",
        kind: "image",
        x: 320,
        y: 120,
        w: 220,
        h: 150,
        assetID: assets[1].id,
      },
      {
        id: "script-1",
        kind: "script",
        x: 600,
        y: 120,
        w: 300,
        h: 220,
        text: "Test script",
        look: "",
        pace: "moderate",
        shotCount: 2,
      },
      {
        id: "group-1",
        kind: "group",
        x: 20,
        y: 360,
        w: 360,
        h: 240,
        title: "Old Group",
      },
      {
        id: "img-in-group",
        kind: "image",
        x: 60,
        y: 420,
        w: 180,
        h: 120,
        assetID: assets[0].id,
      },
    ],
    links: [],
  });
  await page.goto(`${new URL(page.url()).origin}/#/canvas/${canvasID}`);
  await expect(page.locator(".canvas-stage")).toBeVisible();
  await expect(page.locator(".canvas-card")).toHaveCount(5);
}

test.beforeAll(async () => {
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts()[0].pages()[0];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console: ${m.text()}`);
  });
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("SetAppearance", "dark");
  await go("SetInterfaceLanguage", "zh-CN");
  assets = await seed(2);
  await openSeededCanvas();
});

test.afterAll(async () => {
  if (canvasID) {
    try {
      await go("DeleteCanvas", canvasID);
    } catch {
      // ignore cleanup errors
    }
  }
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await go("SetAppearance", "dark").catch(() => {});
  await browser?.close();
  expect(problems).toEqual([]);
});

test("single image selection bar shows generate, copy, delete and opens GenerateImageDialog", async () => {
  await page.locator('[data-card="img-1"]').click();
  const bar = page.locator(".canvas-selection-bar");
  await expect(bar).toBeVisible();
  await expect(bar.getByRole("button", { name: "生成图片" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "复制" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "删除" })).toBeVisible();

  await bar.getByRole("button", { name: "生成图片" }).click();
  await expect(page.locator(".ant-modal-wrap")).toBeVisible();
  await expect(bar).toBeHidden();
  await modalHasKeyboard();
  await page.keyboard.press("Escape");
  await expect(page.locator(".ant-modal-wrap")).toBeHidden();
  await expect(bar).toBeVisible();

  // Regression: dragging a card hides the selection bar until pointer up.
  const card = page.locator('[data-card="img-1"]');
  const box = await card.boundingBox();
  if (!box) throw new Error("img-1 boundingBox missing");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    box.x + box.width / 2 + 24,
    box.y + box.height / 2 + 12,
  );
  await expect(bar).toBeHidden();
  await page.mouse.up();
  await expect(bar).toBeVisible();

  // Regression: closing Settings modal (which leaves hidden .ant-modal-wrap in DOM)
  // must not permanently block H/V shortcuts.
  await page
    .locator(".canvas-toolbar")
    .getByRole("button", { name: "生成设置" })
    .click();
  await expect(page.locator(".ant-modal-wrap:visible")).toBeVisible();
  await modalHasKeyboard();
  await page.keyboard.press("Escape");
  await expect(page.locator(".ant-modal-wrap:visible")).toHaveCount(0);
  await page.keyboard.press("v");
  await expect(
    page.locator(".canvas-toolbar .canvas-mode-btn").first(),
  ).toHaveAttribute("data-pointer-mode", "select");
  await page.keyboard.press("h");
  await expect(
    page.locator(".canvas-toolbar .canvas-mode-btn").first(),
  ).toHaveAttribute("data-pointer-mode", "hand");
});

test("a press that moves nothing keeps the bar, on the card and on its handle", async () => {
  const card = page.locator('[data-card="img-1"]');
  const bar = page.locator(".canvas-selection-bar");
  await card.click();
  await expect(bar).toBeVisible();
  // The same element all through: not taken away and drawn again.
  await bar.evaluate((el: HTMLElement) => (el.dataset.kept = "yes"));
  const held = async () => {
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    await expect(bar).toHaveAttribute("data-kept", "yes");
    await expect(bar).toBeVisible();
  };
  for (const part of [card, card.locator("[data-handle=se]")]) {
    // (A second press on a face this soon would zoom to the card.)
    await page.waitForTimeout(500);
    const at = (await part.boundingBox())!;
    const x = at.x + at.width / 2;
    const y = at.y + at.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await held();
    // Short of a drag, it is still a press.
    await page.mouse.move(x + 1, y + 1);
    await held();
    await page.mouse.up();
    await held();
  }
});

test("1 image + 1 script shows link toggle in floating selection bar and not in bottom toolbar", async () => {
  await page.locator('[data-card="img-1"]').click();
  await page
    .locator('[data-card="script-1"] .doc-head')
    .click({ modifiers: ["Shift"] });

  const bar = page.locator(".canvas-selection-bar");
  const toolbar = page.locator(".canvas-toolbar");
  await expect(bar.getByRole("button", { name: "设为角色图" })).toBeVisible();
  await expect(toolbar.getByRole("button", { name: "设为角色图" })).toHaveCount(
    0,
  );

  await bar.getByRole("button", { name: "设为角色图" }).click();
  await expect(bar.getByRole("button", { name: "取消连线" })).toBeVisible();
  await bar.getByRole("button", { name: "取消连线" }).click();
  await expect(bar.getByRole("button", { name: "设为角色图" })).toBeVisible();
});

test("single group offers rename and ungroup without deleting inner cards", async () => {
  await page.locator('[data-card="group-1"] .canvas-group-titlebar').click();
  const bar = page.locator(".canvas-selection-bar");
  await expect(bar.getByRole("button", { name: "重命名" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "解散分组" })).toBeVisible();

  await bar.getByRole("button", { name: "重命名" }).click();
  await expect(bar).toBeHidden();
  const input = page.locator('[data-card="group-1"] .canvas-group-input');
  await expect(input).toBeFocused();
  await input.fill("Renamed Group");
  await input.press("Enter");
  await expect(bar).toBeVisible();

  await bar.getByRole("button", { name: "解散分组" }).click();
  await expect(page.locator('[data-card="group-1"]')).toHaveCount(0);
  await expect(page.locator('[data-card="img-in-group"]')).toBeVisible();
});

test("multi-select without groups offers group, copy, delete", async () => {
  await page.locator('[data-card="img-1"]').click();
  await page.locator('[data-card="img-2"]').click({ modifiers: ["Shift"] });

  const bar = page.locator(".canvas-selection-bar");
  await expect(bar.getByRole("button", { name: "打组" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "复制" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "删除" })).toBeVisible();

  await bar.getByRole("button", { name: "打组" }).click();
  await expect(page.locator(".canvas-card.is-group")).toHaveCount(1);
});

test("selection bar supports 5 languages, light/dark modes, and passes axe-core", async () => {
  await page.locator('[data-card="img-1"]').click();
  const bar = page.locator(".canvas-selection-bar");

  const langs = [
    { code: "en", copy: "Copy" },
    { code: "vi", copy: "Sao chép" },
    { code: "ja", copy: "コピー" },
    { code: "ko", copy: "복사" },
    { code: "zh-CN", copy: "复制" },
  ] as const;

  for (const lang of langs) {
    // The saved setting reaches the page on a reload.
    await go("SetInterfaceLanguage", lang.code);
    await page.reload();
    await page.locator(".canvas-stage").waitFor();
    await page.locator('[data-card="img-1"]').click();
    await expect(bar.getByRole("button", { name: lang.copy })).toBeVisible();
  }

  for (const mode of ["light", "dark"] as const) {
    await go("SetAppearance", mode);
    await page.reload();
    await page.locator(".canvas-stage").waitFor();
    await page.locator('[data-card="img-1"]').click();
    const axe = await new AxeBuilder({ page })
      .include(".canvas-selection-bar")
      .analyze();
    expect(axe.violations).toEqual([]);
  }
});
