// 画布 (0.9.12) desktop QA: the bottom toolbar made after infinite-canvas: the
// order of its buttons and separators, tooltips with shortcuts in five
// languages, the mode toggle (button and H / V), focus on the selection, the
// delete button that only shows with a selection (and is undone), a narrow
// window that scrolls the bar sideways without touching the zoom controls, the
// onboarding target, light / dark looks and accessibility.
import fs from "node:fs";
import path from "node:path";
import {
  test,
  expect,
  chromium,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { addPicture, pictureButton, pictureMenu } from "./picture-menu";
import { motionSettled } from "./settle";

test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const shots = process.env.CANVAS_SHOTS;
let browser: Browser;
let page: Page;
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
  await page.screenshot({ path: path.join(shots, name) });
}
async function seed(count: number) {
  return page.evaluate(async (count) => {
    const out: { id: string }[] = [];
    for (let i = 0; i < count; i++) {
      const n = i + 1;
      const c = new OffscreenCanvas(300, 200);
      const g = c.getContext("2d")!;
      g.fillStyle = `hsl(${(n * 83) % 360} 50% 45%)`;
      g.fillRect(0, 0, 300, 200);
      const blob = await c.convertToBlob({ type: "image/png" });
      const b64: string = await new Promise((r) => {
        const fr = new FileReader();
        fr.onload = () => r(String(fr.result).split(",")[1]);
        fr.readAsDataURL(blob);
      });
      const asset = await window.go!.main!.App!.ImportImage(
        `toolbar-qa-${n}.png`,
        b64,
      );
      out.push({ id: (asset as { id: string }).id });
    }
    return out;
  }, count);
}

const toolbar = () => page.locator(".canvas-toolbar");
const cards = () => page.locator(".canvas-card");
const zoomBox = () => page.locator(".canvas-zoom").boundingBox();
async function openCanvas() {
  await page.evaluate((id) => {
    window.location.hash = `#/canvas/${id}`;
  }, canvasID);
  await page.locator(".canvas-stage").waitFor();
  await expect(cards()).toHaveCount(2);
}
async function reload() {
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await page.locator(".canvas-stage").waitFor();
  await expect(cards()).toHaveCount(2);
}
/** The bar as one list: a button's name, "|" for a separator. */
async function layout() {
  return page
    .locator(".canvas-toolbar-track")
    .evaluate((track) =>
      [...track.children].map((el) =>
        el.getAttribute("role") === "separator"
          ? "|"
          : el.getAttribute("aria-label"),
      ),
    );
}
async function view() {
  return page.evaluate(() => {
    const m = new DOMMatrix(
      getComputedStyle(document.querySelector(".canvas-layer")!).transform,
    );
    return { x: m.e, y: m.f, k: m.a };
  });
}
/** Hover a button and read the tooltip it shows: its name and its shortcut. */
async function tip(button: Locator, name: string) {
  await page.mouse.move(2, 2);
  await button.hover();
  const t = page
    .locator(".ant-tooltip:not(.ant-tooltip-hidden)")
    .filter({ hasText: name });
  await expect(t).toBeVisible();
  const key = t.locator(".canvas-toolbar-key");
  const note = t.locator(".canvas-toolbar-note");
  return {
    text: (await t.innerText()).trim(),
    key: (await key.count()) ? (await key.innerText()).trim() : "",
    note: (await note.count()) ? (await note.innerText()).trim() : "",
  };
}

test.beforeAll(async () => {
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts()[0].pages()[0];
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") problems.push(m.text());
  });
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "dark");
  // Load the page afresh at the start page: the spec before this one may have
  // left it on a canvas, and a hash change away from an open canvas editor is
  // a blocked navigation the router warns about (it is no way for a customer
  // to leave). It also brings the saved language and appearance in.
  await page.goto("http://wails.localhost/");
  await page.waitForFunction(() => !!window.go?.main?.App);
  assets = await seed(2);
  const made = await go<{ id: string }>("CreateCanvas", "工具栏 QA");
  canvasID = made.id;
  const base = await go<Record<string, unknown>>("GetCanvas", canvasID);
  await go("SaveCanvas", {
    ...base,
    cards: [
      [0, 0],
      [320, 0],
    ].map(([x, y], i) => ({
      id: `t${i}`,
      kind: "image",
      x,
      y,
      w: 240,
      h: 180,
      assetID: assets[i].id,
    })),
    viewport: { x: 200, y: 160, k: 1 },
  });
  await openCanvas();
});

test.afterAll(async () => {
  if (canvasID) await go("DeleteCanvas", canvasID).catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await browser?.close();
  expect(problems).toEqual([]);
});

