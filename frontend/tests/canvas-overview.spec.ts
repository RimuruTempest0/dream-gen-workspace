// 画布 (0.9.15) desktop QA: readable cards when the canvas is zoomed out. Below a
// zoom where a card's text can no longer be read, each card shows a simple face
// (what it is, how it is doing); zooming in brings the full card back. Which kind
// says what, the text sizes on screen, that nothing but the face is drawn, and
// that selecting, dragging, box select, Alt-linking and the keyboard work on a
// face as on a card. A double press (or Enter) zooms to the card, a card being
// edited keeps its body, the 新手指引 keeps full cards. Five languages, 明 and 暗,
// the accessibility check, and a measure of what the faces cost to draw. Fake
// image service; nothing real is called and nothing is billed.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { motionSettled } from "./settle";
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
type Lang = "zh-CN" | "en" | "vi" | "ja" | "ko";
const table = JSON.parse(
  fs.readFileSync(
    path.resolve(import.meta.dirname, "../src/i18n/messages/canvas.json"),
    "utf8",
  ),
) as Record<Lang, Record<string, string>>;
const say = (lang: Lang, key: string, vars: Record<string, string> = {}) =>
  Object.entries(vars).reduce(
    (s, [k, v]) => s.split(`{${k}}`).join(v),
    table[lang][key],
  );
const zh = (key: string, vars?: Record<string, string>) =>
  say("zh-CN", key, vars);

/** The image service holds its answers back while `gate` is set (a picture "in the making"). */
let gate: Promise<void> | null = null;
/** The image service refuses while this is set (a request that fails). */
let refuse = false;

const SCRIPT =
  "清晨的海边，风很轻。她沿着沙滩慢慢走。“每一个清晨，都是重新开始的机会。”";

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
const scriptCard = () => page.locator(".canvas-card.is-script");
const shotCard = (n: number) => page.locator(".canvas-card.is-shot").nth(n - 1);
const filmCard = () => page.locator(".canvas-card.is-film");
const groupCard = () => page.locator(".canvas-card.is-group");
const faces = () => page.locator(".canvas-card.is-face");
const saved = () =>
  expect(page.locator(".canvas-status")).toHaveAttribute(
    "data-save-state",
    "saved",
    {
      timeout: 8000,
    },
  );
type Stored = {
  revision: number;
  viewport: { x: number; y: number; k: number };
  cards: Record<string, unknown>[];
  links: { from: string; to: string; role: string }[];
};
const stored = () => go<Stored>("GetCanvas", canvasID);
const storedCard = async (id: string) =>
  (await stored()).cards.find((c) => c.id === id) as {
    x: number;
    y: number;
    w: number;
    h: number;
  };
/** The layer's place and zoom, as the page set them. */
async function view() {
  return page.evaluate(() => {
    const m = new DOMMatrix(
      getComputedStyle(document.querySelector(".canvas-layer")!).transform,
    );
    return { x: m.e, y: m.f, k: m.a };
  });
}
/** Where a card is on the canvas (canvas units), from its element. */
async function place(card: Locator) {
  return card.evaluate((el) => {
    const m = new DOMMatrix(getComputedStyle(el).transform);
    return {
      x: m.e,
      y: m.f,
      w: (el as HTMLElement).offsetWidth,
      h: (el as HTMLElement).offsetHeight,
    };
  });
}
/** Zoom out with the wheel over the empty top edge of the canvas, to about 50%. */
async function wheelOut() {
  const stage = (await page.locator(".canvas-stage").boundingBox())!;
  await page.mouse.move(stage.x + stage.width / 2, stage.y + 6);
  for (let i = 0; i < 12 && (await view()).k >= 0.55; i++)
    await page.mouse.wheel(0, 120);
}
async function openEditor() {
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(page.locator(".canvas-stage")).toBeVisible();
}
/**
 * The program's answer about clip requests, for the requests named here (a clip
 * whose result is unknown cannot be made on demand with the fake services). It is
 * kept in the page's storage and read by a wrapper that is put in before the
 * editor first asks (see beforeAll), so it holds through reloads; the others are
 * asked of the program as usual.
 */
const stubClipStates = (map: Record<string, Record<string, unknown>> | null) =>
  page.evaluate((map) => {
    if (map) localStorage.setItem("qa-clip-states", JSON.stringify(map));
    else localStorage.removeItem("qa-clip-states");
  }, map);
async function reload() {
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(page.locator(".canvas-stage")).toBeVisible();
}
/** Opens the canvas with the view at zoom `k`, the script's corner at the top left. */
async function showAt(k: number, at = { x: 0, y: 0 }) {
  const now = await stored();
  await go("SaveCanvas", {
    ...now,
    viewport: { x: 28 - at.x * k, y: 24 - at.y * k, k },
  });
  await reload();
}
/** The canvas fitted, as 显示全部卡片 does (reduced motion: no glide). */
const fitAll = () =>
  page
    .getByRole("group", { name: "缩放" })
    .getByRole("button", { name: "显示全部卡片" })
    .click();
async function centre(card: Locator) {
  const b = (await card.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
async function drag(
  from: { x: number; y: number },
  by: { x: number; y: number },
) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + by.x / 2, from.y + by.y / 2, { steps: 4 });
  await page.mouse.move(from.x + by.x, from.y + by.y, { steps: 4 });
  await page.mouse.up();
}
const faceText = (card: Locator) =>
  card.locator(".canvas-face").evaluate((el) => (el as HTMLElement).innerText);
async function axe() {
  await motionSettled(page);
  const r = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(r.violations).toEqual([]);
}

