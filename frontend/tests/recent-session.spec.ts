// 最近生成 (0.9.10) on the professional mode: one block of this run, newest
// first, not grouped by submission; a summary and one download of the run's
// finished images; 20 images first and 显示更多 for 20 more; an empty state with a
// way to 全部记录. Five languages, light and dark, accessibility.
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
const docs = path.resolve(import.meta.dirname, "../../docs");
const png = fs
  .readFileSync(path.resolve(import.meta.dirname, "fixture.png"))
  .toString("base64");
const workbench = JSON.parse(
  fs.readFileSync(
    path.resolve(import.meta.dirname, "../src/i18n/messages/workbench.json"),
    "utf8",
  ),
) as Record<string, Record<string, string>>;
const han = /\p{Script=Han}/u;
// The text of a message in a language, with its placeholders filled in.
function say(lang: string, key: string, values: Record<string, number> = {}) {
  return workbench[lang][key].replace(/\{(\w+)\}/g, (_, k) =>
    String(values[k]),
  );
}

type Session = {
  items: { id: string; prompt: string; assetIDs: string[] }[];
  total: number;
  completed: number;
  active: number;
  imageCount: number;
  downloadable: number;
};
let browser: Browser, page: Page, server: http.Server, baseURL: string;
let connectionID = "";
async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
async function open(hash: string) {
  await page.goto("http://wails.localhost/#" + hash);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
}
const session = () => go<Session>("ListRecentSession", 0, 1);
async function generate(prompt: string, count: number) {
  await go("Submit", {
    requestID: crypto.randomUUID(),
    connectionID,
    model: "qa-image",
    prompts: [prompt],
    count,
    references: [],
    size: "1024x1024",
    quality: "high",
    projectID: "",
  });
}
// Waits until the run has this many images and none is under way.
async function finishedRun(total: number) {
  await expect
    .poll(
      async () => {
        const s = await session();
        return `${s.total}:${s.completed}:${s.active}`;
      },
      { timeout: 40000 },
    )
    .toBe(`${total}:${total}:0`);
}
async function noAccessibilityViolations(where: string) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(results.violations, where).toEqual([]);
}

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url?.endsWith("/models"))
        return res.end(JSON.stringify({ data: [{ id: "qa-image" }] }));
      res.end(JSON.stringify({ data: [{ b64_json: png }] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseURL = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts().flatMap((c) => c.pages())[0];
  await page.waitForFunction(() => !!window.go?.main?.App);
  // A new data directory: this run has no images yet.
  await go("ResetDesktopQA");
  await page.setViewportSize({ width: 1414, height: 1000 });
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
});
test.afterAll(async () => {
  if (page) {
    await page.setViewportSize({ width: 1414, height: 1000 }).catch(() => {});
    await go("ResetDesktopQA").catch(() => {});
    await page.goto("http://wails.localhost/#/").catch(() => {});
    await page.reload().catch(() => {});
  }
  await browser?.close();
  server?.closeAllConnections();
  await new Promise<void>((r) => server?.close(() => r()));
});

test("with nothing made this time it says so and points to 全部记录", async () => {
  await open("/pro");
  const panel = page.locator(".result-panel");
  await expect(panel.getByRole("heading", { name: "最近生成" })).toBeVisible();
  await expect(
    panel.getByText("本次打开软件后", { exact: true }),
  ).toBeVisible();
  await expect(panel.getByText("本次还没有生成图片")).toBeVisible();
  await expect(page.locator(".recent-session")).toHaveCount(0);
  const records = panel.getByRole("button", { name: "全部记录", exact: true });
  await expect(records).toHaveCount(1);
  await noAccessibilityViolations("empty state");
  await records.click();
  await expect(page).toHaveURL(/#\/tasks$/);
  await page.goBack();
});

test("two submissions share one block, newest first, with one download", async () => {
  const c = await go<{ id: string }>("SaveConnection", {
    name: "QA image service",
    baseURL,
    model: "qa-image",
    key: "qa-key-123",
  });
  connectionID = c.id;
  await generate("first submission", 2);
  await finishedRun(2);
  await generate("second submission", 1);
  await finishedRun(3);
  await open("/pro");
  const block = page.locator(".recent-session");
  await expect(block).toHaveCount(1);
  await expect(page.locator(".recent-batch")).toHaveCount(0);
  await expect(block.getByText("本次：已完成 3 / 3 · 3 张图片")).toBeVisible();
  const cards = block.locator(".result-item");
  await expect(cards).toHaveCount(3);
  await expect(cards.first().locator(".result-prompt")).toHaveText(
    "second submission",
  );
  await expect(cards.last().locator(".result-prompt")).toHaveText(
    "first submission",
  );
  // Each card says when it was made.
  await expect(cards.first()).toContainText(/qa-image · \S*\d/);
  await expect(block.getByRole("button", { name: "显示更多" })).toHaveCount(0);
  const download = block.getByRole("button", {
    name: "下载已完成图片（3 张）",
    exact: true,
  });
  await expect(download).toBeEnabled();
  const output = fs.mkdtempSync(
    path.resolve(import.meta.dirname, "../../.tools/qa-recent-"),
  );
  const zipPath = path.join(output, "run.zip");
  await page.evaluate((p) => {
    (window as any).originalExportPicker =
      window.go!.main!.App!.ChooseExportPath;
    (window as any).offeredNames = [];
    window.go!.main!.App!.ChooseExportPath = async (name: string) => {
      (window as any).offeredNames.push(name);
      return p;
    };
  }, zipPath);
  await download.click();
  // 套图 is a product image set; this ZIP is every finished image of the run.
  await expect(
    page.getByText("已保存图片 ZIP（3 张）", { exact: true }),
  ).toBeVisible();
  // The suggested name carries the time, so a second download the same day differs.
  expect(await page.evaluate(() => (window as any).offeredNames)).toEqual([
    expect.stringMatching(/^ImageWorkbench-\d{4}-\d{2}-\d{2}-\d{4}\.zip$/),
  ]);
  let entries = 0;
  const zip = fs.readFileSync(zipPath);
  for (let i = 0; i < zip.length - 4; i++)
    if (zip.readUInt32LE(i) === 0x02014b50) entries++;
  expect(entries).toBe(3);
  await page.evaluate(() => {
    window.go!.main!.App!.ChooseExportPath = (
      window as any
    ).originalExportPicker;
  });
});

test("more than 20 images: 20 first, 显示更多 adds 20, a new image stays in front", async () => {
  await generate("many images", 18);
  await finishedRun(21);
  await open("/pro");
  const block = page.locator(".recent-session");
  const cards = block.locator(".result-item");
  await expect(cards).toHaveCount(20);
  await expect(block.getByText("已显示 20 / 21")).toBeVisible();
  await expect(
    block.getByRole("button", { name: "下载已完成图片（21 张）", exact: true }),
  ).toBeVisible();
  await block.getByRole("button", { name: "显示更多", exact: true }).click();
  await expect(cards).toHaveCount(21);
  await expect(block.getByRole("button", { name: "显示更多" })).toHaveCount(0);
  // A new image comes in at the front; the list stays as long as it was opened.
  await generate("latest arrival", 1);
  await finishedRun(22);
  await expect(cards).toHaveCount(22);
  await expect(cards.first().locator(".result-prompt")).toHaveText(
    "latest arrival",
  );
  await expect(
    block.getByRole("button", { name: "下载已完成图片（22 张）", exact: true }),
  ).toBeVisible();
});

test("light and dark appearance: contrast and accessibility of the block", async () => {
  for (const mode of ["light", "dark"]) {
    await go("SetAppearance", mode);
    await open("/pro");
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.mode))
      .toBe(mode);
    await expect(page.locator(".recent-session .result-item")).toHaveCount(20);
    await expect(
      page
        .locator(".recent-session")
        .getByText("本次：已完成 22 / 22 · 22 张图片"),
    ).toBeVisible();
    await noAccessibilityViolations(mode);
    await page.screenshot({
      path: path.join(docs, `recent-session-${mode}.png`),
      fullPage: true,
    });
  }
  await go("SetAppearance", "light");
});

