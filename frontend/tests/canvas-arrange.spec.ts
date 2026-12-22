// 画布 (0.9.16) desktop QA: 整理画布. The toolbar button (by keyboard) tidies the
// canvas: nothing overlaps, sizes and links stay, the view fits; the toast's 撤销
// and the toolbar's one undo step put every card back; a tidy canvas is said to
// be tidy and gets no undo step; off with its reason while a card is edited;
// five languages; dark and light with axe.
import fs from "node:fs";
import path from "node:path";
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
const shots = process.env.CANVAS_SHOTS;
let browser: Browser;
let page: Page;
let canvasID = "";
let messy: Record<string, unknown>[] = [];
const links = [
  { id: "l1", from: "char", to: "s", role: "character" },
  { id: "l2", from: "ref", to: "c", role: "reference" },
];
const problems: string[] = [];

type Card = {
  id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
};
type Stored = {
  cards: Card[];
  links: { from: string; to: string }[];
  [key: string]: unknown;
};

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
const stored = () => go<Stored>("GetCanvas", canvasID);
const places = async () =>
  Object.fromEntries((await stored()).cards.map((c) => [c.id, [c.x, c.y]]));

const toolbar = () => page.locator(".canvas-toolbar");
const tidy = (name = "整理画布") => toolbar().getByRole("button", { name });
const undo = () => toolbar().getByRole("button", { name: "撤销", exact: true });
const toast = (text: string) =>
  page.locator(".ant-notification-notice").filter({ hasText: text });

/** Close the toast: while it offers 撤销, another press leaves it as it is. */
async function dismiss() {
  await page.locator(".ant-notification-notice-close").click();
  await expect(page.locator(".ant-notification-notice")).toHaveCount(0);
}
async function openCanvas() {
  await page.evaluate((id) => {
    window.location.hash = `#/canvas/${id}`;
  }, canvasID);
  await page.locator(".canvas-stage").waitFor();
  await expect(toolbar()).toBeVisible();
}
async function reload() {
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await page.locator(".canvas-stage").waitFor();
  await expect(toolbar()).toBeVisible();
}
/** The canvas back to the mess it started as, and the editor opened on it. */
async function restore(cards = messy, k = 0.4) {
  await page.goto("http://wails.localhost/");
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("SaveCanvas", {
    ...(await stored()),
    cards,
    links: cards === messy ? links : [],
    viewport: { x: 200, y: 120, k },
  });
  await openCanvas();
}
function overlapping(cards: Card[]) {
  const together = ["g", "in"];
  const out: string[] = [];
  cards.forEach((a, i) =>
    cards.slice(i + 1).forEach((b) => {
      if (together.includes(a.id) && together.includes(b.id)) return;
      if (
        a.x < b.x + b.w &&
        b.x < a.x + a.w &&
        a.y < b.y + b.h &&
        b.y < a.y + a.h
      )
        out.push(`${a.id}/${b.id}`);
    }),
  );
  return out;
}

test.beforeAll(async () => {
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts()[0].pages()[0];
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(m.text());
  });
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "dark");
  await page.goto("http://wails.localhost/");
  await page.waitForFunction(() => !!window.go?.main?.App);
  const assets = await page.evaluate(async () => {
    const out: string[] = [];
    for (let i = 0; i < 4; i++) {
      const c = new OffscreenCanvas(300, 200);
      const g = c.getContext("2d")!;
      g.fillStyle = `hsl(${i * 83} 50% 45%)`;
      g.fillRect(0, 0, 300, 200);
      const blob = await c.convertToBlob({ type: "image/png" });
      const b64: string = await new Promise((r) => {
        const fr = new FileReader();
        fr.onload = () => r(String(fr.result).split(",")[1]);
        fr.readAsDataURL(blob);
      });
      const asset = await window.go!.main!.App!.ImportImage(
        `arrange-qa-${i}.png`,
        b64,
      );
      out.push((asset as { id: string }).id);
    }
    return out;
  });
  canvasID = (await go<{ id: string }>("CreateCanvas", "整理 QA")).id;
  const image = (id: string, i: number, x: number, y: number) => ({
    id,
    kind: "image",
    x,
    y,
    w: 240,
    h: 160,
    assetID: assets[i],
  });
  const takes = (id: string, order: number, x: number, y: number) => ({
    id,
    kind: "shot",
    x,
    y,
    w: 340,
    h: 600,
    scriptID: "s",
    order,
    narration: `第 ${order} 句。`,
    visual: "清晨的街道。",
    seconds: 4,
  });
  messy = [
    image("loose", 0, 1300, 100),
    {
      id: "s",
      kind: "script",
      x: 420,
      y: 260,
      w: 380,
      h: 448,
      text: "第 1 句。第 2 句。第 3 句。",
    },
    takes("b", 2, 150, 120),
    takes("a", 1, 700, 500),
    takes("c", 3, 300, 40),
    image("char", 1, 500, 300),
    image("ref", 2, 180, 200),
    { id: "g", kind: "group", x: 0, y: 0, w: 320, h: 260 },
    image("in", 3, 40, 60),
  ];
  await go("SaveCanvas", {
    ...(await stored()),
    cards: messy,
    links,
    viewport: { x: 200, y: 120, k: 0.4 },
  });
  await openCanvas();
});

