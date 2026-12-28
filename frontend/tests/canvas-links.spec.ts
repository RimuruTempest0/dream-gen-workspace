// 画布 (0.9.6) desktop QA: the 角色图 and 参考图 slots on the cards. A 文字稿 card
// always shows "角色图 + 添加", a 镜头 card "参考图 + 添加"; the picker takes an
// image that is on the canvas or one from the works (which is put on the canvas
// as an image card first, all as one undo step); a picture in a slot can be
// unlinked; a full slot (four, the 角色图 of the script counted with a shot's
// own) offers no "+". Keyboard, five languages, 明 and 暗. The cards are put on
// the canvas directly: no AI model or image service is called, nothing is billed.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
let browser: Browser, page: Page;
let canvasID = "";
let assets: { id: string; name: string; w: number; h: number }[] = [];
const problems: string[] = [];

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
// Pictures drawn in the page and saved as works.
async function seed(count: number) {
  return page.evaluate(async (count) => {
    const out: { id: string; name: string; w: number; h: number }[] = [];
    for (let i = 0; i < count; i++) {
      const n = i + 1;
      const w = 400;
      const h = 300;
      const c = new OffscreenCanvas(w, h);
      const g = c.getContext("2d")!;
      g.fillStyle = `hsl(${(n * 53) % 360} 55% 45%)`;
      g.fillRect(0, 0, w, h);
      g.fillStyle = "#fff";
      g.font = "bold 120px sans-serif";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(String(n), w / 2, h / 2);
      const blob = await c.convertToBlob({ type: "image/png" });
      const b64: string = await new Promise((r) => {
        const fr = new FileReader();
        fr.onload = () => r(String(fr.result).split(",")[1]);
        fr.readAsDataURL(blob);
      });
      const name = `link-${n}.png`;
      const asset = await window.go!.main!.App!.ImportImage(name, b64);
      out.push({ id: (asset as { id: string }).id, name, w, h });
    }
    return out;
  }, count);
}
type Stored = {
  revision: number;
  cards: { id: string; kind: string; assetID?: string }[];
  links: { id: string; from: string; to: string; role: string }[];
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
const scriptCard = () => page.locator(".canvas-card.is-script");
const shotCard = () => page.locator(".canvas-card.is-shot");
const imageCards = () => page.locator(".canvas-card:not(.is-doc)");
const characterSlot = () => scriptCard().locator("[data-slot=character]");
const referenceSlot = () => shotCard().locator("[data-slot=reference]");
const picker = () => page.getByRole("dialog");
/** The keyboard has moved into the open dialog (the dialog takes it once it has appeared). */
const focusInDialog = () =>
  expect
    .poll(() =>
      page.evaluate(() => !!document.activeElement?.closest(".ant-modal")),
    )
    .toBe(true);
async function openEditor() {
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(page.locator(".canvas-stage")).toBeVisible();
  await expect(scriptCard()).toBeVisible();
}
/** The canvas with one script, one shot and two image cards, nothing linked. */
async function reset() {
  // Leave the editor first (it saves what it holds), so it opens afresh.
  await page.goto("http://wails.localhost/#/canvas");
  await expect(page.locator(".canvas-stage")).toHaveCount(0);
  await page.waitForTimeout(400);
  const c = await go<Record<string, unknown>>("GetCanvas", canvasID);
  const text = "清晨的海边，风很轻。";
  await go("SaveCanvas", {
    ...c,
    cards: [
      {
        id: "s1",
        kind: "script",
        x: 0,
        y: 0,
        w: 380,
        h: 448,
        text,
        splitAt: await go("ScriptFingerprint", text),
      },
      {
        id: "h1",
        kind: "shot",
        x: 440,
        y: 0,
        w: 340,
        h: 560,
        scriptID: "s1",
        order: 1,
        narration: text,
        visual: "画面1：清晨的海边",
        seconds: 4,
      },
      {
        id: "i1",
        kind: "image",
        x: 0,
        y: 500,
        w: 200,
        h: 150,
        assetID: assets[0].id,
      },
      {
        id: "i2",
        kind: "image",
        x: 240,
        y: 500,
        w: 200,
        h: 150,
        assetID: assets[1].id,
      },
    ],
    links: [],
    viewport: { x: 28, y: 24, k: 1 },
  });
  await openEditor();
  await expect(imageCards()).toHaveCount(2);
}

test.beforeAll(async () => {
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts().flatMap((c) => c.pages())[0];
  await page.waitForFunction(() => !!window.go?.main?.App);
  await page.evaluate(async () => window.go!.main!.App!.ResetDesktopQA());
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("SetAppearance", "dark");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  page.on("console", (m) => {
    if (m.text().startsWith("You are trying to use a blocker on a POP")) return;
    if (m.type() === "error" || m.type() === "warning")
      problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  assets = await seed(7);
  const c = await go<{ id: string }>("CreateCanvas", "连线的空位");
  canvasID = c.id;
  await reset();
});
test.afterAll(async () => {
  await go("SetAppearance", "system").catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await browser?.close();
});

test("the cards always show their slot: 角色图 on the script, 参考图 on the shot", async () => {
  await expect(characterSlot()).toBeVisible();
  await expect(characterSlot()).toContainText("角色图");
  await expect(
    characterSlot().getByRole("button", { name: "添加角色图" }),
  ).toBeVisible();
  await expect(characterSlot()).toContainText("添加");
  await expect(referenceSlot()).toContainText("参考图");
  await expect(
    referenceSlot().getByRole("button", { name: "添加参考图" }),
  ).toBeVisible();
  // Looking changed nothing.
  await saved();
  expect((await stored()).links).toHaveLength(0);
});

test("an image that is on the canvas goes into the slot of a shot, and the picture shows", async () => {
  await referenceSlot().getByRole("button", { name: "添加参考图" }).click();
  await expect(picker()).toContainText("选择参考图");
  // The canvas's own images come first; the works are the other tab.
  await expect(
    picker().getByRole("tab", { name: "画布上的图片" }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(picker().getByRole("tab", { name: "作品与素材" })).toBeVisible();
  const confirm = picker().getByRole("button", { name: /^添加 \d+ 张$/ });
  await expect(confirm).toBeDisabled();
  await picker().getByRole("button", { name: "画布上的图片 1" }).click();
  await expect(picker().locator("[data-pick-status]")).toContainText(
    "已选 1 张，还能再选 3 张",
  );
  await confirm.click();
  await expect(picker()).toBeHidden();
  await expect(referenceSlot().locator(".doc-slot-thumb")).toHaveCount(1);
  await expect(page.locator(".canvas-links line.is-reference")).toHaveCount(1);
  // The announcement for a screen reader.
  await expect(page.getByRole("status").last()).toContainText(
    "已添加 1 张参考图",
  );
  await saved();
  const now = await stored();
  expect(now.links).toHaveLength(1);
  expect(now.links[0]).toMatchObject({
    from: "i1",
    to: "h1",
    role: "reference",
  });
  // No new card: the image was already there.
  expect(now.cards.filter((c) => c.kind === "image")).toHaveLength(2);
});

test("a picture in the slot is taken out with its own button, one undo step", async () => {
  await referenceSlot().getByRole("button", { name: "断开图片 1" }).click();
  await expect(referenceSlot().locator(".doc-slot-thumb")).toHaveCount(0);
  await expect(page.locator(".canvas-links line")).toHaveCount(0);
  await saved();
  expect((await stored()).links).toHaveLength(0);
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(referenceSlot().locator(".doc-slot-thumb")).toHaveCount(1);
  await expect(page.locator(".canvas-links line.is-reference")).toHaveCount(1);
  // Undo the link itself: the slot is empty again.
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(referenceSlot().locator(".doc-slot-thumb")).toHaveCount(0);
  await saved();
  expect((await stored()).links).toHaveLength(0);
});

test("an image from the works is put on the canvas first, then linked: one undo step", async () => {
  await characterSlot().getByRole("button", { name: "添加角色图" }).click();
  await expect(picker()).toContainText("选择角色图");
  await picker().getByRole("tab", { name: "作品与素材" }).click();
  await picker().getByRole("button", { name: "选择 link-3.png" }).click();
  await picker()
    .getByRole("button", { name: /^添加 1 张$/ })
    .click();
  await expect(picker()).toBeHidden();
  // A new image card, and the link from it to the script (the line is solid).
  await expect(imageCards()).toHaveCount(3);
  await expect(characterSlot().locator(".doc-slot-thumb")).toHaveCount(1);
  await expect(page.locator(".canvas-links line.is-character")).toHaveCount(1);
  await saved();
  const now = await stored();
  const card = now.cards.find((c) => c.assetID === assets[2].id)!;
  expect(card.kind).toBe("image");
  expect(now.links).toHaveLength(1);
  expect(now.links[0]).toMatchObject({
    from: card.id,
    to: "s1",
    role: "character",
  });
  // One undo takes back the card and the link together.
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(imageCards()).toHaveCount(2);
  await expect(characterSlot().locator(".doc-slot-thumb")).toHaveCount(0);
  await saved();
  const undone = await stored();
  expect(undone.links).toHaveLength(0);
  expect(undone.cards.filter((c) => c.kind === "image")).toHaveLength(2);
  // And one redo brings both back.
  await page.getByRole("button", { name: "重做" }).click();
  await expect(imageCards()).toHaveCount(3);
  await expect(characterSlot().locator(".doc-slot-thumb")).toHaveCount(1);
});

test("an image that is on the canvas already is linked, not put on the canvas twice", async () => {
  await reset();
  await referenceSlot().getByRole("button", { name: "添加参考图" }).click();
  await picker().getByRole("tab", { name: "作品与素材" }).click();
  // link-1 has a card (i1): the works list says so, and the card is used.
  await expect(
    picker().getByRole("button", { name: "选择 link-1.png" }),
  ).toContainText("已在画布上");
  await picker().getByRole("button", { name: "选择 link-1.png" }).click();
  await picker()
    .getByRole("button", { name: /^添加 1 张$/ })
    .click();
  await expect(imageCards()).toHaveCount(2);
  await saved();
  expect((await stored()).links[0]).toMatchObject({ from: "i1", to: "h1" });
});

test("a slot takes four: the 角色图 count against a shot's own, then no more +", async () => {
  await reset();
  await characterSlot().getByRole("button", { name: "添加角色图" }).click();
  await picker().getByRole("tab", { name: "作品与素材" }).click();
  for (const n of [1, 2, 3])
    await picker()
      .getByRole("button", { name: `选择 link-${n}.png` })
      .click();
  await expect(picker().locator("[data-pick-status]")).toContainText(
    "已选 3 张，还能再选 1 张",
  );
  await picker()
    .getByRole("button", { name: /^添加 3 张$/ })
    .click();
  await expect(characterSlot().locator(".doc-slot-thumb")).toHaveCount(3);
  // The shot has room for one more only: the script's three are counted.
  await expect(referenceSlot()).toContainText("还能加 1 张");
  await referenceSlot().getByRole("button", { name: "添加参考图" }).click();
  await picker().getByRole("tab", { name: "作品与素材" }).click();
  // A picture that already takes a place cannot be picked again.
  await expect(
    picker().getByRole("button", { name: "选择 link-1.png" }),
  ).toBeDisabled();
  await picker().getByRole("button", { name: "选择 link-4.png" }).click();
  // Full: nothing else can be ticked.
  await expect(
    picker().getByRole("button", { name: "选择 link-5.png" }),
  ).toBeDisabled();
  await picker()
    .getByRole("button", { name: /^添加 1 张$/ })
    .click();
  await expect(referenceSlot().locator(".doc-slot-thumb")).toHaveCount(1);
  // Four places taken: the shot shows why it is full, and offers no +.
  await expect(
    referenceSlot().getByRole("button", { name: "添加参考图" }),
  ).toHaveCount(0);
  await expect(referenceSlot().locator("[data-slot-full]")).toContainText(
    "已满",
  );
  // The script's own slot still has its place.
  await expect(
    characterSlot().getByRole("button", { name: "添加角色图" }),
  ).toBeVisible();
  await saved();
  const now = await stored();
  expect(now.links.filter((l) => l.role === "character")).toHaveLength(3);
  expect(now.links.filter((l) => l.role === "reference")).toHaveLength(1);
  // Taking one out gives the + back.
  await referenceSlot().getByRole("button", { name: "断开图片 1" }).click();
  await expect(
    referenceSlot().getByRole("button", { name: "添加参考图" }),
  ).toBeVisible();
});

test("the keyboard reaches the slot, opens the picker and gets the focus back", async () => {
  await reset();
  await scriptCard().focus();
  const add = characterSlot().getByRole("button", { name: "添加角色图" });
  // The card is focused: its buttons are in the Tab order.
  await add.focus();
  await expect(add).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(picker()).toContainText("选择角色图");
  await focusInDialog();
  await page.keyboard.press("Escape");
  await expect(picker()).toBeHidden();
  await expect(add).toBeFocused();
  // Nothing was linked by looking.
  await saved();
  expect((await stored()).links).toHaveLength(0);
  // Pick with the keyboard only.
  await page.keyboard.press("Enter");
  await focusInDialog();
  await picker().getByRole("button", { name: "画布上的图片 2" }).focus();
  await page.keyboard.press("Space");
  await picker()
    .getByRole("button", { name: /^添加 1 张$/ })
    .focus();
  await page.keyboard.press("Enter");
  await expect(picker()).toBeHidden();
  await expect(characterSlot().locator(".doc-slot-thumb")).toHaveCount(1);
  const unlink = characterSlot().getByRole("button", {
    name: "断开图片 1",
  });
  await unlink.focus();
  await page.keyboard.press("Enter");
  await expect(characterSlot().locator(".doc-slot-thumb")).toHaveCount(0);
});

test("a link follows its card while it is dragged or resized, and stays with a card that is put back", async () => {
  await reset();
  // i1 is already a character image of the script.
  await page.goto("http://wails.localhost/#/canvas");
  await expect(page.locator(".canvas-stage")).toHaveCount(0);
  await page.waitForTimeout(400);
  const c = await go<Record<string, unknown>>("GetCanvas", canvasID);
  await go("SaveCanvas", {
    ...c,
    links: [{ id: "l1", from: "i1", to: "s1", role: "character" }],
  });
  await openEditor();
  const line = page.locator(".canvas-links line.is-character");
  const image = page.locator('[data-card="i1"]');
  /** The end of the line at the image, and the middle of the image as it is drawn. */
  const end = () =>
    line.evaluate((el) => ({
      x: Number(el.getAttribute("x1")),
      y: Number(el.getAttribute("y1")),
    }));
  const middle = () =>
    image.evaluate((el: HTMLElement) => {
      const at = new DOMMatrix(el.style.transform);
      return {
        x: at.m41 + parseFloat(el.style.width) / 2,
        y: at.m42 + parseFloat(el.style.height) / 2,
      };
    });
  const home = await end();
  expect(home).toEqual(await middle());
  const grab = async () => {
    const b = (await image.boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };

  // Dragged: the line is at the card before the mouse is let go.
  const from = await grab();
  await page.mouse.move(from.x + 90, from.y + 30, { steps: 5 });
  await expect.poll(end).not.toEqual(home);
  expect(await end()).toEqual(await middle());
  await page.mouse.up();
  await saved();
  const dragged = await end();
  expect(dragged).toEqual(await middle());

  // Resized by its corner: the same.
  const se = (await image.locator(".canvas-handle-se").boundingBox())!;
  await page.mouse.move(se.x + se.width / 2, se.y + se.height / 2);
  await page.mouse.down();
  await page.mouse.move(se.x + 60, se.y + 45, { steps: 5 });
  await expect.poll(end).not.toEqual(dragged);
  expect(await end()).toEqual(await middle());
  await page.mouse.up();
  await saved();
  const resized = await end();

  // Dropped on the shot with Alt: it is linked and goes back, and its line with it.
  const shot = (await shotCard().boundingBox())!;
  const at = await grab();
  await page.mouse.move(
    (at.x + shot.x + shot.width / 2) / 2,
    (at.y + shot.y + shot.height / 2) / 2,
    { steps: 4 },
  );
  await page.mouse.move(shot.x + shot.width / 2, shot.y + shot.height / 2, {
    steps: 4,
  });
  await expect.poll(end).not.toEqual(resized);
  await page.keyboard.down("Alt");
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await expect(page.locator(".canvas-links line.is-reference")).toHaveCount(1);
  await expect.poll(end).toEqual(resized);
  expect(await middle()).toEqual(resized);
  await saved();
});

test("the slots and the picker pass the accessibility check in 明 and 暗, and read in five languages", async () => {
  await reset();
  await referenceSlot().getByRole("button", { name: "添加参考图" }).click();
  await picker().getByRole("button", { name: "画布上的图片 1" }).click();
  await picker()
    .getByRole("button", { name: /^添加 1 张$/ })
    .click();
  for (const mode of ["dark", "light"]) {
    await go("SetAppearance", mode);
    await page.reload();
    await expect(referenceSlot()).toBeVisible();
    const results = await new AxeBuilder({ page })
      .include(".canvas-layer")
      .analyze();
    expect(
      results.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`),
    ).toEqual([]);
  }
  await referenceSlot().getByRole("button", { name: "添加参考图" }).click();
  await focusInDialog();
  await page.waitForTimeout(500);
  const open = await new AxeBuilder({ page }).include(".ant-modal").analyze();
  expect(open.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual(
    [],
  );
  await page.keyboard.press("Escape");
  const words: Record<string, [string, string]> = {
    en: ["Character images", "Reference images"],
    vi: ["Ảnh nhân vật", "Ảnh tham chiếu"],
    ja: ["キャラクター画像", "参考画像"],
    ko: ["캐릭터 이미지", "참고 이미지"],
  };
  for (const [lang, [character, reference]] of Object.entries(words)) {
    await go("SetInterfaceLanguage", lang);
    await page.reload();
    await expect(characterSlot()).toContainText(character);
    await expect(referenceSlot()).toContainText(reference);
    // The slot's own text always fits inside the card.
    const fits = await referenceSlot().evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1,
    );
    expect(fits).toBe(true);
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await page.reload();
  expect(problems).toEqual([]);
});
