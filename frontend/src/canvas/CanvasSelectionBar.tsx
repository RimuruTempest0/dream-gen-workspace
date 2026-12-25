import { useLayoutEffect, useRef, useState } from "react";
import { Button, Tooltip } from "antd";
import {
  CopyOutlined,
  DeleteOutlined,
  DisconnectOutlined,
  DownloadOutlined,
  EditOutlined,
  ExpandOutlined,
  FileImageOutlined,
  GroupOutlined,
  LinkOutlined,
  ThunderboltOutlined,
  UngroupOutlined,
} from "@ant-design/icons";
import type { CanvasCard, CanvasLink } from "../api";
import { t } from "../i18n";
import type { Size, View } from "./geometry";
import { ACTION_MARKS } from "./assistMarks";
import { CANVAS_TIP } from "./tooltip";
import {
  computeSelectionBarPosition,
  deriveSelectionBarActions,
  type SelectionBarActionId,
  type SelectionBarIcon,
} from "./selectionBar";

export function selectionBarIcon(icon: SelectionBarIcon) {
  switch (icon) {
    case "view":
      return <ExpandOutlined aria-hidden="true" />;
    case "save":
      return <DownloadOutlined aria-hidden="true" />;
    case "place":
      return <FileImageOutlined aria-hidden="true" />;
    case "generate":
      return <ThunderboltOutlined aria-hidden="true" />;
    case "link":
      return <LinkOutlined aria-hidden="true" />;
    case "unlink":
      return <DisconnectOutlined aria-hidden="true" />;
    case "rename":
      return <EditOutlined aria-hidden="true" />;
    case "ungroup":
      return <UngroupOutlined aria-hidden="true" />;
    case "group":
      return <GroupOutlined aria-hidden="true" />;
    case "copy":
      return <CopyOutlined aria-hidden="true" />;
    case "delete":
      return <DeleteOutlined aria-hidden="true" />;
  }
}

export function SelectionBar({
  selectedCards,
  links,
  view,
  stageSize,
  hidden,
  held,
  onAction,
}: {
  selectedCards: ReadonlyArray<CanvasCard>;
  links: ReadonlyArray<CanvasLink>;
  view: View;
  stageSize: Size;
  /** Not in the page: a window, a menu, an edit or a moving view has the floor. */
  hidden: boolean;
  /** A card is being dragged or resized, or a box drawn: out of sight until let go. */
  held: boolean;
  onAction: (id: SelectionBarActionId) => void;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  const actions = hidden ? [] : deriveSelectionBarActions(selectedCards, links);
  const key = actions.map((a) => a.id).join(",");
  // Another selection is another bar: it fades in where it stands.
  const of = selectedCards.map((c) => c.id).join(",");

  const [barSize, setBarSize] = useState<Size>({
    w: Math.max(88, actions.length * 36 + 12),
    h: 42,
  });

  useLayoutEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      if (w > 0 && h > 0) {
        setBarSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [key, of]);

  if (hidden || actions.length === 0) return null;

  const pos = computeSelectionBarPosition(
    selectedCards,
    view,
    stageSize,
    barSize,
  );
  if (!pos) return null;

  // The tooltips open away from the cards, not over their pictures.
  const side = pos.placement === "below" ? "bottom" : "top";

  return (
    <div
      key={of}
      ref={barRef}
      className={held ? "canvas-selection-bar is-held" : "canvas-selection-bar"}
      role="toolbar"
      aria-label={t("canvas.selectionBar.label")}
      data-placement={pos.placement}
      style={{
        left: `${Math.round(pos.x)}px`,
        top: `${Math.round(pos.y)}px`,
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {actions.map((action) => {
        const label = t(action.labelKey);
        const off = action.offKey ? t(action.offKey) : "";
        const offID = `canvas-selection-off-${action.id}`;
        const button = (
          <Button
            type="text"
            danger={action.danger}
            className={
              [action.active && "is-active", action.words && "has-words"]
                .filter(Boolean)
                .join(" ") || undefined
            }
            icon={selectionBarIcon(action.icon)}
            aria-label={action.words ? undefined : label}
            aria-disabled={off ? true : undefined}
            aria-describedby={off ? offID : undefined}
            {...ACTION_MARKS[action.id]}
            onClick={() => {
              if (!off) onAction(action.id);
            }}
          >
            {action.words ? label : undefined}
          </Button>
        );
        // The tooltip writes its own aria-describedby on its child: a button
        // that is off is wrapped, so it keeps the reason as its description.
        if (off)
          return (
            <Tooltip
              key={action.id}
              title={off}
              trigger={["hover", "focus"]}
              placement={side}
              {...CANVAS_TIP}
            >
              <span>
                {button}
                <span id={offID} className="sr-only">
                  {off}
                </span>
              </span>
            </Tooltip>
          );
        // Words on the button need no tooltip.
        return action.words ? (
          <span key={action.id}>{button}</span>
        ) : (
          <Tooltip
            key={action.id}
            title={label}
            placement={side}
            {...CANVAS_TIP}
          >
            {button}
          </Tooltip>
        );
      })}
    </div>
  );
}
