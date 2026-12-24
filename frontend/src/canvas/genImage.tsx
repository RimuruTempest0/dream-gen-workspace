// 出图卡片 (0.9.18): what only this kind knows. The calls are not connected yet:
// planning says so, and nothing is sent.
import { Select } from "antd";
import { useI18n, t, type MessageKey } from "../i18n";
import { CanvasImage } from "./CanvasImage";
import { GEN_MAX_COUNT, GEN_RATIOS, countOf, genSlots } from "./gen";
import {
  useFitResult,
  type GenDriver,
  type GenModule,
  type GenOptionsProps,
} from "./genDriver";

/** The card's picture: the card takes its height from the picture's shape. */
function Body({ result }: { result: string }) {
  const fit = useFitResult(result);
  return <CanvasImage assetID={result} tier="preview" onSize={fit} />;
}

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

function Options({ card, canvasRatio, set }: GenOptionsProps) {
  const { t } = useI18n();
  if (card.kind !== "imagegen") return null;
  return (
    <>
      <RatioSelect
        value={card.ratio ?? ""}
        canvasRatio={canvasRatio}
        onChange={(ratio) => set({ ratio })}
      />
      <Select
        size="small"
        className="canvas-composer-count"
        aria-label={t("canvas.make.count")}
        popupMatchSelectWidth={false}
        value={countOf(card)}
        onChange={(count) => set({ count })}
        options={Array.from({ length: GEN_MAX_COUNT }, (_, i) => ({
          value: i + 1,
          label: t("canvas.make.countOption", { n: i + 1 }),
        }))}
      />
    </>
  );
}

const driver: GenDriver = {
  ...genSlots("imagegen"),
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

export const imageGen: GenModule = { driver, Options };
