// The contents of a 文字稿 card and a 镜头 card (0.9.1). The card element itself
// (place, selection, keyboard focus) is CanvasCardView's; these draw what is
// inside it. Everything in a card is laid out at a fixed design width and the
// whole is scaled with the card (the CSS variable --s), so resizing a card
// scales its text like an image.
//
// Editing a field is a textarea that lives while the customer edits it. Every
// keystroke goes to the page (which keeps the document up to date, so a close
// in the middle of typing still saves it); the whole editing session is one
// undo step.
import {
  memo,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Button, Tag, Tooltip } from "antd";
import {
  CheckOutlined,
  EditOutlined,
  FileTextOutlined,
  LoadingOutlined,
  PictureOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import { durationText } from "../ui";
import { useI18n } from "../i18n";
import { fill } from "../i18n/fill";
import type {
  CanvasScriptCard,
  CanvasShotCard,
  CanvasSplit,
  ShotImageState,
} from "../api";
import { CanvasImage } from "./CanvasImage";
import type { Tier } from "./geometry";
import {
  IMAGES_PER_REQUEST,
  LOOK_MAX,
  SCRIPT_MAX,
  VISUAL_MAX,
  chosenOf,
} from "./script";

export type Field = "text" | "look" | "visual";

/** What a card can ask the page to do. Stable for the life of the page. */
export type CardOps = {
  startEdit: (id: string, field: Field) => void;
  change: (id: string, field: Field, value: string) => void;
  endEdit: (id: string, field: Field, escape: boolean) => void;
  split: (id: string) => void;
  drawScript: (id: string) => void;
  draw: (id: string, replaces?: string) => void;
  choose: (id: string, assetID: string) => void;
};

/** Seconds since an ISO time, counting up once a second (its own timer). */
function Elapsed({ since }: { since: string }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const at = Date.parse(since);
  return (
    <>{durationText(Math.max(0, Math.floor((now - (at || now)) / 1000)))}</>
  );
}

/**
 * One text field of a card: the text (clamped to a few lines) with an edit
 * button, or the textarea while it is being edited. Double-clicking the text or
 * pressing Enter on the card starts the edit too (the page handles those).
 */
function TextField({
  id,
  field,
  label,
  editLabel,
  value,
  max,
  editing,
  required,
  placeholder,
  active,
  ops,
  lines,
  hint,
  locked,
}: {
  id: string;
  field: Field;
  label: string;
  editLabel: string;
  value: string;
  max: number;
  editing: boolean;
  /** An empty text is not kept: the field goes back to what it was. */
  required?: boolean;
  placeholder?: string;
  active: boolean;
  ops: CardOps;
  lines: number;
  hint?: string;
  /** The text cannot be edited for now (its card is about to be replaced). */
  locked?: boolean;
}) {
  const [draft, setDraft] = useState(value);
  const box = useRef<HTMLTextAreaElement>(null);
  const was = useRef(false);
  // The draft starts from the stored text when editing starts.
  if (editing && !was.current) {
    was.current = true;
    if (draft !== value) setDraft(value);
  }
  if (!editing && was.current) was.current = false;
  useEffect(() => {
    if (!editing) return;
    const el = box.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, [editing]);
  const empty = required && !draft.trim();
  const onKey = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    // Typing is the field's: none of it reaches the canvas shortcuts. Escape
    // ends the edit and puts the keyboard back on the card.
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      ops.endEdit(id, field, true);
    }
  };
  const labelId = `${id}-${field}`;
  return (
    <section className={`doc-field doc-field-${field}`}>
      <div className="doc-label">
        <span id={labelId}>{label}</span>
        {hint && <span className="doc-hint">{hint}</span>}
        {!editing && (
          <Button
            type="text"
            size="small"
            className="doc-edit"
            icon={<EditOutlined aria-hidden="true" />}
            aria-label={editLabel}
            disabled={locked}
            tabIndex={active ? 0 : -1}
            onClick={() => ops.startEdit(id, field)}
          />
        )}
      </div>
      {editing ? (
        <>
          <textarea
            ref={box}
            className="doc-input"
            data-nodrag
            aria-labelledby={labelId}
            aria-invalid={empty || undefined}
            maxLength={max}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              // An empty required text is not written: it would not save.
              if (!(required && !e.target.value.trim()))
                ops.change(id, field, e.target.value);
            }}
            onBlur={() => ops.endEdit(id, field, false)}
            onKeyDown={onKey}
            onKeyUp={(e) => e.stopPropagation()}
          />
          {empty && (
            <span className="doc-warn" role="alert">
              {placeholder}
            </span>
          )}
        </>
      ) : (
        <div
          className={`doc-body${value ? "" : " is-empty"}`}
          data-field={field}
          style={{ WebkitLineClamp: lines }}
        >
          {value || placeholder}
        </div>
      )}
    </section>
  );
}

