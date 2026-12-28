// The menus of the canvas. Right-click or double-click on blank canvas: the add
// menu, and what is chosen is put there. Right-click on a card: the actions the
// selection bar has for it. The Menu key and Shift + F10 open the same menus
// (useCanvasKeyboard). The listeners are native, on the editor: the browser's
// own menu does not appear on the canvas, but stays in text fields.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from "react";
import { Menu } from "antd";
import {
  Group,
  Image as ImageIcon,
  Sparkles,
  Type,
  Upload,
  type LucideIcon,
} from "lucide-react";
import type { CanvasCard, CanvasLink } from "../api";
import { useI18n } from "../i18n";
import { useHosted } from "../License";
import type { CanvasPoint } from "./addCard";
import { selectionBarIcon } from "./CanvasSelectionBar";
import { GEN_ICONS } from "./GenGlyph";
import { DRAG_SLOP, type View } from "./geometry";
import {
  ACTION_MARKS,
  ADD_MARKS,
  noteMark,
  type AssistMark,
} from "./assistMarks";
import {
  addMenuItems,
  isBlankDoubleClick,
  placeMenu,
  type AddKind,
  type Press,
} from "./menu";
import { deriveSelectionBarActions } from "./selectionBar";
import type { SelectionBarActionId } from "./selectionBar";
import type { AddCardOptions, NewCard } from "./useAddCards";

/** What the add menu is asked for. */
export type AddMenuRequest = {
  /** The canvas point (canvas units): the menu is drawn there, the card put there. */
  at: CanvasPoint;
  /**
   * The new card is linked with this one, when the two go together. 生成图片
   * ignores it and a 分组 is linked to nothing: leave both out of `kinds`.
   */
  linkFrom?: string;
  /** Only these kinds (all of them when left out; none: no menu). */
  kinds?: ReadonlyArray<AddKind>;
  /**
   * Called once when this menu has gone: true when an item was chosen (a
   * window it opens may still be cancelled), false when it was closed without.
   */
  onClose?: (chosen: boolean) => void;
};

type OpenMenu =
  | ({ type: "add" } & AddMenuRequest)
  /** `x`, `y`: window pixels. `ids`: the selection it was opened for. */
  | { type: "card"; x: number; y: number; ids: string };

const ICONS: Record<AddKind, LucideIcon> = {
  script: Type,
  imagegen: GEN_ICONS.imagegen,
  videogen: GEN_ICONS.videogen,
  audiogen: GEN_ICONS.audiogen,
  pick: ImageIcon,
  import: Upload,
  generate: Sparkles,
  group: Group,
};

const TEXT_FIELD = "input, textarea, [contenteditable='true']";
/** On the stage, but not the canvas itself. */
const NOT_BLANK = "[data-card], [data-nodrag], button, a, input, textarea";

const idsKey = (ids: Iterable<string>) => [...ids].sort().join(",");

