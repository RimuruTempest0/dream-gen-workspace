// 画布 (0.9.6) desktop QA: the 新手指引 tour. Four steps on an empty canvas, each
// waiting for what the customer does (click the entry, write or use the sample
// text, split into shots, read the progress and say "知道了"); the way straight
// to adding a language model; skipping counts and three starts turn it off; the
// switch on shows it on every empty canvas without counting; the "?" walks it
// again without counting or changing the switch; a canvas with content never
// shows it. The split is done by a fake language model: no image is drawn, no
// clip is made, nothing real is called or billed.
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
import { callsSettled, motionSettled } from "./settle";
test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
let browser: Browser, page: Page, server: http.Server, root: string;
const problems: string[] = [];
const llmRequests: string[] = [];
type Lang = "zh-CN" | "en" | "vi" | "ja" | "ko";
const table = JSON.parse(
  fs.readFileSync(
    path.resolve(import.meta.dirname, "../src/i18n/messages/canvas.json"),
    "utf8",
  ),
) as Record<Lang, Record<string, string>>;
const langs: Lang[] = ["zh-CN", "en", "vi", "ja", "ko"];
const text = (lang: Lang, key: string) => table[lang][key];
const zh = (key: string) => text("zh-CN", key);

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
type State = { mode: string; starts: number; show: boolean };
const onboarding = () => go<State>("OnboardingState");
const tour = () => page.locator(".canvas-tour");
const ring = () => page.locator(".canvas-tour-ring");
const skip = () => page.locator('[data-tour="skip"]');
const cards = () => page.locator("[data-card]");
const scriptCard = () => page.locator(".canvas-card.is-script");
const shotCards = () => page.locator(".canvas-card.is-shot");
const step = (n: number) =>
  expect(page.locator(`.canvas-tour[data-tour-step="${n}"]`)).toBeVisible();

// A new empty canvas, opened (through the list, so the editor mounts again).
async function freshCanvas(name: string) {
  const made = await go<{ id: string }>("CreateCanvas", name);
  await openCanvas(made.id);
  return made.id;
}
async function openCanvas(id: string) {
  await page.goto("http://wails.localhost/#/canvas");
  await expect(page.locator(".canvas-stage")).toHaveCount(0);
  await page.goto(`http://wails.localhost/#/canvas/${id}`);
  await expect(page.locator(".canvas-stage")).toBeVisible();
}
const box = async (selector: string) =>
  (await page.locator(selector).first().boundingBox())!;
