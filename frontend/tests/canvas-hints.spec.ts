// 画布 (0.9.6) desktop QA: no standing hint list, the "?" at the bottom right
// with the whole shortcut table, the hand cursor and the card border and
// handles under the pointer, and the two one-time tips (the first card; the
// first drag of the empty background with 3 or more cards): each appears once,
// goes at the next operation or after 6 seconds, is read out, stays away while
// the 新手指引 switch is off and comes once more after it is switched on. Five
// languages, 明 and 暗, axe with a bubble on screen. Nothing real is called.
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
import { callsSettled } from "./settle";
test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
let browser: Browser, page: Page;
type Lang = "zh-CN" | "en" | "vi" | "ja" | "ko";
const table = JSON.parse(
  fs.readFileSync(
    path.resolve(import.meta.dirname, "../src/i18n/messages/canvas.json"),
    "utf8",
  ),
) as Record<Lang, Record<string, string>>;
const langs: Lang[] = ["zh-CN", "en", "vi", "ja", "ko"];
const text = (lang: Lang, key: string) => table[lang][key];

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
type State = { mode: string; pendingTips: string[] };
const onboarding = () => go<State>("OnboardingState");

// A new empty canvas, opened.
async function freshCanvas(name: string) {
  const made = await go<{ id: string }>("CreateCanvas", name);
  // Through the list, so the editor is mounted again and asks for the state.
  await page.goto("http://wails.localhost/#/canvas");
  await expect(page.locator(".canvas-stage")).toHaveCount(0);
  await page.goto(`http://wails.localhost/#/canvas/${made.id}`);
  await expect(page.locator(".canvas-stage")).toBeVisible();
}
const cards = () => page.locator("[data-card]");
const tip = () => page.locator(".canvas-tip");
async function addScripts(
  n: number,
  label = text("zh-CN", "canvas.addScript"),
) {
  for (let i = 0; i < n; i++) {
    // A new script goes below the others and the window goes to it (0.9.14),
    // so cards that leave the window are not drawn: look for a new id, not a count.
    const ids = () =>
      cards().evaluateAll((els) => els.map((e) => e.getAttribute("data-card")));
    const before = await ids();
    await page.getByRole("button", { name: label }).click();
    await expect
      .poll(async () => (await ids()).some((id) => !before.includes(id)))
      .toBe(true);
    // The new script is open for typing; leave it.
    await page.keyboard.press("Escape");
  }
}
// A place on the stage with no card, button or tip under it.
async function emptyPoint() {
  const p = await page.evaluate(() => {
    const r = document.querySelector(".canvas-stage")!.getBoundingClientRect();
    for (let fy = 0.92; fy > 0.1; fy -= 0.08)
      for (let fx = 0.92; fx > 0.1; fx -= 0.08) {
        const x = r.left + r.width * fx;
        const y = r.top + r.height * fy;
        const el = document.elementFromPoint(x, y);
        if (
          el &&
          !el.closest(
            "[data-card], button, .canvas-zoom, .canvas-minimap, .canvas-toolbar, .canvas-selection-bar",
          )
        )
          return { x, y };
      }
    return null;
  });
  if (!p) throw new Error("no empty place on the canvas");
  return p;
}
async function dragBackground() {
  const p = await emptyPoint();
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x - 20, p.y - 10, { steps: 4 });
  await page.mouse.move(p.x - 60, p.y - 30, { steps: 4 });
  await page.mouse.up();
}
const reset = (mode: string, seen: string[] = []) =>
  go("SetOnboardingQA", mode, 0, seen);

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
});
test.afterAll(async () => {
  await go("SetAppearance", "system").catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await browser?.close();
});

test("no hint list stays on the canvas; the ? is at the bottom right and opens the whole shortcut table", async () => {
  await reset("off");
  await freshCanvas("提示表");
  await expect(page.locator(".canvas-hint")).toHaveCount(0);
  const help = page.getByRole("button", { name: "操作提示" });
  await expect(help).toBeVisible();
  const zoom = (await page.locator(".canvas-zoom").boundingBox())!;
  const stage = (await page.locator(".canvas-stage").boundingBox())!;
  expect(zoom.x + zoom.width).toBeGreaterThan(stage.x + stage.width - 40);
  expect(zoom.y + zoom.height).toBeGreaterThan(stage.y + stage.height - 40);
  // The percentage button is a button (back to 100%).
  await expect(
    page.locator(".canvas-zoom").getByRole("button", { name: /100%/ }),
  ).toBeVisible();
  await help.click();
  const pop = page.locator(".ant-popover");
  for (const key of [
    "zoom",
    "pan",
    "box",
    "focus",
    "move",
    "edit",
    "delete",
    "mode",
  ] as const)
    await expect(
      pop.locator(".canvas-hint-list li", {
        hasText: text("zh-CN", `canvas.hint.${key}`),
      }),
    ).toHaveCount(1);
  // The canvas menus (0.9.16).
  await expect(
    pop.locator(".canvas-hint-list li", {
      hasText: text("zh-CN", "canvas.menu.hint"),
    }),
  ).toHaveCount(1);
  await expect(pop.locator(".canvas-hint-list li")).toHaveCount(10);
  await page.keyboard.press("Escape");
});

