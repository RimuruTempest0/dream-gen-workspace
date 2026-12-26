import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { execFileSync } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";

// The admin tool in an isolated QA instance: a stand-in source folder and a fake
// builder, so packages are real ZIPs of small test files. The mock LLM answers
// the app's capability check (text, image, tool call, streaming) and the
// translation of the update notes.
let browser: Browser, page: Page, server: http.Server, base: string;
const repo = fs
  .readFileSync(
    path.resolve(import.meta.dirname, "../../.tools/admin-qa-repo.txt"),
    "utf8",
  )
  .trim();

function imageColor(data: string) {
  const png = Buffer.from(data, "base64");
  const chunks: Buffer[] = [];
  for (let p = 8; p < png.length; ) {
    const len = png.readUInt32BE(p);
    if (png.toString("ascii", p + 4, p + 8) === "IDAT")
      chunks.push(png.subarray(p + 8, p + 8 + len));
    p += 12 + len;
  }
  const pixels = inflateSync(Buffer.concat(chunks));
  return pixels[1] > pixels[3] ? "RED" : "BLUE";
}

// Scan only once dialogs, dropdowns and notifications have finished animating.
async function settle() {
  await expect(page.locator(".ant-modal-mask")).toHaveCount(0);
  await expect(
    page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden)"),
  ).toHaveCount(0);
  await expect(page.locator(".ant-notification-notice")).toHaveCount(0, {
    timeout: 15000,
  });
  // Buttons fade between disabled and enabled; a scan mid-fade reads a colour
  // that is on screen for a few frames only.
  await page.waitForFunction(() => document.getAnimations().length === 0);
}

// The app's bound methods, as the pages call them.
const app = <T>(name: string, ...args: unknown[]) =>
  page.evaluate(
    ([n, a]) => (window as any).go.main.App[n as string](...(a as [])),
    [name, args] as const,
  ) as Promise<T>;

const git = (...args: string[]) =>
  execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" })
    .toString()
    .trim();

// A new commit of main in the stand-in source folder, at this version.
function sourceAt(version: string) {
  fs.writeFileSync(
    path.join(repo, "wails.json"),
    `{ "info": { "productVersion": "${version}" } }\n`,
  );
  git(
    "-c",
    "user.name=qa",
    "-c",
    "user.email=qa@example.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-a",
    "-m",
    "QA creative source",
  );
}

// Builds that version on main, as the 发布大众版 page would.
async function buildCreative(version: string) {
  sourceAt(version);
  await app("BuildCreative", version, "QA 说明", "QA notes");
  await expect
    .poll(
      async () =>
        (await app<{ creative: { version: string }[] }>("State")).creative.map(
          (r) => r.version,
        ),
      { timeout: 60000 },
    )
    .toContain(version);
}

// Pictures for whoever looks at the run; the admin tool has the dark theme only.
async function shot(name: string, fullPage = true) {
  if (!process.env.ADMIN_SHOTS) return;
  await page.screenshot({
    path: path.join(process.env.ADMIN_SHOTS, `${name}.png`),
    fullPage,
  });
}

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (req.url?.endsWith("/models")) {
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            data: [{ id: "mock-agent" }, { id: "h3-enhanced-fast" }],
          }),
        );
        return;
      }
      const body = JSON.parse(raw || "{}");
      const first = body.messages?.[0]?.content;
      if (body.stream) {
        const reply =
          typeof first === "string" &&
          first.startsWith("Translate these update notes")
            ? first.includes("QA creative notes")
              ? "QA English notes, translated."
              : "UNEXPECTED NOTES"
            : "OK";
        res.setHeader("content-type", "text/event-stream");
        const frame = (v: unknown) =>
          res.write(
            `event: ${(v as { type: string }).type}\ndata: ${JSON.stringify(v)}\n\n`,
          );
        frame({
          type: "message_start",
          message: {
            id: "m",
            type: "message",
            role: "assistant",
            model: "mock-agent",
            content: [],
            usage: { input_tokens: 1, output_tokens: 0 },
          },
        });
        frame({
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" },
        });
        frame({
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: reply },
        });
        frame({ type: "content_block_stop", index: 0 });
        frame({
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          usage: { output_tokens: 1 },
        });
        frame({ type: "message_stop" });
        res.end();
        return;
      }
      let content: unknown[] = [{ type: "text", text: "OK" }];
      if (Array.isArray(first) && first[0]?.type === "image")
        content = [{ type: "text", text: imageColor(first[0].source.data) }];
      else if (
        typeof first === "string" &&
        first.startsWith("Call capability_echo with nonce ")
      )
        content = [
          {
            type: "tool_use",
            id: "t1",
            name: "capability_echo",
            input: {
              nonce: first.replace("Call capability_echo with nonce ", ""),
            },
          },
        ];
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ content }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  browser = await chromium.connectOverCDP(
    process.env.DESKTOP_CDP_URL || "http://127.0.0.1:9223",
  );
  page = browser.contexts().flatMap((c) => c.pages())[0];
  await page.waitForFunction(() => !!window.go?.main?.App);
});
test.afterAll(async () => {
  await browser?.close();
  await new Promise<void>((r) => server.close(() => r()));
});

async function addUpstream(
  name: string,
  kind: "图片中转站" | "LLM 供应商",
  model: string,
  perKeyQuota = false,
) {
  await page.getByRole("button", { name: "添加上游" }).click();
  const dialog = page.getByRole("dialog", { name: "添加上游" });
  await dialog.getByLabel("名称").fill(name);
  if (kind === "LLM 供应商") {
    await dialog.getByLabel("类型").locator("..").locator("..").click();
    await page
      .locator(
        `.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option[title="${kind}"]`,
      )
      .click();
  }
  await dialog.getByLabel("API 地址").fill(base);
  await dialog.getByLabel("模型").fill(model);
  if (perKeyQuota)
    await dialog
      .getByRole("checkbox", { name: /可以给单个 Key 设硬额度/ })
      .check();
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect(dialog).toBeHidden();
}

