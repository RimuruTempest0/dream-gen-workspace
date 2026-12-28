// 画布 (0.9.19): the list and the way into and out of the editor. What moves and
// when: the editor's frame while a canvas is read, the list shown once and at
// the canvas just left, the name window, a deleted tile, banners over the
// stage, the save status, a held way out, and the rail beside the editor. Set
// CANVAS_SHOTS to a folder to also keep screenshots there.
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
import { addPicture } from "./picture-menu";
import { callsSettled, motionSettled } from "./settle";
test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const shots = process.env.CANVAS_SHOTS;
let browser: Browser, page: Page;
let assetID = "";
let first = "";

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
async function shot(name: string) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, `flow-${name}.png`) });
}

type App = Record<string, (...a: unknown[]) => Promise<unknown>>;
/** A method of the program answers this much later (0: as it really does). */
async function slow(method: string, ms: number, fail = "") {
  await page.evaluate(
    ({ method, ms, fail }) => {
      const app = window.go!.main!.App as unknown as App;
      const w = window as unknown as { __real?: App; __refused?: number };
      w.__real ??= {};
      w.__real[method] ??= app[method];
      const real = w.__real[method];
      app[method] =
        ms || fail
          ? async (...a: unknown[]) => {
              await new Promise((r) => setTimeout(r, ms));
              if (fail) {
                w.__refused = (w.__refused ?? 0) + 1;
                throw new Error(fail);
              }
              return real(...a);
            }
          : real;
    },
    { method, ms, fail },
  );
}
/** Collects what `read` returns after every change of the page, without repeats. */
async function record(read: string) {
  await page.evaluate((read) => {
    const w = window as unknown as {
      __seen: { at: number; value: string }[];
      __watch?: MutationObserver;
    };
    const value = new Function(`return (${read})`) as () => string;
    w.__watch?.disconnect();
    w.__seen = [];
    const look = () => {
      const now = value();
      if (w.__seen[w.__seen.length - 1]?.value !== now)
        w.__seen.push({ at: performance.now(), value: now });
    };
    w.__watch = new MutationObserver(look);
    w.__watch.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    look();
  }, read);
}
const recorded = () =>
  page.evaluate(
    () =>
      (window as unknown as { __seen: { at: number; value: string }[] }).__seen,
  );

const stage = () => page.locator(".canvas-stage");
const status = () => page.locator(".canvas-status");
const said = () => page.locator(".canvas-status-text");
const saved = () =>
  expect(status()).toHaveAttribute("data-save-state", "saved", {
    timeout: 8000,
  });
const tileOf = (name: string) =>
  page.locator(".canvas-tile-link", { hasText: name });
const back = () => page.getByRole("button", { name: "返回画布列表" });
async function list() {
  await page.goto("http://wails.localhost/#/canvas");
  await callsSettled(page);
}
async function open(id = first) {
  await page.goto(`http://wails.localhost/#/canvas/${id}`);
  await expect(stage()).toBeVisible();
  await saved();
}
async function reload() {
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
}
/** A change to save that moves nothing the next step looks for. */
async function pan() {
  const box = (await stage().boundingBox())!;
  await page.mouse.move(box.x + box.width - 60, box.y + 160);
  await page.mouse.wheel(0, 40);
}
/** A change of the canvas itself: its first card, dragged a step and back. */
let step = 30;
async function moveCard() {
  const b = (await page.locator("[data-card]").first().boundingBox())!;
  const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + step, at.y, { steps: 4 });
  await page.mouse.up();
  step = -step;
}
const view = () =>
  page.locator(".canvas-layer").evaluate((el) => {
    const m = new DOMMatrix(getComputedStyle(el).transform);
    return { x: m.e, y: m.f, k: m.a };
  });
async function withCards(name: string, count = 1) {
  const made = await go<{ id: string }>("CreateCanvas", name);
  const doc = await go<Record<string, unknown>>("GetCanvas", made.id);
  await go("SaveCanvas", {
    ...doc,
    cards: Array.from({ length: count }, (_, i) => ({
      id: `${made.id.slice(0, 8)}-${i}`,
      kind: "image",
      x: i * 240,
      y: 0,
      w: 200,
      h: 150,
      assetID,
    })),
  });
  return made.id;
}

