// The menus of the canvas. Right-click or double-click on blank canvas: the add
// menu, and what is chosen is put there. Right-click on a card: the actions the
// selection bar has for it. The Menu key and Shift + F10 open the same menus
// (useCanvasKeyboard). The listeners are native, on the editor: the browser's
// own menu does not appear on the canvas, but stays in text fields.
import {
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
import type { CanvasPoint } from "./addCard";
import { selectionBarIcon } from "./CanvasSelectionBar";
import type { View } from "./geometry";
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
  /** The new card is linked with this one, when the two go together. */
  linkFrom?: string;
  /** Only these kinds (all of them when left out; none: no menu). */
  kinds?: ReadonlyArray<AddKind>;
};

type OpenMenu =
  | ({ type: "add" } & AddMenuRequest)
  /** `x`, `y`: window pixels. `ids`: the selection it was opened for. */
  | { type: "card"; x: number; y: number; ids: string };

const ICONS: Record<AddKind, LucideIcon> = {
  script: Type,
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
  /** An import or another transfer is under way. */
  busy: boolean;
  addCard: (what: NewCard, opts?: AddCardOptions) => unknown;
  onCardAction: (id: SelectionBarActionId) => void;
}) {
  const { t } = useI18n();
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const box = useRef<HTMLDivElement>(null);
  // Where the keyboard was when the menu opened, and goes back to.
  const origin = useRef<HTMLElement | null>(null);

  const show = (next: OpenMenu) => {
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
  const close = () => {
    focusBack();
    setMenu(null);
  };

  /** The add menu at a canvas point. */
  const openAdd = (request: AddMenuRequest) => {
    if (blocked() || !addMenuItems(request.kinds).length) return;
    // With cards selected, 分组 would wrap them and 生成图片 would take their
    // pictures: what is added from here is new, so nothing stays selected.
    if (live.current.selected.size) select(new Set());
    show({ type: "add", ...request });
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
    if (!id) return openAdd({ at: pointAt(middle.x, middle.y) });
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

  const api = useRef({ openAdd, openCard, pointAt, blocked });
  api.current = { openAdd, openCard, pointAt, blocked };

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
    const double = (e: MouseEvent) => {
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
    el.addEventListener("dblclick", double);
    el.addEventListener("contextmenu", context);
    return () => {
      el.removeEventListener("pointerdown", down, true);
      el.removeEventListener("dblclick", double);
      el.removeEventListener("contextmenu", context);
    };
  }, [root, stage]);

  // A press elsewhere, the wheel or a new window size: the menu goes (its point
  // would be stale). The focus stays with whatever was pressed.
  const open = menu !== null;
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setMenu(null);
    };
    const gone = () => setMenu(null);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("wheel", outside, true);
    window.addEventListener("resize", gone);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("wheel", outside, true);
      window.removeEventListener("resize", gone);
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
  useEffect(() => {
    if (stale) setMenu(null);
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
    el.querySelector<HTMLElement>(
      '[role="menuitem"]:not([aria-disabled="true"])',
    )?.focus({ preventScroll: true });
  }, [menu]);

  const run = (key: string) => {
    if (!menu) return;
    // Back first: a window that opens remembers where to return to, and a text
    // that opens for typing takes the focus after this.
    close();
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
      close();
    } else if (e.key === "Tab") {
      // On from where the menu was opened.
      close();
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      // (The default, so no newline lands in the text that opens.)
      const item = (e.target as HTMLElement).closest<HTMLElement>(
        '[role="menuitem"]:not([aria-disabled="true"])',
      );
      if (!e.repeat) item?.click();
    } else return;
    e.stopPropagation();
  };

  let element: ReactNode = null;
  if (menu && !stale) {
    const items =
      menu.type === "add"
        ? addMenuItems(menu.kinds).map(({ kind, labelKey }) => {
            const Icon = ICONS[kind];
            return {
              key: kind,
              label: t(labelKey),
              icon: (
                <span className="anticon">
                  <Icon size={14} aria-hidden="true" />
                </span>
              ),
              disabled: kind === "import" && busy,
              danger: false,
            };
          })
        : deriveSelectionBarActions(
            cards.filter((c) => selected.has(c.id)),
            links,
          ).map((a) => ({
            key: a.id,
            // Off on the bar is off here, with the same reason under its name.
            label: a.offKey ? (
              <>
                {t(a.labelKey)}
                <span className="canvas-menu-off">{t(a.offKey)}</span>
              </>
            ) : (
              t(a.labelKey)
            ),
            icon: selectionBarIcon(a.icon),
            disabled: !!a.offKey,
            danger: !!a.danger,
          }));
    element = (
      <div
        ref={box}
        className="canvas-menu"
        data-canvas-menu={menu.type}
        // The canvas's keys are not for the cards while the menu has the focus.
        onKeyDownCapture={onKey}
        onKeyDown={(e) => e.stopPropagation()}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setMenu(null);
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

  return { element, open: !!element, openAdd, openFromKeyboard };
}
