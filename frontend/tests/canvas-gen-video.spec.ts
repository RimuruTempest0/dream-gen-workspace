// 画布 desktop QA (0.9.18): the 视频卡片, against a fake 视频模型 (a tiny real
// mp4), with the program's real plan, request and states. The cost line, the
// confirmation, one request per confirmation, what the service is sent (the
// words with the linked 文字稿, the pictures in the order of the links, seconds,
// ratio), the video on the card, the switcher, saving it, a card that cannot be
// deleted while it waits, a refusal, a result that cannot be learned, and a
// download that failed and is fetched again without paying. No 语言模型 is set up:
// none is needed. Nothing real is called and nothing is billed.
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
import os from "node:os";
import path from "node:path";

test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const shots = process.env.CANVAS_SHOTS;
const clipBytes = fs.readFileSync(
  path.resolve(import.meta.dirname, "clip.mp4"),
);
let browser: Browser, page: Page, server: http.Server;
let canvasID = "";
let assets: { id: string }[] = [];
const problems: string[] = [];

// ---- the fake video service ----
type Post = { auth: string; body: Record<string, any> };
const posts: Post[] = [];
/** How a POST is answered: accepted, refused with a 400, or cut off. */
let postMode: "ok" | "refuse" | "drop" = "ok";
/** Tasks stay unfinished while true. */
let holding = false;
/** The status a download is answered with (404: it fails and is not retried). */
let contentStatus = 200;

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
async function shot(name: string) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(shots, `gen-video-${name}.png`) });
}

type StoredCard = {
  id: string;
  kind: string;
  h: number;
  w: number;
  seconds?: number;
  ratio?: string;
  clips?: string[];
  chosenClip?: string;
  clipRequests?: string[];
};
const stored = async (id = "v") =>
  (await go<{ cards: StoredCard[] }>("GetCanvas", canvasID)).cards.find(
    (c) => c.id === id,
  )!;
const saved = () =>
  expect(page.locator(".canvas-status")).toHaveAttribute(
    "data-save-state",
    "saved",
    {
      timeout: 8000,
    },
  );
const stage = () => page.locator(".canvas-stage");
const cards = () => page.locator(".canvas-card");
const card = (id = "v") => page.locator(`[data-card="${id}"]`);
const composer = () => page.locator(".canvas-composer");
const cost = () => composer().locator("[data-gen-cost]");
const send = () => composer().locator(".canvas-composer-send");
const bar = () => page.locator(".canvas-selection-bar");
const notice = () => page.locator(".ant-notification-notice");
const confirm = () => page.locator(".ant-modal-confirm");
const confirmOk = () =>
  confirm().locator(".ant-modal-confirm-btns .ant-btn-primary");

async function closeNotices() {
  for (const close of await page
    .locator(".ant-notification-notice-close")
    .all())
    await close.click().catch(() => {});
  await expect(notice()).toHaveCount(0);
}

