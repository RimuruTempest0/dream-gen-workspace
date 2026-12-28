// 画布 (0.9.2, 0.9.9) desktop QA: the 视频模型 and the 片段. Since 0.9.9 the prompt
// of a clip is first written by a language model (a fake one here): the card says
// 正在准备提示词, a prompt that cannot be had fails the clip for free with the
// reason, and without a language model the confirmation does not open. The video model is added on
// the connections page, clips are asked for with a confirmation that names the
// number, the seconds, the estimate and the automatic resends, the request is
// made by a fake video service (a tiny real mp4), the clip plays on the card
// (only when asked, one at a time, with the keyboard kept off the canvas), a
// clip is chosen, the last frame becomes a 参考图 of the next shot in one undo
// step, a result that cannot be learned is sent again by itself and said so, and
// everything is still there when the canvas is opened again. Five languages, 明
// and 暗. Nothing real is called and nothing is billed.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import { panTo } from "./pan-to";
import { openAdjust } from "./script-card";
import AxeBuilder from "@axe-core/playwright";
import { clipReply, requestText } from "./clip-llm";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const docs = path.resolve(import.meta.dirname, "../../docs");
const fixture = fs
  .readFileSync(path.resolve(import.meta.dirname, "fixture.png"))
  .toString("base64");
const clipBytes = fs.readFileSync(
  path.resolve(import.meta.dirname, "clip.mp4"),
);
let browser: Browser, page: Page, server: http.Server, root: string;
let canvasID = "";
const problems: string[] = [];

// What the fake video service was asked and how it answers.
type Post = {
  auth: string;
  body: Record<string, unknown>;
};
const posts: Post[] = [];
const contentCalls: string[] = [];
/** How the n-th POST (from 0) is answered: "" accepts it, "drop" cuts the connection. */
let postMode: (n: number) => string = () => "";
/** Tasks stay unfinished while true. */
let holding = false;
/** The next request is refused with a 400. */
let refuseNext = false;

// What the fake language model (the one that writes the clip prompts) was asked
// and how it answers: "ok" writes a good prompt, "bad" one that fails a check.
// llmGate, when set, holds every answer until it is opened.
const asked: string[] = [];
let llmMode: "ok" | "bad" = "ok";
let llmGate: Promise<void> | null = null;
/** A gate the fake model waits at: open it with the returned function. */
function closeGate() {
  let open!: () => void;
  llmGate = new Promise<void>((r) => (open = r));
  return () => {
    open();
    llmGate = null;
  };
}
async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
const scriptCard = () => page.locator(".canvas-card.is-script");
const shotCards = () => page.locator(".canvas-card.is-shot");
/** An action of the 文字稿 card that is under 更多 (not the main button). */
async function fromMore(name: string) {
  await scriptCard().getByRole("button", { name: "更多" }).click();
  await page.getByRole("menuitem", { name }).click();
}
const saved = () =>
  expect(page.locator(".canvas-status")).toHaveAttribute(
    "data-save-state",
    "saved",
    {
      timeout: 8000,
    },
  );
type StoredShot = {
  id: string;
  order: number;
  clips?: string[];
  chosen?: string;
  chosenClip?: string;
  clipRequests?: string[];
  candidates?: string[];
};
type Stored = {
  revision: number;
  voice?: string;
  videoConnectionID?: string;
  videoResolution?: string;
  cards: (StoredShot & Record<string, unknown>)[];
  links: { id: string; from: string; to: string; role: string }[];
};
const stored = () => go<Stored>("GetCanvas", canvasID);
const storedShot = async (order: number) =>
  (await stored()).cards.find(
    (c) => c.kind === "shot" && c.order === order,
  ) as StoredShot;
async function openEditor() {
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(page.locator(".canvas-stage")).toBeVisible();
}
async function shot(name: string) {
  await page.screenshot({
    path: path.join(process.env.IW_SHOT_DIR ?? docs, name),
  });
}
const clipsTab = (card = shotCards().first()) =>
  card.locator(".doc-view").nth(1);
const confirmDialog = () => page.getByRole("dialog");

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
          return reply(200, {
            data: [
              { id: "h3-enhanced-fast" },
              { id: "h3-turbo" },
              { id: "qa-image" },
            ],
          });
        if (rest === "/videos" && req.method === "POST") {
          const n = posts.length;
          posts.push({
            auth: String(req.headers.authorization ?? ""),
            body: JSON.parse(Buffer.from(raw, "latin1").toString("utf8")),
          });
          if (refuseNext) {
            refuseNext = false;
            return reply(400, { error: { message: "qa refused prompt" } });
          }
          if (postMode(n) === "drop") return void req.socket.destroy();
          return reply(200, { id: `vid_${n}`, status: "queued" });
        }
        if (rest.endsWith("/content")) {
          contentCalls.push(rest);
          res.writeHead(200, { "content-type": "video/mp4" });
          return void res.end(clipBytes);
        }
        if (rest.startsWith("/videos/"))
          return reply(200, {
            id: rest.slice("/videos/".length),
            status: holding ? "processing" : "completed",
            video_url: "https://signed.example/secret?sig=1",
          });
      }
      if (url.startsWith("/img/v1/images/"))
        return reply(200, { data: [{ b64_json: fixture }] });
      if (url.startsWith("/llm/v1/models"))
        return reply(200, { data: [{ id: "qa-llm" }] });
      if (url === "/llm/v1/messages") {
        const text = requestText(
          JSON.parse(Buffer.from(raw, "latin1").toString("utf8")).messages[0]
            .content,
        );
        asked.push(text);
        void (async () => {
          if (llmGate) await llmGate;
          reply(200, {
            content: [
              { type: "text", text: clipReply(text, llmMode === "bad") },
            ],
            usage: { input_tokens: 900, output_tokens: 700 },
          });
        })();
        return;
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
});
test.afterAll(async () => {
  await go("SetAppearance", "system").catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await browser?.close();
  server?.closeAllConnections?.();
  await new Promise<void>((r) => server?.close(() => r()));
});