async function importKeys(
  upstream: string,
  use: "主用" | "备用",
  keys: string[],
) {
  const form = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "导入 Key" }) });
  await form.getByLabel("上游").locator("..").locator("..").click();
  await page
    .locator(
      `.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option[title^="${upstream}"]`,
    )
    .click();
  await form.getByLabel("用途").locator("..").locator("..").click();
  await page
    .locator(
      `.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option[title="${use}"]`,
    )
    .click();
  await form.getByLabel("Key（每行一个）").fill(keys.join("\n"));
  await form.getByRole("button", { name: "导入" }).click();
  await expect(page.getByText(`已导入 ${keys.length} 个`).last()).toBeVisible();
}

test("管理工具：上游与 Key 池、顾客、自动分配、能力验证、交付包与换 Key", async () => {
  // The tool has its own version, separate from the app's.
  await expect(page.locator(".sidebar-bottom")).toContainText(
    /管理工具 \d+\.\d+\.\d+/,
  );
  await page.getByRole("link", { name: "设置与签名密钥" }).click();
  await expect(page.getByText("公钥指纹")).toBeVisible();
  await expect(page.getByText(repo)).toBeVisible();

  await page.getByRole("link", { name: "Key 池" }).click();
  // Sub2API-like image relay: per-key quota; DeepSeek-like LLM: none.
  await addUpstream("QA 幻灵", "图片中转站", "gpt-image-2", true);
  await addUpstream("QA LLM", "LLM 供应商", "mock-agent");
  const k = (p: string, n: number) =>
    Array.from({ length: n }, (_, i) => `sk-qa-${p}-${i}-0123456789`);
  await importKeys("QA 幻灵", "主用", k("prim", 4));
  await importKeys("QA 幻灵", "备用", k("back", 3));
  await expect(page.getByText("这个上游不能限制单个 Key")).toHaveCount(0);
  await importKeys("QA LLM", "主用", k("llm-prim", 1));
  await expect(page.getByText("这个上游不能限制单个 Key")).toBeVisible();
  await importKeys("QA LLM", "备用", k("llm-back", 1));
  await expect(page.getByText("无单 Key 额度")).toHaveCount(2);
  // The same key again is skipped, never added twice.
  const form = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "导入 Key" }) });
  const keyCount = async () =>
    page.evaluate(
      async () =>
        ((await window.go!.main!.App!.State()) as { keys: unknown[] }).keys
          .length,
    );
  const before = await keyCount();
  await form.getByLabel("Key（每行一个）").fill(k("prim", 1)[0]);
  await form.getByRole("button", { name: "导入" }).click();
  await expect(form.getByLabel("Key（每行一个）")).toHaveValue("");
  expect(await keyCount()).toBe(before);
  await expect(page.getByText("sk-qa-")).toHaveCount(0);

  // Verify the three LLM keys (mock LLM; the confirm warns about the cost).
  for (let i = 0; i < 2; i++) {
    await page.getByRole("button", { name: "验证能力" }).first().click();
    const confirm = page.getByRole("dialog", {
      name: "验证这个 LLM Key 的能力？",
    });
    await expect(
      confirm.getByText(/会用这个 Key 发 4 个很短的 LLM 请求/),
    ).toBeVisible();
    await confirm.getByRole("button", { name: "验证（产生少量费用）" }).click();
    await expect(page.getByText("能力验证通过").last()).toBeVisible({
      timeout: 30000,
    });
  }
  await expect(page.getByRole("button", { name: "验证能力" })).toHaveCount(0);

  await page.getByRole("link", { name: "顾客" }).click();
  await page.getByRole("button", { name: "新建", exact: true }).click();
  const create = page.getByRole("dialog", { name: "新建托管版顾客" });
  // Only hosted users of the mass-market line: no product line to choose.
  await expect(create.getByRole("radio")).toHaveCount(0);
  await create.getByLabel("名称").fill("QA 顾客 甲");
  await create.getByRole("button", { name: "创建" }).click();
  await expect(
    page.getByRole("heading", { name: "QA 顾客 甲", level: 1 }),
  ).toBeVisible();
  // Only image line 1 and LLM line 1 are required for a package.
  await expect(page.getByText("图片 · 主线路 · 必需")).toHaveCount(1);
  await expect(page.getByText("图片 · 备用 · 至少一条")).toHaveCount(5);
  await expect(page.getByText("LLM · 备用 · 可选")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "生成交付包" })).toBeDisabled();
  await page.getByRole("button", { name: "自动分配空缺线路" }).click();
  await expect(
    page.getByText("LLM 线路 1、LLM 线路 2不能单独限额"),
  ).toBeVisible();
  await expect(
    page.locator(".ant-alert-message").filter({ hasText: "图片线路" }),
  ).toHaveCount(0);
  // Payment: the quotas were raised upstream, then the code may be sent.
  await expect(page.getByText("试用中", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "已收款并调高额度" }).click();
  await page
    .getByRole("dialog", { name: "确认已收款并调高额度？" })
    .getByRole("button", { name: "已调高，标记收款" })
    .click();
  await expect(page.getByText("已收款 · 可发激活码")).toBeVisible();
  await expect(page.getByText("待能力验证")).toHaveCount(0);
  // Every line the image and LLM keys fill; the two video lines stay empty.
  await expect(
    page.locator(".ant-tag").filter({ hasText: "未分配" }),
  ).toHaveText(["未分配 · 可选", "未分配 · 可选"]);
  await page.getByRole("button", { name: "显示" }).click();
  await expect(page.locator(".admin-code code")).toHaveText(
    /^[0-9A-Z]{5}(-[0-9A-Z]{5}){4}$/,
  );
  const code = await page.locator(".admin-code code").innerText();

  await page.getByRole("button", { name: "图片线路 3 上移" }).click();
  await expect(page.locator(".admin-order li").first()).toContainText(
    "图片线路 3",
  );

  // Built-in skills: all ticked by default; unticking one is saved per customer.
  const skillsPanel = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "内置技能" }) });
  await expect(skillsPanel.getByRole("switch")).toHaveCount(5);
  for (const box of await skillsPanel.getByRole("switch").all())
    await expect(box).toBeChecked();
  const p004 = skillsPanel.getByRole("switch", {
    name: "交付包带上 P004 生图规则",
  });
  await p004.click();
  await expect(p004).not.toBeChecked();
  await expect
    .poll(async () => {
      const st = await page.evaluate(() => (window as any).go.main.App.State());
      return st.customers.find((x: { name: string }) => x.name === "QA 顾客 甲")
        .skills;
    })
    .toHaveLength(4);
  await p004.click();
  await expect(p004).toBeChecked();
  await expect
    .poll(async () => {
      const st = await page.evaluate(() => (window as any).go.main.App.State());
      return st.customers.find((x: { name: string }) => x.name === "QA 顾客 甲")
        .skills;
    })
    .toBeUndefined();

  // Expiry: a real field, signed into the package. A hosted user may get the
  // licence file alone, before any package.
  await expect(
    page.getByRole("button", { name: "只生成授权文件" }),
  ).toBeEnabled();
  await page.getByLabel(/有效期至/).fill("2030-06-30");
  await page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "套餐与额度" }) })
    .getByRole("button", { name: "保存" })
    .click();
  await expect(page.getByText("当前有效期至 2030")).toBeVisible();
  const saved = await page.evaluate(() => (window as any).go.main.App.State());
  expect(
    saved.customers.find((x: { name: string }) => x.name === "QA 顾客 甲")
      .expiresAt,
  ).toMatch(/^2030-06-30T|^2030-06-29T/);

  // A hosted package is put together from a built mass-market version: build
  // 0.7.34 first (fake builder).
  await buildCreative("0.7.34");
  sourceAt("0.9.20");
  const pack = page.getByRole("button", { name: /^生成交付包/ });
  await expect(pack).toHaveText(/0\.7\.34/, { timeout: 15000 });
  await pack.click();
  await expect(page.getByText("交付包已生成。")).toBeVisible({
    timeout: 60000,
  });
  const softwareID = (await page.locator(".page-header p").innerText()).match(
    /IW-[0-9A-Z-]+/,
  )![0];
  const zip = path.join(
    repo,
    "release",
    "customers",
    softwareID,
    "ImageWorkbench-QA 顾客 甲-0.7.34.zip",
  );
  expect(fs.existsSync(zip)).toBe(true);
  // Put together, not built: the licence file is in the package (stored names
  // are plain in a ZIP), no key or activation code in plain text.
  const bytes = fs.readFileSync(zip);
  expect(bytes.includes(Buffer.from("customer.dat"))).toBe(true);
  expect(bytes.includes(Buffer.from("sk-qa-"))).toBe(false);
  expect(bytes.includes(Buffer.from(code))).toBe(false);
  expect(fs.existsSync(path.join(repo + "-build", "ecommerce"))).toBe(false);
  await expect(
    page.locator(".ant-table-row").filter({ hasText: "0.7.34" }),
  ).toBeVisible();

  // Replace a key after delivery: the old one is retired and a new package is due.
  await page
    .getByRole("combobox", { name: "图片线路 1 的 Key" })
    .locator("..")
    .locator("..")
    .click();
  await page
    .locator(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option",
    )
    .last()
    .click();
  await page
    .getByRole("dialog", { name: "更换图片线路 1的 Key？" })
    .getByRole("button", { name: "更换" })
    .click();
  await expect(page.getByText(/线路有变更/).first()).toBeVisible();

  await settle();
  const a11y = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(a11y.violations).toEqual([]);
  const cdp = await browser.contexts()[0].newCDPSession(page);
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 900,
    height: 740,
    deviceScaleFactor: 1,
    mobile: false,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
  await page.screenshot({
    path: "../docs/admin-tool-0.6.2.png",
    fullPage: true,
  });
  await cdp.send("Emulation.clearDeviceMetricsOverride");
  await cdp.detach();

  await page.getByRole("link", { name: "Key 池" }).click();
  const retired = page.locator(".ant-table-row").filter({ hasText: "已停用" });
  await expect(retired).toHaveCount(1);
  await settle();
  const a11yKeys = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(a11yKeys.violations).toEqual([]);

  // Deleting the person: their delivered keys stay retired, none stays assigned.
  await page.getByRole("link", { name: "顾客", exact: true }).click();
  await page.getByRole("link", { name: "QA 顾客 甲" }).click();
  await page.getByRole("button", { name: "删除顾客" }).click();
  await page
    .getByRole("dialog", { name: "删除顾客“QA 顾客 甲”？" })
    .getByRole("button", { name: "删除顾客" })
    .click();
  await expect(page.getByText("还没有顾客")).toBeVisible();
  await page.getByRole("link", { name: "Key 池" }).click();
  await expect(
    page.locator(".ant-table-row").filter({ hasText: "已分配" }),
  ).toHaveCount(0);
  const disabled = page.locator(".ant-table-row").filter({ hasText: "已停用" });
  await expect(disabled.first()).toBeVisible();

  // Re-enabling a delivered key warns that it is in a delivered package.
  const disabledCount = await disabled.count();
  await disabled.first().getByRole("button", { name: "重新启用" }).click();
  const confirm = page.getByRole("dialog", { name: "重新启用这个 Key？" });
  await expect(confirm).toContainText("已随交付包发给顾客");
  await confirm.getByRole("button", { name: "重新启用" }).click();
  await expect(disabled).toHaveCount(disabledCount - 1);
  await expect(
    page.locator(".ant-table-row").filter({ hasText: "曾交付" }),
  ).toHaveCount(1);

  // Bulk: disable every free key; a once-delivered key in the selection blocks delete.
  const pickStatus = async (label: string) => {
    await page
      .locator(".ant-select")
      .filter({ has: page.getByRole("combobox", { name: "按状态筛选" }) })
      .click();
    await page.locator(`.ant-select-item-option[title="${label}"]`).click();
  };
  await pickStatus("可用");
  // Only the key table: the upstream table above also has rows.
  const keyRows = page
    .getByRole("region", { name: "Key 列表，可左右滚动" })
    .locator(".ant-table-row");
  await expect(keyRows.filter({ hasNotText: "可用" })).toHaveCount(0);
  const freeCount = await keyRows.count();
  expect(freeCount).toBeGreaterThan(1);
  await page.getByRole("checkbox", { name: "选择本页 Key" }).check();
  const bar = page.getByRole("group", { name: "批量操作" });
  await expect(bar).toContainText(`已选 ${freeCount} 个 Key`);
  await expect(bar).toContainText("1 个交付过，不能删除");
  await expect(bar.getByRole("button", { name: "删除所选" })).toBeDisabled();
  await settle();
  const a11yBulk = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(a11yBulk.violations).toEqual([]);
  await bar.getByRole("button", { name: "停用所选" }).click();
  await page
    .getByRole("dialog", { name: `停用 ${freeCount} 个 Key？` })
    .getByRole("button", { name: "停用" })
    .click();
  await expect(page.getByText("没有符合条件的 Key")).toBeVisible();

  // Bulk delete the never-delivered ones; the once-delivered key stays.
  await pickStatus("已停用");
  const spare = keyRows
    .filter({ hasText: "手动停用" })
    .filter({ hasNotText: "曾交付" });
  const spareCount = await spare.count();
  expect(spareCount).toBe(freeCount - 1);
  for (let i = 0; i < spareCount; i++)
    await spare.nth(i).getByRole("checkbox").check();
  await bar.getByRole("button", { name: "删除所选" }).click();
  await page
    .getByRole("dialog", { name: `删除 ${spareCount} 个 Key？` })
    .getByRole("button", { name: "删除" })
    .click();
  await expect(spare).toHaveCount(0);
  await expect(
    page.locator(".ant-table-row").filter({ hasText: "曾交付" }),
  ).toHaveCount(1);

  // The delivered keys left are cancelled at the upstream: they move to their
  // own category, out of every other list, and can be moved back if mistaken.
  const left = await keyRows.count();
  expect(left).toBeGreaterThan(0);
  await page.getByRole("checkbox", { name: "选择本页 Key" }).check();
  await bar.getByRole("button", { name: "标记为已在上游注销" }).click();
  await page
    .getByRole("dialog", { name: `标记为已在上游注销 ${left} 个 Key？` })
    .getByRole("button", { name: "标记为已注销" })
    .click();
  await expect(page.getByText("没有符合条件的 Key")).toBeVisible();
  await pickStatus("全部状态");
  await expect(
    page.getByText(`另有 ${left} 个已在上游注销的 Key 不在这个列表里`),
  ).toBeVisible();
  await expect(keyRows.filter({ hasText: "已注销" })).toHaveCount(0);
  await page
    .locator(".ant-select")
    .filter({ has: page.getByRole("combobox", { name: "按状态筛选" }) })
    .click();
  await page
    .locator(`.ant-select-item-option[title="已注销（${left}）"]`)
    .click();
  await expect(keyRows).toHaveCount(left);
  await expect(keyRows.filter({ hasNotText: "已注销" })).toHaveCount(0);
  await keyRows.first().getByRole("checkbox").check();
  await expect(bar.getByRole("button", { name: "撤销注销标记" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "停用所选" })).toHaveCount(0);
  await settle();
  const a11yRevoked = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(a11yRevoked.violations).toEqual([]);
  await bar.getByRole("button", { name: "撤销注销标记" }).click();
  await page
    .getByRole("dialog", { name: "撤销注销标记 1 个 Key？" })
    .getByRole("button", { name: "撤销标记" })
    .click();
  await expect(keyRows).toHaveCount(left - 1);
});

