// 画布 desktop QA: 看不到卡片了. When the canvas has cards and none is in view an
// overlay says so and offers 回到卡片 (fit all): not on an empty canvas, not
// during a pan or zoom, the fit glide or the 新手指引, announced once per
// appearance, clear of the toolbar, minimap and zoom controls in five languages.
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
import { motionSettled } from "./settle";

test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const shots = process.env.CANVAS_SHOTS;
let browser: Browser;
let page: Page;
let canvasID = "";
const made: string[] = [];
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

const stage = () => page.locator(".canvas-stage");
const overlay = () => page.locator(".canvas-offscreen-box");
const said = () => page.locator('.canvas-offscreen [role="status"]');
const back = () => overlay().getByRole("button");

// One group and one card inside it, near the origin.
const CARDS = [
  { id: "g1", kind: "group", x: 0, y: 0, w: 420, h: 300, title: "组" },
  {
    id: "s1",
    kind: "script",
    x: 40,
    y: 60,
    w: 260,
    h: 220,
    text: "清晨的海边。",
  },
];

async function reload() {
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await stage().waitFor();
}
async function open(id: string) {
  await page.goto("http://wails.localhost/");
  await page.waitForFunction(() => !!window.go?.main?.App);
  await page.evaluate((id) => {
    window.location.hash = `#/canvas/${id}`;
  }, id);
  await stage().waitFor();
}
/** The canvas with these cards, saved looking at `viewport`, opened afresh. */
async function arrange(
  viewport: { x: number; y: number; k: number },
  cards: unknown[] = CARDS,
) {
  await page.goto("http://wails.localhost/");
  await page.waitForFunction(() => !!window.go?.main?.App);
  const base = await go<Record<string, unknown>>("GetCanvas", canvasID);
  await go("SaveCanvas", { ...base, cards, links: [], viewport });
  await open(canvasID);
}
/** A two-finger slide, far enough that no card is left. */
async function slide(dx: number, dy = 0) {
  const box = (await stage().boundingBox())!;
  await page.mouse.move(box.x + 60, box.y + 60);
  await page.mouse.wheel(dx, dy);
}
async function overlaps(a: string, b: string) {
  const one = await page.locator(a).boundingBox();
  const two = await page.locator(b).boundingBox();
  if (!one || !two) return false;
  return (
    one.x < two.x + two.width &&
    two.x < one.x + one.width &&
    one.y < two.y + two.height &&
    two.y < one.y + one.height
  );
}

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
  canvasID = (await go<{ id: string }>("CreateCanvas", "看不到卡片 QA")).id;
  made.push(canvasID);
});

test.afterAll(async () => {
  await page.goto("http://wails.localhost/").catch(() => {});
  for (const id of made) await go("DeleteCanvas", id).catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await go("ResetDesktopQA").catch(() => {});
  await browser?.close();
  expect(problems).toEqual([]);
});

test("an empty canvas never shows it, even looking far away", async () => {
  await arrange({ x: -5000, y: -5000, k: 1 }, []);
  await expect(page.locator(".canvas-blank")).toBeVisible();
  await page.waitForTimeout(1200);
  await expect(overlay()).toHaveCount(0);
  await expect(said()).toHaveText("");
});

test("a few pixels of a card at the edge are not enough; 24 are", async () => {
  // The group's right edge is at x = 420: 6 pixels of it are left in view.
  await arrange({ x: -414, y: 100, k: 1 });
  await expect(overlay()).toBeVisible();
  await arrange({ x: -390, y: 100, k: 1 });
  await page.waitForTimeout(1200);
  await expect(overlay()).toHaveCount(0);
});

test("not while the view moves; once still it appears and is announced once", async () => {
  await arrange({ x: 100, y: 100, k: 1 });
  await expect(overlay()).toHaveCount(0);
  await said().evaluate((el) => {
    const w = window as unknown as { heard: string[] };
    w.heard = [];
    new MutationObserver(() => {
      if (el.textContent) w.heard.push(el.textContent);
    }).observe(el, { childList: true, characterData: true, subtree: true });
  });
  await slide(3000);
  // Still sliding: each step comes sooner than the quiet time.
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(150);
    await slide(100);
    await expect(overlay()).toHaveCount(0);
  }
  // The view has rested, but not yet for the whole quiet time.
  await page.waitForTimeout(300);
  expect(await overlay().count()).toBe(0);
  await expect(overlay()).toBeVisible();
  await expect(overlay()).toContainText("看不到卡片了");
  await expect(back()).toHaveText("回到卡片");
  await expect(said()).toHaveText("看不到卡片了。可以按“回到卡片”按钮。");
  const heard = () =>
    page.evaluate(
      () => (window as unknown as { heard: string[] }).heard.length,
    );
  await page.waitForTimeout(1200);
  expect(await heard()).toBe(1);
  for (const other of [".canvas-toolbar", ".canvas-minimap", ".canvas-zoom"])
    expect(await overlaps(".canvas-offscreen-box", other)).toBe(false);
  await motionSettled(page.locator(".canvas-offscreen"));
  const axe = await new AxeBuilder({ page })
    .include(".canvas-offscreen")
    .analyze();
  expect(axe.violations).toEqual([]);
  await shot("offscreen-dark.png");
  // Still searching: it shows again after the pause, and is not read again.
  await slide(100);
  await expect(overlay()).toHaveCount(0, { timeout: 400 });
  await expect(overlay()).toBeVisible();
  await page.waitForTimeout(300);
  expect(await heard()).toBe(1);
  // Gone as soon as a card is back in view.
  await slide(-3900);
  await expect(overlay()).toHaveCount(0, { timeout: 400 });
  await page.waitForTimeout(400);
  // Lost anew: read out again.
  await slide(3900);
  await expect(overlay()).toBeVisible();
  await expect.poll(heard).toBe(2);
});

