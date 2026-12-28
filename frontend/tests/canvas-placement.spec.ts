// 画布 (0.9.14) desktop QA: two 文字稿 cards added from the toolbar before either
// is split, then both split. The second script keeps clear of the row of shots
// the first one's split will put to its right, and each split's shots and 成片
// card keep clear of every other card, so a click on a card reaches that card
// (0.9.13's real-service smoke saw the second script and its shots and 成片 card
// land on the first one's). A fake 语言模型 stands in for the real one; nothing
// real is called.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import http from "node:http";
import path from "node:path";
test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
const docs = path.resolve(import.meta.dirname, "../../docs");
let browser: Browser, page: Page, server: http.Server, root: string;
let canvasID = "";
const problems: string[] = [];

// Four sentences make one shot with the fake model: A gets 3 shots, B gets 6.
const A = "清晨的海边，风很轻。".repeat(12);
const B = "夜里的城市，灯还亮着。".repeat(24);

type Card = {
  id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
  scriptID?: string;
  splitJob?: string;
};
async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
const savedCards = async () =>
  (await go<{ cards: Card[] }>("GetCanvas", canvasID)).cards;
const byID = (id: string) => page.locator(`[data-card="${id}"]`);
const dialog = () => page.getByRole("dialog");
const saved = () =>
  expect(page.locator(".canvas-status")).toHaveAttribute(
    "data-save-state",
    "saved",
    {
      timeout: 8000,
    },
  );
/** The whole canvas in the window (the canvas's 1 key). */
async function fit() {
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
  await page.keyboard.press("1");
  await page.waitForTimeout(400);
}
/** Two cards cover some of the same canvas (touching edges do not count). */
const overlap = (a: Card, b: Card) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
function overlaps(cards: Card[]) {
  const out: string[] = [];
  for (let i = 0; i < cards.length; i++)
    for (let j = i + 1; j < cards.length; j++)
      if (overlap(cards[i], cards[j]))
        out.push(
          `${cards[i].kind} ${cards[i].id} × ${cards[j].kind} ${cards[j].id}`,
        );
  return out;
}

/** Adds a 文字稿 card with the toolbar button and types its text. */
async function addScript(text: string) {
  const count = async () =>
    (await savedCards()).filter((c) => c.kind === "script").length;
  const before = await count();
  await page.getByRole("button", { name: "添加文字稿" }).click();
  // A card out of the window is brought into it (cards out of it are not drawn).
  const textarea = page.locator(".canvas-card.is-script textarea");
  await expect(textarea).toHaveCount(1);
  await expect(textarea).toBeFocused();
  await expect(textarea).toBeInViewport({ ratio: 1 });
  await textarea.fill(text);
  await page.keyboard.press("Escape");
  await saved();
  expect(await count()).toBe(before + 1);
}

