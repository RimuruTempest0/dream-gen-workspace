// 画布 desktop QA (0.9.18): the 协作助手 really working on the canvas. The real
// conversation, world, page bridge, voice and Go side; the language model and
// the speech service are a local fake in this file, and the cards that generate
// have stand-in drivers (window.__genQA), so nothing is paid. Every person-only
// press here is the test's own.
import {
  test,
  expect,
  chromium,
  type Browser,
  type CDPSession,
  type Page,
} from "@playwright/test";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { addPicture, pictureButton } from "./picture-menu";
import { openAdjust, openStep } from "./script-card";
import { callsSettled, motionSettled } from "./settle";

test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const shots = process.env.CANVAS_SHOTS;
let browser: Browser, page: Page, screen: CDPSession;
let server: http.Server;
let canvasID = "";
let assets: { id: string }[] = [];
let lineID = "";
const problems: string[] = [];

// ---- the fake language model and speech service -------------------------------

type Block = Record<string, unknown>;
type Message = { role: string; content: Block[] };
type Request = {
  system: unknown;
  tools: { name: string }[];
  messages: Message[];
  thinking?: unknown;
  stream?: boolean;
};
type SeenCard = {
  ref: string;
  kind: string;
  name: string;
  x: number;
  y: number;
  selected?: boolean;
  inUse?: boolean;
  inputs?: string[];
  state?: string;
  results?: number;
};
type SeenControl = {
  id: string;
  name: string;
  where: string;
  card?: string;
  personOnly?: boolean;
  role: string;
  off?: boolean;
};
type Seen = {
  cards: SeenCard[];
  links: [string, string, string][];
  controls: SeenControl[];
  person: string[];
  dialog?: { title: string; personOnly: boolean };
};

/** What one step answers: words, tool calls, and when. */
type Reply = { text?: string; calls?: [string, object][] };
type Step = (seen: Seen, results: string[]) => Reply | Promise<Reply>;

const requests: Request[] = [];
let script: Step[] = [];
const spoken: string[] = [];
let heard = "";
let heardCount = 0;
let noSpeech = false;
/** How long the sound of a sentence is. */
let speechSeconds = 0.2;
let callNo = 0;
/** Requests that would have made a picture. */
let pictures = 0;

const lastMessage = (r: Request) => r.messages[r.messages.length - 1];
function observationOf(r: Request): Seen {
  const block = [...lastMessage(r).content]
    .reverse()
    .find(
      (b) => b.type === "text" && String(b.text).startsWith("<canvas_state>"),
    )!;
  return JSON.parse(
    String(block.text)
      .replace(/^<canvas_state>\n/, "")
      .replace(/\n<\/canvas_state>$/, ""),
  );
}
/** The tool results of a request's last message, in order. */
const resultsOf = (r: Request) =>
  lastMessage(r)
    .content.filter((b) => b.type === "tool_result")
    .map((b) =>
      typeof b.content === "string" ? b.content : JSON.stringify(b.content),
    );
const lastResults = () => resultsOf(requests[requests.length - 1]);
/** A wait with nothing being made. */
const NOT_WAITED =
  "not waited: nothing on the canvas is being made, and wait is only for that. If the next step is the person's, say which one and end your turn.";

function sse(res: http.ServerResponse, reply: Reply) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (data: object) => res.write(`data: ${JSON.stringify(data)}\n\n`);
  send({ type: "message_start", message: { usage: { input_tokens: 10 } } });
  let index = 0;
  if (reply.text) {
    send({
      type: "content_block_start",
      index,
      content_block: { type: "text", text: "" },
    });
    send({
      type: "content_block_delta",
      index,
      delta: { type: "text_delta", text: reply.text },
    });
    send({ type: "content_block_stop", index });
    index++;
  }
  for (const [name, input] of reply.calls ?? []) {
    send({
      type: "content_block_start",
      index,
      content_block: {
        type: "tool_use",
        id: `call_${++callNo}`,
        name,
        input: {},
      },
    });
    send({
      type: "content_block_delta",
      index,
      delta: {
        type: "input_json_delta",
        partial_json: JSON.stringify(input),
      },
    });
    send({ type: "content_block_stop", index });
    index++;
  }
  send({
    type: "message_delta",
    delta: { stop_reason: reply.calls?.length ? "tool_use" : "end_turn" },
    usage: { output_tokens: 5 },
  });
  send({ type: "message_stop" });
  res.end();
}

/** A silent 16-bit mono WAV. */
function wav(rate: number, seconds: number) {
  const data = Buffer.alloc(Math.round(rate * seconds) * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

function serve(req: http.IncomingMessage, res: http.ServerResponse) {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", async () => {
    const body = Buffer.concat(chunks);
    if (req.url === "/llm/v1/messages") {
      const request = JSON.parse(body.toString("utf8")) as Request;
      requests.push(request);
      const step = script.shift();
      const reply: Reply = step
        ? await step(observationOf(request), resultsOf(request))
        : { text: "好的。" };
      // (A step the person stopped has nobody waiting for it any more.)
      if (!res.destroyed) sse(res, reply);
      return;
    }
    if (req.url?.startsWith("/v1/tools/")) {
      if (noSpeech) {
        res.writeHead(404);
        return res.end("not found");
      }
      if (req.url === "/v1/tools/tts") {
        spoken.push(JSON.parse(body.toString("utf8")).text);
        res.writeHead(200, { "content-type": "audio/wav" });
        return res.end(wav(24000, speechSeconds));
      }
      heardCount++;
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(
        JSON.stringify({ request_id: "r", text: heard, duration_ms: 500 }),
      );
    }
    if (req.url?.startsWith("/img/v1/")) {
      if (!req.url.endsWith("/models")) pictures++;
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ data: [{ id: "qa-image" }] }));
    }
    res.writeHead(404);
    res.end("not found");
  });
}

/** A step that answers when the test lets it. */
function held(reply: Step) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let asked!: () => void;
  const arrived = new Promise<void>((r) => (asked = r));
  const step: Step = async (seen, results) => {
    asked();
    await gate;
    return reply(seen, results);
  };
  return { step, release, arrived };
}

const refOf = (seen: Seen, kind: string, nth = 0) =>
  seen.cards.filter((c) => c.kind === kind)[nth]!.ref;

// ---- the page -----------------------------------------------------------------

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
async function shot(name: string) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.waitForTimeout(600);
  // (A glide may still be under way.)
  await motionSettled(page);
  await page.screenshot({ path: path.join(shots, `task-${name}.png`) });
}
const resize = (width: number, height: number) =>
  screen.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });

type Stored = {
  cards: {
    id: string;
    kind: string;
    x: number;
    y: number;
    text?: string;
    prompt?: string;
    ratio?: string;
    count?: number;
    candidates?: string[];
    requests?: string[];
  }[];
  links: { from: string; to: string; role: string }[];
};
const saved = () =>
  expect(page.locator(".canvas-status")).toHaveAttribute(
    "data-save-state",
    "saved",
    {
      timeout: 8000,
    },
  );
async function stored() {
  await saved();
  return go<Stored>("GetCanvas", canvasID);
}

const panel = () => page.locator(".assist-panel");
const box = () => panel().locator("textarea.assist-input");
const phase = () => panel().locator(".assist-phase");
const log = () => panel().getByRole("log");
const actions = () => panel().locator(".assist-action");
const card = (id: string) => page.locator(`[data-card="${id}"]`);
const cards = () => page.locator(".canvas-card");
const confirm = () => page.locator(".ant-modal-confirm");
const yes = () => confirm().locator(".ant-modal-confirm-btns .ant-btn-primary");
const no = () =>
  confirm().locator(".ant-modal-confirm-btns .ant-btn:not(.ant-btn-primary)");
const pointer = () => page.locator(".assist-host .assist-pointer");
const ring = () => page.locator(".assist-host .assist-ring");
const toggle = () => page.locator("[data-assist-toggle]");
const endButton = () => page.locator(".canvas-assist-end");
/** 结束协作 in the canvas's header. */
async function endCollaboration() {
  await endButton().click();
  await expect(panel()).toHaveCount(0);
  await expect(endButton()).toHaveCount(0);
  await expect(toggle()).toBeFocused();
  await expect(toggle()).toHaveText("开启协作");
  await expect(page.locator(".assist-frame")).not.toHaveClass(/is-live/);
}

async function say(text: string) {
  await box().fill(text);
  await box().press("Enter");
}
/** 停止, pressed as a person can: not in the moment their words went, when a
 * second press is taken for one of a double click on 发送. */
async function stopTurn() {
  await page.waitForTimeout(500);
  await panel().getByRole("button", { name: "停止", exact: true }).click();
}
/** The turn is over: the model has answered and nothing runs. */
const finished = () =>
  expect(phase()).toHaveText(/等待指令|Ready/, { timeout: 20_000 });
/** What the panel's list says last. */
const said = (text: string) =>
  expect(log()).toContainText(text, { timeout: 20_000 });

/** Stand-ins for the drivers of the cards that generate: nothing is paid. */
async function fakeDrivers() {
  await page.evaluate(() => {
    const w = window as unknown as Record<string, any>;
    w.__qa = {
      started: [] as string[],
      answers: {} as Record<string, object>,
      // The plan says the card is as it was for its last request.
      repeat: false,
      planDelay: 0,
      startDelay: 0,
      planning: 0,
    };
    // A slow answer is a call of the program still waiting, as a real one is:
    // each with an id of its own.
    let slowCalls = 0;
    const slow = async (ms: number) => {
      if (!ms) return;
      const id = `qa.plan-${++slowCalls}`;
      w.wails.callbacks[id] = {};
      await new Promise((r) => setTimeout(r, ms));
      delete w.wails.callbacks[id];
    };
    const driver = {
      plan: async () => {
        w.__qa.planning++;
        await slow(w.__qa.planDelay);
        return {
          ok: true,
          blocked: "",
          summary: ["生成图片", "线路 QA", "约 ¥0.32"],
          cost: "约 ¥0.32",
          token: "t",
          repeat: w.__qa.repeat,
        };
      },
      start: async (_c: string, _card: unknown, requestID: string) => {
        await slow(w.__qa.startDelay);
        w.__qa.started.push(requestID);
      },
      states: async (ids: string[]) =>
        ids.map((requestID) => ({
          requestID,
          state: "waiting",
          results: [],
          startedAt: new Date().toISOString(),
          ...w.__qa.answers[requestID],
        })),
    };
    w.__genQA = { imagegen: driver, videogen: driver, audiogen: driver };
  });
}
/** Sets one of the stand-in drivers' delays, or reads their counts. */
const qa = <T>(name: string, value?: number) =>
  page.evaluate(
    ({ name, value }) => {
      const w = window as unknown as Record<string, any>;
      if (value !== undefined) w.__qa[name] = value;
      return w.__qa[name];
    },
    { name, value },
  ) as Promise<T>;
const started = () =>
  page.evaluate(
    () => (window as unknown as Record<string, any>).__qa.started as string[],
  );

/** The canvas with these cards, opened afresh with a new conversation. */
async function open(
  list: unknown[] = [],
  links: [string, string][] = [],
  view = { x: 40, y: 70, k: 1 },
  /** How many of the cards are in sight: the others are not drawn. */
  drawn = list.length,
) {
  await page.goto("http://wails.localhost/#/canvas");
  await callsSettled(page);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await page.evaluate(() => {
    sessionStorage.removeItem("canvas-assist-open");
    // (Kept by the web view from run to run: a test that stopped half way must
    // not leave the minimap folded for the next one.)
    localStorage.removeItem("canvas-minimap-collapsed");
    // (The once-only lines about what changed are the panel spec's.)
    localStorage.setItem("assist-history-told", "1");
    localStorage.setItem("assist-frames-told", "1");
  });
  const base = await go<Record<string, unknown>>("GetCanvas", canvasID);
  await go("SaveCanvas", {
    ...base,
    generations: [],
    links: links.map(([from, to], i) => ({
      id: `l${i}`,
      from,
      to,
      role: "input",
    })),
    viewport: view,
    cards: list,
  });
  await fakeDrivers();
  await page.evaluate((id) => {
    window.location.hash = `#/canvas/${id}`;
  }, canvasID);
  await expect(page.locator(".canvas-stage")).toBeVisible();
  await expect(cards()).toHaveCount(drawn);
  await page.locator("[data-assist-toggle]").click();
  await expect(box()).toBeVisible();
  // The panel slides in: what is measured next is where it comes to rest.
  await motionSettled(panel());
}

const image = (id: string, i: number, x: number, y: number) => ({
  id,
  kind: "image",
  x,
  y,
  w: 160,
  h: 120,
  assetID: assets[i].id,
});
const note = (id: string, x: number, y: number, text: string) => ({
  id,
  kind: "script",
  x,
  y,
  w: 240,
  h: 283,
  text,
});
const gen = (id: string, x: number, y: number, more: object = {}) => ({
  id,
  kind: "imagegen",
  x,
  y,
  w: 320,
  h: 300,
  ...more,
});