test("a pointer held down never makes it appear", async () => {
  await arrange({ x: 100, y: 100, k: 1 });
  const box = (await stage().boundingBox())!;
  // The press takes the focus from this button: its blur is not a release.
  const button = page.locator(".canvas-toolbar-btn").first();
  await button.focus();
  await page.mouse.move(box.x + box.width - 260, box.y + 40);
  await page.mouse.down();
  await expect(button).not.toBeFocused();
  await page.mouse.move(box.x - 900, box.y + 40, { steps: 6 });
  await page.waitForTimeout(1400);
  await expect(overlay()).toHaveCount(0);
  await page.mouse.up();
  // The whole wait again from the release.
  await page.waitForTimeout(300);
  expect(await overlay().count()).toBe(0);
  await expect(overlay()).toBeVisible();
});

test("a press on the notice is not a press on the canvas; the wheel still works over it", async () => {
  await arrange({ x: -5000, y: -5000, k: 1 });
  await expect(overlay()).toBeVisible();
  await stage().focus();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("v");
  const chosen = page.locator(".canvas-toolbar-btn.is-danger");
  await expect(chosen).toHaveCount(1);
  const text = overlay().locator("p");
  const cursor = (el: Element) => getComputedStyle(el).cursor;
  expect(await text.evaluate(cursor)).toBe("default");
  expect(await back().evaluate(cursor)).toBe("pointer");
  expect(await back().locator("span").evaluate(cursor)).toBe("pointer");
  const at = (await text.boundingBox())!;
  await page.mouse.move(at.x + 10, at.y + at.height / 2);
  await page.mouse.down();
  await page.mouse.move(at.x + 120, at.y + 90, { steps: 4 });
  await expect(page.locator(".canvas-box")).toBeHidden();
  await page.mouse.up();
  await expect(chosen).toHaveCount(1);
  await page.mouse.move(at.x + 10, at.y + at.height / 2);
  await page.mouse.click(at.x + 10, at.y + at.height / 2);
  await expect(chosen).toHaveCount(1);
  await page.mouse.wheel(200, 0);
  await expect(overlay()).toHaveCount(0, { timeout: 400 });
  await page.keyboard.press("h");
});

test("cards too far apart to fit together: one press still finds a card", async () => {
  const two = [0, 40000].map((x, i) => ({
    id: `far${i}`,
    kind: "script",
    x,
    y: 0,
    w: 260,
    h: 220,
    text: "远",
  }));
  await arrange({ x: -30000, y: 100, k: 1 }, two);
  await expect(overlay()).toBeVisible();
  await back().click();
  await expect(page.locator(".canvas-card")).toHaveCount(1);
  await page.waitForTimeout(1200);
  await expect(overlay()).toHaveCount(0);
});

test("a picture being made in view: the cards elsewhere are not missed", async () => {
  const generation = {
    id: "qa-offscreen-pending",
    prompt: "海",
    count: 1,
    ratio: "1:1",
    slots: [{ x: 5000, y: 0, w: 300, h: 300 }],
  };
  await page.goto("http://wails.localhost/");
  await page.waitForFunction(() => !!window.go?.main?.App);
  const base = await go<Record<string, unknown>>("GetCanvas", canvasID);
  await go("SaveCanvas", {
    ...base,
    cards: CARDS,
    links: [],
    viewport: { x: -4800, y: 100, k: 1 },
    generations: [generation],
  });
  await open(canvasID);
  await expect(page.locator(".canvas-slot").first()).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(overlay()).toHaveCount(0);
  const now = await go<Record<string, unknown>>("GetCanvas", canvasID);
  await go("SaveCanvas", { ...now, generations: [] });
  await open(canvasID);
  await expect(overlay()).toBeVisible();
});