test("the buttons come in three groups, and delete shows only with a selection", async () => {
  expect(await layout()).toEqual([
    "框选卡片",
    "撤销",
    "重做",
    // Off, and the name says why.
    "移到选中的卡片 — 先选中一张卡片",
    "整理画布",
    "|",
    "添加文字稿",
    "图片",
    "视频生成",
    "音频生成",
    "新建分组",
    "|",
    "生成设置",
  ]);
  await cards().first().click();
  expect(await layout()).toEqual([
    "框选卡片",
    "撤销",
    "重做",
    "移到选中的卡片",
    "整理画布",
    "|",
    "添加文字稿",
    "图片",
    "视频生成",
    "音频生成",
    "新建分组",
    "|",
    "生成设置",
    "|",
    "删除所选（1）",
  ]);
  await page.keyboard.press("Escape");
  await expect(toolbar().locator(".canvas-remove")).toHaveCount(0);
});

/** Where the bar's first button and the bar's right end are. */
async function placeOfBar() {
  const first = (await toolbar().getByRole("button").first().boundingBox())!;
  const bar = (await toolbar().boundingBox())!;
  return { first: first.x, end: bar.x + bar.width };
}

test("selecting a card leaves the bar where it stood; delete joins at its right end", async () => {
  const session = await browser.contexts()[0].newCDPSession(page);
  try {
    // The window the program opens with, and two narrower ones.
    for (const width of [0, 1400, 1300]) {
      if (width)
        await session.send("Emulation.setDeviceMetricsOverride", {
          width,
          height: 800,
          deviceScaleFactor: 1,
          mobile: false,
        });
      await expect
        .poll(async () => {
          const bar = (await toolbar().boundingBox())!;
          const zoom = (await zoomBox())!;
          return zoom.x - (bar.x + bar.width);
        })
        .toBeGreaterThanOrEqual(8);
      const rest = await placeOfBar();
      await cards().first().click();
      await expect(toolbar().locator(".canvas-remove")).toBeVisible();
      await motionSettled(toolbar());
      const selected = await placeOfBar();
      expect(selected.first, `at ${width}`).toBe(rest.first);
      expect(selected.end).toBeGreaterThan(rest.end);
      expect(selected.end).toBeLessThanOrEqual((await zoomBox())!.x - 7);
      // The whole of it: nothing scrolled out of sight.
      expect(
        await toolbar().evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(0);
      await page.keyboard.press("Escape");
      await expect(toolbar().locator(".canvas-remove")).toHaveCount(0);
      expect(await placeOfBar()).toEqual(rest);
    }
  } finally {
    await session.send("Emulation.clearDeviceMetricsOverride");
    await session.detach();
  }
});

test("a press shows on the button, and the bars step back until the pointer is on them", async () => {
  const stage = (await page.locator(".canvas-stage").boundingBox())!;
  const away = () => page.mouse.move(stage.x + 40, stage.y + 40);
  const scale = (button: Locator) =>
    button.locator("svg").evaluate((el) => getComputedStyle(el).scale);
  const colour = (el: Locator) => el.evaluate((e) => getComputedStyle(e).color);
  const buttons = [
    pictureButton(page),
    page.locator(".canvas-zoom").getByRole("button", { name: "放大" }),
  ];
  try {
    for (const button of buttons) {
      await away();
      await motionSettled(page);
      const atRest = await colour(button);
      await button.hover();
      await expect.poll(() => colour(button)).not.toBe(atRest);
      expect(await scale(button)).toBe("none");
      await page.mouse.down();
      await expect.poll(() => scale(button)).toBe("0.9");
      // Let go elsewhere: nothing is pressed.
      await away();
      await page.mouse.up();
      await expect.poll(() => scale(button)).toBe("none");
    }
    // A button that cannot be used does not give way.
    const undo = toolbar().getByRole("button", { name: "撤销" });
    await expect(undo).toHaveAttribute("aria-disabled", "true");
    await undo.hover();
    await page.mouse.down();
    await motionSettled(page);
    expect(await scale(undo)).toBe("none");
    await away();
    await page.mouse.up();
    // Reduced motion: the ground still answers, the icon stays its size.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await buttons[0].hover();
    await page.mouse.down();
    await motionSettled(page);
    expect(await scale(buttons[0])).toBe("none");
    await away();
    await page.mouse.up();
  } finally {
    await page.emulateMedia({ reducedMotion: null });
  }
});

test("the onboarding points at 添加文字稿 in the bar", async () => {
  const target = page.locator('[data-onboarding="add-script"]');
  await expect(target).toHaveCount(1);
  await expect(target).toHaveAccessibleName("添加文字稿");
  expect(await target.evaluate((el) => !!el.closest(".canvas-toolbar"))).toBe(
    true,
  );
});

test("the mode button and H / V switch between hand and box select", async () => {
  const mode = toolbar().locator(".canvas-mode-btn");
  await expect(mode).toHaveAttribute("data-pointer-mode", "hand");
  await expect(mode).toHaveAttribute("aria-pressed", "false");
  // A toggle: the name stays, aria-pressed says whether box select is on.
  await expect(mode).toHaveAccessibleName("框选卡片");
  await expect(mode).toHaveAttribute("aria-keyshortcuts", "V");
  // The tooltip says the mode now; its second line what a click does, and the key.
  expect(await tip(mode, "现在：拖动画面")).toEqual({
    text: "现在：拖动画面\n点一下改为框选卡片V",
    key: "V",
    note: "点一下改为框选卡片V",
  });
  await motionSettled(page);
  await shot("tooltip-mode-hand.png");
  // It answers the pointer like the other buttons.
  const background = () =>
    mode.evaluate((el) => getComputedStyle(el).backgroundColor);
  await page.mouse.move(2, 2);
  const rest = await background();
  await mode.hover();
  await expect.poll(background).not.toBe(rest);
  await mode.click();
  await expect(mode).toHaveAttribute("data-pointer-mode", "select");
  await expect(mode).toHaveAttribute("aria-pressed", "true");
  await expect(mode).toHaveAccessibleName("框选卡片");
  await expect(mode).toHaveAttribute("aria-keyshortcuts", "H");
  expect(await tip(mode, "现在：框选卡片")).toEqual({
    text: "现在：框选卡片\n点一下改为拖动画面H",
    key: "H",
    note: "点一下改为拖动画面H",
  });
  await motionSettled(page);
  await shot("tooltip-mode-select.png");
  await page.mouse.move(2, 2);
  await page.locator(".canvas-stage").focus();
  await page.keyboard.press("h");
  await expect(mode).toHaveAttribute("data-pointer-mode", "hand");
  await page.keyboard.press("v");
  await expect(mode).toHaveAttribute("data-pointer-mode", "select");
  await expect(mode).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("h");
  await expect(mode).toHaveAttribute("data-pointer-mode", "hand");
});

test("focus is off without a selection and moves the view to the selected card", async () => {
  const focus = toolbar().getByRole("button", { name: /^移到选中的卡片/ });
  await expect(focus).toHaveAccessibleName("移到选中的卡片 — 先选中一张卡片");
  await expect(focus).toBeDisabled();
  await expect(focus).toHaveCSS("opacity", "0.4");
  expect(await tip(focus, "移到选中的卡片")).toEqual({
    text: "移到选中的卡片\n先选中一张卡片",
    key: "",
    note: "先选中一张卡片",
  });
  await motionSettled(page);
  await shot("tooltip-focus-off.png");
  const before = await view();
  await focus.click({ force: true });
  expect(await view()).toEqual(before);

  // Select the first card, then carry the view far away from it with Space.
  await cards().first().click();
  await expect(cards().first()).toHaveClass(/is-selected/);
  await expect(focus).toBeEnabled();
  await expect(focus).toHaveAccessibleName("移到选中的卡片");
  const stage = (await page.locator(".canvas-stage").boundingBox())!;
  await page.keyboard.down(" ");
  await page.mouse.move(stage.x + 200, stage.y + 300);
  await page.mouse.down();
  await page.mouse.move(stage.x + 700, stage.y + 100, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up(" ");
  await expect(cards().first()).toHaveClass(/is-selected/);
  const moved = await view();
  expect(moved.x).not.toBe(before.x);

  await focus.click();
  const middle = async () => {
    const b = (await cards().first().boundingBox())!;
    return {
      x: b.x + b.width / 2 - (stage.x + stage.width / 2),
      y: b.y + b.height / 2 - (stage.y + stage.height / 2),
    };
  };
  await expect
    .poll(async () => {
      const d = await middle();
      return Math.abs(d.x) < 2 && Math.abs(d.y) < 2;
    })
    .toBe(true);
  // The zoom stays: the card fits.
  expect((await view()).k).toBe(before.k);
  await page.keyboard.press("Escape");
});

test("delete shows with a selection, takes the cards away, and one undo brings them back", async () => {
  await cards().first().click();
  const del = toolbar().getByRole("button", { name: /^删除所选/ });
  await expect(del).toBeVisible();
  await expect(del).toHaveCSS("opacity", "1");
  await del.click();
  await expect(cards()).toHaveCount(1);
  await expect(del).toHaveCount(0);
  await toolbar().getByRole("button", { name: "撤销" }).click();
  await expect(cards()).toHaveCount(2);
  await page.keyboard.press("Escape");
});

test("the bin is as muted as its neighbours, and red only under the pointer or the keyboard", async () => {
  const colour = (el: Locator) => el.evaluate((e) => getComputedStyle(e).color);
  const danger = () =>
    page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement("span"));
      probe.style.color = "var(--danger)";
      const found = getComputedStyle(probe).color;
      probe.remove();
      return found;
    });
  try {
    for (const mode of ["light", "dark"] as const) {
      await go("SetAppearance", mode);
      await reload();
      await expect(page.locator("html")).toHaveAttribute("data-mode", mode);
      const stage = (await page.locator(".canvas-stage").boundingBox())!;
      const away = () => page.mouse.move(stage.x + 40, stage.y + 40);
      await cards().first().click();
      const bin = toolbar().locator(".canvas-remove");
      const beside = toolbar().getByRole("button", { name: "生成设置" });
      const same = async (what: string) =>
        expect
          .poll(async () => (await colour(bin)) === (await colour(beside)), {
            message: `${mode}: ${what}`,
          })
          .toBe(true);
      const red = async (what: string) => {
        const want = await danger();
        await expect
          .poll(() => colour(bin), { message: `${mode}: ${what}` })
          .toBe(want);
      };
      await away();
      await motionSettled(toolbar());
      await same("pointer away");
      expect(await colour(bin)).not.toBe(await danger());
      await shot(`bin-rest-${mode}.png`);
      // The pointer on the bar, not on the bin.
      await toolbar().getByRole("button", { name: "新建分组" }).hover();
      await same("pointer on the bar");
      await bin.hover();
      await red("pointer on the bin");
      await motionSettled(page);
      await shot(`bin-hover-${mode}.png`);
      await away();
      await same("pointer gone again");
      await beside.focus();
      await page.keyboard.press("Tab");
      await expect(bin).toBeFocused();
      await red("keyboard on the bin");
      await motionSettled(page);
      await shot(`bin-focus-${mode}.png`);
      const axe = await new AxeBuilder({ page })
        .include(".canvas-toolbar")
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      expect(axe.violations).toEqual([]);
      await page.locator(".canvas-stage").focus();
      await page.keyboard.press("Escape");
      await expect(bin).toHaveCount(0);
    }
  } finally {
    await go("SetAppearance", "dark");
    await reload();
  }
});

