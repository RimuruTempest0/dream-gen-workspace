// 画布 (0.9.8) desktop QA: the 镜头节奏 of a 文字稿 card. Three choices (紧凑, 适中,
// 舒缓) beside the button that splits, each with a sentence of what it means, and
// the program's estimate of the shots and candidate images (no 语言模型 asked,
// nothing billed). Each script card keeps its own; the choice is one undo step,
// it is saved with the canvas, it goes into the rule the 语言模型 is given, and
// it cannot be changed while a split runs (once the shots are there a change is
// asked about first: canvas-resplit.spec.ts). A fake
// 语言模型 stands in for the real one; nothing real is called.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import http from "node:http";
import { motionSettled } from "./settle";
test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
let browser: Browser, page: Page, server: http.Server, root: string;
let canvasID = "";
const problems: string[] = [];
/** What the fake 语言模型 was asked, and how long it takes to answer. */
const asked: string[] = [];
let llmDelay = 0;

// 36 sentences of 2.53 seconds each: 91 seconds in all.
const SENTENCE = "清晨的海边，风很轻。";
const SCRIPT = SENTENCE.repeat(36);

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
const scripts = () => page.locator(".canvas-card.is-script");
const pace = (n = 0) => scripts().nth(n).locator(".doc-pace");
const option = (name: string, n = 0) =>
  pace(n).getByRole("button", { name, exact: true });
const estimate = (n = 0) => pace(n).locator("[data-pace-estimate]");
const note = (n = 0) => pace(n).locator("[data-pace-note]");
/**
 * The pace choice is under 调整 of the step 拆成镜头 (0.9.13): open that step
 * (改, or 展开 while another is open) and then 调整, so the choice is on show.
 */
async function adjust(n = 0) {
  const card = scripts().nth(n);
  const shots = card.locator('[data-step="shots"]');
  await expect(shots).toBeVisible();
  if ((await shots.getAttribute("data-open")) !== "true")
    await shots.locator("[data-step-toggle]").dispatchEvent("click");
  const button = card.locator("[data-adjust]");
  await expect(button).toBeVisible();
  if ((await button.getAttribute("aria-expanded")) !== "true")
    await button.dispatchEvent("click");
  await expect(pace(n)).toBeVisible();
}
/** 改 on 写旁白, then the pencil: the text of the script is being edited. */
async function editText(n = 0) {
  const card = scripts().nth(n);
  const toggle = card.locator('[data-step-toggle="script"]');
  if ((await toggle.getAttribute("aria-expanded")) !== "true")
    await toggle.click();
  await card.getByRole("button", { name: "编辑文字稿" }).click();
}
const saved = () =>
  expect(page.locator(".canvas-status")).toHaveAttribute(
    "data-save-state",
    "saved",
    {
      timeout: 8000,
    },
  );
async function openEditor() {
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(page.locator(".canvas-stage")).toBeVisible();
}
/**
 * 0.9.15: below about 69% the cards show faces, and these checks read the full
 * cards of every script at once, which a window the size of a customer's cannot
 * hold. So the cards are read in a very large window (the whole canvas then fits
 * at full-card size) and everything that places a card, a new script, is done in
 * the window the program really has.
 */
let real = { width: 1424, height: 881 };
/** A size of the window, and the editor has taken it in (it measures its stage after the change). */
async function windowOf(size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await page.waitForFunction((w) => window.innerWidth === w, size.width);
  await page.waitForTimeout(300);
}
const bigWindow = () => windowOf({ width: 6000, height: 8000 });
const realWindow = () => windowOf(real);
/** The whole canvas in the window (the canvas's 1 key). */
async function fit() {
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
  await page.keyboard.press("1");
  await page.waitForTimeout(400);
}
/**
 * The whole canvas in the large window: a new script goes below the room the
 * others keep for their shots (0.9.14), and cards out of the window are not
 * drawn, so the scripts are found by their place in the list.
 */
