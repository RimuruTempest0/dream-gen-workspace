// The keys of the canvas: the tool and view keys, selecting, editing, walking,
// moving and resizing cards, undo and redo, and Space held to pan. Paste is
// useCanvasClipboard's; Alt while dragging is the pointer's (useCanvasPointer).
import { useEffect, type MutableRefObject, type RefObject } from "react";
import {
  neighbourInDirection,
  scaleCard,
  type Direction,
  type View,
} from "./geometry";
import { amend, commit, type Doc, type History } from "./history";
import { hasOpenCanvasModal, typing, type CanvasWindows } from "./keyScope";
import { isMenuKey } from "./menu";
import { TOAST_CLASS } from "./useUndoToast";
import type { Field } from "./TextCards";
import { resolvePointerShortcut, type PointerMode } from "./toolbar";

const NUDGE_MERGE_MS = 700;
/** Keyboard resizing: one press makes the selected cards this much bigger. */
const KEY_SCALE = 1.1;

export function useCanvasKeyboard({
  root,
  opening,
  live,
  hist,
  view,
  nudged,
  focusRef,
  space,
  setPanMode,
  setPointerMode,
  apply,
  select,
  doUndo,
  doRedo,
  removeSelected,
  createGroup,
  copySelected,
  startEdit,
  focusCard,
  moveView,
  zoomIn,
  zoomOut,
  zoomReset,
  zoomFit,
  zoomToCard,
  openMenu,
}: {
  /** The editor: keys with the focus outside it are not the canvas's. */
  root: RefObject<HTMLElement | null>;
  /** A window is opening: the keys are no longer the cards'. */
  opening: MutableRefObject<boolean>;
  live: MutableRefObject<CanvasWindows & { doc: Doc; selected: Set<string> }>;
  hist: MutableRefObject<History>;
  view: MutableRefObject<View>;
  /** The last key step, so a run of the same one is one undo step. */
  nudged: MutableRefObject<{ at: number; key: string }>;
  /** The card the keyboard was last on. */
  focusRef: MutableRefObject<string>;
  /** Space is held: a drag pans. */
  space: MutableRefObject<boolean>;
  setPanMode: (on: boolean) => void;
  setPointerMode: (mode: PointerMode) => void;
  apply: (h: History) => void;
  select: (next: Set<string>) => void;
  doUndo: () => void;
  doRedo: () => void;
  removeSelected: () => void;
  createGroup: () => void;
  copySelected: () => void;
  startEdit: (id: string, field: Field) => void;
  focusCard: (id: string) => void;
  moveView: (next: View) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  zoomReset: () => void;
  zoomFit: () => void;
  zoomToCard: (id: string) => void;
  /** The Menu key or Shift + F10 (useCanvasMenu). */
  openMenu: (target: Element) => void;
}) {
  // Arrow keys move the selected cards; a run of presses is one undo step.
  function nudge(ids: Set<string>, dx: number, dy: number, by: number) {
    const d = hist.current.present;
    const next = {
      ...d,
      cards: d.cards.map((c) =>
        ids.has(c.id) ? { ...c, x: c.x + dx * by, y: c.y + dy * by } : c,
      ),
    };
    keyStep(`move:${[...ids].sort().join(",")}`, next);
  }
  // Ctrl + Shift + arrow: the selected cards bigger or smaller, about their centres.
  function resizeBy(ids: Set<string>, factor: number) {
    const d = hist.current.present;
    let any = false;
    const next = {
      ...d,
      cards: d.cards.map((c) => {
        if (!ids.has(c.id)) return c;
        const scaled = scaleCard(c, factor);
        if (scaled !== c) any = true;
        return scaled;
      }),
    };
    if (any) keyStep(`size:${[...ids].sort().join(",")}`, next);
  }
  // A run of the same key action is one step in the undo history.
  function keyStep(sig: string, next: Doc) {
    const n = nudged.current;
    const now = Date.now();
    if (n.key === sig && now - n.at < NUDGE_MERGE_MS) {
      apply(amend(hist.current, next));
    } else {
      apply(commit(hist.current, next));
    }
    nudged.current = { at: now, key: sig };
  }

  useEffect(() => {
    const mine = (e: KeyboardEvent) => {
      const target = e.target as Element | null;
      // While a window opens the focus is still on the button that opened it:
      // the keys are the window's, not the cards' behind it.
      if (opening.current || hasOpenCanvasModal(live.current)) return false;
      if (!target || typing(target)) return false;
      // From the toast with 撤销, only undo and redo.
      if (target.closest(`.${TOAST_CLASS}`))
        return (e.ctrlKey || e.metaKey) && /^[zy]$/i.test(e.key);
      return target === document.body || !!root.current?.contains(target);
    };
    const onDown = (e: KeyboardEvent) => {
      if (!mine(e)) return;
      const target = e.target as Element;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const nextPointerMode = resolvePointerShortcut({
        key,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        editing: false,
        modalOpen: false,
      });
      if (nextPointerMode) {
        e.preventDefault();
        setPointerMode(nextPointerMode);
        return;
      }
      if (isMenuKey(e)) {
        e.preventDefault();
        if (!e.repeat) openMenu(target);
        return;
      }
      const onCard = target.closest<HTMLElement>("[data-card]");
      if (key === "Enter" && onCard && !target.closest("button, a")) {
        // On a 文字稿 or 镜头 card Enter edits its text (Space selects it).
        const card = live.current.doc.cards.find(
          (c) => c.id === onCard.dataset.card,
        );
        if (card && card.kind !== "image") {
          e.preventDefault();
          // On a face (zoomed out) the card also comes close enough to be read.
          if (!e.repeat && onCard.dataset.face) zoomToCard(card.id);
          if (!e.repeat)
            startEdit(
              card.id,
              card.kind === "script"
                ? "text"
                : card.kind === "film" || card.kind === "group"
                  ? "title"
                  : "visual",
            );
          return;
        }
      }
      if (key === " " || (key === "Enter" && onCard)) {
        // On a button Space and Enter still press the button.
        if (target.closest("button, a")) return;
        e.preventDefault();
        if (onCard) {
          // On a card: select it, or take it out of the selection.
          if (e.repeat) return;
          const id = onCard.dataset.card!;
          const next = new Set(live.current.selected);
          if (!next.delete(id)) next.add(id);
          select(next);
        } else if (key === " " && !space.current) {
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
      } else if (
        mod &&
        key === "c" &&
        !e.shiftKey &&
        !e.altKey &&
        live.current.selected.size > 0
      ) {
        e.preventDefault();
        copySelected();
      } else if (mod && key === "g" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        createGroup();
      } else if (key.startsWith("Arrow") && !target.closest("button, a")) {
        const dir: Direction =
          key === "ArrowLeft"
            ? "left"
            : key === "ArrowRight"
              ? "right"
              : key === "ArrowUp"
                ? "up"
                : "down";
        const dx = dir === "left" ? -1 : dir === "right" ? 1 : 0;
        const dy = dir === "up" ? -1 : dir === "down" ? 1 : 0;
        const ids = live.current.selected;
        if (e.altKey) return;
        e.preventDefault();
        if (mod && e.shiftKey) {
          // Ctrl + Shift + arrow: the selected cards bigger (right, up) or smaller.
          if (ids.size) resizeBy(ids, dx - dy > 0 ? KEY_SCALE : 1 / KEY_SCALE);
        } else if (mod) {
          // Ctrl + arrow: the keyboard moves to the next card that way.
          const cards = live.current.doc.cards;
          const from =
            cards.find((c) => c.id === onCard?.dataset.card) ??
            cards.find((c) => c.id === focusRef.current) ??
            cards.find((c) => ids.has(c.id));
          const to = from
            ? neighbourInDirection(cards, from, dir)
            : (cards[0] ?? null);
          if (to) focusCard(to.id);
        } else if (ids.size) {
          nudge(ids, dx, dy, e.shiftKey ? 50 : 10);
        } else if (onCard) {
          // A card has the focus and nothing is selected: the arrows walk the cards.
          const from = live.current.doc.cards.find(
            (c) => c.id === onCard.dataset.card,
          );
          const to = from
            ? neighbourInDirection(live.current.doc.cards, from, dir)
            : null;
          if (to) focusCard(to.id);
        } else {
          const v = view.current;
          moveView({ ...v, x: v.x - dx * 80, y: v.y - dy * 80 });
        }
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
    createGroup,
    copySelected,
    removeSelected,
    select,
    zoomIn,
    zoomOut,
    zoomReset,
    zoomFit,
    moveView,
    focusCard,
    startEdit,
    zoomToCard,
  ]);
}
