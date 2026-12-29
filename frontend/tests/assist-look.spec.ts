// 画布 desktop QA (0.9.22): look_at_video. A 视频卡片 gets its finished video
// from a local fake video service, so nothing is paid; the real assistant, page
// and Go side then take frames of it for a scripted language model that can see.
// With LOOK_FRAMES set to a folder, the sheets the page made are saved there.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { callsSettled, motionSettled } from "./settle";

test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const shots = process.env.CANVAS_SHOTS;
const frames = process.env.LOOK_FRAMES;
const ffmpeg = process.env.IW_FFMPEG;
/** The stand-in video of the QA: 144 x 256, 1.5 s. */
const standIn = fs.readFileSync(path.resolve(import.meta.dirname, "clip.mp4"));
let browser: Browser, page: Page, server: http.Server;
let canvasID = "";
let root = "";
const problems: string[] = [];

// ---- the fake language model and video service --------------------------------

type Block = Record<string, any>;
type Request = {
  system?: unknown;
  messages: { role: string; content: Block[] | string }[];
};
type Seen = { cards: { ref: string; kind: string }[] };
type Reply = { text?: string; calls?: [string, object][] };

const requests: Request[] = [];
let script: ((seen: Seen) => Reply)[] = [];
/** What the video service gives for a finished video. */
let videoBytes: Buffer = standIn;
let videos = 0;
let callNo = 0;

const blocksOf = (r: Request) =>
  r.messages[r.messages.length - 1].content as Block[];
function observationOf(r: Request): Seen {
  const block = [...blocksOf(r)]
    .reverse()
    .find((b) => String(b.text).startsWith("<canvas_state>"))!;
  return JSON.parse(
    String(block.text)
      .replace(/^<canvas_state>\n/, "")
      .replace(/\n<\/canvas_state>$/, ""),
  );
}
const resultOf = (r: Request) =>
  blocksOf(r).find((b) => b.type === "tool_result")!;

function sse(res: http.ServerResponse, reply: Reply) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (data: object) => res.write(`data: ${JSON.stringify(data)}\n\n`);
  send({ type: "message_start", message: { usage: { input_tokens: 10 } } });
  let index = 0;
  const block = (content: object, delta: object) => {
    send({ type: "content_block_start", index, content_block: content });
    send({ type: "content_block_delta", index, delta });
    send({ type: "content_block_stop", index });
    index++;
  };
  if (reply.text)
    block({ type: "text", text: "" }, { type: "text_delta", text: reply.text });
  for (const [name, input] of reply.calls ?? [])
    block(
      { type: "tool_use", id: `call_${++callNo}`, name, input: {} },
      { type: "input_json_delta", partial_json: JSON.stringify(input) },
    );
  send({
    type: "message_delta",
    delta: { stop_reason: reply.calls?.length ? "tool_use" : "end_turn" },
    usage: { output_tokens: 5 },
  });
  send({ type: "message_stop" });
  res.end();
}

/** The check of the connection asks which colour a plain picture is: the red of
 * its first pixel says. */
function colourOf(png: Buffer) {
  const data: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    if (png.toString("ascii", at + 4, at + 8) === "IDAT")
      data.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  return zlib.inflateSync(Buffer.concat(data))[1] === 255 ? "RED" : "BLUE";
}

function serve(req: http.IncomingMessage, res: http.ServerResponse) {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    const json = (body: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const url = req.url ?? "";
    if (url === "/llm/v1/messages") {
      const request = JSON.parse(Buffer.concat(chunks).toString()) as Request;
      if (!request.system) {
        const asked = request.messages[0].content;
        const picture =
          Array.isArray(asked) && asked.find((b) => b.type === "image");
        const text = picture
          ? colourOf(Buffer.from(picture.source.data, "base64"))
          : "OK";
        return json({ content: [{ type: "text", text }], usage: {} });
      }
      requests.push(request);
      const step = script.shift();
      return sse(res, step ? step(observationOf(request)) : { text: "好的。" });
    }
    if (url === "/vid/v1/models")
      return json({ data: [{ id: "h3-enhanced-fast" }] });
    if (url === "/vid/v1/videos" && req.method === "POST")
      return json({ id: `vid_${++videos}`, status: "queued" });
    if (url.endsWith("/content")) {
      res.writeHead(200, { "content-type": "video/mp4" });
      return res.end(videoBytes);
    }
    if (url.startsWith("/vid/v1/videos/"))
      return json({ id: url.split("/").pop(), status: "completed" });
    res.writeHead(404);
    res.end();
  });
}

