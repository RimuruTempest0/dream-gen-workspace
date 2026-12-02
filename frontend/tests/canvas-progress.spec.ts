// 画布 (0.9.8) desktop QA: the progress ring on the 画布 item of the left rail.
// Fake image and video services hold their answers, so the ring can be looked at
// while the work is under way: it is not there with nothing to do, it turns once
// the shots are drawn, it says 出图 and 片段 on hover (and to a screen reader), it
// is still there with the rail folded, a click still opens the list of canvases,
// the tick shows when the round is over and then goes, and the next round counts
// from zero. Five languages, 明 and 暗. Nothing real is called and nothing is billed.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { clipReply, requestText } from "./clip-llm";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const fixture = fs
  .readFileSync(path.resolve(import.meta.dirname, "fixture.png"))
  .toString("base64");
const clipBytes = fs.readFileSync(
  path.resolve(import.meta.dirname, "clip.mp4"),
);
let browser: Browser, page: Page, server: http.Server, root: string;
let canvasID = "";
const problems: string[] = [];

/** The fake image service answers when the gate opens. */
let imageGate: Promise<void> = Promise.resolve();
let openImages = () => {};
const holdImages = () => {
  imageGate = new Promise<void>((r) => (openImages = r));
};
/** The fake video service says "processing" while true. */
let holdingClips = false;

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
type Progress = {
  state: string;
  round?: string;
  images: { done: number; total: number };
  clips: { done: number; total: number };
  films: { done: number; total: number; fraction: number };
};
const progress = () => go<Progress>("CanvasProgress");
const canvasLink = () => page.locator('.rail nav a[href$="/canvas"]');
const ring = () => canvasLink().locator('[data-testid="canvas-rail-ring"]');
const hoverText = () => page.locator(".ant-tooltip:not(.ant-tooltip-hidden)");
const description = () => page.locator("#canvas-progress-status");

type Doc = { revision: number; cards: Record<string, unknown>[] };
/** Records requests on the shots, as the canvas does before it asks. */
async function record(key: "requests" | "clipRequests", ids: string[]) {
  const doc = await go<Doc>("GetCanvas", canvasID);
  await go("SaveCanvas", {
    ...doc,
    cards: doc.cards.map((c) =>
      c.kind === "shot"
        ? {
            ...c,
            [key]: [
              ...((c[key] as string[] | undefined) ?? []),
              ids[(c.order as number) - 1],
            ],
          }
        : c,
    ),
  });
}
let n = 0;
const fresh = () => `qa-progress-${Date.now()}-${n++}`;
/** Asks for the two 候选图 of both shots (four images). */
async function drawBoth() {
  const ids = [fresh(), fresh()];
  await record("requests", ids);
  const got = await go<{ error?: string }[]>("GenerateShotImages", canvasID, [
    { cardID: "h1", requestID: ids[0] },
    { cardID: "h2", requestID: ids[1] },
  ]);
  expect(got.map((g) => g.error ?? "")).toEqual(["", ""]);
}
/** Asks for a clip of both shots (two clips). */
async function clipBoth() {
  const plan = await go<{ token: string }>("PlanClips", canvasID, ["h1", "h2"]);
  const ids = [fresh(), fresh()];
  await record("clipRequests", ids);
  const got = await go<{ error?: string }[]>(
    "GenerateClips",
    canvasID,
    [
      { cardID: "h1", requestID: ids[0] },
      { cardID: "h2", requestID: ids[1] },
    ],
    plan.token,
  );
  expect(got.map((g) => g.error ?? "")).toEqual(["", ""]);
}
/** Checks the page, or only what is under `include` (the folded rail has links with no name already, which is not this ticket's). */
const axe = async (label: string, include?: string) => {
  const builder = new AxeBuilder({ page }).withTags([
    "wcag2a",
    "wcag2aa",
    "wcag21aa",
  ]);
  if (include) builder.include(include);
  const results = await builder.analyze();
  expect(results.violations, label).toEqual([]);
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
            status: holdingClips ? "processing" : "completed",
          });
      }
      if (url === "/llm/v1/messages") {
        // The language model that writes the prompt of every clip.
        const text = requestText(
          JSON.parse(Buffer.from(raw, "latin1").toString("utf8")).messages[0]
            .content,
        );
        return reply(200, {
          content: [{ type: "text", text: clipReply(text) }],
          usage: { input_tokens: 900, output_tokens: 700 },
        });
      }
      if (url.startsWith("/img/v1/models"))
        return reply(200, { data: [{ id: "qa-image" }] });
      if (url.startsWith("/img/v1/images/")) {
        await imageGate;
        return reply(200, { data: [{ b64_json: fixture }] });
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
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("SetQAVideoTimes", 300, 300, 1500);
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
    name: "QA 图片模型",
    baseURL: `${root}/img/v1`,
    model: "qa-image",
    key: "qa-img-key",
  });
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
  openImages();
  holdingClips = false;
  await go("SetAppearance", "system").catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await page
    ?.evaluate(() => localStorage.removeItem("rail-collapsed"))
    .catch(() => {});
  await browser?.close();
  server?.closeAllConnections?.();
  await new Promise<void>((r) => server?.close(() => r()));
});

