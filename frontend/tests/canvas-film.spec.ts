// 画布 (0.9.3) desktop QA: the 成片. The clips come from a fake video service (a
// tiny real mp4), the film is made by the bundled ffmpeg on this computer: a card
// is made for the script, it says which shots have no clip, its settings are
// kept and undone, a music file is taken in, the progress and the cancel button
// are looked at (a QA delay slows the film down), a film is made, played,
// exported as mp4 and srt (through the save-path hook), and everything is still
// there when the canvas is opened again. Five languages, 明 and 暗. Nothing real
// is called and nothing is billed.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { panClear, panTo } from "./pan-to";
import { motionSettled } from "./settle";
import { clipReply, requestText } from "./clip-llm";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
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
/** The pictures of the two shots: the first is the one that stands for the film. */
let pictures: string[] = [];
const problems: string[] = [];
const out = fs.mkdtempSync(path.join(os.tmpdir(), "iw-film-qa-"));

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
const scriptCard = () => page.locator(".canvas-card.is-script");
const shotCards = () => page.locator(".canvas-card.is-shot");
const filmCard = () => page.locator(".canvas-card.is-film");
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
type StoredFilm = {
  id: string;
  kind: string;
  x: number;
  y: number;
  title?: string;
  transition?: string;
  subtitles?: string;
  musicID?: string;
  musicName?: string;
  musicVolume?: number;
  films?: string[];
  chosenFilm?: string;
  clips?: string[];
};
type Stored = {
  revision: number;
  cards: StoredFilm[];
  links: unknown[];
  viewport: { x: number; y: number; k: number };
};
const stored = () => go<Stored>("GetCanvas", canvasID);
const storedFilm = async () =>
  (await stored()).cards.find((c) => c.kind === "film")!;
async function openEditor() {
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(page.locator(".canvas-stage")).toBeVisible();
}
async function shot(name: string) {
  await page.screenshot({
    path: path.join(process.env.IW_SHOT_DIR ?? docs, name),
  });
}
/** The canvas as it looks with the film card at the top left. */
async function showFilmCard() {
  const now = await stored();
  const card = now.cards.find((c) => c.kind === "film")!;
  await go("SaveCanvas", {
    ...now,
    viewport: { x: 24 - card.x, y: 16 - card.y, k: 1 },
  });
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(filmCard()).toBeVisible();
}
/** The canvas as it was opened (the script at the top left): going to the 成片 card moves the view. */
async function backToScript() {
  const now = await stored();
  await go("SaveCanvas", { ...now, viewport: { x: 28, y: 24, k: 1 } });
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(scriptCard()).toBeVisible();
}
const group = (name: string) => filmCard().getByRole("group", { name });
const makeButton = (name = "拼成片") =>
  filmCard().getByRole("button", { name, exact: true });
const confirmDialog = () => page.getByRole("dialog");
const exportVideo = () =>
  filmCard().getByRole("button", { name: "导出 mp4", exact: true });
const stepList = () => filmCard().locator("[data-next-progress]");
/** The picture a finished film shows before it is played. */
const poster = () => filmCard().locator(".doc-film-frame .doc-poster img");

/** A WAV file of a tone, half a second: the music file the customer picks. */
function writeTone(file: string) {
  const rate = 22050;
  const n = rate / 2;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++)
    buf.writeInt16LE(
      Math.round(8000 * Math.sin((i / rate) * 2 * Math.PI * 330)),
      44 + i * 2,
    );
  fs.writeFileSync(file, buf);
}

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
          return reply(200, { data: [{ id: "h3-enhanced-fast" }] });
        if (rest === "/videos" && req.method === "POST")
          return reply(200, { id: `vid_${Date.now()}`, status: "queued" });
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
      if (url === "/llm/v1/messages") {
        // The language model that writes the prompt of every clip.
        const text = requestText(
          JSON.parse(Buffer.from(raw, "latin1").toString("utf8")).messages[0]
            .content,
        );
        return reply(200, {
          content: [{ type: "text", text: clipReply(text) }],
          usage: { input_tokens: 900, output_tokens: 700 },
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
  await go("SetQAFilmDelay", 0);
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
    kind: "video",
    name: "QA 视频模型",
    baseURL: `${root}/vid/v1`,
    model: "h3-enhanced-fast",
    key: "qa-video-key",
  });
  await go("SaveConnection", {
    kind: "llm",
    name: "QA 语言模型",
    baseURL: `${root}/llm/v1`,
    model: "qa-llm",
    key: "qa-llm-key",
  });
});
test.afterAll(async () => {
  await go("SetQAFilmDelay", 0).catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await browser?.close();
  server?.closeAllConnections?.();
  await new Promise<void>((r) => server?.close(() => r()));
  fs.rmSync(out, { recursive: true, force: true });
});