const ids = {
  script: "s1",
  film: "f1",
  group: "g1",
  image: "i1",
  shot: (n: number) => `h${n}`,
};
let assets: string[] = [];

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c.toString("latin1")));
    req.on("end", () => {
      const reply = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.url?.endsWith("/models"))
        return reply(200, { data: [{ id: "qa-image" }] });
      if (req.url?.startsWith("/img/v1/images/"))
        return void Promise.resolve(gate).then(() =>
          refuse
            ? reply(400, { error: { message: "qa image refused" } })
            : reply(200, { data: [{ b64_json: fixture }] }),
        );
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts().flatMap((c) => c.pages())[0];
  await page.addInitScript(() => {
    const wrap = () => {
      const app = (window as unknown as { go?: { main?: { App?: any } } }).go
        ?.main?.App;
      if (!app) return false;
      if (app.__stubbed) return true;
      app.__stubbed = true;
      const real = app.CanvasClipStates;
      app.CanvasClipStates = async (ids: string[]) => {
        const raw = localStorage.getItem("qa-clip-states");
        if (!raw) return real(ids);
        const map = JSON.parse(raw) as Record<string, object>;
        const known = ids
          .filter((id) => map[id])
          .map((id) => ({ requestID: id, resends: 0, ...map[id] }));
        const rest = ids.filter((id) => !map[id]);
        return [...known, ...(rest.length ? await real(rest) : [])];
      };
      return true;
    };
    if (!wrap()) {
      const timer = setInterval(() => {
        if (wrap()) clearInterval(timer);
      }, 1);
    }
  });
  await page.waitForFunction(() => !!window.go?.main?.App);
  await page.evaluate(async () => window.go!.main!.App!.ResetDesktopQA());
  // The 新手指引 has its own tests (canvas-onboarding.spec.ts); here it stays away
  // until a test asks for it.
  await go("SetOnboardingQA", "auto-off", 0, ["first-card", "box-select"]);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await go("SetAppearance", "dark");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  // The view is read right after the keys and buttons: no glide (0.9.8). The
  // glide has its own test, which switches it back.
  await page.emulateMedia({ reducedMotion: "reduce" });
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
  await page.emulateMedia({ reducedMotion: null }).catch(() => {});
  await go("SetAppearance", "system").catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await browser?.close();
  server?.closeAllConnections?.();
  await new Promise<void>((r) => server?.close(() => r()));
});

test("a canvas with a script, five kinds of shot and film, a group and a picture", async () => {
  assets = [
    (await go<{ id: string }>("ImportImage", "镜头一.png", fixture)).id,
    (await go<{ id: string }>("ImportImage", "镜头二.png", fixture)).id,
  ];
  const [a1, a2] = assets;
  const c = await go<{ id: string } & Record<string, unknown>>(
    "CreateCanvas",
    "海边的一天",
  );
  canvasID = c.id;
  const shot = (n: number, extra: Record<string, unknown>) => ({
    id: ids.shot(n),
    kind: "shot",
    x: 440 + (n - 1) * 360,
    y: 0,
    w: 340,
    h: 600,
    scriptID: ids.script,
    order: n,
    narration: `旁白${n}：清晨的海边，风很轻。`,
    visual: `画面${n}：清晨的海边，镜头缓缓推进`,
    seconds: 4,
    ...extra,
  });
  await go("SaveCanvas", {
    ...c,
    cards: [
      {
        id: ids.script,
        kind: "script",
        x: 0,
        y: 0,
        w: 380,
        h: 448,
        text: SCRIPT,
        look: "二十多岁的女孩，白色毛衣，长发；暖色胶片感",
        splitAt: await go("ScriptFingerprint", SCRIPT),
      },
      // 1: a picture picked, and a clip.
      shot(1, {
        candidates: [a1, a2],
        chosen: a2,
        clips: ["qa-clip-1"],
        chosenClip: "qa-clip-1",
      }),
      // 2: two pictures, none picked.
      shot(2, { candidates: [a1, a2] }),
      // 3: nothing yet.
      shot(3, {}),
      // 4: nothing yet, and cut from a longer shot (needs a look).
      shot(4, { check: true }),
      {
        id: ids.film,
        kind: "film",
        x: 1880,
        y: 0,
        w: 360,
        h: 400,
        scriptID: ids.script,
      },
      {
        id: ids.group,
        kind: "group",
        x: 0,
        y: 680,
        w: 1000,
        h: 420,
        title: "第一章",
      },
      {
        id: ids.image,
        kind: "image",
        x: 80,
        y: 760,
        w: 300,
        h: 200,
        assetID: a1,
      },
    ],
    links: [],
    viewport: { x: 28, y: 24, k: 1 },
  });
  await openEditor();
  await expect(shotCard(1)).toBeVisible();
  await page.waitForTimeout(1200);
  await saved();
});

test("at 100% the cards are full cards, and zooming out shows a face on each kind of card except a picture", async () => {
  await expect(faces()).toHaveCount(0);
  const cardsBefore = (await stored()).cards;
  await expect(scriptCard().locator(".doc")).toHaveCount(1);
  await expect(scriptCard().locator("[data-step]")).toHaveCount(6);
  expect((await view()).k).toBe(1);
  await fitAll();
  await expect.poll(async () => (await view()).k).toBeLessThan(0.6);
  // Script, four shots, the film and the group; the picture stays as it is.
  await expect(faces()).toHaveCount(7);
  await expect(page.locator('.canvas-card[data-face="overview"]')).toHaveCount(
    7,
  );
  await expect(page.locator(".canvas-card:not(.is-face)")).toHaveCount(1);
  await expect(
    page.locator(".canvas-card:not(.is-face) .canvas-image"),
  ).toHaveCount(1);
  // Nothing of the full cards is drawn underneath: no step list, no buttons, no fields.
  await expect(page.locator(".canvas-card.is-face .doc")).toHaveCount(0);
  // The link handle is not part of the full card: a face can be linked too.
  await expect(
    page.locator(".canvas-card.is-face button:not([data-link-handle])"),
  ).toHaveCount(0);
  await expect(
    page.locator(".canvas-card.is-face :is(input, textarea, select, video)"),
  ).toHaveCount(0);
  // The cards keep their accessible names and their place in the Tab order.
  await expect(scriptCard()).toHaveAttribute("aria-label", "文字稿卡片 1");
  await expect(shotCard(2)).toHaveAttribute(
    "aria-label",
    "文字稿 1 · 镜头 2 卡片",
  );
  await expect(filmCard()).toHaveAttribute("aria-label", "成片卡片，文字稿 1");
  await expect(groupCard()).toHaveAttribute("aria-label", "分组：第一章");
  expect(await page.locator(".canvas-card[tabindex='0']").count()).toBe(1);
  // Looking changes the view and nothing of the cards.
  await page.waitForTimeout(1200);
  await saved();
  expect((await stored()).cards).toEqual(cardsBefore);
});

