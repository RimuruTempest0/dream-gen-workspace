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
  type Locator,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { motionSettled } from "./settle";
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
/** The fake image / video service refuses (every request while true). */
let imageFails = false;
let failingClips = false;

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
  scripts?: Record<
    string,
    {
      images: { done: number; total: number };
      clips: { done: number; total: number };
    }
  >;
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
  await motionSettled(page);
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
            status: failingClips
              ? "failed"
              : holdingClips
                ? "processing"
                : "completed",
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
        if (imageFails)
          return reply(400, { error: { message: "qa image refused" } });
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

// ---- The 文字稿 card says the same numbers as the ring ----
const scriptCard = () => page.locator(".canvas-card.is-script");
/** The card as it looks (a picture of it, for the docs; IW_SHOT_DIR sends them elsewhere to look at). */
async function shot(name: string) {
  await scriptCard().screenshot({
    path: path.join(
      process.env.IW_SHOT_DIR ??
        path.resolve(import.meta.dirname, "../../docs"),
      name,
    ),
  });
}
const shotCard = (order: number) => page.locator(`[data-card="h${order}"]`);
/** Nothing of the card is cut off at its default size: not the card, not the list, not the open step. */
async function fits(label: string) {
  // The rows of the steps glide after a change.
  await motionSettled(scriptCard());
  const r = await scriptCard().evaluate((el) => {
    const size = (e: Element | null) =>
      e ? [e.scrollHeight, e.clientHeight] : null;
    return {
      card: size(el.querySelector(".doc")),
      plan: size(el.querySelector(".doc-plan")),
      open: size(el.querySelector("[data-step-body]")),
      h: (el as HTMLElement).offsetHeight,
    };
  });
  expect(r.h, `${label}: the default size`).toBe(448);
  for (const [what, v] of Object.entries(r))
    if (Array.isArray(v))
      expect(v[0], `${label}: ${what} ${v}`).toBeLessThanOrEqual(v[1]);
}
/**
 * A canvas with a script and `n` shots far apart (a shot named on the card is
 * out of sight), drawn and picked or not. Made while no editor is open on it.
 */
async function farCanvas(name: string, n: number, drawn: boolean) {
  const asset = await go<{ id: string }>("ImportImage", "镜头.png", fixture);
  const c = await go<{ id: string } & Record<string, unknown>>(
    "CreateCanvas",
    name,
  );
  const shots = Array.from({ length: n }, (_, i) => ({
    id: `h${i + 1}`,
    kind: "shot",
    x: 6000 + i * 3000,
    y: 0,
    w: 340,
    h: 520,
    scriptID: "s1",
    order: i + 1,
    narration: `旁白${i + 1}`,
    visual: `画面${i + 1}：清晨的海边，镜头缓缓推进`,
    seconds: 4,
    ...(drawn ? { candidates: [asset.id], chosen: asset.id } : {}),
  }));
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
        text: "清晨的海边，风很轻。她沿着沙滩慢慢走。",
        look: "二十多岁的女孩，白色毛衣，长发；暖色胶片感",
      },
      ...shots,
    ],
    links: [],
    viewport: { x: 28, y: 24, k: 1 },
  });
  canvasID = c.id;
}
/** Asks for the pictures (or clips) of these shots only, as the canvas does. */
async function askFor(kind: "images" | "clips", orders: number[]) {
  const ids = orders.map(() => fresh());
  const key = kind === "images" ? "requests" : "clipRequests";
  const doc = await go<Doc>("GetCanvas", canvasID);
  await go("SaveCanvas", {
    ...doc,
    // The view is back at the script (a failed shot pressed before moved it).
    viewport: { x: 28, y: 24, k: 1 },
    cards: doc.cards.map((c) =>
      c.kind === "shot" && orders.includes(c.order as number)
        ? {
            ...c,
            [key]: [
              ...((c[key] as string[] | undefined) ?? []),
              ids[orders.indexOf(c.order as number)],
            ],
          }
        : c,
    ),
  });
  const items = orders.map((o, i) => ({
    cardID: `h${o}`,
    requestID: ids[i],
  }));
  const got =
    kind === "images"
      ? await go<{ error?: string }[]>("GenerateShotImages", canvasID, items)
      : await (async () => {
          const plan = await go<{ token: string }>(
            "PlanClips",
            canvasID,
            orders.map((o) => `h${o}`),
          );
          return go<{ error?: string }[]>(
            "GenerateClips",
            canvasID,
            items,
            plan.token,
          );
        })();
  expect(got.map((g) => g.error ?? "")).toEqual(orders.map(() => ""));
}
const openCanvas = async () => {
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(scriptCard()).toBeVisible();
};
const leaveCanvas = async () => {
  await page.goto("http://wails.localhost/#/templates");
  await expect(canvasLink()).toBeVisible();
};

