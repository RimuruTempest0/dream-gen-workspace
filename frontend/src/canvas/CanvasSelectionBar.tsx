import { useLayoutEffect, useRef, useState } from "react";
import { Button, Tooltip } from "antd";
import {
  CopyOutlined,
  DeleteOutlined,
  DisconnectOutlined,
  EditOutlined,
  GroupOutlined,
  LinkOutlined,
  ThunderboltOutlined,
  UngroupOutlined,
} from "@ant-design/icons";
import type { CanvasCard, CanvasLink } from "../api";
import { t } from "../i18n";
import type { Size, View } from "./geometry";
import {
  computeSelectionBarPosition,
  deriveSelectionBarActions,
  type SelectionBarActionId,
  type SelectionBarIcon,
} from "./selectionBar";

export function selectionBarIcon(icon: SelectionBarIcon) {
  switch (icon) {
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
  onAction,
}: {
  selectedCards: ReadonlyArray<CanvasCard>;
  links: ReadonlyArray<CanvasLink>;
  view: View;
  stageSize: Size;
  hidden: boolean;
  onAction: (id: SelectionBarActionId) => void;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  const actions = hidden ? [] : deriveSelectionBarActions(selectedCards, links);
  const key = actions.map((a) => a.id).join(",");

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
  }, [key]);

  if (hidden || actions.length === 0) return null;

  const pos = computeSelectionBarPosition(
    selectedCards,
    view,
    stageSize,
    barSize,
  );
  if (!pos) return null;

  return (
    <div
      ref={barRef}
      className="canvas-selection-bar"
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
        return (
          <Tooltip key={action.id} title={label}>
            <Button
              type="text"
              danger={action.danger}
              className={action.active ? "is-active" : undefined}
              icon={selectionBarIcon(action.icon)}
              aria-label={label}
              onClick={() => onAction(action.id)}
            />
          </Tooltip>
        );
      })}
    </div>
  );
}
