// 使用偏好 (0.9.6): the settings page opens with one block holding the
// interface language, the appearance and the 新手指引 switch; the switch is
// saved by the Go core (first use counts, manual on / off) and survives a page
// reload; the quick language and appearance switches in the rail stay. All five
// languages and both appearances are checked for readable text and axe.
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
let browser: Browser, page: Page;

type Lang = "zh-CN" | "en" | "vi" | "ja" | "ko";
const settingsTable = JSON.parse(
  fs.readFileSync(
    path.resolve(import.meta.dirname, "../src/i18n/messages/settings.json"),
    "utf8",
  ),
) as Record<Lang, Record<string, string>>;
const langs: Lang[] = ["zh-CN", "en", "vi", "ja", "ko"];

type State = {
  mode: string;
  starts: number;
  show: boolean;
  pendingTips: string[];
};
async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
const state = () => go<State>("OnboardingState");
async function open() {
  await page.goto("http://wails.localhost/#/settings");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
}
const prefs = () => page.locator(".preferences-panel");
const onboardingSwitch = () =>
  prefs().getByRole("switch", { name: "新手指引" });

test.beforeAll(async () => {
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts().flatMap((c) => c.pages())[0];
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("ResetDesktopQA");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("SetAppearance", "dark");
});
test.afterAll(async () => {
  if (page) {
    await go("SetAppearance", "system");
    await go("SetInterfaceLanguage", "zh-CN");
    // The page keeps the language it was showing until it is loaded again: the
    // next spec file starts on this page and expects Chinese.
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
  }
  await browser?.close();
});

test("the settings page opens with 使用偏好: language, appearance, 新手指引", async () => {
  await open();
  const block = page.getByRole("region", { name: "使用偏好" });
  await expect(block).toBeVisible();
  // It is the first block on the page, with the three items in this order.
  const order = await page.evaluate(() => {
    const sections = [...document.querySelectorAll("section.panel")];
    const first = document.querySelector(".preferences-panel");
    const items = [
      ...document.querySelectorAll(".preferences-panel .prefs-item"),
    ].map((e) => e.className);
    return { firstIsPrefs: sections[0] === first, items };
  });
  expect(order.firstIsPrefs).toBe(true);
  expect(order.items.map((c) => c.split(" ").pop())).toEqual([
    "language-panel",
    "appearance-panel",
    "onboarding-panel",
    // The QA program is a developer build: it has the 开发者模式 switch too.
    "developer-panel",
  ]);
  expect(
    (await block.getByRole("heading", { level: 3 }).allTextContents()).map(
      (s) => s.trim(),
    ),
  ).toEqual(["界面语言", "外观", "新手指引", "开发者模式"]);
  await expect(
    block.getByRole("radiogroup", { name: "界面语言" }),
  ).toBeVisible();
  await expect(block.getByRole("radiogroup", { name: "外观" })).toBeVisible();
  // The quick switches in the left rail stay.
  await expect(page.locator(".rail-language")).toBeVisible();
  await expect(page.locator(".rail-mark")).toBeVisible();
  // A fresh data directory is first use, nothing counted: the switch reads on.
  expect(await state()).toMatchObject({
    mode: "first",
    starts: 0,
    show: true,
    pendingTips: ["first-card", "box-select"],
  });
  await expect(onboardingSwitch()).toBeChecked();
});

test("the switch is saved by the Go core and kept after a reload", async () => {
  await open();
  await onboardingSwitch().click();
  await expect(onboardingSwitch()).not.toBeChecked();
  expect(await state()).toMatchObject({
    mode: "off",
    show: false,
    pendingTips: [],
  });
  await open();
  await expect(onboardingSwitch()).not.toBeChecked();
  expect(await state()).toMatchObject({ mode: "off", show: false });

  // On again: manual on, and the tips that appeared come once more.
  await go("SetOnboardingQA", "off", 0, ["first-card", "box-select"]);
  await onboardingSwitch().click();
  await expect(onboardingSwitch()).toBeChecked();
  expect(await state()).toMatchObject({
    mode: "on",
    show: true,
    pendingTips: ["first-card", "box-select"],
  });
  await open();
  await expect(onboardingSwitch()).toBeChecked();
  expect(await state()).toMatchObject({ mode: "on", show: true });
});

test("QA can put the 新手指引 state in a known place", async () => {
  await go("SetOnboardingQA", "first", 2, ["box-select"]);
  expect(await state()).toMatchObject({
    mode: "first",
    starts: 2,
    show: true,
    pendingTips: ["first-card"],
  });
  // The third start turns it off by itself; the settings page follows.
  const after = await go<State>("RecordOnboardingStart");
  // Only the guide stops: the tip that has not appeared yet still comes.
  expect(after).toMatchObject({
    mode: "auto-off",
    show: false,
    pendingTips: ["first-card"],
  });
  await open();
  await expect(onboardingSwitch()).not.toBeChecked();
  // The switch also reads off after the manual off, which hides the tips too.
  await go("SetOnboardingQA", "off", 0, []);
  await open();
  await expect(onboardingSwitch()).not.toBeChecked();
  // Switched on from an automatic off: manual on, the tips are cleared.
  await go("SetOnboardingQA", "auto-off", 3, ["first-card"]);
  await open();
  await expect(onboardingSwitch()).not.toBeChecked();
  await onboardingSwitch().click();
  await expect(onboardingSwitch()).toBeChecked();
  expect(await state()).toMatchObject({
    mode: "on",
    show: true,
    pendingTips: ["first-card", "box-select"],
  });
  await go("SetOnboardingQA", "first", 0, []);
  await open();
  await expect(onboardingSwitch()).toBeChecked();
  await expect(go("SetOnboardingQA", "sometimes", 0, [])).rejects.toThrow();
  await expect(go("MarkOnboardingTip", "no-such-tip")).rejects.toThrow();
});

for (const mode of ["dark", "light"] as const) {
  test(`all five languages read well and pass the accessibility check in 明/暗: ${mode}`, async () => {
    await go("SetAppearance", mode);
    await go("SetOnboardingQA", "first", 0, []);
    for (const lang of langs) {
      await go("SetInterfaceLanguage", lang);
      await open();
      const tr = settingsTable[lang];
      const block = page.getByRole("region", {
        name: tr["settings.prefs.title"],
      });
      await expect(block).toBeVisible();
      await expect(
        block.getByRole("switch", { name: tr["settings.onboarding.label"] }),
      ).toBeChecked();
      await expect(
        block.getByText(tr["settings.onboarding.hint"]),
      ).toBeVisible();
      // The hint is the switch's description for screen readers.
      await expect(
        block.getByRole("switch", { name: tr["settings.onboarding.label"] }),
      ).toHaveAccessibleDescription(tr["settings.onboarding.hint"]);
      // Nothing is cut off sideways, also in the narrow window.
      await page.setViewportSize({ width: 800, height: 900 });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      const a11y = await new AxeBuilder({ page })
        .include(".preferences-panel")
        .analyze();
      expect(a11y.violations, `${lang} ${mode}`).toEqual([]);
      await page.setViewportSize({ width: 1414, height: 1000 });
    }
    await go("SetInterfaceLanguage", "zh-CN");
  });
}
