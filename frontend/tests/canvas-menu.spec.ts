// 画布 desktop QA: the canvas menus. Right-click or double-click on blank canvas
// opens the add menu at that point; right-click on a card its actions (those of
// the selection bar); the Menu key and Shift + F10 open the same menus. A fake
// image service answers; nothing real is called and nothing is billed.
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
const shots = process.env.CANVAS_SHOTS;
const fixture = fs
  .readFileSync(path.resolve(import.meta.dirname, "fixture.png"))
  .toString("base64");
let browser: Browser, page: Page, server: http.Server;
let canvasID = "";
let assets: { id: string }[] = [];
let imageRequests = 0;
const held: (() => void)[] = [];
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

type Box = { x: number; y: number; w: number; h: number };
type Card = Box & { id: string; kind: string };
type Stored = { cards: Card[]; generations?: { slots: Box[] }[] };
const stored = () => go<Stored>("GetCanvas", canvasID);
const saved = () =>
  expect(page.locator(".canvas-status")).toHaveText("已保存", {
    timeout: 8000,
  });
const stage = () => page.locator(".canvas-stage");
const cards = () => page.locator(".canvas-card");
const card = (id: string) => page.locator(`[data-card="${id}"]`);
const menu = () => page.locator(".canvas-menu");
const items = () => menu().getByRole("menuitem");
const item = (name: string) => menu().getByRole("menuitem", { name });
const toolbar = () => page.locator(".canvas-toolbar");
const dialog = () => page.getByRole("dialog");

const ADD = [
  "添加文字稿",
  "从作品添加",
  "导入本机图片",
  "生成图片",
  "新建分组",
];
const IMAGE_CARDS = [0, 1].map((i) => ({
  id: `i${i + 1}`,
  kind: "image",
  x: i * 260,
  y: 0,
  w: 240,
  h: 180,
}));

/** The canvas with these cards (the two image cards), opened afresh. */
async function reset(more: unknown[] = []) {
  await page.goto("http://wails.localhost/#/canvas");
  await expect(stage()).toHaveCount(0);
  await page.waitForTimeout(300);
  const base = await go<Record<string, unknown>>("GetCanvas", canvasID);
  await go("SaveCanvas", {
    ...base,
    generations: [],
    links: [],
    viewport: { x: 40, y: 40, k: 1 },
    cards: [
      ...IMAGE_CARDS.map((c, i) => ({ ...c, assetID: assets[i].id })),
      ...more,
    ],
  });
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(cards()).toHaveCount(2 + more.length);
}
/** A blank spot of the stage, as window pixels and as a canvas point. */
async function spot(x: number, y: number) {
  const r = (await stage().boundingBox())!;
  const v = await page.evaluate(() => {
    const m = new DOMMatrix(
      getComputedStyle(document.querySelector(".canvas-layer")!).transform,
    );
    return { x: m.e, y: m.f, k: m.a };
  });
  return {
    x: r.x + x,
    y: r.y + y,
    at: { x: (x - v.x) / v.k, y: (y - v.y) / v.k },
  };
}
const rightClick = (p: { x: number; y: number }) =>
  page.mouse.click(p.x, p.y, { button: "right" });
const centre = (b: Box) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const near = (b: Box, p: { x: number; y: number }, within = 320) =>
  expect(Math.hypot(centre(b).x - p.x, centre(b).y - p.y)).toBeLessThan(within);

