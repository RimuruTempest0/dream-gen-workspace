// 画布 desktop QA (0.9.18): 出图卡片, 视频卡片 and 音频卡片 on the canvas: every
// way of adding and linking them, the composer, copy, group, undo, reload, and
// the send flow (the confirmation, the request id saved before the call, the
// results, what did not come). No service is called: the send flow stands in for
// a driver with window.__genQA (a program built for QA only), so nothing is paid.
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
import { COMPOSER_REST } from "../src/canvas/gen";
import { addPicture } from "./picture-menu";
import { motionSettled } from "./settle";

test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const shots = process.env.CANVAS_SHOTS;
let browser: Browser, page: Page;
let canvasID = "";
let assets: { id: string }[] = [];
const problems: string[] = [];

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
async function shot(name: string) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(shots, `gen-${name}.png`) });
}

type StoredCard = {
  id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
  prompt?: string;
  count?: number;
  ratio?: string;
  seconds?: number;
  voice?: string;
  candidates?: string[];
  chosen?: string;
  requests?: string[];
  assetID?: string;
  missed?: number;
  clipRequests?: string[];
};
type Stored = {
  cards: StoredCard[];
  links: { from: string; to: string; role: string }[];
};
const stored = () => go<Stored>("GetCanvas", canvasID);
const saved = () =>
  expect(page.locator(".canvas-status")).toHaveAttribute(
    "data-save-state",
    "saved",
    {
      timeout: 8000,
    },
  );
const kinds = async () => {
  await saved();
  return (await stored()).cards.map((c) => c.kind);
};
const links = async () => {
  await saved();
  return (await stored()).links.map((l) => `${l.from}>${l.to}:${l.role}`);
};
const stage = () => page.locator(".canvas-stage");
const cards = () => page.locator(".canvas-card");
const card = (id: string) => page.locator(`[data-card="${id}"]`);
const kindCard = (kind: string) => page.locator(`.canvas-card.is-${kind}`);
const handle = (id: string) => card(id).locator("[data-link-handle]");
const composer = () => page.locator(".canvas-composer");
const prompt = () => composer().locator("textarea");
const cost = () => composer().locator("[data-gen-cost]");
const send = () => composer().locator(".canvas-composer-send");
const toolbar = () => page.locator(".canvas-toolbar");
const tool = (name: string) =>
  toolbar().getByRole("button", { name, exact: true });
const menu = () => page.locator(".canvas-menu");
const items = () => menu().getByRole("menuitem");
const item = (name: string) =>
  menu().getByRole("menuitem", { name, exact: true });
const bar = () => page.locator(".canvas-selection-bar");
const notice = () => page.locator(".ant-notification-notice");
const confirm = () => page.locator(".ant-modal-confirm");

const image = (id: string, i: number, x: number, y: number) => ({
  id,
  kind: "image",
  x,
  y,
  w: 160,
  h: 120,
  assetID: assets[i].id,
});
const script = (id: string, x: number, y: number, text: string) => ({
  id,
  kind: "script",
  x,
  y,
  w: 240,
  h: 283,
  text,
});
const gen = (
  id: string,
  kind: "imagegen" | "videogen" | "audiogen",
  x: number,
  y: number,
  more: object = {},
) => ({
  id,
  kind,
  x,
  y,
  w: kind === "audiogen" ? 340 : 320,
  h: kind === "audiogen" ? 150 : 300,
  ...more,
});

/** The canvas with these cards and links, opened afresh. */
async function reset(
  opts: {
    cards?: unknown[];
    links?: unknown[];
    k?: number;
    x?: number;
    y?: number;
  } = {},
) {
  await page.goto("http://wails.localhost/#/canvas");
  await expect(stage()).toHaveCount(0);
  await page.waitForTimeout(300);
  const base = await go<Record<string, unknown>>("GetCanvas", canvasID);
  await go("SaveCanvas", {
    ...base,
    generations: [],
    links: (opts.links ?? []).map((l, i) => ({
      id: `l${i}`,
      ...(l as object),
    })),
    viewport: { x: opts.x ?? 40, y: opts.y ?? 70, k: opts.k ?? 1 },
    cards: opts.cards ?? [],
  });
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(stage()).toBeVisible();
  await expect(cards()).toHaveCount(opts.cards?.length ?? 0);
}

