// 画布 (0.9.8): the progress ring on the 画布 item of the left rail. It is read
// the way the rest of the rail is: polled, and read again when the program says
// the queues changed (App.tsx invalidates "canvas-progress"). The numbers and the
// words come from progress.ts.
import { useEffect, useState, type ReactNode } from "react";
import { BlockOutlined, CheckOutlined } from "@ant-design/icons";
import { t } from "../i18n";
import { useData } from "../ui";
import {
  TICK_MS,
  progressLines,
  railMode,
  ringFraction,
  type CanvasProgress,
  type RailMode,
} from "./progress";

export const CANVAS_PROGRESS_KEY = "canvas-progress";
/** The id of the text a screen reader reads as the 画布 link's description. */
export const CANVAS_PROGRESS_STATUS = "canvas-progress-status";

export type RailProgress = {
  mode: RailMode;
  data?: CanvasProgress;
  /** One line per class, in the current language. */
  lines: string[];
  /** The same as one sentence, for a screen reader. */
  description: string;
};

/** The program's answer about the canvas's current round of work: the rail's ring and the 文字稿 cards read the same one. */
export function useCanvasProgress() {
  return useData<CanvasProgress>(
    [CANVAS_PROGRESS_KEY],
    "CanvasProgress",
    [],
    4000,
  );
}

export function useCanvasRailProgress(): RailProgress {
  const data = useCanvasProgress().data;
  // The round whose tick has been shown: the program keeps reporting a finished
  // round for a while, and it must not tick twice.
  const [dismissed, setDismissed] = useState("");
  const round = data?.round ?? "";
  const ticking = data?.state === "done" && round !== dismissed;
  useEffect(() => {
    if (!ticking) return;
    const timer = window.setTimeout(() => setDismissed(round), TICK_MS);
    return () => window.clearTimeout(timer);
  }, [ticking, round]);
  const mode = railMode(data, dismissed);
  if (mode === "hidden" || !data)
    return { mode: "hidden", lines: [], description: "" };
  const lines = progressLines(data).map((l) => t(l.key, l.vars));
  const description = t(
    mode === "done"
      ? "shell.canvasProgress.done"
      : "shell.canvasProgress.running",
    { lines: lines.join(t("shell.canvasProgress.join")) },
  );
  return { mode, data, lines, description };
}

const RADIUS = 11;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
/** A ring that has not started still shows a little arc, so it can be seen turning. */
const MIN_ARC = 0.08;

/** The 画布 icon, with the ring around it while a round is under way. */
export function CanvasRailIcon({ progress }: { progress: RailProgress }) {
  const { mode, data } = progress;
  if (mode === "hidden" || !data) return <BlockOutlined aria-hidden="true" />;
  const done = mode === "done";
  const arc = done
    ? CIRCUMFERENCE
    : Math.max(ringFraction(data), MIN_ARC) * CIRCUMFERENCE;
  return (
    <span
      className={"rail-canvas-icon" + (done ? " is-done" : " is-running")}
      aria-hidden="true"
      data-testid="canvas-rail-ring"
      data-mode={mode}
    >
      {done ? <CheckOutlined /> : <BlockOutlined />}
      <svg className="rail-canvas-ring" viewBox="0 0 26 26" focusable="false">
        <circle className="rail-canvas-track" cx="13" cy="13" r={RADIUS} />
        <circle
          className="rail-canvas-arc"
          cx="13"
          cy="13"
          r={RADIUS}
          strokeDasharray={`${arc} ${CIRCUMFERENCE}`}
        />
      </svg>
    </span>
  );
}

/** The hover text: the item's name when the rail is folded, then a line per class. */
export function CanvasRailTip({
  progress,
  name,
}: {
  progress: RailProgress;
  name?: string;
}): ReactNode {
  return (
    <div className="rail-canvas-tip">
      {name && <strong>{name}</strong>}
      {progress.lines.map((line, i) => (
        <div key={i}>{line}</div>
      ))}
    </div>
  );
}