async function fitAll() {
  await bigWindow();
  await fit();
}
async function reopen() {
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(scripts().first()).toBeVisible();
  await fitAll();
  for (let i = 0; i < (await scripts().count()); i++) await adjust(i);
}
async function addScript(text: string) {
  // The new script is placed by what the real window shows.
  await realWindow();
  await fit();
  const had = await scripts().count();
  await page.getByRole("button", { name: "添加文字稿" }).click();
  const textarea = page.locator(".canvas-card.is-script textarea");
  await expect(textarea).toBeFocused();
  await textarea.fill(text);
  await page.keyboard.press("Escape");
  await saved();
  await fitAll();
  await expect(scripts()).toHaveCount(had + 1);
  // A card that was out of the window is drawn anew, with 调整 closed.
  for (let i = 0; i <= had; i++) await adjust(i);
}

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c.toString("latin1")));
    req.on("end", async () => {
      const reply = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      const url = req.url ?? "";
      if (url.endsWith("/models"))
        return reply(200, { data: [{ id: "qa-llm" }] });
      if (url === "/llm/v1/messages") {
        const text = String(
          JSON.parse(Buffer.from(raw, "latin1").toString("utf8")).messages[0]
            .content,
        );
        asked.push(text);
        const script = text.split("文字稿：\n")[1] ?? "";
        const sentences = script.match(/[^。！？]*[。！？]/g) ?? [script];
        // Four sentences to a shot (11 seconds each).
        const shots = [];
        for (let i = 0; i < sentences.length; i += 4) {
          const narration = sentences.slice(i, i + 4).join("");
          shots.push({ narration, visual: `画面：${narration.slice(0, 6)}` });
        }
        if (llmDelay) await new Promise((r) => setTimeout(r, llmDelay));
        return reply(200, {
          content: [
            {
              type: "text",
              text: JSON.stringify({ look: "暖色胶片感", shots }),
            },
          ],
          usage: { input_tokens: 300, output_tokens: 200 },
        });
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts().flatMap((c) => c.pages())[0];
  real = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  await page.waitForFunction(() => !!window.go?.main?.App);
  await page.evaluate(async () => window.go!.main!.App!.ResetDesktopQA());
  await go("SetOnboardingQA", "auto-off", 0, []);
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
  const c = await go<{ id: string }>("CreateCanvas", "节奏");
  canvasID = c.id;
  await go("SaveConnection", {
    kind: "llm",
    name: "QA 语言模型",
    baseURL: `${root}/llm/v1`,
    model: "qa-llm",
    key: "qa-llm-key",
  });
});
test.afterAll(async () => {
  await page.setViewportSize(real).catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await browser?.close();
  server?.closeAllConnections?.();
  await new Promise<void>((r) => server?.close(() => r()));
});

test("a new script is 适中, shows what that means, and the estimate", async () => {
  await openEditor();
  await addScript(SCRIPT);
  await expect(pace()).toHaveAttribute("data-pace", "moderate");
  await expect(pace()).toContainText("镜头节奏");
  await expect(
    pace().getByRole("group", { name: "镜头节奏" }).getByRole("button"),
  ).toHaveText(["紧凑", "适中", "舒缓"]);
  await expect(option("适中")).toHaveAttribute("aria-pressed", "true");
  await expect(option("紧凑")).toHaveAttribute("aria-pressed", "false");
  await expect(option("舒缓")).toHaveAttribute("aria-pressed", "false");
  await expect(note()).toHaveText("长短适中（默认）");
  // 91 seconds at 5 to 12 seconds a shot, and two images for each of the most.
  await expect(estimate()).toContainText("约 8～18 个镜头 · 约 36 张候选图");
  // The split button is beside it, and nothing was asked of any model.
  await expect(
    scripts().first().locator('[data-next-main="split"]'),
  ).toBeVisible();
  expect(asked).toEqual([]);
  // Nothing was saved for the default.
  const doc = await go<{ cards: { pace?: string }[] }>("GetCanvas", canvasID);
  expect(doc.cards[0].pace).toBeUndefined();
});

test("each choice changes the sentence and the estimate, with no model asked", async () => {
  await option("紧凑").click();
  await expect(option("紧凑")).toHaveAttribute("aria-pressed", "true");
  await expect(option("适中")).toHaveAttribute("aria-pressed", "false");
  await expect(note()).toHaveText("镜头短、换得快");
  await expect(estimate()).toContainText("约 16～30 个镜头 · 约 60 张候选图");
  await option("舒缓").click();
  await expect(note()).toHaveText("镜头长、数量少");
  await expect(estimate()).toContainText("约 8～11 个镜头 · 约 22 张候选图");
  await option("适中").click();
  await expect(note()).toHaveText("长短适中（默认）");
  await expect(estimate()).toContainText("约 8～18 个镜头 · 约 36 张候选图");
  expect(asked).toEqual([]);
  // A text of its own changes the estimate too.
  await editText();
  await scripts().first().locator("textarea").fill(SENTENCE.repeat(2));
  await page.keyboard.press("Escape");
  await adjust();
  await expect(estimate()).toContainText("约 1 个镜头 · 约 2 张候选图");
  await editText();
  await scripts().first().locator("textarea").fill(SCRIPT);
  await page.keyboard.press("Escape");
  await saved();
  await adjust();
});

/** The pace the program has saved for a script (by its place among the scripts). */
const savedPace = async (n = 0) => {
  const doc = await go<{ cards: { kind: string; pace?: string }[] }>(
    "GetCanvas",
    canvasID,
  );
  return doc.cards.filter((c) => c.kind === "script")[n]?.pace;
};

test("the choice is saved with the card, and one undo step takes it back", async () => {
  await option("紧凑").click();
  await expect.poll(() => savedPace()).toBe("compact");
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(pace()).toHaveAttribute("data-pace", "moderate");
  await expect.poll(() => savedPace()).toBeUndefined();
  await page.getByRole("button", { name: "重做" }).click();
  await expect(pace()).toHaveAttribute("data-pace", "compact");
  await expect.poll(() => savedPace()).toBe("compact");
  // Closed and opened again, it is still there.
  await reopen();
  await expect(pace()).toHaveAttribute("data-pace", "compact");
  await expect(option("紧凑")).toHaveAttribute("aria-pressed", "true");
});

test("a second script keeps its own choice", async () => {
  await addScript(SENTENCE.repeat(8));
  await expect(scripts()).toHaveCount(2);
  await expect(pace(1)).toHaveAttribute("data-pace", "moderate");
  await expect(pace(0)).toHaveAttribute("data-pace", "compact");
  await option("舒缓", 1).click();
  await expect(pace(1)).toHaveAttribute("data-pace", "relaxed");
  await expect(pace(0)).toHaveAttribute("data-pace", "compact");
  await expect.poll(() => savedPace(1)).toBe("relaxed");
  await reopen();
  await expect(pace(0)).toHaveAttribute("data-pace", "compact");
  await expect(pace(1)).toHaveAttribute("data-pace", "relaxed");
});

test("choosing 适中 again saves nothing: it is the same as a script from before 0.9.8", async () => {
  await option("适中", 1).click();
  await expect(pace(1)).toHaveAttribute("data-pace", "moderate");
  await expect.poll(() => savedPace(1)).toBeUndefined();
  await reopen();
  await expect(pace(1)).toHaveAttribute("data-pace", "moderate");
  await expect(option("适中", 1)).toHaveAttribute("aria-pressed", "true");
});

test("while a split runs the choice cannot be changed, and its rule goes to the model", async () => {
  llmDelay = 2500;
  const first = scripts().first();
  await first.locator('[data-next-main="split"]').click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "拆成镜头" })
    .click();
  await expect(pace()).toHaveAttribute("data-pace-lock", "running");
  await expect(option("紧凑")).toBeDisabled();
  await expect(option("舒缓")).toBeDisabled();
  await expect(option("紧凑")).toHaveAttribute("aria-pressed", "true");
  await expect(pace().getByRole("group", { name: "镜头节奏" })).toHaveAttribute(
    "title",
    "正在拆镜头，暂时不能改镜头节奏",
  );
  // The other script is free.
  await adjust(1);
  await expect(option("舒缓", 1)).toBeEnabled();
  await expect(page.locator(".canvas-card.is-shot")).not.toHaveCount(0, {
    timeout: 20000,
  });
  llmDelay = 0;
  expect(asked).toHaveLength(1);
  expect(asked[0]).toContain("通常一句话、3 到 6 秒一个镜头");
  expect(asked[0]).not.toContain("5 到 12 秒");
  expect(asked[0]).toContain("逐字相同");
  expect(asked[0]).toContain("镜头最多 30 个");
});