test("while the images are drawn the card says 出图 done/total, the numbers of the ring, in the step that is open", async () => {
  await farCanvas("卡片上的出图", 2, false);
  holdImages();
  await askFor("images", [1, 2]);
  await openCanvas();
  const run = scriptCard().locator('[data-step-run="images"]');
  await expect(run).toHaveText("出图 0/4", { timeout: 15000 });
  await expect(description()).toHaveText("进行中：出图 0/4");
  const p = await progress();
  expect(p.images).toEqual({ done: 0, total: 4 });
  // The step that is at work is the one that is open, and nothing is cut off.
  await expect(scriptCard().locator('[data-step="images"]')).toHaveAttribute(
    "data-open",
    "true",
  );
  await expect(scriptCard().locator("[data-next-line]")).toHaveCount(0);
  await fits("出图 under way");
  await axe("出图 under way, dark");
  // Folded to a line (改 on another step), the step that is at work still says how far it is.
  await scriptCard()
    .locator('[data-step="script"] [data-step-toggle]')
    .dispatchEvent("click");
  await expect(
    scriptCard().locator('[data-step="images"] [data-step-summary]'),
  ).toHaveText("出图 0/4");
  await scriptCard()
    .locator('[data-step="script"] [data-step-toggle]')
    .dispatchEvent("click");
  // The numbers move together: once the images are in, the line goes with the work.
  openImages();
  await expect(run).toHaveCount(0, { timeout: 20000 });
  await leaveCanvas();
  await expect(ring()).toHaveCount(0, { timeout: 10000 });
});

test("while the clips are made the card says 片段 done/total and how long it has waited, in the five languages", async () => {
  await farCanvas("卡片上的片段", 2, true);
  holdingClips = true;
  await askFor("clips", [1, 2]);
  await openCanvas();
  const run = scriptCard().locator('[data-step-run="clips"]');
  await expect(run).toHaveText(/^片段 0\/2 · 已等 .+$/, { timeout: 15000 });
  await expect(description()).toHaveText("进行中：片段 0/2");
  await expect(scriptCard().locator('[data-step="clips"]')).toHaveAttribute(
    "data-open",
    "true",
  );
  await fits("片段 under way");
  const want: Record<string, RegExp> = {
    en: /^Clips 0\/2 · waited .+$/,
    vi: /^Clip 0\/2 · đã chờ .+$/,
    ja: /^クリップ 0\/2 · .+ 待機$/,
    ko: /^클립 0\/2 · .+ 대기$/,
  };
  for (const mode of ["dark", "light"]) {
    await go("SetAppearance", mode);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(run).toBeVisible({ timeout: 15000 });
    await fits(`片段 under way (${mode})`);
    await axe(`片段 under way, ${mode}`);
  }
  for (const [lang, re] of Object.entries(want)) {
    await go("SetInterfaceLanguage", lang);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(run, lang).toHaveText(re, { timeout: 15000 });
    await fits(`片段 under way (${lang})`);
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "dark");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  holdingClips = false;
  await leaveCanvas();
  await expect(ring()).toHaveCount(0, { timeout: 30000 });
});

