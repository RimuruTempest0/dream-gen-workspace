// Saving a canvas (0.9.0). The page changes the document freely; the save job
// sends the whole document to the backend ~600 ms after the last change and
// keeps the revision the server answers with. A save refused because the canvas
// was changed elsewhere ([canvas-conflict], see api.ts) is never forced: the
// page is told, fetches the latest version and lets the customer decide to load
// it.
//
// The jobs live in a registry by canvas id, outside the page: a save that is
// running or failing goes on when the page is left or unmounted (a failing save
// keeps retrying), and coming back to the canvas waits for it before reading
// the document from the server, so the page never mistakes its own earlier save
// for a change made elsewhere. The registry also tells the program whether
// anything is unsaved, which the window closing waits for (see app.go).
import { useEffect, useRef, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { Canvas } from "../api";
import {
  callDesktop as call,
  canvasErrorText,
  isCanvasConflict,
  isCanvasMissing,
} from "./errors";

export type SaveState = "saved" | "dirty" | "saving" | "failed" | "conflict";
type Snapshot = Pick<
  Canvas,
  | "viewport"
  | "cards"
  | "links"
  | "ratio"
  | "imageConnectionID"
  | "imageModel"
  | "videoConnectionID"
  | "videoModel"
  | "videoResolution"
  | "voice"
  | "generations"
>;

/** Milliseconds; a variable so a test can run the retries quickly. */
export const timings = {
  /** After the last change, before saving. */
  debounce: 600,
  /** Before the first retry of a failed save (doubling, up to retryMax). */
  retry: 4000,
  retryMax: 30000,
  /** How long coming back to a canvas waits for its earlier save. */
  settle: 6000,
};

/** What changed: the canvas itself, or only the view of it (a pan, a zoom). */
export type Change = "doc" | "view";

export type Saver = {
  name: string;
  state: SaveState;
  /** Everything not saved yet is a moved view, waiting or being sent. */
  viewOnly: boolean;
  /** Why the last save failed, without the technical marker. */
  error: string;
  /** The latest version on the server, once a conflict has been found. */
  latest: Canvas | null;
  /**
   * Something changed: save after the debounce. A moved view is saved like any
   * change; it only is not said to be one.
   */
  markDirty: (what?: Change) => void;
  /** Save now (when something changed); resolves to the state it ended in. */
  flush: () => Promise<SaveState>;
  /** Give the canvas this name; rejects when the program refuses it. */
  rename: (name: string) => Promise<void>;
  /**
   * Give up what is unsaved (the customer chose to), so nothing retries. The job
   * stays usable: if the customer then goes on (a cancelled close), the next
   * change is tracked and saved again.
   */
  discard: () => void;
  /** Something is not saved yet (read it when deciding, not from a render). */
  unsaved: () => boolean;
};

const jobs = new Map<string, SaveJob>();

// ---- what the program is told about unsaved canvases -----------------------------

let reported = false;
// Every report carries a rising number: the program runs each call in its own
// goroutine, so two reports can arrive reversed and it ignores the older one.
// The clock keeps the numbers rising across a reloaded page too.
let seq = 0;
function reportPending() {
  const on = [...jobs.values()].some((j) => j.unsaved());
  if (on === reported) return;
  reported = on;
  seq = Math.max(seq + 1, Date.now());
  // Without the desktop (a plain browser) there is nobody to tell.
  void call("SetCanvasPending", on, seq).catch(() => {});
}

export class SaveJob {
  base: Canvas;
  readonly origin: Canvas;
  state: SaveState = "saved";
  viewOnly = false;
  error = "";
  latest: Canvas | null = null;
  private snap: (() => Snapshot) | null = null;
  private frozen: Snapshot | null = null;
  private dirty = false;
  private stopped = false;
  private failed = false;
  /** The canvas was deleted: saving it can never work, so it is not pending. */
  private gone = false;
  /** Bumped when the customer gives up; a save started before it is forgotten. */
  private epoch = 0;
  private inflightEpoch = 0;
  private tries = 0;
  /** Renames answered: a save that ran across one must keep the newer name. */
  private renames = 0;
  private inflight: Promise<void> | null = null;
  private timer: number | undefined;
  private listeners = new Set<() => void>();

  constructor(
    initial: Canvas,
    private qc: Pick<QueryClient, "invalidateQueries">,
  ) {
    this.base = initial;
    this.origin = initial;
  }

  // ---- the page ----
  attach(snapshot: () => Snapshot) {
    this.snap = snapshot;
    this.frozen = null;
    // A job released when the page unmounted (StrictMode mounts twice) is back.
    if (!jobs.has(this.base.id)) jobs.set(this.base.id, this);
  }
  /** The page is gone: keep what it held, save it, retry if it fails. */
  detach() {
    if (this.snap) this.frozen = this.snap();
    this.snap = null;
    void this.flush();
    this.release();
  }
  subscribe(l: () => void) {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  }
  private current(): Snapshot | null {
    return this.snap ? this.snap() : this.frozen;
  }
  /** The document as the customer left it, for a page that comes back to it. */
  resume(): Canvas {
    return { ...this.base, ...this.current() };
  }
  unsaved() {
    return !this.gone && this.state !== "saved";
  }

  // ---- state ----
  private publish() {
    const next: SaveState = this.stopped
      ? "conflict"
      : this.inflight && this.inflightEpoch === this.epoch
        ? "saving"
        : this.failed
          ? "failed"
          : this.dirty
            ? "dirty"
            : "saved";
    if (next === this.state) return;
    this.state = next;
    if (next === "saved") this.viewOnly = false;
    this.tell();
    reportPending();
    this.release();
  }
  private tell() {
    for (const l of [...this.listeners]) l();
  }
  /** A saved job with no page is of no more use. */
  private release() {
    if (
      !this.snap &&
      (this.gone || this.state === "saved") &&
      jobs.get(this.base.id) === this
    ) {
      jobs.delete(this.base.id);
      reportPending();
    }
  }

  // ---- saving ----
  private schedule(wait: number) {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.run(), wait);
  }
  private retryDelay() {
    return Math.min(
      timings.retryMax,
      timings.retry * 2 ** Math.min(this.tries - 1, 3),
    );
  }

  readonly markDirty = (what: Change = "doc") => {
    const { state, viewOnly } = this;
    if (what === "doc") this.viewOnly = false;
    else if (state === "saved") this.viewOnly = true;
    this.dirty = true;
    if (this.stopped) return;
    this.publish();
    // A change of the canvas on top of a moved view: the state may stay where
    // it was, and the page still has to hear of it.
    if (viewOnly && !this.viewOnly && this.state === state) this.tell();
    this.schedule(timings.debounce);
  };

  private attempt(): Promise<void> {
    if (this.inflight) return this.inflight;
    const p = this.send().finally(() => {
      this.inflight = null;
      this.publish();
    });
    this.inflight = p;
    this.inflightEpoch = this.epoch;
    this.publish();
    return p;
  }

  /** One save of the whole document; never rejects. */
  private async send() {
    const doc = { ...this.base, ...this.current() };
    const epoch = this.epoch;
    this.dirty = false;
    this.failed = false;
    try {
      const prevName = this.base.name;
      const renames = this.renames;
      const saved = await call<Canvas>("SaveCanvas", doc);
      this.base =
        renames === this.renames ? saved : { ...saved, name: this.base.name };
      this.error = "";
      this.tries = 0;
      void this.qc.invalidateQueries({ queryKey: ["canvases"] });
      if (this.base.name !== prevName) this.tell();
    } catch (e) {
      // The customer gave up while this was running: it is of no concern now.
      if (epoch !== this.epoch) return;
      this.dirty = true;
      this.error = canvasErrorText(e);
      if (isCanvasMissing(e)) {
        // The canvas was deleted. No retry can work, and nobody can be asked
        // about changes that have nowhere to go.
        this.gone = true;
        this.dirty = false;
        this.failed = true;
        return;
      }
      if (isCanvasConflict(e)) {
        this.stopped = true;
        try {
          this.latest = await call<Canvas>("GetCanvas", this.base.id);
        } catch {
          this.latest = null;
        }
        return;
      }
      this.failed = true;
      this.tries++;
      // The customer keeps working; try again without being asked.
      this.schedule(this.retryDelay());
    }
  }

  /** The debounced save. */
  private async run(): Promise<void> {
    window.clearTimeout(this.timer);
    if (this.inflight) {
      await this.inflight;
      // What changed while it was saving still has to go (a failed save is
      // retried by its own timer, not in a tight loop).
      if (this.dirty && !this.stopped && !this.failed) return this.run();
      return;
    }
    if (!this.dirty || this.stopped) return;
    await this.attempt();
    if (this.dirty && !this.stopped && !this.failed)
      this.schedule(timings.debounce);
  }

  /**
   * Save now and say where it ended: "saved", or "failed" / "conflict" when it
   * could not be. A failed save is tried again once here, even though a retry
   * may be waiting, because the customer asked.
   */
  readonly flush = async (): Promise<SaveState> => {
    window.clearTimeout(this.timer);
    let asked = true;
    for (let i = 0; i < 6; i++) {
      if (this.inflight) await this.inflight;
      if (this.stopped || !this.dirty) break;
      if (this.failed && !asked) break;
      asked = false;
      await this.attempt();
    }
    if (this.dirty && !this.stopped)
      this.schedule(this.failed ? this.retryDelay() : timings.debounce);
    return this.state;
  };

  /** flush, but not for longer than `ms`. */
  async settle(ms: number): Promise<SaveState> {
    return Promise.race([
      this.flush(),
      new Promise<SaveState>((r) => window.setTimeout(() => r(this.state), ms)),
    ]);
  }

  /**
   * The canvas's name is not part of the document: it is changed on its own,
   * after a save that is under way, and says nothing about what is unsaved.
   */
  readonly rename = async (name: string): Promise<void> => {
    while (this.inflight) await this.inflight;
    const answer = await call<Canvas>("RenameCanvas", this.base.id, name);
    this.renames++;
    this.base = { ...this.base, name: answer.name };
    this.tell();
    void this.qc.invalidateQueries({ queryKey: ["canvases"] });
    void this.qc.invalidateQueries({ queryKey: ["projects"] });
  };

  readonly discard = () => {
    // Not a latch: the customer may change their mind (the close is cancelled by
    // the running-tasks question) and go on editing. The job starts over from
    // what the server has; later changes are saved and asked about as before.
    this.epoch++;
    this.dirty = false;
    this.failed = false;
    this.stopped = false;
    this.error = "";
    this.latest = null;
    this.tries = 0;
    window.clearTimeout(this.timer);
    this.publish();
    this.release();
    reportPending();
  };
}