test("顾客：记录里拿的是 0.7.34 的顾客（后面用来看视频线路的提醒）", async () => {
  type St = {
    upstreams: { id: string; name: string }[];
    keys: { id: string; upstreamID: string; verified: boolean }[];
    customers: { id: string; deliveries: { version: string }[] }[];
  };
  const st = await app<St>("State");
  const relay = st.upstreams.find((u) => u.name === "QA 幻灵")!.id;
  const llm = st.upstreams.find((u) => u.name === "QA LLM")!.id;
  await app("ImportKeys", relay, "primary", "sk-qa-old-img1-0123456789", "");
  await app("ImportKeys", relay, "backup", "sk-qa-old-img2-0123456789", "");
  await app("ImportKeys", llm, "primary", "sk-qa-old-llm1-0123456789", "");
  for (const k of (await app<St>("State")).keys)
    if (k.upstreamID === llm && !k.verified) await app("VerifyLLM", k.id);
  const old = await app<{ id: string }>("CreateCustomer", "QA 旧版顾客", 10, 2);
  await app("AutoAssign", old.id);
  await app("BuildPackage", old.id, "0.7.34");
  await expect
    .poll(
      async () =>
        (await app<St>("State")).customers
          .find((c) => c.id === old.id)!
          .deliveries.map((d) => d.version),
      { timeout: 60000 },
    )
    .toEqual(["0.7.34"]);
});