test("a video service is added on the connections page and tested without making a video", async () => {
  await page.goto("http://wails.localhost/#/settings");
  await page.getByRole("tab", { name: "视频模型" }).click();
  await expect(
    page.getByRole("heading", { name: "视频模型", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("还没有视频模型")).toBeVisible();
  await page.getByRole("button", { name: "添加视频模型" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("连接名称").fill("QA 视频模型");
  // The address may end in /videos.
  await dialog.getByLabel("Base URL").fill(`${root}/vid/v1/videos`);
  await dialog.getByRole("textbox", { name: /API Key/ }).fill("qa-video-key");
  await dialog.getByRole("button", { name: "读取线路列表" }).click();
  await expect(dialog).toContainText("2 条视频线路");
  await expect(dialog).toContainText("只读模型列表，不生成视频，免费");
  expect(posts).toHaveLength(0);
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect(page.getByText("视频模型已保存")).toBeVisible();
  const row = page.locator(".connection-row", { hasText: "QA 视频模型" });
  await expect(row).toContainText("线路 h3-enhanced-fast · 清晰度 768p");
  await expect(row).toContainText("按内置价目估算");
  await expect(row).toContainText("密钥已保存");
  // It is listed once, in its own panel (not among the image services).
  await expect(
    page.locator(".connection-row", { hasText: "QA 视频模型" }),
  ).toHaveCount(1);
  const list = await go<{ kind: string; baseURL: string }[]>("ListConnections");
  expect(list.find((c) => c.kind === "video")?.baseURL).toBe(`${root}/vid/v1`);
  expect(JSON.stringify(list)).not.toContain("qa-video-key");
});

test("a canvas with a script, three shots and two pictures", async () => {
  const png = fixture;
  const a1 = await go<{ id: string }>("ImportImage", "镜头一.png", png);
  const a2 = await go<{ id: string }>("ImportImage", "镜头二.png", png);
  const c = await go<{ id: string } & Record<string, unknown>>(
    "CreateCanvas",
    "出海边的片段",
  );
  canvasID = c.id;
  const mk = (id: string, order: number, narration: string, extra = {}) => ({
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
    ...extra,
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
        text: "清晨的海边，风很轻。她沿着沙滩慢慢走。每一个清晨，都是重新开始的机会。",
        look: "二十多岁的女孩，白色毛衣，长发；暖色胶片感",
        splitAt: await go(
          "ScriptFingerprint",
          "清晨的海边，风很轻。她沿着沙滩慢慢走。每一个清晨，都是重新开始的机会。",
        ),
      },
      mk("h1", 1, "清晨的海边，风很轻。", { candidates: [a1.id] }),
      mk("h2", 2, "她沿着沙滩慢慢走。", { candidates: [a2.id] }),
      mk("h3", 3, "每一个清晨，都是重新开始的机会。"),
    ],
    links: [],
    viewport: { x: 28, y: 24, k: 1 },
  });
  await openEditor();
  await expect(shotCards()).toHaveCount(3);
});

test("before any clip the card says so, and a shot without a picture cannot start one", async () => {
  const first = shotCards().first();
  // The card opens on the candidate images; the clips are one click away.
  await expect(first.locator(".doc-view").first()).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await clipsTab(first).click();
  await expect(first).toContainText("还没有片段");
  await expect(first.getByRole("button", { name: "生成片段" })).toBeEnabled();
  await expect(first.getByRole("button", { name: "截帧" })).toBeDisabled();
  const third = shotCards().nth(2);
  await clipsTab(third).click();
  await expect(third.getByRole("button", { name: "生成片段" })).toBeDisabled();
  await expect(third.getByRole("button", { name: "生成片段" })).toHaveAttribute(
    "title",
    "先给这个镜头出图并挑一张",
  );
  // No video service is in the canvas settings yet: the default is the first.
  await page.getByRole("button", { name: "生成设置" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("视频模型")).toBeVisible();
  await expect(dialog).toContainText("QA 视频模型");
  await expect(dialog.getByLabel("清晰度")).toBeVisible();
  await expect(dialog.getByLabel("旁白声音")).toBeVisible();
  // Only what the line makes: h3-enhanced-fast has 480p and 768p.
  await dialog.locator(".ant-select:has(#canvas-video-resolution)").click();
  await expect
    .poll(() =>
      page
        .locator(".ant-select-dropdown .ant-select-item-option")
        .allInnerTexts(),
    )
    .toEqual(["480p", "768p"]);
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: "取消" }).click();
});

test("without a language model the confirmation does not open: it says so and leads to the settings", async () => {
  const first = shotCards().first();
  await first.getByRole("button", { name: "生成片段" }).click();
  await expect(
    page.getByText("生成片段前要先有一个语言模型来准备提示词"),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "去添加语言模型" }),
  ).toBeVisible();
  await expect(confirmDialog()).toHaveCount(0);
  expect(posts).toHaveLength(0);
  expect(asked).toHaveLength(0);
  expect((await storedShot(1)).clipRequests).toBeUndefined();
  // (The notice fades in: look at it when it has settled.)
  await page.waitForTimeout(800);
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);
  await shot("canvas-clip-no-llm.png");
  // The same stop in the other languages: the sentence and the link are theirs.
  const want: Record<string, { text: string; link: string }> = {
    en: {
      text: "A language model is needed to prepare the clip prompts",
      link: "Add a language model",
    },
    vi: {
      text: "Cần một mô hình ngôn ngữ để chuẩn bị prompt",
      link: "Thêm mô hình ngôn ngữ",
    },
    ja: {
      text: "プロンプトを準備する言語モデルが必要です",
      link: "言語モデルを追加する",
    },
    ko: {
      text: "프롬프트를 준비할 언어 모델이 필요합니다",
      link: "언어 모델 추가하기",
    },
  };
  const clipsButton: Record<string, string> = {
    en: "Make a clip",
    vi: "Tạo clip",
    ja: "クリップを作る",
    ko: "클립 만들기",
  };
  for (const [lang, w] of Object.entries(want)) {
    await go("SetInterfaceLanguage", lang);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(shotCards().first()).toBeVisible();
    await clipsTab().click();
    await first.getByRole("button", { name: clipsButton[lang] }).click();
    await expect(page.getByText(w.text)).toBeVisible();
    await expect(page.getByRole("button", { name: w.link })).toBeVisible();
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  // The way to the language model settings is one click away.
  await expect(shotCards().first()).toBeVisible();
  await clipsTab().click();
  await first.getByRole("button", { name: "生成片段" }).click();
  await page.getByRole("button", { name: "去添加语言模型" }).click();
  await expect(page).toHaveURL(/#\/settings\?tab=llm$/);
  await openEditor();
  // The notice stays until it is closed: close it so it does not cover the next tests.
  for (const close of await page
    .locator(".ant-notification-notice-close")
    .all())
    await close.click();
  await expect(page.locator(".ant-notification-notice")).toHaveCount(0);
  // Adding a language model is what that is for.
  await go("SaveConnection", {
    kind: "llm",
    name: "QA 语言模型",
    baseURL: `${root}/llm/v1`,
    model: "qa-llm",
    key: "qa-llm-key",
  });
  await expect(shotCards().first()).toBeVisible();
  // The card opens on its pictures again: back to the clips for the next tests.
  await clipsTab().click();
});

