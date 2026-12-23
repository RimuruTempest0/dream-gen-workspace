// 外部工具连接 (0.9.17) desktop QA: “每次生成前在软件里确认”. The real server, the
// real tool calls over HTTP and the real dialog; the image model is a counting
// fake on this computer, so every request it sees would have cost money.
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
import net from "node:net";
import path from "node:path";
test.describe.configure({ mode: "serial" });

const cdp = process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223";
// Screenshots to look at, when asked for.
const shots = process.env.IW_SHOT_DIR;
const fixture = fs
  .readFileSync(path.resolve(import.meta.dirname, "fixture.png"))
  .toString("base64");

type Lang = "zh-CN" | "en" | "vi" | "ja" | "ko";
const langs: Lang[] = ["zh-CN", "en", "vi", "ja", "ko"];
const table = JSON.parse(
  fs.readFileSync(
    path.resolve(
      import.meta.dirname,
      "../src/i18n/messages/externalConfirm.json",
    ),
    "utf8",
  ),
) as Record<Lang, Record<string, string>>;
const say = (
  key: string,
  params: Record<string, string> = {},
  lang: Lang = "zh-CN",
) =>
  table[lang][`externalConfirm.${key}`].replace(
    /\{(\w+)\}/g,
    (_, n) => params[n],
  );

let browser: Browser, page: Page, upstream: http.Server;
let port = 0;
let token = "";
const sent: string[] = [];
const problems: string[] = [];

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
const ready = () => page.waitForFunction(() => !!window.go?.main?.App);
async function open(route: string) {
  await page.goto(`http://wails.localhost/#/${route}`);
  await page.reload();
  await ready();
}
const settled = async () => {
  await page.waitForTimeout(500);
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== "running"),
  );
};
async function shot(name: string) {
  if (!shots) return;
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
}
function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
}

type Answer = {
  status?: string;
  code?: string;
  batchID?: string;
  reused?: boolean;
  images?: { taskID: string; status: string }[];
  done?: boolean;
};
// One tool call, as Claude Code makes it.
async function tool(name: string, args: unknown): Promise<Answer> {
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
      connection: "close",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const v = (await res.json()) as { result: { structuredContent: Answer } };
  return v.result.structuredContent;
}
const generate = (requestID: string, ...prompts: string[]) =>
  tool("generate_images", { requestID, prompts });

const dialog = () => page.locator(".confirm-modal");
const later = () => dialog().getByRole("button", { name: say("later") });
const decline = () => dialog().getByRole("button", { name: say("decline") });
const approve = (n: number) =>
  dialog().getByRole("button", { name: say("approve", { n: String(n) }) });
const badge = (n: number) =>
  page.getByRole("button", { name: say("badge", { n: String(n) }) });
const closed = () => expect(page.locator(".confirm-modal")).toBeHidden();
const pending = () => go<{ requestID: string }[]>("MCPPending");

test.beforeAll(async () => {
  upstream = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c.toString()));
    req.on("end", () => {
      const reply = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.url?.includes("/images/")) {
        const prompt = (JSON.parse(raw) as { prompt: string }).prompt;
        sent.push(prompt);
        if (prompt.startsWith("fail") && sent.length < 100)
          return reply(400, { error: { message: "QA refused this one" } });
        return reply(200, { data: [{ b64_json: fixture }] });
      }
      reply(200, { data: [{ id: "qa-image" }] });
    });
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", () => r()));
  const root = `http://127.0.0.1:${(upstream.address() as net.AddressInfo).port}`;
  port = await freePort();
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts().flatMap((c) => c.pages())[0];
  await ready();
  await go("ResetDesktopQA");
  await go("SetOnboardingQA", "auto-off", 0, []);
  await go("SetAppearance", "dark");
  await go("SaveConnection", {
    name: "QA 图片模型",
    baseURL: `${root}/v1`,
    model: "qa-image",
    key: "qa-img-key",
  });
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning")
      problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  await go("SetMCPPort", port);
  await go("SetMCPEnabled", true);
  token = await go<string>("MCPToken");
  await open("settings");
});
test.afterAll(async () => {
  if (page) {
    await page.setViewportSize({ width: 1280, height: 860 }).catch(() => {});
    await go("ResetDesktopQA").catch(() => {});
    await go("SetAppearance", "system").catch(() => {});
    await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
    await page.reload().catch(() => {});
    await ready().catch(() => {});
  }
  await browser?.close();
  upstream?.close();
});

