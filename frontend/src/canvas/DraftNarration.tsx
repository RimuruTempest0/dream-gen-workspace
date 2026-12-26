// 帮我写旁白 (0.9.15): the button in the step 写旁白 of a 文字稿 card and the small
// window it opens. The customer says in a sentence what the video is about (or
// clicks an example), chooses how long, and the 语言模型 writes a narration. It is
// shown in the window, where it can be edited; the card is only changed when the
// customer presses 用这段旁白 (and, when the card has words already, agrees to
// replace them). The request is made in the program (DraftNarration) and can be
// cancelled; the rules of the window's state are draft.ts's.
//
// The button lives in the step's body, but the window is the card's (ScriptDoc
// mounts it): a step body closes when the way moves on, and the window, with a
// request in it, must not go with it. Its pointer and key events stop here, so a
// press or a key in it is never a press or a key on the canvas (no pan, no
// selection, no shortcut).
import {
  useEffect,
  useReducer,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type SyntheticEvent,
} from "react";
import { Link } from "react-router-dom";
import { Alert, Button, Input, Modal } from "antd";
import type { TextAreaRef } from "antd/es/input/TextArea";
import { BulbOutlined, LoadingOutlined } from "@ant-design/icons";
import { call, canvasErrorText } from "../api";
import { useActions } from "../ui";
import { useI18n } from "../i18n";
import { fill } from "../i18n/fill";
import { modelTabPath } from "../modelConnections";
import { SCRIPT_MAX } from "./script";
import { Elapsed } from "./TextCards";
import {
  DEFAULT_DRAFT_LENGTH,
  DRAFT_EXAMPLES,
  DRAFT_FORM,
  DRAFT_IDEA_MAX,
  DRAFT_LENGTHS,
  draftCountLanguage,
  draftReducer,
  draftSeconds,
  draftTarget,
  ideaOf,
  ideaProblem,
  narrationUsable,
  newDraftRequestID,
  readingSeconds,
  type DraftLength,
} from "./draft";

const stop = (e: SyntheticEvent) => e.stopPropagation();

/** What the program answers: the narration, and whether it was cut to fit a 文字稿. */
type DraftAnswer = { text: string; trimmed: boolean };

/**
 * What the step 写旁白 shows beside the count of its text: the button that opens
 * the window, or (with no 语言模型 to ask) the way to add one. While the script is
 * being split the button stays where it is (a keyboard can reach it) but does
 * nothing, and says why to a screen reader.
 */
export function DraftEntry({
  cardID,
  llm,
  busy,
  tab,
  buttonRef,
  onOpen,
}: {
  cardID: string;
  /** A 语言模型 can work (the card says where to add one when not). */
  llm: boolean;
  /** The card is being split: its words are not to change now. */
  busy: boolean;
  /** The tab index the card gives its buttons. */
  tab: number;
  buttonRef: Ref<HTMLButtonElement>;
  onOpen: () => void;
}) {
  const { t } = useI18n();
  if (!llm)
    return (
      <Link
        className="doc-draft-link"
        to={modelTabPath("llm")}
        tabIndex={tab}
        data-nodrag
        data-draft-model="llm"
      >
        {t("canvas.next.model.llm")}
      </Link>
    );
  const reason = `${cardID}-draft-reason`;
  return (
    <>
      <Button
        ref={buttonRef}
        size="small"
        className={`doc-draft-open${busy ? " is-busy" : ""}`}
        icon={<BulbOutlined aria-hidden="true" />}
        aria-disabled={busy || undefined}
        aria-describedby={busy ? reason : undefined}
        title={busy ? t("canvas.draft.busy") : undefined}
        tabIndex={tab}
        data-nodrag
        data-draft-open
        onClick={() => {
          if (!busy) onOpen();
        }}
      >
        {t("canvas.draft.open")}
      </Button>
      {busy && (
        <span className="sr-only" id={reason}>
          {t("canvas.draft.busy")}
        </span>
      )}
    </>
  );
}

/**
 * The window. `onApply` puts the narration on the card and says whether it
 * could (it cannot while the script is being split); `onClose(applied)` is the
 * page's cue to close it, and `afterClose` that it has closed.
 */
