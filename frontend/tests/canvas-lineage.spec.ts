// 画布 desktop QA: the lineage lines (文字稿 → 镜头 → 成片) of the selection.
// Which lines show, that they are no links (not pressed, not cut, hidden from
// assistive technology), that they follow a drag and a resize, that nothing is
// saved, 明, 暗 and forced colours, any zoom, hundreds of shots. The cards are
// put on the canvas directly: no AI model or image service is called.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import { mkdirSync } from "node:fs";
test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
// Where the before / after pictures go (none are taken without it).
const shots = process.env.LINEAGE_SHOTS;
let browser: Browser, page: Page;
let canvasID = "";
let assetID = "";
const problems: string[] = [];

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
type Card = Record<string, unknown> & { id: string };
type Stored = { revision: number; cards: Card[]; links: unknown[] };
const stored = () => go<Stored>("GetCanvas", canvasID);

const card = (id: string) => page.locator(`.canvas-card[data-card="${id}"]`);
const groups = () => page.locator(".canvas-lineage > g");
const lines = () =>
  page
    .locator(".canvas-lineage > g")
    .evaluateAll((all) =>
      all
        .map(
          (g) =>
            `${(g as SVGElement).dataset.from}>${g.getAttribute("data-to")}`,
        )
        .sort(),
    );
const pathOf = (from: string, to: string) =>
  page.locator(
    `.canvas-lineage > g[data-from="${from}"][data-to="${to}"] .canvas-lineage-line`,
  );

const script = (id: string, x: number, y: number) => ({
  id,
  kind: "script",
  x,
  y,
  w: 380,
  h: 448,
  text: "清晨的海边，风很轻。",
});
const shot = (
  id: string,
  scriptID: string,
  order: number,
  x: number,
  y: number,
) => ({
  id,
  kind: "shot",
  x,
  y,
  w: 340,
  h: 560,
  scriptID,
  order,
  narration: "清晨的海边，风很轻。",
  visual: "清晨的海边",
  seconds: 4,
});
const film = (id: string, scriptID: string, x: number, y: number) => ({
  id,
  kind: "film",
  x,
  y,
  w: 380,
  h: 640,
  scriptID,
});

const family = () => [
  script("s1", 0, 0),
  shot("h1", "s1", 1, 440, 0),
  shot("h2", "s1", 2, 804, 0),
  film("f1", "s1", 1200, 0),
  { id: "g1", kind: "group", x: -30, y: 760, w: 1180, h: 640, title: "第二篇" },
  script("s2", 0, 820),
  shot("h3", "s2", 1, 440, 820),
  shot("h4", "s2", 2, 804, 820),
  script("s3", 0, 1500),
  { id: "i1", kind: "image", x: 1200, y: 820, w: 200, h: 150, assetID },
];
const FIRST = ["h1>f1", "h2>f1", "s1>h1", "s1>h2"];
const SECOND = ["s2>h3", "s2>h4"];

/** The canvas with these cards at this zoom, opened afresh. */
async function reset(k: number, cards: Card[] = family()) {
  await page.goto("http://wails.localhost/#/canvas");
  await expect(page.locator(".canvas-stage")).toHaveCount(0);
  await page.waitForTimeout(400);
  const c = await go<Record<string, unknown>>("GetCanvas", canvasID);
  await go("SaveCanvas", {
    ...c,
    cards,
    links: cards.some((x) => x.id === "i1")
      ? [{ id: "l1", from: "i1", to: "h4", role: "reference" }]
      : [],
    viewport: { x: 48, y: 40, k },
  });
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(card(cards[0].id)).toBeVisible();
}
// Near the top, clear of the corners (a press there is a resize handle).
const press = async (id: string, shift = false) => {
  const box = (await card(id).boundingBox())!;
  await card(id).click({
    position: { x: Math.min(48, box.width / 2), y: 10 },
    modifiers: shift ? ["Shift"] : [],
  });
};