test("the confirmation names the clips, the seconds, the estimate and the resends; cancelling sends nothing", async () => {
  const first = shotCards().first();
  await first.getByRole("button", { name: "生成片段" }).click();
  const dialog = confirmDialog();
  // 4 seconds of narration + 1, at 0.064 yuan a second on the 768p line.
  await expect(dialog).toContainText("生成 1 个片段？");
  await expect(dialog).toContainText("共 5 秒");
  await expect(dialog).toContainText("QA 视频模型");
  await expect(dialog).toContainText("h3-enhanced-fast");
  await expect(dialog).toContainText("清晰度 768p");
  await expect(dialog).toContainText("估计 ¥0.32");
  await expect(dialog).toContainText("以视频模型实际计费为准");
  await expect(dialog).toContainText("最多 2 次，可能重复扣费");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(dialog).toBeHidden();
  expect(posts).toHaveLength(0);
  expect((await storedShot(1)).clipRequests).toBeUndefined();
});

test("for all shots: the shot without a picture is listed and skipped", async () => {
  // Shot 3 has no picture, so drawing is the next step and this is under 更多.
  await fromMore("为全部镜头生成片段");
  const dialog = confirmDialog();
  await expect(dialog).toContainText("生成 2 个片段？");
  await expect(dialog).toContainText("共 10 秒");
  await expect(dialog).toContainText("估计 ¥0.64");
  await expect(dialog).toContainText("镜头 3 还没有图，已跳过");
  await dialog.getByRole("button", { name: "取消" }).click();
  expect(posts).toHaveLength(0);
});