test("the switch is off at first and is turned on from the keyboard", async () => {
  const panel = page.locator(".external-tools-panel");
  const toggle = panel.getByRole("switch", { name: say("setting") });
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toHaveAccessibleDescription(say("setting.hint"));
  await toggle.focus();
  await page.keyboard.press("Space");
  await expect(toggle).toBeChecked();
  expect(await go("MCPSettings")).toMatchObject({ confirm: true });
  await panel.locator(".external-confirm-setting").scrollIntoViewIfNeeded();
  await settled();
  await shot("confirm-setting");
});

test("a request waits: the dialog comes up anywhere and a stray Enter or Esc sends nothing", async () => {
  await open("assets");
  const answer = await generate("one", "a red fox in snow", "a crow on a wire");
  expect(answer.status).toBe("awaiting_confirmation");
  await expect(dialog()).toBeVisible();
  await expect(dialog()).toContainText(say("title"));
  await expect(dialog()).toContainText("a red fox in snow");
  await expect(dialog()).toContainText("a crow on a wire");
  await expect(dialog()).toContainText("QA 图片模型");
  await expect(dialog()).toContainText("qa-image");
  await expect(dialog()).toContainText(
    say("used.value", { used: "0", limit: "20" }),
  );
  await expect(approve(2)).toBeEnabled();
  // Never the button that costs money.
  await expect(later()).toBeFocused();
  await settled();
  await shot("confirm-dialog-dark");
  await page.keyboard.press("Enter");
  await closed();
  await expect(badge(1)).toBeVisible();
  expect(await pending()).toHaveLength(1);
  // It does not come back by itself, also when the tool asks again.
  expect(
    (await generate("one", "a red fox in snow", "a crow on a wire")).status,
  ).toBe("awaiting_confirmation");
  await page.waitForTimeout(1000);
  await closed();
  await badge(1).focus();
  await page.keyboard.press("Enter");
  await expect(dialog()).toBeVisible();
  await expect(later()).toBeFocused();
  await page.keyboard.press("Escape");
  await closed();
  expect(await pending()).toHaveLength(1);
  expect(sent).toEqual([]);
});

test("two waiting are answered one after another: yes sends once, no sends nothing", async () => {
  expect((await generate("two", "a lighthouse")).status).toBe(
    "awaiting_confirmation",
  );
  // A new request brings the dialog back, and is the one shown: the other was
  // put aside. The button in the rail starts again with the oldest.
  await expect(dialog()).toBeVisible();
  await expect(dialog()).toContainText(say("waiting", { n: "2" }));
  await expect(dialog()).toContainText("a lighthouse");
  await later().click();
  await closed();
  await badge(2).click();
  await expect(dialog()).toContainText("a red fox in snow");
  await later().click();
  await expect(dialog()).toContainText("a lighthouse");
  await later().click();
  await closed();
  await badge(2).click();
  await expect(dialog()).toContainText("a red fox in snow");
  // A double click answers one request only: the next one's yes is not ready yet.
  await expect(approve(2)).toBeEnabled();
  await page.evaluate(() => {
    const w = window as unknown as { early: boolean[] };
    w.early = [];
    const seen = new Set<string>();
    new MutationObserver(() => {
      const m = document.querySelector(".confirm-modal");
      const text = m?.querySelector(".confirm-prompts")?.textContent ?? "";
      const yes = m?.querySelector<HTMLButtonElement>(".ant-btn-primary");
      if (!text || !yes || seen.has(text)) return;
      seen.add(text);
      if (text.includes("a lighthouse")) w.early.push(yes.disabled);
    }).observe(document.body, { childList: true, subtree: true });
  });
  await approve(2).dblclick();
  await expect(dialog()).toContainText("a lighthouse");
  expect(
    await page.evaluate(
      () => (window as unknown as { early: boolean[] }).early,
    ),
  ).toEqual([true]);
  await expect(dialog()).not.toContainText(say("waiting", { n: "2" }));
  await expect.poll(() => sent.length).toBe(2);
  await expect(later()).toBeFocused();
  await expect(decline()).toBeEnabled();
  await decline().click();
  await closed();
  await expect(page.locator(".confirm-badge")).toHaveCount(0);
  const yes = await generate("one", "a red fox in snow", "a crow on a wire");
  expect(yes).toMatchObject({ reused: true });
  expect(yes.batchID).toBeTruthy();
  expect((await generate("two", "a lighthouse")).code).toBe("declined");
  await page.waitForTimeout(1000);
  expect([...sent].sort()).toEqual(["a crow on a wire", "a red fox in snow"]);
});