export function DraftWindow({
  open,
  canvasID,
  cardText,
  onApply,
  onClose,
  afterClose,
}: {
  open: boolean;
  canvasID: string;
  /** The words the card has now (a replacement is asked about first). */
  cardText: string;
  onApply: (text: string) => boolean;
  onClose: (applied: boolean) => void;
  afterClose: () => void;
}) {
  const { t } = useI18n();
  const actions = useActions();
  // Whether the window holds a narration the customer has not used (the form says).
  const unused = useRef(false);
  // Closing it throws such a narration away, which may have been paid for: ask once.
  const requestClose = () => {
    if (!unused.current) return onClose(false);
    actions.confirm(
      t("canvas.draft.discardTitle"),
      t("canvas.draft.discardBody"),
      async () => onClose(false),
      true,
      t("canvas.draft.discardOk"),
    );
  };
  return (
    // A window opened from a card still belongs to the card in React's tree:
    // this keeps what happens in it from reaching the canvas.
    <div
      style={{ display: "contents" }}
      data-nodrag
      onPointerDown={stop}
      onPointerMove={stop}
      onPointerUp={stop}
      onPointerCancel={stop}
      onPointerOver={stop}
      onMouseDown={stop}
      onClick={stop}
      onDoubleClick={stop}
      onKeyDown={stop}
      onKeyUp={stop}
    >
      <Modal
        rootClassName="canvas-dialog"
        open={open}
        title={t("canvas.draft.title")}
        onCancel={requestClose}
        footer={null}
        width={520}
        maskClosable={false}
        destroyOnHidden
        afterClose={afterClose}
      >
        <DraftForm
          canvasID={canvasID}
          cardText={cardText}
          unused={unused}
          onRequestClose={requestClose}
          onApply={onApply}
          onApplied={() => onClose(true)}
        />
      </Modal>
    </div>
  );
}

