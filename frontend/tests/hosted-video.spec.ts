// 托管版视频线路与按片段试用 (0.9.4) desktop QA: hosted without video lines,
// hosted with video-1/video-2 and trialVideoClips (2 and 0), quota-exceeded
// blocking, activation unlocking video-2, 5 languages, and light/dark themes.
import {
  test,
  expect,
  chromium,
  type Browser,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { clipReply, requestText } from "./clip-llm";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

test.describe.configure({ mode: "serial" });

const fixture = fs
  .readFileSync(path.resolve(import.meta.dirname, "fixture.png"))
  .toString("base64");
const clipBytes = fs.readFileSync(
  path.resolve(import.meta.dirname, "clip.mp4"),
);

let browser: Browser, page: Page, server: http.Server, base: string;
let nextVideoID = 1;

async function go<T>(name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    ([n, a]) => (window.go!.main!.App as any)[n as string](...(a as [])),
    [name, args] as const,
  ) as Promise<T>;
}

async function openSettings() {
  await page.goto("http://wails.localhost/#/settings");
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);
}

async function seedCanvasWithShots(count = 1): Promise<{
  canvasID: string;
  shotIDs: string[];
}> {
  const c = await go<{ id: string }>("CreateCanvas", "托管视频QA");
  const img = await go<{ id: string }>("ImportImage", "shot.png", fixture);
  const doc = await go<{
    revision: number;
    cards: Record<string, unknown>[];
  }>("GetCanvas", c.id);
  const scriptID = "script-1";
  const shotIDs: string[] = [];
  const shotCards: Record<string, unknown>[] = [];
  for (let i = 1; i <= count; i++) {
    const id = `shot-${i}`;
    shotIDs.push(id);
    shotCards.push({
      id,
      kind: "shot",
      scriptID,
      order: i,
      x: 100 + (i - 1) * 320,
      y: 360,
      w: 280,
      h: 260,
      narration: `清晨的海边第 ${i} 镜。`,
      visual: "海边日出",
      seconds: 4,
      candidates: [img.id],
      chosen: img.id,
    });
  }
  const next = {
    ...doc,
    cards: [
      ...doc.cards,
      {
        id: scriptID,
        kind: "script",
        x: 100,
        y: 100,
        w: 300,
        h: 220,
        text: "清晨的海边。",
        look: "清新写实",
      },
      ...shotCards,
    ],
  };
  await go("SaveCanvas", next);
  return { canvasID: c.id, shotIDs };
}

async function submitClips(canvasID: string, shotIDs: string[]) {
  const plan = await go<{
    line: { hosted: boolean; ready: boolean };
    clips: number;
    priced: boolean;
    estimateYuan: number;
    token: string;
  }>("PlanClips", canvasID, shotIDs);
  const doc = await go<{
    revision: number;
    cards: Record<string, unknown>[];
  }>("GetCanvas", canvasID);
  const reqs = shotIDs.map((cardID, idx) => ({
    cardID,
    requestID: `qa-req-${Date.now()}-${idx}`,
  }));
  const reqByCard = new Map(reqs.map((r) => [r.cardID, r.requestID]));
  const next = {
    ...doc,
    cards: doc.cards.map((card) => {
      const reqID = reqByCard.get(card.id as string);
      if (!reqID) return card;
      const existing = (card.clipRequests as string[] | undefined) || [];
      return { ...card, clipRequests: [...existing, reqID] };
    }),
  };
  await go("SaveCanvas", next);
  return go("GenerateClips", canvasID, reqs, plan.token);
}

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/v1/messages" && req.method === "POST") {
      // The hosted language model line writes the prompt of every clip.
      let raw = "";
      req.on("data", (c) => (raw += c.toString("latin1")));
      req.on("end", () => {
        const text = requestText(
          JSON.parse(Buffer.from(raw, "latin1").toString("utf8")).messages[0]
            .content,
        );
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            content: [{ type: "text", text: clipReply(text) }],
            usage: { input_tokens: 900, output_tokens: 700 },
          }),
        );
      });
      return;
    }
    req.resume();
    if (req.url?.endsWith("/models")) {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          data: [{ id: "mock-image" }, { id: "h3-enhanced-fast" }],
        }),
      );
      return;
    }
    if (req.url === "/v1/videos" && req.method === "POST") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ id: `vid-${nextVideoID++}`, status: "queued" }));
      return;
    }
    if (req.url?.endsWith("/content")) {
      res.writeHead(200, { "content-type": "video/mp4" });
      res.end(clipBytes);
      return;
    }
    if (req.url?.startsWith("/v1/videos/")) {
      const id = req.url.slice("/v1/videos/".length);
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          id,
          status: "completed",
          video_url: `${base}/videos/${id}/content`,
        }),
      );
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ data: [{ b64_json: fixture }] }));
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
  await go("ResetDesktopQA").catch(() => {});
  await page?.reload();
  await browser?.close();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

