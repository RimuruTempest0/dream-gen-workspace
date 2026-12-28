// 画布 desktop QA (0.9.18): an 出图卡片 end to end against a fake image service
// in this file: what the card says it will cost, the confirmation, exactly what
// the service receives, the results on the card, a failure, a result that is
// unknown, a paused one, and that nothing is sent without the person's press.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const shots = process.env.CANVAS_SHOTS;
let browser: Browser, page: Page, server: http.Server;
let canvasID = "";
let connectionID = "";
/** Imported pictures: 400x300, 300x400, 360x360. */
let assets: { id: string }[] = [];
/** What the fake service draws, in turn: 3:2, 2:3, then square. */
let drawn: string[] = [];
const problems: string[] = [];

type Sent = {
  path: string;
  fields: Record<string, string>;
  /** The reference pictures: the name of the field, and the picture's size. */
  files: { field: string; size: string }[];
};
const sent: Sent[] = [];
/** How the next requests are answered; then every one is drawn. */
type Answer = "ok" | "refuse" | "drop" | "balance";
let next: Answer[] = [];
let drawnSoFar = 0;

/** The width and height in a PNG's header. */
const sizeOf = (png: Buffer) =>
  `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`;

async function receive(req: http.IncomingMessage, body: Buffer) {
  const out: Sent = { path: req.url ?? "", fields: {}, files: [] };
  const type = req.headers["content-type"] ?? "";
  if (type.startsWith("multipart/")) {
    const form = await new Response(new Uint8Array(body), {
      headers: { "content-type": type },
    }).formData();
    for (const [field, value] of form.entries()) {
      if (typeof value === "string") out.fields[field] = value;
      else
        out.files.push({
          field,
          size: sizeOf(Buffer.from(await value.arrayBuffer())),
        });
    }
  } else {
    for (const [k, v] of Object.entries(JSON.parse(body.toString("utf8"))))
      out.fields[k] = String(v);
  }
  return out;
}

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
async function shot(name: string) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(shots, `image-${name}.png`) });
}

type StoredCard = {
  id: string;
  kind: string;
  prompt?: string;
  count?: number;
  candidates?: string[];
  chosen?: string;
  requests?: string[];
  missed?: number;
};
const stored = () => go<{ cards: StoredCard[] }>("GetCanvas", canvasID);
const storedCard = async (id: string) =>
  (await stored()).cards.find((c) => c.id === id)!;
const saved = () =>
  expect(page.locator(".canvas-status")).toHaveAttribute(
    "data-save-state",
    "saved",
    {
      timeout: 8000,
    },
  );
const taskCount = (status: string) =>
  go<{ total: number }>("ListTasks", status, 0, 1).then((p) => p.total);

const card = (id: string) => page.locator(`[data-card="${id}"]`);
const composer = () => page.locator(".canvas-composer");
const cost = () => composer().locator("[data-gen-cost]");
const send = () => composer().locator(".canvas-composer-send");
const confirm = () => page.locator(".ant-modal-confirm");
const yes = () => confirm().locator(".ant-modal-confirm-btns .ant-btn-primary");
const no = () =>
  confirm().locator(".ant-modal-confirm-btns .ant-btn:not(.ant-btn-primary)");
const tool = (name: string) =>
  page.locator(".canvas-toolbar").getByRole("button", { name, exact: true });

