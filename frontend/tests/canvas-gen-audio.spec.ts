// 画布 desktop QA (0.9.18): the 音频卡片 against a fake speech service in this
// file (a node:http server on this computer, so nothing is paid): the plan and
// its character count, the confirmation, one request for each confirmation, the
// player (play, pause, seek by keyboard), a linked 文字稿 and the voice in what
// is sent, a cut connection (结果未知, never sent again), 保存到电脑, a service
// without reading aloud (404), five languages, light and dark.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const shots = process.env.CANVAS_SHOTS;
let browser: Browser, page: Page;
let server: http.Server;
let base = "";
let canvasID = "";
let lineID = "";
const problems: string[] = [];
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "iw-gen-audio-"));

/** How long the fake's reading is. */
const SECONDS = 6;
const RATE = 24000;

/** A WAV of silence the way the service streams it: both sizes unknown. */
function reading() {
  const data = Buffer.alloc(SECONDS * RATE * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(0xffffffff, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(0xffffffff, 40);
  return Buffer.concat([head, data]);
}

type Seen = {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
};
const requests: Seen[] = [];
let mode: "ok" | "cut" | "missing" = "ok";

function answer(req: http.IncomingMessage, res: http.ServerResponse) {
  const parts: Buffer[] = [];
  req.on("data", (c) => parts.push(c));
  req.on("end", () => {
    requests.push({
      method: req.method ?? "",
      url: req.url ?? "",
      headers: req.headers,
      body: JSON.parse(Buffer.concat(parts).toString("utf8") || "{}"),
    });
    if (mode === "missing" || req.url !== "/v1/tools/tts") {
      res.writeHead(404).end("not found");
      return;
    }
    res.writeHead(200, { "Content-Type": "audio/wav" });
    if (mode === "cut") {
      // Some of the sound, then the connection is gone.
      res.write(reading().subarray(0, 4096));
      setTimeout(() => res.socket?.destroy(), 100);
      return;
    }
    res.end(reading());
  });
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
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(shots, `gen-audio-${name}.png`) });
}

type StoredCard = {
  id: string;
  kind: string;
  voice?: string;
  audios?: string[];
  chosenAudio?: string;
  audioRequests?: string[];
};
const stored = () => go<{ cards: StoredCard[] }>("GetCanvas", canvasID);
const storedCard = async (id: string) =>
  (await stored()).cards.find((c) => c.id === id)!;
const stage = () => page.locator(".canvas-stage");
const card = (id: string) => page.locator(`[data-card="${id}"]`);
const composer = () => page.locator(".canvas-composer");
const cost = () => composer().locator("[data-gen-cost]");
const send = () => composer().locator(".canvas-composer-send");
const confirm = () => page.locator(".ant-modal-confirm");
const notice = () => page.locator(".ant-notification-notice");
const bar = () => page.locator(".canvas-selection-bar");
const player = (id: string) => card(id).locator(".canvas-gen-audio");
const time = (id: string) => player(id).locator(".gen-audio-time");
const seek = (id: string) => player(id).locator(".gen-audio-seek");

const audio = (id: string, x: number, y: number, more: object = {}) => ({
  id,
  kind: "audiogen",
  x,
  y,
  w: 340,
  h: 150,
  ...more,
});
const script = (id: string, x: number, y: number, text: string) => ({
  id,
  kind: "script",
  x,
  y,
  w: 240,
  h: 283,
  text,
});

/** The canvas with these cards and links, opened afresh. */
async function reset(
  cards: unknown[],
  links: { from: string; to: string }[] = [],
) {
  await page.goto("http://wails.localhost/#/canvas");
  await expect(stage()).toHaveCount(0);
  await page.waitForTimeout(300);
  const doc = await go<Record<string, unknown>>("GetCanvas", canvasID);
  await go("SaveCanvas", {
    ...doc,
    generations: [],
    links: links.map((l, i) => ({ id: `l${i}`, role: "input", ...l })),
    viewport: { x: 40, y: 90, k: 1 },
    cards,
  });
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(stage()).toBeVisible();
  await expect(page.locator(".canvas-card")).toHaveCount(cards.length);
}

