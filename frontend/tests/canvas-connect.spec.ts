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
const tail = () => page.locator(".canvas-connect-tail");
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
  opts: {
    k?: number;
    links?: unknown[];
    many?: boolean;
    /** These cards instead of the usual ones. */
    cards?: unknown[];
  } = {},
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
    cards: opts.cards ?? [...images, script, shotCard],
  });
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(stage()).toBeVisible();
  await expect(cards()).toHaveCount(opts.cards?.length ?? images.length + 2);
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
  await expect(handle("i1")).toHaveCount(0);
  await expect(handle("i2")).toHaveCount(0);
  for (const k of [0.5, 1, 2]) {
    await reset({ k });
    await card("i1").click({ position: { x: 30, y: 24 } });
    await page.mouse.move(2, 2);
    await expect(handle("i1")).toHaveCSS("opacity", "1");
    const b = (await handle("i1").boundingBox())!;
    expect(b.width).toBeGreaterThanOrEqual(24);
    expect(b.height).toBeGreaterThanOrEqual(24);
    expect(b.width).toBeLessThan(32);
  }
  // Under 60 px on screen there is none for the pointer; the keyboard has it.
  await reset({ k: 0.3 });
  await card("i1").click({ position: { x: 30, y: 24 } });
  await expect(handle("i1")).toHaveCSS("opacity", "0");
  await expect(handle("i1")).toHaveCSS("pointer-events", "none");
  await shot("light-zoomed-out.png");
  await handle("i1").focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(handle("i1")).toBeFocused();
  await expect(handle("i1")).toHaveCSS("opacity", "1");
});

