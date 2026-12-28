// The bottom floating toolbar of the canvas editor (0.9.12): a frosted pill of
// icon-only buttons in groups. It only draws what the page hands it and calls
// back; the items and where the bar sits come from the pure helpers in
// `toolbar.ts`, no canvas state lives here.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CSSProperties, ReactNode, RefObject } from "react";
import { Tooltip } from "antd";
import {
  Group,
  Hand,
  Image as ImageIcon,
  LayoutGrid,
  LoaderCircle,
  LocateFixed,
  MousePointer2,
  Redo2,
  Settings2,
  Trash2,
  Type,
  Undo2,
  type LucideIcon,
} from "lucide-react";
import { t, type MessageKey } from "../i18n";
import {
  toolbarItems,
  toolbarLayout,
  type PointerMode,
  type ToolbarAction,
  type ToolbarButton,
  type ToolbarButtonId,
  type ToolbarItem,
  type ToolbarState,
} from "./toolbar";
import { GEN_ICONS } from "./GenGlyph";
import { PictureMenu } from "./PictureMenu";
import { useTabbed } from "./useTabbed";
import { TOOLBAR_MARKS } from "./assistMarks";
import { CANVAS_TIP } from "./tooltip";

export type CanvasToolbarProps = {
  pointerMode: PointerMode;
  canUndo: boolean;
  canRedo: boolean;
  /** Cards selected on the canvas. */
  selectedCount: number;
  /** Selected cards a delete would take; the button shows when it is above 0. */
  deletableCount: number;
  busy: boolean;
  arrangeBlocked?: ToolbarState["arrangeBlocked"];
  /** The hosted edition: no 音频生成. */
  hosted: boolean;
  /** A 文字稿 is selected: a delete takes its shots and final video with it. */
  scriptSelected?: boolean;
  /** The width of the stage, and of the zoom controls the bar keeps clear of. */
  stageWidth: number;
  zoomWidth: number;
  onAction: (id: ToolbarAction) => void;
};

/** How a button looks and reads; what it is now comes from its item. */
type ButtonView = {
  icon: (item: ToolbarButton) => LucideIcon;
  /** The name a screen reader reads. */
  label: (item: ToolbarButton) => string;
  /** The first line of the tooltip when it is not the label. */
  tip?: (item: ToolbarButton) => string;
  /** A second, muted line in the tooltip. */
  note?: (item: ToolbarButton) => string;
  /** The key stands after the second line: it does what that line says. */
  keyInNote?: boolean;
  className?: string;
  data?: (item: ToolbarButton) => Record<string, string>;
};

const plain = (
  icon: LucideIcon,
  name: MessageKey,
  extra: Partial<ButtonView> = {},
): ButtonView => ({ icon: () => icon, label: () => t(name), ...extra });

/** What a drag on the blank canvas does: in box select, or without it. */
const modeName = (selecting: boolean) =>
  t(selecting ? "canvas.toolbar.select" : "canvas.toolbar.hand");

const VIEWS: Record<ToolbarButtonId, ButtonView> = {
  // A toggle: its name stays, aria-pressed says whether box select is on, the
  // icon is the mode now; the tooltip says the mode now, then what a click does.
  mode: {
    icon: (i) => (i.pressed ? MousePointer2 : Hand),
    label: () => t("canvas.toolbar.select"),
    tip: (i) => t("canvas.toolbar.now", { name: modeName(!!i.pressed) }),
    note: (i) => t("canvas.toolbar.next", { name: modeName(!i.pressed) }),
    keyInNote: true,
    className: "canvas-mode-btn",
    data: (i) => ({ "data-pointer-mode": i.pressed ? "select" : "hand" }),
  },
  undo: plain(Undo2, "canvas.undo"),
  redo: plain(Redo2, "canvas.redo"),
  focus: plain(LocateFixed, "canvas.toolbar.focus"),
  arrange: plain(LayoutGrid, "canvas.arrange.button", {
    data: () => ({ "data-arrange": "" }),
  }),
  addScript: plain(Type, "canvas.addScript", {
    data: () => ({ "data-onboarding": "add-script" }),
  }),
  // Opens the menu of the four ways to add pictures (PictureMenu).
  picture: {
    ...plain(ImageIcon, "canvas.picture"),
    icon: (i) => (i.busy ? LoaderCircle : ImageIcon),
  },
  videogen: plain(GEN_ICONS.videogen, "canvas.make.videogen"),
  audiogen: plain(GEN_ICONS.audiogen, "canvas.make.audiogen"),
  group: plain(Group, "canvas.addGroup"),
  settings: plain(Settings2, "canvas.imageSettings"),
  delete: {
    ...plain(Trash2, "canvas.remove"),
    label: (i) => t("canvas.removeCards", { count: i.count ?? 0 }),
    tip: () => t("canvas.remove"),
    note: () => t("canvas.removeNote"),
    className: "canvas-remove",
  },
};

