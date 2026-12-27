// The home of the 协作鼠标, beside the panel's name (0.9.21): a small drawing of
// the arrow where the pointer waits and sets out from, only its outline left
// while it is on the canvas. A picture, not a control; the drawn pointer
// (AssistPointer.ts) finds it by its class and lands on it.
import { useCallback, useSyncExternalStore } from "react";
import { Tooltip } from "antd";
import { useI18n } from "../i18n";
import { ARROW_PATH, type AssistPointer } from "./AssistPointer";

/** 18 of the arrow's 22 wide. */
const WIDTH = 18;

export function AssistHome({ pointer }: { pointer: AssistPointer | null }) {
  const { t } = useI18n();
  const subscribe = useCallback(
    (changed: () => void) =>
      pointer ? pointer.subscribe(changed) : () => undefined,
    [pointer],
  );
  const away = useSyncExternalStore(subscribe, () => pointer?.away() ?? false);
  return (
    <Tooltip title={t(away ? "assist.pointer.away" : "assist.pointer.home")}>
      <span
        className={"assist-home" + (away ? " is-away" : "")}
        aria-hidden="true"
      >
        <svg
          width={WIDTH}
          height={(WIDTH * 24) / 22}
          viewBox="0 0 22 24"
          focusable="false"
        >
          <path d={ARROW_PATH} />
        </svg>
      </span>
    </Tooltip>
  );
}