test.beforeAll(async () => {
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts().flatMap((c) => c.pages())[0];
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("ResetDesktopQA");
  await reload();
  await go("SetAppearance", "dark");
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetOnboardingQA", "auto-off", 0, ["first-card", "box-select"]);
  await reload();
  // A picture drawn in the page, saved as a work: nothing is called or billed.
  assetID = await page.evaluate(async () => {
    const c = new OffscreenCanvas(800, 600);
    const g = c.getContext("2d")!;
    const gr = g.createLinearGradient(0, 0, 800, 600);
    gr.addColorStop(0, "hsl(30 55% 55%)");
    gr.addColorStop(1, "hsl(200 60% 28%)");
    g.fillStyle = gr;
    g.fillRect(0, 0, 800, 600);
    const blob = await c.convertToBlob({ type: "image/png" });
    const b64: string = await new Promise((r) => {
      const fr = new FileReader();
      fr.onload = () => r(String(fr.result).split(",")[1]);
      fr.readAsDataURL(blob);
    });
    const asset = await window.go!.main!.App!.ImportImage("flow.png", b64);
    return (asset as { id: string }).id;
  });
  first = await withCards("春季上新", 2);
});
test.afterAll(async () => {
  await page.emulateMedia({ reducedMotion: null }).catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await browser?.close();
});

test("the editor's header is there at once while a canvas is read, the spinner only when that lasts", async () => {
  await list();
  await reload();
  await expect(tileOf("春季上新")).toBeVisible();
  await slow("GetCanvas", 900);
  await record(`[
    document.querySelector(".canvas-editor.is-loading .canvas-title")?.textContent ?? "",
    document.querySelector(".canvas-state .ant-spin-spinning") ? "spinning" : "",
    document.querySelector(".canvas-stage") ? "stage" : "",
  ].join("|")`);
  await tileOf("春季上新").click();
  await expect(page.locator(".canvas-state")).toContainText("正在读取本地数据");
  await expect(back()).toBeVisible();
  await shot("loading");
  await expect(stage()).toBeVisible();
  const seen = await recorded();
  const framed = seen.find((s) => s.value === "春季上新||")!;
  const spinning = seen.find((s) => s.value === "春季上新|spinning|")!;
  expect(framed).toBeTruthy();
  expect(spinning.at - framed.at).toBeGreaterThanOrEqual(150);
  expect(
    await page
      .locator(".canvas-work")
      .evaluate((el) => getComputedStyle(el).animationName),
  ).toBe("fade-in");
  await slow("GetCanvas", 0);
});

test("a canvas that cannot be opened says so under the same header", async () => {
  await page.goto("http://wails.localhost/#/canvas/" + "0".repeat(32));
  await expect(page.getByText("打不开这块画布")).toBeVisible();
  await expect(page.locator(".canvas-bar")).toBeVisible();
  await page.locator(".canvas-bar button").click();
  await expect(tileOf("春季上新")).toBeVisible();
});

test("coming back, the list shows once, in its final order, at the canvas just left", async () => {
  // Enough canvases that the one left is below the first screen.
  for (let i = 1; i <= 14; i++) await go("CreateCanvas", `画布 ${i}`);
  await list();
  await reload();
  const oldest = tileOf("春季上新");
  await oldest.scrollIntoViewIfNeeded();
  await oldest.click();
  await expect(stage()).toBeVisible();
  // A change that moves it to the top of the list.
  const card = page.locator("[data-card]").first();
  const b = (await card.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + 60, b.y + b.height / 2 + 40, {
    steps: 4,
  });
  await page.mouse.up();
  await saved();
  await slow("ListCanvases", 100);
  // What can be seen of the list, each time the page changes.
  await record(`(() => {
    const grid = document.querySelector(".canvas-grid");
    if (!grid || getComputedStyle(grid).visibility !== "visible") return "";
    return [...grid.querySelectorAll(".canvas-tile-name")].slice(0, 3).map((e) => e.textContent).join(",");
  })()`);
  await back().click();
  await expect(oldest).toBeFocused();
  await expect(oldest).toBeInViewport();
  const orders = (await recorded()).map((s) => s.value).filter(Boolean);
  expect(orders).toEqual(["春季上新,画布 14,画布 13"]);
  // Left with the mouse: no ring, and the tile's buttons stay away.
  await page.mouse.move(5, 500);
  await expect(oldest.locator("xpath=..").locator("> div")).toHaveCSS(
    "opacity",
    "0",
  );
  // Left with the keyboard: the ring and the buttons come with the focus.
  await page.keyboard.press("Enter");
  await expect(stage()).toBeVisible();
  await back().focus();
  await page.keyboard.press("Enter");
  await expect(oldest).toBeFocused();
  await expect(oldest).toHaveCSS("outline-style", "solid");
  await expect(oldest.locator("xpath=..").locator("> div")).toHaveCSS(
    "opacity",
    "1",
  );
  await motionSettled(page);
  await shot("list-returned-keyboard");
  await slow("ListCanvases", 0);
});

