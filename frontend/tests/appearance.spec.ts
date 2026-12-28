// 明 / 暗 (0.8.3): the mark in the top-left corner switches between light and
// dark, the choice is saved by the backend, the settings page can go back to
// following Windows, and the mark stays reachable with the rail collapsed.
// 0.9.22: the mark is a sun in 明 and a moon in 暗, and one turns into the
// other; the frames of that movement are written to .scratch for a person to
// look at (not committed).
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
test.describe.configure({ mode: "serial" });

const root = path.resolve(import.meta.dirname, "../..");
// The main checkout's .scratch, also when the spec runs from a worktree.
const frames = path.join(
  root.split(/[\\/]\.claude[\\/]worktrees[\\/]/)[0],
  ".scratch",
  "release-0.9.22",
  "theme-frames",
);
const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
let browser: Browser, page: Page, before: string;

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
const mode = () => page.evaluate(() => document.documentElement.dataset.mode);
const wall = () =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);
// The backend's reading of the Windows app mode, as the page uses it.
const windowsMode = () => go<string>("SystemAppearance");
// The mark's rays that have a length on screen, and its disc.
const rays = () =>
  page.evaluate(
    () =>
      [...document.querySelectorAll<SVGLineElement>(".rail-mark-ray")].filter(
        (l) =>
          getComputedStyle(l).visibility !== "hidden" && l.getTotalLength() > 0,
      ).length,
  );
const disc = () => page.locator(".rail-mark circle").getAttribute("r");
// Saves a mode and starts the page in it (no movement on the way).
async function startIn(value: "light" | "dark") {
  await go("SetAppearance", value);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect.poll(mode).toBe(value);
}

test.beforeAll(async () => {
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts().flatMap((c) => c.pages())[0];
  await page.waitForFunction(() => !!window.go?.main?.App);
  before = await go<string>("Appearance");
  await go("SetAppearance", "system");
  await page.goto("http://wails.localhost/#/settings");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
});
test.afterAll(async () => {
  if (page) {
    await go("SetAppearance", before);
    await page.reload();
  }
  await browser?.close();
});

test("following Windows, the mark switches 明 / 暗 and the choice is saved", async () => {
  const system = await windowsMode();
  const other = system === "dark" ? "light" : "dark";
  await expect.poll(mode).toBe(system);
  const panel = page.locator(".appearance-panel");
  await expect(panel.getByRole("radio", { name: "跟随系统" })).toBeChecked();

  const mark = page.locator(".rail-mark");
  await expect(mark).toHaveAccessibleName(
    other === "light" ? "切换到明" : "切换到暗",
  );
  await mark.hover();
  await expect(page.getByRole("tooltip")).toContainText("当前跟随系统");
  await mark.click();
  await expect.poll(mode).toBe(other);
  await expect
    .poll(wall)
    .toBe(other === "light" ? "rgb(242, 237, 227)" : "rgb(22, 19, 15)");
  expect(await go<string>("Appearance")).toBe(other);
  await expect(
    panel.getByRole("radio", { name: other === "light" ? "明" : "暗" }),
  ).toBeChecked();
  await expect(mark).toHaveAccessibleName(
    other === "light" ? "切换到暗" : "切换到明",
  );
  await page.mouse.move(600, 400);
  await page.waitForTimeout(800);
  await page.screenshot({
    path: path.join(root, "docs", `appearance-${other}.png`),
  });

  // The choice survives a reload; the settings page goes back to Windows.
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect.poll(mode).toBe(other);
  await page
    .locator(".appearance-panel")
    .getByText("跟随系统", { exact: true })
    .click();
  await expect.poll(mode).toBe(system);
  expect(await go<string>("Appearance")).toBe("system");
});

test("both modes keep the light page readable and the mark works collapsed", async () => {
  await go("SetAppearance", "light");
  await page.goto("http://wails.localhost/#/");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect.poll(mode).toBe("light");
  await page.waitForTimeout(600);
  await page.screenshot({
    path: path.join(root, "docs", "appearance-home-light.png"),
  });

  const collapse = page.locator(".rail-toggle");
  await collapse.click();
  const mark = page.locator(".rail-mark");
  await expect(mark).toBeVisible();
  await mark.click();
  await expect.poll(mode).toBe("dark");
  await page.locator(".rail-toggle").click();
  await expect(page.locator(".rail-wordmark")).toBeVisible();
});