test("Escape closes a 图片 menu that opened while the keyboard was on the canvas, and keeps the selection", async () => {
  await cards().first().click();
  await expect(cards().first()).toHaveClass(/is-selected/);
  await page.locator(".canvas-stage").focus();
  // Pressed as the 协作助手 presses it: the person's keyboard stays put.
  await pictureButton(page).evaluate((el: HTMLElement) => el.click());
  await expect(pictureMenu(page)).toHaveCount(1);
  await expect(page.locator(".canvas-stage")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(pictureMenu(page)).toHaveCount(0);
  await expect(cards().first()).toHaveClass(/is-selected/);
  await expect(page.locator(".canvas-stage")).toBeFocused();
  // The next one is the canvas's.
  await page.keyboard.press("Escape");
  await expect(cards().first()).not.toHaveClass(/is-selected/);
});

test("keys pressed right after a window starts to open do not reach the cards behind it", async () => {
  for (const open of [
    () => toolbar().getByRole("button", { name: "生成设置" }).click(),
    () => addPicture(page, "一次生成多张"),
  ]) {
    await cards().first().click();
    await expect(cards().first()).toHaveClass(/is-selected/);
    const before = await cards().first().boundingBox();
    // No wait: the window animates open while the focus is still on the button.
    await open();
    await page.keyboard.press("Escape");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Delete");
    await page.keyboard.press("Control+z");
    await expect(page.locator(".ant-modal-wrap:visible")).toHaveCount(1);
    await expect(cards()).toHaveCount(2);
    await expect(cards().first()).toHaveClass(/is-selected/);
    expect(await cards().first().boundingBox()).toEqual(before);
    await page.locator(".ant-modal-wrap:visible .ant-modal-close").click();
    await expect(page.locator(".ant-modal-wrap:visible")).toHaveCount(0);
    await page.keyboard.press("Escape");
  }
});

test("新建分组 with two cards selected wraps them, and one undo takes the group away", async () => {
  await cards().first().click();
  await cards()
    .nth(1)
    .click({ modifiers: ["Shift"] });
  await toolbar().getByRole("button", { name: "新建分组" }).click();
  const group = page.locator(".canvas-card.is-group");
  await expect(group).toHaveCount(1);
  const box = (await group.boundingBox())!;
  for (const id of ["t0", "t1"]) {
    const b = (await page.locator(`[data-card="${id}"]`).boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(box.x);
    expect(b.y).toBeGreaterThanOrEqual(box.y);
    expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width);
    expect(b.y + b.height).toBeLessThanOrEqual(box.y + box.height);
  }
  await toolbar().getByRole("button", { name: "撤销" }).click();
  await expect(group).toHaveCount(0);
  await expect(cards()).toHaveCount(2);
  await page.keyboard.press("Escape");
});

const ENTRIES = ["从作品添加", "导入本机图片", "图片生成", "一次生成多张"];
const items = () => pictureMenu(page).getByRole("menuitem");

test("图片 opens a menu of four entries above the bar, and the mouse closes it", async () => {
  const button = pictureButton(page);
  await expect(button).toHaveAccessibleName("图片");
  await expect(button).toHaveAttribute("aria-haspopup", "menu");
  await expect(button).toHaveAttribute("aria-expanded", "false");
  // Its tooltip is up before the press: it does not stay over the menu.
  await button.hover();
  await expect(page.getByRole("tooltip")).toContainText("图片");
  await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.locator(".ant-tooltip:not(.ant-tooltip-hidden)"),
  ).toHaveCount(0);
  await expect(items()).toHaveCount(4);
  for (const [i, name] of ENTRIES.entries()) {
    await expect(items().nth(i)).toHaveAccessibleName(new RegExp(`^${name}`));
    // An icon, the name, and a line that says what it does.
    await expect(items().nth(i).locator("svg")).toBeVisible();
    await expect(items().nth(i).locator(".canvas-picture-note")).toHaveText(
      /.{6,}/,
    );
  }
  await motionSettled(page);
  const menu = (await pictureMenu(page).boundingBox())!;
  const bar = (await toolbar().boundingBox())!;
  const at = (await button.boundingBox())!;
  expect(menu.y + menu.height).toBeLessThanOrEqual(bar.y);
  expect(
    Math.abs(menu.x + menu.width / 2 - (at.x + at.width / 2)),
  ).toBeLessThanOrEqual(1);
  // A second press on the button closes it, and so does a press elsewhere.
  await button.click();
  await expect(pictureMenu(page)).toHaveCount(0);
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await button.click();
  await expect(pictureMenu(page)).toHaveCount(1);
  const stage = (await page.locator(".canvas-stage").boundingBox())!;
  await page.mouse.click(stage.x + 40, stage.y + 40);
  await expect(pictureMenu(page)).toHaveCount(0);
});