test("发布大众版：显示将要构建的提交，未提交的改动不进包，源码目录不被改动", async () => {
  // The English notes are translated with a verified LLM key no customer holds
  // (mock LLM). It is added here and deleted again at the end, so the pool the
  // next test starts from is unchanged.
  type Key = { id: string; upstreamID: string; verified: boolean };
  type St = { upstreams: { id: string; name: string }[]; keys: Key[] };
  const before = new Set((await app<St>("State")).keys.map((k) => k.id));
  const llm = (await app<St>("State")).upstreams.find(
    (u) => u.name === "QA LLM",
  )!.id;
  await app("ImportKeys", llm, "backup", "sk-qa-notes-llm-0123456789", "");
  const added = (await app<St>("State")).keys.filter((k) => !before.has(k.id));
  expect(added).toHaveLength(1);
  await app("VerifyLLM", added[0].id);
  const build = page.getByRole("button", { name: /^构建大众版/ });
  const edited = '{ "info": { "productVersion": "0.9.20" } }\n// edited';
  try {
    // The page shows the newest commit of the line's branch; no branch to switch.
    await page.getByRole("link", { name: "发布大众版" }).click();
    await expect(page.getByText("QA creative source")).toBeVisible({
      timeout: 15000,
    });
    await expect(page.getByText("main", { exact: true })).toBeVisible();
    await expect(build).toHaveText(/0\.9\.20/);

    // The notes come from the changelog of that commit, without its verification part.
    const notes = page.getByRole("textbox", { name: /中文更新说明/ });
    await expect(notes).toHaveValue(/QA creative notes, first paragraph\./);
    await expect(notes).not.toHaveValue(/not for people using the app/);
    // The English notes are translated on request (a billable call, so it
    // asks first), shown for review and editable; without them nothing is built.
    const notesEn = page.getByRole("textbox", { name: /英文更新说明/ });
    await expect(notesEn).toHaveValue("");
    await expect(build).toBeDisabled();
    await page.getByRole("button", { name: "翻译成英文" }).click();
    await page
      .getByRole("dialog", { name: "把更新说明翻译成英文？" })
      .getByRole("button", { name: "翻译（产生少量费用）" })
      .click();
    await expect(notesEn).toHaveValue("QA English notes, translated.");
    await expect(page.getByRole("button", { name: "重新翻译" })).toBeVisible();
    await notesEn.fill("QA English notes, translated and checked.");
    await expect(build).toBeEnabled();

    // Uncommitted work in the source folder is pointed out and does not block.
    fs.writeFileSync(path.join(repo, "wails.json"), edited);
    await expect(
      page.getByText("源码目录有 1 个未提交的改动，不会进入这次构建。"),
    ).toBeVisible({ timeout: 15000 });
    await expect(build).toBeEnabled();
    await expect(notesEn).toHaveValue(
      "QA English notes, translated and checked.",
    );
    await settle();
    await build.click();
    await expect(page.getByText("大众版已构建并签名。")).toBeVisible({
      timeout: 60000,
    });
    await expect(page.getByText("0.9.20 已准备好，还没有上传")).toBeVisible();
    await expect(page.getByRole("log", { name: "构建记录" })).toContainText(
      "没有记录过本机配置",
    );

    // Built from the commit, in the line's build folder; the source folder keeps
    // its branch and its uncommitted work.
    expect(
      fs.readFileSync(
        path.join(repo + "-build", "creative", "wails.json"),
        "utf8",
      ),
    ).not.toContain("edited");
    expect(git("rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(fs.readFileSync(path.join(repo, "wails.json"), "utf8")).toBe(edited);

    const out = path.join(repo, "release", "creative", "0.9.20");
    expect(fs.readdirSync(path.join(out, "upload")).sort()).toEqual([
      "ImageWorkbench-update-0.9.20.zip",
      "update.json",
    ]);
    const fullZip = path.join(out, "ImageWorkbench-0.9.20.zip");
    const updateZip = path.join(
      out,
      "upload",
      "ImageWorkbench-update-0.9.20.zip",
    );
    expect(fs.existsSync(fullZip)).toBe(true);
    expect(
      fs.readFileSync(fullZip).includes(Buffer.from("ffmpeg/ffmpeg.exe")),
    ).toBe(true);
    expect(
      fs.readFileSync(updateZip).includes(Buffer.from("ffmpeg/ffmpeg.exe")),
    ).toBe(false);
    // Format 2 with the line: delivered e-commerce apps (format 1) refuse it.
    const manifest = JSON.parse(
      fs.readFileSync(path.join(out, "upload", "update.json"), "utf8"),
    );
    expect(manifest.format).toBe(2);
    const payload = JSON.parse(
      Buffer.from(manifest.payload, "base64").toString("utf8"),
    );
    expect(payload).toMatchObject({
      format: 2,
      line: "creative",
      version: "0.9.20",
      notes: expect.stringContaining("QA creative notes, first paragraph."),
      notesEn: "QA English notes, translated and checked.",
      url: "https://github.com/RimuruTempest0/dream-gen-workspace/releases/download/creative/ImageWorkbench-update-0.9.20.zip",
    });
    const row = page.locator(".ant-table-row").filter({ hasText: "0.9.20" });
    await expect(row).toBeVisible();

    // Upload (QA: a stand-in release, nothing reaches GitHub). The confirmation
    // names both files in order and the release; one click sends them. A build
    // of main is not locked.
    await expect(page.getByText(/画布线仅本机测试/)).toHaveCount(0);
    await settle();
    // Not before the film component and its two source archives are on the
    // release: refused before the confirmation, nothing to confirm or send.
    const upload = row.getByRole("button", { name: "上传到 GitHub" });
    await upload.click();
    const notice = page.locator(".ant-notification-notice");
    for (const part of [
      "还不能发布 0.9.20",
      /ImageWorkbench-ffmpeg-.+\.zip/,
      /ffmpeg-.+-source\.tar\.gz/,
      /FFmpeg-Builds-.+-source\.tar\.gz/,
      "docs/release-github.md",
    ])
      await expect(notice).toContainText(part);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(row).not.toContainText("已上传");
    await page.waitForFunction(() => document.getAnimations().length === 0);
    const a11yRefused = await new AxeBuilder({ page })
      .include(".ant-notification")
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(a11yRefused.violations).toEqual([]);
    await shot("admin-upload-refused", false);
    await notice.locator(".ant-notification-notice-close").click();
    // The provider puts the three files on the release (QA: the stand-in's marker).
    fs.writeFileSync(
      path.join(repo, "release", "qa-release-has-component"),
      "",
    );
    await upload.click();
    const confirm = page.getByRole("dialog", {
      name: "把大众版 0.9.20 上传到 GitHub？",
    });
    await expect(confirm).toContainText(
      /ImageWorkbench-update-0\.9\.20\.zip[\s\S]*update\.json/,
    );
    await expect(confirm).toContainText("还没有 update.json");
    await expect(confirm).toContainText("Pre-release");
    await page.waitForFunction(() => document.getAnimations().length === 0);
    const a11yConfirm = await new AxeBuilder({ page })
      .include(".ant-modal")
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(a11yConfirm.violations).toEqual([]);
    await confirm.getByRole("button", { name: "上传" }).click();
    await expect(
      page.getByText(/0\.9\.20 已上传并从公开地址核对过/),
    ).toBeVisible({ timeout: 30000 });
    await expect(row).toContainText("已上传");
    await expect(page.getByText("0.9.20 已准备好，还没有上传")).toHaveCount(0);
    // Uploading again names the version already there.
    await row.getByRole("button", { name: "上传到 GitHub" }).click();
    await expect(
      page.getByRole("dialog", { name: "把大众版 0.9.20 上传到 GitHub？" }),
    ).toContainText("Release 上现在已经是 0.9.20");
    await page
      .getByRole("dialog", { name: "把大众版 0.9.20 上传到 GitHub？" })
      .getByRole("button", { name: "取消" })
      .click();

    await settle();
    const a11y = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(a11y.violations).toEqual([]);
    await page.screenshot({
      path: "../docs/admin-creative-1.11.0.png",
      fullPage: true,
    });
  } finally {
    git("checkout", "-q", "--", "wails.json");
    await app("DeleteKeys", [added[0].id]);
  }
});

test("大众版托管版：新建顾客，用已构建的大众版程序加授权文件出包，不重新构建", async () => {
  // More keys for a second person (the first one took the pool), through
  // the same calls the Key 池 page makes; the LLM keys are verified on the mock.
  type Key = { id: string; upstreamID: string; verified: boolean };
  type St = {
    upstreams: { id: string; name: string }[];
    keys: Key[];
    customers: { name: string; softwareID: string; line?: string }[];
  };
  const st = await app<St>("State");
  const relay = st.upstreams.find((u) => u.name === "QA 幻灵")!.id;
  const llm = st.upstreams.find((u) => u.name === "QA LLM")!.id;
  await app("ImportKeys", relay, "primary", "sk-qa-hosted-prim-0123456789", "");
  await app("ImportKeys", relay, "backup", "sk-qa-hosted-back-0123456789", "");
  await app("ImportKeys", llm, "primary", "sk-qa-hosted-llm-0123456789", "");
  for (const k of (await app<St>("State")).keys)
    if (k.upstreamID === llm && !k.verified) await app("VerifyLLM", k.id);

  await page.getByRole("link", { name: "顾客" }).click();
  await page.getByRole("button", { name: "新建", exact: true }).click();
  const create = page.getByRole("dialog", { name: "新建托管版顾客" });
  await create.getByLabel("名称").fill("QA 顾客");
  await create.getByRole("button", { name: "创建" }).click();
  await expect(
    page.getByRole("heading", { name: "QA 顾客", level: 1 }),
  ).toBeVisible();
  await expect(page.locator(".page-header p")).toContainText("托管版");
  // The package is made of the version built on the 发布大众版 page.
  const build = page.getByRole("button", { name: /^生成交付包/ });
  await expect(build).toBeDisabled();
  await expect(build).toHaveText(/0\.9\.20/);
  // A hosted user who already has the program needs the licence file only.
  await page.getByRole("button", { name: "自动分配空缺线路" }).click();
  // Fewer keys than lines: the optional lines stay empty, which is said once.
  const partial = page.getByRole("dialog", {
    name: "部分可选线路没有可用的 Key",
  });
  await partial.getByRole("button").last().click();
  await expect(page.locator(".ant-modal-wrap:visible")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "只生成授权文件" }),
  ).toBeEnabled();
  await expect(build).toBeEnabled();
  await build.click();
  await expect(page.getByText("交付包已生成。")).toBeVisible({
    timeout: 60000,
  });
  await expect(page.getByText(/不重新构建/).first()).toBeVisible();
  const person = (await app<St>("State")).customers.find(
    (c) => c.name === "QA 顾客",
  )!;
  expect(person.line).toBe("creative");
  const out = path.join(repo, "release", "customers", person.softwareID);
  const zip = path.join(out, "ImageWorkbench-QA 顾客-0.9.20.zip");
  expect(fs.existsSync(zip)).toBe(true);
  // Put together, not built: no program folder for this person, and the
  // licence file is in the package (stored names are plain in a ZIP).
  expect(fs.existsSync(path.join(out, "0.9.20"))).toBe(false);
  const bytes = fs.readFileSync(zip);
  expect(bytes.includes(Buffer.from("customer.dat"))).toBe(true);
  expect(bytes.includes(Buffer.from("ffmpeg/ffmpeg.exe"))).toBe(true);
  expect(bytes.includes(Buffer.from("sk-qa-hosted"))).toBe(false);
  expect(
    fs.existsSync(
      path.join(repo, "release", "creative", "build", "0.9.20", "customer.dat"),
    ),
  ).toBe(false);

  // The list holds hosted users only: no product line column.
  await page.getByRole("link", { name: "顾客", exact: true }).click();
  await expect(
    page.locator(".ant-table-row").filter({ hasText: "QA 顾客" }),
  ).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "产品线" })).toHaveCount(
    0,
  );
  await settle();
  const a11y = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(a11y.violations).toEqual([]);
  await page.screenshot({
    path: "../docs/admin-hosted-1.8.0.png",
    fullPage: true,
  });
});

