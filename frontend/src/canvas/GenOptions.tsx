// Option controls that more than one kind of card shows in its composer
// (0.9.18). The kinds' own files (genImage, genVideo, genAudio) do not import
// each other: what two of them need lives here.
import { Select } from "antd";
import { useI18n, type MessageKey } from "../i18n";
import { GEN_RATIOS } from "./gen";

/** 比例 of a picture or a video: the canvas's own, or one of the five. */
export function RatioSelect({
  value,
  canvasRatio,
  onChange,
}: {
  value: string;
  canvasRatio: string;
  onChange: (ratio: string) => void;
}) {
  const { t } = useI18n();
  return (
    <Select
      size="small"
      className="canvas-composer-ratio"
      aria-label={t("canvas.make.ratio")}
      popupMatchSelectWidth={false}
      value={value}
      onChange={onChange}
      options={[
        {
          value: "",
          label: t("canvas.make.ratioCanvas", { ratio: canvasRatio }),
        },
        ...GEN_RATIOS.map((r) => ({
          value: r as string,
          label: t(`canvas.ratio.${r.replace(":", "x")}` as MessageKey),
        })),
      ]}
    />
  );
}
