// A place kept on the canvas for a picture that is being drawn from words
// (生成图片). While the request goes on it says "生成中". When it did not come
// (failed, came to only some of its pictures, never sent, or held back) the
// places that no picture took say so, and the first of them
// carries the reason and the two ways on: 重试 asks again (the window opens with
// the same words), 忽略 takes the places away. Not a card: it cannot be selected
// or linked, and a press anywhere but on the two buttons goes through to the canvas.
import { useState } from "react";
import { Button } from "antd";
import { LoadingOutlined, WarningOutlined } from "@ant-design/icons";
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
  /** Over once the window it opened is closed and what it asked is sent. */
  onRetry: (g: CanvasGeneration) => Promise<unknown>;
  onIgnore: (g: CanvasGeneration) => Promise<unknown>;
}) {
  // The two buttons show that they are busy, as a generation card's do.
  const [acting, setActing] = useState<"" | "retry" | "ignore">("");
  const act = (
    kind: "retry" | "ignore",
    button: HTMLElement,
    run: () => Promise<unknown>,
  ) => {
    if (acting) return;
    const had = document.activeElement === button;
    const stage = button.closest<HTMLElement>(".canvas-stage");
    setActing(kind);
    void run().finally(() => {
      setActing("");
      // The keyboard was on the button and its place has gone: the canvas
      // takes it. (A frame later, when the page has been drawn without it.)
      if (had)
        requestAnimationFrame(() => {
          const at = document.activeElement;
          if (!button.isConnected && (!at || at === document.body))
            stage?.focus({ preventScroll: true });
        });
    });
  };
  const busyWith = (kind: "retry" | "ignore") => ({
    // (Without a name of its own, or the button's would change.)
    loading: acting === kind && {
      icon: <LoadingOutlined aria-hidden="true" />,
    },
    "aria-disabled": (!!acting && acting !== kind) || undefined,
  });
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
          {...busyWith("retry")}
          onClick={(e) => act("retry", e.currentTarget, () => onRetry(g))}
        >
          {t("canvas.gen.retry")}
        </Button>
        <Button
          size="small"
          aria-label={t("canvas.gen.ignoreOf", { prompt })}
          // It stops and gives up a request: the person's.
          data-assist-person
          {...busyWith("ignore")}
          onClick={(e) => act("ignore", e.currentTarget, () => onIgnore(g))}
        >
          {t("canvas.gen.ignore")}
        </Button>
      </span>
    </div>
  );
}