/** The canvas with these cards and links, opened afresh. */
async function reset(
  list: unknown[],
  links: { from: string; to: string }[] = [],
) {
  await page.goto("http://wails.localhost/#/canvas");
  await expect(stage()).toHaveCount(0);
  await page.waitForTimeout(300);
  const base = await go<Record<string, unknown>>("GetCanvas", canvasID);
  await go("SaveCanvas", {
    ...base,
    generations: [],
    links: links.map((l, i) => ({ id: `l${i}`, role: "input", ...l })),
    viewport: { x: 40, y: 70, k: 1 },
    cards: list,
  });
  await open();
  await expect(cards()).toHaveCount(list.length);
}
async function open() {
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(stage()).toBeVisible();
}
/** Selects one card by a press on its title row. */
async function pick(id = "v") {
  await card(id).click({ position: { x: 14, y: 10 } });
  await expect(card(id)).toHaveClass(/is-selected/);
}
const video = (more: object = {}) => ({
  id: "v",
  kind: "videogen",
  x: 300,
  y: 0,
  w: 320,
  h: 300,
  prompt: "镜头慢慢推近 @1",
  ...more,
});
/** Send and the person's own press on the confirmation. */
async function sendAndConfirm() {
  await expect(send()).not.toHaveAttribute("aria-disabled", "true");
  await send().click();
  await confirmOk().click();
  await expect(confirm()).toHaveCount(0);
}
/** The middle pixel of a picture sent as a data: address. */
const pixel = (url: string) =>
  page.evaluate(async (url) => {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = new OffscreenCanvas(img.width, img.height);
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0);
    return [...g.getImageData(img.width / 2, img.height / 2, 1, 1).data];
  }, url);

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const reply = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      const rest = (req.url ?? "").replace(/^\/vid\/v1/, "");
      if (rest === "/models")
        return reply(200, { data: [{ id: "h3-enhanced-fast" }] });
      if (rest === "/videos" && req.method === "POST") {
        posts.push({
          auth: String(req.headers.authorization ?? ""),
          body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
        });
        if (postMode === "refuse")
          return reply(400, { error: { message: "qa refused prompt" } });
        if (postMode === "drop") return void req.socket.destroy();
        return reply(200, { id: `vid_${posts.length}`, status: "queued" });
      }
      if (rest.endsWith("/content")) {
        if (contentStatus !== 200) return reply(contentStatus, {});
        res.writeHead(200, { "content-type": "video/mp4" });
        return void res.end(clipBytes);
      }
      if (rest.startsWith("/videos/"))
        return reply(200, {
          id: rest.slice("/videos/".length),
          status: holding ? "processing" : "completed",
        });
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const root = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts()[0].pages()[0];
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("ResetDesktopQA");
  await go("SetOnboardingQA", "auto-off", 0, []);
  await go("SetQAVideoTimes", 300, 300, 1500);
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "light");
  await page.goto("http://wails.localhost/");
  await page.waitForFunction(() => !!window.go?.main?.App);
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("console", (m) => {
    if (m.text().startsWith("You are trying to use a blocker on a POP")) return;
    if (m.type() === "error" || m.type() === "warning") problems.push(m.text());
  });
  await go("SaveConnection", {
    kind: "video",
    name: "QA 视频模型",
    baseURL: `${root}/vid/v1`,
    model: "h3-enhanced-fast",
    key: "qa-video-key",
  });
  // A red picture and a blue one, to tell the order they are sent in.
  assets = await page.evaluate(async () => {
    const out: { id: string }[] = [];
    for (const [name, colour] of [
      ["red", "#d01010"],
      ["blue", "#1010d0"],
    ]) {
      const c = new OffscreenCanvas(400, 300);
      const g = c.getContext("2d")!;
      g.fillStyle = colour;
      g.fillRect(0, 0, 400, 300);
      const blob = await c.convertToBlob({ type: "image/png" });
      const b64: string = await new Promise((r) => {
        const fr = new FileReader();
        fr.onload = () => r(String(fr.result).split(",")[1]);
        fr.readAsDataURL(blob);
      });
      const asset = await window.go!.main!.App!.ImportImage(`${name}.png`, b64);
      out.push({ id: (asset as { id: string }).id });
    }
    return out;
  });
  canvasID = (await go<{ id: string }>("CreateCanvas", "视频卡片 QA")).id;
});

test.afterAll(async () => {
  await page.goto("http://wails.localhost/").catch(() => {});
  await go("DeleteCanvas", canvasID).catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await go("ResetDesktopQA").catch(() => {});
  await page.reload().catch(() => {});
  await browser?.close();
  server?.closeAllConnections?.();
  await new Promise<void>((r) => server?.close(() => r()));
  expect(problems).toEqual([]);
});