const undo = async () => {
  await page.locator(".canvas-stage").focus();
  await page.keyboard.press("Control+z");
};

test.beforeAll(async () => {
  server = http.createServer(serve);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const root = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts()[0].pages()[0];
  screen = await browser.contexts()[0].newCDPSession(page);
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("ResetDesktopQA");
  await go("SetOnboardingQA", "auto-off", 0, ["first-card", "box-select"]);
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "light");
  await resize(1440, 860);
  await page.goto("http://wails.localhost/");
  await page.waitForFunction(() => !!window.go?.main?.App);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("console", (m) => {
    if (m.text().startsWith("You are trying to use a blocker on a POP")) return;
    if (m.type() === "error" || m.type() === "warning") problems.push(m.text());
  });
  assets = await page.evaluate(async () => {
    const out: { id: string }[] = [];
    for (let i = 0; i < 3; i++) {
      const c = new OffscreenCanvas(400, 300);
      const g = c.getContext("2d")!;
      const sky = g.createLinearGradient(0, 0, 0, 300);
      sky.addColorStop(0, ["#33495c", "#a8603c", "#4d6b57"][i]);
      sky.addColorStop(1, ["#8fa3a8", "#e6b980", "#c3cfa4"][i]);
      g.fillStyle = sky;
      g.fillRect(0, 0, 400, 300);
      g.fillStyle = "#f4e3c0";
      g.beginPath();
      g.arc(90 + i * 100, 100, 40, 0, Math.PI * 2);
      g.fill();
      const blob = await c.convertToBlob({ type: "image/png" });
      const b64: string = await new Promise((r) => {
        const fr = new FileReader();
        fr.onload = () => r(String(fr.result).split(",")[1]);
        fr.readAsDataURL(blob);
      });
      const asset = await window.go!.main!.App!.ImportImage(
        `task-${i + 1}.png`,
        b64,
      );
      out.push({ id: (asset as { id: string }).id });
    }
    return out;
  });
  lineID = (
    await go<{ id: string }>("SaveConnection", {
      kind: "llm",
      name: "QA 语言模型",
      baseURL: `${root}/llm/v1`,
      model: "qa-llm",
      key: "qa-secret-key",
      mode: "claude",
      authMode: "api-key",
    })
  ).id;
  await go("SetAssistSettings", {
    lineID,
    voice: "",
    speak: false,
    consent: true,
  });
  canvasID = (await go<{ id: string }>("CreateCanvas", "协作任务 QA")).id;
});