const middle = async (locator: ReturnType<typeof card>) => {
  const b = (await locator.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
async function spot(x: number, y: number) {
  const r = (await stage().boundingBox())!;
  return { x: r.x + x, y: r.y + y };
}
async function drag(from: string, to: { x: number; y: number }) {
  await page.mouse.move(2, 2);
  await card(from).hover({ position: { x: 20, y: 20 } });
  const h = await middle(handle(from));
  await page.mouse.move(h.x, h.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
}
/** Selects one card by a press on its title row. */
async function pick(id: string) {
  await card(id).click({ position: { x: 14, y: 10 } });
  await expect(card(id)).toHaveClass(/is-selected/);
}

/** From now on, the name and element of every animation that starts is noted. */
const listen = () =>
  page.evaluate(() => {
    const w = window as unknown as Record<string, any>;
    w.__anims = [];
    w.__glides = 0;
    if (w.__genListening) return;
    w.__genListening = true;
    document.addEventListener(
      "animationstart",
      (e) =>
        w.__anims.push(
          `${e.animationName} ${(e.target as Element).getAttribute("class")}`,
        ),
      true,
    );
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, ...args) {
      if (this.classList.contains("canvas-composer")) w.__glides++;
      return animate.apply(this, args);
    };
  });
const animations = (name: string) =>
  page.evaluate(
    (name) =>
      ((window as unknown as Record<string, any>).__anims as string[]).filter(
        (a) => a.startsWith(`${name} `),
      ),
    name,
  );
const glides = () =>
  page.evaluate(
    () => (window as unknown as Record<string, any>).__glides as number,
  );

/**
 * Stands in for the three drivers' calls: the plan is fixed, each request sent
 * is noted with the canvas as the program held it then, and the answers are
 * what the test sets in window.__qa.answers (none: still being made). With
 * window.__qa.hold set, plans wait until window.__qa.holds are called. What is
 * released and recovered is noted too.
 */
async function fakeDrivers(
  options: { startFails?: boolean; blocked?: string } = {},
) {
  await page.evaluate(
    ({ startFails, blocked }) => {
      const w = window as unknown as Record<string, any>;
      w.__qa = {
        started: [] as unknown[],
        answers: {} as object,
        released: [] as unknown[],
        recovered: [] as string[],
        holds: [] as (() => void)[],
        hold: false,
      };
      const driver = {
        plan: async () => {
          if (w.__qa.hold)
            await new Promise<void>((go) => w.__qa.holds.push(go));
          return {
            ok: !blocked,
            blocked,
            summary: ["生成 1 张图片", "线路 QA · model-x", "约 ¥0.32"],
            cost: "约 ¥0.32",
            token: "qa-token",
            repeat: !!w.__qa.repeat,
          };
        },
        release: async (canvas: string, _card: unknown, requestID: string) => {
          w.__qa.released.push({
            requestID,
            started: w.__qa.started.length,
            stored: await w.go.main.App.GetCanvas(canvas),
          });
        },
        recover: async (_canvas: string, _card: unknown, requestID: string) => {
          w.__qa.recovered.push(requestID);
        },
        start: async (
          canvas: string,
          _card: unknown,
          requestID: string,
          plan: { token: string },
        ) => {
          if (startFails) throw new Error("线路拒绝了这次请求");
          w.__qa.started.push({
            requestID,
            token: plan.token,
            stored: await w.go.main.App.GetCanvas(canvas),
          });
        },
        states: async (ids: string[]) =>
          ids.map((requestID) => ({
            requestID,
            state: "waiting",
            results: [],
            startedAt: new Date().toISOString(),
            ...w.__qa.answers[requestID],
          })),
      };
      w.__genQA = { imagegen: driver, videogen: driver, audiogen: driver };
    },
    { startFails: !!options.startFails, blocked: options.blocked ?? "" },
  );
}
/** The answer for a request, and the event that makes the page look. */
async function answer(requestID: string, value: object) {
  await page.evaluate(
    ({ requestID, value }) => {
      const w = window as unknown as Record<string, any>;
      w.__qa.answers[requestID] = value;
      w.runtime.EventsEmit("tasks:changed");
    },
    { requestID, value },
  );
}
const qa = <T>(key: string) =>
  page.evaluate(
    (key) => (window as unknown as Record<string, any>).__qa[key],
    key,
  ) as Promise<T>;
const started = () =>
  page.evaluate(
    () =>
      (window as unknown as Record<string, any>).__qa.started as {
        requestID: string;
        token: string;
        stored: Stored;
      }[],
  );

test.beforeAll(async () => {
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts()[0].pages()[0];
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("ResetDesktopQA");
  await go("SetOnboardingQA", "auto-off", 0, []);
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "light");
  await page.goto("http://wails.localhost/");
  await page.waitForFunction(() => !!window.go?.main?.App);
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("console", (m) => {
    if (m.text().startsWith("You are trying to use a blocker on a POP")) return;
    if (m.type() === "error" || m.type() === "warning") problems.push(m.text());
  });
  assets = await page.evaluate(async () => {
    const out: { id: string }[] = [];
    // 4:3, 3:4, 4:3, 4:3, 1:1: the card takes the shape of what it shows.
    const sizes = [
      [400, 300],
      [300, 400],
      [400, 300],
      [400, 300],
      [360, 360],
      // 9:16, what a new canvas asks for.
      [270, 480],
    ];
    for (let i = 0; i < sizes.length; i++) {
      const [w, h] = sizes[i];
      const c = new OffscreenCanvas(w, h);
      const g = c.getContext("2d")!;
      g.fillStyle = `hsl(${((i + 1) * 71) % 360} 45% 45%)`;
      g.fillRect(0, 0, w, h);
      g.fillStyle = "#f4efe4";
      g.beginPath();
      g.arc(w / 2, h / 2, Math.min(w, h) / 4, 0, Math.PI * 2);
      g.fill();
      const blob = await c.convertToBlob({ type: "image/png" });
      const b64: string = await new Promise((r) => {
        const fr = new FileReader();
        fr.onload = () => r(String(fr.result).split(",")[1]);
        fr.readAsDataURL(blob);
      });
      const asset = await window.go!.main!.App!.ImportImage(
        `gen-${i + 1}.png`,
        b64,
      );
      out.push({ id: (asset as { id: string }).id });
    }
    return out;
  });
  canvasID = (await go<{ id: string }>("CreateCanvas", "生成卡片 QA")).id;
});

test.afterAll(async () => {
  await page.goto("http://wails.localhost/").catch(() => {});
  await go("DeleteCanvas", canvasID).catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await go("ResetDesktopQA").catch(() => {});
  await page.reload().catch(() => {});
  await browser?.close();
  expect(problems).toEqual([]);
});

test("added from the empty canvas, the toolbar and the menu, with the composer open", async () => {
  await reset();
  await shot("light-empty");
  await page
    .locator(".canvas-blank")
    .getByRole("button", { name: "图片生成" })
    .click();
  await expect(kindCard("imagegen")).toHaveCount(1);
  await expect(kindCard("imagegen")).toHaveAccessibleName("出图卡片 1, 已选中");
  await expect(composer()).toHaveCount(1);
  await expect(prompt()).toBeFocused();
  await expect(prompt()).toHaveAccessibleName("画面提示词");
  await expect(cost()).toHaveText("");
  await expect(send()).toHaveAttribute("aria-disabled", "true");
  await expect(send()).toHaveAccessibleDescription(
    "先写下提示词，或连一张有内容的文字稿",
  );
  await shot("light-new-card");

  await tool("视频生成").click();
  await expect(kindCard("videogen")).toHaveCount(1);
  await expect(prompt()).toHaveAccessibleName("视频提示词");
  await expect(prompt()).toBeFocused();

  // The right-click menu.
  const p = await spot(120, 560);
  await page.mouse.click(p.x, p.y, { button: "right" });
  await expect(items()).toHaveText([
    "添加文字稿",
    "图片生成",
    "视频生成",
    "音频生成",
    "从作品添加",
    "导入本机图片",
    "一次生成多张 写一段画面描述，一次出几张图。",
    "新建分组",
  ]);
  await shot("light-add-menu");
  await item("音频生成").click();
  await expect(kindCard("audiogen")).toHaveCount(1);
  await expect(prompt()).toBeFocused();
  await expect(prompt()).toHaveAccessibleName("朗读文字");
  expect(await kinds()).toEqual(["imagegen", "videogen", "audiogen"]);
  // Escape leaves the composer for its card, which stays selected.
  await page.keyboard.press("Escape");
  await expect(kindCard("audiogen")).toBeFocused();
  await expect(kindCard("audiogen")).toHaveClass(/is-selected/);
  await expect(composer()).toHaveCount(1);
  // Enter on the card goes back into the prompt.
  await page.keyboard.press("Enter");
  await expect(prompt()).toBeFocused();
});

test("the prompt is saved, one undo step a session; the options and what the send says", async () => {
  await reset({ cards: [gen("a", "imagegen", 200, 0)] });
  // A driver that cannot send: its reason is the cost line.
  await fakeDrivers({ blocked: "还没有可用的图片模型" });
  await pick("a");
  await prompt().click();
  await page.keyboard.type("一只在海边的白猫");
  await saved();
  expect((await stored()).cards[0].prompt).toBe("一只在海边的白猫");
  await expect(cost()).toHaveText("还没有可用的图片模型");
  await expect(send()).toHaveAccessibleName("生成 1 张图片…");
  await expect(send()).toHaveAttribute("aria-disabled", "true");
  await send().click({ force: true });
  await expect(confirm()).toHaveCount(0);
  await shot("light-composer-blocked");

  await composer().locator(".canvas-composer-count").click();
  await page.getByTitle("3 张").click();
  await composer().locator(".canvas-composer-ratio").click();
  await page.getByTitle("方形 1:1").click();
  await expect(send()).toHaveAccessibleName("生成 3 张图片…");
  await saved();
  expect((await stored()).cards[0]).toMatchObject({ count: 3, ratio: "1:1" });

  await tool("撤销").click();
  await tool("撤销").click();
  await tool("撤销").click();
  await saved();
  const back = (await stored()).cards[0];
  expect(back.prompt).toBeUndefined();
  expect(back.count).toBeUndefined();
  expect(back.ratio).toBeUndefined();
  await expect(prompt()).toHaveValue("");
  await tool("重做").click();
  await expect(prompt()).toHaveValue("一只在海边的白猫");

  // Delete in the prompt deletes text, not the card.
  await prompt().click();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  await expect(prompt()).toHaveValue("");
  await expect(cards()).toHaveCount(1);
});

test("a video card's box takes a long prompt: it scrolls in the height it has, up to 6000 characters", async () => {
  const lines = "A paper boat floats down a gutter in the rain.\n";
  const long = lines.repeat(200).slice(0, 5000);
  await reset({
    cards: [gen("v", "videogen", 200, 0, { prompt: "line\n".repeat(8) })],
  });
  await fakeDrivers();
  await pick("v");
  const size = () =>
    prompt().evaluate((el: HTMLTextAreaElement) => ({
      shown: el.clientHeight,
      all: el.scrollHeight,
    }));
  // Its tallest, with a few lines.
  const short = await size();
  await prompt().fill(long);
  await expect(prompt()).toHaveValue(long);
  const full = await size();
  expect(full.shown).toBe(short.shown);
  expect(full.all).toBeGreaterThan(full.shown * 4);
  // It scrolls, to the last line and back.
  await prompt().hover();
  await prompt().evaluate((el) => (el.scrollTop = 0));
  await page.mouse.wheel(0, 400);
  await expect
    .poll(() => prompt().evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0);
  await saved();
  const kept = (await stored()).cards[0];
  expect(kept.prompt).toBe(long);
  expect(kept).toMatchObject({ w: 320, h: 300 });
  await shot("light-composer-long-prompt");

  // 6000 characters are taken, by the box and by the program; no more.
  await prompt().fill("y".repeat(6001));
  await expect(prompt()).toHaveValue("y".repeat(6000));
  await expect(composer().locator(".canvas-composer-count-left")).toContainText(
    "6000/6000",
  );
  await saved();
  expect((await stored()).cards[0].prompt).toHaveLength(6000);
});

test("linked by the handle, by letting go on blank, by Alt-drop, by the bar; refusals in words", async () => {
  await reset({
    cards: [
      image("i1", 0, 0, 0),
      script("s", 0, 160, "海边的清晨。"),
      gen("a", "imagegen", 300, 0),
      gen("b", "imagegen", 660, 0),
      gen("u", "audiogen", 300, 340),
    ],
  });
  await drag("i1", await middle(card("a")));
  await expect(page.locator(".canvas-connect-tail")).toHaveText(
    "松开：连到这张卡片",
  );
  await shot("light-drag-into");
  await page.mouse.up();
  await drag("a", await middle(card("b")));
  await page.mouse.up();
  expect(await links()).toEqual(["i1>a:input", "a>b:input"]);
  // Round in a circle, and a card that cannot take it.
  await drag("b", await middle(card("a")));
  await expect(page.locator(".canvas-connect-tail")).toHaveText(
    "会连成一圈，不能这样连",
  );
  await page.mouse.up();
  await drag("i1", await middle(card("u")));
  await expect(page.locator(".canvas-connect-tail")).toHaveText(
    "这种卡片接不了它",
  );
  await page.mouse.up();
  await expect(notice().last()).toContainText("接不了它");
  expect(await links()).toEqual(["i1>a:input", "a>b:input"]);

  // Alt-drop of the 文字稿 on the 音频卡片.
  const from = await middle(card("s"));
  const to = await middle(card("u"));
  await page.mouse.move(from.x, from.y);
  await page.keyboard.down("Alt");
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await expect(page.locator(".canvas-link-hint")).toContainText("连到这张卡片");
  await page.mouse.up();
  await page.keyboard.up("Alt");
  expect(await links()).toContain("s>u:input");

  // Two selected cards: the bar.
  await pick("s");
  await card("b").click({
    modifiers: ["Shift"],
    position: { x: 14, y: 10 },
  });
  await bar().getByRole("button", { name: "连到这张卡片" }).click();
  expect(await links()).toContain("s>b:input");

  // Let go on blank from the picture: a new linked card, one undo step.
  await reset({ cards: [image("i1", 0, 0, 0)] });
  await drag("i1", await spot(520, 120));
  await page.mouse.up();
  await expect(items()).toHaveText(["添加文字稿", "图片生成", "视频生成"]);
  await item("视频生成").click();
  await expect(kindCard("videogen")).toHaveCount(1);
  await expect(prompt()).toBeFocused();
  const made = await links();
  expect(made).toHaveLength(1);
  expect(made[0]).toMatch(/^i1>.+:input$/);
  await tool("撤销").click();
  await expect(cards()).toHaveCount(1);
  expect(await links()).toEqual([]);

  // Selected pictures go along with a card added from the toolbar.
  await reset({ cards: [image("i1", 0, 0, 0), image("i2", 1, 0, 160)] });
  await card("i1").click();
  await card("i2").click({ modifiers: ["Shift"] });
  await addPicture(page, "图片生成");
  await expect(kindCard("imagegen")).toHaveCount(1);
  expect((await links()).map((l) => l.split(">")[0])).toEqual(["i1", "i2"]);
});

test("the composer's references: numbered, @, taken off, and added from the window", async () => {
  await reset({
    cards: [
      image("i1", 0, 0, 0),
      image("i2", 1, 0, 160),
      script("s", 0, 320, "清晨的海。"),
      gen("a", "videogen", 320, 0),
    ],
    links: [
      { from: "i1", to: "a", role: "input" },
      { from: "s", to: "a", role: "input" },
    ],
    y: 40,
  });
  await pick("a");
  const refs = composer().getByRole("list", { name: "参考" });
  await expect(refs.locator('[data-ref="picture"]')).toHaveCount(1);
  await expect(refs.locator('[data-ref="text"]')).toHaveCount(1);
  await expect(refs.locator('[data-ref="text"]')).toHaveAttribute(
    "title",
    "清晨的海。",
  );
  // "＋": only what the card accepts, and not what is linked already.
  await composer().getByRole("button", { name: "添加参考" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("画布上的卡片");
  await expect(dialog.locator("[data-pick-list=canvas] button")).toHaveCount(2);
  const linked = dialog.locator("[data-pick-list=texts] button");
  await expect(linked).toBeDisabled();
  // As on a picture: no box to tick, the words dimmed, why at full strength.
  await expect(linked.locator(".canvas-pick-box")).toHaveCSS(
    "visibility",
    "hidden",
  );
  await expect(linked).toHaveCSS("opacity", "1");
  await expect(linked.locator("strong")).toHaveCSS("opacity", "0.55");
  await expect(linked.locator("small")).toHaveCSS("opacity", "1");
  await shot("light-add-reference");
  await dialog.locator("[data-pick-list=canvas] button").nth(1).click();
  // Ticked, with the keyboard on it: its ring and the focus are both seen.
  const tile = dialog.locator("[data-pick-list=canvas] button").nth(1);
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(tile).toBeFocused();
  await expect(tile).toHaveCSS("outline-style", "solid");
  await expect(tile).not.toHaveCSS("box-shadow", "none");
  await shot("light-add-picked");
  await dialog.locator("[data-pick-confirm]").click();
  await expect(refs.locator('[data-ref="picture"]')).toHaveCount(2);
  expect(await links()).toEqual(["i1>a:input", "s>a:input", "i2>a:input"]);
  // The one just added is marked; the × stays out of sight until pointed at.
  await expect(refs.locator(".canvas-ref.is-new")).toHaveCount(1);
  const cross = composer().getByRole("button", { name: "去掉参考 2" });
  await page.mouse.move(2, 2);
  await expect(cross).toHaveCSS("opacity", "0");
  await refs.locator('[data-ref="picture"]').nth(1).hover();
  await expect(cross).toHaveCSS("opacity", "1");
  await expect(refs.locator(".canvas-ref.is-new")).toHaveCSS(
    "animation-duration",
    "0.9s",
  );

  await prompt().click();
  await page.keyboard.type("猫跑向 @");
  const list = composer().getByRole("listbox", { name: "引用参考图" });
  await expect(list.getByRole("option")).toHaveText(["参考图 1", "参考图 2"]);
  await shot("light-mention");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(prompt()).toHaveValue("猫跑向 @2");
  // A portrait picture does not stretch its tile.
  for (const tile of await refs.locator('[data-ref="picture"]').all())
    expect((await tile.boundingBox())!.height).toBeCloseTo(44, 0);
  await expect(list).toHaveCount(0);
  await expect(prompt()).toBeFocused();

  await composer().getByRole("button", { name: "去掉参考 1" }).click();
  expect(await links()).toEqual(["s>a:input", "i2>a:input"]);
  await tool("撤销").click();
  expect(await links()).toEqual(["i1>a:input", "s>a:input", "i2>a:input"]);
  await shot("light-references");
});

test("move, resize, copy, group, minimap, the simple face, delete, reload unchanged", async () => {
  await reset({
    cards: [
      gen("a", "imagegen", 0, 0, {
        prompt: "海边",
        count: 2,
        candidates: [assets[0].id],
        h: 276,
      }),
      gen("v", "videogen", 360, 0, { prompt: "推近" }),
      gen("u", "audiogen", 720, 0),
    ],
  });
  await expect(page.locator(".canvas-minimap-card")).toHaveCount(3);
  await pick("a");
  const before = (await card("a").boundingBox())!;
  await page.mouse.move(before.x + 60, before.y + 12);
  await page.mouse.down();
  await page.mouse.move(before.x + 90, before.y + 52, { steps: 5 });
  // Out of sight while the card is dragged.
  await expect(composer()).toHaveClass(/is-out-of-sight/);
  await page.mouse.up();
  await expect(composer()).not.toHaveClass(/is-out-of-sight/);
  const se = (await card("a").locator("[data-handle=se]").boundingBox())!;
  await page.mouse.move(se.x + se.width / 2, se.y + se.height / 2);
  await page.mouse.down();
  await page.mouse.move(se.x + 60, se.y + 50, { steps: 5 });
  await page.mouse.up();
  await saved();
  const sized = (await stored()).cards[0];
  expect(sized.w).toBeGreaterThan(330);
  expect(sized.h / sized.w).toBeCloseTo(276 / 320, 2);

  // (The stage has the keys after a press on a card.)
  await page.keyboard.press("Control+c");
  // The mark that says "cards copied here" is on the system clipboard now.
  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await navigator.clipboard.readText()).startsWith(
          "[imageworkbench-canvas-v1]",
        ),
      ),
    )
    .toBe(true);
  await page.keyboard.press("Control+v");
  await expect(cards()).toHaveCount(4);
  await saved();
  const copy = (await stored()).cards[3];
  expect(copy).toMatchObject({ kind: "imagegen", prompt: "海边", count: 2 });
  expect(copy.candidates).toBeUndefined();
  await page.keyboard.press("Delete");
  await expect(cards()).toHaveCount(3);

  await page.keyboard.press("Control+a");
  await tool("新建分组").click();
  await expect(cards()).toHaveCount(4);
  await page.keyboard.press("Escape");
  await saved();
  const whole = await stored();
  await page.reload();
  await expect(cards()).toHaveCount(4);
  await page.waitForTimeout(800);
  expect((await stored()).cards).toEqual(whole.cards);
  await shot("light-three-cards");

  // Zoomed out: the simple face; a picture stays the picture.
  await reset({ cards: whole.cards, k: 0.4 });
  await expect(card("v")).toHaveAttribute("data-face", "overview");
  await expect(card("v")).toContainText("视频卡片");
  await expect(card("v")).toContainText("推近");
  await expect(card("a").locator("img")).toHaveCount(1);
  await shot("light-faces");
});