test.beforeAll(async () => {
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts().flatMap((c) => c.pages())[0];
  await page.waitForFunction(() => !!window.go?.main?.App);
  await page.evaluate(async () => window.go!.main!.App!.ResetDesktopQA());
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  page.on("console", (m) => {
    if (m.text().startsWith("You are trying to use a blocker on a POP")) return;
    if (m.type() === "error" || m.type() === "warning")
      problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  assetID = await page.evaluate(async () => {
    const c = new OffscreenCanvas(400, 300);
    const g = c.getContext("2d")!;
    g.fillStyle = "#376";
    g.fillRect(0, 0, 400, 300);
    const blob = await c.convertToBlob({ type: "image/png" });
    const b64: string = await new Promise((r) => {
      const fr = new FileReader();
      fr.onload = () => r(String(fr.result).split(",")[1]);
      fr.readAsDataURL(blob);
    });
    const a = await window.go!.main!.App!.ImportImage("lineage.png", b64);
    return (a as { id: string }).id;
  });
  canvasID = (await go<{ id: string }>("CreateCanvas", "来历的线")).id;
});
test.afterAll(async () => {
  await page.emulateMedia({ forcedColors: null });
  await go("SetAppearance", "system").catch(() => {});
  await browser?.close();
});

test("the lines of the selected script show, and only then; nothing is saved", async () => {
  await reset(0.3);
  await expect(groups()).toHaveCount(0);
  const before = await stored();
  for (const id of ["s1", "h2", "f1"]) {
    await press(id);
    expect(await lines(), id).toEqual(FIRST);
  }
  await press("s2");
  expect(await lines()).toEqual(SECOND);
  // Two scripts at once.
  await press("h1", true);
  expect(await lines()).toEqual([...FIRST, ...SECOND]);
  // A script not split, a picture, a group: nothing.
  for (const id of ["s3", "i1", "g1"]) {
    await press(id);
    await expect(groups()).toHaveCount(0);
  }
  await press("s1");
  await page.keyboard.press("Escape");
  await expect(groups()).toHaveCount(0);
  await page.waitForTimeout(800);
  const after = await stored();
  expect(after.revision).toBe(before.revision);
  expect(after.links).toHaveLength(1);
  await expect(
    page.locator(".canvas-toolbar").getByRole("button", { name: /^撤销/ }),
  ).toBeDisabled();
});

test("they are not links: never pressed or cut, under the links, hidden from assistive technology", async () => {
  await reset(0.6);
  await press("s1");
  await expect(groups()).toHaveCount(4);
  await expect(page.locator(".canvas-links")).toHaveAttribute(
    "aria-hidden",
    "true",
  );
  // The relationship is in the cards' names.
  await expect(card("h1")).toHaveAttribute(
    "aria-label",
    "文字稿 1 · 镜头 1 卡片",
  );
  await expect(card("f1")).toHaveAttribute("aria-label", "成片卡片，文字稿 1");
  // One cut mark: the link's own. The lineage is drawn before it.
  await expect(page.locator(".canvas-link-x")).toHaveCount(1);
  expect(
    await page
      .locator(".canvas-links")
      .evaluate((svg) => svg.firstElementChild!.getAttribute("class")),
  ).toBe("canvas-lineage");
  // Where a line shows between two cards, the pointer finds the canvas.
  const hit = await pathOf("s1", "h1").evaluate((el) => {
    const path = el as SVGPathElement;
    const p = path.getPointAtLength(path.getTotalLength() / 2);
    const m = path.getScreenCTM()!;
    const at = document.elementFromPoint(
      m.a * p.x + m.c * p.y + m.e,
      m.b * p.x + m.d * p.y + m.f,
    )!;
    return {
      stage: at.classList.contains("canvas-stage"),
      events: getComputedStyle(path).pointerEvents,
      animation: getComputedStyle(path).animationName,
      transition: getComputedStyle(path).transitionDuration,
    };
  });
  expect(hit).toEqual({
    stage: true,
    events: "none",
    animation: "none",
    transition: "0s",
  });
});

/** The path the line should have, from where the two card elements are now. */
const endOf = (id: string) =>
  card(id).evaluate((el) => {
    const s = (el as HTMLElement).style;
    const [x, y] = s.transform.match(/-?[\d.]+(?=px)/g)!.map(Number);
    return { x, y: y + parseFloat(s.height) / 2 };
  });
const tipOf = async (from: string, to: string) => {
  const n = (await pathOf(from, to).getAttribute("d"))!
    .match(/-?[\d.]+/g)!
    .map(Number);
  return { x: n[n.length - 2], y: n[n.length - 1] };
};

test("the lines follow a card while it is dragged and resized, before it is let go", async () => {
  await reset(0.6);
  await press("s1");
  const was = await tipOf("s1", "h1");
  expect(was).toEqual(await endOf("h1"));
  const b = (await card("h1").boundingBox())!;
  await page.mouse.move(b.x + 48, b.y + 10);
  await page.mouse.down();
  // Pressing h1 selects it: the same script, the same lines.
  await page.mouse.move(b.x + 78, b.y + 100, { steps: 4 });
  const held = await tipOf("s1", "h1");
  expect(held).toEqual(await endOf("h1"));
  expect(held).not.toEqual(was);
  await page.mouse.up();
  await expect.poll(() => tipOf("s1", "h1")).toEqual(held);
  await page.keyboard.press("Control+z");
  await expect.poll(() => tipOf("s1", "h1")).toEqual(was);

  await press("h1");
  const grip = (await card("h1").locator('[data-handle="se"]').boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + 60, grip.y + 90, { steps: 4 });
  const sized = await tipOf("s1", "h1");
  expect(sized).toEqual(await endOf("h1"));
  expect(sized.y).not.toBe(was.y);
  await page.mouse.up();
});

test("明, 暗 and forced colours: the lines stand out; before and after pictures", async () => {
  if (shots) mkdirSync(shots, { recursive: true });
  for (const mode of ["light", "dark"]) {
    await go("SetAppearance", mode);
    await reset(0.6);
    await page.reload();
    await expect(card("s1")).toBeVisible();
    await page.waitForTimeout(500);
    if (shots) await page.screenshot({ path: `${shots}/${mode}-before.png` });
    await press("s1");
    await expect(groups()).toHaveCount(4);
    await page.waitForTimeout(500);
    if (shots) await page.screenshot({ path: `${shots}/${mode}-after.png` });
    const ratio = await pathOf("s1", "h1").evaluate((path) => {
      const c = document
        .createElement("canvas")
        .getContext("2d", { willReadFrequently: true })!;
      const lum = (color: string) => {
        c.fillStyle = color;
        c.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...c.getImageData(0, 0, 1, 1).data].map((v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      let el: Element | null = document.querySelector(".canvas-stage");
      let ground = "";
      for (; el; el = el.parentElement) {
        ground = getComputedStyle(el).backgroundColor;
        if (ground !== "rgba(0, 0, 0, 0)") break;
      }
      const a = lum(getComputedStyle(path).stroke);
      const b = lum(ground);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    });
    expect(ratio, mode).toBeGreaterThan(3);
  }
  await page.emulateMedia({ forcedColors: "active" });
  const colours = await pathOf("s1", "h1").evaluate((path) => {
    const probe = document.createElement("span");
    probe.style.color = "CanvasText";
    document.body.append(probe);
    const want = getComputedStyle(probe).color;
    probe.remove();
    return [getComputedStyle(path).stroke, want];
  });
  expect(colours[0]).toBe(colours[1]);
  if (shots) await page.screenshot({ path: `${shots}/forced-after.png` });
  await page.emulateMedia({ forcedColors: null });
});

test("zoomed far out and far in: faces keep their lines, the arrowhead keeps its size", async () => {
  const sizes: number[] = [];
  for (const k of [0.15, 0.6, 2]) {
    await reset(k);
    await press("s1");
    await expect(groups()).toHaveCount(4);
    if (k < 0.3) await expect(card("s1")).toHaveClass(/is-face/);
    sizes.push(
      await page
        .locator('.canvas-lineage > g[data-to="h1"] .canvas-lineage-head')
        .evaluate((el) => el.getBoundingClientRect().height),
    );
  }
  for (const h of sizes) {
    expect(h).toBeGreaterThan(8);
    expect(h).toBeLessThan(13);
  }
});

test("150 shots: all the lines, and a card moved redraws them at once", async () => {
  const many: Card[] = [];
  for (let s = 0; s < 5; s++) {
    const y = s * 700 * 8;
    many.push(script(`s${s}`, 0, y));
    for (let i = 0; i < 30; i++)
      many.push(
        shot(
          `s${s}h${i}`,
          `s${s}`,
          i + 1,
          440 + (i % 4) * 364,
          y + Math.floor(i / 4) * 584,
        ),
      );
    many.push(film(`f${s}`, `s${s}`, 1900, y));
  }
  await reset(0.3, many);
  await page.locator(".canvas-stage").focus();
  await page.keyboard.press("Control+a");
  await expect(groups()).toHaveCount(300);
  const ms = await card("s0").evaluate(async (el) => {
    const s = (el as HTMLElement).style;
    const path = document.querySelector(".canvas-lineage-line")!;
    const was = path.getAttribute("d");
    const at = performance.now();
    s.transform = "translate(10px, 20px)";
    // The observer has run by the end of the task.
    await new Promise((r) => queueMicrotask(() => r(null)));
    const took = performance.now() - at;
    const moved = path.getAttribute("d") !== was;
    s.transform = "translate(0px, 0px)";
    return moved ? took : -1;
  });
  console.log(`redraw of 300 lineage lines: ${ms.toFixed(1)} ms`);
  expect(ms).toBeGreaterThanOrEqual(0);
  expect(ms).toBeLessThan(50);
  expect(problems).toEqual([]);
});