test.afterAll(async () => {
  await screen.send("Emulation.clearDeviceMetricsOverride").catch(() => {});
  await page
    .evaluate(() => {
      sessionStorage.clear();
      localStorage.removeItem("canvas-minimap-collapsed");
    })
    .catch(() => {});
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

test("a whole task: a 文字稿, its words, an 出图卡片 linked from it, its options, and the person's confirmation", async () => {
  await open();
  requests.length = 0;
  script = [
    () => ({
      text: "先加一张文字稿。",
      calls: [["add_card", { kind: "script" }]],
    }),
    (seen) => ({
      calls: [
        [
          "write_text",
          { card: refOf(seen, "script"), text: "清晨的海边，女孩推开窗。" },
        ],
      ],
    }),
    (seen) => ({
      calls: [
        [
          "add_card",
          {
            kind: "image_gen",
            text: "清晨海边的女孩",
            near: refOf(seen, "script"),
            link_from: [refOf(seen, "script")],
          },
        ],
      ],
    }),
    (seen) => ({
      calls: [
        [
          "set_options",
          { card: refOf(seen, "image_gen"), ratio: "16:9", count: 2 },
        ],
      ],
    }),
    (seen) => ({
      text: "请你确认一下。",
      calls: [["request_generation", { card: refOf(seen, "image_gen") }]],
    }),
    () => ({
      calls: [["wait", { seconds: 5, reason: "等图片" }]],
    }),
    () => ({ text: "图片做好了，就在出图卡片上。" }),
  ];
  await say("帮我做一张清晨海边的图");
  // The app's own confirmation: the assistant waits and has sent nothing.
  await expect(confirm()).toBeVisible({ timeout: 20_000 });
  // (For the person the turn is asking: the next move is their click.)
  await expect(phase()).toHaveText("等你回答");
  await page.waitForTimeout(700);
  expect(await started()).toEqual([]);
  expect(requests).toHaveLength(5);
  await shot("light-zh-waiting-confirm");
  await yes().click();
  await expect(confirm()).toHaveCount(0);
  const [requestID] = await started();
  // It waits while the picture is being made: then it is there.
  await expect(phase()).toHaveText("等待中", { timeout: 20_000 });
  await page.evaluate(
    ({ requestID, asset }) => {
      const w = window as unknown as Record<string, any>;
      w.__qa.answers[requestID] = { state: "done", results: [asset] };
      w.runtime.EventsEmit("tasks:changed");
    },
    { requestID, asset: assets[0].id },
  );
  await said("图片做好了");
  await finished();
  expect(await started()).toHaveLength(1);

  // Really in the saved document.
  const doc = await stored();
  const text = doc.cards.find((c) => c.kind === "script")!;
  const made = doc.cards.find((c) => c.kind === "imagegen")!;
  expect(text.text).toBe("清晨的海边，女孩推开窗。");
  expect(made).toMatchObject({
    prompt: "清晨海边的女孩",
    ratio: "16:9",
    count: 2,
    candidates: [assets[0].id],
  });
  expect(doc.links).toEqual([
    expect.objectContaining({ from: text.id, to: made.id, role: "input" }),
  ]);

  // What the model was told and got back.
  expect(requests).toHaveLength(7);
  const names = await go<string[]>("AssistToolNames");
  for (const r of requests) {
    expect(r.tools.map((t) => t.name)).toEqual(names);
    expect(r.stream).toBe(true);
    expect(JSON.stringify(r)).not.toContain("qa-secret-key");
    observationOf(r);
    // Roles alternate and every tool_use is answered by the next message.
    r.messages.forEach((m, i) => {
      if (i) expect(m.role).not.toBe(r.messages[i - 1].role);
      const uses = m.content.filter((b) => b.type === "tool_use");
      if (!uses.length) return;
      const answered = r.messages[i + 1].content
        .filter((b) => b.type === "tool_result")
        .map((b) => b.tool_use_id);
      expect(answered).toEqual(uses.map((u) => u.id));
    });
  }
  expect(observationOf(requests[0]).cards).toEqual([]);
  expect(observationOf(requests[1]).cards.map((c) => c.ref)).toEqual(["s1"]);
  const after = observationOf(requests[3]);
  expect(after.cards.map((c) => c.ref)).toEqual(["s1", "g1"]);
  expect(after.cards[1].inputs).toEqual(["s1"]);
  expect(resultsOf(requests[1])[0]).toContain('"card":"s1"');
  expect(resultsOf(requests[5])[0]).toMatch(/^confirmed: /);
  expect(observationOf(requests[6]).cards[1].results).toBe(1);
  expect(observationOf(requests[5]).person).toContainEqual(
    expect.stringMatching(/^confirmed: 生成 2 张/),
  );
  await expect(actions()).toHaveCount(6);

  // Each act was one undo step.
  await undo();
  let back = await stored();
  expect(back.cards.map((c) => c.kind)).toEqual(["script", "imagegen"]);
  expect(back.cards[1].ratio).toBeUndefined();
  expect(back.cards[1].count).toBeUndefined();
  await undo();
  back = await stored();
  expect(back.cards.map((c) => c.kind)).toEqual(["script"]);
  expect(back.links).toEqual([]);
  expect(back.cards[0].text).toBe("清晨的海边，女孩推开窗。");
  await undo();
  back = await stored();
  expect(back.cards[0].text ?? "").toBe("");
  await undo();
  expect((await stored()).cards).toEqual([]);
});

test("only the person presses what is theirs: refused, or declined, and nothing is sent", async () => {
  // (The empty 文字稿 has 写文字稿 as its main button.)
  await open([gen("g", 200, 80, { prompt: "一盏灯" }), note("s", 560, 40, "")]);
  requests.length = 0;
  let controls: SeenControl[] = [];
  const then = held((seen) => ({
    calls: [["request_generation", { card: refOf(seen, "image_gen") }]],
  }));
  script = [
    // (Importing is an entry of the 图片 menu: it is opened first.)
    press("图片"),
    (seen) => {
      controls = seen.controls;
      const back = seen.controls.find((c) => c.name === "返回画布列表")!;
      const files = seen.controls.find((c) => c.name === "导入本机图片")!;
      return {
        calls: [
          ["press", { control: back.id }],
          ["press", { control: files.id }],
        ],
      };
    },
    then.step,
    () => ({ text: "好的，不生成了。" }),
  ];
  await say("返回列表，再导入图片，然后生成");
  // The pointer has gone to what is theirs to press, and rings it.
  await then.arrived;
  await expect(pointer()).toContainText("这个由你来点");
  await expect(ring()).toBeVisible();
  const entry = (await page
    .locator(".canvas-picture-menu")
    .getByText("导入本机图片")
    .boundingBox())!;
  const around = (await ring().boundingBox())!;
  expect(around.x).toBeLessThan(entry.x + entry.width / 2);
  expect(around.x + around.width).toBeGreaterThan(entry.x + entry.width / 2);
  expect(around.y).toBeLessThan(entry.y + entry.height / 2);
  expect(around.y + around.height).toBeGreaterThan(entry.y + entry.height / 2);
  await shot("light-zh-yours-to-press");
  then.release();
  await expect(confirm()).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(new RegExp(canvasID));
  await no().click();
  await said("好的，不生成了");
  await finished();
  expect(await started()).toEqual([]);
  const card0 = (await stored()).cards[0];
  expect(card0.requests ?? []).toEqual([]);

  expect(controls.find((c) => c.name === "返回画布列表")).toMatchObject({
    personOnly: true,
  });
  // An entry of the 图片 menu is named by its first line, which the row says
  // too; the line under it is told as its state.
  expect(controls.find((c) => c.name === "导入本机图片")).toMatchObject({
    where: "menu",
    personOnly: true,
    state: "选这台电脑上的图片文件放上来。",
  });
  await expect(
    actions()
      .filter({ hasText: "导入本机图片" })
      .locator(".assist-action-label"),
  ).toHaveText("“导入本机图片” 只能由你来点");
  // What has a tool of its own, or would take the selection, is not listed.
  for (const name of ["图片生成", "视频生成", "添加文字稿", "新建分组"])
    expect(
      controls.filter((c) => c.name.startsWith(name)),
      name,
    ).toEqual([]);
  // Nor what would take back or move the person's work, move the view, or
  // open a text for typing.
  for (const name of [
    "撤销",
    "重做",
    "整理画布",
    "居中",
    "缩小",
    "放大",
    "显示全部",
    "写文字稿",
  ])
    expect(
      controls.filter((c) => c.name.includes(name)),
      name,
    ).toEqual([]);
  // Nothing of the collaboration's own switch is the assistant's to press.
  expect(controls.some((c) => /AI 协作|开启协作|结束协作/.test(c.name))).toBe(
    false,
  );
  expect(controls.some((c) => c.name === "发送")).toBe(false);
  expect(resultsOf(requests[1])).toEqual(['{"ok":true}']);
  expect(resultsOf(requests[2])).toEqual([
    "refused: only the person can press this",
    "refused: only the person can press this",
  ]);
  expect(resultsOf(requests[3])[0]).toBe("declined");
  const refused = panel().locator(".assist-action.is-refused");
  await expect(refused).toHaveCount(2);
  // Each row names the control and says once whose it is.
  for (const row of await refused.all()) {
    const words = (await row.textContent())!;
    expect(words.split("只能由你来点"), words).toHaveLength(2);
    expect(words).toMatch(/“.+”/);
  }
  await shot("light-zh-refused-rows");
});

test("the assistant opens the 图片 menu: 从作品添加 leaves the person's selection, and the menu goes", async () => {
  await open([image("a", 0, 0, 40)]);
  requests.length = 0;
  await card("a").click({ position: { x: 14, y: 14 } });
  await expect(card("a")).toHaveClass(/is-selected/);
  const escape: Step = () => ({ calls: [["press_key", { key: "Escape" }]] });
  script = [
    // Its own menu, which it can also shut again.
    press("图片"),
    escape,
    press("图片"),
    press(/^从作品添加/),
    escape,
    () => ({ text: "看过了。" }),
  ];
  await say("打开作品列表看看");
  await said("看过了");
  await finished();
  for (const i of [1, 2, 3, 4, 5])
    expect(resultsOf(requests[i]), `step ${i}`).toEqual(['{"ok":true}']);
  await expect(page.locator(".canvas-picture-menu")).toHaveCount(0);
  await expect(page.locator(".ant-modal-wrap:visible")).toHaveCount(0);
  await expect(card("a")).toHaveClass(/is-selected/);
  // The row names the entry, not the line under it.
  await expect(
    actions().filter({ hasText: "从作品添加" }).locator(".assist-action-label"),
  ).toContainText("点“从作品添加”");
});

test("the pointer names an entry of the 图片 menu by its name; why an entry is off is told as its state", async () => {
  // A 镜头 with no picture yet: 看大图 in its right-click menu is off.
  await open([
    note("s", 0, 0, "清晨的海边。"),
    {
      id: "h",
      kind: "shot",
      x: 300,
      y: 0,
      w: 340,
      h: 520,
      scriptID: "s",
      order: 1,
      narration: "清晨的海边。",
      visual: "镜头缓缓推进",
      seconds: 4,
    },
  ]);
  requests.length = 0;
  const after = held(() => ({ text: "看过了。" }));
  script = [press("图片"), press(/^从作品添加/), after.step];
  await say("打开作品列表看看");
  await after.arrived;
  await expect(pointer().locator(".assist-intent")).toHaveText(
    "正在点“从作品添加”",
  );
  await shot("light-zh-entry-words");
  after.release();
  await said("看过了");
  await finished();
  await page.keyboard.press("Escape");
  await expect(page.locator(".ant-modal-wrap")).toHaveCount(0);

  // What is off says why, to the model too.
  requests.length = 0;
  const look = held(() => ({
    calls: [["wait", { seconds: 1, reason: "看菜单" }]],
  }));
  let controls: (SeenControl & { state?: string })[] = [];
  script = [
    look.step,
    (seen) => {
      controls = seen.controls;
      return { text: "看到了。" };
    },
  ];
  await say("看看右键菜单");
  await look.arrived;
  await card("h").click({ button: "right", position: { x: 14, y: 14 } });
  await expect(page.locator(".canvas-menu")).toBeVisible();
  look.release();
  await said("看到了");
  await finished();
  // (Nothing is being made, so it is not let wait.)
  expect(lastResults()).toEqual([NOT_WAITED]);
  const off = controls.find((c) => c.where === "menu" && c.off)!;
  expect(off.name).toBe("看大图");
  expect(off.state).toContain("还没有");
});

test("a 图片 menu the person opened is not shut by the assistant's press; its own it may shut", async () => {
  await open([image("a", 0, 0, 40)]);
  requests.length = 0;
  const first = held(press("图片"));
  script = [first.step, () => ({ text: "看过了。" })];
  await say("打开作品列表看看");
  await first.arrived;
  // The person opens the menu meanwhile.
  await pictureButton(page).click();
  await expect(page.locator(".canvas-picture-menu")).toHaveCount(1);
  first.release();
  await said("看过了");
  await finished();
  expect(resultsOf(requests[1])[0]).toContain("这个窗口或菜单是你打开的");
  await expect(page.locator(".canvas-picture-menu")).toHaveCount(1);
  await page.locator(".canvas-picture-menu [role=menuitem]").first().focus();
  await page.keyboard.press("Escape");
  await expect(page.locator(".canvas-picture-menu")).toHaveCount(0);

  requests.length = 0;
  script = [press("图片"), press("图片"), () => ({ text: "又关上了。" })];
  await say("自己打开再关上");
  await said("又关上了");
  await finished();
  for (const i of [1, 2])
    expect(resultsOf(requests[i]), `step ${i}`).toEqual(['{"ok":true}']);
  await expect(page.locator(".canvas-picture-menu")).toHaveCount(0);
});

test("a control that opens a confirmation waits for the person, and a plain one is pressed", async () => {
  await open([
    note("s", 0, 0, "一段已经写好的旁白。"),
    gen("g", 320, 0, { prompt: "一盏灯" }),
  ]);
  requests.length = 0;
  // The card the person has selected: its composer's send is a control.
  await card("g").click({ position: { x: 14, y: 10 } });
  await expect(card("g")).toHaveClass(/is-selected/);
  let send: SeenControl | undefined;
  script = [
    // The card's own send is the person's.
    (seen) => {
      send = seen.controls.find((c) => c.name.startsWith("生成 1 张"))!;
      return { calls: [["press", { control: send.id }]] };
    },
    // A button of a script's steps may be pressed: it asks before it does.
    press("拆成镜头"),
    (seen) => ({
      calls: [
        [
          "press",
          {
            control: seen.controls.find((c) => c.name.includes("小地图"))!.id,
          },
        ],
      ],
    }),
    () => ({ text: "看过了。" }),
  ];
  await say("按一下发送");
  await expect(confirm()).toContainText("拆成镜头？", { timeout: 20_000 });
  await no().click();
  await said("看过了");
  await finished();
  expect(send).toMatchObject({ personOnly: true });
  expect(resultsOf(requests[1])).toEqual([
    "refused: only the person can press this",
  ]);
  expect(resultsOf(requests[2])[0]).toBe('{"ok":true,"person":"declined"}');
  expect(resultsOf(requests[3])[0]).toBe('{"ok":true}');
  await page.getByRole("button", { name: "显示小地图" }).click();
  expect(await started()).toEqual([]);
  // The person's selection is still theirs.
  await expect(card("g")).toHaveClass(/is-selected/);
});

test("重试 on a card that failed is the person's: refused and ringed, no confirmation", async () => {
  await open([gen("g", 200, 80, { prompt: "一盏灯", requests: ["r-failed"] })]);
  await page.evaluate(() => {
    const w = window as unknown as Record<string, any>;
    w.__qa.answers["r-failed"] = { state: "failed", error: "内容没有通过审核" };
    w.runtime.EventsEmit("tasks:changed");
  });
  await expect(card("g")).toContainText("没做成");
  requests.length = 0;
  let retry: SeenControl | undefined;
  const after = held(() => ({ text: "重试由你来点。" }));
  script = [
    (seen) => {
      retry = seen.controls.find((c) => c.name === "重试")!;
      return { calls: [["press", { control: retry.id }]] };
    },
    after.step,
  ];
  await say("再试一次");
  await after.arrived;
  await expect(ring()).toBeVisible();
  after.release();
  await said("由你来点");
  await finished();
  expect(retry).toMatchObject({ personOnly: true });
  expect(resultsOf(requests[1])).toEqual([
    "refused: only the person can press this",
  ]);
  await expect(confirm()).toHaveCount(0);
  expect(await started()).toEqual([]);
});

test("a window of the canvas: filled in, its paid button refused, closed with Escape", async () => {
  // An image model, so that the window has its paid button.
  await go("SaveConnection", {
    name: "QA 图片模型",
    baseURL: `http://127.0.0.1:${(server.address() as { port: number }).port}/img/v1`,
    model: "qa-image",
    key: "qa-img-key",
  });
  await open([image("a", 0, 0, 40)]);
  requests.length = 0;
  let window: Seen | undefined;
  script = [
    press("图片"),
    press(/^一次生成多张/),
    (seen) => {
      window = seen;
      const field = seen.controls.find((c) => c.role === "textbox")!;
      const paid = seen.controls.find((c) => /^生成 \d+ 张/.test(c.name))!;
      return {
        calls: [
          ["type_text", { control: field.id, text: "窗台上的一只猫" }],
          ["press", { control: paid.id }],
        ],
      };
    },
    () => ({ calls: [["press_key", { key: "Escape" }]] }),
    () => ({ text: "窗口关上了。" }),
  ];
  await say("打开生成图片窗口看看");
  await said("窗口关上了");
  await finished();
  expect(window!.dialog).toEqual({ title: "一次生成多张", personOnly: false });
  expect(window!.controls.every((c) => c.where !== "toolbar")).toBe(true);
  expect(
    window!.controls.find((c) => /^生成 \d+ 张/.test(c.name)),
  ).toMatchObject({ personOnly: true });
  expect(resultsOf(requests[3])).toEqual([
    '{"ok":true}',
    "refused: only the person can press this",
  ]);
  expect(resultsOf(requests[4])).toEqual(['{"ok":true}']);
  await expect(page.locator(".ant-modal-wrap:visible")).toHaveCount(0);
  expect((await stored()).cards).toHaveLength(1);
  expect(pictures).toBe(0);
});

const generate: Step = (seen) => ({
  calls: [["request_generation", { card: refOf(seen, "image_gen") }]],
});

test("words being typed in the panel stay there: the confirmation waits for a pause, and no key under the fingers answers it", async () => {
  await open([gen("g", 200, 80, { prompt: "一盏灯" })]);
  requests.length = 0;
  const first = held(generate);
  script = [first.step, () => ({ text: "好的。" })];
  await say("生成吧");
  await first.arrived;
  const words = "等 一 下 ， 我 还 有 几 句 话 要 说 ";
  await box().click();
  await page.keyboard.type(words.slice(0, 6), { delay: 120 });
  first.release();
  // The confirmation is due now, while they go on typing.
  await page.keyboard.type(words.slice(6), { delay: 120 });
  expect(await qa<number>("planning")).toBe(1);
  await expect(confirm()).toHaveCount(0);
  await expect(box()).toHaveValue(words);
  await expect(box()).toBeFocused();
  // They pause: it opens, with the keyboard on no button of it.
  await expect(confirm()).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(600);
  await expect(confirm().locator("button:focus")).toHaveCount(0);
  await page.keyboard.press("Space");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
  await expect(confirm()).toBeVisible();
  await no().click();
  await finished();
  expect(lastResults()[0]).toBe("declined");
  expect(await started()).toEqual([]);
  // And they are back in their box.
  await expect(box()).toBeFocused();
  await expect(box()).toHaveValue(words);
});

/** The plan of the shots' images, answered after a while: a call of the program
 * still waiting, as a real slow one is. window.__shotPlans counts the asks. */
const slowShotPlan = (ms: number) =>
  page.evaluate((ms) => {
    const w = window as unknown as Record<string, any>;
    w.__shotPlans = 0;
    w.go.main.App.PlanShotImages = async () => {
      w.__shotPlans++;
      w.wails.callbacks["qa.shot-plan"] = {};
      await new Promise((r) => setTimeout(r, ms));
      delete w.wails.callbacks["qa.shot-plan"];
      return {
        shots: 3,
        images: 3,
        cut: 0,
        line: { ready: true, connectionName: "QA" },
      };
    };
  }, ms);
const shotPlans = () =>
  page.evaluate(
    () => (window as unknown as Record<string, any>).__shotPlans as number,
  );
/** A button of a script's steps whose confirmation comes after its plan. */
const drawAll = "为全部镜头出图";

/** A turn that asks for a confirmation, or presses a button that opens one, is
 * ended while the cost is still worked out: no window afterwards. */
async function endedWhilePlanning(end: () => Promise<unknown>) {
  // The one the assistant asks for.
  await open([gen("g", 200, 80, { prompt: "一盏灯" })]);
  await qa("planDelay", 2500);
  script = [generate];
  await say("生成吧");
  await expect.poll(() => qa<number>("planning")).toBe(1);
  await end();
  await qa("planDelay", 0);
  // And the one a press opens.
  await open(splitScript());
  await slowShotPlan(2500);
  script = [press(drawAll)];
  await say("出图吧");
  await expect.poll(shotPlans).toBe(1);
  await end();
}

test("停止 while the cost is worked out: no confirmation opens afterwards, asked for or pressed", async () => {
  await endedWhilePlanning(async () => {
    await stopTurn();
    await finished();
    await page.waitForTimeout(3500);
    await expect(confirm()).toHaveCount(0);
  });
  expect(await started()).toEqual([]);
  // The person's own press still asks.
  await slowShotPlan(0);
  await page.getByRole("button", { name: drawAll, exact: true }).click();
  await expect(confirm()).toBeVisible();
  await no().click();
});

test("结束协作 while the cost is worked out: no confirmation opens afterwards, asked for or pressed", async () => {
  await endedWhilePlanning(async () => {
    // From the header: not the person's own work on the canvas, or their
    // "press" would let the confirmation through.
    await endCollaboration();
    await page.waitForTimeout(3500);
    await expect(confirm()).toHaveCount(0);
    await toggle().click();
    await finished();
  });
  expect(await started()).toEqual([]);
});

test("结束协作 with a held turn and an open microphone leaves one note", async () => {
  await open();
  // What is said is never written down here: the turn stays held.
  await page.evaluate(() => {
    const app = window.go!.main!.App as unknown as Record<string, unknown>;
    app.AssistTranscribe = () => new Promise(() => {});
  });
  requests.length = 0;
  const first = held(() => ({ text: "慢慢说。" }));
  script = [first.step];
  await say("看看画布");
  await first.arrived;
  const mic = panel().getByRole("button", { name: "语音对话", exact: true });
  await mic.click();
  await expect(mic).toHaveAttribute("aria-pressed", "true");
  await page.evaluate(
    (b64) => (window as unknown as Record<string, any>).__assistQA.utter(b64),
    wav(16000, 0.5).toString("base64"),
  );
  await expect(phase()).toHaveText("正在听");
  await expect(panel().locator(".assist-note")).toHaveCount(0);
  await endCollaboration();
  await toggle().click();
  await expect(panel().locator(".assist-note")).toHaveCount(1);
  await expect(mic).toHaveAttribute("aria-pressed", "false");
  await expect(phase()).toHaveText("等待指令");
  // The conversation is still there.
  await expect(log()).toContainText("看看画布");
  first.release();
});

test("once confirmed it stays confirmed, also when Escape closes the window while it is sent", async () => {
  await open([gen("g", 200, 80, { prompt: "一盏灯" })]);
  requests.length = 0;
  await qa("startDelay", 2000);
  script = [generate, () => ({ text: "发出去了。" })];
  await say("生成吧");
  await expect(confirm()).toBeVisible({ timeout: 20_000 });
  await yes().click();
  await page.keyboard.press("Escape");
  await said("发出去了");
  await finished();
  expect(lastResults()[0]).toMatch(/^confirmed: /);
  expect(observationOf(requests[1]).person).not.toContainEqual(
    expect.stringMatching(/^declined/),
  );
  expect(await started()).toHaveLength(1);
});

test("a new message while the confirmation is open withdraws it, and the next tool call works", async () => {
  // (The speech test counts from where the file left it.)
  const before = heardCount;
  await open([
    gen("g", 200, 80, { prompt: "一盏灯" }),
    note("s", 560, 40, "一段已经写好的旁白。"),
  ]);
  // The window covers the panel: their next words are spoken.
  const mic = panel().getByRole("button", { name: "语音对话", exact: true });
  await mic.click();
  await expect(mic).toHaveAttribute("aria-pressed", "true");
  await card("g").click({ position: { x: 14, y: 10 } });
  // The window the assistant asks for, and the one that its press opens.
  for (const [step, row, after] of [
    [
      generate,
      "已关闭生成确认，没有发出",
      ". If the person still wants it, call request_generation again.",
    ],
    [press("拆成镜头"), "拆成镜头", ""],
  ] as const) {
    requests.length = 0;
    script = [
      step,
      (seen) => ({
        calls: [
          [
            "add_card",
            {
              kind: "image_gen",
              text: "一把椅子",
              near: refOf(seen, "image_gen"),
              ratio: "1:1",
              count: 3,
            },
          ],
        ],
      }),
      () => ({ text: "换了一张卡片。" }),
    ];
    await say("生成吧");
    await expect(confirm()).toBeVisible({ timeout: 20_000 });
    heard = "先别生成，换一张卡片";
    await page.evaluate(
      (b64) => (window as unknown as Record<string, any>).__assistQA.utter(b64),
      wav(16000, 0.5).toString("base64"),
    );
    await expect(confirm()).toHaveCount(0);
    await said("换了一张卡片");
    await finished();
    expect(resultsOf(requests[1])[0]).toContain(
      `withdrawn: the turn ended while the confirmation was open, so it was closed; nothing was sent${after}`,
    );
    expect(resultsOf(requests[2])[0]).toContain('"card":');
    // Nothing was sent, and taking the window back is no act of the person.
    expect(await started()).toEqual([]);
    for (const request of requests)
      expect(observationOf(request).person).not.toContainEqual(
        expect.stringMatching(/^(declined|confirmed)/),
      );
    await expect(actions().filter({ hasText: row }).first()).toBeVisible();
    // The card came with its options, in one undo step.
    const made = (await stored()).cards.filter((c) => c.prompt === "一把椅子");
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ ratio: "1:1", count: 3 });
    await undo();
    expect((await stored()).cards.map((c) => c.id)).toEqual(["g", "s"]);
    await card("g").click({ position: { x: 14, y: 10 } });
  }
  // The person's own press asks, and their 取消 closes it as ever.
  await page.getByRole("button", { name: /^生成 1 张/ }).click();
  await expect(confirm()).toBeVisible();
  await no().click();
  await expect(confirm()).toHaveCount(0);
  expect(await started()).toEqual([]);
  heardCount = before;
});

