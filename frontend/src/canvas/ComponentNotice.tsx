// What a card says while the 成片组件 is missing: the words and 下载成片组件, then
// the progress with 取消, then the reason and 重试. Without a download there are
// only the words. It is drawn on the 成片 card and, when 一键做成视频 was asked
// for, on the 文字稿 card.
import { useEffect, useLayoutEffect, useRef } from "react";
import { Button } from "antd";
import { LoadingOutlined, WarningOutlined } from "@ant-design/icons";
import { useI18n } from "../i18n";
import type { ComponentStatus } from "./component";
import { megabytes } from "./script";

export function ComponentNotice({
  status,
  words,
  tab,
  onDownload,
  onCancel,
  after,
  quiet = false,
}: {
  status: ComponentStatus;
  /** Why it is needed here, or how to get it where there is no download. */
  words: string;
  /** The card's solid button is another one (a made film's 导出 mp4). */
  quiet?: boolean;
  tab: number;
  onDownload: () => void;
  onCancel: () => void;
  /** Where the keyboard goes when the component is in place and this is gone. */
  after: () => HTMLElement | null | undefined;
}) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const state = status.stage
    ? status.stage
    : !status.offer
      ? "none"
      : status.error
        ? "failed"
        : "offer";
  // The button that was pressed gives way to the next one: the keyboard follows,
  // unless the person has put it somewhere else meanwhile.
  const pressed = useRef(false);
  const lost = () =>
    !document.activeElement || document.activeElement === document.body;
  useEffect(() => {
    if (pressed.current && lost())
      box.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [state]);
  const next = useRef(after);
  next.current = after;
  useLayoutEffect(
    () => () => {
      if (!pressed.current || !box.current?.contains(document.activeElement))
        return;
      // Once the card is drawn without this.
      requestAnimationFrame(() => {
        if (lost()) next.current()?.focus({ preventScroll: true });
      });
    },
    [],
  );
  const press = (run: () => void) => () => {
    pressed.current = true;
    run();
  };
  const said =
    state === "failed"
      ? t("component.failed", { reason: status.error ?? "" })
      : words;
  const total = megabytes(status.size ?? 0);
  const pct = status.size
    ? Math.min(100, Math.round(((status.downloaded ?? 0) / status.size) * 100))
    : 0;
  return (
    <div ref={box} className="doc-component" data-component={state} data-nodrag>
      {status.stage ? (
        <div
          className="doc-film-making"
          role="group"
          aria-label={t("component.progress")}
        >
          {state === "downloading" && (
            <div
              className="doc-progress"
              role="progressbar"
              aria-label={t("component.progress")}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
            >
              <span style={{ transform: `scaleX(${pct / 100})` }} />
            </div>
          )}
          <span className="doc-busy">
            <LoadingOutlined aria-hidden="true" />
            {state === "installing"
              ? t("component.installing")
              : t("component.downloading", {
                  done: ((status.downloaded ?? 0) / (1 << 20)).toFixed(1),
                  total,
                })}
          </span>
          <Button
            size="small"
            tabIndex={tab}
            data-component-cancel
            data-assist-person
            onClick={press(onCancel)}
          >
            {t("component.cancel")}
          </Button>
        </div>
      ) : (
        <>
          <p
            className={`doc-stale${state === "failed" ? " is-failed" : ""}`}
            role="status"
          >
            <WarningOutlined aria-hidden="true" />
            {/* A reason can be long (it may name a folder): three lines, all of it on hover. */}
            <span className="doc-reason" title={said}>
              {said}
            </span>
          </p>
          {status.offer && (
            <Button
              size="small"
              type={quiet ? "default" : "primary"}
              tabIndex={tab}
              data-component-download
              // A file put into the program folder is the person's to ask for.
              data-assist-person
              onClick={press(onDownload)}
            >
              {state === "failed"
                ? t("component.retry")
                : t("component.download", { size: total })}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