const image = (id: string, i: number, x: number, y: number) => ({
  id,
  kind: "image",
  x,
  y,
  w: 160,
  h: 120,
  assetID: assets[i].id,
});
const script = (id: string, x: number, y: number, text: string) => ({
  id,
  kind: "script",
  x,
  y,
  w: 200,
  h: 236,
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

/** The canvas with these cards and links, opened afresh. */
async function reset(
  cards: unknown[],
  links: [string, string][] = [],
  view = { x: 40, y: 70, k: 1 },
) {
  await page.goto("http://wails.localhost/#/canvas");
  await expect(page.locator(".canvas-stage")).toHaveCount(0);
  await page.waitForTimeout(300);
  const base = await go<Record<string, unknown>>("GetCanvas", canvasID);
  await go("SaveCanvas", {
    ...base,
    imageConnectionID: connectionID,
    imageModel: "qa-image",
    generations: [],
    links: links.map(([from, to], i) => ({
      id: `l${i}`,
      from,
      to,
      role: "input",
    })),
    viewport: view,
    cards,
  });
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(page.locator(".canvas-stage")).toBeVisible();
  await expect(page.locator(".canvas-card")).toHaveCount(cards.length);
}

/** Selects one card by a press on its title row. */
async function pick(id: string) {
  await card(id).click({ position: { x: 14, y: 10 } });
  await expect(card(id)).toHaveClass(/is-selected/);
}
async function sendAndConfirm() {
  await send().click();
  await yes().click();
  await expect(confirm()).toHaveCount(0);
}

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", async () => {
      const reply = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.url?.endsWith("/models"))
        return reply(200, { data: [{ id: "qa-image" }] });
      if (!req.url?.startsWith("/img/v1/images/")) return reply(404, {});
      sent.push(await receive(req, Buffer.concat(chunks)));
      const how = next.shift() ?? "ok";
      // The reply never comes: nothing says whether a picture was made.
      if (how === "drop") return req.socket.destroy();
      if (how === "refuse")
        return reply(400, { error: { message: "QA refused this picture" } });
      if (how === "balance")
        return reply(402, { error: { message: "insufficient balance" } });
      reply(200, { data: [{ b64_json: drawn[drawnSoFar++ % drawn.length] }] });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const root = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts()[0].pages()[0];
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("ResetDesktopQA");
  await go("SetOnboardingQA", "auto-off", 0, []);
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "light");
  await page.goto("http://wails.localhost/");
  await page.waitForFunction(() => !!window.go?.main?.App);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("console", (m) => {
    if (m.text().startsWith("You are trying to use a blocker on a POP")) return;
    if (m.type() === "error" || m.type() === "warning") problems.push(m.text());
  });
  // One picture at a time, so that what the service gets is in a known order.
  await go("SetImageConcurrency", 1);
  connectionID = (
    await go<{ id: string }>("SaveConnection", {
      name: "QA 图片模型",
      baseURL: `${root}/img/v1`,
      model: "qa-image",
      key: "qa-img-key",
    })
  ).id;
  const pictures = await page.evaluate(async () => {
    const out: string[] = [];
    const sizes = [
      [400, 300],
      [300, 400],
      [360, 360],
      [600, 400],
      [400, 600],
      [480, 480],
    ];
    for (let i = 0; i < sizes.length; i++) {
      const [w, h] = sizes[i];
      const c = new OffscreenCanvas(w, h);
      const g = c.getContext("2d")!;
      g.fillStyle = `hsl(${((i + 1) * 71) % 360} 45% 45%)`;
      g.fillRect(0, 0, w, h);
      g.fillStyle = "#f4efe4";
      g.beginPath();
      g.arc(w / 2, h / 2, Math.min(w, h) / 4, 0, Math.PI * 2);
      g.fill();
      const blob = await c.convertToBlob({ type: "image/png" });
      out.push(
        await new Promise<string>((r) => {
          const fr = new FileReader();
          fr.onload = () => r(String(fr.result).split(",")[1]);
          fr.readAsDataURL(blob);
        }),
      );
    }
    return out;
  });
  for (let i = 0; i < 3; i++)
    assets.push(
      await go<{ id: string }>("ImportImage", `card-${i + 1}.png`, pictures[i]),
    );
  drawn = pictures.slice(3);
  canvasID = (await go<{ id: string }>("CreateCanvas", "出图卡片 QA")).id;
});

test.afterAll(async () => {
  await page.goto("http://wails.localhost/").catch(() => {});
  await go("DeleteCanvas", canvasID).catch(() => {});
  await go("SetImageConcurrency", 3).catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await go("ResetDesktopQA").catch(() => {});
  await page.reload().catch(() => {});
  await browser?.close();
  server?.closeAllConnections?.();
  await new Promise<void>((r) => server?.close(() => r()));
  expect(problems).toEqual([]);
});

