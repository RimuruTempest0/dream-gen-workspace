// 一键做成视频 (0.9.15): the one confirmation. It says in plain words what will
// happen, in order, and what may be billed, with the numbers: the same numbers
// and the same sentences the three confirmations of the manual way say (the
// 出图 and 生成片段 plans come from the program), and the most they can come to
// where the shots are not known yet (before the split). Nothing in it is started
// by itself: the customer's 确认 is what starts the run.
import { Link } from "react-router-dom";
import { Modal } from "antd";
import { useI18n } from "../i18n";
import type { LicenseStatus } from "../licenseHelpers";
import { yuan } from "./script";
import { roundPerImage } from "./stepCard";
import {
  CLIP_MAX_SECONDS,
  CLIP_RESENDS,
  PICTURES_PER_SHOT,
  type AutoCounts,
  type AutoStop,
} from "./autopilot";

/** The 图片模型 the pictures come from (and how many shots have more 参考图 than fit). */
export type ConfirmImages = { name: string; ready: boolean; cut: number };

/** The 视频模型 the clips come from, with the seconds and the estimate as the clips confirmation says them. */
export type ConfirmClips = {
  name: string;
  model: string;
  resolution: string;
  hosted: boolean;
  /** The seconds in all (the most, before the split). */
  seconds: number;
  /** The estimate in yuan (null: hosted, or the line has no price). */
  estimate: number | null;
  priced: boolean;
  /** How often a result that cannot be learned is sent again; null: the program's number is not known yet. */
  resends: number | null;
};

export function AutoConfirm({
  counts,
  resume,
  images,
  clips,
  imageMs,
  license,
}: {
  counts: AutoCounts;
  /** The stop of the run this one goes on from (null: a first run). */
  resume: AutoStop | null;
  images: ConfirmImages | null;
  clips: ConfirmClips | null;
  imageMs: number | null;
  license: LicenseStatus | undefined;
}) {
  const { t } = useI18n();
  const per = PICTURES_PER_SHOT;
  const perImage = imageMs && imageMs > 0 ? roundPerImage(imageMs) : null;
  const trial = license?.mode === "trial" ? license : null;
  const licenseLink = (
    <Link to="/settings#license" onClick={() => Modal.destroyAll()}>
      {t("canvas.clips.trialActivateLink")}
    </Link>
  );
  // What a retry makes: something that failed is asked for again, as a new request.
  const retry =
    resume &&
    resume.at !== "film" &&
    ["failed", "unknown", "lost", "refused", "split"].includes(resume.why)
      ? resume.at
      : null;
  return (
    <div className="auto-confirm" data-auto-confirm>
      <p>
        {t(
          resume
            ? "canvas.auto.confirm.introResume"
            : "canvas.auto.confirm.intro",
        )}
      </p>
      <ol className="auto-confirm-steps">
        {counts.split && (
          <li data-auto-confirm-step="split">
            {counts.replace > 0
              ? t("canvas.auto.confirm.splitReplace", { count: counts.replace })
              : t("canvas.auto.confirm.split")}
          </li>
        )}
        {counts.images > 0 && images && (
          <li data-auto-confirm-step="images">
            {t(
              counts.atMost
                ? "canvas.auto.confirm.imagesAtMost"
                : "canvas.auto.confirm.images",
              { shots: counts.images, per, name: images.name },
            )}
            {perImage && (
              <>
                {" "}
                {t(
                  perImage.unit === "seconds"
                    ? "canvas.auto.confirm.perImageSeconds"
                    : "canvas.auto.confirm.perImageMinutes",
                  { n: perImage.n },
                )}
              </>
            )}{" "}
            {t("canvas.auto.confirm.imagesBill")}
            {images.cut > 0 && (
              <> {t("canvas.images.confirmCut", { count: images.cut })}</>
            )}
          </li>
        )}
        {counts.clips > 0 && clips && (
          <li data-auto-confirm-step="clips">
            {t(
              counts.atMost
                ? "canvas.auto.confirm.clipsAtMost"
                : "canvas.auto.confirm.clips",
              {
                count: counts.clips,
                max: CLIP_MAX_SECONDS,
                seconds: clips.seconds,
                name: clips.name,
                model: clips.model,
                resolution: clips.resolution,
              },
            )}
            {!clips.hosted && (
              <>
                {" "}
                {clips.estimate !== null
                  ? t(
                      counts.atMost
                        ? "canvas.auto.confirm.estimateAtMost"
                        : "canvas.clips.confirmEstimate",
                      { yuan: yuan(clips.estimate) },
                    )
                  : t(
                      counts.atMost
                        ? "canvas.auto.confirm.noPriceAtMost"
                        : "canvas.clips.confirmNoPrice",
                      { seconds: clips.seconds },
                    )}
              </>
            )}
            {trial && (
              <>
                {" "}
                {trial.videoTrialLimit === 0 ? (
                  <>
                    {t("canvas.clips.trialDisabled")} {licenseLink}
                  </>
                ) : counts.clips > trial.videoTrialRemaining ? (
                  <>
                    {t("canvas.clips.trialNotEnough", {
                      clips: counts.clips,
                      left: trial.videoTrialRemaining,
                    })}{" "}
                    {licenseLink}
                  </>
                ) : (
                  t("canvas.clips.trialQuota", {
                    clips: counts.clips,
                    left: trial.videoTrialRemaining,
                  })
                )}
              </>
            )}{" "}
            {t("canvas.clips.confirmResend", {
              n: clips.resends ?? CLIP_RESENDS,
            })}
          </li>
        )}
        <li data-auto-confirm-step="film">{t("canvas.auto.confirm.film")}</li>
      </ol>
      <p>{t("canvas.auto.confirm.picks")}</p>
      <p>{t("canvas.auto.confirm.stopping")}</p>
      <p>{t("canvas.auto.keepOpen")}</p>
      {retry && (
        <p data-auto-confirm-retry>
          {t("canvas.auto.confirm.retry", {
            what: t(`canvas.step.name.${retry === "split" ? "shots" : retry}`),
          })}
        </p>
      )}
    </div>
  );
}
