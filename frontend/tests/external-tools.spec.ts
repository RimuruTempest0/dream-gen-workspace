// 外部工具连接（MCP）(0.9.17) desktop QA: the panel on the settings page and the
// 外部工具 tags. Only the user's own build has the panel.
//
// The real clipboard is never touched (navigator.clipboard is replaced before
// every page load), the native folder dialog is never opened (ChooseMCPFolder is
// stubbed) and the only folder allowed is a temporary one made here. The server
// is the real one, on a free port (never 47821, which the user's program may
// hold). A failed start, a used-up day and the origin of tasks and images are
// stubbed in the page: making them is the server's and the tools' work.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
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
      "../src/i18n/messages/externalTools.json",
    ),
    "utf8",
  ),
) as Record<Lang, Record<string, string>>;
const zh = table["zh-CN"];
const say = (key: string, params: Record<string, string> = {}, lang = zh) =>
  lang[`externalTools.${key}`].replace(/\{(\w+)\}/g, (_, n) => params[n]);

type Settings = {
  available: boolean;
  enabled: boolean;
  state: string;
  port: number;
  hasToken: boolean;
  folders: string[] | null;
  maxImagesPerRequest: number;
  dailyLimit: number;
  usedToday: number;
};

let browser: Browser, page: Page;
let port = 0;
let folder = "";
const problems: string[] = [];

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ name, args }) => window.go!.main!.App![name](...args),
    { name, args },
  ) as Promise<T>;
}
const settings = () => go<Settings>("MCPSettings");
const ready = () => page.waitForFunction(() => !!window.go?.main?.App);
async function open() {
  await page.goto("http://wails.localhost/#/settings");
  await page.reload();
  await ready();
}
const panel = () => page.locator(".external-tools-panel");
const toggle = (lang = zh) =>
  panel().getByRole("switch", { name: say("title", {}, lang) });
const button = (name: string) =>
  panel().getByRole("button", { name, exact: true });
const tokenField = () => panel().locator("input.external-token");
const copied = () =>
  page.evaluate(() => (window as unknown as { copied: string[] }).copied);
// How often the page called a binding from now on, optionally answered late.
async function watchCalls(name: string, delay = 0) {
  await page.evaluate(
    ({ name, delay }) => {
      const w = window as unknown as { calls: Record<string, number> };
      w.calls = { ...w.calls, [name]: 0 };
      const app = window.go!.main!.App as Record<
        string,
        (...a: unknown[]) => Promise<unknown>
      >;
      const real = app[name];
      app[name] = async (...a) => {
        w.calls[name]++;
        if (delay) await new Promise((r) => setTimeout(r, delay));
        return real(...a);
      };
    },
    { name, delay },
  );
}
const calls = (name: string) =>
  page.evaluate(
    (name) =>
      (window as unknown as { calls: Record<string, number> }).calls[name],
    name,
  );
// Nothing moving and no loading spinner left.
const settled = async () => {
  await page.waitForTimeout(500);
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== "running"),
  );
};
async function shot(target: Locator | Page, name: string) {
  if (!shots) return;
  await target.screenshot({ path: path.join(shots, `${name}.png`) });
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

// What Claude Code does first, with the address and token of the command. The
// HTTP status, or 0 when nothing listens there.
async function connect(at: number, token: string): Promise<number> {
  try {
    const res = await fetch(`http://127.0.0.1:${at}/mcp`, {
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
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "qa", version: "1" },
        },
      }),
    });
    await res.text();
    return res.status;
  } catch {
    return 0;
  }
}

test.beforeAll(async () => {
  folder = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "iw-qa-external-")),
  );
  port = await freePort();
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts().flatMap((c) => c.pages())[0];
  await ready();
  await page.addInitScript(() => {
    const w = window as unknown as { copied: string[] };
    w.copied = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (s: string) => void w.copied.push(s),
        readText: async () => "",
      },
    });
  });
  await go("ResetDesktopQA");
  await go("SetAppearance", "dark");
  await go("SetOnboardingQA", "auto-off", 0, []);
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning")
      problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  await open();
});
test.afterAll(async () => {
  if (page) {
    await page.setViewportSize({ width: 1280, height: 860 }).catch(() => {});
    // A fresh data folder: nothing enabled, no folder allowed.
    await go("ResetDesktopQA").catch(() => {});
    await go("SetAppearance", "system").catch(() => {});
    await go("SetInterfaceLanguage", "zh-CN").catch(() => {});
    await page.reload().catch(() => {});
    await ready().catch(() => {});
  }
  await browser?.close();
  if (folder) fs.rmSync(folder, { recursive: true, force: true });
});

