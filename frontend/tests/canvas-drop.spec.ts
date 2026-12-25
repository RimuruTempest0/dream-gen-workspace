// 画布 desktop QA: picture files dragged onto the canvas become cards where they
// are let go. The drag is Chromium's own (CDP Input.dispatchDragEvent with real
// files on disk), so the page gets real File objects. A real drag from Explorer
// is not driven here.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  test,
  expect,
  chromium,
  type Browser,
  type CDPSession,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { MAX_CARDS } from "../src/canvas/script";
import { motionSettled } from "./settle";

test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const shots = process.env.CANVAS_SHOTS;
let browser: Browser;
let page: Page;
let session: CDPSession;
let dir = "";
let canvasID = "";
const made: string[] = [];
const problems: string[] = [];
const files: Record<string, string> = {};

type Card = {
  id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
};
async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
const stage = () => page.locator(".canvas-stage");
const cards = () => page.locator(".canvas-card");
const hint = () => page.locator(".canvas-drop-frame");
const notice = () => page.locator(".ant-notification-notice");
const saved = async () =>
  (await go<{ cards: Card[]; links: unknown[] }>("GetCanvas", canvasID)).cards;
const overlap = (a: Card, b: Card) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const noOverlap = (list: Card[]) =>
  list.every((a, i) => list.slice(i + 1).every((b) => !overlap(a, b)));

/** The canvas with these cards, saved looking at `viewport`, opened afresh. */
async function arrange(
  viewport = { x: 0, y: 0, k: 1 },
  list: unknown[] = [],
  id = canvasID,
) {
  await page.goto("http://wails.localhost/");
  await page.waitForFunction(() => !!window.go?.main?.App);
  const base = await go<Record<string, unknown>>("GetCanvas", id);
  await go("SaveCanvas", { ...base, cards: list, links: [], viewport });
  await page.evaluate((id) => {
    window.location.hash = `#/canvas/${id}`;
  }, id);
  await stage().waitFor();
}
/** A point of the stage in window pixels. */
async function stagePoint(x: number, y: number) {
  const box = (await stage().boundingBox())!;
  return { x: box.x + x, y: box.y + y };
}
type Drag = "dragEnter" | "dragOver" | "drop" | "dragCancel";
async function drag(type: Drag, at: { x: number; y: number }, names: string[]) {
  await session.send("Input.dispatchDragEvent", {
    type,
    x: at.x,
    y: at.y,
    data: {
      items: [],
      files: names.map((n) => files[n]),
      dragOperationsMask: 1,
    },
  });
}
async function dropAt(at: { x: number; y: number }, names: string[]) {
  await drag("dragEnter", at, names);
  await drag("dragOver", at, names);
  await drag("drop", at, names);
}
/** Where a card's middle is, in stage pixels, for this view. */
const middle = (c: Card, v = { x: 0, y: 0, k: 1 }) => ({
  x: (c.x + c.w / 2) * v.k + v.x,
  y: (c.y + c.h / 2) * v.k + v.y,
});
const near = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(Math.abs(a.x - b.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(2);
};

test.beforeAll(async () => {
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts()[0].pages()[0];
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("ResetDesktopQA");
  await go("SetOnboardingEnabled", false);
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "dark");
  await page.goto("http://wails.localhost/");
  await page.waitForFunction(() => !!window.go?.main?.App);
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("console", (m) => {
    if (m.text().startsWith("You are trying to use a blocker on a POP")) return;
    if (m.type() === "error" || m.type() === "warning") problems.push(m.text());
  });
  session = await browser.contexts()[0].newCDPSession(page);
  // Real pictures of different colours, and files that are none.
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "iw-drop-"));
  for (const [i, color] of ["#c33", "#3a3", "#36c", "#c93"].entries()) {
    const data = await page.evaluate((color) => {
      const c = document.createElement("canvas");
      c.width = 80;
      c.height = 60;
      const g = c.getContext("2d")!;
      g.fillStyle = color;
      g.fillRect(0, 0, 80, 60);
      return c.toDataURL("image/png").split(",")[1];
    }, color);
    files[`p${i}`] = path.join(dir, `p${i}.png`);
    fs.writeFileSync(files[`p${i}`], Buffer.from(data, "base64"));
  }
  files.text = path.join(dir, "notes.txt");
  fs.writeFileSync(files.text, "not a picture");
  files.broken = path.join(dir, "broken.png");
  fs.writeFileSync(files.broken, "not a picture either");
  canvasID = (await go<{ id: string }>("CreateCanvas", "拖入图片 QA")).id;
  made.push(canvasID);
});