test("the cost line, the confirmation, what the service gets, and the pictures on the card", async () => {
  await reset(
    [
      image("i1", 0, 0, 0),
      script("s", 0, 140, "清晨的海。"),
      image("i2", 1, 0, 400),
      gen("a", 300, 0, { prompt: "一只白猫，像 @1 那样", ratio: "1:1" }),
    ],
    [
      ["i1", "a"],
      ["s", "a"],
      ["i2", "a"],
    ],
  );
  await pick("a");
  await expect(cost()).toHaveText("费用未知");
  await composer().locator(".canvas-composer-count").click();
  await page.getByTitle("2 张").click();
  await expect(send()).toHaveAccessibleName("生成 2 张图片…");
  await expect(cost()).toHaveText("费用未知");
  await shot("light-zh-composer");

  await send().click();
  await expect(confirm()).toContainText("生成 2 张图片？");
  await expect(confirm().locator("[data-gen-confirm=imagegen] p")).toHaveText([
    "生成 2 张图片，尺寸 1024x1024",
    "图片模型：QA 图片模型（qa-image）",
    "费用未知：按图片模型服务商的计费，本机还没有可参考的记录。",
    "连进来的文字稿 1 段，接在提示词后面一起发送",
    "参考图 2 张，按下面的编号一起发送",
    "这是一次新的计费请求。",
  ]);
  await expect(confirm().getByRole("img", { name: /参考图 [12]/ })).toHaveCount(
    2,
  );
  await shot("light-zh-confirm");
  // No: nothing is written and nothing goes out.
  await no().click();
  await expect(confirm()).toHaveCount(0);
  await page.waitForTimeout(400);
  expect((await storedCard("a")).requests).toBeUndefined();
  expect(sent).toHaveLength(0);

  await sendAndConfirm();
  await expect(card("a")).toContainText("2/2", { timeout: 20000 });
  // One confirmation, one request for the two pictures: a POST for each.
  expect(sent).toHaveLength(2);
  for (const r of sent) {
    expect(r.path).toBe("/img/v1/images/edits");
    expect(r.fields).toEqual({
      model: "qa-image",
      prompt: "一只白猫，像 @1 那样\n\n参考 1：\n清晨的海。",
      n: "1",
      size: "1024x1024",
    });
    // The pictures in the order of the links.
    expect(r.files).toEqual([
      { field: "image[]", size: "400x300" },
      { field: "image[]", size: "300x400" },
    ]);
  }
  await saved();
  await expect
    .poll(async () => (await storedCard("a")).requests)
    .toBeUndefined();
  const made = (await storedCard("a")).candidates!;
  expect(made).toHaveLength(2);
  await shot("light-zh-results");

  // The switcher walks them; the picked one is saved.
  await card("a").getByRole("button", { name: "上一个结果" }).click();
  await expect(card("a")).toContainText("1/2");
  await saved();
  expect((await storedCard("a")).chosen).toBe(made[0]);
  // Undo takes the pick and the count back, and then there is nothing left: the
  // paid pictures are no undo step.
  await tool("撤销").click();
  await tool("撤销").click();
  await expect(tool("撤销")).toHaveAttribute("aria-disabled", "true");
  await saved();
  const back = await storedCard("a");
  expect(back.candidates).toEqual(made);
  expect(back.count).toBeUndefined();
  expect(back.requests).toBeUndefined();
  expect(sent).toHaveLength(2);
});

test("an 出图卡片 linked into another sends the picture it shows", async () => {
  await reset(
    [
      gen("a", 0, 0, {
        candidates: [assets[0].id, assets[1].id],
        chosen: assets[0].id,
        h: 276,
      }),
      gen("b", 360, 0, { prompt: "换成夜晚" }),
    ],
    [["a", "b"]],
  );
  const before = sent.length;
  await pick("b");
  await expect(cost()).toHaveText("费用未知");
  await sendAndConfirm();
  await expect(card("b").locator(".canvas-image img")).toHaveCount(1, {
    timeout: 20000,
  });
  expect(sent.slice(before)).toEqual([
    {
      path: "/img/v1/images/edits",
      fields: {
        model: "qa-image",
        prompt: "换成夜晚",
        n: "1",
        // The canvas's own ratio, 9:16.
        size: "1024x1792",
      },
      files: [{ field: "image", size: "400x300" }],
    },
  ]);
});