test("an unchanged card is not asked about again by itself; with again true it is, and the person's own 生成 always", async () => {
  await open([gen("g", 200, 80, { prompt: "一盏灯" })]);
  requests.length = 0;
  await qa("repeat", true);
  script = [
    generate,
    (seen) => ({
      calls: [
        ["request_generation", { card: refOf(seen, "image_gen"), again: true }],
      ],
    }),
    () => ({ text: "又做了一次。" }),
  ];
  await say("再生成一次");
  // The only window is the one asked for with again: the first call opened none.
  await expect(confirm()).toBeVisible({ timeout: 20_000 });
  expect(requests).toHaveLength(2);
  expect(resultsOf(requests[1])[0]).toMatch(
    /^unchanged: this card is exactly as it was/,
  );
  await yes().click();
  await said("又做了一次");
  await finished();
  expect(lastResults()[0]).toMatch(/^confirmed: /);
  expect(await started()).toHaveLength(1);
  // The person's own press asks, unchanged or not. (What was sent is over, so
  // that the card can be sent again.)
  const [sent] = await started();
  await page.evaluate(
    ({ sent, asset }) => {
      const w = window as unknown as Record<string, any>;
      w.__qa.answers[sent] = { state: "done", results: [asset] };
      w.runtime.EventsEmit("tasks:changed");
    },
    { sent, asset: assets[0].id },
  );
  await expect
    .poll(async () => (await stored()).cards[0].requests ?? [])
    .toEqual([]);
  await card("g").click({ position: { x: 14, y: 10 } });
  await page.getByRole("button", { name: /^生成 1 张/ }).click();
  await expect(confirm()).toBeVisible();
  await no().click();
  await expect(confirm()).toHaveCount(0);
});

/** A video service of the family that needs the prompt form. (Nothing is sent
 * to it: the cards that generate have stand-ins.) */
const videoService = () =>
  go<{ id: string }>("SaveConnection", {
    kind: "video",
    name: "QA 视频",
    baseURL: `http://127.0.0.1:${(server.address() as { port: number }).port}/vid/v1`,
    model: "h3-enhanced-fast",
    key: "qa-video-key",
  });
/** text: what the reply that asks says to the person. */
const askVideo =
  (plan: (seen: Seen) => object = () => ({}), text = ""): Step =>
  (seen) => ({
    text,
    calls: [
      ["request_generation", { card: refOf(seen, "video_gen"), ...plan(seen) }],
    ],
  });
const writeVideo =
  (text: string): Step =>
  (seen) => ({
    calls: [["write_text", { card: refOf(seen, "video_gen"), text }]],
  });

test("a video prompt in the wrong form: the model is told at once, and no payment is asked for", async () => {
  const video = await videoService();
  try {
    await open([{ id: "v", kind: "videogen", x: 200, y: 80, w: 320, h: 300 }]);
    requests.length = 0;
    // (A wrong form is told before a size plan is asked for.)
    script = [
      writeVideo("雨水里的一只纸船，顺着水沟漂下去。"),
      askVideo(),
      () => ({ text: "写法不对，还不能生成。" }),
    ];
    await say("做一段纸船的视频");
    await said("写法不对");
    await finished();
    const told = JSON.parse(resultsOf(requests[1])[0]);
    expect(told).toEqual({
      ok: true,
      form: expect.stringMatching(
        /^The prompt has none of the field names of form A/,
      ),
      note: "the text is on the card, but request_generation will refuse it until the form is right",
    });
    expect(resultsOf(requests[2])[0]).toBe(
      `blocked: the prompt does not have the form this video model needs: ${told.form} Fix it with write_text, then ask again. If the person wants exactly their own words sent, leave them as they are: only they can send them, with the card's own send button.`,
    );
    await expect(confirm()).toHaveCount(0);
    expect((await stored()).cards[0].prompt).toBe(
      "雨水里的一只纸船，顺着水沟漂下去。",
    );

    // Nor can it be had by pressing the card's own button: on a video card
    // that one is the person's.
    await card("v").click({ position: { x: 14, y: 10 } });
    let send: Seen["controls"][number] | undefined;
    script = [
      (seen) => {
        send = seen.controls.find(
          (c) => c.where === "composer" && c.name === "生成视频",
        )!;
        return { calls: [["press", { control: send.id }]] };
      },
      () => ({ text: "那个按钮由你来点。" }),
    ];
    await say("按一下生成");
    await said("由你来点");
    await finished();
    expect(send).toMatchObject({ personOnly: true });
    expect(lastResults()).toEqual(["refused: only the person can press this"]);
    await expect(confirm()).toHaveCount(0);

    // Put right, it is offered as ever.
    const right = [
      "integrated_multimodal_description: [Shot 1] Live-action, cinematic, a low-angle close-up of a folded paper boat in a rain-filled stone gutter. Rainwater gathers behind it, lifts it and carries it toward the camera, which holds a static shot. Rain taps on the paper and the water gurgles. No text or watermarks appear anywhere in the frame.",
      "overall_soundscape: Steady rain on asphalt and water running in a stone gutter.",
      "non_diegetic_music: N/A",
    ].join("\n\n");
    const plan = () => ({
      view_m: 1,
      subjects: [{ name: "纸船", size_m: 0.2, shown_as: "shape" }],
    });
    script = [
      writeVideo(right),
      askVideo(plan, "画面是纸船顺着水沟漂下去，纸船按二十厘米算。"),
      () => ({ text: "这次可以了。" }),
    ];
    await say("改好再生成");
    await expect(confirm()).toBeVisible({ timeout: 20_000 });
    await no().click();
    await said("这次可以了");
    await finished();
    expect(resultsOf(requests[requests.length - 2])).toEqual(['{"ok":true}']);
    expect(lastResults()[0]).toBe("declined");
    expect(await started()).toEqual([]);
  } finally {
    await go("DeleteConnection", video.id);
  }
});

test("a video the assistant wrote needs a size plan, and the program divides", async () => {
  const video = await videoService();
  try {
    await open(
      [
        image("i", 0, 20, 80),
        { id: "v", kind: "videogen", x: 220, y: 80, w: 320, h: 300 },
      ],
      [["i", "v"]],
    );
    requests.length = 0;
    const sounds = [
      "overall_soundscape:\nA low hum heard inside a ship and muffled thuds through the hull.",
      "non_diegetic_music:\nN/A",
    ];
    // With the close-up of the probe linked in (form B), then without (form A).
    const linked = [
      "subject_definitions:\n<Subject 1> is the probe in <Picture 1>, a dark needle with two short fins.",
      "summary:\n[reference generation] One continuous wide shot in which <Subject 1> crosses a line of warships.",
      "retention_analysis:\n<Subject 1> (appears in [Shot 1]): fully_preserved - the dark needle body and the two fins are kept.",
      "detailed_description:\nThe target video is cinematic 3D CG with hard white light from the left and a palette of black, steel grey and pale blue.\n[Shot 1] An extreme wide shot at eye level frames a line of long grey warships hanging in open space, their hulls filling the lower half of the frame from left to right, with stars behind them. <Subject 1> enters at the left edge, drawn small, and crosses the frame in a straight line toward the right. As it passes each ship in turn, a brief white burst opens along the hull, one after another, and glowing fragments fly off in straight lines. The engines of the ships glow pale blue without any smoke. The camera holds a static shot for the whole clip. A low hum is heard inside a hull. No text, subtitles, titles or watermarks appear anywhere in the frame.",
      ...sounds,
    ].join("\n\n");
    const plain = [
      "integrated_multimodal_description: [Shot 1] Cinematic 3D CG, an extreme wide shot at eye level of a line of long grey warships in open space, filling the lower half of the frame from left to right under hard white light. A hair-thin straight streak of light enters at the left edge and crosses toward the right, and along each hull a brief white burst opens, one after another. The camera holds a static shot. A low hum is heard inside a hull. No text or watermarks appear anywhere in the frame.",
      ...sounds,
    ].join("\n\n");
    const fleet = { name: "战舰", size_m: 1200, shown_as: "shape" };
    const probe = { name: "探测器", size_m: 3.5 };
    const point = () => ({
      view_m: 5000,
      subjects: [
        fleet,
        { ...probe, shown_as: "point", object_words: ["probe"] },
      ],
    });
    let picture = "";
    script = [
      writeVideo(linked),
      askVideo(),
      askVideo((seen) => {
        picture = refOf(seen, "image");
        return {
          view_m: 5000,
          subjects: [fleet, { ...probe, shown_as: "shape", picture }],
        };
      }),
      (seen) => ({
        calls: [
          ["disconnect", { from: picture, to: refOf(seen, "video_gen") }],
        ],
      }),
      writeVideo(plain),
      // The plan holds now, and it asks without a word: not offered yet.
      askVideo(point),
      askVideo(point, "画面里舰队逐一爆开，探测器按三米半算，只见一道细光。"),
      () => ({ text: "探测器只画成一道细光。" }),
    ];
    await say("做一段探测器穿过舰队的视频");
    await expect(confirm()).toBeVisible({ timeout: 20_000 });
    expect(resultsOf(requests[6])[0]).toBe(
      "blocked: nothing was said with this request. In the reply that calls request_generation, first tell the person in their language what the clip will show and what is heard, the real sizes you assumed and any picture you left unlinked and why; then call it again in that reply.",
    );
    expect(requests).toHaveLength(7);
    expect(resultsOf(requests[1])).toEqual(['{"ok":true}']);
    expect(resultsOf(requests[2])[0]).toMatch(
      /^blocked: a video you wrote needs a size plan\. Pass view_m /,
    );
    expect(resultsOf(requests[3])[0]).toBe(
      `blocked: 探测器 is 3.5 m in a view 5000 m wide, 1/1429 of the frame: too small to be a shape. Disconnect ${picture} from this card (a picture that shows it large makes the video model draw it large), write it as a dot, a glint or a thin streak, never as a named thing in the prompt, and ask again: it stays in subjects, with shown_as "point" and its object_words.`,
    );
    await no().click();
    await said("一道细光");
    await finished();
    expect(lastResults()).toEqual(["declined"]);
    expect((await stored()).links).toEqual([]);
    expect(await started()).toEqual([]);
  } finally {
    await go("DeleteConnection", video.id);
  }
});

