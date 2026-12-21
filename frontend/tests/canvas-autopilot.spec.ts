// 画布 (0.9.15) desktop QA: 一键做成视频. On a 文字稿 card with the narration
// written, one button and one confirmation make the film: the program splits,
// draws, takes the first picture of each shot, makes the clips and puts the video
// together, by itself, in that order. The confirmation says what it does and what
// may be billed, with numbers; 停下 stops it; any failure stops everything and says
// where and why, and 继续 goes on from there after a new confirmation. Fake services
// for the language model, the images and the video; nothing real is called and
// nothing is billed. The numbers of requests the fake services saw are what is
// checked: nothing is ever sent twice or without being said.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { clipReply, isClipRequest, requestText } from "./clip-llm";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
test.describe.configure({ mode: "serial" });
// A whole run (a split, pictures, clips and a film) is longer than the usual 45 seconds.
test.setTimeout(240000);

const docs = path.resolve(import.meta.dirname, "../../docs");
const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const fixture = fs
  .readFileSync(path.resolve(import.meta.dirname, "fixture.png"))
  .toString("base64");
const clipBytes = fs.readFileSync(
  path.resolve(import.meta.dirname, "clip.mp4"),
);
let browser: Browser, page: Page, server: http.Server, root: string;
let assetID = "";
const problems: string[] = [];

const SCRIPT =
  "清晨的海边，风很轻。她沿着沙滩慢慢走。“每一个清晨，都是重新开始的机会。”";
const MANY = "清晨的海边，风很轻。".repeat(10);