test("a canvas with a script and two shots that have pictures but no clips", async () => {
  const a1 = await go<{ id: string }>("ImportImage", "镜头一.png", fixture);
  const a2 = await go<{ id: string }>("ImportImage", "镜头二.png", fixture);
  pictures = [a1.id, a2.id];
  const c = await go<{ id: string } & Record<string, unknown>>(
    "CreateCanvas",
    "海边的一天",
  );
  canvasID = c.id;
  const text = "清晨的海边，风很轻。她沿着沙滩慢慢走。";
  const mk = (id: string, order: number, narration: string, asset: string) => ({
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
    candidates: [asset],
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
        text,
        look: "二十多岁的女孩，白色毛衣，长发；暖色胶片感",
        splitAt: await go("ScriptFingerprint", text),
      },
      mk("h1", 1, "清晨的海边，风很轻。", a1.id),
      mk("h2", 2, "她沿着沙滩慢慢走。", a2.id),
    ],
    links: [],
    viewport: { x: 28, y: 24, k: 1 },
  });
  const before = await stored();
  await openEditor();
  await expect(shotCards()).toHaveCount(2);
  // An old canvas is opened as it is: no 成片 card is added, nothing is saved.
  await expect(filmCard()).toHaveCount(0);
  await page.waitForTimeout(1200);
  await saved();
  const after = await stored();
  expect(after.revision).toBe(before.revision);
  expect(after.cards.some((c) => c.kind === "film")).toBe(false);
});

test("the script's button makes a 成片 card at the end of the shot row; it says which shots have no clip and does not start", async () => {
  // No clips yet: making them is the main button, the 成片 is under 更多.
  await fromMore("查看成片");
  await expect(filmCard()).toHaveCount(1);
  await expect(filmCard()).toHaveAccessibleName(/成片卡片，文字稿 1/);
  await expect(filmCard()).toContainText("0/2 个镜头有片段");
  await expect(filmCard()).toContainText("还没有片段的镜头：1, 2");
  await expect(makeButton()).toBeDisabled();
  await expect(filmCard()).toContainText("还没有成片");
  // After the last shot (460 + 360 + 340 wide), 56 further, level with the shots.
  await saved();
  const film = await storedFilm();
  expect(film.x).toBe(1216);
  expect(film.y).toBe(0);
  // The button of the script goes to the card now (it makes no second one).
  await backToScript();
  await scriptCard().getByRole("button", { name: "更多" }).click();
  await expect(page.getByRole("menuitem", { name: "查看成片" })).toBeVisible();
  await page.getByRole("menuitem", { name: "查看成片" }).click();
  await expect(filmCard()).toHaveCount(1);
  expect((await stored()).cards.filter((c) => c.kind === "film")).toHaveLength(
    1,
  );
  await backToScript();
});