/** Selects one card by a press on its title row. */
async function pick(id: string) {
  await card(id).click({ position: { x: 14, y: 10 } });
  await expect(card(id)).toHaveClass(/is-selected/);
  await expect(composer()).toBeVisible();
}

/** Send, read the confirmation, confirm. */
async function generate() {
  await expect(send()).not.toHaveAttribute("aria-disabled", "true");
  await send().click();
  await expect(confirm()).toBeVisible();
  await confirm().locator("[data-assist-person]").click();
  await expect(confirm()).toHaveCount(0);
}

async function addLine(name: string) {
  const line = await go<{ id: string }>("SaveConnection", {
    kind: "llm",
    name,
    baseURL: `${base}/llm/v1`,
    model: "mock-llm",
    key: "test-speech-key",
    mode: "claude",
    authMode: "api-key",
  });
  lineID = line.id;
}

test.beforeAll(async () => {
  server = http.createServer(answer);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts()[0].pages()[0];
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("ResetDesktopQA");
  await go("SetOnboardingQA", "auto-off", 0, []);
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "light");
  await page.goto("http://wails.localhost/");
  await page.waitForFunction(() => !!window.go?.main?.App);
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("console", (m) => {
    if (m.text().startsWith("You are trying to use a blocker on a POP")) return;
    if (m.type() === "error" || m.type() === "warning") problems.push(m.text());
  });
  await addLine("朗读测试");
  canvasID = (await go<{ id: string }>("CreateCanvas", "音频卡片 QA")).id;
});

test.afterAll(async () => {
  await page.goto("http://wails.localhost/").catch(() => {});
  await go("DeleteCanvas", canvasID).catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await go("ResetDesktopQA").catch(() => {});
  await page.reload().catch(() => {});
  await browser?.close();
  server?.closeAllConnections();
  server?.close();
  fs.rmSync(temp, { recursive: true, force: true });
  if (problems.length) console.log("page problems:", problems);
  expect(problems).toEqual([]);
});

// "清晨的海边。" and the linked 文字稿, a blank line between: 16 characters, 12 of
// them Chinese (each billed twice).
const WORDS = "清晨的海边。\n\n潮水慢慢退下去。";
/** Request ids the later screenshots show again. */
let cutRequest = "";