/** "Ctrl+Z" as aria-keyshortcuts wants it. */
function ariaKey(shortcut: string) {
  return shortcut.replace("Ctrl", "Control");
}

/**
 * What toolbarLayout needs, measured from the track inside the bar (the bar
 * itself may be held narrower and scroll): the width without delete, plus the
 * 1px border on both sides of the bar, and what delete and its separator add.
 * Neither changes with the selection, so the bar is in its place in the same
 * frame as delete joins it.
 */
function useBarSizes(track: RefObject<HTMLElement | null>) {
  const [sizes, setSizes] = useState({ rest: 0, extra: 0 });
  const measure = useCallback(() => {
    const el = track.current;
    const sep = el?.querySelector<HTMLElement>(".canvas-toolbar-sep");
    const button = el?.querySelector<HTMLElement>(".canvas-toolbar-btn");
    if (!el || !sep || !button) return;
    const margins = getComputedStyle(sep);
    const extra = Math.ceil(
      2 * parseFloat(getComputedStyle(el).columnGap) +
        sep.offsetWidth +
        parseFloat(margins.marginLeft) +
        parseFloat(margins.marginRight) +
        button.offsetWidth,
    );
    const rest =
      Math.ceil(el.getBoundingClientRect().width) +
      2 -
      (el.querySelector(".canvas-remove") ? extra : 0);
    setSizes((now) =>
      now.rest === rest && now.extra === extra ? now : { rest, extra },
    );
  }, [track]);
  useLayoutEffect(() => {
    const el = track.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [track, measure]);
  return sizes;
}

export function CanvasToolbar({
  pointerMode,
  canUndo,
  canRedo,
  selectedCount,
  deletableCount,
  busy,
  arrangeBlocked,
  hosted,
  scriptSelected,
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
        busy,
        arrangeBlocked,
        hosted,
      }),
    [
      pointerMode,
      canUndo,
      canRedo,
      selectedCount,
      deletableCount,
      busy,
      arrangeBlocked,
      hosted,
    ],
  );

  const trackRef = useRef<HTMLDivElement>(null);
  const { rest, extra } = useBarSizes(trackRef);

  // Which button's tooltip is open: under the pointer, or under the keyboard
  // after Tab (not whenever focus comes back to a button, where it would lie
  // over other things).
  const [tipFor, setTipFor] = useState<ToolbarButtonId | null>(null);
  const tabbed = useTabbed();
  // The open tooltip was opened by focus: Escape then only closes it, and does
  // not also reach the canvas (which would drop the selection).
  const byFocus = useRef(false);
  // The 图片 menu, when open: which of its entries takes the keyboard. No
  // tooltip of the bar shows meanwhile: it would lie over the menu.
  const [menu, setMenu] = useState<"first" | "last" | null>(null);
  const picture = useRef<HTMLButtonElement>(null);
  const openMenu = (start: "first" | "last") => {
    // (An Escape is the menu's now.)
    byFocus.current = false;
    setTipFor(null);
    setMenu(start);
  };
  useEffect(() => {
    const close = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (byFocus.current) e.stopPropagation();
      byFocus.current = false;
      setTipFor(null);
    };
    document.addEventListener("keydown", close, true);
    return () => document.removeEventListener("keydown", close, true);
  }, []);

  const layout = toolbarLayout({
    stageWidth,
    contentWidth: rest,
    extra,
    deleting: deletableCount > 0,
    zoomWidth,
  });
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
    const label = view.label(item);
    const Icon = view.icon(item);
    // What would hold up 整理画布; a button that only wants a card selected
    // holds no edit open (below).
    const blocked =
      item.reason && item.reason !== "selection" ? item.reason : undefined;
    const reason = blocked
      ? t(`canvas.arrange.blocked.${blocked}`)
      : item.reason
        ? t("canvas.toolbar.needSelection")
        : undefined;
    const note =
      item.id === "delete" && scriptSelected
        ? t("canvas.removeNoteScript")
        : view.note?.(item);
    const key = item.shortcut ? (
      <span className="canvas-toolbar-key">{item.shortcut}</span>
    ) : null;
    const tip = (
      <>
        <div>
          {view.tip ? view.tip(item) : label}
          {view.keyInNote ? null : key}
        </div>
        {note ? (
          <div className="canvas-toolbar-note">
            {note}
            {view.keyInNote ? key : null}
          </div>
        ) : null}
        {reason ? <div className="canvas-toolbar-note">{reason}</div> : null}
      </>
    );
    const classes = ["canvas-toolbar-btn"];
    if (view.className) classes.push(view.className);
    if (item.danger) classes.push("is-danger");
    if (item.pressed) classes.push("is-pressed");
    if (item.busy) classes.push("is-busy");
    const opensMenu = item.id === "picture";
    return (
      <Tooltip
        key={item.id}
        title={tip}
        placement="top"
        open={!menu && tipFor === item.id}
        onOpenChange={(open) => {
          // Under the pointer, or gone: either way not the keyboard's any more.
          if (open ? tipFor !== item.id : tipFor === item.id)
            byFocus.current = false;
          setTipFor((now) => (open ? item.id : now === item.id ? null : now));
        }}
        {...CANVAS_TIP}
      >
        {/* aria-disabled, not disabled: a disabled button gets no pointer
            events, so its tooltip could not show. */}
        <button
          ref={opensMenu ? picture : undefined}
          type="button"
          className={classes.join(" ")}
          aria-haspopup={opensMenu ? "menu" : undefined}
          aria-expanded={opensMenu ? !!menu : undefined}
          onKeyDown={
            opensMenu
              ? (e) => {
                  // (Enter and Space are the button's own click.)
                  if (e.key === "ArrowUp") openMenu("last");
                  else if (e.key === "ArrowDown") openMenu("first");
                  // A held Enter would open and shut it.
                  else if (!(e.key === "Enter" && e.repeat)) return;
                  e.preventDefault();
                }
              : undefined
          }
          // The reason is part of the name: the tooltip takes over
          // aria-describedby, so a description would not be read.
          aria-label={reason ? `${label} — ${reason}` : label}
          aria-disabled={item.enabled ? undefined : true}
          // Pressing a button that says "not while a card is being edited"
          // must not end that edit.
          onMouseDown={blocked ? (e) => e.preventDefault() : undefined}
          aria-pressed={item.pressed}
          aria-keyshortcuts={item.shortcut ? ariaKey(item.shortcut) : undefined}
          {...view.data?.(item)}
          {...TOOLBAR_MARKS[item.id]}
          // A keyboard user reads here why a button is off.
          onFocus={(e) => {
            if (tabbed.current && e.currentTarget.matches(":focus-visible")) {
              byFocus.current = true;
              setTipFor(item.id);
            }
          }}
          onBlur={() => {
            if (tipFor === item.id) byFocus.current = false;
            setTipFor((now) => (now === item.id ? null : now));
          }}
          onClick={() => {
            if (item.id === "picture") {
              if (menu) setMenu(null);
              else openMenu("first");
            } else if (item.enabled) onAction(item.id);
          }}
        >
          <Icon size={16} aria-hidden="true" />
        </button>
      </Tooltip>
    );
  };

  return (
    <>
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
      {menu && (
        <PictureMenu
          trigger={picture}
          stageWidth={stageWidth}
          busy={busy}
          start={menu}
          onChoose={onAction}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
}
