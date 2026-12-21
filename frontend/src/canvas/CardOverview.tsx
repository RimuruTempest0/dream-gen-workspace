// 画布 (0.9.15): the simple face of a card while the canvas is zoomed out (see
// overview.ts). It fills the card's own rectangle and holds only real text and,
// where there is one, the card's picture: no buttons and no fields (they could
// not be hit at this size). The text is sized against the zoom in the style
// sheet (`.canvas-face`), so it stays about as big on screen as it is in a full
// card at 100%, and is cut with an ellipsis where the card has no more room.
import type { ReactNode } from "react";
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  FileTextOutlined,
  LoadingOutlined,
  PictureOutlined,
  PlaySquareOutlined,
} from "@ant-design/icons";
import { useI18n } from "../i18n";
import type { Tier } from "./geometry";
import { CanvasImage } from "./CanvasImage";
import type { Face, FaceState } from "./overview";

/** How a card is doing, in words and an icon (never by colour alone). */
function State({ state }: { state: FaceState }) {
  const { t } = useI18n();
  if (!state) return null;
  const icon =
    state === "working" ? (
      <LoadingOutlined aria-hidden="true" />
    ) : state === "failed" ? (
      <CloseCircleOutlined aria-hidden="true" />
    ) : (
      <CheckCircleOutlined aria-hidden="true" />
    );
  return (
    <span className={`canvas-face-state is-${state}`} data-face-state={state}>
      {icon}
      <span>{t(`canvas.overview.state.${state}`)}</span>
    </span>
  );
}

function Kind({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <p className="canvas-face-kind">
      {icon}
      <span>{children}</span>
    </p>
  );
}

export function CardOverview({ face, tier }: { face: Face; tier: Tier }) {
  const { t } = useI18n();
  const hint = t("canvas.overview.hint");
  switch (face.kind) {
    case "script":
      return (
        <div className="canvas-face is-script" title={hint}>
          <div className="canvas-face-body">
            <Kind icon={<FileTextOutlined aria-hidden="true" />}>
              {t("canvas.overview.script")}
            </Kind>
            {face.step ? (
              <p className="canvas-face-main" data-face-step={face.step.key}>
                {t("canvas.overview.step", {
                  n: String(face.step.n),
                  name: t(`canvas.step.name.${face.step.key}`),
                })}
              </p>
            ) : (
              face.allDone && (
                <p className="canvas-face-main" data-face-step="done">
                  {t("canvas.overview.allDone")}
                </p>
              )
            )}
            <State state={face.state} />
            {face.head && <p className="canvas-face-sub">{face.head}</p>}
          </div>
        </div>
      );
    case "shot":
      return face.picture ? (
        <div className="canvas-face is-shot has-picture" title={hint}>
          <CanvasImage assetID={face.picture} tier={tier} />
          <div className="canvas-face-over">
            <span className="canvas-face-tag">
              {t("canvas.shot.title", { n: face.n })}
            </span>
            <State state={face.state} />
          </div>
        </div>
      ) : (
        <div className="canvas-face is-shot" title={hint}>
          <div className="canvas-face-body">
            <Kind icon={<PictureOutlined aria-hidden="true" />}>
              {t("canvas.shot.title", { n: face.n })}
            </Kind>
            <p className="canvas-face-sub">
              {face.candidates > 0
                ? t("canvas.overview.candidates", { n: face.candidates })
                : t("canvas.shot.noCandidates")}
            </p>
            <State state={face.state} />
          </div>
        </div>
      );
    case "film":
      return face.poster ? (
        <div className="canvas-face is-film has-picture" title={hint}>
          <CanvasImage assetID={face.poster} tier={tier} />
          <div className="canvas-face-over">
            <span className="canvas-face-tag">{t("canvas.film.title")}</span>
            <State state={face.state} />
          </div>
        </div>
      ) : (
        <div className="canvas-face is-film" title={hint}>
          <div className="canvas-face-body">
            <Kind icon={<PlaySquareOutlined aria-hidden="true" />}>
              {t("canvas.film.title")}
            </Kind>
            <p className="canvas-face-main" data-face-clips>
              {t("canvas.overview.clips", {
                done: String(face.withClip),
                total: String(face.total),
              })}
            </p>
            <State state={face.state} />
          </div>
        </div>
      );
    case "group":
      return (
        <div className="canvas-face is-group" title={hint}>
          <p
            className={"canvas-face-title" + (face.title ? "" : " is-untitled")}
          >
            {face.title || t("canvas.group.untitled")}
          </p>
        </div>
      );
  }
}
