// 音频卡片 (0.9.18): what only this kind knows. The calls are not connected yet:
// planning says so, and nothing is sent. The player below is the plain one of the
// browser; its audio address is served by the step that makes the recordings.
import { Select } from "antd";
import { useI18n, t } from "../i18n";
import { GEN_VOICES, genSlots } from "./gen";
import type { GenDriver, GenModule, GenOptionsProps } from "./genDriver";

/** The card's recording. */
function Body({ result, active }: { result: string; active: boolean }) {
  const { t } = useI18n();
  return (
    <div
      className="canvas-gen-audio"
      data-nodrag
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
    >
      <audio
        src={`/media/audio/${encodeURIComponent(result)}`}
        controls
        preload="none"
        tabIndex={active ? 0 : -1}
        aria-label={t("canvas.make.audioPlayer")}
      />
    </div>
  );
}

function Options({ card, set }: GenOptionsProps) {
  const { t } = useI18n();
  if (card.kind !== "audiogen") return null;
  return (
    <Select
      size="small"
      className="canvas-composer-voice"
      aria-label={t("canvas.make.voice")}
      popupMatchSelectWidth={false}
      value={card.voice ?? ""}
      onChange={(voice: "" | "stella" | "tide") => set({ voice })}
      options={GEN_VOICES.map((v) => ({
        value: v,
        label: t(`canvas.make.voice.${v || "default"}`),
      }))}
    />
  );
}

const driver: GenDriver = {
  ...genSlots("audiogen"),
  plan: () =>
    Promise.resolve({
      ok: false,
      blocked: t("canvas.make.notYet"),
      summary: [],
      cost: "",
      token: "",
    }),
  start: () => Promise.reject(new Error(t("canvas.make.notYet"))),
  states: () => Promise.resolve([]),
  Body,
};

export const audioGen: GenModule = {
  driver,
  Options,
  save: () => Promise.reject(new Error(t("canvas.make.notYet"))),
};