test("a clip is asked for after the request is saved on the shot, and waiting shows the time, not a percentage", async () => {
  holding = true;
  // The prompt is written first: the card says so, and nothing is sent meanwhile.
  const openPrompt = closeGate();
  const first = shotCards().first();
  await first.getByRole("button", { name: "生成片段" }).click();
  await confirmDialog().getByRole("button", { name: "生成" }).click();
  await expect(first).toContainText("正在准备提示词");
  await expect(first).toContainText("已等待");
  await expect(first).not.toContainText("%");
  await expect.poll(() => asked.length).toBe(1);
  await shot("canvas-clip-preparing.png");
  expect(posts).toHaveLength(0);
  // A clip being made has to land on its shot: the shot is not deleted, and the
  // script is not split again, meanwhile.
  await first.locator(".doc-head").click();
  await page.getByRole("button", { name: /删除所选/ }).click();
  await expect(
    page.getByText("还在生成片段，删除后这些片段会没有地方放"),
  ).toBeVisible();
  await expect(shotCards()).toHaveCount(3);
  await page.keyboard.press("Escape");
  await fromMore("重新拆镜头");
  await expect(page.getByText("请等片段出完再重新拆镜头")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // The same when a new 镜头节奏 or 镜头数 would split again (0.9.8): the reason,
  // no question, and the card keeps what it has.
  // Reaching the shot moved the canvas; bring the script card back into view.
  await panTo(scriptCard());
  await openAdjust(scriptCard());
  const pacing = scriptCard().locator(".doc-pace");
  await pacing.locator('[data-pace-option="compact"]').click();
  await expect(
    page.getByText("请等片段出完再重新拆镜头").first(),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(pacing.locator('[data-pace-option="moderate"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  openPrompt();
  await expect.poll(() => posts.length).toBe(1);
  const req = posts[0];
  expect(req.auth).toBe("Bearer qa-video-key");
  expect(req.body).toMatchObject({
    model: "h3-enhanced-fast",
    seconds: 5,
    resolution: "768p",
    ratio: "9:16",
    negative_prompt: "字幕, 文字, 标题, 水印, subtitles, captions, text",
  });
  expect(req.body).not.toHaveProperty("input_reference");
  expect(req.body).not.toHaveProperty("generate_audio");
  const prompt = String(req.body.prompt);
  // What the video model gets is what the language model wrote: six sections,
  // the narration word for word in <d>, the labels of the 参考图.
  expect(prompt.startsWith("subject_definitions:\n<Picture 1>")).toBe(true);
  expect(prompt).toContain("\n\nnon_diegetic_music:\nN/A");
  expect(prompt).toContain("prepared by the QA language model");
  expect(prompt).toContain("<d>[Chinese] 清晨的海边，风很轻。</d>");
  expect(prompt).not.toContain("二十多岁的女孩");
  // What the language model was given: the words of the canvas and the narration.
  expect(asked).toHaveLength(1);
  expect(asked[0]).toContain("二十多岁的女孩，白色毛衣，长发；暖色胶片感");
  expect(asked[0]).toContain("画面1：清晨的海边，镜头缓缓推进");
  expect(asked[0]).toContain("清晨的海边，风很轻。");
  expect(asked[0]).toContain(
    "scene description: 画面1：清晨的海边，镜头缓缓推进",
  );
  const refs = (
    req.body.extra as { reference_images: { url: string; role: string }[] }
  ).reference_images;
  expect(refs).toHaveLength(1);
  expect(refs[0].role).toBe("reference_image");
  expect(refs[0].url.startsWith("data:image/jpeg;base64,")).toBe(true);
  // The request is on the shot (that is how a restarted program finds it).
  await saved();
  const shot1 = await storedShot(1);
  expect(shot1.clipRequests).toHaveLength(1);
  // The picture the clip is drawn from is the shot's pick now (it had none).
  expect(shot1.chosen).toBe(shot1.candidates?.[0]);
  // The same shot cannot be asked again while it waits.
  await expect(first.getByRole("button", { name: "生成片段" })).toBeDisabled();
  await shot("canvas-clip-waiting.png");
});

test("the finished clip is downloaded and shown; nothing plays or loads until asked", async () => {
  holding = false;
  const first = shotCards().first();
  await expect(first.locator(".doc-clip-play")).toBeVisible({ timeout: 20000 });
  expect(contentCalls).toHaveLength(1);
  await expect(first.locator("video")).toHaveCount(0);
  // Its box shows the shot's picked picture before the press, under the button
  // that keeps its name.
  const poster = first.locator(".doc-clip-main .doc-poster img");
  const picked = (await storedShot(1)).chosen!;
  await expect(poster).toHaveAttribute("src", new RegExp(picked));
  await expect(poster).toHaveCSS("object-fit", "cover");
  await expect(first.locator(".doc-clip-play")).toHaveAccessibleName(
    "播放片段 1",
  );
  await expect(first.getByRole("button", { name: "生成片段" })).toHaveCount(0);
  await expect(first.getByRole("button", { name: "再生成一个" })).toBeEnabled();
  await saved();
  const shot1 = await storedShot(1);
  expect(shot1.clips).toHaveLength(1);
  expect(shot1.clipRequests).toBeUndefined();
  // The file is served by address with ranges.
  const res = await page.evaluate(async (id) => {
    const r = await fetch(`/media/clip/${id}`, {
      headers: { Range: "bytes=0-99" },
    });
    return {
      status: r.status,
      type: r.headers.get("content-type"),
      length: (await r.arrayBuffer()).byteLength,
    };
  }, shot1.clips![0]);
  expect(res).toEqual({ status: 206, type: "video/mp4", length: 100 });
  // Playing it: one click, then a real player that can seek.
  await first.locator(".doc-clip-play").click();
  const video = first.locator("video");
  await expect(video).toHaveCount(1);
  await expect(video).toHaveAttribute("aria-label", "片段 1 的播放器");
  // The keyboard follows the button that was pressed into the player.
  await expect(video).toBeFocused();
  await expect(first.locator(".doc-poster")).toHaveCount(0);
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.duration), {
      timeout: 10000,
    })
    .toBeGreaterThan(1);
  const seek = await video.evaluate(
    (v: HTMLVideoElement) =>
      new Promise<number>((resolve) => {
        v.pause();
        v.onseeked = () => resolve(v.currentTime);
        v.currentTime = 1;
      }),
  );
  expect(seek).toBeCloseTo(1, 0);
  await video.evaluate((v: HTMLVideoElement) => v.pause());
});

test("the keys of the player are the player's, not the canvas's", async () => {
  const first = shotCards().first();
  const video = first.locator("video");
  await video.focus();
  const count = (await stored()).cards.length;
  await page.keyboard.press("Space");
  await page.keyboard.press("Delete");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".canvas-stage")).not.toHaveClass(/is-space/);
  expect((await stored()).cards).toHaveLength(count);
  await video.evaluate((v: HTMLVideoElement) => v.pause());
});

test("a second clip on another shot; playing one stops the other", async () => {
  const second = shotCards().nth(1);
  await clipsTab(second).click();
  await second.getByRole("button", { name: "生成片段" }).click();
  await confirmDialog().getByRole("button", { name: "生成" }).click();
  await expect(second.locator(".doc-clip-play")).toBeVisible({
    timeout: 20000,
  });
  await second.locator(".doc-clip-play").click();
  await expect(second.locator("video")).toHaveCount(1);
  await expect
    .poll(() =>
      second.locator("video").evaluate((v: HTMLVideoElement) => !v.paused),
    )
    .toBe(true);
  await shotCards()
    .first()
    .locator("video")
    .evaluate((v: HTMLVideoElement) => v.play());
  await expect
    .poll(() =>
      second.locator("video").evaluate((v: HTMLVideoElement) => v.paused),
    )
    .toBe(true);
  expect(
    await shotCards()
      .first()
      .locator("video")
      .evaluate((v: HTMLVideoElement) => v.paused),
  ).toBe(false);
  await shotCards()
    .first()
    .locator("video")
    .evaluate((v: HTMLVideoElement) => v.pause());
});