test("the keyboard opens the 图片 menu, walks it and leaves it, and the selection stays", async () => {
  await cards().first().click();
  await expect(cards().first()).toHaveClass(/is-selected/);
  const button = pictureButton(page);
  await button.focus();
  for (const [key, first] of [
    ["Enter", 0],
    ["Space", 0],
    ["ArrowUp", 3],
    ["ArrowDown", 0],
  ] as const) {
    await page.keyboard.press(key);
    await expect(items().nth(first), key).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(pictureMenu(page)).toHaveCount(0);
    await expect(button).toBeFocused();
    // The Escape stayed in the menu.
    await expect(cards().first()).toHaveClass(/is-selected/);
  }
  // Reached by Tab, its tooltip is up: the menu still takes the first Escape.
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  // (The tooltip of the button before it may still be on its way out.)
  await expect(
    page
      .locator(".ant-tooltip:not(.ant-tooltip-hidden)")
      .filter({ hasText: "图片" }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(items().first()).toBeFocused();
  await expect(
    page.locator(".ant-tooltip:not(.ant-tooltip-hidden)"),
  ).toHaveCount(0);
  await page.keyboard.press("ArrowDown");
  await expect(items().nth(1)).toBeFocused();
  await page.keyboard.press("End");
  await expect(items().nth(3)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(items().first()).toBeFocused();
  // Delete is not for the cards while the menu has the keyboard.
  await page.keyboard.press("Delete");
  await expect(cards()).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
  await expect(cards().first()).toHaveClass(/is-selected/);
  // Enter chooses; the window it opens gives the keyboard back to the button.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toContainText("从作品添加图片");
  await expect(pictureMenu(page)).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => !!document.activeElement?.closest(".ant-modal-wrap")),
    )
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.locator(".ant-modal-wrap:visible")).toHaveCount(0);
  await expect(button).toBeFocused();
  // Tab goes on from the button.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(pictureMenu(page)).toHaveCount(0);
  await expect(
    toolbar().getByRole("button", { name: "视频生成" }),
  ).toBeFocused();
  await page.locator(".canvas-stage").focus();
  await page.keyboard.press("Escape");
});

