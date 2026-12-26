// 画布 (0.9.15): the simple face of a card while the canvas is zoomed out (see
// overview.ts). It fills the card's own rectangle and holds only real text and,
// where there is one, the card's pictures: no buttons and no fields (they could
// not be hit at this size), with one exception: while 一键做成视频 runs on a 文字稿
// card, its face has the button that stops it. The text is sized against the
// zoom in the style sheet (`.canvas-face`), so it stays about as big on screen as
// it is in a full card at 100%, and is cut with an ellipsis where the card has
// no more room.
import type { ReactNode } from "react";
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  ExclamationCircleOutlined,
  FileTextOutlined,
  LoadingOutlined,
  PauseCircleOutlined,
  PictureOutlined,
  PlaySquareOutlined,
  QuestionCircleOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import { useI18n } from "../i18n";
import { useHosted } from "../License";
import type { Tier } from "./geometry";
import { CanvasImage } from "./CanvasImage";
import { GenGlyph } from "./GenGlyph";
import type { Face, FaceNeed, FaceState } from "./overview";

/** The id of the line that says how to get in, which the card points to. */
export const faceHintID = (cardID: string) => `face-hint-${cardID}`;

/** How a card is doing, in words and an icon (never by colour alone). */
function State({ state }: { state: FaceState | null }) {
  const { t } = useI18n();
  if (!state) return null;
  const icon =
    state === "working" ? (
      <LoadingOutlined aria-hidden="true" />
    ) : state === "unknown" ? (
      <QuestionCircleOutlined aria-hidden="true" />
    ) : state === "failed" ? (
      <CloseCircleOutlined aria-hidden="true" />
    ) : state === "paused" ? (
      <PauseCircleOutlined aria-hidden="true" />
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

/** What stops a 文字稿 card's way, in the canvas's own words. */
function Need({ need }: { need: FaceNeed }) {
  const { t } = useI18n();
  const hosted = useHosted();
  const text =
    need.reason === "pick"
      ? t("canvas.overview.pick", {
          shots: need.shots.join(t("canvas.next.sep")) + (need.more ? "…" : ""),
        })
      : t(
          `canvas.overview.needModel.${hosted && need.model === "video" ? "videoHosted" : need.model}`,
        );
  return (
    <p className="canvas-face-need" data-face-need={need.reason}>
      <ExclamationCircleOutlined aria-hidden="true" />
      <span>{text}</span>
    </p>
  );
}

/** The marks of a 镜头: a pick to make, a text changed after the split, a shot to look at. */
function ShotNotes({
  pick,
  stale,
  check,
}: {
  pick: boolean;
  stale: boolean;
  check: boolean;
}) {
  const { t } = useI18n();
  if (!pick && !stale && !check) return null;
  return (
    <>
      {pick && (
        <span className="canvas-face-state is-pick" data-face-pick>
          <ExclamationCircleOutlined aria-hidden="true" />
          <span>{t("canvas.overview.toPick")}</span>
        </span>
      )}
      {stale && (
        <span className="canvas-face-state is-note" data-face-stale>
          <WarningOutlined aria-hidden="true" />
          <span>{t("canvas.overview.stale")}</span>
        </span>
      )}
      {check && (
        <span className="canvas-face-state is-note" data-face-check>
          <WarningOutlined aria-hidden="true" />
          <span>{t("canvas.shot.check")}</span>
        </span>
      )}
    </>
  );
}

export function CardOverview({
  face,
  tier,
  id,
  hint,
  active,
  onStop,
}: {
  face: Face;
  tier: Tier;
  /** The card's id: its hint is the one its accessible description points to. */
  id: string;
  /** Show the line that says how to get in (the card is hovered or the one selected). */
  hint: boolean;
  /** The card is selected or the one in the Tab order: its stop button can be reached. */
  active: boolean;
  /** Stops the run of 一键做成视频 (a script's face, while it runs). */
  onStop?: () => void;
}) {
  const { t } = useI18n();
  // Always in the page, for the card to point to; seen only while it matters
  // (not on every face at once).
  const hintLine = (
    <p className="canvas-face-hint" id={faceHintID(id)} hidden={!hint}>
      {t("canvas.overview.hint")}
    </p>
  );
  switch (face.kind) {
    case "gen": {
      const name = t(`canvas.make.name.${face.gen}`);
      return face.picture ? (
        <div className="canvas-face is-gen has-picture">
          <CanvasImage assetID={face.picture} tier={tier} />
          <div className="canvas-face-over">
            <div className="canvas-face-row">
              <span className="canvas-face-tag">{name}</span>
              <State state={face.state} />
            </div>
          </div>
          {hintLine}
        </div>
      ) : (
        <div className="canvas-face is-gen">
          <div className="canvas-face-body">
            <Kind icon={<GenGlyph kind={face.gen} />}>{name}</Kind>
            {face.head && <p className="canvas-face-sub">{face.head}</p>}
            <State state={face.state} />
          </div>
          {hintLine}
        </div>
      );
    }
    case "script": {
      const run = face.run;
      return (
        <div className="canvas-face is-script">
          <div className="canvas-face-body">
            <Kind icon={<FileTextOutlined aria-hidden="true" />}>
              {t("canvas.script.title")}
            </Kind>
            {run ? (
              <div
                className="canvas-face-run"
                data-face-run={run.state}
                role={run.state === "running" ? "status" : undefined}
              >
                {run.state === "running" ? (
                  <LoadingOutlined aria-hidden="true" />
                ) : (
                  <PauseCircleOutlined aria-hidden="true" />
                )}
                <span className="canvas-face-run-text" title={run.text}>
                  {run.text}
                </span>
                {run.state === "running" && onStop && (
                  <button
                    type="button"
                    className="canvas-face-stop"
                    data-nodrag
                    tabIndex={active ? 0 : -1}
                    onClick={(e) => {
                      // The button goes with the run: the keyboard stays on the card, not on the page.
                      const card =
                        e.currentTarget.closest<HTMLElement>(".canvas-card");
                      onStop();
                      card?.focus({ preventScroll: true });
                    }}
                  >
                    {t("canvas.overview.stop")}
                  </button>
                )}
              </div>
            ) : face.step ? (
              <p className="canvas-face-main" data-face-step={face.step.key}>
                {t("canvas.overview.step", {
                  n: String(face.step.n),
                  name: t(`canvas.step.name.${face.step.key}`),
                })}
              </p>
            ) : (
              face.allDone && (
                <p className="canvas-face-main is-done" data-face-step="done">
                  <CheckCircleOutlined aria-hidden="true" />
                  <span>{t("canvas.overview.allDone")}</span>
                </p>
              )
            )}
            {face.marks.length > 0 && (
              <div className="canvas-face-marks">
                {face.marks.map((m) => (
                  <State key={m} state={m} />
                ))}
              </div>
            )}
            {face.need && <Need need={face.need} />}
            {face.head && <p className="canvas-face-sub">{face.head}</p>}
          </div>
          {hintLine}
        </div>
      );
    }
    case "shot": {
      const notes = (
        <ShotNotes
          pick={face.pick.length > 0}
          stale={face.stale}
          check={face.check}
        />
      );
      if (face.pick.length > 0)
        // Pictures and none picked: all of them side by side, to see which to
        // pick (the pick is made on the full card).
        return (
          <div className="canvas-face is-shot has-picture has-pick">
            <div className="canvas-face-pick">
              {face.pick.map((a, i) => (
                <div className="canvas-face-pick-one" key={`${a}-${i}`}>
                  <CanvasImage assetID={a} tier={tier} />
                </div>
              ))}
            </div>
            <div className="canvas-face-over">
              <div className="canvas-face-row">
                <span className="canvas-face-tag">
                  {t("canvas.shot.title", { n: face.n })}
                </span>
                <State state={face.state} />
              </div>
              <div className="canvas-face-row">{notes}</div>
            </div>
            {hintLine}
          </div>
        );
      return face.picture ? (
        <div className="canvas-face is-shot has-picture">
          <CanvasImage assetID={face.picture} tier={tier} />
          <div className="canvas-face-over">
            <div className="canvas-face-row">
              <span className="canvas-face-tag">
                {t("canvas.shot.title", { n: face.n })}
              </span>
              <State state={face.state} />
            </div>
            <div className="canvas-face-row">{notes}</div>
          </div>
          {hintLine}
        </div>
      ) : (
        <div className="canvas-face is-shot">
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
            {(face.stale || face.check) && (
              <div className="canvas-face-marks">{notes}</div>
            )}
          </div>
          {hintLine}
        </div>
      );
    }
    case "film":
      return face.poster ? (
        <div className="canvas-face is-film has-picture">
          <CanvasImage assetID={face.poster} tier={tier} />
          <div className="canvas-face-over">
            <div className="canvas-face-row">
              <span className="canvas-face-tag">{t("canvas.film.title")}</span>
              <State state={face.state} />
            </div>
          </div>
          {hintLine}
        </div>
      ) : (
        <div className="canvas-face is-film">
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
          {hintLine}
        </div>
      );
    case "group":
      return (
        <div className="canvas-face is-group">
          <p
            className={"canvas-face-title" + (face.title ? "" : " is-untitled")}
          >
            {face.title || t("canvas.group.untitled")}
          </p>
          {hintLine}
        </div>
      );
  }
}