test("with nothing to do the 画布 item has no ring and no description", async () => {
  const a1 = await go<{ id: string }>("ImportImage", "镜头一.png", fixture);
  const a2 = await go<{ id: string }>("ImportImage", "镜头二.png", fixture);
  const c = await go<{ id: string } & Record<string, unknown>>(
    "CreateCanvas",
    "海边的一天",
  );
  canvasID = c.id;
  const mk = (id: string, order: number, narration: string, asset: string) => ({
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
    candidates: [asset],
    chosen: asset,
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
        text: "清晨的海边，风很轻。她沿着沙滩慢慢走。",
        look: "二十多岁的女孩，白色毛衣，长发；暖色胶片感",
      },
      mk("h1", 1, "清晨的海边，风很轻。", a1.id),
      mk("h2", 2, "她沿着沙滩慢慢走。", a2.id),
    ],
    links: [],
    viewport: { x: 28, y: 24, k: 1 },
  });
  await page.goto("http://wails.localhost/#/templates");
  await expect(canvasLink()).toBeVisible();
  await expect(ring()).toHaveCount(0);
  await expect(description()).toHaveCount(0);
  expect((await progress()).state).toBe("idle");
});

test("drawing the shots shows the ring; hovering and a screen reader say 出图 0/4", async () => {
  holdImages();
  holdingClips = true;
  await drawBoth();
  await expect(ring()).toHaveAttribute("data-mode", "running", {
    timeout: 8000,
  });
  await expect(description()).toHaveText("进行中：出图 0/4");
  // The link is still 画布; the progress is read with it.
  await expect(canvasLink()).toHaveAccessibleName(/^画布.*出图 0\/4/);
  await canvasLink().hover();
  await expect(hoverText()).toContainText("出图 0/4");
  await page.mouse.move(600, 400);
  await axe("ring turning, dark");
  await go("SetAppearance", "light");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(ring()).toHaveAttribute("data-mode", "running", {
    timeout: 8000,
  });
  await axe("ring turning, light");
  await go("SetAppearance", "dark");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
});