/** Once the glide has ended (the box holds still), the card is whole inside the stage. */
async function wholeInStage(card: Locator) {
  let last = "";
  await expect
    .poll(
      async () => {
        const now = JSON.stringify(await card.boundingBox());
        const still = now === last;
        last = now;
        return still;
      },
      { intervals: [200] },
    )
    .toBe(true);
  const stage = (await page.locator(".canvas-stage").boundingBox())!;
  const box = (await card.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(stage.x - 1);
  expect(box.y).toBeGreaterThanOrEqual(stage.y - 1);
  expect(box.x + box.width).toBeLessThanOrEqual(stage.x + stage.width + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(stage.y + stage.height + 1);
}

test("a failed shot that shows only a sliver at the edge is brought in whole, at the same zoom", async () => {
  await farCanvas("只露一条边的镜头", 2, false);
  imageFails = true;
  await askFor("images", [1]);
  await openCanvas();
  const stage = (await page.locator(".canvas-stage").boundingBox())!;
  await leaveCanvas();
  // Shot 1 with 20 pixels of it inside the right edge (the view is at x = 28).
  const doc = await go<Doc>("GetCanvas", canvasID);
  await go("SaveCanvas", {
    ...doc,
    cards: doc.cards.map((c) =>
      c.id === "h1" ? { ...c, x: Math.round(stage.width) - 48 } : c,
    ),
  });
  await openCanvas();
  const failed = scriptCard().locator('[data-step-failed="images"]');
  await expect(failed.getByRole("button")).toHaveText([/^镜头 1 出图失败/], {
    timeout: 15000,
  });
  const before = (await shotCard(1).boundingBox())!;
  expect(before.x).toBeLessThan(stage.x + stage.width);
  expect(before.x + before.width).toBeGreaterThan(stage.x + stage.width);
  await failed.getByRole("button", { name: /镜头 1/ }).click();
  await expect(shotCard(1)).toBeFocused();
  await wholeInStage(shotCard(1));
  await expect(shotCard(1)).toHaveClass(/is-selected/);
  // The least slide: 24 from the edge, and no zoom.
  const after = (await shotCard(1).boundingBox())!;
  expect(after.width).toBeCloseTo(before.width, 0);
  expect(stage.x + stage.width - (after.x + after.width)).toBeCloseTo(24, 0);
  imageFails = false;
  await leaveCanvas();
  await expect(ring()).toHaveCount(0, { timeout: 20000 });
});

test("failed shots are written in the step, each takes the view to its shot; with work under way the card still fits", async () => {
  await farCanvas("卡片上的失败", 4, false);
  imageFails = true;
  await askFor("images", [1, 2]);
  await openCanvas();
  const failed = scriptCard().locator('[data-step-failed="images"]');
  await expect(failed.getByRole("button")).toHaveText(
    [/^镜头 1 出图失败/, /^镜头 2 出图失败/],
    { timeout: 15000 },
  );
  // Nothing is under way: the line for the next round is there, and the step is the way's own.
  await expect(scriptCard().locator("[data-step-run]")).toHaveCount(0);
  await expect(scriptCard().locator("[data-next-line]")).toBeVisible();
  await fits("two failed shots");
  // The shots are out of sight; pressing a failed shot takes the view to it and the keyboard onto it.
  await expect(shotCard(2)).toHaveCount(0);
  await failed.getByRole("button", { name: /镜头 2/ }).click();
  await expect(shotCard(2)).toBeFocused();
  await wholeInStage(shotCard(2));
  await expect(shotCard(2)).toHaveClass(/is-selected/);
  // Failed shots 1 and 2, and the other two being drawn: both are in the step.
  await leaveCanvas();
  imageFails = false;
  holdImages();
  await askFor("images", [3, 4]);
  await openCanvas();
  await expect(scriptCard().locator('[data-step-run="images"]')).toHaveText(
    "出图 0/4",
    { timeout: 15000 },
  );
  await expect(failed.getByRole("button")).toHaveText([
    /^镜头 1 出图失败/,
    /^镜头 2 出图失败/,
  ]);
  await fits("出图 under way with two failed shots");
  await shot("canvas-step-run-failed-dark.png");
  await axe("under way with failed shots, dark");
  await go("SetAppearance", "light");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(failed.getByRole("button")).toHaveCount(2, { timeout: 15000 });
  await fits("出图 under way with two failed shots (light)");
  await shot("canvas-step-run-failed-light.png");
  await axe("under way with failed shots, light");
  await go("SetAppearance", "dark");
  for (const lang of ["en", "vi", "ja", "ko"]) {
    await go("SetInterfaceLanguage", lang);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(failed.getByRole("button"), lang).toHaveCount(2, {
      timeout: 15000,
    });
    await fits(`under way with failed shots (${lang})`);
    const words = await scriptCard().locator("[data-step-body]").innerText();
    if (lang !== "ja") expect(words, lang).not.toMatch(/[一-鿿]/);
    expect(words, lang).not.toMatch(/canvas\.|\{[a-z]+\}/);
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  openImages();
  await leaveCanvas();
  await expect(ring()).toHaveCount(0, { timeout: 20000 });
});

test("a failed clip is written in 生成片段, and it can be pressed", async () => {
  await farCanvas("卡片上的片段失败", 2, true);
  failingClips = true;
  await askFor("clips", [1, 2]);
  await openCanvas();
  const failed = scriptCard().locator('[data-step-failed="clips"]');
  await expect(failed.getByRole("button")).toHaveText(
    [/^镜头 1 片段失败/, /^镜头 2 片段失败/],
    { timeout: 20000 },
  );
  await fits("two failed clips");
  await failed.getByRole("button", { name: /镜头 1/ }).click();
  await expect(shotCard(1)).toBeFocused();
  failingClips = false;
  await leaveCanvas();
});

test("two scripts drawing at once: each card says its own 出图 numbers, the ring says the whole round", async () => {
  // Script s1 has two shots, script s2 one; the scripts lie side by side, the shots far away.
  const c = await go<{ id: string } & Record<string, unknown>>(
    "CreateCanvas",
    "两篇文字稿一起出图",
  );
  const script = (id: string, x: number) => ({
    id,
    kind: "script",
    x,
    y: 0,
    w: 380,
    h: 448,
    text: "清晨的海边，风很轻。她沿着沙滩慢慢走。",
    look: "二十多岁的女孩，白色毛衣，长发；暖色胶片感",
  });
  const shotOf = (id: string, scriptID: string, order: number, x: number) => ({
    id,
    kind: "shot",
    x,
    y: 0,
    w: 340,
    h: 520,
    scriptID,
    order,
    narration: `旁白${order}`,
    visual: `画面${order}：清晨的海边，镜头缓缓推进`,
    seconds: 4,
  });
  await go("SaveCanvas", {
    ...c,
    cards: [
      script("s1", 0),
      script("s2", 420),
      shotOf("h1", "s1", 1, 6000),
      shotOf("h2", "s1", 2, 9000),
      shotOf("h3", "s2", 1, 12000),
    ],
    links: [],
    viewport: { x: 28, y: 24, k: 1 },
  });
  canvasID = c.id;
  holdImages();
  const ids = [fresh(), fresh(), fresh()];
  const doc = await go<Doc>("GetCanvas", canvasID);
  await go("SaveCanvas", {
    ...doc,
    cards: doc.cards.map((card) => {
      const at = ["h1", "h2", "h3"].indexOf(card.id as string);
      return at < 0 ? card : { ...card, requests: [ids[at]] };
    }),
  });
  const got = await go<{ error?: string }[]>(
    "GenerateShotImages",
    canvasID,
    ["h1", "h2", "h3"].map((cardID, i) => ({ cardID, requestID: ids[i] })),
  );
  expect(got.map((g) => g.error ?? "")).toEqual(["", "", ""]);
  // Two script cards are on the canvas: look for each by its own id.
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  const cardOf = (id: string) => page.locator(`[data-card="${id}"]`);
  await expect(cardOf("s1")).toBeVisible();
  await expect(cardOf("s2")).toBeVisible();
  // Each card its own: 2 shots × 2 images, and 1 shot × 2 images.
  await expect(cardOf("s1").locator('[data-step-run="images"]')).toHaveText(
    "出图 0/4",
    { timeout: 15000 },
  );
  await expect(cardOf("s2").locator('[data-step-run="images"]')).toHaveText(
    "出图 0/2",
  );
  // The ring and the rail's words are the whole round.
  await expect(description()).toHaveText("进行中：出图 0/6");
  const p = await progress();
  expect(p.images).toEqual({ done: 0, total: 6 });
  expect(p.scripts?.s1?.images).toEqual({ done: 0, total: 4 });
  expect(p.scripts?.s2?.images).toEqual({ done: 0, total: 2 });
  openImages();
  await expect(page.locator('[data-step-run="images"]')).toHaveCount(0, {
    timeout: 20000,
  });
  await leaveCanvas();
  await expect(ring()).toHaveCount(0, { timeout: 20000 });
});

test("a shot whose retry went through is not listed as failed, one whose latest request failed is", async () => {
  await farCanvas("重试成功的镜头", 2, false);
  // Shot 1 fails, then is drawn again and the second request goes through; shot 2 fails once.
  imageFails = true;
  await askFor("images", [1, 2]);
  await openCanvas();
  const failed = scriptCard().locator('[data-step-failed="images"]');
  await expect(failed.getByRole("button")).toHaveText(
    [/^镜头 1 出图失败/, /^镜头 2 出图失败/],
    { timeout: 15000 },
  );
  await leaveCanvas();
  imageFails = false;
  await askFor("images", [1]);
  await openCanvas();
  // The second request of shot 1 went through (it has pictures now): only shot 2 is listed.
  await expect(failed.getByRole("button")).toHaveText([/^镜头 2 出图失败/], {
    timeout: 20000,
  });
  await leaveCanvas();
  await expect(ring()).toHaveCount(0, { timeout: 20000 });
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