test("off at first: the panel says what it costs and what it may touch, and there is no token yet", async () => {
  await expect(panel()).toBeVisible();
  await expect(page.getByRole("region", { name: say("title") })).toBeVisible();
  await expect(toggle()).not.toBeChecked();
  await expect(panel().getByRole("status")).toHaveText(say("state.off"));
  await expect(panel()).toContainText(say("about"));
  await expect(panel()).toContainText(say("about.folders"));
  await expect(toggle()).toHaveAccessibleDescription(/照常计费/);
  await expect(panel()).toContainText(say("folders.empty"));
  await expect(panel().getByLabel(say("limits.perRequest"))).toHaveValue("4");
  await expect(panel().getByLabel(say("limits.daily"))).toHaveValue("20");
  await expect(panel()).toContainText(
    say("limits.used", { used: "0", limit: "20" }),
  );
  await expect(panel().getByLabel(say("port.label"))).toHaveValue("47821");
  await expect(tokenField()).toHaveValue("");
  await expect(tokenField()).toHaveAttribute("placeholder", say("token.none"));
  for (const name of ["connect.copy", "token.show", "token.copy"])
    await expect(button(say(name))).toBeDisabled();
  expect(await settings()).toMatchObject({
    available: true,
    enabled: false,
    hasToken: false,
  });
  await shot(panel(), "off");
});

test("the port: a wrong number is refused in place, a right one is saved with Enter", async () => {
  const field = panel().getByLabel(say("port.label"));
  await field.fill("80");
  const error = say("range", { min: "1024", max: "65535" });
  await expect(panel()).toContainText(error);
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(field).toHaveAccessibleDescription(error);
  await shot(panel(), "port-refused");
  await watchCalls("SetMCPPort");
  await field.press("Enter");
  await button(say("port.save")).click();
  // Not even asked for: the cursor goes to the number to correct.
  await expect(field).toBeFocused();
  expect(await calls("SetMCPPort")).toBe(0);
  expect((await settings()).port).toBe(47821);
  // What is being typed survives the refresh of every few seconds.
  await page.waitForTimeout(3500);
  await expect(field).toHaveValue("80");
  await field.fill(String(port));
  await expect(panel()).not.toContainText(error);
  await field.press("Enter");
  await expect.poll(async () => (await settings()).port).toBe(port);
  await expect(panel()).toContainText(`http://127.0.0.1:${port}/mcp`);
  await expect(page.getByText(say("port.saved"))).toBeVisible();
});

test("the switch works from the keyboard and makes a token that stays hidden", async () => {
  await toggle().focus();
  await page.keyboard.press("Space");
  await expect(toggle()).toBeChecked();
  await expect(toggle()).toBeFocused();
  const now = await settings();
  expect(now).toMatchObject({ enabled: true, hasToken: true });
  await expect(panel().getByRole("status")).toHaveText(say("state.running"));
  expect(now.state).toBe("running");
  await settled();
  await shot(panel(), "running");
  const token = await go<string>("MCPToken");
  expect(token.length).toBeGreaterThanOrEqual(32);
  await expect(tokenField()).toHaveAttribute("type", "password");
  // Not in the page at all until it is asked for.
  const inPage = () =>
    page.evaluate(
      (t) =>
        document.body.innerHTML.includes(t) ||
        [...document.querySelectorAll("input")].some((i) =>
          i.value.includes(t),
        ),
      token,
    );
  expect(await inPage()).toBe(false);
  expect(await copied()).toEqual([]);

  await button(say("token.show")).click();
  await expect(tokenField()).toHaveValue(token);
  await expect(tokenField()).toHaveAttribute("type", "text");
  await button(say("token.hide")).click();
  await expect(tokenField()).toHaveAttribute("type", "password");
  expect(await inPage()).toBe(false);

  // Replaced behind the page (what restoring a backup or another data folder
  // does): the old one is not shown on as if it still worked.
  await button(say("token.show")).click();
  await expect(tokenField()).toHaveValue(token);
  await go("RegenerateMCPToken");
  await expect(tokenField()).toHaveAttribute("type", "password", {
    timeout: 10000,
  });
  expect(await inPage()).toBe(false);
  await button(say("token.show")).click();
  await expect(tokenField()).toHaveValue(await go<string>("MCPToken"));
  await button(say("token.hide")).click();
});