test.afterAll(async () => {
  await page.goto("http://wails.localhost/").catch(() => {});
  for (const id of made) await go("DeleteCanvas", id).catch(() => {});
  await go("SetOnboardingEnabled", false).catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await go("ResetDesktopQA").catch(() => {});
  await session?.detach().catch(() => {});
  await browser?.close();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  expect(problems).toEqual([]);
});

test("one picture lands where it is let go, selected; one undo takes it back", async () => {
  await arrange();
  const at = await stagePoint(420, 260);
  await drag("dragEnter", at, ["p0"]);
  await drag("dragOver", at, ["p0"]);
  await expect(hint()).toContainText("松开鼠标，图片就放在这里");
  await drag("drop", at, ["p0"]);
  await expect(hint()).toHaveCount(0);
  await expect(cards()).toHaveCount(1);
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(1);
  await expect.poll(async () => (await saved()).length).toBe(1);
  near(middle((await saved())[0]), { x: 420, y: 260 });
  await stage().focus();
  await page.keyboard.press("Control+z");
  await expect(cards()).toHaveCount(0);
});

test("the point is right in a panned and zoomed view, at 150% and 200% screen scaling", async () => {
  const view = { x: -300, y: 120, k: 0.8 };
  try {
    for (const scale of [1.5, 2]) {
      await session.send("Emulation.setDeviceMetricsOverride", {
        width: 1100,
        height: 760,
        deviceScaleFactor: scale,
        mobile: false,
      });
      await arrange(view);
      expect(await page.evaluate(() => window.devicePixelRatio)).toBe(scale);
      await dropAt(await stagePoint(500, 280), ["p0"]);
      await expect.poll(async () => (await saved()).length).toBe(1);
      near(middle((await saved())[0], view), { x: 500, y: 280 });
    }
  } finally {
    await session.send("Emulation.clearDeviceMetricsOverride");
  }
});

test("several at once: round the point, no overlap, one step; what cannot be added is named", async () => {
  await arrange();
  await dropAt(await stagePoint(450, 300), [
    "p0",
    "text",
    "p1",
    "broken",
    "p2",
  ]);
  await expect(cards()).toHaveCount(3);
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(3);
  await expect(notice()).toContainText("有 2 个文件没有添加");
  await expect(notice()).toContainText(
    "notes.txt：只能添加 PNG、JPEG 或 WebP 图片",
  );
  await expect(notice()).toContainText("broken.png：");
  await expect.poll(async () => (await saved()).length).toBe(3);
  const list = await saved();
  expect(noOverlap(list)).toBe(true);
  const mid = list.map((c) => middle(c));
  near(
    {
      x:
        (Math.min(...list.map((c) => c.x)) +
          Math.max(...list.map((c) => c.x + c.w))) /
        2,
      y: mid.reduce((n, p) => n + p.y, 0) / mid.length,
    },
    { x: 450, y: 300 },
  );
  await stage().focus();
  await page.keyboard.press("Control+z");
  await expect(cards()).toHaveCount(0);
});