test("the cost line and the confirmation say what goes out; one confirmation, one request", async () => {
  await reset(
    [
      {
        id: "i1",
        kind: "image",
        x: 0,
        y: 0,
        w: 160,
        h: 120,
        assetID: assets[0].id,
      },
      {
        id: "i2",
        kind: "image",
        x: 0,
        y: 140,
        w: 160,
        h: 120,
        assetID: assets[1].id,
      },
      {
        id: "s",
        kind: "script",
        x: 0,
        y: 280,
        w: 240,
        h: 283,
        text: "清晨的海边。",
      },
      video(),
    ],
    // The blue picture is 参考 1 although its card comes second.
    [
      { from: "i2", to: "v" },
      { from: "s", to: "v" },
      { from: "i1", to: "v" },
    ],
  );
  await pick();
  await expect(cost()).toHaveText("约 ¥0.32");
  await expect(composer().locator(".canvas-composer-line")).toHaveText(
    "h3-enhanced-fast · 768p",
  );
  await composer().locator(".canvas-composer-count").click();
  await page.getByTitle("8 秒").click();
  await expect(cost()).toHaveText("约 ¥0.512");
  await composer().locator(".canvas-composer-ratio").click();
  await page
    .locator(".ant-select-item-option", { hasText: "16:9" })
    .filter({ visible: true })
    .click();
  await saved();
  expect(await stored()).toMatchObject({ seconds: 8, ratio: "16:9" });
  await shot("light-zh-composer");

  await expect(send()).toHaveAccessibleName("生成视频");
  await send().click();
  await expect(confirm()).toContainText("生成视频？");
  await expect(confirm()).toContainText("生成 1 个 8 秒的视频，比例 16:9");
  await expect(confirm()).toContainText(
    "视频模型：QA 视频模型 · h3-enhanced-fast · 768p",
  );
  await expect(confirm()).toContainText("带 2 张参考图");
  await expect(confirm()).toContainText("连着的 1 张文字稿");
  await expect(confirm()).toContainText("估计 ¥0.512");
  await expect(confirm()).toContainText("最多 2 次");
  await expect(confirm()).toContainText("这是一次新的计费请求");
  // The thumbnails are numbered as they are sent: the blue one is 1.
  for (const [n, asset] of [
    [1, assets[1]],
    [2, assets[0]],
  ] as const)
    await expect(
      confirm().getByRole("img", { name: `参考图 ${n}` }),
    ).toHaveAttribute("src", new RegExp(asset.id));
  await expect(confirmOk()).toHaveAttribute("data-assist-person", "true");
  await expect(confirmOk()).not.toBeFocused();
  await expect(confirm().locator(".gen-confirm-name")).toHaveText("视频卡片 1");
  const words = await confirm()
    .locator(".gen-confirm-words-text")
    .textContent();
  await expect(confirm()).not.toContainText("完全一样");
  await shot("light-zh-confirm");
  await confirm().getByRole("button", { name: "取消" }).click();
  await expect(confirm()).toHaveCount(0);
  await page.waitForTimeout(600);
  expect(posts).toHaveLength(0);
  expect((await stored()).clipRequests).toBeUndefined();

  holding = true;
  await sendAndConfirm();
  await expect.poll(() => posts.length).toBe(1);
  const [{ body, auth }] = posts;
  expect(auth).toBe("Bearer qa-video-key");
  expect(body.prompt).toBe("镜头慢慢推近 @1\n\n参考 1：\n清晨的海边。");
  // What the confirmation showed is what went.
  expect(words).toBe(body.prompt);
  expect(body).toMatchObject({
    seconds: 8,
    ratio: "16:9",
    model: "h3-enhanced-fast",
    resolution: "768p",
  });
  const refs = body.extra.reference_images as { url: string; role: string }[];
  expect(refs.map((r) => r.role)).toEqual([
    "reference_image",
    "reference_image",
  ]);
  const first = await pixel(refs[0].url);
  const second = await pixel(refs[1].url);
  expect(first[2]).toBeGreaterThan(150);
  expect(first[0]).toBeLessThan(80);
  expect(second[0]).toBeGreaterThan(150);
  expect(second[2]).toBeLessThan(80);

  // While it is made: said on the card, not sent again, not deleted.
  await expect(card().locator("[data-gen-status=working]")).toContainText(
    "生成中",
  );
  await expect(card()).toContainText("正在生成视频");
  await expect(send()).toHaveAttribute("aria-disabled", "true");
  await expect(send()).toHaveAccessibleDescription(/正在生成/);
  await shot("light-zh-working");
  await pick();
  await page.keyboard.press("Delete");
  await expect(notice().last()).toContainText("正在生成");
  await expect(cards()).toHaveCount(4);
  await closeNotices();

  holding = false;
  await expect(card().getByRole("button", { name: "播放视频" })).toBeVisible({
    timeout: 15000,
  });
  await saved();
  const done = await stored();
  expect(done.clips).toHaveLength(1);
  expect(done.clipRequests).toBeUndefined();
  expect(posts).toHaveLength(1);

  // Asked again with nothing changed, the confirmation says so.
  const same = "和这张卡片上一次发出的内容完全一样。";
  await pick();
  await send().click();
  await expect(confirm()).toContainText(same);
  await shot("light-zh-confirm-same");
  await confirm().getByRole("button", { name: "取消" }).click();
  await expect(confirm()).toHaveCount(0);
  // And not of a card that has changed.
  await composer().locator("textarea").fill("镜头慢慢拉远 @1");
  await saved();
  await expect(cost()).toHaveText("约 ¥0.512");
  await send().click();
  await expect(confirm()).toContainText("镜头慢慢拉远 @1");
  await expect(confirm()).not.toContainText(same);
  await confirm().getByRole("button", { name: "取消" }).click();
  await expect(confirm()).toHaveCount(0);
  expect(posts).toHaveLength(1);
  // (The next case names its saved file from these words.)
  await composer().locator("textarea").fill("镜头慢慢推近 @1");
  await saved();
});

