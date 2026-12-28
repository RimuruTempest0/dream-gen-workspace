// The box at the foot of the panel: what is typed, the language model, 语音对话
// (对话, with the level while it is on), reading aloud, and sending (停止 while a
// turn runs and nothing is typed, 继续 while it is paused and nothing is typed).
// An answer to the assistant's question is typed here too.
import {
  forwardRef,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from "react";
import { Input, Select, Tooltip } from "antd";
import type { TextAreaRef } from "antd/es/input/TextArea";
import {
  ArrowUp,
  AudioLines,
  Play,
  Square,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useI18n } from "../i18n";
import { ASSIST_LIMITS } from "./contract";
import { clampMessage, messageLength, sendsOnKey } from "./panelLogic";

/** A toggle with its tooltip. While it is off the reason also describes it and
 * comes with the keyboard's focus too. (The tooltip writes its own
 * aria-describedby on its child, so the button is wrapped.) */
function Tip({
  title,
  off,
  id,
  children,
}: {
  title: string;
  off: string;
  id: string;
  children: ReactElement;
}) {
  return (
    <Tooltip title={title} trigger={off ? ["hover", "focus"] : "hover"}>
      <span className="assist-tip">
        {children}
        {off && (
          <span id={id} className="sr-only">
            {off}
          </span>
        )}
      </span>
    </Tooltip>
  );
}

/** A press this soon after a button became 继续 was meant for what it was
 * before (停止 or 暂停, most of all): it sends no request. */
export const RESUME_GUARD_MS = 600;

/** For a button that changes what it does at a press: a key held on it does
 * that one thing, not the next one too. */
export function pressedOnce(e: KeyboardEvent) {
  if (e.repeat && e.key === "Enter") e.preventDefault();
}

/** How high each of the three level bars goes, of the loudest. */
const BARS = [0.65, 1, 0.8];

/** What the row needs beside the pill's word (assist.css): the model's name not
 * cut to a stub (88), 停止 (30, counted also while it is not there, so that the
 * first typed letter changes nothing), reading aloud (30), sending (34), the
 * pill without the word (41) and the gaps (16). */
const BESIDE_WORD = 88 + 30 + 30 + 34 + 41 + 16;

/** Whether the pill has room for its word; false: it is its icon alone. */
function useWordFits() {
  const row = useRef<HTMLDivElement>(null);
  const word = useRef<HTMLSpanElement>(null);
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => {
    const measure = () => {
      const width = row.current!.clientWidth;
      // (The word keeps its width while it is not shown.)
      const words = word.current!.querySelectorAll<HTMLElement>("[data-word]");
      const widest = Math.max(...[...words].map((w) => w.offsetWidth));
      // (A panel that is not laid out has no width to judge by.)
      if (width) setFits(width >= BESIDE_WORD + widest);
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(row.current!);
    // The words change with the language.
    for (const w of word.current!.querySelectorAll("[data-word]"))
      watch.observe(w);
    return () => watch.disconnect();
  }, []);
  return { row, word, fits };
}

export type AssistComposerProps = {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  busy: boolean;
  /** The turn is paused: with nothing typed the main button is 继续. */
  paused: boolean;
  onResume: () => void;
  /** The open question's purpose while the assistant waits for its answer
   * ("": it does not), and whether it offers options. */
  asking: "" | "ask" | "approve";
  options: boolean;
  lines: { value: string; label: string }[];
  lineID: string;
  onLine: (id: string) => void;
  mic: boolean;
  micLevel: number;
  /** Why the microphone cannot be used now ("": it can). */
  micOff: string;
  onMic: () => void;
  speak: boolean;
  /** Why reading aloud cannot be used ("": it can). */
  speakOff: string;
  /** A sound is playing: the button's loudspeaker gives way to moving bars. */
  reading: boolean;
  onSpeak: () => void;
  /** The person starts to write: the first letter into an empty box (also the
   * first of an input method), every paste, and any change made while a sound
   * is playing. */
  onTyping: () => void;
};

export const AssistComposer = forwardRef<TextAreaRef, AssistComposerProps>(
  function AssistComposer(props, ref) {
    const { t } = useI18n();
    const { value, busy, paused, asking, mic, speak, micOff, speakOff } = props;
    const typed = value.trim() !== "";
    const length = messageLength(value);
    // While a turn runs the one button stops it, until something is typed: then
    // it sends (which steers), and a stop of its own stands beside it. While it
    // is paused the button goes on with it, until something is typed.
    const resumes = paused && !typed;
    const stops = !resumes && busy && !typed;
    const does = resumes ? "resume" : stops ? "stop" : "send";
    const sendLabel = t(
      resumes
        ? "assist.resume"
        : stops
          ? "assist.composer.stop"
          : asking === "ask" && typed
            ? "assist.question.send"
            : "assist.composer.send",
    );
    const placeholder = t(
      paused
        ? "assist.composer.placeholderPaused"
        : asking === "approve"
          ? "assist.composer.placeholderApprove"
          : asking === "ask"
            ? props.options
              ? "assist.composer.placeholderChoose"
              : "assist.composer.placeholderAnswer"
            : busy
              ? "assist.composer.placeholderRunning"
              : "assist.composer.placeholder",
    );
    // With the typed words gone 发送 becomes 继续 too: this button, and only
    // this one, counts from then.
    const becameResume = useRef(-Infinity);
    useLayoutEffect(() => {
      if (resumes) becameResume.current = performance.now();
    }, [resumes]);
    // Said once for each start of writing (an emptied box starts anew), and at
    // each change while there is something to silence.
    const writing = useRef(false);
    useLayoutEffect(() => {
      if (!value) writing.current = false;
    }, [value]);
    const starts = () => {
      if (value || writing.current) return false;
      writing.current = true;
      props.onTyping();
      return true;
    };
    // The reason only keeps it from being switched on: an open microphone can
    // always be closed.
    const micBlocked = mic ? "" : micOff;
    const talkTip =
      micBlocked ||
      t(mic ? "assist.composer.talkStop" : "assist.composer.talkStart");
    const micWhy = useId();
    const { row, word, fits } = useWordFits();
    const speakWhy = useId();
    const speakTip =
      speakOff ||
      t(speak ? "assist.composer.speakOn" : "assist.composer.speakOff");
    return (
      <div className="assist-box">
        <Input.TextArea
          ref={ref}
          variant="borderless"
          className="assist-input"
          autoSize={{ minRows: 2, maxRows: 6 }}
          value={value}
          aria-label={t("assist.composer.label")}
          placeholder={placeholder}
          onChange={(e) => {
            const next = clampMessage(e.target.value);
            const told = !!next && starts();
            if (!next) writing.current = false;
            if (!told && props.reading) props.onTyping();
            props.onChange(next);
          }}
          onCompositionStart={starts}
          // (An input method given up with nothing written.)
          onCompositionEnd={(e) => {
            if (!e.currentTarget.value) writing.current = false;
          }}
          onPaste={(e) => {
            if (!e.clipboardData.getData("text")) return;
            writing.current = true;
            props.onTyping();
          }}
          onKeyDown={(e) => {
            if (
              !sendsOnKey({
                ...e,
                isComposing: e.nativeEvent.isComposing,
                keyCode: e.keyCode,
              })
            )
              return;
            e.preventDefault();
            if (typed) props.onSend();
          }}
        />
        {length > ASSIST_LIMITS.message - 200 && (
          <p className="assist-count">
            {t("assist.composer.count", {
              n: length,
              max: ASSIST_LIMITS.message,
            })}
          </p>
        )}
        <div ref={row} className="assist-box-foot">
          <Select
            variant="borderless"
            size="small"
            className="assist-line"
            aria-label={t("assist.settings.line")}
            value={props.lineID}
            options={props.lines}
            popupMatchSelectWidth={false}
            onChange={props.onLine}
          />
          {/* Before the others, which are then not pushed along when it comes
              with the first typed letter. */}
          {busy && typed && (
            <Tooltip title={t("assist.composer.stop")}>
              <button
                type="button"
                className="assist-icon assist-stop"
                aria-label={t("assist.composer.stop")}
                onClick={props.onStop}
              >
                <Square size={12} aria-hidden="true" />
              </button>
            </Tooltip>
          )}
          <Tip title={talkTip} off={micBlocked} id={micWhy}>
            <button
              type="button"
              className={
                "assist-icon assist-talk" + (fits ? "" : " is-icon-only")
              }
              aria-label={t("assist.composer.talk")}
              aria-pressed={mic}
              aria-disabled={micBlocked ? true : undefined}
              aria-describedby={micBlocked ? micWhy : undefined}
              onClick={() => {
                if (!micBlocked) props.onMic();
              }}
            >
              {/* Both faces lie in one place, the other one unseen: the pill is
                  as wide on as off, and nothing moves at the press. */}
              <span ref={word} className="assist-talk-faces">
                <span className={mic ? "is-other" : undefined}>
                  <AudioLines size={16} aria-hidden="true" />
                  <span data-word>{t("assist.composer.talkWord")}</span>
                </span>
                <span className={mic ? undefined : "is-other"}>
                  <span className="assist-levels" aria-hidden="true">
                    {mic &&
                      BARS.map((top, i) => (
                        <i
                          key={i}
                          style={{
                            transform: `scaleY(${(3 + Math.round(props.micLevel * top * 11)) / 14})`,
                          }}
                        />
                      ))}
                  </span>
                  <span data-word>{t("assist.composer.talkLive")}</span>
                </span>
              </span>
            </button>
          </Tip>
          <Tip title={speakTip} off={speakOff} id={speakWhy}>
            <button
              type="button"
              className="assist-icon assist-speak"
              aria-label={t("assist.composer.speak")}
              aria-pressed={speak && !speakOff}
              aria-disabled={speakOff ? true : undefined}
              aria-describedby={speakOff ? speakWhy : undefined}
              onClick={() => {
                if (!speakOff) props.onSpeak();
              }}
            >
              {speak && !speakOff ? (
                props.reading ? (
                  <span className="assist-reading" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                ) : (
                  <Volume2 size={16} aria-hidden="true" />
                )
              ) : (
                <VolumeX size={16} aria-hidden="true" />
              )}
            </button>
          </Tip>
          <Tooltip title={sendLabel}>
            <button
              type="button"
              className="assist-send"
              data-assist-send={does}
              aria-label={sendLabel}
              aria-disabled={resumes || stops || typed ? undefined : true}
              onKeyDown={pressedOnce}
              onClick={() => {
                if (stops) props.onStop();
                else if (typed) props.onSend();
                else if (
                  resumes &&
                  performance.now() - becameResume.current >= RESUME_GUARD_MS
                )
                  props.onResume();
              }}
            >
              {resumes ? (
                <Play size={15} aria-hidden="true" />
              ) : stops ? (
                <Square size={13} aria-hidden="true" />
              ) : (
                <ArrowUp size={17} aria-hidden="true" />
              )}
            </button>
          </Tooltip>
        </div>
      </div>
    );
  },
);