test.afterAll(async () => {
  if (canvasID) await go("DeleteCanvas", canvasID).catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await browser?.close();
  expect(problems).toEqual([]);
});

test("the keyboard tidies the canvas, and the toast's 撤销 puts every card back", async () => {
  const before = await places();
  const sizes = (await stored()).cards.map((c) => [c.id, c.w, c.h]);
  await expect(undo()).toBeDisabled();
  await shot("arrange-before.png");
  await tidy().focus();
  await page.keyboard.press("Enter");
  await expect(toast("画布已整理好")).toBeVisible();
  await expect.poll(places).not.toEqual(before);
  const after = await stored();
  expect(overlapping(after.cards)).toEqual([]);
  expect(after.cards.map((c) => [c.id, c.w, c.h])).toEqual(sizes);
  expect(after.cards.map((c) => c.id)).toEqual(messy.map((c) => c.id));
  expect(after.links).toHaveLength(2);
  // The view fits them all.
  const stage = (await page.locator(".canvas-stage").boundingBox())!;
  await expect
    .poll(async () => {
      for (const c of after.cards) {
        const b = await page.locator(`[data-card="${c.id}"]`).boundingBox();
        if (
          !b ||
          b.x < stage.x - 1 ||
          b.y < stage.y - 1 ||
          b.x + b.width > stage.x + stage.width + 1 ||
          b.y + b.height > stage.y + stage.height + 1
        )
          return c.id;
      }
      return "";
    })
    .toBe("");
  await shot("arrange-after.png");
  const back = toast("画布已整理好").getByRole("button", {
    name: /撤\s?销/,
  });
  await back.focus();
  await page.keyboard.press("Enter");
  await expect.poll(places).toEqual(before);
  await expect(toast("画布已整理好")).toHaveCount(0);
  // The button went with the toast: the keyboard is on 整理画布.
  await expect(tidy()).toBeFocused();
  await expect(undo()).toBeDisabled();
});

test("one undo step; a tidy canvas is said to be tidy and gets no step", async () => {
  await restore();
  const before = await places();
  await tidy().click();
  await expect(toast("画布已整理好")).toBeVisible();
  await expect.poll(places).not.toEqual(before);
  const tidied = await places();
  await dismiss();
  await tidy().click();
  await expect(toast("画布已经很整齐了")).toBeVisible();
  await page.waitForTimeout(1200);
  expect(await places()).toEqual(tidied);
  await undo().click();
  await expect.poll(places).toEqual(before);
  await expect(undo()).toBeDisabled();
});

test("off with its reason while a card is being edited", async () => {
  // At full size the card has its fields (zoomed out it shows a face), and
  // nothing lies on it.
  await restore(
    messy.filter((c) => c.id === "s" || c.id === "loose"),
    1,
  );
  const before = await places();
  await expect(tidy()).toBeEnabled();
  await page.locator('[data-card="s"]').focus();
  await page.keyboard.press("Enter");
  const field = page.locator('[data-card="s"] textarea').first();
  await expect(field).toBeFocused();
  await expect(tidy()).toHaveAttribute("aria-disabled", "true");
  await expect(tidy()).toHaveAccessibleName("整理画布 — 先完成正在编辑的卡片");
  await tidy().click({ force: true });
  await expect(field).toBeFocused();
  await page.waitForTimeout(1200);
  expect(await places()).toEqual(before);
  await page.keyboard.press("Escape");
  await expect(tidy()).toBeEnabled();
});