test("the video plays on the card, a second one is switched to and from, and saved", async () => {
  await open();
  const first = (await stored()).clips![0];
  await card().getByRole("button", { name: "播放视频" }).click();
  const player = card().locator("video");
  await expect(player).toHaveAttribute("src", `/media/clip/${first}`);
  await expect
    .poll(() =>
      player.evaluate((v: HTMLVideoElement) => v.readyState >= 2 && !v.error),
    )
    .toBe(true);
  // The card takes the video's shape.
  const shape = await player.evaluate(
    (v: HTMLVideoElement) => v.videoWidth / v.videoHeight,
  );
  await expect
    .poll(async () => (await stored()).h, { timeout: 8000 })
    .toBe(Math.round(36 + 320 / Math.min(3, Math.max(1 / 3, shape))));
  await shot("light-zh-playing");

  await pick();
  await sendAndConfirm();
  await expect.poll(() => posts.length).toBe(2);
  await expect(card()).toContainText("2/2", { timeout: 15000 });
  await saved();
  const two = (await stored()).clips!;
  expect(two[0]).toBe(first);
  await card().getByRole("button", { name: "上一个结果" }).click();
  await expect(card()).toContainText("1/2");
  await saved();
  expect((await stored()).chosenClip).toBe(first);
  await shot("light-zh-results");

  // 保存到电脑: the one shown, through the program's own export.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iw-gen-video-"));
  const dest = path.join(dir, "saved.mp4");
  await page.evaluate((dest) => {
    const w = window as unknown as Record<string, any>;
    const app = w.go.main.App;
    w.__save = { names: [] as string[], clips: [] as string[], cancel: true };
    const write = app.ExportClipToPath;
    app.ChooseClipPath = async (name: string) => {
      w.__save.names.push(name);
      return w.__save.cancel ? "" : dest;
    };
    app.ExportClipToPath = (id: string, to: string) => {
      w.__save.clips.push(id);
      return write(id, to);
    };
  }, dest);
  await pick();
  const save = bar().getByRole("button", { name: "保存到电脑" });
  await save.click();
  // The save window closed: nothing written, nothing said.
  await page.waitForTimeout(500);
  expect(fs.existsSync(dest)).toBe(false);
  await expect(notice()).toHaveCount(0);
  await page.evaluate(() => {
    (window as unknown as Record<string, any>).__save.cancel = false;
  });
  await save.click();
  await expect(notice().last()).toContainText("已保存");
  expect(fs.readFileSync(dest).equals(clipBytes)).toBe(true);
  const log = await page.evaluate(
    () => (window as unknown as Record<string, any>).__save,
  );
  expect(log.clips).toEqual([first]);
  expect(log.names[1]).toBe("镜头慢慢推近 @1.mp4");
  fs.rmSync(dir, { recursive: true, force: true });
  await closeNotices();
});

test("a refusal is said with its reason, and 忽略 takes it off", async () => {
  await reset([video({ x: 0 })]);
  postMode = "refuse";
  const before = posts.length;
  await pick();
  await sendAndConfirm();
  await expect(card()).toContainText("qa refused prompt", { timeout: 15000 });
  await expect(card().locator("[data-gen-status=failed]")).toContainText(
    "没做成",
  );
  await expect(card()).toContainText("重试是一次新的计费请求");
  await shot("light-zh-failed");
  expect(posts.length).toBe(before + 1);
  await card().getByRole("button", { name: "忽略" }).click();
  await expect(card()).not.toContainText("qa refused prompt");
  await saved();
  expect((await stored()).clipRequests).toBeUndefined();
  postMode = "ok";
});

test("a result that cannot be learned: sent again as said, then 结果未知, may have been charged", async () => {
  await reset([video({ x: 0 })]);
  await go("SetQAVideoTimes", 300, 300, 2500);
  postMode = "drop";
  const before = posts.length;
  await pick();
  await sendAndConfirm();
  await expect(card()).toContainText(/结果未知，已自动重发第 \d 次/, {
    timeout: 20000,
  });
  // Still asked about: it cannot be deleted and offers no 重试 yet.
  await expect(card().getByRole("button", { name: "重试" })).toHaveCount(0);
  await expect(card().locator("[data-gen-status=unknown]")).toContainText(
    "结果未知",
    { timeout: 30000 },
  );
  await expect(card()).toContainText("可能已经计费");
  await expect(card()).toContainText("重试是一次新的计费请求");
  await shot("light-zh-unknown");
  expect(posts.length).toBe(before + 3);
  // Nothing more is sent by itself.
  await page.waitForTimeout(3500);
  expect(posts.length).toBe(before + 3);
  postMode = "ok";
  await go("SetQAVideoTimes", 300, 300, 1500);
});

