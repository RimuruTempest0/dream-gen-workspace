// The bottom floating toolbar of the canvas editor: it only draws what the page
// hands it and calls back; no canvas state lives here.
import type { CSSProperties, Ref } from "react";
import { Button, Tooltip } from "antd";
import {
  DeleteOutlined,
  ExpandOutlined,
  FileAddOutlined,
  GroupOutlined,
  LoadingOutlined,
  PictureOutlined,
  ThunderboltOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import { t } from "../i18n";
import type { PointerMode } from "./toolbar";

/** Undo and redo: the same curved arrow, pointing the other way. */
function TurnArrow({ redo }: { redo?: boolean }) {
  return (
    <span className="anticon canvas-icon" role="img" aria-hidden="true">
      <svg
        viewBox="0 0 16 16"
        width="1em"
        height="1em"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={redo ? { transform: "scaleX(-1)" } : undefined}
      >
        <path d="M5.8 2.6 2.6 5.8l3.2 3.2" />
        <path d="M2.8 5.8h6.4a3.8 3.8 0 0 1 0 7.6H5.4" />
      </svg>
    </span>
  );
}

/** Hand (pan) pointer mode icon. */
function HandIcon() {
  return (
    <span className="anticon canvas-icon" role="img" aria-hidden="true">
      <svg
        viewBox="0 0 16 16"
        width="1em"
        height="1em"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M6.2 7.5V3.1a.9.9 0 0 1 1.8 0v3.4" />
        <path d="M8 6.5V2.4a.9.9 0 0 1 1.8 0v4.3" />
        <path d="M9.8 6.7V3.3a.9.9 0 0 1 1.8 0v4.8" />
        <path d="M11.6 7.7V5.1a.9.9 0 0 1 1.8 0v4.5c0 2.7-1.9 4.5-4.4 4.5-1.9 0-3.3-.9-4.3-2.5L3 8.9a.9.9 0 0 1 1.5-.9L6.2 10V7.5Z" />
      </svg>
    </span>
  );
}

/** Box-select pointer mode icon. */
function SelectPointerIcon() {
  return (
    <span className="anticon canvas-icon" role="img" aria-hidden="true">
      <svg
        viewBox="0 0 16 16"
        width="1em"
        height="1em"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M3.2 2.2 12.6 7.5l-4.2 1.1-1.9 4-3.3-10.4Z" />
      </svg>
    </span>
  );
}

/** Palette icon for generation settings. */
function PaletteIcon() {
  return (
    <span className="anticon canvas-icon" role="img" aria-hidden="true">
      <svg
        viewBox="0 0 16 16"
        width="1em"
        height="1em"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M8 2a6 6 0 1 0 0 12c1.1 0 1.8-.6 1.8-1.5 0-.5-.2-.9-.5-1.2-.3-.3-.1-.8.4-.8h1.3A3 3 0 0 0 14 7.5C14 4.4 11.3 2 8 2Z" />
        <circle cx="5.2" cy="7.2" r=".7" fill="currentColor" stroke="none" />
        <circle cx="7.4" cy="4.9" r=".7" fill="currentColor" stroke="none" />
        <circle cx="10.4" cy="5.6" r=".7" fill="currentColor" stroke="none" />
      </svg>
    </span>
  );
}

export type CanvasToolbarProps = {
  rootRef: Ref<HTMLDivElement>;
  className: string;
  style?: CSSProperties;
  pointerMode: PointerMode;
  onTogglePointerMode: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onFit: () => void;
  busy: boolean;
  onImport: () => void;
  onAddScript: () => void;
  onPick: () => void;
  onGenerate: () => void;
  onGroup: () => void;
  selectedCount: number;
  onRemove: () => void;
  onSettings: () => void;
};

export function CanvasToolbar({
  rootRef,
  className,
  style,
  pointerMode,
  onTogglePointerMode,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onFit,
  busy,
  onImport,
  onAddScript,
  onPick,
  onGenerate,
  onGroup,
  selectedCount,
  onRemove,
  onSettings,
}: CanvasToolbarProps) {
  const removeLabel = selectedCount
    ? t("canvas.removeCards", { count: selectedCount })
    : t("canvas.remove");
  return (
    <div
      ref={rootRef}
      className={className}
      style={style}
      role="toolbar"
      aria-label={t("canvas.toolbar.label")}
    >
      <Tooltip
        title={t(
          pointerMode === "hand"
            ? "canvas.mode.handHint"
            : "canvas.mode.selectHint",
        )}
      >
        <Button
          type="text"
          className="canvas-mode-btn is-active"
          data-pointer-mode={pointerMode}
          icon={pointerMode === "hand" ? <HandIcon /> : <SelectPointerIcon />}
          aria-label={t(
            pointerMode === "hand" ? "canvas.mode.hand" : "canvas.mode.select",
          )}
          aria-pressed={pointerMode === "select"}
          onClick={onTogglePointerMode}
        />
      </Tooltip>
      <Tooltip title={t("canvas.undo.tip")}>
        <Button
          type="text"
          icon={<TurnArrow />}
          aria-label={t("canvas.undo")}
          disabled={!canUndo}
          onClick={onUndo}
        />
      </Tooltip>
      <Tooltip title={t("canvas.redo.tip")}>
        <Button
          type="text"
          icon={<TurnArrow redo />}
          aria-label={t("canvas.redo")}
          disabled={!canRedo}
          onClick={onRedo}
        />
      </Tooltip>
      <Tooltip title={t("canvas.zoom.fitTip")}>
        <Button
          type="text"
          icon={<ExpandOutlined aria-hidden="true" />}
          aria-label={t("canvas.zoom.fit")}
          onClick={onFit}
        />
      </Tooltip>
      <Tooltip title={t("canvas.import")}>
        <Button
          type="text"
          icon={
            busy ? (
              <LoadingOutlined aria-hidden="true" />
            ) : (
              <UploadOutlined aria-hidden="true" />
            )
          }
          aria-label={t("canvas.import")}
          disabled={busy}
          onClick={onImport}
        />
      </Tooltip>
      <span className="canvas-toolbar-sep" aria-hidden="true" />
      <Tooltip title={t("canvas.addScript")}>
        <Button
          type="text"
          icon={<FileAddOutlined aria-hidden="true" />}
          aria-label={t("canvas.addScript")}
          data-onboarding="add-script"
          onClick={onAddScript}
        />
      </Tooltip>
      <Tooltip title={t("canvas.add")}>
        <Button
          type="text"
          icon={<PictureOutlined aria-hidden="true" />}
          aria-label={t("canvas.add")}
          onClick={onPick}
        />
      </Tooltip>
      <Tooltip title={t("canvas.generateImage")}>
        <Button
          type="text"
          icon={<ThunderboltOutlined aria-hidden="true" />}
          aria-label={t("canvas.generateImage")}
          onClick={onGenerate}
        />
      </Tooltip>
      <Tooltip title={t("canvas.addGroup")}>
        <Button
          type="text"
          icon={<GroupOutlined aria-hidden="true" />}
          aria-label={t("canvas.addGroup")}
          onClick={onGroup}
        />
      </Tooltip>
      <span className="canvas-toolbar-sep" aria-hidden="true" />
      <Tooltip title={`${removeLabel} - ${t("canvas.removeNote")}`}>
        <Button
          danger
          type="text"
          className="canvas-remove"
          icon={<DeleteOutlined aria-hidden="true" />}
          aria-label={removeLabel}
          disabled={!selectedCount}
          onClick={onRemove}
        />
      </Tooltip>
      <span className="canvas-toolbar-sep" aria-hidden="true" />
      <Tooltip title={t("canvas.imageSettings")}>
        <Button
          type="text"
          icon={<PaletteIcon />}
          aria-label={t("canvas.imageSettings")}
          onClick={onSettings}
        />
      </Tooltip>
    </div>
  );
}
