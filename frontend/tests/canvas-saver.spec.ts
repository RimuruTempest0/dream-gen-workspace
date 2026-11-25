// 画布 (0.9.0): the save jobs behind the canvas page, tested without a window
// against a fake backend: a save that is still running when the page goes away,
// one that keeps failing, coming back to a canvas whose save has not finished,
// and what the program is told about unsaved canvases.
import { test, expect } from "@playwright/test";
import type { Canvas } from "../src/api";

type Doc = Pick<Canvas, "viewport" | "cards" | "links">;
const calls: { name: string; args: unknown[] }[] = [];
let stored = new Map<string, Canvas>();
// What SaveCanvas does next: a delay, or errors to refuse with.
let saveDelay = 0;
let failures: string[] = [];
let pending: boolean[] = [];

function install() {
  const g = globalThis as unknown as Record<string, unknown>;
  g.window = globalThis;
  g.go = {
    main: {
      App: {
        async SaveCanvas(doc: Canvas) {
          calls.push({ name: "SaveCanvas", args: [doc] });
          if (saveDelay) await new Promise((r) => setTimeout(r, saveDelay));
          const fail = failures.shift();
          if (fail) throw new Error(fail);
          const now = stored.get(doc.id)!;
          if (doc.revision !== now.revision)
            throw new Error("[canvas-conflict] changed elsewhere");
          const next = { ...now, ...doc, revision: now.revision + 1 };
          stored.set(doc.id, next);
          return next;
        },
        async GetCanvas(id: string) {
          calls.push({ name: "GetCanvas", args: [id] });
          return stored.get(id)!;
        },
        async SetCanvasPending(on: boolean) {
          pending.push(on);
        },
      },
    },
  };
}

const canvas = (id: string): Canvas => ({
  id,
  name: id,
  projectID: "p",
  ratio: "9:16",
  viewport: { x: 0, y: 0, k: 1 },
  cards: [],
  links: [],
  revision: 1,
  createdAt: "t",
  updatedAt: "t",
});
const card = (x: number) => ({
  id: "c1",
  kind: "image",
  x,
  y: 0,
  w: 10,
  h: 10,
  assetID: "a",
});
const qc = { invalidateQueries: async () => {} } as never;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test.beforeEach(async () => {
  install();
  const m = await import("../src/canvas/useCanvasSaver");
  m.timings.debounce = 15;
  m.timings.retry = 20;
  m.timings.retryMax = 40;
  m.timings.settle = 400;
  calls.length = 0;
  stored = new Map();
  saveDelay = 0;
  failures = [];
  pending = [];
});

// A page's side of it: a document the test changes, and the job it saves for.
async function page(id: string, doc: Canvas = canvas(id)) {
  const m = await import("../src/canvas/useCanvasSaver");
  if (!stored.has(id)) stored.set(id, doc);
  let held: Doc = {
    viewport: doc.viewport,
    cards: doc.cards,
    links: doc.links,
  };
  const job = m.openSaveJob(doc, qc);
  job.attach(() => held);
  return {
    job,
    change(next: Partial<Doc>) {
      held = { ...held, ...next };
      job.markDirty();
    },
  };
}

test("a change is saved after the debounce, and the job goes away when saved", async () => {
  const p = await page("a1");
  p.change({ cards: [card(5)] });
  expect(p.job.state).toBe("dirty");
  expect(p.job.unsaved()).toBe(true);
  expect(await p.job.flush()).toBe("saved");
  expect(stored.get("a1")!.cards[0].x).toBe(5);
  expect(stored.get("a1")!.revision).toBe(2);
  expect(p.job.unsaved()).toBe(false);
  // The program was told about it, and told again that nothing is pending.
  expect(pending).toEqual([true, false]);
  p.job.detach();
});