test("no answer, then the resend is refused: still 结果未知, never 没做成", async () => {
  await reset([video({ x: 0 })]);
  await go("SetQAVideoTimes", 300, 300, 2500);
  postMode = "drop";
  const before = posts.length;
  await pick();
  await sendAndConfirm();
  await expect.poll(() => posts.length).toBe(before + 1);
  // The resend waits a moment: it is this one that the service refuses.
  postMode = "refuse";
  await expect(card().locator("[data-gen-status=unknown]")).toContainText(
    "结果未知",
    { timeout: 20000 },
  );
  await expect(card()).toContainText("qa refused prompt");
  // The reason is cut after a few lines: the money words must be in them.
  const words = "先前那次可能已经计费";
  const reason = card().locator(".gen-reason");
  await expect(reason).toContainText(words);
  expect(
    await reason.evaluate((el, words) => {
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        const at = node.textContent!.indexOf(words);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + words.length);
        return (
          range.getBoundingClientRect().bottom <=
          el.getBoundingClientRect().bottom + 1
        );
      }
      return false;
    }, words),
  ).toBe(true);
  await expect(card().locator("[data-gen-status=failed]")).toHaveCount(0);
  await shot("light-zh-resend-refused");
  expect(posts.length).toBe(before + 2);
  await card().getByRole("button", { name: "忽略" }).click();
  await saved();
  expect((await stored()).clipRequests).toBeUndefined();
  postMode = "ok";
  await go("SetQAVideoTimes", 300, 300, 1500);
});

test("a video that could not be downloaded is fetched again without a new request", async () => {
  await reset([video({ x: 0 })]);
  contentStatus = 404;
  const before = posts.length;
  await pick();
  await sendAndConfirm();
  await expect(card()).toContainText("重新下载不另收费", { timeout: 15000 });
  await expect(card().getByRole("button", { name: "重试" })).toHaveCount(0);
  await expect(card()).not.toContainText("重试是一次新的计费请求");
  await shot("light-zh-download-failed");
  contentStatus = 200;
  await card().getByRole("button", { name: "重新下载" }).click();
  await expect(confirm()).toHaveCount(0);
  await expect(card().getByRole("button", { name: "播放视频" })).toBeVisible({
    timeout: 15000,
  });
  await saved();
  expect((await stored()).clips).toHaveLength(1);
  expect((await stored()).clipRequests).toBeUndefined();
  expect(posts.length).toBe(before + 1);
});

test("in English and in the dark: the composer and the confirmation, and they pass the check", async () => {
  for (const [lang, theme, line, title] of [
    ["en", "light", "About ¥0.32", "Generate the video?"],
    ["zh-CN", "dark", "约 ¥0.32", "生成视频？"],
    ["en", "dark", "About ¥0.32", "Generate the video?"],
  ]) {
    await go("SetInterfaceLanguage", lang);
    await go("SetAppearance", theme);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await reset(
      [
        {
          id: "i1",
          kind: "image",
          x: 0,
          y: 0,
          w: 160,
          h: 120,
          assetID: assets[0].id,
        },
        video({ prompt: "镜头慢慢推近 @1，雨还在下。".repeat(12) }),
      ],
      [{ from: "i1", to: "v" }],
    );
    await pick();
    await expect(cost()).toHaveText(line);
    await shot(`${theme}-${lang}-composer`);
    await send().click();
    await expect(confirm()).toContainText(title);
    // (The window fades in: look at it when it has settled.)
    await page.waitForTimeout(600);
    await shot(`${theme}-${lang}-confirm`);
    const check = async () =>
      (
        await new AxeBuilder({ page })
          .include(".ant-modal-confirm")
          .include(".canvas-composer")
          .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
          .analyze()
      ).violations;
    expect(await check()).toEqual([]);
    // And with all the words that are sent unfolded.
    await confirm()
      .getByRole("button", { name: lang === "en" ? "Show all" : "展开全文" })
      .click();
    await shot(`${theme}-${lang}-confirm-open`);
    expect(await check()).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(confirm()).toHaveCount(0);
  }
});