test("drag to a card: the takers are marked, the whole card takes it, one undo", async () => {
  await reset();
  // A corner of the shot, far from its middle: the whole card is the target.
  const h = (await card("h1").boundingBox())!;
  await drag("i1", { x: h.x + h.width - 8, y: h.y + h.height - 8 });
  await expect(mark("h1")).toHaveClass(/is-target.*is-over/);
  await expect(tail()).toHaveText("松开：设为参考图");
  await expect(mark("s1")).toHaveClass(/is-target/);
  await expect(mark("i2")).toHaveClass(/is-off/);
  await shot("light-drag-target.png");
  const other = await middle(card("i2"));
  await page.mouse.move(other.x, other.y, { steps: 4 });
  await expect(tail()).toHaveText(
    "图片只能连到文字稿、镜头、出图卡片或视频卡片",
  );
  await shot("light-drag-not-target.png");
  // Let go there: the reason, and nothing changes.
  await page.mouse.up();
  await expect(notice()).toContainText(
    "图片只能连到文字稿、镜头、出图卡片或视频卡片",
  );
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
  await expect(tail()).toHaveText("这两张已经连过了");
  await page.mouse.up();
  expect(await links()).toEqual(["i1>h1:reference"]);
  await page.keyboard.press("Control+z");
  expect(await links()).toEqual([]);

  // Backwards, from the script to the picture: the same link.
  await drag("s1", await middle(card("i2")));
  await expect(tail()).toHaveText("松开：设为角色图");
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
  await expect(tail()).toHaveText(words);
  await page.mouse.up();
  await expect(notice().first()).toContainText(words);
  expect((await links()).length).toBe(4);
  // From the full shot on to blank canvas: no menu, the reason.
  await drag("h1", await blank(480, 520));
  // Said before the release, not offered and then refused.
  await expect(tail()).toHaveText(words);
  await expect(tail().locator("span")).toHaveClass("is-off");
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
  await reset({ many: true, links: full });
  // (Notices outlive a change of page: only a new load has none.)
  await page.reload();
  await expect(cards()).toHaveCount(7);
  await expect(notice()).toHaveCount(0);
  await card("h1").click({ position: { x: 12, y: 12 } });
  await card("i5").click({ modifiers: ["Shift"] });
  await page.getByRole("button", { name: "设为参考图" }).click();
  await expect(notice()).toContainText(words);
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
  await expect(items()).toHaveText(["添加文字稿", "图片生成", "视频生成"]);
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
  expect(await links()).toEqual([]);

  // The window closed without a pick: a later one from the toolbar links nothing.
  await drag("h1", p);
  await page.mouse.up();
  await items().first().click();
  await dialog.locator(".ant-modal-close").click();
  await expect(dialog).toBeHidden();
  await page
    .locator(".canvas-toolbar")
    .getByRole("button", { name: "从作品添加" })
    .click();
  await dialog.locator(".canvas-pick").first().click();
  await dialog.locator(".ant-modal-footer .ant-btn-primary").click();
  await expect(cards()).toHaveCount(5);
  expect(await links()).toEqual([]);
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

  for (const bar of [".canvas-toolbar", ".canvas-minimap"]) {
    await drag("i1", await middle(page.locator(bar)));
    await expect(tail().locator("span")).toHaveCount(0);
    await expect(page.locator(".canvas-connect-mark.is-over")).toHaveCount(0);
    await page.mouse.up();
  }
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
  await expect(handle(id)).toHaveAttribute("aria-haspopup", "menu");
  await shot("light-handle-focus.png");
  await page.keyboard.press("Enter");
  await expect(items().first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(handle(id)).toBeFocused();
  await expect(card(id)).toHaveClass(/is-selected/);
  await page.keyboard.press(" ");
  await expect(items().first()).toBeFocused();
  await page.keyboard.press("Escape");

  await card("i1").hover();
  await handle("i1").click();
  await expect(items()).toHaveText(["添加文字稿", "图片生成", "视频生成"]);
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

const at = (id: string, x: number, y: number, n = 0, w = 220, h = 160) => ({
  id,
  kind: "image",
  x,
  y,
  w,
  h,
  assetID: assets[n].id,
});

test("a picture lying on a 文字稿 stays clickable and draggable after the pointer crosses the card", async () => {
  await go("SetAppearance", "light");
  await page.goto("http://wails.localhost/");
  await reset({
    cards: [{ ...script, x: 0, y: 0 }, at("i1", 60, 280, 0, 120, 90)],
  });
  const big = (await card("s1").boundingBox())!;
  await page.mouse.move(big.x + 200, big.y + 40);
  const small = await middle(card("i1"));
  await page.mouse.move(small.x, small.y, { steps: 8 });
  const top = await page.evaluate(
    ({ x, y }) =>
      document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-card]")
        ?.dataset.card,
    small,
  );
  expect(top).toBe("i1");
  await page.mouse.down();
  await page.mouse.move(small.x + 60, small.y + 20, { steps: 4 });
  await page.mouse.up();
  await expect(card("i1")).toHaveClass(/is-selected/);
  await saved();
  expect((await stored()).cards.find((c) => c.id === "i1")!.x).toBe(120);
});

test("beside a neighbour the handle moves inside; with no room there, the keyboard has it", async () => {
  await reset({ cards: [at("i1", 0, 0), at("i2", 228, 0, 1)] });
  await card("i1").hover({ position: { x: 100, y: 80 } });
  await expect(handle("i1")).toHaveCSS("pointer-events", "auto");
  const own = (await card("i1").boundingBox())!;
  const h = (await handle("i1").boundingBox())!;
  expect(h.x + h.width).toBeLessThanOrEqual(own.x + own.width + 0.5);
  // The neighbour's left edge is the neighbour's.
  const n = (await card("i2").boundingBox())!;
  await page.mouse.click(n.x + 3, n.y + n.height / 2);
  await expect(card("i2")).toHaveClass(/is-selected/);
  await expect(menu()).toHaveCount(0);
  // A neighbour lying over the right side: no room inside either.
  await reset({ cards: [at("i1", 0, 0), at("i2", 190, 0, 1)] });
  await card("i1").hover({ position: { x: 100, y: 80 } });
  await expect(handle("i1")).toHaveCSS("pointer-events", "none");
  await card("i1").click({ position: { x: 100, y: 80 } });
  await stage().focus();
  await handle("i1").focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(handle("i1")).toHaveCSS("opacity", "1");
  await page.keyboard.press("Enter");
  await expect(items()).toHaveText(["添加文字稿", "图片生成", "视频生成"]);
});

test("Tab to a handle or a button past the window edge: the view moves, the stage does not scroll", async () => {
  const scrolled = () =>
    stage().evaluate((el) => [el.scrollLeft, el.scrollTop]);
  const inside = async (target: ReturnType<typeof card>) => {
    const s = (await stage().boundingBox())!;
    const b = (await target.boundingBox())!;
    expect(b.x + b.width).toBeLessThanOrEqual(s.x + s.width + 1);
  };
  const tabTo = async (target: ReturnType<typeof card>) => {
    for (let i = 0; i < 14; i++) {
      await page.keyboard.press("Tab");
      if (await target.evaluate((el) => el === document.activeElement)) return;
    }
  };
  await reset({ cards: [at("i1", 1050, 100), at("i2", 0, 0, 1)] });
  await card("i1").click({ position: { x: 8, y: 8 } });
  await tabTo(handle("i1"));
  await expect(handle("i1")).toBeFocused();
  await expect.poll(scrolled).toEqual([0, 0]);
  await inside(handle("i1"));
  // A press lands where it is aimed.
  const p = await middle(card("i2"));
  await page.mouse.click(p.x, p.y);
  await expect(card("i2")).toHaveClass(/is-selected/);

  // Off the left side the browser cannot scroll at all: the view brings it in.
  await reset({ cards: [at("i1", -250, 100), at("i2", 300, 0, 1)] });
  await card("i1").click({ position: { x: 215, y: 30 } });
  await card("i1").focus();
  await page.keyboard.press("Tab");
  await expect(handle("i1")).toBeFocused();
  await expect
    .poll(async () => (await handle("i1").boundingBox())!.x)
    .toBeGreaterThan((await stage().boundingBox())!.x);

  // A button inside a card had the same before the handle was there.
  await reset({ cards: [script, { ...shotCard, x: 1140 }] });
  await card("h1").click({ position: { x: 8, y: 8 } });
  const edit = card("h1").locator(".doc-edit").first();
  await tabTo(edit);
  await expect(edit).toBeFocused();
  await expect.poll(scrolled).toEqual([0, 0]);
  await inside(edit);
});

test("the handle lies on no control of a card, at 60%, 70%, 80% and 100%", async () => {
  const words = "清晨的海边，风很轻。她沿着沙滩慢慢走。".repeat(12);
  const cardsNow = [
    { ...script, x: 0, y: 0, text: words },
    { ...shotCard, x: 420, y: 0, visual: words, narration: words },
    at("i1", 800, 0),
  ];
  for (const k of [0.6, 0.7, 0.8, 1]) {
    await reset({ k, cards: cardsNow });
    for (const id of ["s1", "h1", "i1"]) {
      await page.mouse.move(2, 2);
      await card(id).hover({ position: { x: 8, y: 8 } });
      await expect(handle(id)).toHaveCSS("opacity", "1");
      const hit = await card(id).evaluate((el) => {
        const own = el.querySelector("[data-link-handle]")!;
        const h = own.getBoundingClientRect();
        return [
          ...el.querySelectorAll(
            "button, textarea, input, select, a[href], .doc-body",
          ),
        ]
          .filter((c) => {
            if (c === own) return false;
            const r = c.getBoundingClientRect();
            return (
              r.width > 0 &&
              Math.min(r.right, h.right) - Math.max(r.left, h.left) > 0.5 &&
              Math.min(r.bottom, h.bottom) - Math.max(r.top, h.top) > 0.5
            );
          })
          .map((c) => c.className || c.tagName);
      });
      expect(hit, `${id} at ${k}`).toEqual([]);
      await shot(`handle-${id}-${k * 100}.png`);
    }
  }
});

test("Tab and Enter for a new card outside the window: the whole card is glided to", async () => {
  await reset({ cards: [{ ...script, x: 0, y: 200, h: 500 }] });
  const add = page
    .locator(".canvas-toolbar")
    .getByRole("button", { name: /添加文字稿/ });
  await add.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(add).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(cards()).toHaveCount(2);
  const fresh = page.locator(".canvas-card.is-script").last();
  await expect
    .poll(async () => {
      const s = (await stage().boundingBox())!;
      const b = (await fresh.boundingBox())!;
      return b.y >= s.y && b.y + b.height <= s.y + s.height;
    })
    .toBe(true);
  await expect(fresh.locator("textarea")).toBeFocused();
});

test("the same result twice is announced twice", async () => {
  await reset();
  await said().evaluate((el) => {
    const w = window as unknown as { __said: string[] };
    w.__said = [];
    new MutationObserver(() => w.__said.push(el.textContent ?? "")).observe(
      el,
      {
        childList: true,
        characterData: true,
        subtree: true,
      },
    );
  });
  const heard = () =>
    page.evaluate(() =>
      (window as unknown as { __said: string[] }).__said.filter(
        (s) => s === "已连上：设为参考图",
      ),
    );
  await drag("i1", await middle(card("h1")));
  await page.mouse.up();
  await expect.poll(async () => (await heard()).length).toBe(1);
  await stage().focus();
  await page.keyboard.press("Control+z");
  await drag("i1", await middle(card("h1")));
  await page.mouse.up();
  await expect.poll(async () => (await heard()).length).toBe(2);
});

test("five links on one shot (made before the cap) load, can be cut, and save", async () => {
  const five = [1, 2, 3, 4, 5].map((n) => ({
    id: `l${n}`,
    from: `i${n}`,
    to: "h1",
    role: "reference",
  }));
  await reset({ many: true, links: five });
  await expect(card("h1").locator(".doc-slot-thumb")).toHaveCount(5);
  await expect(page.locator(".canvas-link")).toHaveCount(5);
  await card("h1").click({ position: { x: 12, y: 12 } });
  await card("h1").locator(".doc-slot-x").first().click();
  expect((await links()).length).toBe(4);
  await reset({ many: true, links: five });
  await card("i1").click();
  await page.keyboard.press("ArrowDown");
  await saved();
  const now = await stored();
  expect(now.links).toHaveLength(5);
  expect(now.cards.find((c) => c.id === "i1")!.y).toBe(10);
});

test("the wheel during a link drag, and a window that loses the pointer", async () => {
  await reset();
  const to = await middle(card("h1"));
  await drag("i1", to);
  await page.mouse.wheel(0, -120);
  await expect(page.locator(".canvas-zoom")).not.toContainText("100%");
  // The line still ends under the pointer, and the card there is the target.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const l = document.querySelector<SVGLineElement>(
          ".canvas-connect-line line",
        )!;
        const m = l.getScreenCTM()!;
        const p = new DOMPoint(l.x2.baseVal.value, l.y2.baseVal.value);
        const s = p.matrixTransform(m);
        return [Math.round(s.x), Math.round(s.y)];
      }),
    )
    .toEqual([Math.round(to.x), Math.round(to.y)]);
  const under = await page.evaluate(
    ({ x, y }) =>
      document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-card]")
        ?.dataset.card ?? "",
    to,
  );
  if (under)
    await expect(page.locator(".canvas-connect-mark.is-over")).toHaveAttribute(
      "data-connect",
      under,
    );
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(page.locator(".canvas-connect-line")).toHaveCount(0);
  await page.mouse.up();
  await expect(menu()).toHaveCount(0);
  expect(await links()).toEqual([]);
});

