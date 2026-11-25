// 画布 (0.9.0) desktop QA: the list (create, rename, delete with its confirm),
// the editor (adding images from the works, dragging, zooming, panning,
// selecting, resizing, undo, delete, saving and reloading, a refused save), the
// five languages and 明 / 暗, and 100 images on one canvas for pan and zoom
// speed. Images are made in the page, so no service is called and nothing is
// billed. Set CANVAS_SHOTS to a folder to also keep screenshots there.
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
test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const shots = process.env.CANVAS_SHOTS;
let browser: Browser, page: Page;
let assets: { id: string; name: string; w: number; h: number }[] = [];
let canvasID = "";
// Errors and warnings the page logged while the canvas was used.
const problems: string[] = [];

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
async function shot(name: string) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, name) });
}
// Pictures drawn in the page: a gradient with a number on it, saved as works.
async function seed(count: number, size = [800, 600], offset = 0) {
  return page.evaluate(
    async ({ count, size, offset }) => {
      const out: { id: string; name: string; w: number; h: number }[] = [];
      const shapes = [
        [1, 1],
        [4, 3],
        [3, 4],
        [16, 9],
        [9, 16],
      ];
      for (let i = 0; i < count; i++) {
        const n = offset + i + 1;
        const [a, b] = shapes[n % shapes.length];
        const long = size[0];
        const w = a >= b ? long : Math.round((long * a) / b);
        const h = a >= b ? Math.round((long * b) / a) : long;
        const c = new OffscreenCanvas(w, h);
        const g = c.getContext("2d")!;
        const hue = (n * 47) % 360;
        const gr = g.createLinearGradient(0, 0, w, h);
        gr.addColorStop(0, `hsl(${hue} 55% 55%)`);
        gr.addColorStop(1, `hsl(${hue + 40} 60% 28%)`);
        g.fillStyle = gr;
        g.fillRect(0, 0, w, h);
        g.fillStyle = "#fff";
        g.font = `bold ${Math.min(w, h) / 3}px sans-serif`;
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText(String(n), w / 2, h / 2);
        const blob = await c.convertToBlob({ type: "image/png" });
        const b64: string = await new Promise((r) => {
          const fr = new FileReader();
          fr.onload = () => r(String(fr.result).split(",")[1]);
          fr.readAsDataURL(blob);
        });
        const name = `seed-${n}.png`;
        const asset = await window.go!.main!.App!.ImportImage(name, b64);
        out.push({ id: (asset as { id: string }).id, name, w, h });
      }
      return out;
    },
    { count, size, offset },
  );
}
const cards = () => page.locator("[data-card]");
// The layer's place and zoom, as the page set them.
async function view() {
  return page.evaluate(() => {
    const m = new DOMMatrix(
      getComputedStyle(document.querySelector(".canvas-layer")!).transform,
    );
    return { x: m.e, y: m.f, k: m.a };
  });
}
// Where a card is on the canvas (canvas units), from its element.
async function place(card: Locator) {
  return card.evaluate((el) => {
    const m = new DOMMatrix(getComputedStyle(el).transform);
    return {
      x: m.e,
      y: m.f,
      w: (el as HTMLElement).offsetWidth,
      h: (el as HTMLElement).offsetHeight,
    };
  });
}
async function centerOf(card: Locator) {
  const b = (await card.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
async function drag(
  from: { x: number; y: number },
  by: { x: number; y: number },
) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + by.x / 2, from.y + by.y / 2, { steps: 4 });
  await page.mouse.move(from.x + by.x, from.y + by.y, { steps: 4 });
  await page.mouse.up();
}
const saved = () =>
  expect(page.locator(".canvas-status")).toHaveText("已保存", {
    timeout: 8000,
  });
async function stored() {
  return go<{
    revision: number;
    viewport: { x: number; y: number; k: number };
    cards: {
      id: string;
      x: number;
      y: number;
      w: number;
      h: number;
      assetID: string;
    }[];
    links: unknown[];
    name: string;
  }>("GetCanvas", canvasID);
}
async function openEditor() {
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(page.locator(".canvas-stage")).toBeVisible();
}

test.beforeAll(async () => {
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts().flatMap((c) => c.pages())[0];
  await page.waitForFunction(() => !!window.go?.main?.App);
  await page.evaluate(async () => window.go!.main!.App!.ResetDesktopQA());
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("SetAppearance", "dark");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning")
      problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  assets = await seed(6);
});
test.afterAll(async () => {
  await go("SetAppearance", "system").catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await browser?.close();
});

test("the list starts empty and says in plain words what a canvas is", async () => {
  await page.getByRole("link", { name: "画布", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "画布", level: 1 }),
  ).toBeVisible();
  await expect(page.getByText("还没有画布")).toBeVisible();
  await expect(page.getByText(/图片本身不会被改动/)).toBeVisible();
  await expect(
    page.getByRole("link", { name: "画布", exact: true }),
  ).toHaveClass(/active/);
  await shot("list-empty-dark.png");
});

