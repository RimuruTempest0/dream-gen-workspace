// 画布 (0.9.15) desktop QA: 画风预设. On the label line of 人物与画风 in the step
// 让镜头像同一个故事 a button opens six picture styles; picking one writes its
// sentence into the text, another replaces it, the same again takes it out, what
// the customer wrote around it is never touched, each pick is one undo step, and
// the text limit holds. Keyboard, both appearances, the five languages (the step
// must still fit the card, 380×448, in every one, and the six styles must fit
// their panel), and the accessibility check. The cards are put on the canvas
// directly; no model of any kind is called and nothing is billed.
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

const docs = path.resolve(import.meta.dirname, "../../docs");
const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const messages = JSON.parse(
  fs.readFileSync(
    path.resolve(import.meta.dirname, "../src/i18n/messages/canvas.json"),
    "utf8",
  ),
) as Record<string, Record<string, string>>;
const LANGS = ["zh-CN", "en", "vi", "ja", "ko"];
const KEYS = ["cinematic", "anime", "watercolor", "cartoon3d", "ink", "film"];
/** What the interface says in a language, straight from the text tables. */
const say = (lang: string, key: string) => messages[lang][key];
const sentence = (lang: string, key: string) =>
  say(lang, `canvas.lookPreset.text.${key}`);

let browser: Browser, page: Page, server: http.Server, root: string;
let canvasID = "";
const problems: string[] = [];

const SCRIPT =
  "清晨的海边，风很轻。她沿着沙滩慢慢走。“每一个清晨，都是重新开始的机会。”";
const MINE = "二十多岁的女孩，白色毛衣，长发";

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
const scriptCard = () => page.locator(".canvas-card.is-script");
const opener = () => scriptCard().locator("[data-look-open]");
/** The six styles live in a panel outside the card. */
const panel = () => page.locator(".doc-look-pop");
const chip = (key: string) => page.locator(`[data-look-preset="${key}"]`);
const lookField = () => scriptCard().locator('[data-field="look"]');
const note = () => page.locator("[data-look-note]");
const openSteps = () =>
  scriptCard()
    .locator('[data-next-progress] [data-open="true"]')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.step));
/** The style that is in the text, as the button on the card says it ([] when none). */
const pressedKeys = async () => {
  const v = await opener().getAttribute("data-look-open");
  return v && v !== "none" ? [v] : [];
};
type Stored = {
  revision: number;
  cards: { id: string; kind: string; look?: string; text?: string }[];
} & Record<string, unknown>;
const stored = () => go<Stored>("GetCanvas", canvasID);
const lookStored = async () =>
  (await stored()).cards.find((c) => c.kind === "script")?.look ?? "";
/** The saved look is `want` (the page saves a moment after a change). */
const lookIs = (want: string) =>
  expect.poll(lookStored, { timeout: 8000 }).toBe(want);