test("each face says what its card is and how it is doing", async () => {
  // 文字稿: the icon, its name, the step the way is at, the first words.
  const script = scriptCard().locator(".canvas-face");
  await expect(script.locator(".canvas-face-kind")).toHaveText("文字稿");
  await expect(script.locator(".canvas-face-kind .anticon")).toHaveCount(1);
  await expect(script.locator("[data-face-step]")).toHaveText("第 4 步 · 出图");
  await expect(script.locator("[data-face-step]")).toHaveAttribute(
    "data-face-step",
    "images",
  );
  await expect(script.locator(".canvas-face-sub")).toContainText(
    "清晨的海边，风很轻。她沿着沙滩慢慢走。",
  );
  // 镜头 1: its chosen picture is the whole face, with its name over it.
  const one = shotCard(1).locator(".canvas-face");
  await expect(one).toHaveClass(/has-picture/);
  await expect(one.locator(".canvas-image img")).toHaveCount(1);
  await expect(one.locator(".canvas-face-tag")).toHaveText("镜头 1");
  await expect(one.locator("[data-face-state]")).toHaveAttribute(
    "data-face-state",
    "done",
  );
  await expect(one.locator("[data-face-state]")).toHaveText("完成");
  const img = (await one.locator("img").getAttribute("src"))!;
  expect(img).toContain(assets[1]);
  // 镜头 2: pictures and no pick; 镜头 3: nothing yet; 镜头 4: one that failed.
  // (镜头 2 shows its two pictures side by side, to pick from; 镜头 4 needs a look.)
  const two = shotCard(2).locator(".canvas-face");
  await expect(two).toHaveClass(/has-pick/);
  await expect(two).toContainText("镜头 2");
  await expect(two.locator(".canvas-face-pick-one img")).toHaveCount(2);
  await expect(two.locator("[data-face-pick]")).toHaveText("待挑图");
  await expect(two).not.toContainText("2 张候选图");
  await expect(two.locator("[data-face-state]")).toHaveCount(0);
  const shares = await two
    .locator(".canvas-face-pick-one")
    .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().width));
  const whole = (await two.boundingBox())!.width;
  expect(shares).toHaveLength(2);
  for (const w of shares) expect(Math.abs(w - whole / 2)).toBeLessThan(1.5);
  const three = shotCard(3).locator(".canvas-face");
  await expect(three).toContainText("镜头 3");
  await expect(three).toContainText("还没有图");
  const four = shotCard(4).locator(".canvas-face");
  await expect(four).toContainText("镜头 4");
  await expect(four).toContainText("还没有图");
  await expect(four.locator("[data-face-check]")).toHaveText("需核对");
  await expect(four.locator("[data-face-state]")).toHaveCount(0);
  // 成片: how many shots have a clip.
  const film = filmCard().locator(".canvas-face");
  await expect(film.locator(".canvas-face-kind")).toHaveText("成片");
  await expect(film.locator("[data-face-clips]")).toHaveText(
    "1/4 个镜头有片段",
  );
  // 分组: its title.
  await expect(groupCard().locator(".canvas-face-title")).toHaveText("第一章");
  // The face is real text a screen reader reads (nothing is an image of text).
  expect(await faceText(scriptCard())).toContain("第 4 步 · 出图");
  // The card points to the line that says how to get in (see the test of the hint).
  await expect(scriptCard()).toHaveAttribute(
    "aria-describedby",
    `face-hint-${ids.script}`,
  );
  await expect(page.locator(`#face-hint-${ids.script}`)).toHaveText(
    "双击或按 Enter 放大",
  );
  // A picture for the docs.
  await page.mouse.move(2, 2);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(docs, "canvas-overview.png") });
});

test("the way in is said on the face under the pointer or on the one selected, never on every face at once", async () => {
  const shown = page.locator(".canvas-face-hint:visible");
  await page.mouse.move(2, 2);
  // On every face, for the card to point to; seen on none.
  await expect(page.locator(".canvas-face-hint")).toHaveCount(7);
  await expect(shown).toHaveCount(0);
  await shotCard(2).hover();
  await expect(shown).toHaveCount(1);
  await expect(shotCard(2).locator(".canvas-face-hint")).toHaveText(
    "双击或按 Enter 放大",
  );
  await expect(shotCard(2)).toHaveAttribute(
    "aria-describedby",
    `face-hint-${ids.shot(2)}`,
  );
  await page.mouse.move(2, 2);
  await expect(shown).toHaveCount(0);
  // Selected: it stays with the card the pointer has left.
  await shotCard(3).click();
  await page.mouse.move(2, 2);
  await expect(shown).toHaveCount(1);
  await expect(shotCard(3).locator(".canvas-face-hint")).toBeVisible();
  // Two selected: no one face says it.
  await shotCard(1).click({ modifiers: ["Shift"] });
  await page.mouse.move(2, 2);
  await expect(shown).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(0);
});

test("the text on a face is about 12 to 14 px on screen, and stays inside its card", async () => {
  const { k } = await view();
  const report = await page.evaluate((k) => {
    const out: {
      card: string;
      text: string;
      px: number;
      inside: boolean;
    }[] = [];
    for (const card of document.querySelectorAll<HTMLElement>(
      ".canvas-card.is-face",
    )) {
      const box = card.getBoundingClientRect();
      for (const el of card.querySelectorAll<HTMLElement>(
        ".canvas-face p, .canvas-face-tag, .canvas-face-state, .canvas-face-kind > span",
      )) {
        const r = el.getBoundingClientRect();
        // The hint of a face nobody points at is not drawn.
        if (!r.width) continue;
        out.push({
          card: card.dataset.card!,
          text: el.textContent ?? "",
          px: parseFloat(getComputedStyle(el).fontSize) * k,
          inside:
            r.left >= box.left - 1 &&
            r.right <= box.right + 1 &&
            r.top >= box.top - 1 &&
            r.bottom <= box.bottom + 1,
        });
      }
    }
    return out;
  }, k);
  expect(report.length).toBeGreaterThan(10);
  for (const r of report) {
    expect(r.px, `${r.card} ${r.text}`).toBeGreaterThanOrEqual(11.5);
    expect(r.px, `${r.card} ${r.text}`).toBeLessThanOrEqual(14.2);
    expect(r.inside, `${r.card} ${r.text}`).toBe(true);
  }
});