test("creating a canvas asks for a name and opens it empty", async () => {
  await page.getByRole("button", { name: "新建画布" }).first().click();
  const dialog = page.getByRole("dialog");
  const name = dialog.getByLabel("画布名称");
  await name.fill("   ");
  await dialog.getByRole("button", { name: "创建" }).click();
  await expect(dialog.getByText("请填写画布名称")).toBeVisible();
  await name.fill("春季上新");
  await dialog.getByRole("button", { name: "创建" }).click();
  await expect(page.locator(".canvas-stage")).toBeVisible();
  canvasID = page.url().split("/canvas/")[1];
  expect(canvasID).toMatch(/^[0-9a-f]{32}$/);
  await expect(
    page.getByRole("heading", { name: "春季上新", level: 1 }),
  ).toBeVisible();
  await expect(page.getByText("这块画布还是空的")).toBeVisible();
  await expect(page.locator(".canvas-status")).toHaveText("已保存");
  // The editor takes the whole area beside the rail; the rail still marks 画布.
  await expect(
    page.getByRole("link", { name: "画布", exact: true }),
  ).toHaveClass(/active/);
  await shot("editor-empty-dark.png");
});

test("adding from the works puts the images near the centre without overlap", async () => {
  await page.getByRole("button", { name: "从作品添加" }).click();
  const dialog = page.getByRole("dialog");
  // Nothing picked yet: the add button is off.
  await expect(
    dialog.getByRole("button", { name: /^添加 0 张/ }),
  ).toBeDisabled();
  for (const a of assets.slice(0, 4))
    await dialog.getByRole("button", { name: `选择 ${a.name}` }).click();
  await expect(dialog.getByText("已选 4 张")).toBeVisible();
  // Picking again takes it back.
  await dialog.getByRole("button", { name: `选择 ${assets[3].name}` }).click();
  await dialog.getByRole("button", { name: "添加 3 张" }).click();
  await expect(dialog).toBeHidden();
  await expect(cards()).toHaveCount(3);
  // They are selected, laid out around the middle of the viewport, apart.
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(3);
  const stage = (await page.locator(".canvas-stage").boundingBox())!;
  const boxes = [];
  for (let i = 0; i < 3; i++) boxes.push((await cards().nth(i).boundingBox())!);
  const union = {
    x0: Math.min(...boxes.map((b) => b.x)),
    y0: Math.min(...boxes.map((b) => b.y)),
    x1: Math.max(...boxes.map((b) => b.x + b.width)),
    y1: Math.max(...boxes.map((b) => b.y + b.height)),
  };
  expect(
    Math.abs((union.x0 + union.x1) / 2 - (stage.x + stage.width / 2)),
  ).toBeLessThan(40);
  expect(
    Math.abs((union.y0 + union.y1) / 2 - (stage.y + stage.height / 2)),
  ).toBeLessThan(40);
  for (let i = 0; i < 3; i++)
    for (let j = i + 1; j < 3; j++) {
      const a = boxes[i],
        b = boxes[j];
      const apart =
        a.x + a.width <= b.x ||
        b.x + b.width <= a.x ||
        a.y + a.height <= b.y ||
        b.y + b.height <= a.y;
      expect(apart, `cards ${i} and ${j} overlap`).toBe(true);
    }
  // Each card has its image's own proportions.
  for (let i = 0; i < 3; i++) {
    const p = await place(cards().nth(i));
    expect(p.w / p.h).toBeCloseTo(assets[i].w / assets[i].h, 1);
  }
  // A second batch lands in free space too.
  await page.getByRole("button", { name: "从作品添加" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: `选择 ${assets[3].name}` })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "添加 1 张" })
    .click();
  await expect(cards()).toHaveCount(4);
  const all = [];
  for (let i = 0; i < 4; i++) all.push(await place(cards().nth(i)));
  for (let i = 0; i < 4; i++)
    for (let j = i + 1; j < 4; j++) {
      const a = all[i],
        b = all[j];
      expect(
        a.x + a.w <= b.x ||
          b.x + b.w <= a.x ||
          a.y + a.h <= b.y ||
          b.y + b.h <= a.y,
      ).toBe(true);
    }
  await saved();
  expect((await stored()).cards).toHaveLength(4);
  await shot("editor-cards-dark.png");
});

test("images are asked for by address, are not draggable, and the size follows the zoom", async () => {
  const img = cards().first().locator("img");
  await expect(img).toHaveAttribute("src", /^\/media\/[0-9a-f]+\?size=thumb$/);
  await expect(img).toHaveAttribute("draggable", "false");
  expect(
    await img.evaluate((el) =>
      getComputedStyle(el).getPropertyValue("-webkit-user-drag"),
    ),
  ).toBe("none");
  // The browser's own image drag never starts.
  const prevented = await img.evaluate((el) => {
    const e = new DragEvent("dragstart", { bubbles: true, cancelable: true });
    el.dispatchEvent(e);
    return e.defaultPrevented;
  });
  expect(prevented).toBe(true);
  // The size asked for follows the card's size on screen in device pixels:
  // up to 320 the thumbnail, up to 1024 the preview, above that the original.
  const tierOf = (src: string) => /size=(\w+)/.exec(src)![1];
  const expected = (px: number) =>
    px > 1024 ? "full" : px > 320 ? "preview" : "thumb";
  const seen: string[] = [];
  for (let i = 0; i < 14; i++) {
    const px = await img.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return Math.max(r.width, r.height) * devicePixelRatio;
    });
    // Cards settle a moment after the zoom stops; hysteresis only keeps a
    // tier near its edge, so away from the edges the answer is exact.
    const near = [320, 1024].some((e) => Math.abs(px / e - 1) < 0.3);
    if (!near)
      await expect
        .poll(async () => tierOf((await img.getAttribute("src"))!), {
          timeout: 5000,
        })
        .toBe(expected(px));
    seen.push(tierOf((await img.getAttribute("src"))!));
    const at = await centerOf(cards().first());
    await page.mouse.move(at.x, at.y);
    await page.mouse.wheel(0, -100);
    await expect(img).toBeVisible();
  }
  expect(seen[0]).toBe("thumb");
  expect(seen).toContain("preview");
  await expect(img).toHaveAttribute("src", /size=full$/, { timeout: 5000 });
  // Zooming back out returns to the thumbnail once the card is clearly small.
  for (let i = 0; i < 16; i++) {
    const at = await centerOf(cards().first());
    await page.mouse.move(at.x, at.y);
    await page.mouse.wheel(0, 100);
  }
  await expect(img).toHaveAttribute("src", /size=thumb$/, { timeout: 5000 });
});

