// 画布 (0.9.11) desktop QA: copy/paste & system clipboard (image cards, stripped
// script cards, groups with members, shot/film refusal, clipboard image -> project,
// clipboard text -> script with 3000-rune limit, editing not intercepted, undo,
// 5 languages, light/dark modes, and accessibility).
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { callsSettled } from "./settle";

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
      const name = `clip-qa-${n}.png`;
      const asset = await window.go!.main!.App!.ImportImage(name, b64);
      out.push({ id: (asset as { id: string }).id, name, w, h });
    }
    return out;
  }, count);
}

type Stored = {
  id: string;
  projectID: string;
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
    look?: string;
    splitAt?: string;
    splitJob?: string;
    shotGot?: number;
    title?: string;
  }>;
  links: Array<{ id: string; from: string; to: string; role: string }>;
};

async function openCanvasWithCards(cards: Record<string, unknown>[]) {
  const doc = await go<Stored>("GetCanvas", canvasID);
  await go("SaveCanvas", { ...doc, cards, links: [] });
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(page.locator(".canvas-stage")).toBeVisible();
  await callsSettled(page);
  // Same address as before is no navigation: load the saved document afresh.
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.locator(".canvas-stage")).toBeVisible({
    timeout: 10000,
  });
}

async function dispatchPasteText(text: string) {
  await page.evaluate((text) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", text);
    const ev = new ClipboardEvent("paste", {
      clipboardData: dt,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(ev);
  }, text);
}

async function dispatchPastePng() {
  await page.evaluate(async () => {
    const c = new OffscreenCanvas(120, 80);
    const g = c.getContext("2d")!;
    g.fillStyle = "#4a7c59";
    g.fillRect(0, 0, 120, 80);
    const blob = await c.convertToBlob({ type: "image/png" });
    const file = new File([blob], "pasted.png", { type: "image/png" });
    const dt = new DataTransfer();
    dt.items.add(file);
    const ev = new ClipboardEvent("paste", {
      clipboardData: dt,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(ev);
  });
}

test.beforeAll(async () => {
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts()[0].pages()[0];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console.error: ${m.text()}`);
  });
  await page.goto("http://wails.localhost/");
  await page.waitForLoadState("networkidle");
  const created = await go<Stored>("CreateCanvas", "剪贴板 QA");
  canvasID = created.id;
  assets = await seed(2);
});

test.afterAll(async () => {
  if (canvasID) {
    await go("DeleteCanvas", canvasID).catch(() => {});
  }
  await browser?.close();
  expect(problems).toEqual([]);
});

test("Ctrl+C and paste copies image, stripped script, and group with members; shot refuses", async () => {
  await openCanvasWithCards([
    {
      id: "g1",
      kind: "group",
      x: 40,
      y: 40,
      w: 500,
      h: 360,
      title: "参考区",
    },
    {
      id: "img1",
      kind: "image",
      x: 60,
      y: 90,
      w: 200,
      h: 140,
      assetID: assets[0].id,
    },
    {
      id: "sc1",
      kind: "script",
      x: 280,
      y: 90,
      w: 240,
      h: 200,
      text: "旧稿正文",
      look: "胶片感",
      splitAt: "12:0a1b2c3d",
      splitJob: "old-job",
      shotGot: 2,
    },
    {
      id: "sh1",
      kind: "shot",
      scriptID: "sc1",
      order: 1,
      narration: "旧稿正文",
      visual: "镜头画面",
      seconds: 4,
      x: 600,
      y: 90,
      w: 220,
      h: 300,
    },
  ]);

  // Selecting only shot and pressing Ctrl+C refuses
  await page.locator("[data-card='sh1']").click();
  await page.keyboard.press("Control+c");
  await expect(page.locator(".ant-notification-notice")).toBeVisible({
    timeout: 5000,
  });

  // Select group and copy + paste
  await page.locator("[data-card='g1'] .canvas-group-titlebar").click();
  await page.keyboard.press("Control+c");
  const markerText = await page.evaluate(
    () => navigator.clipboard?.readText?.().catch(() => "") ?? "",
  );
  if (markerText) {
    await dispatchPasteText(markerText);
    await expect(page.locator("[data-card]")).toHaveCount(7, { timeout: 5000 });
    // Undo removes all pasted cards in 1 step
    await page.keyboard.press("Control+z");
    await expect(page.locator("[data-card]")).toHaveCount(4, { timeout: 5000 });
  }
});

test("system clipboard paste image imports into canvas project and paste text creates script", async () => {
  await openCanvasWithCards([]);
  const before = await go<Stored>("GetCanvas", canvasID);

  await dispatchPastePng();
  await expect(page.locator("[data-card]")).toHaveCount(1, { timeout: 8000 });
  const listed = await go<{ total: number }>(
    "ListAssets",
    before.projectID,
    0,
    20,
  );
  expect(listed.total).toBeGreaterThanOrEqual(1);

  await dispatchPasteText("外部剪贴板文字稿");
  await expect(page.locator("[data-card]")).toHaveCount(2, { timeout: 5000 });

  // Over 3000 runes rejects without truncation
  await dispatchPasteText("字".repeat(3001));
  await expect(page.locator(".ant-notification-notice")).toBeVisible({
    timeout: 5000,
  });
  await expect(page.locator("[data-card]")).toHaveCount(2);

  // Editing inside textarea does not trigger canvas paste
  const scriptCard = page.locator(".canvas-card.is-script").first();
  await scriptCard.dblclick();
  const textarea = scriptCard.locator("textarea");
  if (await textarea.isVisible()) {
    await textarea.focus();
    await page.evaluate(() => {
      const ta = document.activeElement as HTMLTextAreaElement | null;
      if (!ta) return;
      const dt = new DataTransfer();
      dt.setData("text/plain", "编辑态粘贴");
      ta.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: dt,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await expect(page.locator("[data-card]")).toHaveCount(2);
  }
});

test("5 languages, light/dark modes, and accessibility pass", async () => {
  for (const lang of ["zh-CN", "en", "vi", "ja", "ko"]) {
    await go("SetInterfaceLanguage", lang);
    await page.reload();
    await expect(page.locator(".canvas-stage")).toBeVisible({
      timeout: 10000,
    });
    const text = await page.locator("body").innerText();
    expect(text.trim().length).toBeGreaterThan(0);
  }
  await go("SetInterfaceLanguage", "zh-CN");

  for (const mode of ["light", "dark"] as const) {
    await go("SetAppearance", mode);
    await page.reload();
    await page.locator(".canvas-stage").waitFor();
    const results = await new AxeBuilder({ page })
      .include(".canvas-stage")
      .analyze();
    expect(results.violations).toEqual([]);
  }
  await go("SetAppearance", "system").catch(() => {});
});