test("a failure is said; 重试 asks again and is a new request", async () => {
  await reset([gen("a", 0, 0, { prompt: "一只白猫" })]);
  const before = sent.length;
  next = ["refuse"];
  await pick("a");
  await sendAndConfirm();
  await expect(card("a")).toContainText("没做成：", { timeout: 20000 });
  await expect(card("a")).toContainText("QA refused this picture");
  await expect(card("a")).toContainText("重试是一次新的计费请求");
  expect(sent).toHaveLength(before + 1);
  expect(sent[before].path).toBe("/img/v1/images/generations");
  const first = (await storedCard("a")).requests!;
  expect(first).toHaveLength(1);
  await shot("light-zh-failed");

  await card("a").getByRole("button", { name: "重试" }).click();
  await expect(confirm()).toContainText("这是一次新的计费请求");
  await no().click();
  await expect(confirm()).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(sent).toHaveLength(before + 1);
  expect((await storedCard("a")).requests).toEqual(first);

  next = [];
  await card("a").getByRole("button", { name: "重试" }).click();
  await yes().click();
  await expect(card("a").locator(".canvas-image img")).toHaveCount(1, {
    timeout: 20000,
  });
  expect(sent).toHaveLength(before + 2);
  await saved();
  await expect
    .poll(async () => (await storedCard("a")).requests)
    .toBeUndefined();
});

test("an image model that cannot be reached: nothing sent, and no address on the card", async () => {
  // Nothing listens on port 1.
  const away = (
    await go<{ id: string }>("SaveConnection", {
      name: "QA 连不上",
      baseURL: "http://127.0.0.1:1/img/v1",
      model: "qa-image",
      key: "qa-img-key",
    })
  ).id;
  const own = connectionID;
  connectionID = away;
  try {
    await reset([gen("a", 0, 0, { prompt: "一只白猫" })]);
    await pick("a");
    await sendAndConfirm();
    await expect(card("a")).toContainText(
      "没做成：没有连上图片模型，请求没有发出、未计费。",
      { timeout: 20000 },
    );
    await expect(card("a")).not.toContainText("127.0.0.1");
    await expect(card("a")).not.toContainText("http");
    await shot("light-zh-not-connected");
  } finally {
    connectionID = own;
    await go("DeleteConnection", away);
  }
});

test("some pictures did not come: it says how many, until 忽略", async () => {
  await reset([gen("a", 0, 0, { prompt: "一只白猫", count: 2 })]);
  next = ["ok", "refuse"];
  await pick("a");
  await sendAndConfirm();
  await expect(card("a")).toContainText("有 1 张没生成成功", {
    timeout: 20000,
  });
  await expect(card("a").locator(".canvas-image img")).toHaveCount(1);
  await saved();
  await expect.poll(async () => (await storedCard("a")).missed).toBe(1);
  await card("a").getByRole("button", { name: "忽略" }).click();
  await expect(card("a")).not.toContainText("没生成成功");
  await saved();
  expect((await storedCard("a")).missed).toBeUndefined();
});

test("an unknown result says it may have been charged, and is not called failed", async () => {
  await reset([gen("a", 0, 0, { prompt: "一只白猫" })]);
  const before = sent.length;
  // The first try and the program's own single resend of an unknown image.
  next = ["drop", "drop"];
  await pick("a");
  await sendAndConfirm();
  await expect(card("a")).toContainText("结果未知", { timeout: 20000 });
  await expect(card("a")).toContainText("可能已经计费");
  await expect(card("a")).not.toContainText("没做成");
  await expect(card("a")).toContainText(
    "有 1 张的请求发出后没有收到结果，详情见“生成记录”。",
  );
  // The whole of it is in sight: the note about the charge is not cut off.
  expect(
    await card("a")
      .locator(".gen-reason")
      .evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
  ).toBe(true);
  await page.waitForTimeout(1500);
  expect(sent).toHaveLength(before + 2);
  const lost = (await storedCard("a")).requests!;
  expect(lost).toHaveLength(1);
  await shot("light-zh-unknown");

  // 重试 asks; the unknown request stays on the card beside the new one.
  await card("a").getByRole("button", { name: "重试" }).click();
  await expect(confirm()).toContainText("这是一次新的计费请求");
  expect(sent).toHaveLength(before + 2);
  await yes().click();
  await expect(card("a").locator(".canvas-image img")).toHaveCount(1, {
    timeout: 20000,
  });
  expect(sent).toHaveLength(before + 3);
  await expect
    .poll(async () => (await storedCard("a")).requests, { timeout: 10000 })
    .toEqual(lost);
  await card("a").getByRole("button", { name: "忽略" }).click();
  await saved();
  expect((await storedCard("a")).requests).toBeUndefined();
});

