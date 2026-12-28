// 画布 (0.9.8) desktop QA: changing the 镜头节奏 or the 镜头数 of a 文字稿 card that
// is split already. The choice and the field stay open; a change asks first
// ("重新拆会丢掉已出的图和片段"): yes saves the new setting and splits by it with the
// usual flow, no leaves the card as it was and leaves no step to undo. 更多 → 重新拆镜头
// asks the same and splits by what the card has now. While a split runs neither
// can be changed. A fake 语言模型 stands in for the real one; nothing real is called.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import { panTo } from "./pan-to";
import { openAdjust } from "./script-card";
import AxeBuilder from "@axe-core/playwright";
import http from "node:http";
test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
let browser: Browser, page: Page, server: http.Server, root: string;
let canvasID = "";
const problems: string[] = [];
/** What the fake 语言模型 was asked, and how long it takes to answer. */
const asked: string[] = [];
let llmDelay = 0;

// 36 sentences of 2.53 seconds each: 91 seconds in all (8 to 30 shots can be done).
const SENTENCE = "清晨的海边，风很轻。";
const SCRIPT = SENTENCE.repeat(36);

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
const script = () => page.locator(".canvas-card.is-script").first();
const pace = () => script().locator(".doc-pace");
const option = (kind: "compact" | "moderate" | "relaxed") =>
  pace().locator(`[data-pace-option="${kind}"]`);
const field = () => pace().locator("[data-count-input]");
const shots = () => page.locator(".canvas-card.is-shot");
const dialog = () => page.getByRole("dialog");
const saved = () =>
  expect(page.locator(".canvas-status")).toHaveAttribute(
    "data-save-state",
    "saved",
    {
      timeout: 8000,
    },
  );
async function reopen() {
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
  await expect(script()).toBeVisible();
  await openAdjust(script());
}
/** What the program has saved on the script. */
const savedScript = async () => {
  const doc = await go<{
    cards: {
      kind: string;
      pace?: string;
      shotCount?: number;
      splitJob?: string;
    }[];
  }>("GetCanvas", canvasID);
  return doc.cards.filter((c) => c.kind === "script")[0];
};
/** How many shots the program has saved (the cards in view are fewer when some are out of it). */
const savedShots = async () => {
  const doc = await go<{ cards: { kind: string }[] }>("GetCanvas", canvasID);
  return doc.cards.filter((c) => c.kind === "shot").length;
};
/** Say yes in the confirm box, and wait until the split it started has put its shots on the card. */
async function yes() {
  const before = (await savedScript()).splitJob;
  await dialog().getByRole("button", { name: "拆成镜头" }).click();
  await expect
    .poll(async () => (await savedScript()).splitJob, { timeout: 25000 })
    .not.toBe(before);
  // The way goes on to 让镜头像同一个故事 by itself; 改 on 拆成镜头 shows the choice again.
  await openAdjust(script());
  await expect(pace()).not.toHaveAttribute("data-pace-lock", /.*/, {
    timeout: 25000,
  });
}
const no = () => dialog().getByRole("button", { name: "取消" }).click();
const fromMore = async (name: string) => {
  await script().getByRole("button", { name: "更多" }).click();
  await page.getByRole("menuitem", { name }).click();
};
const ask = async (value: string) => {
  await panTo(field());
  await field().click();
  await field().fill(value);
  await field().press("Enter");
};

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c.toString("latin1")));
    req.on("end", async () => {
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
        asked.push(text);
        const body = text.split("文字稿：\n")[1] ?? "";
        const sentences = body.match(/[^。！？]*[。！？]/g) ?? [body];
        // As many shots as the request says; with no number, four sentences to a shot.
        const wanted = Number(/正好切成 (\d+) 个镜头/.exec(text)?.[1] ?? 0);
        const n = wanted || Math.ceil(sentences.length / 4);
        const out = [];
        for (let i = 0; i < n; i++) {
          const from = Math.floor((i * sentences.length) / n);
          const to = Math.floor(((i + 1) * sentences.length) / n);
          const narration = sentences.slice(from, to).join("");
          out.push({
            narration,
            visual: `画面${i + 1}：${narration.slice(0, 6)}`,
          });
        }
        if (llmDelay) await new Promise((r) => setTimeout(r, llmDelay));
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
    kind: "llm",
    name: "QA 语言模型",
    baseURL: `${root}/llm/v1`,
    model: "qa-llm",
    key: "qa-llm-key",
  });
  canvasID = (await go<{ id: string }>("CreateCanvas", "拆后改节奏")).id;
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await expect(page.locator(".canvas-stage")).toBeVisible();
});
test.afterAll(async () => {
  await go("SetAppearance", "system").catch(() => {});
  await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
  await browser?.close();
  server?.closeAllConnections?.();
  await new Promise<void>((r) => server?.close(() => r()));
});