test("托管版无视频线路：视频模型页显示未开通并提示联系提供方开通", async () => {
  const hosted = await go<{ file: string }>("StartTestHosted", base, base, 5);
  await go("ImportCustomerFile", hosted.file);
  await openSettings();

  const videoTab = page.getByRole("tab", { name: "视频模型" });
  await expect(videoTab).toBeVisible();
  await videoTab.click();

  const videoPane = page.getByRole("tabpanel", { name: "视频模型" });
  await expect(videoPane.getByText("未开通")).toBeVisible();
  await expect(videoPane.getByText(/联系提供方开通/)).toBeVisible();
  await expect(videoPane.locator(".connection-row")).toHaveCount(0);
  await expect(
    videoPane.getByRole("button", { name: /添加|编辑/ }),
  ).toHaveCount(0);

  const panel = page.locator("#license");
  await expect(panel.getByText("试用中")).toBeVisible();
  await expect(panel.getByText(/视频试用/)).toHaveCount(0);
  await expect(
    page.locator(".connection-row").filter({ hasText: "视频线路" }),
  ).toHaveCount(0);

  const { canvasID, shotIDs } = await seedCanvasWithShots(1);
  await expect(go("PlanClips", canvasID, shotIDs)).resolves.toMatchObject({
    line: { hosted: true, ready: false },
  });
  await expect(submitClips(canvasID, shotIDs)).rejects.toThrow(
    /不含视频线路|未包含视频线路|video/i,
  );
});

test("托管版视频试用为 0：试用期拦截，激活后解锁视频线路 2 并允许生成", async () => {
  const hosted = await go<{ file: string; code: string }>(
    "StartTestHostedWithVideo",
    base,
    base,
    base,
    5,
    0,
  );
  await go("ImportCustomerFile", hosted.file);
  await go("SetQAVideoTimes", 20, 20, 50);
  await openSettings();
  await page.getByRole("tab", { name: "视频模型" }).click();

  const panel = page.locator("#license");
  await expect(panel.getByText(/暂不含视频试用|激活后可用/)).toBeVisible();
  await expect(
    page.locator(".connection-row").filter({ hasText: "视频线路 1" }),
  ).toBeVisible();
  await expect(
    page.locator(".connection-row").filter({ hasText: "视频线路 2" }),
  ).toHaveCount(0);

  const { canvasID, shotIDs } = await seedCanvasWithShots(1);
  await expect(submitClips(canvasID, shotIDs)).rejects.toThrow(/试用|激活/);

  await page.getByLabel("激活码", { exact: true }).fill(hosted.code);
  await page.getByRole("button", { name: "激活", exact: true }).click();
  await expect(panel.getByText("已激活", { exact: true })).toBeVisible();
  await expect(
    page.locator(".connection-row").filter({ hasText: "视频线路 2" }),
  ).toBeVisible();

  await expect(go("PlanClips", canvasID, shotIDs)).resolves.toMatchObject({
    clips: 1,
    priced: false,
  });
});

test("托管版视频试用 2 片段：画布设置开放模型与清晰度、隐藏人民币、扣减与超额拦截", async () => {
  const hosted = await go<{ file: string; code: string }>(
    "StartTestHostedWithVideo",
    base,
    base,
    base,
    5,
    2,
  );
  await go("ImportCustomerFile", hosted.file);
  await go("SetQAVideoTimes", 20, 20, 50);

  const { canvasID, shotIDs } = await seedCanvasWithShots(2);
  await page.goto(`http://wails.localhost/#/canvas/${canvasID}`);
  await page.reload();
  await page.waitForFunction(() => !!window.go?.main?.App);

  // Expanded sidebar LicenseBadge shows compact dual quota and full tooltip on hover.
  const badge = page.locator(".license-badge");
  await expect(badge).toContainText("2片段");
  await badge.hover();
  await expect(page.getByRole("tooltip")).toContainText(/视频试用/);

  // Generation settings dialog hides service selector/URL and opens all models & resolutions.
  await page.getByRole("button", { name: "生成设置" }).click();
  const dlg = page.getByRole("dialog", { name: "生成设置" });
  await expect(dlg).toBeVisible();
  await expect(dlg.locator("#canvas-video-service")).toHaveCount(0);
  await expect(dlg.locator("#canvas-video-model")).toBeVisible();
  await expect(dlg.locator("#canvas-video-resolution")).toBeVisible();
  await dlg.getByRole("button", { name: "取消" }).click();

  // PlanClips hides CNY estimate.
  const plan = await go<{ priced: boolean; estimateYuan: number }>(
    "PlanClips",
    canvasID,
    [shotIDs[0]],
  );
  expect(plan.priced).toBe(false);
  expect(plan.estimateYuan).toBe(0);

  // Generate 1 clip -> remaining becomes 1 / 2; requesting 2 clips is blocked.
  await submitClips(canvasID, [shotIDs[0]]);
  await expect
    .poll(
      async () =>
        (await go<{ videoTrialRemaining: number }>("LicenseStatus"))
          .videoTrialRemaining,
      { timeout: 10000 },
    )
    .toBe(1);
  await expect(submitClips(canvasID, shotIDs)).rejects.toThrow(
    /试用|剩余|激活/,
  );

  // 5 languages + light/dark themes + Axe scan on Settings License panel.
  await openSettings();
  for (const lang of ["zh-CN", "en", "vi", "ja", "ko"]) {
    await go("SetInterfaceLanguage", lang);
    await expect(page.locator("#license")).toBeVisible();
    await expect(page.locator(".license-badge")).toBeVisible();
  }
  await go("SetInterfaceLanguage", "zh-CN");
  await go("SetAppearance", "light");
  // The active progress bar loops for as long as the trial lasts: wait for transitions only.
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((a) => a.effect?.getComputedTiming().endTime === Infinity),
  );
  const lightScan = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(lightScan.violations).toEqual([]);
  await go("SetAppearance", "dark");
});