test("a press that moves nothing keeps the composer; a drag puts it out of sight", async () => {
  await reset({ cards: [gen("a", "imagegen", 0, 0, { prompt: "海边" })] });
  await pick("a");
  await expect(composer()).toBeVisible();
  const held = async () => {
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    await expect(composer()).not.toHaveClass(/is-out-of-sight/);
    await expect(composer()).toBeVisible();
  };
  const box = (await card("a").boundingBox())!;
  const title = { x: box.x + 60, y: box.y + 12 };
  for (const at of [
    title,
    await middle(card("a").locator("[data-handle=se]")),
  ]) {
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await held();
    await page.mouse.move(at.x + 1, at.y + 1);
    await held();
    await page.mouse.up();
    await held();
  }
  await page.mouse.move(title.x, title.y);
  await page.mouse.down();
  await page.mouse.move(title.x + 30, title.y + 30, { steps: 5 });
  await expect(composer()).toHaveClass(/is-out-of-sight/);
  await page.mouse.up();
  await expect(composer()).not.toHaveClass(/is-out-of-sight/);
});

test("with reduced motion a press does not move an icon, and the ring that says where keeps its time", async () => {
  try {
    for (const [reducedMotion, scale, arrive] of [
      ["no-preference", "0.9", 640],
      ["reduce", "none", 120],
    ] as const) {
      // (Set before the canvas is opened: the app draws itself anew the first
      // time motion is switched off.)
      await page.emulateMedia({ reducedMotion });
      await reset({
        cards: [image("i1", 0, 0, 0), gen("a", "imagegen", 320, 0)],
        links: [{ from: "i1", to: "a", role: "input" }],
      });
      await pick("a");
      const cross = composer().getByRole("button", { name: "去掉参考 1" });
      await composer().locator('[data-ref="picture"]').hover();
      await cross.hover();
      await page.mouse.down();
      await expect(cross.locator(".anticon")).toHaveCSS("scale", scale);
      // (Let go elsewhere: nothing is taken off.)
      await page.mouse.move(2, 2);
      await page.mouse.up();
      // It is colour alone: not one of the times that are shortened.
      expect(
        await page.evaluate(() => {
          const s = getComputedStyle(document.documentElement);
          // (The built stylesheet writes 120ms as .12s.)
          return ["--motion-mark", "--motion-arrive"].map((name) => {
            const v = s.getPropertyValue(name).trim();
            return Math.round(parseFloat(v) * (v.endsWith("ms") ? 1 : 1000));
          });
        }),
      ).toEqual([900, arrive]);
    }
  } finally {
    await page.emulateMedia({ reducedMotion: null });
  }
});