/** The whole reason is in sight: the note about the charge is not cut off. */
const reasonFits = (id: string) =>
  card(id)
    .locator(".gen-reason")
    .evaluate((el) => el.scrollHeight <= el.clientHeight + 1);

test("the automatic resend is refused: still unknown, never called failed", async () => {
  await reset([gen("a", 0, 0, { prompt: "一只白猫" })]);
  const before = sent.length;
  next = ["drop", "balance"];
  await pick("a");
  await sendAndConfirm();
  await expect(card("a")).toContainText("自动重发因额度用完被拒绝", {
    timeout: 20000,
  });
  await expect(card("a")).toContainText("结果未知");
  await expect(card("a")).toContainText("可能已经计费");
  await expect(card("a")).not.toContainText("没做成");
  expect(sent).toHaveLength(before + 2);
  for (const [lang, words] of [
    ["en", "may already have been charged"],
    ["vi", "Có thể đã bị tính phí"],
    ["ja", "課金されている可能性"],
    ["ko", "청구되었을 수"],
    ["zh-CN", "可能已经计费"],
  ]) {
    await go("SetInterfaceLanguage", lang);
    await page.reload();
    await expect(card("a")).toContainText(words, { timeout: 15000 });
    expect(await reasonFits("a"), lang).toBe(true);
    await shot(`${lang}-resend-refused`);
  }
});

test("paused beside an unknown picture: the possible charge is said too", async () => {
  await reset([gen("a", 0, 0, { prompt: "一只白猫", count: 3 })]);
  const before = sent.length;
  // The first is lost; the second is refused for the balance, which holds back
  // the third and the resend of the first.
  next = ["drop", "balance"];
  await pick("a");
  await sendAndConfirm();
  await expect(card("a")).toContainText("已暂停，还没有发出", {
    timeout: 20000,
  });
  await expect(card("a")).toContainText(
    "另外有 1 张的请求发出后没有收到结果，可能已经计费。",
  );
  expect(sent).toHaveLength(before + 2);
  await shot("light-zh-paused-unknown");
  await card("a").getByRole("button", { name: "忽略" }).click();
  await saved();
  await expect
    .poll(async () => (await storedCard("a")).requests)
    .toBeUndefined();
});

test("paused: 忽略 and 重试 stop what was not sent before anything else", async () => {
  await reset([gen("a", 0, 0, { prompt: "一只白猫", count: 3 })]);
  let before = sent.length;
  const canceled = await taskCount("canceled");
  // The second is refused for the balance: the third is held back.
  next = ["ok", "balance"];
  await pick("a");
  await sendAndConfirm();
  await expect(card("a")).toContainText("已暂停，还没有发出", {
    timeout: 20000,
  });
  await expect(card("a").locator(".canvas-image img")).toHaveCount(1);
  expect(sent).toHaveLength(before + 2);
  await shot("light-zh-paused");
  await card("a").getByRole("button", { name: "忽略" }).click();
  await expect(card("a")).not.toContainText("已暂停");
  await expect.poll(() => taskCount("canceled")).toBe(canceled + 1);
  await saved();
  expect((await storedCard("a")).requests).toBeUndefined();

  before = sent.length;
  next = ["balance"];
  await pick("a");
  await sendAndConfirm();
  await expect(card("a")).toContainText("已暂停，还没有发出", {
    timeout: 20000,
  });
  const held = (await storedCard("a")).requests!;
  expect(sent).toHaveLength(before + 1);
  await card("a").getByRole("button", { name: "重试" }).click();
  await expect(confirm()).toContainText("这是一次新的计费请求");
  // Nothing is stopped while the question is open.
  expect(await taskCount("canceled")).toBe(canceled + 1);
  await yes().click();
  await expect(card("a")).not.toContainText("已暂停", { timeout: 20000 });
  // The two held back are stopped; the new request is three of its own.
  await expect.poll(() => taskCount("canceled")).toBe(canceled + 3);
  await expect.poll(() => sent.length, { timeout: 20000 }).toBe(before + 4);
  await page.waitForTimeout(1000);
  expect(sent).toHaveLength(before + 4);
  await saved();
  await expect
    .poll(async () => (await storedCard("a")).requests)
    .toBeUndefined();
  expect(held).toHaveLength(1);
});

