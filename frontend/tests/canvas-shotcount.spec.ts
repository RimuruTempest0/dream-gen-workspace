// 画布 (0.9.8) desktop QA: the 镜头数 of a 文字稿 card. A field beside the 镜头节奏
// for the number of shots wanted, with the range that can be filled in written
// beside it; a number that cannot be done is moved to the nearest that can, with
// the reason; a number filled in greys the three choices of pacing and the
// estimate follows it; clearing it brings the pacing back. It is saved with the
// card (one undo step), it goes into the rule the 语言模型 is given as "exactly
// that many", and when the model's number is still not it after one more try the
// card says "要求 N 个，拆出 M 个". A fake 语言模型 stands in for the real one;
// nothing real is called.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import { openAdjust, openStep } from "./script-card";
import AxeBuilder from "@axe-core/playwright";
import http from "node:http";
import { motionSettled } from "./settle";
test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
let browser: Browser, page: Page, server: http.Server, root: string;
let canvasID = "";
const problems: string[] = [];
/** What the fake 语言模型 was asked, how long it takes, and how many of its next replies have one shot too few. */
const asked: string[] = [];
let llmDelay = 0;
let wrongReplies = 0;

// 36 sentences of 2.53 seconds each: 91 seconds in all, which can be cut into
// 8 to 30 shots (the same range the program's tests work out for it).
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
const field = (n = 0) => pace(n).locator("[data-count-input]");
const range = (n = 0) => pace(n).locator("[data-count-range]");
const reason = (n = 0) => pace(n).locator("[data-count-reason]");
const miss = (n = 0) => pace(n).locator("[data-count-miss]");
const estimate = (n = 0) => pace(n).locator("[data-pace-estimate]");
const note = (n = 0) => pace(n).locator("[data-pace-note]");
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
  for (let i = 0; i < (await scripts().count()); i++)
    await openAdjust(scripts().nth(i));
}
async function fresh(name: string) {
  canvasID = (await go<{ id: string }>("CreateCanvas", name)).id;
  await openEditor();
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
  // The pacing and the number of shots are behind 调整 of 拆成镜头 (a card that
  // was out of the window is drawn anew, with 调整 closed).
  for (let i = 0; i <= had; i++) await openAdjust(scripts().nth(i));
}
/** Edit the text of a script: 改 on 写旁白 first, and back to 调整 after. */
async function editScript(n: number, text: string) {
  const card = scripts().nth(n);
  await openStep(card, "script");
  await card.getByRole("button", { name: "编辑文字稿" }).click();
  await card.locator("textarea").fill(text);
  await page.keyboard.press("Escape");
  await openAdjust(card);
}
/** Type a number into the field and press Enter, the way a customer does. */
async function ask(value: string, n = 0) {
  await field(n).click();
  await field(n).fill(value);
  await field(n).press("Enter");
}
/** What the program has saved on the scripts of the canvas. */
const savedScripts = async () => {
  const doc = await go<{
    cards: { kind: string; shotCount?: number; shotGot?: number }[];
  }>("GetCanvas", canvasID);
  return doc.cards.filter((c) => c.kind === "script");
};
const savedCount = async (n = 0) => (await savedScripts())[n]?.shotCount;
/** How many shots the program has saved (the cards in view are fewer when some are out of it). */
const savedShots = async () => {
  const doc = await go<{ cards: { kind: string }[] }>("GetCanvas", canvasID);
  return doc.cards.filter((c) => c.kind === "shot").length;
};
const split = async (n = 0) => {
  await scripts().nth(n).locator('[data-next-main="split"]').click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "拆成镜头" })
    .click();
};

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
        // A request sent again has the reason added after the script: not part of it.
        const script = (text.split("文字稿：\n")[1] ?? "").split(
          "你上一次的回复有问题",
        )[0];
        const sentences = script.match(/[^。！？]*[。！？]/g) ?? [script];
        // As many shots as the request says (one too few for as many replies as
        // the test wants); with no number, four sentences to a shot.
        const wanted = Number(/正好切成 (\d+) 个镜头/.exec(text)?.[1] ?? 0);
        const n = wanted
          ? wrongReplies-- > 0
            ? wanted - 1
            : wanted
          : Math.ceil(sentences.length / 4);
        const shots = [];
        for (let i = 0; i < n; i++) {
          const from = Math.floor((i * sentences.length) / n);
          const to = Math.floor(((i + 1) * sentences.length) / n);
          const narration = sentences.slice(from, to).join("");
          shots.push({
            narration,
            visual: `画面${i + 1}：${narration.slice(0, 6)}`,
          });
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

test("a new script has no number of shots, and the range that can be filled in is written beside the field", async () => {
  await fresh("镜头数-设置");
  await addScript(SCRIPT);
  await expect(field()).toBeVisible();
  await expect(field()).toHaveValue("");
  await expect(field()).toHaveAttribute("placeholder", "不指定");
  await expect(pace()).toContainText("镜头数");
  await expect(range()).toHaveText("可填 8–30");
  // The field is named, and the range describes it.
  await expect(pace().getByRole("textbox", { name: "镜头数" })).toBeVisible();
  await expect(field()).toHaveAttribute(
    "aria-describedby",
    (await range().getAttribute("id"))!,
  );
  // With nothing filled in the pacing works as before.
  await expect(option("适中")).toBeEnabled();
  await expect(option("适中")).toHaveAttribute("aria-pressed", "true");
  await expect(estimate()).toContainText("约 8～18 个镜头 · 约 36 张候选图");
  expect(asked).toEqual([]);
  expect(await savedCount()).toBeUndefined();
});

test("a number greys the pacing, and the estimate and the sentence follow it", async () => {
  await ask("12");
  await expect(field()).toHaveValue("12");
  await expect(pace()).toHaveAttribute("data-count", "12");
  for (const name of ["紧凑", "适中", "舒缓"])
    await expect(option(name)).toBeDisabled();
  // The choice that was made stays where it was, only greyed.
  await expect(option("适中")).toHaveAttribute("aria-pressed", "true");
  await expect(note()).toContainText("已填镜头数，按镜头数拆");
  await expect(estimate()).toHaveCount(1);
  await expect(estimate()).toContainText("按 12 个镜头拆 · 约 24 张候选图");
  await expect(reason()).toHaveCount(0);
  await expect.poll(() => savedCount()).toBe(12);
  expect(asked).toEqual([]);
});

test("it is one undo step, it is saved, and the other script keeps its own", async () => {
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(field()).toHaveValue("");
  await expect(option("适中")).toBeEnabled();
  await expect(estimate()).toContainText("约 8～18 个镜头");
  await expect.poll(() => savedCount()).toBeUndefined();
  await page.getByRole("button", { name: "重做" }).click();
  await expect(field()).toHaveValue("12");
  await expect(option("适中")).toBeDisabled();
  await expect.poll(() => savedCount()).toBe(12);
  await reopen();
  await expect(field()).toHaveValue("12");
  await expect(option("紧凑")).toBeDisabled();
  await expect(estimate()).toContainText("按 12 个镜头拆");
  // A second script starts with no number.
  await addScript(SENTENCE.repeat(24));
  await expect(scripts()).toHaveCount(2);
  await expect(field(1)).toHaveValue("");
  await expect(option("适中", 1)).toBeEnabled();
  await expect(range(1)).toHaveText("可填 5–30");
  await expect(field(0)).toHaveValue("12");
});

test("clearing the field brings the pacing back", async () => {
  await ask("", 0);
  await expect(field()).toHaveValue("");
  await expect(pace()).not.toHaveAttribute("data-count", /.+/);
  for (const name of ["紧凑", "适中", "舒缓"])
    await expect(option(name)).toBeEnabled();
  await expect(note()).toHaveText("长短适中（默认）");
  await expect(estimate()).toContainText("约 8～18 个镜头 · 约 36 张候选图");
  await expect.poll(() => savedCount()).toBeUndefined();
  // Zero is no number either.
  await ask("0");
  await expect(field()).toHaveValue("");
  await expect(option("适中")).toBeEnabled();
  await expect.poll(() => savedCount()).toBeUndefined();
});

test("a number that cannot be done is moved to the nearest that can, and the reason is written", async () => {
  await ask("3");
  await expect(field()).toHaveValue("8");
  await expect(reason()).toHaveText(
    "每个镜头最长 15 秒，至少要 8 个，已按 8 个拆",
  );
  await expect(reason()).toHaveAttribute("role", "status");
  await expect(estimate()).toContainText("按 8 个镜头拆 · 约 16 张候选图");
  await expect.poll(() => savedCount()).toBe(8);
  await ask("99");
  await expect(field()).toHaveValue("30");
  await expect(reason()).toHaveText("每张文字稿最多 30 个镜头，已按 30 个拆");
  await expect.poll(() => savedCount()).toBe(30);
  // Typing again takes the reason away; a number that fits has none.
  await field().click();
  await field().fill("1");
  await expect(reason()).toHaveCount(0);
  await field().fill("20");
  await field().press("Enter");
  await expect(field()).toHaveValue("20");
  await expect(reason()).toHaveCount(0);
  // Only digits go in.
  await field().click();
  await field().press("Control+a");
  await field().pressSequentially("1a2.b");
  await expect(field()).toHaveValue("12");
  // Escape gives the typing up: the field goes back to what the card has.
  await field().press("Escape");
  await expect(field()).toHaveValue("20");
  await expect.poll(() => savedCount()).toBe(20);
  // Leaving the field is the same as Enter.
  await field().click();
  await field().fill("15");
  await page.keyboard.press("Tab");
  await expect(field()).toHaveValue("15");
  await expect.poll(() => savedCount()).toBe(15);
});

test("a script that is short can only be cut into few: the range follows the text", async () => {
  await editScript(0, SENTENCE.repeat(2));
  await expect(range()).toHaveText("可填 1–4");
  // The 15 that was asked for cannot be done with two sentences (four pieces).
  await expect(field()).toHaveValue("4");
  await expect(reason()).toHaveText(
    "这段文字稿按句号和逗号最多只能切成 4 个镜头，已按 4 个拆",
  );
  await expect(estimate()).toContainText("按 4 个镜头拆 · 约 8 张候选图");
  await editScript(0, SCRIPT);
  await expect(range()).toHaveText("可填 8–30");
  await expect(field()).toHaveValue("15");
  await expect(reason()).toHaveCount(0);
  await saved();
  await ask("12");
  await expect.poll(() => savedCount()).toBe(12);
});

test("while a split runs the number cannot be changed, and the model is asked for exactly that many", async () => {
  llmDelay = 2500;
  await split(0);
  await expect(pace()).toHaveAttribute("data-pace-lock", "running");
  await expect(field()).toBeDisabled();
  await expect(field()).toHaveValue("12");
  await expect(field()).toHaveAttribute(
    "title",
    "正在拆镜头，暂时不能改镜头数",
  );
  await expect(option("适中")).toBeDisabled();
  // The other script is free.
  await expect(field(1)).toBeEnabled();
  await expect(page.locator(".canvas-card.is-shot")).not.toHaveCount(0, {
    timeout: 20000,
  });
  llmDelay = 0;
  expect(asked).toHaveLength(1);
  expect(asked[0]).toContain("正好切成 12 个镜头");
  expect(asked[0]).not.toContain("通常");
  expect(asked[0]).toContain("逐字相同");
  expect(asked[0]).toContain("不超过 15 秒");
  expect(asked[0]).toContain("镜头最多 30 个");
});

test("after the split the number is still shown (changing it asks first), and there is nothing to say when it came out as asked", async () => {
  await expect.poll(savedShots).toBe(12);
  // The way went on to 让镜头像同一个故事; 改 on 拆成镜头 shows the number again.
  await openAdjust(scripts().first());
  await expect(pace()).toHaveAttribute("data-pace-split", "true");
  await expect(field()).toBeEnabled();
  await expect(field()).toHaveValue("12");
  await expect(estimate()).toHaveCount(0);
  await expect(reason()).toHaveCount(0);
  await expect(miss()).toHaveCount(0);
  // The field can be filled in again (after a question): the range is still written.
  await expect(range()).toHaveText("可填 8–30");
  const [card] = await savedScripts();
  expect(card.shotCount).toBe(12);
  expect(card.shotGot).toBeUndefined();
  await reopen();
  await expect(field()).toHaveValue("12");
  await expect(field()).toBeEnabled();
});

test("when the model does not give the number after one more try, the card says what was asked and what came out", async () => {
  await fresh("镜头数-不符");
  await addScript(SENTENCE.repeat(24));
  await ask("10");
  await expect.poll(() => savedCount()).toBe(10);
  wrongReplies = 99;
  const before = asked.length;
  await split(0);
  await expect.poll(savedShots, { timeout: 20000 }).toBe(9);
  wrongReplies = 0;
  // The step's one line says it (the way went on to 让镜头像同一个故事), and 调整 has the whole sentence.
  await expect(
    scripts().first().locator('[data-step="shots"] [data-step-summary]'),
  ).toHaveText("要求 10 个，拆出 9 个");
  await openAdjust(scripts().first());
  // Asked twice, the second time with the reason; what came out is kept.
  expect(asked.length - before).toBe(2);
  expect(asked[before]).toContain("正好切成 10 个镜头");
  expect(asked[before]).not.toContain("你上一次的回复有问题");
  expect(asked[before + 1]).toContain("你上一次的回复有问题");
  expect(asked[before + 1]).toContain("要求正好 10 个镜头");
  await expect(miss()).toBeVisible();
  await expect(miss()).toContainText("要求 10 个，拆出 9 个");
  await expect(miss()).toHaveAttribute("role", "status");
  await expect(field()).toHaveValue("10");
  await expect(field()).toBeEnabled();
  await expect.poll(async () => (await savedScripts())[0].shotGot).toBe(9);
  // It is on the card when it is opened again.
  await reopen();
  await expect(miss()).toContainText("要求 10 个，拆出 9 个");
  expect((await savedScripts())[0].shotCount).toBe(10);
});

test("the model gives the number on the second try: the first reply is not kept, and nothing is said", async () => {
  await fresh("镜头数-重试");
  await addScript(SENTENCE.repeat(24));
  await ask("6");
  await expect.poll(() => savedCount()).toBe(6);
  // The fake gives 5 once, then what is asked.
  wrongReplies = 1;
  const before = asked.length;
  await split(0);
  await expect.poll(savedShots, { timeout: 20000 }).toBe(6);
  expect(asked.length - before).toBe(2);
  expect(asked[before + 1]).toContain("你上一次的回复有问题");
  expect(asked[before + 1]).toContain("要求正好 6 个镜头");
  expect(asked[before + 1]).toContain("5 个");
  await openAdjust(scripts().first());
  await expect(pace()).toHaveAttribute("data-pace-split", "true");
  await expect(miss()).toHaveCount(0);
  const [card] = await savedScripts();
  expect([card.shotCount, card.shotGot]).toEqual([6, undefined]);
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
  await fresh("镜头数-文案");
  await addScript(SCRIPT);
  const modes = ["dark", "light"];
  for (const mode of modes) {
    await go("SetAppearance", mode);
    await reopen();
    await ask("3");
    await expect(reason()).toBeVisible();
    await noTooltip();
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(results.violations, mode).toEqual([]);
  }
  await go("SetAppearance", "dark");
  const want: Record<
    string,
    {
      label: string;
      placeholder: string;
      range: string;
      reason: string;
      estimate: string;
      off: RegExp;
    }
  > = {
    en: {
      label: "Number of shots",
      placeholder: "Optional",
      range: "Can be 8–30",
      reason:
        "Each shot can run 15 seconds at most, so at least 8 are needed. Split into 8.",
      estimate: "Split into 8 shots · about 16 candidate images",
      off: /A number of shots is set/,
    },
    vi: {
      label: "Số cảnh quay",
      placeholder: "Không chỉ định",
      range: "Có thể nhập 8–30",
      reason:
        "Mỗi cảnh quay dài tối đa 15 giây nên cần ít nhất 8 cảnh. Đã tách thành 8 cảnh.",
      estimate: "Tách thành 8 cảnh quay · khoảng 16 ảnh ứng viên",
      off: /Đã nhập số cảnh quay/,
    },
    ja: {
      label: "ショット数",
      placeholder: "指定なし",
      range: "8～30 で入力できます",
      reason:
        "ショットは最長 15 秒なので、最低 8 個必要です。8 個に分けました。",
      estimate: "8 個のショットに分割 · 候補画像 約 16 枚",
      off: /ショット数を入力したので/,
    },
    ko: {
      label: "샷 수",
      placeholder: "지정 안 함",
      range: "8–30 입력 가능",
      reason: "샷은 최대 15초라서 최소 8개가 필요합니다. 8개로 나눴습니다.",
      estimate: "샷 8개로 나누기 · 후보 이미지 약 16장",
      off: /샷 수를 입력해서/,
    },
  };
  const han = /[一-鿿]/;
  for (const [lang, w] of Object.entries(want)) {
    await go("SetInterfaceLanguage", lang);
    await reopen();
    await ask("3");
    await expect(pace()).toContainText(w.label);
    await expect(field()).toHaveAttribute("placeholder", w.placeholder);
    await expect(pace().getByRole("textbox", { name: w.label })).toBeVisible();
    await expect(range()).toHaveText(w.range);
    await expect(reason()).toHaveText(w.reason);
    await expect(estimate()).toContainText(w.estimate);
    await expect(note()).toContainText(w.off);
    const text = await pace().innerText();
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