test("a list read that does not come shows the list as it was known", async () => {
  await tileOf("春季上新").click();
  await expect(stage()).toBeVisible();
  await slow("ListCanvases", 3000);
  await back().click();
  await expect(tileOf("春季上新")).toBeVisible({ timeout: 1500 });
  await slow("ListCanvases", 0);
  await callsSettled(page);
});

test("a long stay in a canvas does not make the list start from nothing", async () => {
  await list();
  await expect(tileOf("春季上新")).toBeVisible();
  // What nobody observes is dropped from the query cache after five minutes;
  // here those minutes pass at once.
  await page.evaluate(() => {
    const w = window as unknown as {
      __timeout: typeof window.setTimeout;
      __passed: number;
    };
    const real = window.setTimeout.bind(window);
    w.__timeout = real;
    w.__passed = 0;
    window.setTimeout = ((fn: TimerHandler, ms?: number, ...a: unknown[]) => {
      if (ms !== 5 * 60 * 1000) return real(fn, ms, ...a);
      w.__passed++;
      return real(fn, 0, ...a);
    }) as typeof window.setTimeout;
  });
  await tileOf("春季上新").click();
  await expect(stage()).toBeVisible();
  await saved();
  await callsSettled(page);
  await record(`document.querySelector(".state-panel") ? "spinner" : ""`);
  await back().click();
  await expect(tileOf("春季上新")).toBeFocused();
  const passed = await page.evaluate(() => {
    const w = window as unknown as {
      __timeout: typeof window.setTimeout;
      __passed: number;
    };
    window.setTimeout = w.__timeout;
    return w.__passed;
  });
  // (The stand-in was in the way of the cache: the editor's own reads went.)
  expect(passed).toBeGreaterThan(0);
  expect((await recorded()).map((s) => s.value)).not.toContain("spinner");
});

test("a tile answers the pointer and the press, and does not zoom with reduced motion", async () => {
  await list();
  await page.evaluate(() => window.scrollTo(0, 0));
  const tile = tileOf("春季上新");
  const edge = () =>
    tile.locator(".canvas-cover").evaluate((el) => {
      const after = getComputedStyle(el, "::after");
      const img = el.querySelector("img");
      return {
        width: after.borderTopWidth,
        color: after.borderTopColor,
        zoom: img ? getComputedStyle(img).transform : "",
      };
    });
  await page.mouse.move(5, 500);
  await motionSettled(page);
  const rest = await edge();
  expect(rest.width).toBe("1px");
  await tile.locator("img").hover();
  await motionSettled(page);
  const hover = await edge();
  expect(hover.color).not.toBe(rest.color);
  expect(hover.zoom).not.toBe("none");
  await shot("tile-hover");
  await page.mouse.down();
  await motionSettled(page);
  expect((await edge()).width).toBe("2px");
  await shot("tile-press");
  // Let go elsewhere: the press is not a click.
  await page.mouse.move(5, 500);
  await page.mouse.up();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await tile.locator("img").hover();
  expect((await edge()).zoom).toBe("none");
  await page.emulateMedia({ reducedMotion: null });
});