test("after the split the choice is still shown and can be picked (it asks first), and the estimate is gone", async () => {
  // The way has gone on to 让镜头像同一个故事; 改 on 拆成镜头 shows the choice again.
  await adjust(0);
  await expect(pace()).toHaveAttribute("data-pace-split", "true");
  await expect(option("紧凑")).toHaveAttribute("aria-pressed", "true");
  await expect(option("紧凑")).toBeEnabled();
  await expect(option("适中")).toBeEnabled();
  await expect(option("舒缓")).toBeEnabled();
  await expect(note()).toContainText("镜头短、换得快");
  await expect(estimate()).toHaveCount(0);
  await expect(pace()).not.toHaveAttribute("data-pace-lock", /.*/);
  // The second script is not split: still free, with its estimate.
  await adjust(1);
  await expect(option("舒缓", 1)).toBeEnabled();
  await expect(estimate(1)).toBeVisible();
  await reopen();
  await expect(pace()).toHaveAttribute("data-pace", "compact");
  await expect(pace()).toHaveAttribute("data-pace-split", "true");
});

test("the other two choices go to the model as their own rule", async () => {
  // The second script was put below the room the first keeps for its shots
  // (0.9.14): the first one's shots are not over it, and it is split in place.
  const second = scripts().nth(1);
  await option("舒缓", 1).click();
  await expect.poll(() => savedPace(1)).toBe("relaxed");
  await second.locator('[data-next-main="split"]').click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "拆成镜头" })
    .click();
  // The way goes on to 让镜头像同一个故事 by itself; 改 on 拆成镜头 shows the choice.
  await expect(
    second.locator('[data-step="look"][data-open="true"]'),
  ).toBeVisible({ timeout: 20000 });
  await adjust(1);
  await expect(pace(1)).toHaveAttribute("data-pace-split", "true", {
    timeout: 20000,
  });
  expect(asked).toHaveLength(2);
  expect(asked[1]).toContain("通常两三句话、8 到 15 秒一个镜头");
  expect(asked[1]).not.toContain("5 到 12 秒");
  // 适中 is the rule as it always was (the API test in Go covers every choice).
  const doc = await go<{
    id: string;
    cards: { kind: string; pace?: string }[];
  }>("GetCanvas", canvasID);
  expect(
    doc.cards.filter((c) => c.kind === "script").map((c) => c.pace),
  ).toEqual(["compact", "relaxed"]);
});