test("the size keeps up with the zoom, and a card too small for it is capped, not overgrown", async () => {
  for (const k of [0.6, 0.35, 0.2]) {
    await showAt(k);
    await expect(faces()).toHaveCount(7);
    const sizes = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".canvas-face-kind")].map(
        (el) => parseFloat(getComputedStyle(el).fontSize),
      ),
    );
    const px = sizes.map((s) => s * k);
    for (const p of px) {
      expect(p, `at ${k}`).toBeGreaterThanOrEqual(k >= 0.35 ? 12.5 : 7);
      expect(p, `at ${k}`).toBeLessThanOrEqual(13.2);
    }
  }
  // The smallest zoom: the text is capped by the card (the card is only 38 px wide
  // there), and the card is never overgrown by it.
  await showAt(0.1);
  await expect(faces()).toHaveCount(7);
  const over = await page.evaluate(
    () =>
      [...document.querySelectorAll<HTMLElement>(".canvas-face-body")].filter(
        (el) => el.scrollWidth > el.clientWidth + 1,
      ).length,
  );
  expect(over).toBe(0);
});

test("the faces come and go with the zoom: not at 80%, there at 64%, gone again at 80%", async () => {
  await showAt(1);
  await expect(faces()).toHaveCount(0);
  await page.keyboard.press("-");
  await expect.poll(async () => (await view()).k).toBeCloseTo(0.8, 2);
  await expect(faces()).toHaveCount(0);
  await page.keyboard.press("-");
  await expect.poll(async () => (await view()).k).toBeCloseTo(0.64, 2);
  await expect(scriptCard()).toHaveClass(/is-face/);
  await expect(shotCard(1)).toHaveClass(/is-face/);
  await page.keyboard.press("+");
  await expect.poll(async () => (await view()).k).toBeCloseTo(0.8, 2);
  await expect(faces()).toHaveCount(0);
  await expect(scriptCard().locator("[data-step]")).toHaveCount(6);
  // 0 goes back to 100%, 1 fits everything again.
  await page.keyboard.press("1");
  await expect(faces().first()).toBeVisible();
  await page.keyboard.press("0");
  await expect.poll(async () => (await view()).k).toBe(1);
  await expect(faces()).toHaveCount(0);
});

test("with a glide, the faces follow the zoom and the full cards come back where it ends", async () => {
  await page.emulateMedia({ reducedMotion: null });
  try {
    await showAt(1);
    await expect(faces()).toHaveCount(0);
    // Watch the zoom and the faces frame by frame while it glides far.
    await page.evaluate(() => {
      const w = window as unknown as {
        __seen: { k: number; faces: number }[];
        __watch: boolean;
      };
      w.__seen = [];
      w.__watch = true;
      const tick = () => {
        const m = new DOMMatrix(
          getComputedStyle(document.querySelector(".canvas-layer")!).transform,
        );
        w.__seen.push({
          k: m.a,
          faces: document.querySelectorAll("[data-face]").length,
        });
        if (w.__watch) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    for (let i = 0; i < 7; i++) await page.keyboard.press("-");
    await expect.poll(async () => (await view()).k).toBeCloseTo(0.21, 2);
    await expect(faces()).toHaveCount(7);
    const seen = await page.evaluate(() => {
      const w = window as unknown as {
        __seen: { k: number; faces: number }[];
        __watch: boolean;
      };
      w.__watch = false;
      return w.__seen;
    });
    // The faces came while the glide was still on its way, not only where it ended.
    const early = seen.filter((p) => p.faces > 0 && p.k > 0.218);
    expect(early.length, JSON.stringify(seen.slice(0, 40))).toBeGreaterThan(0);
    // ...and never above where they leave: no frame has faces at a full zoom.
    expect(seen.filter((p) => p.faces > 0 && p.k > 0.8)).toEqual([]);
    await page.keyboard.press("0");
    await expect.poll(async () => (await view()).k).toBe(1);
    await expect(faces()).toHaveCount(0);
    await expect(scriptCard().locator("[data-step]")).toHaveCount(6);
  } finally {
    await page.emulateMedia({ reducedMotion: "reduce" });
  }
});

test("a face is a card to the pointer: it is selected, dragged, resized, box-selected and moved by the keys", async () => {
  await showAt(0.4);
  await expect(faces()).toHaveCount(7);
  const { k } = await view();
  // Select by a press, with the ring, the handles and the selection bar.
  const three = shotCard(3);
  await three.click();
  await expect(three).toHaveClass(/is-selected/);
  await expect(three).toHaveAttribute("aria-label", /已选中/);
  await expect(three.locator(".canvas-handle")).toHaveCount(4);
  await expect(page.locator(".canvas-selection-bar")).toBeVisible();
  // Drag it: one step of the canvas, by the distance on screen over the zoom.
  const before = await place(three);
  await drag(await centre(three), { x: 60, y: 40 });
  const moved = await place(three);
  expect(moved.x - before.x).toBeCloseTo(60 / k, 0);
  expect(moved.y - before.y).toBeCloseTo(40 / k, 0);
  await expect(three).toHaveClass(/is-face/);
  await expect(three).toHaveClass(/is-selected/);
  await saved();
  expect(await storedCard(ids.shot(3))).toMatchObject({
    x: moved.x,
    y: moved.y,
  });
  await page.getByRole("button", { name: "撤销" }).click();
  await expect.poll(async () => (await place(three)).x).toBe(before.x);
  // Resize by a corner handle: the card is larger, still a face.
  const se = three.locator(".canvas-handle-se");
  const handle = (await se.boundingBox())!;
  await drag(
    { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 },
    { x: 40, y: 30 },
  );
  const resized = await place(three);
  expect(resized.w).toBeGreaterThan(before.w);
  expect(resized.h).toBeGreaterThan(before.h);
  await expect(three).toHaveClass(/is-face/);
  await page.getByRole("button", { name: "撤销" }).click();
  await expect.poll(async () => (await place(three)).w).toBe(before.w);
  // The keys: an arrow moves the selected card, Escape lets it go.
  await three.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await place(three)).x).toBe(before.x + 10);
  await page.getByRole("button", { name: "撤销" }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".canvas-card.is-selected")).toHaveCount(0);
  // A box over empty canvas takes the faces it touches.
  const stage = (await page.locator(".canvas-stage").boundingBox())!;
  const one = (await shotCard(1).boundingBox())!;
  const two = (await shotCard(2).boundingBox())!;
  await page.keyboard.press("v");
  const from = { x: one.x - 8, y: Math.max(stage.y + 8, one.y - 14) };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(two.x + two.width - 4, two.y + two.height - 4, {
    steps: 6,
  });
  await page.mouse.up();
  await expect(shotCard(1)).toHaveClass(/is-selected/);
  await expect(shotCard(2)).toHaveClass(/is-selected/);
  await expect(shotCard(3)).not.toHaveClass(/is-selected/);
  await page.keyboard.press("Escape");
});

