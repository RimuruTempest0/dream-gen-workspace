// 画布 (0.9.2) desktop QA: the 视频模型 and the 片段. The video model is added on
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
import AxeBuilder from "@axe-core/playwright";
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
  expect(page.locator(".canvas-status")).toHaveText("已保存", {
    timeout: 8000,
  });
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
  await page.screenshot({ path: path.join(docs, name) });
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
  await expect(
    first.getByRole("button", { name: "截最后一帧" }),
  ).toBeDisabled();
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
  const first = shotCards().first();
  await first.getByRole("button", { name: "生成片段" }).click();
  await confirmDialog().getByRole("button", { name: "生成" }).click();
  await expect(first).toContainText("已等待");
  await expect(first).not.toContainText("%");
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
  // MiniMax's H3 full-reference form: six sections, the 参考图 as <Picture 1>.
  expect(prompt.startsWith("subject_definitions:\n<Picture 1>")).toBe(true);
  expect(prompt).toContain("\n\nnon_diegetic_music:\nN/A");
  expect(prompt).toContain("二十多岁的女孩，白色毛衣，长发；暖色胶片感");
  expect(prompt).toContain("画面1：清晨的海边，镜头缓缓推进");
  expect(prompt).toContain(
    "female narrator speaking standard Mandarin with a clear, steady voice (S1) says in an off-screen voiceover: <d>[Chinese] 清晨的海边，风很轻。</d>",
  );
  expect(prompt).toContain(
    "No subtitles, captions, titles, watermarks or any other text appear anywhere on screen.",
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
  await first.getByRole("button", { name: "截最后一帧" }).click();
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
  // The last shot has no next one.
  const last = shotCards().nth(2);
  await clipsTab(last).click();
  await expect(last.getByRole("button", { name: "截最后一帧" })).toBeDisabled();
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
  const want: Record<string, { clips: string; make: string }> = {
    en: { clips: "Clips", make: "Make another" },
    vi: { clips: "Clip", make: "Tạo thêm một clip" },
    ja: { clips: "クリップ", make: "もう 1 つ作る" },
    ko: { clips: "클립", make: "하나 더 만들기" },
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
    const chrome = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          ".canvas-bar-actions *, .canvas-status *, .doc-head *, .doc-label *, .doc-foot *, .doc-clip-play, .doc-clip-chip",
        ),
      ]
        .filter((e) => e.children.length === 0)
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
});

test("no errors or warnings were logged while all of this was used", async () => {
  expect(problems).toEqual([]);
});
