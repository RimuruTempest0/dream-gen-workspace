// 画布 desktop QA: the lineage lines (文字稿 → 镜头 → 成片). Which arrows show,
// which a selection lights and rings, that they are no links (not pressed, not
// cut, hidden from assistive technology), that they follow a drag and a resize,
// that nothing is saved, 明, 暗 and forced colours, any zoom, hundreds of shots,
// a re-split. The
// cards are put on the canvas directly; a fake 语言模型 stands in for the split:
// nothing real is called.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
  type Locator,
} from "@playwright/test";
import { mkdirSync } from "node:fs";
import http from "node:http";
import { callsSettled } from "./settle";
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
/** The arrows of the families with a selected card. */
const litLines = () =>
  page
    .locator(".canvas-lineage > g[data-lit]")
    .evaluateAll((all) =>
      all
        .map(
          (g) =>
            `${(g as SVGElement).dataset.from}>${g.getAttribute("data-to")}`,
        )
        .sort(),
    );
/** The curve of every arrow, by its ends. */
const curves = () =>
  page
    .locator(".canvas-lineage > g")
    .evaluateAll((all) =>
      Object.fromEntries(
        all.map((g) => [
          `${g.getAttribute("data-from")}>${g.getAttribute("data-to")}`,
          g.querySelector(".canvas-lineage-line")!.getAttribute("d"),
        ]),
      ),
    );
const ringIDs = () =>
  page
    .locator(".canvas-lineage > rect")
    .evaluateAll((all) => all.map((r) => r.getAttribute("data-ring")!).sort());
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
const FIRST = ["s1:shots>f1", "s1>s1:shots"];
const SECOND = ["s2>s2:shots"];
/** Every arrow of the canvas above, there with nothing selected. */
const ALL = [...FIRST, ...SECOND];