test("no link drag during the 新手指引 or under the save conflict window", async () => {
  await reset();
  await page.getByRole("button", { name: "操作提示" }).click();
  await page.locator('[data-onboarding="replay"]').click();
  await expect(stage()).toHaveClass(/no-linking/);
  await card("i1").hover();
  await expect(handle("i1")).toBeHidden();
  const b = (await card("i1").boundingBox())!;
  await page.mouse.move(b.x + b.width, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width + 80, b.y + 200, { steps: 4 });
  await expect(page.locator(".canvas-connect-line")).toHaveCount(0);
  await page.mouse.up();
  // Over with it: a walk left behind comes back with the page, takes the
  // keyboard a moment after it opens, and lets no line be drawn.
  await page.getByRole("button", { name: "跳过" }).click();
  await expect(stage()).not.toHaveClass(/no-linking/);

  // Changed elsewhere, and found out while a line is out.
  await reset();
  // The walk started above is still on: its first step takes the keyboard a
  // moment after the canvas opens, and would take it from the card pressed here.
  await expect(page.locator('[data-onboarding="add-script"]')).toBeFocused();
  const other = await go<Record<string, unknown>>("GetCanvas", canvasID);
  await go("SaveCanvas", other);
  await card("i2").click();
  await page.keyboard.press("ArrowDown");
  const to = await middle(card("h1"));
  await drag("i1", to);
  await expect(page.getByText("这块画布在别处被改过")).toBeVisible({
    timeout: 8000,
  });
  await page.mouse.up();
  await expect(page.locator(".canvas-link")).toHaveCount(0);
  await expect(page.locator(".canvas-connect-line")).toHaveCount(0);
  await expect(stage()).toHaveClass(/no-linking/);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "返回画布列表" })
    .click();
});