// A tooltip fading in or out under the pointer has colours between the two;
// the accessibility check is run when none is showing.
async function noTooltip() {
  // And nothing on a card is still fading in.
  await motionSettled(page);
  await page.mouse.move(2, 2);
  await expect(
    page.locator(".ant-tooltip:not(.ant-tooltip-hidden)"),
  ).toHaveCount(0);
}

test("both appearances and the five languages, with the accessibility check", async () => {
  // A script nobody has split, so the choice and the estimate can be seen.
  await addScript(SENTENCE.repeat(12));
  await reopen();
  const free = async () => (await scripts().count()) - 1;
  for (const mode of ["dark", "light"]) {
    await go("SetAppearance", mode);
    await reopen();
    await expect(estimate(await free())).toBeVisible();
    await noTooltip();
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(results.violations, mode).toEqual([]);
  }
  await go("SetAppearance", "dark");
  const want: Record<
    string,
    { label: string; options: string[]; note: string; estimate: RegExp }
  > = {
    en: {
      label: "Shot pacing",
      options: ["Tight", "Medium", "Relaxed"],
      note: "A balanced length (default)",
      estimate: /About \d+–\d+ shots · about \d+ candidate images/,
    },
    vi: {
      label: "Nhịp độ cảnh quay",
      options: ["Nhanh", "Vừa", "Thong thả"],
      note: "Độ dài vừa phải (mặc định)",
      estimate: /Khoảng \d+–\d+ cảnh quay · khoảng \d+ ảnh ứng viên/,
    },
    ja: {
      label: "ショットのテンポ",
      options: ["きびきび", "ふつう", "ゆったり"],
      note: "ほどよい長さ（初期設定）",
      estimate: /約 \d+～\d+ 個のショット · 候補画像 約 \d+ 枚/,
    },
    ko: {
      label: "샷 리듬",
      options: ["빠르게", "보통", "여유롭게"],
      note: "적당한 길이(기본)",
      estimate: /약 \d+~\d+개 샷 · 후보 이미지 약 \d+장/,
    },
  };
  const han = /[一-鿿]/;
  for (const [lang, w] of Object.entries(want)) {
    await go("SetInterfaceLanguage", lang);
    await reopen();
    const n = await free();
    await expect(pace(n)).toContainText(w.label);
    await expect(
      pace(n).getByRole("group", { name: w.label }).getByRole("button"),
    ).toHaveText(w.options);
    await expect(note(n)).toHaveText(w.note);
    await expect(estimate(n)).toContainText(w.estimate);
    const text = await pace(n).innerText();
    if (lang !== "ja") expect(text, lang).not.toMatch(han);
    expect(text).not.toMatch(/canvas\.|\{[a-z]+\}/);
    await noTooltip();
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(results.violations, lang).toEqual([]);
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await reopen();
});

test("no errors or warnings were logged while all of this was used", async () => {
  expect(problems).toEqual([]);
});