test("the wheel zooms around the cursor within 10% to 400%", async () => {
  await page.getByRole("button", { name: "回到 100%" }).click();
  await expect(page.locator(".canvas-zoom-level")).toHaveText("100%");
  const stage = (await page.locator(".canvas-stage").boundingBox())!;
  // The canvas point under the cursor stays under it.
  const cursor = {
    x: stage.x + stage.width * 0.7,
    y: stage.y + stage.height * 0.4,
  };
  const before = await view();
  const worldBefore = {
    x: (cursor.x - stage.x - before.x) / before.k,
    y: (cursor.y - stage.y - before.y) / before.k,
  };
  await page.mouse.move(cursor.x, cursor.y);
  await page.mouse.wheel(0, -300);
  await expect.poll(async () => (await view()).k).toBeGreaterThan(1.3);
  const after = await view();
  expect((cursor.x - stage.x - after.x) / after.k).toBeCloseTo(
    worldBefore.x,
    0,
  );
  expect((cursor.y - stage.y - after.y) / after.k).toBeCloseTo(
    worldBefore.y,
    0,
  );
  await expect(page.locator(".canvas-zoom-level")).not.toHaveText("100%");
  // Limits.
  for (let i = 0; i < 30; i++) await page.mouse.wheel(0, -400);
  await expect.poll(async () => (await view()).k).toBeCloseTo(4, 2);
  await expect(page.locator(".canvas-zoom-level")).toHaveText("400%");
  for (let i = 0; i < 60; i++) await page.mouse.wheel(0, 400);
  await expect.poll(async () => (await view()).k).toBeCloseTo(0.1, 2);
  await expect(page.locator(".canvas-zoom-level")).toHaveText("10%");
  // Buttons: in, out, 100%, all cards.
  await page.getByRole("button", { name: "回到 100%" }).click();
  await page.getByRole("button", { name: "放大" }).click();
  await expect(page.locator(".canvas-zoom-level")).toHaveText("125%");
  await page.getByRole("button", { name: "缩小" }).click();
  await page.getByRole("button", { name: "缩小" }).click();
  await expect(page.locator(".canvas-zoom-level")).toHaveText("80%");
  await page.getByRole("button", { name: "显示全部卡片" }).click();
  await expect.poll(async () => (await view()).k).toBeLessThanOrEqual(1);
  for (let i = 0; i < 4; i++) {
    const b = (await cards().nth(i).boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(stage.x - 1);
    expect(b.x + b.width).toBeLessThanOrEqual(stage.x + stage.width + 1);
    expect(b.y).toBeGreaterThanOrEqual(stage.y - 1);
    expect(b.y + b.height).toBeLessThanOrEqual(stage.y + stage.height + 1);
  }
  await page.getByRole("button", { name: "回到 100%" }).click();
});

test("dragging the background or holding Space pans; Shift + drag selects a box", async () => {
  const start = await view();
  // The background.
  await page.mouse.click(300, 700); // a click on empty ground clears the selection
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(0);
  await drag({ x: 320, y: 760 }, { x: 90, y: -40 });
  await expect.poll(async () => (await view()).x).toBeCloseTo(start.x + 90, 0);
  expect((await view()).y).toBeCloseTo(start.y - 40, 0);
  // Space and a drag that starts on a card moves the view, not the card.
  const card = cards().first();
  const before = await place(card);
  const at = await centerOf(card);
  await page.keyboard.down("Space");
  await expect(page.locator(".canvas-stage")).toHaveClass(/is-space/);
  await drag(at, { x: 50, y: 30 });
  await page.keyboard.up("Space");
  expect(await place(card)).toEqual(before);
  await expect.poll(async () => (await view()).x).toBeCloseTo(start.x + 140, 0);
  // The middle button.
  const mid = await view();
  await page.mouse.move(400, 760);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(430, 740, { steps: 3 });
  await page.mouse.up({ button: "middle" });
  await expect.poll(async () => (await view()).x).toBeCloseTo(mid.x + 30, 0);
  // Box selection with Shift.
  await page.getByRole("button", { name: "显示全部卡片" }).click();
  const stage = (await page.locator(".canvas-stage").boundingBox())!;
  await page.keyboard.down("Shift");
  await drag(
    { x: stage.x + 4, y: stage.y + 4 },
    { x: stage.width - 8, y: stage.height - 8 },
  );
  await page.keyboard.up("Shift");
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(4);
  await expect(
    page.getByRole("button", { name: /^删除所选（4）/ }),
  ).toBeEnabled();
  await page.mouse.click(stage.x + stage.width - 30, stage.y + 30);
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(0);
  await page.getByRole("button", { name: "回到 100%" }).click();
});

test("dragging moves a card, many selected cards together, as one undo step", async () => {
  const card = cards().nth(0);
  const other = cards().nth(1);
  const p0 = await place(card);
  const o0 = await place(other);
  await drag(await centerOf(card), { x: 130, y: 70 });
  const p1 = await place(card);
  expect(p1.x - p0.x).toBeCloseTo(130, 0);
  expect(p1.y - p0.y).toBeCloseTo(70, 0);
  expect(await place(other)).toEqual(o0);
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(1);
  // Shift + click adds, then both move together.
  await page.keyboard.down("Shift");
  await page.mouse.click(
    ...(Object.values(await centerOf(other)) as [number, number]),
  );
  await page.keyboard.up("Shift");
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(2);
  await drag(await centerOf(other), { x: -60, y: 90 });
  const p2 = await place(card);
  const o2 = await place(other);
  expect(p2.x - p1.x).toBeCloseTo(-60, 0);
  expect(o2.y - o0.y).toBeCloseTo(90, 0);
  // Shift + click on a selected card takes it out.
  await page.keyboard.down("Shift");
  await page.mouse.click(
    ...(Object.values(await centerOf(other)) as [number, number]),
  );
  await page.keyboard.up("Shift");
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(1);
  // Undo: one step each, newest first; redo brings them back.
  await page.keyboard.press("Control+z");
  expect(await place(card)).toEqual(p1);
  expect(await place(other)).toEqual(o0);
  await page.keyboard.press("Control+z");
  expect(await place(card)).toEqual(p0);
  await page.keyboard.press("Control+y");
  expect(await place(card)).toEqual(p1);
  await page.keyboard.press("Control+Shift+z");
  expect(await place(card)).toEqual(p2);
  await page.getByRole("button", { name: "撤销" }).click();
  expect(await place(card)).toEqual(p1);
  await page.getByRole("button", { name: "重做" }).click();
  expect(await place(card)).toEqual(p2);
  // Back to where it started for what follows.
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  expect(await place(card)).toEqual(p0);
  expect(await place(other)).toEqual(o0);
  await saved();
});

test("a corner resizes the card and keeps its proportions", async () => {
  const card = cards().nth(1);
  await page.mouse.click(
    ...(Object.values(await centerOf(card)) as [number, number]),
  );
  await expect(card.locator("[data-handle]")).toHaveCount(4);
  const before = await place(card);
  const handle = (await card.locator(".canvas-handle-se").boundingBox())!;
  const from = {
    x: handle.x + handle.width / 2,
    y: handle.y + handle.height / 2,
  };
  await drag(from, { x: 90, y: 20 });
  const after = await place(card);
  expect(after.w / after.h).toBeCloseTo(before.w / before.h, 1);
  expect(after.w).toBeGreaterThan(before.w);
  // The opposite corner (top left) stays.
  expect(after.x).toBeCloseTo(before.x, 0);
  expect(after.y).toBeCloseTo(before.y, 0);
  // One step to undo.
  await page.keyboard.press("Control+z");
  const undone = await place(card);
  expect(undone.w).toBeCloseTo(before.w, 0);
  expect(undone.h).toBeCloseTo(before.h, 0);
  // Several selected: no handles.
  await page.keyboard.press("Control+a");
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(4);
  await expect(page.locator("[data-handle]")).toHaveCount(0);
});

test("Delete removes cards, not the images; undo brings them back", async () => {
  const before = (await go<{ total: number }>("ListAssets", "", 0, 50)).total;
  await page.mouse.click(300, 700);
  await page.mouse.click(
    ...(Object.values(await centerOf(cards().nth(0))) as [number, number]),
  );
  await page.keyboard.press("Delete");
  await expect(cards()).toHaveCount(3);
  await page.keyboard.press("Control+z");
  await expect(cards()).toHaveCount(4);
  await page.mouse.click(
    ...(Object.values(await centerOf(cards().nth(0))) as [number, number]),
  );
  await page.getByRole("button", { name: /^删除所选（1）/ }).click();
  await expect(cards()).toHaveCount(3);
  await page.keyboard.press("Control+z");
  await expect(cards()).toHaveCount(4);
  await page.keyboard.press("Control+Shift+z");
  await expect(cards()).toHaveCount(3);
  await page.keyboard.press("Control+z");
  expect((await go<{ total: number }>("ListAssets", "", 0, 50)).total).toBe(
    before,
  );
});

test("shortcuts stay off while a dialog is open", async () => {
  await page.getByRole("button", { name: "从作品添加" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => !!document.activeElement?.closest(".ant-modal-wrap")),
    )
    .toBe(true);
  // The picker is open: Delete must not remove the card behind it.
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  await expect(cards()).toHaveCount(4);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
});

test("arrow keys nudge the selection and a run of presses is one step", async () => {
  const card = cards().nth(2);
  await page.mouse.click(
    ...(Object.values(await centerOf(card)) as [number, number]),
  );
  const p0 = await place(card);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  const p1 = await place(card);
  expect(p1.x - p0.x).toBe(20);
  expect(p1.y - p0.y).toBe(50);
  await page.keyboard.press("Control+z");
  expect(await place(card)).toEqual(p0);
});

test("changes are saved on their own, with the viewport, and survive a reload", async () => {
  await saved();
  const card = cards().nth(0);
  await drag(await centerOf(card), { x: 40, y: 25 });
  await expect(page.locator(".canvas-status")).toHaveText(
    /有改动|正在保存|已保存/,
  );
  await saved();
  const domCards = [];
  for (let i = 0; i < 4; i++) domCards.push(await place(cards().nth(i)));
  const v = await view();
  const server = await stored();
  expect(server.cards).toHaveLength(4);
  for (let i = 0; i < 4; i++) {
    expect(server.cards[i].x).toBeCloseTo(domCards[i].x, 0);
    expect(server.cards[i].y).toBeCloseTo(domCards[i].y, 0);
    expect(server.cards[i].w).toBeCloseTo(domCards[i].w, 0);
  }
  // Pan and zoom are saved too.
  await page.mouse.move(600, 500);
  await page.mouse.wheel(0, -200);
  await drag({ x: 330, y: 760 }, { x: -70, y: -30 });
  await saved();
  const v2 = await view();
  expect(v2.k).not.toBeCloseTo(v.k, 2);
  await expect
    .poll(async () => (await stored()).viewport.k)
    .toBeCloseTo(v2.k, 3);
  expect((await stored()).viewport.x).toBeCloseTo(v2.x, 1);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(page.locator(".canvas-stage")).toBeVisible();
  await expect(cards()).toHaveCount(4);
  for (let i = 0; i < 4; i++) {
    const p = await place(cards().nth(i));
    expect(p.x).toBeCloseTo(domCards[i].x, 0);
    expect(p.y).toBeCloseTo(domCards[i].y, 0);
  }
  const v3 = await view();
  expect(v3.k).toBeCloseTo(v2.k, 3);
  expect(v3.x).toBeCloseTo(v2.x, 1);
  expect(v3.y).toBeCloseTo(v2.y, 1);
  // Undo history starts afresh after a reload.
  await expect(page.getByRole("button", { name: "撤销" })).toBeDisabled();
});

test("leaving right after a change still saves it", async () => {
  const card = cards().nth(1);
  const p0 = await place(card);
  const { k } = await view();
  await drag(await centerOf(card), { x: -45, y: 35 });
  await page.getByRole("button", { name: "返回画布列表" }).click();
  await expect(
    page.getByRole("heading", { name: "画布", level: 1 }),
  ).toBeVisible();
  const server = await stored();
  expect(server.cards[1].x).toBeCloseTo(p0.x - 45 / k, 0);
  expect(server.cards[1].y).toBeCloseTo(p0.y + 35 / k, 0);
  // The list shows the first image, the count and the time.
  const tile = page.locator(".canvas-tile").first();
  await expect(tile.getByText("春季上新")).toBeVisible();
  await expect(tile.getByText(/4 张卡片/)).toBeVisible();
  await expect(tile.locator("img")).toHaveAttribute(
    "src",
    new RegExp(`/media/${assets[0].id}`),
  );
  await shot("list-one-dark.png");
});

test("a save refused because the canvas changed elsewhere is not forced", async () => {
  await openEditor();
  await expect(cards()).toHaveCount(4);
  // Another window saves first.
  const other = await stored();
  await go("SaveCanvas", { ...other, cards: other.cards.slice(0, 2) });
  await drag(await centerOf(cards().nth(0)), { x: 30, y: 30 });
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("这块画布在别处被改过")).toBeVisible({
    timeout: 8000,
  });
  await expect(dialog.getByText(/你这里的改动没有保存/)).toBeVisible();
  await expect(page.locator(".canvas-status")).toContainText("未保存");
  // Nothing was written over the other window's version.
  expect((await stored()).cards).toHaveLength(2);
  await shot("editor-conflict-dark.png");
  await dialog.getByRole("button", { name: "载入最新内容" }).click();
  await expect(dialog).toBeHidden();
  await expect(cards()).toHaveCount(2);
  await expect(page.locator(".canvas-status")).toHaveText("已保存");
  // And it saves again from the latest revision.
  await drag(await centerOf(cards().nth(0)), { x: 10, y: 10 });
  await saved();
  expect((await stored()).cards).toHaveLength(2);
});

