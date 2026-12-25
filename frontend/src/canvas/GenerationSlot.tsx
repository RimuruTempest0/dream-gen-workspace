// A place kept on the canvas for a picture that is being drawn from words
// (生成图片). While the request goes on it says "生成中". When it did not come
// (failed, came to only some of its pictures, never sent, or held back) the
// places that no picture took say so, and the first of them
// carries the reason and the two ways on: 重试 asks again (the window opens with
// the same words), 忽略 takes the places away. Not a card: it cannot be selected
// or linked, and a press anywhere but on the two buttons goes through to the canvas.
import { Button } from "antd";
import { WarningOutlined } from "@ant-design/icons";
import type { CanvasGeneration, CanvasSlot } from "../api";
import { t } from "../i18n";
import type { GenerationProblem } from "./generate";
import { GenGlyph } from "./GenGlyph";

/** The sentence that says why a request did not come. */
export function problemText(p: GenerationProblem) {
  switch (p.kind) {
    case "failed":
      return t("canvas.gen.failed", {
        reason: p.error || t("ui.action.failed"),
      });
    case "short":
      return t("canvas.gen.short", {
        failed: p.failed,
        reason: p.error || t("ui.action.failed"),
      });
    case "unsent":
      return t("canvas.gen.unsent");
    case "paused":
      return t("canvas.gen.paused", { reason: p.reason });
  }
}

const SHORT_PROMPT = 24;
const short = (s: string) =>
  s.length > SHORT_PROMPT ? s.slice(0, SHORT_PROMPT) + "…" : s;

export function GenerationSlot({
  g,
  slot,
  first,
  problem,
  onRetry,
  onIgnore,
}: {
  g: CanvasGeneration;
  slot: CanvasSlot;
  /** The first open place of the request: it carries the reason and the buttons. */
  first: boolean;
  problem: GenerationProblem | null;
  onRetry: (g: CanvasGeneration) => void;
  onIgnore: (g: CanvasGeneration) => void;
}) {
  const style = {
    transform: `translate(${slot.x}px, ${slot.y}px)`,
    width: slot.w,
    height: slot.h,
  };
  if (!problem)
    return (
      <div className="canvas-slot" style={style}>
        {/* The waiting card's own sign, breathing: both wait the same way. */}
        <GenGlyph kind="imagegen" />
        <span>{t("canvas.gen.slot")}</span>
      </div>
    );
  if (!first)
    return (
      <div className="canvas-slot is-problem" style={style}>
        <WarningOutlined aria-hidden="true" />
        <span>{t("canvas.gen.slotLost")}</span>
      </div>
    );
  const text = problemText(problem);
  const prompt = short(g.prompt);
  return (
    <div
      className="canvas-slot is-problem"
      style={style}
      role="group"
      aria-label={text}
      data-gen-problem={problem.kind}
    >
      <WarningOutlined aria-hidden="true" />
      <span className="canvas-slot-reason" title={text}>
        {text}
      </span>
      <span className="canvas-slot-actions">
        <Button
          size="small"
          aria-label={t("canvas.gen.retryOf", { prompt })}
          onClick={() => onRetry(g)}
        >
          {t("canvas.gen.retry")}
        </Button>
        <Button
          size="small"
          aria-label={t("canvas.gen.ignoreOf", { prompt })}
          // It stops and gives up a request: the person's.
          data-assist-person
          onClick={() => onIgnore(g)}
        >
          {t("canvas.gen.ignore")}
        </Button>
      </span>
    </div>
  );
}
