// 画布 (0.9.0): the save jobs behind the canvas page, tested without a window
// against a fake backend: a save that is still running when the page goes away,
// one that keeps failing, coming back to a canvas whose save has not finished,
// and what the program is told about unsaved canvases.
import { test, expect } from "@playwright/test";
import type { Canvas } from "../src/api";

type Doc = Pick<Canvas, "viewport" | "ratio" | "cards" | "links">;
const calls: { name: string; args: unknown[] }[] = [];
let stored = new Map<string, Canvas>();
// What SaveCanvas does next: a delay, or errors to refuse with.
let saveDelay = 0;
let failures: string[] = [];
// The same for RenameCanvas.
let renameDelay = 0;
let renameFailures: string[] = [];
let pending: boolean[] = [];
let pendingSeq: number[] = [];

function install() {
  const g = globalThis as unknown as Record<string, unknown>;
  g.window = globalThis;
  g.go = {
    main: {
      App: {
        async SaveCanvas(doc: Canvas) {
          calls.push({ name: "SaveCanvas", args: [doc] });
          // The program answers with the name as it was when the save ran.
          const name = stored.get(doc.id)!.name;
          if (saveDelay) await new Promise((r) => setTimeout(r, saveDelay));
          const fail = failures.shift();
          if (fail) throw new Error(fail);
          const now = stored.get(doc.id)!;
          if (doc.revision !== now.revision)
            throw new Error("[canvas-conflict] changed elsewhere");
          const next = { ...now, ...doc, revision: now.revision + 1 };
          // The name is the canvas's, not the page's.
          stored.set(doc.id, { ...next, name: now.name });
          return { ...next, name };
        },
        async RenameCanvas(id: string, to: string) {
          calls.push({ name: "RenameCanvas", args: [id, to] });
          if (renameDelay) await new Promise((r) => setTimeout(r, renameDelay));
          const fail = renameFailures.shift();
          if (fail) throw new Error(fail);
          const next = { ...stored.get(id)!, name: to.trim() };
          stored.set(id, next);
          return next;
        },
        async GetCanvas(id: string) {
          calls.push({ name: "GetCanvas", args: [id] });
          return stored.get(id)!;
        },
        async SetCanvasPending(on: boolean, seq: number) {
          pending.push(on);
          pendingSeq.push(seq);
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
  kind: "image" as const,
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
  renameDelay = 0;
  renameFailures = [];
  pending = [];
  pendingSeq = [];
});

// A page's side of it: a document the test changes, and the job it saves for.
async function page(id: string, doc: Canvas = canvas(id)) {
  const m = await import("../src/canvas/useCanvasSaver");
  if (!stored.has(id)) stored.set(id, doc);
  let held: Doc = {
    viewport: doc.viewport,
    ratio: doc.ratio,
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
    /** A pan: only the view moves. */
    pan(x: number) {
      held = { ...held, viewport: { x, y: 0, k: 1 } };
      job.markDirty("view");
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

test("every report to the program carries a rising sequence number", async () => {
  const p = await page("b1");
  p.change({ cards: [card(1)] });
  expect(await p.job.flush()).toBe("saved");
  p.change({ cards: [card(2)] });
  expect(await p.job.flush()).toBe("saved");
  expect(pending).toEqual([true, false, true, false]);
  expect(pendingSeq).toHaveLength(4);
  for (let i = 1; i < pendingSeq.length; i++)
    expect(pendingSeq[i]).toBeGreaterThan(pendingSeq[i - 1]);
  p.job.detach();
});

test("changes after giving up are still tracked, saved and asked about", async () => {
  // The customer chose to close without saving, then the close was cancelled
  // (the running-tasks question): the page goes on being edited.
  const p = await page("b2");
  failures = Array(50).fill("offline");
  p.change({ cards: [card(1)] });
  await sleep(60);
  expect(p.job.state).toBe("failed");
  p.job.discard();
  expect(p.job.unsaved()).toBe(false);
  expect(p.job.state).toBe("saved");
  expect(pending.at(-1)).toBe(false);
  failures = [];
  p.change({ cards: [card(2)] });
  expect(p.job.state).toBe("dirty");
  expect(p.job.unsaved()).toBe(true);
  expect(pending.at(-1)).toBe(true);
  expect(await p.job.flush()).toBe("saved");
  expect(stored.get("b2")!.cards[0].x).toBe(2);
  expect(pending.at(-1)).toBe(false);
  p.job.detach();
});

test("a save that was running when the customer gave up cannot bring the job back", async () => {
  const p = await page("b3");
  saveDelay = 80;
  failures = ["offline"];
  p.change({ cards: [card(1)] });
  await sleep(40);
  expect(p.job.state).toBe("saving");
  p.job.discard();
  expect(p.job.unsaved()).toBe(false);
  const seen = calls.length;
  await sleep(200); // the running save fails now; it must not retry or ask
  expect(calls.length).toBe(seen);
  expect(p.job.unsaved()).toBe(false);
  expect(pending.at(-1)).toBe(false);
  // New changes work again.
  p.change({ cards: [card(3)] });
  expect(await p.job.flush()).toBe("saved");
  expect(stored.get("b3")!.cards[0].x).toBe(3);
  p.job.detach();
});

test("a canvas that was deleted is given up: no retries, nothing pending", async () => {
  const { flushAllCanvases, anyCanvasUnsaved } = await import(
    "../src/canvas/useCanvasSaver"
  );
  const p = await page("b4");
  failures = Array(50).fill("[canvas-missing] This canvas no longer exists");
  p.change({ cards: [card(1)] });
  p.job.detach(); // the customer left; the save runs on its own
  await expect.poll(() => pending.at(-1)).toBe(false);
  const seen = calls.filter((c) => c.name === "SaveCanvas").length;
  await sleep(150); // retries would have come by now
  expect(calls.filter((c) => c.name === "SaveCanvas")).toHaveLength(seen);
  expect(seen).toBe(1);
  expect(p.job.unsaved()).toBe(false);
  expect(anyCanvasUnsaved()).toBe(false);
  expect(await flushAllCanvases()).toBe(true);
});

test("a deleted canvas that is still open says why, and does not hold the program", async () => {
  const { flushAllCanvases } = await import("../src/canvas/useCanvasSaver");
  const p = await page("b5");
  failures = Array(50).fill("[canvas-missing] This canvas no longer exists");
  p.change({ cards: [card(1)] });
  await sleep(60);
  expect(p.job.error).toBe("This canvas no longer exists");
  expect(p.job.unsaved()).toBe(false);
  expect(pending.at(-1)).toBe(false);
  expect(await flushAllCanvases()).toBe(true);
  p.job.detach();
});

test("a rename waits for a save under way, and the new name stays", async () => {
  const p = await page("c1");
  saveDelay = 80;
  p.change({ cards: [card(1)] });
  await sleep(40);
  expect(p.job.state).toBe("saving");
  let told = 0;
  p.job.subscribe(() => told++);
  await p.job.rename("  海边 ");
  expect(calls.map((c) => c.name)).toEqual(["SaveCanvas", "RenameCanvas"]);
  expect(p.job.base.name).toBe("海边");
  expect(p.job.base.revision).toBe(2);
  expect(p.job.state).toBe("saved");
  expect(told).toBeGreaterThan(0);
  p.job.detach();
});

test("a save that ran across a rename keeps the newer name", async () => {
  const p = await page("c2");
  renameDelay = 30;
  saveDelay = 90;
  const renamed = p.job.rename("new");
  // The save starts while the rename is out, and is answered after it, with
  // the name it found.
  p.change({ cards: [card(1)] });
  const saving = p.job.flush();
  await renamed;
  expect(p.job.base.name).toBe("new");
  expect(await saving).toBe("saved");
  expect(p.job.base.name).toBe("new");
  expect(p.job.base.revision).toBe(2);
  p.job.detach();
});

test("a rename alone does not make the job unsaved", async () => {
  const p = await page("c3");
  await p.job.rename("new");
  expect(p.job.base.name).toBe("new");
  expect(p.job.base.revision).toBe(1);
  expect(p.job.state).toBe("saved");
  expect(p.job.unsaved()).toBe(false);
  expect(pending).toEqual([]);
  await sleep(40); // the debounce: nothing is sent
  expect(calls.map((c) => c.name)).toEqual(["RenameCanvas"]);
  // What was not saved stays so.
  p.change({ cards: [card(2)] });
  await p.job.rename("newer");
  expect(p.job.unsaved()).toBe(true);
  expect(await p.job.flush()).toBe("saved");
  expect(stored.get("c3")!.name).toBe("newer");
  expect(p.job.base.name).toBe("newer");
  p.job.detach();
});

test("a refused rename leaves the name and the job as they were", async () => {
  const p = await page("c4");
  const before = p.job.base;
  renameFailures = ["refused"];
  await expect(p.job.rename("new")).rejects.toThrow("refused");
  expect(p.job.base).toBe(before);
  expect(p.job.state).toBe("saved");
  expect(p.job.unsaved()).toBe(false);
  expect(p.job.error).toBe("");
  p.job.detach();
});

test("a moved view is saved like any change, and marked as only the view", async () => {
  const p = await page("v1");
  p.pan(40);
  expect(p.job.state).toBe("dirty");
  expect(p.job.viewOnly).toBe(true);
  // Unsaved all the same: the program is told, leaving and closing wait.
  expect(p.job.unsaved()).toBe(true);
  expect(pending).toEqual([true]);
  expect(await p.job.flush()).toBe("saved");
  expect(stored.get("v1")!.viewport.x).toBe(40);
  expect(p.job.viewOnly).toBe(false);
  expect(pending).toEqual([true, false]);
  p.job.detach();
});

test("a change on top of a moved view is heard of, though the state stays", async () => {
  const p = await page("v2");
  p.pan(10);
  let told = 0;
  p.job.subscribe(() => told++);
  p.pan(20);
  expect(told).toBe(0);
  p.change({ cards: [card(1)] });
  expect(p.job.state).toBe("dirty");
  expect(p.job.viewOnly).toBe(false);
  expect(told).toBe(1);
  // A pan after it does not take the change back.
  p.pan(30);
  expect(p.job.viewOnly).toBe(false);
  expect(await p.job.flush()).toBe("saved");
  p.job.detach();
});

test("a change made while a moved view is being sent shows as a change", async () => {
  const p = await page("v3");
  saveDelay = 80;
  p.pan(10);
  await sleep(40); // the debounce is over: the view is on its way
  expect(p.job.state).toBe("saving");
  expect(p.job.viewOnly).toBe(true);
  let told = 0;
  p.job.subscribe(() => told++);
  p.change({ cards: [card(1)] });
  expect(p.job.state).toBe("saving");
  expect(p.job.viewOnly).toBe(false);
  expect(told).toBe(1);
  expect(await p.job.flush()).toBe("saved");
  expect(stored.get("v3")!.cards[0].x).toBe(1);
  // Saved: the next pan is only the view again.
  p.pan(20);
  expect(p.job.viewOnly).toBe(true);
  expect(await p.job.flush()).toBe("saved");
  expect(p.job.viewOnly).toBe(false);
  p.job.detach();
});

test("a moved view that cannot be saved shows as failed", async () => {
  const p = await page("v4");
  failures = Array(50).fill("offline");
  p.pan(10);
  expect(await p.job.flush()).toBe("failed");
  expect(p.job.unsaved()).toBe(true);
  p.pan(20);
  expect(p.job.state).toBe("failed");
  p.job.discard();
  expect(p.job.viewOnly).toBe(false);
  p.job.detach();
});