test("import from this computer adds the chosen images as cards", async () => {
  // The file dialog is the system's; the page's part is adding what it returns.
  await page.evaluate(() => {
    const app = window.go!.main!.App!;
    (window as unknown as { __real: unknown }).__real = app.ImportFiles;
  });
  const extra = await seed(2, [900, 600], 20);
  await page.evaluate(
    async (list) => {
      window.go!.main!.App!.ImportFiles = async () => list;
    },
    extra.map((a) => ({ id: a.id, name: a.name, width: a.w, height: a.h })),
  );
  await page.getByRole("button", { name: "导入本机图片" }).click();
  await expect(cards()).toHaveCount(4);
  await saved();
  expect((await stored()).cards.map((c) => c.assetID)).toEqual(
    expect.arrayContaining(extra.map((a) => a.id)),
  );
  await page.evaluate(() => {
    window.go!.main!.App!.ImportFiles = (
      window as unknown as { __real: () => Promise<unknown> }
    ).__real as never;
  });
});

test("rename and delete happen in the list, with an in-app confirmation", async () => {
  await page.getByRole("button", { name: "返回画布列表" }).click();
  await page.getByRole("button", { name: "重命名 春季上新" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("画布名称").fill("夏季新品");
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.locator(".canvas-tile").getByText("夏季新品"),
  ).toBeVisible();
  expect((await stored()).name).toBe("夏季新品");
  // A second canvas, to check the list.
  await page.getByRole("button", { name: "新建画布" }).first().click();
  await page.getByRole("dialog").getByLabel("画布名称").fill("第二块");
  await page.getByRole("dialog").getByRole("button", { name: "创建" }).click();
  await expect(page.locator(".canvas-stage")).toBeVisible();
  await page.getByRole("button", { name: "返回画布列表" }).click();
  await expect(page.locator(".canvas-tile")).toHaveCount(2);
  // The newest change first: 第二块 was made last.
  await expect(page.locator(".canvas-tile-name").first()).toHaveText("第二块");
  // Delete asks first, and says what stays.
  const assetsBefore = (await go<{ total: number }>("ListAssets", "", 0, 50))
    .total;
  await page.getByRole("button", { name: "删除 夏季新品" }).click();
  const confirm = page.getByRole("dialog");
  await expect(confirm.locator(".ant-modal-confirm-title")).toHaveText(
    "删除画布“夏季新品”？",
  );
  await expect(
    confirm.getByText(/仍然保留在“作品与素材”里，同名的项目也保留/),
  ).toBeVisible();
  await confirm.getByRole("button", { name: "取消" }).click();
  await expect(page.locator(".canvas-tile")).toHaveCount(2);
  await page.getByRole("button", { name: "删除 夏季新品" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "删除画布" })
    .click();
  await expect(page.locator(".canvas-tile")).toHaveCount(1);
  expect((await go<{ total: number }>("ListAssets", "", 0, 50)).total).toBe(
    assetsBefore,
  );
  const projects = await go<{ name: string }[]>("ListProjects");
  expect(projects.map((p) => p.name)).toEqual(
    expect.arrayContaining(["夏季新品", "第二块"]),
  );
  // A canvas that is gone does not open.
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(page.getByText("打不开这块画布")).toBeVisible();
  await page.getByRole("link", { name: "返回画布列表" }).click();
  await expect(page.locator(".canvas-tile")).toHaveCount(1);
});

test("every text is in the language chosen, in the list and in the editor", async () => {
  const id = (await go<{ id: string }[]>("ListCanvases"))[0].id;
  canvasID = id;
  // Cards for the editor.
  const doc = await stored();
  await go("SaveCanvas", {
    ...doc,
    cards: assets.slice(0, 2).map((a, i) => ({
      id: `card${i}`,
      kind: "image",
      x: i * 300,
      y: 0,
      w: 240,
      h: 180,
      assetID: a.id,
    })),
  });
  // Japanese shares Han characters with Chinese: there, whole Chinese words.
  const han = (lang: string) =>
    lang === "ja"
      ? /新建画布|从作品添加|返回画布列表|还没有|已保存|撤销/
      : /[一-鿿]/;
  const marker = /\bcanvas\.[a-z]+(\.[a-zA-Z]+)?\b/;
  const expectations: Record<
    string,
    { new: string; add: string; count: RegExp }
  > = {
    en: { new: "New canvas", add: "Add from works", count: /2 cards/ },
    vi: { new: "Tạo canvas mới", add: "Thêm từ tác phẩm", count: /2 thẻ/ },
    ja: { new: "新しいキャンバス", add: "作品から追加", count: /カード 2 枚/ },
    ko: { new: "새 캔버스", add: "작품에서 추가", count: /카드 2장/ },
  };
  for (const [lang, want] of Object.entries(expectations)) {
    await go("SetInterfaceLanguage", lang);
    await page.goto("http://wails.localhost/#/canvas");
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(
      page.getByRole("button", { name: want.new }).first(),
    ).toBeVisible();
    await expect(page.locator(".canvas-tile")).toContainText(want.count);
    expect(await page.locator("main").innerText()).not.toMatch(marker);
    const listText = (await page.locator("main").innerText()).replace(
      /第二块/g,
      "",
    );
    expect(listText).not.toMatch(han(lang));
    await page.locator(".canvas-tile-link").first().click();
    await expect(page.locator(".canvas-stage")).toBeVisible();
    await expect(page.getByRole("button", { name: want.add })).toBeVisible();
    const text = await page.locator(".canvas-editor").innerText();
    expect(text).not.toMatch(marker);
    // Only the canvas name (data) may be Chinese.
    expect(text.replace(/第二块/g, "")).not.toMatch(han(lang));
    await expect(page.locator(".canvas-stage")).toHaveAttribute(
      "aria-label",
      /.+/,
    );
    await expect(page.locator(".canvas-card").first()).toHaveAttribute(
      "aria-label",
      /.+/,
    );
    if (lang === "en") await shot("editor-en-dark.png");
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
});

test("keyboard focus is visible and the pages pass the accessibility check", async () => {
  await page.goto("http://wails.localhost/#/canvas");
  await expect(page.locator(".canvas-tile")).toHaveCount(1);
  let results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);
  await openEditor();
  await expect(cards()).toHaveCount(2);
  await page.locator(".canvas-stage").focus();
  await page.keyboard.press("Tab"); // leaves the area, to the zoom buttons
  const outline = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    return { tag: el.tagName, outline: getComputedStyle(el).outlineStyle };
  });
  expect(outline.tag).toBe("BUTTON");
  await page.locator(".canvas-stage").focus();
  const ring = await page
    .locator(".canvas-stage")
    .evaluate((el) => getComputedStyle(el).outlineStyle);
  expect(ring).toBe("solid");
  results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);
});