test("a result that cannot be learned is sent again by itself, and the card says so", async () => {
  const first = shotCards().first();
  // The next request loses its connection once; the resend goes through.
  const before = posts.length;
  holding = true;
  postMode = (n) => (n === before ? "drop" : "");
  await first.getByRole("button", { name: "再生成一个" }).click();
  await expect(confirmDialog()).toContainText("最多 2 次，可能重复扣费");
  await confirmDialog().getByRole("button", { name: "生成" }).click();
  await expect(first).toContainText(
    "结果未知，已自动重发第 1 次，可能重复扣费",
    {
      timeout: 20000,
    },
  );
  // The resend waits (the real wait is a minute): nothing goes out at once.
  await page.waitForTimeout(600);
  expect(posts.length).toBe(before + 1);
  await expect.poll(() => posts.length).toBe(before + 2);
  await shot("canvas-clip-resent.png");
  holding = false;
  postMode = () => "";
  await expect(first.locator(".doc-clip-chip")).toHaveCount(2, {
    timeout: 20000,
  });
  await saved();
  const shot1 = await storedShot(1);
  expect(shot1.clips).toHaveLength(2);
  // Both sends are in the log, as they were.
  const logs = await go<{ items: { message: string }[] }>(
    "ListLogs",
    "",
    "video",
    "",
    0,
    100,
  );
  const text = logs.items.map((l) => l.message).join("\n");
  expect(text).toContain("已自动重发第 1 次，可能重复扣费");
  expect(text).not.toContain("qa-video-key");
  expect(text).not.toContain("signed.example");
});

test("a clip is chosen, kept in one undo step, and still chosen after the canvas is opened again", async () => {
  const first = shotCards().first();
  const chips = first.locator(".doc-clip-chip");
  // The newest is shown until one is chosen.
  await expect(chips.nth(1)).toHaveAttribute("aria-pressed", "true");
  await chips.nth(0).click();
  await expect(chips.nth(0)).toHaveAttribute("aria-pressed", "true");
  await expect(chips.nth(0)).toHaveAccessibleName(/片段 1, 已挑中/);
  await saved();
  const stored1 = await storedShot(1);
  expect(stored1.chosenClip).toBe(stored1.clips![0]);
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(chips.nth(1)).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "重做" }).click();
  await expect(chips.nth(0)).toHaveAttribute("aria-pressed", "true");
  await saved();
  await openEditor();
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(shotCards()).toHaveCount(3);
  await expect(clipsTab()).toContainText("片段 (2)");
  await clipsTab().click();
  await expect(first.locator(".doc-clip-chip").nth(0)).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(first.locator("video")).toHaveCount(0);
});

test("the last frame becomes a reference image of the next shot in one undo step", async () => {
  const first = shotCards().first();
  const cardsBefore = (await stored()).cards.length;
  await first.getByRole("button", { name: "截帧" }).click();
  await page.getByRole("menuitem", { name: "截最后一帧" }).click();
  await expect(page.locator(".canvas-card:not(.is-doc)")).toHaveCount(1, {
    timeout: 20000,
  });
  await saved();
  const doc = await stored();
  expect(doc.cards).toHaveLength(cardsBefore + 1);
  const image = doc.cards.find((c) => c.kind === "image")!;
  const second = doc.cards.find((c) => c.kind === "shot" && c.order === 2)!;
  expect(doc.links).toEqual([
    expect.objectContaining({
      from: image.id,
      to: second.id,
      role: "reference",
    }),
  ]);
  // The picture is an asset of the canvas's project (a JPEG of the clip's size).
  const asset = await go<{
    projectID: string;
    width: number;
    height: number;
    name: string;
  }>("GetExportAsset", image.assetID);
  const canvas = await go<{ projectID: string }>("GetCanvas", canvasID);
  expect(asset.projectID).toBe(canvas.projectID);
  expect(asset.width).toBe(144);
  expect(asset.height).toBe(256);
  expect(asset.name).toMatch(/\.jpg$/);
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(page.locator(".canvas-card:not(.is-doc)")).toHaveCount(0);
  await saved();
  expect((await stored()).links).toHaveLength(0);
  await page.getByRole("button", { name: "重做" }).click();
  await expect(page.locator(".canvas-card:not(.is-doc)")).toHaveCount(1);
  await saved();
  // The last shot has no clip yet.
  const last = shotCards().nth(2);
  await clipsTab(last).click();
  await expect(last.getByRole("button", { name: "截帧" })).toBeDisabled();
  // The next clip of shot 2 takes the picture along as a reference.
  const second2 = shotCards().nth(1);
  const before = posts.length;
  await second2.getByRole("button", { name: "再生成一个" }).click();
  await confirmDialog().getByRole("button", { name: "生成" }).click();
  await expect.poll(() => posts.length).toBe(before + 1);
  const refs = (posts[before].body.extra as { reference_images: unknown[] })
    .reference_images;
  expect(refs).toHaveLength(2); // its own picture, then the last frame
  await expect(second2.locator(".doc-clip-chip")).toHaveCount(2, {
    timeout: 20000,
  });
});