test("a press that selects a card shows nothing beside it until it is let go", async () => {
  await reset({
    cards: [
      gen("a", "imagegen", 0, 0, { prompt: "海边" }),
      gen("b", "imagegen", 420, 0, { prompt: "山" }),
    ],
  });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  // The strongest the composer or the bar is drawn, in any frame from now on.
  const watch = () =>
    page.evaluate(() => {
      const w = window as unknown as { __seen: number; __frame: number };
      cancelAnimationFrame(w.__frame);
      w.__seen = 0;
      const look = () => {
        for (const el of document.querySelectorAll(
          ".canvas-composer:not(.is-leaving), .canvas-selection-bar",
        )) {
          const s = getComputedStyle(el);
          if (s.visibility !== "hidden")
            w.__seen = Math.max(w.__seen, Number(s.opacity));
        }
        w.__frame = requestAnimationFrame(look);
      };
      look();
    });
  const seen = () =>
    page.evaluate(() => (window as unknown as { __seen: number }).__seen);
  const title = async (id: string) => {
    const b = (await card(id).boundingBox())!;
    return { x: b.x + 60, y: b.y + 12 };
  };
  try {
    // Pressed and dragged at once.
    let at = await title("a");
    await watch();
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + 30, at.y + 30, { steps: 3 });
    await page.waitForTimeout(300);
    expect(await seen()).toBe(0);
    await page.mouse.up();
    await expect(composer()).toBeVisible();
    await expect(bar()).toBeVisible();
    // Held a while before it moves, on the other card.
    at = await title("b");
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await expect(composer()).toHaveCount(0);
    await watch();
    await page.waitForTimeout(400);
    await page.mouse.move(at.x + 30, at.y + 30, { steps: 3 });
    expect(await seen()).toBe(0);
    await page.mouse.up();
    await expect(composer()).toBeVisible();
    await expect.poll(seen).toBeGreaterThan(0);
  } finally {
    await page.emulateMedia({ reducedMotion: null });
  }
});

test("the price is that of the options shown; a dimmed send button says why", async () => {
  await reset({ cards: [gen("a", "imagegen", 200, 0, { prompt: "海边" })] });
  await fakeDrivers();
  await pick("a");
  await expect(cost()).toHaveText("约 ¥0.32");
  const hold = (on: boolean) =>
    page.evaluate((on) => {
      const w = (window as unknown as Record<string, any>).__qa;
      w.hold = on;
      if (!on) for (const go of w.holds.splice(0)) go();
    }, on);
  await hold(true);
  // A picture's price does not depend on the words: it stays while they change.
  await prompt().click();
  await page.keyboard.type("的白猫");
  await saved();
  await expect.poll(async () => (await qa<unknown[]>("holds")).length).toBe(1);
  await expect(cost()).toHaveText("约 ¥0.32");
  // It depends on the number asked for: the price of one is not shown for two.
  await composer().locator(".canvas-composer-count").click();
  await page.getByTitle("2 张").click();
  await expect(cost()).toHaveText("", { timeout: 1000 });
  await hold(false);
  await saved();
  await expect(cost()).toHaveText("约 ¥0.32");
  // The options have no box of their own; the keyboard's one gets its border.
  const select = composer().locator(".canvas-composer-ratio");
  const edge = select.locator(".ant-select-selector");
  await expect(edge).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await select.hover();
  await expect(edge).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await select.locator("input").focus();
  await expect(edge).not.toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await page.mouse.move(2, 2);

  // Nothing to send: the press says why, where the price was, on its own line.
  await reset({ cards: [gen("a", "imagegen", 200, 0)] });
  await pick("a");
  await expect(send()).toHaveAttribute("aria-disabled", "true");
  await expect(cost()).toHaveText("");
  await send().click({ force: true });
  await expect(cost()).toHaveText("先写下提示词，或连一张有内容的文字稿");
  await expect(cost()).toHaveClass(/is-blocked/);
  await expect(prompt()).toBeFocused();
  const line = (await cost().boundingBox())!;
  const button = (await send().boundingBox())!;
  expect(line.y).toBeGreaterThanOrEqual(button.y + button.height - 1);
  await motionSettled(composer());
  await shot("light-composer-why");
  // Gone with the reason.
  await page.keyboard.type("猫");
  await expect(cost()).not.toContainText("先写下提示词");
});

