// 画布 desktop QA: linking cards by the handle (0.9.16). Drag from a card's
// handle onto another card, or onto blank canvas for a new card that is linked
// already; the keyboard has the same through the handle. Nothing here calls a
// model: linking asks for nothing and costs nothing.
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
const shots = process.env.CANVAS_SHOTS;
let browser: Browser, page: Page;
let canvasID = "";
let assets: { id: string }[] = [];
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

type Stored = {
  cards: { id: string; kind: string; x: number; y: number }[];
  links: { from: string; to: string; role: string }[];
};
const stored = () => go<Stored>("GetCanvas", canvasID);
const saved = () =>
  expect(page.locator(".canvas-status")).toHaveText("已保存", {
    timeout: 8000,
  });
const links = async () => {
  await saved();
  return (await stored()).links.map((l) => `${l.from}>${l.to}:${l.role}`);
};
const stage = () => page.locator(".canvas-stage");
const cards = () => page.locator(".canvas-card");
const card = (id: string) => page.locator(`[data-card="${id}"]`);
const handle = (id: string) => card(id).locator("[data-link-handle]");
const mark = (id: string) => page.locator(`[data-connect="${id}"]`);
const menu = () => page.locator(".canvas-menu");
const items = () => menu().getByRole("menuitem");
const notice = () => page.locator(".ant-notification-notice");
const said = () =>
  page.locator(".canvas-editor > [role=status].sr-only").last();

const script = {
  id: "s1",
  kind: "script",
  x: 0,
  y: 240,
  w: 320,
  h: 377,
  text: "海边。",
};
const shotCard = {
  id: "h1",
  kind: "shot",
  scriptID: "s1",
  order: 1,
  x: 560,
  y: 0,
  w: 300,
  h: 360,
  visual: "海浪",
  narration: "海边。",
  seconds: 5,
};

/** Images i1 to i5, a 文字稿 and a 镜头, opened afresh. */
async function reset(
  opts: { k?: number; links?: unknown[]; many?: boolean } = {},
) {
  await page.goto("http://wails.localhost/#/canvas");
  await expect(stage()).toHaveCount(0);
  await page.waitForTimeout(300);
  const base = await go<Record<string, unknown>>("GetCanvas", canvasID);
  const images = (opts.many ? [0, 1, 2, 3, 4] : [0, 1]).map((i) => ({
    id: `i${i + 1}`,
    kind: "image",
    x: i < 2 ? i * 270 : 900,
    y: i < 2 ? 0 : (i - 2) * 150,
    w: i < 2 ? 220 : 160,
    h: i < 2 ? 160 : 120,
    assetID: assets[i].id,
  }));
  await go("SaveCanvas", {
    ...base,
    generations: [],
    links: opts.links ?? [],
    viewport: { x: 40, y: 40, k: opts.k ?? 1 },
    cards: [...images, script, shotCard],
  });
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(stage()).toBeVisible();
  await expect(cards()).toHaveCount(images.length + 2);
}

