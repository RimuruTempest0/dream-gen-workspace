// The canvas editor (0.9.0): one transform layer in a viewport, image cards on
// it. Built for many cards: pan and zoom only move the layer (one setState per
// animation frame, cards are memoised and the ones far off screen are not
// rendered at all), and dragging or resizing writes straight to the card
// elements and commits one undo step when the gesture ends.
//
// Mouse: wheel zooms around the cursor; dragging the background, or anything
// while Space is held, or the middle button, pans; Shift + drag on the
// background selects a box; Shift + click adds to the selection.
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { App as AntApp, Alert, Button, Modal, Spin, Tooltip } from "antd";
import {
  ArrowLeftOutlined,
  CheckOutlined,
  DeleteOutlined,
  ExpandOutlined,
  LoadingOutlined,
  MinusOutlined,
  PictureOutlined,
  PlusOutlined,
  RedoOutlined,
  UndoOutlined,
  UploadOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import {
  call,
  errorText,
  type Asset,
  type Canvas,
  type CanvasCard,
} from "../api";
import { useActions } from "../ui";
import { t } from "../i18n";
import {
  ZOOM_STEP,
  cardSize,
  centerOf,
  fitView,
  intersects,
  newCardLongSide,
  pickTier,
  placeCards,
  rectFrom,
  resizeFromCorner,
  visibleRect,
  wheelFactor,
  zoomAround,
  type Corner,
  type Rect,
  type Size,
  type Tier,
  type View,
} from "../canvas/geometry";
import {
  amend,
  commit,
  redo,
  startHistory,
  undo,
  type Doc,
  type History,
} from "../canvas/history";
import { useCanvasSaver, type SaveState } from "../canvas/useCanvasSaver";
import { CanvasCardView } from "../canvas/CanvasCardView";
import { AssetPicker } from "../canvas/AssetPicker";

const MAX_CARDS = 2000;
/** Screen pixels around the viewport in which cards are still rendered. */
const CULL_MARGIN = 480;
/** A press must move this far (screen pixels) to count as a drag. */
const DRAG_SLOP = 3;
/** The zoom must rest this long before cards ask for another image size. */
const SETTLE_MS = 180;
const NUDGE_MERGE_MS = 700;

// ---- the page: loads the canvas, then hands it to the editor -----------------

export function CanvasEditor() {
  const { id = "" } = useParams();
  const [canvas, setCanvas] = useState<Canvas | null>(null);
  const [error, setError] = useState("");
  // Loading another version (after a conflict) mounts the editor afresh.
  const [mount, setMount] = useState(0);
  useEffect(() => {
    let dead = false;
    setCanvas(null);
    setError("");
    call<Canvas>("GetCanvas", id).then(
      (c) => !dead && setCanvas(c),
      (e) => !dead && setError(errorText(e)),
    );
    return () => {
      dead = true;
    };
  }, [id]);
  if (error)
    return (
      <div className="canvas-state">
        <Alert
          type="error"
          showIcon
          message={t("canvas.loadFailed")}
          description={error}
          action={
            <Link to="/canvas">
              <Button>{t("canvas.back")}</Button>
            </Link>
          }
        />
      </div>
    );
  if (!canvas)
    return (
      <div className="canvas-state">
        <Spin tip={t("ui.data.loading")} />
      </div>
    );
  return (
    <Editor
      key={`${canvas.id}:${mount}`}
      initial={canvas}
      onReload={(latest) => {
        setCanvas(latest);
        setMount((n) => n + 1);
      }}
    />
  );
}

// ---- small parts that must not re-render while the view moves -----------------

const SaveStatus = memo(function SaveStatus({
  state,
  error,
  onRetry,
}: {
  state: SaveState;
  error: string;
  onRetry: () => void;
}) {
  const icon =
    state === "saving" ? (
      <LoadingOutlined aria-hidden="true" />
    ) : state === "saved" ? (
      <CheckOutlined aria-hidden="true" />
    ) : state === "failed" || state === "conflict" ? (
      <WarningOutlined aria-hidden="true" />
    ) : null;
  return (
    <span
      className={`canvas-status is-${state}`}
      role="status"
      aria-live="polite"
      title={error || undefined}
    >
      {icon}
      <span>{t(`canvas.status.${state}`)}</span>
      {state === "failed" && (
        <Button type="link" size="small" onClick={onRetry}>
          {t("canvas.status.retry")}
        </Button>
      )}
    </span>
  );
});

const ZoomControls = memo(function ZoomControls({
  percent,
  onOut,
  onIn,
  onFit,
  onReset,
}: {
  percent: number;
  onOut: () => void;
  onIn: () => void;
  onFit: () => void;
  onReset: () => void;
}) {
  return (
    <div
      className="canvas-zoom"
      role="group"
      aria-label={t("canvas.zoom.group")}
    >
      <Tooltip title={t("canvas.zoom.out")}>
        <Button
          type="text"
          icon={<MinusOutlined aria-hidden="true" />}
          aria-label={t("canvas.zoom.out")}
          onClick={onOut}
        />
      </Tooltip>
      <Tooltip title={t("canvas.zoom.resetAt", { percent: `${percent}%` })}>
        <Button
          type="text"
          className="canvas-zoom-level"
          aria-label={t("canvas.zoom.resetAt", { percent: `${percent}%` })}
          onClick={onReset}
        >
          {percent}%
        </Button>
      </Tooltip>
      <Tooltip title={t("canvas.zoom.in")}>
        <Button
          type="text"
          icon={<PlusOutlined aria-hidden="true" />}
          aria-label={t("canvas.zoom.in")}
          onClick={onIn}
        />
      </Tooltip>
      <span className="canvas-zoom-sep" aria-hidden="true" />
      <Tooltip title={t("canvas.zoom.fit")}>
        <Button
          type="text"
          icon={<ExpandOutlined aria-hidden="true" />}
          aria-label={t("canvas.zoom.fit")}
          onClick={onFit}
        />
      </Tooltip>
    </div>
  );
});

// ---- gestures ------------------------------------------------------------------

type Gesture =
  | {
      kind: "pan";
      sx: number;
      sy: number;
      vx: number;
      vy: number;
      moved: boolean;
      clearOnClick: boolean;
    }
  | {
      kind: "drag";
      sx: number;
      sy: number;
      ids: string[];
      origin: Map<string, { x: number; y: number }>;
      moved: boolean;
      dx: number;
      dy: number;
      // A click without a drag: toggle this card off / keep only this card.
      toggleOff?: string;
      only?: string;
    }
  | { kind: "resize"; id: string; corner: Corner; start: Rect; now: Rect }
  | { kind: "box"; sx: number; sy: number; base: Set<string> };

const same = (a: Set<string>, b: Set<string>) =>
  a.size === b.size && [...a].every((x) => b.has(x));

/** Spacing of the background dots in canvas units: coarser when zoomed out. */
function gridStep(k: number) {
  let step = 32;
  while (step * k < 14) step *= 4;
  return step;
}

function Editor({
  initial,
  onReload,
}: {
  initial: Canvas;
  onReload: (latest: Canvas) => void;
}) {
  const nav = useNavigate();
  const { notification } = AntApp.useApp();
  const actions = useActions();

  // The document: cards and links, with undo history. The viewport is separate.
  const hist = useRef<History>(
    startHistory({ cards: initial.cards, links: initial.links }),
  );
  const [doc, setDoc] = useState<Doc>(hist.current.present);
  const [steps, setSteps] = useState({ undo: false, redo: false });
  const view = useRef<View>({ ...initial.viewport });
  const [shown, setShown] = useState<View>(view.current);
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  // Zoom at rest: cards pick their image size from it, not from the zoom in motion.
  const [rest, setRest] = useState(view.current.k);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [panMode, setPanMode] = useState(false);
  const [gesturing, setGesturing] = useState<
    "" | "pan" | "drag" | "resize" | "box"
  >("");
  const [picker, setPicker] = useState(false);

  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const boxEl = useRef<HTMLDivElement>(null);
  const cardEls = useRef(new Map<string, HTMLElement>());
  const tiers = useRef(new Map<string, Tier>());
  const gesture = useRef<Gesture | null>(null);
  const space = useRef(false);
  const live = useRef({ doc, selected, size, picker: false, conflict: false });
  const nudged = useRef({ at: 0, key: "" });
  const frame = useRef(0);
  const settle = useRef<number | undefined>(undefined);

  const saver = useCanvasSaver(initial, () => ({
    viewport: view.current,
    cards: hist.current.present.cards,
    links: hist.current.present.links,
  }));
  const conflict = saver.state === "conflict";
  live.current = { doc, selected, size, picker, conflict };

  // ---- viewport: one frame, one state update ----
  const showView = useCallback(() => {
    if (!frame.current)
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        setShown(view.current);
      });
    window.clearTimeout(settle.current);
    settle.current = window.setTimeout(
      () => setRest(view.current.k),
      SETTLE_MS,
    );
  }, []);
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      window.clearTimeout(settle.current);
    },
    [],
  );
  const moveView = useCallback(
    (next: View) => {
      view.current = next;
      showView();
      saver.markDirty();
    },
    [showView, saver.markDirty],
  );

  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The wheel listener is native: React's is passive and could not stop the page.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const v = view.current;
      moveView(
        zoomAround(
          v,
          v.k * wheelFactor(e.deltaY, e.deltaMode, e.ctrlKey),
          e.clientX - r.left,
          e.clientY - r.top,
        ),
      );
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [moveView]);

  // ---- document changes ----
  const select = useCallback((next: Set<string>) => {
    live.current.selected = next;
    setSelected(next);
  }, []);
  const apply = useCallback(
    (h: History) => {
      hist.current = h;
      setDoc(h.present);
      setSteps({ undo: h.past.length > 0, redo: h.future.length > 0 });
      saver.markDirty();
    },
    [saver.markDirty],
  );
  const change = useCallback(
    (next: Doc) => {
      nudged.current = { at: 0, key: "" };
      apply(commit(hist.current, next));
    },
    [apply],
  );
  const dropMissing = (h: History) => {
    const ids = new Set(h.present.cards.map((c) => c.id));
    const keep = new Set(
      [...live.current.selected].filter((id) => ids.has(id)),
    );
    if (!same(keep, live.current.selected)) select(keep);
  };
  const doUndo = useCallback(() => {
    const h = undo(hist.current);
    if (h === hist.current) return;
    apply(h);
    dropMissing(h);
  }, [apply]);
  const doRedo = useCallback(() => {
    const h = redo(hist.current);
    if (h === hist.current) return;
    apply(h);
    dropMissing(h);
  }, [apply]);
  const removeSelected = useCallback(() => {
    const ids = live.current.selected;
    if (!ids.size) return;
    const d = hist.current.present;
    change({
      cards: d.cards.filter((c) => !ids.has(c.id)),
      links: d.links.filter((l) => !ids.has(l.from) && !ids.has(l.to)),
    });
    select(new Set());
  }, [change, select]);

  const addAssets = useCallback(
    (assets: Asset[]) => {
      if (!assets.length) return;
      const d = hist.current.present;
      if (d.cards.length + assets.length > MAX_CARDS) {
        notification.warning({
          message: t("canvas.cardsMax", { max: MAX_CARDS }),
        });
        return;
      }
      const v = view.current;
      const area = live.current.size;
      const long = newCardLongSide(v.k);
      const sizes = assets.map((a) => cardSize(a.width, a.height, long));
      const spots = placeCards(
        sizes,
        centerOf(v, area),
        d.cards,
        Math.max(long * 2, (area.w / v.k) * 0.8),
      );
      const added: CanvasCard[] = assets.map((a, i) => ({
        id: crypto.randomUUID(),
        kind: "image",
        x: spots[i].x,
        y: spots[i].y,
        w: sizes[i].w,
        h: sizes[i].h,
        assetID: a.id,
      }));
      change({ ...d, cards: [...d.cards, ...added] });
      select(new Set(added.map((c) => c.id)));
    },
    [change, select, notification],
  );
  const importLocal = async () => {
    const assets = await actions.run(() => call<Asset[]>("ImportFiles"));
    if (assets?.length) addAssets(assets);
  };

  // ---- zoom buttons and keys ----
  const zoomTo = useCallback(
    (k: number) => {
      const area = live.current.size;
      moveView(zoomAround(view.current, k, area.w / 2, area.h / 2));
    },
    [moveView],
  );
  const zoomOut = useCallback(
    () => zoomTo(view.current.k / ZOOM_STEP),
    [zoomTo],
  );
  const zoomIn = useCallback(
    () => zoomTo(view.current.k * ZOOM_STEP),
    [zoomTo],
  );
  const zoomReset = useCallback(() => zoomTo(1), [zoomTo]);
  const zoomFit = useCallback(
    () => moveView(fitView(hist.current.present.cards, live.current.size)),
    [moveView],
  );

  // ---- keyboard ----
  useEffect(() => {
    const typing = (el: Element | null) =>
      !!el?.closest("input, textarea, select, [contenteditable='true']");
    const mine = (e: KeyboardEvent) => {
      const target = e.target as Element | null;
      if (live.current.picker || live.current.conflict) return false;
      if (!target || typing(target)) return false;
      return target === document.body || !!root.current?.contains(target);
    };
    const onDown = (e: KeyboardEvent) => {
      if (!mine(e)) return;
      const target = e.target as Element;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (key === " ") {
        // On a button Space still presses the button.
        if (target.closest("button, a")) return;
        e.preventDefault();
        if (!space.current) {
          space.current = true;
          setPanMode(true);
        }
        return;
      }
      if (mod && key === "z") {
        e.preventDefault();
        e.shiftKey ? doRedo() : doUndo();
      } else if (mod && key === "y") {
        e.preventDefault();
        doRedo();
      } else if (mod && key === "a") {
        e.preventDefault();
        select(new Set(live.current.doc.cards.map((c) => c.id)));
      } else if (mod || e.altKey) {
        return;
      } else if (key === "Delete" || key === "Backspace") {
        e.preventDefault();
        removeSelected();
      } else if (key === "Escape") {
        if (live.current.selected.size) select(new Set());
      } else if (key === "+" || key === "=") {
        zoomIn();
      } else if (key === "-") {
        zoomOut();
      } else if (key === "0") {
        zoomReset();
      } else if (key === "1") {
        zoomFit();
      } else if (key.startsWith("Arrow") && !target.closest("button, a")) {
        e.preventDefault();
        const dx = key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : 0;
        const dy = key === "ArrowUp" ? -1 : key === "ArrowDown" ? 1 : 0;
        const ids = live.current.selected;
        if (ids.size) nudge(ids, dx, dy, e.shiftKey ? 50 : 10);
        else {
          const v = view.current;
          moveView({ ...v, x: v.x - dx * 80, y: v.y - dy * 80 });
        }
      }
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.key === " " && space.current) {
        space.current = false;
        setPanMode(false);
      }
    };
    const onBlur = () => {
      space.current = false;
      setPanMode(false);
    };
    document.addEventListener("keydown", onDown);
    document.addEventListener("keyup", onUp);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("keydown", onDown);
      document.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [
    doUndo,
    doRedo,
    removeSelected,
    select,
    zoomIn,
    zoomOut,
    zoomReset,
    zoomFit,
    moveView,
  ]);

  // Arrow keys move the selected cards; a run of presses is one undo step.
  function nudge(ids: Set<string>, dx: number, dy: number, by: number) {
    const d = hist.current.present;
    const next = {
      ...d,
      cards: d.cards.map((c) =>
        ids.has(c.id) ? { ...c, x: c.x + dx * by, y: c.y + dy * by } : c,
      ),
    };
    const sig = [...ids].sort().join(",");
    const n = nudged.current;
    const now = Date.now();
    if (n.key === sig && now - n.at < NUDGE_MERGE_MS) {
      apply(amend(hist.current, next));
    } else {
      apply(commit(hist.current, next));
    }
    nudged.current = { at: now, key: sig };
  }

  // ---- pointer ----
  const point = (e: { clientX: number; clientY: number }) => {
    const r = stage.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const world = (p: { x: number; y: number }) => ({
    x: (p.x - view.current.x) / view.current.k,
    y: (p.y - view.current.y) / view.current.k,
  });

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0 && e.button !== 1) return;
    const target = e.target as HTMLElement;
    if (target.closest("button, a, input, [data-nodrag]")) return;
    const el = e.currentTarget;
    const p = point(e);
    const v = view.current;
    const pan = e.button === 1 || space.current;
    const handle = target.closest<HTMLElement>("[data-handle]");
    const cardEl = target.closest<HTMLElement>("[data-card]");
    let g: Gesture;
    if (pan) {
      g = {
        kind: "pan",
        sx: p.x,
        sy: p.y,
        vx: v.x,
        vy: v.y,
        moved: false,
        clearOnClick: false,
      };
    } else if (handle && cardEl) {
      const card = live.current.doc.cards.find(
        (c) => c.id === cardEl.dataset.card,
      );
      if (!card) return;
      const start = { x: card.x, y: card.y, w: card.w, h: card.h };
      g = {
        kind: "resize",
        id: card.id,
        corner: handle.dataset.handle as Corner,
        start,
        now: start,
      };
    } else if (cardEl) {
      const id = cardEl.dataset.card!;
      let sel = live.current.selected;
      let toggleOff: string | undefined;
      let only: string | undefined;
      if (e.shiftKey) {
        if (sel.has(id)) toggleOff = id;
        else sel = new Set(sel).add(id);
      } else if (!sel.has(id)) sel = new Set([id]);
      else only = id;
      if (sel !== live.current.selected) select(sel);
      const origin = new Map<string, { x: number; y: number }>();
      for (const c of live.current.doc.cards)
        if (sel.has(c.id)) origin.set(c.id, { x: c.x, y: c.y });
      g = {
        kind: "drag",
        sx: p.x,
        sy: p.y,
        ids: [...origin.keys()],
        origin,
        moved: false,
        dx: 0,
        dy: 0,
        toggleOff,
        only,
      };
    } else if (e.shiftKey) {
      g = {
        kind: "box",
        sx: p.x,
        sy: p.y,
        base: new Set(live.current.selected),
      };
    } else {
      g = {
        kind: "pan",
        sx: p.x,
        sy: p.y,
        vx: v.x,
        vy: v.y,
        moved: false,
        clearOnClick: true,
      };
    }
    gesture.current = g;
    el.setPointerCapture(e.pointerId);
    setGesturing(g.kind === "drag" ? "" : g.kind);
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (!g) return;
    const p = point(e);
    const k = view.current.k;
    if (g.kind === "pan") {
      if (!g.moved && Math.hypot(p.x - g.sx, p.y - g.sy) < DRAG_SLOP) return;
      g.moved = true;
      view.current = {
        ...view.current,
        x: g.vx + p.x - g.sx,
        y: g.vy + p.y - g.sy,
      };
      showView();
    } else if (g.kind === "drag") {
      if (!g.moved && Math.hypot(p.x - g.sx, p.y - g.sy) < DRAG_SLOP) return;
      g.moved = true;
      g.dx = (p.x - g.sx) / k;
      g.dy = (p.y - g.sy) / k;
      for (const id of g.ids) {
        const o = g.origin.get(id)!;
        const el = cardEls.current.get(id);
        if (el)
          el.style.transform = `translate(${o.x + g.dx}px, ${o.y + g.dy}px)`;
      }
    } else if (g.kind === "resize") {
      g.now = resizeFromCorner(g.start, g.corner, world(p));
      const el = cardEls.current.get(g.id);
      if (el) {
        el.style.transform = `translate(${g.now.x}px, ${g.now.y}px)`;
        el.style.width = `${g.now.w}px`;
        el.style.height = `${g.now.h}px`;
      }
    } else if (g.kind === "box") {
      const r = rectFrom({ x: g.sx, y: g.sy }, p);
      const b = boxEl.current;
      if (b) {
        b.hidden = r.w < DRAG_SLOP && r.h < DRAG_SLOP;
        b.style.transform = `translate(${r.x}px, ${r.y}px)`;
        b.style.width = `${r.w}px`;
        b.style.height = `${r.h}px`;
      }
      const a = world({ x: r.x, y: r.y });
      const wr = { x: a.x, y: a.y, w: r.w / k, h: r.h / k };
      const hit = new Set(g.base);
      for (const c of live.current.doc.cards)
        if (intersects(c, wr)) hit.add(c.id);
      if (!same(hit, live.current.selected)) select(hit);
    }
  }

  function endGesture(
    e: ReactPointerEvent<HTMLDivElement>,
    cancelled: boolean,
  ) {
    const g = gesture.current;
    if (!g) return;
    gesture.current = null;
    setGesturing("");
    if (e.currentTarget.hasPointerCapture(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId);
    const d = hist.current.present;
    if (g.kind === "pan") {
      if (g.moved) saver.markDirty();
      else if (g.clearOnClick && !cancelled && live.current.selected.size)
        select(new Set());
    } else if (g.kind === "drag") {
      if (g.moved && !cancelled) {
        change({
          ...d,
          cards: d.cards.map((c) => {
            const o = g.origin.get(c.id);
            return o
              ? { ...c, x: Math.round(o.x + g.dx), y: Math.round(o.y + g.dy) }
              : c;
          }),
        });
      } else if (g.moved) {
        for (const id of g.ids) {
          const o = g.origin.get(id)!;
          const el = cardEls.current.get(id);
          if (el) el.style.transform = `translate(${o.x}px, ${o.y}px)`;
        }
      } else if (!cancelled) {
        if (g.toggleOff) {
          const next = new Set(live.current.selected);
          next.delete(g.toggleOff);
          select(next);
        } else if (g.only) select(new Set([g.only]));
      }
    } else if (g.kind === "resize") {
      const el = cardEls.current.get(g.id);
      if (cancelled) {
        if (el) {
          el.style.transform = `translate(${g.start.x}px, ${g.start.y}px)`;
          el.style.width = `${g.start.w}px`;
          el.style.height = `${g.start.h}px`;
        }
      } else if (g.now !== g.start) {
        const r = g.now;
        change({
          ...d,
          cards: d.cards.map((c) =>
            c.id === g.id
              ? {
                  ...c,
                  x: Math.round(r.x),
                  y: Math.round(r.y),
                  w: Math.max(1, Math.round(r.w)),
                  h: Math.max(1, Math.round(r.h)),
                }
              : c,
          ),
        });
      }
    } else if (g.kind === "box") {
      if (boxEl.current) boxEl.current.hidden = true;
    }
  }

  const register = useCallback((id: string, el: HTMLElement | null) => {
    if (el) cardEls.current.set(id, el);
    else cardEls.current.delete(id);
  }, []);

  // ---- what is drawn ----
  const dpr = window.devicePixelRatio || 1;
  const area = visibleRect(shown, size, CULL_MARGIN);
  const cards = doc.cards;
  const single = selected.size === 1;
  const visible = [];
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i];
    if (!intersects(c, area)) continue;
    const tier = pickTier(
      Math.max(c.w, c.h) * rest * dpr,
      tiers.current.get(c.id),
    );
    tiers.current.set(c.id, tier);
    const on = selected.has(c.id);
    visible.push(
      <CanvasCardView
        key={c.id}
        card={c}
        n={i + 1}
        selected={on}
        handles={on && single}
        tier={tier}
        register={register}
      />,
    );
  }
  const onCanvas = useMemo(() => new Set(cards.map((c) => c.assetID)), [cards]);
  const step = gridStep(shown.k);
  const stageStyle: CSSProperties = {
    backgroundSize: `${step * shown.k}px ${step * shown.k}px`,
    backgroundPosition: `${shown.x - (step * shown.k) / 2}px ${shown.y - (step * shown.k) / 2}px`,
  };
  const layerStyle = {
    transform: `translate(${shown.x}px, ${shown.y}px) scale(${shown.k})`,
    "--k": shown.k,
  } as CSSProperties;
  const percent = Math.round(shown.k * 100);

  const leave = async () => {
    await saver.flush();
    nav("/canvas");
  };
  const reload = async () => {
    try {
      onReload(saver.latest ?? (await call<Canvas>("GetCanvas", initial.id)));
    } catch (e) {
      notification.error({
        message: t("canvas.loadFailed"),
        description: errorText(e),
      });
    }
  };

  const stageClass =
    "canvas-stage" +
    (panMode ? " is-space" : "") +
    (gesturing === "pan" ? " is-panning" : "");
  return (
    <div className="canvas-editor" ref={root}>
      <header className="canvas-bar">
        <div className="canvas-bar-left">
          <Tooltip title={t("canvas.back")}>
            <Button
              type="text"
              icon={<ArrowLeftOutlined aria-hidden="true" />}
              aria-label={t("canvas.back")}
              onClick={leave}
            />
          </Tooltip>
          <h1 className="canvas-title" title={initial.name}>
            {initial.name}
          </h1>
          <SaveStatus
            state={saver.state}
            error={saver.error}
            onRetry={() => void saver.flush()}
          />
        </div>
        <div className="canvas-bar-actions">
          <Button
            icon={<PictureOutlined aria-hidden="true" />}
            onClick={() => setPicker(true)}
          >
            {t("canvas.add")}
          </Button>
          <Button
            icon={<UploadOutlined aria-hidden="true" />}
            loading={actions.busy}
            onClick={importLocal}
          >
            {t("canvas.import")}
          </Button>
          <span className="canvas-bar-sep" aria-hidden="true" />
          <Tooltip title={t("canvas.undo")}>
            <Button
              type="text"
              icon={<UndoOutlined aria-hidden="true" />}
              aria-label={t("canvas.undo")}
              disabled={!steps.undo}
              onClick={doUndo}
            />
          </Tooltip>
          <Tooltip title={t("canvas.redo")}>
            <Button
              type="text"
              icon={<RedoOutlined aria-hidden="true" />}
              aria-label={t("canvas.redo")}
              disabled={!steps.redo}
              onClick={doRedo}
            />
          </Tooltip>
          <Tooltip title={t("canvas.removeNote")}>
            <Button
              danger
              type="text"
              icon={<DeleteOutlined aria-hidden="true" />}
              disabled={!selected.size}
              onClick={removeSelected}
            >
              {selected.size
                ? t("canvas.removeCards", { count: selected.size })
                : t("canvas.remove")}
            </Button>
          </Tooltip>
        </div>
      </header>
      <div className="canvas-body">
        <div
          ref={stage}
          className={stageClass}
          style={stageStyle}
          tabIndex={0}
          role="region"
          aria-label={t("canvas.area")}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => endGesture(e, false)}
          onPointerCancel={(e) => endGesture(e, true)}
          onMouseDown={(e) => e.button === 1 && e.preventDefault()}
          onAuxClick={(e) => e.preventDefault()}
          onDragStart={(e) => e.preventDefault()}
        >
          <div className="canvas-layer" style={layerStyle}>
            {visible}
          </div>
          <div className="canvas-box" ref={boxEl} hidden />
          {!cards.length && (
            <div className="canvas-blank">
              <h2>{t("canvas.blank.title")}</h2>
              <p>{t("canvas.blank.body")}</p>
            </div>
          )}
        </div>
        <ZoomControls
          percent={percent}
          onOut={zoomOut}
          onIn={zoomIn}
          onFit={zoomFit}
          onReset={zoomReset}
        />
        <ul className="canvas-hint" aria-label={t("canvas.hint.label")}>
          <li>{t("canvas.hint.zoom")}</li>
          <li>{t("canvas.hint.pan")}</li>
          <li>{t("canvas.hint.box")}</li>
          <li>{t("canvas.hint.delete")}</li>
        </ul>
      </div>
      <div className="sr-only" aria-live="polite">
        {selected.size ? t("canvas.selection", { count: selected.size }) : ""}
      </div>
      <AssetPicker
        open={picker}
        onClose={() => setPicker(false)}
        onAdd={addAssets}
        onCanvas={onCanvas}
      />
      <Modal
        open={conflict}
        title={t("canvas.conflict.title")}
        closable={false}
        maskClosable={false}
        keyboard={false}
        footer={
          <Button type="primary" onClick={reload}>
            {t("canvas.conflict.reload")}
          </Button>
        }
      >
        <p>{t("canvas.conflict.body")}</p>
      </Modal>
    </div>
  );
}