test("a cost measured on this computer is said on the card and before sending", async () => {
  // Only a hosted edition's main line measures one: the program's plan answer
  // is given that estimate here, and nothing is sent.
  await reset([gen("a", 0, 0, { prompt: "海边", count: 2 })]);
  const before = sent.length;
  await page.evaluate(() => {
    const w = window as unknown as Record<string, any>;
    const app = w.go.main.App;
    w.__plan = app.PlanCardImage;
    app.PlanCardImage = async (...args: string[]) => {
      const plan = await w.__plan(...args);
      plan.estimate = {
        images: 2,
        costPerImage: 0.05,
        cost: 0.1,
        costUnit: "USD",
      };
      return plan;
    };
  });
  await pick("a");
  await expect(cost()).toHaveText("约 0.10 USD");
  await send().click();
  await expect(confirm()).toContainText(
    "预计费用约 0.10 USD（每张约 0.050 USD）",
  );
  await no().click();
  await expect(confirm()).toHaveCount(0);
  expect(sent).toHaveLength(before);
  await page.evaluate(() => {
    const w = window as unknown as Record<string, any>;
    w.go.main.App.PlanCardImage = w.__plan;
  });
});

test("pictures made and not saved are offered to be downloaded again, free", async () => {
  // A real download gives up only after minutes of its own retries (the Go test
  // of RecoverCardImage does it): the program's answer is stood in for here.
  await reset([gen("a", 0, 0, { prompt: "海边", requests: ["r-download"] })]);
  await page.evaluate(() => {
    const w = window as unknown as Record<string, any>;
    const app = w.go.main.App;
    w.__real = {
      states: app.CanvasImageStates,
      recover: app.RecoverCardImage,
    };
    w.__recovered = [];
    app.CanvasImageStates = async (ids: string[]) =>
      ids.map((requestID) => ({
        requestID,
        state: "failed",
        assetIDs: [],
        failed: 1,
        undownloaded: 1,
        error: 'Get "http://127.0.0.1:9/x.png": dial tcp 127.0.0.1:9',
        reason: "没能下载结果",
      }));
    app.RecoverCardImage = async (...args: string[]) => {
      w.__recovered.push(args);
    };
    w.runtime.EventsEmit("tasks:changed");
  });
  await expect(card("a")).toContainText("没做成：没能下载结果");
  await expect(card("a")).not.toContainText("127.0.0.1");
  await expect(card("a")).toContainText("重新下载不再计费");
  await expect(card("a").getByRole("button", { name: "重试" })).toHaveCount(0);
  await card("a").getByRole("button", { name: "重新下载" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as Record<string, any>).__recovered,
      ),
    )
    .toEqual([[canvasID, "a", "r-download"]]);
  await expect(confirm()).toHaveCount(0);
  // One more of the same request is unknown: not called failed, the charge is
  // said, and the free download is still what the card offers.
  await page.evaluate(() => {
    const w = window as unknown as Record<string, any>;
    w.go.main.App.CanvasImageStates = async (ids: string[]) =>
      ids.map((requestID) => ({
        requestID,
        state: "failed",
        assetIDs: [],
        failed: 3,
        unknown: 1,
        undownloaded: 2,
      }));
    w.runtime.EventsEmit("tasks:changed");
  });
  await expect(card("a")).toContainText("结果未知");
  await expect(card("a")).toContainText("可能已经计费");
  await expect(card("a")).toContainText("另有 2 张已经做好");
  await expect(card("a")).not.toContainText("没做成");
  await expect(card("a").getByRole("button", { name: "重试" })).toHaveCount(0);
  expect(await reasonFits("a")).toBe(true);
  await shot("light-zh-unknown-and-download");
  await card("a").getByRole("button", { name: "重新下载" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as Record<string, any>).__recovered.length,
      ),
    )
    .toBe(2);
  await expect(confirm()).toHaveCount(0);
  await page.evaluate(() => {
    const w = window as unknown as Record<string, any>;
    w.go.main.App.CanvasImageStates = w.__real.states;
    w.go.main.App.RecoverCardImage = w.__real.recover;
  });
});