test("plan, confirm, one request per confirmation, and the player", async () => {
  await reset(
    [
      audio("a", 300, 40, { prompt: "清晨的海边。" }),
      script("s", 0, 40, "潮水慢慢退下去。"),
    ],
    [{ from: "s", to: "a" }],
  );
  await pick("a");
  await expect(cost()).toHaveText("按字数计费，约 28 字");
  await expect(composer()).toContainText("朗读服务：朗读测试");
  await composer().locator(".canvas-composer-voice").click();
  await page.getByTitle("男声", { exact: true }).click();
  await expect.poll(async () => (await storedCard("a")).voice).toBe("tide");
  await shot("light-ready");

  // Cancelled: nothing is sent, and the confirmation says what would be.
  await send().click();
  await expect(confirm()).toContainText("生成音频？");
  for (const line of [
    "朗读 16 个字符",
    "语言模型服务：朗读测试",
    "声音：男声",
    "费用按字数计费，约 28 字",
    "这是一次新的计费请求。",
  ])
    await expect(confirm()).toContainText(line);
  const ok = confirm().locator("[data-assist-person]");
  await expect(ok).toHaveText("生成");
  await expect(ok).not.toBeFocused();
  await shot("light-confirm");
  await confirm()
    .getByRole("button", { name: /取\s*消/ })
    .click();
  await expect(confirm()).toHaveCount(0);
  expect(requests).toHaveLength(0);
  expect((await storedCard("a")).audioRequests ?? []).toEqual([]);

  // Confirmed: one request, exactly what was shown.
  await generate();
  await expect(player("a")).toBeVisible();
  expect(requests).toHaveLength(1);
  const sent = requests[0];
  expect(sent.method).toBe("POST");
  expect(sent.url).toBe("/v1/tools/tts");
  expect(sent.headers.authorization).toBe("Bearer test-speech-key");
  expect(sent.headers["x-api-key"]).toBeUndefined();
  expect(sent.body).toEqual({ text: WORDS, format: "wav", voice_id: "tide" });
  await expect.poll(async () => (await storedCard("a")).audios?.length).toBe(1);
  expect((await storedCard("a")).audioRequests ?? []).toEqual([]);

  // Play, pause.
  await expect(time("a")).toHaveText("0:00 / 0:06");
  const play = player("a").getByRole("button");
  await expect(play).toHaveAccessibleName("播放");
  await play.click();
  await expect(play).toHaveAccessibleName("暂停");
  await expect(time("a")).toHaveText(/^0:0[1-5] \/ 0:06$/, { timeout: 4000 });
  await play.click();
  await expect(play).toHaveAccessibleName("播放");
  await shot("light-player");

  // Seek by keyboard; the keys do not reach the canvas.
  await expect(seek("a")).toHaveAccessibleName("播放位置");
  await seek("a").focus();
  await page.keyboard.press("Home");
  await expect(time("a")).toHaveText("0:00 / 0:06");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(time("a")).toHaveText("0:02 / 0:06");
  await expect(seek("a")).toHaveAttribute("aria-valuetext", "0:02，共 0:06");
  await page.keyboard.press("ArrowLeft");
  await expect(time("a")).toHaveText("0:01 / 0:06");
  await page.keyboard.press("End");
  await expect(time("a")).toHaveText("0:06 / 0:06");
  await page.keyboard.press("Delete");
  await page.keyboard.press("Backspace");
  await expect(card("a")).toHaveCount(1);
  await expect(confirm()).toHaveCount(0);
  // By the mouse, and the card stays where it is.
  const before = (await card("a").boundingBox())!;
  const track = (await seek("a").boundingBox())!;
  await page.mouse.click(track.x + track.width / 2, track.y + track.height / 2);
  await expect(time("a")).toHaveText(/^0:0[23] \/ 0:06$/);
  expect((await card("a").boundingBox())!).toEqual(before);

  // A second reading is a second confirmation and a second request.
  await pick("a");
  await generate();
  await expect(card("a").locator(".gen-switch")).toContainText("2/2");
  expect(requests).toHaveLength(2);
  await expect(time("a")).toHaveText("0:00 / 0:06");
  await shot("light-two");
});

test("a cut connection is 结果未知, and nothing is sent again by itself", async () => {
  mode = "cut";
  await pick("a");
  await generate();
  const problem = card("a").locator('[data-gen-problem="unknown"]');
  await expect(problem).toContainText("结果未知：声音没有完整传回来。");
  await expect(problem).toContainText("可能已经计费。");
  await expect(problem).toContainText("重试是一次新的计费请求。");
  await expect(card("a").locator("[data-gen-status]")).toHaveText("结果未知");
  cutRequest = (await storedCard("a")).audioRequests![0];
  // The recordings that are there stay playable.
  await expect(card("a").locator(".gen-switch")).toContainText("2/2");
  await player("a").getByRole("button").click();
  await expect(player("a").getByRole("button")).toHaveAccessibleName("暂停");
  await player("a").getByRole("button").click();
  await shot("light-unknown");
  await page.waitForTimeout(5000);
  expect(requests).toHaveLength(3);
  // 重试 asks again first.
  await problem.getByRole("button", { name: /重\s*试/ }).click();
  await expect(confirm()).toContainText("这是一次新的计费请求。");
  await confirm()
    .getByRole("button", { name: /取\s*消/ })
    .click();
  await expect(confirm()).toHaveCount(0);
  expect(requests).toHaveLength(3);
  await problem.getByRole("button", { name: /忽\s*略/ }).click();
  await expect(problem).toHaveCount(0);
  mode = "ok";
});