test("on top of a card: put beside it, not linked", async () => {
  const script = {
    id: "s1",
    kind: "script",
    x: 300,
    y: 150,
    w: 260,
    h: 220,
    text: "清晨的海边。",
  };
  await arrange({ x: 0, y: 0, k: 1 }, [script]);
  await dropAt(await stagePoint(430, 260), ["p0"]);
  await expect.poll(async () => (await saved()).length).toBe(2);
  const now = await go<{ cards: Card[]; links: unknown[] }>(
    "GetCanvas",
    canvasID,
  );
  expect(noOverlap(now.cards)).toBe(true);
  expect(now.links ?? []).toEqual([]);
});

test("let go near an edge, the new cards are brought into view", async () => {
  await arrange();
  const box = (await stage().boundingBox())!;
  await dropAt({ x: box.x + box.width - 5, y: box.y + 40 }, ["p0"]);
  await expect(cards()).toHaveCount(1);
  await expect(cards().first()).toBeInViewport({ ratio: 1 });
  // The 看大图 window over the canvas takes no drop.
  await page.getByRole("button", { name: "看大图" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await dropAt(await stagePoint(200, 200), ["p1"]);
  await page.waitForTimeout(800);
  await page.keyboard.press("Escape");
  await expect(cards()).toHaveCount(1);
});

test("outside the canvas, or with a window open over it, nothing happens and the page stays", async () => {
  await arrange();
  const url = page.url();
  const outside = async (selector: string) => {
    const box = (await page.locator(selector).first().boundingBox())!;
    await dropAt({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, [
      "p0",
    ]);
  };
  for (const selector of [".canvas-toolbar", ".canvas-bar", ".rail"])
    await outside(selector);
  await page.locator('[data-onboarding="entry-images"]').click();
  await expect(page.getByRole("dialog")).toBeVisible();
  const at = await stagePoint(40, 40);
  await dropAt(at, ["p0"]);
  await expect(hint()).toHaveCount(0);
  await page.waitForTimeout(800);
  expect(page.url()).toBe(url);
  await page.keyboard.press("Escape");
  await expect(cards()).toHaveCount(0);
  expect(await saved()).toEqual([]);
});

test("a full canvas takes none of them and says so", async () => {
  const many = Array.from({ length: MAX_CARDS - 1 }, (_, i) => ({
    id: `g${i}`,
    kind: "group",
    x: 5000 + (i % 50) * 500,
    y: Math.floor(i / 50) * 400,
    w: 400,
    h: 300,
  }));
  await arrange({ x: 0, y: 0, k: 1 }, many);
  await dropAt(await stagePoint(300, 200), ["p0", "p1"]);
  await expect(notice()).toContainText(
    `一块画布最多放 ${MAX_CARDS.toLocaleString("zh-CN")} 张卡片`,
  );
  await page.waitForTimeout(800);
  expect((await saved()).length).toBe(MAX_CARDS - 1);
});

test("a dropped link never opens: plain areas, a checkbox, fields that take no text, a select", async () => {
  await arrange();
  const link = "http://127.0.0.1:9/elsewhere";
  const url = page.url();
  const pages = browser.contexts()[0].pages().length;
  // Controls of the page's own kind, put over it for the drop.
  await page.evaluate(() => {
    const box = document.createElement("div");
    box.id = "qa-fields";
    box.style.cssText =
      "position:fixed;left:200px;top:100px;z-index:9999;display:grid;gap:8px;background:#fff;padding:8px";
    box.innerHTML =
      '<p id="qa-plain">plain</p><input id="qa-check" type="checkbox">' +
      '<input id="qa-range" type="range"><input id="qa-readonly" readonly>' +
      '<input id="qa-disabled" disabled><textarea id="qa-area" readonly></textarea>' +
      '<input id="qa-text">';
    document.body.append(box);
  });
  const dropLink = async (selector: string) => {
    const box = (await page.locator(selector).first().boundingBox())!;
    for (const type of ["dragEnter", "dragOver", "drop"] as const)
      await session.send("Input.dispatchDragEvent", {
        type,
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
        data: {
          items: [
            { mimeType: "text/uri-list", data: link },
            { mimeType: "text/plain", data: link },
          ],
          dragOperationsMask: 1,
        },
      });
    await page.waitForTimeout(600);
    expect(page.url(), selector).toBe(url);
    expect(browser.contexts()[0].pages().length, selector).toBe(pages);
  };
  for (const id of [
    "plain",
    "check",
    "range",
    "readonly",
    "disabled",
    "area",
    "text",
  ])
    await dropLink(`#qa-${id}`);
  // A field that can be typed in takes the text of it (an address dragged out
  // of an editor comes this way) and goes nowhere; a bare link is refused.
  await expect(page.locator("#qa-text")).toHaveValue(link);
  await expect(page.locator("#qa-readonly")).toHaveValue("");
  await expect(page.locator("#qa-area")).toHaveValue("");
  await page.locator("#qa-text").fill("");
  const bare = (await page.locator("#qa-text").boundingBox())!;
  for (const type of ["dragEnter", "dragOver", "drop"] as const)
    await session.send("Input.dispatchDragEvent", {
      type,
      x: bare.x + bare.width / 2,
      y: bare.y + bare.height / 2,
      data: {
        items: [{ mimeType: "text/uri-list", data: link }],
        dragOperationsMask: 1,
      },
    });
  await page.waitForTimeout(600);
  await expect(page.locator("#qa-text")).toHaveValue("");
  expect(page.url()).toBe(url);
  await page.evaluate(() => document.getElementById("qa-fields")!.remove());
  await dropLink(".canvas-stage");
  await dropLink(".rail");
  await page.evaluate(() => {
    window.location.hash = "#/pro";
  });
  const select = page.locator(".ant-select").first();
  await expect(select).toBeVisible();
  const workbench = page.url();
  const box = (await select.boundingBox())!;
  for (const type of ["dragEnter", "dragOver", "drop"] as const)
    await session.send("Input.dispatchDragEvent", {
      type,
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
      data: {
        items: [{ mimeType: "text/uri-list", data: link }],
        dragOperationsMask: 1,
      },
    });
  await page.waitForTimeout(600);
  expect(page.url()).toBe(workbench);
  expect(browser.contexts()[0].pages().length).toBe(pages);
});

test("a window taken elsewhere comes back to the app", async () => {
  await page.goto("data:text/html,<p>elsewhere</p>").catch(() => {});
  await page.waitForURL("http://wails.localhost/**", { timeout: 10000 });
  await page.waitForFunction(() => !!window.go?.main?.App);
});

/** The program's import, slowed down and counted. */
async function slowImport(ms: number) {
  await page.evaluate((ms) => {
    const app = window.go!.main!.App!;
    const w = window as unknown as {
      imports: number;
      real?: (...a: unknown[]) => Promise<unknown>;
    };
    w.imports = 0;
    w.real ??= app.ImportCanvasImage as never;
    app.ImportCanvasImage = (async (...a: unknown[]) => {
      w.imports++;
      await new Promise((r) => setTimeout(r, ms));
      return w.real!(...a);
    }) as never;
  }, ms);
}
const imports = () =>
  page.evaluate(() => (window as unknown as { imports: number }).imports);
const realImport = () =>
  page.evaluate(() => {
    const w = window as unknown as { real?: never };
    if (w.real) window.go!.main!.App!.ImportCanvasImage = w.real;
  });

test("while files are read in: progress is said, a second drop waits, and what is in hand is left alone", async () => {
  const script = {
    id: "s1",
    kind: "script",
    x: 0,
    y: 0,
    w: 260,
    h: 220,
    text: "清晨的海边。",
  };
  await arrange({ x: 40, y: 40, k: 1 }, [script]);
  await slowImport(900);
  try {
    await dropAt(await stagePoint(600, 300), ["p0", "p1", "p2"]);
    const progress = page.locator(".canvas-drop-progress");
    await expect(progress).toHaveText("正在添加第 1 张，共 3 张");
    // A second drop is not taken: the progress stays, no invitation to let go.
    await dropAt(await stagePoint(600, 300), ["p3"]);
    await expect(progress).toBeVisible();
    await expect(hint()).toHaveCount(0);
    // The customer goes on with something else: a click on the script card.
    await page.locator('[data-card="s1"]').click({ position: { x: 8, y: 8 } });
    await expect(cards()).toHaveCount(4, { timeout: 10000 });
    await expect(progress).toHaveCount(0);
    await expect(page.locator(".canvas-card.is-selected")).toHaveCount(1);
    await expect(page.locator('[data-card="s1"]')).toHaveClass(/is-selected/);
    expect(await imports()).toBe(3);
  } finally {
    await realImport();
  }
});

test("the canvas left in the middle: nothing more is saved", async () => {
  await arrange();
  await slowImport(700);
  try {
    await dropAt(await stagePoint(300, 200), ["p0", "p1", "p2", "p3"]);
    await expect.poll(imports).toBe(1);
    await page.evaluate(() => {
      window.location.hash = "#/canvas";
    });
    await expect(stage()).toHaveCount(0);
    // What was already read in is said to be in the library.
    await expect(notice()).toContainText(
      "有 1 张图片已存到“作品与素材”，但没有放到画布上",
    );
    await page.waitForTimeout(3000);
    expect(await imports()).toBe(1);
  } finally {
    await realImport();
  }
});

test("files that are no pictures do not count against the 20", async () => {
  await arrange();
  const names = Array.from({ length: 25 }, (_, i) => (i < 20 ? "text" : "p0"));
  await dropAt(await stagePoint(400, 300), names);
  await expect(cards()).toHaveCount(5);
  await expect(notice()).toContainText("有 20 个文件没有添加");
  await expect(notice()).not.toContainText("一次最多添加");
});

test("at most 20 pictures in one drop; a long list of left-out files is cut short and stays", async () => {
  await arrange();
  const names = Array.from({ length: 28 }, (_, i) => (i < 6 ? "text" : "p0"));
  await dropAt(await stagePoint(400, 300), names);
  await expect(cards()).toHaveCount(20, { timeout: 15000 });
  // 6 are no pictures, 2 pictures are beyond the 20.
  await expect(notice()).toContainText("有 8 个文件没有添加");
  await expect(notice()).toContainText("还有 1 个");
  await expect(notice()).toContainText("一次最多添加 20 张图片，另外 2 张");
  await page.waitForTimeout(5500);
  await expect(notice()).toBeVisible();
});

test("a folder with a picture's name, and a drag that brings no file", async () => {
  files.folder = path.join(dir, "folder.png");
  fs.mkdirSync(files.folder, { recursive: true });
  await arrange();
  await dropAt(await stagePoint(400, 300), ["folder"]);
  await expect(notice()).toContainText("folder.png：");
  await expect(notice()).not.toContainText(/[A-Za-z]{4,} [A-Za-z]{4,}/);
  await arrange();
  // A drag that says Files and delivers none cannot be made with CDP.
  await page.evaluate(() => {
    const at = document.querySelector(".canvas-stage")!;
    const data = {
      types: ["Files"],
      files: [],
      dropEffect: "none",
    };
    const e = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(e, "dataTransfer", { value: data });
    Object.assign(e, { clientX: 500, clientY: 300 });
    at.dispatchEvent(e);
  });
  await expect(notice()).toContainText("没有读到文件");
});

test("during the 新手指引 a picture ends the walk, as the import button does", async () => {
  await page.goto("http://wails.localhost/");
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("SetOnboardingEnabled", true);
  const id = (await go<{ id: string }>("CreateCanvas", "指引中拖入")).id;
  made.push(id);
  await page.evaluate((id) => {
    window.location.hash = `#/canvas/${id}`;
  }, id);
  await expect(page.locator(".canvas-tour")).toBeVisible();
  await dropAt(await stagePoint(60, 60), ["p0"]);
  await expect(cards()).toHaveCount(1);
  // Pictures instead of a 文字稿: the walk is over (CanvasTour.tsx).
  await expect(page.locator(".canvas-tour")).toHaveCount(0);
  await go("SetOnboardingEnabled", false);
});

test("five languages: the hint fits the smallest window and passes axe", async () => {
  const words = {
    "zh-CN": "松开鼠标，图片就放在这里",
    en: "Release to put the pictures here",
    vi: "Thả chuột để đặt ảnh vào đây",
    ja: "マウスを離すと、ここに画像を置きます",
    ko: "마우스를 놓으면 여기에 이미지가 놓입니다",
  };
  try {
    await session.send("Emulation.setDeviceMetricsOverride", {
      width: 800,
      height: 600,
      deviceScaleFactor: 1,
      mobile: false,
    });
    for (const mode of ["light", "dark"]) {
      await go("SetAppearance", mode);
      for (const [lang, text] of Object.entries(words)) {
        await go("SetInterfaceLanguage", lang);
        await page.reload();
        await page.waitForFunction(() => !!window.go?.main?.App);
        await arrange();
        const at = await stagePoint(200, 200);
        await drag("dragEnter", at, ["p0"]);
        await drag("dragOver", at, ["p0"]);
        await expect(hint().locator("p")).toHaveText(text);
        expect(
          await hint().evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        await motionSettled(page.locator(".canvas-drop"));
        const axe = await new AxeBuilder({ page })
          .include(".canvas-drop")
          .analyze();
        expect(axe.violations).toEqual([]);
        if (shots) {
          fs.mkdirSync(shots, { recursive: true });
          await page.screenshot({
            path: path.join(shots, `drop-${lang}-${mode}.png`),
          });
        }
        // Out of the window again. (CDP's dragCancel alone fires no dragleave.)
        await drag("dragOver", { x: -10, y: -10 }, ["p0"]);
        await drag("dragCancel", { x: -10, y: -10 }, ["p0"]);
        await expect(hint()).toHaveCount(0);
      }
    }
  } finally {
    await session.send("Emulation.clearDeviceMetricsOverride");
    await go("SetInterfaceLanguage", "zh-CN");
    await go("SetAppearance", "dark");
  }
});

test("a save conflict: nothing is added", async () => {
  await arrange();
  await go("SaveCanvas", await go("GetCanvas", canvasID));
  // A pan makes this page save, and the save is refused.
  await page.mouse.move(
    ...(Object.values(await stagePoint(60, 60)) as [number, number]),
  );
  await page.mouse.wheel(40, 0);
  await expect(page.getByRole("dialog")).toBeVisible({ timeout: 8000 });
  await dropAt(await stagePoint(30, 30), ["p0"]);
  await page.waitForTimeout(800);
  await expect(cards()).toHaveCount(0);
});

test("the workbench takes a dropped reference picture; elsewhere a drop is refused", async () => {
  await page.goto("http://wails.localhost/");
  await page.waitForFunction(() => !!window.go?.main?.App);
  for (const route of ["#/assets", "#/pro"]) {
    await page.evaluate((r) => {
      window.location.hash = r;
    }, route);
    await page.waitForTimeout(600);
    const url = page.url();
    await dropAt({ x: 500, y: 20 }, ["p3"]);
    await page.waitForTimeout(500);
    expect(page.url()).toBe(url);
  }
  const area = page.locator(".reference-area");
  await area.scrollIntoViewIfNeeded();
  const box = (await area.boundingBox())!;
  await dropAt({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, ["p3"]);
  await expect(area.locator(".reference")).toHaveCount(1);
});