test("what is clicked or typed while another change is being saved is not lost", async () => {
  await watchCalls("SetMCPPort", 1500);
  const field = panel().getByLabel(say("port.label"));
  const daily = panel().getByLabel(say("limits.daily"));
  const next = await freePort();
  await field.fill(String(next));
  await field.press("Enter");
  // Corrected, and a limit lowered, before the port is saved.
  await field.fill("50123");
  await daily.fill("5");
  await button(say("limits.save")).click();
  await expect.poll(async () => (await settings()).dailyLimit).toBe(5);
  expect((await settings()).port).toBe(next);
  await expect(page.getByText(say("limits.saved"))).toBeVisible();
  await expect(field).toHaveValue("50123");
  await expect(daily).toHaveValue("5");
  await go("SetMCPPort", port);
  await go("SetMCPLimits", 4, 20);
  await open();
  await expect(daily).toHaveValue("20");
});

test("the connect command goes to the clipboard on the click, as one PowerShell line", async () => {
  const token = await go<string>("MCPToken");
  expect(await copied()).toEqual([]);
  await button(say("connect.copy")).focus();
  await page.keyboard.press("Enter");
  await expect
    .poll(copied)
    .toEqual([
      `claude mcp add --transport http --scope user image-workbench http://127.0.0.1:${port}/mcp --header "Authorization: Bearer ${token}"`,
    ]);
  await expect(page.getByText(say("connect.copied"))).toBeVisible();
  await button(say("token.copy")).click();
  await expect.poll(async () => (await copied())[1]).toBe(token);
  await button(say("connect.removeCopy")).click();
  await expect
    .poll(async () => (await copied())[2])
    .toBe("claude mcp remove --scope user image-workbench");
  // Copying shows nothing.
  await expect(tokenField()).toHaveAttribute("type", "password");
  // The address and token in the command are the ones that connect.
  expect(await connect(port, token)).toBe(200);
});