async function seed(count: number) {
  return page.evaluate(async (count) => {
    const out: { id: string }[] = [];
    for (let i = 0; i < count; i++) {
      const c = new OffscreenCanvas(400, 300);
      const g = c.getContext("2d")!;
      g.fillStyle = `hsl(${((i + 1) * 71) % 360} 55% 45%)`;
      g.fillRect(0, 0, 400, 300);
      const blob = await c.convertToBlob({ type: "image/png" });
      const b64: string = await new Promise((r) => {
        const fr = new FileReader();
        fr.onload = () => r(String(fr.result).split(",")[1]);
        fr.readAsDataURL(blob);
      });
      const asset = await window.go!.main!.App!.ImportImage(
        `menu-${i + 1}.png`,
        b64,
      );
      out.push({ id: (asset as { id: string }).id });
    }
    return out;
  }, count);
}

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const reply = (body: unknown) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.url?.endsWith("/models"))
        return reply({ data: [{ id: "qa-image" }] });
      // Held: the places kept for the pictures are what is checked.
      imageRequests += 1;
      held.push(() => reply({ data: [{ b64_json: fixture }] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const root = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts()[0].pages()[0];
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("ResetDesktopQA");
  await go("SetOnboardingQA", "auto-off", 0, []);
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "dark");
  await page.goto("http://wails.localhost/");
  await page.waitForFunction(() => !!window.go?.main?.App);
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("console", (m) => {
    if (m.text().startsWith("You are trying to use a blocker on a POP")) return;
    if (m.type() === "error" || m.type() === "warning") problems.push(m.text());
  });
  await go("SaveConnection", {
    name: "QA 图片模型",
    baseURL: `${root}/v1`,
    model: "qa-image",
    key: "qa-img-key",
  });
  assets = await seed(3);
  canvasID = (await go<{ id: string }>("CreateCanvas", "菜单 QA")).id;
});

test.afterAll(async () => {
  for (const send of held.splice(0)) send();
  await page.goto("http://wails.localhost/").catch(() => {});
  await go("DeleteCanvas", canvasID).catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await go("ResetDesktopQA").catch(() => {});
  // The page keeps the last test's language until it is loaded again: leave it
  // as the next spec expects to find it.
  await page.reload().catch(() => {});
  await browser?.close();
  server?.closeAllConnections?.();
  await new Promise<void>((r) => server?.close(() => r()));
  expect(problems).toEqual([]);
});

test("right-click on blank canvas: the add menu at the point, and the card goes there", async () => {
  await reset();
  await card("i1").click();
  const p = await spot(420, 360);
  await rightClick(p);
  await expect(menu().getByRole("menu")).toHaveAccessibleName("添加到这里");
  await expect(items()).toHaveText(ADD);
  await expect(items().first()).toBeFocused();
  const box = (await menu().boundingBox())!;
  expect(Math.abs(box.x - p.x)).toBeLessThan(2);
  expect(Math.abs(box.y - p.y)).toBeLessThan(2);
  // What is added from here is new: nothing stays selected.
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(0);
  await shot("canvas-menu-add.png");
  await item("添加文字稿").click();
  await expect(menu()).toHaveCount(0);
  await expect(cards()).toHaveCount(3);
  await expect(page.locator(".canvas-card.is-script textarea")).toBeFocused();
  await saved();
  near((await stored()).cards.find((c) => c.kind === "script")!, p.at);
});

