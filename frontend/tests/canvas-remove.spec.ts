// 画布 desktop QA: what a delete says. A delete that takes several cards shows
// how many went and offers 撤销; one card only says so to a screen reader; the
// bin says beforehand that a 文字稿 takes its shots and final video with it.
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
import { motionSettled } from "./settle";

test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const shots = process.env.CANVAS_SHOTS;
let browser: Browser, page: Page;
let canvasID = "";
let assetID = "";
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
  cards: { id: string; x: number }[];
  links: { id: string; from: string; to: string; role: string }[];
};
const saved = () =>
  expect(page.locator(".canvas-status")).toHaveAttribute(
    "data-save-state",
    "saved",
    {
      timeout: 8000,
    },
  );
async function stored() {
  await saved();
  const c = await go<Stored>("GetCanvas", canvasID);
  return {
    cards: c.cards.map((x) => x.id).sort(),
    links: c.links.map((l) => `${l.from}>${l.to}:${l.role}`).sort(),
  };
}

const stage = () => page.locator(".canvas-stage");
const cards = () => page.locator(".canvas-card");
const card = (id: string) => page.locator(`[data-card="${id}"]`);
const toolbar = () => page.locator(".canvas-toolbar");
const bin = () => toolbar().locator(".canvas-remove");
const notices = () => page.locator(".ant-notification-notice");
const toast = (text: string) => notices().filter({ hasText: text });
const takeBack = () => notices().getByRole("button", { name: "撤销" });
const said = (text: string) =>
  page.locator('.canvas-editor > [role="status"]').filter({ hasText: text });

const image = (id: string, x: number, y: number) => ({
  id,
  kind: "image",
  x,
  y,
  w: 160,
  h: 120,
  assetID,
});
const shotCard = (id: string, order: number, x: number) => ({
  id,
  kind: "shot",
  scriptID: "s",
  order,
  x,
  y: 0,
  w: 240,
  h: 320,
  visual: "海浪",
  narration: "海边。",
  seconds: 5,
});
const STORY = [
  {
    id: "s",
    kind: "script",
    x: 0,
    y: 0,
    w: 300,
    h: 320,
    text: "清晨的海边，风很轻。",
  },
  shotCard("h1", 1, 340),
  shotCard("h2", 2, 600),
  { id: "f", kind: "film", scriptID: "s", x: 860, y: 0, w: 240, h: 320 },
];
const LINKS = [
  { id: "l1", from: "a", to: "s", role: "character" },
  { id: "l2", from: "b", to: "h1", role: "reference" },
];
// (A function: the pictures' asset is there only once the run has begun.)
const all = () => [...STORY, image("a", 0, 380), image("b", 340, 380)];

/** The canvas with these cards, opened afresh. */
async function open(list: unknown[] = all(), links: unknown[] = LINKS) {
  // What the last test did is saved before its page is left.
  if (await stage().count()) await saved();
  await page.goto("http://wails.localhost/#/canvas");
  await expect(stage()).toHaveCount(0);
  const base = await go<Record<string, unknown>>("GetCanvas", canvasID);
  await go("SaveCanvas", {
    ...base,
    generations: [],
    links,
    cards: list,
    // At 100%: zoomed out the cards would show their faces, without a head.
    viewport: { x: 40, y: 120, k: 1 },
  });
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await page.evaluate((id) => {
    window.location.hash = `#/canvas/${id}`;
  }, canvasID);
  await expect(cards()).toHaveCount(list.length);
}
/** The 文字稿 selected, by its head. */
const pickScript = () =>
  card("s")
    .locator(".doc-head")
    .click({ position: { x: 12, y: 8 } });