test("three-mode frame capture: first frame, current frame with disabled hint, and independent cards", async () => {
  const first = shotCards().first();
  const linksBefore = (await stored()).links.length;
  const nonDocBefore = await page.locator(".canvas-card:not(.is-doc)").count();

  // Player not expanded yet: "截当前画面" is disabled with hint.
  await first.getByRole("button", { name: "截帧" }).click();
  const currentDisabled = page.getByRole("menuitem", { name: /截当前画面/ });
  await expect(currentDisabled).toBeVisible();
  await expect(currentDisabled).toHaveAttribute("aria-disabled", "true");
  await expect(currentDisabled).toContainText("先点开片段并暂停到想要的画面");

  // Capture first frame: creates an independent image card with no new link, undoable in one step.
  await page.getByRole("menuitem", { name: "截首帧" }).click();
  await expect(page.locator(".canvas-card:not(.is-doc)")).toHaveCount(
    nonDocBefore + 1,
    { timeout: 20000 },
  );
  await saved();
  const docAfterFirst = await stored();
  expect(docAfterFirst.links).toHaveLength(linksBefore);
  const firstFrameCard = docAfterFirst.cards
    .filter((c) => c.kind === "image")
    .at(-1)!;
  const firstAsset = await go<{ name: string }>(
    "GetExportAsset",
    firstFrameCard.assetID,
  );
  expect(firstAsset.name).toContain("首帧");
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(page.locator(".canvas-card:not(.is-doc)")).toHaveCount(
    nonDocBefore,
  );
  await saved();

  // Expand player, wait for decoded frame, pause, and capture current frame.
  await first.getByRole("button", { name: /播放片段/ }).click();
  const video = first.locator("video");
  await expect(video).toBeVisible();
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState))
    .toBeGreaterThanOrEqual(2);
  await video.evaluate((v: HTMLVideoElement) => v.pause());

  await first.getByRole("button", { name: "截帧" }).click();
  const currentEnabled = page.getByRole("menuitem", { name: "截当前画面" });
  await expect(currentEnabled).not.toHaveAttribute("aria-disabled", "true");
  await currentEnabled.click();
  await expect(page.locator(".canvas-card:not(.is-doc)")).toHaveCount(
    nonDocBefore + 1,
    { timeout: 20000 },
  );
  await saved();
  const docAfterCurrent = await stored();
  expect(docAfterCurrent.links).toHaveLength(linksBefore);
  const currentFrameCard = docAfterCurrent.cards
    .filter((c) => c.kind === "image")
    .at(-1)!;
  const currentAsset = await go<{ name: string }>(
    "GetExportAsset",
    currentFrameCard.assetID,
  );
  expect(currentAsset.name).toContain("画面");
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(page.locator(".canvas-card:not(.is-doc)")).toHaveCount(
    nonDocBefore,
  );
  await saved();
});

test("a refused request is shown with its reason and can be retried after a new confirmation", async () => {
  const second = shotCards().nth(1);
  const before = posts.length;
  // A 400 is a clear refusal: nothing is sent again by itself.
  refuseNext = true;
  await second.getByRole("button", { name: "再生成一个" }).click();
  await confirmDialog().getByRole("button", { name: "生成" }).click();
  await expect(second).toContainText("片段生成失败", { timeout: 20000 });
  await expect(second).toContainText("qa refused prompt");
  await expect(second).toContainText("400");
  await page.waitForTimeout(1200);
  expect(posts.length).toBe(before + 1);
  // Retrying asks again first.
  await second.getByRole("button", { name: "重试" }).click();
  await expect(confirmDialog()).toContainText("生成 1 个片段？");
  await confirmDialog().getByRole("button", { name: "生成" }).click();
  await expect.poll(() => posts.length).toBe(before + 2);
  await expect(second.locator(".doc-clip-chip")).toHaveCount(3, {
    timeout: 20000,
  });
  await expect(second).not.toContainText("片段生成失败");
  await saved();
  // A failure can also be dismissed.
  refuseNext = true;
  await second.getByRole("button", { name: "再生成一个" }).click();
  await confirmDialog().getByRole("button", { name: "生成" }).click();
  await expect(second).toContainText("片段生成失败", { timeout: 20000 });
  await second.getByRole("button", { name: "忽略" }).click();
  await expect(second).not.toContainText("片段生成失败");
  await saved();
  expect((await storedShot(2)).clipRequests).toBeUndefined();
});

test("a prompt that cannot be prepared fails the clip with the reason, costs nothing and is retried", async () => {
  // Another sentence in the scene description: the prompt of an earlier clip of
  // this shot cannot be used, so the language model is asked.
  const doc = await stored();
  await go("SaveCanvas", {
    ...doc,
    cards: doc.cards.map((c) =>
      c.kind === "shot" && c.order === 2
        ? { ...c, visual: `${c.visual}，海风吹起她的头发` }
        : c,
    ),
  });
  await openEditor();
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  const second = shotCards().nth(1);
  const clips = (await storedShot(2)).clips!.length;
  const before = { posts: posts.length, asked: asked.length };
  // The language model answers badly twice: the program does not settle for it.
  llmMode = "bad";
  await second.getByRole("button", { name: "再生成一个" }).click();
  await confirmDialog().getByRole("button", { name: "生成" }).click();
  await expect(second).toContainText("片段生成失败", { timeout: 20000 });
  await expect(second).toContainText("提示词准备失败");
  await expect(second).toContainText("non_diegetic_music");
  // One more question with the problem, and no request to the video service.
  expect(asked.length).toBe(before.asked + 2);
  expect(asked[asked.length - 1]).toContain(
    "Your previous reply could not be used",
  );
  await page.waitForTimeout(800);
  expect(posts.length).toBe(before.posts);
  const failed = await go<{ items: { message: string }[] }>(
    "ListLogs",
    "",
    "video",
    "",
    0,
    100,
  );
  expect(failed.items.map((l) => l.message).join("\n")).toContain(
    "提示词准备失败",
  );
  // Retrying asks again (nothing was written), and then goes through.
  llmMode = "ok";
  await second.getByRole("button", { name: "重试" }).click();
  await expect(confirmDialog()).toContainText("生成 1 个片段？");
  await confirmDialog().getByRole("button", { name: "生成" }).click();
  await expect(second.locator(".doc-clip-chip")).toHaveCount(clips + 1, {
    timeout: 20000,
  });
  expect(posts.length).toBe(before.posts + 1);
  expect(asked.length).toBe(before.asked + 3);
  await expect(second).not.toContainText("片段生成失败");
  // The same input again: the prompt that was written is used again, the model is not asked.
  const askedNow = asked.length;
  await second.getByRole("button", { name: "再生成一个" }).click();
  await confirmDialog().getByRole("button", { name: "生成" }).click();
  await expect(second.locator(".doc-clip-chip")).toHaveCount(clips + 2, {
    timeout: 20000,
  });
  expect(asked.length).toBe(askedNow);
  expect(String(posts[posts.length - 1].body.prompt)).toBe(
    String(posts[posts.length - 2].body.prompt),
  );
  await saved();
});