test("a save still running when the page goes away finishes, and coming back waits for it", async () => {
  const { loadCanvasForEditor } = await import("../src/canvas/useCanvasSaver");
  const p = await page("a2");
  saveDelay = 120;
  p.change({ cards: [card(9)] });
  await sleep(50); // the debounce is over: the save is on its way
  expect(p.job.state).toBe("saving");
  p.job.detach(); // the page is unmounted
  // The page comes back at once: it must not read the older document, and must
  // not save from a revision the earlier save is about to replace.
  const back = await loadCanvasForEditor("a2");
  expect(back.cards).toHaveLength(1);
  expect(back.cards[0].x).toBe(9);
  expect(back.revision).toBe(2);
  expect(calls.filter((c) => c.name === "SaveCanvas")).toHaveLength(1);
  // A new page saving from here is not refused.
  const again = await page("a2", back);
  again.change({ cards: [card(10)] });
  expect(await again.job.flush()).toBe("saved");
  expect(stored.get("a2")!.revision).toBe(3);
  again.job.detach();
});

test("a failing save goes on retrying after the page is gone, and succeeds when it can", async () => {
  const p = await page("a3");
  failures = ["disk full", "disk full"];
  p.change({ cards: [card(7)] });
  p.job.detach();
  await sleep(30);
  expect(p.job.unsaved()).toBe(true);
  expect(pending.at(-1)).toBe(true);
  // 15 ms debounce, then 20 ms and 40 ms between the tries.
  await expect
    .poll(() => stored.get("a3")!.revision, { timeout: 3000 })
    .toBe(2);
  expect(stored.get("a3")!.cards[0].x).toBe(7);
  expect(calls.filter((c) => c.name === "SaveCanvas")).toHaveLength(3);
  await expect.poll(() => pending.at(-1)).toBe(false);
});

test("coming back to a canvas that still cannot be saved shows what the customer left", async () => {
  const { loadCanvasForEditor } = await import("../src/canvas/useCanvasSaver");
  const p = await page("a4");
  failures = Array(50).fill("offline");
  p.change({ cards: [card(3), { ...card(4), id: "c2" }] });
  p.job.detach();
  const back = await loadCanvasForEditor("a4");
  // Not the empty document from the server: the two cards the customer placed.
  expect(back.cards).toHaveLength(2);
  expect(back.revision).toBe(1);
  // The page that takes it over shares the same job and shows the failure.
  const next = await page("a4", back);
  expect(next.job).toBe(p.job);
  expect(["failed", "dirty", "saving"]).toContain(next.job.state);
  next.job.discard();
  next.job.detach();
});

test("flush says how it ended, and the reason has no technical marker", async () => {
  const p = await page("a5");
  failures = ["no space left"];
  p.change({ cards: [card(1)] });
  expect(await p.job.flush()).toBe("failed");
  expect(p.job.error).toBe("no space left");
  // The next explicit flush tries again and works.
  expect(await p.job.flush()).toBe("saved");
  // Someone else saved meanwhile: refused, never forced.
  stored.set("a5", { ...stored.get("a5")!, revision: 9 });
  p.change({ cards: [card(2)] });
  expect(await p.job.flush()).toBe("conflict");
  expect(p.job.error).toBe("changed elsewhere");
  expect(p.job.error).not.toContain("[canvas-conflict]");
  expect(p.job.latest?.revision).toBe(9);
  expect(stored.get("a5")!.cards[0].x).toBe(1);
  p.job.discard();
  p.job.detach();
});

test("giving up what is unsaved stops the retries and tells the program", async () => {
  const p = await page("a6");
  failures = Array(50).fill("offline");
  p.change({ cards: [card(1)] });
  await sleep(60);
  expect(pending.at(-1)).toBe(true);
  p.job.discard();
  const seen = calls.length;
  await sleep(150);
  expect(calls.length).toBe(seen);
  expect(p.job.unsaved()).toBe(false);
  expect(pending.at(-1)).toBe(false);
  p.job.detach();
});

test("pending is reported once for several unsaved canvases and cleared when all are saved", async () => {
  const { flushAllCanvases, anyCanvasUnsaved } = await import(
    "../src/canvas/useCanvasSaver"
  );
  const one = await page("a7");
  const two = await page("a8");
  one.change({ cards: [card(1)] });
  two.change({ cards: [card(2)] });
  expect(pending).toEqual([true]);
  expect(anyCanvasUnsaved()).toBe(true);
  expect(await flushAllCanvases()).toBe(true);
  expect(pending).toEqual([true, false]);
  failures = ["no"];
  one.change({ cards: [card(3)] });
  expect(await flushAllCanvases()).toBe(false);
  one.job.discard();
  one.job.detach();
  two.job.detach();
});