test("a 成片 card that was deleted is put again by 查看成片 in 更多, at the same place", async () => {
  const before = await storedFilm();
  await showFilmCard();
  await filmCard().locator(".doc-head").click();
  await page.getByRole("button", { name: /删除所选/ }).click();
  await expect(filmCard()).toHaveCount(0);
  await saved();
  // No card: 更多 still reads 查看成片 (never 拼成片) and puts one again.
  await backToScript();
  await scriptCard().getByRole("button", { name: "更多" }).click();
  await expect(page.getByRole("menuitem", { name: "拼成片" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "查看成片" }).click();
  await expect(filmCard()).toHaveCount(1);
  await saved();
  const again = await storedFilm();
  expect([again.x, again.y]).toEqual([before.x, before.y]);
  expect((await stored()).cards.filter((c) => c.kind === "film")).toHaveLength(
    1,
  );
  await backToScript();
});

test("the clips come from the video service; then the card counts them and the length", async () => {
  await scriptCard()
    .getByRole("button", { name: "为全部镜头生成片段" })
    .click();
  await confirmDialog().getByRole("button", { name: "生成" }).click();
  for (let i = 0; i < 2; i++)
    await expect(shotCards().nth(i).locator(".doc-clip-play")).toBeVisible({
      timeout: 30000,
    });
  await saved();
  await expect(filmCard()).toContainText("2/2 个镜头有片段");
  // 2 shots of 4 seconds of narration, one second more each.
  await expect(filmCard()).toContainText("约 0:10");
  await expect(filmCard()).not.toContainText("还没有片段的镜头");
  await expect(makeButton()).toBeEnabled();
  // The card shows the way, and with the clips all there making the film is its main button.
  await expect(
    filmCard().locator('[data-step="clips"][data-done="true"]'),
  ).toHaveCount(1);
  await expect(
    filmCard().locator('[data-step="film"][data-done="false"]'),
  ).toHaveCount(1);
  await expect(filmCard().locator('[data-next-main="film"]')).toHaveCount(1);
});

test("the settings are kept on the card, one undo step each, and typing in the title does not touch the canvas", async () => {
  // The defaults: fade, subtitles on, no music.
  await expect(
    group("转场").getByRole("button", { name: "淡入淡出" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    group("字幕").getByRole("button", { name: "开" }),
  ).toHaveAttribute("aria-pressed", "true");
  // The title: typed with every key, none of them reaches the canvas.
  await filmCard().getByRole("button", { name: "编辑片头标题" }).click();
  const title = filmCard().getByRole("textbox", { name: "片头标题" });
  await expect(title).toBeFocused();
  await title.fill("");
  await page.keyboard.type("海边 的一天 Delete z", { delay: 5 });
  await page.keyboard.press("Enter");
  await expect(title).toHaveCount(0);
  await expect(filmCard()).toContainText("海边 的一天 Delete z");
  await expect(filmCard()).toHaveCount(1);
  await expect(shotCards()).toHaveCount(2);
  await saved();
  expect((await storedFilm()).title).toBe("海边 的一天 Delete z");
  // One undo step takes the whole edit back.
  await page.locator(".canvas-stage").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+z");
  await expect(filmCard()).not.toContainText("海边 的一天");
  await page.keyboard.press("Control+y");
  await expect(filmCard()).toContainText("海边 的一天 Delete z");
  // The transition and the subtitles.
  await group("转场").getByRole("button", { name: "直接切换" }).click();
  await group("字幕").getByRole("button", { name: "关" }).click();
  await saved();
  const film = await storedFilm();
  expect(film.transition).toBe("cut");
  expect(film.subtitles).toBe("off");
  await page.locator(".canvas-stage").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+z");
  await expect(
    group("字幕").getByRole("button", { name: "开" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    group("转场").getByRole("button", { name: "直接切换" }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Control+z");
  await expect(
    group("转场").getByRole("button", { name: "淡入淡出" }),
  ).toHaveAttribute("aria-pressed", "true");
  await saved();
  const back = await storedFilm();
  expect(back.transition).toBeUndefined();
  expect(back.subtitles).toBeUndefined();
});

test("a music file is taken in and its volume is set; it can be taken away again", async () => {
  const tone = path.join(out, "海边的歌.wav");
  writeTone(tone);
  await page.evaluate((p) => {
    window.go!.main!.App!.ChooseMusicFile = async () => p;
  }, tone);
  await expect(filmCard().getByRole("slider")).toHaveCount(0);
  await filmCard().getByRole("button", { name: "选择音乐文件" }).click();
  await expect(filmCard()).toContainText("海边的歌.wav");
  const slider = filmCard().getByRole("slider", { name: /背景音乐的音量/ });
  await expect(slider).toHaveValue("30");
  await slider.focus();
  // The slider's keys are its own: the canvas does not move or select anything.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(filmCard().locator(".doc-volume output")).toHaveText("50%");
  await page.locator(".canvas-stage").click({ position: { x: 5, y: 5 } });
  await saved();
  const film = await storedFilm();
  expect(film.musicName).toBe("海边的歌.wav");
  expect(film.musicVolume).toBe(50);
  expect(film.musicID).toMatch(/^[0-9a-f]{32}$/);
  // The file is in the data folder, not only named on the card.
  const dir = (await go<{ dataDir: string }>("Dashboard")).dataDir;
  expect(fs.readdirSync(path.join(dir, "music"))).toContain(
    `${film.musicID}.wav`,
  );
  await filmCard().getByRole("button", { name: "去掉" }).click();
  await expect(filmCard().getByRole("slider")).toHaveCount(0);
  await saved();
  const none = await storedFilm();
  expect(none.musicID).toBeUndefined();
  expect(none.musicVolume).toBeUndefined();
  // A file that is no music is refused with a reason, and nothing changes.
  const bad = path.join(out, "不是音乐.mp3");
  fs.writeFileSync(bad, "not sound");
  await page.evaluate((p) => {
    window.go!.main!.App!.ChooseMusicFile = async () => p;
  }, bad);
  await filmCard().getByRole("button", { name: "选择音乐文件" }).click();
  await expect(page.getByText("这个文件读不出声音")).toBeVisible();
  await expect(filmCard().getByRole("slider")).toHaveCount(0);
  await page.evaluate((p) => {
    window.go!.main!.App!.ChooseMusicFile = async () => p;
  }, tone);
  await filmCard().getByRole("button", { name: "选择音乐文件" }).click();
  await expect(filmCard()).toContainText("海边的歌.wav");
});

test("a film shows its progress and can be canceled; nothing is left of it", async () => {
  await go("SetQAFilmDelay", 20000);
  // (The card was brought just into view at the right edge: its last row is
  // under the minimap.)
  await panClear(makeButton(), filmCard());
  await makeButton().click();
  const bar = filmCard().getByRole("progressbar", { name: "拼成片进度" });
  await expect(bar).toBeVisible();
  await expect
    .poll(async () => Number(await bar.getAttribute("aria-valuenow")), {
      timeout: 10000,
    })
    .toBeGreaterThan(0);
  await expect(filmCard()).toContainText("%");
  // The bar is as long as the number says (scaled, not sized: 0.9.19).
  await expect
    .poll(() =>
      bar.evaluate((el) => {
        const fill = el.firstElementChild!.getBoundingClientRect().width;
        return Math.abs(
          (fill / el.getBoundingClientRect().width) * 100 -
            Number(el.getAttribute("aria-valuenow")),
        );
      }),
    )
    .toBeLessThanOrEqual(1);
  // While it is made, it cannot be asked for again, and the card cannot be deleted.
  await expect(makeButton()).toBeDisabled();
  await filmCard().locator(".doc-head").click();
  await page.getByRole("button", { name: /删除所选/ }).click();
  await expect(page.getByText("正在拼成片。请先取消")).toBeVisible();
  await expect(filmCard()).toHaveCount(1);
  await page.keyboard.press("Escape");
  await saved();
  const during = await storedFilm();
  expect(during.films).toHaveLength(1);
  // Closing the program would stop it: the program counts it as a running task.
  const summary = await go<{ active: number }>("Dashboard");
  expect(summary.active).toBe(1);
  await filmCard().getByRole("button", { name: "取消" }).click();
  await expect(filmCard()).toContainText("已取消");
  await expect(bar).toHaveCount(0);
  await expect(makeButton("重拼")).toBeEnabled();
  expect((await go<{ active: number }>("Dashboard")).active).toBe(0);
  // The note can be let go.
  await filmCard().getByRole("button", { name: "忽略" }).click();
  await expect(filmCard()).not.toContainText("已取消");
  await saved();
  expect((await storedFilm()).films).toBeUndefined();
});

test("a film is made, played, and a second one can be chosen between", async () => {
  await go("SetQAFilmDelay", 0);
  await panClear(makeButton(), filmCard());
  await makeButton().click();
  const play = filmCard().locator(".doc-film-play");
  await expect(play).toBeVisible({ timeout: 60000 });
  await expect(play).toHaveAccessibleName("播放成片 1");
  // Nothing loads until it is asked for.
  await expect(filmCard().locator("video")).toHaveCount(0);
  await expect(filmCard()).toContainText("0:03");
  await expect(filmCard()).toContainText("144×256");
  // The way is over: what is left is to take the film away. 导出 mp4 is the one
  // solid button, 重拼 a plain one, and the steps have given up their lines.
  await expect(exportVideo()).toHaveClass(/ant-btn-primary/);
  await expect(makeButton("重拼")).toBeEnabled();
  await expect(makeButton("重拼")).not.toHaveClass(/ant-btn-primary/);
  await expect(stepList()).toHaveCount(0);
  await expect(filmCard().locator('[data-next-main="film"]')).toHaveCount(0);
  // Its picture is there before the press: the first shot's, whole.
  await expect(poster()).toHaveAttribute("src", new RegExp(pictures[0]));
  await expect(poster()).toHaveCSS("object-fit", "contain");
  await saved();
  const film = await storedFilm();
  expect(film.films).toHaveLength(1);
  const id = film.films![0];
  // Served by address with ranges.
  const res = await page.evaluate(async (id) => {
    const r = await fetch(`/media/film/${id}`, {
      headers: { Range: "bytes=0-99" },
    });
    return {
      status: r.status,
      type: r.headers.get("content-type"),
      length: (await r.arrayBuffer()).byteLength,
    };
  }, id);
  expect(res).toEqual({ status: 206, type: "video/mp4", length: 100 });
  await play.click();
  const video = filmCard().locator("video");
  await expect(video).toHaveCount(1);
  await expect(video).toHaveAttribute("aria-label", "成片 1");
  await expect(video).toBeFocused();
  await expect(poster()).toHaveCount(0);
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.duration), {
      timeout: 10000,
    })
    .toBeGreaterThan(2);
  // Keys of the player are its own: Space plays, it does not pan or select.
  await page.keyboard.press("Space");
  await expect(filmCard()).toHaveCount(1);
  await video.evaluate((v: HTMLVideoElement) => v.pause());
  // A second film (the first stays): two chips, the newest is shown.
  await panClear(makeButton("重拼"), filmCard());
  await go("SetQAFilmDelay", 4000);
  await makeButton("重拼").click();
  // While it is made, the one that is there is not the thing to do next.
  await expect(
    filmCard().getByRole("progressbar", { name: "拼成片进度" }),
  ).toBeVisible();
  await expect(exportVideo()).not.toHaveClass(/ant-btn-primary/);
  await expect(filmCard().locator(".doc-clip-chip")).toHaveCount(2, {
    timeout: 60000,
  });
  await go("SetQAFilmDelay", 0);
  await expect(exportVideo()).toHaveClass(/ant-btn-primary/);
  await expect(
    filmCard().getByRole("button", { name: /成片 2, 已挑中/ }),
  ).toBeVisible();
  await filmCard().getByRole("button", { name: "成片 1", exact: true }).click();
  await expect(
    filmCard().getByRole("button", { name: /成片 1, 已挑中/ }),
  ).toBeVisible();
  await saved();
  const two = await storedFilm();
  expect(two.films).toHaveLength(2);
  expect(two.chosenFilm).toBe(two.films![0]);
});

test("the video and the captions are exported through the save-path hook", async () => {
  const mp4 = path.join(out, "海边的一天 成片.mp4");
  const srt = path.join(out, "海边的一天.srt");
  const asked: string[] = [];
  await page.exposeFunction("qaAsked", (name: string) => asked.push(name));
  await page.evaluate(
    ([a, b]) => {
      window.go!.main!.App!.ChooseExportPath = async (...args: unknown[]) => {
        const name = String(args[0]);
        (window as unknown as { qaAsked: (n: string) => void }).qaAsked(name);
        return name.endsWith(".srt") ? b : a;
      };
    },
    [mp4, srt],
  );
  await filmCard().getByRole("button", { name: "导出 mp4" }).click();
  await expect(page.getByText("成片已保存")).toBeVisible();
  await filmCard().getByRole("button", { name: "导出字幕 (.srt)" }).click();
  await expect(page.getByText("字幕已保存")).toBeVisible();
  // The default names come from the canvas's name.
  expect(asked).toEqual(["海边的一天.mp4", "海边的一天.srt"]);
  const film = await storedFilm();
  const inData = await go<{ dataDir: string }>("Dashboard");
  const original = path.join(inData.dataDir, "films", `${film.chosenFilm}.mp4`);
  expect(fs.readFileSync(mp4).equals(fs.readFileSync(original))).toBe(true);
  expect(fs.statSync(mp4).size).toBeGreaterThan(1000);
  const text = fs.readFileSync(srt, "utf8");
  expect(text.startsWith("\uFEFF")).toBe(true);
  expect(text.slice(1)).toMatch(/^1\r\n00:00:00,\d{3} --> /);
  expect(text).toContain("清晨的海边，风很轻");
  expect(text).toContain("她沿着沙滩慢慢走");
  // Showing it in a folder is asked of the program (QA never opens a window).
  await page.evaluate(() => {
    (window as unknown as { qaRevealed: string[] }).qaRevealed = [];
    window.go!.main!.App!.RevealFilm = async (...args: unknown[]) => {
      (window as unknown as { qaRevealed: string[] }).qaRevealed.push(
        String(args[0]),
      );
    };
  });
  await filmCard().getByRole("button", { name: "在文件夹中显示" }).click();
  expect(
    await page.evaluate(
      () => (window as unknown as { qaRevealed: string[] }).qaRevealed,
    ),
  ).toEqual([film.chosenFilm]);
});

test("after the canvas is opened again everything is still there", async () => {
  const before = await storedFilm();
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(filmCard()).toBeVisible();
  await expect(filmCard().locator(".doc-clip-chip")).toHaveCount(2);
  await expect(filmCard()).toContainText("海边 的一天 Delete z");
  await expect(filmCard()).toContainText("海边的歌.wav");
  await expect(filmCard().locator(".doc-film-play")).toHaveAccessibleName(
    "播放成片 1",
  );
  expect(await storedFilm()).toEqual(before);
});

test("a film asked for anew is the one shown and the one 导出 mp4 saves, not the one chosen before", async () => {
  const chip = (n: number) =>
    filmCard().getByRole("button", { name: new RegExp(`^成片 ${n}(,|$)`) });
  const chosen = (n: number) =>
    filmCard().getByRole("button", { name: new RegExp(`成片 ${n}, 已挑中`) });
  // The older film is the chosen one, and choosing it is a step to undo.
  await chip(2).click();
  await chip(1).click();
  await expect(chosen(1)).toBeVisible();
  await saved();
  const two = await storedFilm();
  expect(two.chosenFilm).toBe(two.films![0]);
  await panClear(makeButton("重拼"), filmCard());
  await makeButton("重拼").click();
  await expect(filmCard().locator(".doc-clip-chip")).toHaveCount(3, {
    timeout: 60000,
  });
  const shown = () =>
    expect(filmCard().locator(".doc-film-play")).toHaveAccessibleName(
      "播放成片 3",
    );
  await expect(chosen(3)).toBeVisible();
  await shown();
  await saved();
  const three = await storedFilm();
  expect(three.chosenFilm).toBeUndefined();
  // No undo brings the old choice back over the new film.
  await page.locator(".canvas-stage").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await shown();
  await saved();
  // And 导出 mp4 saves that one.
  await page.evaluate(
    (file) => {
      const app = window.go!.main!.App! as unknown as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      const w = window as unknown as { qaExported: string[] };
      w.qaExported = [];
      app.ChooseExportPath = async () => file;
      const real = app.ExportFilmToPath;
      app.ExportFilmToPath = (...args) => {
        w.qaExported.push(String(args[0]));
        return real(...args);
      };
    },
    path.join(out, "新的成片.mp4"),
  );
  await panClear(exportVideo(), filmCard());
  await exportVideo().click();
  await expect(page.getByText("成片已保存")).toBeVisible();
  expect(
    await page.evaluate(
      () => (window as unknown as { qaExported: string[] }).qaExported,
    ),
  ).toEqual([three.films![2]]);
});

test("a film made before the card was changed: 重拼 is the solid button, 导出 mp4 a plain one, and a line says why", async () => {
  const stale = () => filmCard().locator(".doc-film-stale");
  const words = "片段或设置改过了，重拼后才会带上。";
  const solid = async (which: "export" | "remake") => {
    const [on, off] =
      which === "export"
        ? [exportVideo(), makeButton("重拼")]
        : [makeButton("重拼"), exportVideo()];
    await expect(on).toHaveClass(/ant-btn-primary/);
    await expect(off).not.toHaveClass(/ant-btn-primary/);
    await expect(filmCard().locator(".ant-btn-primary")).toHaveCount(1);
  };
  const retitle = async (title: string) => {
    await filmCard().getByRole("button", { name: "编辑片头标题" }).click();
    await filmCard().getByRole("textbox", { name: "片头标题" }).fill(title);
    await page.keyboard.press("Enter");
    await saved();
  };
  const was = (await stored()).viewport;
  await showFilmCard();
  await solid("export");
  await expect(stale()).toHaveCount(0);
  const before = (await storedFilm()).title!;
  await retitle("换过的片头标题");
  await expect(stale()).toHaveText(words);
  await expect(stale()).toHaveAttribute("role", "status");
  await solid("remake");
  // The line and the buttons are whole on the card, in both appearances and in
  // the longest of the languages.
  const look = async (lang: string, mode: string) => {
    await go("SetAppearance", mode);
    await go("SetInterfaceLanguage", lang);
    await showFilmCard();
    await expect(stale()).toBeVisible();
    await motionSettled(filmCard());
    const [needs, has] = await filmCard()
      .locator(".doc-film-result")
      .evaluate((el) => [el.scrollHeight, el.clientHeight]);
    expect(needs, `${lang} ${mode}`).toBeLessThanOrEqual(has);
    if (process.env.CANVAS_SHOTS) {
      fs.mkdirSync(process.env.CANVAS_SHOTS, { recursive: true });
      await filmCard().screenshot({
        path: path.join(
          process.env.CANVAS_SHOTS,
          `film-stale-${lang}-${mode}.png`,
        ),
      });
    }
    const r = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(r.violations, `${lang} ${mode}`).toEqual([]);
  };
  for (const lang of ["en", "vi", "ja", "ko", "zh-CN"])
    await look(lang, "dark");
  await look("zh-CN", "light");
  await go("SetAppearance", "dark");
  await showFilmCard();
  // Back as the film was made: it is the thing to take away again.
  await retitle(before);
  await expect(stale()).toHaveCount(0);
  await solid("export");
  // The view as it was: the tests after this one reach for the 文字稿 card.
  await go("SaveCanvas", { ...(await stored()), viewport: was });
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(filmCard()).toBeVisible();
});

test("an older film looked at beside one that matches: no line, and 重拼 is not solid", async () => {
  const whole = await stored();
  const chip = (n: number) =>
    filmCard().getByRole("button", { name: new RegExp(`^成片 ${n}(,|$)`) });
  const chosen = (n: number) =>
    filmCard().getByRole("button", { name: new RegExp(`成片 ${n}, 已挑中`) });
  const stale = filmCard().locator(".doc-film-stale");
  const retitle = async (title: string) => {
    await filmCard().getByRole("button", { name: "编辑片头标题" }).click();
    await filmCard().getByRole("textbox", { name: "片头标题" }).fill(title);
    await page.keyboard.press("Enter");
    await saved();
  };
  const plain = async () => {
    await expect(stale).toHaveCount(0);
    await expect(exportVideo()).toHaveClass(/ant-btn-primary/);
    await expect(makeButton("重拼")).not.toHaveClass(/ant-btn-primary/);
  };
  await showFilmCard();
  await retitle("另一个片头");
  await expect(stale).toBeVisible();
  // The new film is made; an older one is chosen to be watched during the wait.
  await go("SetQAFilmDelay", 4000);
  await panClear(makeButton("重拼"), filmCard());
  await makeButton("重拼").click();
  await expect(
    filmCard().getByRole("progressbar", { name: "拼成片进度" }),
  ).toBeVisible();
  await chip(1).click();
  await expect(chosen(1)).toBeVisible();
  // Once it is done it is the one shown all the same.
  await expect(chosen(3)).toBeVisible({ timeout: 60000 });
  await go("SetQAFilmDelay", 0);
  await saved();
  expect((await storedFilm()).chosenFilm).toBeUndefined();
  await plain();
  // The older one, made with the other title: the changes are in film 3 already.
  await chip(1).click();
  await expect(chosen(1)).toBeVisible();
  await saved();
  await plain();
  // Changed again, no film matches.
  await retitle("第三个片头");
  await expect(stale).toBeVisible();
  await expect(makeButton("重拼")).toHaveClass(/ant-btn-primary/);
  // The card as this test found it.
  const now = await stored();
  await go("SaveCanvas", { ...whole, revision: now.revision });
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(filmCard()).toBeVisible();
});

test("a film made before the card was changed, without the 成片组件: the line only where it can be downloaded", async () => {
  const whole = await stored();
  const stale = filmCard().locator(".doc-film-stale");
  const reopen = async () => {
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(filmCard()).toBeVisible();
  };
  await go("SaveCanvas", {
    ...whole,
    cards: whole.cards.map((c) =>
      c.kind === "film" ? { ...c, title: "组件不在时改的片头" } : c,
    ),
  });
  try {
    // On offer: 重拼 can follow the download, so the line says why.
    await go("StartTestComponent", `${root}/update`);
    await reopen();
    await expect(stale).toBeVisible();
    await expect(exportVideo()).not.toHaveClass(/ant-btn-primary/);
    await expect(filmCard().locator("[data-component-download]")).toHaveClass(
      /ant-btn-primary/,
    );
    await go("StopTestComponent");
    // Nothing to download: 重拼 cannot be done, the made film is what there is.
    await go("StartTestComponent", "");
    await reopen();
    await expect(filmCard().locator('[data-component="none"]')).toBeVisible();
    await expect(exportVideo()).toHaveClass(/ant-btn-primary/);
    await expect(makeButton("重拼")).toBeDisabled();
    await expect(makeButton("重拼")).not.toHaveClass(/ant-btn-primary/);
    await expect(stale).toHaveCount(0);
  } finally {
    await go("StopTestComponent");
    const now = await stored();
    await go("SaveCanvas", { ...whole, revision: now.revision });
    await reopen();
  }
});

test("a finished 成片 while the 成片组件 is absent: 导出 mp4 stays the one solid button", async () => {
  // The program says it has no ffmpeg and offers the download (nothing is
  // fetched here).
  await go("StartTestComponent", `${root}/update`);
  const reopen = async () => {
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(filmCard()).toBeVisible();
  };
  try {
    await reopen();
    const download = filmCard().locator("[data-component-download]");
    await expect(download).toBeVisible();
    await expect(download).not.toHaveClass(/ant-btn-primary/);
    await expect(exportVideo()).toHaveClass(/ant-btn-primary/);
    await expect(makeButton("重拼")).toBeDisabled();
  } finally {
    await go("StopTestComponent");
    await reopen();
  }
  await expect(makeButton("重拼")).toBeEnabled();
});

test("a clip that goes missing brings the steps and the plain buttons back", async () => {
  const whole = await stored();
  const reopen = async () => {
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(filmCard()).toBeVisible();
  };
  await go("SaveCanvas", {
    ...whole,
    cards: whole.cards.map((c) =>
      c.id === "h2" ? { ...c, clips: undefined, chosenClip: undefined } : c,
    ),
  });
  await reopen();
  await expect(filmCard()).toContainText("还没有片段的镜头：2");
  await expect(stepList()).toHaveCount(1);
  await expect(
    filmCard().locator('[data-step="clips"][data-done="false"]'),
  ).toHaveCount(1);
  await expect(exportVideo()).not.toHaveClass(/ant-btn-primary/);
  await expect(makeButton("重拼")).toBeDisabled();
  // With the clip back the card is a finished one again.
  const now = await stored();
  await go("SaveCanvas", { ...whole, revision: now.revision });
  await reopen();
  await expect(stepList()).toHaveCount(0);
  await expect(exportVideo()).toHaveClass(/ant-btn-primary/);
});

test("the film's picture, dark or light, behind the button: both appearances pass the accessibility check, and the keyboard's ring shows", async () => {
  const before = await stored();
  // A black and a white picture, as large as a picture of a shot.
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
  const play = filmCard().locator(".doc-film-play");
  for (const [i, tone] of ["dark-picture", "light-picture"].entries()) {
    const now = await stored();
    await go("SaveCanvas", {
      ...now,
      cards: now.cards.map((c) =>
        c.id === "h1" ? { ...c, candidates: [made[i]], chosen: made[i] } : c,
      ),
    });
    for (const mode of ["light", "dark"]) {
      await go("SetAppearance", mode);
      await showFilmCard();
      await expect(poster()).toHaveAttribute("src", new RegExp(made[i]));
      await play.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await expect(play).toBeFocused();
      await expect(play).toHaveCSS("outline-style", "solid");
      await expect(play).toHaveCSS("outline-offset", "-4px");
      await page.waitForTimeout(400);
      if (process.env.IW_SHOT_DIR)
        await filmCard().screenshot({
          path: path.join(process.env.IW_SHOT_DIR, `film-${tone}-${mode}.png`),
        });
      const r = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      expect(r.violations, `${tone} ${mode}`).toEqual([]);
    }
  }
  // The canvas as it was, view and all.
  await go("SetAppearance", "dark");
  const after = await stored();
  await go("SaveCanvas", { ...before, revision: after.revision });
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(filmCard()).toBeVisible();
});

test("a script that is deleted takes its 成片 card with it, and undo brings both back", async () => {
  await panTo(scriptCard().locator(".doc-head"));
  await scriptCard().locator(".doc-head").click();
  await page.getByRole("button", { name: /删除所选/ }).click();
  await expect(filmCard()).toHaveCount(0);
  await expect(shotCards()).toHaveCount(0);
  await saved();
  await page.locator(".canvas-stage").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+z");
  await expect(filmCard()).toHaveCount(1);
  await expect(shotCards()).toHaveCount(2);
  await saved();
});

test("both appearances and the five languages, with the accessibility check", async () => {
  await showFilmCard();
  for (const mode of ["dark", "light"]) {
    await go("SetAppearance", mode);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(filmCard()).toBeVisible();
    await page.waitForTimeout(400);
    await shot(`canvas-film-${mode}.png`);
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(results.violations, mode).toEqual([]);
  }
  await go("SetAppearance", "dark");
  const want: Record<string, { title: string; label: string; remake: string }> =
    {
      en: {
        title: "Final video",
        label: "Opening title",
        remake: "Make it again",
      },
      vi: {
        title: "Video hoàn chỉnh",
        label: "Tiêu đề mở đầu",
        remake: "Ghép lại",
      },
      ja: {
        title: "完成動画",
        label: "オープニングタイトル",
        remake: "作り直す",
      },
      ko: { title: "완성 영상", label: "오프닝 제목", remake: "다시 만들기" },
    };
  const han = /[一-鿿]/;
  for (const [lang, w] of Object.entries(want)) {
    await go("SetInterfaceLanguage", lang);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(filmCard()).toBeVisible();
    await expect(filmCard().locator(".doc-kind")).toContainText(w.title);
    await expect(filmCard()).toContainText(w.label);
    await expect(
      filmCard().getByRole("button", { name: w.remake, exact: true }),
    ).toBeVisible();
    const chrome = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          ".canvas-card.is-film .doc-head *, .canvas-card.is-film .doc-label *, .canvas-card.is-film .doc-view, .canvas-card.is-film .doc-foot *, .canvas-card.is-film .doc-film-export *",
        ),
      ]
        .filter((e) => e.children.length === 0)
        .map(
          (e) => (e.textContent ?? "") + (e.getAttribute("aria-label") ?? ""),
        )
        .join(" "),
    );
    if (lang !== "ja") expect(chrome, lang).not.toMatch(han);
    const text = await filmCard().innerText();
    expect(text).not.toMatch(/canvas\.|\{[a-z]+\}/);
    await page.waitForTimeout(300);
    await shot(`canvas-film-${lang}.png`);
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

test("when ffmpeg is missing the card shows the hint and disables make before clicking", async () => {
  // A page reload replaces the bindings, so the program itself is told to
  // report ffmpeg as missing (a QA-only switch), not a stub in the page.
  await go("SetQANoFFmpeg", true);
  try {
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
    await expect(filmCard()).toContainText("缺少拼成片需要的 ffmpeg");
    await expect(makeButton("重拼")).toBeDisabled();
  } finally {
    await go("SetQANoFFmpeg", false);
    await page.reload();
    await page.waitForFunction(() => !!window.go?.main?.App);
  }
  await expect(makeButton("重拼")).toBeEnabled();
});

test("no errors or warnings were logged while all of this was used", async () => {
  expect(problems).toEqual([]);
});
