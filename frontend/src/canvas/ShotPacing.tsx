// The 镜头节奏 of a 文字稿 card (0.9.8): the choice of how long its shots run and
// what the program expects of that, shown beside the button that splits it into
// shots. It asks no 语言模型 and costs nothing; the estimate is worked out here
// (estimateShots). Beside it the 镜头数: a number of shots the customer may fill
// in instead, with the range that can be filled in; a number that cannot be
// done is moved to the nearest that can, with the reason.
import {
  useId,
  useState,
  type AnimationEvent,
  type KeyboardEvent,
} from "react";
import { useI18n } from "../i18n";
import {
  IMAGES_PER_REQUEST,
  MAX_SHOTS,
  PACES,
  clampShotCount,
  estimateShots,
  shotRange,
  type Pace,
} from "./script";

/** Why the choice cannot be changed now: a split is running, or 一键做成视频 is (it was confirmed for these shots). */
export type PaceLock = "running" | "auto" | null;

export type ShotPacingProps = {
  /** The pace of the card (an empty value is already 适中). */
  pace: Pace;
  /** What the script says now: the estimate and the range are worked out from it. */
  text: string;
  lock: PaceLock;
  /**
   * The script is split already: the estimate has been answered, and a change
   * is a question first (the card's owner asks it; this shows nothing of it,
   * and keeps what is shown at what the card has until the answer is yes).
   */
  done: boolean;
  /** 0 while the card's buttons are in the Tab order, -1 otherwise. */
  tab: number;
  onPick: (pace: Pace) => void;
  /** The 镜头数 of the card (0 = none asked for). */
  count: number;
  /** After a split: how many shots came out when that was not the number asked for (0 = as asked). */
  got: number;
  /** Set the 镜头数 (0 takes it away); the number has been moved into the range already. */
  onCount: (count: number) => void;
  /** Its fade in when 调整 opens it (Entering). */
  className?: string;
  onAnimationEnd?: (e: AnimationEvent) => void;
};

/** What moved a number that was filled in: it was under the least or over the most. */
type Moved = { kind: "low" | "high"; lo: number; hi: number };

