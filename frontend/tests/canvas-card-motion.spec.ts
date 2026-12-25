// 画布 (0.9.19) desktop QA: the cards at rest and what moves on them. A shot's
// tools are back until its card is forward; the handles follow the pointer a
// moment later; a link comes forward with its card; a new card and a new row
// fade in once and never again when the card is drawn anew; changing step
// glides the rows. The cards are put on the canvas directly: no AI model or
// image service is called, nothing is billed. CANVAS_SHOTS saves pictures.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import path from "node:path";
import { motionSettled } from "./settle";
test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const shots = process.env.CANVAS_SHOTS;
let browser: Browser, page: Page;
let canvasID = "";
const problems: string[] = [];

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
async function shot(name: string) {
  if (!shots) return;
  await motionSettled(page);
  await page.screenshot({ path: path.join(shots, name) });
}
// Pictures drawn in the page and saved as works.
const seed = (count: number) =>
  page.evaluate(async (count) => {
    const ids: string[] = [];
    for (let n = 1; n <= count; n++) {
      const c = new OffscreenCanvas(360, 640);
      const g = c.getContext("2d")!;
      g.fillStyle = `hsl(${(n * 67) % 360} 45% 45%)`;
      g.fillRect(0, 0, 360, 640);
      g.fillStyle = "#fff";
      g.font = "bold 160px sans-serif";
      g.textAlign = "center";
      g.fillText(String(n), 180, 380);
      const blob = await c.convertToBlob({ type: "image/png" });
      const b64: string = await new Promise((r) => {
        const fr = new FileReader();
        fr.onload = () => r(String(fr.result).split(",")[1]);
        fr.readAsDataURL(blob);
      });
      const asset = await window.go!.main!.App!.ImportImage(`m-${n}.png`, b64);
      ids.push((asset as { id: string }).id);
    }
    return ids;
  }, count);

const card = (id: string) => page.locator(`[data-card="${id}"]`);
const step = (key: string) => card("s1").locator(`[data-step="${key}"]`);
/** A place on the stage with no card, line or panel under it. */
async function empty() {
  const at = await page.evaluate(() => {
    const r = document.querySelector(".canvas-stage")!.getBoundingClientRect();
    for (let fy = 0.92; fy > 0.1; fy -= 0.06)
      for (let fx = 0.7; fx > 0.1; fx -= 0.06) {
        const x = r.left + r.width * fx;
        const y = r.top + r.height * fy;
        if (document.elementFromPoint(x, y)?.matches(".canvas-stage"))
          return { x, y };
      }
    return null;
  });
  if (!at) throw new Error("no empty place on the canvas");
  return at;
}
const away = async () => {
  const p = await empty();
  await page.mouse.move(p.x, p.y);
};
const deselect = async () => {
  const p = await empty();
  await page.mouse.click(p.x, p.y);
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(0);
};
/** Every element that is given an entrance from now on. */
const record = () =>
  page.evaluate(() => {
    const w = window as unknown as {
      __entered: string[];
      __watch?: MutationObserver;
    };
    w.__watch?.disconnect();
    w.__entered = [];
    const seen = new WeakSet<Element>();
    const note = (el: Element) => {
      if (!el.matches(".is-new, .is-entering")) return void seen.delete(el);
      if (seen.has(el)) return;
      seen.add(el);
      w.__entered.push(el.getAttribute("class")!);
    };
    w.__watch = new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === "attributes") note(r.target as Element);
        for (const n of r.addedNodes)
          if (n instanceof Element) {
            note(n);
            n.querySelectorAll(".is-new, .is-entering").forEach(note);
          }
      }
    });
    w.__watch.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["class"],
    });
  });
const entered = (what: string) =>
  page.evaluate(
    (what) =>
      (window as unknown as { __entered: string[] }).__entered.filter((c) =>
        c.split(" ").includes(what),
      ).length,
    what,
  );
/** Out to the faces and back: the cards' contents are drawn anew. */
async function toFacesAndBack() {
  const at = (await card("s1").boundingBox())!;
  await page.mouse.move(at.x + 4, at.y + 4);
  let ticks = 0;
  while (!(await card("s1").getAttribute("data-face")) && ticks < 20) {
    await page.mouse.wheel(0, 120);
    await page.waitForTimeout(60);
    ticks++;
  }
  await expect(card("s1")).toHaveAttribute("data-face", "overview");
  for (let i = 0; i < ticks; i++) {
    await page.mouse.wheel(0, -120);
    await page.waitForTimeout(60);
  }
  await expect(card("s1")).not.toHaveAttribute("data-face", "overview");
  await motionSettled(page);
}
const glides = () =>
  card("s1")
    .locator("[data-step]")
    .evaluateAll(
      (rows) =>
        rows.flatMap((r) =>
          r.getAnimations().filter((a) => a.id === "step-glide"),
        ).length,
    );

