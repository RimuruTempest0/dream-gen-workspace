// 画布 (0.9.21) desktop QA: a 成片 made by hand and finished out of sight is said
// on screen, with the way to it. With its card in view there is no notice, and
// leaving the canvas takes the notice down. The clips come from a fake video
// service, the film is made by the bundled ffmpeg on this computer. Nothing real
// is called and nothing is billed.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { clipReply, requestText } from "./clip-llm";
import { callsSettled, motionSettled } from "./settle";
import { addPicture } from "./picture-menu";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
test.describe.configure({ mode: "serial" });
test.setTimeout(120000);

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const fixture = fs
  .readFileSync(path.resolve(import.meta.dirname, "fixture.png"))
  .toString("base64");
const clipBytes = fs.readFileSync(
  path.resolve(import.meta.dirname, "clip.mp4"),
);
/** A film takes this long before ffmpeg runs: time to look elsewhere. */
const FILM_DELAY = 2500;
let browser: Browser, page: Page, server: http.Server, root: string;
let canvasID = "";
const problems: string[] = [];

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
const stage = () => page.locator(".canvas-stage");
const shotCards = () => page.locator(".canvas-card.is-shot");
const filmCard = () => page.locator(".canvas-card.is-film");
const notice = () => page.locator(".canvas-film-notice");
const goSee = () => notice().getByRole("button", { name: "去看成片" });
const said = (words: string) =>
  page.locator('.sr-only[role="status"]', { hasText: words });
const makeButton = () =>
  filmCard().getByRole("button", { name: /^(拼成片|重拼)$/ });
type Stored = { cards: { id: string; kind: string; x: number; y: number }[] };

/** The canvas with the 成片 card at the top left of the window, loaded anew. */
async function showFilmCard() {
  const now = await go<Stored & Record<string, unknown>>("GetCanvas", canvasID);
  const card = now.cards.find((c) => c.kind === "film")!;
  await go("SaveCanvas", {
    ...now,
    viewport: { x: 24 - card.x, y: 16 - card.y, k: 1 },
  });
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(stage()).toBeVisible();
  await callsSettled(page);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(filmCard()).toBeVisible();
}
/** Whether any of the 成片 card is inside the stage. */
const filmInSight = () =>
  page.evaluate(() => {
    const s = document.querySelector(".canvas-stage")!.getBoundingClientRect();
    const f = document
      .querySelector(".canvas-card.is-film")
      ?.getBoundingClientRect();
    return (
      !!f &&
      f.right > s.left &&
      f.left < s.right &&
      f.bottom > s.top &&
      f.top < s.bottom
    );
  });
/** Slides the canvas sideways until the 成片 card is off the window. */
async function lookAway() {
  const box = (await stage().boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 6);
  await page.mouse.wheel(2400, 1);
  await expect.poll(filmInSight).toBe(false);
}
/** And back again. */
async function slideBack() {
  const box = (await stage().boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 6);
  await page.mouse.wheel(-2400, -1);
  await expect.poll(filmInSight).toBe(true);
}
/** Once the glide has ended (the box holds still), the card is whole inside the stage. */
async function wholeInStage() {
  let last = "";
  await expect
    .poll(
      async () => {
        const now = JSON.stringify(await filmCard().boundingBox());
        const still = now === last;
        last = now;
        return still;
      },
      { intervals: [200] },
    )
    .toBe(true);
  const s = (await stage().boundingBox())!;
  const b = (await filmCard().boundingBox())!;
  expect(b.x).toBeGreaterThanOrEqual(s.x - 1);
  expect(b.y).toBeGreaterThanOrEqual(s.y - 1);
  expect(b.x + b.width).toBeLessThanOrEqual(s.x + s.width + 1);
  expect(b.y + b.height).toBeLessThanOrEqual(s.y + s.height + 1);
  // Nor is any of it left under the minimap (its button is at its bottom right).
  const map = (await page.locator(".canvas-minimap").boundingBox())!;
  expect(b.x + b.width <= map.x || b.y + b.height <= map.y).toBe(true);
}
async function axe(label: string) {
  await motionSettled(page);
  const r = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(r.violations, label).toEqual([]);
}
/** A picture of the window, only where IW_SHOT_DIR says. */
async function shot(name: string) {
  const dir = process.env.IW_SHOT_DIR;
  if (!dir) return;
  await motionSettled(page);
  await page.screenshot({ path: path.join(dir, name) });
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
      if (url.startsWith("/vid/v1")) {
        const rest = url.slice("/vid/v1".length);
        if (rest === "/models")
          return reply(200, { data: [{ id: "h3-enhanced-fast" }] });
        if (rest === "/videos" && req.method === "POST")
          return reply(200, { id: `vid_${Date.now()}`, status: "queued" });
        if (rest.endsWith("/content")) {
          res.writeHead(200, { "content-type": "video/mp4" });
          return void res.end(clipBytes);
        }
        if (rest.startsWith("/videos/"))
          return reply(200, {
            id: rest.slice("/videos/".length),
            status: "completed",
          });
      }
      if (url === "/llm/v1/messages") {
        const text = requestText(
          JSON.parse(Buffer.from(raw, "latin1").toString("utf8")).messages[0]
            .content,
        );
        return reply(200, {
          content: [{ type: "text", text: clipReply(text) }],
          usage: { input_tokens: 900, output_tokens: 700 },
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
  await page.waitForFunction(() => !!window.go?.main?.App);
  await page.evaluate(async () => window.go!.main!.App!.ResetDesktopQA());
  // The 新手指引 has its own tests (canvas-onboarding.spec.ts); here it stays away.
  await go("SetOnboardingQA", "auto-off", 0, []);
  await go("SetQAVideoTimes", 300, 300, 1500);
  await go("SetQAFilmDelay", 0);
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
    kind: "video",
    name: "QA 视频模型",
    baseURL: `${root}/vid/v1`,
    model: "h3-enhanced-fast",
    key: "qa-video-key",
  });
  await go("SaveConnection", {
    kind: "llm",
    name: "QA 语言模型",
    baseURL: `${root}/llm/v1`,
    model: "qa-llm",
    key: "qa-llm-key",
  });
});
test.afterAll(async () => {
  await go("SetQAFilmDelay", 0).catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await browser?.close();
  server?.closeAllConnections?.();
  await new Promise<void>((r) => server?.close(() => r()));
});