test("the empty canvas shows a hand, a card shows its border and resize handles under the pointer", async () => {
  await reset("off");
  await freshCanvas("悬停");
  await addScripts(1);
  const stage = page.locator(".canvas-stage");
  const away = await emptyPoint();
  // The new script is selected: a click on the empty canvas lets go of it.
  await page.mouse.click(away.x, away.y);
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(0);
  await expect(page.locator("[data-handle]")).toHaveCount(0);
  expect(await stage.evaluate((el) => getComputedStyle(el).cursor)).toBe(
    "grab",
  );
  // Pressed on the empty canvas: the grabbing hand.
  await page.mouse.down();
  await page.mouse.move(away.x - 30, away.y - 5, { steps: 3 });
  await expect(stage).toHaveClass(/is-panning/);
  expect(await stage.evaluate((el) => getComputedStyle(el).cursor)).toBe(
    "grabbing",
  );
  await page.mouse.up();
  // Over the card (not selected): border and four handles; away: gone.
  const card = cards().first();
  await page.mouse.click(away.x, away.y);
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(0);
  const box = (await card.boundingBox())!;
  const ring = () => card.evaluate((el) => getComputedStyle(el).boxShadow);
  const before = await ring();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(card.locator("[data-handle]")).toHaveCount(4);
  await expect.poll(ring).not.toBe(before);
  await page.mouse.move(away.x, away.y);
  await expect(page.locator("[data-handle]")).toHaveCount(0);
  await expect.poll(ring).toBe(before);
});

test("the ring of the focused canvas is for the keyboard: none after a press, square and grey after a walk", async () => {
  await reset("off");
  await freshCanvas("焦点框");
  // A script open for typing: the last input was a key, so the browser would
  // ring whatever gets the focus next.
  await page.getByRole("button", { name: "添加文字稿" }).click();
  await expect(cards().first().locator("textarea")).toBeFocused();
  await page.keyboard.type("海");
  await page.keyboard.press("Escape");
  const stage = page.locator(".canvas-stage");
  const ring = () =>
    stage.evaluate((el) => {
      const s = getComputedStyle(el);
      return s.outlineStyle === "none" || s.outlineColor === "rgba(0, 0, 0, 0)"
        ? "none"
        : `${s.outlineWidth} ${s.outlineOffset} ${s.borderRadius}`;
    });
  await page.waitForTimeout(500);
  await cards().first().click();
  await expect(stage).toBeFocused();
  for (const key of ["v", "h", "Escape"]) {
    await page.keyboard.press(key);
    await expect(stage).toBeFocused();
    expect(await ring(), key).toBe("none");
  }
  // Walking with the keyboard: Tab to the card and back to the canvas.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(stage).toBeFocused();
  await expect.poll(ring).toBe("2px -2px 0px");
  if (process.env.CANVAS_SHOTS)
    await page.screenshot({
      path: path.join(process.env.CANVAS_SHOTS, "stage-ring-keyboard.png"),
    });
  // Another press hides it again, and an arrow key brings it back.
  await page.waitForTimeout(500);
  await cards().first().click();
  await expect(stage).toBeFocused();
  expect(await ring()).toBe("none");
  await page.keyboard.press("ArrowRight");
  await expect.poll(ring).toBe("2px -2px 0px");
});

test("tip 1: the first card lands, the bubble is beside it, is read out, goes at the next key, and never comes again", async () => {
  await reset("auto-off");
  await freshCanvas("小提示一");
  await expect(tip()).toHaveCount(0);
  await page.getByRole("button", { name: "添加文字稿" }).click();
  await expect(cards()).toHaveCount(1);
  await expect(tip()).toBeVisible();
  const words = text("zh-CN", "canvas.tip.firstCard");
  await expect(tip()).toHaveText(words);
  // Read out: the bubble lives inside a polite status region.
  await expect(
    page.locator(
      '.canvas-tip-layer[role="status"][aria-live="polite"] .canvas-tip',
    ),
  ).toHaveCount(1);
  // Beside the card, not on top of it.
  const t = (await tip().boundingBox())!;
  const c = (await cards().first().boundingBox())!;
  const apart =
    t.x >= c.x + c.width - 1 ||
    t.x + t.width <= c.x + 1 ||
    t.y >= c.y + c.height - 1;
  expect(apart).toBe(true);
  expect((await onboarding()).pendingTips).toEqual(["box-select"]);
  // The next operation takes it away.
  await page.keyboard.press("a");
  await expect(tip()).toHaveCount(0);
  // Take the card away and add one again: the tip was used up.
  await page.keyboard.press("Escape");
  await page.locator(".canvas-stage").focus();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  await expect(cards()).toHaveCount(0);
  await page.getByRole("button", { name: "添加文字稿" }).click();
  await expect(cards()).toHaveCount(1);
  await expect(tip()).toHaveCount(0);
});

