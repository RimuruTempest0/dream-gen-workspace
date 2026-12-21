// 一键做成视频 (0.9.15) on a 文字稿 card. Two small parts of the card's open step:
// the button (or, when a model it needs is missing, the way to that model) beside
// the step's own button, and, while it runs or after it stopped, one line of where
// it is or where it stopped and why, with 停下 or 继续一键做成视频. All it shows is
// what autoViewOf says (autopilot.ts); it keeps nothing of its own.
import { Link } from "react-router-dom";
import { Button } from "antd";
import { LoadingOutlined, WarningOutlined } from "@ant-design/icons";
import { useI18n } from "../i18n";
import { modelTabPath } from "../modelConnections";
import type { AutoStop, AutoView } from "./autopilot";

type Translate = ReturnType<typeof useI18n>["t"];

/** The shot numbers as the card writes them ("3、5"). */
const list = (t: Translate, shots: number[] = []) =>
  shots.join(t("canvas.next.sep"));

/** Where it stopped and why, in the step's own words ("停在出图：镜头 3 出图失败"). */
export function autoStopText(t: Translate, stop: AutoStop): string {
  const step = t(
    `canvas.step.name.${stop.at === "split" ? "shots" : stop.at}` as const,
  );
  const withError = (what: string) =>
    stop.error
      ? t("canvas.auto.why.withError", { what, error: stop.error })
      : what;
  let why: string;
  switch (stop.why) {
    case "user":
      why = t("canvas.auto.why.user");
      break;
    case "text":
      why = t("canvas.auto.why.text");
      break;
    case "gone":
      why = t("canvas.auto.why.gone");
      break;
    case "model":
      why = t("canvas.auto.why.model", {
        model: t(`canvas.auto.model.${stop.model ?? "llm"}` as const),
      });
      break;
    case "failed":
      why = withError(
        t(
          stop.at === "clips"
            ? "canvas.step.failed.clip"
            : "canvas.step.failed.image",
          { n: list(t, stop.shots) },
        ),
      );
      break;
    case "unknown":
      why = withError(t("canvas.auto.why.unknown", { n: list(t, stop.shots) }));
      break;
    case "lost":
      why = t("canvas.auto.why.lost", { n: list(t, stop.shots) });
      break;
    case "more":
      why = t("canvas.auto.why.more", {
        count: stop.count ?? 0,
        ceiling: stop.ceiling ?? 0,
      });
      break;
    case "refused":
      why = stop.error || t("canvas.auto.why.refused");
      break;
    case "split":
      why = withError(t("canvas.auto.why.split"));
      break;
    case "film":
      why = withError(t("canvas.auto.why.film"));
      break;
    case "ffmpeg":
      why = t("canvas.film.noFFmpeg");
      break;
    case "stuck":
      why = t("canvas.auto.why.stuck", { n: list(t, stop.shots) });
      break;
  }
  return t("canvas.auto.stopped", { step, why });
}

export function AutopilotBar({
  part,
  auto,
  scriptID,
  tab,
  onStart,
  onStop,
  linkShown = false,
}: {
  /** "button" goes beside the step's own button; "status" under the step's row. */
  part: "button" | "status";
  auto: AutoView;
  scriptID: string;
  tab: number;
  /** The way to the missing model is on the card already (the step's own button says the same). */
  linkShown?: boolean;
  onStart: (id: string) => void;
  onStop: (id: string) => void;
}) {
  const { t } = useI18n();
  const link = (model: "llm" | "image" | "video") => (
    <Link
      className="doc-main-link"
      to={modelTabPath(model)}
      tabIndex={tab}
      data-auto-model={model}
    >
      {t(`canvas.next.model.${model}` as const)}
    </Link>
  );
  if (part === "button") {
    if (auto.state !== "offer") return null;
    if (auto.missing) return linkShown ? null : link(auto.missing);
    return (
      <Button
        size="small"
        type="primary"
        tabIndex={tab}
        data-auto-start
        onClick={() => onStart(scriptID)}
      >
        {t("canvas.auto.start")}
      </Button>
    );
  }
  if (auto.state === "running") {
    const { at, counts } = auto;
    const line =
      at === "split"
        ? t("canvas.auto.run.split")
        : at === "film"
          ? t("canvas.auto.run.film")
          : counts
            ? t(`canvas.auto.run.${at}` as const, {
                done: counts.done,
                total: counts.total,
              })
            : t(`canvas.auto.run.${at}Plain` as const);
    return (
      <div className="doc-auto" data-auto-state="running" data-nodrag>
        <div className="doc-auto-row">
          <p
            className="doc-auto-line doc-busy"
            role="status"
            data-auto-run={at}
          >
            <LoadingOutlined aria-hidden="true" />
            {line}
          </p>
          <Button
            size="small"
            tabIndex={tab}
            data-auto-stop
            onClick={() => onStop(scriptID)}
          >
            {t("canvas.auto.stop")}
          </Button>
        </div>
        <p className="doc-auto-note">{t("canvas.auto.keepOpen")}</p>
      </div>
    );
  }
  if (auto.state === "stopped") {
    const calm = auto.stop.why === "user";
    const text = autoStopText(t, auto.stop);
    return (
      <div
        className="doc-auto"
        data-auto-state="stopped"
        data-auto-why={auto.stop.why}
        data-nodrag
      >
        <div className="doc-auto-row">
          <p
            className={`doc-auto-line${calm ? "" : " is-problem"}`}
            role="status"
            data-auto-stopped={auto.stop.at}
          >
            {!calm && <WarningOutlined aria-hidden="true" />}
            {/* The program's own words can be long: the card shows two lines of them (all of it is read, and is the hover text). */}
            <span className="doc-auto-text" title={text}>
              {text}
            </span>
          </p>
          {auto.missing ? (
            !linkShown && link(auto.missing)
          ) : (
            <Button
              size="small"
              type="primary"
              tabIndex={tab}
              data-auto-resume
              onClick={() => onStart(scriptID)}
            >
              {t("canvas.auto.resume")}
            </Button>
          )}
        </div>
      </div>
    );
  }
  return null;
}