// ---- the page -----------------------------------------------------------------

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
type Stored = { cards: { id: string; clips?: string[] }[] };
const panel = () => page.locator(".assist-panel");
const box = () => panel().locator("textarea.assist-input");
const actions = () => panel().locator(".assist-action");
const card = () => page.locator('[data-card="v"]');
const confirm = () => page.locator(".ant-modal-confirm");

const video = (more: object = {}) => ({
  id: "v",
  kind: "videogen",
  x: 80,
  y: 0,
  w: 320,
  h: 300,
  prompt: "镜头慢慢推近",
  ...more,
});

/** The canvas with this one card, opened afresh. */
async function open(only: object) {
  await page.goto("http://wails.localhost/#/canvas");
  await callsSettled(page);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await page.evaluate(() => {
    sessionStorage.removeItem("canvas-assist-open");
    localStorage.setItem("assist-history-told", "1");
    localStorage.setItem("assist-frames-told", "1");
  });
  const base = await go<Record<string, unknown>>("GetCanvas", canvasID);
  await go("SaveCanvas", {
    ...base,
    generations: [],
    links: [],
    viewport: { x: 40, y: 70, k: 1 },
    cards: [only],
  });
  await page.evaluate((id) => {
    window.location.hash = `#/canvas/${id}`;
  }, canvasID);
  await expect(card()).toBeVisible();
}

/** A new 视频卡片 with a finished video, sent by the person's own presses. */
async function finishedVideo(bytes: Buffer) {
  videoBytes = bytes;
  await open(video());
  await card().click({ position: { x: 14, y: 10 } });
  const send = page.locator(".canvas-composer .canvas-composer-send");
  await expect(send).not.toHaveAttribute("aria-disabled", "true");
  await send.click();
  await confirm().locator(".ant-modal-confirm-btns .ant-btn-primary").click();
  await expect(confirm()).toHaveCount(0);
  await expect
    .poll(
      async () =>
        (await go<Stored>("GetCanvas", canvasID)).cards[0].clips?.length ?? 0,
      { timeout: 30_000 },
    )
    .toBe(1);
}

async function ask(text: string, answer: string) {
  if (!(await box().isVisible())) {
    await page.locator("[data-assist-toggle]").click();
    await expect(box()).toBeVisible();
    await motionSettled(panel());
  }
  await box().fill(text);
  await box().press("Enter");
  await expect(panel().getByRole("log")).toContainText(answer, {
    timeout: 40_000,
  });
}

const videoRef = (seen: Seen) =>
  seen.cards.find((c) => c.kind === "video_gen")!.ref;

/** The picture attached to a result: its size in pixels, and saved for a look
 * when asked for. */
async function attached(result: Block, save = "") {
  const [, image] = result.content as Block[];
  expect(image.type).toBe("image");
  expect(image.source.media_type).toBe("image/jpeg");
  if (save && frames) {
    fs.mkdirSync(frames, { recursive: true });
    fs.writeFileSync(
      path.join(frames, save),
      Buffer.from(image.source.data, "base64"),
    );
  }
  return page.evaluate(async (data) => {
    const picture = new Image();
    picture.src = `data:image/jpeg;base64,${data}`;
    await picture.decode();
    return [picture.naturalWidth, picture.naturalHeight];
  }, image.source.data as string);
}
/** The colour at each of these points of an attached picture, as red, green and
 * blue each on ("1") or off ("0"). */
async function coloursAt(result: Block, points: [number, number][]) {
  const [, image] = result.content as Block[];
  return page.evaluate(
    async ({ data, points }) => {
      const picture = new Image();
      picture.src = `data:image/jpeg;base64,${data}`;
      await picture.decode();
      const canvas = document.createElement("canvas");
      canvas.width = picture.naturalWidth;
      canvas.height = picture.naturalHeight;
      const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
      ctx.drawImage(picture, 0, 0);
      return points.map(([x, y]) =>
        [...ctx.getImageData(x, y, 1, 1).data.slice(0, 3)]
          .map((v) => (v > 160 ? "1" : v < 96 ? "0" : "?"))
          .join(""),
      );
    },
    { data: image.source.data as string, points },
  );
}
const textOf = (result: Block) =>
  typeof result.content === "string"
    ? result.content
    : (result.content as Block[])[0].text;

const settings = (lineID: string) =>
  go("SetAssistSettings", { lineID, voice: "", speak: false, consent: true });