test("a long text is read before it is replaced, and again when the reading is no longer sent", async () => {
  const long = "海风很轻，灯还亮着。".repeat(60);
  await open([note("s", 0, 0, long)]);
  requests.length = 0;
  const writing = (seen: Seen): [string, object] => [
    "write_text",
    { card: refOf(seen, "script"), text: "改过了。" },
  ];
  const reading = (seen: Seen): [string, object] => [
    "read_text",
    { card: refOf(seen, "script") },
  ];
  const write: Step = (seen) => ({ calls: [writing(seen)] });
  const read: Step = (seen) => ({ calls: [reading(seen)] });
  const unseen = `you have seen only the beginning of this card's text (${long.length} characters)`;
  script = [
    write,
    // Told to read first, it does both at once: the words of this writing were
    // made up before the reading had brought anything.
    (seen) => ({ calls: [reading(seen), writing(seen)] }),
    () => ({ text: "读完了。" }),
  ];
  await say("改一下文字稿");
  await said("读完了");
  await finished();
  expect(resultsOf(requests[1])[0]).toContain(unseen);
  expect(resultsOf(requests[2])[0]).toBe(
    `the text of s1 (${long.length} characters):\n${long}`,
  );
  expect(resultsOf(requests[2])[1]).toContain(
    `you asked for this card's text (${long.length} characters) in this same reply and wrote before you had it`,
  );
  await expect(actions().filter({ hasText: "读了文字稿 1的全文" })).toHaveClass(
    /is-done/,
  );
  /** A message that needs no tool. */
  const talk = async (n: number) => {
    const before = requests.length;
    await say(`闲聊第 ${n} 句`);
    await expect.poll(() => requests.length).toBe(before + 1);
    await finished();
  };
  // So many messages later that only 40 turns are sent, the reading is not
  // among them.
  for (let n = 1; n <= 17; n++) await talk(n);
  requests.length = 0;
  script = [write, read, () => ({ text: "又读了一遍。" })];
  await say("改一下文字稿");
  await said("又读了一遍");
  await finished();
  expect(JSON.stringify(requests[0].messages)).not.toContain("read_text");
  expect(resultsOf(requests[1])[0]).toContain(unseen);
  // 新对话: the new one has not read it.
  await panel().getByRole("button", { name: "新对话" }).click();
  requests.length = 0;
  script = [write, read, write, () => ({ text: "这次改好了。" })];
  await say("改一下文字稿");
  await said("这次改好了");
  await finished();
  expect(resultsOf(requests[1])[0]).toContain(unseen);
  // Read, and a reply later, it is replaced.
  expect(resultsOf(requests[3])).toEqual(['{"ok":true}']);
  expect((await stored()).cards[0].text).toBe("改过了。");
});

test("a confirmation whose action failed is withdrawn when the turn ends", async () => {
  await open(splitScript());
  const before = problems.length;
  // The split is refused, at once or when the test lets it be.
  await page.evaluate(() => {
    const w = window as unknown as Record<string, any>;
    w.__split = w.go.main.App.StartSplit;
    w.__splits = [];
    w.go.main.App.StartSplit = () =>
      new Promise((_done, refuse) =>
        w.__splits.push(() => refuse(new Error("QA split refused"))),
      );
  });
  const refuse = () =>
    page.evaluate(() =>
      (window as unknown as Record<string, any>).__splits.shift()(),
    );
  const asked = () =>
    page.evaluate(
      () => (window as unknown as Record<string, any>).__splits.length,
    );
  const failed = () => page.getByText("QA split refused");
  // (The speech test counts from where the file left it.)
  const heardBefore = heardCount;
  await openAdjust(card("s"));
  // The window covers the panel: their next words are spoken.
  const mic = panel().getByRole("button", { name: "语音对话", exact: true });
  await mic.click();
  await expect(mic).toHaveAttribute("aria-pressed", "true");
  // Refused before the next words come, and only after them.
  for (const [count, late] of [
    ["8", false],
    ["9", true],
  ] as const) {
    await countField().click({ trial: true });
    requests.length = 0;
    script = [
      (seen) => ({
        calls: [
          [
            "type_text",
            { control: named(seen, "镜头数"), text: String(count) },
          ],
        ],
      }),
    ];
    await say("改镜头数");
    await expect(confirm()).toBeVisible({ timeout: 20_000 });
    await yes().click();
    await expect.poll(asked).toBe(1);
    if (!late) {
      await refuse();
      // The window stays for another try.
      await expect(failed()).toBeVisible();
      await page.waitForTimeout(500);
      await expect(confirm()).toBeVisible();
    }
    // The next words end the turn.
    script = [() => ({ text: "先放着。" })];
    heard = "先不改了";
    await page.evaluate(
      (b64) => (window as unknown as Record<string, any>).__assistQA.utter(b64),
      wav(16000, 0.5).toString("base64"),
    );
    if (late) {
      // What they confirmed is under way: it is not taken back.
      await said("先放着");
      await finished();
      await expect(confirm()).toBeVisible();
      await refuse();
    }
    await expect(confirm()).toHaveCount(0);
    await said("先放着");
    await finished();
    await page
      .locator(".ant-notification-notice-close")
      .click({ timeout: 5000 });
    await expect(failed()).toHaveCount(0);
  }
  await page.evaluate(() => {
    const w = window as unknown as Record<string, any>;
    w.go.main.App.StartSplit = w.__split;
  });
  // (antd lets the refusal of a confirmation's action go by unhandled.)
  const after = problems.splice(before);
  problems.push(...after.filter((p) => !p.includes("QA split refused")));
  heardCount = heardBefore;
});

test("a window the person opened stays theirs, and Enter presses nothing kept from the assistant", async () => {
  await open([image("a", 0, 0, 40)]);
  requests.length = 0;
  const first = held(() => ({ calls: [["press_key", { key: "Escape" }]] }));
  script = [first.step, () => ({ text: "那是你的窗口。" })];
  await say("把窗口关掉");
  await first.arrived;
  await addPicture(page, "一次生成多张");
  const prompt = page.locator(".ant-modal textarea").first();
  await prompt.fill("我自己写的提示词");
  first.release();
  // (The window covers the panel: the answer is read from the request.)
  await expect.poll(() => requests.length).toBe(2);
  expect(lastResults()[0]).toContain("这个窗口或菜单是你打开的");
  await expect(prompt).toHaveValue("我自己写的提示词");
  await page.keyboard.press("Escape");
  await expect(page.locator(".ant-modal-wrap:visible")).toHaveCount(0);
  await finished();

  // The pointer mode button has the keyboard after their click.
  const second = held(() => ({ calls: [["press_key", { key: "Enter" }]] }));
  script = [second.step, () => ({ text: "那个不归我按。" })];
  await say("按回车");
  await second.arrived;
  const mode = page.locator(".canvas-toolbar button").first();
  await mode.click();
  const pressed = await mode.getAttribute("aria-pressed");
  await expect(mode).toBeFocused();
  second.release();
  await said("那个不归我按");
  await finished();
  expect(lastResults()[0]).toContain("现在没有选中可以按的按钮");
  await expect(mode).toHaveAttribute("aria-pressed", pressed!);
  await mode.click();
});

test("after a press the keyboard is not pulled out of the panel", async () => {
  await open([image("a", 0, 0, 40)]);
  requests.length = 0;
  const first = held((seen) => ({
    calls: [
      [
        "press",
        { control: seen.controls.find((c) => c.name === "收起小地图")!.id },
      ],
    ],
  }));
  script = [first.step, () => ({ text: "收起来了。" })];
  await say("收起小地图");
  await first.arrived;
  await page.locator(".canvas-stage").focus();
  // A call that is slow to be answered keeps the press from settling.
  await page.evaluate(() => {
    (window as unknown as Record<string, any>).wails.callbacks["qa.slow-1"] =
      {};
  });
  first.release();
  const show = page.getByRole("button", { name: "显示小地图" });
  await expect(show).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(400);
  await box().click();
  await page.keyboard.type("he said", { delay: 60 });
  await page.evaluate(() => {
    delete (window as unknown as Record<string, any>).wails.callbacks[
      "qa.slow-1"
    ];
  });
  await said("收起来了");
  await finished();
  await expect(box()).toBeFocused();
  await expect(box()).toHaveValue("he said");
  await show.click();
});

test("the assistant's press that goes to a card far away leaves the keyboard in the box", async () => {
  // A 文字稿 whose one shot has its clip: 去拼成片 goes to the 成片 card, far off.
  const list = [
    {
      id: "s",
      kind: "script",
      x: 0,
      y: 0,
      w: 380,
      h: 448,
      text: "清晨的海边。",
      look: "暖色胶片感",
    },
    {
      id: "h",
      kind: "shot",
      x: 420,
      y: 0,
      w: 340,
      h: 520,
      scriptID: "s",
      order: 1,
      narration: "清晨的海边。",
      visual: "镜头缓缓推进",
      seconds: 4,
      candidates: [assets[0].id],
      chosen: assets[0].id,
      clips: ["clip-1"],
    },
    { id: "f", kind: "film", x: 6000, y: 0, w: 380, h: 640, scriptID: "s" },
  ];
  await open(list, [], undefined, 2);
  requests.length = 0;
  const first = held(press("去拼成片"));
  script = [first.step, () => ({ text: "带你看过去了。" })];
  await say("带我去看成片");
  await first.arrived;
  await expect(box()).toBeFocused();
  first.release();
  await said("带你看过去了");
  await finished();
  // The view has arrived, and the keyboard has not gone with it.
  await expect(card("f")).toBeInViewport();
  await page.waitForTimeout(600);
  await expect(box()).toBeFocused();
  await page.keyboard.type("he said");
  await expect(box()).toHaveValue("he said");
  await shot("light-zh-far-press");

  // Nor from a button of the panel: that press was the assistant's too.
  await open(list, [], undefined, 2);
  requests.length = 0;
  const second = held(press("去拼成片"));
  script = [second.step, () => ({ text: "到了。" })];
  await say("再带我去看成片");
  await second.arrived;
  await panel().getByRole("button", { name: "收起面板" }).focus();
  second.release();
  await said("到了");
  await finished();
  await expect(card("f")).toBeInViewport();
  await page.waitForTimeout(600);
  await expect(card("f")).not.toBeFocused();
  expect(
    await page.evaluate(
      () => !!document.activeElement?.closest(".assist-panel"),
    ),
  ).toBe(true);

  // Their own press on the same button takes the keyboard there, as before.
  await open(list, [], undefined, 2);
  await page.getByRole("button", { name: "去拼成片", exact: true }).click();
  await expect(card("f")).toBeFocused();
});

test("a text being written stays one undo step when the person moves a card meanwhile", async () => {
  await open([note("s", 0, 0, ""), image("a", 0, 560, 40)]);
  requests.length = 0;
  const long = "海风很轻，灯还亮着。".repeat(16);
  script = [
    (seen) => ({
      calls: [["write_text", { card: refOf(seen, "script"), text: long }]],
    }),
    () => ({ text: "写好了。" }),
  ];
  await say("写一段话");
  await expect(card("s")).toContainText("海风很轻", {
    timeout: 20_000,
  });
  await card("a").click({ position: { x: 20, y: 20 } });
  await page.keyboard.press("ArrowRight");
  await said("写好了");
  await finished();
  let doc = await stored();
  expect(doc.cards[0].text).toBe(long);
  const moved = doc.cards[1].x;
  expect(moved).toBeGreaterThan(560);
  // Their Ctrl+Z takes back their nudge, then the whole of what was written.
  await undo();
  doc = await stored();
  expect([doc.cards[0].text, doc.cards[1].x]).toEqual([long, 560]);
  await undo();
  doc = await stored();
  expect([doc.cards[0].text ?? "", doc.cards[1].x]).toEqual(["", 560]);
});