test("the composer comes and goes, never two, and stands beside a tall card", async () => {
  await reset({
    cards: [
      gen("a", "imagegen", 0, 0, { prompt: "海边" }),
      gen("b", "imagegen", 360, 0, { prompt: "山里" }),
    ],
  });
  await listen();
  await page.evaluate(() => {
    const w = window as unknown as Record<string, any>;
    w.__most = 0;
    w.__left = 0;
    new MutationObserver(() => {
      const all = document.querySelectorAll(".canvas-composer");
      w.__most = Math.max(w.__most, all.length);
      if (document.querySelector(".canvas-composer.is-leaving[inert]"))
        w.__left++;
    }).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
    });
  });
  const seen = (key: string) =>
    page.evaluate(
      (key) => (window as unknown as Record<string, any>)[key] as number,
      key,
    );
  await pick("a");
  await expect.poll(() => animations("canvas-composer-in")).toHaveLength(1);
  // To another card: the first fades as the second is pressed, and the second
  // has its own once it is let go.
  await pick("b");
  await expect(composer()).toHaveAttribute("data-composer", "b");
  await expect(composer()).toHaveCount(1);
  await page.evaluate(
    () => ((window as unknown as Record<string, any>).__left = 0),
  );
  // To none: it fades where it was, out of reach, and then is gone.
  const empty = await spot(30, 500);
  await page.mouse.click(empty.x, empty.y);
  await expect(composer()).toHaveCount(0);
  expect(await seen("__left")).toBeGreaterThan(0);
  expect(await seen("__most")).toBe(1);

  // A finished 9:16 picture: nothing fits under or over it, so it stands
  // beside it.
  const room = (await stage().boundingBox())!;
  await reset({
    cards: [gen("a", "imagegen", 0, 0, { h: 605, candidates: [assets[5].id] })],
    x: 80,
  });
  await pick("a");
  await motionSettled(composer());
  const c = (await card("a").boundingBox())!;
  const box = (await composer().boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(c.x + c.width + 20);
  expect(box.x + box.width).toBeLessThanOrEqual(room.x + room.width);
  expect(box.y + box.height).toBeLessThanOrEqual(room.y + room.height);
  await shot("light-beside");
});

test("a picture made here arrives once, and the composer glides out of its way", async () => {
  await reset({ cards: [gen("a", "imagegen", 80, 0, { prompt: "海边" })] });
  await fakeDrivers();
  await listen();
  await pick("a");
  await send().click();
  await expect.poll(() => animations("canvas-window-in")).not.toHaveLength(0);
  await confirm().locator(".ant-btn-primary").click();
  await expect.poll(() => animations("canvas-window-out")).not.toHaveLength(0);
  await expect.poll(async () => (await started()).length).toBe(1);
  await expect(card("a").locator(".gen-empty.is-working")).toHaveClass(
    /is-fresh/,
  );
  await expect(confirm()).toHaveCount(0);
  const below = (await composer().boundingBox())!;
  expect(await glides()).toBe(0);
  await answer((await started())[0].requestID, {
    state: "done",
    results: [assets[5].id],
  });
  await expect.poll(() => animations("image-arrive")).toHaveLength(1);
  // The card grew to the picture's shape; the composer went beside it.
  await expect.poll(glides).toBeGreaterThan(0);
  await expect
    .poll(async () => (await composer().boundingBox())!.x)
    .toBeGreaterThan(below.x + 100);
  await expect(card("a").locator("img")).not.toHaveClass(/is-arrived/);
  await motionSettled(composer());
  await shot("light-arrived");
  // Drawn again (away and back, zoomed to the face and back): no replay.
  await listen();
  const empty = await spot(30, 500);
  await page.mouse.move(empty.x, empty.y);
  await page.mouse.wheel(4000, 0);
  await expect(card("a")).toHaveCount(0);
  await page.mouse.wheel(-4000, 0);
  await expect(card("a").locator("img")).toBeVisible();
  await page.waitForTimeout(300);
  expect(await animations("image-arrive")).toHaveLength(0);
  expect(await glides()).toBe(0);
  await expect(card("a").locator(".is-fresh")).toHaveCount(0);

  // Put on the canvas: a ring shows where, once, and clear of the composer
  // that stands beside this card.
  await pick("a");
  await motionSettled(composer());
  const stood = (await composer().boundingBox())!;
  await bar().getByRole("button", { name: "放到画布上" }).click();
  await expect.poll(() => animations("mark-new")).toHaveLength(1);
  const made = page.locator('.canvas-card:not([data-card="a"])');
  const placed = (await made.boundingBox())!;
  expect(await composer().boundingBox()).toEqual(stood);
  expect(
    placed.x + placed.width <= stood.x ||
      placed.x >= stood.x + stood.width ||
      placed.y >= stood.y + stood.height ||
      placed.y + placed.height <= stood.y,
  ).toBe(true);
  const window_ = (await stage().boundingBox())!;
  expect(placed.y + placed.height).toBeLessThanOrEqual(
    window_.y + window_.height,
  );
  await shot("light-placed");
  await expect(page.locator(".canvas-image.is-landed")).toHaveCount(0);

  // With reduced motion a new picture only fades in.
  await page.emulateMedia({ reducedMotion: "reduce" });
  try {
    await reset({ cards: [gen("a", "imagegen", 80, 0, { prompt: "海边" })] });
    await fakeDrivers();
    await pick("a");
    await send().click();
    await confirm().locator(".ant-btn-primary").click();
    await expect.poll(async () => (await started()).length).toBe(1);
    await listen();
    await answer((await started())[0].requestID, {
      state: "done",
      results: [assets[2].id],
    });
    await expect.poll(() => animations("fade-in")).not.toHaveLength(0);
    await expect(card("a").locator("img")).toHaveCount(1);
    await page.waitForTimeout(300);
    expect(await animations("image-arrive")).toHaveLength(0);
    expect(await glides()).toBe(0);
  } finally {
    await page.emulateMedia({ reducedMotion: null });
  }
});

test("what is typed, linked and listed in the composer never moves it to another side", async () => {
  // A new card in the middle of the window, its composer under it.
  await reset({
    cards: [image("i1", 0, 0, 0), gen("a", "imagegen", 404, 165)],
  });
  await pick("a");
  await motionSettled(composer());
  const under = (await composer().boundingBox())!;
  const at = (await card("a").boundingBox())!;
  expect(under.y).toBeGreaterThan(at.y + at.height);
  // (The height its side is chosen by is the height it has.)
  expect(Math.abs(under.height - COMPOSER_REST)).toBeLessThanOrEqual(4);
  const stays = async () => {
    const box = (await composer().boundingBox())!;
    expect([box.x, box.width]).toEqual([under.x, under.width]);
    return box;
  };
  await prompt().click();
  for (let row = 1; row < 8; row++) await page.keyboard.press("Enter");
  await expect
    .poll(async () => (await composer().boundingBox())!.height)
    .toBeGreaterThan(under.height + 60);
  await stays();
  // The first reference.
  await composer().getByRole("button", { name: "添加参考" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("[data-pick-list=canvas] button").first().click();
  await dialog.locator("[data-pick-confirm]").click();
  await expect(composer().locator('[data-ref="picture"]')).toHaveCount(1);
  await expect(dialog).toHaveCount(0);
  await stays();
  // The list of "@".
  await prompt().click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("@");
  await expect(
    composer().getByRole("listbox", { name: "引用参考图" }),
  ).toBeVisible();
  const grown = await stays();
  const room = (await stage().boundingBox())!;
  expect(grown.y + grown.height).toBeLessThanOrEqual(room.y + room.height);
  await shot("light-grown");
  await page.keyboard.press("Escape");
});

test("a second change of height takes the glide over from where the composer is", async () => {
  // A square picture on a canvas that asks for 9:16: the card takes the height
  // asked for, then the picture's own.
  await reset({ cards: [gen("a", "imagegen", 80, 0, { prompt: "海边" })] });
  await fakeDrivers();
  await pick("a");
  await send().click();
  await confirm().locator(".ant-btn-primary").click();
  await expect.poll(async () => (await started()).length).toBe(1);
  await expect(confirm()).toHaveCount(0);
  await motionSettled(composer());
  const before = (await composer().boundingBox())!;
  // Each glide is held where it starts: where it is drawn from is read.
  await page.evaluate(() => {
    const w = window as unknown as Record<string, any>;
    const animate = Element.prototype.animate;
    w.__from = [];
    w.__unhold = () => (Element.prototype.animate = animate);
    Element.prototype.animate = function (this: Element, ...args) {
      const running = animate.apply(this, args);
      if (this.classList.contains("canvas-composer")) {
        running.pause();
        const r = this.getBoundingClientRect();
        w.__from.push([Math.round(r.x), Math.round(r.y)]);
      }
      return running;
    };
  });
  try {
    await answer((await started())[0].requestID, {
      state: "done",
      results: [assets[4].id],
    });
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as Record<string, any>).__from.length,
        ),
      )
      .toBe(2);
    const from = await page.evaluate(
      () => (window as unknown as Record<string, any>).__from as number[][],
    );
    // Both start where it was: the second does not jump to the side first.
    for (const [x, y] of from) {
      expect(Math.abs(x - before.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(y - before.y)).toBeLessThanOrEqual(1);
    }
  } finally {
    await page.evaluate(() => {
      (window as unknown as Record<string, any>).__unhold();
      document.getAnimations().forEach((a) => {
        if (a.playState === "paused") a.finish();
      });
    });
  }
});