export type ScriptProps = {
  card: CanvasScriptCard;
  /** This card's own field being edited, if any. */
  editing: Field | null;
  /** The keyboard is on this card or it is selected: its buttons are in the Tab order. */
  active: boolean;
  split?: CanvasSplit;
  shotCount: number;
  stale: boolean;
  /** Some shot of this script can still be drawn (none is waiting for images, no split is running). */
  canDraw: boolean;
  ops: CardOps;
};

export const ScriptDoc = memo(function ScriptDoc({
  card,
  editing,
  active,
  split,
  shotCount,
  stale,
  canDraw,
  ops,
}: ScriptProps) {
  const { t } = useI18n();
  const text = card.text ?? "";
  const running = split?.state === "running";
  const tab = active ? 0 : -1;
  return (
    <div className="doc doc-script">
      <header className="doc-head">
        <span className="doc-kind">
          <FileTextOutlined aria-hidden="true" />
          {t("canvas.script.title")}
        </span>
        <span className="doc-count">
          {t("canvas.script.count", {
            count: String([...text].length),
            max: String(SCRIPT_MAX),
          })}
        </span>
      </header>
      <TextField
        id={card.id}
        field="text"
        label={t("canvas.script.title")}
        editLabel={t("canvas.script.edit")}
        value={text}
        max={SCRIPT_MAX}
        editing={editing === "text"}
        placeholder={t("canvas.script.placeholder")}
        active={active}
        ops={ops}
        lines={8}
      />
      <TextField
        id={card.id}
        field="look"
        label={t("canvas.script.look")}
        editLabel={t("canvas.script.lookEdit")}
        value={card.look ?? ""}
        max={LOOK_MAX}
        editing={editing === "look"}
        placeholder={t("canvas.script.lookEmpty")}
        active={active}
        ops={ops}
        lines={4}
      />
      <footer className="doc-foot">
        <div className="doc-status" data-nodrag>
          {running ? (
            <span className="doc-busy">
              <LoadingOutlined aria-hidden="true" />
              {fill(t("canvas.script.splitting"), {
                time: <Elapsed since={split!.startedAt} />,
              })}
            </span>
          ) : shotCount > 0 ? (
            <span>{t("canvas.script.shots", { count: shotCount })}</span>
          ) : null}
        </div>
        <div className="doc-actions">
          <Button
            size="small"
            type={shotCount === 0 || stale ? "primary" : "default"}
            disabled={running || !text.trim()}
            tabIndex={tab}
            onClick={() => ops.split(card.id)}
          >
            {t(stale ? "canvas.script.resplit" : "canvas.script.split")}
          </Button>
          <Button
            size="small"
            icon={<PictureOutlined aria-hidden="true" />}
            disabled={shotCount === 0 || !canDraw || running}
            tabIndex={tab}
            onClick={() => ops.drawScript(card.id)}
          >
            {t("canvas.script.drawAll")}
          </Button>
        </div>
      </footer>
    </div>
  );
});

export type ShotProps = {
  card: CanvasShotCard;
  editing: Field | null;
  active: boolean;
  stale: boolean;
  /** The state of this shot's image requests, by request id. */
  states: Map<string, ShotImageState>;
  /** The script of this shot is being split again: the shot is about to be replaced. */
  splitting: boolean;
  tier: Tier;
  /** The canvas's 画面比例, as "9:16". */
  ratio: string;
  ops: CardOps;
};

function ratioCss(ratio: string) {
  const [a, b] = ratio.split(":").map(Number);
  return a > 0 && b > 0 ? `${a} / ${b}` : "9 / 16";
}