test("Alt-dragging a picture onto a face links it, and a face is selected by the keyboard", async () => {
  await showAt(0.4);
  const image = page.locator(".canvas-card:not(.is-doc):not(.is-group)");
  await expect(image).toHaveCount(1);
  const home = await storedCard(ids.image);
  const from = await centre(image);
  const onShot = await centre(shotCard(3));
  const hint = page.locator(".canvas-link-hint");
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + onShot.x) / 2, (from.y + onShot.y) / 2, {
    steps: 4,
  });
  await page.mouse.move(onShot.x, onShot.y, { steps: 4 });
  await expect(hint).toContainText("按住 Alt 松开：设为参考图");
  await page.keyboard.down("Alt");
  await expect(hint).toHaveClass(/is-armed/);
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await expect(hint).toHaveCount(0);
  await expect
    .poll(async () => (await stored()).links.at(-1))
    .toMatchObject({
      from: ids.image,
      to: ids.shot(3),
      role: "reference",
    });
  expect(await storedCard(ids.image)).toMatchObject({ x: home.x, y: home.y });
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(page.locator(".canvas-links line.is-reference")).toHaveCount(0);
  // The keyboard: Tab order holds one card, Ctrl + arrow walks on to the next, Space selects.
  await scriptCard().focus();
  await page.keyboard.press("Control+ArrowRight");
  await expect(shotCard(1)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(shotCard(1)).toHaveClass(/is-selected/);
  await page.keyboard.press("Escape");
});

test("a double press on a face brings that card close, and Enter does too and opens its text", async () => {
  await showAt(0.4);
  const two = shotCard(2);
  await expect(two).toHaveClass(/is-face/);
  await two.dblclick();
  await expect.poll(async () => (await view()).k).toBeGreaterThan(0.7);
  // The card is whole, in the middle of the window, and a full card again.
  await expect(two).not.toHaveClass(/is-face/);
  await expect(two.locator(".doc")).toHaveCount(1);
  const stage = (await page.locator(".canvas-stage").boundingBox())!;
  const box = (await two.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(stage.x - 1);
  expect(box.x + box.width).toBeLessThanOrEqual(stage.x + stage.width + 1);
  expect(
    Math.abs(box.x + box.width / 2 - (stage.x + stage.width / 2)),
  ).toBeLessThan(4);
  // The others are still faces or out of sight; nothing was moved or changed.
  await expect(two).toHaveClass(/is-selected/);
  expect(await storedCard(ids.shot(2))).toMatchObject({
    x: 800,
    y: 0,
    w: 340,
    h: 600,
  });
  // Two slow presses are no double press.
  await showAt(0.4);
  await shotCard(3).click();
  await page.waitForTimeout(700);
  await shotCard(3).click();
  expect((await view()).k).toBeCloseTo(0.4, 2);
  await expect(faces()).toHaveCount(7);
  // Enter on a face: the card comes close and its text is opened.
  await scriptCard().focus();
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await view()).k).toBeGreaterThan(0.7);
  await expect(scriptCard()).not.toHaveClass(/is-face/);
  await expect(scriptCard().locator("textarea")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(scriptCard().locator("textarea")).toHaveCount(0);
  await saved();
});

test("a card whose text is being written keeps its body when the zoom crosses the threshold", async () => {
  await showAt(1);
  await expect(faces()).toHaveCount(0);
  await scriptCard()
    .locator('[data-step="script"] [data-step-toggle]')
    .dispatchEvent("click");
  await scriptCard().getByRole("button", { name: "编辑文字稿" }).click();
  const field = scriptCard().locator("textarea");
  await expect(field).toBeFocused();
  await field.press("End");
  await page.keyboard.type("风越来越大。");
  // Zoom out with the wheel over the empty canvas: the field keeps the keyboard.
  await wheelOut();
  await expect.poll(async () => (await view()).k).toBeLessThan(0.6);
  await expect(shotCard(1)).toHaveClass(/is-face/);
  await expect(scriptCard()).not.toHaveClass(/is-face/);
  await expect(field).toBeFocused();
  await page.keyboard.type("天亮了。");
  await expect(field).toHaveValue(/风越来越大。天亮了。$/);
  // Done writing: the card becomes a face, with what was written.
  await page.keyboard.press("Escape");
  await expect(scriptCard()).toHaveClass(/is-face/);
  await expect(scriptCard().locator(".canvas-face-sub")).toContainText(
    "清晨的海边，风很轻。",
  );
  await expect
    .poll(async () => (await storedCard(ids.script)) as unknown)
    .toMatchObject({ text: SCRIPT + "风越来越大。天亮了。" });
});

test("a card with the keyboard on one of its buttons keeps its body, and turns into a face once the keyboard leaves", async () => {
  await showAt(1);
  await expect(faces()).toHaveCount(0);
  const more = scriptCard().getByRole("button", { name: "更多" });
  await more.focus();
  await expect(more).toBeFocused();
  await wheelOut();
  await expect.poll(async () => (await view()).k).toBeLessThan(0.6);
  await expect(shotCard(1)).toHaveClass(/is-face/);
  await expect(scriptCard()).not.toHaveClass(/is-face/);
  await expect(more).toBeFocused();
  // The keyboard goes back to the card itself: the face comes.
  await scriptCard().focus();
  await expect(scriptCard()).toHaveClass(/is-face/);
});