test("the person's selection, focus and open text stay theirs; a card they edit or drag is in use", async () => {
  await open([
    image("a", 0, 0, 40),
    image("b", 1, 220, 40),
    note("s", 440, 40, "原来的字"),
  ]);
  requests.length = 0;
  const first = held((seen) => ({
    calls: [
      ["add_card", { kind: "script", near: refOf(seen, "image") }],
      ["move_cards", { moves: [{ card: refOf(seen, "image"), x: 0, y: 380 }] }],
      ["write_text", { card: refOf(seen, "script"), text: "覆盖掉" }],
    ],
  }));
  script = [first.step, () => ({ text: "挪好了。" })];
  await say("把第一张图挪下去，再改一下文字稿");
  await first.arrived;
  // Now the person goes to the canvas: they open the text of the 文字稿.
  await openStep(card("s"), "script");
  await card("s").locator(".doc-edit").first().click();
  const field = card("s").locator("textarea").first();
  await expect(field).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.type("，我在改");
  first.release();
  await said("挪好了");
  await finished();
  await expect(field).toBeFocused();
  await expect(card("s")).toHaveClass(/is-selected/);
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(1);
  await expect(field).toHaveValue("原来的字，我在改");
  const results = resultsOf(requests[1]);
  expect(results[0]).toContain('"card":"s2"');
  expect(results[1]).toBe('{"ok":true}');
  expect(results[2]).toContain("the person is using this card");
  const doc = await stored();
  expect(doc.cards.find((c) => c.id === "a")!.y).toBe(380);
  expect(doc.cards).toHaveLength(4);
  expect(observationOf(requests[1]).person).toContain("edited s1");

  // And a card they are dragging.
  await field.press("Escape");
  const second = held((seen) => ({
    calls: [
      [
        "move_cards",
        { moves: [{ card: refOf(seen, "image", 1), x: 0, y: 0 }] },
      ],
    ],
  }));
  script = [second.step, () => ({ text: "那张你拿着呢。" })];
  await say("把第二张图挪到左上角");
  await second.arrived;
  const b = (await card("b").boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + 60, b.y + b.height / 2 + 40, {
    steps: 5,
  });
  second.release();
  await said("那张你拿着呢");
  await page.mouse.up();
  await finished();
  expect(lastResults()[0]).toContain("the person is using this card");
  // It went where the person put it, nowhere else.
  const moved = (await stored()).cards.find((c) => c.id === "b")!;
  expect([moved.x, moved.y]).toEqual([280, 80]);
});

test("a card whose prompt the person is in is not asked for, and the row says nothing was requested", async () => {
  await open([gen("g", 200, 80, { prompt: "一盏灯" })]);
  requests.length = 0;
  const first = held(generate);
  script = [first.step, () => ({ text: "等你写完。" })];
  await say("生成吧");
  await first.arrived;
  // Meanwhile their caret goes into the card's prompt box.
  await card("g").click({ position: { x: 14, y: 10 } });
  const prompt = page.locator('[data-composer="g"] textarea');
  await prompt.click();
  await expect(prompt).toBeFocused();
  first.release();
  await said("等你写完");
  await finished();
  expect(lastResults()).toEqual(["the person is using this card (g1)"]);
  // One whole sentence: no window was opened, so nothing 没做成.
  await expect(actions().last().locator(".assist-action-label")).toHaveText(
    "没有请求生成：出图卡片 1",
  );
  await shot("light-zh-not-requested");
  await expect(confirm()).toHaveCount(0);
  expect(await started()).toEqual([]);
});

test("takeover: pressing the card being worked on pauses; 继续 looks again; elsewhere does not", async () => {
  await open([note("s", 0, 0, ""), image("a", 0, 560, 40)]);
  requests.length = 0;
  const long = "海风很轻，灯还亮着。".repeat(16);
  script = [
    (seen) => ({
      calls: [["write_text", { card: refOf(seen, "script"), text: long }]],
    }),
  ];
  await say("写一段话");
  // Working elsewhere while it writes does not pause it.
  await expect(card("s")).toContainText("海风很轻", { timeout: 20_000 });
  await card("a").click({ position: { x: 20, y: 20 } });
  await finished();
  expect((await stored()).cards[0].text).toBe(long);
  await expect(log()).not.toContainText("你已接管");

  script = [
    (seen) => ({
      calls: [
        ["write_text", { card: refOf(seen, "script"), text: long + long }],
      ],
    }),
  ];
  const before = requests.length;
  await say("再长一点");
  // (The card says how long its text is; the save comes after the writing.)
  await expect
    .poll(
      async () =>
        Number((await card("s").textContent())!.match(/(\d+) 字/)?.[1] ?? 0),
      { intervals: [40] },
    )
    .toBeGreaterThan(long.length);
  // The person presses on the very card.
  await card("s").click({ position: { x: 14, y: 10 } });
  await expect(phase()).toHaveText("已暂停");
  await expect(log()).toContainText(
    "你已接管，AI 已暂停。改好后按“继续”或再发一句话，我接着做。",
  );
  await expect(page.locator(".assist-host .assist-toast")).toContainText(
    "你已接管",
  );
  await shot("light-zh-takeover");
  const part = (await stored()).cards[0].text!;
  expect(part.length).toBeLessThan(long.length * 2);
  await page.waitForTimeout(600);
  expect((await stored()).cards[0].text).toBe(part);
  expect(requests).toHaveLength(before + 1);

  script = [() => ({ text: "好，我接着看。" })];
  // (继续 is also where 发送 is; this one is the head's.)
  await panel()
    .locator(".assist-head")
    .getByRole("button", { name: "继续", exact: true })
    .click();
  await said("好，我接着看");
  await finished();
  const again = requests[requests.length - 1];
  expect(resultsOf(again)[0]).toMatch(
    /the person took over after \d+ of \d+ characters|interrupted/,
  );
  expect(observationOf(again).cards[0].selected).toBe(true);
});

test("a new message mid-turn steers; 停止 ends it", async () => {
  await open();
  requests.length = 0;
  const first = held(() => ({
    calls: [["add_card", { kind: "script" }]],
  }));
  script = [first.step, () => ({ text: "改成加分组。" })];
  await say("加一张文字稿");
  await first.arrived;
  await say("算了，先别加");
  await said("改成加分组");
  first.release();
  await finished();
  expect(await cards().count()).toBe(0);
  const merged = requests[1].messages[requests[1].messages.length - 1].content
    .map((b) => String(b.text))
    .join("\n");
  expect(merged).toContain("算了，先别加");

  // On an idle canvas there is nothing to wait for, and no row says it waited.
  const wait: Step = () => ({
    calls: [["wait", { seconds: 20, reason: "等一等" }]],
  });
  script = [wait, () => ({ text: "没有在做的东西。" })];
  // (等一下 alone would be the word for 暂停, obeyed without the model.)
  await say("看看进度");
  await said("没有在做的东西");
  await finished();
  expect(lastResults()).toEqual([NOT_WAITED]);
  await expect(actions().filter({ hasText: "等一等" })).toHaveCount(0);

  // With a picture being made it waits, until it is stopped.
  await open([gen("g", 200, 80, { prompt: "一盏灯", requests: ["r-slow"] })]);
  const before = requests.length;
  script = [wait];
  await say("看看进度");
  await expect(phase()).toHaveText("等待中", { timeout: 20_000 });
  await stopTurn();
  await finished();
  await expect(log()).toContainText("已停下");
  await page.waitForTimeout(500);
  expect(requests).toHaveLength(before + 1);
});

test("wait waits for the pictures asked for from the toolbar, and not for ones that did not come", async () => {
  const images = await go<{ id: string }>("SaveConnection", {
    name: "QA 图片模型（等待）",
    baseURL: `http://127.0.0.1:${(server.address() as { port: number }).port}/img/v1`,
    model: "qa-image",
    key: "qa-img-key",
  });
  try {
    await open();
    // Nothing is sent: the two calls of the program for it are stood in for.
    await page.evaluate(() => {
      const w = window as unknown as Record<string, any>;
      w.__pictures = "waiting";
      w.go.main.App.GenerateCanvasImage = async () => {};
      w.go.main.App.CanvasImageStates = async (ids: string[]) =>
        ids.map((requestID) => ({
          requestID,
          state: w.__pictures,
          assetIDs: [],
          failed: 0,
          startedAt: new Date().toISOString(),
        }));
    });
    // The person's own request: places on the canvas, no card.
    await addPicture(page, "一次生成多张");
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("画面描述").fill("窗台上的一只猫");
    await dialog.getByRole("button", { name: /^生成 \d+ 张$/ }).click();
    const places = page.locator(".canvas-slot");
    await expect(places.first()).toBeVisible();
    await expect(cards()).toHaveCount(0);

    const wait: Step = () => ({
      calls: [["wait", { seconds: 1, reason: "等图出来" }]],
    });
    requests.length = 0;
    script = [wait, () => ({ text: "还在做。" })];
    await say("等图出来");
    await said("还在做");
    await finished();
    expect(lastResults()).toEqual(['{"waited":1}']);

    // They failed: the places stay, and there is nothing left to wait for.
    await page.evaluate(() => {
      const w = window as unknown as Record<string, any>;
      w.__pictures = "failed";
      w.runtime.EventsEmit("tasks:changed");
    });
    await expect(places.first()).toContainText("图片没有生成");
    script = [wait, () => ({ text: "那次没做成。" })];
    await say("再等一下看看");
    await said("那次没做成");
    await finished();
    expect(lastResults()).toEqual([NOT_WAITED]);
  } finally {
    await go("DeleteConnection", images.id);
  }
});

test("delete_cards asks in the panel: 不允许 keeps them, 允许 deletes them, undo brings them back", async () => {
  await open([image("a", 0, 0, 40), image("b", 1, 220, 40)]);
  requests.length = 0;
  const both: Step = (seen) => ({
    calls: [
      [
        "delete_cards",
        { cards: [refOf(seen, "image"), refOf(seen, "image", 1)] },
      ],
    ],
  });
  script = [both, () => ({ text: "那就留着。" })];
  await say("删掉两张图");
  const allow = panel().getByRole("button", { name: "允许", exact: true });
  const deny = panel().getByRole("button", { name: "不允许", exact: true });
  await expect(deny).toBeVisible({ timeout: 20_000 });
  await expect(panel()).toContainText("删除这 2 张卡片吗？");
  await shot("light-zh-approval");
  await deny.click();
  await said("那就留着");
  await finished();
  expect(resultsOf(requests[1])[0]).toBe("declined");
  await expect(cards()).toHaveCount(2);

  script = [both, () => ({ text: "删掉了。" })];
  await say("还是删掉吧");
  await expect(allow).toBeVisible({ timeout: 20_000 });
  await allow.click();
  await said("删掉了");
  await finished();
  await expect(cards()).toHaveCount(0);
  await undo();
  await expect(cards()).toHaveCount(2);
});

test("a delete by the assistant has no toast with 撤销 and is not announced as the person's", async () => {
  await open(splitScript());
  requests.length = 0;
  script = [
    (seen) => ({
      calls: [["delete_cards", { cards: [refOf(seen, "script")] }]],
    }),
    () => ({ text: "删掉了。" }),
  ];
  await say("把文字稿删掉");
  await panel().getByRole("button", { name: "允许", exact: true }).click();
  await said("删掉了");
  await finished();
  // The shots went with their script: four cards, by the assistant's own hand.
  await expect(cards()).toHaveCount(0);
  await expect(page.locator(".canvas-arrange-toast")).toHaveCount(0);
  await expect(
    page
      .locator('.canvas-editor > [role="status"]')
      .filter({ hasText: "已删除" }),
  ).toHaveCount(0);
});

test("the drawn pointer goes to the card it works on, takes no pointer events and sends none", async () => {
  await open([image("a", 0, 500, 260)]);
  requests.length = 0;
  await page.evaluate(() => {
    const w = window as unknown as Record<string, any>;
    w.__events = [];
    const stage = document.querySelector(".canvas-stage")!;
    for (const name of [
      "pointerdown",
      "pointerup",
      "pointermove",
      "mousedown",
      "mouseup",
      "click",
      "dblclick",
      "contextmenu",
    ])
      stage.addEventListener(name, () => w.__events.push(name), true);
  });
  const after = held(() => ({ text: "看到了。" }));
  script = [
    (seen) => ({
      calls: [
        ["point_at", { cards: [refOf(seen, "image")], note: "就是这一张" }],
      ],
    }),
    after.step,
  ];
  await say("第一张图在哪");
  await after.arrived;
  await expect(pointer()).toBeVisible();
  await expect(ring()).toBeVisible();
  await expect(pointer()).toContainText("看这里");
  await expect(ring()).toContainText("就是这一张");
  await shot("light-zh-pointer");
  const where = await page.evaluate(() => {
    const tip = document
      .querySelector(".assist-host .assist-pointer")!
      .getBoundingClientRect();
    const at = document
      .querySelector('[data-card="a"]')!
      .getBoundingClientRect();
    const under = document.elementFromPoint(tip.left + 4, tip.top + 4);
    return {
      inside:
        tip.left >= at.left &&
        tip.left <= at.right &&
        tip.top >= at.top &&
        tip.top <= at.bottom,
      canvas: !!under?.closest(".canvas-stage"),
      events: (window as unknown as Record<string, any>).__events as string[],
    };
  });
  expect(where).toEqual({ inside: true, canvas: true, events: [] });
  after.release();
  await finished();
  // The turn over, it stays on the card (its words gone), and its home beside
  // the panel's name says that it is out.
  await expect(pointer()).not.toContainText("看这里");
  await expect(pointer()).toBeVisible();
  await expect(panel().locator(".assist-home")).toHaveClass(/is-away/);
});

