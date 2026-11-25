// Saving a canvas (0.9.0). The page changes the document freely; this hook
// sends the whole document to the backend ~600 ms after the last change, again
// when the page is left or hidden, and keeps the revision the server answers
// with. A save refused because the canvas was changed elsewhere
// ([canvas-conflict], see api.ts) is never forced: the page is told, fetches the
// latest version and lets the customer decide to load it.
import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { call, errorText, isCanvasConflict, type Canvas } from "../api";

export type SaveState = "saved" | "dirty" | "saving" | "failed" | "conflict";
const DEBOUNCE = 600;
const RETRY_AFTER = 4000;

export type Saver = {
  state: SaveState;
  error: string;
  /** The latest version on the server, once a conflict has been found. */
  latest: Canvas | null;
  /** Something changed: save after the debounce. */
  markDirty: () => void;
  /** Save now (when something changed); resolves when nothing is pending. */
  flush: () => Promise<void>;
};

/**
 * `initial` is the document the page was opened with (to load another one,
 * mount the page again). `snapshot` returns what the page holds now: the
 * viewport, cards and links. Everything else (name, project, revision) is the
 * server's, as last received.
 */
export function useCanvasSaver(
  initial: Canvas,
  snapshot: () => Pick<Canvas, "viewport" | "cards" | "links">,
): Saver {
  const qc = useQueryClient();
  const [state, setStateRaw] = useState<SaveState>("saved");
  const current = useRef<SaveState>("saved");
  // Only a change of state renders the page: panning marks the canvas changed
  // on every frame.
  const setState = useCallback((next: SaveState) => {
    if (current.current === next) return;
    current.current = next;
    setStateRaw(next);
  }, []);
  const [error, setError] = useState("");
  const [latest, setLatest] = useState<Canvas | null>(null);
  const base = useRef<Canvas>(initial);
  const dirty = useRef(false);
  const inflight = useRef<Promise<void> | null>(null);
  const timer = useRef<number | undefined>(undefined);
  // A conflict stops saving until the page adopts another document.
  const stopped = useRef(false);
  const failed = useRef(false);
  const gone = useRef(false);
  const snap = useRef(snapshot);
  snap.current = snapshot;

  const schedule = useCallback((wait: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void run(), wait);
  }, []);

  async function send() {
    const doc = base.current;
    dirty.current = false;
    failed.current = false;
    setState("saving");
    try {
      const saved = await call<Canvas>("SaveCanvas", {
        ...doc,
        ...snap.current(),
      });
      base.current = saved;
      setError("");
      setState(dirty.current ? "dirty" : "saved");
      void qc.invalidateQueries({ queryKey: ["canvases"] });
    } catch (e) {
      dirty.current = true;
      if (isCanvasConflict(e)) {
        stopped.current = true;
        setError(errorText(e));
        try {
          setLatest(await call<Canvas>("GetCanvas", doc.id));
        } catch {
          setLatest(null);
        }
        setState("conflict");
        return;
      }
      setError(errorText(e));
      setState("failed");
      failed.current = true;
      // The customer keeps working; try again without being asked.
      if (!gone.current) schedule(RETRY_AFTER);
    }
  }

  async function run(): Promise<void> {
    window.clearTimeout(timer.current);
    if (inflight.current) {
      await inflight.current;
      // What changed while it was saving still has to go (a failed save is
      // retried by its own timer, not in a tight loop).
      if (dirty.current && !stopped.current && !failed.current) return run();
      return;
    }
    if (!dirty.current || stopped.current) return;
    const p = send();
    inflight.current = p;
    try {
      await p;
    } finally {
      inflight.current = null;
    }
    if (dirty.current && !stopped.current && !failed.current && !gone.current)
      schedule(DEBOUNCE);
  }

  const markDirty = useCallback(() => {
    dirty.current = true;
    if (stopped.current) return;
    if (current.current === "saved") setState("dirty");
    schedule(DEBOUNCE);
  }, []);

  const flush = useCallback(() => run(), []);

  // Leaving the page (route change, window hidden or closing) saves what is pending.
  useEffect(() => {
    gone.current = false;
    const out = () => void run();
    const hidden = () => document.visibilityState === "hidden" && out();
    window.addEventListener("pagehide", out);
    window.addEventListener("beforeunload", out);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", out);
      window.removeEventListener("beforeunload", out);
      document.removeEventListener("visibilitychange", hidden);
      gone.current = true;
      out();
      window.clearTimeout(timer.current);
    };
  }, []);

  return { state, error, latest, markDirty, flush };
}
