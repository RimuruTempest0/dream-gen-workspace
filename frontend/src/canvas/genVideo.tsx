// 视频卡片 (0.9.18): what only this kind knows. The calls are not connected yet:
// planning says so, and nothing is sent.
import { useCallback, useEffect, useState } from "react";
import { Select } from "antd";
import { call, type CanvasVideoLine } from "../api";
import { useLineNames } from "../ui";
import { useI18n, t } from "../i18n";
import { GEN_MAX_SECONDS, GEN_MIN_SECONDS, genSlots, secondsOf } from "./gen";
import {
  useFitResult,
  type GenDriver,
  type GenModule,
  type GenOptionsProps,
} from "./genDriver";
import { RatioSelect } from "./GenOptions";
import { Player } from "./TextCards";

/** The card's video: nothing is loaded until it is asked to play. */
function Body({ result, active }: { result: string; active: boolean }) {
  const { t } = useI18n();
  const fit = useFitResult(result);
  const onVideo = useCallback(
    (video: HTMLVideoElement | null, ready: boolean) => {
      if (video && ready) fit(video.videoWidth, video.videoHeight);
    },
    [fit],
  );
  return (
    <Player
      src={`/media/clip/${encodeURIComponent(result)}`}
      play={t("canvas.make.playVideo")}
      label={t("canvas.make.videoPlayer")}
      tab={active ? 0 : -1}
      className="canvas-gen-video"
      buttonClass="canvas-gen-play"
      onVideoChange={onVideo}
    />
  );
}

/** The video model and resolution are the canvas's (生成设置), shown as words. */
function Line({ canvasID, saved }: { canvasID: string; saved: boolean }) {
  const { t } = useI18n();
  const named = useLineNames();
  const [line, setLine] = useState<CanvasVideoLine | null>(null);
  useEffect(() => {
    if (!saved) return;
    let alive = true;
    call<CanvasVideoLine>("ResolveCanvasVideoLine", canvasID).then(
      (l) => alive && setLine(l),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [canvasID, saved]);
  if (!line?.ready) return null;
  const words = t("canvas.make.line", {
    model: line.model || named(line.connectionName),
    resolution: line.resolution,
  });
  return (
    <span className="canvas-composer-line" title={words}>
      {words}
    </span>
  );
}

function Options({ card, canvasID, canvasRatio, saved, set }: GenOptionsProps) {
  const { t } = useI18n();
  if (card.kind !== "videogen") return null;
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
        aria-label={t("canvas.make.seconds")}
        popupMatchSelectWidth={false}
        value={secondsOf(card)}
        onChange={(seconds) => set({ seconds })}
        options={Array.from(
          { length: GEN_MAX_SECONDS - GEN_MIN_SECONDS + 1 },
          (_, i) => ({
            value: GEN_MIN_SECONDS + i,
            label: t("canvas.make.secondsOption", { n: GEN_MIN_SECONDS + i }),
          }),
        )}
      />
      <Line canvasID={canvasID} saved={saved} />
    </>
  );
}

const driver: GenDriver = {
  ...genSlots("videogen"),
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

export const videoGen: GenModule = {
  driver,
  Options,
  save: () => Promise.reject(new Error(t("canvas.make.notYet"))),
};
