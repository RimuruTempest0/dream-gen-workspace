// 画风预设 (0.9.15): the six picture styles of 人物与画风, so a beginner picks a
// style instead of having to describe one. (The file is not called
// LookPresets.tsx because on Windows that name is the same as lookPresets.ts, the
// rules, to the module resolver.)
//
// One button on the label line of 人物与画风 ("选画风", or the name of the style
// that is in the text) opens six styles as buttons that stay pressed while their
// sentence is in the text. They are not a row in the step: the step has no room
// for one beside its words, the box, the 角色图 slot and the 下一步 line at the
// card's size in all five languages. The panel is our own small dialog, drawn in
// the page of the canvas (so the canvas's keys for undo and redo reach it) but
// outside the scaled stage, beside the card and never over the box it writes
// into; it closes when the view moves. A pick writes the sentence through the
// card's own change path (one undo step, like typing); which one is pressed, and
// what a pick does to the text, is lookPresets.ts's. Nothing here asks a model
// or costs anything.
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { BgColorsOutlined, DownOutlined } from "@ant-design/icons";
import { useI18n } from "../i18n";
import type { CardOps } from "./TextCards";
import {
  LOOK_PRESETS,
  applyPreset,
  presetIn,
  sentenceFor,
  type LookPreset,
} from "./lookPresets";

const GAP = 6;
const MARGIN = 8;

type Pos = { left: number; top: number };

/**
 * Where the panel goes (window coordinates): above the button, else beside the
 * card, else under the button, the first place that is inside the window and
 * does not cover the box the sentence is written into.
 */
function placeOf(
  trigger: DOMRect,
  card: DOMRect | null,
  field: DOMRect | null,
  size: { w: number; h: number },
): Pos {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const clampX = (x: number) =>
    Math.max(MARGIN, Math.min(x, vw - size.w - MARGIN));
  const clampY = (y: number) =>
    Math.max(MARGIN, Math.min(y, vh - size.h - MARGIN));
  const options: Pos[] = [
    { left: clampX(trigger.left), top: trigger.top - size.h - GAP },
    ...(card
      ? [
          { left: card.right + GAP, top: clampY(trigger.top) },
          { left: card.left - size.w - GAP, top: clampY(trigger.top) },
        ]
      : []),
    { left: clampX(trigger.left), top: trigger.bottom + GAP },
  ];
  const fine = (p: Pos) =>
    p.top >= MARGIN &&
    p.left >= MARGIN &&
    p.top + size.h <= vh - MARGIN &&
    p.left + size.w <= vw - MARGIN &&
    !(
      field &&
      p.left < field.right &&
      p.left + size.w > field.left &&
      p.top < field.bottom &&
      p.top + size.h > field.top
    );
  return (
    options.find(fine) ?? { left: options[0].left, top: clampY(options[0].top) }
  );
}