/** The six styles are open (opened when they are not). */
async function show() {
  if ((await opener().getAttribute("aria-expanded")) !== "true")
    await opener().click();
  await expect(panel()).toBeVisible();
  await expect(chip("cinematic")).toBeVisible();
}
/** Shut, the keyboard back on the button. */
async function hide() {
  if ((await opener().getAttribute("aria-expanded")) === "true") {
    await page.keyboard.press("Escape");
    await expect(panel()).toBeHidden();
    await expect(opener()).toBeFocused();
  }
}
async function pick(key: string) {
  await show();
  await chip(key).click();
}
/** A picture of the card, for the docs (IW_SHOT_DIR sends them elsewhere to look at). */
async function shot(name: string) {
  await scriptCard().screenshot({
    path: path.join(process.env.IW_SHOT_DIR ?? docs, name),
  });
}
/** Nothing of the card is cut off at its default size, and the button is whole. */
async function fits(label: string) {
  const r = await scriptCard().evaluate((el) => {
    const size = (e: Element | null) =>
      e ? [e.scrollHeight, e.clientHeight, e.scrollWidth, e.clientWidth] : null;
    const label = el.querySelector(".doc-field-look .doc-label");
    const open = el.querySelector<HTMLElement>("[data-look-open]");
    const foot = el.querySelector("[data-step-body] .doc-plan-foot");
    const prev = foot?.previousElementSibling;
    return {
      card: size(el.querySelector(".doc")),
      plan: size(el.querySelector(".doc-plan")),
      open: size(el.querySelector("[data-step-body]")),
      label: size(label),
      opener: size(open?.querySelector("span") ?? null),
      h: (el as HTMLElement).offsetHeight,
      w: (el as HTMLElement).offsetWidth,
      // The button stays on the label's line and inside the card.
      lineOk:
        !!label &&
        !!open &&
        open.getBoundingClientRect().bottom <=
          label.getBoundingClientRect().bottom + 1 &&
        open.getBoundingClientRect().right <=
          label.getBoundingClientRect().right,
      // The room left between what the step shows and the main button's block.
      slack:
        foot && prev
          ? foot.getBoundingClientRect().top -
            prev.getBoundingClientRect().bottom
          : null,
    };
  });
  expect.soft(r.h, `${label}: the default height`).toBe(448);
  expect.soft(r.w, `${label}: the default width`).toBe(380);
  for (const what of ["card", "plan", "open", "label", "opener"] as const) {
    const v = r[what];
    if (!v) continue;
    expect
      .soft(v[0], `${label}: ${what} is cut off at the bottom ${v}`)
      .toBeLessThanOrEqual(v[1]);
    expect
      .soft(v[2], `${label}: ${what} is cut off at the side ${v}`)
      .toBeLessThanOrEqual(v[3]);
  }
  expect
    .soft(r.lineOk, `${label}: the button is on the label's line`)
    .toBe(true);
  return r;
}
/** The open panel is whole: inside the window, no chip or line cut off. */
async function panelFits(label: string) {
  const r = await panel().evaluate((el) => {
    const b = el.getBoundingClientRect();
    const cut = (e: Element) =>
      e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight;
    return {
      inside:
        b.left >= 0 &&
        b.top >= 0 &&
        b.right <= window.innerWidth &&
        b.bottom <= window.innerHeight,
      cutChips: [...el.querySelectorAll(".doc-look-chip")].filter(cut).length,
      cutNote: cut(el.querySelector(".doc-look-note")!),
      rows: new Set(
        [...el.querySelectorAll(".doc-look-chip")].map((c) =>
          Math.round(c.getBoundingClientRect().top),
        ),
      ).size,
    };
  });
  expect.soft(r.inside, `${label}: the panel is inside the window`).toBe(true);
  expect.soft(r.cutChips, `${label}: a style's name is cut off`).toBe(0);
  expect.soft(r.cutNote, `${label}: the note is cut off`).toBe(false);
  expect.soft(r.rows, `${label}: two rows of three`).toBe(2);
}
const axe = async (label: string) => {
  const r = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(r.violations, label).toEqual([]);
};

