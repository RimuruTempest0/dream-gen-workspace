// An 出图卡片, 视频卡片 or 音频卡片 (0.9.18): the title row (the kind's sign and
// name, and a word for how it is doing), and the body: empty, the result (drawn
// by the kind's driver), being made, or why it did not come. With several results
// a small switcher walks them. The composer under a selected card is GenComposer.
import { useCallback } from "react";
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
  const reason = problem?.error || t("ui.action.failed");
  // A result that was paid for already is fetched again, not made again.
  const free = problem?.state !== "paused" ? problem?.recover : undefined;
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
          onClick={() =>
            free
              ? ops.genRecover(card.id, problem!.requestID)
              : ops.genRetry(card.id, problem?.requestID ?? "")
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
          onClick={() =>
            problem
              ? ops.genDismiss(card.id, problem.requestID)
              : ops.genDismissMissed(card.id)
          }
        >
          {t("canvas.make.dismiss")}
        </Button>
      </span>
    </>
  );
  return (
    <div className={`doc gen is-${card.kind}`}>
      <div className="gen-head">
        <GenGlyph kind={card.kind} />
        <span className="gen-name">{t(`canvas.make.name.${card.kind}`)}</span>
        {status && status !== "done" && (
          <span className={`gen-status is-${status}`} data-gen-status={status}>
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
            className="gen-problem"
            data-gen-problem={tone}
            role="group"
            aria-label={toneLabel}
          >
            {why}
          </div>
        ) : (
          <div className={busy ? "gen-empty is-working" : "gen-empty"}>
            <GenGlyph kind={card.kind} />
            <p>
              {busy
                ? waiting?.stage || t("canvas.make.status.working")
                : t(`canvas.make.empty.${card.kind}`)}
            </p>
          </div>
        )}
        {result && tone && (
          <div
            className="gen-problem is-over"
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