test("the name window closes at once, the page changes with it, and its words stay while it closes", async () => {
  await list();
  await page.getByRole("button", { name: "重命名 春季上新" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("重命名画布");
  await record(`document.querySelector(".ant-modal-title")?.textContent ?? ""`);
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(dialog).toBeHidden();
  expect((await recorded()).map((s) => s.value)).not.toContain("新建画布");
  // The reads that follow an action are slow: the window does not wait for them.
  await page.getByRole("button", { name: "新建画布" }).first().click();
  await dialog.getByLabel("画布名称").fill("很快打开");
  await slow("ListCanvases", 2500);
  const from = Date.now();
  await dialog.getByRole("button", { name: "创建" }).click();
  await expect(stage()).toBeVisible();
  expect(Date.now() - from).toBeLessThan(2000);
  await expect(
    page.getByRole("heading", { name: "很快打开", level: 1 }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await slow("ListCanvases", 0);
  await callsSettled(page);
});

test("a deleted canvas fades out once the question has closed", async () => {
  await list();
  await expect(tileOf("很快打开")).toBeVisible();
  const count = await page.locator(".canvas-tile").count();
  await record(`[
    document.querySelector(".canvas-tile.is-leaving .canvas-tile-name")?.textContent ?? "",
    document.querySelectorAll(".canvas-tile").length,
  ].join("|")`);
  await page.getByRole("button", { name: "删除 画布 1", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "删除画布" })
    .click();
  await expect(page.locator(".canvas-tile")).toHaveCount(count - 1);
  // It kept its place (the count did not change) until it had faded.
  expect((await recorded()).map((s) => s.value)).toEqual([
    `|${count}`,
    `画布 1|${count}`,
    `|${count - 1}`,
  ]);
});

test("what went wrong lies over the stage and moves nothing", async () => {
  await open();
  const before = (await stage().boundingBox())!;
  await slow("SaveCanvas", 0, "磁盘已满，写不进去");
  await pan();
  const banner = page.locator(".canvas-banner");
  await expect(banner).toBeVisible({ timeout: 8000 });
  await motionSettled(page);
  expect(await stage().boundingBox()).toEqual(before);
  const box = (await banner.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(before.x);
  expect(box.y).toBeGreaterThanOrEqual(before.y);
  // The pointer goes through it to the canvas.
  expect(
    await page.evaluate(
      ({ x, y }) => !!document.elementFromPoint(x, y)?.closest(".canvas-stage"),
      { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    ),
  ).toBe(true);
  for (const mode of ["light", "dark"] as const) {
    await go("SetAppearance", mode);
    await reload();
    await expect(stage()).toBeVisible();
    // (The reload dropped the stand-in.)
    await slow("SaveCanvas", 0, "磁盘已满，写不进去");
    await pan();
    await expect(banner).toBeVisible({ timeout: 8000 });
    await motionSettled(page);
    const found = await new AxeBuilder({ page })
      .include(".canvas-banners")
      .include(".canvas-bar")
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(found.violations).toEqual([]);
    await shot(`banner-${mode}`);
  }
  // The smallest window, with the assistant's panel over the stage: the banner
  // covers none of what stays on the stage, and none of it is under the panel.
  const screen = await browser.contexts()[0].newCDPSession(page);
  try {
    await screen.send("Emulation.setDeviceMetricsOverride", {
      width: 800,
      height: 600,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await page.locator("[data-assist-toggle]").click();
    await expect(page.locator(".assist-panel")).toBeVisible();
    await motionSettled(page);
    const at = async (selector: string) =>
      (await page.locator(selector).boundingBox())!;
    const b = await at(".canvas-banner");
    for (const other of [
      ".canvas-zoom",
      ".canvas-minimap",
      ".canvas-toolbar",
      ".assist-panel",
    ]) {
      if (!(await page.locator(other).count())) continue;
      const o = await at(other);
      const apart =
        b.x + b.width <= o.x ||
        o.x + o.width <= b.x ||
        b.y + b.height <= o.y ||
        o.y + o.height <= b.y;
      expect(apart, other).toBe(true);
    }
    await shot("banner-800-panel");
    // A composer is out: it stands where the banner did, which goes to the top.
    await addPicture(page, "图片生成");
    const composer = page.locator(".canvas-composer");
    // (The view glides to the new card first; the composer waits for it.)
    await expect(composer).toHaveCSS("opacity", "1");
    await page.mouse.move(2, 2);
    await motionSettled(page);
    const up = await at(".canvas-banner");
    for (const other of [
      ".canvas-composer",
      ".canvas-zoom",
      ".canvas-minimap",
      ".canvas-toolbar",
      ".assist-panel",
    ]) {
      if (!(await page.locator(other).isVisible())) continue;
      const o = await at(other);
      const apart =
        up.x + up.width <= o.x ||
        o.x + o.width <= up.x ||
        up.y + up.height <= o.y ||
        o.y + o.height <= up.y;
      expect(apart, other).toBe(true);
    }
    // The map has stepped aside for the reason.
    await expect(page.locator(".canvas-minimap")).toBeHidden();
    await shot("banner-800-composer");
    await page.locator("[data-assist-toggle]").click();
    await expect(page.locator(".assist-panel")).toHaveCount(0);
  } finally {
    await screen.send("Emulation.clearDeviceMetricsOverride");
    await screen.detach();
  }
  await slow("SaveCanvas", 0);
  await status().getByRole("button", { name: "立即重试" }).click();
  await saved();
  await expect(banner).toHaveCount(0);
});

test("at 800 wide the reason takes the end of the stage the composer leaves free, and holds under a press", async () => {
  // Two generation cards side by side, small enough to be pressed at 800.
  const id = (await go<{ id: string }>("CreateCanvas", "窄窗口")).id;
  await go("SaveCanvas", {
    ...(await go<Record<string, unknown>>("GetCanvas", id)),
    viewport: { x: 10, y: 150, k: 0.34 },
    cards: ["a", "b"].map((name, i) => ({
      id: `${name}-${id.slice(0, 8)}`,
      kind: "imagegen",
      x: i * 360,
      y: 0,
      w: 320,
      h: 300,
      prompt: "海边的清晨",
    })),
  });
  const screen = await browser.contexts()[0].newCDPSession(page);
  try {
    await screen.send("Emulation.setDeviceMetricsOverride", {
      width: 800,
      height: 600,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await open(id);
    await page.locator("[data-assist-toggle]").click();
    await expect(page.locator(".assist-panel")).toBeVisible();
    await motionSettled(page);
    await slow("SaveCanvas", 0, "磁盘已满，写不进去");
    // (The panel lies over the right of the stage here: a pan on the left, by
    // steps small enough to pan and not to zoom.)
    const ground = (await stage().boundingBox())!;
    await page.mouse.move(ground.x + 20, ground.y + 300);
    await page.mouse.wheel(0, 30);
    const banner = page.locator(".canvas-banner");
    await expect(banner).toBeVisible({ timeout: 8000 });
    const card = (name: string) =>
      page.locator(`[data-card="${name}-${id.slice(0, 8)}"]`);
    const composer = page.locator("[data-composer]");
    const at = async (l: ReturnType<Page["locator"]>) =>
      (await l.boundingBox())!;
    const top = async () => (await at(stage())).y;

    // The composer under its card: the reason is at the top.
    await card("a").click({ position: { x: 20, y: 8 } });
    await expect(composer).toHaveCSS("opacity", "1");
    await page.mouse.move(2, 2);
    await motionSettled(page);
    expect((await at(banner)).y - (await top())).toBeLessThan(100);
    // A press on the other card, held: the reason does not move for it, nor
    // at the release, where the composer stands under the other card.
    await record(
      `Math.round(document.querySelector(".canvas-banner")?.getBoundingClientRect().top ?? -1)`,
    );
    const b = await at(card("b"));
    await page.mouse.move(b.x + 20, b.y + 8);
    await page.mouse.down();
    await expect(card("b")).toHaveClass(/is-selected/);
    await expect(composer).toHaveCount(0);
    await expect(page.locator(".canvas-minimap")).toBeHidden();
    await page.mouse.up();
    await expect(composer).toHaveAttribute("data-composer", /^b-/);
    await expect(composer).toHaveCSS("opacity", "1");
    await motionSettled(page);
    expect((await recorded()).map((s) => s.value)).toHaveLength(1);

    // The card low on the stage, its composer above it: the reason is back at
    // the foot, clear of it, and the map with it.
    const was = await at(card("b"));
    // (Above the cards: lower, the composer is over the stage.)
    await page.mouse.move(ground.x + 20, ground.y + 100);
    for (let i = 0; i < 8; i++) await page.mouse.wheel(0, -25);
    await expect
      .poll(async () => Math.round((await at(card("b"))).y - was.y))
      .toBe(200);
    await expect(composer).toHaveCSS("opacity", "1");
    await page.mouse.move(2, 2);
    await motionSettled(page);
    const high = await at(composer);
    expect(high.y + high.height).toBeLessThan((await at(card("b"))).y);
    const low = await at(banner);
    for (const other of [
      ".canvas-composer",
      ".canvas-zoom",
      ".canvas-toolbar",
      ".assist-panel",
    ]) {
      const o = await at(page.locator(other));
      const apart =
        low.x + low.width <= o.x ||
        o.x + o.width <= low.x ||
        low.y + low.height <= o.y ||
        o.y + o.height <= low.y;
      expect(apart, other).toBe(true);
    }
    await expect(page.locator(".canvas-minimap")).toBeVisible();
    await shot("banner-800-composer-above");
    await slow("SaveCanvas", 0);
    await status().getByRole("button", { name: "立即重试" }).click();
    await saved();
    await page.locator("[data-assist-toggle]").click();
    await expect(page.locator(".assist-panel")).toHaveCount(0);
  } finally {
    await slow("SaveCanvas", 0);
    await screen.send("Emulation.clearDeviceMetricsOverride");
    await screen.detach();
    await list();
    await go("DeleteCanvas", id);
  }
});

test("while saves fail, the reason and the status hold still through every retry", async () => {
  await open();
  await slow("SaveCanvas", 0, "磁盘已满");
  await pan();
  const banner = page.locator(".canvas-banner");
  await expect(banner).toContainText("磁盘已满", { timeout: 8000 });
  await motionSettled(page);
  // The element is marked, and what starts to fade from now on is kept.
  await page.evaluate(() => {
    const w = window as unknown as { __faded: string[] };
    w.__faded = [];
    document.querySelector(".canvas-banner")!.setAttribute("data-first", "");
    document.addEventListener("animationstart", (e) => {
      const el = e.target as Element;
      if (el.matches(".canvas-banner, .canvas-status-text"))
        w.__faded.push(el.className);
    });
  });
  const refused = () =>
    page.evaluate(
      () => (window as unknown as { __refused?: number }).__refused ?? 0,
    );
  const faded = () =>
    page.evaluate(
      () => (window as unknown as { __faded: string[] }).__faded.length,
    );
  await record(`document.querySelector(".canvas-status")?.textContent ?? ""`);
  // A retry on its own timer (4 s), then one after each of two pans.
  let tries = await refused();
  await expect.poll(refused, { timeout: 8000 }).toBe(tries + 1);
  for (let i = 0; i < 2; i++) {
    tries = await refused();
    await pan();
    await expect.poll(refused, { timeout: 8000 }).toBe(tries + 1);
  }
  await motionSettled(page);
  const same = page.locator(".canvas-banner[data-first]");
  await expect(same).toBeVisible();
  expect(await faded()).toBe(0);
  expect((await recorded()).map((s) => s.value)).toHaveLength(1);
  // One that takes long is said in the header; the reason stays.
  await slow("SaveCanvas", 1500, "磁盘已满");
  await pan();
  await expect(said()).toHaveText("正在保存…");
  await expect(same).toBeVisible();
  await expect(status()).toContainText("保存失败");
  await expect(same).toBeVisible();
  // 立即重试 takes it away while the save it asked for runs.
  await slow("SaveCanvas", 1500);
  await status().getByRole("button", { name: "立即重试" }).click();
  await expect(banner).toHaveCount(0, { timeout: 1000 });
  await expect(said()).toHaveText("正在保存…");
  await saved();
  await slow("SaveCanvas", 0);
});

test("the save status says 正在保存 only when a save lasts, and its words do not step aside", async () => {
  // A canvas of its own: the card to move is in the stage.
  const id = await withCards("保存状态");
  await open(id);
  const words = () => page.locator(".canvas-status-text");
  const left = async () => (await words().boundingBox())!.x;
  const at = await left();
  // (The words alone: 立即重试 stays beside them while its save runs.)
  const texts = `document.querySelector(".canvas-status-text")?.textContent ?? ""`;
  await record(texts);
  await moveCard();
  await expect(status()).toContainText("有改动");
  expect(await left()).toBe(at);
  await saved();
  expect((await recorded()).map((s) => s.value)).not.toContain("正在保存…");
  // A slow one is said, after a moment.
  await slow("SaveCanvas", 1500);
  await record(texts);
  await moveCard();
  await expect(status()).toHaveText("正在保存…");
  expect(await left()).toBe(at);
  await shot("status-saving");
  await saved();
  const seen = await recorded();
  const dirty = seen.find((s) => s.value.startsWith("有改动"))!;
  const saving = seen.find((s) => s.value === "正在保存…")!;
  // The debounce (600 ms) and then the quiet time (400 ms).
  expect(saving.at - dirty.at).toBeGreaterThanOrEqual(900);
  // A change made while a moved view is being sent is said as any change is:
  // 有改动 first, and 正在保存 only when that lasts.
  await slow("SaveCanvas", 2500);
  await record(texts);
  await pan();
  await expect(status()).toHaveAttribute("data-save-state", "saving");
  await moveCard();
  await expect(said()).toHaveText("正在保存…");
  await slow("SaveCanvas", 0);
  await saved();
  const during = await recorded();
  expect(during.slice(0, 3).map((s) => s.value)).toEqual([
    "已保存",
    expect.stringMatching(/^有改动/),
    "正在保存…",
  ]);
  expect(during[2].at - during[1].at).toBeGreaterThanOrEqual(350);
  // 立即重试 is answered at once.
  await slow("SaveCanvas", 0, "磁盘已满");
  await moveCard();
  await expect(status()).toContainText("保存失败", { timeout: 8000 });
  await slow("SaveCanvas", 1500);
  await record(texts);
  const from = await page.evaluate(() => performance.now());
  await status().getByRole("button", { name: "立即重试" }).click();
  await expect(said()).toHaveText("正在保存…");
  const answered = (await recorded()).find((s) => s.value === "正在保存…")!;
  expect(answered.at - from).toBeLessThan(350);
  await saved();
  await slow("SaveCanvas", 0);
  await list();
  await go("DeleteCanvas", id);
});

test("a pan and a wheel zoom leave the words as they are, and the view is stored", async () => {
  const id = await withCards("只是看看");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await open(id);
  // How things stand, then what is shown: the words and the tick.
  await record(`(() => {
    const s = document.querySelector(".canvas-status");
    return [
      s?.getAttribute("data-save-state"),
      s?.textContent,
      s?.querySelector(".anticon-check") ? "tick" : "",
    ].join("|");
  })()`);
  const seen = async () =>
    (await recorded()).map((s) => s.value.split("|") as string[]);
  const moves = async () =>
    (await seen()).filter(([state]) => state === "dirty").length;
  const before = await view();
  const box = (await stage().boundingBox())!;
  const mid = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  // A drag with the middle button pans, whatever the pointer does otherwise.
  await page.mouse.move(mid.x, mid.y);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(mid.x + 90, mid.y + 60, { steps: 6 });
  await page.mouse.up({ button: "middle" });
  await expect.poll(moves).toBeGreaterThan(0);
  await shot("status-looked-around");
  await saved();
  const panned = await moves();
  await page.mouse.wheel(0, -200);
  await expect.poll(moves).toBeGreaterThan(panned);
  await saved();
  const shown = new Set((await seen()).map(([, ...said]) => said.join("|")));
  expect([...shown]).toEqual(["已保存|tick"]);
  const now = await view();
  expect(now.x).not.toBeCloseTo(before.x, 0);
  expect(now.k).toBeGreaterThan(before.k + 0.05);
  await reload();
  await expect(stage()).toBeVisible();
  const again = await view();
  expect(again.k).toBeCloseTo(now.k, 2);
  expect(again.x).toBeCloseTo(now.x, 1);
  expect(again.y).toBeCloseTo(now.y, 1);
  await page.emulateMedia({ reducedMotion: null });
  await list();
  await go("DeleteCanvas", id);
});

test("立即重试 keeps the keyboard while its save runs, then gives it to the canvas", async () => {
  await open();
  await slow("SaveCanvas", 0, "磁盘已满");
  await pan();
  const retry = status().getByRole("button", { name: "立即重试" });
  await expect(retry).toBeVisible({ timeout: 8000 });
  await slow("SaveCanvas", 1500);
  await retry.evaluate((el) => el.setAttribute("data-first", ""));
  await retry.focus();
  await page.keyboard.press("Enter");
  // The same button, busy, under the same name.
  await expect(retry).toHaveAttribute("aria-disabled", "true");
  await expect(retry).toHaveAttribute("data-first", "");
  await expect(retry).toBeFocused();
  await expect(retry).toHaveAccessibleName("立即重试");
  await expect(said()).toHaveText("正在保存…");
  await shot("status-retrying");
  await saved();
  await expect(retry).toHaveCount(0);
  await expect(stage()).toBeFocused();
  await slow("SaveCanvas", 0);
});

test("the back button shows that the way out waits for a save", async () => {
  await open();
  await slow("SaveCanvas", 1500);
  await pan();
  await back().click();
  await expect(back()).toHaveClass(/ant-btn-loading/);
  await shot("back-waiting");
  await expect(tileOf("春季上新")).toBeVisible({ timeout: 8000 });
  // Held, asked, and staying: the arrow is back.
  await open();
  await slow("SaveCanvas", 600, "磁盘已满");
  await pan();
  await back().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "留在画布" }).click();
  await expect(dialog).toBeHidden();
  await expect(back()).not.toHaveClass(/ant-btn-loading/);
  await slow("SaveCanvas", 0);
  await status().getByRole("button", { name: "立即重试" }).click();
  await saved();
});

test("folding the rail gives the editor its new width once", async () => {
  await open();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const toggle = page.locator(".rail-toggle");
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => {
      const w = window as unknown as { __widths: number[] };
      w.__widths = [];
      new ResizeObserver(([e]) => w.__widths.push(e.contentRect.width)).observe(
        document.querySelector(".canvas-stage")!,
      );
    });
    await toggle.click();
    await motionSettled(page);
    const widths = await page.evaluate(
      () => (window as unknown as { __widths: number[] }).__widths,
    );
    // The width it had, and the width it has.
    expect(new Set(widths).size).toBe(2);
  }
  await page.emulateMedia({ reducedMotion: null });
});

test("the blank canvas answers every way in alike", async () => {
  const id = await go<{ id: string }>("CreateCanvas", "空白");
  for (const mode of ["light", "dark"] as const) {
    await go("SetAppearance", mode);
    await reload();
    await open(id.id);
    const group = page.getByRole("group", { name: "这块画布还是空的" });
    await expect(group).toBeVisible();
    const ways = group.locator("button");
    await page.mouse.move(5, 500);
    await motionSettled(page);
    await shot(`blank-${mode}`);
    const ground = (i: number) =>
      ways.nth(i).evaluate((el) => getComputedStyle(el).backgroundColor);
    const hovers = new Set<string>();
    const presses = new Set<string>();
    for (let i = 0; i < (await ways.count()); i++) {
      await ways.nth(i).hover();
      await motionSettled(page);
      hovers.add(await ground(i));
      if (i === 1) await shot(`blank-hover-${mode}`);
      await page.mouse.down();
      await motionSettled(page);
      presses.add(await ground(i));
      if (i === 1) await shot(`blank-press-${mode}`);
      const found = await new AxeBuilder({ page })
        .include(".canvas-blank")
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      expect(found.violations, `${mode} pressed ${i}`).toEqual([]);
      await page.mouse.move(5, 500);
      await page.mouse.up();
    }
    expect(hovers.size).toBe(1);
    expect(presses.size).toBe(1);
    expect([...presses][0]).not.toBe([...hovers][0]);
  }
  await go("SetAppearance", "dark");
  await reload();
});

test("the list in both appearances", async () => {
  for (const mode of ["light", "dark"] as const) {
    await go("SetAppearance", mode);
    await reload();
    await list();
    await expect(tileOf("春季上新")).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    await tileOf("春季上新").locator("img").hover();
    await motionSettled(page);
    await shot(`list-${mode}`);
    const found = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(found.violations).toEqual([]);
    await page.getByRole("button", { name: "删除 春季上新" }).hover();
    await motionSettled(page);
    await shot(`list-delete-hover-${mode}`);
  }
  await go("SetAppearance", "dark");
  await reload();
});

test("after a canvas is deleted the keyboard is on the next one, the one before, or 新建画布", async () => {
  await list();
  const links = page.locator(".canvas-tile-link");
  const names = () => page.locator(".canvas-tile-name").allTextContents();
  const remove = async (name: string) => {
    await page
      .getByRole("button", { name: `删除 ${name}`, exact: true })
      .focus();
    await page.keyboard.press("Enter");
    const ok = page
      .getByRole("dialog")
      .getByRole("button", { name: "删除画布" });
    await expect(ok).toBeVisible();
    await ok.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".canvas-tile.is-leaving")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: `删除 ${name}`, exact: true }),
    ).toHaveCount(0);
  };
  // Three with names of their own, and no others.
  for (const c of await go<{ id: string }[]>("ListCanvases"))
    await go("DeleteCanvas", c.id);
  for (const n of ["丙", "乙", "甲"]) await withCards(n);
  await reload();
  await list();
  await expect(links).toHaveCount(3);
  const [one, two, three] = await names();
  // 取消 leaves the keyboard where it was.
  const del = page.getByRole("button", { name: `删除 ${two}`, exact: true });
  await del.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog").getByRole("button", { name: "取消" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(del).toBeFocused();
  await remove(two);
  await expect(links.filter({ hasText: three })).toBeFocused();
  await remove(three);
  await expect(links.filter({ hasText: one })).toBeFocused();
  await remove(one);
  // (The header's: the empty list has one of its own.)
  await expect(
    page.getByRole("button", { name: "新建画布" }).first(),
  ).toBeFocused();
});
