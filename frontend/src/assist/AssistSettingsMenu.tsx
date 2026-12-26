// The panel's settings: which language model, which voice, and whether the
// assistant's words are read aloud.
import { useRef, useState } from "react";
import { Popover, Select, Switch, Tooltip } from "antd";
import { SlidersHorizontal } from "lucide-react";
import { useI18n } from "../i18n";

export type AssistSettingsMenuProps = {
  lines: { value: string; label: string }[];
  lineID: string;
  voice: string;
  speak: boolean;
  /** Why speech cannot be used ("": it can). */
  speakOff: string;
  disabled: boolean;
  onLine: (id: string) => void;
  onVoice: (voice: string) => void;
  onSpeak: (on: boolean) => void;
};

export function AssistSettingsMenu(props: AssistSettingsMenuProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const controls = () =>
    Array.from(
      box.current?.querySelectorAll<HTMLElement>(
        "input:not([disabled]), button:not([disabled])",
      ) ?? [],
    );
  const content = (
    <div
      ref={box}
      className="assist-settings"
      data-assist-ui
      tabIndex={-1}
      onKeyDown={(e) => {
        // An open list closes first.
        const listOpen = !!box.current?.querySelector(".ant-select-open");
        if (e.key === "Escape" && !listOpen) {
          close();
          return;
        }
        // The window lies at the end of the panel: Tab past either end comes
        // back to the button that opened it.
        const all = controls();
        if (
          e.key === "Tab" &&
          !listOpen &&
          e.target === (e.shiftKey ? all[0] : all[all.length - 1])
        ) {
          e.preventDefault();
          close();
        }
      }}
    >
      <label htmlFor="assist-set-line">{t("assist.settings.line")}</label>
      <Select
        id="assist-set-line"
        value={props.lineID}
        options={props.lines}
        onChange={props.onLine}
      />
      <label htmlFor="assist-set-voice">{t("assist.settings.voice")}</label>
      <Select
        id="assist-set-voice"
        value={props.voice}
        disabled={!!props.speakOff}
        options={[
          { value: "", label: t("assist.settings.voiceDefault") },
          { value: "stella", label: t("assist.settings.voiceFemale") },
          { value: "tide", label: t("assist.settings.voiceMale") },
        ]}
        onChange={props.onVoice}
      />
      <div className="assist-settings-speak">
        <label htmlFor="assist-set-speak">{t("assist.settings.speak")}</label>
        <Switch
          id="assist-set-speak"
          checked={props.speak && !props.speakOff}
          disabled={!!props.speakOff}
          onChange={props.onSpeak}
        />
      </div>
      {props.speakOff && <p className="assist-hint">{props.speakOff}</p>}
    </div>
  );
  return (
    <Popover
      trigger="click"
      placement="bottomRight"
      arrow={false}
      rootClassName="assist-pop"
      title={t("assist.settings")}
      content={content}
      open={open}
      onOpenChange={setOpen}
      afterOpenChange={(now) => {
        if (now) controls()[0]?.focus({ preventScroll: true });
      }}
    >
      <Tooltip title={open ? "" : t("assist.settings")}>
        <button
          ref={button}
          type="button"
          className="assist-icon"
          aria-label={t("assist.settings")}
          aria-haspopup="dialog"
          aria-expanded={open}
          disabled={props.disabled}
        >
          <SlidersHorizontal size={16} aria-hidden="true" />
        </button>
      </Tooltip>
    </Popover>
  );
}
