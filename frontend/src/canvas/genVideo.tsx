// 视频卡片 (0.9.18): what only this kind knows. The plan, the paid request and the
// states are the program's (internal/core/canvas_gencard_video.go); the request
// is a clip task like a shot's, so the queue, the resends of unknown results and
// the free download are the same. A finished video is played and saved here.
import { useCallback, useEffect, useState } from "react";
import { Select } from "antd";
import { call, type CanvasVideoLine, type ClipState } from "../api";
import { hostedLineName, useLineNames } from "../ui";
import { useI18n, t } from "../i18n";
import { GEN_MAX_SECONDS, GEN_MIN_SECONDS, genSlots, secondsOf } from "./gen";
import {
  useFitResult,
  type GenDriver,
  type GenModule,
  type GenOptionsProps,
  type GenPlan,
  type GenRequestState,
} from "./genDriver";
import { RatioSelect } from "./GenOptions";
import { safeExportFilename, yuan } from "./script";
import { Player } from "./TextCards";

/** What PlanCardClip says (core.CardClipPlan). */
type CardClipPlan = {
  line: CanvasVideoLine;
  seconds: number;
  ratio: string;
  refs: string[];
  texts: number;
  estimateYuan: number;
  priced: boolean;
  resends: number;
  trial: boolean;
  trialLeft: number;
  blocked: string;
  token: string;
};

/** The words of the prompt a saved file's name starts with. */
const NAME_HEAD = 24;

async function plan(canvasID: string, cardID: string): Promise<GenPlan> {
  const p = await call<CardClipPlan>("PlanCardClip", canvasID, cardID);
  if (p.blocked)
    return {
      ok: false,
      blocked: p.blocked,
      summary: [],
      cost: "",
      token: "",
    };
  const { line } = p;
  const summary = [
    t("genVideo.what", { seconds: p.seconds, ratio: p.ratio }),
    t("genVideo.line", {
      name: line.hosted
        ? hostedLineName({ name: line.connectionName, managed: "video-1" })
        : line.connectionName,
      model: line.model,
      resolution: line.resolution,
    }),
  ];
  if (p.refs.length) summary.push(t("genVideo.refs", { count: p.refs.length }));
  if (p.texts) summary.push(t("genVideo.texts", { count: p.texts }));
  summary.push(
    p.priced
      ? t("canvas.clips.confirmEstimate", { yuan: yuan(p.estimateYuan) })
      : t("genVideo.noPrice"),
  );
  if (p.trial)
    summary.push(t("canvas.clips.trialQuota", { clips: 1, left: p.trialLeft }));
  // A result that cannot be learned is asked for again by itself: said before.
  summary.push(t("canvas.clips.confirmResend", { n: p.resends }));
  return {
    ok: true,
    blocked: "",
    summary,
    cost: p.priced
      ? t("genVideo.cost", { yuan: yuan(p.estimateYuan) })
      : t("genVideo.costUnknown"),
    token: p.token,
  };
}

/** The words on a card whose video is being made. */
function stageWords(s: ClipState): string {
  // Given up on, and still asked about.
  if (s.state === "unknown") return t("genVideo.stage.lost");
  if (s.resends > 0) return t("genVideo.stage.resent", { n: s.resends });
  if (s.problem) return t("genVideo.stage.problem");
  switch (s.stage) {
    case "queued":
      return t("genVideo.stage.queued");
    case "sending":
      return t("genVideo.stage.sending");
    case "downloading":
      return t("genVideo.stage.downloading");
    default:
      return t("genVideo.stage.making");
  }
}

/**
 * A clip request as the card shows it. While the program still works on it or
 * asks about it (`watching`) it is waiting, whatever its last attempt said: the
 * video may still come, so the card is not sent again or deleted.
 */
function cardState(s: ClipState): GenRequestState {
  const results = s.clipIDs ?? (s.clipID ? [s.clipID] : []);
  const base = { requestID: s.requestID, startedAt: s.startedAt, results };
  if (s.watching || s.state === "waiting")
    return { ...base, state: "waiting", stage: stageWords(s) };
  if (s.state === "failed" && s.stage === "downloadFailed")
    return {
      ...base,
      state: "failed",
      error: s.error,
      recover: {
        label: t("genVideo.recover.label"),
        note: t("genVideo.recover.note"),
      },
    };
  return {
    ...base,
    state: s.state,
    error: s.error,
    mayBeCharged: s.state === "unknown" ? true : undefined,
  };
}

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
  plan: (canvasID, card) => plan(canvasID, card.id),
  start: (canvasID, card, requestID, planned) =>
    call("GenerateCardClip", canvasID, card.id, requestID, planned.token),
  states: async (ids) =>
    (await call<ClipState[]>("CanvasClipStates", ids)).map(cardState),
  // Free: the video was made, only saving it failed.
  recover: (_canvasID, _card, requestID) =>
    call("RetryClipDownload", requestID),
  Body,
};

export const videoGen: GenModule = {
  driver,
  Options,
  save: async (result, card) => {
    const words = card.kind === "videogen" ? (card.prompt ?? "") : "";
    const path = await call<string>(
      "ChooseClipPath",
      safeExportFilename(
        [...words.trim()].slice(0, NAME_HEAD).join(""),
        "mp4",
        t("genVideo.fileName"),
      ),
    );
    if (!path) return false;
    await call("ExportClipToPath", result, path);
    return true;
  },
};
