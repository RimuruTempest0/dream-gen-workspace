// The box at the foot of the panel: what is typed, the language model, the
// microphone with its level, reading aloud, and sending (停止 while a turn runs
// and nothing is typed).
import { forwardRef, useId, type ReactElement } from "react";
import { Input, Select, Tooltip } from "antd";
import type { TextAreaRef } from "antd/es/input/TextArea";
import { ArrowUp, Mic, MicOff, Square, Volume2, VolumeX } from "lucide-react";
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

/** How high each of the three level bars goes, of the loudest. */
const BARS = [0.65, 1, 0.8];

export type AssistComposerProps = {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  busy: boolean;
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
  onSpeak: () => void;
};

export const AssistComposer = forwardRef<TextAreaRef, AssistComposerProps>(
  function AssistComposer(props, ref) {
    const { t } = useI18n();
    const { value, busy, mic, speak, micOff, speakOff } = props;
    const typed = value.trim() !== "";
    const length = messageLength(value);
    // While a turn runs the one button stops it, until something is typed: then
    // it sends (which steers), and a stop of its own stands beside it.
    const stops = busy && !typed;
    const sendLabel = t(
      stops ? "assist.composer.stop" : "assist.composer.send",
    );
    // The reason only keeps it from being switched on: an open microphone can
    // always be closed.
    const micBlocked = mic ? "" : micOff;
    const micTip =
      micBlocked || t(mic ? "assist.composer.micOn" : "assist.composer.micOff");
    const micWhy = useId();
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
          placeholder={t(
            busy
              ? "assist.composer.placeholderRunning"
              : "assist.composer.placeholder",
          )}
          onChange={(e) => props.onChange(clampMessage(e.target.value))}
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
        <div className="assist-box-foot">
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
          <Tip title={micTip} off={micBlocked} id={micWhy}>
            <button
              type="button"
              className="assist-icon assist-mic"
              aria-label={t("assist.composer.mic")}
              aria-pressed={mic}
              aria-disabled={micBlocked ? true : undefined}
              aria-describedby={micBlocked ? micWhy : undefined}
              onClick={() => {
                if (!micBlocked) props.onMic();
              }}
            >
              {/* Left of the icon, so that the icon stays under the press. */}
              {mic && (
                <span className="assist-levels" aria-hidden="true">
                  {BARS.map((top, i) => (
                    <i
                      key={i}
                      style={{
                        transform: `scaleY(${(3 + Math.round(props.micLevel * top * 11)) / 14})`,
                      }}
                    />
                  ))}
                </span>
              )}
              {mic ? (
                <Mic size={16} aria-hidden="true" />
              ) : (
                <MicOff size={16} aria-hidden="true" />
              )}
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
                <Volume2 size={16} aria-hidden="true" />
              ) : (
                <VolumeX size={16} aria-hidden="true" />
              )}
            </button>
          </Tip>
          <Tooltip title={sendLabel}>
            <button
              type="button"
              className="assist-send"
              data-assist-send={stops ? "stop" : "send"}
              aria-label={sendLabel}
              aria-disabled={stops || typed ? undefined : true}
              onClick={() => {
                if (stops) props.onStop();
                else if (typed) props.onSend();
              }}
            >
              {stops ? (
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