export function ShotPacing({
  pace,
  text,
  lock,
  done,
  tab,
  onPick,
  count,
  got,
  onCount,
  className,
  onAnimationEnd,
}: ShotPacingProps) {
  const { t } = useI18n();
  const label = t("canvas.pace.label");
  const countLabel = t("canvas.count.label");
  // The number of the card as the text allows it now (the text may have changed).
  const fit = clampShotCount(text, count);
  const shown = fit.value;
  // While typing the field holds what is typed; otherwise the card's number.
  const [draft, setDraft] = useState<string | null>(null);
  // The number that was just filled in and moved: kept until the next edit.
  const [justMoved, setJustMoved] = useState<Moved | null>(null);
  const moved: Moved | null = lock
    ? null
    : (justMoved ??
      (fit.moved ? { kind: fit.moved, lo: fit.lo, hi: fit.hi } : null));
  const range = lock ? null : shotRange(text);
  const estimate = done || shown > 0 ? null : estimateShots(text, pace);
  const why = lock
    ? t(
        lock === "auto"
          ? "canvas.pace.lockedAuto"
          : "canvas.pace.lockedRunning",
      )
    : undefined;
  const countWhy = lock
    ? t(
        lock === "auto"
          ? "canvas.count.lockedAuto"
          : "canvas.count.lockedRunning",
      )
    : undefined;
  const commit = () => {
    if (draft === null) return;
    const asked = Number(draft.trim());
    setDraft(null);
    if (!draft.trim() || !(asked > 0)) {
      setJustMoved(null);
      if (count) onCount(0);
      return;
    }
    const r = clampShotCount(text, asked);
    // On a split card the number is not the card's until the question is
    // answered yes (the question says which number it is).
    setJustMoved(
      r.moved && !done ? { kind: r.moved, lo: r.lo, hi: r.hi } : null,
    );
    if (r.value !== count) onCount(r.value);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    // The keys of the field are its own, never the canvas's.
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      commit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setDraft(null);
      setJustMoved(null);
    }
  };
  const rangeId = `count-range-${useId()}`;
  return (
    <div
      className={className ? `doc-pace ${className}` : "doc-pace"}
      onAnimationEnd={onAnimationEnd}
      data-nodrag
      data-pace={pace}
      data-pace-lock={lock ?? undefined}
      data-pace-split={done ? "true" : undefined}
      data-count={shown || undefined}
    >
      <div className="doc-pace-row">
        <span className="doc-pace-label">{label}</span>
        <div className="doc-views" role="group" aria-label={label} title={why}>
          {PACES.map((p) => (
            <button
              key={p}
              type="button"
              className="doc-view"
              aria-pressed={p === pace}
              disabled={lock !== null || shown > 0}
              tabIndex={tab}
              data-pace-option={p}
              onClick={() => p !== pace && onPick(p)}
            >
              {t(`canvas.pace.${p}`)}
            </button>
          ))}
        </div>
      </div>
      <p className="doc-pace-note" data-pace-note>
        {shown > 0 && !lock
          ? t("canvas.count.paceOff")
          : t(`canvas.pace.${pace}Note`)}
        {why && <span className="sr-only">{`, ${why}`}</span>}
      </p>
      <div className="doc-pace-row doc-count-row">
        <label className="doc-pace-label" htmlFor={`${rangeId}-in`}>
          {countLabel}
        </label>
        <input
          id={`${rangeId}-in`}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          className="doc-count-input"
          data-count-input
          value={draft ?? (shown ? String(shown) : "")}
          placeholder={t("canvas.count.placeholder")}
          disabled={lock !== null}
          tabIndex={tab}
          title={countWhy}
          aria-describedby={rangeId}
          onFocus={() => setJustMoved(null)}
          onChange={(e) => {
            setJustMoved(null);
            setDraft(e.target.value.replace(/\D/g, "").slice(0, 3));
          }}
          onBlur={commit}
          onKeyDown={onKey}
        />
        <span className="doc-count-range" id={rangeId} data-count-range>
          {range
            ? range.lo === range.hi
              ? t("canvas.count.rangeOne", { n: String(range.lo) })
              : t("canvas.count.range", {
                  lo: String(range.lo),
                  hi: String(range.hi),
                })
            : ""}
          {countWhy && <span className="sr-only">{countWhy}</span>}
        </span>
      </div>
      {moved && (
        <p
          className="doc-count-reason"
          role="status"
          data-count-reason={moved.kind}
        >
          {moved.kind === "low"
            ? t("canvas.count.low", { lo: String(moved.lo) })
            : moved.hi >= MAX_SHOTS
              ? t("canvas.count.highMax", { max: String(MAX_SHOTS) })
              : t("canvas.count.high", { hi: String(moved.hi) })}
        </p>
      )}
      {done && count > 0 && got > 0 && (
        <p className="doc-count-miss" role="status" data-count-miss>
          {t("canvas.count.miss", {
            want: String(count),
            got: String(got),
          })}
        </p>
      )}
      {shown > 0 && !lock && !done && (
        <p className="doc-pace-estimate" data-pace-estimate aria-live="polite">
          {t("canvas.count.estimate", {
            count: String(shown),
            images: String(shown * IMAGES_PER_REQUEST),
          })}
          <span className="sr-only">{`. ${t("canvas.pace.estimateHint")}`}</span>
        </p>
      )}
      {estimate && (
        <p className="doc-pace-estimate" data-pace-estimate aria-live="polite">
          {estimate.lo === estimate.hi
            ? t("canvas.pace.estimateOne", {
                count: String(estimate.lo),
                images: String(estimate.images),
              })
            : t("canvas.pace.estimate", {
                lo: String(estimate.lo),
                hi: String(estimate.hi),
                images: String(estimate.images),
              })}
          <span className="sr-only">{`. ${t("canvas.pace.estimateHint")}`}</span>
        </p>
      )}
    </div>
  );
}
