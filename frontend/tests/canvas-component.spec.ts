// 画布 (0.9.20) desktop QA: the 成片组件. A program without ffmpeg offers to
// download it: on the 成片 card, and when 一键做成视频 is pressed, which then asks
// nothing and sends nothing. The QA instance is told to behave as such a program
// (StartTestComponent: a tiny stand-in ZIP, served here, into a folder of its
// own; IW_FFMPEG does not count). Progress, 取消, a failed download and 重试, the
// keyboard, the words where nothing can be downloaded (自用本机版, 开源版,
// 托管版), five languages in both themes. Nothing real is downloaded or called.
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
import { motionSettled } from "./settle";
import { openStep } from "./script-card";
test.describe.configure({ mode: "serial" });
test.setTimeout(180000);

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

// The 协作助手's model (the real conversation, page bridge and Go side; only the
// language model is this file's): what it was shown and what its presses got.
type SeenControl = {
  id: string;
  name: string;
  where: string;
  personOnly?: boolean;
};
const assist = {
  /** The name of the control the next turn presses ("" when none is asked for). */
  press: "",
  seen: undefined as SeenControl | undefined,
  results: [] as string[],
};
type Block = { type: string; text?: string; content?: unknown };

/** One step of a turn: a press of the asked control, then a word after its result. */
function assistReply(
  res: http.ServerResponse,
  request: { messages: { content: Block[] }[] },
) {
  const last = request.messages[request.messages.length - 1].content;
  const results = last
    .filter((b) => b.type === "tool_result")
    .map((b) => String(b.content));
  let call: { control: string } | undefined;
  if (results.length) assist.results.push(...results);
  else {
    const state = [...last]
      .reverse()
      .find((b) => b.text?.startsWith("<canvas_state>"))!;
    const { controls } = JSON.parse(
      state.text!.replace(/^<canvas_state>\n|\n<\/canvas_state>$/g, ""),
    ) as { controls: SeenControl[] };
    assist.seen = controls.find(
      (c) => c.name === assist.press && c.where === "card",
    );
    call = assist.seen && { control: assist.seen.id };
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (data: object) => res.write(`data: ${JSON.stringify(data)}\n\n`);
  send({ type: "message_start", message: { usage: { input_tokens: 10 } } });
  send({
    type: "content_block_start",
    index: 0,
    content_block: call
      ? { type: "tool_use", id: `call_${Date.now()}`, name: "press", input: {} }
      : { type: "text", text: "" },
  });
  send({
    type: "content_block_delta",
    index: 0,
    delta: call
      ? { type: "input_json_delta", partial_json: JSON.stringify(call) }
      : { type: "text_delta", text: "好的。" },
  });
  send({ type: "content_block_stop", index: 0 });
  send({
    type: "message_delta",
    delta: { stop_reason: call ? "tool_use" : "end_turn" },
    usage: { output_tokens: 5 },
  });
  send({ type: "message_stop" });
  res.end();
}

/** What the stand-in services saw: nothing may be asked without the component. */
const seen = { llm: 0, image: 0, video: 0 };
/** The download server: the stand-in ZIP and how it answers for it. */
const part = {
  zip: Buffer.alloc(0),
  program: "",
  mode: "ok" as "ok" | "500" | "cut" | "stall",
  requests: 0,
  /** Sends the rest of a download that stalls. */
  finish: null as null | (() => void),
};

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
const scriptCard = () => page.locator(".canvas-card.is-script");
const filmCard = () => page.locator(".canvas-card.is-film");
const start = () => scriptCard().locator("[data-auto-start]");
const dialog = () => page.getByRole("dialog");
const notice = (card = filmCard) => card().locator("[data-component]");
const download = (card = filmCard) =>
  card().locator("[data-component-download]");
const cancel = (card = filmCard) => card().locator("[data-component-cancel]");
const makeButton = () => filmCard().locator("[data-film-make]");
const bar = (card = filmCard) => card().getByRole("progressbar");
const saved = () =>
  expect(page.locator(".canvas-status")).toHaveAttribute(
    "data-save-state",
    "saved",
    {
      timeout: 8000,
    },
  );
const axe = async (label: string) => {
  await motionSettled(page);
  const r = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(r.violations, label).toEqual([]);
};
/** Pictures only where IW_SHOT_DIR says: a run adds nothing to the docs. */
async function shot(name: string, card: () => ReturnType<Page["locator"]>) {
  const dir = process.env.IW_SHOT_DIR ?? process.env.CANVAS_SHOTS;
  if (!dir) return;
  await card().screenshot({ path: path.join(dir, name) });
}
/** Nothing of a card is cut off at its own size, the notice included. */
async function fits(card: () => ReturnType<Page["locator"]>, label: string) {
  await motionSettled(card());
  const r = await card().evaluate((el) => {
    const size = (e: Element | null) =>
      e ? [e.scrollHeight, e.clientHeight] : null;
    const box = el.getBoundingClientRect();
    return {
      card: size(el.querySelector(".doc")),
      plan: size(el.querySelector(".doc-plan")),
      open: size(el.querySelector("[data-step-body]")),
      out: [...el.querySelectorAll("[data-component] *, .doc-foot button")]
        .filter((e) => {
          const b = e.getBoundingClientRect();
          return (
            b.width > 0 &&
            (b.bottom > box.bottom + 1 || b.right > box.right + 1)
          );
        })
        .map((e) => e.className || e.tagName),
    };
  });
  for (const what of ["card", "plan", "open"] as const) {
    const v = r[what];
    if (v)
      expect.soft(v[0], `${label}: ${what} ${v}`).toBeLessThanOrEqual(v[1]);
  }
  expect.soft(r.out, `${label}: outside the card`).toEqual([]);
}

async function reload() {
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
}
async function open(id: string) {
  await page.goto(`http://wails.localhost/#/canvas/${id}`);
  await reload();
  await expect(page.locator(".canvas-stage")).toBeVisible();
}

type Stored = { id: string; kind: string; x: number; y: number };
/**
 * A canvas with a 文字稿, two shots that have a picture, and (when asked) the 成片
 * card, which the view then shows instead of the script.
 */
async function makeCanvas(name: string, withFilm = false) {
  const c = await go<{ id: string } & Record<string, unknown>>(
    "CreateCanvas",
    name,
  );
  const text = "清晨的海边，风很轻。她沿着沙滩慢慢走。";
  const shots = [1, 2].map((i) => ({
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
    candidates: [assetID],
    chosen: assetID,
  }));
  const film = {
    id: "f1",
    kind: "film",
    x: 1216,
    y: 0,
    w: 380,
    h: 640,
    scriptID: "s1",
  };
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
        text,
        splitAt: await go("ScriptFingerprint", text),
      },
      ...shots,
      ...(withFilm ? [film] : []),
    ],
    links: [],
    viewport: withFilm
      ? { x: 24 - film.x, y: 16, k: 1 }
      : { x: 28, y: 24, k: 1 },
  });
  return c.id;
}

