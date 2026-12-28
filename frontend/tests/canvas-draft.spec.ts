// 画布 (0.9.15) desktop QA: 帮我写旁白. In the open step 写旁白 of a 文字稿 card, a
// button opens a window: one sentence about the video (or an example), a length,
// and the 语言模型 writes a narration that is shown in the window, editable, and
// only goes on the card with 用这段旁白 (one undo step; asked first when the card
// has words). Cancelling, a failure, the keyboard, both appearances, two
// languages and the accessibility check. A fake language model answers; nothing
// real is called and nothing is billed.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { requestText } from "./clip-llm";
import http from "node:http";
import path from "node:path";
import { motionSettled } from "./settle";
test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
let browser: Browser, page: Page, server: http.Server, root: string;
let canvasID = "";
const problems: string[] = [];

const SCRIPT =
  "清晨的海边，风很轻。她沿着沙滩慢慢走。“每一个清晨，都是重新开始的机会。”";

/** What the fake language model does with the next request to write a narration. */
let mode: "ok" | "fail" | "slow" | "long" = "ok";
/** The next this many answers are markup, which the program cannot use (it asks again). */
let badNext = 0;
/** How long the fake takes to answer a request to split a script. */
let splitDelay = 0;
let asked: { text: string }[] = [];
let answered = 0;
const narration = (n: number) =>
  `第${n}个清晨，风很轻，海面一层一层地亮起来。一只小猫蹲在石阶上，望着远处的灯塔。它等了很久，终于有人蹲下来，轻轻摸了摸它的头。从这一天起，它有了一个温暖的家。`;

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
const scriptCard = () => page.locator(".canvas-card.is-script");
const openButton = () => scriptCard().locator("[data-draft-open]");
const dialog = () => page.getByRole("dialog");
const idea = () => dialog().locator("#draft-idea");
const write = () => dialog().locator("[data-draft-write]");
const result = () => dialog().locator("[data-draft-result]");
const step = (key: string) =>
  scriptCard().locator(`[data-next-progress] [data-step="${key}"]`);
const saved = () =>
  expect(page.locator(".canvas-status")).toHaveAttribute(
    "data-save-state",
    "saved",
    {
      timeout: 8000,
    },
  );
const storedText = async () =>
  (
    (await go<{ cards: { kind: string; text?: string }[] }>(
      "GetCanvas",
      canvasID,
    )) as { cards: { kind: string; text?: string }[] }
  ).cards.find((c) => c.kind === "script")?.text ?? "";