test("保存到电脑 writes the recording as a WAV file", async () => {
  const target = path.join(temp, "reading.wav");
  await page.evaluate((target) => {
    const w = window as unknown as Record<string, any>;
    w.__picker = window.go!.main!.App!.ChooseExportPath;
    window.go!.main!.App!.ChooseExportPath = async (name: unknown) => {
      w.__offered = name;
      return target;
    };
  }, target);
  await pick("a");
  await bar().getByRole("button", { name: "保存到电脑" }).click();
  await expect(notice()).toContainText("音频已保存");
  expect(
    await page.evaluate(
      () => (window as unknown as Record<string, any>).__offered,
    ),
  ).toBe("清晨的海边。.wav");
  const saved = fs.readFileSync(target);
  const whole = reading();
  expect(saved.length).toBe(whole.length);
  // The sizes the service left open are filled in.
  expect(saved.readUInt32LE(4)).toBe(saved.length - 8);
  expect(saved.readUInt32LE(40)).toBe(saved.length - 44);
  await page.evaluate(() => {
    window.go!.main!.App!.ChooseExportPath = (
      window as unknown as Record<string, any>
    ).__picker;
  });
});

let missingRequest = "";

test("a service without reading aloud: the card says so and what to do", async () => {
  // Another line, which has never read anything: a line that has answered in
  // this run is not taken for one without speech when a page comes in its
  // place later (speech.go, since 0.9.22).
  await go("DeleteConnection", lineID);
  await addLine("朗读测试 无");
  mode = "missing";
  const before = requests.length;
  await reset([audio("n", 300, 40, { prompt: "你好" })]);
  await pick("n");
  await generate();
  const problem = card("n").locator('[data-gen-problem="failed"]');
  await expect(problem).toContainText("这个语言模型服务没有朗读功能");
  await expect(problem).toContainText("换一个语言模型");
  expect(requests).toHaveLength(before + 1);
  missingRequest = (await storedCard("n")).audioRequests![0];
  // Known now: the composer says it, and nothing more is sent.
  await expect(cost()).toContainText("这个语言模型服务没有朗读功能");
  await expect(cost()).toContainText("系统 → 连接");
  await expect(send()).toHaveAttribute("aria-disabled", "true");
  await shot("light-missing");
  await problem.getByRole("button", { name: /重\s*试/ }).click();
  await expect(
    notice().filter({ hasText: "这个语言模型服务没有朗读功能" }),
  ).toBeVisible();
  await expect(confirm()).toHaveCount(0);
  expect(requests).toHaveLength(before + 1);
  mode = "ok";

  // Another language model is picked in the assistant's settings, as the card
  // says to, with the card still selected: the composer reads with that one now.
  const other = await go<{ id: string }>("SaveConnection", {
    kind: "llm",
    name: "朗读测试 B",
    baseURL: `${base}/llm/v1`,
    model: "mock-llm",
    key: "test-speech-key",
    mode: "claude",
    authMode: "api-key",
  });
  const choose = (id: string) =>
    go("SetAssistSettings", {
      lineID: id,
      voice: "",
      speak: true,
      consent: false,
    });
  await pick("n");
  await choose(other.id);
  await expect(composer()).toContainText("朗读服务：朗读测试 B");
  await expect(cost()).toHaveText("按字数计费，约 4 字");
  await expect(send()).not.toHaveAttribute("aria-disabled", "true");
  await choose(lineID);
  await expect(cost()).toContainText("这个语言模型服务没有朗读功能");
  await expect(send()).toHaveAttribute("aria-disabled", "true");
  await go("DeleteConnection", other.id);
  expect(requests).toHaveLength(before + 1);
});