test("what was made while away is simply there; 忽略 shows that it is busy", async () => {
  await reset({
    cards: [gen("a", "imagegen", 80, 0, { prompt: "海边", requests: ["r-x"] })],
  });
  await fakeDrivers();
  await page.goto("http://wails.localhost/#/canvas");
  await expect(stage()).toHaveCount(0);
  await answer("r-x", { state: "done", results: [assets[0].id] });
  await listen();
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(card("a").locator("img")).toBeVisible();
  await page.waitForTimeout(300);
  expect(await animations("image-arrive")).toHaveLength(0);

  await reset({
    cards: [gen("a", "imagegen", 80, 0, { prompt: "海边", requests: ["r-p"] })],
  });
  await fakeDrivers();
  await answer("r-p", { state: "paused", error: "程序关闭时暂停了" });
  await expect(card("a").locator(".gen-problem")).toBeVisible();
  // 忽略 waits for the program: its button says so, the other one waits too.
  await page.evaluate(() => {
    const w = window as unknown as Record<string, any>;
    w.__genQA.imagegen.release = () =>
      new Promise<void>((done) => (w.__qa.letGo = done));
  });
  const dismiss = card("a").getByRole("button", { name: "忽略" });
  const retry = card("a").getByRole("button", { name: "重试" });
  await pick("a");
  await dismiss.focus();
  await page.keyboard.press("Enter");
  await expect(dismiss).toHaveClass(/ant-btn-loading/);
  await expect(retry).toHaveAttribute("aria-disabled", "true");
  await motionSettled(card("a"));
  await shot("light-busy");
  await page.evaluate(() =>
    (window as unknown as Record<string, any>).__qa.letGo(),
  );
  await expect(card("a").locator(".gen-problem")).toHaveCount(0);
  // The button went with the problem: the keyboard is on the card.
  await expect(card("a")).toBeFocused();
  await expect(card("a").locator(".gen-empty")).toHaveClass(/is-fresh/);
});

test("send: asked first, the request id saved before the call, results on the card", async () => {
  await reset({
    cards: [
      image("i1", 0, 0, 0),
      gen("a", "imagegen", 260, 0, { prompt: "一只白猫" }),
    ],
    links: [{ from: "i1", to: "a", role: "input" }],
  });
  await fakeDrivers();
  await pick("a");
  await expect(cost()).toHaveText("约 ¥0.32");
  await send().click();
  await expect(confirm()).toContainText("生成 1 张图片？");
  await expect(confirm()).toContainText("约 ¥0.32");
  await expect(confirm()).toContainText("这是一次新的计费请求");
  await expect(confirm().getByRole("img", { name: "参考图 1" })).toBeVisible();
  const ok = confirm().locator(".ant-modal-confirm-btns .ant-btn-primary");
  await expect(ok).toHaveAttribute("data-assist-person", "true");
  await expect(ok).not.toBeFocused();
  await shot("light-confirm");
  // No: nothing written, nothing sent.
  await confirm().getByRole("button", { name: "取消" }).click();
  await expect(confirm()).toHaveCount(0);
  await page.waitForTimeout(400);
  expect((await stored()).cards[1].requests).toBeUndefined();
  expect(await started()).toHaveLength(0);

  await composer().locator(".canvas-composer-count").click();
  await page.getByTitle("2 张").click();
  await expect(cost()).toHaveText("约 ¥0.32");
  await send().click();
  await confirm().locator(".ant-btn-primary").click();
  await expect.poll(async () => (await started()).length).toBe(1);
  const [first] = await started();
  expect(first.token).toBe("qa-token");
  expect(first.stored.cards[1].requests).toEqual([first.requestID]);
  await expect(card("a").locator("[data-gen-status=working]")).toContainText(
    "生成中",
  );
  await expect(send()).toHaveAccessibleDescription(/正在生成/);
  await shot("light-working");
  // A card that waits for a paid request is neither deleted nor undone away.
  await pick("a");
  await page.keyboard.press("Delete");
  await expect(notice().last()).toContainText("正在生成");
  await expect(cards()).toHaveCount(2);

  await answer(first.requestID, { state: "done", results: [assets[0].id] });
  await expect(card("a").locator(".canvas-image img")).toHaveCount(1);
  await saved();
  await expect
    .poll(async () => (await stored()).cards[1].h, { timeout: 8000 })
    .toBe(276);
  expect((await stored()).cards[1]).toMatchObject({
    candidates: [assets[0].id],
  });
  expect((await stored()).cards[1].requests).toBeUndefined();

  // A second picture: the newest shows, the switcher walks back (one undo step).
  await send().click();
  await confirm().locator(".ant-btn-primary").click();
  await expect.poll(async () => (await started()).length).toBe(2);
  await answer((await started())[1].requestID, {
    state: "done",
    results: [assets[1].id],
  });
  await expect(card("a")).toContainText("2/2");
  // 3:4: taller.
  await expect
    .poll(async () => (await stored()).cards[1].h, { timeout: 8000 })
    .toBe(463);
  await card("a").getByRole("button", { name: "上一个结果" }).click();
  await expect(card("a")).toContainText("1/2");
  await expect
    .poll(async () => (await stored()).cards[1].h, { timeout: 8000 })
    .toBe(276);
  await shot("light-results");
  await tool("撤销").click();
  await expect(card("a")).toContainText("2/2");
  // Undo never takes a paid picture away, however far it goes.
  for (let i = 0; i < 6; i++) await page.keyboard.press("Control+z");
  await saved();
  expect((await stored()).cards[1].count).toBeUndefined();
  expect((await stored()).cards[1].candidates).toEqual([
    assets[0].id,
    assets[1].id,
  ]);

  await pick("a");
  await bar().getByRole("button", { name: "看大图" }).click();
  const viewer = page.getByRole("dialog");
  await expect(viewer.locator("img")).toBeVisible();
  // The newest is the one shown; the other can be picked from here.
  await expect(viewer).toContainText("已挑中");
  await page.keyboard.press("ArrowLeft");
  await expect(viewer).toContainText("用这张");
  // (The window takes the keyboard once it has opened.)
  await expect
    .poll(() =>
      page.evaluate(() => !!document.activeElement?.closest("[role=dialog]")),
    )
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await pick("a");
  await bar().getByRole("button", { name: "放到画布上" }).click();
  await expect(page.locator(".canvas-card")).toHaveCount(3);
  expect((await kinds())[2]).toBe("image");
  await expect(card("a")).toHaveClass(/is-selected/);
});