/** Nothing of the card is cut off at its default size. */
async function fits(label: string) {
  await motionSettled(scriptCard());
  const r = await scriptCard().evaluate((el) => {
    const size = (e: Element | null) =>
      e ? [e.scrollHeight, e.clientHeight] : null;
    return {
      card: size(el.querySelector(".doc")),
      plan: size(el.querySelector(".doc-plan")),
      open: size(el.querySelector("[data-step-body]")),
      h: (el as HTMLElement).offsetHeight,
      w: (el as HTMLElement).offsetWidth,
    };
  });
  expect(r.h, `${label}: the default height`).toBe(448);
  expect(r.w, `${label}: the default width`).toBe(380);
  for (const [what, v] of Object.entries(r))
    if (Array.isArray(v))
      expect(v[0], `${label}: ${what} ${v}`).toBeLessThanOrEqual(v[1]);
  // The row of the label (with the button in it) is inside the card.
  const row = await scriptCard().evaluate((el) => {
    const label = el.querySelector(".doc-field-text .doc-label");
    if (!label) return null;
    const box = el.getBoundingClientRect();
    const out = [...label.children]
      .filter((c) => c.getClientRects().length > 0)
      .map((c) => {
        const r = c.getBoundingClientRect();
        return {
          what: `${c.tagName}.${c.className}`,
          left: Math.round(r.left - box.left),
          right: Math.round(r.right - box.left),
        };
      })
      .filter((c) => c.left < -0.5 || c.right > box.width + 0.5);
    return { out, width: box.width };
  });
  if (row) expect(row.out, `${label}: the label row`).toEqual([]);
}
async function openEditor() {
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(page.locator(".canvas-stage")).toBeVisible();
}
const axe = async (label: string) => {
  // A button under the pointer is still changing colour for a moment.
  await page.mouse.move(2, 2);
  await page.waitForTimeout(500);
  await motionSettled(page);
  const r = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(r.violations, label).toEqual([]);
};
async function openDialog() {
  await openButton().click();
  await expect(dialog()).toBeVisible();
}
/** 写旁白 open (it may be shut, or already open from before). */
async function openScriptStep() {
  if ((await step("script").getAttribute("data-open")) !== "true")
    await step("script").locator("[data-step-toggle]").click();
  await expect(step("script")).toHaveAttribute("data-open", "true");
}
async function closeDialog() {
  await page.keyboard.press("Escape");
  await expect(dialog()).toHaveCount(0);
}
/** Closing a window that holds a narration nobody has used asks first (any language: the yes is the last button). */
async function closeUnused() {
  await page.keyboard.press("Escape");
  const confirm = page.locator(".ant-modal-confirm");
  await expect(confirm).toBeVisible();
  await confirm.locator(".ant-modal-confirm-btns .ant-btn-primary").click();
  await expect(dialog()).toHaveCount(0);
}

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c.toString("latin1")));
    req.on("end", () => {
      const reply = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      const url = req.url ?? "";
      if (url.endsWith("/models"))
        return reply(200, { data: [{ id: "qa-llm" }] });
      if (url === "/llm/v1/messages") {
        const text = requestText(
          JSON.parse(Buffer.from(raw, "latin1").toString("utf8")).messages[0]
            .content,
        );
        if (text.includes("你是视频旁白撰稿助手")) {
          asked.push({ text });
          const n = asked.length;
          const done = () => {
            answered++;
            if (mode === "fail")
              return reply(500, { error: { message: "the model is down" } });
            let said = narration(n);
            if (badNext > 0) {
              badNext--;
              said = "# 海边的清晨\n1. 清晨很安静。";
            } else if (mode === "long") {
              said = `${"字".repeat(20)}。`.repeat(200);
            }
            reply(200, {
              content: [{ type: "text", text: said }],
              usage: { input_tokens: 400, output_tokens: 150 },
            });
          };
          if (mode === "slow") return void setTimeout(done, 3500);
          return done();
        }
        // A request to split a script: each sentence is a shot.
        const script = text.split("文字稿：\n")[1];
        if (script !== undefined) {
          const parts = script.match(/[^。！？]*[。！？]”?/g) ?? [script];
          return void setTimeout(
            () =>
              reply(200, {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      look: "暖色胶片感",
                      shots: parts
                        .filter((p) => p.trim())
                        .map((p) => ({
                          narration: p.trim(),
                          visual: `画面：${p.trim().slice(0, 8)}，镜头缓缓推进`,
                        })),
                    }),
                  },
                ],
                usage: { input_tokens: 300, output_tokens: 200 },
              }),
            splitDelay,
          );
        }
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
  // No model of any kind yet: the button is not there, the way to add one is.
  const c = await go<{ id: string }>("CreateCanvas", "写旁白的画布");
  canvasID = c.id;
});
test.afterAll(async () => {
  await go("SetAppearance", "system").catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await browser?.close();
  server?.closeAllConnections?.();
  await new Promise<void>((r) => server?.close(() => r()));
});