/**
 * The save job of a canvas page that opens with `initial`. The page that comes
 * back to a canvas whose save has not finished takes the same job over; so does
 * a second render of the same page.
 */
export function openSaveJob(
  initial: Canvas,
  qc: Pick<QueryClient, "invalidateQueries">,
): SaveJob {
  const old = jobs.get(initial.id);
  if (old && (old.unsaved() || old.origin === initial)) return old;
  const job = new SaveJob(initial, qc);
  jobs.set(initial.id, job);
  return job;
}

/**
 * The canvas to open. When an earlier visit's save has not finished, wait for
 * it (a little while); if it still cannot be saved, open what the customer left
 * rather than the older document on the server.
 */
export async function loadCanvasForEditor(id: string): Promise<Canvas> {
  const job = jobs.get(id);
  if (job?.unsaved()) {
    await job.settle(timings.settle);
    if (job.unsaved()) return job.resume();
  }
  return call<Canvas>("GetCanvas", id);
}

/** Is any canvas not saved yet? */
export function anyCanvasUnsaved() {
  return [...jobs.values()].some((j) => j.unsaved());
}

/** Save every canvas that has changes; true when all of them are saved. */
export async function flushAllCanvases(): Promise<boolean> {
  await Promise.all([...jobs.values()].map((j) => j.flush()));
  // A deleted canvas cannot be saved and is not counted.
  return !anyCanvasUnsaved();
}