/** The QA instance becomes a program without ffmpeg ("" base: without an update address). */
async function withoutFFmpeg(withAddress = true) {
  const got = await go<{ package: string; program: string }>(
    "StartTestComponent",
    withAddress ? `${root}/update` : "",
  );
  part.zip = Buffer.from(got.package, "base64");
  part.program = got.program;
  part.mode = "ok";
  part.requests = 0;
  part.finish = null;
}

async function connections() {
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
  await go("SaveConnection", {
    kind: "video",
    name: "QA 视频模型",
    baseURL: `${root}/vid/v1`,
    model: "h3-enhanced-fast",
    key: "qa-video-key",
  });
}
const nothingAsked = () => expect(seen).toEqual({ llm: 0, image: 0, video: 0 });
const reset = () => {
  seen.llm = seen.image = seen.video = 0;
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
      const url = req.url ?? "";
      if (url === "/update/qa-component.zip") {
        part.requests++;
        if (part.mode === "500") return void res.writeHead(500).end();
        res.writeHead(200, {
          "content-type": "application/zip",
          "content-length": part.zip.length,
        });
        const half = Math.floor(part.zip.length / 2);
        if (part.mode === "ok") return void res.end(part.zip);
        res.write(part.zip.subarray(0, half));
        if (part.mode === "cut")
          return void setTimeout(() => res.socket?.destroy(), 200);
        part.finish = () => res.end(part.zip.subarray(half));
        return;
      }
      if (url.endsWith("/models"))
        return reply(200, {
          data: [{ id: "qa-image" }, { id: "qa-llm" }, { id: "h3-turbo" }],
        });
      if (url === "/llm/v1/messages") {
        const request = JSON.parse(Buffer.from(raw, "latin1").toString("utf8"));
        if (request.tools?.some((t: { name: string }) => t.name === "press"))
          return assistReply(res, request);
        seen.llm++;
        const text = requestText(request.messages[0].content);
        return reply(200, {
          content: [
            {
              type: "text",
              text: isClipRequest(text) ? clipReply(text) : "{}",
            },
          ],
          usage: { input_tokens: 900, output_tokens: 700 },
        });
      }
      if (url.includes("/images/")) {
        seen.image++;
        return reply(200, { data: [{ b64_json: fixture }] });
      }
      if (url.startsWith("/vid/v1")) {
        const rest = url.slice("/vid/v1".length);
        if (rest === "/videos" && req.method === "POST") {
          seen.video++;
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
  await go("ResetDesktopQA");
  await go("SetOnboardingQA", "auto-off", 0, []);
  await reload();
  await go("SetQAVideoTimes", 300, 300, 1500);
  await go("SetAppearance", "dark");
  await reload();
  page.on("console", (m) => {
    if (m.text().startsWith("You are trying to use a blocker on a POP")) return;
    if (m.type() === "error" || m.type() === "warning")
      problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  assetID = (await go<{ id: string }>("ImportImage", "镜头.png", fixture)).id;
  await connections();
});
test.afterAll(async () => {
  part.finish?.();
  // The web view keeps an open 协作 panel from one spec to the next.
  await page
    ?.evaluate(() => sessionStorage.removeItem("canvas-assist-open"))
    .catch(() => {});
  await go("StopTestComponent").catch(() => {});
  await go("ResetDesktopQA").catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await page?.goto("http://wails.localhost/#/").catch(() => {});
  await browser?.close();
  server?.closeAllConnections?.();
  await new Promise<void>((r) => server?.close(() => r()));
});

test("一键做成视频 with no component: no confirmation, nothing sent, the card says why and offers the download", async () => {
  await withoutFFmpeg();
  reset();
  await open(await makeCanvas("缺组件的一键"));
  await expect(start()).toHaveClass(/ant-btn-primary/);
  // Until it is asked for, the card says nothing of it.
  await expect(notice(scriptCard)).toHaveCount(0);
  // Pressed while another step is open: the step the way is at comes back with the words.
  await openStep(scriptCard(), "shots");
  await start().click();
  await expect(notice(scriptCard)).toContainText(
    "最后拼成片要用成片组件。装好后再点“一键做成视频”。",
  );
  await expect(download(scriptCard)).toHaveText("下载成片组件（3.0 MB）");
  await expect(dialog()).toHaveCount(0);
  // The download is the main button now.
  await expect(start()).not.toHaveClass(/ant-btn-primary/);
  await start().click();
  await page.waitForTimeout(800);
  await expect(dialog()).toHaveCount(0);
  nothingAsked();
  expect(part.requests).toBe(0);
  await fits(scriptCard, "asked, not there");
  await shot("component-script-offer-dark-zh-CN.png", scriptCard);
});

test("the download fails, is cancelled, and then succeeds; only then is the confirmation asked, and the person starts it", async () => {
  // The server refuses, then the line breaks: each says why, with no address, and offers 重试.
  part.mode = "500";
  await download(scriptCard).click();
  await expect(notice(scriptCard)).toContainText(
    "成片组件没有装上：下载服务器返回 HTTP 500",
  );
  await expect(download(scriptCard)).toHaveText("重试");
  await expect(notice(scriptCard)).not.toContainText("127.0.0.1");
  await fits(scriptCard, "failed");
  await shot("component-script-failed-dark-zh-CN.png", scriptCard);
  part.mode = "cut";
  await download(scriptCard).click();
  await expect(notice(scriptCard)).toContainText("下载中断了");
  // A download that stands still: its progress, and 取消.
  part.mode = "stall";
  await download(scriptCard).click();
  await expect(notice(scriptCard)).toContainText(
    "正在下载成片组件 · 1.5 / 3.0 MB",
  );
  await expect(bar(scriptCard)).toHaveAttribute("aria-valuenow", "50");
  await fits(scriptCard, "downloading");
  await shot("component-script-downloading-dark-zh-CN.png", scriptCard);
  await cancel(scriptCard).click();
  await expect(download(scriptCard)).toHaveText("下载成片组件（3.0 MB）");
  await expect(bar(scriptCard)).toHaveCount(0);
  expect(fs.existsSync(path.join(part.program, "ffmpeg"))).toBe(false);
  // And the whole of it.
  part.mode = "ok";
  await download(scriptCard).click();
  await expect(scriptCard()).toContainText("成片组件已装好，可以开始了。");
  await expect(notice(scriptCard)).toHaveCount(0);
  expect(part.requests).toBe(4);
  expect(fs.readdirSync(path.join(part.program, "ffmpeg")).sort()).toEqual(
    [
      "COPYING.GPLv3.txt",
      "LICENSE.txt",
      "THIRD-PARTY.txt",
      "ffmpeg.exe",
      "来源说明.txt",
    ].sort(),
  );
  // Nothing was started by itself; pressing again asks the one question.
  await expect(dialog()).toHaveCount(0);
  await expect(start()).toHaveClass(/ant-btn-primary/);
  await start().click();
  await expect(dialog()).toContainText("一键做成视频");
  await dialog().getByRole("button", { name: "取消" }).click();
  await expect(dialog()).toBeHidden();
  await expect(scriptCard()).not.toContainText("成片组件已装好，可以开始了");
  nothingAsked();
});

test("the 成片 card: 拼成片 waits for the component and is there without a restart; the keyboard is never left behind", async () => {
  // The clips are made first (they need no ffmpeg).
  await go("StopTestComponent");
  const id = await makeCanvas("缺组件的成片", true);
  const now = await go<{ cards: Stored[] } & Record<string, unknown>>(
    "GetCanvas",
    id,
  );
  await go("SaveCanvas", { ...now, viewport: { x: 28, y: 24, k: 1 } });
  await open(id);
  await scriptCard()
    .getByRole("button", { name: "为全部镜头生成片段" })
    .click();
  await dialog().getByRole("button", { name: "生成" }).click();
  await expect(page.locator(".canvas-card.is-shot .doc-clip-play")).toHaveCount(
    2,
    { timeout: 30000 },
  );
  await saved();
  await withoutFFmpeg();
  reset();
  const after = await go<{ cards: Stored[] } & Record<string, unknown>>(
    "GetCanvas",
    id,
  );
  await go("SaveCanvas", { ...after, viewport: { x: 24 - 1216, y: 16, k: 1 } });
  await open(id);
  await expect(filmCard()).toContainText("2/2 个镜头有片段");
  await expect(notice()).toContainText(
    "拼成片需要成片组件，这台电脑上还没有。下载一次就够，不收费。",
  );
  await expect(makeButton()).toBeDisabled();
  await fits(filmCard, "film offer");
  await shot("component-film-offer-dark-zh-CN.png", filmCard);
  await axe("film offer");
  part.mode = "stall";
  await download().focus();
  await page.keyboard.press("Enter");
  await expect(cancel()).toBeFocused();
  await expect(bar()).toHaveAttribute("aria-valuenow", "50");
  await expect(makeButton()).toBeDisabled();
  await fits(filmCard, "film downloading");
  await shot("component-film-downloading-dark-zh-CN.png", filmCard);
  await axe("film downloading");
  part.finish!();
  await expect(notice()).toHaveCount(0);
  await expect(makeButton()).toBeEnabled();
  await expect(makeButton()).toBeFocused();
  await expect(
    page.locator('.sr-only[role="status"]', { hasText: "成片组件已装好" }),
  ).toHaveCount(1);
  nothingAsked();
});

test("a program without an update address offers nothing and says what it said before", async () => {
  await withoutFFmpeg(false);
  reset();
  await open(await makeCanvas("没有地址", true));
  await expect(notice()).toContainText(
    "缺少拼成片需要的 ffmpeg（一键更新不含此组件）",
  );
  await expect(download()).toHaveCount(0);
  await expect(makeButton()).toBeDisabled();
  await fits(filmCard, "no address");
  await open(await makeCanvas("没有地址的一键"));
  await start().click();
  await expect(notice(scriptCard)).toContainText(
    "无法开始：缺少成片组件。请用完整包补齐 ffmpeg 文件夹。",
  );
  await expect(download(scriptCard)).toHaveCount(0);
  await page.waitForTimeout(500);
  await expect(dialog()).toHaveCount(0);
  nothingAsked();
  expect(part.requests).toBe(0);
  await fits(scriptCard, "no address, asked");
});

test("开源版 and 托管版 without an address: the folder, or 提供方, never the full package", async () => {
  for (const edition of ["folder", "provider"] as const) {
    const licence = await go<{ file: string }>(
      "StartTestHostedWithVideo",
      root,
      root,
      root,
      5,
      2,
    );
    if (edition === "provider") await go("ImportCustomerFile", licence.file);
    else await connections();
    await go("SetOnboardingQA", "auto-off", 0, []);
    await go("SetAppearance", "dark");
    await go("SetInterfaceLanguage", "zh-CN");
    await withoutFFmpeg(false);
    reset();
    await reload();
    assetID = (await go<{ id: string }>("ImportImage", "镜头.png", fixture)).id;
    const want =
      edition === "folder" ? "程序目录里没有 ffmpeg 文件夹" : "请向提供方索取";
    await open(await makeCanvas(`${edition} 成片`, true));
    await expect(notice()).toContainText(want);
    await expect(notice()).not.toContainText("完整包");
    await expect(download()).toHaveCount(0);
    await fits(filmCard, `${edition} film`);
    await shot(`component-film-none-${edition}.png`, filmCard);
    await open(await makeCanvas(`${edition} 一键`));
    await start().click();
    await expect(notice(scriptCard)).toContainText(
      edition === "folder"
        ? "请补齐程序目录里的 ffmpeg 文件夹"
        : "请向提供方索取",
    );
    await expect(notice(scriptCard)).not.toContainText("完整包");
    await page.waitForTimeout(500);
    await expect(dialog()).toHaveCount(0);
    nothingAsked();
    await fits(scriptCard, `${edition} asked`);
    await shot(`component-script-none-${edition}.png`, scriptCard);
  }
  // 托管版 with an address is offered the download like anyone else.
  await withoutFFmpeg();
  await open(await makeCanvas("provider 下载", true));
  await expect(download()).toHaveText("下载成片组件（3.0 MB）");
});

const WORDS: Record<
  string,
  { download: string; retry: string; cancel: string; downloading: string }
> = {
  "zh-CN": {
    download: "下载成片组件（3.0 MB）",
    retry: "重试",
    cancel: "取消",
    downloading: "正在下载成片组件 · 1.5 / 3.0 MB",
  },
  en: {
    download: "Download the final video component (3.0 MB)",
    retry: "Try again",
    cancel: "Cancel",
    downloading: "Downloading the final video component · 1.5 / 3.0 MB",
  },
  vi: {
    download: "Tải thành phần ghép video (3.0 MB)",
    retry: "Thử lại",
    cancel: "Hủy",
    downloading: "Đang tải thành phần ghép video · 1.5 / 3.0 MB",
  },
  ja: {
    download: "完成動画コンポーネントをダウンロード（3.0 MB）",
    retry: "再試行",
    cancel: "キャンセル",
    downloading: "完成動画コンポーネントをダウンロード中 · 1.5 / 3.0 MB",
  },
  ko: {
    download: "완성 영상 구성 요소 내려받기(3.0 MB)",
    retry: "다시 시도",
    cancel: "취소",
    downloading: "완성 영상 구성 요소 내려받는 중 · 1.5 / 3.0 MB",
  },
};

test("both themes and five languages: the offer, the progress and the failure, on both cards, with the accessibility check", async () => {
  await go("ResetDesktopQA");
  await go("SetOnboardingQA", "auto-off", 0, []);
  await reload();
  assetID = (await go<{ id: string }>("ImportImage", "镜头.png", fixture)).id;
  await connections();
  const han = /[一-鿿]/;
  const raw = /\b(canvas|component)\.[a-z]|\{[a-zA-Z]+\}/;
  for (const mode of ["dark", "light"]) {
    await go("SetAppearance", mode);
    for (const [lang, w] of Object.entries(WORDS)) {
      const label = `${mode} ${lang}`;
      await go("SetInterfaceLanguage", lang);
      reset();
      // Before any canvas of the loop, so each starts from a program without it.
      await withoutFFmpeg();
      const film = await makeCanvas(`成片 ${label}`, true);
      const script = await makeCanvas(`一键 ${label}`);
      for (const [name, id, card] of [
        ["film", film, filmCard],
        ["script", script, scriptCard],
      ] as const) {
        await withoutFFmpeg();
        await open(id);
        if (name === "script") await start().click();
        await expect(download(card), label).toHaveText(w.download);
        const said = await notice(card).innerText();
        expect(said, label).not.toMatch(raw);
        if (lang !== "ja" && lang !== "zh-CN")
          expect(said, label).not.toMatch(han);
        await fits(card, `${label} ${name} offer`);
        await shot(`component-${name}-offer-${mode}-${lang}.png`, card);
        await axe(`${label} ${name} offer`);
        part.mode = "stall";
        await download(card).click();
        await expect(notice(card), label).toContainText(w.downloading);
        await expect(cancel(card), label).toHaveText(w.cancel);
        await fits(card, `${label} ${name} downloading`);
        await shot(`component-${name}-downloading-${mode}-${lang}.png`, card);
        await axe(`${label} ${name} downloading`);
        await cancel(card).click();
        part.mode = "cut";
        await download(card).click();
        await expect(download(card), label).toHaveText(w.retry);
        const failed = await notice(card).innerText();
        expect(failed, label).not.toMatch(raw);
        expect(failed, label).not.toContain("127.0.0.1");
        if (lang !== "ja" && lang !== "zh-CN")
          expect(failed, label).not.toMatch(han);
        await fits(card, `${label} ${name} failed`);
        await shot(`component-${name}-failed-${mode}-${lang}.png`, card);
        await axe(`${label} ${name} failed`);
      }
      // Where nothing can be downloaded.
      await withoutFFmpeg(false);
      await open(film);
      await expect(notice()).toBeVisible();
      await fits(filmCard, `${label} film without address`);
      await open(script);
      await start().click();
      await expect(notice(scriptCard)).toBeVisible();
      await fits(scriptCard, `${label} script without address`);
      await shot(`component-script-none-${mode}-${lang}.png`, scriptCard);
      nothingAsked();
    }
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "dark");
});

test("the 协作助手 cannot press 下载成片组件, 取消 or 重试: they are the person's", async () => {
  await withoutFFmpeg();
  const lines = await go<{ id: string; kind: string }[]>("ListConnections");
  await go("SetAssistSettings", {
    lineID: lines.find((c) => c.kind === "llm")!.id,
    voice: "",
    speak: false,
    consent: true,
  });
  await open(await makeCanvas("助手", true));
  await page.locator("[data-assist-toggle]").click();
  const box = page.locator(".assist-panel textarea.assist-input");
  await expect(box).toBeVisible();
  const refused = "refused: only the person can press this";
  /** The model tries the control of this name; what it was shown and told. */
  const tries = async (name: string) => {
    assist.press = name;
    assist.seen = undefined;
    assist.results = [];
    await box.fill(`点“${name}”`);
    await box.press("Enter");
    await expect.poll(() => assist.results.length, { timeout: 20000 }).toBe(1);
    await expect(page.locator(".assist-panel .assist-phase")).toHaveText(
      "等待指令",
      { timeout: 20000 },
    );
    expect(assist.seen, `${name} is shown to it`).toMatchObject({
      personOnly: true,
    });
    expect(assist.results, name).toEqual([refused]);
  };

  await tries("下载成片组件（3.0 MB）");
  await page.waitForTimeout(500);
  expect(part.requests).toBe(0);
  await expect(bar()).toHaveCount(0);

  // The person starts it; the model may not give it up.
  part.mode = "stall";
  await download().click();
  await expect(bar()).toHaveAttribute("aria-valuenow", "50");
  await tries("取消");
  await page.waitForTimeout(500);
  await expect(bar()).toHaveCount(1);
  await cancel().click();

  // And not ask for it again after it failed.
  part.mode = "500";
  await download().click();
  await expect(download()).toHaveText("重试");
  const asked = part.requests;
  await tries("重试");
  await page.waitForTimeout(500);
  expect(part.requests).toBe(asked);
  await page.locator(".canvas-assist-end").click();
  await expect(box).toHaveCount(0);
});

test("no errors or warnings were logged while all of this was used", () => {
  expect(problems).toEqual([]);
});