test("en, vi, ja and ko: the block is translated and fits a narrow window", async () => {
  for (const lang of ["en", "vi", "ja", "ko"]) {
    await go("SetInterfaceLanguage", lang);
    await page.setViewportSize({ width: 1414, height: 1000 });
    await open("/pro");
    const panel = page.locator(".result-panel");
    await expect(
      panel.getByText(say(lang, "workbench.recent.sub")),
    ).toBeVisible();
    await expect(
      panel.getByText(
        say(lang, "workbench.recent.summary", {
          done: 22,
          total: 22,
          images: 22,
        }),
      ),
    ).toBeVisible();
    await expect(
      panel.getByRole("button", {
        name: say(lang, "workbench.recent.download", { count: 22 }),
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      panel.getByText(
        say(lang, "workbench.recent.shown", { shown: 20, total: 22 }),
      ),
    ).toBeVisible();
    await expect(
      panel.getByRole("button", {
        name: say(lang, "workbench.recent.more"),
        exact: true,
      }),
    ).toBeVisible();
    if (lang !== "ja")
      expect(
        (await panel.innerText()).split("\n").filter((l) => han.test(l)),
        lang,
      ).toEqual([]);
    await noAccessibilityViolations(lang);
    await page.setViewportSize({ width: 800, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      `${lang} narrow`,
    ).toBe(true);
  }
  await go("SetInterfaceLanguage", "zh-CN");
});

// The page reads at most 500 images. At the cap 显示更多 is gone and the block
// points to 全部记录, in every language. The read is stubbed: 640 images in the run.
test("at the 500 cap 显示更多 is replaced by a pointer to 全部记录, in five languages", async () => {
  // Five languages, each pressing 显示更多 24 times up to 500 cards: it
  // runs close to the default 45 s alone and goes over it late in the full suite.
  test.setTimeout(150000);
  for (const lang of ["zh-CN", "en", "vi", "ja", "ko"]) {
    await go("SetInterfaceLanguage", lang);
    await page.setViewportSize({ width: 1414, height: 1000 });
    await open("/pro");
    const panel = page.locator(".result-panel");
    const more = panel.getByRole("button", {
      name: say(lang, "workbench.recent.more"),
      exact: true,
    });
    await expect(more).toBeVisible();
    await page.evaluate(() => {
      const app = window.go!.main!.App as Record<
        string,
        (...a: unknown[]) => Promise<unknown>
      >;
      const real = app.ListRecentSession;
      app.ListRecentSession = async (offset, limit) => {
        const r = (await real(0, 1)) as {
          items: { id: string }[];
          total: number;
        };
        const n = Math.min(Number(limit), 500);
        return {
          ...r,
          total: 640,
          items: Array.from({ length: n }, (_, i) => ({
            ...r.items[0],
            id: `stub-${i}`,
          })),
        };
      };
    });
    for (let shown = 20; shown < 500; shown += 20) await more.click();
    await expect(panel.locator(".result-item")).toHaveCount(500);
    await expect(more).toHaveCount(0);
    await expect(
      panel.getByText(
        say(lang, "workbench.recent.shown", { shown: 500, total: 640 }),
      ),
    ).toBeVisible();
    await expect(
      panel.getByText(say(lang, "workbench.recent.cap", { max: 500 })),
    ).toBeVisible();
    // Two buttons lead to 全部记录: the heading's and the one beside the note.
    await expect(
      panel.getByRole("button", {
        name: say(lang, "workbench.allRecords"),
        exact: true,
      }),
    ).toHaveCount(2);
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await page.setViewportSize({ width: 1414, height: 1000 });
  await open("/pro");
});