test("five languages, light and dark: the player fits and passes the check", async () => {
  // Another line: what was learnt about the last one does not count for it.
  await go("DeleteConnection", lineID);
  await addLine("朗读测试 2");
  await reset([audio("r", 300, 40, { prompt: "两段声音" })]);
  await pick("r");
  await generate();
  await expect(player("r")).toBeVisible();
  await pick("r");
  await generate();
  await expect(card("r").locator(".gen-switch")).toContainText("2/2");
  await expect.poll(async () => (await storedCard("r")).audios?.length).toBe(2);
  const audios = (await storedCard("r")).audios!;
  const cardsNow = [
    audio("r", 300, 0, { prompt: "两段声音", audios }),
    audio("u", 660, 0, {
      prompt: "你好",
      // The fullest card: two recordings and a later request with no result.
      audios,
      audioRequests: [cutRequest],
    }),
    audio("f", 660, 180, { prompt: "你好", audioRequests: [missingRequest] }),
    audio("e", 300, 180),
  ];
  for (const theme of ["light", "dark"]) {
    await go("SetAppearance", theme);
    for (const lang of ["zh-CN", "en", "vi", "ja", "ko"]) {
      await go("SetInterfaceLanguage", lang);
      await reset(cardsNow);
      await page.reload();
      await expect(page.locator(".canvas-card")).toHaveCount(4);
      await expect(
        card("u").locator('[data-gen-problem="unknown"]'),
      ).toHaveCount(1);
      await expect(
        card("f").locator('[data-gen-problem="failed"]'),
      ).toHaveCount(1);
      await pick("r");
      await expect(cost()).not.toHaveText("");
      await expect(time("r")).toHaveText("0:00 / 0:06");
      await page.mouse.move(2, 2);
      // Nothing of a card falls out of it, and the player stays clear of the rest.
      for (const id of ["r", "u", "f", "e"]) {
        const out = await card(id).evaluate((el) => {
          const room = el.getBoundingClientRect();
          return [
            ...el.querySelectorAll(
              ".gen-audio-play, .gen-audio-seek, .gen-audio-time, .gen-charge, .gen-actions button, .gen-switch",
            ),
          ]
            .filter((n) => {
              const r = n.getBoundingClientRect();
              return r.bottom > room.bottom + 1 || r.right > room.right + 1;
            })
            .map((n) => n.className);
        });
        expect(out, `${theme} ${lang} ${id}`).toEqual([]);
      }
      // With a player above it the reason is whole ("may have been charged"
      // is its end), and the switcher is over none of the buttons.
      const crowded = await card("u").evaluate((el) => {
        const box = (q: string) => el.querySelector(q)!.getBoundingClientRect();
        const reason = el.querySelector(".gen-reason")!;
        const turn = box(".gen-switch");
        return {
          cut: reason.scrollHeight - reason.clientHeight,
          playerUnder: box(".gen-audio-play").bottom - box(".gen-problem").top,
          covered: [...el.querySelectorAll(".gen-actions button")].filter(
            (b) => {
              const r = b.getBoundingClientRect();
              return r.right > turn.left && r.bottom > turn.top;
            },
          ).length,
        };
      });
      expect(crowded.cut, `${theme} ${lang}`).toBeLessThan(2);
      expect(crowded.playerUnder, `${theme} ${lang}`).toBeLessThanOrEqual(1);
      expect(crowded.covered, `${theme} ${lang}`).toBe(0);
      const found = await new AxeBuilder({ page })
        .include(".canvas-composer")
        .include(".canvas-card.is-audiogen")
        .setLegacyMode(true)
        .analyze();
      expect(
        found.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`),
        `${theme} ${lang}`,
      ).toEqual([]);
      await shot(`${theme}-${lang}`);
    }
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "light");
});
