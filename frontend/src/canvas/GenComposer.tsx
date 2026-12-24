// The composer (0.9.18): under the one selected card that generates, in screen
// pixels so it reads at any zoom. What is linked in, the prompt (saved with the
// canvas; typing is one undo step), the options of the kind, what it would cost,
// and the send button. Sending only asks: the money is spent by the confirmation.
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Button, Input, Tooltip } from "antd";
import type { TextAreaRef } from "antd/es/input/TextArea";
import {
  ArrowUpOutlined,
  CloseOutlined,
  FileTextOutlined,
  PictureOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import { canvasErrorText } from "../api";
import { useI18n } from "../i18n";
import { mediaURL } from "../ui";
import {
  COMPOSER_MARGIN,
  COMPOSER_W,
  GEN_PROMPT_MAX,
  composerSpot,
  countOf,
  cutPrompt,
  genInputs,
  hasEmptyInput,
  isRunning,
  nothingToSend,
  promptLength,
  screenRect,
  sendKey,
  type CanvasGenCard,
  type GenInput,
} from "./gen";
import {
  useAssistChanges,
  type GenPatch,
  type GenPlan,
  type GenRequestState,
} from "./genDriver";
import { genModule } from "./genRegistry";
import { intersects, type Size, type View } from "./geometry";
import type { Doc } from "./history";

/** How long the card must rest before the program is asked what it would cost. */
const PLAN_QUIET_MS = 200;
/** The words of a linked 文字稿 shown in its tooltip. */
const TEXT_HEAD = 60;

export function GenComposer({
  card,
  no,
  doc,
  canvasID,
  canvasRatio,
  saved,
  lines,
  view,
  stage,
  hidden,
  states,
  focusWanted,
  onFocused,
  onPrompt,
  onPromptStart,
  onPromptEnd,
  onOptions,
  onUnlink,
  onAddRef,
  onSend,
  onLeave,
  say,
}: {
  card: CanvasGenCard;
  /** The card's number among its kind, as in its accessible name. */
  no: number;
  doc: Doc;
  canvasID: string;
  canvasRatio: string;
  /** The program holds the canvas as it is now: it may be asked about it. */
  saved: boolean;
  /** The canvas's 生成设置 as one string: a change asks for the cost again. */
  lines: string;
  view: View;
  stage: Size;
  /** A gesture or a moving view: out of sight, the keyboard stays. */
  hidden: boolean;
  states: ReadonlyMap<string, GenRequestState>;
  /** The card was just added, or Enter pressed on it: the prompt takes the keyboard. */
  focusWanted: boolean;
  onFocused: () => void;
  onPrompt: (value: string) => void;
  onPromptStart: () => void;
  onPromptEnd: () => void;
  onOptions: (patch: GenPatch) => void;
  onUnlink: (linkID: string) => void;
  onAddRef: () => void;
  onSend: () => Promise<unknown>;
  /** Escape: back to the card. */
  onLeave: () => void;
  say: (words: string) => void;
}) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const area = useRef<TextAreaRef>(null);
  const [height, setHeight] = useState(180);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => el.offsetHeight && setHeight(el.offsetHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const textarea = () => area.current?.resizableTextArea?.textArea ?? null;
  useEffect(() => {
    if (!focusWanted) return;
    const el = textarea();
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
    onFocused();
  }, [focusWanted]);
  // Gone (another card, no card): the text being typed is one finished step.
  const end = useRef(onPromptEnd);
  end.current = onPromptEnd;
  useEffect(() => () => end.current(), []);

  // The text in the box; the card's when that changed by itself (undo).
  const value = card.prompt ?? "";
  const [draft, setDraft] = useState(value);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setDraft(value);
  }
  const max = GEN_PROMPT_MAX[card.kind];

  const { pictures, texts } = genInputs(doc, card.id);
  const linked = pictures.length + texts.length > 0;

  // ---- "@": a linked picture is named in the prompt ----
  const [mention, setMention] = useState<{ at: number; row: number } | null>(
    null,
  );
  const insert = (n: number) => {
    const at = mention!.at;
    const next = cutPrompt(draft.slice(0, at) + n + draft.slice(at), max);
    setMention(null);
    setDraft(next);
    onPrompt(next);
    window.requestAnimationFrame(() => {
      const el = textarea();
      el?.focus({ preventScroll: true });
      el?.setSelectionRange(at + String(n).length, at + String(n).length);
    });
  };

  // ---- what it would cost ----
  const { driver, Options } = genModule(card.kind);
  const here = isRunning(card, states)
    ? t("canvas.make.why.busy")
    : nothingToSend(doc, card)
      ? t("canvas.make.why.empty")
      : hasEmptyInput(doc, card.id)
        ? t("canvas.make.why.emptyRef")
        : "";
  const key = sendKey(doc, card, lines);
  const [plan, setPlan] = useState<GenPlan | null>(null);
  const [sending, setSending] = useState(false);
  const assist = useAssistChanges();
  useEffect(() => {
    if (!saved || here) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      driver.plan(canvasID, card).then(
        (p) => alive && setPlan(p),
        (e) =>
          alive &&
          setPlan({
            ok: false,
            blocked: t("canvas.make.planFailed", {
              reason: canvasErrorText(e),
            }),
            summary: [],
            cost: "",
            token: "",
          }),
      );
    }, PLAN_QUIET_MS);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [key, saved, here, assist]);
  const reason = here || (plan && !plan.ok ? plan.blocked : "");
  const costLine = here ? "" : plan ? (plan.ok ? plan.cost : plan.blocked) : "";
  const sendLabel = t(`canvas.make.send.${card.kind}`, {
    count: countOf(card),
  });
  const send = () => {
    if (reason) return say(reason);
    if (sending) return;
    setSending(true);
    void onSend().finally(() => setSending(false));
  };

  // ---- where it is ----
  const rect = screenRect(card, view);
  const width = Math.max(
    0,
    Math.min(COMPOSER_W, stage.w - 2 * COMPOSER_MARGIN),
  );
  const spot = composerSpot(rect, stage, { w: width, h: height });
  // With its card off the window it goes too, out of the Tab order, unless the
  // keyboard is in it: then it stays, along the edge, where it can be seen.
  const [inside, setInside] = useState(false);
  const away =
    !inside &&
    !focusWanted &&
    !intersects(rect, { x: 0, y: 0, w: stage.w, h: stage.h });

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // Its keys are its own: Delete and the arrows are not the cards'. Undo and
    // redo from one of its buttons still reach the canvas.
    if (!((e.ctrlKey || e.metaKey) && /^[zy]$/i.test(e.key)))
      e.stopPropagation();
    if (e.key !== "Escape") return;
    // An open list of a select takes the Escape for itself.
    if ((e.target as Element).getAttribute("aria-expanded") === "true") return;
    e.preventDefault();
    e.stopPropagation();
    onLeave();
  };

  const textHead = (x: GenInput) =>
    [...x.text.trim()].slice(0, TEXT_HEAD).join("");
  const remove = (x: GenInput, label: string) => (
    <button
      type="button"
      className="canvas-ref-x"
      aria-label={label}
      onClick={() => {
        onUnlink(x.linkID);
        // The button goes with the reference: the keyboard stays in here.
        textarea()?.focus({ preventScroll: true });
      }}
    >
      <CloseOutlined aria-hidden="true" />
    </button>
  );
  const add = (
    <button
      type="button"
      className={linked ? "canvas-ref is-add" : "canvas-composer-addref"}
      aria-label={t("canvas.make.addRef")}
      aria-haspopup="dialog"
      title={t("canvas.make.addRef")}
      onClick={onAddRef}
    >
      <PlusOutlined aria-hidden="true" />
    </button>
  );

  return (
    <div
      ref={box}
      className={
        "canvas-composer" +
        (hidden || away ? " is-out-of-sight" : "") +
        (away ? " is-away" : "")
      }
      onFocus={() => setInside(true)}
      onBlur={(e) => {
        // (A window that lost the focus keeps its element.)
        const next = e.relatedTarget ?? document.activeElement;
        setInside(e.currentTarget.contains(next));
      }}
      data-composer={card.id}
      data-nodrag
      role="group"
      aria-label={t("canvas.make.composer", {
        name: t(`canvas.make.label.${card.kind}`, { n: no }),
      })}
      style={{ left: spot.x, top: spot.y, width }}
      onKeyDown={onKeyDown}
      onKeyUp={(e) => e.stopPropagation()}
      onPaste={(e) => e.stopPropagation()}
    >
      {linked && (
        <ul className="canvas-refs" aria-label={t("canvas.make.refs")}>
          {pictures.map((p) => (
            <li
              key={p.linkID}
              className="canvas-ref"
              data-ref="picture"
              title={
                p.assetID
                  ? t("canvas.make.refPicture", { n: p.n })
                  : t("canvas.make.refEmpty")
              }
            >
              {p.assetID ? (
                <img
                  src={mediaURL(p.assetID, "thumb")}
                  alt={t("canvas.make.refPicture", { n: p.n })}
                />
              ) : (
                <>
                  <PictureOutlined aria-hidden="true" />
                  <span className="sr-only">
                    {t("canvas.make.refPicture", { n: p.n })}
                    {" · "}
                    {t("canvas.make.refEmpty")}
                  </span>
                </>
              )}
              <span className="canvas-ref-n" aria-hidden="true">
                {p.n}
              </span>
              {remove(p, t("canvas.make.removeRef", { n: p.n }))}
            </li>
          ))}
          {texts.map((x) => (
            <li
              key={x.linkID}
              className={
                "canvas-ref is-text" + (x.text.trim() ? "" : " is-empty")
              }
              data-ref="text"
              title={textHead(x) || t("canvas.make.refEmpty")}
            >
              <FileTextOutlined aria-hidden="true" />
              <span className="sr-only">
                {t("canvas.make.refText", {
                  n: x.n,
                  head: textHead(x) || t("canvas.make.refEmpty"),
                })}
              </span>
              <span className="canvas-ref-n" aria-hidden="true">
                {x.n}
              </span>
              {remove(x, t("canvas.make.removeText", { n: x.n }))}
            </li>
          ))}
          <li>{add}</li>
        </ul>
      )}
      <Input.TextArea
        ref={area}
        className="canvas-composer-prompt"
        variant="borderless"
        autoSize={{ minRows: 3, maxRows: 8 }}
        value={draft}
        aria-label={t(`canvas.make.prompt.${card.kind}`)}
        aria-autocomplete={pictures.length ? "list" : undefined}
        aria-controls={mention ? `${card.id}-mention` : undefined}
        aria-activedescendant={
          mention ? `${card.id}-mention-${mention.row}` : undefined
        }
        placeholder={t(`canvas.make.placeholder.${card.kind}`)}
        onFocus={onPromptStart}
        onBlur={() => {
          setMention(null);
          onPromptEnd();
        }}
        onChange={(e) => {
          const next = cutPrompt(e.target.value, max);
          setDraft(next);
          onPrompt(next);
          const caret = e.target.selectionStart;
          setMention(
            pictures.length && next[caret - 1] === "@"
              ? { at: caret, row: 0 }
              : null,
          );
        }}
        onKeyDown={(e) => {
          if (!mention || e.nativeEvent.isComposing) return;
          const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
          if (step)
            setMention({
              ...mention,
              row: (mention.row + step + pictures.length) % pictures.length,
            });
          else if (e.key === "Enter" || e.key === "Tab")
            insert(pictures[mention.row].n);
          else if (e.key === "Escape") setMention(null);
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      />
      {mention && pictures.length > 0 && (
        <ul
          className="canvas-mention"
          id={`${card.id}-mention`}
          role="listbox"
          aria-label={t("canvas.make.mention")}
        >
          {pictures.map((p, i) => (
            <li
              key={p.linkID}
              id={`${card.id}-mention-${i}`}
              role="option"
              aria-selected={i === mention.row}
              // (Before the box loses the keyboard.)
              onMouseDown={(e) => {
                e.preventDefault();
                insert(p.n);
              }}
            >
              {p.assetID && <img src={mediaURL(p.assetID, "thumb")} alt="" />}
              <span>{t("canvas.make.refPicture", { n: p.n })}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="canvas-composer-foot">
        {!linked && add}
        <Options
          card={card}
          canvasID={canvasID}
          canvasRatio={canvasRatio}
          saved={saved}
          set={onOptions}
        />
        <span
          className={
            "canvas-composer-cost" +
            (costLine && plan && !plan.ok ? " is-blocked" : "")
          }
          data-gen-cost
        >
          {promptLength(draft) > max * 0.9 && (
            <span className="canvas-composer-count-left">
              {promptLength(draft)}/{max}
              {" · "}
            </span>
          )}
          {costLine}
        </span>
        <Tooltip title={reason || sendLabel}>
          <span>
            <Button
              type="primary"
              shape="circle"
              className="canvas-composer-send"
              icon={<ArrowUpOutlined aria-hidden="true" />}
              aria-label={sendLabel}
              aria-disabled={reason ? true : undefined}
              aria-describedby={reason ? `${card.id}-send-why` : undefined}
              loading={sending}
              onClick={send}
            />
          </span>
        </Tooltip>
        {reason && (
          <span id={`${card.id}-send-why`} className="sr-only">
            {reason}
          </span>
        )}
      </div>
    </div>
  );
}