export const ShotDoc = memo(function ShotDoc({
  card,
  editing,
  active,
  stale,
  splitting,
  states,
  tier,
  ratio,
  ops,
}: ShotProps) {
  const { t } = useI18n();
  const tab = active ? 0 : -1;
  const candidates = card.candidates ?? [];
  const chosen = chosenOf(card);
  const requests = (card.requests ?? []).map((id) => ({
    id,
    state: states.get(id),
  }));
  const waiting = requests.filter(
    (r) => !r.state || r.state.state === "waiting",
  );
  const failed = requests.filter((r) => r.state?.state === "failed");
  const missed = card.missed ?? 0;
  const image = tier === "thumb" ? "thumb" : "preview";
  const drawn = candidates.length > 0 || requests.length > 0 || missed > 0;
  return (
    <div className="doc doc-shot">
      <header className="doc-head">
        <span className="doc-kind">
          {t("canvas.shot.title", { n: card.order })}
        </span>
        <span className="doc-tags">
          <span className="doc-count">
            {t("canvas.shot.seconds", { n: card.seconds })}
          </span>
          {card.check && (
            <Tooltip title={t("canvas.shot.checkWhy")}>
              <Tag
                color="warning"
                className="doc-tag"
                title={t("canvas.shot.checkWhy")}
              >
                {t("canvas.shot.check")}
              </Tag>
            </Tooltip>
          )}
        </span>
      </header>
      {splitting ? (
        <p className="doc-stale" role="status">
          <WarningOutlined aria-hidden="true" />
          {t("canvas.shot.splitting")}
        </p>
      ) : (
        stale && (
          <p className="doc-stale">
            <WarningOutlined aria-hidden="true" />
            {t("canvas.shot.stale")}
          </p>
        )
      )}
      <section className="doc-field doc-field-narration">
        <div className="doc-label">
          <span>{t("canvas.shot.narration")}</span>
        </div>
        <div className="doc-body" style={{ WebkitLineClamp: 4 }}>
          {card.narration}
        </div>
      </section>
      <TextField
        id={card.id}
        field="visual"
        label={t("canvas.shot.visual")}
        editLabel={t("canvas.shot.visualEdit")}
        value={card.visual}
        max={VISUAL_MAX}
        editing={editing === "visual"}
        required
        placeholder={t("canvas.shot.visualEmpty")}
        active={active}
        ops={ops}
        lines={4}
        locked={splitting}
      />
      <section className="doc-field doc-field-images">
        <div className="doc-label">
          <span>
            {t("canvas.shot.candidates")}
            {candidates.length > 0 ? ` (${candidates.length})` : ""}
          </span>
        </div>
        <div
          className={
            "doc-thumbs" +
            (candidates.length > 2 ? " is-many" : "") +
            (candidates.length === 0 ? " is-none" : "") +
            (candidates.length > 1 ? " has-chosen" : "")
          }
          style={{ ["--ratio" as string]: ratioCss(ratio) }}
          data-nodrag
        >
          {candidates.map((id, i) => (
            <button
              key={id}
              type="button"
              className={`doc-thumb${id === chosen ? " is-chosen" : ""}`}
              aria-pressed={id === chosen}
              aria-label={
                t("canvas.shot.candidate", { n: i + 1 }) +
                (id === chosen ? `, ${t("canvas.shot.chosen")}` : "")
              }
              tabIndex={tab}
              disabled={splitting}
              onClick={() => ops.choose(card.id, id)}
            >
              <CanvasImage assetID={id} tier={image} />
              {id === chosen && (
                <span className="doc-chosen" aria-hidden="true">
                  <CheckOutlined />
                  <span className="doc-chosen-text">
                    {t("canvas.shot.chosen")}
                  </span>
                </span>
              )}
            </button>
          ))}
          {waiting.map((r) => (
            <div className="doc-thumb is-waiting" key={r.id}>
              <LoadingOutlined aria-hidden="true" />
              <span>
                {fill(t("canvas.shot.generating"), {
                  time: r.state?.startedAt ? (
                    <Elapsed since={r.state.startedAt} />
                  ) : (
                    durationText(0)
                  ),
                })}
              </span>
            </div>
          ))}
          {failed.map((r) => (
            <div className="doc-thumb is-failed" key={r.id}>
              <WarningOutlined aria-hidden="true" />
              <span className="doc-reason">
                {t("canvas.shot.failed", { reason: r.state?.error ?? "" })}
              </span>
              <Button
                size="small"
                tabIndex={tab}
                disabled={splitting}
                onClick={() => ops.draw(card.id, r.id)}
              >
                {t("canvas.shot.retry")}
              </Button>
            </div>
          ))}
          {missed > 0 && (
            <div className="doc-thumb is-failed is-missed">
              <WarningOutlined aria-hidden="true" />
              <span className="doc-reason">
                {t("canvas.shot.missed", { count: missed })}
              </span>
              <Button
                size="small"
                tabIndex={tab}
                disabled={splitting || waiting.length > 0}
                onClick={() => ops.draw(card.id)}
              >
                {t("canvas.shot.retry")}
              </Button>
            </div>
          )}
          {!drawn && (
            <div className="doc-thumb is-empty">
              <PictureOutlined aria-hidden="true" />
              <span>{t("canvas.shot.noCandidates")}</span>
            </div>
          )}
        </div>
      </section>
      <footer className="doc-foot">
        <Button
          size="small"
          type={drawn ? "default" : "primary"}
          disabled={waiting.length > 0 || splitting}
          tabIndex={tab}
          onClick={() => ops.draw(card.id)}
        >
          {drawn
            ? t("canvas.shot.drawMore", { count: IMAGES_PER_REQUEST })
            : t("canvas.shot.draw")}
        </Button>
      </footer>
    </div>
  );
});
