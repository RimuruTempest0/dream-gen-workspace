// 画布 (0.9.11) desktop QA: floating selection bar above/below selected cards,
// contextual actions (single image, image+script link, group rename/ungroup,
// multi-select group/copy/delete), hide during interactions/modals,
// 5 languages, light/dark modes, and accessibility.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import fs from "node:fs";
import path from "node:path";
import { motionSettled } from "./settle";

test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const shots = process.env.CANVAS_SHOTS;
async function shot(name: string) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, name) });
}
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
  // The saved language reaches the page on a load: the spec before this one may
  // have left it in another.
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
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
  await expect(bar.getByRole("button", { name: "一次生成多张" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "复制" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "删除" })).toBeVisible();

  await bar.getByRole("button", { name: "一次生成多张" }).click();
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

test("a dragged card puts the bar out of sight, and it comes back where the card went", async () => {
  const card = page.locator('[data-card="img-1"]');
  const bar = page.locator(".canvas-selection-bar");
  await page.waitForTimeout(500);
  await card.click();
  await expect(bar).toHaveCSS("opacity", "1");
  await shot("selection-bar-above.png");
  await bar.evaluate((el: HTMLElement) => (el.dataset.kept = "yes"));
  const before = (await bar.boundingBox())!;
  const at = (await card.boundingBox())!;
  const stage = (await page.locator(".canvas-stage").boundingBox())!;
  const x = at.x + at.width / 2;
  const y = at.y + at.height / 2;
  // Up to the top of the stage, where the bar has to go below the card.
  const up = at.y - stage.y - 20;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - up, { steps: 4 });
  // The same bar, not seen and not in the way.
  await expect(bar).toBeHidden();
  await expect(bar).toHaveAttribute("data-kept", "yes");
  await page.mouse.up();
  await expect(bar).toBeVisible();
  await expect(bar).toHaveAttribute("data-kept", "yes");
  await expect(bar).toHaveAttribute("data-placement", "below");
  await expect(bar).toHaveCSS("opacity", "1");
  // Where the card went: it is not where it was, and it is under the card now.
  const now = (await bar.boundingBox())!;
  const dropped = (await card.boundingBox())!;
  expect(now.y).not.toBe(before.y);
  expect(now.y).toBeGreaterThanOrEqual(dropped.y + dropped.height);
  // Under the card, the tooltips open downward, away from the picture.
  const copy = bar.getByRole("button", { name: "复制" });
  await copy.hover();
  const tip = page
    .locator(".ant-tooltip:not(.ant-tooltip-hidden)")
    .filter({ hasText: "复制" });
  await expect(tip).toBeVisible();
  await motionSettled(page);
  expect((await tip.boundingBox())!.y).toBeGreaterThanOrEqual(
    (await copy.boundingBox())!.y + (await copy.boundingBox())!.height,
  );
  await shot("selection-bar-below.png");
  // Another selection is another bar, and it fades in, a moment late: a press
  // that turns into a drag has taken it away before anything showed.
  await page.evaluate(() => {
    const w = window as unknown as { fade: string };
    w.fade = "";
    new MutationObserver((_, watch) => {
      const el = document.querySelector(
        ".canvas-selection-bar:not([data-kept])",
      );
      if (!el) return;
      watch.disconnect();
      requestAnimationFrame(() => {
        w.fade = (el.getAnimations() as CSSTransition[])
          .filter((a) => a.transitionProperty === "opacity")
          .map((a) => {
            const t = a.effect!.getTiming();
            return `${t.delay}+${t.duration}`;
          })
          .join();
      });
    }).observe(document.querySelector(".canvas-body")!, {
      childList: true,
      subtree: true,
    });
  });
  await page.locator('[data-card="img-2"]').click();
  await expect(bar).toBeVisible();
  await expect(bar).not.toHaveAttribute("data-kept", "yes");
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { fade: string }).fade),
    )
    .toBe("120+200");
  await page.keyboard.press("Control+z");
  await expect.poll(async () => (await card.boundingBox())!.y).toBe(at.y);
  await page.keyboard.press("Escape");
});

test("while a box is drawn the bar is not in the page, and it comes with what the box caught", async () => {
  const bar = page.locator(".canvas-selection-bar");
  await page.waitForTimeout(500);
  await page.locator('[data-card="img-1"]').click();
  await expect(bar).toBeVisible();
  const at = (await page.locator('[data-card="img-2"]').boundingBox())!;
  // From the empty stage above the second picture down into it, adding to
  // the selection: more is selected at every card the box meets.
  await page.keyboard.down("Shift");
  await page.mouse.move(at.x + at.width / 2, at.y - 40);
  await page.mouse.down();
  await page.mouse.move(at.x + at.width / 2 + 20, at.y + at.height / 2, {
    steps: 4,
  });
  await expect(page.locator(".canvas-box")).toBeVisible();
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(2);
  await expect(bar).toHaveCount(0);
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(bar).toHaveCSS("opacity", "1");
  await expect(bar.getByRole("button", { name: "打组" })).toBeVisible();
  await page.keyboard.press("Escape");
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
    // It fades in: the contrast is read when it is all there.
    await expect(bar).toHaveCSS("opacity", "1");
    await motionSettled(bar);
    const axe = await new AxeBuilder({ page })
      .include(".canvas-selection-bar")
      .analyze();
    expect(axe.violations).toEqual([]);
    await shot(`selection-bar-${mode}.png`);
  }
});

test("删除 is as muted as the buttons beside it, and red only under the pointer or the keyboard", async () => {
  const colour = (el: Locator) => el.evaluate((e) => getComputedStyle(e).color);
  const bar = page.locator(".canvas-selection-bar");
  const del = bar.getByRole("button", { name: "删除" });
  const copy = bar.getByRole("button", { name: "复制" });
  /** Red by its channels: antd's own shade under the pointer differs a little. */
  const red = (what: string) =>
    expect
      .poll(
        async () => {
          const [r, g, b] = (await colour(del)).match(/[\d.]+/g)!.map(Number);
          return r - Math.max(g, b) > 40;
        },
        { message: what },
      )
      .toBe(true);
  for (const mode of ["light", "dark"] as const) {
    await go("SetAppearance", mode);
    await page.reload();
    await page.locator(".canvas-stage").waitFor();
    await page.locator('[data-card="img-1"]').click();
    await expect(bar).toHaveCSS("opacity", "1");
    const stage = (await page.locator(".canvas-stage").boundingBox())!;
    const away = () => page.mouse.move(stage.x + 8, stage.y + 8);
    const same = (what: string) =>
      expect
        .poll(async () => (await colour(del)) === (await colour(copy)), {
          message: `${mode}: ${what}`,
        })
        .toBe(true);
    await away();
    await motionSettled(bar);
    await same("pointer away");
    await shot(`selection-delete-rest-${mode}.png`);
    await copy.hover();
    await motionSettled(page);
    await same("pointer on the bar");
    await del.hover();
    await red(`${mode}: pointer on it`);
    await motionSettled(page);
    await shot(`selection-delete-hover-${mode}.png`);
    await away();
    await same("pointer gone again");
    await copy.focus();
    await page.keyboard.press("Tab");
    await expect(del).toBeFocused();
    await red(`${mode}: keyboard on it`);
    await motionSettled(page);
    await shot(`selection-delete-focus-${mode}.png`);
    const axe = await new AxeBuilder({ page })
      .include(".canvas-selection-bar")
      .analyze();
    expect(axe.violations).toEqual([]);
  }
});