test("five languages: the button and both toasts fit", async () => {
  const langs = [
    ["zh-CN", "整理画布", "画布已整理好", "画布已经很整齐了"],
    ["en", "Tidy canvas", "Canvas tidied", "The canvas is already tidy"],
    ["vi", "Sắp xếp canvas", "Đã sắp xếp canvas", "Canvas đã gọn gàng rồi"],
    [
      "ja",
      "キャンバスを整理",
      "キャンバスを整理しました",
      "キャンバスはすでに整っています",
    ],
    [
      "ko",
      "캔버스 정리",
      "캔버스를 정리했습니다",
      "캔버스가 이미 정리되어 있습니다",
    ],
  ];
  for (const [lang, name, done, already] of langs) {
    await go("SetInterfaceLanguage", lang);
    await restore();
    await reload();
    for (const text of [done, already]) {
      await tidy(name).click();
      await expect(toast(text)).toBeVisible();
      expect(
        await toast(text).evaluate((el) =>
          [el, ...el.querySelectorAll("*")].every(
            (n) => n.scrollWidth <= n.clientWidth + 1 || !n.clientWidth,
          ),
        ),
      ).toBe(true);
      await shot(`arrange-${lang}-${text === done ? "done" : "already"}.png`);
      await dismiss();
    }
  }
  await go("SetInterfaceLanguage", "zh-CN");
});

test("dark and light pass axe with the toast open", async () => {
  for (const mode of ["dark", "light"] as const) {
    await go("SetAppearance", mode);
    await restore();
    await reload();
    await expect(page.locator("html")).toHaveAttribute("data-mode", mode);
    await tidy().click();
    await expect(toast("画布已整理好")).toBeVisible();
    await page.waitForTimeout(500);
    const results = await new AxeBuilder({ page })
      .include(".canvas-toolbar")
      .include(".ant-notification")
      .analyze();
    expect(results.violations).toEqual([]);
    await shot(`arrange-toast-${mode}.png`);
  }
});

const done = () => toast("画布已整理好");
const offer = () => done().getByRole("button", { name: /撤\s?销/ });
async function tidied() {
  await restore();
  const before = await places();
  await tidy().click();
  await expect(done()).toBeVisible();
  await expect.poll(places).not.toEqual(before);
  return { before, after: await places() };
}

test("undone elsewhere, the toast goes: toolbar undo, Ctrl+Z, and redo does not bring it back", async () => {
  for (const how of ["button", "keys"]) {
    const { before, after } = await tidied();
    if (how === "button") await undo().click();
    else {
      await page.locator(".canvas-stage").focus();
      await page.keyboard.press("Control+z");
    }
    await expect.poll(places).toEqual(before);
    await expect(done()).toHaveCount(0);
    await toolbar().getByRole("button", { name: "重做" }).click();
    await expect.poll(places).toEqual(after);
    await expect(done()).toHaveCount(0);
  }
});

test("a double press keeps the 撤销, and after another change it takes nothing back", async () => {
  await restore();
  const before = await places();
  await tidy().dblclick();
  await expect(offer()).toBeVisible();
  await expect(toast("画布已经很整齐了")).toHaveCount(0);
  await expect.poll(places).not.toEqual(before);
  const after = await places();
  await page.locator('[data-card="loose"]').click();
  await page.keyboard.press("Delete");
  await expect.poll(async () => (await stored()).cards.length).toBe(8);
  await offer().click();
  await expect(toast("画布之后又有改动")).toBeVisible();
  await page.waitForTimeout(1200);
  const left = { ...after };
  delete left.loose;
  expect(await places()).toEqual(left);
});