test("both appearances look right", async () => {
  for (const mode of ["light", "dark"] as const) {
    await go("SetAppearance", mode);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.mode))
      .toBe(mode);
    await expect(page.locator(".canvas-stage")).toBeVisible();
    await expect(cards()).toHaveCount(2);
    await page.getByRole("button", { name: "显示全部卡片" }).click();
    await page.locator(".canvas-card").first().click();
    await page.mouse.move(700, 600);
    await page.waitForTimeout(400);
    await shot(`editor-two-cards-${mode}.png`);
    const dot = await page.locator(".canvas-stage").evaluate((el) => ({
      bg: getComputedStyle(el).backgroundColor,
      dots: getComputedStyle(el).backgroundImage.includes("radial-gradient"),
    }));
    expect(dot.dots).toBe(true);
    expect(dot.bg).toBe(
      mode === "light" ? "rgb(242, 237, 227)" : "rgb(22, 19, 15)",
    );
    await page.goto("http://wails.localhost/#/canvas");
    await expect(page.locator(".canvas-tile")).toHaveCount(1);
    await page.mouse.move(700, 100);
    await page.waitForTimeout(300);
    await shot(`list-one-${mode}.png`);
    await openEditor();
  }
  await go("SetAppearance", "dark");
});

test("the page logged no errors or warnings", () => {
  expect(problems).toEqual([]);
});