test("a card with a video playing keeps its body when the zoom crosses the threshold, and turns into a face once it stops", async () => {
  // 镜头 1 has a clip: the page gets a real (tiny) video for it.
  await page.route("**/media/clip/qa-clip-1*", (route) =>
    route.fulfill({ status: 200, contentType: "video/mp4", body: clipBytes }),
  );
  await showAt(1);
  await expect(faces()).toHaveCount(0);
  await shotCard(1).locator(".doc-clip-play").click();
  const video = shotCard(1).locator("video");
  await expect(video).toHaveCount(1);
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused))
    .toBe(true);
  // The keyboard leaves the card; the video plays on.
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
  await page.keyboard.press("-");
  await page.keyboard.press("-");
  await expect.poll(async () => (await view()).k).toBeCloseTo(0.64, 2);
  await expect(scriptCard()).toHaveClass(/is-face/);
  await expect(shotCard(2)).toHaveClass(/is-face/);
  await expect(shotCard(1)).not.toHaveClass(/is-face/);
  await expect(video).toHaveCount(1);
  expect(await video.evaluate((v: HTMLVideoElement) => !v.paused)).toBe(true);
  // Stopped: the card is a face like the others.
  await video.evaluate((v: HTMLVideoElement) => v.pause());
  await expect(shotCard(1)).toHaveClass(/is-face/);
  await page.unroute("**/media/clip/qa-clip-1*");
});

test("what is under way and what failed is on the faces, and the words change when the pictures arrive", async () => {
  // The script as it was split (the test before wrote on it).
  const now = await stored();
  await go("SaveCanvas", {
    ...now,
    cards: now.cards.map((c) =>
      c.id === ids.script ? { ...c, text: SCRIPT } : c,
    ),
  });
  await showAt(1, { x: 800, y: 0 });
  // 镜头 4: the image service refuses, a real failed request.
  const four = shotCard(4);
  refuse = true;
  await four.getByRole("button", { name: "出图", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "生成" }).click();
  await expect(four).toContainText("出图失败", { timeout: 20000 });
  refuse = false;
  // 镜头 3: pictures in the making.
  const three = shotCard(3);
  gate = new Promise<void>((release) => {
    (globalThis as unknown as { release: () => void }).release = release;
  });
  await three.getByRole("button", { name: "出图", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "生成" }).click();
  await expect(three).toContainText("生成中");
  await fitAll();
  await expect.poll(async () => (await view()).k).toBeLessThan(0.6);
  await expect(three).toHaveClass(/is-face/);
  await expect(three.locator("[data-face-state]")).toHaveText("进行中");
  await expect(three.locator("[data-face-state] .anticon")).toHaveCount(1);
  // 失败 on a face is what the script card says too: the latest request failed
  // and nothing came of the shot.
  await expect(four.locator("[data-face-state]")).toHaveText("失败");
  // The script's way is at 出图, with work under way and a shot that failed: both
  // are said, the one that needs the customer first.
  await expect(scriptCard().locator("[data-face-state]")).toHaveText([
    "失败",
    "进行中",
  ]);
  // Released: two pictures come, none is picked yet, so the face shows both to pick from.
  (globalThis as unknown as { release: () => void }).release();
  gate = null;
  await expect(three.locator(".canvas-face-pick-one img")).toHaveCount(2, {
    timeout: 20000,
  });
  await expect(three.locator("[data-face-pick]")).toHaveText("待挑图");
  await expect(three.locator("[data-face-state]")).toHaveCount(0);
  await expect(scriptCard().locator("[data-face-state]")).toHaveText(["失败"]);
  await saved();
});

test("a clip whose result is unknown says 结果未知 on its face, never 失败, in the five languages", async () => {
  const before = await stored();
  // 镜头 3 asked for a clip, and nobody knows what came of it.
  await go("SaveCanvas", {
    ...before,
    cards: before.cards.map((c) =>
      c.id === ids.shot(3) ? { ...c, clipRequests: ["q-unknown"] } : c,
    ),
  });
  try {
    for (const lang of ["zh-CN", "en", "vi", "ja", "ko"] as Lang[]) {
      await go("SetInterfaceLanguage", lang);
      await stubClipStates({ "q-unknown": { state: "unknown" } });
      await showAt(0.5);
      const mark = shotCard(3).locator("[data-face-state]");
      await expect(mark).toHaveAttribute("data-face-state", "unknown");
      await expect(mark).toHaveText(say(lang, "canvas.overview.state.unknown"));
      await expect(mark.locator(".anticon")).toHaveCount(1);
      // Not the word for a request that failed.
      expect(await mark.innerText()).not.toBe(
        say(lang, "canvas.overview.state.failed"),
      );
    }
    expect(say("zh-CN", "canvas.overview.state.unknown")).toBe("结果未知");
  } finally {
    await stubClipStates(null);
    await go("SetInterfaceLanguage", "zh-CN");
    const now = await stored();
    await go("SaveCanvas", {
      ...now,
      cards: now.cards.map((c) => {
        if (c.id !== ids.shot(3)) return c;
        const { clipRequests: _gone, ...rest } = c as Record<string, unknown>;
        return rest;
      }),
    });
    await reload();
  }
});

test("while the 新手指引 is on, the cards keep their bodies, and the faces come once it is over", async () => {
  await go("SetOnboardingQA", "first", 0, []);
  const made = await go<{ id: string }>("CreateCanvas", "新手");
  await page.goto("http://wails.localhost/#/canvas");
  await page.goto(`http://wails.localhost/#/canvas/${made.id}`);
  await expect(page.locator(".canvas-tour")).toBeVisible();
  await page.locator('[data-onboarding="entry-script"]').click();
  await expect(page.locator('.canvas-tour[data-tour-step="2"]')).toBeVisible();
  await expect(scriptCard().locator("textarea")).toBeFocused();
  await page.keyboard.press("Escape");
  await wheelOut();
  await expect.poll(async () => (await view()).k).toBeLessThan(0.6);
  await expect(page.locator(".canvas-tour")).toBeVisible();
  await expect(scriptCard()).toBeVisible();
  await expect(scriptCard()).not.toHaveClass(/is-face/);
  await expect(scriptCard().locator("[data-step]")).toHaveCount(6);
  // Skipping ends the walk: the card is a face now.
  await page.locator('[data-tour="skip"]').click();
  await expect(page.locator(".canvas-tour")).toHaveCount(0);
  await expect(scriptCard()).toHaveClass(/is-face/);
  await go("SetOnboardingQA", "auto-off", 0, ["first-card", "box-select"]);
});