test("tip 1 comes for a card the customer adds, not for one that undo brings back", async () => {
  await reset("auto-off");
  const made = await go<Record<string, unknown> & { id: string }>(
    "CreateCanvas",
    "撤销不算",
  );
  await go("SaveCanvas", {
    ...made,
    cards: [
      {
        id: "s1",
        kind: "script",
        x: 0,
        y: 0,
        w: 380,
        h: 448,
        text: "海边的清晨。",
      },
    ],
    links: [],
  });
  await page.goto("http://wails.localhost/#/canvas");
  await expect(page.locator(".canvas-stage")).toHaveCount(0);
  await page.goto(`http://wails.localhost/#/canvas/${made.id}`);
  await expect(cards()).toHaveCount(1);
  // Delete the only card, then undo and redo: the card is not the customer's new one.
  await page.locator(".canvas-stage").focus();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  await expect(cards()).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(cards()).toHaveCount(1);
  await page.keyboard.press("Control+Shift+z");
  await expect(cards()).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(cards()).toHaveCount(1);
  await expect(tip()).toHaveCount(0);
  expect((await onboarding()).pendingTips).toContain("first-card");
  // A card the customer adds on an empty canvas is.
  await page.keyboard.press("Control+Shift+z");
  await expect(cards()).toHaveCount(0);
  await page.getByRole("button", { name: "添加文字稿" }).click();
  await expect(tip()).toBeVisible();
  expect((await onboarding()).pendingTips).not.toContain("first-card");
});

test("a bubble goes after 6 seconds without any operation", async () => {
  await reset("auto-off", ["box-select"]);
  await freshCanvas("六秒");
  await page.getByRole("button", { name: "添加文字稿" }).click();
  await expect(tip()).toBeVisible();
  await expect(tip()).toHaveCount(0, { timeout: 9000 });
});

test("tip 2: the first drag of the empty background with 3 or more cards", async () => {
  await reset("auto-off", ["first-card"]);
  await freshCanvas("小提示二");
  await addScripts(2);
  await dragBackground();
  await expect(tip()).toHaveCount(0);
  await addScripts(1);
  await expect(cards()).toHaveCount(3);
  await dragBackground();
  await expect(tip()).toBeVisible();
  await expect(tip()).toHaveText(text("zh-CN", "canvas.tip.boxSelect"));
  expect((await onboarding()).pendingTips).toEqual([]);
  // A press on the canvas is the next operation.
  const p = await emptyPoint();
  await page.mouse.click(p.x, p.y);
  await expect(tip()).toHaveCount(0);
  // Once only.
  await dragBackground();
  await expect(tip()).toHaveCount(0);
});

test("the tips stay away while the switch is off, and each comes once more after it is switched on", async () => {
  await reset("auto-off");
  await go("SetOnboardingEnabled", false);
  expect((await onboarding()).pendingTips).toEqual([]);
  await freshCanvas("开关关");
  await addScripts(3);
  await dragBackground();
  await expect(tip()).toHaveCount(0);
  // Switched on again: both are pending, and each shows.
  await go("SetOnboardingEnabled", true);
  expect((await onboarding()).pendingTips).toEqual([
    "first-card",
    "box-select",
  ]);
  await freshCanvas("开关开");
  // Switched on, the 新手指引 shows on the empty canvas and holds the tips back
  // until it is skipped.
  await page.locator('[data-tour="skip"]').click();
  await page.getByRole("button", { name: "添加文字稿" }).click();
  await expect(tip()).toHaveText(text("zh-CN", "canvas.tip.firstCard"));
  await page.keyboard.press("a");
  await expect(tip()).toHaveCount(0);
  await addScripts(2);
  await dragBackground();
  await expect(tip()).toHaveText(text("zh-CN", "canvas.tip.boxSelect"));
});

test("both tips read right in five languages and both appearances, and pass axe", async () => {
  for (const [i, lang] of langs.entries()) {
    await go("SetInterfaceLanguage", lang);
    await go("SetAppearance", i % 2 ? "light" : "dark");
    await page.goto("http://wails.localhost/#/canvas");
    await callsSettled(page);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await reset("auto-off");
    await freshCanvas(`语言${lang}`);
    await page
      .getByRole("button", { name: text(lang, "canvas.addScript") })
      .click();
    await expect(tip()).toHaveText(text(lang, "canvas.tip.firstCard"));
    // Scoped to the bubble and the ? group: the whole page has a known contrast
    // problem in the light delete button that is not part of this change.
    await page.waitForTimeout(400); // the bubble has finished fading in
    let results = await new AxeBuilder({ page })
      .include(".canvas-tip-layer")
      .include(".canvas-zoom")
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(results.violations).toEqual([]);
    await page.keyboard.press("a");
    await expect(tip()).toHaveCount(0);
    await page.keyboard.press("Escape");
    await addScripts(2, text(lang, "canvas.addScript"));
    await dragBackground();
    await expect(tip()).toHaveText(text(lang, "canvas.tip.boxSelect"));
    await page.waitForTimeout(400); // the bubble has finished fading in
    results = await new AxeBuilder({ page })
      .include(".canvas-tip-layer")
      .include(".canvas-zoom")
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "dark");
});