test("with no 语言模型 the button is not there, and the way to add one is, in its place", async () => {
  await openEditor();
  await page.getByRole("button", { name: "添加文字稿" }).click();
  await expect(scriptCard().locator("textarea")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(openButton()).toHaveCount(0);
  const link = scriptCard().locator('[data-draft-model="llm"]');
  await expect(link).toHaveText("先添加一个语言模型 →");
  // Not the main button of the card: the card still has one and only one.
  await expect(scriptCard().locator("[data-next-main]")).toHaveCount(1);
  await fits("no 语言模型");
  await link.click();
  await expect(page).toHaveURL(/#\/settings\?tab=llm$/);
  await go("SaveConnection", {
    kind: "llm",
    name: "QA 语言模型",
    baseURL: `${root}/llm/v1`,
    model: "qa-llm",
    key: "qa-llm-key",
  });
  await openEditor();
  await expect(scriptCard().locator('[data-draft-model="llm"]')).toHaveCount(0);
  await expect(openButton()).toHaveText("帮我写旁白");
  await fits("with a 语言模型");
});

test("the window: an example fills the box and sends nothing, a length is a pressed button, Escape closes it and the keyboard comes back to the button", async () => {
  await openDialog();
  await expect(dialog()).toContainText("帮我写旁白");
  await expect(dialog().getByText("想做一个关于什么的视频？")).toBeVisible();
  await expect(idea()).toBeFocused();
  // Four everyday examples, in the interface language.
  await expect(dialog().locator("[data-draft-example]")).toHaveText([
    "一只流浪猫找到家",
    "介绍我家乡的一道小吃",
    "给妈妈的生日祝福",
    "清晨海边的一分钟",
  ]);
  await dialog().locator('[data-draft-example="1"]').click();
  await expect(idea()).toHaveValue("一只流浪猫找到家");
  expect(asked.length).toBe(0);
  // The three lengths, 中 by default, and what each means in characters.
  const lengths = dialog().locator("[data-draft-length]");
  await expect(lengths).toHaveText([
    "短（约 15 秒）",
    "中（约 30 秒）",
    "长（约 60 秒）",
  ]);
  await expect(
    dialog().locator('[data-draft-length="medium"]'),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(dialog().locator("[data-draft-target]")).toHaveText(
    "大约 135 个字",
  );
  await dialog().locator('[data-draft-length="long"]').click();
  await expect(dialog().locator('[data-draft-length="long"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(
    dialog().locator('[data-draft-length="medium"]'),
  ).toHaveAttribute("aria-pressed", "false");
  await expect(dialog().locator("[data-draft-target]")).toHaveText(
    "大约 270 个字",
  );
  await expect(dialog().locator("[data-draft-cost]")).toHaveText(
    "这会请语言模型写旁白，会产生少量语言模型费用。如果写回来的内容不能直接用，会自动再请求一次。不会生成图片或视频。",
  );
  // The idea is at most 200 characters.
  await idea().fill("字".repeat(260));
  expect([...(await idea().inputValue())].length).toBe(200);
  await idea().fill("");
  // Nothing is asked without an idea; the box takes the keyboard.
  await write().click();
  await expect(dialog().getByRole("alert")).toContainText("先写一句");
  await expect(idea()).toBeFocused();
  expect(asked.length).toBe(0);
  await closeDialog();
  await expect(openButton()).toBeFocused();
  expect(await storedText()).toBe("");
  await fits("after the window");
});

test("write, read, use: nothing is on the card until 用这段旁白, and one undo takes it away", async () => {
  mode = "ok";
  await openDialog();
  await dialog().locator('[data-draft-example="1"]').click();
  await write().click();
  await expect(result()).toBeVisible();
  expect(asked.length).toBe(1);
  // The request carries the idea, the length and no more.
  expect(asked[0].text).toContain("一只流浪猫找到家");
  await expect(result()).toHaveValue(narration(1));
  await expect(dialog().locator("[data-draft-again-note]")).toContainText(
    "重新请求语言模型",
  );
  // How long it takes to say, with the length that was chosen.
  await expect(dialog().locator("[data-draft-read]")).toHaveText(
    /^念出来约 \d+ 秒（选的是约 30 秒）$/,
  );
  await expect(dialog().locator("[data-draft-trimmed]")).toHaveCount(0);
  // The card is still empty, and the text can be changed here.
  expect(await storedText()).toBe("");
  await result().fill(narration(1) + "我们回家。");
  await expect(openButton()).toBeVisible();
  await dialog().locator("[data-draft-use]").click();
  await expect(dialog()).toHaveCount(0);
  await expect(scriptCard()).toContainText("第1个清晨");
  // The narration moved the way on and shut the step that had the button: the
  // keyboard is on the card's main button, not lost.
  await expect(scriptCard().locator("button[data-next-main]")).toBeFocused();
  await saved();
  expect(await storedText()).toBe(narration(1) + "我们回家。");
  // The way goes on to 拆成镜头.
  await expect(step("script")).toContainText("已完成");
  await expect(step("shots")).toHaveAttribute("data-open", "true");
  await fits("the narration is on the card");
  // One undo step.
  await page.locator(".canvas-stage").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+z");
  await saved();
  expect(await storedText()).toBe("");
  await expect(step("script")).toHaveAttribute("data-open", "true");
  await page.keyboard.press("Control+y");
  await saved();
  expect(await storedText()).toBe(narration(1) + "我们回家。");
});

test("with words on the card, using a narration asks first: 替换现在的旁白？", async () => {
  mode = "ok";
  await openScriptStep();
  await openDialog();
  await dialog().locator('[data-draft-example="3"]').click();
  await dialog().locator('[data-draft-length="short"]').click();
  const before = asked.length;
  // Each is a paid request: the person's own press.
  await expect(write()).toHaveAttribute("data-assist-person", "true");
  await write().click();
  await expect(result()).toBeVisible();
  await expect(dialog().locator("[data-draft-again]")).toHaveAttribute(
    "data-assist-person",
    "true",
  );
  expect(asked.length).toBe(before + 1);
  // 再写一次 is a new request.
  await dialog().locator("[data-draft-again]").click();
  await expect(result()).toHaveValue(narration(before + 2));
  expect(asked.length).toBe(before + 2);
  await dialog().locator("[data-draft-use]").click();
  const confirm = page.locator(".ant-modal-confirm");
  await expect(confirm).toContainText("替换现在的旁白？");
  // No: the card keeps its words and the narration stays in the window.
  await confirm.getByRole("button", { name: "取消" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(result()).toHaveValue(narration(before + 2));
  expect(await storedText()).toBe(narration(1) + "我们回家。");
  // Yes: replaced, and the window is closed.
  await dialog().locator("[data-draft-use]").click();
  await expect(confirm).toContainText("替换现在的旁白？");
  await confirm.getByRole("button", { name: "替换" }).click();
  await expect(dialog()).toHaveCount(0);
  await saved();
  expect(await storedText()).toBe(narration(before + 2));
});

test("cancelling while it waits changes nothing, even when the answer comes later", async () => {
  mode = "slow";
  await openScriptStep();
  await openDialog();
  await dialog().locator('[data-draft-example="2"]').click();
  const text = await storedText();
  const sent = asked.length;
  const got = answered;
  await write().click();
  const waiting = dialog().locator("[data-draft-waiting]");
  await expect(waiting).toBeVisible();
  await expect(waiting).toContainText("语言模型正在写旁白");
  await expect(waiting).toContainText("已用");
  // No percentage, and the keyboard is on 取消.
  await expect(waiting).not.toContainText("%");
  await expect(dialog().locator("[data-draft-cancel]")).toBeFocused();
  await fits("waiting");
  await dialog().locator("[data-draft-cancel]").click();
  await expect(waiting).toHaveCount(0);
  await expect(write()).toBeVisible();
  await expect(write()).toBeFocused();
  // The idea is kept to try again; no failure is shown for a cancel.
  await expect(idea()).toHaveValue("介绍我家乡的一道小吃");
  await expect(dialog().locator("[data-draft-error]")).toHaveCount(0);
  expect(asked.length).toBe(sent + 1);
  // The late answer arrives and changes nothing.
  await expect.poll(() => answered, { timeout: 8000 }).toBe(got + 1);
  await page.waitForTimeout(300);
  await expect(result()).toHaveCount(0);
  expect(await storedText()).toBe(text);
  // Escape while waiting closes the window and cancels as well.
  await write().click();
  await expect(waiting).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog()).toHaveCount(0);
  await expect(openButton()).toBeFocused();
  await expect.poll(() => answered, { timeout: 8000 }).toBe(got + 2);
  expect(await storedText()).toBe(text);
});

test("a failure is said in the window once and stays until the next try; the card is unchanged", async () => {
  mode = "fail";
  const text = await storedText();
  await openDialog();
  await dialog().locator('[data-draft-example="4"]').click();
  await write().click();
  const error = dialog().locator("[data-draft-error]");
  await expect(error).toBeVisible();
  // One message: no title that says the same thing again.
  await expect(error.locator(".ant-alert-description")).toHaveCount(0);
  const said = (await error.innerText()).trim();
  expect(said.length).toBeGreaterThan(8);
  // Still there a moment later, with the idea kept.
  await page.waitForTimeout(800);
  await expect(error).toBeVisible();
  await expect(idea()).toHaveValue("清晨海边的一分钟");
  expect(await storedText()).toBe(text);
  await axe("a failure in the window");
  // The next try takes it away.
  mode = "ok";
  await write().click();
  await expect(result()).toBeVisible();
  await expect(dialog().locator("[data-draft-error]")).toHaveCount(0);
  // Writing again fails while a result is shown: the result stays, the failure is above it.
  const shown = await result().inputValue();
  mode = "fail";
  await dialog().locator("[data-draft-again]").click();
  await expect(error).toBeVisible();
  await expect(result()).toHaveValue(shown);
  await expect(dialog().locator("[data-draft-use]")).toBeEnabled();
  mode = "ok";
  await dialog().locator("[data-draft-again]").click();
  await expect(error).toHaveCount(0);
  await expect(result()).not.toHaveValue(shown);
  await closeUnused();
  expect(await storedText()).toBe(text);
});

test("an answer the program cannot use is asked for once more, and the window says what it costs", async () => {
  mode = "ok";
  const text = await storedText();
  const before = asked.length;
  badNext = 1;
  await openDialog();
  await dialog().locator('[data-draft-example="2"]').click();
  await expect(dialog().locator("[data-draft-cost]")).toContainText(
    "会自动再请求一次",
  );
  await write().click();
  await expect(result()).toBeVisible();
  expect(asked.length).toBe(before + 2);
  expect(asked[before + 1].text).toContain("你上一次的回复有问题");
  expect(asked[before].text).not.toContain("你上一次");
  await expect(dialog().locator("[data-draft-error]")).toHaveCount(0);
  // Two bad answers in a row: it says so once, and the card is unchanged.
  await dialog().locator("[data-draft-back]").click();
  const confirm = page.locator(".ant-modal-confirm");
  await expect(confirm).toContainText("这段旁白还没用上，确定不要了吗？");
  await confirm.getByRole("button", { name: "不要了" }).click();
  await expect(idea()).toBeVisible();
  badNext = 2;
  await write().click();
  const error = dialog().locator("[data-draft-error]");
  await expect(error).toBeVisible();
  await expect(error).toContainText("文字稿没有改动");
  expect(asked.length).toBe(before + 4);
  expect(await storedText()).toBe(text);
  badNext = 0;
  await closeDialog();
});

test("a narration over the limit of a script is cut at a sentence end, and the window says so", async () => {
  mode = "long";
  await openDialog();
  await dialog().locator('[data-draft-example="1"]').click();
  await write().click();
  await expect(result()).toBeVisible();
  await expect(dialog().locator("[data-draft-trimmed]")).toHaveText(
    "旁白超过了文字稿的字数上限，已在句子结尾处截短。",
  );
  const cut = await result().inputValue();
  expect([...cut].length).toBeLessThanOrEqual(3000);
  expect(cut.endsWith("。")).toBe(true);
  // How long it takes to say is the canvas's own estimate: it runs long, and says so.
  await expect(dialog().locator("[data-draft-read]")).toHaveText(
    /^念出来约 \d{3,} 秒（选的是约 30 秒）$/,
  );
  // A text edited by hand is no longer the one that was cut.
  await result().fill("改短的旁白。");
  await expect(dialog().locator("[data-draft-trimmed]")).toHaveCount(0);
  mode = "ok";
  await closeUnused();
});

test("closing a window that holds a narration asks first, and keeps it when the answer is no", async () => {
  mode = "ok";
  const text = await storedText();
  await openDialog();
  await dialog().locator('[data-draft-example="3"]').click();
  await write().click();
  await expect(result()).toBeVisible();
  const kept = await result().inputValue();
  const confirm = page.locator(".ant-modal-confirm");
  // Escape, and the 取消 button, both ask.
  await page.keyboard.press("Escape");
  await expect(confirm).toContainText("这段旁白还没用上，确定不要了吗？");
  await confirm.getByRole("button", { name: "取消" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(result()).toHaveValue(kept);
  await dialog()
    .getByRole("button", { name: "取消", exact: true })
    .last()
    .click();
  await expect(confirm).toContainText("这段旁白还没用上，确定不要了吗？");
  await confirm.getByRole("button", { name: "不要了" }).click();
  await expect(dialog()).toHaveCount(0);
  await expect(openButton()).toBeFocused();
  expect(await storedText()).toBe(text);
  // With nothing to lose it closes at once.
  await openDialog();
  await expect(idea()).toBeFocused();
  await closeDialog();
});

test("the window is the card's: it stays when the step that has the button shuts, and the narration moves the way on with the keyboard kept", async () => {
  mode = "slow";
  await openScriptStep();
  await openDialog();
  await dialog().locator('[data-draft-example="2"]').click();
  await write().click();
  await expect(dialog().locator("[data-draft-waiting]")).toBeVisible();
  // The way moves on while it waits (a picture or a clip finishing does this):
  // the step body goes, the window and its request do not.
  await page.evaluate(() => {
    (
      document.querySelector(
        '[data-step="script"] [data-step-toggle]',
      ) as HTMLElement
    ).click();
  });
  await expect(scriptCard().locator('[data-step-body="script"]')).toHaveCount(
    0,
  );
  await expect(dialog()).toBeVisible();
  await expect(dialog().locator("[data-draft-waiting]")).toBeVisible();
  await expect(result()).toBeVisible({ timeout: 8000 });
  mode = "ok";
  await dialog().locator("[data-draft-use]").click();
  const confirm = page.locator(".ant-modal-confirm");
  await expect(confirm).toContainText("替换现在的旁白？");
  await confirm.getByRole("button", { name: "替换" }).click();
  await expect(dialog()).toHaveCount(0);
  // The step with the button is shut, so the keyboard goes to the main button.
  await expect(scriptCard().locator("button[data-next-main]")).toBeFocused();
  await saved();
  expect(await storedText()).toContain("它等了很久");
});

test("the keyboard does all of it, and a key in the window is not a key on the canvas", async () => {
  mode = "ok";
  const cards = await go<{ cards: unknown[] }>("GetCanvas", canvasID);
  await openScriptStep();
  // Select the card (it is what Delete would take away), then use the button by keyboard.
  await scriptCard().locator(".doc-head").click();
  await expect(scriptCard()).toHaveClass(/is-selected/);
  await openButton().focus();
  await page.keyboard.press("Enter");
  await expect(dialog()).toBeVisible();
  await expect(idea()).toBeFocused();
  // The card is selected: Delete, Backspace and Ctrl+Z in the window are not the canvas's.
  await dialog().locator("[data-draft-length]").first().focus();
  const text = await storedText();
  for (const key of ["Delete", "Backspace", "Control+z", "Control+y"])
    await page.keyboard.press(key);
  await page.waitForTimeout(600);
  await expect(scriptCard()).toHaveCount(1);
  expect(await storedText()).toBe(text);
  expect(
    (await go<{ cards: unknown[] }>("GetCanvas", canvasID)).cards.length,
  ).toBe(cards.cards.length);
  await idea().focus();
  // Letters that are shortcuts on the canvas are letters here.
  await page.keyboard.type("Delete 一个关于海边的 z", { delay: 5 });
  await expect(idea()).toHaveValue("Delete 一个关于海边的 z");
  // Tab goes through the examples, the lengths, 取消 and on to 写旁白.
  const order: string[] = [];
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    const at = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return el?.dataset.draftExample
        ? `example${el.dataset.draftExample}`
        : el?.dataset.draftLength
          ? `length-${el.dataset.draftLength}`
          : el?.hasAttribute("data-draft-write")
            ? "write"
            : (el?.textContent ?? "").trim();
    });
    order.push(at);
    if (at === "write") break;
  }
  expect(order).toEqual([
    "example1",
    "example2",
    "example3",
    "example4",
    "length-short",
    "length-medium",
    "length-long",
    "取消",
    "write",
  ]);
  await page.keyboard.press("Enter");
  await expect(result()).toBeFocused();
  // Use it with the keyboard: to 用这段旁白 and Enter, then the confirmation.
  await dialog().locator("[data-draft-use]").focus();
  await page.keyboard.press("Enter");
  const confirm = page.locator(".ant-modal-confirm");
  await expect(confirm).toContainText("替换现在的旁白？");
  await page.keyboard.press("Escape");
  await expect(confirm).toHaveCount(0);
  await expect(dialog()).toBeVisible();
  await closeUnused();
  await expect(openButton()).toBeFocused();
  // The canvas did not lose a card or move.
  const now = await go<{ cards: unknown[] }>("GetCanvas", canvasID);
  expect(now.cards.length).toBe(cards.cards.length);
});

test("both appearances and two languages, with the accessibility check, and the card keeps its size", async () => {
  mode = "ok";
  const docs = process.env.IW_SHOT_DIR;
  const want: Record<string, { open: string; write: string; idea: string }> = {
    "zh-CN": {
      open: "帮我写旁白",
      write: "写旁白",
      idea: "想做一个关于什么的视频？",
    },
    en: {
      open: "Help me write it",
      write: "Write the narration",
      idea: "What is the video about?",
    },
    vi: {
      open: "Giúp tôi viết",
      write: "Viết lời dẫn",
      idea: "Bạn muốn làm video về điều gì?",
    },
    ja: {
      open: "書いてもらう",
      write: "ナレーションを書く",
      idea: "どんな動画を作りたいですか？",
    },
    ko: {
      open: "도움받아 쓰기",
      write: "내레이션 쓰기",
      idea: "어떤 영상을 만들고 싶으세요?",
    },
  };
  let i = 0;
  for (const [lang, w] of Object.entries(want)) {
    await go("SetInterfaceLanguage", lang);
    await go("SetAppearance", i++ % 2 ? "light" : "dark");
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(scriptCard()).toBeVisible();
    // An empty script, so 写旁白 is the open step.
    const now = await go<{
      cards: { kind: string; text?: string }[];
    }>("GetCanvas", canvasID);
    if (now.cards.find((c) => c.kind === "script")?.text) {
      await go("SaveCanvas", {
        ...now,
        cards: now.cards.map((c) =>
          c.kind === "script" ? { ...c, text: "" } : c,
        ),
      });
      await page.reload();
      await page.waitForFunction(() => !!window.go?.main?.App);
      await expect(scriptCard()).toBeVisible();
    }
    await expect(openButton()).toHaveText(w.open);
    await fits(`the button in ${lang}`);
    if (docs)
      await scriptCard().screenshot({
        path: path.join(docs, `canvas-draft-card-${lang}.png`),
      });
    await openDialog();
    await expect(dialog()).toContainText(w.idea);
    await expect(write()).toHaveText(w.write);
    await dialog().locator('[data-draft-example="1"]').click();
    await expect(idea()).not.toHaveValue("");
    await axe(`${lang} the form`);
    if (docs)
      await dialog().screenshot({
        path: path.join(docs, `canvas-draft-form-${lang}.png`),
      });
    await write().click();
    await expect(result()).toBeVisible();
    // The words of the window, none of them a key or a placeholder.
    const words = await dialog().innerText();
    expect(words).not.toMatch(/canvas\.|\{[a-z]+\}/);
    await axe(`${lang} the result`);
    if (docs)
      await dialog().screenshot({
        path: path.join(docs, `canvas-draft-result-${lang}.png`),
      });
    await closeUnused();
    await expect(openButton()).toBeFocused();
    await fits(`after the window in ${lang}`);
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "dark");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  expect(problems).toEqual([]);
});

test("while the script is being split the button says why and does nothing, and a narration cannot be put on it", async () => {
  mode = "ok";
  splitDelay = 6000;
  const c = await go<{ id: string }>("CreateCanvas", "拆镜头时的画布");
  canvasID = c.id;
  await openEditor();
  await page.getByRole("button", { name: "添加文字稿" }).click();
  await scriptCard().locator("textarea").fill(SCRIPT);
  await page.keyboard.press("Escape");
  await saved();
  // A narration is in the window ...
  await openScriptStep();
  await openDialog();
  await dialog().locator('[data-draft-example="1"]').click();
  await write().click();
  await expect(result()).toBeVisible();
  // ... and the script is split meanwhile (the main button is in the step that
  // shows when 写旁白 is shut; the window is above the card, so this goes round it).
  await page.evaluate(() => {
    (
      document.querySelector(
        '[data-step="script"] [data-step-toggle]',
      ) as HTMLElement
    ).click();
  });
  await page.evaluate(() => {
    (
      document.querySelector('button[data-next-main="split"]') as HTMLElement
    ).click();
  });
  const confirm = page.locator(".ant-modal-confirm");
  await expect(confirm).toContainText("拆成镜头？");
  await confirm.getByRole("button", { name: "拆成镜头" }).click();
  await expect(scriptCard().locator('[data-next-main="busy"]')).toBeVisible();
  // The card refuses the narration: the window stays, says so, and keeps it.
  await dialog().locator("[data-draft-use]").click();
  await expect(confirm).toContainText("替换现在的旁白？");
  await confirm.getByRole("button", { name: "替换" }).click();
  await expect(confirm).toHaveCount(0);
  const refused = dialog().locator("[data-draft-refused]");
  await expect(refused).toContainText("正在拆镜头");
  await expect(dialog()).toBeVisible();
  await expect(result()).not.toHaveValue("");
  expect(await storedText()).toBe(SCRIPT);
  await closeUnused();
  // The button stays where it is, reachable by keyboard, with the reason read out, and does nothing.
  await openScriptStep();
  const button = openButton();
  await expect(button).toHaveAttribute("aria-disabled", "true");
  await button.focus();
  await expect(button).toBeFocused();
  const reason = await button.getAttribute("aria-describedby");
  expect(reason).toBeTruthy();
  await expect(page.locator(`[id="${reason}"]`)).toHaveText(
    "正在拆镜头，等拆完再写旁白",
  );
  await page.keyboard.press("Enter");
  await page.waitForTimeout(400);
  await expect(dialog()).toHaveCount(0);
  await fits("the button while the script is split");
  // When the split is done the button works again (the step shuts by itself as
  // the way moves on, so it is opened again).
  await expect(async () => {
    await openScriptStep();
    await expect(openButton()).not.toHaveAttribute("aria-disabled", "true", {
      timeout: 1000,
    });
  }).toPass({ timeout: 25000 });
  await openDialog();
  await expect(idea()).toBeFocused();
  await closeDialog();
  splitDelay = 0;
});