test("five languages, 明 and 暗, and the accessibility check", async () => {
  await openEditor();
  await showAt(0.4);
  await expect(faces()).toHaveCount(7);
  const han = /[一-鿿]/;
  for (const mode of ["dark", "light"]) {
    await go("SetAppearance", mode);
    await reload();
    await expect(faces()).toHaveCount(7);
    await expect(shotCard(1).locator("img")).toBeVisible();
    await page.mouse.move(2, 2);
    await page.waitForTimeout(300);
    await axe();
    // Selected, too: the ring is on the card, not in the face.
    await shotCard(2).click();
    await axe();
    await page.keyboard.press("Escape");
  }
  await go("SetAppearance", "dark");
  const langs: Lang[] = ["en", "vi", "ja", "ko"];
  for (const lang of langs) {
    await go("SetInterfaceLanguage", lang);
    await reload();
    await expect(faces()).toHaveCount(7);
    const stepName = say(lang, "canvas.step.name.images");
    await expect(scriptCard().locator("[data-face-step]")).toHaveText(
      say(lang, "canvas.overview.step", { n: "4", name: stepName }),
    );
    await expect(scriptCard().locator(".canvas-face-kind")).toHaveText(
      say(lang, "canvas.script.title"),
    );
    await expect(shotCard(2).locator("[data-face-pick]")).toHaveText(
      say(lang, "canvas.overview.toPick"),
    );
    await expect(shotCard(4).locator("[data-face-check]")).toHaveText(
      say(lang, "canvas.shot.check"),
    );
    await expect(shotCard(4).locator("[data-face-state]")).toHaveText(
      say(lang, "canvas.overview.state.failed"),
    );
    await expect(filmCard().locator("[data-face-clips]")).toHaveText(
      say(lang, "canvas.overview.clips", { done: "1", total: "4" }),
    );
    await expect(page.locator(`#face-hint-${ids.script}`)).toHaveText(
      say(lang, "canvas.overview.hint"),
    );
    // Nothing of the faces is a missing word, and only what the customer wrote is Chinese.
    const chrome = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          ".canvas-face-kind, .canvas-face-main, .canvas-face-tag, .canvas-face-state, .canvas-face-sub, .canvas-face-need, .canvas-face-hint",
        ),
      ]
        .filter(
          (e) =>
            !e.classList.contains("canvas-face-sub") ||
            !e.closest(".is-script"),
        )
        .map((e) => (e as HTMLElement).innerText)
        .join(" "),
    );
    expect(chrome).not.toMatch(/canvas\.|\{[a-z]+\}/);
    if (lang !== "ja") expect(chrome, lang).not.toMatch(han);
    await axe();
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await reload();
  await page.mouse.move(2, 2);
});

