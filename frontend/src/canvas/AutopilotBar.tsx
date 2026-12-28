// 一键做成视频 (0.9.15) on a 文字稿 card. Two small parts of the card's open step:
// the button (or, when a model it needs is missing, the way to that model) beside
// the step's own button, and, while it runs or after it stopped, one line of where
// it is or where it stopped and why, with 停下 or 继续一键做成视频. All it shows is
// what autoViewOf says (autopilot.ts); it keeps nothing of its own.
import { useEffect, useId, useLayoutEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { Button } from "antd";
import { LoadingOutlined, WarningOutlined } from "@ant-design/icons";
import { useI18n } from "../i18n";
import { useHosted } from "../License";
import { modelTabPath } from "../modelConnections";
import type { AutoStop, AutoView } from "./autopilot";
import type { FaceRun } from "./overview";
import { ComponentNotice } from "./ComponentNotice";
import { noDownloadWords, type ComponentStatus } from "./component";
import { autoRunText, autoStopText } from "./autopilotText";

type Translate = ReturnType<typeof useI18n>["t"];

/**
 * The scripts whose keyboard goes to the next control of the bar: the button that
 * was pressed (the offer, 停下, 继续) is gone when the bar changes, and the
 * keyboard must not be lost with it. Only a press on the bar asks for it.
 */
const focusNext = new Set<string>();

/**
 * The keyboard goes to the bar's control (停下, 继续) when nothing has it: a dialog
 * that has just closed gives the focus back to the button it was opened from, and
 * that button is gone. Never takes it from anything that has it.
 */
export function focusAutoControl(cardID: string) {
  const now = document.activeElement;
  if (now && now !== document.body) return;
  document
    .querySelector<HTMLElement>(
      `[data-card="${CSS.escape(cardID)}"] :is([data-auto-stop], [data-auto-resume])`,
    )
    ?.focus({ preventScroll: true });
}

export { autoRunText, autoStopText } from "./autopilotText";

/** What the zoomed-out face of the card says of its run (nothing while there is none, or only the offer). */
export function faceRunOf(
  t: Translate,
  auto: AutoView | null | undefined,
  hosted: boolean,
): FaceRun | null {
  if (!auto || auto.state === "offer") return null;
  return auto.state === "running"
    ? { state: "running", text: autoRunText(t, auto) }
    : { state: "stopped", text: autoStopText(t, auto.stop, hosted) };
}

/**
 * The hosted edition without a video line: there is no model to add, so no link;
 * the sentence says so and whom to ask.
 */
export function NoVideoLine(props: {
  "data-next-main"?: "model";
  "data-next-model"?: "video";
  "data-auto-model"?: "video";
}) {
  const { t } = useI18n();
  return (
    <span className="doc-main-note" data-no-video-line {...props}>
      {t("canvas.clips.hostedNoVideo")}
    </span>
  );
}

/** 一键做成视频 was pressed with nothing to join the film with, and there is still
 * nothing: the bar says so in the place of its stopped line. */
export const lacksComponent = (
  auto: AutoView,
  component: ComponentStatus | undefined,
) =>
  auto.state !== "running" &&
  !!auto.needsComponent &&
  !!component &&
  !component.present;

export function AutopilotBar({
  part,
  auto,
  scriptID,
  tab,
  onStart,
  onStop,
  linkShown = false,
  quiet = false,
  lineID,
  component,
  onDownload,
  onCancel,
}: {
  /** "button" goes beside the step's own button; "status" under the step's row. */
  part: "button" | "status";
  auto: AutoView;
  scriptID: string;
  tab: number;
  /** The way to the missing model is on the card already (the step's own button says the same). */
  linkShown?: boolean;
  /**
   * The step has a button of its own to press: where the offer is only a way to
   * a missing model, that link is not filled, so the step's button stays the one.
   */
  quiet?: boolean;
  /** The id of the running line (the buttons that rest meanwhile point at it). */
  lineID?: string;
  onStart: (id: string) => void;
  onStop: (id: string) => void;
  /** The 成片组件, given while the view says it was asked for (`needsComponent`). */
  component?: ComponentStatus;
  onDownload?: () => void;
  onCancel?: () => void;
}) {
  const { t } = useI18n();
  const hosted = useHosted();
  const waitID = useId();
  // The control a press on the bar hands the keyboard to when the bar changes (see focusNext).
  const first = useRef<HTMLElement | null>(null);
  const shown = part === "status" && auto.state !== "offer";
  useEffect(() => {
    if (shown && focusNext.delete(scriptID))
      first.current?.focus({ preventScroll: true });
    // Once when the state shown here begins (a running line, a stopped one).
  }, [shown, auto.state, scriptID]);
  // The card is drawn anew when the step the way is at changes, and the bar with it: a
  // control that has the keyboard is not lost with it (the next bar takes it on).
  useLayoutEffect(
    () => () => {
      if (first.current && document.activeElement === first.current)
        focusNext.add(scriptID);
    },
    [scriptID],
  );
  const start = () => {
    focusNext.add(scriptID);
    onStart(scriptID);
  };
  const link = (model: "llm" | "image" | "video", calm = false) =>
    hosted && model === "video" ? (
      <NoVideoLine data-auto-model={model} />
    ) : (
      <Link
        className={calm ? "doc-main-link is-quiet" : "doc-main-link"}
        to={modelTabPath(model)}
        tabIndex={tab}
        data-auto-model={model}
      >
        {t(`canvas.next.model.${model}` as const)}
      </Link>
    );
  // Pressed with nothing to join the film with: the card says so, and offers it.
  const lacking = lacksComponent(auto, component);
  if (part === "button") {
    if (auto.state !== "offer") return null;
    if (auto.missing) return linkShown ? null : link(auto.missing, quiet);
    return (
      <Button
        size="small"
        // While the component is wanted, its download is the main button.
        type={lacking && component?.offer ? "default" : "primary"}
        tabIndex={tab}
        data-auto-start
        onClick={start}
      >
        {t("canvas.auto.start")}
      </Button>
    );
  }
  if (lacking && component) {
    const words = noDownloadWords(component.from);
    return (
      <div className="doc-auto" data-auto-state="component" data-nodrag>
        <ComponentNotice
          status={component}
          words={t(component.offer ? "component.auto.missing" : words.auto)}
          tab={tab}
          onDownload={() => onDownload?.()}
          onCancel={() => onCancel?.()}
          after={() =>
            document.querySelector<HTMLElement>(
              `[data-card="${CSS.escape(scriptID)}"] :is([data-auto-start], [data-auto-resume])`,
            )
          }
        />
      </div>
    );
  }
  if (auto.state === "offer" && auto.needsComponent && component?.present)
    return (
      <div className="doc-auto" data-auto-state="ready">
        <p className="doc-auto-line" role="status">
          {t("component.auto.ready")}
        </p>
      </div>
    );
  if (auto.state === "running") {
    const { at } = auto;
    const line = autoRunText(t, auto);
    return (
      <div className="doc-auto" data-auto-state="running" data-nodrag>
        <div className="doc-auto-row">
          {/* Not a live region: the step is announced when it changes, the counts are not read out. */}
          <p className="doc-auto-line doc-busy" id={lineID} data-auto-run={at}>
            <LoadingOutlined aria-hidden="true" />
            {line}
          </p>
          <Button
            ref={(el) => {
              first.current = el;
            }}
            size="small"
            tabIndex={tab}
            data-auto-stop
            onClick={() => {
              focusNext.add(scriptID);
              onStop(scriptID);
            }}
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
    const text = autoStopText(t, auto.stop, hosted);
    // A run stopped for want of the video line has said it in its own words.
    const said =
      hosted && auto.stop.why === "model" && auto.missing === "video";
    // Something of the step is still being made: sending it again would be billed twice, so 继续 waits for it.
    // (aria-disabled, not disabled: the keyboard still reaches it and reads why.)
    const waiting = auto.inFlight > 0;
    // Clips that are only being asked about (it can take a day) are told apart from clips being made.
    const asked = auto.stop.at === "clips" ? auto.checking : 0;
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
            !linkShown && !said && link(auto.missing)
          ) : (
            <Button
              ref={(el) => {
                first.current = el;
              }}
              size="small"
              type="primary"
              tabIndex={tab}
              className={waiting ? "is-waiting" : undefined}
              aria-disabled={waiting || undefined}
              aria-describedby={waiting ? waitID : undefined}
              data-auto-resume
              onClick={() => {
                if (waiting) return;
                start();
              }}
            >
              {t("canvas.auto.resume")}
            </Button>
          )}
        </div>
        {waiting && !auto.missing && (
          <p className="doc-auto-note" id={waitID} data-auto-wait>
            {auto.inFlight > asked &&
              t(
                auto.stop.at === "clips"
                  ? "canvas.auto.resume.waitClips"
                  : auto.stop.at === "split"
                    ? "canvas.auto.resume.waitSplit"
                    : auto.stop.at === "film"
                      ? "canvas.auto.resume.waitFilm"
                      : "canvas.auto.resume.waitImages",
                { count: auto.inFlight - asked },
              )}
            {asked > 0 && (
              <>
                {auto.inFlight > asked ? " " : ""}
                {t("canvas.auto.resume.waitChecking", { count: asked })}
              </>
            )}
          </p>
        )}
      </div>
    );
  }
  return null;
}