export function useCanvasMenu({
  root,
  stage,
  view,
  cardEls,
  live,
  cards,
  links,
  selected,
  select,
  blocked,
  busy,
  stopGlide,
  addCard,
  onCardAction,
}: {
  root: RefObject<HTMLElement | null>;
  stage: RefObject<HTMLElement | null>;
  view: MutableRefObject<View>;
  cardEls: MutableRefObject<Map<string, HTMLElement>>;
  live: MutableRefObject<{ selected: Set<string> }>;
  cards: ReadonlyArray<CanvasCard>;
  links: ReadonlyArray<CanvasLink>;
  selected: Set<string>;
  select: (next: Set<string>) => void;
  /** No menu now: a window, the 新手指引, the save conflict or a drag has the floor. */
  blocked: () => boolean;
  /** A zoom under way stops where it is: the menu's point stays put. */
  stopGlide: () => void;
  /** An import or another transfer is under way. */
  busy: boolean;
  addCard: (what: NewCard, opts?: AddCardOptions) => unknown;
  onCardAction: (id: SelectionBarActionId) => void;
}) {
  const { t } = useI18n();
  const hosted = useHosted();
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const box = useRef<HTMLDivElement>(null);
  // Where the keyboard was when the menu opened, and goes back to.
  const origin = useRef<HTMLElement | null>(null);

  // The open menu's `onClose`, until it has been told.
  const closing = useRef<AddMenuRequest["onClose"]>(undefined);
  const show = (next: OpenMenu) => {
    const before = closing.current;
    closing.current = next.type === "add" ? next.onClose : undefined;
    before?.(false);
    stopGlide();
    const at = document.activeElement;
    if (!box.current?.contains(at))
      origin.current =
        at instanceof HTMLElement && at !== document.body ? at : null;
    setMenu(next);
  };
  const focusBack = () => {
    const el = origin.current;
    (el?.isConnected ? el : stage.current)?.focus({ preventScroll: true });
  };
  /** The menu goes; a focus still in it goes back to where it came from. */
  const dismiss = (chosen = false) => {
    const done = closing.current;
    // First: moving the focus comes back here, through the menu's blur.
    closing.current = undefined;
    if (box.current?.contains(document.activeElement)) focusBack();
    setMenu(null);
    done?.(chosen);
  };

  /** The add menu at a canvas point; false when there is none now. */
  const openAdd = (request: AddMenuRequest) => {
    if (blocked() || !addMenuItems(request.kinds, hosted).length) return false;
    // With cards selected, 分组 would wrap them and 生成图片 would take their
    // pictures: what is added from here is new, so nothing stays selected.
    // (A linked card's menu keeps the selection: closed without a choice, the
    // focus goes back to the handle of the card that is still selected.)
    if (!request.linkFrom && live.current.selected.size) select(new Set());
    show({ type: "add", ...request });
    return true;
  };
  const openCard = (id: string, x: number, y: number) => {
    let ids = live.current.selected;
    if (!ids.has(id)) {
      ids = new Set([id]);
      select(ids);
    }
    show({ type: "card", x, y, ids: idsKey(ids) });
  };
  const pointAt = (x: number, y: number): CanvasPoint => {
    const r = stage.current!.getBoundingClientRect();
    const v = view.current;
    return { x: (x - r.left - v.x) / v.k, y: (y - r.top - v.y) / v.k };
  };
  /** The Menu key or Shift + F10, with the focus on `target`. */
  const openFromKeyboard = (target: Element) => {
    if (blocked() || !stage.current) return;
    const id =
      target.closest<HTMLElement>("[data-card]")?.dataset.card ??
      [...live.current.selected][0];
    const r = stage.current.getBoundingClientRect();
    const middle = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    if (!id) {
      openAdd({ at: pointAt(middle.x, middle.y) });
      return;
    }
    // By the card; a card out of view has its menu in the middle.
    const c = cardEls.current.get(id)?.getBoundingClientRect();
    const seen =
      c &&
      c.right > r.left &&
      c.left < r.right &&
      c.bottom > r.top &&
      c.top < r.bottom;
    openCard(
      id,
      seen ? Math.max(r.left, c.left) + 24 : middle.x,
      seen ? Math.max(r.top, c.top) + 24 : middle.y,
    );
  };

  const api = useRef({ openAdd, openCard, pointAt, blocked, dismiss });
  api.current = { openAdd, openCard, pointAt, blocked, dismiss };

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    let presses: Press[] = [];
    const onStage = (target: Element) => !!stage.current?.contains(target);
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const target = e.target as Element;
      presses = [
        ...presses.slice(-1),
        {
          x: e.clientX,
          y: e.clientY,
          blank: onStage(target) && !target.closest(NOT_BLANK),
        },
      ];
    };
    // (The press captures the pointer, so the double click's own target says
    // nothing: what was under the two presses counts.)
    // A press that moved as far as a drag does is no half of a double click.
    const move = (e: PointerEvent) => {
      const press = presses[presses.length - 1];
      if (
        press &&
        e.buttons & 1 &&
        Math.hypot(e.clientX - press.x, e.clientY - press.y) >= DRAG_SLOP
      )
        press.blank = false;
    };
    const double = (e: MouseEvent) => {
      // Shift is for selecting (box select).
      if (e.shiftKey) return;
      const end = { x: e.clientX, y: e.clientY };
      if (e.button !== 0 || !isBlankDoubleClick(presses, end)) return;
      presses = [];
      api.current.openAdd({ at: api.current.pointAt(e.clientX, e.clientY) });
    };
    const context = (e: MouseEvent) => {
      const target = e.target as Element;
      // The bar above the canvas keeps the browser's ways.
      if (!target.closest(".canvas-body") || target.closest(TEXT_FIELD)) return;
      e.preventDefault();
      // A keyboard's own event (no right button): useCanvasKeyboard opens those.
      const type = (e as PointerEvent).pointerType;
      if (e.button !== 2 && type !== "touch" && type !== "pen") return;
      if (!onStage(target) || api.current.blocked()) return;
      const card = target.closest<HTMLElement>("[data-card]")?.dataset.card;
      if (card) api.current.openCard(card, e.clientX, e.clientY);
      else if (!target.closest(NOT_BLANK))
        api.current.openAdd({ at: api.current.pointAt(e.clientX, e.clientY) });
    };
    el.addEventListener("pointerdown", down, true);
    el.addEventListener("pointermove", move, true);
    el.addEventListener("dblclick", double);
    el.addEventListener("contextmenu", context);
    return () => {
      el.removeEventListener("pointerdown", down, true);
      el.removeEventListener("pointermove", move, true);
      el.removeEventListener("dblclick", double);
      el.removeEventListener("contextmenu", context);
    };
  }, [root, stage]);

  // A press elsewhere, the wheel or a new window size: the menu goes (its point
  // would be stale). The focus stays with whatever was pressed.
  const open = menu !== null;
  useEffect(() => {
    if (!open) return;
    const gone = () => api.current.dismiss();
    const outside = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) gone();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("wheel", outside, true);
    window.addEventListener("resize", gone);
    window.addEventListener("blur", gone);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("wheel", outside, true);
      window.removeEventListener("resize", gone);
      window.removeEventListener("blur", gone);
    };
  }, [open]);

  // What it was opened for is over: something else has the floor, or the
  // selection the card menu is about changed.
  const stale =
    !!menu &&
    (blocked() ||
      (menu.type === "card" &&
        menu.ids !==
          idsKey(cards.flatMap((c) => (selected.has(c.id) ? [c.id] : [])))));
  useLayoutEffect(() => {
    if (stale) api.current.dismiss();
  }, [stale]);

  // Placed and focused as soon as it is in the page.
  useLayoutEffect(() => {
    const el = box.current;
    if (!menu || !el || !stage.current) return;
    let point: { x: number; y: number };
    if (menu.type === "card") point = menu;
    else {
      const r = stage.current.getBoundingClientRect();
      const v = view.current;
      point = {
        x: r.left + v.x + menu.at.x * v.k,
        y: r.top + v.y + menu.at.y * v.k,
      };
    }
    const spot = placeMenu(
      point,
      { w: el.offsetWidth, h: el.offsetHeight },
      { w: window.innerWidth, h: window.innerHeight },
    );
    el.style.left = `${spot.x}px`;
    el.style.top = `${spot.y}px`;
    // The first that can be used; with none, the first: Esc still works there.
    const first =
      el.querySelector<HTMLElement>(
        '[role="menuitem"]:not(.canvas-menu-is-off)',
      ) ?? el.querySelector<HTMLElement>('[role="menuitem"]');
    first?.focus({ preventScroll: true });
  }, [menu]);

  // antd's `disabled` would take an off item out of the arrow keys' way, and its
  // reason with it: the item stays, says aria-disabled itself and does nothing.
  useLayoutEffect(() => {
    for (const item of box.current?.querySelectorAll('[role="menuitem"]') ?? [])
      if (item.classList.contains("canvas-menu-is-off"))
        item.setAttribute("aria-disabled", "true");
      else item.removeAttribute("aria-disabled");
  });

  const run = (key: string) => {
    if (!menu) return;
    const item = box.current?.querySelector(`[data-menu-key="${key}"]`);
    if (item?.closest(".canvas-menu-is-off")) return;
    // Back first: a window that opens remembers where to return to, and a text
    // that opens for typing takes the focus after this.
    dismiss(true);
    if (menu.type === "add" && menu.linkFrom && live.current.selected.size)
      select(new Set());
    if (menu.type === "card") onCardAction(key as SelectionBarActionId);
    else
      addCard({ kind: key as AddKind } as NewCard, {
        at: menu.at,
        linkFrom: menu.linkFrom,
      });
    // The card the focus was on may be gone (删除, 解散分组).
    window.setTimeout(() => {
      if (document.activeElement === document.body)
        stage.current?.focus({ preventScroll: true });
    }, 0);
  };

  // Arrows, Home and End are antd's; the rest is done here.
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      dismiss();
    } else if (e.key === "Tab") {
      // On from where the menu was opened.
      dismiss();
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      // (The default, so no newline lands in the text that opens.)
      const item = (e.target as HTMLElement).closest<HTMLElement>(
        '[role="menuitem"]',
      );
      if (!e.repeat) item?.click();
    } else return;
    e.stopPropagation();
  };

  let element: ReactNode = null;
  if (menu) {
    // An item that is off says why under its name, and so in its name too
    // (antd puts a tooltip id of its own in `aria-describedby`).
    const entry = (
      key: string,
      name: string,
      icon: ReactNode,
      off: string,
      danger = false,
      mark: AssistMark | undefined = undefined,
      note = "",
    ) => ({
      key,
      icon,
      danger,
      className:
        [off && "canvas-menu-is-off", note && "canvas-menu-has-note"]
          .filter(Boolean)
          .join(" ") || undefined,
      label: (
        <span data-menu-key={key} {...mark}>
          {name}
          {note && (
            <>
              {" "}
              <span className="canvas-picture-note" {...noteMark("about")}>
                {note}
              </span>
            </>
          )}
          {off && (
            <span className="canvas-menu-off" {...noteMark("off")}>
              {off}
            </span>
          )}
        </span>
      ),
    });
    const items =
      menu.type === "add"
        ? addMenuItems(menu.kinds, hosted).map(
            ({ kind, labelKey, noteKey }) => {
              const Icon = ICONS[kind];
              return entry(
                kind,
                t(labelKey),
                <span className="anticon">
                  <Icon size={14} aria-hidden="true" />
                </span>,
                kind === "import" && busy ? t("canvas.menu.busy") : "",
                false,
                ADD_MARKS[kind],
                noteKey ? t(noteKey) : "",
              );
            },
          )
        : deriveSelectionBarActions(
            cards.filter((c) => selected.has(c.id)),
            links,
          ).map((a) =>
            // Off on the bar is off here, for the same reason.
            entry(
              a.id,
              t(a.labelKey),
              selectionBarIcon(a.icon),
              a.offKey ? t(a.offKey) : "",
              !!a.danger,
              ACTION_MARKS[a.id],
            ),
          );
    element = (
      <div
        ref={box}
        className="canvas-menu"
        data-canvas-menu={menu.type}
        // The canvas's keys are not for the cards while the menu has the focus.
        onKeyDownCapture={onKey}
        onKeyDown={(e) => e.stopPropagation()}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) dismiss();
        }}
      >
        <Menu
          // A new menu for a new place: nothing stays highlighted.
          key={
            menu.type === "add"
              ? `${menu.at.x},${menu.at.y}`
              : `${menu.x},${menu.y}`
          }
          aria-label={t(
            menu.type === "add"
              ? "canvas.menu.add"
              : "canvas.selectionBar.label",
          )}
          selectable={false}
          items={items}
          onClick={({ key }) => run(key)}
        />
      </div>
    );
  }

  return {
    element,
    open: !!menu,
    // The same function for good: a caller may keep it.
    openAdd: useCallback(
      (request: AddMenuRequest) => api.current.openAdd(request),
      [],
    ),
    openFromKeyboard,
  };
}