test("it comes and goes while a card's text is typed: the typing is not disturbed", async () => {
  await arrange({ x: 100, y: 100, k: 1 }, [CARDS[1]]);
  const card = page.locator('.canvas-card[data-card="s1"]');
  await card.focus();
  await page.keyboard.press("Enter");
  const text = card.locator("textarea");
  await expect(text).toBeFocused();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("甲");
  // Just past the left edge: the card is still drawn and still being typed in.
  await slide(450);
  await expect(overlay()).toBeVisible();
  await expect(text).toBeFocused();
  await slide(-450);
  await expect(overlay()).toHaveCount(0, { timeout: 400 });
  await expect(text).toBeFocused();
  await page.keyboard.type("乙");
  await slide(450);
  await expect(overlay()).toBeVisible();
  await page.keyboard.type("丙");
  await expect(text).toBeFocused();
  await expect(text).toHaveValue("清晨的海边。甲乙丙");
});

test("the keyboard reaches the button; it brings the cards back and leaves the focus on the canvas", async () => {
  await arrange({ x: -5000, y: -5000, k: 0.5 });
  await expect(overlay()).toBeVisible();
  await stage().focus();
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("Tab");
    if (await back().evaluate((el) => el === document.activeElement)) break;
  }
  await expect(back()).toBeFocused();
  await page.keyboard.press("Enter");
  // Gone at once: it is not shown during the glide.
  await expect(overlay()).toHaveCount(0, { timeout: 400 });
  await expect(stage()).toBeFocused();
  await expect(page.locator(".canvas-card")).toHaveCount(2);
  await page.waitForTimeout(1200);
  await expect(overlay()).toHaveCount(0);
});

test("the focus is not lost when the overlay goes while it holds it", async () => {
  await arrange({ x: -5000, y: -5000, k: 1 });
  await back().focus();
  // The zoom key moves the view: the overlay goes, the canvas takes over.
  await page.keyboard.press("-");
  await expect(stage()).toBeFocused();
});

test("five languages, light and dark, at the smallest window: clear of the toolbar, minimap and zoom", async () => {
  const words = {
    "zh-CN": ["看不到卡片了", "回到卡片"],
    en: ["No cards in view", "Back to cards"],
    vi: ["Không thấy thẻ nào", "Quay lại các thẻ"],
    ja: ["カードが見えません", "カードに戻る"],
    ko: ["카드가 보이지 않습니다", "카드로 돌아가기"],
  };
  await arrange({ x: -5000, y: -5000, k: 1 });
  const session = await browser.contexts()[0].newCDPSession(page);
  try {
    await session.send("Emulation.setDeviceMetricsOverride", {
      width: 800,
      height: 600,
      deviceScaleFactor: 1,
      mobile: false,
    });
    for (const mode of ["light", "dark"]) {
      await go("SetAppearance", mode);
      for (const [lang, [title, button]] of Object.entries(words)) {
        await go("SetInterfaceLanguage", lang);
        await reload();
        await expect(overlay()).toBeVisible();
        await expect(overlay().locator("p")).toHaveText(title);
        await expect(back()).toHaveText(button);
        await expect(page.locator(".canvas-minimap")).toBeVisible();
        for (const other of [
          ".canvas-toolbar",
          ".canvas-minimap",
          ".canvas-zoom",
        ])
          expect(
            await overlaps(".canvas-offscreen-box", other),
            `${lang} ${mode} ${other}`,
          ).toBe(false);
        expect(
          await overlay().evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        await motionSettled(page.locator(".canvas-offscreen"));
        const axe = await new AxeBuilder({ page })
          .include(".canvas-offscreen")
          .analyze();
        expect(axe.violations).toEqual([]);
        await shot(`offscreen-${lang}-${mode}.png`);
      }
    }
  } finally {
    await session.send("Emulation.clearDeviceMetricsOverride");
    await session.detach();
    await go("SetInterfaceLanguage", "zh-CN");
    await go("SetAppearance", "dark");
  }
});

test("not while the save conflict has the floor", async () => {
  await arrange({ x: 100, y: 100, k: 1 });
  // The canvas is saved elsewhere, so this page's next save is refused.
  await go("SaveCanvas", await go("GetCanvas", canvasID));
  await slide(3000);
  await expect(page.getByRole("dialog")).toBeVisible({ timeout: 8000 });
  await page.waitForTimeout(1200);
  await expect(overlay()).toHaveCount(0);
  await expect(said()).toHaveText("");
});

test("not during the 新手指引", async () => {
  await page.goto("http://wails.localhost/");
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("SetOnboardingEnabled", true);
  const id = (await go<{ id: string }>("CreateCanvas", "指引中")).id;
  made.push(id);
  await open(id);
  await page.locator('[data-onboarding="entry-script"]').click();
  await expect(page.locator(".canvas-tour")).toBeVisible();
  await page.locator(".canvas-card textarea").blur();
  await slide(4000);
  await page.waitForTimeout(1400);
  await expect(overlay()).toHaveCount(0);
  await page.locator(".canvas-tour-head button").click();
  await expect(page.locator(".canvas-tour")).toHaveCount(0);
  await expect(overlay()).toBeVisible();
  await go("SetOnboardingEnabled", false);
});