test("the confirmation names the card, shows the words that are sent, and says when they are the last ones", async () => {
  const long = "一只白猫趴在窗台上看雨。".repeat(30);
  const unbroken = "w".repeat(6000);
  await reset({
    cards: [
      script("s", 0, 340, "清晨的海。"),
      gen("a", "imagegen", 0, 0, { prompt: long }),
      gen("v", "videogen", 360, 0, { prompt: unbroken }),
      gen("u", "audiogen", 720, 0, { prompt: "你好" }),
    ],
    links: [{ from: "s", to: "a", role: "input" }],
  });
  await fakeDrivers();
  const name = () => confirm().locator(".gen-confirm-name");
  const words = () => confirm().locator(".gen-confirm-words-text");
  const more = () => confirm().getByRole("button", { name: "展开全文" });
  const less = () => confirm().getByRole("button", { name: "收起" });
  const same = "和这张卡片上一次发出的内容完全一样。";
  const cancel = async () => {
    await confirm().getByRole("button", { name: "取消" }).click();
    await expect(confirm()).toHaveCount(0);
  };
  /** The block's height in lines, and whether nothing sticks out sideways. */
  const measured = () =>
    words().evaluate((el) => ({
      lines: el.clientHeight / parseFloat(getComputedStyle(el).lineHeight),
      height: el.clientHeight,
      window: window.innerHeight,
      wide: el.scrollWidth > el.clientWidth + 1,
      scrolls: el.scrollHeight > el.clientHeight + 1,
    }));
  for (const [id, title, sent] of [
    ["a", "出图卡片 1", `${long}\n\n参考 1：\n清晨的海。`],
    ["v", "视频卡片 1", unbroken],
  ] as const) {
    await pick(id);
    await send().click();
    await expect(name()).toHaveText(title);
    await expect(confirm()).toContainText("发出的文字");
    expect(await words().textContent()).toBe(sent);
    await expect(more()).toHaveAttribute("aria-expanded", "false");
    // The new button takes no keyboard as the window opens.
    await page.waitForTimeout(600);
    await expect(more()).not.toBeFocused();
    let at = await measured();
    expect(at.lines).toBeLessThanOrEqual(3.05);
    expect(at.wide).toBe(false);
    await shot(`light-confirm-${id}`);
    await more().click();
    await expect(less()).toHaveAttribute("aria-expanded", "true");
    at = await measured();
    expect(at.lines).toBeGreaterThan(4);
    expect(at.height).toBeLessThanOrEqual(at.window * 0.4 + 1);
    expect(at.wide).toBe(false);
    // What does not fit scrolls inside the window.
    if (id === "v") expect(at.scrolls).toBe(true);
    await shot(`light-confirm-${id}-open`);
    await less().click();
    expect((await measured()).lines).toBeLessThanOrEqual(3.05);
    await expect(confirm()).not.toContainText(same);
    await cancel();
  }

  // Short words are all there: nothing to unfold.
  await pick("u");
  await send().click();
  await expect(name()).toHaveText("音频卡片 1");
  expect(await words().textContent()).toBe("你好");
  await page.waitForTimeout(600);
  await expect(more()).toHaveCount(0);
  await expect(confirm()).not.toContainText(same);
  await cancel();

  // The request is the card's last one over again: said. Not for another.
  for (const repeat of [true, false]) {
    await page.evaluate((repeat) => {
      (window as unknown as Record<string, any>).__qa.repeat = repeat;
    }, repeat);
    for (const id of ["a", "v", "u"]) {
      await pick(id);
      await send().click();
      await expect(name()).toBeVisible();
      await expect(confirm().getByText(same)).toHaveCount(repeat ? 1 : 0);
      await cancel();
    }
  }
  expect(await started()).toHaveLength(0);
});

test("send: failed, unknown and a call that is refused", async () => {
  await reset({
    cards: [
      gen("a", "imagegen", 0, 0, { prompt: "一只白猫" }),
      gen("u", "audiogen", 360, 0, { prompt: "你好" }),
    ],
  });
  await fakeDrivers();
  for (const id of ["a", "u"]) {
    await pick(id);
    await send().click();
    await confirm().locator(".ant-btn-primary").click();
    await expect(confirm()).toHaveCount(0);
  }
  await expect.poll(async () => (await started()).length).toBe(2);
  const [a, u] = await started();
  await answer(a.requestID, { state: "failed", error: "内容没有通过审核" });
  await answer(u.requestID, {
    state: "unknown",
    error: "回复没有读完",
    mayBeCharged: true,
  });
  await expect(card("a")).toContainText("没做成：内容没有通过审核");
  await expect(card("a")).toContainText("重试是一次新的计费请求");
  await expect(card("u")).toContainText(
    "可能已经计费。 结果未知：回复没有读完",
  );
  await expect(card("u")).not.toContainText("没做成");
  await shot("light-failed-unknown");
  // 重试 asks again; nothing is sent by itself.
  await card("a").getByRole("button", { name: "重试" }).click();
  await expect(confirm()).toContainText("这是一次新的计费请求");
  await confirm().getByRole("button", { name: "取消" }).click();
  expect(await started()).toHaveLength(2);
  await card("a").getByRole("button", { name: "忽略" }).click();
  await expect(card("a")).toContainText("写下提示词，点发送生成");

  // A call that is refused: the id is taken off the card again, and it is said.
  await reset({ cards: [gen("a", "imagegen", 0, 0, { prompt: "猫" })] });
  await fakeDrivers({ startFails: true });
  await pick("a");
  await send().click();
  await confirm().locator(".ant-btn-primary").click();
  await expect(notice().last()).toContainText("线路拒绝了这次请求");
  // Said once, not again beside it.
  await page.waitForTimeout(500);
  await expect(notice().filter({ hasText: "线路拒绝了这次请求" })).toHaveCount(
    1,
  );
  await saved();
  expect((await stored()).cards[0].requests).toBeUndefined();
});

test("only what was confirmed is sent", async () => {
  await reset({
    cards: [
      gen("a", "imagegen", 0, 0, {
        prompt: "海边",
        candidates: [assets[0].id],
        requests: ["r-a"],
      }),
      gen("b", "imagegen", 360, 0, { prompt: "一只白猫" }),
    ],
    links: [{ from: "a", to: "b", role: "input" }],
  });
  await fakeDrivers();
  await pick("b");
  await expect(cost()).toHaveText("约 ¥0.32");
  await send().click();
  await expect(confirm().getByRole("img", { name: "参考图 1" })).toBeVisible();
  // The picture that goes along becomes another while the question is open.
  await answer("r-a", { state: "done", results: [assets[1].id] });
  await expect(card("a")).toContainText("2/2");
  await confirm().locator(".ant-btn-primary").click();
  await expect(notice().last()).toContainText("卡片刚刚改过了");
  await expect(confirm()).toHaveCount(0);
  await saved();
  expect((await stored()).cards[1].requests).toBeUndefined();
  expect(await started()).toHaveLength(0);

  // The card changes while the cost is being asked for: no question at all.
  await page.evaluate(() => {
    (window as unknown as Record<string, any>).__qa.hold = true;
  });
  await send().click();
  await expect.poll(async () => (await qa<unknown[]>("holds")).length).toBe(1);
  await composer().locator(".canvas-composer-count").click();
  await page.getByTitle("4 张").click();
  await page.evaluate(() => {
    const w = (window as unknown as Record<string, any>).__qa;
    w.hold = false;
    for (const go of w.holds) go();
  });
  await expect(
    notice().filter({ hasText: "卡片刚刚改过了" }).first(),
  ).toBeVisible();
  await page.waitForTimeout(500);
  await expect(confirm()).toHaveCount(0);
  expect(await started()).toHaveLength(0);
});