test("typing is not cut off, and the focus comes back afterwards", async () => {
  await open("pro");
  const prompt = page.locator("#prompt");
  await prompt.click();
  await prompt.pressSequentially("half a sentence ", { delay: 30 });
  const asked = generate("typing", "a paper boat");
  await asked;
  // The key just pressed keeps the dialog away for a moment.
  await page.keyboard.type("more");
  await page.waitForTimeout(400);
  await closed();
  await expect(dialog()).toBeVisible({ timeout: 5000 });
  await expect(prompt).toHaveValue("half a sentence more");
  await expect(later()).toBeFocused();
  await page.keyboard.press("Escape");
  await closed();
  await expect(prompt).toBeFocused();
});

test("a yes that is refused says why and the request stays", async () => {
  await go("SetMCPLimits", 4, 2);
  await badge(1).click();
  await expect(approve(1)).toBeEnabled();
  await approve(1).click();
  await expect(dialog().getByRole("alert")).toContainText(say("failed"));
  await expect(dialog().getByRole("alert")).toContainText("每天上限");
  await expect(dialog().locator(".anticon-loading")).toHaveCount(0);
  await settled();
  await shot("confirm-refused");
  expect(await pending()).toHaveLength(1);
  expect(sent).toHaveLength(2);
  await go("SetMCPLimits", 4, 20);
  await expect(approve(1)).toBeEnabled();
  await approve(1).click();
  await closed();
  await expect.poll(() => sent.length).toBe(3);
});

test("retry_image asks too, and says it is one image again", async () => {
  expect((await generate("bad", "fail: a kite")).status).toBe(
    "awaiting_confirmation",
  );
  await expect(approve(1)).toBeEnabled();
  await approve(1).click();
  await closed();
  const made = await generate("bad", "fail: a kite");
  await expect
    .poll(async () => (await tool("get_batch", { batchID: made.batchID })).done)
    .toBe(true);
  const batch = await tool("get_batch", { batchID: made.batchID });
  const before = sent.length;
  const again = await tool("retry_image", {
    requestID: "again",
    taskID: batch.images![0].taskID,
  });
  expect(again.status).toBe("awaiting_confirmation");
  await expect(dialog()).toContainText(say("about.retry"));
  await expect(dialog()).toContainText("fail: a kite");
  await decline().click();
  await closed();
  expect(sent).toHaveLength(before);
});

test("five languages, 明 and 暗, 800 px: nothing spills and axe passes", async () => {
  test.setTimeout(150000);
  await page.setViewportSize({ width: 800, height: 700 });
  const long =
    "a very long prompt without an end ".repeat(60) + "x".repeat(200);
  await generate("wide", long, "二号提示词\n第二行");
  for (const mode of ["dark", "light"] as const) {
    await go("SetAppearance", mode);
    for (const lang of langs) {
      await go("SetInterfaceLanguage", lang);
      await open("settings");
      await expect(dialog()).toBeVisible();
      await expect(dialog()).toContainText(say("title", {}, lang));
      // Its colours fade in when it becomes ready: axe must not look halfway.
      await expect(dialog().locator(".ant-btn-primary")).toBeEnabled();
      await settled();
      const wide = await page.evaluate(() => {
        const d = document.querySelector(".confirm-modal .ant-modal-content")!;
        const box = d.getBoundingClientRect();
        return {
          page:
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
          tall: box.bottom > window.innerHeight + 1 || box.top < -1,
          inside: [...d.querySelectorAll("button, dd, li, p, h3")]
            .filter((e) => e.getBoundingClientRect().right > box.right + 1)
            .map((e) => e.textContent),
        };
      });
      expect(wide, `${lang} ${mode}`).toEqual({
        page: 0,
        tall: false,
        inside: [],
      });
      const a11y = await new AxeBuilder({ page })
        .include(".confirm-modal")
        .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(a11y.violations, `${lang} ${mode}`).toEqual([]);
      await shot(`confirm-800-${mode}-${lang}`);
    }
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "dark");
  await page.setViewportSize({ width: 1280, height: 860 });
  await open("settings");
});

test("switching the connection off takes the question away, and nothing was sent", async () => {
  await expect(dialog()).toBeVisible();
  const before = sent.length;
  await go("SetMCPEnabled", false);
  await closed();
  await expect(page.locator(".confirm-badge")).toHaveCount(0);
  expect(await pending()).toEqual([]);
  expect(sent).toHaveLength(before);
});

test("nothing was reported to the console", async () => {
  expect(problems).toEqual([]);
});