test("管理工具：视频上游、视频 Key 池、试用片段数、自动分配视频线路与含视频线路顾客包组装", async () => {
  type St = {
    upstreams: { id: string; name: string; kind: string; baseURL: string }[];
    keys: { id: string; upstreamID: string; verified: boolean }[];
    customers: {
      id: string;
      name: string;
      softwareID: string;
      trialVideoClips?: number;
      slots?: Record<string, string>;
    }[];
  };

  const beforeSt = await app<St>("State");
  const relay = beforeSt.upstreams.find((u) => u.name === "QA 幻灵")!.id;
  const llm = beforeSt.upstreams.find((u) => u.name === "QA LLM")!.id;
  await app(
    "ImportKeys",
    relay,
    "primary",
    "sk-qa-vidcust-img1-0123456789",
    "",
  );
  await app("ImportKeys", relay, "backup", "sk-qa-vidcust-img2-0123456789", "");
  await app("ImportKeys", llm, "primary", "sk-qa-vidcust-llm1-0123456789", "");
  for (const k of (await app<St>("State")).keys) {
    if (k.upstreamID === llm && !k.verified) await app("VerifyLLM", k.id);
  }

  const videoUp = await app<{ id: string; baseURL: string }>("SaveUpstream", {
    kind: "video",
    name: "QA 视频",
    baseURL: `${base}/videos`,
    model: "h3-enhanced-fast",
    resolution: "768p",
  });
  expect(videoUp.baseURL).toBe(base);
  const testRes = await app<{ ids: string[] }>(
    "TestVideoUpstream",
    `${base}/videos`,
    "sk-qa-video-1-0123456789",
  );
  expect(testRes.ids).toContain("h3-enhanced-fast");

  await app(
    "ImportKeys",
    videoUp.id,
    "primary",
    "sk-qa-video-1-0123456789",
    "",
  );
  await app("ImportKeys", videoUp.id, "backup", "sk-qa-video-2-0123456789", "");

  const cust = await app<{ id: string; softwareID: string }>(
    "CreateCustomer",
    "QA 视频顾客",
    10,
    2,
  );
  await app("AutoAssign", cust.id);
  let st = await app<St>("State");
  let updated = st.customers.find((c) => c.id === cust.id)!;
  expect(updated.slots?.["video-1"]).toBeFalsy();
  expect(updated.slots?.["video-2"]).toBeFalsy();

  await app("AutoAssignVideo", cust.id);
  st = await app<St>("State");
  updated = st.customers.find((c) => c.id === cust.id)!;
  expect(updated.trialVideoClips).toBe(2);
  expect(updated.slots?.["video-1"]).toBeTruthy();
  expect(updated.slots?.["video-2"]).toBeTruthy();

  await page.goto(`http://wails.localhost/#/customer/${cust.id}`);
  await page.waitForFunction(() => !!window.go?.main?.App);
  const buildBtn = page.getByRole("button", { name: /^生成交付包 0\.9\.20/ });
  await expect(buildBtn).toBeEnabled();
  await buildBtn.click();
  await expect(page.getByText("交付包已生成。")).toBeVisible({
    timeout: 60000,
  });

  const zip = path.join(
    repo,
    "release",
    "customers",
    cust.softwareID,
    "ImageWorkbench-QA 视频顾客-0.9.20.zip",
  );
  expect(fs.existsSync(zip)).toBe(true);
  const bytes = fs.readFileSync(zip);
  expect(bytes.includes(Buffer.from("customer.dat"))).toBe(true);
  expect(bytes.includes(Buffer.from("ffmpeg/ffmpeg.exe"))).toBe(true);
  expect(bytes.includes(Buffer.from("sk-qa-video"))).toBe(false);
});