/** A 文字稿 that is split into three shots (stacked, so that all are drawn). */
const splitScript = (): unknown[] => [
  note("s", 0, 0, "清晨的海边，风很轻。她沿着沙滩慢慢走。今天重新开始。"),
  ...[1, 2, 3].map((order) => ({
    id: `h${order}`,
    kind: "shot",
    x: 420,
    y: 0,
    w: 340,
    h: 520,
    scriptID: "s",
    order,
    narration: "清晨的海边。",
    visual: "清晨的海边，镜头缓缓推进",
    seconds: 4,
  })),
];
const countField = () => card("s").locator("[data-count-input]");
const named = (seen: Seen, name: string | RegExp) =>
  seen.controls.find((c) =>
    typeof name === "string" ? c.name === name : name.test(c.name),
  )!.id;
const press =
  (name: string | RegExp): Step =>
  (seen) => ({ calls: [["press", { control: named(seen, name) }]] });
/** A call of the program that does not answer until it is let go. */
const pending = (on: boolean) =>
  page.evaluate((on) => {
    const calls = (window as unknown as Record<string, any>).wails.callbacks;
    if (on) calls["qa.slow-held"] = {};
    else delete calls["qa.slow-held"];
  }, on);
/** The number of shots the person fills in themselves. */
async function ask(count: string) {
  await countField().click();
  await countField().fill(count);
  await countField().press("Enter");
}

test("after a press of the assistant, the person's own 镜头数 still asks them", async () => {
  await open(splitScript());
  requests.length = 0;
  await openStep(card("s"), "shots");
  script = [press("调整镜头节奏与镜头数"), () => ({ text: "在这里改。" })];
  await say("镜头数在哪改");
  await said("在这里改");
  await finished();
  await ask("8");
  await expect(confirm()).toBeVisible();
  await no().click();
  await expect(confirm()).toHaveCount(0);

  // Also while the assistant's press is still being answered.
  const first = held(press("收起小地图"));
  script = [first.step, () => ({ text: "收起来了。" })];
  await say("收起小地图");
  await first.arrived;
  await pending(true);
  first.release();
  await expect(page.getByRole("button", { name: "显示小地图" })).toBeVisible();
  await ask("5");
  await expect(confirm()).toBeVisible({ timeout: 3000 });
  await no().click();
  await pending(false);
  await said("收起来了");
  await finished();
  // Their answer is not told as the answer to the assistant's press.
  expect(lastResults()[0]).toBe('{"ok":true}');
});

test("type_text that commits a field goes the way of a press: it waits, keeps the keyboard and tells their choice", async () => {
  await open(splitScript());
  requests.length = 0;
  await openAdjust(card("s"));
  // The assistant lists a control only while it can be reached (nothing over its
  // middle): the panel that slid in and the view that stepped aside must have
  // come to rest, or this look does not have the field yet.
  await countField().click({ trial: true });
  const first = held((seen) => ({
    calls: [["type_text", { control: named(seen, "镜头数"), text: "8" }]],
  }));
  script = [first.step, () => ({ text: "好的。" })];
  await say("改成八个镜头");
  await first.arrived;
  const words = "等 一 下 ， 我 还 有 话 要 说 ";
  await box().click();
  await page.keyboard.type(words.slice(0, 6), { delay: 120 });
  first.release();
  await page.keyboard.type(words.slice(6), { delay: 120 });
  await expect(confirm()).toHaveCount(0);
  await expect(box()).toHaveValue(words);
  await expect(box()).toBeFocused();
  await expect(confirm()).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(600);
  await expect(confirm().locator("button:focus")).toHaveCount(0);
  expect(requests).toHaveLength(1);
  await no().click();
  await finished();
  expect(lastResults()[0]).toBe('{"ok":true,"person":"declined"}');
});

test("the person's own 生成 is not held back by a press the assistant makes while their cost is worked out", async () => {
  await open([gen("g", 200, 80, { prompt: "一盏灯" })]);
  requests.length = 0;
  await card("g").click({ position: { x: 14, y: 10 } });
  const first = held(press("收起小地图"));
  script = [first.step, () => ({ text: "收起来了。" })];
  await say("收起小地图");
  await first.arrived;
  await qa("planDelay", 3000);
  await page.getByRole("button", { name: /^生成 1 张/ }).click();
  first.release();
  await expect(page.getByRole("button", { name: "显示小地图" })).toBeVisible();
  // They go on in the panel while their cost is still being worked out.
  await box().click();
  await page.keyboard.type("好了吗", { delay: 100 });
  await expect(confirm()).toBeVisible({ timeout: 10_000 });
  await no().click();
  await qa("planDelay", 0);
  await said("收起来了");
  await finished();
  expect(lastResults()[0]).toBe('{"ok":true}');
});

test("停止 also holds the confirmation of a press that was already told as done", async () => {
  await open(splitScript());
  requests.length = 0;
  // A button of their own, and then a slow call that is none of its doing (a
  // cost line, say): that does not make the next question theirs.
  await page.getByRole("button", { name: "收起小地图" }).click();
  await page.waitForTimeout(150);
  await pending(true);
  await slowShotPlan(11_000);
  const next = held(() => ({ text: "按了。" }));
  script = [press(drawAll), next.step];
  await say("按一下出图");
  // The press is told as done while the cost is still being worked out.
  await next.arrived;
  expect(lastResults()[0]).toBe('{"ok":true}');
  await stopTurn();
  await finished();
  await page.waitForTimeout(5000);
  await expect(confirm()).toHaveCount(0);
  next.release();
  await pending(false);
  expect(await shotPlans()).toBe(1);
});

test("a stopped request of the assistant does not make the card busy for the person", async () => {
  await open([gen("g", 200, 80, { prompt: "一盏灯" })]);
  await qa("planDelay", 4000);
  script = [generate];
  await say("生成吧");
  await expect.poll(() => qa<number>("planning")).toBe(1);
  await stopTurn();
  await finished();
  await card("g").click({ position: { x: 14, y: 10 } });
  await page.getByRole("button", { name: /^生成 1 张/ }).click();
  await expect(confirm()).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText("这张卡片正在生成")).toHaveCount(0);
  await no().click();
  await qa("planDelay", 0);
  expect(await started()).toEqual([]);
});

test("a clock running in a window does not hide that nothing changes", async () => {
  await go("SaveConnection", {
    name: "QA 图片模型二",
    baseURL: `http://127.0.0.1:${(server.address() as { port: number }).port}/img/v1`,
    model: "qa-image",
    key: "qa-img-key",
  });
  await open([image("a", 0, 0, 40)]);
  requests.length = 0;
  let paid = "";
  const refused: Step = (seen) => {
    paid ||= named(seen, /^生成 \d+ 张/);
    return { calls: [["press", { control: paid }]] };
  };
  const first = held(refused);
  // (Slow enough that the counter has moved on between two of them.)
  const later: Step = async (seen, results) => {
    await new Promise((r) => setTimeout(r, 200));
    return refused(seen, results);
  };
  script = [press("图片"), press(/^一次生成多张/), first.step, later, later];
  await say("打开生成图片窗口");
  await first.arrived;
  // A seconds counter, as 帮我写旁白 shows while it waits.
  await page.evaluate(() => {
    const w = window as unknown as Record<string, any>;
    const clock = document.createElement("span");
    clock.setAttribute("data-draft-elapsed", "");
    [...document.querySelectorAll<HTMLElement>(".ant-modal-body")]
      .find((body) => body.getClientRects().length)!
      .append(clock);
    let n = 0;
    w.__clock = setInterval(() => (clock.textContent = `${++n} s`), 30);
  });
  first.release();
  await said("同一步做了几次都没有变化");
  await finished();
  expect(requests).toHaveLength(5);
  await page.evaluate(() =>
    clearInterval((window as unknown as Record<string, any>).__clock),
  );
  await page.keyboard.press("Escape");
  await expect(page.locator(".ant-modal-wrap:visible")).toHaveCount(0);
});

test("a question asked while the panel is closed is said on its button", async () => {
  await open([image("a", 0, 0, 40)]);
  requests.length = 0;
  const first = held((seen) => ({
    calls: [["delete_cards", { cards: [refOf(seen, "image")] }]],
  }));
  script = [first.step, () => ({ text: "那就留着。" })];
  await say("删掉它");
  await first.arrived;
  await panel().getByRole("button", { name: "收起面板" }).click();
  await expect(toggle()).toHaveAccessibleName("AI 协作中");
  first.release();
  await expect(toggle()).toHaveAccessibleName("AI 协作中 · 等你回答");
  await expect(toggle()).toHaveText("AI 协作中 · 等你回答");
  await expect(page.locator("[data-assist-waiting]")).toHaveText(
    "AI 协作中 · 等你回答",
  );
  await toggle().click();
  await expect(toggle()).toHaveAccessibleName("AI 协作中");
  await panel().getByRole("button", { name: "不允许", exact: true }).click();
  await said("那就留着");
  await finished();
});

test("an answer that arrives while the panel is closed is said on its button", async () => {
  await open([image("a", 0, 0, 40)]);
  requests.length = 0;
  const last = held(() => ({ text: "这张图可以直接用。" }));
  script = [last.step];
  await say("看看这张图");
  await last.arrived;
  await panel().getByRole("button", { name: "收起面板" }).click();
  await expect(toggle()).toHaveAccessibleName("AI 协作中");
  last.release();
  await expect(toggle()).toHaveAccessibleName("AI 协作中 · 有新回复");
  await expect(toggle()).toHaveText("AI 协作中 · 有新回复");
  await expect(page.locator("[data-assist-waiting]")).toHaveText(
    "AI 协作中 · 有新回复",
  );
  await expect(panel()).toHaveCount(0);
  await shot("light-zh-new-reply");
  await toggle().click();
  await expect(toggle()).toHaveAccessibleName("AI 协作中");
  await expect(page.locator("[data-assist-waiting]")).toHaveText("");
  await expect(log()).toContainText("这张图可以直接用");
});

const reading = (speak: boolean) =>
  go("SetAssistSettings", { lineID, voice: "", speak, consent: true });
/** What the program was given to play (the stand-in loudspeaker of QA). */
const sounds = () =>
  page.evaluate(
    () =>
      (window as unknown as Record<string, any>).__assistQA.sounds as {
        stopped: boolean;
      }[],
  );

test("of a turn of several steps only the start and the result are synthesized", async () => {
  await reading(true);
  await open();
  spoken.length = 0;
  // Held until the opening has been read, so that it is not replaced first.
  const second = held(() => ({
    text: "第一张加好了。",
    calls: [["add_card", { kind: "script" }]],
  }));
  script = [
    () => ({
      text: "我先看看画布。然后加两张卡片。",
      calls: [["add_card", { kind: "script" }]],
    }),
    second.step,
    () => ({ text: "第二张也好了。", calls: [["arrange", {}]] }),
    () => ({ text: "都加好了。两张卡片。还要改哪里就告诉我。" }),
  ];
  await say("加两张文字稿");
  await second.arrived;
  await expect.poll(async () => (await sounds()).length).toBe(1);
  second.release();
  await said("都加好了");
  await finished();
  await expect.poll(async () => (await sounds()).length).toBe(3);
  // Up to 0.9.21 all seven sentences of the four replies were.
  expect(spoken).toEqual(["我先看看画布。", "都加好了。", "两张卡片。"]);
  await reading(false);
});