test.beforeAll(async () => {
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts()[0].pages()[0];
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("console", (m) => {
    // (The tests open pages by changing the address, which the router did not
    // make; the program never does.)
    if (m.text().startsWith("You are trying to use a blocker on a POP")) return;
    if (m.type() === "error" || m.type() === "warning") problems.push(m.text());
  });
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("ResetDesktopQA");
  await go("SetOnboardingQA", "auto-off", 0, ["first-card", "box-select"]);
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "light");
  await page.goto("http://wails.localhost/");
  await page.waitForFunction(() => !!window.go?.main?.App);
  assetID = await page.evaluate(async () => {
    const c = new OffscreenCanvas(400, 300);
    const g = c.getContext("2d")!;
    g.fillStyle = "#4d6b57";
    g.fillRect(0, 0, 400, 300);
    const blob = await c.convertToBlob({ type: "image/png" });
    const b64: string = await new Promise((r) => {
      const fr = new FileReader();
      fr.onload = () => r(String(fr.result).split(",")[1]);
      fr.readAsDataURL(blob);
    });
    const asset = await window.go!.main!.App!.ImportImage("remove.png", b64);
    return (asset as { id: string }).id;
  });
  canvasID = (await go<{ id: string }>("CreateCanvas", "删除 QA")).id;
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

test("the bin says that a 文字稿 takes its shots and final video with it", async () => {
  await open();
  const note = page.locator(
    ".ant-tooltip:not(.ant-tooltip-hidden) .canvas-toolbar-note",
  );
  await card("a").click();
  await bin().hover();
  await expect(note).toHaveText("只从画布上拿掉，图片仍在作品里");
  await page.mouse.move(2, 2);
  await expect(note).toHaveCount(0);
  await pickScript();
  await bin().hover();
  await expect(note).toHaveText("连同它的镜头和成片一起拿掉，可以撤销");
  await motionSettled(page);
  await shot("remove-note-script.png");
});

test("deleting a 文字稿 says how many went and why; 撤销 brings them back with their links", async () => {
  await open();
  const before = await stored();
  await pickScript();
  await bin().click();
  await expect(cards()).toHaveCount(2);
  const notice = toast("已删除 4 张卡片");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("文字稿的镜头和成片也一起删除了");
  expect((await stored()).links).toEqual([]);
  await motionSettled(page);
  await shot("remove-toast-light.png");
  const axe = await new AxeBuilder({ page })
    .include(".ant-notification")
    .analyze();
  expect(axe.violations).toEqual([]);
  await takeBack().click();
  await expect(cards()).toHaveCount(6);
  await expect(notices()).toHaveCount(0);
  expect(await stored()).toEqual(before);
});

test("Ctrl+Z takes the toast away", async () => {
  await open();
  await pickScript();
  await page.keyboard.press("Delete");
  await expect(toast("已删除 4 张卡片")).toBeVisible();
  await stage().focus();
  await page.keyboard.press("Control+z");
  await expect(cards()).toHaveCount(6);
  await expect(notices()).toHaveCount(0);
});

test("after another change 撤销 says so and takes nothing back", async () => {
  await open();
  await pickScript();
  await page.keyboard.press("Delete");
  await expect(toast("已删除 4 张卡片")).toBeVisible();
  await card("a").click();
  await page.keyboard.press("ArrowRight");
  await takeBack().click();
  await expect(toast("画布之后又有改动，请用工具栏的“撤销”")).toBeVisible();
  await expect(notices()).toHaveCount(1);
  await expect(takeBack()).toHaveCount(0);
  await expect(cards()).toHaveCount(2);
});

test("two pictures: one line, and from the toast's button by keyboard the focus goes to the canvas", async () => {
  await open([image("a", 0, 0), image("b", 340, 0)], []);
  await card("a").click();
  await card("b").click({ modifiers: ["Shift"] });
  await page.keyboard.press("Delete");
  const notice = toast("已删除 2 张卡片");
  await expect(notice).toBeVisible();
  await expect(notice).not.toContainText("镜头");
  await takeBack().focus();
  // Ctrl+Z and Ctrl+Y are let through from the toast.
  await page.keyboard.press("Enter");
  await expect(cards()).toHaveCount(2);
  await expect(notices()).toHaveCount(0);
  await expect(stage()).toBeFocused();
});

test("the toast stands in the stage's corner: under the header, and beside the 协作 panel when that is open", async () => {
  await open([image("a", 0, 0), image("b", 340, 0)], []);
  const header = (await page.locator(".canvas-bar").boundingBox())!;
  const remove = async () => {
    await card("a").click();
    await card("b").click({ modifiers: ["Shift"] });
    await page.keyboard.press("Delete");
    const notice = toast("已删除 2 张卡片");
    await expect(notice).toBeVisible();
    await motionSettled(page);
    const at = (await notice.boundingBox())!;
    // Nothing of the header is under it: 开启协作 stays in reach.
    expect(at.y).toBeGreaterThanOrEqual(header.y + header.height);
    return at;
  };
  const alone = await remove();
  const whole = (await stage().boundingBox())!;
  expect(alone.x + alone.width).toBeLessThanOrEqual(whole.x + whole.width);
  expect(alone.x + alone.width).toBeGreaterThan(whole.x + whole.width - 60);
  await takeBack().click();
  await expect(cards()).toHaveCount(2);
  // With the panel open it is beside the panel, not over its head.
  const toggle = page.locator("[data-assist-toggle]");
  await toggle.click();
  const panel = page.locator(".assist-panel");
  await expect(panel).toBeVisible();
  await motionSettled(page);
  try {
    const beside = await remove();
    const side = (await panel.boundingBox())!;
    expect(beside.x + beside.width).toBeLessThanOrEqual(side.x);
    expect(beside.x + beside.width).toBeGreaterThan(side.x - 60);
    await shot("remove-toast-beside-panel.png");
    await takeBack().click();
    await expect(cards()).toHaveCount(2);
  } finally {
    // (Before 开始使用, the button puts the panel away and ends it.)
    await toggle.click();
    await expect(panel).toHaveCount(0);
  }
});

test("the newest toast takes the older one's place", async () => {
  // A picture out of line: there is something to tidy.
  await open([...all(), image("c", 700, 420)]);
  await card("a").click();
  await card("b").click({ modifiers: ["Shift"] });
  await page.keyboard.press("Delete");
  await expect(toast("已删除 2 张卡片")).toBeVisible();
  await toolbar().getByRole("button", { name: "整理画布" }).click();
  await expect(toast("画布已整理好")).toBeVisible();
  await expect(notices()).toHaveCount(1);
  await takeBack().click();
  await expect(notices()).toHaveCount(0);
  // The tidy was taken back, not the delete before it.
  await expect(cards()).toHaveCount(5);
});

test("one card shows no toast, only words for a screen reader", async () => {
  await open();
  await card("a").click();
  await page.keyboard.press("Delete");
  await expect(cards()).toHaveCount(5);
  await expect(said("已删除，可以撤销")).toHaveCount(1);
  await expect(notices()).toHaveCount(0);
  // The same words are said for the next one.
  await card("b").click();
  await page.keyboard.press("Delete");
  await expect(cards()).toHaveCount(4);
  await expect(said("已删除，可以撤销")).toHaveCount(1);
  await expect(notices()).toHaveCount(0);
});

test("解散分组 says neither", async () => {
  await open(
    [
      {
        id: "g",
        kind: "group",
        x: 0,
        y: 0,
        w: 420,
        h: 300,
        title: "一组",
      },
      image("a", 40, 80),
    ],
    [],
  );
  await card("g").locator(".canvas-group-titlebar").click();
  await page
    .locator(".canvas-selection-bar")
    .getByRole("button", { name: "解散分组" })
    .click();
  await expect(cards()).toHaveCount(1);
  // The button went with the frame: the keyboard is the canvas's.
  await expect(stage()).toBeFocused();
  await saved();
  await expect(said("已删除")).toHaveCount(0);
  await expect(notices()).toHaveCount(0);
});

test("after a delete the keyboard is on the canvas, from a focused card and from the bin", async () => {
  await open([image("a", 0, 0), image("b", 340, 0), image("c", 680, 0)], []);
  await card("a").click();
  await card("a").focus();
  await expect(card("a")).toBeFocused();
  await page.keyboard.press("Delete");
  await expect(cards()).toHaveCount(2);
  await expect(stage()).toBeFocused();
  // Enter on the bin, which goes away with the selection.
  await card("b").click();
  await bin().focus();
  await page.keyboard.press("Enter");
  await expect(cards()).toHaveCount(1);
  await expect(bin()).toHaveCount(0);
  await expect(stage()).toBeFocused();
});

test("the toast in the dark appearance and in Vietnamese", async () => {
  try {
    for (const [mode, lang, words] of [
      ["dark", "zh-CN", "已删除 4 张卡片"],
      ["light", "vi", "Đã xóa 4 thẻ"],
    ] as const) {
      await go("SetAppearance", mode);
      await go("SetInterfaceLanguage", lang);
      await open();
      await expect(page.locator("html")).toHaveAttribute("data-mode", mode);
      await pickScript();
      await page.keyboard.press("Delete");
      await expect(toast(words)).toBeVisible();
      await motionSettled(page);
      await shot(`remove-toast-${mode}-${lang}.png`);
      const axe = await new AxeBuilder({ page })
        .include(".ant-notification")
        .analyze();
      expect(axe.violations).toEqual([]);
    }
  } finally {
    await go("SetAppearance", "light");
    await go("SetInterfaceLanguage", "zh-CN");
  }
});