test("a script is split at 紧凑 first (the usual flow, one question)", async () => {
  await page.getByRole("button", { name: "添加文字稿" }).click();
  await expect(script().locator("textarea")).toBeFocused();
  await script().locator("textarea").fill(SCRIPT);
  await page.keyboard.press("Escape");
  await saved();
  await openAdjust(script());
  await option("compact").click();
  await script().locator('[data-next-main="split"]').click();
  await expect(dialog()).toBeVisible();
  // The first split loses nothing: it does not say that it does.
  await expect(dialog()).not.toContainText("重新拆会丢掉");
  await yes();
  await expect.poll(savedShots).toBe(9);
  expect(asked).toHaveLength(1);
  expect(asked[0]).toContain("3 到 6 秒一个镜头");
});

test("after the split a new 镜头节奏 asks first, and no puts the card back as it was with no step to undo", async () => {
  await openAdjust(script());
  await option("relaxed").click();
  await expect(dialog()).toBeVisible();
  await expect(dialog().locator(".ant-modal-confirm-title")).toHaveText(
    "拆成镜头？",
  );
  await expect(dialog()).toContainText("重新拆会丢掉已出的图和片段");
  await expect(dialog()).toContainText("替换现有的 9 个镜头");
  await expect(dialog()).toContainText("新的镜头节奏：舒缓");
  // Nothing was written yet: the card still shows what it was split at.
  await expect(option("compact")).toHaveAttribute("aria-pressed", "true");
  await no();
  await expect(dialog()).toHaveCount(0);
  await expect(option("compact")).toHaveAttribute("aria-pressed", "true");
  await expect(option("relaxed")).toHaveAttribute("aria-pressed", "false");
  expect(asked).toHaveLength(1);
  await expect.poll(savedShots).toBe(9);
  await saved();
  expect((await savedScript()).pace).toBe("compact");
  // The last step is still the split itself: one undo takes the shots away
  // (and not a change of the choice that was never made), one redo brings them.
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(shots()).toHaveCount(0);
  await expect(option("compact")).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "重做" }).click();
  await expect.poll(savedShots).toBe(9);
  await saved();
});

test("yes saves the new 镜头节奏 and splits by it again", async () => {
  await openAdjust(script());
  await option("relaxed").click();
  await expect(dialog()).toContainText("重新拆会丢掉已出的图和片段");
  await yes();
  expect(asked).toHaveLength(2);
  expect(asked[1]).toContain("8 到 15 秒一个镜头");
  expect(asked[1]).not.toContain("3 到 6 秒");
  await expect(option("relaxed")).toHaveAttribute("aria-pressed", "true");
  await expect(option("compact")).toHaveAttribute("aria-pressed", "false");
  await expect.poll(savedShots).toBe(9);
  await saved();
  expect((await savedScript()).pace).toBe("relaxed");
  // The new setting and the new shots are one undo step: the setting never
  // changes back while the shots stay cut by it.
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(option("compact")).toHaveAttribute("aria-pressed", "true");
  await expect(option("relaxed")).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "重做" }).click();
  await expect(option("relaxed")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(savedShots).toBe(9);
  await saved();
  expect((await savedScript()).pace).toBe("relaxed");
  await reopen();
  await expect(option("relaxed")).toHaveAttribute("aria-pressed", "true");
  // Picking the one it has is not a change: nothing is asked.
  await option("relaxed").click();
  await expect(dialog()).toHaveCount(0);
});

test("a new 镜头数 asks first too: no puts the field back, yes splits into exactly that many", async () => {
  await openAdjust(script());
  await ask("12");
  await expect(dialog()).toContainText("重新拆会丢掉已出的图和片段");
  await expect(dialog()).toContainText("新的镜头数：12");
  await no();
  await expect(dialog()).toHaveCount(0);
  await expect(field()).toHaveValue("");
  expect((await savedScript()).shotCount).toBeUndefined();
  expect(asked).toHaveLength(2);
  // The same number again, and yes.
  await ask("12");
  await yes();
  expect(asked).toHaveLength(3);
  expect(asked[2]).toContain("正好切成 12 个镜头");
  await expect.poll(savedShots).toBe(12);
  await expect(field()).toHaveValue("12");
  await expect(field()).toBeEnabled();
  // The pacing waits while a number is there.
  await expect(option("compact")).toBeDisabled();
  await saved();
  expect((await savedScript()).shotCount).toBe(12);
});

test("更多 → 重新拆镜头 writes the same sentence and splits by what the card has now", async () => {
  await openAdjust(script());
  await fromMore("重新拆镜头");
  await expect(dialog()).toContainText("重新拆会丢掉已出的图和片段");
  await expect(dialog()).toContainText("替换现有的 12 个镜头");
  // Nothing is being changed: no new setting is named.
  await expect(dialog()).not.toContainText("新的镜头");
  await no();
  expect(asked).toHaveLength(3);
  await fromMore("重新拆镜头");
  await yes();
  expect(asked).toHaveLength(4);
  expect(asked[3]).toContain("正好切成 12 个镜头");
  await expect.poll(savedShots).toBe(12);
});