/** The customer chose to close without saving. */
export function discardAllCanvases() {
  for (const j of [...jobs.values()]) j.discard();
}

/**
 * `initial` is the document the page was opened with (to load another one,
 * mount the page again). `snapshot` returns what the page holds now: the
 * viewport, cards and links. Everything else (name, project, revision) is the
 * server's, as last received.
 */
export function useCanvasSaver(
  initial: Canvas,
  snapshot: () => Snapshot,
): Saver {
  const qc = useQueryClient();
  const latest = useRef(snapshot);
  latest.current = snapshot;
  const take = () => latest.current();
  const [job] = useState(() => {
    const j = openSaveJob(initial, qc);
    j.attach(take);
    return j;
  });
  const [, render] = useState(0);
  useEffect(() => {
    job.attach(take);
    const off = job.subscribe(() => render((n) => n + 1));
    // It may have changed between the first render and now.
    render((n) => n + 1);
    return () => {
      off();
      job.detach();
    };
  }, [job]);
  return {
    name: job.base.name,
    state: job.state,
    viewOnly: job.viewOnly,
    error: job.error,
    latest: job.latest,
    markDirty: job.markDirty,
    flush: job.flush,
    rename: job.rename,
    discard: job.discard,
    unsaved: () => job.unsaved(),
  };
}