test("already tidy still brings the cards into view", async () => {
  await tidied();
  await dismiss();
  const stage = (await page.locator(".canvas-stage").boundingBox())!;
  await page.mouse.move(stage.x + 20, stage.y + 20);
  await page.keyboard.down(" ");
  await page.mouse.down();
  await page.mouse.move(stage.x + 1100, stage.y + 700, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up(" ");
  const card = page.locator('[data-card="s"]');
  const seen = async () => {
    if (!(await card.count())) return false;
    const b = (await card.boundingBox())!;
    return b.x >= stage.x && b.x + b.width <= stage.x + stage.width;
  };
  await expect.poll(seen).toBe(false);
  await tidy().click();
  await expect(toast("画布已经很整齐了")).toBeVisible();
  await expect.poll(seen).toBe(true);
});

test("leaving the canvas takes the toast with it", async () => {
  const { after } = await tidied();
  await page.getByRole("button", { name: "返回画布列表" }).click();
  await expect(page.locator(".canvas-stage")).toHaveCount(0);
  await expect(done()).toHaveCount(0);
  await openCanvas();
  await expect(done()).toHaveCount(0);
  expect(await places()).toEqual(after);
});

test("off on an empty canvas, and the keyboard can read why", async () => {
  await restore([]);
  // The 新手指引 may start on an empty canvas and takes the focus: close it.
  const tour = page.locator(".canvas-tour");
  await tour.waitFor({ timeout: 3000 }).catch(() => {});
  if (await tour.count())
    await page.locator(".canvas-tour-head button").click();
  await expect(tour).toHaveCount(0);
  const button = tidy();
  await expect(button).toHaveAttribute("aria-disabled", "true");
  await expect(button).toHaveAccessibleName("整理画布 — 画布上还没有卡片");
  await page.mouse.move(2, 2);
  await undo().focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(button).toBeFocused();
  await expect(
    page
      .locator(".ant-tooltip:not(.ant-tooltip-hidden)")
      .filter({ hasText: "画布上还没有卡片" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tooltips()).toHaveCount(0);
});

const tooltips = () =>
  page.locator(".ant-tooltip:not(.ant-tooltip-hidden):visible");
const stageHasFocus = () =>
  page.evaluate(
    () => !!document.activeElement?.classList.contains("canvas-stage"),
  );

test("撤销 by mouse leaves the focus on the stage", async () => {
  const { before } = await tidied();
  await offer().click();
  await expect.poll(places).toEqual(before);
  await expect.poll(stageHasFocus).toBe(true);
});

test("a second tidy with the toast open: its 撤销 takes back only that one", async () => {
  await tidied();
  await page.locator('[data-card="loose"]').click();
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await page.waitForTimeout(1200);
  const nudged = await places();
  await tidy().click();
  await expect.poll(places).not.toEqual(nudged);
  await expect(done()).toHaveCount(1);
  await offer().click();
  await expect.poll(places).toEqual(nudged);
  await expect(done()).toHaveCount(0);
});

test("the toast stays while the keyboard is on it, and closing it keeps the focus", async () => {
  await tidied();
  await page.mouse.move(2, 2);
  await offer().focus();
  await page.waitForTimeout(9500);
  await expect(done()).toBeVisible();
  // Enter on ×: the focus goes to 整理画布, not nowhere.
  await done().locator(".ant-notification-notice-close").focus();
  await page.keyboard.press("Enter");
  await expect(done()).toHaveCount(0);
  await expect(tidy()).toBeFocused();
  // Left alone it goes by itself.
  await tidied();
  await page.mouse.move(2, 2);
  await expect(done()).toHaveCount(0, { timeout: 12000 });
});

test("Ctrl+Z works from inside the toast, and the focus is kept", async () => {
  const { before } = await tidied();
  await offer().focus();
  await page.keyboard.press("Control+z");
  await expect.poll(places).toEqual(before);
  await expect(done()).toHaveCount(0);
  await expect(tidy()).toBeFocused();
});

test("no tooltip when a closed window hands the focus back", async () => {
  await restore();
  await toolbar().getByRole("button", { name: "生成设置" }).click();
  const dialog = page.locator(".ant-modal-wrap:visible");
  await expect(dialog).toHaveCount(1);
  await dialog.locator(".ant-modal-close").click();
  await expect(dialog).toHaveCount(0);
  await page.mouse.move(2, 2);
  await page.waitForTimeout(800);
  await expect(tooltips()).toHaveCount(0);
});

test("the replayed 新手指引 focuses 添加文字稿 without opening its tooltip", async () => {
  await restore();
  // With the keyboard all the way: the case where focus looks like the user's.
  await page.getByRole("button", { name: "操作提示" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "重新开始新手指引" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".canvas-tour")).toBeVisible();
  await expect(page.locator('[data-onboarding="add-script"]')).toBeFocused();
  await page.waitForTimeout(800);
  await expect(tooltips()).toHaveCount(0);
  await page.locator(".canvas-tour-head button").click();
  await expect(page.locator(".canvas-tour")).toHaveCount(0);
});

test("closing the toast with the mouse leaves the focus on the stage", async () => {
  await tidied();
  await done().locator(".ant-notification-notice-close").click();
  await expect(done()).toHaveCount(0);
  await expect.poll(stageHasFocus).toBe(true);
});

test("Escape on a tooltip the keyboard opened keeps the selection", async () => {
  await restore();
  const selected = page.locator("[data-card].is-selected");
  await page.locator('[data-card="loose"]').click();
  await expect(selected).toHaveCount(1);
  const remove = toolbar().getByRole("button", { name: "删除" });
  await toolbar().getByRole("button").first().focus();
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press("Tab");
    if (await remove.evaluate((el) => el === document.activeElement)) break;
  }
  await expect(remove).toBeFocused();
  await page.mouse.move(2, 2);
  await expect(tooltips()).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(tooltips()).toHaveCount(0);
  await expect(selected).toHaveCount(1);
});
