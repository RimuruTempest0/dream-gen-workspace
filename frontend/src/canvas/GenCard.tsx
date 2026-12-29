// An 出图卡片, 视频卡片 or 音频卡片 (0.9.18): the title row (the kind's sign and
// name, and a word for how it is doing), and the body: empty, the result (drawn
// by the kind's driver), being made, or why it did not come. With several results
// a small switcher walks them. The composer under a selected card is GenComposer.
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "antd";
import {
  CloseCircleOutlined,
  LeftOutlined,
  LoadingOutlined,
  PauseCircleOutlined,
  QuestionCircleOutlined,
  RightOutlined,
} from "@ant-design/icons";
import { useI18n } from "../i18n";
import { useHosted } from "../License";
import {
  genChosen,
  genResults,
  genStatus,
  isRunning,
  latestProblem,
  waitingRequest,
  type CanvasGenCard,
} from "./gen";
import { GenFitContext, type GenRequestState } from "./genDriver";
import { GenGlyph } from "./GenGlyph";
import { genModule } from "./genRegistry";
import { Elapsed, type CardOps } from "./TextCards";

export function GenDoc({
  card,
  active,
  states,
  ops,
}: {
  card: CanvasGenCard;
  /** The card is selected or the keyboard's: its buttons are in the Tab order. */
  active: boolean;
  /** Only the states of this card's own requests. */
  states: ReadonlyMap<string, GenRequestState>;
  ops: CardOps;
}) {
  const { t } = useI18n();
  const hosted = useHosted();
  const tab = active ? 0 : -1;
  const { Body } = genModule(card.kind).driver;
  const results = genResults(card);
  const result = genChosen(card);
  const at = results.indexOf(result);
  const status = genStatus(card, states);
  const busy = isRunning(card, states);
  const waiting = waitingRequest(card, states);
  const problem = latestProblem(card, states);
  // Pictures of a finished request that did not come (出图卡片).
  const missed =
    !busy && !problem && card.kind === "imagegen" ? (card.missed ?? 0) : 0;
  const tone = problem?.state ?? (missed ? "short" : "");
  const toneLabel = !tone
    ? ""
    : tone === "short"
      ? t("canvas.shot.missed", { count: missed })
      : t(
          `canvas.make.status.${tone === "unknown" || tone === "paused" ? tone : "failed"}`,
        );
  const fit = useCallback(
    (shown: string, aspect: number) => ops.genFit(card.id, shown, aspect),
    [card.id, ops],
  );
  // A state that changed while the card was on screen fades in. A card mounted
  // again (a pan, a zoom) shows it as it is.
  const shows = result
    ? `result${tone && `-${tone}`}`
    : tone || (busy ? "working" : "empty");
  const seen = useRef({ shows, status, body: false, head: false });
  if (seen.current.shows !== shows) {
    seen.current.shows = shows;
    seen.current.body = true;
  }
  if (seen.current.status !== status) {
    seen.current.status = status;
    seen.current.head = true;
  }
  const faded = seen.current.body ? " is-fresh" : "";
  // 重试, 重新下载 and 忽略 show that they are busy until the program has
  // answered (for 重试: until the confirmation is closed).
  const [acting, setActing] = useState<"" | "retry" | "recover" | "dismiss">(
    "",
  );
  const root = useRef<HTMLDivElement>(null);
  /** The keyboard was on the button pressed: it goes to the card if it went. */
  const giveBack = useRef(false);
  const act = (
    kind: "retry" | "recover" | "dismiss",
    button: Element,
    run: () => Promise<unknown>,
  ) => {
    if (acting) return;
    giveBack.current = document.activeElement === button;
    setActing(kind);
    void run().finally(() => setActing(""));
  };
  useEffect(() => {
    if (acting || !giveBack.current) return;
    giveBack.current = false;
    const at = document.activeElement;
    if (at && at !== document.body) return;
    if (root.current?.querySelector(".gen-actions")) return;
    root.current
      ?.closest<HTMLElement>("[data-card]")
      ?.focus({ preventScroll: true });
  }, [acting]);
  const busyWith = (kind: "retry" | "recover" | "dismiss") =>
    acting === kind && {
      // (Without a name of its own, or the button's would change.)
      icon: <LoadingOutlined aria-hidden="true" />,
    };
  const reason = problem?.error || t("ui.action.failed");
  // A result that was paid for already is fetched again, not made again.
  const free = problem?.state !== "paused" ? problem?.recover : undefined;
  const way = free ? "recover" : "retry";
  const why = tone && (
    <>
      <p className="gen-reason">
        {/* First: the paragraph is cut after a few lines, and of all its words
            the ones about money must not be the ones cut. */}
        {tone === "unknown" &&
          problem?.mayBeCharged !== false &&
          `${t("canvas.make.mayCharge")} `}
        {tone === "short"
          ? toneLabel
          : t(
              tone === "unknown"
                ? "canvas.make.unknown"
                : tone === "paused"
                  ? "canvas.gen.paused"
                  : "canvas.make.failed",
              { reason },
            )}
      </p>
      <p className="gen-charge" id={`${card.id}-retry`}>
        {free ? free.note : t("canvas.make.retryCharge")}
      </p>
      <span className="gen-actions">
        <Button
          size="small"
          data-nodrag
          tabIndex={tab}
          aria-describedby={`${card.id}-retry`}
          // 重试 is a paid request without request_generation's checks: the
          // person's. What was paid for already is fetched for nothing.
          data-assist-person={way === "retry" || undefined}
          loading={busyWith(way)}
          aria-disabled={(!!acting && acting !== way) || undefined}
          onClick={(e) =>
            act(way, e.currentTarget, () =>
              free
                ? ops.genRecover(card.id, problem!.requestID)
                : ops.genRetry(card.id, problem?.requestID ?? ""),
            )
          }
        >
          {free ? free.label : t("canvas.make.retry")}
        </Button>
        <Button
          size="small"
          data-nodrag
          tabIndex={tab}
          // It gives up a paid request: the person's.
          data-assist-person
          loading={busyWith("dismiss")}
          aria-disabled={(!!acting && acting !== "dismiss") || undefined}
          onClick={(e) =>
            act("dismiss", e.currentTarget, async () =>
              problem
                ? ops.genDismiss(card.id, problem.requestID)
                : ops.genDismissMissed(card.id),
            )
          }
        >
          {t("canvas.make.dismiss")}
        </Button>
      </span>
    </>
  );
  return (
    <div ref={root} className={`doc gen is-${card.kind}`}>
      <div className="gen-head">
        <GenGlyph kind={card.kind} />
        <span className="gen-name">{t(`canvas.make.name.${card.kind}`)}</span>
        {status && status !== "done" && (
          <span
            key={status}
            className={
              `gen-status is-${status}` + (seen.current.head ? " is-fresh" : "")
            }
            data-gen-status={status}
          >
            {status === "working" ? (
              <LoadingOutlined aria-hidden="true" />
            ) : status === "unknown" ? (
              <QuestionCircleOutlined aria-hidden="true" />
            ) : status === "paused" ? (
              <PauseCircleOutlined aria-hidden="true" />
            ) : (
              <CloseCircleOutlined aria-hidden="true" />
            )}
            <span>{t(`canvas.make.status.${status}`)}</span>
            {status === "working" && waiting?.startedAt && (
              <span className="gen-time">
                <Elapsed since={waiting.startedAt} />
              </span>
            )}
          </span>
        )}
      </div>
      <div className="gen-body">
        {result ? (
          <GenFitContext.Provider value={fit}>
            <Body key={result} card={card} result={result} active={active} />
          </GenFitContext.Provider>
        ) : tone ? (
          <div
            key={shows}
            className={`gen-problem${faded}`}
            data-gen-problem={tone}
            role="group"
            aria-label={toneLabel}
          >
            {why}
          </div>
        ) : (
          <div
            key={shows}
            className={(busy ? "gen-empty is-working" : "gen-empty") + faded}
          >
            <GenGlyph kind={card.kind} />
            <p>
              {busy
                ? waiting?.stage || t("canvas.make.status.working")
                : // (An audio card the hosted edition found on the canvas
                  // cannot be sent: it does not ask for words to read.)
                  hosted && card.kind === "audiogen"
                  ? t("genAudio.hosted")
                  : t(`canvas.make.empty.${card.kind}`)}
            </p>
          </div>
        )}
        {result && tone && (
          <div
            key={shows}
            className={`gen-problem is-over${faded}`}
            data-gen-problem={tone}
            role="group"
            aria-label={toneLabel}
          >
            {why}
          </div>
        )}
        {results.length > 1 && (
          <div className="gen-switch" data-nodrag>
            <Button
              type="text"
              size="small"
              icon={<LeftOutlined aria-hidden="true" />}
              aria-label={t("canvas.make.prevResult")}
              aria-disabled={at <= 0 || undefined}
              tabIndex={tab}
              onClick={() => at > 0 && ops.genChoose(card.id, results[at - 1])}
            />
            <span aria-hidden="true">
              {at + 1}/{results.length}
            </span>
            <span className="sr-only">
              {t("canvas.make.position", { n: at + 1, total: results.length })}
            </span>
            <Button
              type="text"
              size="small"
              icon={<RightOutlined aria-hidden="true" />}
              aria-label={t("canvas.make.nextResult")}
              aria-disabled={at >= results.length - 1 || undefined}
              tabIndex={tab}
              onClick={() =>
                at < results.length - 1 &&
                ops.genChoose(card.id, results[at + 1])
              }
            />
          </div>
        )}
      </div>
    </div>
  );
}