test("light and dark, Chinese and English: the composer, the confirmation and the card's states", async () => {
  // Real requests of each kind, made through the program itself.
  const seeded = [
    ["failed", ["refuse"]],
    ["unknown", ["drop", "drop"]],
    ["paused", ["balance"]],
  ] as const;
  const cards = [
    gen("done", 0, 0, {
      prompt: "一只白猫",
      candidates: [assets[0].id, assets[1].id],
      chosen: assets[0].id,
      h: 276,
      count: 2,
    }),
    gen("failed", 360, 0, { prompt: "一只白猫", requests: ["shot-failed"] }),
    gen("unknown", 720, 0, { prompt: "一只白猫", requests: ["shot-unknown"] }),
    gen("paused", 1080, 0, {
      prompt: "一只白猫",
      count: 2,
      requests: ["shot-paused"],
    }),
  ];
  await reset(cards, [], { x: 16, y: 70, k: 0.75 });
  const repeat = async (id: string) =>
    (await go<{ repeat: boolean }>("PlanCardImage", canvasID, id)).repeat;
  for (const [id, answers] of seeded) {
    next = [...answers];
    await go("GenerateCardImage", canvasID, id, `shot-${id}`);
    await expect.poll(() => next.length, { timeout: 20000 }).toBe(0);
  }
  // The program's own plan says which card is as it was for its last request.
  expect(await repeat("failed")).toBe(true);
  expect(await repeat("done")).toBe(false);
  for (const theme of ["light", "dark"]) {
    await go("SetAppearance", theme);
    for (const lang of ["zh-CN", "en"]) {
      await go("SetInterfaceLanguage", lang);
      await page.goto("http://wails.localhost/#/canvas");
      await page.reload();
      await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
      await expect(card("paused").locator("[data-gen-status]")).toBeVisible({
        timeout: 15000,
      });
      await expect(card("unknown").locator("[data-gen-status]")).toBeVisible();
      await shot(`${theme}-${lang}-states`);
      await card("done").click({ position: { x: 14, y: 8 } });
      await expect(cost()).toHaveText(
        lang === "en" ? "Cost unknown" : "费用未知",
      );
      await shot(`${theme}-${lang}-card`);
      await send().click();
      await expect(confirm()).toContainText(
        lang === "en" ? "Image model: QA 图片模型" : "图片模型：QA 图片模型",
      );
      await shot(`${theme}-${lang}-confirm`);
      await no().click();
      await expect(confirm()).toHaveCount(0);
    }
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "light");
  await page.goto("http://wails.localhost/#/canvas");
  await page.reload();
});

test("with no image model the card says why and cannot be sent", async () => {
  await go("DeleteConnection", connectionID);
  connectionID = "";
  await reset([gen("a", 0, 0, { prompt: "一只白猫" })]);
  const before = sent.length;
  await pick("a");
  await expect(cost()).toContainText("没有可用的图片模型");
  await expect(send()).toHaveAttribute("aria-disabled", "true");
  await send().click({ force: true });
  await page.waitForTimeout(500);
  await expect(confirm()).toHaveCount(0);
  expect(sent).toHaveLength(before);
  await shot("light-zh-no-model");
});