test("a sun with eight rays in 明, a moon with none in 暗, and a movement between them", async () => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await startIn("dark");
  expect(await rays()).toBe(0);
  expect(await disc()).toBe("12.5");

  for (const [to, count, radius] of [
    ["light", 8, "6.5"],
    ["dark", 0, "12.5"],
  ] as const) {
    // Every frame of the next 900 ms, started before the click.
    const seen = page.evaluate(
      () =>
        new Promise<number[]>((done) => {
          const counts: number[] = [];
          const start = performance.now();
          const look = () => {
            counts.push(
              document.querySelectorAll('.rail-mark-ray[visibility="visible"]')
                .length,
            );
            if (performance.now() - start < 900) requestAnimationFrame(look);
            else done(counts);
          };
          look();
        }),
    );
    await page.locator(".rail-mark").click();
    // Leaving the button must not cut the movement short.
    await page.mouse.move(600, 400);
    // The colours change under .theme-switching, which switches CSS movement
    // off: the mark is drawn through it, frame by frame.
    expect((await seen).some((n) => n > 0 && n < 8)).toBe(true);
    await expect.poll(mode).toBe(to);
    await expect.poll(rays).toBe(count);
    await expect.poll(disc).toBe(radius);
  }
});

test("with reduced motion the mark is at its end state on the next frame", async () => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  try {
    await startIn("dark");
    const atNextFrame = page.evaluate(
      () =>
        new Promise<{ rays: number; disc: string | null }>((done) => {
          new MutationObserver((_, observer) => {
            observer.disconnect();
            requestAnimationFrame(() =>
              done({
                rays: document.querySelectorAll(
                  '.rail-mark-ray[visibility="visible"]',
                ).length,
                disc: document
                  .querySelector(".rail-mark circle")!
                  .getAttribute("r"),
              }),
            );
          }).observe(document.documentElement, {
            attributeFilter: ["data-mode"],
          });
        }),
    );
    await page.locator(".rail-mark").click();
    expect(await atNextFrame).toEqual({ rays: 8, disc: "6.5" });
  } finally {
    await page.mouse.move(600, 400);
    await page.emulateMedia({ reducedMotion: null });
  }
});

test("the frames of the movement, both ways, in both themes' colours", async () => {
  fs.mkdirSync(frames, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const freeze = (from: string, to: string, progress: number) =>
    page.evaluate(
      ([from, to, progress]) =>
        (
          window as unknown as {
            __themeMarkQA: {
              freeze(from: unknown, to: unknown, progress: unknown): void;
            };
          }
        ).__themeMarkQA.freeze(from, to, progress),
      [from, to, progress] as const,
    );
  try {
    for (const theme of ["dark", "light"] as const) {
      await startIn(theme);
      await page.mouse.move(600, 400);
      await page.waitForFunction(() => "__themeMarkQA" in window);
      const size = await page.evaluate(() => ({
        width: innerWidth,
        height: innerHeight,
      }));
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        ...size,
        deviceScaleFactor: 4,
        mobile: false,
      });
      await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBe(4);
      const box = (await page.locator(".rail-mark").boundingBox())!;
      for (const to of ["light", "dark"] as const) {
        const from = to === "light" ? "dark" : "light";
        for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
          await freeze(from, to, progress);
          if (progress === 0.5) {
            expect(await rays()).toBeGreaterThan(0);
            expect(await rays()).toBeLessThan(8);
          }
          // Captured on the session that set the scale: page.screenshot does
          // not know of it and would write the button at 40 px.
          const { data } = await cdp.send("Page.captureScreenshot", {
            format: "png",
            clip: { ...box, scale: 1 },
          });
          const png = Buffer.from(data, "base64");
          fs.writeFileSync(
            path.join(
              frames,
              `to-${to}-${String(progress * 100).padStart(3, "0")}-${theme}-theme.png`,
            ),
            png,
          );
          // 40 px of button at four device pixels each.
          expect(png.readUInt32BE(16)).toBe(160);
        }
      }
      // Released, the mark is the one of the real mode again.
      await page.evaluate(() =>
        (
          window as unknown as { __themeMarkQA: { release(): void } }
        ).__themeMarkQA.release(),
      );
      expect(await rays()).toBe(theme === "light" ? 8 : 0);
      await cdp.send("Emulation.clearDeviceMetricsOverride");
    }
  } finally {
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    await cdp.detach();
  }
});
