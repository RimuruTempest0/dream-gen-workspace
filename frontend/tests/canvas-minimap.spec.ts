// 画布 (0.9.11) desktop QA: collapsible minimap above ZoomControls, click/drag
// viewport jump, persistence of collapse toggle, empty-canvas auto-hide,
// narrow-window non-overlap, 5 languages, light/dark modes, and accessibility.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { motionSettled } from "./settle";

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
      g.fillStyle = `hsl(${(n * 83) % 360} 50% 45%)`;
      g.fillRect(0, 0, w, h);
      const blob = await c.convertToBlob({ type: "image/png" });
      const b64: string = await new Promise((r) => {
        const fr = new FileReader();
        fr.onload = () => r(String(fr.result).split(",")[1]);
        fr.readAsDataURL(blob);
      });
      const name = `minimap-qa-${n}.png`;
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
  view?: { x: number; y: number; k: number };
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
  await page.evaluate(() =>
    localStorage.removeItem("canvas-minimap-collapsed"),
  );
  assets = await seed(1);
  const created = await go<Stored>("CreateCanvas", "小地图 QA");
  canvasID = created.id;
});

test.afterAll(async () => {
  if (canvasID) await go("DeleteCanvas", canvasID).catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await page
    .evaluate(() => localStorage.removeItem("canvas-minimap-collapsed"))
    .catch(() => {});
  await browser?.close();
  expect(problems).toEqual([]);
});

test("hides minimap on empty canvas and renders above ZoomControls when cards exist", async () => {
  await openCanvas();
  await expect(page.locator(".canvas-minimap")).toHaveCount(0);

  const base = await go<Stored>("GetCanvas", canvasID);
  base.cards = [
    {
      id: "grp1",
      kind: "group",
      x: 40,
      y: 40,
      w: 520,
      h: 320,
      title: "组一",
    },
    {
      id: "img1",
      kind: "image",
      x: 80,
      y: 100,
      w: 200,
      h: 140,
      assetID: assets[0].id,
    },
    {
      id: "sc1",
      kind: "script",
      x: 1600,
      y: 900,
      w: 260,
      h: 220,
      text: "远处文字稿",
    },
  ];
  await go("SaveCanvas", base);
  await page.reload();
  await page.locator(".canvas-stage").waitFor();

  const minimap = page.locator(".canvas-minimap");
  await expect(minimap).toBeVisible();
  await expect(minimap.locator(".canvas-minimap-card.is-group")).toHaveCount(1);
  await expect(minimap.locator(".canvas-minimap-card.is-image")).toHaveCount(1);
  await expect(minimap.locator(".canvas-minimap-card.is-doc")).toHaveCount(1);
  await expect(minimap.locator(".canvas-minimap-viewport")).toHaveCount(1);

  const mapBox = await minimap.boundingBox();
  const zoomBox = await page.locator(".canvas-zoom").boundingBox();
  expect(mapBox).not.toBeNull();
  expect(zoomBox).not.toBeNull();
  expect(mapBox!.y + mapBox!.height).toBeLessThanOrEqual(zoomBox!.y);
});

test("clicking and dragging inside minimap pans viewport and persists after release", async () => {
  await openCanvas();
  const minimap = page.locator(".canvas-minimap");
  await expect(minimap).toBeVisible();

  const beforeTransform = await page
    .locator(".canvas-layer")
    .evaluate((el) => (el as HTMLElement).style.transform);

  const box = (await minimap.boundingBox())!;
  // Click near bottom-right where the distant script card sits, then drag slightly.
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.78);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.85, box.y + box.height * 0.82, {
    steps: 4,
  });
  await page.mouse.up();

  const afterTransform = await page
    .locator(".canvas-layer")
    .evaluate((el) => (el as HTMLElement).style.transform);
  expect(afterTransform).not.toBe(beforeTransform);
});

test("collapse toggle hides minimap and persists across reload", async () => {
  await openCanvas();
  const toggle = page.locator(".canvas-minimap-toggle");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".canvas-minimap")).toBeVisible();

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".canvas-minimap")).toHaveCount(0);

  await page.reload();
  await page.locator(".canvas-stage").waitFor();
  await expect(page.locator(".canvas-minimap-toggle")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(page.locator(".canvas-minimap")).toHaveCount(0);

  // Restore expanded state
  await page.locator(".canvas-minimap-toggle").click();
  await expect(page.locator(".canvas-minimap")).toBeVisible();
});

test("narrow window avoids overlap between minimap, zoom controls, and toolbar", async () => {
  const original = page.viewportSize();
  await page.setViewportSize({ width: 720, height: 640 });
  await openCanvas();

  const mapBox = (await page.locator(".canvas-minimap").boundingBox())!;
  const zoomBox = (await page.locator(".canvas-zoom").boundingBox())!;
  const barBox = (await page.locator(".canvas-toolbar").boundingBox())!;

  const overlaps = (
    a: { x: number; y: number; width: number; height: number },
    b: { x: number; y: number; width: number; height: number },
  ) =>
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y;

  expect(overlaps(barBox, zoomBox)).toBe(false);
  expect(overlaps(barBox, mapBox)).toBe(false);
  expect(overlaps(mapBox, zoomBox)).toBe(false);

  if (original) {
    await page.setViewportSize(original);
  }
});

test("supports five languages, light/dark modes, and passes axe accessibility", async () => {
  const expected: Record<string, string> = {
    "zh-CN": "画布小地图",
    en: "Canvas minimap",
    vi: "Bản đồ thu nhỏ",
    ja: "キャンバスミニマップ",
    ko: "캔버스 미니맵",
  };
  await openCanvas();
  for (const [lang, label] of Object.entries(expected)) {
    await go("SetInterfaceLanguage", lang);
    await page.reload();
    await page.locator(".canvas-stage").waitFor();
    await expect(page.locator(".canvas-minimap")).toHaveAttribute(
      "aria-label",
      label,
    );
  }
  await go("SetInterfaceLanguage", "zh-CN");

  for (const mode of ["light", "dark"] as const) {
    await go("SetAppearance", mode);
    await page.reload();
    await page.locator(".canvas-stage").waitFor();
    await expect(page.locator("html")).toHaveAttribute("data-mode", mode);
    await expect(page.locator(".canvas-minimap")).toBeVisible();
    await motionSettled(page);
    const axe = await new AxeBuilder({ page })
      .include(".canvas-minimap")
      .include(".canvas-zoom")
      .analyze();
    expect(axe.violations).toEqual([]);
  }
});
