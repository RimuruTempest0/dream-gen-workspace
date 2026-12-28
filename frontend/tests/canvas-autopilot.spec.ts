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
import { callsSettled, motionSettled } from "./settle";
import { addPicture } from "./picture-menu";
import { installFakeSession } from "./assist-fake-session";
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
// The program's own words can be long: the card shows two lines of them.
const LONG_ERROR =
  "内容审核未通过，请修改画面描述后再试，这次请求没有产生图片，也没有产生费用";

/** What the fake services saw, and the switches that slow them or make them fail. */
const seen = { split: 0, clipPrompt: 0, image: 0, video: 0 };
const knob = {
  imageDelay: 0,
  /** The image service answers only when this resolves (a run held where it is). */
  imageGate: null as Promise<void> | null,
  failImage: false,
  failVideo: false,
  /** The image service refuses the key (401): the program holds back the pictures still to come. */
  refuseKey: false,
  /** The video service answers a finished clip's download with something that is not a video (the program stops at once, nothing is retried by itself). */
  badDownload: false,
  /** The video service says every clip is still waiting (a run held just before the film). */
  videoHeld: false,
};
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
/** The notice that a film is made. */
const filmNotice = () => page.locator(".canvas-film-notice");
/** The question asked when the customer leaves while a run goes on. */
const leaveAsk = () =>
  dialog().filter({ hasText: "一键做成视频还没做完，要离开吗？" });
const backButton = () => page.getByRole("button", { name: "返回画布列表" });
const listHeading = () => page.getByRole("heading", { name: "画布", level: 1 });
const saved = () =>
  expect(page.locator(".canvas-status")).toHaveAttribute(
    "data-save-state",
    "saved",
    {
      timeout: 8000,
    },
  );
const STATES = ["wcag2a", "wcag2aa", "wcag21aa"];
const axe = async (label: string) => {
  await motionSettled(page);
  const r = await new AxeBuilder({ page }).withTags(STATES).analyze();
  expect(r.violations, label).toEqual([]);
};
/**
 * Pictures of the card for the docs: only the three that are kept (`keep`: the
 * offer, the running line, the failed stop; in the docs folder) are written there;
 * every other one goes only where IW_SHOT_DIR says, so a full run adds nothing.
 */
async function shot(name: string, keep = false) {
  const dir = process.env.IW_SHOT_DIR ?? (keep ? docs : "");
  if (!dir) return;
  await scriptCard().screenshot({ path: path.join(dir, name) });
}
/** The window, only where IW_SHOT_DIR says. */
async function windowShot(name: string) {
  const dir = process.env.IW_SHOT_DIR;
  if (!dir) return;
  await motionSettled(page);
  await page.screenshot({ path: path.join(dir, name) });
}
/** The confirmation itself, only where IW_SHOT_DIR says. */
async function shotDialog(name: string) {
  const dir = process.env.IW_SHOT_DIR;
  if (!dir) return;
  await dialog().screenshot({ path: path.join(dir, name) });
}
/** Nothing of the card is cut off at its default size, in whatever state it is. */
async function fits(label: string) {
  // A face has no steps to measure: a check made on one would pass for nothing.
  await expect(
    scriptCard(),
    `${label}: a full card, not a face`,
  ).not.toHaveAttribute("data-face", "overview");
  // The rows of the steps glide and the new body fades in after a change.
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
  // What is in the open step and how tall each part is (said when it does not fit).
  const parts = await scriptCard().evaluate((el) =>
    [
      ...(el.querySelector("[data-step-body]")?.children ?? []),
      ...(el.querySelector(".doc-plan-foot")?.children ?? []),
      ...(el.querySelectorAll(
        ".doc-foot, .doc-foot > *, .doc-plan-act > *, .doc-plan-act .doc-status > *",
      ) ?? []),
    ].map(
      (c) => `${c.className || c.tagName}:${(c as HTMLElement).offsetHeight}`,
    ),
  );
  expect(r.h, `${label}: the default size`).toBe(448);
  for (const [what, v] of Object.entries(r))
    if (Array.isArray(v))
      // (soft: a run of all five languages says every card that does not fit, not only the first)
      expect
        .soft(v[0], `${label}: ${what} ${v} ${parts.join(" | ")}`)
        .toBeLessThanOrEqual(v[1]);
}
/**
 * The button takes no room of its own: the open step and the list are as tall with
 * it as with it taken away (the card's text and the 更多 row are the same).
 */
