// 明 / 暗 (0.8.3): the mark in the top-left corner switches between light and
// dark, the choice is saved by the backend, the settings page can go back to
// following Windows, and the mark stays reachable with the rail collapsed.
// 0.9.22: the mark is a sun in 明 and a moon in 暗, and one turns into the
// other; the frames of that movement are written out for a person to look at.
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
// Where a frame of the movement goes: the folder IW_THEME_FRAMES names, else
// this run's test-results (which git ignores).
const frameFile = (name: string) =>
  process.env.IW_THEME_FRAMES
    ? path.join(process.env.IW_THEME_FRAMES, name)
    : test.info().outputPath(name);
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

test("a second click in mid-movement turns the mark back from where it is", async () => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.mouse.move(600, 400);
  await startIn("dark");
  // All in the page, so that the second click lands in mid-movement: it is made
  // when the first few rays are out. `from` is the mark as it was when the mode
  // went back to 暗, `after` every frame from then on.
  type Sample = { disc: number; rays: number[] };
  const { from, after } = await page.evaluate(
    () =>
      new Promise<{ from: Sample; after: Sample[] }>((done, fail) => {
        const mark = document.querySelector<HTMLButtonElement>(".rail-mark")!;
        const sample = (): Sample => ({
          disc: Number(mark.querySelector("circle")!.getAttribute("r")),
          rays: [...mark.querySelectorAll("line")].map((l) =>
            l.getAttribute("visibility") === "visible" ? l.getTotalLength() : 0,
          ),
        });
        const after: Sample[] = [];
        let from: Sample | undefined;
        let clickedBack = false;
        // Told of the new mode before the mark has drawn anything for it.
        const observer = new MutationObserver(() => {
          if (clickedBack && document.documentElement.dataset.mode === "dark")
            from ??= sample();
        });
        observer.observe(document.documentElement, {
          attributeFilter: ["data-mode"],
        });
        const start = performance.now();
        const look = () => {
          const now = sample();
          const out = now.rays.filter((n) => n > 0).length;
          if (from) after.push(now);
          else if (!clickedBack && out >= 1 && out <= 4) {
            clickedBack = true;
            mark.click();
          }
          if (performance.now() - start < 1600)
            return void requestAnimationFrame(look);
          observer.disconnect();
          if (from) done({ from, after });
          else fail(new Error("the mark did not switch back"));
        };
        mark.click();
        look();
      }),
  );
  expect(from.rays.filter((n) => n > 0).length).toBeLessThan(8);
  // It goes on from there: the first ray, which draws back last, and the disc
  // are still where they were.
  expect(after[0].rays[0]).toBeCloseTo(from.rays[0], 2);
  expect(after[0].disc).toBeCloseTo(from.disc, 2);
  // And it goes one way: no ray grows again and the disc does not shrink.
  [from, ...after].reduce((last, next) => {
    expect(next.disc).toBeGreaterThanOrEqual(last.disc - 0.01);
    next.rays.forEach((n, k) =>
      expect(n).toBeLessThanOrEqual(last.rays[k] + 0.01),
    );
    return next;
  });
  expect(after.at(-1)).toEqual({ disc: 12.5, rays: Array(8).fill(0) });
  expect(await mode()).toBe("dark");
});

test("under the pointer in 明 the rays turn and draw in, and come back", async () => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.mouse.move(600, 400);
  await startIn("light");
  const first = page.locator(".rail-mark-ray").first();
  const end = async () => [
    Number(await first.getAttribute("x2")),
    Number(await first.getAttribute("y2")),
  ];
  // Straight up at rest.
  expect(await end()).toEqual([14, 1.5]);
  await page.locator(".rail-mark").hover();
  // A fifth shorter and 22.5 degrees anticlockwise.
  await expect.poll(end).toEqual([9.465, 3.052]);
  await page.mouse.move(600, 400);
  await expect.poll(end).toEqual([14, 1.5]);
});

test("the glyph gives under the press, also while the colours are changing", async () => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.mouse.move(600, 400);
  await startIn("light");
  // The glyph's scale in every frame until it reaches `end`.
  const scalesUntil = (end: number) =>
    page.evaluate(
      (end) =>
        new Promise<number[]>((done) => {
          const svg = document.querySelector(".rail-mark svg")!;
          const seen: number[] = [];
          const start = performance.now();
          const look = () => {
            const scale = getComputedStyle(svg).scale;
            seen.push(scale === "none" ? 1 : parseFloat(scale));
            if (seen.at(-1) !== end && performance.now() - start < 2000)
              requestAnimationFrame(look);
            else done(seen);
          };
          look();
        }),
      end,
    );
  const between = (scales: number[]) => scales.some((s) => s > 0.94 && s < 1);
  // The release is what switches the mode, and .theme-switching, which is on
  // then (and for a second press soon after), leaves only colours moving.
  await page.evaluate(() =>
    document.documentElement.classList.add("theme-switching"),
  );
  try {
    await page.locator(".rail-mark").hover();
    const pressed = scalesUntil(0.94);
    await page.mouse.down();
    const down = await pressed;
    expect(down.at(-1)).toBe(0.94);
    expect(between(down)).toBe(true);
    // Let go away from the button, so that nothing is switched.
    const released = scalesUntil(1);
    await page.mouse.move(600, 400);
    await page.mouse.up();
    const up = await released;
    expect(up.at(-1)).toBe(1);
    expect(between(up)).toBe(true);
    expect(await mode()).toBe("light");
  } finally {
    await page.evaluate(() =>
      document.documentElement.classList.remove("theme-switching"),
    );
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
          const file = frameFile(
            `to-${to}-${String(progress * 100).padStart(3, "0")}-${theme}-theme.png`,
          );
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, png);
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