test("100 images on one canvas: panning and zooming stay smooth", async () => {
  test.setTimeout(240000);
  const many = await seed(100, [1400, 1000], 100);
  const fresh = await go<{ id: string }>("CreateCanvas", "一百张");
  const cols = 10;
  const cardsOn = many.map((a, i) => {
    const long = 300;
    const ratio = a.w / a.h;
    const w = ratio >= 1 ? long : Math.round(long * ratio);
    const h = ratio >= 1 ? Math.round(long / ratio) : long;
    return {
      id: `p${i}`,
      kind: "image",
      x: (i % cols) * 340,
      y: Math.floor(i / cols) * 340,
      w,
      h,
      assetID: a.id,
    };
  });
  const base = await go<Record<string, unknown>>("GetCanvas", fresh.id);
  await go("SaveCanvas", {
    ...base,
    cards: cardsOn,
    viewport: { x: 40, y: 40, k: 0.4 },
  });
  canvasID = fresh.id;
  await openEditor();
  await expect(page.locator(".canvas-status")).toHaveText("已保存");
  await page.getByRole("button", { name: "显示全部卡片" }).click();
  // Let the first images arrive.
  await page.waitForFunction(
    () =>
      [
        ...document.querySelectorAll<HTMLImageElement>(".canvas-card img"),
      ].filter((i) => i.complete && i.naturalWidth > 0).length > 50,
    undefined,
    { timeout: 30000 },
  );
  const stage = (await page.locator(".canvas-stage").boundingBox())!;
  const mid = { x: stage.x + stage.width / 2, y: stage.y + stage.height / 2 };
  // A recorder of animation frames: the time between frames, and the frames
  // that took longer than 50 ms.
  await page.evaluate(() => {
    const w = window as unknown as {
      __frames: number[];
      __rec: boolean;
      __long: number[];
    };
    w.__frames = [];
    w.__long = [];
    // Stretches where the page's main thread was busy for over 50 ms.
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__long.push(e.duration);
    }).observe({ entryTypes: ["longtask"] });
    w.__rec = true;
    let last = performance.now();
    const tick = (now: number) => {
      if (!w.__rec) return;
      w.__frames.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  // How long the page's main thread was busy (seconds), from the browser itself.
  const meter = await browser.contexts()[0].newCDPSession(page);
  await meter.send("Performance.enable");
  const busy = async () => {
    const { metrics } = await meter.send("Performance.getMetrics");
    const get = (n: string) => metrics.find((m) => m.name === n)?.value ?? 0;
    return {
      task: get("TaskDuration"),
      script: get("ScriptDuration"),
      layout: get("LayoutDuration") + get("RecalcStyleDuration"),
    };
  };
  const measure = async (label: string, run: () => Promise<void>) => {
    await page.evaluate(() => {
      const w = window as unknown as { __frames: number[]; __long: number[] };
      w.__frames.length = 0;
      w.__long.length = 0;
    });
    const b0 = await busy();
    const t0 = Date.now();
    await run();
    await page.waitForTimeout(250);
    const ms = Date.now() - t0;
    const b1 = await busy();
    const { frames, long } = await page.evaluate(() => {
      const w = window as unknown as { __frames: number[]; __long: number[] };
      return { frames: w.__frames.slice(), long: w.__long.slice() };
    });
    const sorted = [...frames].sort((a, b) => a - b);
    const pct = (p: number) =>
      sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
    const stats = {
      label,
      frames: frames.length,
      ms,
      mean: +(frames.reduce((a, b) => a + b, 0) / frames.length).toFixed(1),
      p50: +pct(0.5).toFixed(1),
      p95: +pct(0.95).toFixed(1),
      max: +Math.max(...frames).toFixed(1),
      over50: frames.filter((f) => f > 50).length,
      longTasks: long.length,
      // Share of the time the main thread was busy, and the part spent in script
      // and in style/layout.
      busyPct: +(((b1.task - b0.task) / (ms / 1000)) * 100).toFixed(1),
      scriptPct: +(((b1.script - b0.script) / (ms / 1000)) * 100).toFixed(1),
      layoutPct: +(((b1.layout - b0.layout) / (ms / 1000)) * 100).toFixed(1),
      cards: await cards().count(),
    };
    console.log("PERF " + JSON.stringify(stats));
    test
      .info()
      .annotations.push({ type: "perf", description: JSON.stringify(stats) });
    return stats;
  };
  const results = [];
  const v0 = await view();
  results.push(
    await measure("pan (background drag, 60 moves)", async () => {
      await page.mouse.move(mid.x, mid.y);
      await page.mouse.down();
      for (let i = 0; i < 60; i++)
        await page.mouse.move(mid.x + Math.sin(i / 6) * 220, mid.y + i * 3);
      await page.mouse.up();
    }),
  );
  // The drags really moved the view (this is not a still page being timed).
  const v1 = await view();
  expect(Math.hypot(v1.x - v0.x, v1.y - v0.y)).toBeGreaterThan(100);
  results.push(
    await measure("zoom in/out (wheel, 40 ticks)", async () => {
      await page.mouse.move(mid.x, mid.y);
      for (let i = 0; i < 20; i++) await page.mouse.wheel(0, -120);
      for (let i = 0; i < 20; i++) await page.mouse.wheel(0, 120);
    }),
  );
  await page.getByRole("button", { name: "显示全部卡片" }).click();
  results.push(
    await measure(
      "zoomed in at 100% (cards in view, pan 60 moves)",
      async () => {
        await page.getByRole("button", { name: "回到 100%" }).click();
        await page.mouse.move(mid.x, mid.y);
        await page.mouse.down();
        for (let i = 0; i < 60; i++)
          await page.mouse.move(mid.x - i * 8, mid.y + Math.cos(i / 5) * 40);
        await page.mouse.up();
      },
    ),
  );
  results.push(
    await measure("drag one card (60 moves)", async () => {
      const c = cards().first();
      const at = await centerOf(c);
      await drag(at, { x: 200, y: 120 });
    }),
  );
  // The same pan on a CPU four times slower, for the margin on a weaker machine.
  const cdpSession = await browser.contexts()[0].newCDPSession(page);
  await cdpSession.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  try {
    await page.getByRole("button", { name: "显示全部卡片" }).click();
    results.push(
      await measure(
        "all 100 in view, 4x slower CPU (pan 60 moves)",
        async () => {
          await page.mouse.move(mid.x, mid.y);
          await page.mouse.down();
          for (let i = 0; i < 60; i++)
            await page.mouse.move(mid.x + Math.sin(i / 6) * 220, mid.y + i * 3);
          await page.mouse.up();
        },
      ),
    );
    results.push(
      await measure(
        "all 100 in view, 4x slower CPU (zoom 40 ticks)",
        async () => {
          await page.mouse.move(mid.x, mid.y);
          for (let i = 0; i < 20; i++) await page.mouse.wheel(0, -120);
          for (let i = 0; i < 20; i++) await page.mouse.wheel(0, 120);
        },
      ),
    );
  } finally {
    await cdpSession.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  }
  await page.evaluate(() => {
    (window as unknown as { __rec: boolean }).__rec = false;
  });
  // Cards far outside are not rendered at all.
  await page.getByRole("button", { name: "回到 100%" }).click();
  await expect.poll(() => cards().count()).toBeLessThan(100);
  const rendered = await cards().count();
  console.log("PERF rendered while zoomed in: " + rendered + " of 100 cards");
  // A generous floor: a 60 Hz screen gives 16.7 ms; the p95 must stay far from a stall.
  for (const r of results) expect(r.p95, r.label).toBeLessThan(60);
  await shot("editor-100-dark.png");
  // All 100 in view, in both appearances.
  for (const mode of ["dark", "light"] as const) {
    await go("SetAppearance", mode);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(page.locator(".canvas-stage")).toBeVisible();
    await page.getByRole("button", { name: "显示全部卡片" }).click();
    await page.mouse.move(mid.x, mid.y + 200);
    await page.waitForFunction(
      () =>
        [
          ...document.querySelectorAll<HTMLImageElement>(".canvas-card img"),
        ].filter((i) => i.complete && i.naturalWidth > 0).length > 60,
      undefined,
      { timeout: 30000 },
    );
    await shot(`editor-100-fit-${mode}.png`);
  }
  await go("SetAppearance", "dark");
});
