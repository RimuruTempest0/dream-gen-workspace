// 画风预设 (0.9.15): the six picture styles of 人物与画风, so a beginner picks a
// style instead of having to describe one. (The file is not called
// LookPresets.tsx because on Windows that name is the same as lookPresets.ts, the
// rules, to the module resolver.)
//
// One button on the label line of 人物与画风 ("选画风", or the name of the style
// that is in the text) opens the six styles as buttons that stay pressed while
// their sentence is in the text. They are not a row in the step: the step has no
// room for one beside its words, the box, the 角色图 slot and the 下一步 line at the
// card's size in all five languages. A pick writes the sentence through the
// card's own change path (one undo step, like typing); which one is pressed, and
// what a pick does to the text, is lookPresets.ts's. Nothing here asks a model
// or costs anything.
import { useRef, useState, type KeyboardEvent } from "react";
import { Popover } from "antd";
import { BgColorsOutlined, DownOutlined } from "@ant-design/icons";
import { languages, textIn, useI18n } from "../i18n";
import type { CardOps } from "./TextCards";
import {
  LOOK_PRESETS,
  applyPreset,
  presetIn,
  type LookPreset,
  type PresetSentences,
} from "./lookPresets";

/** The sentence of every preset in every interface language (what is stored keeps its language). */
function sentencesInAllLanguages(): PresetSentences {
  return Object.fromEntries(
    languages.map((l) => [
      l.code,
      Object.fromEntries(
        LOOK_PRESETS.map((k) => [
          k,
          textIn(l.code, `canvas.lookPreset.text.${k}`),
        ]),
      ),
    ]),
  ) as PresetSentences;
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
  const sentences = sentencesInAllLanguages();
  const pressed = presetIn(look, sentences);
  const [open, setOpen] = useState(false);
  // The text a pick did not fit into: the line says so while the text is as it was.
  const [fullFor, setFullFor] = useState<string | null>(null);
  // What was just done, for a screen reader (the box itself is not read out).
  const [said, setSaid] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const full = fullFor !== null && fullFor === look;
  const pick = (key: LookPreset) => {
    const r = applyPreset(look, key, lang, sentences);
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
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  // The keys inside are the picker's own, never the canvas's.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      return;
    }
    if (e.key !== "Tab") return;
    const buttons = [...(pop.current?.querySelectorAll("button") ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    // Leaving at either end closes it and goes on from the button.
    if (e.shiftKey && at === 0) {
      e.preventDefault();
      close();
    } else if (!e.shiftKey && at === buttons.length - 1) {
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    }
  };
  const group = t("canvas.lookPreset.group");
  const label = pressed
    ? t(`canvas.lookPreset.name.${pressed}`)
    : t("canvas.lookPreset.pick");
  const content = (
    <div
      ref={pop}
      className="doc-look-pop"
      role="group"
      aria-label={group}
      data-nodrag
      data-look-presets
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={onKey}
    >
      <div className="doc-look-row">
        {LOOK_PRESETS.map((key) => (
          <button
            key={key}
            type="button"
            className="doc-look-chip"
            aria-pressed={key === pressed}
            title={t(`canvas.lookPreset.text.${key}`)}
            data-look-preset={key}
            onClick={() => pick(key)}
          >
            {t(`canvas.lookPreset.name.${key}`)}
          </button>
        ))}
      </div>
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
      <Popover
        open={open}
        onOpenChange={setOpen}
        trigger="click"
        placement="rightTop"
        arrow={false}
        destroyOnHidden
        content={content}
        // The keyboard goes into the styles when they open: the pressed one, or the first.
        afterOpenChange={(now) => {
          if (!now) return;
          const el =
            pop.current?.querySelector<HTMLButtonElement>(
              '[aria-pressed="true"]',
            ) ?? pop.current?.querySelector<HTMLButtonElement>("button");
          el?.focus({ preventScroll: true });
        }}
      >
        <button
          ref={trigger}
          type="button"
          className="doc-look-open"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={
            pressed
              ? `${t("canvas.lookPreset.pick")}: ${label}`
              : t("canvas.lookPreset.pick")
          }
          tabIndex={tab}
          data-nodrag
          data-look-open={pressed ?? "none"}
        >
          <BgColorsOutlined aria-hidden="true" />
          <span>{label}</span>
          <DownOutlined aria-hidden="true" />
        </button>
      </Popover>
      <span className="sr-only" role="status" aria-live="polite">
        {said}
      </span>
    </>
  );
}