test("从作品添加 and 一次生成多张 open their windows, 图片生成 adds a card, 导入本机图片 asks the program for files", async () => {
  const close = async () => {
    await page.locator(".ant-modal-wrap:visible .ant-modal-close").click();
    await expect(page.locator(".ant-modal-wrap:visible")).toHaveCount(0);
  };
  await addPicture(page, "从作品添加");
  await expect(page.getByRole("dialog")).toContainText("从作品添加图片");
  await close();
  await addPicture(page, "一次生成多张");
  await expect(page.getByRole("dialog")).toContainText("一次生成多张");
  await close();
  await addPicture(page, "图片生成");
  await expect(cards()).toHaveCount(3);
  // The new card is selected, with its prompt ready to be written.
  await expect(page.getByRole("textbox", { name: "画面提示词" })).toBeFocused();
  await toolbar().getByRole("button", { name: "撤销" }).click();
  await expect(cards()).toHaveCount(2);
  // The system's file dialog is not shown here: the call is counted instead.
  await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    const app = window.go!.main!.App!;
    w.__importCalls = 0;
    w.__importReal = app.ImportFiles;
    app.ImportFiles = (async () => {
      (w.__importCalls as number)++;
      return [];
    }) as never;
  });
  try {
    await addPicture(page, "导入本机图片");
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as { __importCalls: number }).__importCalls,
        ),
      )
      .toBe(1);
    await expect(cards()).toHaveCount(2);
  } finally {
    await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      window.go!.main!.App!.ImportFiles = w.__importReal as never;
    });
  }
});