/** Splits a script with a real click on its 拆成镜头 button, and waits for its shots. */
async function split(id: string) {
  await fit();
  // 0.9.15: with the whole canvas in the window the cards show faces, and a
  // double press on a face brings that card close.
  if (await byID(id).getAttribute("data-face")) {
    await byID(id).dblclick();
    await expect(byID(id)).not.toHaveAttribute("data-face", "overview");
  }
  await byID(id).locator('[data-next-main="split"]').click();
  await expect(dialog()).toBeVisible();
  await dialog().getByRole("button", { name: "拆成镜头" }).click();
  await expect
    .poll(async () => (await savedCards()).find((c) => c.id === id)?.splitJob, {
      timeout: 25000,
    })
    .toBeTruthy();
  await saved();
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
      if (url.endsWith("/models"))
        return reply(200, { data: [{ id: "qa-llm" }] });
      if (url === "/llm/v1/messages") {
        const text = String(
          JSON.parse(Buffer.from(raw, "latin1").toString("utf8")).messages[0]
            .content,
        );
        const body = text.split("文字稿：\n")[1] ?? "";
        const sentences = body.match(/[^。！？]*[。！？]/g) ?? [body];
        const wanted = Number(/正好切成 (\d+) 个镜头/.exec(text)?.[1] ?? 0);
        const n = wanted || Math.ceil(sentences.length / 4);
        const out = [];
        for (let i = 0; i < n; i++) {
          const from = Math.floor((i * sentences.length) / n);
          const to = Math.floor(((i + 1) * sentences.length) / n);
          const narration = sentences.slice(from, to).join("");
          out.push({ narration, visual: `画面${i + 1}` });
        }
        return reply(200, {
          content: [
            {
              type: "text",
              text: JSON.stringify({ look: "暖色胶片感", shots: out }),
            },
          ],
          usage: { input_tokens: 300, output_tokens: 200 },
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
  await page.evaluate(async () => window.go!.main!.App!.ResetDesktopQA());
  await go("SetOnboardingQA", "auto-off", 0, []);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  page.on("console", (m) => {
    if (m.text().startsWith("You are trying to use a blocker on a POP")) return;
    if (m.type() === "error" || m.type() === "warning")
      problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  await go("SaveConnection", {
    kind: "llm",
    name: "QA 语言模型",
    baseURL: `${root}/llm/v1`,
    model: "qa-llm",
    key: "qa-llm-key",
  });
  canvasID = (await go<{ id: string }>("CreateCanvas", "两张文字稿")).id;
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(page.locator(".canvas-stage")).toBeVisible();
});
test.afterAll(async () => {
  await browser?.close();
  server?.closeAllConnections?.();
  await new Promise<void>((r) => server?.close(() => r()));
});

let first = "";
let second = "";

test("two 文字稿 cards from the toolbar: the second keeps clear of the first one's shot row", async () => {
  await addScript(A);
  await addScript(B);
  const cards = await savedCards();
  const [a, b] = cards.filter((c) => c.kind === "script");
  first = a.id;
  second = b.id;
  // The rows of shots and the 成片 card to the right of the first script: its
  // text is cut into at most 6 shots (two rows), and the second goes below them.
  const rows = {
    ...a,
    w: a.w + 56 + 4 * 340 + 3 * 24 + 56 + 380,
    h: 2 * 579 + 24,
  };
  expect(overlap(rows, b)).toBe(false);
  expect(b.y).toBeGreaterThanOrEqual(a.y + rows.h);
  expect(b.x).toBe(a.x);
});

test("splitting both puts every card clear of the others, and a click reaches each card", async () => {
  await split(first);
  await split(second);
  const cards = await savedCards();
  expect(
    cards.filter((c) => c.kind === "shot" && c.scriptID === first),
  ).toHaveLength(3);
  expect(
    cards.filter((c) => c.kind === "shot" && c.scriptID === second),
  ).toHaveLength(6);
  expect(cards.filter((c) => c.kind === "film")).toHaveLength(2);
  expect(overlaps(cards)).toEqual([]);
  // The shots of each script start right of it, the first row level with it.
  for (const id of [first, second]) {
    const s = cards.find((c) => c.id === id)!;
    const own = cards.filter((c) => c.kind === "shot" && c.scriptID === id);
    expect(Math.min(...own.map((c) => c.x))).toBe(s.x + s.w + 56);
    expect(Math.min(...own.map((c) => c.y))).toBe(s.y);
  }
  // On screen: the card under the middle of each card is that card.
  await fit();
  const missed = await page.evaluate(
    (ids) => {
      const out: string[] = [];
      for (const id of ids) {
        const el = document.querySelector(`[data-card="${id}"]`);
        if (!el) {
          out.push(`${id}: not shown`);
          continue;
        }
        const r = el.getBoundingClientRect();
        const hit = document
          .elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          ?.closest("[data-card]");
        const got = hit?.getAttribute("data-card");
        if (got !== id) out.push(`${id}: ${got ?? "nothing"}`);
      }
      return out;
    },
    cards.map((c) => c.id),
  );
  expect(missed).toEqual([]);
  // A real click on the second script's last shot selects that shot.
  const last = cards
    .filter((c) => c.kind === "shot" && c.scriptID === second)
    .at(-1)!;
  await byID(last.id).click({ position: { x: 20, y: 12 } });
  await expect(byID(last.id)).toHaveClass(/is-selected/);
  await page.screenshot({
    path: path.join(docs, "canvas-two-scripts-split.png"),
  });
});

test("no errors or warnings were logged while all of this was used", async () => {
  expect(problems).toEqual([]);
});