test("clips join the same ring as their own line; the ring is whole-class averaged", async () => {
  await clipBoth();
  await expect(description()).toHaveText("进行中：出图 0/4，片段 0/2", {
    timeout: 8000,
  });
  const p = await progress();
  expect(p.images).toEqual({ done: 0, total: 4 });
  expect(p.clips).toEqual({ done: 0, total: 2 });
  // The ring's arc is a fraction of the circumference; with nothing done it is the small start arc.
  await canvasLink().hover();
  await expect(hoverText()).toContainText("出图 0/4");
  await expect(hoverText()).toContainText("片段 0/2");
  await page.mouse.move(600, 400);
  // Each language says the same two lines.
  const want: Record<string, string> = {
    en: "In progress: Images 0/4, Clips 0/2",
    vi: "Đang thực hiện: Ảnh 0/4, Clip 0/2",
    ja: "進行中：画像 0/4、クリップ 0/2",
    ko: "진행 중: 이미지 0/4, 클립 0/2",
    "zh-CN": "进行中：出图 0/4，片段 0/2",
  };
  for (const [lang, text] of Object.entries(want)) {
    await go("SetInterfaceLanguage", lang);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(description(), lang).toHaveText(text, { timeout: 8000 });
    await axe(lang);
  }
});

test("folded, the ring still shows, and a click still opens the list of canvases", async () => {
  await page.getByRole("button", { name: "收起侧栏" }).click();
  await expect(page.locator(".shell")).toHaveClass(/is-collapsed/);
  await expect(ring()).toHaveAttribute("data-mode", "running");
  await expect(canvasLink().locator(".rail-label")).toBeHidden();
  await canvasLink().hover();
  // Folded, the tooltip names the item too.
  await expect(hoverText()).toContainText("画布");
  await expect(hoverText()).toContainText("出图 0/4");
  await page.mouse.move(600, 400);
  await axe("folded", '.rail nav a[href$="/canvas"]');
  await expect(canvasLink()).toHaveAccessibleName(/出图 0\/4/);
  await page.goto("http://wails.localhost/#/templates");
  await canvasLink().click();
  await expect(page).toHaveURL(/#\/canvas$/);
  await expect(page.getByText("海边的一天").first()).toBeVisible();
  await page.getByRole("button", { name: "展开侧栏" }).click();
  await expect(page.locator(".shell")).not.toHaveClass(/is-collapsed/);
});

test("the images arrive, the clips finish: a tick shows, then the ring goes", async () => {
  openImages();
  await expect(description()).toContainText("出图 4/4", { timeout: 15000 });
  const mid = await progress();
  expect(mid.images).toEqual({ done: 4, total: 4 });
  holdingClips = false;
  // The tick shows for a moment (the program keeps a finished round readable).
  await expect(ring()).toHaveAttribute("data-mode", "done", {
    timeout: 20000,
  });
  await expect(description()).toContainText("已完成");
  await expect(description()).toContainText("出图 4/4");
  await expect(description()).toContainText("片段 2/2");
  await expect(ring()).toHaveCount(0, { timeout: 5000 });
  await expect(description()).toHaveCount(0);
  // The page does not tick again for the same round.
  await page.waitForTimeout(4500);
  await expect(ring()).toHaveCount(0);
});

test("the next round counts from zero", async () => {
  holdImages();
  await drawBoth();
  await expect(description()).toHaveText("进行中：出图 0/4", {
    timeout: 8000,
  });
  const p = await progress();
  expect(p.state).toBe("running");
  expect(p.clips.total).toBe(0);
  openImages();
  await expect(ring()).toHaveAttribute("data-mode", "done", {
    timeout: 20000,
  });
  await expect(ring()).toHaveCount(0, { timeout: 5000 });
});

test("images asked for outside the canvas do not turn the ring", async () => {
  holdImages();
  const conn = (
    await go<{ id: string; kind: string }[]>("ListConnections")
  ).find((c) => c.kind === "image" || !c.kind)!;
  await go("Submit", {
    requestID: fresh(),
    connectionID: conn.id,
    model: "qa-image",
    prompts: ["一只猫"],
    count: 1,
    references: [],
    size: "auto",
    quality: "auto",
    projectID: "",
  });
  await page.waitForTimeout(1500);
  // The round before may still be readable as "done" for a few seconds, but
  // nothing is under way and the page shows nothing.
  expect((await progress()).state).not.toBe("running");
  await expect(ring()).toHaveCount(0);
  openImages();
  expect(problems).toEqual([]);
});