test("paused, pictures that did not come, and a free download", async () => {
  await reset({ cards: [gen("a", "imagegen", 0, 0, { prompt: "一只白猫" })] });
  await fakeDrivers();
  await pick("a");
  await send().click();
  await confirm().locator(".ant-btn-primary").click();
  await expect.poll(async () => (await started()).length).toBe(1);
  const [first] = await started();
  await answer(first.requestID, { state: "paused", error: "程序关闭时暂停了" });
  await expect(card("a")).toContainText("已暂停，还没有发出：程序关闭时暂停了");
  await expect(card("a").locator("[data-gen-status=paused]")).toContainText(
    "已暂停",
  );
  await shot("light-paused");
  // Its pictures could still be sent: the card is not deleted.
  await pick("a");
  await page.keyboard.press("Delete");
  await expect(notice().last()).toContainText("暂停着");
  await expect(cards()).toHaveCount(1);
  // 重试 asks first; nothing is stopped by a question answered no.
  await card("a").getByRole("button", { name: "重试" }).click();
  await confirm().getByRole("button", { name: "取消" }).click();
  await expect(confirm()).toHaveCount(0);
  expect(await qa<unknown[]>("released")).toHaveLength(0);
  await card("a").getByRole("button", { name: "重试" }).click();
  await confirm().locator(".ant-btn-primary").click();
  await expect.poll(async () => (await started()).length).toBe(2);
  const [released] =
    await qa<{ requestID: string; started: number; stored: Stored }[]>(
      "released",
    );
  // Stopped before the new one went out, while it was still on the saved canvas.
  expect(released.requestID).toBe(first.requestID);
  expect(released.started).toBe(1);
  expect(released.stored.cards[0].requests).toEqual([first.requestID]);
  const second = (await started())[1].requestID;
  await saved();
  expect((await stored()).cards[0].requests).toEqual([second]);

  // Some of the pictures did not come.
  await answer(second, { state: "done", results: [assets[0].id], missed: 2 });
  await expect(card("a")).toContainText("有 2 张没生成成功");
  await expect(card("a").locator(".canvas-image img")).toHaveCount(1);
  await saved();
  await expect.poll(async () => (await stored()).cards[0].missed).toBe(2);
  await shot("light-missed");
  await card("a").getByRole("button", { name: "忽略" }).click();
  await expect(card("a")).not.toContainText("没生成成功");
  await saved();
  expect((await stored()).cards[0].missed).toBeUndefined();

  // 忽略 of a paused one stops it first.
  await pick("a");
  await send().click();
  await confirm().locator(".ant-btn-primary").click();
  await expect.poll(async () => (await started()).length).toBe(3);
  const third = (await started())[2].requestID;
  await answer(third, { state: "paused", error: "程序关闭时暂停了" });
  await card("a").getByRole("button", { name: "忽略" }).click();
  await expect(card("a")).not.toContainText("已暂停");
  expect((await qa<{ requestID: string }[]>("released"))[1].requestID).toBe(
    third,
  );
  await saved();
  expect((await stored()).cards[0].requests).toBeUndefined();

  // A video that was made and not downloaded: fetched again, not paid again.
  await reset({ cards: [gen("v", "videogen", 0, 0, { prompt: "推近" })] });
  await fakeDrivers();
  await pick("v");
  await send().click();
  await confirm().locator(".ant-btn-primary").click();
  await expect.poll(async () => (await started()).length).toBe(1);
  const paid = (await started())[0].requestID;
  await answer(paid, {
    state: "failed",
    error: "视频下载失败",
    recover: { label: "重新下载", note: "视频已经做好，重新下载不再计费。" },
  });
  await expect(card("v")).toContainText("重新下载不再计费");
  await expect(card("v")).not.toContainText("重试是一次新的计费请求");
  await expect(card("v").getByRole("button", { name: "重试" })).toHaveCount(0);
  await card("v").getByRole("button", { name: "重新下载" }).click();
  await expect.poll(async () => await qa("recovered")).toEqual([paid]);
  await expect(confirm()).toHaveCount(0);
  expect(await started()).toHaveLength(1);
  // Sent again from the composer: the paid one is not let go.
  await pick("v");
  await send().click();
  await confirm().locator(".ant-btn-primary").click();
  await expect.poll(async () => (await started()).length).toBe(2);
  await saved();
  expect((await stored()).cards[0].clipRequests).toEqual([
    paid,
    (await started())[1].requestID,
  ]);
});

test("a pick made while a result may still come is not taken over", async () => {
  await reset({
    cards: [
      gen("a", "imagegen", 0, 0, {
        prompt: "海边",
        candidates: [assets[0].id, assets[1].id],
        requests: ["r-late"],
      }),
    ],
  });
  await fakeDrivers();
  await answer("r-late", {
    state: "unknown",
    error: "回复没有读完",
    mayBeCharged: true,
  });
  await expect(card("a")).toContainText("结果未知");
  await card("a").getByRole("button", { name: "上一个结果" }).click();
  await expect(card("a")).toContainText("1/2");
  await saved();
  // Away from the canvas and back before it arrives.
  await page.goto("http://wails.localhost/#/canvas");
  await expect(stage()).toHaveCount(0);
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(card("a")).toContainText("结果未知");
  await answer("r-late", { state: "done", results: [assets[2].id] });
  await expect(card("a")).toContainText("1/3");
  await saved();
  expect((await stored()).cards[0].chosen).toBe(assets[0].id);
});

test("a composer whose card left the window is out of reach, unless it has the keyboard", async () => {
  await reset({ cards: [gen("a", "imagegen", 200, 0, { prompt: "海边" })] });
  await pick("a");
  await expect(composer()).toBeVisible();
  const empty = await spot(30, 30);
  await page.mouse.move(empty.x, empty.y);
  await page.mouse.wheel(3000, 0);
  await expect(composer()).toBeHidden();
  // (Still the selected card's: only out of sight and out of reach.)
  await expect(composer()).toHaveCount(1);
  await page.mouse.wheel(-3000, 0);
  await expect(composer()).toBeVisible();

  // With the keyboard in it, it stays where it can be seen.
  await prompt().click();
  await page.mouse.move(empty.x, empty.y);
  await page.mouse.wheel(3000, 0);
  await page.waitForTimeout(600);
  await expect(prompt()).toBeFocused();
  await expect(composer()).toBeVisible();
  await expect(composer()).not.toHaveClass(/is-out-of-sight/);
  await prompt().evaluate((el: HTMLElement) => el.blur());
  await expect(composer()).toBeHidden();
});

test("Enter on the face of a generating card low in the window zooms in", async () => {
  await reset();
  const room = (await stage().boundingBox())!;
  // Zoomed out to faces, the card near the bottom of the stage.
  const k = 0.3;
  await reset({
    cards: [gen("v", "videogen", 400, (room.height - 190 - 70) / k)],
    k,
  });
  await expect(card("v")).toHaveAttribute("data-face", "overview");
  await card("v").focus();
  await page.keyboard.press("Enter");
  await expect(prompt()).toBeFocused();
  await expect(card("v")).not.toHaveAttribute("data-face", "overview");
});

test("five languages, light and dark: the card and composer fit and pass the check", async () => {
  const cardsNow = [
    image("i1", 0, 0, 0),
    script("s", 0, 140, "清晨的海。"),
    gen("a", "imagegen", 280, 0),
    gen("v", "videogen", 640, 0, { prompt: "慢慢推近" }),
    gen("u", "audiogen", 280, 320),
  ];
  const into = [
    { from: "i1", to: "v", role: "input" },
    { from: "s", to: "v", role: "input" },
  ];
  for (const theme of ["light", "dark"]) {
    await go("SetAppearance", theme);
    for (const lang of ["zh-CN", "en", "vi", "ja", "ko"]) {
      await go("SetInterfaceLanguage", lang);
      await reset({ cards: cardsNow, links: into, x: 20 });
      await page.reload();
      await expect(cards()).toHaveCount(5);
      await pick("v");
      await expect(composer()).toBeVisible();
      await expect(cost()).not.toHaveText("");
      await page.mouse.move(2, 2);
      const clipped = await page
        .locator(".gen-empty p, .gen-name, .canvas-composer-foot > *")
        .evaluateAll((all) =>
          all
            .filter(
              (el) =>
                !el.classList.contains("sr-only") &&
                el.scrollWidth > el.clientWidth + 1 &&
                getComputedStyle(el).textOverflow !== "ellipsis",
            )
            .map((el) => el.textContent),
        );
      expect(clipped, `${theme} ${lang}`).toEqual([]);
      const found = await new AxeBuilder({ page })
        .include(".canvas-composer")
        .include(".canvas-card.is-videogen")
        .include(".canvas-card.is-audiogen")
        .setLegacyMode(true)
        .analyze();
      expect(
        found.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`),
        `${theme} ${lang}`,
      ).toEqual([]);
      await shot(`${theme}-${lang}`);
    }
  }
  // An 800 px window: the composer stays inside the stage.
  await go("SetInterfaceLanguage", "en");
  await go("SetAppearance", "light");
  const original = page.viewportSize();
  await page.setViewportSize({ width: 800, height: 640 });
  await reset({ cards: cardsNow, links: into, x: -500 });
  await page.reload();
  await expect(cards()).toHaveCount(5);
  await pick("v");
  const inside = (await composer().boundingBox())!;
  const room = (await stage().boundingBox())!;
  expect(inside.x).toBeGreaterThanOrEqual(room.x);
  expect(inside.x + inside.width).toBeLessThanOrEqual(room.x + room.width);
  expect(inside.y + inside.height).toBeLessThanOrEqual(room.y + room.height);
  await shot("light-narrow");
  if (original) await page.setViewportSize(original);
});