test("what drawing the faces costs: a face is a few nodes against a full card's dozens, and a pan over them keeps up with the screen", async () => {
  // A bigger canvas: five scripts (the most a canvas holds) with eight shots each, as a customer's would be.
  const now = await stored();
  const [a1, a2] = assets;
  const cards: Record<string, unknown>[] = [];
  for (let s = 0; s < 5; s++) {
    const sid = `ps${s}`;
    const y = s * 700;
    cards.push({
      id: sid,
      kind: "script",
      x: 0,
      y,
      w: 380,
      h: 448,
      text: SCRIPT,
      splitAt: await go("ScriptFingerprint", SCRIPT),
    });
    for (let n = 1; n <= 8; n++)
      cards.push({
        id: `${sid}-h${n}`,
        kind: "shot",
        x: 440 + (n - 1) * 360,
        y,
        w: 340,
        h: 600,
        scriptID: sid,
        order: n,
        narration: `旁白${n}：清晨的海边，风很轻。`,
        visual: `画面${n}：清晨的海边，镜头缓缓推进`,
        seconds: 4,
        candidates: n % 2 ? [a1, a2] : [a1],
        chosen: a1,
      });
  }
  await go("SaveCanvas", { ...now, cards, links: [] });
  await reload();
  await page.waitForTimeout(500);
  await fitAll();
  await expect.poll(async () => (await view()).k).toBeLessThan(0.5);
  const cdpSession = await page.context().newCDPSession(page);
  await cdpSession.send("Performance.enable");
  const nodes = () =>
    page.evaluate(
      () => document.querySelectorAll(".canvas-layer .canvas-card *").length,
    );
  const metrics = async () => {
    const m = (await cdpSession.send("Performance.getMetrics")).metrics;
    const get = (n: string) => m.find((x) => x.name === n)?.value ?? 0;
    return {
      task: get("TaskDuration"),
      script: get("ScriptDuration"),
      layout: get("LayoutDuration") + get("RecalcStyleDuration"),
    };
  };
  /** Panning the canvas 90 times, one input per frame, as the first measure did (docs/canvas/perf-m1.md). */
  const pan = async () => {
    await page.evaluate(() => {
      const w = window as unknown as {
        __frames: number[];
        __stop: boolean;
      };
      w.__frames = [];
      w.__stop = false;
      let last = performance.now();
      const tick = (now: number) => {
        w.__frames.push(now - last);
        last = now;
        if (!w.__stop) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const stage = (await page.locator(".canvas-stage").boundingBox())!;
    const start = await metrics();
    const x0 = stage.x + stage.width - 40;
    const y0 = stage.y + 90;
    await page.mouse.move(x0, y0);
    await page.keyboard.down("Space");
    await page.mouse.down();
    for (let i = 0; i < 90; i++) {
      await page.mouse.move(x0 - (i % 2 ? 3 : 0) - i * 4, y0 + (i % 3));
      await page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => r(null))),
      );
    }
    await page.mouse.up();
    await page.keyboard.up("Space");
    const end = await metrics();
    const frames = await page.evaluate(() => {
      const w = window as unknown as { __frames: number[]; __stop: boolean };
      w.__stop = true;
      return [...w.__frames].sort((a, b) => a - b);
    });
    return {
      frames: frames.length,
      p50: +frames[Math.floor(frames.length * 0.5)].toFixed(1),
      p95: +frames[Math.floor(frames.length * 0.95)].toFixed(1),
      max: +frames[frames.length - 1].toFixed(1),
      busyMs: Math.round((end.task - start.task) * 1000),
      scriptMs: Math.round((end.script - start.script) * 1000),
      layoutMs: Math.round((end.layout - start.layout) * 1000),
    };
  };
  const rendered = await page.locator(".canvas-card").count();
  const faceNodes = await nodes();
  const faceRun = await pan();
  // The same cards drawn full, just above the threshold (the nodes of a card do
  // not depend on the zoom).
  const now2 = await stored();
  await go("SaveCanvas", {
    ...now2,
    viewport: { ...(await view()), k: 0.78 },
  });
  await reload();
  await expect(faces()).toHaveCount(0);
  const full = await page.locator(".canvas-card").count();
  const fullCount = await nodes();
  const perCardFull = fullCount / full;
  const perCardFace = faceNodes / rendered;
  // The one render where every card on show swaps (a zoom step across the
  // threshold, 78% and 62%): from the key to the frame that shows the last swap.
  const swap = (key: "-" | "+") =>
    page.evaluate(
      (key) =>
        new Promise<{ ms: number; cards: number }>((resolve) => {
          const t0 = performance.now();
          document.body.dispatchEvent(
            new KeyboardEvent("keydown", { key, bubbles: true }),
          );
          const done = () =>
            key === "-"
              ? document.querySelectorAll(".canvas-card:not([data-face])")
                  .length === 0
              : document.querySelectorAll("[data-face]").length === 0;
          const tick = () => {
            const late = performance.now() - t0 > 5000;
            if (done() || late)
              requestAnimationFrame(() =>
                resolve({
                  ms: late ? -1 : performance.now() - t0,
                  cards: document.querySelectorAll(".canvas-card").length,
                }),
              );
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
      key,
    );
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
  const toFaces: number[] = [];
  const toFull: number[] = [];
  let swapped = 0;
  for (let i = 0; i < 5; i++) {
    const down = await swap("-");
    toFaces.push(down.ms);
    swapped = down.cards;
    const up = await swap("+");
    toFull.push(up.ms);
  }
  const stat = (xs: number[]) => {
    const sorted = [...xs].sort((a, b) => a - b);
    return {
      median: +sorted[Math.floor(sorted.length / 2)].toFixed(1),
      max: +sorted[sorted.length - 1].toFixed(1),
    };
  };
  const result = {
    swap: { cards: swapped, toFaces: stat(toFaces), toFull: stat(toFull) },
    cardsRendered: rendered,
    faceNodes,
    perCardFace: +perCardFace.toFixed(1),
    cardsFull: full,
    fullNodes: fullCount,
    perCardFull: +perCardFull.toFixed(1),
    pan: faceRun,
  };
  test.info().annotations.push({
    type: "PERF",
    description: JSON.stringify(result),
  });
  console.log("PERF", JSON.stringify(result));
  expect(perCardFace).toBeLessThan(perCardFull / 3);
  // Every card on show swaps in one render: within 100 ms (six frames of a 60 Hz
  // screen), the limit under which an answer is still felt as immediate.
  for (const ms of [...toFaces, ...toFull]) {
    expect(ms).toBeGreaterThan(0);
    expect(ms).toBeLessThan(100);
  }
  // Panning over faces is no slower than the bar the first measure set.
  expect(faceRun.p95).toBeLessThan(25);
  expect(faceRun.max).toBeLessThan(100);
  await cdpSession.detach();
});

test("a text says what stops its way: the shots to pick, or the model to add, in the five languages", async () => {
  const [a1, a2] = assets;
  const made = await go<{ id: string } & Record<string, unknown>>(
    "CreateCanvas",
    "挑图",
  );
  canvasID = made.id;
  const shot = (n: number, extra: Record<string, unknown>) => ({
    id: `p${n}`,
    kind: "shot",
    x: 440 + (n - 1) * 360,
    y: 0,
    w: 340,
    h: 600,
    scriptID: "ps",
    order: n,
    narration: `旁白${n}`,
    visual: `画面${n}`,
    seconds: 4,
    candidates: [a1, a2],
    ...extra,
  });
  const cards = (extra: Record<string, unknown>) => [
    {
      id: "ps",
      kind: "script",
      x: 0,
      y: 0,
      w: 380,
      h: 448,
      text: SCRIPT,
      splitAt: "",
    },
    shot(1, extra),
    shot(2, extra),
  ];
  const fingerprint = await go<string>("ScriptFingerprint", SCRIPT);
  const save = async (extra: Record<string, unknown>) =>
    go("SaveCanvas", {
      ...(await go<Record<string, unknown>>("GetCanvas", made.id)),
      cards: cards(extra).map((c) =>
        c.kind === "script" ? { ...c, splitAt: fingerprint } : c,
      ),
      links: [],
      viewport: { x: 28, y: 24, k: 0.5 },
    });
  const langs: Lang[] = ["zh-CN", "en", "vi", "ja", "ko"];
  // Two shots with pictures and none picked: the shots to pick are named.
  await save({});
  await openEditor();
  for (const lang of langs) {
    await go("SetInterfaceLanguage", lang);
    await reload();
    await expect(faces()).toHaveCount(3);
    const sep = say(lang, "canvas.next.sep");
    await expect(scriptCard().locator("[data-face-need]")).toHaveAttribute(
      "data-face-need",
      "pick",
    );
    await expect(scriptCard().locator("[data-face-need]")).toHaveText(
      say(lang, "canvas.overview.pick", { shots: ["1", "2"].join(sep) }),
    );
    await expect(shotCard(1).locator("[data-face-pick]")).toHaveText(
      say(lang, "canvas.overview.toPick"),
    );
  }
  // All picked, and no video model on this computer: the model to add.
  await save({ chosen: a2 });
  for (const lang of langs) {
    await go("SetInterfaceLanguage", lang);
    await reload();
    await expect(faces()).toHaveCount(3);
    await expect(scriptCard().locator("[data-face-need]")).toHaveAttribute(
      "data-face-need",
      "model",
    );
    await expect(scriptCard().locator("[data-face-need]")).toHaveText(
      say(lang, "canvas.overview.needModel.video"),
    );
    await expect(shotCard(1).locator("[data-face-pick]")).toHaveCount(0);
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await reload();
});

test("nothing was reported by the page", () => {
  expect(problems).toEqual([]);
});