test("the card that is preparing its prompt in both appearances and the five languages", async () => {
  // A new sentence in the scene description, so the prompt has to be written (the
  // one of an earlier clip of this shot is used again otherwise, and at once).
  const doc = await stored();
  await go("SaveCanvas", {
    ...doc,
    cards: doc.cards.map((c) =>
      c.kind === "shot" && c.order === 1
        ? { ...c, visual: `${c.visual}，浪花轻轻拍岸` }
        : c,
    ),
  });
  await openEditor();
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  const first = shotCards().first();
  await clipsTab(first).click();
  const open = closeGate();
  const chips = await first.locator(".doc-clip-chip").count();
  await first.getByRole("button", { name: "再生成一个" }).click();
  await confirmDialog().getByRole("button", { name: "生成" }).click();
  await expect(first).toContainText("正在准备提示词");
  await saved();
  const axe = async (label: string) => {
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(results.violations, label).toEqual([]);
  };
  const reopen = async () => {
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(shotCards().first()).toBeVisible();
    await clipsTab().click();
  };
  for (const mode of ["dark", "light"]) {
    await go("SetAppearance", mode);
    await reopen();
    await expect(first).toContainText("正在准备提示词");
    await page.waitForTimeout(300);
    await shot(`canvas-clip-preparing-${mode}.png`);
    await axe(mode);
  }
  await go("SetAppearance", "dark");
  const want: Record<string, string> = {
    en: "Preparing the prompt",
    vi: "Đang chuẩn bị prompt",
    ja: "プロンプトを準備中",
    ko: "프롬프트를 준비하는 중",
  };
  for (const [lang, text] of Object.entries(want)) {
    await go("SetInterfaceLanguage", lang);
    await reopen();
    await expect(first).toContainText(text);
    expect(await first.innerText(), lang).not.toMatch(/canvas\.|\{[a-z]+\}/);
    await shot(`canvas-clip-preparing-${lang}.png`);
    await axe(lang);
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "dark");
  await reopen();
  // The prompt arrives: the clip is made and put on the shot.
  open();
  await expect(first.locator(".doc-clip-chip")).toHaveCount(chips + 1, {
    timeout: 20000,
  });
  await expect(first).not.toContainText("正在准备提示词");
});

test("both appearances and the five languages, with the accessibility check", async () => {
  // The first two shots at full size, on the clips side.
  const now = await stored();
  await go("SaveCanvas", { ...now, viewport: { x: 28, y: 24, k: 1 } });
  await openEditor();
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  for (const mode of ["dark", "light"]) {
    await go("SetAppearance", mode);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(shotCards().first()).toBeVisible();
    await clipsTab().click();
    await expect(clipsTab()).toHaveAttribute("aria-pressed", "true");
    await page.waitForTimeout(400);
    await shot(`canvas-clips-${mode}.png`);
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(results.violations, mode).toEqual([]);
  }
  await go("SetAppearance", "dark");
  const want: Record<string, { clips: string; make: string; capture: string }> =
    {
      en: {
        clips: "Clips",
        make: "Make another",
        capture: "Capture frame",
      },
      vi: {
        clips: "Clip",
        make: "Tạo thêm một clip",
        capture: "Chụp khung hình",
      },
      ja: {
        clips: "クリップ",
        make: "もう 1 つ作る",
        capture: "フレーム切り出し",
      },
      ko: {
        clips: "클립",
        make: "하나 더 만들기",
        capture: "프레임 캡처",
      },
    };
  const han = /[一-鿿]/;
  for (const [lang, w] of Object.entries(want)) {
    await go("SetInterfaceLanguage", lang);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(shotCards().first()).toBeVisible();
    await clipsTab().click();
    await expect(clipsTab()).toContainText(w.clips);
    await expect(
      shotCards().first().getByRole("button", { name: w.make }),
    ).toBeVisible();
    const capBtn = shotCards().first().getByRole("button", { name: w.capture });
    await expect(capBtn).toBeVisible();
    await capBtn.click();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    const menuText = await menu.innerText();
    expect(menuText).not.toMatch(/canvas\.|\{[a-z]+\}/);
    if (lang !== "ja") expect(menuText, lang).not.toMatch(han);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    const chrome = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          ".canvas-toolbar *, .canvas-status *, .doc-head *, .doc-label *, .doc-foot *, .doc-clip-play, .doc-clip-chip",
        ),
      ]
        // (Over a picture the play button holds its words in a child: it is
        // still read, with its name.)
        .filter((e) => e.children.length === 0 || e.matches(".doc-clip-play"))
        .map(
          (e) => (e.textContent ?? "") + (e.getAttribute("aria-label") ?? ""),
        )
        .join(" "),
    );
    if (lang !== "ja") expect(chrome, lang).not.toMatch(han);
    const text = await page.locator(".canvas-editor").innerText();
    expect(text).not.toMatch(/canvas\.|\{[a-z]+\}/);
    // The confirmation in this language.
    await shotCards().first().getByRole("button", { name: w.make }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    expect(await dialog.innerText(), lang).not.toMatch(/canvas\.|\{[a-z]+\}/);
    // (The name of the video service is the customer's own.)
    if (lang !== "ja")
      expect(
        (await dialog.innerText()).replace("QA 视频模型", ""),
        lang,
      ).not.toMatch(han);
    await shot(`canvas-clips-${lang}.png`);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(results.violations, lang).toEqual([]);
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "dark");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
});