test("发布大众版：画布线的本机测试版本（0.9.0 到 0.9.19）不能构建，也不能打进交付包", async () => {
  const reason = /0\.9\.19 不能构建：.*本机测试版本.*0\.9\.20/;
  const build = page.getByRole("button", { name: /^构建大众版/ });
  sourceAt("0.9.19");
  await page.getByRole("link", { name: "发布大众版" }).click();
  const blocked = page.locator(".ant-alert").filter({ hasText: reason });
  await expect(blocked).toBeVisible({ timeout: 15000 });
  // The reason stands where the build button would be.
  await expect(build).toHaveCount(0);
  // Asked anyway, the back end refuses: nothing is built or kept.
  await app("BuildCreative", "0.9.19", "QA 说明", "QA notes");
  await expect(page.getByRole("log", { name: "构建记录" })).toContainText(
    reason,
  );
  const versions = await app<{ creative: { version: string }[] }>("State");
  expect(versions.creative.map((r) => r.version)).not.toContain("0.9.19");
  await settle();
  await shot("admin-canvas-version");
  const a11y = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(a11y.violations).toEqual([]);
  sourceAt("0.9.20");
  await expect(build).toBeVisible({ timeout: 15000 });
  await expect(blocked).toHaveCount(0);

  // A ledger written by an older tool can hold such a build. This tool cannot
  // make one, so the pages are given what the back end answers for it
  // (internal\admin tests).
  const upload = "0.9.19 不能上传：画布线的本机测试版本";
  const pack = "最新构建的大众版 0.9.19 不能用来组装交付包";
  await page.evaluate(
    ([upload, pack]) => {
      const bound = (window as any).go.main.App;
      const w = window as any;
      w.qaReal = { State: bound.State, HostedSource: bound.HostedSource };
      bound.State = async () => {
        const st = await w.qaReal.State();
        st.creative.push({
          version: "0.9.19",
          at: new Date().toISOString(),
          uploadRefused: upload,
        });
        return st;
      };
      bound.HostedSource = async () => ({
        version: "0.9.19",
        at: new Date().toISOString(),
        videoSince: "0.9.4",
        localTest: true,
        blocked: pack,
      });
    },
    [upload, pack],
  );
  try {
    await page.getByRole("link", { name: "顾客", exact: true }).click();
    await page.getByRole("link", { name: "QA 顾客", exact: true }).click();
    await expect(
      page.locator(".ant-alert").filter({ hasText: pack }),
    ).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole("button", { name: /^生成交付包/ })).toHaveCount(
      0,
    );
    // The licence file does not carry a program: still offered.
    await expect(
      page.getByRole("button", { name: "只生成授权文件" }),
    ).toBeEnabled();
    await settle();
    await shot("admin-old-ledger-package");
    await page.getByRole("link", { name: "发布大众版" }).click();
    const row = page.locator(".ant-table-row").filter({ hasText: "0.9.19" });
    await expect(row).toContainText(upload, { timeout: 15000 });
    await expect(
      row.getByRole("button", { name: "上传到 GitHub" }),
    ).toHaveCount(0);
    await expect(
      row.getByRole("button", { name: "要上传的两个文件" }),
    ).toHaveCount(0);
    // Versions before the canvas line, and 0.9.20, keep their button.
    for (const version of ["0.7.34", "0.9.20"])
      await expect(
        page
          .locator(".ant-table-row")
          .filter({ hasText: version })
          .getByRole("button", { name: "上传到 GitHub" }),
      ).toBeEnabled();
  } finally {
    await page.evaluate(() => {
      const w = window as any;
      Object.assign(w.go.main.App, w.qaReal);
    });
  }
});