const line = async (name: string) =>
  (
    await go<{ id: string }>("SaveConnection", {
      kind: "llm",
      name,
      baseURL: `${root}/llm/v1`,
      model: "qa-llm",
      key: "qa-secret-key",
      mode: "claude",
      authMode: "api-key",
    })
  ).id;

test.beforeAll(async () => {
  server = http.createServer(serve);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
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
  const sees = await line("QA 语言模型");
  await go("ValidateLLMCapabilities", sees, "qa-look");
  await settings(sees);
  expect(await go("AssistSettings")).toMatchObject({ sees: true });
  canvasID = (await go<{ id: string }>("CreateCanvas", "看视频 QA")).id;
});

test.afterAll(async () => {
  await page.evaluate(() => sessionStorage.clear()).catch(() => {});
  await page.goto("http://wails.localhost/").catch(() => {});
  await go("DeleteCanvas", canvasID).catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await go("ResetDesktopQA").catch(() => {});
  await page.reload().catch(() => {});
  await browser?.close();
  server?.closeAllConnections?.();
  await new Promise<void>((r) => server?.close(() => r()));
  expect(problems).toEqual([]);
});

test("four frames and one frame of the stand-in video go to the model", async () => {
  await finishedVideo(standIn);
  requests.length = 0;
  script = [
    (seen) => ({ calls: [["look_at_video", { card: videoRef(seen) }]] }),
    (seen) => ({
      calls: [["look_at_video", { card: videoRef(seen), at: 0.7 }]],
    }),
    () => ({ text: "看过了。" }),
  ];
  await ask("看看这条视频", "看过了");
  expect(requests).toHaveLength(3);

  const sheet = resultOf(requests[1]);
  expect(textOf(sheet)).toMatch(
    /^4 frames of the 1\.5 s video of v1 are attached as one picture: .+ s, left to right, top to bottom\. Frames do not show motion or sound\. Small details may be lost at this size: pass at for one larger frame \(at 0 is the first frame\)\.$/,
  );
  // Two cells of the clip's own size each way, with the 2 px gap.
  expect(await attached(sheet, "sheet-stand-in.jpg")).toEqual([290, 514]);

  const one = resultOf(requests[2]);
  expect(textOf(one)).toBe(
    "the frame at 0.7 s of the 1.5 s video of v1 is attached",
  );
  expect(await attached(one)).toEqual([144, 256]);

  const rows = actions().filter({ hasText: "的视频画面" });
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toHaveClass(/is-done/);
  await expect(rows.first()).toContainText("看视频卡片 1的视频画面");
  if (shots) {
    fs.mkdirSync(shots, { recursive: true });
    await motionSettled(page);
    await page.screenshot({ path: path.join(shots, "look-rows.png") });
  }
  // Looking sent nothing.
  expect(videos).toBe(1);
});

test("a wide 10 s video: cells at most 640 wide, their times in the words", async () => {
  test.skip(!ffmpeg, "no ffmpeg to make the video with");
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "iw-look-"));
  const made = path.join(folder, "wide.mp4");
  // A box in the middle changes its colour every 2.5 s, so that a frame says
  // when it is from: red, lime, blue, white.
  const colours = ["red", "lime", "blue", "white"].map(
    (colour, i) =>
      `drawbox=x=320:y=180:w=640:h=360:color=${colour}:t=fill:enable='between(t,${i * 2.5},${i * 2.5 + 2.49})'`,
  );
  execFileSync(ffmpeg!, [
    ...["-v", "error", "-f", "lavfi"],
    ...["-i", "testsrc2=size=1280x720:rate=24:duration=10"],
    ...["-vf", colours.join(",")],
    ...["-c:v", "libopenh264", "-pix_fmt", "yuv420p", made],
  ]);
  const wide = fs.readFileSync(made);
  fs.rmSync(folder, { recursive: true });
  await finishedVideo(wide);
  requests.length = 0;
  script = [
    (seen) => ({ calls: [["look_at_video", { card: videoRef(seen) }]] }),
    (seen) => ({
      calls: [["look_at_video", { card: videoRef(seen), at: 3.7 }]],
    }),
    (seen) => ({
      calls: [["look_at_video", { card: videoRef(seen), at: 600 }]],
    }),
    (seen) => ({
      calls: [["look_at_video", { card: videoRef(seen), at: 0 }]],
    }),
    (seen) => ({
      calls: [["look_at_video", { card: videoRef(seen), at: 0.15 }]],
    }),
    () => ({ text: "看过了。" }),
  ];
  await ask("看看这条视频", "看过了");
  const sheet = resultOf(requests[1]);
  expect(textOf(sheet)).toBe(
    "4 frames of the 10 s video of v1 are attached as one picture: 1.0 s, 3.7 s, 6.3 s and 9.0 s, left to right, top to bottom. Frames do not show motion or sound. Small details may be lost at this size: pass at for one larger frame (at 0 is the first frame).",
  );
  expect(await attached(sheet, "sheet-10s-16x9.jpg")).toEqual([1282, 722]);
  // Each cell holds the frame of its own time: none blank, none the one before.
  expect(
    await coloursAt(sheet, [
      [320, 180],
      [962, 180],
      [320, 542],
      [962, 542],
    ]),
  ).toEqual(["100", "010", "001", "111"]);
  const middle = resultOf(requests[2]);
  expect(await coloursAt(middle, [[640, 360]])).toEqual(["010"]);
  // Past the end is the last frame, as large as the video up to 1280.
  const last = resultOf(requests[3]);
  expect(textOf(last)).toBe(
    "the frame at 10.0 s of the 10 s video of v1 is attached",
  );
  expect(await attached(last)).toEqual([1280, 720]);
  expect(await coloursAt(last, [[640, 360]])).toEqual(["111"]);
  // The very start, where the frame asked for may be the one shown on loading.
  for (const result of [resultOf(requests[4]), resultOf(requests[5])])
    expect(await coloursAt(result, [[640, 360]])).toEqual(["100"]);
});

