// The bottom floating toolbar of the canvas editor (0.9.12): a frosted pill of
// icon-only buttons in groups. It only draws what the page hands it and calls
// back; the items and where the bar sits come from the pure helpers in
// `toolbar.ts`, no canvas state lives here.
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { Tooltip } from "antd";
import {
  Group,
  Hand,
  Image as ImageIcon,
  LoaderCircle,
  LocateFixed,
  MousePointer2,
  Redo2,
  Settings2,
  Sparkles,
  Trash2,
  Type,
  Undo2,
  Upload,
  type LucideIcon,
} from "lucide-react";
import { t, type MessageKey } from "../i18n";
import {
  toolbarItems,
  toolbarLayout,
  type PointerMode,
  type ToolbarButtonId,
  type ToolbarItem,
} from "./toolbar";

export type CanvasToolbarProps = {
  pointerMode: PointerMode;
  canUndo: boolean;
  canRedo: boolean;
  /** Cards selected on the canvas; the delete button names how many. */
  selectedCount: number;
  /** Selected cards a delete would take; the button shows when it is above 0. */
  deletableCount: number;
  canGroup: boolean;
  busy: boolean;
  /** The width of the stage, and of the zoom controls the bar keeps clear of. */
  stageWidth: number;
  zoomWidth: number;
  onAction: (id: ToolbarButtonId) => void;
};

type ButtonView = {
  icon: LucideIcon;
  /** The name in the tooltip (no shortcut); the screen reader name is `label`. */
  name: MessageKey;
};

const VIEWS: Record<ToolbarButtonId, ButtonView> = {
  mode: { icon: Hand, name: "canvas.toolbar.hand" },
  undo: { icon: Undo2, name: "canvas.undo" },
  redo: { icon: Redo2, name: "canvas.redo" },
  focus: { icon: LocateFixed, name: "canvas.toolbar.focus" },
  import: { icon: Upload, name: "canvas.import" },
  addScript: { icon: Type, name: "canvas.addScript" },
  pick: { icon: ImageIcon, name: "canvas.add" },
  generate: { icon: Sparkles, name: "canvas.generateImage" },
  group: { icon: Group, name: "canvas.addGroup" },
  settings: { icon: Settings2, name: "canvas.imageSettings" },
  delete: { icon: Trash2, name: "canvas.remove" },
};

/** "Ctrl+Z" as aria-keyshortcuts wants it. */
function ariaKey(shortcut: string) {
  return shortcut.replace("Ctrl", "Control");
}

export function CanvasToolbar({
  pointerMode,
  canUndo,
  canRedo,
  selectedCount,
  deletableCount,
  canGroup,
  busy,
  stageWidth,
  zoomWidth,
  onAction,
}: CanvasToolbarProps) {
  const items = useMemo(
    () =>
      toolbarItems({
        mode: pointerMode,
        canUndo,
        canRedo,
        selectedCount,
        deletableCount,
        canGroup,
        busy,
      }),
    [
      pointerMode,
      canUndo,
      canRedo,
      selectedCount,
      deletableCount,
      canGroup,
      busy,
    ],
  );

  // The width all the buttons need on one row, measured from the track inside
  // the bar (the bar itself may be held narrower and scroll).
  const trackRef = useRef<HTMLDivElement>(null);
  const [contentWidth, setContentWidth] = useState(0);
  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const measure = () => {
      // Plus the 1px border on both sides of the bar.
      const w = Math.ceil(track.getBoundingClientRect().width) + 2;
      setContentWidth((prev) => (prev === w ? prev : w));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(track);
    return () => ro.disconnect();
  }, []);

  const layout = toolbarLayout({ stageWidth, contentWidth, zoomWidth });
  const style: CSSProperties | undefined = layout
    ? { left: layout.left, width: layout.width, transform: "none" }
    : undefined;
  const className = "canvas-toolbar" + (layout?.scrolls ? " is-scrolling" : "");

  const render = (item: ToolbarItem): ReactNode => {
    if (item.kind === "separator")
      return (
        <span
          key={item.id}
          className="canvas-toolbar-sep"
          role="separator"
          aria-orientation="vertical"
        />
      );
    const view = VIEWS[item.id];
    const select = item.id === "mode" && pointerMode === "select";
    const Icon =
      item.id === "mode" && select
        ? MousePointer2
        : item.id === "import" && busy
          ? LoaderCircle
          : view.icon;
    // The tooltip of the mode button names the mode a click switches to.
    const name = t(
      item.id === "mode" && select ? "canvas.toolbar.select" : view.name,
    );
    const label =
      item.id === "mode"
        ? t(select ? "canvas.mode.select" : "canvas.mode.hand")
        : item.id === "delete" && selectedCount > 0
          ? t("canvas.removeCards", { count: selectedCount })
          : name;
    const tip = (
      <>
        {item.id === "mode"
          ? t(select ? "canvas.toolbar.hand" : "canvas.toolbar.select")
          : name}
        {item.shortcut ? (
          <span className="canvas-toolbar-key">{item.shortcut}</span>
        ) : null}
      </>
    );
    const classes = ["canvas-toolbar-btn"];
    if (item.id === "mode") classes.push("canvas-mode-btn");
    if (item.id === "delete") classes.push("canvas-remove");
    if (item.danger) classes.push("is-danger");
    if (item.pressed) classes.push("is-pressed");
    if (item.id === "import" && busy) classes.push("is-busy");
    return (
      <Tooltip
        key={item.id}
        title={tip}
        placement="top"
        mouseEnterDelay={0.2}
        mouseLeaveDelay={0}
      >
        {/* aria-disabled, not disabled: a disabled button gets no pointer
            events, so its tooltip could not show. */}
        <button
          type="button"
          className={classes.join(" ")}
          aria-label={label}
          aria-disabled={item.enabled ? undefined : true}
          aria-pressed={item.pressed}
          aria-keyshortcuts={
            item.shortcut && item.id !== "mode"
              ? ariaKey(item.shortcut)
              : undefined
          }
          data-pointer-mode={item.id === "mode" ? pointerMode : undefined}
          data-onboarding={item.id === "addScript" ? "add-script" : undefined}
          onClick={() => {
            if (item.enabled) onAction(item.id);
          }}
        >
          <Icon size={16} aria-hidden="true" />
        </button>
      </Tooltip>
    );
  };

  return (
    <div
      className={className}
      style={style}
      role="toolbar"
      aria-label={t("canvas.toolbar.label")}
      data-nodrag
    >
      <div ref={trackRef} className="canvas-toolbar-track">
        {items.map(render)}
      </div>
    </div>
  );
}