const middle = async (locator: ReturnType<typeof card>) => {
  const b = (await locator.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
/** A spot of the stage (window pixels) with no card on it. */
async function blank(x: number, y: number) {
  const r = (await stage().boundingBox())!;
  return { x: r.x + x, y: r.y + y };
}
/** Presses on the handle of `from` and drags to the point; the button stays down. */
async function drag(from: string, to: { x: number; y: number }) {
  await page.mouse.move(2, 2);
  await card(from).hover({ position: { x: 20, y: 20 } });
  const h = await middle(handle(from));
  await page.mouse.move(h.x, h.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
}

test.beforeAll(async () => {
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts()[0].pages()[0];
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("ResetDesktopQA");
  await go("SetOnboardingQA", "auto-off", 0, []);
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "light");
  await page.goto("http://wails.localhost/");
  await page.waitForFunction(() => !!window.go?.main?.App);
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("console", (m) => {
    if (m.text().startsWith("You are trying to use a blocker on a POP")) return;
    if (m.type() === "error" || m.type() === "warning") problems.push(m.text());
  });
  assets = await page.evaluate(async () => {
    const out: { id: string }[] = [];
    for (let i = 0; i < 5; i++) {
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
        `connect-${i + 1}.png`,
        b64,
      );
      out.push({ id: (asset as { id: string }).id });
    }
    return out;
  });
  canvasID = (await go<{ id: string }>("CreateCanvas", "连线 QA")).id;
});

test.afterAll(async () => {
  await page.goto("http://wails.localhost/").catch(() => {});
  await go("DeleteCanvas", canvasID).catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await go("ResetDesktopQA").catch(() => {});
  await page.reload().catch(() => {});
  await browser?.close();
  expect(problems).toEqual([]);
});

test("the handle shows on hover, selection and focus, 24 px or more at any zoom", async () => {
  await reset();
  await page.mouse.move(2, 2);
  await shot("light-rest.png");
  await expect(handle("i1")).toHaveCSS("opacity", "0");
  await card("i1").hover();
  await expect(handle("i1")).toHaveCSS("opacity", "1");
  await shot("light-hover.png");
  await card("i1").click();
  await page.mouse.move(2, 2);
  await expect(handle("i1")).toHaveCSS("opacity", "1");
  // Several selected: the bar over them links, no handle on each.
  await card("i2").click({ modifiers: ["Shift"] });
  await page.mouse.move(2, 2);
  await expect(handle("i1")).toHaveCSS("opacity", "0");
  await expect(handle("i2")).toHaveCSS("opacity", "0");
  for (const k of [0.3, 1, 2]) {
    await reset({ k });
    await card("i1").click({ position: { x: 10, y: 10 } });
    const b = (await handle("i1").boundingBox())!;
    expect(b.width).toBeGreaterThanOrEqual(24);
    expect(b.height).toBeGreaterThanOrEqual(24);
    expect(b.width).toBeLessThan(32);
  }
  await reset({ k: 0.3 });
  await card("i1").hover();
  await shot("light-zoomed-out.png");
});

test("drag to a card: the takers are marked, the whole card takes it, one undo", async () => {
  await reset();
  // A corner of the shot, far from its middle: the whole card is the target.
  const h = (await card("h1").boundingBox())!;
  await drag("i1", { x: h.x + h.width - 8, y: h.y + h.height - 8 });
  await expect(mark("h1")).toHaveClass(/is-target.*is-over/);
  await expect(mark("h1")).toContainText("松开：设为参考图");
  await expect(mark("s1")).toHaveClass(/is-target/);
  await expect(mark("i2")).toHaveClass(/is-off/);
  await shot("light-drag-target.png");
  const other = await middle(card("i2"));
  await page.mouse.move(other.x, other.y, { steps: 4 });
  await expect(mark("i2")).toContainText("图片只能连到文字稿或镜头");
  await shot("light-drag-not-target.png");
  // Let go there: the reason, and nothing changes.
  await page.mouse.up();
  await expect(notice()).toContainText("图片只能连到文字稿或镜头");
  await expect(page.locator(".canvas-connect-line")).toHaveCount(0);
  expect(await links()).toEqual([]);

  await drag("i1", await middle(card("h1")));
  await page.mouse.up();
  await expect(said()).toHaveText("已连上：设为参考图");
  await expect(menu()).toHaveCount(0);
  expect(await links()).toEqual(["i1>h1:reference"]);
  await shot("light-linked.png");
  // Again: said to be there already.
  await drag("i1", await middle(card("h1")));
  await expect(mark("h1")).toContainText("这两张已经连过了");
  await page.mouse.up();
  expect(await links()).toEqual(["i1>h1:reference"]);
  await page.keyboard.press("Control+z");
  expect(await links()).toEqual([]);

  // Backwards, from the script to the picture: the same link.
  await drag("s1", await middle(card("i2")));
  await expect(mark("i2")).toContainText("松开：设为角色图");
  await expect(mark("h1")).toHaveClass(/is-off/);
  await page.mouse.up();
  expect(await links()).toEqual(["i2>s1:character"]);
});

test("a full slot refuses in words: by the handle, on blank, by Alt-drop and by the bar", async () => {
  const full = [1, 2, 3, 4].map((n) => ({
    id: `l${n}`,
    from: `i${n}`,
    to: "h1",
    role: "reference",
  }));
  await reset({ many: true, links: full });
  const words = "已满，一次最多带 4 张";
  await drag("i5", await middle(card("h1")));
  await expect(mark("h1")).toHaveClass(/is-off.*is-over/);
  await expect(mark("h1")).toContainText(words);
  await page.mouse.up();
  await expect(notice().first()).toContainText(words);
  expect((await links()).length).toBe(4);
  // From the full shot on to blank canvas: no menu, the reason.
  await drag("h1", await blank(480, 520));
  await page.mouse.up();
  await expect(menu()).toHaveCount(0);
  expect((await links()).length).toBe(4);
  // Alt-drop says it on the card and links nothing.
  const from = await middle(card("i5"));
  const to = await middle(card("h1"));
  await page.mouse.move(from.x, from.y);
  await page.keyboard.down("Alt");
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await expect(page.locator(".canvas-link-hint")).toContainText(words);
  await page.mouse.up();
  await page.keyboard.up("Alt");
  expect((await links()).length).toBe(4);
  // The selection bar's 设为参考图.
  await card("h1").click({ position: { x: 12, y: 12 } });
  await card("i5").click({ modifiers: ["Shift"] });
  await page.getByRole("button", { name: "设为参考图" }).click();
  expect((await links()).length).toBe(4);
});

test("let go on blank: only what can follow, made linked, as one undo step", async () => {
  await reset();
  const p = await blank(480, 540);
  await drag("i1", p);
  await expect(page.locator(".canvas-connect-tail")).toContainText(
    "松开：在这里新建一张连好的卡片",
  );
  await shot("light-drag-blank.png");
  await page.mouse.up();
  await expect(items()).toHaveText(["添加文字稿"]);
  await expect(items().first()).toBeFocused();
  // The line waits with the menu.
  await expect(page.locator(".canvas-connect-line")).toHaveCount(1);
  await shot("light-menu.png");
  await page.keyboard.press("Enter");
  await expect(cards()).toHaveCount(5);
  await expect(page.locator(".canvas-connect-line")).toHaveCount(0);
  await expect(said()).toHaveText("已连上：设为角色图");
  const after = await links();
  expect(after).toHaveLength(1);
  expect(after[0]).toMatch(/^i1>.+:character$/);
  await stage().focus();
  await page.keyboard.press("Control+z");
  await expect(cards()).toHaveCount(4);
  expect(await links()).toEqual([]);

  // Closing the menu takes the line with it and changes nothing.
  // (The view glided to the new card: start over.)
  await reset();
  await drag("i1", p);
  await page.mouse.up();
  await page.keyboard.press("Escape");
  await expect(menu()).toHaveCount(0);
  await expect(page.locator(".canvas-connect-line")).toHaveCount(0);
  await expect(cards()).toHaveCount(4);

  // From a shot: pictures; a picked work lands linked.
  await drag("h1", p);
  await page.mouse.up();
  await expect(items()).toHaveText(["从作品添加", "导入本机图片"]);
  await items().first().click();
  const dialog = page.getByRole("dialog");
  await dialog.locator(".canvas-pick").first().click();
  await dialog.locator(".ant-modal-footer .ant-btn-primary").click();
  await expect(cards()).toHaveCount(5);
  const picked = await links();
  expect(picked).toHaveLength(1);
  expect(picked[0]).toMatch(/>h1:reference$/);
  await stage().focus();
  await page.keyboard.press("Control+z");
  await expect(cards()).toHaveCount(4);
});

test("more pictures picked than the slot holds: the rest are added, and it says so", async () => {
  const three = [1, 2, 3].map((n) => ({
    id: `l${n}`,
    from: `i${n}`,
    to: "h1",
    role: "reference",
  }));
  await reset({ many: true, links: three });
  await drag("h1", await blank(480, 540));
  await page.mouse.up();
  await items().first().click();
  const dialog = page.getByRole("dialog");
  // Two works whose pictures are not counted yet.
  for (const n of [4, 5])
    await dialog
      .getByRole("button", { name: new RegExp(`connect-${n}`) })
      .click();
  await dialog.locator(".ant-modal-footer .ant-btn-primary").click();
  await expect(cards()).toHaveCount(9);
  await expect(notice()).toContainText("加了 2 张图片，只连上 1 张");
  expect((await links()).length).toBe(4);
});

test("Esc and a right press give the drag up; letting go on a bar does nothing", async () => {
  await reset();
  await card("i1").click();
  const shotAt = await middle(card("h1"));
  await drag("i1", shotAt);
  await page.keyboard.press("Escape");
  await expect(page.locator(".canvas-connect-line")).toHaveCount(0);
  // Esc did only that: the selection stays.
  await expect(card("i1")).toHaveClass(/is-selected/);
  await page.mouse.up();
  expect(await links()).toEqual([]);

  await drag("i1", shotAt);
  await page.mouse.down({ button: "right" });
  await expect(page.locator(".canvas-connect-line")).toHaveCount(0);
  await page.mouse.up({ button: "right" });
  await page.mouse.up();
  await page.waitForTimeout(300);
  await expect(menu()).toHaveCount(0);
  expect(await links()).toEqual([]);
  // The next right press is a menu as ever.
  await card("i2").click({ button: "right" });
  await expect(menu()).toHaveCount(1);
  await page.keyboard.press("Escape");

  await drag("i1", await middle(page.locator(".canvas-toolbar")));
  await page.mouse.up();
  await expect(menu()).toHaveCount(0);
  // Back on its own card: nothing.
  await drag("i1", await middle(card("i1")));
  await page.mouse.up();
  await expect(menu()).toHaveCount(0);
  expect(await links()).toEqual([]);
});

test("the keyboard: Tab to the handle, Enter for a linked card; a press does the same", async () => {
  await reset();
  await stage().focus();
  await page.keyboard.press("Tab");
  const focused = page.locator(".canvas-card:focus");
  await expect(focused).toHaveCount(1);
  const id = (await focused.getAttribute("data-card"))!;
  await expect(handle(id)).toHaveCSS("opacity", "1");
  // In the Tab order once the card is selected.
  await expect(handle(id)).toHaveAttribute("tabindex", "-1");
  await page.keyboard.press(" ");
  for (let i = 0; i < 12; i++) {
    if (await handle(id).evaluate((el) => el === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(handle(id)).toBeFocused();
  await expect(handle(id)).toHaveAccessibleName("从这张卡片连线");
  await shot("light-handle-focus.png");
  await page.keyboard.press("Enter");
  await expect(items().first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(handle(id)).toBeFocused();
  await page.keyboard.press(" ");
  await expect(items().first()).toBeFocused();
  await page.keyboard.press("Escape");

  await card("i1").hover();
  await handle("i1").click();
  await expect(items()).toHaveText(["添加文字稿"]);
  await page.keyboard.press("Enter");
  const made = await links();
  expect(made).toHaveLength(1);
  expect(made[0]).toMatch(/^i1>.+:character$/);
});

test("dark: the marks and the handle, and nothing for axe to say", async () => {
  await go("SetAppearance", "dark");
  await page.goto("http://wails.localhost/");
  await reset();
  await page.mouse.move(2, 2);
  await shot("dark-rest.png");
  await card("i1").click();
  await shot("dark-selected.png");
  const axe = await new AxeBuilder({ page })
    .setLegacyMode()
    .include(".canvas-stage")
    .analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
  await drag("i1", await middle(card("h1")));
  await shot("dark-drag-target.png");
  const other = await middle(card("i2"));
  await page.mouse.move(other.x, other.y, { steps: 4 });
  await shot("dark-drag-not-target.png");
  await page.mouse.move(
    ...(Object.values(await blank(480, 540)) as [number, number]),
    {
      steps: 4,
    },
  );
  await shot("dark-drag-blank.png");
  await page.mouse.up();
  await shot("dark-menu.png");
  await page.keyboard.press("Escape");
});