async function open() {
  const text = "清晨的海边，风很轻。她沿着沙滩慢慢走。";
  const assets = await seed(4);
  await page.goto("http://wails.localhost/#/canvas");
  await expect(page.locator(".canvas-stage")).toHaveCount(0);
  const c = await go<Record<string, unknown>>("GetCanvas", canvasID);
  const at = (id: string, x: number, y: number, w: number, h: number) => ({
    id,
    x,
    y,
    w,
    h,
  });
  await go("SaveCanvas", {
    ...c,
    cards: [
      {
        ...at("s1", 0, 0, 380, 448),
        kind: "script",
        text,
        look: "暖色胶片感",
        splitAt: await go("ScriptFingerprint", text),
      },
      {
        ...at("h1", 440, 0, 340, 560),
        kind: "shot",
        scriptID: "s1",
        order: 1,
        narration: "清晨的海边，风很轻。",
        visual: "远景，清晨的海边",
        seconds: 4,
        candidates: [assets[0], assets[1]],
        chosen: assets[0],
      },
      {
        ...at("h2", 820, 0, 340, 560),
        kind: "shot",
        scriptID: "s1",
        order: 2,
        narration: "她沿着沙滩慢慢走。",
        visual: "她沿着沙滩慢慢走",
        seconds: 4,
      },
      { ...at("i1", 0, 490, 160, 120), kind: "image", assetID: assets[2] },
      { ...at("i2", 220, 490, 160, 120), kind: "image", assetID: assets[3] },
    ],
    links: [
      { id: "l1", from: "i1", to: "h1", role: "reference" },
      { id: "l2", from: "i2", to: "s1", role: "character" },
    ],
    viewport: { x: 28, y: 24, k: 1 },
  });
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(card("h2")).toBeVisible();
  await motionSettled(page);
}