test("顾客：带视频线路时，先问顾客的程序是不是 0.9.4 或更高", async () => {
  type Who = {
    id: string;
    name: string;
    deliveries: { version: string }[];
  };
  type St = {
    upstreams: { id: string; kind: string }[];
    customers: Who[];
  };
  const st = await app<St>("State");
  const who = (name: string) => st.customers.find((c) => c.name === name)!;
  const old = who("QA 旧版顾客");
  // A customer made before 1.13.0 reads 0 trial clips; set it for both here.
  const clips = (name: string, n: number) =>
    app("SetCustomerNotes", who(name).id, "", "", 10, n);
  const video = st.upstreams.find((u) => u.kind === "video")!.id;
  await app("ImportKeys", video, "primary", "sk-qa-video-3-0123456789", "");
  await app("AutoAssignVideo", old.id);
  // Saving a licence file opens a native save dialog: a stand-in records the
  // call instead.
  await page.evaluate(() => {
    const w = window as any;
    w.qaSaved = [];
    w.qaSave = w.go.main.App.SaveCustomerFile;
    w.go.main.App.SaveCustomerFile = async (id: string) => {
      w.qaSaved.push(id);
      return true;
    };
  });
  const saved = () => page.evaluate(() => (window as any).qaSaved as string[]);
  const visit = async (c: Who) => {
    await page.getByRole("link", { name: "顾客", exact: true }).click();
    await page.getByRole("link", { name: c.name, exact: true }).click();
    await expect(
      page.getByRole("heading", { name: c.name, level: 1 }),
    ).toBeVisible();
  };
  const license = page.getByRole("button", { name: "只生成授权文件" });
  const pack = page.getByRole("button", { name: /^生成交付包/ });
  const warning = page.locator(".ant-alert").filter({ hasText: "记录里" });
  const ask = page.getByRole("dialog", {
    name: "顾客的程序已经是 0.9.4 或更高了吗？",
  });
  try {
    // Their last package carried 0.7.34: said on the page and in the question.
    await visit(old);
    await expect(warning).toContainText("0.7.34");
    await expect(warning).toContainText("0.9.4");
    await expect(
      page.getByText(/已经装了大众版（0\.9\.4 或更高）/),
    ).toBeVisible();
    await settle();
    await shot("admin-old-program");
    const a11y = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(a11y.violations).toEqual([]);
    await license.click();
    await expect(ask).toContainText("记录里上次交付给这位顾客的是 0.7.34");
    await page.waitForFunction(() => document.getAnimations().length === 0);
    await shot("admin-license-ask", false);
    const a11yAsk = await new AxeBuilder({ page })
      .include(".ant-modal")
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(a11yAsk.violations).toEqual([]);
    await ask.getByRole("button", { name: "取消" }).click();
    await expect(ask).toBeHidden();
    expect(await saved()).toEqual([]);
    await license.click();
    await ask.getByRole("button", { name: "是，生成授权文件" }).click();
    await expect.poll(saved).toEqual([old.id]);
    await expect(page.locator(".ant-notification-notice")).toContainText(
      "大众版 0.9.4 起",
    );

    // The package brings a new program, but the old one must be replaced by it.
    await clips("QA 旧版顾客", 0);
    await visit(old);
    await pack.click();
    const whole = page.getByRole("dialog", {
      name: "这位顾客要整个换成新程序",
    });
    await expect(whole).toContainText("记录里上次交付给这位顾客的是 0.7.34");
    await expect(whole).toContainText("一个视频片段都生成不了");
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await page.waitForFunction(() => document.getAnimations().length === 0);
    await shot("admin-package-ask", false);
    await whole.getByRole("button", { name: "取消" }).click();
    await expect(whole).toBeHidden();
    await expect(page.getByText("交付包已生成。")).toHaveCount(0);
    await pack.click();
    await whole.getByRole("button", { name: "生成交付包" }).click();
    await expect(page.getByText("交付包已生成。")).toBeVisible({
      timeout: 60000,
    });
    // The ledger now records the new program.
    await expect(warning).toHaveCount(0);

    // Video lines, recorded program new enough: still asked, nothing recorded
    // to point at.
    await visit(who("QA 视频顾客"));
    await expect(warning).toHaveCount(0);
    await license.click();
    await expect(ask).toContainText("0.9.4");
    await expect(ask).not.toContainText("记录里");
    await ask.getByRole("button", { name: "取消" }).click();
    await expect(ask).toBeHidden();

    // Trial clips at 0 while unpaid: the licence would allow not one clip. Said
    // beside the field and in the one question before either file is made.
    const zero = "收款前这位顾客一个视频片段都生成不了";
    await clips("QA 视频顾客", 0);
    await visit(who("QA 视频顾客"));
    const plan = page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "套餐与额度" }) });
    await expect(plan).toContainText(zero);
    await settle();
    await shot("admin-no-trial-clips");
    await license.click();
    await expect(ask).toContainText(zero);
    await page.waitForFunction(() => document.getAnimations().length === 0);
    await shot("admin-license-ask-no-clips", false);
    await ask.getByRole("button", { name: "取消" }).click();
    await expect(ask).toBeHidden();
    await pack.click();
    const none = page.getByRole("dialog", {
      name: "试用片段数是 0，仍然生成交付包？",
    });
    await expect(none).toContainText(zero);
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await none.getByRole("button", { name: "取消" }).click();
    await expect(none).toBeHidden();
    // Paid: the trial is over, nothing to say.
    await app("MarkPaid", who("QA 视频顾客").id, "");
    await page.getByRole("link", { name: "顾客", exact: true }).click();
    await visit(who("QA 视频顾客"));
    await expect(plan).not.toContainText(zero);
    await license.click();
    await expect(ask).not.toContainText(zero);
    await ask.getByRole("button", { name: "取消" }).click();
    await expect(ask).toBeHidden();

    // No video lines: as before, 0.7.34 is enough and nothing is asked.
    const plain = who("QA 顾客");
    await visit(plain);
    await expect(
      page.getByText(/已经装了大众版（0\.7\.34 或更高）/),
    ).toBeVisible();
    await license.click();
    await expect.poll(saved).toEqual([old.id, plain.id]);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  } finally {
    await page.evaluate(() => {
      const w = window as any;
      w.go.main.App.SaveCustomerFile = w.qaSave;
    });
  }
});