/** The canvas with these cards at this zoom, opened afresh. */
async function reset(k: number, cards: Card[] = family()) {
  await page.goto("http://wails.localhost/#/canvas");
  await expect(page.locator(".canvas-stage")).toHaveCount(0);
  await page.waitForTimeout(400);
  await callsSettled(page);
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

test("the arrows are always there, a selection lights and rings its own; nothing is saved", async () => {
  await reset(0.3);
  // Nothing selected: every arrow, none lit, no ring.
  await expect(groups()).toHaveCount(3);
  expect(await lines()).toEqual(ALL);
  expect(await litLines()).toEqual([]);
  expect(await ringIDs()).toEqual([]);
  const rest = await curves();
  const before = await stored();
  for (const [id, ringed] of [
    ["s1", ["f1", "s1:shots"]],
    ["h2", ["f1", "s1", "s1:shots"]],
    ["f1", ["s1", "s1:shots"]],
  ] as const) {
    await press(id);
    expect(await lines(), id).toEqual(ALL);
    expect(await litLines(), id).toEqual(FIRST);
    expect(await ringIDs(), id).toEqual(ringed);
    // The ends stay where they were.
    expect(await curves(), id).toEqual(rest);
    // The lit ones are drawn last, above the quiet one.
    expect(
      await groups().evaluateAll((all) =>
        all.map((g) => g.hasAttribute("data-lit")),
      ),
    ).toEqual([false, true, true]);
  }
  await press("s2");
  expect(await litLines()).toEqual(SECOND);
  expect(await ringIDs()).toEqual(["s2:shots"]);
  expect(await curves()).toEqual(rest);
  // Two scripts at once.
  await press("h1", true);
  expect(await litLines()).toEqual(ALL);
  // A script not split, a picture, a group: nothing is lit.
  for (const id of ["s3", "i1", "g1"]) {
    await press(id);
    await expect(rings()).toHaveCount(0);
    expect(await litLines(), id).toEqual([]);
    expect(await lines(), id).toEqual(ALL);
  }
  await press("s1");
  await page.keyboard.press("Escape");
  await expect(rings()).toHaveCount(0);
  expect(await litLines()).toEqual([]);
  expect(await curves()).toEqual(rest);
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
  await expect(groups()).toHaveCount(3);
  // The selected script has its outline; the block of shots and the 成片 card
  // have rings.
  await expect(rings()).toHaveCount(2);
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
  const hit = await pathOf("s1", "s1:shots").evaluate((el) => {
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

const lineEnd = async (from: string, to: string) => {
  const n = (await pathOf(from, to).getAttribute("d"))!
    .match(/-?[\d.]+/g)!
    .map(Number);
  return { x: n[n.length - 2], y: n[n.length - 1] };
};
/** Where a card element is now, in canvas units. */
const placeOf = (id: string) =>
  card(id).evaluate((el) => {
    const s = (el as HTMLElement).style;
    const [x, y] = s.transform.match(/-?[\d.]+(?=px)/g)!.map(Number);
    return { x, y, w: parseFloat(s.width), h: parseFloat(s.height) };
  });
/** How far outside a card, and outside a block of shots, the ring runs. */
const out = (k: number) => Math.min(5 / k, 7);
const blockOut = (k: number) => Math.min(8 / k, 20);
/** The ring a block of shots should have, from where its cards are now. */
async function blockOf(ids: string[], k: number) {
  const at = await Promise.all(ids.map(placeOf));
  const x = Math.min(...at.map((r) => r.x)) - blockOut(k);
  const y = Math.min(...at.map((r) => r.y)) - blockOut(k);
  return {
    x,
    y,
    w: Math.max(...at.map((r) => r.x + r.w)) + blockOut(k) - x,
    h: Math.max(...at.map((r) => r.y + r.h)) + blockOut(k) - y,
  };
}
/**
 * Where the arrow into a block of shots should end: on its left side, level
 * with the script's centre.
 */
async function intoBlock(scriptID: string, ids: string[], k: number) {
  const b = await blockOf(ids, k);
  const s = await placeOf(scriptID);
  const y = Math.min(Math.max(s.y + s.h / 2, b.y), b.y + b.h);
  // Close: the same sums in another order.
  return { x: expect.closeTo(b.x, 3), y: expect.closeTo(y, 3) };
}
/** The block ring is where its shots are. */
async function blockAround(scriptID: string, ids: string[], k: number) {
  const ring = await page
    .locator(`.canvas-lineage > rect[data-ring="${scriptID}:shots"]`)
    .evaluate((el) => ({
      x: Number(el.getAttribute("x")),
      y: Number(el.getAttribute("y")),
      w: Number(el.getAttribute("width")),
      h: Number(el.getAttribute("height")),
    }));
  const want = await blockOf(ids, k);
  for (const side of ["x", "y", "w", "h"] as const)
    expect(ring[side], side).toBeCloseTo(want[side], 3);
}
/** Where the arrow into the 成片 card should end. */
async function intoFilm(id: string, k: number) {
  const f = await placeOf(id);
  return { x: f.x - out(k), y: f.y + f.h / 2 };
}
const toShots = () => lineEnd("s1", "s1:shots");
const toFilm = () => lineEnd("s1:shots", "f1");
const rings = () => page.locator(".canvas-lineage > rect");
/** A family ring sits just outside its card, wherever the card is now. */
const ringAround = async (id: string) => {
  const c = (await card(id).boundingBox())!;
  const r = (await page
    .locator(`.canvas-lineage > rect[data-ring="${id}"]`)
    .boundingBox())!;
  for (const gap of [
    c.x - r.x,
    c.y - r.y,
    r.x + r.width - c.x - c.width,
    r.y + r.height - c.y - c.height,
  ]) {
    expect(gap).toBeGreaterThan(1);
    expect(gap).toBeLessThan(8);
  }
};

test("the lines follow a card while it is dragged and resized, before it is let go", async () => {
  await reset(0.6);
  await press("s1");
  const was = await toShots();
  expect(was).toEqual(await intoBlock("s1", ["h1", "h2"], 0.6));
  expect(await toFilm()).toEqual(await intoFilm("f1", 0.6));
  const b = (await card("h1").boundingBox())!;
  await page.mouse.move(b.x + 48, b.y + 10);
  await page.mouse.down();
  // Pressing h1 selects it: the same script, the same lines.
  await page.mouse.move(b.x + 78, b.y + 100, { steps: 4 });
  const held = await toShots();
  expect(held).toEqual(await intoBlock("s1", ["h1", "h2"], 0.6));
  expect(held).not.toEqual(was);
  // The dragged shot is the selected card now: its outline inside the block's
  // ring, and the script has its ring again.
  await expect(rings()).toHaveCount(3);
  await blockAround("s1", ["h1", "h2"], 0.6);
  await ringAround("f1");
  await page.mouse.up();
  await expect.poll(toShots).toEqual(held);
  await page.keyboard.press("Control+z");
  await expect.poll(toShots).toEqual(was);

  // The 成片 card dragged: its arrow ends on it before it is let go.
  const f = (await card("f1").boundingBox())!;
  const before = await toFilm();
  await page.mouse.move(f.x + 48, f.y + 10);
  await page.mouse.down();
  await page.mouse.move(f.x + 68, f.y + 70, { steps: 4 });
  const film = await toFilm();
  expect(film).toEqual(await intoFilm("f1", 0.6));
  expect(film).not.toEqual(before);
  await page.mouse.up();
  await page.keyboard.press("Control+z");

  await press("h1");
  const grip = (await card("h1").locator('[data-handle="se"]').boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + 60, grip.y + 90, { steps: 4 });
  expect(await toShots()).toEqual(await intoBlock("s1", ["h1", "h2"], 0.6));
  // The ring grew with the shot.
  await blockAround("s1", ["h1", "h2"], 0.6);
  expect((await placeOf("h1")).h).toBeGreaterThan(560);
  await page.mouse.up();
});

/** The contrast of an element's stroke against the canvas. */
const contrast = (what: Locator) =>
  what.evaluate((path) => {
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

test("明, 暗 and forced colours: quiet at rest, lit ones stand out; before and after pictures", async () => {
  if (shots) mkdirSync(shots, { recursive: true });
  for (const mode of ["light", "dark"]) {
    await go("SetAppearance", mode);
    await reset(0.6);
    await callsSettled(page);
    await page.reload();
    await expect(card("s1")).toBeVisible();
    await page.waitForTimeout(500);
    if (shots) await page.screenshot({ path: `${shots}/${mode}-before.png` });
    const quiet = await contrast(pathOf("s1", "s1:shots"));
    await press("s1");
    await expect(rings()).toHaveCount(2);
    await page.waitForTimeout(500);
    if (shots) await page.screenshot({ path: `${shots}/${mode}-after.png` });
    const lit = await contrast(pathOf("s1", "s1:shots"));
    const link = await contrast(page.locator(".canvas-link line.is-reference"));
    expect(lit, mode).toBeGreaterThan(3);
    // Readable, and clearly fainter than a lit one and than a link.
    expect(quiet, mode).toBeGreaterThan(2);
    expect(quiet, mode).toBeLessThan(lit * 0.75);
    expect(quiet, mode).toBeLessThan(link * 0.75);
    // The other script's arrow stays quiet beside the lit ones.
    expect(await contrast(pathOf("s2", "s2:shots")), mode).toBeCloseTo(
      quiet,
      3,
    );
  }
  await page.emulateMedia({ forcedColors: "active" });
  // The lit arrow of s1 and the quiet one of s2.
  for (const [from, to] of [
    ["s1", "s1:shots"],
    ["s2", "s2:shots"],
  ]) {
    const colours = await pathOf(from, to).evaluate((path) => {
      const probe = document.createElement("span");
      probe.style.color = "CanvasText";
      document.body.append(probe);
      const want = getComputedStyle(probe).color;
      probe.remove();
      return [getComputedStyle(path).stroke, want];
    });
    expect(colours[0], from).toBe(colours[1]);
  }
  if (shots) await page.screenshot({ path: `${shots}/forced-after.png` });
  await page.emulateMedia({ forcedColors: null });
});

/** A script and one shot level with each other, far apart: a long level line. */
const level = (x = 780) => [
  script("s1", 0, 0),
  { ...shot("h1", "s1", 1, x, 0), h: 448 },
];
/**
 * What one drawn element paints in a strip of the screen: what changes when it
 * alone is hidden. In screen pixels: the rows touched, and the pixels.
 */
async function painted(
  what: Locator,
  clip: { x: number; y: number; width: number; height: number },
) {
  const take = async () => (await page.screenshot({ clip })).toString("base64");
  const on = await take();
  const hide = (display: string) =>
    what.evaluate((el, v) => ((el as SVGElement).style.display = v), display);
  await hide("none");
  const off = await take();
  await hide("");
  return page.evaluate(
    async ({ on, off, width }) => {
      const read = async (b64: string) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const g = document
          .createElement("canvas")
          .getContext("2d", { willReadFrequently: true })!;
        g.canvas.width = img.width;
        g.canvas.height = img.height;
        g.drawImage(img, 0, 0);
        return g.getImageData(0, 0, img.width, img.height);
      };
      const a = await read(on);
      const b = await read(off);
      const rows = new Set<number>();
      let pixels = 0;
      for (let i = 0; i < a.data.length; i += 4)
        if (Math.abs(a.data[i] - b.data[i]) > 30) {
          pixels++;
          rows.add(Math.floor(i / 4 / a.width));
        }
      const scale = a.width / width;
      return { rows: rows.size / scale, pixels: pixels / scale ** 2 };
    },
    { on, off, width: clip.width },
  );
}
/** A strip over the start of the line, clear of its ends. */
async function paintedLine() {
  const line = pathOf("s1", "s1:shots");
  const start = await line.evaluate((el) => {
    const path = el as SVGPathElement;
    const p = path.getPointAtLength(0);
    const m = path.getScreenCTM()!;
    return { x: m.a * p.x + m.e, y: m.d * p.y + m.f };
  });
  return painted(line, {
    x: Math.round(start.x) + 12,
    y: Math.round(start.y) - 10,
    width: 32,
    height: 20,
  });
}
/** A strip over the top edge of the block's ring. */
async function paintedRing() {
  const ring = page.locator('.canvas-lineage > rect[data-ring="s1:shots"]');
  const box = (await ring.boundingBox())!;
  return painted(ring, {
    x: Math.round(box.x) + 40,
    y: Math.round(box.y) - 6,
    width: 32,
    height: 12,
  });
}
async function paintedHead() {
  const head = page.locator(".canvas-lineage-head");
  const box = (await head.boundingBox())!;
  return painted(head, {
    x: Math.floor(box.x) - 3,
    y: Math.floor(box.y) - 3,
    width: Math.ceil(box.width) + 6,
    height: Math.ceil(box.height) + 6,
  });
}

test("at any zoom the dots, their spacing and the arrowhead keep their size on screen", async () => {
  for (const k of [0.15, 0.6, 2]) {
    // Nearer at 200%, to have the far end on screen.
    await reset(k, level(k > 1 ? 440 : 780));
    await expect(groups()).toHaveCount(1);
    if (k < 0.3) await expect(card("s1")).toHaveClass(/is-face/);
    const stroke = () =>
      pathOf("s1", "s1:shots").evaluate((el) => {
        const s = getComputedStyle(el);
        return {
          width: parseFloat(s.strokeWidth),
          gap: parseFloat(s.strokeDasharray.split(/[ ,]+/)[1]),
        };
      });
    // At rest: thinner dots at the same places, and still painted.
    await page.mouse.move(0, 0);
    await page.waitForTimeout(600);
    const rest = await stroke();
    expect(rest.width * k, `resting width at ${k}`).toBeCloseTo(2.5, 1);
    expect(rest.gap * k, `resting gap at ${k}`).toBeCloseTo(7, 1);
    expect(
      (await paintedLine()).rows,
      `resting at ${k}`,
    ).toBeGreaterThanOrEqual(1);
    await press("s1");
    await page.mouse.move(0, 0);
    await page.waitForTimeout(600);
    const css = await stroke();
    expect(css.width * k, `width at ${k}`).toBeCloseTo(3, 1);
    expect(css.gap * k, `gap at ${k}`).toBeCloseTo(7, 1);
    const line = (await paintedLine()).rows;
    expect(line, `line at ${k}`).toBeGreaterThanOrEqual(2);
    expect(line, `line at ${k}`).toBeLessThanOrEqual(5);
    const ring = (await paintedRing()).rows;
    expect(ring, `ring at ${k}`).toBeGreaterThanOrEqual(1);
    expect(ring, `ring at ${k}`).toBeLessThanOrEqual(4);
    expect((await paintedHead()).pixels, `head at ${k}`).toBeGreaterThan(1);
    // A ring is its stroke only: a fill would cover the canvas inside it.
    expect(
      await rings()
        .first()
        .evaluate((el) => {
          const s = getComputedStyle(el);
          const line = document.querySelector(".canvas-lineage-line")!;
          return [s.fill, s.stroke === getComputedStyle(line).stroke];
        }),
    ).toEqual(["none", true]);
    // 8 px, smaller only below the limit of its scale.
    const head = await page
      .locator(".canvas-lineage-head")
      .evaluate((el) => el.getBoundingClientRect().width);
    expect(head, `head at ${k}`).toBeCloseTo(Math.min(8, 8 * 2.4 * k), 0);
  }
});

test("a dragged group takes the lines of its members with it", async () => {
  await reset(0.5);
  await press("s2");
  await press("g1", true);
  const end = () => lineEnd("s2", "s2:shots");
  const was = await end();
  const box = (await card("g1").boundingBox())!;
  await page.mouse.move(box.x + box.width - 60, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 20, box.y - 30, { steps: 4 });
  const held = await end();
  expect(held).toEqual(await intoBlock("s2", ["h3", "h4"], 0.5));
  expect(held).not.toEqual(was);
  await blockAround("s2", ["h3", "h4"], 0.5);
  await page.mouse.up();
  await expect.poll(end).toEqual(held);
});

test("a cancelled drag puts the lines back; deleting the script takes them away", async () => {
  await reset(0.6);
  await press("s1");
  const was = await toShots();
  const box = (await card("h1").boundingBox())!;
  await page.mouse.move(box.x + 48, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + 90, box.y + 110, { steps: 4 });
  expect(await toShots()).not.toEqual(was);
  await page
    .locator(".canvas-stage")
    .dispatchEvent("pointercancel", { pointerId: 1, bubbles: true });
  await expect.poll(toShots).toEqual(was);
  await blockAround("s1", ["h1", "h2"], 0.6);
  await page.mouse.up();

  await press("s1");
  await page.keyboard.press("Delete");
  await expect(card("s1")).toHaveCount(0);
  // Its arrows go; the other script keeps its own.
  await expect.poll(lines).toEqual(SECOND);
  await expect(rings()).toHaveCount(0);
});

test("splitting again while the script is selected: the lines go on to the new shots", async () => {
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  const server = http.createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", async () => {
      const reply = (body: unknown) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.url!.endsWith("/models"))
        return reply({ data: [{ id: "qa-llm" }] });
      await held;
      const shot = { narration: "清晨的海边，风很轻。", visual: "海边" };
      reply({
        content: [
          {
            type: "text",
            text: JSON.stringify({ look: "暖色", shots: [shot, shot, shot] }),
          },
        ],
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  try {
    const port = (server.address() as { port: number }).port;
    await go("SaveConnection", {
      kind: "llm",
      name: "QA 语言模型",
      baseURL: `http://127.0.0.1:${port}/llm/v1`,
      model: "qa-llm",
      key: "qa-llm-key",
    });
    const cards = family().slice(0, 4);
    cards[0] = { ...cards[0], text: "清晨的海边，风很轻。".repeat(3) };
    await reset(1, cards);
    await press("s1");
    await card("s1").getByRole("button", { name: "更多" }).click();
    await page.getByRole("menuitem", { name: "重新拆镜头" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "拆成镜头" })
      .click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // While it runs the shots that are there keep their lines.
    expect(await lines()).toEqual(FIRST);
    release();
    await expect(card("h1")).toHaveCount(0, { timeout: 25000 });
    // Three new shots: the same two arrows at once.
    await expect.poll(lines).toEqual(FIRST);
    await press("s1");
    // Lit again, with the block's ring and the 成片 card's.
    await expect.poll(litLines).toEqual(FIRST);
    await expect(rings()).toHaveCount(2);
  } finally {
    release();
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

/** A split as the program lays it out: rows of four, the 成片 card after the first. */
const split = (filmAt = { x: 1924, y: 0 }, down = 0) => [
  script("s1", 0, 0),
  ...[0, 1, 2, 3, 4, 5].map((i) => ({
    ...shot(
      `h${i + 1}`,
      "s1",
      i + 1,
      436 + (i % 4) * 364,
      Math.floor(i / 4) * 624 + (i === 1 ? down : 0),
    ),
    h: 600,
  })),
  film("f1", "s1", filmAt.x, filmAt.y),
];

const picture = (x: number, y: number) => ({
  id: "i1",
  kind: "image",
  x,
  y,
  w: 280,
  h: 210,
  assetID,
});
/** The six-shot split with a picture that is no part of it. */
const withPicture = (x: number, y: number) => [...split(), picture(x, y)];
const BLOCK = ["s1:shots>f1", "s1>s1:shots"];
const EACH = ["h4>f1", "s1>h1"];

test("a picture carried among the shots: a ring each, at once; carried out, the block's again", async () => {
  await reset(0.36, withPicture(1190, 1300));
  await press("s1");
  await press("i1", true);
  expect(await lines()).toEqual(BLOCK);
  await expect(rings()).toHaveCount(2);
  const b = (await card("i1").boundingBox())!;
  await page.mouse.move(b.x + 48, b.y + 10);
  await page.mouse.down();
  // Up into the empty half of the second row, before it is let go.
  await page.mouse.move(b.x + 48, b.y - 184, { steps: 6 });
  await expect.poll(lines).toEqual(EACH);
  await expect(rings()).toHaveCount(7);
  await page.mouse.move(b.x + 48, b.y + 10, { steps: 6 });
  await expect.poll(lines).toEqual(BLOCK);
  await expect(rings()).toHaveCount(2);
  await page.mouse.move(b.x + 48, b.y - 184, { steps: 6 });
  await page.mouse.up();
  await expect.poll(lines).toEqual(EACH);
  await expect(rings()).toHaveCount(7);
  await page.keyboard.press("Control+z");
  await expect.poll(lines).toEqual(BLOCK);
});

test("six shots in two rows: the pictures", async () => {
  if (shots) mkdirSync(shots, { recursive: true });
  const take = async (
    name: string,
    k: number,
    cards: Card[] = split(),
    count = 2,
  ) => {
    await reset(k, cards);
    await expect(groups()).toHaveCount(2);
    await expect(rings()).toHaveCount(0);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(600);
    if (shots) await page.screenshot({ path: `${shots}/${name}-rest.png` });
    await press("s1");
    await expect(groups()).toHaveCount(2);
    // The block's ring and the 成片 card's; with a card among the shots, one
    // per shot.
    await expect(rings()).toHaveCount(count);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(600);
    if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
  };
  for (const mode of ["light", "dark"]) {
    await go("SetAppearance", mode);
    await callsSettled(page);
    await page.reload();
    await take(`${mode}-six-100`, 1);
    await take(`${mode}-six-fit`, 0.45);
    await take(`${mode}-shot-dragged-down`, 0.45, split(undefined, 200));
    await take(`${mode}-film-below`, 0.36, split({ x: 1000, y: 1360 }));
    await take(`${mode}-picture-among`, 0.45, withPicture(1200, 760), 7);
  }
  await page.emulateMedia({ forcedColors: "active" });
  await take("forced-six-100", 1);
  await take("forced-six-fit", 0.45);
  await take("forced-picture-among", 0.45, withPicture(1200, 760), 7);
  await page.emulateMedia({ forcedColors: null });
});

test("thirty shots, eight rows: short level arrows; the pictures", async () => {
  const thirty = [
    script("s1", 0, 0),
    ...Array.from({ length: 30 }, (_, i) => ({
      ...shot(
        `h${i + 1}`,
        "s1",
        i + 1,
        436 + (i % 4) * 364,
        Math.floor(i / 4) * 624,
      ),
      h: 600,
    })),
    film("f1", "s1", 1924, 0),
  ];
  for (const mode of ["light", "dark"]) {
    await go("SetAppearance", mode);
    await callsSettled(page);
    await page.reload();
    for (const [name, k] of [
      ["100", 1],
      ["fit", 0.15],
    ] as const) {
      await reset(k, thirty);
      await press("s1");
      await expect(groups()).toHaveCount(2);
      await expect(rings()).toHaveCount(2);
      // Level: it ends at the height it starts from.
      const d = (await pathOf("s1", "s1:shots").getAttribute("d"))!
        .match(/-?[\d.]+/g)!
        .map(Number);
      expect(d[d.length - 1]).toBeCloseTo(d[1], 3);
      await page.mouse.move(0, 0);
      await page.waitForTimeout(600);
      if (shots)
        await page.screenshot({ path: `${shots}/${mode}-thirty-${name}.png` });
    }
  }
});

test("150 shots: two arrows a script, redrawn at once when a card moves", async () => {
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
  // Two arrows a script at rest, and no ring.
  await expect(groups()).toHaveCount(10);
  await expect(rings()).toHaveCount(0);
  await page.locator(".canvas-stage").focus();
  await page.keyboard.press("Control+a");
  // Every card is selected: all lit, and each block has its ring.
  await expect(rings()).toHaveCount(5);
  await expect(page.locator(".canvas-lineage > g[data-lit]")).toHaveCount(10);
  const ms = await card("s0").evaluate(async (el) => {
    const s = (el as HTMLElement).style;
    const d = () =>
      document
        .querySelector('[data-from="s0"] .canvas-lineage-line')
        ?.getAttribute("d");
    const was = d();
    const at = performance.now();
    s.transform = "translate(10px, 20px)";
    // The observer has run by the end of the task.
    await new Promise((r) => queueMicrotask(() => r(null)));
    const took = performance.now() - at;
    const moved = d() !== was;
    s.transform = "translate(0px, 0px)";
    return moved ? took : -1;
  });
  console.log(`redraw of the lineage of 160 cards: ${ms.toFixed(1)} ms`);
  // Redrawn within the same task (the time is only logged: a shared machine).
  expect(ms).toBeGreaterThanOrEqual(0);
  expect(problems).toEqual([]);
});