test.beforeAll(async () => {
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts().flatMap((c) => c.pages())[0];
  await page.waitForFunction(() => !!window.go?.main?.App);
  await page.evaluate(async () => window.go!.main!.App!.ResetDesktopQA());
  await go("SetOnboardingQA", "auto-off", 0, []);
  await go("SetAppearance", "dark");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  page.on("console", (m) => {
    if (m.text().startsWith("You are trying to use a blocker on a POP")) return;
    if (m.type() === "error" || m.type() === "warning")
      problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  canvasID = (await go<{ id: string }>("CreateCanvas", "卡片")).id;
  await open();
});
test.afterAll(async () => {
  await page.emulateMedia({ reducedMotion: null }).catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await browser?.close();
});

test("opening a canvas brings nothing in: the cards are simply there", async () => {
  await expect(page.locator(".is-new, .is-entering")).toHaveCount(0);
});

test("a shot's 看大图 is on the picture under the pointer or with the keyboard", async () => {
  await away();
  const view = card("h1").locator(".doc-view-large").first();
  await expect(view).toHaveCSS("opacity", "0");
  await card("h1").locator(".doc-thumb").first().hover();
  await expect(view).toHaveCSS("opacity", "1");
  await away();
  await expect(view).toHaveCSS("opacity", "0");
  await card("h1").focus();
  await card("h1").locator(".doc-thumb").first().focus();
  await expect(view).toHaveCSS("opacity", "1");
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await expect(view).toHaveCSS("opacity", "0");
});

test("the handles follow the pointer a moment later, and can be pressed at once", async () => {
  await deselect();
  await card("i2").hover();
  const handle = card("i2").locator(".canvas-handle-se");
  await expect(handle).toHaveCSS("animation-name", "fade-in");
  await expect(handle).toHaveCSS("animation-delay", "0.12s");
  await expect(handle).toHaveCSS("pointer-events", "auto");
  await motionSettled(card("i2"));
  await expect(card("i2")).toHaveCSS("outline-style", "none");
  await shot("cards-hover-dark.png");
  // The part that takes the mouse is 24px across, around the small square.
  const box = (await handle.boundingBox())!;
  const reach = await page.evaluate(
    ({ x, y }) =>
      [-13, -11, 11, 13].map((d) =>
        document.elementFromPoint(x + d, y + d)!.matches(".canvas-handle-se"),
      ),
    { x: box.x + box.width / 2, y: box.y + box.height / 2 },
  );
  expect(reach).toEqual([false, true, true, false]);
  await away();
  await expect(card("i2").locator(".canvas-handle")).toHaveCount(0);
});

test("a link comes forward with the card it joins, and only then", async () => {
  await deselect();
  await expect(page.locator(".canvas-link")).toHaveCount(2);
  await expect(page.locator(".canvas-link.is-lit")).toHaveCount(0);
  await shot("cards-rest-dark.png");
  await card("h1").locator(".doc-head").click();
  await expect(page.locator(".canvas-link.is-lit")).toHaveCount(1);
  await expect(page.locator(".canvas-link.is-lit")).toHaveAttribute(
    "data-to",
    "h1",
  );
  await away();
  await shot("cards-selected-dark.png");
  await deselect();
  await expect(page.locator(".canvas-link.is-lit")).toHaveCount(0);
});

test("changing step glides the rows and fades the new body, not when the card is drawn anew", async () => {
  await expect(step("shots")).toHaveAttribute("data-open", "false");
  await record();
  await step("shots").locator("[data-step-toggle]").click();
  expect(await glides()).toBeGreaterThan(0);
  await expect.poll(() => entered("doc-plan-body")).toBe(1);
  await motionSettled(card("s1"));
  await expect(card("s1").locator(".is-entering")).toHaveCount(0);
  // 调整 opens its choice the same way.
  await card("s1").locator("[data-adjust]").click();
  await expect.poll(() => entered("doc-pace")).toBe(1);
  await motionSettled(card("s1"));
  await away();
  await shot("cards-step-open-dark.png");
  await record();
  await toFacesAndBack();
  await expect(card("s1").locator("[data-step-body]")).toBeVisible();
  expect(await entered("is-entering")).toBe(0);
});

test("with reduced motion the rows do not glide; the new body still fades", async () => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await record();
  await step("script").locator("[data-step-toggle]").click();
  expect(await glides()).toBe(0);
  await expect.poll(() => entered("doc-plan-body")).toBe(1);
  await motionSettled(card("s1"));
  await page.emulateMedia({ reducedMotion: "no-preference" });
});

test("a row that arrives fades in once; drawn again it is simply there", async () => {
  await record();
  await card("s1").getByRole("button", { name: "编辑文字稿" }).click();
  await card("s1").locator("textarea").fill("清晨的海边，风很大。");
  await page.keyboard.press("Escape");
  // Each shot says that the text has changed since it was cut.
  await expect(page.locator(".doc-shot .doc-stale")).toHaveCount(2);
  await expect.poll(() => entered("doc-stale")).toBeGreaterThanOrEqual(2);
  await motionSettled(page);
  await expect(page.locator(".is-entering")).toHaveCount(0);
  await record();
  await toFacesAndBack();
  await expect(page.locator(".doc-shot .doc-stale")).toHaveCount(2);
  expect(await entered("is-entering")).toBe(0);
});

test("a new card fades in once; brought back by undo it is simply there", async () => {
  await deselect();
  await record();
  await page.getByRole("button", { name: "添加文字稿" }).click();
  await expect(page.locator(".canvas-card.is-script")).toHaveCount(2);
  await expect.poll(() => entered("is-new")).toBe(1);
  await motionSettled(page);
  await expect(page.locator(".canvas-card.is-new")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await record();
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(page.locator(".canvas-card.is-script")).toHaveCount(1);
  await page.getByRole("button", { name: "重做" }).click();
  await expect(page.locator(".canvas-card.is-script")).toHaveCount(2);
  expect(await entered("is-new")).toBe(0);
});

test("the cards pass the accessibility check in both appearances", async () => {
  for (const mode of ["dark", "light"]) {
    await go("SetAppearance", mode);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await open();
    await expect(page.locator("html")).toHaveAttribute("data-mode", mode);
    await away();
    await shot(`cards-rest-${mode}.png`);
    const rest = await new AxeBuilder({ page })
      .include(".canvas-layer")
      .analyze();
    expect(
      rest.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`),
      mode,
    ).toEqual([]);
    await card("h1").locator(".doc-head").click();
    await card("h1").locator(".doc-thumb").first().hover();
    await shot(`cards-forward-${mode}.png`);
    const forward = await new AxeBuilder({ page })
      .include(".canvas-layer")
      .analyze();
    expect(
      forward.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`),
      mode,
    ).toEqual([]);
    await deselect();
    await card("i2").hover();
    await motionSettled(card("i2"));
    await shot(`cards-hover-${mode}.png`);
    // An empty shot's places, and the stale words without their strip.
    await step("script").locator("[data-step-toggle]").click();
    // 收起, on the step that is open, still answers the pointer.
    const toggle = step("script").locator("[data-step-toggle]");
    await away();
    await motionSettled(card("s1"));
    const atRest = await toggle.evaluate(
      (el) => getComputedStyle(el).borderTopColor,
    );
    await toggle.hover();
    await expect(toggle).not.toHaveCSS("border-top-color", atRest);
    await shot(`cards-toggle-hover-${mode}.png`);
    await card("s1").getByRole("button", { name: "编辑文字稿" }).click();
    await card("s1").locator("textarea").fill("清晨的海边，风很大。");
    await page.keyboard.press("Escape");
    await away();
    await motionSettled(page);
    await shot(`cards-stale-${mode}.png`);
    const stale = await new AxeBuilder({ page })
      .include(".canvas-layer")
      .analyze();
    expect(
      stale.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`),
      mode,
    ).toEqual([]);
  }
  await go("SetAppearance", "dark");
  expect(problems).toEqual([]);
});