test("a canvas with two shots, their clips and a 成片 card", async () => {
  const a = await go<{ id: string }>("ImportImage", "镜头.png", fixture);
  const c = await go<{ id: string } & Record<string, unknown>>(
    "CreateCanvas",
    "看别处时做完",
  );
  canvasID = c.id;
  const text = "清晨的海边，风很轻。她沿着沙滩慢慢走。";
  const mk = (id: string, order: number, narration: string) => ({
    id,
    kind: "shot",
    x: 460 + (order - 1) * 360,
    y: 0,
    w: 340,
    h: 520,
    scriptID: "s1",
    order,
    narration,
    visual: `画面${order}：清晨的海边，镜头缓缓推进`,
    seconds: 4,
    candidates: [a.id],
    chosen: a.id,
  });
  await go("SaveCanvas", {
    ...c,
    cards: [
      {
        id: "s1",
        kind: "script",
        x: 0,
        y: 0,
        w: 380,
        h: 520,
        text,
        look: "二十多岁的女孩，白色毛衣，长发；暖色胶片感",
        splitAt: await go("ScriptFingerprint", text),
      },
      mk("h1", 1, "清晨的海边，风很轻。"),
      mk("h2", 2, "她沿着沙滩慢慢走。"),
      {
        id: "f1",
        kind: "film",
        x: 1216,
        y: 0,
        w: 380,
        h: 640,
        scriptID: "s1",
      },
    ],
    links: [],
    viewport: { x: 28, y: 24, k: 1 },
  });
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(shotCards()).toHaveCount(2);
  await page
    .locator(".canvas-card.is-script")
    .getByRole("button", { name: "为全部镜头生成片段" })
    .click();
  await page.getByRole("dialog").getByRole("button", { name: "生成" }).click();
  for (let i = 0; i < 2; i++)
    await expect(shotCards().nth(i).locator(".doc-clip-play")).toBeVisible({
      timeout: 30000,
    });
  await expect(page.locator(".canvas-status")).toHaveText("已保存", {
    timeout: 8000,
  });
});

test("a film finished out of sight: a notice with 去看成片, which brings the card whole, selected and with the keyboard", async () => {
  await go("SetQAFilmDelay", FILM_DELAY);
  for (const mode of ["dark", "light"]) {
    await go("SetAppearance", mode);
    await showFilmCard();
    await makeButton().click();
    await lookAway();
    await expect(notice()).toContainText("成片做好了", { timeout: 30000 });
    await expect(goSee()).toBeVisible();
    // Read once, by the notice itself: the page's own announcer says nothing of it.
    await expect(said("成片完成")).toHaveCount(0);
    // The view was not taken.
    expect(await filmInSight()).toBe(false);
    await axe(`the notice, ${mode}`);
    await shot(`film-ready-by-hand-${mode}.png`);
    await goSee().click();
    await expect(notice()).toHaveCount(0);
    await expect(filmCard()).toHaveClass(/is-selected/);
    await expect(filmCard()).toBeFocused();
    await wholeInStage();
    await shot(`film-ready-went-${mode}.png`);
  }
  await go("SetAppearance", "dark");
});