test("a clip's picture, dark or light, behind the button: both appearances pass the accessibility check, and the keyboard's ring shows", async () => {
  const before = await stored();
  // A black and a white picture for the first two shots, which have clips.
  const made = await page.evaluate(async () => {
    const ids: string[] = [];
    for (const colour of ["#000000", "#ffffff"]) {
      const c = new OffscreenCanvas(270, 480);
      const g = c.getContext("2d")!;
      g.fillStyle = colour;
      g.fillRect(0, 0, 270, 480);
      const blob = await c.convertToBlob({ type: "image/png" });
      const b64: string = await new Promise((r) => {
        const fr = new FileReader();
        fr.onload = () => r(String(fr.result).split(",")[1]);
        fr.readAsDataURL(blob);
      });
      const asset = await window.go!.main!.App!.ImportImage(
        `poster${colour}.png`,
        b64,
      );
      ids.push((asset as { id: string }).id);
    }
    return ids;
  });
  await go("SaveCanvas", {
    ...before,
    cards: before.cards.map((c) =>
      c.kind === "shot" && c.order <= 2
        ? { ...c, candidates: [made[c.order - 1]], chosen: made[c.order - 1] }
        : c,
    ),
    viewport: { x: 28, y: 24, k: 1 },
  });
  await openEditor();
  for (const mode of ["light", "dark"]) {
    await go("SetAppearance", mode);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    for (const i of [0, 1]) {
      const card = shotCards().nth(i);
      await clipsTab(card).click();
      await expect(card.locator(".doc-poster img")).toHaveAttribute(
        "src",
        new RegExp(made[i]),
      );
    }
    // (By keyboard, so that the ring is drawn.)
    const play = shotCards().nth(1).locator(".doc-clip-play");
    await play.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(play).toBeFocused();
    await expect(play).toHaveCSS("outline-style", "solid");
    await expect(play).toHaveCSS("outline-offset", "-4px");
    await page.waitForTimeout(400);
    if (process.env.IW_SHOT_DIR)
      for (const i of [0, 1])
        await shotCards()
          .nth(i)
          .screenshot({
            path: path.join(
              process.env.IW_SHOT_DIR,
              `clip-${i ? "light" : "dark"}-picture-${mode}.png`,
            ),
          });
    const r = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(r.violations, mode).toEqual([]);
  }
  await go("SetAppearance", "dark");
  const after = await stored();
  await go("SaveCanvas", { ...before, revision: after.revision });
  await openEditor();
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
});

test("leaving the canvas while a clip is made keeps it: it is found again and put on the shot", async () => {
  holding = true;
  await openEditor();
  const third = shotCards().nth(2);
  // Give the third shot a picture so it can have a clip.
  const asset = await go<{ id: string }>("ImportImage", "镜头三.png", fixture);
  const doc = await stored();
  await go("SaveCanvas", {
    ...doc,
    cards: doc.cards.map((c) =>
      c.kind === "shot" && c.order === 3 ? { ...c, candidates: [asset.id] } : c,
    ),
  });
  await openEditor();
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  // Asked for all shots at once: every card turns to its clips.
  await expect(clipsTab(third)).toHaveAttribute("aria-pressed", "false");
  await scriptCard()
    .getByRole("button", { name: "为全部镜头生成片段" })
    .click();
  await expect(confirmDialog()).toContainText("生成 3 个片段？");
  await confirmDialog().getByRole("button", { name: "生成" }).click();
  await expect(clipsTab(third)).toHaveAttribute("aria-pressed", "true");
  await expect(third).toContainText("已等待");
  await saved();
  // Away to the list and back: the request is on the shot and is looked up again.
  await page.goto("http://wails.localhost/#/canvas");
  holding = false;
  await page.waitForTimeout(1500);
  await openEditor();
  await expect(clipsTab(shotCards().nth(2))).toContainText("片段 (1)", {
    timeout: 20000,
  });
  await saved();
  expect((await storedShot(3)).clips).toHaveLength(1);
  expect((await storedShot(3)).clipRequests).toBeUndefined();

  // The last shot (with no next shot) can still capture frames as independent image cards.
  const thirdShot = shotCards().nth(2);
  const linksBefore = (await stored()).links.length;
  const nonDocBefore = await page.locator(".canvas-card:not(.is-doc)").count();
  await expect(thirdShot.getByRole("button", { name: "截帧" })).toBeEnabled();
  await thirdShot.getByRole("button", { name: "截帧" }).click();
  await page.getByRole("menuitem", { name: "截最后一帧" }).click();
  await expect(page.locator(".canvas-card:not(.is-doc)")).toHaveCount(
    nonDocBefore + 1,
    { timeout: 20000 },
  );
  await saved();
  expect((await stored()).links).toHaveLength(linksBefore);
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(page.locator(".canvas-card:not(.is-doc)")).toHaveCount(
    nonDocBefore,
  );
  await saved();
});

test("no errors or warnings were logged while all of this was used", async () => {
  expect(problems).toEqual([]);
});