// (The view may be gliding and the ring is measured every frame: the two boxes
// are read until they agree.)
/** The ring sits around the element: the element's box is inside the ring's. */
async function ringAround(selector: string) {
  // The ring follows its target a frame behind, and the two boxes are read one
  // after the other: the rows of a step card glide when its step changes.
  await expect(async () => {
    const r = (await ring().boundingBox())!;
    const e = await box(selector);
    expect(r).toBeTruthy();
    expect(e.x).toBeGreaterThanOrEqual(r.x - 1);
    expect(e.y).toBeGreaterThanOrEqual(r.y - 1);
    expect(e.x + e.width).toBeLessThanOrEqual(r.x + r.width + 1);
    expect(e.y + e.height).toBeLessThanOrEqual(r.y + r.height + 1);
  }).toPass({ timeout: 5000 });
}
async function insideStage(selector: string) {
  await expect(async () => {
    const s = (await page.locator(".canvas-stage").boundingBox())!;
    const e = await box(selector);
    expect(e.x).toBeGreaterThanOrEqual(s.x - 1);
    expect(e.y).toBeGreaterThanOrEqual(s.y - 1);
    expect(e.x + e.width).toBeLessThanOrEqual(s.x + s.width + 1);
    expect(e.y + e.height).toBeLessThanOrEqual(s.y + s.height + 1);
  }).toPass({ timeout: 5000 });
}
const shots = process.env.CANVAS_SHOTS;
async function shot(name: string) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, name) });
}
const axe = async () => {
  // The bubble, its ring and its words fade in from step to step, and the
  // stage under them fades in when the canvas opens.
  await motionSettled(page);
  const r = await new AxeBuilder({ page })
    .include(".canvas-tour-layer")
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(r.violations).toEqual([]);
};

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c.toString("latin1")));
    req.on("end", () => {
      const reply = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.url?.endsWith("/models"))
        return reply(200, { data: [{ id: "qa-llm" }] });
      // The language model: cuts the script after every full stop, verbatim.
      if (req.url === "/llm/v1/messages") {
        const asked = String(
          JSON.parse(Buffer.from(raw, "latin1").toString("utf8")).messages[0]
            .content,
        );
        llmRequests.push(asked);
        const script = asked.split("文字稿：\n")[1] ?? "";
        const parts = script.match(/[^。！？]*[。！？]”?/g) ?? [script];
        const answer = {
          look: "海边的小女孩，暖色胶片感，清晨柔光",
          shots: parts
            .filter((p) => p.trim())
            .map((p) => ({
              narration: p.trim(),
              visual: `画面：${p.trim().slice(0, 8)}，镜头缓缓推进`,
            })),
        };
        return void setTimeout(
          () =>
            reply(200, {
              content: [{ type: "text", text: JSON.stringify(answer) }],
              usage: { input_tokens: 300, output_tokens: 200 },
            }),
          800,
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
});
test.afterAll(async () => {
  await go("SetAppearance", "system").catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await browser?.close();
  server?.closeAllConnections?.();
  await new Promise<void>((r) => server?.close(() => r()));
});
const addLanguageModel = () =>
  go("SaveConnection", {
    kind: "llm",
    name: "QA 语言模型",
    baseURL: `${root}/llm/v1`,
    model: "qa-llm",
    key: "qa-llm-key",
  });

test("without a language model step 3 sends the customer to add one, and the walk is there when they come back", async () => {
  await go("SetOnboardingQA", "first", 0, []);
  await freshCanvas("没有语言模型");
  // Step 1: the entry is lit, holds the keyboard, and the start is counted once.
  await step(1);
  await expect(tour()).toContainText(zh("canvas.tour.step1"));
  await expect(tour()).toContainText("第 1 步，共 4 步");
  await ringAround('[data-onboarding="entry-script"]');
  await expect(page.locator('[data-onboarding="entry-script"]')).toBeFocused();
  await expect.poll(async () => (await onboarding()).starts).toBe(1);
  // It comes in by a fade, not at once.
  await expect(ring()).toHaveCSS("animation-name", "fade-in");
  await expect(tour()).toHaveCSS("animation-name", "fade-in");
  // Read out by screen readers.
  await expect(
    page.locator('.sr-only[role="status"]', {
      hasText: zh("canvas.tour.step1"),
    }),
  ).toHaveCount(1);
  await axe();
  // Nothing happens until the entry is used.
  await page.waitForTimeout(500);
  await step(1);
  await page.locator('[data-onboarding="entry-script"]').click();
  // Step 2: the card is open for writing, the sample is offered.
  await step(2);
  await expect(scriptCard()).toHaveCount(1);
  await expect(scriptCard().locator("textarea")).toBeFocused();
  await expect(tour()).toContainText(zh("canvas.tour.step2"));
  await ringAround(".canvas-card.is-script");
  await axe();
  await page.getByRole("button", { name: zh("canvas.tour.sample") }).click();
  // Step 3 with no language model: add one first, straight to its tab.
  await step(3);
  // The sample text is the first words of the done 写旁白, one line.
  await expect(
    scriptCard().locator('[data-step="script"] [data-step-summary]'),
  ).toContainText("清晨，海边的天刚");
  await expect(tour()).toContainText(zh("canvas.tour.step3Model"));
  await ringAround('[data-next-main="model"]');
  const link = page.locator('[data-tour="model"]');
  await expect(link).toHaveText(zh("canvas.next.model.llm"));
  await expect(link).toHaveAttribute("href", /tab=llm/);
  await expect(shotCards()).toHaveCount(0);
  await link.click();
  await expect(page).toHaveURL(/#\/settings\?tab=llm/);
  await expect.poll(async () => (await onboarding()).starts).toBe(1);
  // Back on the canvas (the walk was kept): still step 3, not counted again.
  await page.goBack();
  await expect(page.locator(".canvas-stage")).toBeVisible();
  await step(3);
  expect((await onboarding()).starts).toBe(1);
  expect(llmRequests).toHaveLength(0);
});

test("the whole walk: write, split with the fake language model, read the progress, say 知道了", async () => {
  await addLanguageModel();
  await go("SetOnboardingQA", "first", 0, []);
  await freshCanvas("四步走完");
  await step(1);
  await expect(page.locator('[data-onboarding="entry-script"]')).toBeFocused();
  await motionSettled(page);
  await shot("tour-step1.png");
  await page.keyboard.press("Enter"); // the focused entry
  await step(2);
  const field = scriptCard().locator("textarea");
  await expect(field).toBeFocused();
  // Typing is not interrupted when the step moves on.
  await field.fill("清晨的海边，风很轻。她沿着沙滩慢慢走。");
  await step(3);
  await expect(field).toBeFocused();
  await expect(tour()).toContainText(zh("canvas.tour.step3"));
  await ringAround('[data-next-main="split"]');
  await page.keyboard.press("Escape");
  // The card is pushed off to the left of the window: step 4 must bring it back.
  const s = (await page.locator(".canvas-stage").boundingBox())!;
  await page.mouse.move(s.x + s.width - 40, s.y + 90);
  await page.mouse.down();
  await page.mouse.move(s.x + s.width - 700, s.y + 90, { steps: 6 });
  await page.mouse.up();
  await scriptCard().getByRole("button", { name: "拆成镜头" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "拆成镜头" })
    .click();
  // While it runs, the sentence says so; nothing else moves on by itself.
  await expect(tour()).toContainText(zh("canvas.tour.step3Busy"));
  await step(4);
  await expect(shotCards()).toHaveCount(2);
  await expect(tour()).toContainText(zh("canvas.tour.step4"));
  await expect(page.locator('[data-tour="done"]')).toBeFocused();
  // The card is in sight, and the ring is on step ③ (让镜头像同一个故事), the step
  // the way is at after the split, with the 下一步 line and the main button in it.
  const look = '.canvas-card.is-script [data-step="look"]';
  await insideStage(".canvas-card.is-script");
  await insideStage(look);
  await ringAround(look);
  await expect(page.locator(look)).toHaveAttribute("data-open", "true");
  // (No 图片模型 on this machine: the way to add one stands where the button and the 下一步 line would.)
  await expect(page.locator(look + " [data-next-main]")).toBeVisible();
  await expect(page.locator(".canvas-tour-actions button")).toHaveCount(1);
  await axe();
  await shot("tour-step4.png");
  // Nothing was drawn or made: no candidate, no request on any shot.
  const id = page.url().split("/canvas/")[1];
  const saved = await go<{ cards: Record<string, unknown>[] }>("GetCanvas", id);
  const shots = saved.cards.filter((c) => c.kind === "shot");
  expect(shots).toHaveLength(2);
  for (const c of shots) {
    expect(c.candidates ?? []).toHaveLength(0);
    expect(c.requests ?? []).toHaveLength(0);
    expect(c.clips ?? []).toHaveLength(0);
  }
  expect(llmRequests).toHaveLength(1);
  // 知道了 ends it: one full walk turns the first-use guide off.
  await page.locator('[data-tour="done"]').click();
  await expect(tour()).toHaveCount(0);
  const state = await onboarding();
  expect(state.show).toBe(false);
  expect(state.starts).toBe(1);
  // It does not come back on the next empty canvas.
  await freshCanvas("不再出现");
  await expect(tour()).toHaveCount(0);
});

test("step 2 waits while the customer is typing, and goes on when they stop for a moment or leave the box", async () => {
  await addLanguageModel();
  await go("SetOnboardingQA", "on", 0, []);
  await freshCanvas("边写边等");
  await step(1);
  await page.locator('[data-onboarding="entry-script"]').click();
  await step(2);
  const field = scriptCard().locator("textarea");
  await expect(field).toBeFocused();
  // Keys half a second apart are never a pause: the first letter does not end the step.
  for (const ch of "海边清晨") {
    await page.keyboard.type(ch);
    await page.waitForTimeout(500);
    await step(2);
  }
  const last = Date.now();
  // Stopping for 1.5 seconds moves it on, with the typing not interrupted.
  await step(3);
  expect(Date.now() - last).toBeGreaterThan(800);
  await expect(field).toBeFocused();
  // A correction at step 3 does not take it back to step 2.
  await page.keyboard.type("，");
  await page.waitForTimeout(300);
  await step(3);

  // Leaving the box moves it on at once.
  await freshCanvas("离开文本框");
  await step(1);
  await page.locator('[data-onboarding="entry-script"]').click();
  await step(2);
  await expect(scriptCard().locator("textarea")).toBeFocused();
  await page.keyboard.type("海");
  await page.keyboard.press("Escape");
  await expect(page.locator('.canvas-tour[data-tour-step="3"]')).toBeVisible({
    timeout: 1000,
  });
});

test("skipping counts as a start, and three starts turn the walk off", async () => {
  await go("SetOnboardingQA", "first", 0, []);
  for (const n of [1, 2, 3]) {
    await freshCanvas(`跳过${n}`);
    await step(1);
    await expect.poll(async () => (await onboarding()).starts).toBe(n);
    await skip().click();
    await expect(tour()).toHaveCount(0);
    expect((await onboarding()).starts).toBe(n);
  }
  expect((await onboarding()).show).toBe(false);
  await freshCanvas("第四次");
  await expect(tour()).toHaveCount(0);
  expect((await onboarding()).starts).toBe(3);
});

test("Escape in the bubble skips, and the keyboard reaches Skip", async () => {
  await go("SetOnboardingQA", "first", 0, []);
  await freshCanvas("键盘跳过");
  await step(1);
  await skip().focus();
  await expect(skip()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(tour()).toHaveCount(0);
  await expect(cards()).toHaveCount(0);
});

test("switched on by hand it shows on every empty canvas and counts nothing", async () => {
  await go("SetOnboardingEnabled", true);
  for (const n of [1, 2, 3, 4]) {
    await freshCanvas(`手动开${n}`);
    await step(1);
    await skip().click();
  }
  const state = await onboarding();
  expect(state.mode).toBe("on");
  expect(state.starts).toBe(0);
  // A whole walk does not turn it off either.
  await freshCanvas("手动开走完");
  await page.locator('[data-onboarding="entry-script"]').click();
  await step(2);
  await page.getByRole("button", { name: zh("canvas.tour.sample") }).click();
  await step(3);
  await scriptCard().getByRole("button", { name: "拆成镜头" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "拆成镜头" })
    .click();
  await step(4);
  await page.locator('[data-tour="done"]').click();
  expect((await onboarding()).mode).toBe("on");
  await freshCanvas("手动开之后");
  await step(1);
  await skip().click();
});

test("the ? walks it again for a while and changes neither the count nor the switch", async () => {
  await go("SetOnboardingQA", "auto-off", 3, []);
  const before = await onboarding();
  expect(before.show).toBe(false);
  await freshCanvas("问号重走");
  await expect(tour()).toHaveCount(0);
  // The ? at the bottom right offers it, under the shortcuts.
  await page.getByRole("button", { name: zh("canvas.hint.label") }).click();
  await page.getByRole("button", { name: zh("canvas.tour.replay") }).click();
  await step(1);
  await ringAround('[data-onboarding="entry-script"]');
  await page.locator('[data-onboarding="entry-script"]').click();
  await step(2);
  await page.getByRole("button", { name: zh("canvas.tour.sample") }).click();
  await step(3);
  await scriptCard().getByRole("button", { name: "拆成镜头" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "拆成镜头" })
    .click();
  await step(4);
  await page.locator('[data-tour="done"]').click();
  await expect(tour()).toHaveCount(0);
  expect(await onboarding()).toEqual(before);
  // On a canvas that has cards the first step lights the toolbar button, and the
  // walk follows the card put down next, not the ones already there.
  await page.getByRole("button", { name: zh("canvas.hint.label") }).click();
  await page.getByRole("button", { name: zh("canvas.tour.replay") }).click();
  await step(1);
  await ringAround('[data-onboarding="add-script"]');
  await expect(page.locator('[data-onboarding="add-script"]')).toBeFocused();
  await page.locator('[data-onboarding="add-script"]').click();
  await step(2);
  // The script and its 3 shots from before, and the new script.
  await expect(cards()).toHaveCount(5);
  await skip().click();
  expect(await onboarding()).toEqual(before);
});

test("a canvas that already has content never shows it", async () => {
  await go("SetOnboardingQA", "auto-off", 0, []);
  const id = await freshCanvas("有内容");
  await page.getByRole("button", { name: zh("canvas.addScript") }).click();
  await expect(cards()).toHaveCount(1);
  await expect(page.locator(".canvas-status")).toHaveAttribute(
    "data-save-state",
    "saved",
    { timeout: 8000 },
  );
  await go("SetOnboardingQA", "first", 0, []);
  await openCanvas(id);
  await expect(cards()).toHaveCount(1);
  await expect(tour()).toHaveCount(0);
  expect((await onboarding()).starts).toBe(0);
  await go("SetOnboardingEnabled", true);
  await openCanvas(id);
  await expect(tour()).toHaveCount(0);
});

test("the walk reads right in five languages and both appearances, with the sample text", async () => {
  await go("SetOnboardingQA", "on", 0, []);
  for (const [i, lang] of langs.entries()) {
    await go("SetInterfaceLanguage", lang);
    await go("SetAppearance", i % 2 ? "light" : "dark");
    await page.goto("http://wails.localhost/#/canvas");
    await callsSettled(page);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await freshCanvas(`语言${lang}`);
    await step(1);
    await expect(tour()).toContainText(text(lang, "canvas.tour.step1"));
    await expect(tour()).toContainText(
      text(lang, "canvas.tour.stepOf")
        .replace("{step}", "1")
        .replace("{total}", "4"),
    );
    await expect(skip()).toHaveText(text(lang, "canvas.tour.skip"));
    await axe();
    await page.locator('[data-onboarding="entry-script"]').click();
    await step(2);
    await expect(tour()).toContainText(text(lang, "canvas.tour.step2"));
    await axe();
    await page
      .getByRole("button", { name: text(lang, "canvas.tour.sample") })
      .click();
    await step(3);
    await expect(
      scriptCard().locator('[data-step="script"] [data-step-summary]'),
    ).toContainText(text(lang, "canvas.tour.sampleText").slice(0, 8));
    await expect(tour()).toContainText(text(lang, "canvas.tour.step3"));
    await axe();
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "dark");
  expect(problems).toEqual([]);
});