test("while an import runs the 图片 button turns, and only importing waits", async () => {
  await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    const app = window.go!.main!.App!;
    w.__importCalls = 0;
    w.__importReal = app.ImportFiles;
    app.ImportFiles = (() => {
      (w.__importCalls as number)++;
      return new Promise((resolve) => {
        w.__importDone = () => resolve([]);
      });
    }) as never;
  });
  const button = pictureButton(page);
  try {
    await addPicture(page, "导入本机图片");
    await expect(button).toHaveClass(/is-busy/);
    await expect(button).toBeEnabled();
    await button.click();
    const off = items().nth(1);
    await expect(off).toHaveAttribute("aria-disabled", "true");
    await expect(off).toContainText("另一项操作正在进行，做完再导入");
    for (const i of [0, 2, 3])
      await expect(items().nth(i)).not.toHaveAttribute("aria-disabled");
    // It is reached, and does nothing.
    await expect(items().first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(off).toBeFocused();
    await page.keyboard.press("Enter");
    await off.click({ force: true });
    await expect(pictureMenu(page)).toHaveCount(1);
    expect(
      await page.evaluate(
        () => (window as unknown as { __importCalls: number }).__importCalls,
      ),
    ).toBe(1);
    await page.keyboard.press("Escape");
  } finally {
    await page.evaluate(() => {
      const w = window as unknown as Record<string, any>;
      w.__importDone?.();
      window.go!.main!.App!.ImportFiles = w.__importReal;
    });
  }
  await expect(button).not.toHaveClass(/is-busy/);
});