test("closing the panel stops the reading aloud", async () => {
  await reading(true);
  await open();
  spoken.length = 0;
  const long = Array.from({ length: 24 }, (_, i) => `这是第${i + 1}句。`);
  const result = held(() => ({ text: long.join("") }));
  script = [
    () => ({
      text: "我先加一张。",
      calls: [["add_card", { kind: "script" }]],
    }),
    result.step,
  ];
  await say("念一段长的");
  await result.arrived;
  await expect.poll(async () => (await sounds()).length).toBe(1);
  // The opening is over (a stand-in sound lasts 0.2 s) before the result comes:
  // a sound that follows another keeps the mark on, and nothing would change.
  await page.waitForTimeout(500);
  await expect(panel().locator(".assist-reading")).toHaveCount(0);
  // Closed in the page, as the mark of the reading comes for the result (a
  // stand-in sound is too short to be caught from here). Looked for when the
  // panel changes and on a timer, whichever comes first.
  const closed = page.evaluate(
    () =>
      new Promise<void>((done) => {
        const qa = (window as unknown as Record<string, any>).__assistQA;
        const panel = document.querySelector<HTMLElement>(".assist-panel")!;
        const look = () => {
          if (qa.sounds.length < 2 || !panel.querySelector(".assist-reading"))
            return;
          watch.disconnect();
          clearInterval(timer);
          panel.querySelector<HTMLElement>('[aria-label="收起面板"]')!.click();
          done();
        };
        const watch = new MutationObserver(look);
        watch.observe(panel, { subtree: true, childList: true });
        const timer = setInterval(look, 10);
      }),
  );
  result.release();
  await closed;
  await expect(panel()).toHaveCount(0);
  await page.waitForTimeout(1500);
  const played = await sounds();
  expect(played).toHaveLength(2);
  expect(played[1].stopped).toBe(true);
  // The opening, and of the result at most its two first sentences (the second
  // is fetched while the first is read).
  expect(spoken.slice(0, 2)).toEqual(["我先加一张。", "这是第1句。"]);
  expect(spoken.slice(2).every((text) => text === "这是第2句。")).toBe(true);
  expect(spoken.length).toBeLessThanOrEqual(3);
  await reading(false);
});

test("what the person does on the canvas stops the reading; looking around and the assistant's own press do not", async () => {
  await reading(true);
  await open(
    [
      note("s", 0, 0, "一段旁白。"),
      gen("g", 320, 0, { prompt: "一盏灯" }),
      image("a", 0, 700, 40),
    ],
    [["a", "g"]],
  );
  // A sound that is still there when something is done about it.
  speechSeconds = 60;
  await page.evaluate(() => {
    (window as unknown as Record<string, any>).__assistQA.playMs = 60_000;
  });
  try {
    const mark = panel().locator(".assist-reading");
    /** The newest sound is still being read. */
    const stillRead = async () => {
      await expect(mark).toHaveCount(1);
      expect((await sounds()).at(-1)!.stopped).toBe(false);
    };
    const stoppedNow = async () => {
      await expect(mark).toHaveCount(0);
      expect((await sounds()).at(-1)!.stopped).toBe(true);
    };

    // The assistant's own press of a button, while its opening is read.
    requests.length = 0;
    const after = held(() => ({ text: "小地图按过了。" }));
    script = [
      (seen) => ({
        text: "我先按一下。",
        calls: [
          [
            "press",
            {
              control: seen.controls.find((c) => c.name.includes("小地图"))!.id,
            },
          ],
        ],
      }),
      after.step,
    ];
    await say("按一下小地图");
    await after.arrived;
    expect(lastResults()[0]).toBe('{"ok":true}');
    await stillRead();

    // Looking around: the wheel, a press on the empty canvas and a drag
    // there, and keys that only move or are held.
    const stage = (await page.locator(".canvas-stage").boundingBox())!;
    const empty = { x: stage.x + 100, y: stage.y + stage.height - 150 };
    expect(
      await page.evaluate(({ x, y }) => {
        const at = document.elementFromPoint(x, y)!;
        return (
          !!at.closest(".canvas-stage") && !at.closest("[data-card], button")
        );
      }, empty),
    ).toBe(true);
    await page.mouse.move(empty.x, empty.y);
    await page.mouse.wheel(0, 40);
    await page.mouse.down();
    await page.mouse.move(empty.x + 60, empty.y - 30, { steps: 4 });
    await page.mouse.up();
    await page.mouse.click(empty.x, empty.y);
    for (const key of ["ArrowLeft", "Shift", "Control", "Alt", " ", "Tab"])
      await page.keyboard.press(key);
    await page.waitForTimeout(300);
    await stillRead();

    // A real press on a card stops it; the turn goes on, and what is said
    // after that is read.
    await card("a").click({ position: { x: 20, y: 20 } });
    await stoppedNow();
    const played = (await sounds()).length;
    after.release();
    await said("小地图按过了");
    await finished();
    await expect.poll(async () => (await sounds()).length).toBe(played + 1);
    await stillRead();

    // The other things that are acts, each while an answer is read.
    let turns = 0;
    const readAgain = async () => {
      const text = `这是第${++turns}个回答。`;
      script = [() => ({ text })];
      const before = (await sounds()).length;
      await say("再说一句");
      await expect.poll(async () => (await sounds()).length).toBe(before + 1);
      await finished();
      await stillRead();
    };
    // The × of a line between two cards is no button, but it deletes.
    // (Before the box under a card is open: it would lie over the line.)
    await readAgain();
    await page.locator(".canvas-link-x").click();
    await expect(page.locator(".canvas-link-x")).toHaveCount(0);
    await stoppedNow();
    await card("g").click({ position: { x: 14, y: 10 } });
    const prompt = page.locator('[data-composer="g"] textarea');
    await expect(prompt).toBeVisible();
    const dropped = test.info().outputPath("dropped.txt");
    fs.writeFileSync(dropped, "not a picture");
    const acts: [string, () => Promise<unknown>][] = [
      [
        "a button",
        () => page.getByRole("button", { name: "显示小地图" }).click(),
      ],
      [
        "a button from the keyboard",
        async () => {
          await page.getByRole("button", { name: "收起小地图" }).focus();
          await page.keyboard.press(" ");
        },
      ],
      [
        "typing into a card",
        async () => {
          await prompt.focus();
          await page.keyboard.type("暖");
        },
      ],
      [
        // (Not copy: that would take the computer's clipboard.)
        "undo",
        async () => {
          await page.locator(".canvas-stage").focus();
          await page.keyboard.press("Control+z");
        },
      ],
      [
        "Delete",
        async () => {
          await page.locator(".canvas-stage").focus();
          await page.keyboard.press("Delete");
        },
      ],
      [
        "a drop",
        async () => {
          const data = { items: [], files: [dropped], dragOperationsMask: 1 };
          for (const type of ["dragEnter", "dragOver", "drop"] as const)
            await screen.send("Input.dispatchDragEvent", {
              type,
              ...empty,
              data,
            });
        },
      ],
    ];
    for (const [what, act] of acts) {
      await readAgain();
      await act();
      await expect(mark, what).toHaveCount(0);
      expect((await sounds()).at(-1)!.stopped, what).toBe(true);
    }
  } finally {
    speechSeconds = 0.2;
    await reading(false);
  }
});

test("the request to confirm is said when the window is there; a spoken yes leaves it, and 取消 or 生成 stops the reading at once", async () => {
  await reading(true);
  await open([gen("g", 200, 80, { prompt: "一盏灯" })]);
  // (The speech test counts from where the file left it.)
  const before = heardCount;
  // Sounds that are still there when something is done about them.
  speechSeconds = 60;
  await page.evaluate(() => {
    (window as unknown as Record<string, any>).__assistQA.playMs = 60_000;
  });
  try {
    const mark = panel().locator(".assist-reading");
    const stoppedNow = async () => {
      await expect(mark).toHaveCount(0, { timeout: 1000 });
      expect((await sounds()).at(-1)!.stopped).toBe(true);
    };
    const mic = panel().getByRole("button", { name: "语音对话", exact: true });
    await mic.click();
    await expect(mic).toHaveAttribute("aria-pressed", "true");
    const utter = () =>
      page.evaluate(
        (b64) =>
          (window as unknown as Record<string, any>).__assistQA.utter(b64),
        wav(16000, 0.5).toString("base64"),
      );
    const rounds = [
      [no, 0, "那就先不做。"],
      // What they confirmed takes a while to be sent: the click itself stops
      // the reading, not the end of the call.
      [yes, 3000, "发出去了。"],
    ] as const;
    for (const [button, delay, after] of rounds) {
      await finished();
      spoken.length = 0;
      requests.length = 0;
      await qa("planDelay", 2000);
      await qa("startDelay", delay);
      const planned = await qa<number>("planning");
      script = [
        () => ({ text: "先整理一下。", calls: [["arrange", {}]] }),
        (seen) => ({
          text: "请你确认一下。",
          calls: [["request_generation", { card: refOf(seen, "image_gen") }]],
        }),
        () => ({ text: after }),
      ];
      await say("生成吧");
      // While the cost is worked out there is no window, and no asking.
      await expect.poll(() => qa<number>("planning")).toBeGreaterThan(planned);
      expect(spoken).toEqual(["先整理一下。"]);
      await expect(confirm()).toHaveCount(0);
      await expect(confirm()).toBeVisible({ timeout: 20_000 });
      await expect
        .poll(() => spoken)
        .toEqual(["先整理一下。", "请你确认一下。"]);
      await expect(mark).toHaveCount(1);

      // A spoken yes is no click: the window stays, and they are told so.
      heard = "好的，生成吧";
      expect(await utter()).toBe(true);
      const click = "请点窗口里的按钮，说话不算确认。";
      await expect.poll(() => spoken.at(-1)).toBe(click);
      await expect(log().locator(".assist-note").last()).toHaveText(click);
      await expect(log().locator(".assist-user").last()).toContainText(heard);
      await expect(confirm()).toBeVisible();
      await expect(mark).toHaveCount(1);
      expect(requests).toHaveLength(2);

      await button().click();
      // (A confirmed window stays until what was confirmed is sent.)
      await stoppedNow();
      await expect(confirm()).toHaveCount(0);
      await said(after);
      await finished();
    }
    expect(await started()).toHaveLength(1);
  } finally {
    speechSeconds = 0.2;
    heardCount = before;
    await qa("planDelay", 0);
    await qa("startDelay", 0);
    await reading(false);
  }
});

test("speech: what is said is sent and marked, the reply is read; a service without speech says so", async () => {
  await go("SetAssistSettings", {
    lineID,
    voice: "",
    speak: true,
    consent: true,
  });
  await open();
  requests.length = 0;
  spoken.length = 0;
  const mic = panel().getByRole("button", { name: "语音对话", exact: true });
  const speak = panel().getByRole("button", { name: "朗读", exact: true });
  await expect(speak).toHaveAttribute("aria-pressed", "true");
  await mic.click();
  await expect(mic).toHaveAttribute("aria-pressed", "true");
  heard = "帮我看看画布上有什么";
  script = [() => ({ text: "画布还是空的。" })];
  const utter = () =>
    page.evaluate(
      (b64) => (window as unknown as Record<string, any>).__assistQA.utter(b64),
      wav(16000, 0.5).toString("base64"),
    );
  expect(await utter()).toBe(true);
  await said("画布还是空的");
  await finished();
  expect(heardCount).toBe(1);
  await expect(log().locator(".assist-user")).toContainText(heard);
  await expect(log().locator(".assist-user")).toContainText("说的");
  await expect.poll(() => spoken).toEqual(["画布还是空的。"]);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as Record<string, any>).__assistQA.sounds.length,
      ),
    )
    .toBeGreaterThan(0);

  // An endpoint that has answered once in a run stays one (a page in its place
  // later is a gateway fault). The line without speech is one that never
  // answered: here the same line with a new key.
  await go("SaveConnection", {
    id: lineID,
    kind: "llm",
    name: "QA 语言模型",
    baseURL: `http://127.0.0.1:${(server.address() as { port: number }).port}/llm/v1`,
    model: "qa-llm",
    key: "qa-secret-key-2",
    mode: "claude",
    authMode: "api-key",
  });
  noSpeech = true;
  script = [() => ({ text: "这句话读不出来了。" })];
  await say("再说一句");
  await said("这句话读不出来了");
  await expect(mic).toHaveAttribute("aria-disabled", "true", {
    timeout: 10_000,
  });
  await expect(mic).toHaveAttribute("aria-pressed", "false");
  await expect(speak).toHaveAttribute("aria-disabled", "true");
  await expect(mic).toHaveAccessibleDescription(/没有语音功能/);
  await finished();
  script = [() => ({ text: "打字照样可以。" })];
  await say("打字呢");
  await said("打字照样可以");
});

test("screens: the assistant mid-task, dark and English", async () => {
  noSpeech = false;
  await go("SetAppearance", "dark");
  await go("SetInterfaceLanguage", "en");
  await go("SetAssistSettings", {
    lineID,
    voice: "",
    speak: false,
    consent: true,
  });
  for (const [width, name] of [
    [1440, "dark-en"],
    [900, "dark-en-narrow"],
  ] as const) {
    await resize(width, 800);
    await open([
      note("s", 0, 0, "Dawn by the sea. A girl opens her window."),
      gen("g", 300, 40, { prompt: "A girl by the sea at dawn" }),
    ]);
    const after = held(() => ({
      text: "That one is the image generation card.",
    }));
    script = [
      (seen) => ({
        text: "Let me show you the card.",
        calls: [
          ["point_at", { cards: [refOf(seen, "image_gen")], note: "This one" }],
        ],
      }),
      after.step,
    ];
    await say("Where is the image card?");
    await after.arrived;
    await expect(ring()).toBeVisible();
    await shot(`${name}-pointer`);
    after.release();
    await finished();
  }
});