function DraftForm({
  canvasID,
  cardText,
  unused,
  onRequestClose,
  onApply,
  onApplied,
}: {
  canvasID: string;
  cardText: string;
  unused: { current: boolean };
  onRequestClose: () => void;
  onApply: (text: string) => boolean;
  onApplied: () => void;
}) {
  const { t, lang } = useI18n();
  const actions = useActions();
  const [idea, setIdea] = useState("");
  const [length, setLength] = useState<DraftLength>(DEFAULT_DRAFT_LENGTH);
  const [ideaMissing, setIdeaMissing] = useState(false);
  // The card refused the narration (its script is being split).
  const [refused, setRefused] = useState(false);
  const [state, dispatch] = useReducer(draftReducer, DRAFT_FORM);
  const live = useRef(state);
  live.current = state;
  const ideaBox = useRef<TextAreaRef>(null);
  const resultBox = useRef<TextAreaRef>(null);
  const writeButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLDivElement>(null);
  const waiting = state.kind === "waiting";
  unused.current =
    state.kind === "result" || (state.kind === "waiting" && !!state.prior);
  useEffect(
    () => () => {
      unused.current = false;
    },
    [unused],
  );

  // The window takes the keyboard when it has opened: the words come first.
  useEffect(() => {
    const id = window.setTimeout(() => {
      if (!form.current?.contains(document.activeElement))
        ideaBox.current?.focus();
    }, 150);
    return () => window.clearTimeout(id);
  }, []);
  // Closing the window stops a request that is still waited for.
  useEffect(
    () => () => {
      const s = live.current;
      if (s.kind === "waiting")
        call("CancelDraftNarration", s.id).catch(() => {});
    },
    [],
  );
  // The keyboard follows the window: to 取消 while waiting, to the narration when
  // it is there, and back to 写旁白 when a wait ended without one.
  const was = useRef(state.kind);
  useEffect(() => {
    const before = was.current;
    was.current = state.kind;
    if (state.kind === "waiting") cancelButton.current?.focus();
    else if (state.kind === "result" && before === "waiting")
      resultBox.current?.focus();
    else if (state.kind === "form" && before === "waiting")
      writeButton.current?.focus();
  }, [state.kind]);

  async function ask() {
    if (live.current.kind === "waiting") return;
    if (ideaProblem(idea)) {
      setIdeaMissing(true);
      ideaBox.current?.focus();
      return;
    }
    setIdeaMissing(false);
    setRefused(false);
    const id = newDraftRequestID();
    dispatch({ type: "start", id, at: Date.now() });
    try {
      const reply = await call<DraftAnswer>(
        "DraftNarration",
        canvasID,
        ideaOf(idea),
        length,
        id,
      );
      dispatch({
        type: "answer",
        id,
        text: reply.text,
        trimmed: !!reply.trimmed,
      });
    } catch (e) {
      dispatch({ type: "fail", id, error: canvasErrorText(e) });
    }
  }
  function giveUp() {
    const s = live.current;
    if (s.kind !== "waiting") return;
    call("CancelDraftNarration", s.id).catch(() => {});
    dispatch({ type: "cancel", id: s.id });
  }
  function use() {
    if (state.kind !== "result" || !narrationUsable(state.text)) return;
    const narration = state.text.trim();
    const put = () => {
      // The card can refuse (its script is being split): the window stays, and
      // says so, with the narration in it.
      if (onApply(narration)) onApplied();
      else setRefused(true);
    };
    if (cardText.trim())
      actions.confirm(
        t("canvas.draft.replaceTitle"),
        t("canvas.draft.replaceBody"),
        async () => put(),
        false,
        t("canvas.draft.replaceOk"),
      );
    else put();
  }
  /** Back to the idea: throws a narration away, so it is asked first. */
  function back() {
    actions.confirm(
      t("canvas.draft.discardTitle"),
      t("canvas.draft.discardBody"),
      async () => {
        setRefused(false);
        dispatch({ type: "back" });
      },
      true,
      t("canvas.draft.discardOk"),
    );
  }

  const target = draftTarget(length, draftCountLanguage(idea, lang));
  const problem = ideaProblem(idea);
  const result = state.kind === "result" ? state : null;

  return (
    <div className="draft-form" ref={form} data-draft-state={state.kind}>
      {/* What is happening, said once to a screen reader (the seconds are not). */}
      <div className="sr-only" role="status" aria-live="polite">
        {waiting
          ? t("canvas.draft.waiting")
          : result && !result.error
            ? t("canvas.draft.say.ready")
            : ""}
      </div>
      {result ? (
        <>
          {result.error && (
            <Alert
              type="error"
              showIcon
              message={result.error}
              data-draft-error
            />
          )}
          {refused && (
            <Alert
              type="warning"
              showIcon
              role="alert"
              message={t("canvas.draft.applyBusy")}
              data-draft-refused
            />
          )}
          <div>
            <label className="draft-label" htmlFor="draft-result">
              {t("canvas.draft.result")}
            </label>
            <Input.TextArea
              id="draft-result"
              ref={resultBox}
              value={result.text}
              autoSize={{ minRows: 6, maxRows: 10 }}
              maxLength={SCRIPT_MAX}
              aria-describedby="draft-result-note"
              data-draft-result
              onChange={(e) => {
                setRefused(false);
                dispatch({ type: "edit", text: e.target.value });
              }}
            />
            <p className="draft-note" id="draft-result-note">
              <span data-draft-read>
                {t("canvas.draft.readTime", {
                  seconds: readingSeconds(result.text),
                  asked: draftSeconds(length),
                })}
              </span>
              {" · "}
              {t("canvas.script.count", {
                count: [...result.text].length,
                max: SCRIPT_MAX,
              })}
            </p>
            {result.trimmed && (
              <p className="draft-note" data-draft-trimmed>
                {t("canvas.draft.trimmed")}
              </p>
            )}
            <p className="draft-note">{t("canvas.draft.resultNote")}</p>
          </div>
          <p className="draft-note" data-draft-again-note>
            {t("canvas.draft.againNote")}
          </p>
          <div className="draft-footer">
            <Button onClick={onRequestClose}>{t("canvas.draft.cancel")}</Button>
            <Button data-draft-back onClick={back}>
              {t("canvas.draft.back")}
            </Button>
            <Button
              data-draft-again
              data-assist-person
              onClick={() => void ask()}
            >
              {t("canvas.draft.again")}
            </Button>
            <Button
              type="primary"
              disabled={!narrationUsable(result.text)}
              data-draft-use
              onClick={use}
            >
              {t("canvas.draft.use")}
            </Button>
          </div>
        </>
      ) : (
        <>
          <fieldset className="draft-fields" disabled={waiting}>
            <div>
              <label className="draft-label" htmlFor="draft-idea">
                {t("canvas.draft.idea")}
              </label>
              <Input.TextArea
                id="draft-idea"
                ref={ideaBox}
                value={idea}
                rows={3}
                maxLength={DRAFT_IDEA_MAX}
                placeholder={t("canvas.draft.ideaPlaceholder")}
                aria-required="true"
                aria-invalid={ideaMissing && !!problem ? true : undefined}
                aria-describedby="draft-idea-note"
                onChange={(e) => {
                  setIdea(e.target.value);
                  setIdeaMissing(false);
                }}
              />
              <p className="draft-note" id="draft-idea-note">
                {ideaMissing && problem ? (
                  <span className="draft-warn" role="alert">
                    {t("canvas.draft.ideaEmpty")}
                  </span>
                ) : null}{" "}
                {t("canvas.script.count", {
                  count: [...idea].length,
                  max: DRAFT_IDEA_MAX,
                })}
              </p>
            </div>
            <div role="group" aria-labelledby="draft-examples-label">
              <div className="draft-label" id="draft-examples-label">
                {t("canvas.draft.examples")}
              </div>
              <div className="draft-chips">
                {DRAFT_EXAMPLES.map((n) => (
                  <Button
                    key={n}
                    size="small"
                    data-draft-example={n}
                    onClick={() => {
                      // Fills the box and nothing more: it is not sent.
                      setIdea(t(`canvas.draft.example.${n}`));
                      setIdeaMissing(false);
                      ideaBox.current?.focus();
                    }}
                  >
                    {t(`canvas.draft.example.${n}`)}
                  </Button>
                ))}
              </div>
            </div>
            <div role="group" aria-labelledby="draft-length-label">
              <div className="draft-label" id="draft-length-label">
                {t("canvas.draft.length")}
              </div>
              <div className="draft-chips">
                {DRAFT_LENGTHS.map((l) => (
                  <Button
                    key={l.key}
                    size="small"
                    type={length === l.key ? "primary" : "default"}
                    aria-pressed={length === l.key}
                    data-draft-length={l.key}
                    onClick={() => setLength(l.key)}
                  >
                    {t(`canvas.draft.length.${l.key}`)}
                  </Button>
                ))}
              </div>
              <p className="draft-note" data-draft-target>
                {t(
                  target.unit === "characters"
                    ? "canvas.draft.lengthChars"
                    : "canvas.draft.lengthWords",
                  { count: target.count },
                )}
              </p>
            </div>
          </fieldset>
          {state.kind === "form" && state.error && (
            <Alert
              type="error"
              showIcon
              message={state.error}
              data-draft-error
            />
          )}
          <p className="draft-note" data-draft-cost>
            {t("canvas.draft.cost")}
          </p>
          {state.kind === "waiting" ? (
            <div className="draft-footer draft-waiting" data-draft-waiting>
              <span className="draft-wait">
                <LoadingOutlined aria-hidden="true" />
                {waitText(
                  t("canvas.draft.waiting"),
                  t("canvas.draft.waited"),
                  state.at,
                )}
              </span>
              <Button ref={cancelButton} data-draft-cancel onClick={giveUp}>
                {t("canvas.draft.cancel")}
              </Button>
            </div>
          ) : (
            <div className="draft-footer">
              <Button onClick={onRequestClose}>
                {t("canvas.draft.cancel")}
              </Button>
              <Button
                ref={writeButton}
                type="primary"
                data-draft-write
                // A paid request of the language model: the person's press only.
                data-assist-person
                onClick={() => void ask()}
              >
                {t("canvas.draft.write")}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** "正在写……" and how long it has been: the seconds count up, there is no percentage. */
function waitText(waiting: string, waited: string, at: number): ReactNode {
  return (
    <>
      <span>{waiting}</span>
      <span className="draft-elapsed" data-draft-elapsed>
        {fill(waited, { time: <Elapsed since={new Date(at).toISOString()} /> })}
      </span>
    </>
  );
}