test("the keyboard reaches every button in order and Space or Enter presses it", async () => {
  const names = (await layout()).filter((n) => n !== "|");
  const buttons = toolbar().getByRole("button");
  await expect(buttons).toHaveCount(names.length);
  await buttons.first().focus();
  const seen: string[] = [];
  for (let i = 0; i < names.length; i++) {
    seen.push(
      await page.evaluate(
        () => document.activeElement?.getAttribute("aria-label") ?? "",
      ),
    );
    await page.keyboard.press("Tab");
  }
  // A button that cannot be used now is still reached (its tooltip says why).
  expect(seen).toEqual(names);
  // Space presses the mode button, Enter the group button.
  const mode = toolbar().locator(".canvas-mode-btn");
  await mode.focus();
  await page.keyboard.press("Space");
  await expect(mode).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Enter");
  await expect(mode).toHaveAttribute("aria-pressed", "false");
  const group = toolbar().getByRole("button", { name: "新建分组" });
  await group.focus();
  await expect(group).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator(".canvas-card.is-group")).toHaveCount(1);
  await toolbar().getByRole("button", { name: "撤销" }).click();
  await expect(page.locator(".canvas-card.is-group")).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("tooltips name the button and show its shortcut, in five languages", async () => {
  const langs = [
    {
      lang: "zh-CN",
      undo: "撤销",
      group: "新建分组",
      now: "现在：拖动画面",
      next: "点一下改为框选卡片",
      focus: "移到选中的卡片",
      need: "先选中一张卡片",
      del: "删除所选",
      note: "只从画布上拿掉，图片仍在作品里",
    },
    {
      lang: "en",
      undo: "Undo",
      group: "New group",
      now: "Now: Hand mode",
      next: "Click to switch to Select mode",
      focus: "Center on selection",
      need: "Select a card first",
      del: "Delete selected",
      note: "Only removes them from the canvas; the images stay in your works",
    },
    {
      lang: "vi",
      undo: "Hoàn tác",
      group: "Nhóm mới",
      now: "Hiện tại: Chế độ bàn tay",
      next: "Bấm để chuyển sang Chế độ chọn khung",
      focus: "Căn giữa mục đã chọn",
      need: "Hãy chọn một thẻ trước",
      del: "Xóa mục đã chọn",
      note: "Chỉ gỡ khỏi canvas, ảnh vẫn nằm trong tác phẩm",
    },
    {
      lang: "ja",
      undo: "元に戻す",
      group: "新規グループ",
      now: "現在：ハンドモード",
      next: "クリックで選択モードに切り替え",
      focus: "選択を中央に表示",
      need: "先にカードを選択してください",
      del: "選択を削除",
      note: "キャンバスから外すだけで、画像は作品に残ります",
    },
    {
      lang: "ko",
      undo: "실행 취소",
      group: "새 그룹",
      now: "현재: 손 도구 모드",
      next: "누르면 선택 모드로 바뀝니다",
      focus: "선택 항목 가운데로",
      need: "먼저 카드를 선택하세요",
      del: "선택 삭제",
      note: "캔버스에서만 빼며 이미지는 작품에 남습니다",
    },
  ];
  for (const l of langs) {
    await go("SetInterfaceLanguage", l.lang);
    await reload();
    const bar = toolbar();
    // The undo button cannot be used yet and still tells what it is.
    const named = (name: string) =>
      bar.getByRole("button", { name, exact: true });
    const undo = await tip(named(l.undo), l.undo);
    expect(undo).toEqual({ text: `${l.undo}Ctrl+Z`, key: "Ctrl+Z", note: "" });
    const group = await tip(named(l.group), l.group);
    expect(group.key).toBe("Ctrl+G");
    // In hand mode: that, and then box select, whose key is V.
    const mode = await tip(bar.locator(".canvas-mode-btn"), l.now);
    expect(mode).toEqual({
      text: `${l.now}\n${l.next}V`,
      key: "V",
      note: `${l.next}V`,
    });
    // No shortcut for focus: the name, and why it is off.
    const off = `${l.focus} — ${l.need}`;
    const focus = await tip(named(off), l.focus);
    expect(focus).toEqual({
      text: `${l.focus}\n${l.need}`,
      key: "",
      note: l.need,
    });
    await cards().first().click();
    await expect(named(l.focus)).toBeEnabled();
    const del = await tip(bar.locator(".canvas-remove"), l.del);
    expect(del.key).toBe("Delete");
    // The second, muted line says the images stay in the works.
    expect(del.note).toBe(l.note);
    await page.keyboard.press("Escape");
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await reload();
});

test("the bar looks as specified in dark and light, and passes axe", async () => {
  for (const mode of ["dark", "light"] as const) {
    await go("SetAppearance", mode);
    await reload();
    await expect(page.locator("html")).toHaveAttribute("data-mode", mode);
    const look = await page.evaluate(() => {
      const bar = document.querySelector(".canvas-toolbar")!;
      const stage = document.querySelector(".canvas-stage")!;
      const b = bar.getBoundingClientRect();
      const s = stage.getBoundingClientRect();
      const cs = getComputedStyle(bar);
      const btn = bar
        .querySelector(".canvas-toolbar-btn")!
        .getBoundingClientRect();
      const sep = bar
        .querySelector(".canvas-toolbar-sep")!
        .getBoundingClientRect();
      const icon = bar.querySelector("svg")!.getBoundingClientRect();
      return {
        h: b.height,
        radius: cs.borderTopLeftRadius,
        bottom: Math.round(s.bottom - b.bottom),
        centre: Math.round(b.left + b.width / 2 - (s.left + s.width / 2)),
        blur: cs.backdropFilter,
        bg: cs.backgroundColor,
        shadow: cs.boxShadow,
        btn: [btn.width, btn.height],
        sep: [sep.width, sep.height],
        icon: [icon.width, icon.height],
      };
    });
    expect(look.h).toBe(56);
    expect(look.radius).toBe("14px");
    expect(look.bottom).toBe(20);
    expect(Math.abs(look.centre)).toBeLessThanOrEqual(1);
    expect(look.blur).toContain("blur");
    expect(look.shadow).not.toBe("none");
    expect(look.btn).toEqual([32, 32]);
    expect(look.sep).toEqual([1, 24]);
    expect(look.icon).toEqual([16, 16]);
    // The zoom controls' middle is the bar's: the two stand in one line.
    const zoom = (await zoomBox())!;
    const bar = (await toolbar().boundingBox())!;
    expect(zoom.y + zoom.height / 2).toBe(bar.y + bar.height / 2);
    await motionSettled(page);
    await shot(`toolbar-rest-${mode}.png`);
    // The 图片 menu, open.
    await pictureButton(page).click();
    await motionSettled(page);
    await shot(`picture-menu-${mode}.png`);
    const inMenu = await new AxeBuilder({ page })
      .include(".canvas-picture-menu")
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(inMenu.violations).toEqual([]);
    await page.keyboard.press("Escape");
    // Dark panel in the dark appearance, light panel in the light one.
    const [r, g, b] = (look.bg.match(/[\d.]+/g) ?? []).map(Number);
    const lum = (r + g + b) / 3;
    if (mode === "dark") expect(lum).toBeLessThan(80);
    else expect(lum).toBeGreaterThan(200);
    await cards().first().click();
    await page.mouse.move(700, 600);
    await page.waitForTimeout(400);
    await motionSettled(page);
    await shot(`toolbar-${mode}.png`);
    const axe = await new AxeBuilder({ page })
      .include(".canvas-toolbar")
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(axe.violations).toEqual([]);
    await page.keyboard.press("Escape");
  }
  await go("SetAppearance", "dark");
  await reload();
});

test("in forced colors a button that cannot be used is drawn in the disabled colour", async () => {
  await page.emulateMedia({ forcedColors: "active" });
  try {
    const colour = (name: string) =>
      toolbar()
        .getByRole("button", { name, exact: true })
        .evaluate((el) => getComputedStyle(el).color);
    // Undo has nothing to undo; 添加文字稿 can always be used.
    await expect(
      toolbar().getByRole("button", { name: "撤销" }),
    ).toHaveAttribute("aria-disabled", "true");
    // The colour and the opacity change over a moment.
    const enabled = await colour("添加文字稿");
    await expect.poll(() => colour("撤销")).not.toBe(enabled);
    await expect(toolbar().getByRole("button", { name: "撤销" })).toHaveCSS(
      "opacity",
      "1",
    );
  } finally {
    await page.emulateMedia({ forcedColors: "none" });
  }
});

test("a narrow window keeps the bar centred as long as it can, then scrolls it sideways clear of the zoom controls", async () => {
  const session = await browser.contexts()[0].newCDPSession(page);
  const resize = (width: number, height: number) =>
    session.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  try {
    await resize(1400, 800);
    await expect
      .poll(async () => {
        const bar = (await toolbar().boundingBox())!;
        const stage = (await page.locator(".canvas-stage").boundingBox())!;
        return Math.abs(bar.x + bar.width / 2 - (stage.x + stage.width / 2));
      })
      .toBeLessThanOrEqual(1);
    expect(
      await toolbar().evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);

    // The smallest window the program allows.
    await resize(800, 600);
    await expect
      .poll(() =>
        toolbar().evaluate((el) => el.scrollWidth > el.clientWidth + 1),
      )
      .toBe(true);
    const narrow = (await toolbar().boundingBox())!;
    const zoom = (await zoomBox())!;
    const stage = (await page.locator(".canvas-stage").boundingBox())!;
    expect(narrow.x).toBeGreaterThanOrEqual(stage.x);
    expect(narrow.x + narrow.width).toBeLessThanOrEqual(zoom.x);
    // The buttons keep their size and the bar scrolls instead.
    const sizes = await toolbar()
      .locator(".canvas-toolbar-btn")
      .evaluateAll((els) =>
        els.map((e) => Math.round(e.getBoundingClientRect().width)),
      );
    expect(sizes.every((w) => w === 32)).toBe(true);
    // The last button is reached by scrolling.
    await toolbar().evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    const last = (await toolbar()
      .getByRole("button", { name: "生成设置" })
      .boundingBox())!;
    expect(last.x + last.width).toBeLessThanOrEqual(narrow.x + narrow.width);
    expect(await zoomBox()).toEqual(zoom);
    await shot("toolbar-narrow.png");

    // The menu of a button in the scrolled bar stays inside the stage.
    for (const scroll of [0, 10000]) {
      await toolbar().evaluate((el, to) => {
        el.scrollLeft = to;
      }, scroll);
      await pictureButton(page).click();
      await expect(items()).toHaveCount(4);
      await motionSettled(page);
      const menu = (await pictureMenu(page).boundingBox())!;
      expect(menu.x).toBeGreaterThanOrEqual(stage.x);
      expect(menu.x + menu.width).toBeLessThanOrEqual(stage.x + stage.width);
      expect(menu.y).toBeGreaterThanOrEqual(stage.y);
      expect(menu.y + menu.height).toBeLessThanOrEqual(narrow.y);
      if (!scroll) await shot("picture-menu-narrow.png");
      await page.keyboard.press("Escape");
      await expect(pictureMenu(page)).toHaveCount(0);
    }
  } finally {
    await session.send("Emulation.clearDeviceMetricsOverride");
    await session.detach();
  }
});