export function LookPresetPicker({
  id,
  look,
  tab,
  ops,
}: {
  id: string;
  /** The card's 人物与画风 as it is now. */
  look: string;
  /** 0 while the card's buttons are in the Tab order, -1 otherwise. */
  tab: number;
  ops: CardOps;
}) {
  const { t, lang } = useI18n();
  const pressed = presetIn(look);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<Pos | null>(null);
  // The text a pick did not fit into: the line says so while the text is as it was.
  const [fullFor, setFullFor] = useState<string | null>(null);
  // What was just done, for a screen reader (the box itself is not read out).
  const [said, setSaid] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  const panelID = `look-pop-${useId()}`;
  const full = fullFor !== null && fullFor === look;
  const host = open
    ? (trigger.current?.closest<HTMLElement>(".canvas-editor") ?? document.body)
    : null;

  const pick = (key: LookPreset) => {
    const r = applyPreset(look, key, lang);
    if (r.kind === "unknown") return;
    if (r.kind === "full") {
      setFullFor(look);
      setSaid(t("canvas.lookPreset.full"));
      return;
    }
    setFullFor(null);
    const name = t(`canvas.lookPreset.name.${key}`);
    setSaid(
      t(
        key === pressed
          ? "canvas.lookPreset.removed"
          : "canvas.lookPreset.picked",
        { name },
      ),
    );
    // The box may be open: closing it first makes this pick an undo step of its
    // own instead of a part of the typing.
    ops.endEdit(id, "look", false);
    ops.change(id, "look", r.text);
  };
  const close = (back: boolean) => {
    setOpen(false);
    if (back) trigger.current?.focus({ preventScroll: true });
  };

  // Place it when it opens and whenever its size may have changed.
  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const el = pop.current;
    const btn = trigger.current;
    if (!el || !btn) return;
    const card = btn.closest(".canvas-card")?.getBoundingClientRect() ?? null;
    const field =
      btn
        .closest(".doc-field-look")
        ?.querySelector(".doc-body, .doc-input")
        ?.getBoundingClientRect() ?? null;
    setPos(
      placeOf(btn.getBoundingClientRect(), card, field, {
        w: el.offsetWidth,
        h: el.offsetHeight,
      }),
    );
  }, [open, full, lang, pressed]);

  // The keyboard goes into the styles when they open: the pressed one, or the first.
  useEffect(() => {
    if (!open) {
      focused.current = false;
      return;
    }
    if (!pos || focused.current) return;
    focused.current = true;
    (
      pop.current?.querySelector<HTMLElement>('[aria-pressed="true"]') ??
      pop.current?.querySelector<HTMLElement>("button")
    )?.focus({ preventScroll: true });
  }, [open, pos]);

  // While it is open: a press outside shuts it, Escape shuts it wherever the
  // keyboard is (and is not the canvas's Escape), and when the button moves (the
  // view was panned or zoomed, a card was moved) it shuts: it does not follow.
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      const el = e.target as Node;
      if (!pop.current?.contains(el) && !trigger.current?.contains(el))
        setOpen(false);
    };
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close(true);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    let from: DOMRect | null = null;
    let frame = 0;
    const watch = () => {
      const r = trigger.current?.getBoundingClientRect();
      if (!r) return setOpen(false);
      if (!from) from = r;
      else if (
        Math.abs(r.left - from.left) > 1 ||
        Math.abs(r.top - from.top) > 1 ||
        // The button's own width changes with the name of the style picked
        // (and its height with the zoom), which is not the view moving.
        Math.abs(r.height - from.height) > 1
      )
        return setOpen(false);
      frame = requestAnimationFrame(watch);
    };
    frame = requestAnimationFrame(watch);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
      cancelAnimationFrame(frame);
    };
  }, [open]);

  // The keys inside are the panel's own, never the canvas's (Delete must not
  // delete the card behind it), except undo and redo, which are the canvas's.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.ctrlKey || e.metaKey) && /^[zy]$/i.test(e.key)) return;
    e.stopPropagation();
    if (e.key !== "Tab") return;
    const buttons = [...(pop.current?.querySelectorAll("button") ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    // Leaving at either end closes it and goes on from the button.
    if (e.shiftKey && at === 0) {
      e.preventDefault();
      close(true);
    } else if (!e.shiftKey && at === buttons.length - 1) close(true);
  };
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  const group = t("canvas.lookPreset.group");
  const label = pressed
    ? t(`canvas.lookPreset.name.${pressed}`)
    : t("canvas.lookPreset.pick");
  const panel = (
    <div
      ref={pop}
      id={panelID}
      className="doc-look-pop"
      role="dialog"
      aria-label={group}
      style={
        pos
          ? { left: pos.left, top: pos.top }
          : { left: 0, top: 0, visibility: "hidden" }
      }
      data-nodrag
      data-look-presets
      onPointerDown={stop}
      onClick={stop}
      onDoubleClick={stop}
      onContextMenu={stop}
      onWheel={stop}
      onKeyDown={onKey}
    >
      <div className="doc-look-row">
        {LOOK_PRESETS.map((key) => (
          <button
            key={key}
            type="button"
            className="doc-look-chip"
            aria-pressed={key === pressed}
            title={sentenceFor(key, lang)}
            data-look-preset={key}
            onClick={() => pick(key)}
          >
            {t(`canvas.lookPreset.name.${key}`)}
          </button>
        ))}
      </div>
      <p className="doc-look-note" data-look-where>
        {t("canvas.lookPreset.where")}
      </p>
      <p className="doc-look-note" data-look-conflict>
        {t("canvas.lookPreset.conflict")}
      </p>
      <p
        className={`doc-look-note${full ? " is-full" : ""}`}
        data-look-note={full ? "full" : "note"}
      >
        {full ? t("canvas.lookPreset.full") : t("canvas.lookPreset.note")}
      </p>
    </div>
  );
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="doc-look-open"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelID : undefined}
        aria-label={
          pressed
            ? t("canvas.lookPreset.pickAria", { name: label })
            : t("canvas.lookPreset.pick")
        }
        tabIndex={tab}
        data-nodrag
        data-look-open={pressed ?? "none"}
        onClick={() => setOpen((v) => !v)}
      >
        <BgColorsOutlined aria-hidden="true" />
        <span>{label}</span>
        <DownOutlined aria-hidden="true" />
      </button>
      {host && createPortal(panel, host)}
      <span className="sr-only" role="status" aria-live="polite">
        {said}
      </span>
    </>
  );
}