test("regenerating asks first, says the old token stops working, and replaces it", async () => {
  const before = await go<string>("MCPToken");
  await button(say("token.show")).click();
  const regenerate = button(say("token.regenerate"));
  await regenerate.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(say("token.regenerate.title"));
  await expect(dialog).toContainText(say("token.regenerate.body"));
  await settled();
  await shot(page, "regenerate-confirm");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(regenerate).toBeFocused();
  expect(await go<string>("MCPToken")).toBe(before);

  await regenerate.click();
  await dialog
    .getByRole("button", { name: say("token.regenerate"), exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  const after = await go<string>("MCPToken");
  expect(after).not.toBe(before);
  await expect(tokenField()).toHaveAttribute("type", "password");
  expect(await connect(port, before)).toBe(401);
  expect(await connect(port, after)).toBe(200);
});

test("folders: added through the chooser, listed, removed; a closed chooser adds nothing", async () => {
  const choose = (value: string) =>
    page.evaluate((value) => {
      const app = window.go!.main!.App as Record<string, unknown>;
      app.ChooseMCPFolder = async () => value;
    }, value);
  const add = button(say("folders.add"));
  await choose("");
  await add.click();
  await expect(panel()).toContainText(say("folders.empty"));
  expect((await settings()).folders).toEqual([]);

  await choose(folder);
  await add.click();
  const remove = panel().getByRole("button", {
    name: say("folders.removeAria", { path: folder }),
  });
  await expect(remove).toBeVisible();
  await expect(panel().locator(".external-folders code")).toHaveText(folder);
  expect((await settings()).folders).toEqual([folder]);
  // Adding it again changes nothing.
  await add.click();
  await expect(panel().locator(".external-folders li")).toHaveCount(1);
  await settled();
  await shot(panel(), "on-with-folder");

  await remove.focus();
  await page.keyboard.press("Enter");
  await expect(panel()).toContainText(say("folders.empty"));
  await expect(add).toBeFocused();
  expect((await settings()).folders).toEqual([]);

  // A folder that is not there is refused by the core, and says so.
  await choose(path.join(folder, "missing"));
  await add.click();
  await expect(
    page.getByText("这个文件夹不能用，请选择本机硬盘上已有的文件夹"),
  ).toBeVisible();
  expect((await settings()).folders).toEqual([]);
  await choose(folder);
  await add.click();
  await expect(remove).toBeVisible();
});

test("the limits are checked and saved", async () => {
  const per = panel().getByLabel(say("limits.perRequest"));
  const daily = panel().getByLabel(say("limits.daily"));
  await per.fill("21");
  await daily.fill("");
  await expect(panel()).toContainText(say("range", { min: "1", max: "20" }));
  await expect(panel()).toContainText(say("range", { min: "1", max: "500" }));
  await watchCalls("SetMCPLimits");
  await button(say("limits.save")).click();
  await expect(per).toBeFocused();
  await per.fill("6");
  await button(say("limits.save")).click();
  await expect(daily).toBeFocused();
  expect(await calls("SetMCPLimits")).toBe(0);
  expect(await settings()).toMatchObject({
    maxImagesPerRequest: 4,
    dailyLimit: 20,
  });
  await per.fill("6");
  await daily.fill("30");
  await button(say("limits.save")).click();
  await expect
    .poll(settings)
    .toMatchObject({ maxImagesPerRequest: 6, dailyLimit: 30 });
  await expect(panel()).toContainText(
    say("limits.used", { used: "0", limit: "30" }),
  );
  // Both are still shown after the page is loaded again.
  await open();
  await expect(per).toHaveValue("6");
  await expect(daily).toHaveValue("30");
});

test("a port another program holds is told with what to do, and 重试 opens it once it is free", async () => {
  const holder = net.createServer();
  await new Promise<void>((r) => holder.listen(0, "127.0.0.1", () => r()));
  const held = (holder.address() as net.AddressInfo).port;
  const field = panel().getByLabel(say("port.label"));
  const state = panel().getByRole("status").first();
  const alert = panel().getByRole("alert");
  try {
    await field.fill(String(held));
    await field.press("Enter");
    await expect(state).toHaveText(say("state.portInUse"));
    await expect(alert).toContainText(
      say("portInUse.title", { port: String(held) }),
    );
    await expect(alert).toContainText(say("portInUse.body"));
    // Saved, but not said as if all were well; and the command is no use now.
    await expect(page.getByText(say("port.saved"))).toHaveCount(0);
    await expect(panel()).toContainText(say("connect.notRunning"));
    await settled();
    await shot(panel(), "port-in-use");
    // Still taken: trying again changes nothing.
    await watchCalls("SetMCPEnabled");
    await alert.getByRole("button", { name: say("retry") }).click();
    await expect.poll(() => calls("SetMCPEnabled")).toBe(1);
    await expect(state).toHaveText(say("state.portInUse"));
  } finally {
    await new Promise<void>((r) => holder.close(() => r()));
  }
  await alert.getByRole("button", { name: say("retry") }).click();
  await expect(state).toHaveText(say("state.running"));
  await expect(alert).toHaveCount(0);
  await expect(toggle()).toBeFocused();
  await expect(panel()).not.toContainText(say("connect.notRunning"));
  const token = await go<string>("MCPToken");
  expect(await connect(held, token)).toBe(200);
  // Switched off, nothing listens.
  await toggle().click();
  await expect(state).toHaveText(say("state.off"));
  expect(await connect(held, token)).toBe(0);
  await toggle().click();
  await expect(state).toHaveText(say("state.running"));
  await field.fill(String(port));
  await field.press("Enter");
  await expect.poll(() => connect(port, token)).toBe(200);
});

test("a failed start and a used-up day are told in words", async () => {
  const real = await settings();
  await page.evaluate(
    ({ real }) => {
      const app = window.go!.main!.App as Record<string, unknown>;
      app.MCPSettings = async () => ({
        ...real,
        state: "error",
        error: "QA: cannot listen",
        usedToday: real.dailyLimit,
      });
    },
    { real },
  );
  const alert = panel().getByRole("alert");
  await expect(alert).toContainText(say("error.title"), { timeout: 10000 });
  await expect(alert).toContainText("QA: cannot listen");
  await expect(panel()).toContainText(say("state.error"));
  await expect(panel()).toContainText(say("limits.reached"));
  await settled();
  await shot(panel(), "failed-and-used-up");
  await open();
});

test("five languages, 明 and 暗, 800 px wide: nothing spills and axe passes", async () => {
  test.setTimeout(150000);
  await page.setViewportSize({ width: 800, height: 900 });
  for (const mode of ["dark", "light"] as const) {
    await go("SetAppearance", mode);
    for (const lang of langs) {
      await go("SetInterfaceLanguage", lang);
      await open();
      const tr = table[lang];
      await expect(toggle(tr)).toBeChecked();
      await expect(panel()).toContainText(say("about", {}, tr));
      await panel().scrollIntoViewIfNeeded();
      await settled();
      const wide = await page.evaluate(() => {
        const p = document.querySelector(".external-tools-panel")!;
        const right = p.getBoundingClientRect().right;
        return {
          page:
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
          inside: [...p.querySelectorAll("button, input, code, h3, p")]
            .filter((e) => e.getBoundingClientRect().right > right + 1)
            .map((e) => e.textContent),
        };
      });
      expect(wide, `${lang} ${mode}`).toEqual({ page: 0, inside: [] });
      const a11y = await new AxeBuilder({ page })
        .include(".external-tools-panel")
        .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(a11y.violations, `${lang} ${mode}`).toEqual([]);
      await shot(panel(), `800-${mode}-${lang}`);
    }
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "dark");
  await page.setViewportSize({ width: 1280, height: 860 });
  await open();
});

test("what an external tool made is tagged 外部工具 in 生成记录 and 作品与素材", async () => {
  await go("SeedTestSuite", false);
  const mine = await go<{ id: string }>("ImportImage", "我自己的.png", fixture);
  const theirs = await go<{ id: string }>(
    "ImportImage",
    "工具导入的.png",
    // The same picture is fine here: the program's own import keeps both.
    fixture,
  );
  await page.reload();
  await ready();
  // One task and one image are answered as an external tool's.
  const taskID = await page.evaluate(async (assetID) => {
    const app = window.go!.main!.App as Record<
      string,
      (...a: unknown[]) => Promise<unknown>
    >;
    type Item = { id: string; origin?: string };
    const list = app.ListTasks;
    const first = ((await list("", 0, 10)) as { items: Item[] }).items[0].id;
    const mark = (id: string, v: Item) =>
      v.id === id ? { ...v, origin: "mcp" } : v;
    app.ListTasks = async (...a) => {
      const out = (await list(...a)) as { items: Item[] };
      return { ...out, items: out.items.map((v) => mark(first, v)) };
    };
    const get = app.GetTask;
    app.GetTask = async (...a) => mark(first, (await get(...a)) as Item);
    const assets = app.ListAssets;
    app.ListAssets = async (...a) => {
      const out = (await assets(...a)) as { items: Item[] };
      return { ...out, items: out.items.map((v) => mark(assetID, v)) };
    };
    return first;
  }, theirs.id);
  expect(taskID).toBeTruthy();
  expect(mine.id).not.toBe(theirs.id);

  await page.evaluate(() => (window.location.hash = "#/tasks"));
  const rows = page.locator(".records-panel .ant-table-tbody tr.ant-table-row");
  const { total } = await go<{ total: number }>("ListTasks", "", 0, 10);
  expect(total).toBeGreaterThan(1);
  await expect(rows).toHaveCount(total);
  await expect(rows.first().locator(".origin-tag")).toHaveText(say("tag"));
  await expect(page.locator(".records-panel .origin-tag")).toHaveCount(1);
  await settled();
  await shot(page, "tasks-tag");
  await rows.first().getByRole("button", { name: "详情" }).click();
  await expect(page.getByRole("dialog").locator(".origin-tag")).toHaveText(
    say("tag"),
  );
  await settled();
  await shot(page, "task-detail-tag");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.evaluate(() => (window.location.hash = "#/assets"));
  const card = (name: string) =>
    page.locator(".asset-card").filter({ hasText: name });
  await expect(card("工具导入的.png").locator(".origin-tag")).toHaveText(
    say("tag"),
  );
  await expect(card("我自己的.png")).toBeVisible();
  await expect(card("我自己的.png").locator(".origin-tag")).toHaveCount(0);
  await settled();
  await shot(page, "assets-tag");
  const a11y = await new AxeBuilder({ page })
    .include(".works-panel .asset-grid")
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(a11y.violations).toEqual([]);
  await card("工具导入的.png").getByRole("button", { name: /^预览/ }).click();
  await expect(page.getByRole("dialog").locator(".origin-tag")).toHaveText(
    say("tag"),
  );
  await settled();
  await shot(page, "asset-detail-tag");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a customer licence has no panel and no settings", async () => {
  await go(
    "StartTestCustomer",
    "http://127.0.0.1:9/v1",
    "http://127.0.0.1:9/v1",
    2,
  );
  await open();
  await expect(page.locator(".preferences-panel")).toBeVisible();
  await expect(page.locator(".storage-panel")).toBeVisible();
  expect(await settings()).toMatchObject({ available: false, enabled: false });
  await expect(panel()).toHaveCount(0);
  await expect(page.getByText(say("title"))).toHaveCount(0);
  await expect(go("SetMCPEnabled", true)).rejects.toThrow(
    /这个版本没有外部工具连接/,
  );
});

test("nothing was reported to the console", async () => {
  expect(problems).toEqual([]);
});