test("a capture that never ends is given up: at once on 停止, else after 15 s; the next one works", async () => {
  test.setTimeout(90_000);
  await finishedVideo(standIn);
  // The card loads nothing until it is played: from here only a capture asks.
  let asked = 0;
  let released = 0;
  const clip = "**/media/clip/**";
  const onFailed = (r: { url(): string }) => {
    if (r.url().includes("/media/clip/")) released++;
  };
  page.on("requestfailed", onFailed);
  await page.route(clip, () => {
    asked++; // never answered
  });
  const look = (seen: Seen): Reply => ({
    calls: [["look_at_video", { card: videoRef(seen) }]],
  });

  requests.length = 0;
  script = [look];
  // The row of the running call, under the tool's name.
  await ask("看看这条视频", "看视频画面");
  await expect.poll(() => asked).toBe(1);
  expect(released).toBe(0);
  // Not in the moment their words went: that press is one of a double click.
  await page.waitForTimeout(500);
  await panel().getByRole("button", { name: "停止", exact: true }).click();
  // Long before the 15 s: the video is let go of because of the stop.
  await expect.poll(() => released, { timeout: 5_000 }).toBe(1);

  script = [look, () => ({ text: "没看成。" })];
  const from = Date.now();
  await ask("再看一次", "没看成");
  expect(Date.now() - from).toBeGreaterThan(14_000);
  expect(textOf(resultOf(requests[1]))).toMatch(/stopped|took over/);
  expect(textOf(resultOf(requests[2]))).toBe("没能读取视频画面");
  expect(asked).toBe(2);
  await expect.poll(() => released).toBe(2);

  await page.unroute(clip);
  page.off("requestfailed", onFailed);
  requests.length = 0;
  script = [look, () => ({ text: "这次看到了。" })];
  await ask("再看一次", "这次看到了");
  expect(await attached(resultOf(requests[1]))).toEqual([290, 514]);
});

test("a video that cannot be read fails; a line that cannot see is told at once", async () => {
  requests.length = 0;
  script = [
    (seen) => ({ calls: [["look_at_video", { card: videoRef(seen) }]] }),
    () => ({ text: "没看成。" }),
  ];
  await open(video({ clips: ["qa-no-such-clip"] }));
  const before = problems.length;
  await ask("看看这条视频", "没看成");
  expect(textOf(resultOf(requests[1]))).toBe("没能读取视频画面");
  expect(typeof resultOf(requests[1]).content).toBe("string");

  await settings(await line("QA 看不了图片"));
  await open(video({ clips: ["qa-no-such-clip"] }));
  requests.length = 0;
  script = [
    (seen) => ({ calls: [["look_at_video", { card: videoRef(seen) }]] }),
    () => ({ text: "这个模型看不了。" }),
  ];
  await ask("看看这条视频", "这个模型看不了");
  expect(resultOf(requests[1]).content).toBe(
    "this language model cannot see pictures",
  );
  // (The card itself and the captures asked for a video that is not there.)
  const after = problems.splice(before);
  problems.push(...after.filter((p) => !p.includes("404")));
});
