// 一键做成视频 (0.9.15): the words of the run's line on the card and on its zoomed-out
// face: where it is, where it stopped and why. Pure (no window), so the rules
// that decide what is told are tested as they are said.
import type { useI18n } from "../i18n";
import type { AutoStop, AutoView } from "./autopilot";

type Translate = ReturnType<typeof useI18n>["t"];
type Running = Extract<AutoView, { state: "running" }>;

/** The shot numbers as the card writes them ("3、5"). */
const list = (t: Translate, shots: number[] = []) =>
  shots.join(t("canvas.next.sep"));

/** Where it stopped and why, in the step's own words ("停在出图：镜头 3 出图失败"). */
export function autoStopText(
  t: Translate,
  stop: AutoStop,
  // 托管版: no video model of the customer's own to add or to look into.
  hosted = false,
): string {
  // "More shots than confirmed" is a stop of the split, even though the card has gone on to the pictures.
  const at = stop.why === "more" ? "split" : stop.at;
  const step = t(`canvas.step.name.${at === "split" ? "shots" : at}` as const);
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
    case "changed":
      why = t("canvas.auto.why.changed");
      break;
    case "paused":
      why = withError(t("canvas.auto.why.paused", { n: list(t, stop.shots) }));
      break;
    case "model":
      why =
        hosted && stop.model === "video"
          ? t("canvas.clips.hostedNoVideo")
          : t("canvas.auto.why.model", {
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
    case "unknown": {
      // Two groups, each told its own truth: the shots the program still asks about, and the
      // ones that are settled (and had automatic resends or not).
      const parts: string[] = [];
      if (stop.shots?.length) {
        const n = list(t, stop.shots);
        parts.push(
          (stop.resends ?? 0) > 0
            ? t("canvas.auto.why.unknown", { n, resends: stop.resends ?? 0 })
            : t(
                hosted
                  ? "canvas.auto.why.unknownNoResendHosted"
                  : "canvas.auto.why.unknownNoResend",
                { n },
              ),
        );
      }
      if (stop.checkingShots?.length)
        parts.push(
          t("canvas.auto.why.unknownChecking", {
            n: list(t, stop.checkingShots),
          }),
        );
      why = withError(parts.join(t("canvas.auto.why.and")));
      break;
    }
    case "download":
      why = withError(
        t("canvas.auto.why.downloadFailed", { n: list(t, stop.shots) }),
      );
      break;
    case "lost":
      why = t(
        stop.at !== "clips"
          ? "canvas.auto.why.lostImage"
          : hosted
            ? "canvas.auto.why.lostClipHosted"
            : "canvas.auto.why.lostClip",
        { n: list(t, stop.shots) },
      );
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

/** The words of the running line ("出图 3/4"): the same for the card and for anything else that shows where the run is. */
export function autoRunText(t: Translate, view: Running): string {
  const { at, counts } = view;
  return at === "split"
    ? t("canvas.auto.run.split")
    : at === "film"
      ? t("canvas.auto.run.film")
      : counts
        ? t(`canvas.auto.run.${at}` as const, {
            done: counts.done,
            total: counts.total,
          })
        : t(`canvas.auto.run.${at}Plain` as const);
}
