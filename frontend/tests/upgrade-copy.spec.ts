// 0.9.20 desktop QA: the first start of a newer program copies the database
// before it opens it. When the copy fails the program starts all the same and
// says so once, in the interface language, without an address, in 暗 and 明.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import path from "node:path";

test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const shots = process.env.CANVAS_SHOTS;
let browser: Browser, page: Page, before: string;

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
async function load() {
  await page.goto("http://wails.localhost/#/");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await page.locator(".rail-version").waitFor();
}

test.beforeAll(async () => {
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts().flatMap((c) => c.pages())[0];
  await page.waitForFunction(() => !!window.go?.main?.App);
  before = await go<string>("Appearance");
});
test.afterAll(async () => {
  if (page) {
    await go("ResetDesktopQA");
    await go("SetAppearance", before);
    await load();
  }
  await browser?.close();
});

const cases = [
  ["zh-CN", "dark", "升级前的数据备份没有做成", "创建备份"],
  ["zh-CN", "light", "升级前的数据备份没有做成", "创建备份"],
  ["en", "dark", "Your data was not copied before the update", "Create backup"],
  [
    "vi",
    "light",
    "Chưa sao lưu được dữ liệu trước khi nâng cấp",
    "Tạo bản sao lưu",
  ],
  [
    "ja",
    "dark",
    "更新前のデータをコピーできませんでした",
    "バックアップを作成",
  ],
  ["ko", "light", "업데이트 전 데이터를 복사하지 못했습니다", "백업 만들기"],
] as const;

for (const [lang, theme, title, button] of cases) {
  test(`a failed copy before the update is said once (${lang}, ${theme})`, async () => {
    await go("StartTestBlockedUpgradeCopy");
    await go("SetInterfaceLanguage", lang);
    await go("SetAppearance", theme);
    await load();

    const notice = page.locator(".ant-notification-notice");
    await expect(notice).toHaveCount(1);
    await expect(notice).toContainText(title);
    // The reason names the folder that could not be made, and the sentence the
    // button that makes a backup by hand.
    await expect(notice).toContainText("backups");
    await expect(notice).toContainText(button);
    await expect(notice).not.toContainText("http");

    // It stays until it is closed.
    await page.waitForTimeout(6000);
    await expect(notice).toBeVisible();
    if (shots)
      await page.screenshot({
        path: path.join(shots, `upgrade-copy-${lang}-${theme}.png`),
      });
    const found = await new AxeBuilder({ page })
      .include(".ant-notification")
      .setLegacyMode(true)
      .analyze();
    expect(found.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual(
      [],
    );

    await notice.locator(".ant-notification-notice-close").click();
    await expect(notice).toHaveCount(0);
    // Said once: a page loaded again says nothing.
    await load();
    await page.waitForTimeout(1500);
    await expect(notice).toHaveCount(0);
  });
}