/** What the fake services saw, and the switches that slow them or make them fail. */
const seen = { split: 0, clipPrompt: 0, image: 0, video: 0 };
const knob = { imageDelay: 0, failImage: false, failVideo: false };
const reset = () => {
  seen.split = seen.clipPrompt = seen.image = seen.video = 0;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
const scriptCard = () => page.locator(".canvas-card.is-script");
const shotCards = () => page.locator(".canvas-card.is-shot");
const filmCards = () => page.locator(".canvas-card.is-film");
const start = () => scriptCard().locator("[data-auto-start]");
const resume = () => scriptCard().locator("[data-auto-resume]");
const stop = () => scriptCard().locator("[data-auto-stop]");
const running = () => scriptCard().locator("[data-auto-run]");
const stopped = () => scriptCard().locator("[data-auto-stopped]");
const dialog = () => page.getByRole("dialog");
const saved = () =>
  expect(page.locator(".canvas-status")).toHaveText("已保存", {
    timeout: 8000,
  });
const STATES = ["wcag2a", "wcag2aa", "wcag21aa"];
const axe = async (label: string) => {
  const r = await new AxeBuilder({ page }).withTags(STATES).analyze();
  expect(r.violations, label).toEqual([]);
};
async function shot(name: string) {
  await scriptCard().screenshot({
    path: path.join(process.env.IW_SHOT_DIR ?? docs, name),
  });
}
/** Nothing of the card is cut off at its default size, in whatever state it is. */
async function fits(label: string, lenient = false) {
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
  // What is in the open step and how tall each part is (said when it does not fit).
  const parts = await scriptCard().evaluate((el) =>
    [
      ...(el.querySelector("[data-step-body]")?.children ?? []),
      ...(el.querySelector(".doc-plan-foot")?.children ?? []),
      ...(el.querySelectorAll(".doc-foot, .doc-foot > *") ?? []),
    ].map(
      (c) => `${c.className || c.tagName}:${(c as HTMLElement).offsetHeight}`,
    ),
  );
  expect(r.h, `${label}: the default size`).toBe(448);
  for (const [what, v] of Object.entries(r))
    if (Array.isArray(v)) {
      // `lenient`: the open step of a language other than 中文 is only reported (the
      // step's own notes are longer there, with or without 一键做成视频; see
      // `addsNoHeight`, which says whether the button or the line adds to it).
      if (lenient && what === "open") {
        if (v[0] > v[1]) console.log(`NOTE ${label}: open step ${v}`);
        continue;
      }
      expect(
        v[0],
        `${label}: ${what} ${v} ${parts.join(" | ")}`,
      ).toBeLessThanOrEqual(v[1]);
    }
}
/**
 * The button takes no room of its own: the open step and the list are as tall with
 * it as with it taken away (the card's text and the 更多 row are the same).
 */
async function addsNoHeight(label: string) {
  const measure = (hidden: boolean) =>
    scriptCard().evaluate((el, hide) => {
      const b = el.querySelector("[data-auto-start]") as HTMLElement;
      b.style.display = hide ? "none" : "";
      const heights = ["[data-step-body]", ".doc-plan"].map((q) => {
        const e = el.querySelector(q) as HTMLElement;
        return e.scrollHeight - e.clientHeight;
      });
      b.style.display = "";
      return heights;
    }, hidden);
  const without = await measure(true);
  const withIt = await measure(false);
  expect(withIt, `${label}: with and without the button`).toEqual(without);
}

type Stored = { id: string; kind: string } & Record<string, unknown>;
/**
 * A canvas with one 文字稿 card (and, when `shots` is more than 0, that many shots
 * with no pictures; `picked` gives them a picture, chosen).
 */
async function makeCanvas(
  name: string,
  opts: {
    text?: string;
    shots?: number;
    picked?: boolean;
    /** The 镜头数 the customer asked for (the card's own limit for the split). */
    count?: number;
  } = {},
) {
  const text = opts.text ?? SCRIPT;
  const c = await go<{ id: string } & Record<string, unknown>>(
    "CreateCanvas",
    name,
  );
  const now = await go<{ revision: number } & Record<string, unknown>>(
    "GetCanvas",
    c.id,
  );
  const cards: Stored[] = [
    {
      id: "s1",
      kind: "script",
      x: 0,
      y: 0,
      w: 380,
      h: 448,
      text,
      ...(opts.count ? { shotCount: opts.count } : {}),
    },
  ];
  for (let i = 1; i <= (opts.shots ?? 0); i++)
    cards.push({
      id: `h${i}`,
      kind: "shot",
      x: 460 + (i - 1) * 360,
      y: 0,
      w: 340,
      h: 520,
      scriptID: "s1",
      order: i,
      narration: `旁白${i}。`,
      visual: `画面${i}：清晨的海边，镜头缓缓推进`,
      seconds: 4,
      ...(opts.picked ? { candidates: [assetID], chosen: assetID } : {}),
    });
  await go("SaveCanvas", {
    ...now,
    cards,
    viewport: { x: 28, y: 24, k: 1 },
  });
  return c.id;
}
/** Going to the 成片 card moved the view: put it back on the script. */
async function viewScript(id: string) {
  const now = await go<{ cards: Stored[] } & Record<string, unknown>>(
    "GetCanvas",
    id,
  );
  await go("SaveCanvas", { ...now, viewport: { x: 28, y: 24, k: 1 } });
}
async function open(id: string) {
  await page.goto(`http://wails.localhost/#/canvas/${id}`);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(page.locator(".canvas-stage")).toBeVisible();
  await expect(scriptCard()).toBeVisible();
}
const stored = (id: string) =>
  go<{ cards: Stored[] }>("GetCanvas", id).then((c) => c.cards);
/** The most shots the confirmation may say: the upper end of the card's estimate. */
async function ceiling() {
  const line = await scriptCard().locator("[data-rhythm-line]").innerText();
  const m = /约 (\d+)(?:～(\d+))?/.exec(line);
  return Number(m?.[2] ?? m?.[1]);
}
/** Pressing the button asks first; this is the 确认 of it. */
async function confirmStart() {
  await expect(dialog()).toContainText("一键做成视频");
  await dialog().getByRole("button", { name: "开始" }).click();
  await expect(dialog()).toBeHidden();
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
        return reply(200, {
          data: [{ id: "qa-image" }, { id: "qa-llm" }, { id: "h3-turbo" }],
        });
      if (url === "/llm/v1/messages") {
        const text = requestText(
          JSON.parse(Buffer.from(raw, "latin1").toString("utf8")).messages[0]
            .content,
        );
        if (isClipRequest(text)) {
          seen.clipPrompt++;
          return reply(200, {
            content: [{ type: "text", text: clipReply(text) }],
            usage: { input_tokens: 900, output_tokens: 700 },
          });
        }
        seen.split++;
        const script = text.split("文字稿：\n")[1] ?? "";
        const parts = script.match(/[^。！？]*[。！？]”?/g) ?? [script];
        return reply(200, {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                look: "二十多岁的女孩，白色毛衣，长发；暖色胶片感",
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
        });
      }
      if (url.startsWith("/img/v1/images/")) {
        seen.image++;
        if (knob.imageDelay) await sleep(knob.imageDelay);
        if (knob.failImage)
          return reply(500, { error: { message: "额度不足" } });
        return reply(200, { data: [{ b64_json: fixture }] });
      }
      if (url.startsWith("/vid/v1")) {
        const rest = url.slice("/vid/v1".length);
        if (rest === "/videos" && req.method === "POST") {
          seen.video++;
          if (knob.failVideo)
            return reply(400, { error: { message: "审核未通过" } });
          return reply(200, {
            id: `vid_${Date.now()}_${seen.video}`,
            status: "queued",
          });
        }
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
    // A request the fake service refused on purpose is the page's own report of it.
    if (m.text().includes("Failed to load resource")) return;
    if (m.type() === "error" || m.type() === "warning")
      problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  assetID = (await go<{ id: string }>("ImportImage", "镜头.png", fixture)).id;
});
test.afterAll(async () => {
  // Pictures and clips that were sent and left alone (停下, a failure) go on in the
  // program: the next spec starts when none is running (its reset says no before).
  knob.imageDelay = 0;
  knob.failImage = false;
  knob.failVideo = false;
  for (let i = 0; i < 60; i++) {
    const idle = await page
      .evaluate(async () => {
        try {
          await window.go!.main!.App!.ResetDesktopQA();
          return true;
        } catch {
          return false;
        }
      })
      .catch(() => true);
    if (idle) break;
    await sleep(2000);
  }
  await go("SetAppearance", "system").catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await browser?.close();
  server?.closeAllConnections?.();
  await new Promise<void>((r) => server?.close(() => r()));
});

test("with no 语言模型 the step's own way to it is there and the new button asks for nothing; 写旁白 has no button", async () => {
  const id = await makeCanvas("没有模型的画布");
  await open(id);
  await expect(scriptCard().locator("[data-next-main]")).toHaveAttribute(
    "data-next-model",
    "llm",
  );
  // The way to the model is one link: the new button does not add a second.
  await expect(scriptCard().locator("[data-auto-model]")).toHaveCount(0);
  await expect(start()).toHaveCount(0);
  await fits("no model");
  // No text yet: 写旁白 is the step, and there is nothing to make a video of.
  const blank = await makeCanvas("空文字稿", { text: "" });
  await open(blank);
  await expect(start()).toHaveCount(0);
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
});

test("a missing 视频模型 is a link to its tab beside the step's own button, and nothing is started", async () => {
  reset();
  const id = await makeCanvas("缺视频模型");
  await open(id);
  await expect(start()).toHaveCount(0);
  const link = scriptCard().locator('[data-auto-model="video"]');
  await expect(link).toHaveText("先添加一个视频模型 →");
  // The step's own button is still the split.
  await expect(scriptCard().locator("[data-next-main]")).toHaveAttribute(
    "data-next-main",
    "split",
  );
  await fits("missing 视频模型");
  await shot("canvas-auto-model.png");
  await link.click();
  await expect(page).toHaveURL(/#\/settings\?tab=video$/);
  await go("SaveConnection", {
    kind: "video",
    name: "QA 视频模型",
    baseURL: `${root}/vid/v1`,
    model: "h3-enhanced-fast",
    key: "qa-video-key",
  });
  expect(seen).toEqual({ split: 0, clipPrompt: 0, image: 0, video: 0 });
});

test("the confirmation says in order what happens and what may be billed, with numbers; cancelling sends nothing", async () => {
  reset();
  const id = await makeCanvas("确认的数字");
  await open(id);
  // The step's own button is the quieter one now; the new one is the primary.
  await expect(start()).toHaveText("一键做成视频");
  await expect(start()).toHaveClass(/ant-btn-primary/);
  await expect(scriptCard().locator("[data-next-main]")).not.toHaveClass(
    /ant-btn-primary/,
  );
  await fits("the button beside the split");
  await shot("canvas-auto-offer.png");
  const most = await ceiling();
  await start().click();
  await expect(dialog()).toBeVisible();
  const steps = dialog().locator("[data-auto-confirm-step]");
  await expect(steps).toHaveCount(4);
  expect(
    await steps.evaluateAll((els) =>
      els.map((e) => (e as HTMLElement).dataset.autoConfirmStep),
    ),
  ).toEqual(["split", "images", "clips", "film"]);
  // Before the split every number is "at most", the customer's own limit or the upper end of the card's estimate.
  await expect(steps.nth(0)).toContainText("语言模型");
  await expect(steps.nth(1)).toContainText(
    `最多 ${most} 个镜头 × 每个 2 张候选图`,
  );
  await expect(steps.nth(2)).toContainText(`最多 ${most} 个片段`);
  await expect(steps.nth(2)).toContainText(`最多 ${most * 15} 秒`);
  await expect(steps.nth(3)).toContainText("在这台电脑上拼");
  await expect(steps.nth(3)).toContainText("不计费");
  // No picture was ever drawn here: no time is written for one.
  await expect(steps.nth(1)).not.toContainText("每张图通常约");
  await expect(dialog()).toContainText("第一张候选图");
  await expect(dialog()).toContainText("随时可以点“停下”");
  await expect(dialog()).toContainText("保持这张画布打开");
  await expect(dialog()).not.toContainText("让镜头像同一个故事");
  await shot("canvas-auto-confirm.png");
  await dialog().getByRole("button", { name: "取消" }).click();
  await expect(dialog()).toBeHidden();
  await page.waitForTimeout(800);
  expect(seen).toEqual({ split: 0, clipPrompt: 0, image: 0, video: 0 });
  expect(await shotCards().count()).toBe(0);
});

test("a whole run, from the written narration to the made film: each thing once, the first picture taken, the view moves to the film", async () => {
  reset();
  knob.imageDelay = 700;
  // The customer asked for 3 shots: that is the most the confirmation says.
  const id = await makeCanvas("一键做成", { count: 3 });
  await open(id);
  await start().click();
  await expect(
    dialog().locator("[data-auto-confirm-step=images]"),
  ).toContainText("最多 3 个镜头 × 每个 2 张候选图");
  await confirmStart();
  // While it runs the card says where it is, with no percentage, and says to keep it open.
  await expect(scriptCard().locator("[data-auto-state=running]")).toBeVisible();
  await expect(running()).toBeVisible();
  await expect(scriptCard().locator(".doc-auto")).toContainText(
    "一键做成视频 ·",
  );
  await expect(scriptCard().locator(".doc-auto")).toContainText(
    "请保持这张画布打开",
  );
  await expect(scriptCard().locator(".doc-auto")).not.toContainText("%");
  await expect(stop()).toBeVisible();
  // The step's own actions are not offered while it runs (nothing is asked for twice).
  await expect(start()).toHaveCount(0);
  await expect(
    scriptCard().locator("button[data-next-main]:not([disabled])"),
  ).toHaveCount(0);
  await fits("running");
  await shot("canvas-auto-running.png");
  // Everything is made by itself, and the view moves to the 成片 card.
  await expect(filmCards().locator(".doc-film-play")).toBeVisible({
    timeout: 120000,
  });
  await expect(filmCards()).toHaveClass(/is-selected/);
  // Each thing was asked for once: one split, two pictures for each of the 3 shots, one clip each.
  expect(seen.split).toBe(1);
  expect(seen.image).toBe(6);
  expect(seen.clipPrompt).toBe(3);
  expect(seen.video).toBe(3);
  // The first candidate of each shot is the pick, as if it had been clicked.
  const cards = await stored(id);
  const shots = cards.filter((c) => c.kind === "shot");
  expect(shots).toHaveLength(3);
  for (const s of shots) {
    const cands = s.candidates as string[];
    expect(cands).toHaveLength(2);
    expect(s.chosen).toBe(cands[0]);
    expect((s.clips as string[]).length).toBe(1);
  }
  await saved();
  // Back at the script: everything is made, nothing is offered.
  knob.imageDelay = 0;
  await viewScript(id);
  await open(id);
  await expect(start()).toHaveCount(0);
  await expect(scriptCard().locator("[data-auto-state]")).toHaveCount(0);
});

test("停下 stops it at once: nothing more is started, what was sent is left alone, and the card says so", async () => {
  reset();
  knob.imageDelay = 2500;
  const id = await makeCanvas("停下", { shots: 3 });
  await open(id);
  await start().click();
  // Shots already there: the numbers are the real ones, and there is no split.
  await expect(dialog().locator("[data-auto-confirm-step=split]")).toHaveCount(
    0,
  );
  await expect(
    dialog().locator("[data-auto-confirm-step=images]"),
  ).toContainText("3 个镜头 × 每个 2 张候选图");
  await expect(
    dialog().locator("[data-auto-confirm-step=images]"),
  ).not.toContainText("最多");
  await confirmStart();
  await expect(running()).toHaveAttribute("data-auto-run", "images");
  await stop().click();
  await expect(stopped()).toHaveAttribute("data-auto-stopped", "images");
  await expect(stopped()).toHaveText("停在出图：你按了停下");
  await expect(resume()).toHaveText("继续一键做成视频");
  await fits("stopped by the customer");
  await shot("canvas-auto-stopped.png");
  // The pictures that were sent are left alone (and come); nothing after them starts.
  await page.waitForTimeout(4000);
  expect(seen.split).toBe(0);
  expect(seen.clipPrompt).toBe(0);
  expect(seen.video).toBe(0);
  const sent = seen.image;
  expect(sent).toBeGreaterThan(0);
  await page.waitForTimeout(1500);
  expect(seen.image).toBe(sent);
  knob.imageDelay = 0;
  // Leaving and coming back: the button is there again and starts nothing.
  await saved();
  await open(id);
  await expect(scriptCard().locator("[data-auto-state]")).toHaveCount(0);
  await expect(start()).toBeVisible();
  await page.waitForTimeout(1200);
  expect(seen.image).toBe(sent);
  expect(seen.video).toBe(0);
});

test("a failing picture stops everything with the right words; 继续 asks again, says the retry is billed, and goes on to the film", async () => {
  reset();
  knob.failImage = true;
  const id = await makeCanvas("出图失败", { shots: 1 });
  await open(id);
  await start().click();
  await confirmStart();
  await expect(stopped()).toHaveAttribute("data-auto-stopped", "images", {
    timeout: 30000,
  });
  await expect(scriptCard().locator("[data-auto-why]")).toHaveAttribute(
    "data-auto-why",
    "failed",
  );
  // The shot that failed stops it, with the program's own words after it.
  await expect(stopped()).toContainText(/^停在出图：镜头 1 出图失败：/);
  await fits("stopped at 出图 (failed)");
  await shot("canvas-auto-failed.png");
  const sent = seen.image;
  await page.waitForTimeout(2500);
  // Nothing more was started: no picture again, no clip.
  expect(seen.image).toBe(sent);
  expect(seen.clipPrompt).toBe(0);
  expect(seen.video).toBe(0);
  knob.failImage = false;
  await resume().click();
  await expect(dialog()).toContainText("上次没做成");
  await expect(dialog()).toContainText("新的一次请求");
  await expect(dialog().locator("[data-auto-confirm-retry]")).toBeVisible();
  // This canvas drew pictures before: the time of one is in the words now.
  await expect(
    dialog().locator("[data-auto-confirm-step=images]"),
  ).toContainText("每张图通常约");
  await confirmStart();
  await expect(filmCards().locator(".doc-film-play")).toBeVisible({
    timeout: 120000,
  });
  expect(seen.video).toBe(1);
  expect(seen.clipPrompt).toBe(1);
  const shots = (await stored(id)).filter((c) => c.kind === "shot");
  for (const s of shots) expect(s.chosen).toBe((s.candidates as string[])[0]);
});

test("a clip the video model refuses stops it at 生成片段; 继续 makes it after the confirmation", async () => {
  reset();
  knob.failVideo = true;
  const id = await makeCanvas("片段失败", { shots: 2, picked: true });
  await open(id);
  await start().click();
  // Pictures are there and picked: only the clips and the film are left.
  await expect(dialog().locator("[data-auto-confirm-step=images]")).toHaveCount(
    0,
  );
  await expect(
    dialog().locator("[data-auto-confirm-step=clips]"),
  ).toContainText("2 个片段");
  await confirmStart();
  await expect(stopped()).toHaveAttribute("data-auto-stopped", "clips", {
    timeout: 60000,
  });
  await expect(stopped()).toContainText("停在生成片段");
  await fits("stopped at 生成片段");
  const sent = seen.video;
  expect(seen.image).toBe(0);
  await page.waitForTimeout(2500);
  expect(seen.video).toBe(sent);
  knob.failVideo = false;
  await resume().click();
  await expect(dialog()).toContainText("新的一次请求");
  await confirmStart();
  await expect(filmCards().locator(".doc-film-play")).toBeVisible({
    timeout: 120000,
  });
  expect(seen.image).toBe(0);
});

test("more shots than the confirmation said: it stops before any picture, and 继续 asks again with the real numbers", async () => {
  reset();
  const id = await makeCanvas("镜头太多", { text: MANY });
  await open(id);
  const most = await ceiling();
  expect(most).toBeLessThan(10);
  await start().click();
  await confirmStart();
  await expect(stopped()).toHaveAttribute("data-auto-stopped", "images", {
    timeout: 60000,
  });
  await expect(scriptCard().locator("[data-auto-why]")).toHaveAttribute(
    "data-auto-why",
    "more",
  );
  await expect(stopped()).toContainText(`比说好的最多 ${most} 个多`);
  await fits("stopped at more shots");
  await page.waitForTimeout(1500);
  // The split was said and billed; no picture was asked for.
  expect(seen.split).toBe(1);
  expect(seen.image).toBe(0);
  await resume().click();
  await expect(
    dialog().locator("[data-auto-confirm-step=images]"),
  ).toContainText("10 个镜头 × 每个 2 张候选图");
  await expect(
    dialog().locator("[data-auto-confirm-step=images]"),
  ).not.toContainText("最多");
  await dialog().getByRole("button", { name: "取消" }).click();
  await expect(dialog()).toBeHidden();
  expect(seen.image).toBe(0);
});

test("a narration changed while it runs stops it, and says so", async () => {
  reset();
  knob.imageDelay = 3000;
  const id = await makeCanvas("改旁白", { shots: 2 });
  await open(id);
  await start().click();
  await confirmStart();
  await expect(running()).toBeVisible();
  // 写旁白 is a done step: 改 opens it, and the text can be written in.
  await scriptCard().locator('[data-step="script"] [data-step-toggle]').click();
  await scriptCard().getByRole("button", { name: "编辑文字稿" }).click();
  const box = scriptCard().locator("textarea");
  await box.press("Control+End");
  await box.pressSequentially("海面很静。");
  await page.keyboard.press("Escape");
  // The line of the run is in the step the way is at: open it (another step is open now).
  await scriptCard().locator('[data-step="images"] [data-step-toggle]').click();
  await expect(scriptCard().locator("[data-auto-why]")).toHaveAttribute(
    "data-auto-why",
    "text",
    { timeout: 15000 },
  );
  await expect(stopped()).toContainText("旁白改过了");
  await page.waitForTimeout(4000);
  // The pictures that were sent go on (the program queues them), and nothing else starts:
  // no more than the 2 shots' 2 pictures each, and no clip.
  expect(seen.image).toBeLessThanOrEqual(4);
  expect(seen.clipPrompt).toBe(0);
  expect(seen.video).toBe(0);
  knob.imageDelay = 0;
  await saved();
});

test("the keyboard reaches the button, 停下 and 继续, and Enter presses them", async () => {
  reset();
  knob.imageDelay = 3000;
  const id = await makeCanvas("键盘", { shots: 2 });
  await open(id);
  await start().focus();
  await expect(start()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog()).toBeVisible();
  // The dialog takes the focus; Enter on 开始 starts it.
  await dialog().getByRole("button", { name: "开始" }).focus();
  await page.keyboard.press("Enter");
  await expect(dialog()).toBeHidden();
  await stop().focus();
  await expect(stop()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(resume()).toBeVisible();
  await resume().focus();
  await page.keyboard.press("Enter");
  await expect(dialog()).toBeVisible();
  await dialog().getByRole("button", { name: "取消" }).click();
  await expect(dialog()).toBeHidden();
  knob.imageDelay = 0;
  await page.waitForTimeout(3500);
});

test("both appearances: the button, the running line and the stop, with the accessibility check", async () => {
  for (const mode of ["dark", "light"]) {
    await go("SetAppearance", mode);
    reset();
    knob.imageDelay = 4000;
    const id = await makeCanvas(`外观 ${mode}`, { shots: 2 });
    await open(id);
    await expect(start()).toBeVisible();
    await axe(`${mode} offer`);
    await shot(`canvas-auto-offer-${mode}.png`);
    await start().click();
    // The dialog fades in: the check looks at it when it is still.
    await page.waitForTimeout(700);
    await axe(`${mode} confirmation`);
    await confirmStart();
    await expect(running()).toBeVisible();
    await axe(`${mode} running`);
    await shot(`canvas-auto-running-${mode}.png`);
    await stop().click();
    await expect(stopped()).toBeVisible();
    await axe(`${mode} stopped`);
    await shot(`canvas-auto-stopped-${mode}.png`);
    // The problem line is told by a sign and words, not by colour alone.
    knob.imageDelay = 0;
    knob.failImage = true;
    const bad = await makeCanvas(`失败 ${mode}`, { shots: 1 });
    await open(bad);
    await start().click();
    await confirmStart();
    await expect(scriptCard().locator("[data-auto-why=failed]")).toBeVisible({
      timeout: 30000,
    });
    await expect(
      scriptCard().locator(".doc-auto-line.is-problem .anticon"),
    ).toBeVisible();
    await axe(`${mode} failed`);
    knob.failImage = false;
  }
  await go("SetAppearance", "dark");
});

test("the five languages: the button, the confirmation, the running line and the stop, in the card's size", async () => {
  const want: Record<string, { start: string; stop: string; resume: string }> =
    {
      "zh-CN": {
        start: "一键做成视频",
        stop: "停下",
        resume: "继续一键做成视频",
      },
      en: {
        start: "Make video in one click",
        stop: "Stop",
        resume: "Continue one-click video",
      },
      vi: {
        start: "Tạo video bằng một chạm",
        stop: "Dừng",
        resume: "Tiếp tục tạo video một chạm",
      },
      ja: {
        start: "ワンクリックで動画を作る",
        stop: "止める",
        resume: "ワンクリック動画作りを続ける",
      },
      ko: {
        start: "원클릭으로 영상 만들기",
        stop: "멈추기",
        resume: "원클릭 영상 만들기 계속",
      },
    };
  const han = /[一-鿿]/;
  const raw = /canvas\.|\{[a-zA-Z]+\}/;
  for (const [lang, w] of Object.entries(want)) {
    await go("SetInterfaceLanguage", lang);
    reset();
    knob.imageDelay = 4000;
    // Before the split the button is beside the split; after it, in the row of 更多.
    await open(await makeCanvas(`未拆 ${lang}`));
    await expect(start()).toHaveText(w.start);
    await fits(`${lang} offer before the split`, lang !== "zh-CN");
    await addsNoHeight(`${lang} offer before the split`);
    await shot(`canvas-auto-offer-split-${lang}.png`);
    const id = await makeCanvas(`语言 ${lang}`, { shots: 3 });
    await open(id);
    await expect(start()).toHaveText(w.start);
    await fits(`${lang} offer`, lang !== "zh-CN");
    await addsNoHeight(`${lang} offer`);
    await shot(`canvas-auto-offer-${lang}.png`);
    await start().click();
    await expect(dialog()).toBeVisible();
    const said = await dialog().innerText();
    expect(said, lang).not.toMatch(raw);
    // The names of the fake connections are the test's own (in Chinese).
    const words = said.replace(/QA [^“”"]*/g, "");
    if (lang !== "ja" && lang !== "zh-CN") expect(words, lang).not.toMatch(han);
    // The dialog fades in: the check looks at it when it is still.
    await page.waitForTimeout(700);
    await axe(`${lang} confirmation`);
    await shot(`canvas-auto-confirm-${lang}.png`);
    await dialog().locator(".ant-btn-primary").click();
    await expect(dialog()).toBeHidden();
    await expect(running()).toBeVisible();
    await expect(stop()).toHaveText(w.stop);
    const line = await scriptCard().locator(".doc-auto").innerText();
    expect(line, lang).not.toMatch(raw);
    if (lang !== "ja" && lang !== "zh-CN") expect(line, lang).not.toMatch(han);
    await fits(`${lang} running`, lang !== "zh-CN");
    await shot(`canvas-auto-running-${lang}.png`);
    await stop().click();
    await expect(resume()).toHaveText(w.resume);
    const after = await scriptCard().locator(".doc-auto").innerText();
    expect(after, lang).not.toMatch(raw);
    if (lang !== "ja" && lang !== "zh-CN") expect(after, lang).not.toMatch(han);
    await fits(`${lang} stopped`, lang !== "zh-CN");
    await shot(`canvas-auto-stopped-${lang}.png`);
    await axe(`${lang} stopped`);
  }
  knob.imageDelay = 0;
  await go("SetInterfaceLanguage", "zh-CN");
});

test("the page raised nothing", () => {
  expect(problems).toEqual([]);
});
