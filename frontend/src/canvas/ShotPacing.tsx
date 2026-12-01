// The 镜头节奏 of a 文字稿 card (0.9.8): the choice of how long its shots run and
// what the program expects of that, shown beside the button that splits it into
// shots. It asks no 语言模型 and costs nothing; the estimate is worked out here
// (estimateShots). The choice of how many shots (0.9.8) joins it in this block.
import { useI18n } from "../i18n";
import { PACES, estimateShots, type Pace } from "./script";

/** Why the choice cannot be changed now: a split is running, or the script is already split. */
export type PaceLock = "running" | "done" | null;

export type ShotPacingProps = {
  /** The pace of the card (an empty value is already 适中). */
  pace: Pace;
  /** What the script says now: the estimate is worked out from it. */
  text: string;
  lock: PaceLock;
  /** 0 while the card's buttons are in the Tab order, -1 otherwise. */
  tab: number;
  onPick: (pace: Pace) => void;
};

export function ShotPacing({ pace, text, lock, tab, onPick }: ShotPacingProps) {
  const { t } = useI18n();
  const label = t("canvas.pace.label");
  // After the split the shots are there: the estimate has been answered.
  const estimate = lock === "done" ? null : estimateShots(text, pace);
  const why = lock
    ? t(`canvas.pace.locked${lock === "done" ? "Done" : "Running"}`)
    : undefined;
  return (
    <div
      className="doc-pace"
      data-nodrag
      data-pace={pace}
      data-pace-lock={lock ?? undefined}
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
              disabled={lock !== null}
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
        {t(`canvas.pace.${pace}Note`)}
        {why && <span className="sr-only">{`, ${why}`}</span>}
      </p>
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