test("arrows, Home and End move; Esc closes and the focus goes back; Space and Enter choose", async () => {
  await reset();
  await card("i1").click();
  await page.keyboard.press("Escape");
  await stage().focus();
  await page.keyboard.press("Shift+F10");
  await expect(items().first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(items().nth(1)).toBeFocused();
  // The keyboard's place is drawn.
  await expect(items().nth(1)).not.toHaveCSS("outline-style", "none");
  await shot("canvas-menu-keyboard.png");
  await page.keyboard.press("End");
  await expect(items().last()).toBeFocused();
  await page.keyboard.press("Home");
  await expect(items().first()).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(items().last()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu()).toHaveCount(0);
  await expect(stage()).toBeFocused();
  // Tab closes it and goes on from where it was opened.
  await page.keyboard.press("Shift+F10");
  await expect(menu()).toHaveCount(1);
  await page.keyboard.press("Tab");
  await expect(menu()).toHaveCount(0);
  // The Menu key: the add menu at the middle of the view; Enter adds there.
  await stage().focus();
  await page.keyboard.press("ContextMenu");
  await expect(items()).toHaveText(ADD);
  const r = (await stage().boundingBox())!;
  const mid = await spot(r.width / 2, r.height / 2);
  await expect(menu()).toHaveCount(1);
  await page.keyboard.press("Enter");
  const text = page.locator(".canvas-card.is-script textarea");
  await expect(text).toBeFocused();
  await expect(text).toHaveValue("");
  await saved();
  near((await stored()).cards.find((c) => c.kind === "script")!, mid.at, 420);
  // Space chooses too: an empty group.
  await reset();
  await stage().focus();
  await page.keyboard.press("Shift+F10");
  await page.keyboard.press("End");
  await expect(items().last()).toBeFocused();
  await page.keyboard.press(" ");
  await expect(page.locator(".canvas-card.is-group")).toHaveCount(1);
});

test("double-click on blank opens the add menu; on a card it means what it meant", async () => {
  await reset([
    { id: "g1", kind: "group", x: 0, y: 240, w: 420, h: 260, title: "组" },
  ]);
  const p = await spot(700, 420);
  await page.mouse.dblclick(p.x, p.y);
  await expect(items()).toHaveText(ADD);
  await page.keyboard.press("Escape");
  // An image card: nothing opens.
  await card("i2").dblclick();
  await page.waitForTimeout(300);
  await expect(menu()).toHaveCount(0);
  // A text: it opens for typing, as before.
  await card("g1").locator("[data-field]").dblclick();
  await expect(card("g1").getByRole("textbox")).toBeFocused();
  await expect(menu()).toHaveCount(0);
  await page.keyboard.press("Escape");
  // A drag of the background is no double click.
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.up();
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.move(p.x + 60, p.y, { steps: 4 });
  await page.mouse.up({ clickCount: 2 });
  await page.waitForTimeout(300);
  await expect(menu()).toHaveCount(0);
});

test("right-click on a card: the selection bar's actions, for the card or the selection", async () => {
  await reset();
  await card("i1").click({ button: "right" });
  await expect(menu().getByRole("menu")).toHaveAccessibleName("选中卡片操作");
  await expect(items()).toHaveText([
    "看大图",
    "保存到电脑",
    "生成图片",
    "复制",
    "删除",
  ]);
  await expect(card("i1")).toHaveClass(/is-selected/);
  await expect(page.locator(".canvas-selection-bar")).toHaveCount(0);
  await shot("canvas-menu-card.png");
  await item("删除").click();
  await expect(cards()).toHaveCount(1);
  await expect(stage()).toBeFocused();
  await page.keyboard.press("Control+z");
  await expect(cards()).toHaveCount(2);
  // A card of a selection: the menu is for the selection.
  await card("i1").click();
  await card("i2").click({ modifiers: ["Shift"] });
  await card("i2").click({ button: "right" });
  await expect(items()).toHaveText(["打组", "复制", "删除"]);
  await page.keyboard.press("Escape");
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(2);
  // Another card: that one alone.
  await card("i2").click();
  await page.keyboard.press("Escape");
  await card("i1").click();
  await card("i2").click({ button: "right" });
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(1);
  await expect(card("i2")).toHaveClass(/is-selected/);
  // A press elsewhere closes it.
  const p = await spot(700, 420);
  await page.mouse.click(p.x, p.y);
  await expect(menu()).toHaveCount(0);
});

test("看大图 from a card's menu; the focus comes back; a shot with no picture says why", async () => {
  await reset([
    {
      id: "s1",
      kind: "script",
      x: 0,
      y: 700,
      w: 320,
      h: 260,
      text: "海边。",
    },
    {
      id: "h1",
      kind: "shot",
      scriptID: "s1",
      order: 1,
      x: 0,
      y: 240,
      w: 300,
      h: 320,
      visual: "海浪",
      narration: "海边。",
      seconds: 5,
    },
  ]);
  await card("i1").click({ button: "right" });
  await item("看大图").click();
  await expect(dialog()).toBeVisible();
  await expect(dialog().locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(dialog()).toBeHidden();
  await expect(stage()).toBeFocused();
  await card("h1").click({ button: "right", position: { x: 20, y: 12 } });
  await expect(items()).toHaveCount(2);
  await expect(items().first()).toContainText("看大图");
  await expect(items().first()).toHaveAttribute("aria-disabled", "true");
  await expect(menu().locator(".canvas-menu-off")).toBeVisible();
  // The first item that can be used has the keyboard.
  await expect(items().nth(1)).toBeFocused();
});

test("the keyboard opens a card's menu; a group's 重命名 takes the focus", async () => {
  await reset([
    { id: "g1", kind: "group", x: 0, y: 240, w: 420, h: 260, title: "组" },
  ]);
  await stage().focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Control+ArrowRight");
  const focused = page.locator(".canvas-card:focus");
  await expect(focused).toHaveCount(1);
  const id = await focused.getAttribute("data-card");
  await page.keyboard.press("Shift+F10");
  await expect(menu().getByRole("menu")).toHaveAccessibleName("选中卡片操作");
  await expect(items().first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(card(id!)).toBeFocused();
  await card("g1").click({ button: "right", position: { x: 200, y: 150 } });
  await item("重命名").click();
  await expect(card("g1").getByRole("textbox")).toBeFocused();
});

test("text fields keep the browser's menu; the canvas does not show it", async () => {
  await reset([
    { id: "g1", kind: "group", x: 0, y: 240, w: 420, h: 260, title: "组" },
  ]);
  await page.evaluate(() => {
    const w = window as unknown as { __prevented: boolean[] };
    w.__prevented = [];
    window.addEventListener("contextmenu", (e) =>
      w.__prevented.push(e.defaultPrevented),
    );
  });
  const prevented = () =>
    page.evaluate(
      () => (window as unknown as { __prevented: boolean[] }).__prevented,
    );
  await card("g1").locator("[data-field]").dblclick();
  const text = card("g1").getByRole("textbox");
  await expect(text).toBeFocused();
  await text.click({ button: "right" });
  // The text is still being edited, and no menu of the canvas opened.
  await expect(text).toBeFocused();
  await expect(menu()).toHaveCount(0);
  expect(await prevented()).toEqual([false]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await toolbar().click({ button: "right", position: { x: 4, y: 4 } });
  await expect(menu()).toHaveCount(0);
  await rightClick(await spot(700, 420));
  await expect(menu()).toHaveCount(1);
  expect((await prevented()).slice(1)).toEqual([true, true]);
});

test("near the window's edges the menu stays inside", async () => {
  await reset();
  const r = (await stage().boundingBox())!;
  const size = await page.evaluate(() => ({
    w: window.innerWidth,
    h: window.innerHeight,
  }));
  for (const [x, y] of [
    [r.width - 4, r.height - 120],
    [r.width - 4, 4],
    [4, r.height - 4],
  ]) {
    await rightClick(await spot(x, y));
    const box = (await menu().boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(size.w);
    expect(box.y + box.height).toBeLessThanOrEqual(size.h);
    await page.keyboard.press("Escape");
  }
});

test("no menu while a button drags or a window is open; a full canvas says so", async () => {
  await reset();
  const b = (await card("i1").boundingBox())!;
  await page.mouse.move(b.x + 40, b.y + 40);
  await page.mouse.down();
  await page.mouse.move(b.x + 90, b.y + 90, { steps: 4 });
  await page.mouse.down({ button: "right" });
  await page.mouse.up({ button: "right" });
  await expect(menu()).toHaveCount(0);
  await page.mouse.up();
  await toolbar().getByRole("button", { name: "生成图片" }).click();
  await expect(dialog().getByLabel("画面描述")).toBeFocused();
  // (Not from its text: there the key opens the browser's own menu.)
  await dialog().locator(".ant-modal-close").focus();
  await page.keyboard.press("Shift+F10");
  await expect(menu()).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog()).toBeHidden();
  // Five 文字稿 are the most: the choice is refused, and says why.
  await reset(
    [0, 1, 2, 3, 4].map((i) => ({
      id: `s${i}`,
      kind: "script",
      x: i * 340,
      y: 600,
      w: 320,
      h: 260,
      text: "海边。",
    })),
  );
  await rightClick(await spot(700, 420));
  await item("添加文字稿").click();
  await expect(page.getByText("一块画布最多放 5 张文字稿")).toBeVisible();
  await expect(cards()).toHaveCount(7);
});

test("生成图片 and 从作品添加 go to the menu's point, and a toolbar pick after them does not", async () => {
  await reset();
  const r = (await stage().boundingBox())!;
  const mid = await spot(r.width / 2, r.height / 2);
  // Top right: far from the middle and clear of the minimap and zoom controls.
  const far = await spot(r.width - 120, 120);
  /** Where it went: by the middle of the view, not by the menu's old point. */
  const byMiddle = (b: Box) =>
    expect(
      Math.hypot(centre(b).x - mid.at.x, centre(b).y - mid.at.y),
    ).toBeLessThan(Math.hypot(centre(b).x - far.at.x, centre(b).y - far.at.y));
  const confirm = async () => {
    await dialog().getByLabel("画面描述").fill("一只红色的自行车");
    await dialog().getByLabel("张数").fill("1");
    await dialog().getByLabel("画面描述").click();
    await dialog().getByRole("button", { name: "生成 1 张" }).click();
    await expect(dialog()).toBeHidden();
  };
  // From the menu: the window asks first, as ever, and nothing is sent yet.
  await card("i1").click();
  await rightClick(far);
  await item("生成图片").click();
  await expect(dialog()).toContainText("预计费用");
  // The card that was selected does not go along as a reference picture.
  await expect(dialog().locator(".canvas-gen-ref")).toHaveCount(0);
  expect(imageRequests).toBe(0);
  await confirm();
  await saved();
  near((await stored()).generations![0].slots[0], far.at);
  // The window closed without an answer, then the toolbar: not the old point.
  await rightClick(far);
  await item("生成图片").click();
  await expect(dialog().getByLabel("画面描述")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog()).toBeHidden();
  await toolbar().getByRole("button", { name: "生成图片" }).click();
  await confirm();
  await saved();
  byMiddle((await stored()).generations![1].slots[0]);

  await reset();
  await rightClick(far);
  await item("从作品添加").click();
  await expect(dialog()).toBeVisible();
  await dialog().locator(".canvas-pick").first().click();
  await dialog().locator(".ant-btn-primary").click();
  await expect(cards()).toHaveCount(3);
  await saved();
  const first = (await stored()).cards[2];
  near(first, far.at);
  await reset();
  await rightClick(far);
  await item("从作品添加").click();
  await expect
    .poll(() =>
      page.evaluate(() => !!document.activeElement?.closest(".ant-modal-wrap")),
    )
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog()).toBeHidden();
  await toolbar().getByRole("button", { name: "从作品添加" }).click();
  await dialog().locator(".canvas-pick").first().click();
  await dialog().locator(".ant-btn-primary").click();
  await expect(cards()).toHaveCount(3);
  await saved();
  byMiddle((await stored()).cards[2]);
});

test("five languages, light and dark: the words fit and pass the accessibility check", async () => {
  for (const theme of ["light", "dark"]) {
    await go("SetAppearance", theme);
    for (const lang of ["zh-CN", "en", "vi", "ja", "ko"]) {
      await go("SetInterfaceLanguage", lang);
      await reset();
      await page.reload();
      await expect(cards()).toHaveCount(2);
      for (const open of [
        async () => rightClick(await spot(420, 360)),
        () => card("i1").click({ button: "right" }),
      ]) {
        await open();
        await expect(items().first()).toBeFocused();
        const clipped = await items().evaluateAll((all) =>
          all
            .filter(
              (el) =>
                el.scrollWidth > el.clientWidth ||
                el.scrollHeight > el.clientHeight,
            )
            .map((el) => el.textContent),
        );
        expect(clipped, `${theme} ${lang}`).toEqual([]);
        const found = await new AxeBuilder({ page })
          .include(".canvas-menu")
          .setLegacyMode(true)
          .analyze();
        expect(found.violations, `${theme} ${lang}`).toEqual([]);
        await shot(`canvas-menu-${theme}-${lang}-${await items().count()}.png`);
        await page.keyboard.press("Escape");
      }
    }
  }
});