/** The script card in its split state: three shots, nothing drawn, so the way is at 让镜头像同一个故事. */
async function put(look: string) {
  const now = await go<Stored>("GetCanvas", canvasID);
  await go("SaveCanvas", {
    ...now,
    cards: [
      {
        id: "s1",
        kind: "script",
        x: 0,
        y: 0,
        w: 380,
        h: 448,
        text: SCRIPT,
        ...(look ? { look } : {}),
      },
      ...[1, 2, 3].map((i) => ({
        id: `h${i}`,
        kind: "shot",
        x: 460 + (i - 1) * 360,
        y: 0,
        w: 340,
        h: 520,
        scriptID: "s1",
        order: i,
        narration: `旁白${i}`,
        visual: `画面${i}：清晨的海边，镜头缓缓推进`,
        seconds: 4,
      })),
    ],
    links: [],
    viewport: { x: 28, y: 24, k: 1 },
  });
}
async function open() {
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(scriptCard()).toBeVisible();
  await expect(opener()).toBeVisible();
}
async function language(lang: string) {
  await go("SetInterfaceLanguage", lang);
}
/** Types the customer's own words into 人物与画风 through the edit button. */
async function write(words: string) {
  await hide();
  await scriptCard().locator(".doc-field-look .doc-edit").click();
  await scriptCard().locator("textarea").fill(words);
  await page.keyboard.press("Escape");
  await expect(scriptCard().locator("textarea")).toHaveCount(0);
}

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if ((req.url ?? "").endsWith("/models")) {
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end(
          JSON.stringify({ data: [{ id: "qa-image" }, { id: "qa-llm" }] }),
        );
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts().flatMap((c) => c.pages())[0];
  await page.waitForFunction(() => !!window.go?.main?.App);
  await page.evaluate(async () => window.go!.main!.App!.ResetDesktopQA());
  await go("SetOnboardingQA", "auto-off", 0, []);
  await go("SetAppearance", "dark");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  page.on("console", (m) => {
    if (m.text().startsWith("You are trying to use a blocker on a POP")) return;
    if (m.type() === "error" || m.type() === "warning")
      problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  // Both kinds of model are there, so the step shows its main button and the 下一步 line (the tallest it gets).
  await go("SaveConnection", {
    kind: "llm",
    name: "QA 语言模型",
    baseURL: `${root}/llm/v1`,
    model: "qa-llm",
    key: "qa-llm-key",
  });
  await go("SaveConnection", {
    name: "QA 图片模型",
    baseURL: `${root}/img/v1`,
    model: "qa-image",
    key: "qa-img-key",
  });
  const c = await go<{ id: string }>("CreateCanvas", "画风预设");
  canvasID = c.id;
});
test.afterAll(async () => {
  await go("SetAppearance", "system").catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await browser?.close();
  server?.closeAllConnections?.();
  await new Promise<void>((r) => server?.close(() => r()));
});

test("人物与画风 has a 选画风 button on its label line; it opens six styles, none pressed, and says they are for the pictures to come", async () => {
  await put("");
  await open();
  expect(await openSteps()).toEqual(["look"]);
  await expect(opener()).toHaveText("选画风");
  await expect(opener()).toHaveAttribute("aria-expanded", "false");
  await expect(opener()).toHaveAttribute("data-look-open", "none");
  await expect(opener()).toHaveAccessibleName("选画风");
  // It stands on the line of the label 人物与画风, which is above the box.
  const top = (sel: string) =>
    scriptCard()
      .locator(sel)
      .first()
      .evaluate((e) => Math.round(e.getBoundingClientRect().top));
  expect(
    Math.abs(
      (await top("[data-look-open]")) -
        (await top(".doc-field-look .doc-label span")),
    ),
  ).toBeLessThan(8);
  await expect(panel()).toHaveCount(0);
  await fits("closed, empty look (zh-CN, dark)");
  await shot("canvas-look-presets.png");
  // Opening it shows the six, in this order.
  await opener().click();
  await expect(opener()).toHaveAttribute("aria-expanded", "true");
  const group = page.getByRole("group", { name: "选一个画风" });
  await expect(group).toBeVisible();
  await expect(group.getByRole("button")).toHaveText([
    "写实电影感",
    "动漫",
    "水彩绘本",
    "3D 卡通",
    "国风水墨",
    "胶片复古",
  ]);
  for (const key of KEYS)
    await expect(chip(key)).toHaveAttribute("aria-pressed", "false");
  await expect(note()).toHaveText("只用于从现在起出的图，已经出过的图不会改。");
  await expect(note()).toHaveAttribute("data-look-note", "note");
  // The keyboard went into the styles; a style shows the sentence it stands for.
  await expect(chip("cinematic")).toBeFocused();
  await expect(chip("anime")).toHaveAttribute(
    "title",
    sentence("zh-CN", "anime"),
  );
  await panelFits("zh-CN");
  await page.screenshot({
    path: path.join(
      process.env.IW_SHOT_DIR ?? docs,
      "canvas-look-presets-open.png",
    ),
  });
  // Escape shuts it and the keyboard is back on the button; nothing was written.
  await page.keyboard.press("Escape");
  await expect(panel()).toBeHidden();
  await expect(opener()).toBeFocused();
  await expect(opener()).toHaveAttribute("aria-expanded", "false");
  await expect(lookField()).toHaveClass(/is-empty/);
  // The 人物与画风 box and the 角色图 slot are as they were.
  await expect(scriptCard().locator(".doc-slot")).toBeVisible();
});

test("picking a style writes its sentence; another replaces it; the same again takes it out", async () => {
  await pick("watercolor");
  await expect(chip("watercolor")).toHaveAttribute("aria-pressed", "true");
  await expect(opener()).toHaveText("水彩绘本");
  expect(await pressedKeys()).toEqual(["watercolor"]);
  await expect(lookField()).toHaveText(sentence("zh-CN", "watercolor"));
  await lookIs(sentence("zh-CN", "watercolor"));
  // The panel stays open to try another; only one is pressed.
  await pick("anime");
  await expect(chip("watercolor")).toHaveAttribute("aria-pressed", "false");
  await expect(chip("anime")).toHaveAttribute("aria-pressed", "true");
  await expect(lookField()).toHaveText(sentence("zh-CN", "anime"));
  await lookIs(sentence("zh-CN", "anime"));
  // The pressed one again takes its sentence out.
  await pick("anime");
  await expect(chip("anime")).toHaveAttribute("aria-pressed", "false");
  expect(await pressedKeys()).toEqual([]);
  await expect(opener()).toHaveText("选画风");
  await expect(lookField()).toHaveClass(/is-empty/);
  await lookIs("");
  await hide();
  // The step stays what it was: still 让镜头像同一个故事, with its 角色图 slot.
  expect(await openSteps()).toEqual(["look"]);
  await expect(scriptCard().locator(".doc-slot")).toBeVisible();
});

test("what the customer wrote is never touched: the sentence goes on a line of its own after it", async () => {
  await write(MINE);
  await lookIs(MINE);
  await pick("ink");
  await lookIs(`${MINE}\n${sentence("zh-CN", "ink")}`);
  await pick("film");
  await lookIs(`${MINE}\n${sentence("zh-CN", "film")}`);
  expect(await pressedKeys()).toEqual(["film"]);
  await pick("film");
  await lookIs(MINE);
  expect(await pressedKeys()).toEqual([]);
  await expect(lookField()).toHaveText(MINE);
  // Words written before and after a sentence stay too.
  await write(`前面的话\n${sentence("zh-CN", "ink")}\n后面的话`);
  await pick("cartoon3d");
  await lookIs(`前面的话\n${sentence("zh-CN", "cartoon3d")}\n后面的话`);
  await pick("cartoon3d");
  await lookIs("前面的话\n后面的话");
  await hide();
});

test("each pick is one undo step, like typing, and redo brings it back", async () => {
  await write(MINE);
  await pick("anime");
  await pick("ink");
  await lookIs(`${MINE}\n${sentence("zh-CN", "ink")}`);
  // The keys of undo are the canvas's: with the styles shut, the keyboard is on the button.
  await hide();
  await page.keyboard.press("Control+z");
  await lookIs(`${MINE}\n${sentence("zh-CN", "anime")}`);
  expect(await pressedKeys()).toEqual(["anime"]);
  await page.keyboard.press("Control+z");
  await lookIs(MINE);
  expect(await pressedKeys()).toEqual([]);
  await page.keyboard.press("Control+y");
  await lookIs(`${MINE}\n${sentence("zh-CN", "anime")}`);
  await page.keyboard.press("Control+y");
  await lookIs(`${MINE}\n${sentence("zh-CN", "ink")}`);
  expect(await pressedKeys()).toEqual(["ink"]);
  // Taking a sentence out is an undo step too.
  await pick("ink");
  await lookIs(MINE);
  await hide();
  await page.keyboard.press("Control+z");
  await lookIs(`${MINE}\n${sentence("zh-CN", "ink")}`);
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await lookIs(MINE);
});

test("a pick while the text is being written ends that writing first, and the words typed so far stay", async () => {
  await scriptCard().locator(".doc-field-look .doc-edit").click();
  await scriptCard().locator("textarea").fill("正在写的话");
  // The button is still there while writing.
  await pick("watercolor");
  await expect(scriptCard().locator("textarea")).toHaveCount(0);
  await lookIs(`正在写的话\n${sentence("zh-CN", "watercolor")}`);
  // Typing is one undo step and the pick another.
  await hide();
  await page.keyboard.press("Control+z");
  await lookIs("正在写的话");
  await pick("watercolor");
  await pick("watercolor");
  await lookIs("正在写的话");
  await hide();
});

test("a sentence changed by hand is simply no longer pressed, and the pressed state survives reopening", async () => {
  await pick("ink");
  await lookIs(`正在写的话\n${sentence("zh-CN", "ink")}`);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(opener()).toBeVisible();
  expect(await pressedKeys()).toEqual(["ink"]);
  await expect(opener()).toHaveText("国风水墨");
  // Close the canvas and open it again.
  await page.goto("http://wails.localhost/#/canvas");
  await open();
  expect(await pressedKeys()).toEqual(["ink"]);
  await show();
  await expect(chip("ink")).toHaveAttribute("aria-pressed", "true");
  // The keyboard goes to the pressed one when the styles open.
  await expect(chip("ink")).toBeFocused();
  // One word of the sentence is changed: nothing is pressed, nothing else happens.
  const edited = sentence("zh-CN", "ink").replace("宣纸", "毛边纸");
  expect(edited).not.toBe(sentence("zh-CN", "ink"));
  await write(`正在写的话\n${edited}`);
  await lookIs(`正在写的话\n${edited}`);
  expect(await pressedKeys()).toEqual([]);
  await show();
  await expect(note()).toHaveAttribute("data-look-note", "note");
  // Picking it writes the sentence again, after the changed one.
  await pick("ink");
  await lookIs(`正在写的话\n${edited}\n${sentence("zh-CN", "ink")}`);
  await write("");
  await lookIs("");
});

test("text kept in one language is recognised after the interface changes language", async () => {
  await language("zh-CN");
  await pick("anime");
  await lookIs(sentence("zh-CN", "anime"));
  await language("en");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(opener()).toBeVisible();
  // The Chinese sentence is still the 动漫 / Anime one.
  await expect(opener()).toHaveText("Anime");
  expect(await pressedKeys()).toEqual(["anime"]);
  await show();
  await expect(
    page.getByRole("group", { name: "Pick a picture style" }),
  ).toBeVisible();
  await expect(chip("anime")).toHaveAttribute("aria-pressed", "true");
  // A pick in English replaces it with the English sentence.
  await pick("film");
  await lookIs(sentence("en", "film"));
  expect(await pressedKeys()).toEqual(["film"]);
  // Back in Chinese the English sentence is the pressed 胶片复古.
  await language("zh-CN");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(opener()).toHaveText("胶片复古");
  expect(await pressedKeys()).toEqual(["film"]);
  await pick("film");
  await lookIs("");
  await hide();
});

test("the text limit holds: with no room nothing changes and a short line says so", async () => {
  const filler = "好".repeat(1000 - 10);
  await put(filler);
  await open();
  await pick("anime");
  await expect(note()).toHaveAttribute("data-look-note", "full");
  await expect(note()).toHaveText("人物与画风里已经没有空位，放不下这个画风。");
  await expect(chip("anime")).toHaveAttribute("aria-pressed", "false");
  expect(await pressedKeys()).toEqual([]);
  // A screen reader is told, politely.
  const live = scriptCard().locator(".doc-field-look [role=status]");
  await expect(live).toHaveAttribute("aria-live", "polite");
  await expect(live).toHaveText("人物与画风里已经没有空位，放不下这个画风。");
  // Nothing was written, and it is not an undo step.
  await page.waitForTimeout(1500);
  expect(await lookStored()).toBe(filler);
  await panelFits("no room (zh-CN)");
  await page.screenshot({
    path: path.join(
      process.env.IW_SHOT_DIR ?? docs,
      "canvas-look-presets-full.png",
    ),
  });
  // A shorter text makes room: the line goes back to its note and the pick works.
  await write("好".repeat(300));
  await show();
  await expect(note()).toHaveAttribute("data-look-note", "note");
  await pick("anime");
  await lookIs(`${"好".repeat(300)}\n${sentence("zh-CN", "anime")}`);
  // Taking a sentence out never needs room.
  const ink = sentence("zh-CN", "ink");
  await hide();
  await put(`${"好".repeat(1000 - 1 - [...ink].length)}\n${ink}`);
  await open();
  expect(await pressedKeys()).toEqual(["ink"]);
  await pick("ink");
  expect(await pressedKeys()).toEqual([]);
  await hide();
});

test("the keyboard opens the styles, Space and Enter pick, Tab and Escape leave, the focus stays and shows", async () => {
  await put("");
  await open();
  await scriptCard().focus();
  await opener().focus();
  await expect(opener()).toBeFocused();
  // The ring is visible.
  const ring = await opener().evaluate((e) => {
    const s = getComputedStyle(e);
    return `${s.outlineStyle}/${s.outlineWidth}`;
  });
  expect(ring).toBe("solid/2px");
  await page.keyboard.press("Enter");
  await expect(panel()).toBeVisible();
  await expect(chip("cinematic")).toBeFocused();
  await page.keyboard.press("Space");
  await lookIs(sentence("zh-CN", "cinematic"));
  await expect(chip("cinematic")).toBeFocused();
  await expect(chip("cinematic")).toHaveAttribute("aria-pressed", "true");
  // Tab goes along the six.
  await page.keyboard.press("Tab");
  await expect(chip("anime")).toBeFocused();
  await page.keyboard.press("Enter");
  await lookIs(sentence("zh-CN", "anime"));
  await expect(chip("anime")).toBeFocused();
  // Enter on a style does not open the text for writing.
  await expect(scriptCard().locator("textarea")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await lookIs("");
  // A pick is told to a screen reader in a polite live region.
  const live = scriptCard().locator(".doc-field-look [role=status]");
  await expect(live).toHaveAttribute("aria-live", "polite");
  await expect(live).toHaveText("已取消画风「动漫」");
  await page.keyboard.press("Enter");
  await expect(live).toHaveText("已选画风「动漫」，写进了人物与画风");
  // Each style has its name and its state for a screen reader.
  await expect(
    page.getByRole("button", { name: "动漫", pressed: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "国风水墨", pressed: false }),
  ).toBeVisible();
  // Tab on the last one leaves: the panel shuts and the keyboard goes on from the button.
  await chip("film").focus();
  await page.keyboard.press("Tab");
  await expect(panel()).toBeHidden();
  await expect(opener()).not.toBeFocused();
  // Shift+Tab on the first one goes back to the button.
  await opener().focus();
  await page.keyboard.press("Enter");
  await expect(panel()).toBeVisible();
  await chip("cinematic").focus();
  await page.keyboard.press("Shift+Tab");
  await expect(panel()).toBeHidden();
  await expect(opener()).toBeFocused();
  // Clicking elsewhere shuts it too.
  await opener().click();
  await expect(panel()).toBeVisible();
  await scriptCard().locator(".doc-kind").click();
  await expect(panel()).toBeHidden();
  await pick("anime");
  await lookIs("");
  await hide();
});

test("it fits the card in all five languages, with every style, dark and light, and passes the accessibility check", async () => {
  const least: Record<string, number> = {};
  for (const mode of ["dark", "light"]) {
    await go("SetAppearance", mode);
    for (const lang of mode === "dark" ? LANGS : ["zh-CN", "en"]) {
      await language(lang);
      await put("");
      await open();
      const label = `${lang}, ${mode}`;
      await fits(`${label}: empty`);
      await show();
      await panelFits(label);
      await axe(`${label}: panel open`);
      // Every style in turn, written by a pick in this language.
      for (const key of KEYS) {
        await chip(key).click();
        await expect(chip(key)).toHaveAttribute("aria-pressed", "true");
        await expect(lookField()).toHaveText(sentence(lang, key));
        await expect(opener()).toHaveText(
          say(lang, `canvas.lookPreset.name.${key}`),
        );
        const r = await fits(`${label}: ${key}`);
        if (mode === "dark")
          least[lang] = Math.min(
            least[lang] ?? 999,
            Math.round(r.slack ?? 999),
          );
      }
      // The words of the step are in the language (the sentence is written in it too).
      await hide();
      const body = await scriptCard()
        .locator('[data-step-body="look"]')
        .innerText();
      expect(body, label).not.toMatch(/canvas\.|\{[a-z]+\}/);
      if (lang !== "zh-CN" && lang !== "ja")
        expect(body, label).not.toMatch(/[一-鿿]/);
      // The customer's own words and a style together.
      await write(MINE);
      await pick("cinematic");
      await fits(`${label}: own words and cinematic`);
      await hide();
      await shot(`canvas-look-presets-${lang}-${mode}.png`);
      await axe(`${label}: closed`);
    }
  }
  console.log("least room left in the step (px):", JSON.stringify(least));
  await go("SetAppearance", "dark");
  await language("zh-CN");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  expect(problems).toEqual([]);
});