async function addsNoHeight(label: string) {
  await motionSettled(scriptCard());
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
/**
 * Pictures the program holds back (after a refused key) go on by themselves when the
 * pause ends: the test that made them cancels them, so none is left for the next one.
 */
async function cancelHeld() {
  const held = await go<{ items?: { id: string }[] }>(
    "ListTasks",
    "blocked",
    0,
    100,
  ).catch(() => ({}) as { items?: { id: string }[] });
  for (const t of held.items ?? [])
    await go("CancelTask", t.id).catch(() => {});
}
async function open(id: string) {
  // A run still going on the page that is left is stopped first (leaving asks about it).
  if (await stop().count()) await stop().click();
  await page.goto(`http://wails.localhost/#/canvas/${id}`);
  await expect(page.locator(".canvas-stage")).toBeVisible();
  await callsSettled(page);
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
  // (When it stays, the page's own message says why.)
  try {
    await expect(dialog()).toBeHidden();
  } catch (e) {
    const said = await page
      .locator(".ant-notification")
      .innerText()
      .catch(() => "no message");
    throw new Error(`the confirmation stayed open: ${said}\n${e}`);
  }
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
        if (knob.imageGate) await knob.imageGate;
        if (knob.refuseKey)
          return reply(401, { error: { message: "Invalid API key" } });
        if (knob.failImage)
          return reply(400, { error: { message: LONG_ERROR } });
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
          return void res.end(
            knob.badDownload ? Buffer.from("not a video") : clipBytes,
          );
        }
        if (rest.startsWith("/videos/"))
          return reply(200, {
            id: rest.slice("/videos/".length),
            status: knob.videoHeld ? "queued" : "completed",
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
  knob.imageGate = null;
  knob.failImage = false;
  knob.failVideo = false;
  knob.refuseKey = false;
  knob.badDownload = false;
  knob.videoHeld = false;
  await cancelHeld();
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
  await shot("canvas-auto-offer.png", true);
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
  await shotDialog("canvas-auto-confirm.png");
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
  await shot("canvas-auto-running.png", true);
  // Everything is made by itself, and the view moves to the 成片 card.
  await expect(filmCards().locator(".doc-film-play")).toBeVisible({
    timeout: 120000,
  });
  await expect(filmCards()).toHaveClass(/is-selected/);
  // And it is said on screen, once, with nothing to press: the view is there already. The
  // words are seen only (the page's announcer says them).
  await expect(filmNotice()).toHaveCount(1);
  await expect(filmNotice()).toContainText("成片做好了，已经移到成片卡片");
  await expect(
    filmNotice().locator(".ant-notification-notice-actions"),
  ).toHaveCount(0);
  await expect(
    filmNotice().locator(
      '.ant-notification-notice-message [aria-hidden="true"]',
    ),
  ).toHaveText("成片做好了，已经移到成片卡片");
  await expect(filmNotice()).toHaveCount(0, { timeout: 10000 });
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
  // The pictures that were sent are still being made: 继续 waits for them (sending them
  // again would be billed twice), says so, and the keyboard and a screen reader reach the reason.
  await expect(resume()).toHaveAttribute("aria-disabled", "true");
  const why = await resume().getAttribute("aria-describedby");
  expect(why).toBeTruthy();
  await expect(page.locator(`[id="${why}"]`)).toContainText(
    "正在生成或被暂停着，等它们结束再继续",
  );
  await resume().focus();
  await expect(resume()).toBeFocused();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(400);
  await expect(dialog()).toHaveCount(0);
  await fits("stopped by the customer");
  await shot("canvas-auto-stopped.png");
  // The pictures that were sent are left alone (and come); nothing after them starts.
  await page.waitForTimeout(4000);
  // They have come: 继续 is there for the rest.
  await expect(scriptCard().locator("[data-auto-wait]")).toHaveCount(0, {
    timeout: 30000,
  });
  await expect(resume()).not.toHaveAttribute("aria-disabled", "true");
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
  await shot("canvas-auto-failed.png", true);
  const sent = seen.image;
  await page.waitForTimeout(2500);
  // Nothing more was started: no picture again, no clip.
  expect(seen.image).toBe(sent);
  expect(seen.clipPrompt).toBe(0);
  expect(seen.video).toBe(0);
  knob.failImage = false;
  await resume().click();
  // The retry names the shot and says it is a new, billed request.
  await expect(
    dialog().locator("[data-auto-confirm-retry-images]"),
  ).toContainText("镜头 1：上次的图片没有成功");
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
  await expect(
    dialog().locator("[data-auto-confirm-retry-clips]"),
  ).toContainText("镜头 1、2：上次的片段没有成功（共 2 个）");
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
  // It is a stop of the split (the shots were more than said), not of the pictures.
  await expect(stopped()).toContainText("停在拆成镜头");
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

test("the keyboard reaches the button, 停下 and 继续, Enter presses them, and the keyboard is never left behind", async () => {
  reset();
  knob.imageDelay = 2500;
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
  // The button that was pressed is gone: the keyboard is on 停下 without a search for it.
  await expect(stop()).toBeFocused();
  // The user looks elsewhere: a focus the program puts back (as after a dialog
  // closes) does not take the view there again, though Tab was used before.
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(stop()).toBeFocused();
  const stageBox = (await page.locator(".canvas-stage").boundingBox())!;
  const at = async () => (await scriptCard().boundingBox())!.x;
  const was = await at();
  await stop().evaluate((el) => el.blur());
  await page.mouse.move(stageBox.x + stageBox.width / 2, stageBox.y + 60);
  await page.mouse.wheel(700, 0);
  await expect.poll(at).toBeLessThan(was - 600);
  const away = await at();
  await stop().evaluate((el) => el.focus({ preventScroll: true }));
  await page.waitForTimeout(300);
  expect(await at()).toBeCloseTo(away, 0);
  await page.mouse.wheel(-700, 0);
  await expect.poll(at).toBeGreaterThan(was - 1);
  await stop().focus();
  await page.keyboard.press("Enter");
  await expect(resume()).toBeVisible();
  await expect(resume()).toBeFocused();
  // The pictures are still on their way: 继续 says it waits, and presses nothing.
  await expect(resume()).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  await expect(dialog()).toHaveCount(0);
  await expect(scriptCard().locator("[data-auto-wait]")).toHaveCount(0, {
    timeout: 20000,
  });
  await expect(resume()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog()).toBeVisible();
  await dialog().getByRole("button", { name: "取消" }).click();
  await expect(dialog()).toBeHidden();
  knob.imageDelay = 0;
  await page.waitForTimeout(500);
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

const LANGUAGES: Record<
  string,
  { start: string; stop: string; resume: string }
> = {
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
    resume: "Tiếp tục làm video",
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

/**
 * The button, the confirmation, the running line, the stop and the failure in the
 * five languages, in the card's size, one appearance: every state fits, strictly
 * (nothing of the card is cut off or overlapped, the open step included).
 */
async function inFiveLanguages(mode: "dark" | "light") {
  await go("SetAppearance", mode);
  const han = /[一-鿿]/;
  const raw = /canvas\.|\{[a-zA-Z]+\}/;
  // (IW_AUTO_LANGS=vi,en narrows a run to the languages being worked on.)
  const only = process.env.IW_AUTO_LANGS?.split(",");
  for (const [lang, w] of Object.entries(LANGUAGES)) {
    if (only && !only.includes(lang)) continue;
    await go("SetInterfaceLanguage", lang);
    const label = `${mode} ${lang}`;
    reset();
    knob.imageDelay = 4000;
    // Before the split the button is beside the split; after it, in the row of 更多.
    await open(await makeCanvas(`未拆 ${label}`));
    await expect(start()).toHaveText(w.start);
    await fits(`${label} offer before the split`);
    await addsNoHeight(`${label} offer before the split`);
    await shot(`canvas-auto-offer-split-${mode}-${lang}.png`);
    const id = await makeCanvas(`语言 ${label}`, { shots: 3 });
    await open(id);
    await expect(start()).toHaveText(w.start);
    await fits(`${label} offer`);
    await addsNoHeight(`${label} offer`);
    await shot(`canvas-auto-offer-${mode}-${lang}.png`);
    await start().click();
    await expect(dialog()).toBeVisible();
    const said = await dialog().innerText();
    expect(said, label).not.toMatch(raw);
    // The names of the fake connections are the test's own (in Chinese).
    const words = said.replace(/QA [^“”"]*/g, "");
    if (lang !== "ja" && lang !== "zh-CN")
      expect(words, label).not.toMatch(han);
    // The dialog fades in: the check looks at it when it is still.
    await page.waitForTimeout(700);
    await axe(`${label} confirmation`);
    await shotDialog(`canvas-auto-confirm-${mode}-${lang}.png`);
    await dialog().locator(".ant-btn-primary").click();
    await expect(dialog()).toBeHidden();
    await expect(running()).toBeVisible();
    await expect(stop()).toHaveText(w.stop);
    const line = await scriptCard().locator(".doc-auto").innerText();
    expect(line, label).not.toMatch(raw);
    if (lang !== "ja" && lang !== "zh-CN") expect(line, label).not.toMatch(han);
    await fits(`${label} running`);
    await shot(`canvas-auto-running-${mode}-${lang}.png`);
    await stop().click();
    await expect(resume()).toHaveText(w.resume);
    // The pictures are still on their way: the reason 继续 waits is in the card, in the card's size.
    await expect(scriptCard().locator("[data-auto-wait]")).toBeVisible();
    const after = await scriptCard().locator(".doc-auto").innerText();
    expect(after, label).not.toMatch(raw);
    if (lang !== "ja" && lang !== "zh-CN")
      expect(after, label).not.toMatch(han);
    await fits(`${label} stopped (waiting)`);
    await shot(`canvas-auto-stopped-${mode}-${lang}.png`);
    await axe(`${label} stopped`);
    // The failure: the program's own long words, two lines at most.
    knob.imageDelay = 0;
    knob.failImage = true;
    const bad = await makeCanvas(`失败 ${label}`, { shots: 1 });
    await open(bad);
    await start().click();
    await dialog().locator(".ant-btn-primary").click();
    await expect(dialog()).toBeHidden();
    await expect(scriptCard().locator("[data-auto-why=failed]")).toBeVisible({
      timeout: 30000,
    });
    await expect(resume()).toHaveText(w.resume);
    const failed = await scriptCard().locator(".doc-auto").innerText();
    expect(failed, label).not.toMatch(raw);
    await fits(`${label} failed`);
    await shot(`canvas-auto-failed-${mode}-${lang}.png`);
    await axe(`${label} failed`);
    knob.failImage = false;
  }
  knob.imageDelay = 0;
  await go("SetInterfaceLanguage", "zh-CN");
}

test("the five languages, dark: the button, the confirmation, the running line, the stop and the failure, in the card's size", async () => {
  await inFiveLanguages("dark");
});

test("the five languages, light: the same, in the card's size", async () => {
  await inFiveLanguages("light");
  await go("SetAppearance", "dark");
});

test("while it runs the ways to cut the shots again are shut, and say why", async () => {
  reset();
  knob.imageDelay = 3000;
  const id = await makeCanvas("改镜头", { shots: 2 });
  await open(id);
  await start().click();
  await confirmStart();
  await expect(running()).toBeVisible();
  const lineID = await running().getAttribute("id");
  expect(lineID).toBeTruthy();
  // The step's own button gives its place to the running line (nothing to press twice);
  // 更多 points at that line, and its items say why they rest.
  await expect(scriptCard().locator("button[data-next-main]")).toHaveCount(0);
  await expect(scriptCard().locator("[data-next-more]")).toHaveAttribute(
    "aria-describedby",
    lineID!,
  );
  await scriptCard().locator("[data-next-more]").click();
  const items = page.locator(".ant-dropdown-menu-item-disabled");
  await expect(items.first()).toContainText("先点“停下”才能改这里");
  await page.keyboard.press("Escape");
  // 镜头节奏 and 镜头数 cannot be changed (the confirmation was for these shots).
  await scriptCard().locator('[data-step="shots"] [data-step-toggle]').click();
  await scriptCard().locator("[data-adjust]").click();
  await expect(scriptCard().locator("[data-pace-lock=auto]")).toBeVisible();
  for (const o of await scriptCard().locator("[data-pace-option]").all())
    await expect(o).toBeDisabled();
  await expect(scriptCard().locator("[data-count-input]")).toBeDisabled();
  await expect(scriptCard()).toContainText("先点“停下”才能改镜头");
  // 整理画布 rests while a run is going, and says why (0.9.16).
  const tidy = page
    .locator(".canvas-toolbar")
    .getByRole("button", { name: "整理画布" });
  await expect(tidy).toHaveAttribute("aria-disabled", "true");
  await expect(tidy).toHaveAccessibleName(
    "整理画布 — 一键做成视频正在进行，做完或点“停下”后再整理",
  );
  await stop().click();
  await expect(stopped()).toBeVisible();
  knob.imageDelay = 0;
  await page.waitForTimeout(6000);
});

/** Holds every picture until the returned function is called. */
function holdPictures() {
  let release = () => {};
  knob.imageGate = new Promise<void>((r) => (release = r));
  return () => {
    knob.imageGate = null;
    release();
  };
}

test("leaving during a run asks first: staying keeps it going; leaving ends it: what was sent goes on, nothing new is sent, and coming back starts nothing", async () => {
  reset();
  const release = holdPictures();
  const id = await makeCanvas("离开", { shots: 2 });
  await open(id);
  await start().click();
  await confirmStart();
  await expect(running()).toBeVisible();
  await expect.poll(() => seen.image, { timeout: 15000 }).toBeGreaterThan(0);
  // The back button asks, and the stage stays. Staying has the keyboard.
  await backButton().click();
  await expect(leaveAsk()).toContainText(
    "离开后，已经发出的会继续做，但不会开始下一步。回来可以再点一键做成视频，只做剩下的。",
  );
  const stay = leaveAsk().getByRole("button", { name: "留在画布" });
  const leave = leaveAsk().getByRole("button", { name: "离开", exact: true });
  await expect(stay).toBeFocused();
  await expect(leave).not.toHaveClass(/ant-btn-dangerous/);
  await expect(page.locator(".canvas-stage")).toBeVisible();
  await stay.click();
  await expect(leaveAsk()).toHaveCount(0);
  await expect(running()).toBeVisible();
  await expect(backButton()).toBeFocused();
  // The rail asks the same, and Escape means 留在画布.
  await page.locator('.rail nav a[href$="/canvas"]').click();
  await expect(stay).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(leaveAsk()).toHaveCount(0);
  await expect(page.locator(".canvas-stage")).toBeVisible();
  await expect(running()).toBeVisible();
  // So does the dialog's own close.
  await backButton().click();
  await leaveAsk().locator(".ant-modal-close").click();
  await expect(leaveAsk()).toHaveCount(0);
  await expect(running()).toBeVisible();
  // 离开: away to the list of canvases, while the pictures are still being made.
  await backButton().click();
  await leave.click();
  await expect(listHeading()).toBeVisible();
  await expect(dialog()).toHaveCount(0);
  release();
  await page.waitForTimeout(9000);
  // The pictures came (the program makes them), and no clip was asked for.
  expect(seen.clipPrompt).toBe(0);
  expect(seen.video).toBe(0);
  const count = seen.image;
  await open(id);
  await expect(start()).toBeVisible();
  await expect(scriptCard().locator("[data-auto-state]")).toHaveCount(0);
  await page.waitForTimeout(2500);
  expect(seen.image).toBe(count);
  expect(seen.clipPrompt).toBe(0);
  expect(seen.video).toBe(0);
});

test("the browser's own back asks too, and a stopped run leaves without a question", async () => {
  reset();
  const release = holdPictures();
  await makeCanvas("后退", { shots: 1 });
  // In from the list, so that back is a step of the program's own.
  await page.goto("http://wails.localhost/#/canvas");
  await callsSettled(page);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await page.locator(".canvas-tile-link", { hasText: "后退" }).click();
  await start().click();
  await confirmStart();
  await expect(running()).toBeVisible();
  await page.goBack();
  await expect(leaveAsk()).toBeVisible();
  await expect(page.locator(".canvas-stage")).toBeVisible();
  await leaveAsk().getByRole("button", { name: "留在画布" }).click();
  await expect(leaveAsk()).toHaveCount(0);
  await stop().click();
  await expect(stopped()).toBeVisible();
  await page.goBack();
  await expect(listHeading()).toBeVisible();
  await expect(dialog()).toHaveCount(0);
  release();
  await page.waitForTimeout(3000);
});

test("when the save then fails, 离开 goes on to the question about the unsaved changes", async () => {
  reset();
  const release = holdPictures();
  const id = await makeCanvas("离开存不上", { shots: 1 });
  await open(id);
  await start().click();
  await confirmStart();
  await expect.poll(() => seen.image, { timeout: 15000 }).toBeGreaterThan(0);
  await saved();
  await page.evaluate(() => {
    const app = window.go!.main!.App! as unknown as Record<string, unknown>;
    (window as unknown as { realSave: unknown }).realSave = app.SaveCanvas;
    app.SaveCanvas = () => Promise.reject("磁盘已满，写不进去");
  });
  // A change that cannot be saved: a shot nudged with the keyboard.
  await shotCards().first().focus();
  await page.keyboard.press(" ");
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".canvas-status")).toContainText("保存失败", {
    timeout: 8000,
  });
  await backButton().click();
  await leaveAsk().getByRole("button", { name: "离开", exact: true }).click();
  const unsaved = dialog().filter({ hasText: "有改动还没保存，仍要离开吗？" });
  await expect(unsaved).toBeVisible();
  await expect(leaveAsk()).toHaveCount(0);
  await unsaved.getByRole("button", { name: "留在画布" }).click();
  await expect(unsaved).toHaveCount(0);
  // The keyboard is not lost to the page (where Delete would take the cards).
  await expect(backButton()).toBeFocused();
  await page.evaluate(() => {
    const app = window.go!.main!.App! as unknown as Record<string, unknown>;
    app.SaveCanvas = (window as unknown as { realSave: unknown }).realSave;
  });
  await page.getByRole("button", { name: "立即重试" }).click();
  await saved();
  // Asked again the next time, from the start.
  await backButton().click();
  await expect(leaveAsk()).toBeVisible();
  await leaveAsk().getByRole("button", { name: "留在画布" }).click();
  await stop().click();
  release();
  await page.waitForTimeout(3000);
});

test("a run that ends while the question is open takes the question with it, and the leaving goes on", async () => {
  reset();
  const id = await makeCanvas("问着就做完", { shots: 2, picked: true });
  await open(id);
  await start().click();
  await confirmStart();
  await expect(running()).toBeVisible();
  await backButton().click();
  await expect(leaveAsk()).toBeVisible();
  await expect(listHeading()).toBeVisible({ timeout: 120000 });
  await expect(dialog()).toHaveCount(0);
  await expect(filmNotice()).toHaveCount(0);
  expect(seen.video).toBe(2);
});

test("the question in both appearances, with the accessibility check", async () => {
  for (const mode of ["light", "dark"]) {
    reset();
    const release = holdPictures();
    await go("SetAppearance", mode);
    const id = await makeCanvas(`离开前问一句 ${mode}`, { shots: 1 });
    await open(id);
    await start().click();
    await confirmStart();
    await expect(running()).toBeVisible();
    await backButton().click();
    await expect(
      leaveAsk().getByRole("button", { name: "留在画布" }),
    ).toBeFocused();
    await axe(`leave during a run, ${mode}`);
    await windowShot(`run-leave-ask-${mode}.png`);
    await leaveAsk().getByRole("button", { name: "留在画布" }).click();
    await stop().click();
    release();
    await page.waitForTimeout(3000);
  }
});

test("a run that ends while a 画面说明 is being typed leaves the view and the keyboard there, and the notice goes to the film", async () => {
  for (const mode of ["light", "dark"]) {
    reset();
    await go("SetAppearance", mode);
    const id = await makeCanvas(`写着字做完 ${mode}`, {
      shots: 2,
      picked: true,
    });
    await open(id);
    await start().click();
    await confirmStart();
    await expect(running()).toBeVisible();
    // Once the clips are asked for, what is typed changes nothing of what was confirmed.
    await expect.poll(() => seen.video, { timeout: 30000 }).toBe(2);
    await shotCards().first().focus();
    await page.keyboard.press("Enter");
    const box = shotCards().first().locator("textarea");
    await expect(box).toBeFocused();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("，海鸥飞过");
    const layer = () =>
      page.locator(".canvas-layer").evaluate((el) => el.style.transform);
    const before = await layer();
    // The film is made: said on screen, and nothing is taken.
    await expect(filmNotice()).toContainText("成片做好了", { timeout: 120000 });
    await expect(box).toBeFocused();
    await expect(box).toHaveValue(/，海鸥飞过$/);
    await expect(page.locator(".canvas-card.is-film.is-selected")).toHaveCount(
      0,
    );
    expect(await layer()).toBe(before);
    // Read once, by the notice itself.
    await expect(
      page.locator('.sr-only[role="status"]', {
        hasText: "已经移到成片卡片",
      }),
    ).toHaveCount(0);
    await windowShot(`run-film-ready-typing-${mode}.png`);
    // It stays until it is pressed, and goes to the card.
    await page.waitForTimeout(5000);
    await filmNotice().getByRole("button", { name: "去看成片" }).click();
    await expect(filmNotice()).toHaveCount(0);
    await expect(filmCards()).toHaveClass(/is-selected/);
    await expect(filmCards()).toBeFocused();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const s = document
            .querySelector(".canvas-stage")!
            .getBoundingClientRect();
          const f = document
            .querySelector(".canvas-card.is-film")!
            .getBoundingClientRect();
          return (
            f.left >= s.left - 1 &&
            f.top >= s.top - 1 &&
            f.right <= s.right + 1 &&
            f.bottom <= s.bottom + 1
          );
        }),
      )
      .toBe(true);
    // What was typed is kept.
    await saved();
    const shotOne = (await stored(id)).find((c) => c.id === "h1")!;
    expect(shotOne.visual).toContain("，海鸥飞过");
  }
});

const layer = () =>
  page.locator(".canvas-layer").evaluate((el) => el.style.transform);
const selectedCards = () =>
  page
    .locator(".canvas-card.is-selected")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-card")));
/** The canvas's 成片 card, already there: a run does not add one (and go to it). */
async function addFilmCard(id: string) {
  const canvas = await go<{ cards: Stored[] } & Record<string, unknown>>(
    "GetCanvas",
    id,
  );
  await go("SaveCanvas", {
    ...canvas,
    cards: [
      ...canvas.cards,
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
  });
}
/** A run that is held with its clips asked for, and its film not yet begun. */
async function heldAtClips(name: string) {
  reset();
  knob.videoHeld = true;
  const id = await makeCanvas(name, { shots: 2, picked: true });
  await open(id);
  await start().click();
  await confirmStart();
  await expect.poll(() => seen.video, { timeout: 30000 }).toBe(2);
  return id;
}

/**
 * As heldAtClips, on a canvas with a second 文字稿 (s2, one shot) left of the
 * first, both in the window.
 */
async function heldBesideAnother(name: string) {
  reset();
  knob.videoHeld = true;
  const id = await makeCanvas(name, { shots: 2, picked: true });
  await addFilmCard(id);
  const canvas = await go<{ cards: Stored[] } & Record<string, unknown>>(
    "GetCanvas",
    id,
  );
  await go("SaveCanvas", {
    ...canvas,
    cards: [
      ...canvas.cards,
      { id: "s2", kind: "script", x: -440, y: 0, w: 380, h: 448, text: SCRIPT },
      {
        id: "g1",
        kind: "shot",
        x: -440,
        y: 700,
        w: 340,
        h: 520,
        scriptID: "s2",
        order: 1,
        narration: "旁白一。",
        visual: "画面一：清晨的海边",
        seconds: 4,
      },
    ],
    viewport: { x: 468, y: 24, k: 1 },
  });
  await page.goto(`http://wails.localhost/#/canvas/${id}`);
  await expect(page.locator(".canvas-stage")).toBeVisible();
  await callsSettled(page);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await page.locator('[data-card="s1"] [data-auto-start]').click();
  await confirmStart();
  await expect.poll(() => seen.video, { timeout: 30000 }).toBe(2);
}

/**
 * As heldAtClips, with a stand-in for the assistant's conversation (the panel's
 * own windows open only when it is ready). It is read when the canvas is drawn,
 * so the canvas is gone to from the list, with no reload.
 */
async function heldWithAssistant(name: string) {
  reset();
  knob.videoHeld = true;
  const id = await makeCanvas(name, { shots: 2, picked: true });
  await addFilmCard(id);
  const line = (
    await go<{ id: string; kind: string }[]>("ListConnections")
  ).find((c) => c.kind === "llm")!;
  await go("SetAssistSettings", {
    lineID: line.id,
    voice: "",
    speak: true,
    consent: true,
  });
  await page.goto("http://wails.localhost/#/canvas");
  await expect(listHeading()).toBeVisible();
  await page.evaluate(installFakeSession);
  await page.evaluate((id) => {
    window.location.hash = `#/canvas/${id}`;
  }, id);
  await start().click();
  await confirmStart();
  await expect.poll(() => seen.video, { timeout: 30000 }).toBe(2);
}

test("a run that ends while 选画风, the canvas menu or 历史对话 is open leaves it open, with the view and the keyboard", async () => {
  for (const what of ["选画风", "画布菜单", "历史对话"]) {
    // 选画风 is opened on another 文字稿: the run's own card opens the run's
    // step each time that moves on, which takes its own 选画风 with it.
    if (what === "选画风") await heldBesideAnother(`开着${what}做完`);
    else if (what === "历史对话") await heldWithAssistant(`开着${what}做完`);
    else await heldAtClips(`开着${what}做完`);
    const surface = page.locator(
      what === "选画风"
        ? ".doc-look-pop"
        : what === "画布菜单"
          ? ".canvas-menu"
          : ".assist-history",
    );
    if (what === "选画风")
      // (人物与画风 is the step the other card is at: its button is there.)
      await page.locator('[data-card="s2"] [data-look-open]').click();
    else if (what === "画布菜单")
      await page
        .locator(".canvas-stage")
        .click({ button: "right", position: { x: 200, y: 600 } });
    else {
      await page.locator("[data-assist-toggle]").click();
      await motionSettled(page);
      await page.locator(".assist-history-button").click({ timeout: 15000 });
    }
    const keyboardInIt = () =>
      surface.evaluate((el) => el.contains(document.activeElement));
    await expect(surface).toBeVisible();
    await expect.poll(keyboardInIt).toBe(true);
    await motionSettled(page);
    const before = await layer();
    const marked = await selectedCards();
    knob.videoHeld = false;
    await expect(filmNotice(), what).toContainText("成片做好了", {
      timeout: 120000,
    });
    await expect(
      filmNotice().getByRole("button", { name: "去看成片" }),
    ).toBeVisible();
    await expect(surface, what).toBeVisible();
    expect(await keyboardInIt(), what).toBe(true);
    expect(await layer(), what).toBe(before);
    expect(await selectedCards(), what).toEqual(marked);
    await page.keyboard.press("Escape");
    await expect(surface).toBeHidden();
    // The switch is as it was found, for the tests after this one. (The
    // notice, which stays, lies over it: the press is sent to it.)
    if (what === "历史对话")
      await page.locator("[data-assist-toggle]").dispatchEvent("click");
  }
});

test("去看成片 with a window open: the keyboard stays in the window, and the film comes when it is closed", async () => {
  await heldAtClips("开着窗口做完");
  await addPicture(page, "从作品添加");
  await expect(dialog()).toContainText("从作品添加图片");
  await motionSettled(page);
  const keyboardInWindow = () =>
    dialog().evaluate((el) => el.contains(document.activeElement));
  await expect.poll(keyboardInWindow).toBe(true);
  const before = await layer();
  knob.videoHeld = false;
  await filmNotice()
    .getByRole("button", { name: "去看成片" })
    .click({ timeout: 120000 });
  await expect(filmNotice()).toHaveCount(0);
  // Nothing moves behind the window, and it still has the keyboard.
  await page.waitForTimeout(600);
  await expect(dialog()).toBeVisible();
  expect(await keyboardInWindow()).toBe(true);
  expect(await layer()).toBe(before);
  await expect(page.locator(".canvas-card.is-film.is-selected")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog()).toBeHidden();
  await expect(filmCards()).toHaveClass(/is-selected/);
  await expect(filmCards()).toBeFocused();
});

test("a 成片 card deleted during a run comes back to a busy customer without moving the view, the keyboard or the selection", async () => {
  reset();
  knob.videoHeld = true;
  const id = await makeCanvas("删了成片卡片", { shots: 2, picked: true });
  await addFilmCard(id);
  await open(id);
  await start().click();
  await confirmStart();
  await expect.poll(() => seen.video, { timeout: 30000 }).toBe(2);
  await filmCards().focus();
  await page.keyboard.press(" ");
  await page.keyboard.press("Delete");
  await expect(filmCards()).toHaveCount(0);
  await shotCards().first().focus();
  await page.keyboard.press("Enter");
  const box = shotCards().first().locator("textarea");
  await expect(box).toBeFocused();
  await motionSettled(page);
  const before = await layer();
  const marked = await selectedCards();
  knob.videoHeld = false;
  await expect(filmCards()).toHaveCount(1, { timeout: 60000 });
  await expect(box).toBeFocused();
  expect(await layer()).toBe(before);
  expect(await selectedCards()).toEqual(marked);
  await expect(filmNotice()).toContainText("成片做好了", { timeout: 120000 });
  await expect(box).toBeFocused();
  expect(await layer()).toBe(before);
  // The script deleted (its film with it): the notice has nowhere to lead, and goes.
  await page.keyboard.press("Escape");
  await scriptCard().focus();
  await page.keyboard.press(" ");
  await page.keyboard.press("Delete");
  await expect(filmCards()).toHaveCount(0);
  await expect(filmNotice()).toHaveCount(0);
});

test("the shots are cut again by undoing the split: it stops, and never cuts them again by itself", async () => {
  reset();
  knob.imageDelay = 3500;
  const id = await makeCanvas("撤销拆分", { count: 3 });
  await open(id);
  await start().click();
  await confirmStart();
  await expect(running()).toHaveAttribute("data-auto-run", "images", {
    timeout: 60000,
  });
  const splits = seen.split;
  expect(splits).toBe(1);
  // Undo until the shots are gone (the pictures' own steps come first).
  await scriptCard().locator("[data-step-toggle]").first().focus();
  for (let i = 0; i < 6 && (await shotCards().count()) > 0; i++) {
    await page.keyboard.press("Control+z");
    await page.waitForTimeout(400);
  }
  expect(await shotCards().count()).toBe(0);
  // Not waiting for the split of the shots that are gone: it says so.
  await expect(scriptCard().locator("[data-auto-why]")).toHaveAttribute(
    "data-auto-why",
    "gone",
    { timeout: 15000 },
  );
  await page.waitForTimeout(1500);
  expect(seen.split).toBe(splits);
  expect(seen.clipPrompt).toBe(0);
  expect(seen.video).toBe(0);
  knob.imageDelay = 0;
  await page.waitForTimeout(5000);
});

test("another video model while it draws: the clips are not made, because that is not what was confirmed", async () => {
  reset();
  knob.imageDelay = 3500;
  const conns = await go<
    {
      id: string;
      kind: string;
      name: string;
      baseURL: string;
      model: string;
    }[]
  >("ListConnections");
  const video = conns.find((c) => c.kind === "video");
  expect(video).toBeTruthy();
  const save = (perSecond: number) =>
    go("SaveConnection", {
      id: video!.id,
      kind: "video",
      name: video!.name,
      baseURL: video!.baseURL,
      model: video!.model,
      perSecond,
    });
  await save(0.1);
  const id = await makeCanvas("换模型", { shots: 1 });
  await open(id);
  await start().click();
  await expect(
    dialog().locator("[data-auto-confirm-step=clips]"),
  ).toBeVisible();
  await confirmStart();
  await expect(running()).toBeVisible();
  // The price per second changes while the pictures are made.
  await save(0.5);
  try {
    await expect(stopped()).toHaveAttribute("data-auto-stopped", "clips", {
      timeout: 60000,
    });
    await expect(scriptCard().locator("[data-auto-why]")).toHaveAttribute(
      "data-auto-why",
      "changed",
    );
    await expect(stopped()).toContainText("和你确认时不一样了");
    await fits("stopped: changed");
    await page.waitForTimeout(1500);
    // No clip was asked for, not even its prompt.
    expect(seen.clipPrompt).toBe(0);
    expect(seen.video).toBe(0);
  } finally {
    await save(0);
    knob.imageDelay = 0;
  }
});

test("pictures the program holds back (the key was refused) stop the run with the reason, and 继续 waits until they are dealt with", async () => {
  reset();
  knob.refuseKey = true;
  const id = await makeCanvas("暂停", { shots: 1 });
  await open(id);
  await start().click();
  await confirmStart();
  // Not "making pictures" for ever: it stops, at 出图, and says why.
  await expect(stopped()).toHaveAttribute("data-auto-stopped", "images", {
    timeout: 40000,
  });
  const why = await scriptCard()
    .locator("[data-auto-why]")
    .getAttribute("data-auto-why");
  expect(["paused", "failed"]).toContain(why);
  await fits("stopped: held back");
  await page.waitForTimeout(1500);
  const sent = seen.image;
  expect(seen.clipPrompt).toBe(0);
  expect(seen.video).toBe(0);
  knob.refuseKey = false;
  // Whatever the program still holds back is cancelled (it would otherwise go on by itself later).
  await cancelHeld();
  await expect(scriptCard().locator("[data-auto-wait]")).toHaveCount(0, {
    timeout: 30000,
  });
  expect(seen.image).toBe(sent);
  await resume().click();
  await expect(
    dialog().locator("[data-auto-confirm-retry-images]"),
  ).toContainText("镜头 1");
  await confirmStart();
  await expect(filmCards().locator(".doc-film-play")).toBeVisible({
    timeout: 120000,
  });
});

test("pictures still being made when it stopped: 继续 waits for them, and when they end by failing nothing is sent again by itself", async () => {
  reset();
  knob.imageDelay = 2500;
  const id = await makeCanvas("停下再失败", { shots: 2 });
  await open(id);
  await start().click();
  await confirmStart();
  await expect.poll(() => seen.image, { timeout: 15000 }).toBeGreaterThan(0);
  await stop().click();
  await expect(resume()).toHaveAttribute("aria-disabled", "true");
  await expect(scriptCard().locator("[data-auto-wait]")).toBeVisible();
  // They fail when they come back.
  knob.failImage = true;
  await expect(scriptCard().locator("[data-auto-wait]")).toHaveCount(0, {
    timeout: 40000,
  });
  knob.failImage = false;
  knob.imageDelay = 0;
  await expect(resume()).not.toHaveAttribute("aria-disabled", "true");
  const sent = seen.image;
  await page.waitForTimeout(2500);
  expect(seen.image).toBe(sent);
  // 继续 says they are a new, billed request; saying no sends nothing.
  await resume().click();
  await expect(
    dialog().locator("[data-auto-confirm-retry-images]"),
  ).toBeVisible();
  await dialog().getByRole("button", { name: "取消" }).click();
  await expect(dialog()).toBeHidden();
  await page.waitForTimeout(1500);
  expect(seen.image).toBe(sent);
  expect(seen.video).toBe(0);
});

test("a clip that was made and only its download failed is downloaded again for free, and never made (and paid for) again", async () => {
  reset();
  knob.badDownload = true;
  const id = await makeCanvas("下载失败", { shots: 2, picked: true });
  await open(id);
  await start().click();
  await confirmStart();
  // The download is asked for again once by itself; when that fails too, it stops, with its own words.
  await expect(stopped()).toHaveAttribute("data-auto-stopped", "clips", {
    timeout: 90000,
  });
  await expect(scriptCard().locator("[data-auto-why]")).toHaveAttribute(
    "data-auto-why",
    "download",
  );
  await expect(stopped()).toContainText("片段已生成，但下载失败");
  await expect(stopped()).toContainText("不计费");
  await fits("stopped: the download failed");
  const made = seen.video;
  const prompts = seen.clipPrompt;
  expect(made).toBe(2);
  await page.waitForTimeout(2500);
  expect(seen.video).toBe(made);
  knob.badDownload = false;
  await resume().click();
  // The confirmation says what it is: free, not made again, not billed.
  await expect(
    dialog().locator("[data-auto-confirm-retry-download]"),
  ).toContainText("镜头 1、2：片段已经生成，只是下载失败");
  await expect(dialog().locator("[data-auto-confirm-retry-clips]")).toHaveCount(
    0,
  );
  await confirmStart();
  await expect(filmCards().locator(".doc-film-play")).toBeVisible({
    timeout: 120000,
  });
  // Two clips were asked for in all, ever.
  expect(seen.video).toBe(2);
  expect(seen.clipPrompt).toBe(prompts);
});

// ---- the zoomed-out face of the card (canvas-overview's faces) ----------------------------

/** The zoom the layer has now. */
const zoomNow = () =>
  page.evaluate(
    () =>
      new DOMMatrix(
        getComputedStyle(document.querySelector(".canvas-layer")!).transform,
      ).a,
  );
/** Wheels over the empty top edge of the canvas until the zoom is past `done`. */
async function wheelTo(done: (k: number) => boolean, dir: 1 | -1) {
  const stage = (await page.locator(".canvas-stage").boundingBox())!;
  await page.mouse.move(stage.x + stage.width / 2, stage.y + 6);
  // The view glides after a notch: the zoom is read once it is still, or more
  // notches go out than are needed and the card ends up far smaller than meant.
  const still = async () => {
    let last = -1;
    for (let i = 0; i < 40; i++) {
      const k = await zoomNow();
      if (Math.abs(k - last) < 1e-6) break;
      last = k;
      await page.waitForTimeout(150);
    }
    return zoomNow();
  };
  for (let i = 0; i < 30 && !done(await still()); i++)
    await page.mouse.wheel(0, 120 * dir);
  expect(done(await still())).toBe(true);
}
const faceRun = () => scriptCard().locator("[data-face-run]");
const faceStop = () => scriptCard().locator(".canvas-face-stop");
const toFace = () => wheelTo((k) => k < 0.6, 1);
const toFull = () => wheelTo((k) => k > 0.75, -1);

test("the face of a card that runs: its line with the real counts and 停下, which stops it exactly as the card's own does", async () => {
  reset();
  knob.imageDelay = 3000;
  const id = await makeCanvas("面上停下", { shots: 3 });
  await open(id);
  await start().click();
  await confirmStart();
  await expect(running()).toBeVisible();
  await toFace();
  await expect(scriptCard()).toHaveAttribute("data-face", "overview");
  // The face says where it is, with the same numbers as the card, and has the one real button.
  await expect(faceRun()).toHaveAttribute("data-face-run", "running");
  await expect(faceRun()).toContainText(/正在出图 \d+\/6/);
  await expect(faceStop()).toHaveCount(1);
  await expect(scriptCard().locator("[data-auto-stop]")).toHaveCount(0);
  // Inside its card.
  const inside = await scriptCard().evaluate((el) => {
    const c = el.getBoundingClientRect();
    const r = el.querySelector(".canvas-face-run")!.getBoundingClientRect();
    return (
      r.left >= c.left - 1 && r.right <= c.right + 1 && r.bottom <= c.bottom + 1
    );
  });
  expect(inside).toBe(true);
  // A press on 停下 is a press on it: the card does not move, the view does not zoom in.
  const before = await scriptCard().boundingBox();
  const k = await zoomNow();
  const box = (await faceStop().boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    box.x + box.width / 2 + 40,
    box.y + box.height / 2 + 30,
    {
      steps: 4,
    },
  );
  await page.mouse.up();
  await page.waitForTimeout(500);
  expect(await scriptCard().boundingBox()).toEqual(before);
  expect(await zoomNow()).toBeCloseTo(k, 3);
  // (Dragging off the button is not a press: it still runs.)
  await expect(faceRun()).toHaveAttribute("data-face-run", "running");
  await faceStop().click();
  await expect(faceRun()).toHaveAttribute("data-face-run", "stopped");
  expect(await zoomNow()).toBeCloseTo(k, 3);
  // The stopped line has no button, and says it as the card does.
  await expect(faceStop()).toHaveCount(0);
  await expect(faceRun()).toHaveText("停在出图：你按了停下");
  // Nothing more is started after it (what was sent comes, nothing new goes).
  // (The pictures that were already sent go on and come: 3 shots, 2 pictures each, and no more.)
  expect(seen.image).toBeGreaterThan(0);
  await page.waitForTimeout(5000);
  const sent = seen.image;
  expect(sent).toBeLessThanOrEqual(6);
  await page.waitForTimeout(2500);
  expect(seen.image).toBe(sent);
  expect(seen.clipPrompt).toBe(0);
  expect(seen.video).toBe(0);
  // The full card says the same, and 继续 is there (the face does not offer it: it is a question).
  await toFull();
  await expect(scriptCard()).not.toHaveAttribute("data-face", "overview");
  await expect(stopped()).toHaveText("停在出图：你按了停下");
  await expect(resume()).toBeVisible();
  knob.imageDelay = 0;
});

test("the face's 停下 is reached with the keyboard when the card is selected, and Enter presses it", async () => {
  reset();
  knob.imageDelay = 3000;
  const id = await makeCanvas("面上键盘", { shots: 2 });
  await open(id);
  await start().click();
  await confirmStart();
  await expect(running()).toBeVisible();
  await toFace();
  await expect(faceStop()).toHaveCount(1);
  // The card holds the keyboard (as the arrow keys do); the button is the next stop.
  await scriptCard().focus();
  await page.keyboard.press("Tab");
  await expect(faceStop()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(faceRun()).toHaveAttribute("data-face-run", "stopped");
  await expect(faceRun()).toContainText("停在出图");
  // The button went with the run: the keyboard is on the card, not dropped to the page.
  await expect(scriptCard()).toBeFocused();
  // The words are cut to the face's size; all of them are the hover text.
  await expect(scriptCard().locator(".canvas-face-run-text")).toHaveAttribute(
    "title",
    "停在出图：你按了停下",
  );
  knob.imageDelay = 0;
});

test("the face tells a long stop reason in the card's size, in five languages, cut and not overflowing", async () => {
  for (const lang of ["zh-CN", "en", "vi", "ja", "ko"]) {
    reset();
    await go("SetInterfaceLanguage", lang);
    knob.failImage = true;
    knob.imageDelay = 0;
    const id = await makeCanvas(`面上失败 ${lang}`, { shots: 1 });
    await open(id);
    await start().click();
    await expect(dialog()).toBeVisible();
    await dialog().locator(".ant-btn-primary").click();
    await expect(dialog()).toBeHidden();
    await expect(stopped()).toBeVisible({ timeout: 40000 });
    await toFace();
    await expect(faceRun()).toHaveAttribute("data-face-run", "stopped");
    const fit = await scriptCard().evaluate((el) => {
      const c = el.getBoundingClientRect();
      const run = el.querySelector(".canvas-face-run") as HTMLElement;
      const r = run.getBoundingClientRect();
      const text = el.querySelector(".canvas-face-run-text") as HTMLElement;
      return {
        inside:
          r.left >= c.left - 1 &&
          r.right <= c.right + 1 &&
          r.bottom <= c.bottom + 1,
        // Cut, not spilling: the box is as tall as its lines, and its words are all still there.
        cut: text.scrollHeight >= text.clientHeight,
        words: text.textContent!.length,
      };
    });
    expect(fit.inside, lang).toBe(true);
    expect(fit.cut, lang).toBe(true);
    expect(fit.words, lang).toBeGreaterThan(10);
    await expect(faceStop(), lang).toHaveCount(0);
    knob.failImage = false;
    await toFull();
  }
  await go("SetInterfaceLanguage", "zh-CN");
  knob.failImage = false;
});

test("a run that finishes while the card is a face still moves the view to the film and says so", async () => {
  reset();
  const id = await makeCanvas("面上做完", { shots: 2, picked: true });
  await open(id);
  await start().click();
  await confirmStart();
  await expect(running()).toBeVisible();
  await toFace();
  await expect(faceRun()).toBeVisible();
  // It ends by itself: the film card is selected and in view, and the announcement was made.
  await expect(filmCards()).toHaveCount(1, { timeout: 120000 });
  await expect(page.locator(".canvas-card.is-film.is-selected")).toHaveCount(1);
  await expect(
    page.locator('.sr-only[role="status"]', { hasText: "成片做好了" }),
  ).toHaveText("成片做好了，已经移到成片卡片");
  // (The view glides there.)
  await expect
    .poll(() =>
      page.evaluate(() => {
        const s = document
          .querySelector(".canvas-stage")!
          .getBoundingClientRect();
        const f = document
          .querySelector(".canvas-card.is-film")!
          .getBoundingClientRect();
        return (
          f.right > s.left &&
          f.left < s.right &&
          f.bottom > s.top &&
          f.top < s.bottom
        );
      }),
    )
    .toBe(true);
  // The script card's line is gone (the run is over).
  await expect(faceRun()).toHaveCount(0);
});

test("a picture dropped on the canvas during a run is added and the run goes on", async () => {
  reset();
  knob.imageDelay = 1500;
  const id = await makeCanvas("运行中拖入", { shots: 1 });
  await open(id);
  await start().click();
  await confirmStart();
  await expect(running()).toBeVisible();
  const file = path.resolve(import.meta.dirname, "fixture.png");
  const session = await browser.contexts()[0].newCDPSession(page);
  const box = (await page.locator(".canvas-stage").boundingBox())!;
  for (const type of ["dragEnter", "dragOver", "drop"] as const)
    await session.send("Input.dispatchDragEvent", {
      type,
      x: box.x + box.width - 80,
      y: box.y + 80,
      data: { items: [], files: [file], dragOperationsMask: 1 },
    });
  await session.detach();
  await expect
    .poll(
      async () => (await stored(id)).filter((c) => c.kind === "image").length,
    )
    .toBe(1);
  await expect(filmCards().locator(".doc-film-play")).toBeVisible({
    timeout: 120000,
  });
  expect(seen.split).toBe(0);
  expect(seen.image).toBe(2);
  expect(seen.video).toBe(1);
  await saved();
  expect((await stored(id)).filter((c) => c.kind === "image")).toHaveLength(1);
  knob.imageDelay = 0;
});

test("linking a picture while it runs sends nothing of its own", async () => {
  reset();
  knob.imageDelay = 6000;
  const id = await makeCanvas("连线时", { shots: 2 });
  const now = await go<{ cards: Stored[] } & Record<string, unknown>>(
    "GetCanvas",
    id,
  );
  await go("SaveCanvas", {
    ...now,
    cards: [
      ...now.cards,
      { id: "p1", kind: "image", x: 0, y: 480, w: 200, h: 150, assetID },
    ],
    viewport: { x: 28, y: 24, k: 1 },
  });
  await open(id);
  await start().click();
  await confirmStart();
  await expect(running()).toHaveAttribute("data-auto-run", "images");
  // All that the step sends is out before the link is made.
  await expect.poll(() => seen.image, { timeout: 20000 }).toBeGreaterThan(0);
  await page.waitForTimeout(1000);
  const before = { ...seen };
  const picture = page.locator('[data-card="p1"]');
  await picture.click();
  const from = (await picture.locator("[data-link-handle]").boundingBox())!;
  const to = (await scriptCard().boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
    steps: 6,
  });
  await page.mouse.up();
  await saved();
  const links = await go<{ links: { from: string; to: string }[] }>(
    "GetCanvas",
    id,
  ).then((c) => c.links);
  expect(links).toMatchObject([{ from: "p1", to: "s1" }]);
  await page.waitForTimeout(1000);
  expect(seen).toEqual(before);
  await stop().click();
  knob.imageDelay = 0;
});

test("the page raised nothing", () => {
  expect(problems).toEqual([]);
});