test("closed with the keyboard, the notice leaves the keyboard on the canvas", async () => {
  await showFilmCard();
  await makeButton().click();
  await lookAway();
  await expect(goSee()).toBeVisible({ timeout: 30000 });
  await notice().locator(".ant-notification-notice-close").focus();
  await page.keyboard.press("Enter");
  await expect(notice()).toHaveCount(0);
  await expect(stage()).toBeFocused();
});

test("with its card in view there is no notice", async () => {
  await showFilmCard();
  await makeButton().click();
  await expect(said("成片完成")).toHaveCount(1, { timeout: 30000 });
  await expect(notice()).toHaveCount(0);
});

test("closed over an open window, the notice gives the keyboard back to the window", async () => {
  await showFilmCard();
  await makeButton().click();
  await lookAway();
  await addPicture(page, "从作品添加");
  const window_ = page.getByRole("dialog");
  await expect(goSee()).toBeVisible({ timeout: 30000 });
  await notice().locator(".ant-notification-notice-close").click();
  await expect(notice()).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => !!document.activeElement?.closest(".ant-modal-wrap")),
    )
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(window_).toBeHidden();
});

test("selecting the 成片 card takes the notice down: there is nowhere left to go", async () => {
  await showFilmCard();
  await makeButton().click();
  await lookAway();
  await expect(goSee()).toBeVisible({ timeout: 30000 });
  await slideBack();
  await expect(notice()).toBeVisible();
  await filmCard().focus();
  await page.keyboard.press(" ");
  await expect(filmCard()).toHaveClass(/is-selected/);
  await expect(notice()).toHaveCount(0);
});

test("a way to the card that is stopped half way does not take the keyboard later", async () => {
  await showFilmCard();
  await makeButton().click();
  await lookAway();
  await expect(goSee()).toBeVisible({ timeout: 30000 });
  // The press and, before the view has arrived, a turn of the wheel.
  await page.evaluate(() => {
    document
      .querySelector<HTMLButtonElement>(".canvas-film-notice button.ant-btn")!
      .click();
    document.querySelector(".canvas-stage")!.dispatchEvent(
      new WheelEvent("wheel", {
        deltaY: 1,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(notice()).toHaveCount(0);
  await page.waitForTimeout(600);
  expect(await filmInSight()).toBe(false);
  await slideBack();
  await page.waitForTimeout(300);
  await expect(filmCard()).not.toBeFocused();
});

test("an answer that comes after the canvas was left says nothing", async () => {
  await showFilmCard();
  // The answer that a film is made is kept back until the canvas is left.
  await page.evaluate(() => {
    type States = { id: string; state: string }[];
    const app = window.go!.main!.App! as unknown as Record<
      string,
      (...args: unknown[]) => Promise<States>
    >;
    const w = window as unknown as { kept?: () => void };
    const real = app.CanvasFilmStates;
    const making = new Set<string>();
    app.CanvasFilmStates = async (...args) => {
      const states = await real(...args);
      for (const s of states)
        if (s.state === "queued" || s.state === "running") making.add(s.id);
        else if (s.state === "done" && making.has(s.id)) {
          app.CanvasFilmStates = real;
          await new Promise<void>((r) => (w.kept = r));
        }
      return states;
    };
  });
  await makeButton().click();
  await lookAway();
  await page.waitForFunction(
    () => !!(window as unknown as { kept?: () => void }).kept,
    undefined,
    { timeout: 30000 },
  );
  await page.getByRole("button", { name: "返回画布列表" }).click();
  await expect(
    page.getByRole("heading", { name: "画布", level: 1 }),
  ).toBeVisible();
  await page.evaluate(() => (window as unknown as { kept: () => void }).kept());
  await page.waitForTimeout(800);
  await expect(notice()).toHaveCount(0);
});

test("leaving the canvas takes the notice down", async () => {
  await showFilmCard();
  await makeButton().click();
  await lookAway();
  await expect(notice()).toBeVisible({ timeout: 30000 });
  await page.getByRole("button", { name: "返回画布列表" }).click();
  await expect(
    page.getByRole("heading", { name: "画布", level: 1 }),
  ).toBeVisible();
  await expect(notice()).toHaveCount(0);
});

test("the page raised nothing", () => {
  expect(problems).toEqual([]);
});
