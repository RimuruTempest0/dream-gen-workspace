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
import { modelTabPath } from "../modelConnections";
import type { AutoStop, AutoView } from "./autopilot";
import type { FaceRun } from "./overview";

type Running = Extract<AutoView, { state: "running" }>;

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

/** The shot numbers as the card writes them ("3、5"). */
const list = (t: Translate, shots: number[] = []) =>
  shots.join(t("canvas.next.sep"));

/** Where it stopped and why, in the step's own words ("停在出图：镜头 3 出图失败"). */
export function autoStopText(t: Translate, stop: AutoStop): string {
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
    case "unknown": {
      const n = list(t, stop.shots);
      why = withError(
        stop.checking
          ? t("canvas.auto.why.unknownChecking", { n })
          : (stop.resends ?? 0) > 0
            ? t("canvas.auto.why.unknown", { n, resends: stop.resends ?? 0 })
            : t("canvas.auto.why.unknownNoResend", { n }),
      );
      break;
    }
    case "download":
      why = withError(
        t("canvas.auto.why.downloadFailed", { n: list(t, stop.shots) }),
      );
      break;
    case "lost":
      why = t(
        stop.at === "clips"
          ? "canvas.auto.why.lostClip"
          : "canvas.auto.why.lostImage",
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

/** What the zoomed-out face of the card says of its run (nothing while there is none, or only the offer). */
export function faceRunOf(
  t: Translate,
  auto: AutoView | null | undefined,
): FaceRun | null {
  if (!auto || auto.state === "offer") return null;
  return auto.state === "running"
    ? { state: "running", text: autoRunText(t, auto) }
    : { state: "stopped", text: autoStopText(t, auto.stop) };
}

export function AutopilotBar({
  part,
  auto,
  scriptID,
  tab,
  onStart,
  onStop,
  linkShown = false,
  lineID,
}: {
  /** "button" goes beside the step's own button; "status" under the step's row. */
  part: "button" | "status";
  auto: AutoView;
  scriptID: string;
  tab: number;
  /** The way to the missing model is on the card already (the step's own button says the same). */
  linkShown?: boolean;
  /** The id of the running line (the buttons that rest meanwhile point at it). */
  lineID?: string;
  onStart: (id: string) => void;
  onStop: (id: string) => void;
}) {
  const { t } = useI18n();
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
        onClick={start}
      >
        {t("canvas.auto.start")}
      </Button>
    );
  }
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
    const text = autoStopText(t, auto.stop);
    // Something of the step is still being made: sending it again would be billed twice, so 继续 waits for it.
    // (aria-disabled, not disabled: the keyboard still reaches it and reads why.)
    const waiting = auto.inFlight > 0;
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
            {t(
              auto.stop.at === "clips"
                ? "canvas.auto.resume.waitClips"
                : auto.stop.at === "split"
                  ? "canvas.auto.resume.waitSplit"
                  : auto.stop.at === "film"
                    ? "canvas.auto.resume.waitFilm"
                    : "canvas.auto.resume.waitImages",
              { count: auto.inFlight },
            )}
          </p>
        )}
      </div>
    );
  }
  return null;
}