test("clearing the number asks too, and splits by the pacing again", async () => {
  await openAdjust(script());
  await ask("");
  await expect(dialog()).toContainText("重新拆会丢掉已出的图和片段");
  await expect(dialog()).toContainText("不再指定镜头数，按镜头节奏“舒缓”拆");
  await yes();
  expect(asked).toHaveLength(5);
  expect(asked[4]).toContain("8 到 15 秒一个镜头");
  expect(asked[4]).not.toContain("正好切成");
  await expect.poll(savedShots).toBe(9);
  await expect(field()).toHaveValue("");
  await expect(option("relaxed")).toBeEnabled();
  await saved();
  expect((await savedScript()).shotCount).toBeUndefined();
});

test("while a split runs neither can be changed", async () => {
  await openAdjust(script());
  llmDelay = 2500;
  await fromMore("重新拆镜头");
  await dialog().getByRole("button", { name: "拆成镜头" }).click();
  await expect(pace()).toHaveAttribute("data-pace-lock", "running");
  await expect(option("compact")).toBeDisabled();
  await expect(field()).toBeDisabled();
  await expect(field()).toHaveAttribute(
    "title",
    "正在拆镜头，暂时不能改镜头数",
  );
  await expect(pace().getByRole("group", { name: "镜头节奏" })).toHaveAttribute(
    "title",
    "正在拆镜头，暂时不能改镜头节奏",
  );
  // Done, the way goes on to 让镜头像同一个故事 and shuts 拆成镜头.
  await expect(
    script().locator('[data-step="look"][data-open="true"]'),
  ).toBeVisible({ timeout: 25000 });
  llmDelay = 0;
  expect(asked).toHaveLength(6);
  await openAdjust(script());
  await expect(option("compact")).toBeEnabled();
  await expect(field()).toBeEnabled();
});

// The question fades and zooms in, and its text is there from the first frame:
// colours read before it has stopped are not the ones it has.
const opened = () =>
  expect
    .poll(() =>
      dialog().evaluate((el) => {
        const root = el.closest(".ant-modal-root")!;
        let opacity = 1;
        for (let e: Element | null = el; e; e = e.parentElement)
          opacity *= Number(getComputedStyle(e).opacity);
        return {
          opacity,
          // The dialog and its mask.
          animations: root.getAnimations({ subtree: true }).length,
          entering: root.querySelectorAll(
            '[class*="-appear"], [class*="-enter"]',
          ).length,
        };
      }),
    )
    .toEqual({ opacity: 1, animations: 0, entering: 0 });

test("both appearances and the five languages of the question, with the accessibility check", async () => {
  await openAdjust(script());
  for (const mode of ["dark", "light"]) {
    await go("SetAppearance", mode);
    await reopen();
    // The view the earlier steps left is saved with the canvas.
    await panTo(option("compact"));
    await option("compact").click();
    await expect(dialog()).toContainText("重新拆会丢掉已出的图和片段");
    await opened();
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(results.violations, mode).toEqual([]);
    await no();
    await expect(dialog()).toHaveCount(0);
  }
  await go("SetAppearance", "dark");
  const want: Record<string, { loses: string; pace: string }> = {
    en: {
      loses: "Splitting again loses the images and clips already made",
      pace: "New shot pacing: Tight",
    },
    vi: {
      loses: "Tách lại sẽ làm mất ảnh và clip đã tạo",
      pace: "Nhịp độ cảnh quay mới: Nhanh",
    },
    ja: {
      loses: "分け直すと、作成済みの画像とクリップが失われ",
      pace: "新しいショットのテンポ：きびきび",
    },
    ko: {
      loses: "다시 나누면 이미 만든 이미지와 클립이 사라지고",
      pace: "새 샷 리듬: 빠르게",
    },
  };
  const han = /[一-鿿]/;
  for (const [lang, w] of Object.entries(want)) {
    await go("SetInterfaceLanguage", lang);
    await reopen();
    // The view the earlier steps left is saved with the canvas.
    await panTo(option("compact"));
    await option("compact").click();
    await expect(dialog()).toContainText(w.loses);
    await expect(dialog()).toContainText(w.pace);
    const text = await dialog().innerText();
    if (lang !== "ja") expect(text, lang).not.toMatch(han);
    expect(text).not.toMatch(/canvas\.|\{[a-z]+\}/);
    await opened();
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(results.violations, lang).toEqual([]);
    await dialog().locator(".ant-modal-confirm-btns .ant-btn").first().click();
    await expect(dialog()).toHaveCount(0);
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await reopen();
});

test("no errors or warnings were logged while all of this was used", async () => {
  expect(problems).toEqual([]);
});
