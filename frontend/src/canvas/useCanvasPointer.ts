// The pointer on the canvas: pan, drag, resize and box selection, the second
// press that opens a text or comes close to a face, the wheel, and Alt over a
// drop target.
//
// Gestures keep their start in canvas units (not screen pixels), so zooming
// with the wheel while dragging cannot throw the maths off. While one runs the
// card elements are written to directly; it commits one undo step when it ends.
import {
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import type { LinkHint } from "./CanvasLinks";
import type { ConnectApi } from "./useCanvasConnect";
import {
  DRAG_SLOP,
  intersects,
  isPinch,
  pushZoom,
  rectFrom,
  resizeFromCorner,
  wheelIntent,
  zoomAround,
  type Corner,
  type Rect,
  type View,
} from "./geometry";
import { isGroupCard, membersOfGroup, resizeGroupFromCorner } from "./group";
import type { Doc, History } from "./history";
import { same } from "./sameSet";
import { linkBetween, linkTarget } from "./script";
import type { Field } from "./TextCards";
import { resolveBlankPointerAction, type PointerMode } from "./toolbar";
import { paintView } from "./useZoomGlide";

/** Two presses on the same text this close together open it for editing. */
const DOUBLE_CLICK_MS = 450;

type Pt = { x: number; y: number };
// Every gesture keeps where it started in canvas units (wx, wy) and the screen
// point it started at (sx, sy, only for the DRAG_SLOP test), and the last pointer
// position, so a zoom in the middle of it can be applied again.
type Gesture =
  | {
      kind: "pan";
      sx: number;
      sy: number;
      wx: number;
      wy: number;
      last: Pt;
      moved: boolean;
      clearOnClick: boolean;
    }
  | {
      kind: "drag";
      sx: number;
      sy: number;
      wx: number;
      wy: number;
      last: Pt;
      ids: string[];
      origin: Map<string, Pt>;
      moved: boolean;
      dx: number;
      dy: number;
      // Alt is down: letting go over a script or shot links the image.
      alt: boolean;
      // A click without a drag: toggle this card off / keep only this card.
      toggleOff?: string;
      only?: string;
      // The second press of a double press on a face: let go without a drag, the
      // view goes to this card.
      zoomTo?: string;
    }
  | {
      kind: "resize";
      sx: number;
      sy: number;
      last: Pt;
      id: string;
      corner: Corner;
      start: Rect;
      now: Rect;
      // Pointer to corner, in canvas units: the card does not jump to the pointer.
      grab: Pt;
      began: boolean;
      free: boolean;
    }
  | {
      kind: "box";
      sx: number;
      sy: number;
      wx: number;
      wy: number;
      last: Pt;
      base: Set<string>;
      moved: boolean;
      clearOnClick: boolean;
    }
  | {
      // A link dragged from a card's handle (useCanvasConnect).
      kind: "link";
      sx: number;
      sy: number;
      last: Pt;
      moved: boolean;
      pointer: number;
    };

const sameRect = (a: Rect, b: Rect) =>
  a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

const cornerOf = (r: Rect, c: Corner): Pt => ({
  x: c === "nw" || c === "sw" ? r.x : r.x + r.w,
  y: c === "nw" || c === "ne" ? r.y : r.y + r.h,
});

export function useCanvasPointer({
  stage,
  layer,
  boxEl,
  cardEls,
  view,
  hist,
  live,
  space,
  pointerModeRef,
  moveView,
  glideTo,
  glideBase,
  stopGlide,
  showView,
  markDirty,
  panned,
  select,
  change,
  startEdit,
  zoomToCard,
  connect,
}: {
  stage: RefObject<HTMLDivElement | null>;
  layer: RefObject<HTMLDivElement | null>;
  /** The selection box drawn over the stage. */
  boxEl: RefObject<HTMLDivElement | null>;
  cardEls: MutableRefObject<Map<string, HTMLElement>>;
  /** The live view: what the pointer maths read. */
  view: MutableRefObject<View>;
  hist: MutableRefObject<History>;
  live: MutableRefObject<{ doc: Doc; selected: Set<string> }>;
  /** Space is held: a drag pans. */
  space: MutableRefObject<boolean>;
  pointerModeRef: MutableRefObject<PointerMode>;
  moveView: (next: View) => void;
  glideTo: (next: View) => void;
  glideBase: () => View;
  stopGlide: () => void;
  /** The view was written straight to the layer: the page follows. */
  showView: () => void;
  /** A pan is saved; it changes nothing on the canvas. */
  markDirty: (what: "view") => void;
  /** The empty background was dragged, on a canvas with this many cards. */
  panned: (cards: number) => void;
  select: (next: Set<string>) => void;
  change: (next: Doc) => void;
  startEdit: (id: string, field: Field) => void;
  zoomToCard: (id: string) => void;
  connect: MutableRefObject<ConnectApi | null>;
}) {
  const [gesturing, setGesturing] = useState<
    "" | "pan" | "drag" | "resize" | "box" | "link"
  >("");
  // What floats beside the selection steps out of the way for this, not for
  // `gesturing`: a press is not a drag. True once a pan, drag or resize has
  // really moved, at once for a link or a box selection, until the gesture ends.
  const [dragging, setDragging] = useState(false);
  // The press that made this selection is still down: it may become a drag, so
  // nothing comes out beside the selection until it is let go. (A press on a
  // card selected already is not one: it hides nothing.)
  const [selecting, setSelecting] = useState(false);
  const gesture = useRef<Gesture | null>(null);
  const [linkHint, setLinkHint] = useState<LinkHint | null>(null);
  const hintRef = useRef<LinkHint | null>(null);
  // Where a press on a text was last, for the double press that opens it.
  const lastDown = useRef<{ id: string; field: Field; at: number } | null>(
    null,
  );
  // The two presses of a double press on a face.
  const lastFace = useRef<{ id: string; at: number } | null>(null);

  // ---- pointer positions ----
  const point = (e: { clientX: number; clientY: number }): Pt => {
    const r = stage.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const world = (p: Pt): Pt => ({
    x: (p.x - view.current.x) / view.current.k,
    y: (p.y - view.current.y) / view.current.k,
  });
  const screenOf = (w: Pt): Pt => ({
    x: w.x * view.current.k + view.current.x,
    y: w.y * view.current.k + view.current.y,
  });

  // The wheel listener is native: React's is passive and could not stop the page.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      // A text being edited scrolls by itself.
      if (!e.ctrlKey && (e.target as Element).closest?.("textarea")) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const v = view.current;
      const intent = wheelIntent({
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        deltaMode: e.deltaMode,
        ctrl: e.ctrlKey,
      });
      if (intent.kind === "pan") {
        // A trackpad slide: the canvas follows the fingers.
        moveView({ x: v.x - intent.dx, y: v.y - intent.dy, k: v.k });
      } else if (isPinch(e.deltaY, e.deltaMode, e.ctrlKey) || gesture.current) {
        // A pinch follows the fingers at once, and so does a wheel step in the
        // middle of a drag (the dragged thing is held to the pointer).
        moveView(
          zoomAround(
            v,
            v.k * intent.factor,
            e.clientX - r.left,
            e.clientY - r.top,
          ),
        );
      } else {
        // A wheel step glides: the target moves on from where the last one
        // was heading, with the point under the cursor staying under it.
        glideTo(
          pushZoom(
            v,
            glideBase(),
            intent.factor,
            e.clientX - r.left,
            e.clientY - r.top,
          ),
        );
      }
      // A gesture in progress follows the new view from its canvas-unit start.
      // A background pan dragged while sliding has no start to keep any more
      // (applying it would snap the slide back): it goes on from here.
      const g = gesture.current;
      if (g?.kind === "pan" && intent.kind === "pan") {
        const k = view.current.k;
        g.wx = (g.last.x - view.current.x) / k;
        g.wy = (g.last.y - view.current.y) / k;
      } else if (g) applyGesture(g, g.last);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [moveView, glideTo]);

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0 && e.button !== 1) return;
    const target = e.target as HTMLElement;
    const linker =
      e.button === 0 && !space.current
        ? target.closest("[data-link-handle]")
        : null;
    if (linker) {
      const id = linker.closest<HTMLElement>("[data-card]")?.dataset.card;
      if (!id || !connect.current?.begin(id)) return;
      stopGlide();
      const p = point(e);
      gesture.current = {
        kind: "link",
        sx: p.x,
        sy: p.y,
        last: p,
        moved: false,
        pointer: e.pointerId,
      };
      e.currentTarget.setPointerCapture(e.pointerId);
      setGesturing("link");
      setDragging(true);
      return;
    }
    if (target.closest("button, a, input, textarea, [data-nodrag]")) return;
    // Grabbing the canvas or a card stops a zoom glide where it is.
    stopGlide();
    const el = e.currentTarget;
    const p = point(e);
    const w = world(p);
    const pan = e.button === 1 || space.current;
    const handle = target.closest<HTMLElement>("[data-handle]");
    const cardEl = target.closest<HTMLElement>("[data-card]");
    let zoomOnRelease: string | undefined;
    if (cardEl && !pan && !handle && e.button === 0) {
      const now = performance.now();
      // 0.9.15: a second press on the same face, let go without a drag, brings
      // the card close enough to be read (the first press selected it as usual).
      if (cardEl.dataset.face && !e.shiftKey && !e.altKey) {
        const was = lastFace.current;
        if (
          was &&
          was.id === cardEl.dataset.card &&
          now - was.at < DOUBLE_CLICK_MS
        ) {
          lastFace.current = null;
          zoomOnRelease = was.id;
        } else lastFace.current = { id: cardEl.dataset.card!, at: now };
      }
      // A second press on the same text opens it for editing.
      const field = target.closest<HTMLElement>("[data-field]")?.dataset
        .field as Field | undefined;
      const last = lastDown.current;
      if (
        field &&
        !e.shiftKey &&
        last &&
        last.id === cardEl.dataset.card &&
        last.field === field &&
        now - last.at < DOUBLE_CLICK_MS
      ) {
        lastDown.current = null;
        e.preventDefault();
        startEdit(last.id, field);
        return;
      }
      lastDown.current = field
        ? { id: cardEl.dataset.card!, field, at: now }
        : null;
    }
    const origin = { sx: p.x, sy: p.y, last: p };
    let g: Gesture;
    if (pan) {
      g = {
        kind: "pan",
        ...origin,
        wx: w.x,
        wy: w.y,
        moved: false,
        clearOnClick: false,
      };
    } else if (handle && cardEl) {
      const card = live.current.doc.cards.find(
        (c) => c.id === cardEl.dataset.card,
      );
      if (!card) return;
      const start = { x: card.x, y: card.y, w: card.w, h: card.h };
      const corner = handle.dataset.handle as Corner;
      const at = cornerOf(start, corner);
      g = {
        kind: "resize",
        ...origin,
        id: card.id,
        corner,
        start,
        now: start,
        grab: { x: at.x - w.x, y: at.y - w.y },
        began: false,
        free: isGroupCard(card),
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
      if (sel !== live.current.selected) {
        select(sel);
        setSelecting(true);
      }
      const starts = new Map<string, Pt>();
      for (const c of live.current.doc.cards) {
        if (!sel.has(c.id)) continue;
        starts.set(c.id, { x: c.x, y: c.y });
        // Snapshot non-group cards whose centers are inside the group at drag start.
        if (isGroupCard(c)) {
          for (const m of membersOfGroup(live.current.doc.cards, c)) {
            if (!starts.has(m.id)) starts.set(m.id, { x: m.x, y: m.y });
          }
        }
      }
      g = {
        kind: "drag",
        ...origin,
        wx: w.x,
        wy: w.y,
        ids: [...starts.keys()],
        origin: starts,
        moved: false,
        dx: 0,
        dy: 0,
        alt: e.altKey,
        toggleOff,
        only,
        zoomTo: zoomOnRelease,
      };
    } else {
      const blank = resolveBlankPointerAction({
        pointerMode: pointerModeRef.current,
        shiftKey: e.shiftKey,
        spaceHeld: space.current,
        middleButton: e.button === 1,
      });
      if (blank.kind === "box") {
        g = {
          kind: "box",
          ...origin,
          wx: w.x,
          wy: w.y,
          base: blank.replaceSelection
            ? new Set()
            : new Set(live.current.selected),
          moved: false,
          clearOnClick: blank.replaceSelection,
        };
      } else {
        g = {
          kind: "pan",
          ...origin,
          wx: w.x,
          wy: w.y,
          moved: false,
          clearOnClick: true,
        };
      }
    }
    gesture.current = g;
    el.setPointerCapture(e.pointerId);
    setGesturing(g.kind);
    if (g.kind === "box") setDragging(true);
  }

  // An image dragged alone over a script or shot says what letting go with Alt
  // would make of it. Only a change of target or of Alt is a render: the drag
  // itself stays out of React.
  function showDropHint(g: Extract<Gesture, { kind: "drag" }>) {
    let next: LinkHint | null = null;
    const cards = hist.current.present.cards;
    const dragged =
      g.moved && g.ids.length === 1
        ? cards.find((c) => c.id === g.ids[0])
        : undefined;
    if (dragged) {
      const target = linkTarget(cards, dragged, world(g.last));
      const spec = target && linkBetween(dragged, target);
      if (target && spec)
        next = {
          id: target.id,
          role: spec.role,
          armed: g.alt,
          off: connect.current?.refusal(dragged.id, target.id),
        };
    }
    const was = hintRef.current;
    if (
      was?.id === next?.id &&
      was?.armed === next?.armed &&
      was?.off === next?.off
    )
      return;
    hintRef.current = next;
    setLinkHint(next);
  }
  const dropHintRef = useRef(showDropHint);
  dropHintRef.current = showDropHint;

  // Applies the pointer at p (stage pixels) to the gesture. Called for every
  // pointer move, and again after the wheel zoomed in the middle of it.
  function applyGesture(g: Gesture, p: Pt) {
    g.last = p;
    const k = view.current.k;
    const slow = Math.hypot(p.x - g.sx, p.y - g.sy) < DRAG_SLOP;
    if (g.kind === "pan") {
      if (!g.moved && slow) return;
      if (!g.moved) setDragging(true);
      g.moved = true;
      // The point that was grabbed stays under the pointer.
      view.current = { x: p.x - g.wx * k, y: p.y - g.wy * k, k };
      paintView(layer.current, stage.current, view.current);
      showView();
    } else if (g.kind === "drag") {
      if (!g.moved && slow) return;
      if (!g.moved) setDragging(true);
      g.moved = true;
      const w = world(p);
      // The whole group's offset is rounded once, so the cards keep their
      // distances and what is shown is what is saved.
      g.dx = Math.round(w.x - g.wx);
      g.dy = Math.round(w.y - g.wy);
      for (const id of g.ids) {
        const o = g.origin.get(id)!;
        const el = cardEls.current.get(id);
        if (el)
          el.style.transform = `translate(${o.x + g.dx}px, ${o.y + g.dy}px)`;
      }
      showDropHint(g);
    } else if (g.kind === "link") {
      if (!g.moved && slow) return;
      g.moved = true;
      // Over a bar lying on the canvas, or outside it, letting go does nothing:
      // no card lights up there.
      const r = stage.current!.getBoundingClientRect();
      const at = document.elementFromPoint(r.left + p.x, r.top + p.y);
      connect.current?.move(world(p), !!stage.current!.contains(at));
    } else if (g.kind === "resize") {
      if (!g.began && slow) return;
      if (!g.began) setDragging(true);
      g.began = true;
      const w = world(p);
      const targetPt = { x: w.x + g.grab.x, y: w.y + g.grab.y };
      g.now = g.free
        ? resizeGroupFromCorner(g.start, g.corner, targetPt)
        : resizeFromCorner(g.start, g.corner, targetPt, true);
      const el = cardEls.current.get(g.id);
      if (el) {
        el.style.transform = `translate(${g.now.x}px, ${g.now.y}px)`;
        el.style.width = `${g.now.w}px`;
        el.style.height = `${g.now.h}px`;
        // A text card scales its contents with its size.
        const base = Number(el.dataset.base);
        if (base) el.style.setProperty("--s", String(g.now.w / base));
      }
    } else if (g.kind === "box") {
      if (!g.moved && slow) return;
      g.moved = true;
      const from = screenOf({ x: g.wx, y: g.wy });
      const r = rectFrom(from, p);
      const b = boxEl.current;
      if (b) {
        b.hidden = r.w < DRAG_SLOP && r.h < DRAG_SLOP;
        b.style.transform = `translate(${r.x}px, ${r.y}px)`;
        b.style.width = `${r.w}px`;
        b.style.height = `${r.h}px`;
      }
      const wr = rectFrom({ x: g.wx, y: g.wy }, world(p));
      const hit = new Set(g.base);
      for (const c of live.current.doc.cards)
        if (intersects(c, wr)) hit.add(c.id);
      if (!same(hit, live.current.selected)) select(hit);
    }
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (g?.kind === "drag") g.alt = e.altKey;
    // A right press while a link is dragged (a chord: it comes as a move).
    if (g?.kind === "link" && e.buttons & 2) {
      cancelLink();
      swallowMenu();
      return;
    }
    if (g) applyGesture(g, point(e));
  }

  /** The link being dragged is given up: nothing is changed. */
  function cancelLink() {
    const g = gesture.current;
    if (g?.kind !== "link") return false;
    gesture.current = null;
    setGesturing("");
    setDragging(false);
    if (stage.current?.hasPointerCapture(g.pointer))
      stage.current.releasePointerCapture(g.pointer);
    connect.current?.cancel();
    return true;
  }
  const cancelRef = useRef(cancelLink);
  cancelRef.current = cancelLink;

  // The right press that cancelled a link opens no menu.
  function swallowMenu() {
    const eat = (e: Event) => {
      if (e.type === "contextmenu") {
        e.preventDefault();
        e.stopPropagation();
      }
      window.removeEventListener("contextmenu", eat, true);
      window.removeEventListener("pointerdown", eat, true);
    };
    window.addEventListener("contextmenu", eat, true);
    window.addEventListener("pointerdown", eat, true);
  }

  function endGesture(
    e: ReactPointerEvent<HTMLDivElement>,
    cancelled: boolean,
  ) {
    const g = gesture.current;
    if (!g) return;
    gesture.current = null;
    setGesturing("");
    setDragging(false);
    setSelecting(false);
    if (hintRef.current) {
      hintRef.current = null;
      setLinkHint(null);
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId);
    const d = hist.current.present;
    if (g.kind === "link") {
      // Let go over a bar that lies on the canvas, or outside it: nothing.
      const at = document.elementFromPoint(e.clientX, e.clientY);
      if (cancelled) connect.current?.cancel();
      else
        connect.current?.end(
          world(point(e)),
          g.moved,
          !!stage.current?.contains(at),
        );
    } else if (g.kind === "pan") {
      if (g.moved) {
        markDirty("view");
        // The first drag of the empty background, with a few cards about.
        if (g.clearOnClick && !cancelled) panned(d.cards.length);
      } else if (g.clearOnClick && !cancelled && live.current.selected.size)
        select(new Set());
    } else if (g.kind === "drag") {
      const putBack = () => {
        for (const id of g.ids) {
          const o = g.origin.get(id)!;
          const el = cardEls.current.get(id);
          if (el) el.style.transform = `translate(${o.x}px, ${o.y}px)`;
        }
      };
      // Let go with Alt held over a script or shot: an image that is alone is
      // linked to it (one step) and goes back to where it was.
      const dragged =
        g.ids.length === 1 ? d.cards.find((c) => c.id === g.ids[0]) : undefined;
      const target =
        g.moved && !cancelled && e.altKey && dragged
          ? linkTarget(d.cards, dragged, world(point(e)))
          : null;
      if (target && dragged) {
        putBack();
        connect.current?.link(dragged.id, target.id);
      } else if (g.moved && !cancelled && (g.dx !== 0 || g.dy !== 0)) {
        change({
          ...d,
          cards: d.cards.map((c) => {
            const o = g.origin.get(c.id);
            return o ? { ...c, x: o.x + g.dx, y: o.y + g.dy } : c;
          }),
        });
      } else if (g.moved) {
        putBack();
      } else if (!cancelled) {
        if (g.zoomTo) zoomToCard(g.zoomTo);
        if (g.toggleOff) {
          const next = new Set(live.current.selected);
          next.delete(g.toggleOff);
          select(next);
        } else if (g.only) select(new Set([g.only]));
      }
    } else if (g.kind === "resize") {
      const el = cardEls.current.get(g.id);
      // A click on a handle, or a drag that ended where it began, changes
      // nothing and is no step in the history.
      if (cancelled || !g.began || sameRect(g.now, g.start)) {
        if (el) {
          el.style.transform = `translate(${g.start.x}px, ${g.start.y}px)`;
          el.style.width = `${g.start.w}px`;
          el.style.height = `${g.start.h}px`;
          const base = Number(el.dataset.base);
          if (base) el.style.setProperty("--s", String(g.start.w / base));
        }
      } else {
        const r = g.now;
        change({
          ...d,
          cards: d.cards.map((c) =>
            c.id === g.id ? { ...c, x: r.x, y: r.y, w: r.w, h: r.h } : c,
          ),
        });
      }
    } else if (g.kind === "box") {
      if (boxEl.current) boxEl.current.hidden = true;
      if (
        !g.moved &&
        g.clearOnClick &&
        !cancelled &&
        live.current.selected.size
      )
        select(new Set());
    }
  }

  // (Registered after useCanvasKeyboard's key listeners: this hook is called
  // after it.)
  // Alt: an image let go over a script or shot with Alt held is linked to it.
  // The key does nothing else: on Windows, pressing and letting go of Alt
  // would move the focus to the window menu. The target lights up the moment
  // Alt goes down, and goes back when it comes up.
  useEffect(() => {
    const onAlt = (e: KeyboardEvent) => {
      if (e.key !== "Alt") return;
      const target = e.target as Element | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']"))
        return;
      e.preventDefault();
      const g = gesture.current;
      if (g?.kind === "drag") {
        g.alt = e.type === "keydown";
        dropHintRef.current(g);
      }
    };
    document.addEventListener("keydown", onAlt);
    document.addEventListener("keyup", onAlt);
    return () => {
      document.removeEventListener("keydown", onAlt);
      document.removeEventListener("keyup", onAlt);
    };
  }, []);

  // Esc gives up a link being dragged (and does nothing else); so does a window
  // that loses the pointer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && cancelRef.current()) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const onBlur = () => void cancelRef.current();
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  /** Where a pointer (or a drop) at these client pixels is, in canvas units. */
  const canvasPointAt = (e: { clientX: number; clientY: number }) =>
    world(point(e));

  /** A drag is under way now (`gesturing` is what the last render saw). */
  const isGesturing = () => gesture.current !== null;
  /** The cards being dragged (a 分组 with its members) or resized now. */
  const gestureCards = (): string[] => {
    const g = gesture.current;
    return g?.kind === "drag" ? g.ids : g?.kind === "resize" ? [g.id] : [];
  };

  return {
    gesturing,
    dragging,
    selecting,
    isGesturing,
    linkHint,
    onPointerDown,
    onPointerMove,
    endGesture,
    canvasPointAt,
    gestureCards,
  };
}
