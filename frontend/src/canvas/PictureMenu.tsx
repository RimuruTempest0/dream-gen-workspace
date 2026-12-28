// The menu of the toolbar's 图片 button (0.9.21): the four ways to put pictures on
// the canvas, each with a line that says what it does, above the bar. It is a
// canvas menu (useCanvasMenu) in looks and keys; it is not inside the bar, which
// would clip it where it scrolls.
import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import { Menu } from "antd";
import {
  Image as ImageIcon,
  Sparkles,
  Upload,
  type LucideIcon,
} from "lucide-react";
import { t, type MessageKey } from "../i18n";
import { noteMark, PICTURE_MARKS } from "./assistMarks";
import { GEN_ICONS } from "./GenGlyph";
import {
  pictureEntries,
  pictureMenuPlace,
  type PictureEntryId,
} from "./toolbar";

const VIEWS: Record<
  PictureEntryId,
  { icon: LucideIcon; name: MessageKey; note: MessageKey }
> = {
  pick: {
    icon: ImageIcon,
    name: "canvas.add",
    note: "canvas.entry.images.desc",
  },
  import: {
    icon: Upload,
    name: "canvas.import",
    note: "canvas.picture.importNote",
  },
  imagegen: {
    icon: GEN_ICONS.imagegen,
    name: "canvas.make.imagegen",
    note: "canvas.picture.cardNote",
  },
  generate: {
    icon: Sparkles,
    name: "canvas.picture.many",
    note: "canvas.picture.manyNote",
  },
};

/** The widest the canvas menu gets, and the room kept round this one. */
const MAX_WIDTH = 320;
const GAP = 8;

export function PictureMenu({
  trigger,
  stageWidth,
  busy,
  start,
  onChoose,
  onClose,
}: {
  /** The 图片 button, inside the bar. */
  trigger: RefObject<HTMLButtonElement | null>;
  /** The width of the stage the menu stays in. */
  stageWidth: number;
  /** An import or another transfer is under way. */
  busy: boolean;
  /** Which entry takes the keyboard when it opens. */
  start: "first" | "last";
  onChoose: (id: PictureEntryId) => void;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const entries = pictureEntries(busy);

  /** The menu goes; a focus still in it goes back to its button. */
  const dismiss = () => {
    if (box.current?.contains(document.activeElement))
      trigger.current?.focus({ preventScroll: true });
    onClose();
  };
  const latest = useRef(dismiss);
  latest.current = dismiss;

  // Placed before it is seen, and again when the bar has moved.
  useLayoutEffect(() => {
    const el = box.current;
    const button = trigger.current;
    const bar = button?.closest<HTMLElement>(".canvas-toolbar");
    const stage = bar?.offsetParent?.getBoundingClientRect();
    if (!el || !button || !bar || !stage) return;
    const barTop = bar.getBoundingClientRect().top;
    el.style.maxWidth = `${Math.min(MAX_WIDTH, stageWidth - 2 * GAP)}px`;
    el.style.maxHeight = `${barTop - stage.top - 2 * GAP}px`;
    const spot = pictureMenuPlace({
      button: button.getBoundingClientRect(),
      barTop,
      stage: { left: stage.left, top: stage.top, width: stageWidth },
      menu: { w: el.offsetWidth, h: el.offsetHeight },
      gap: GAP,
      margin: GAP,
    });
    el.style.left = `${spot.left}px`;
    el.style.top = `${spot.top}px`;
  });

  // The keyboard goes in only when it was on the button: a press made through
  // the page (the 协作助手's) takes nobody's keyboard.
  useLayoutEffect(() => {
    if (document.activeElement !== trigger.current) return;
    const items =
      box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    items?.[start === "first" ? 0 : items.length - 1]?.focus({
      preventScroll: true,
    });
  }, []);

  // antd's `disabled` would take an off item out of the arrow keys' way, and its
  // reason with it: the item stays, says aria-disabled itself and does nothing.
  useLayoutEffect(() => {
    for (const item of box.current?.querySelectorAll('[role="menuitem"]') ?? [])
      if (item.classList.contains("canvas-menu-is-off"))
        item.setAttribute("aria-disabled", "true");
      else item.removeAttribute("aria-disabled");
  });

  // Escape closes it wherever the keyboard is (the 协作助手 opens it without
  // taking the person's), and does nothing else: not the cards' selection, not
  // a text that is being typed. The assistant's own Escape is aimed at an entry;
  // one it aims elsewhere is not for this menu.
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      if (!e.isTrusted && !box.current?.contains(e.target as Node)) return;
      e.preventDefault();
      e.stopPropagation();
      latest.current();
    };
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  }, []);

  // A press or the keyboard elsewhere, the wheel, a new window size: it goes.
  useEffect(() => {
    const gone = () => latest.current();
    const outside = (e: Event) => {
      const at = e.target as Node;
      if (!box.current?.contains(at) && !trigger.current?.contains(at)) gone();
    };
    const events = ["pointerdown", "wheel", "focusin"] as const;
    for (const type of events) document.addEventListener(type, outside, true);
    window.addEventListener("resize", gone);
    window.addEventListener("blur", gone);
    return () => {
      for (const type of events)
        document.removeEventListener(type, outside, true);
      window.removeEventListener("resize", gone);
      window.removeEventListener("blur", gone);
    };
  }, [trigger]);

  const run = (id: PictureEntryId) => {
    if (!entries.find((e) => e.id === id)?.enabled) return;
    // Back first: a window that opens remembers where to return to.
    dismiss();
    onChoose(id);
  };

  // Arrows, Home and End are antd's; Escape is above; the rest is done here.
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Tab") {
      // On from the button.
      dismiss();
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const item = (e.target as HTMLElement).closest<HTMLElement>(
        '[role="menuitem"]',
      );
      if (!e.repeat) item?.click();
    } else return;
    e.stopPropagation();
  };

  return (
    <div
      ref={box}
      className="canvas-menu canvas-picture-menu"
      data-canvas-menu="picture"
      data-nodrag
      // The canvas's keys are not for the cards while the menu has the focus.
      onKeyDownCapture={onKey}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <Menu
        aria-label={t("canvas.picture")}
        selectable={false}
        items={entries.map(({ id, enabled }) => {
          const { icon: Icon, name, note } = VIEWS[id];
          return {
            key: id,
            className: enabled ? undefined : "canvas-menu-is-off",
            icon: (
              <span className="anticon">
                <Icon size={14} aria-hidden="true" />
              </span>
            ),
            label: (
              <span>
                {t(name)}{" "}
                <span
                  className="canvas-picture-note"
                  {...noteMark(enabled ? "about" : "off")}
                >
                  {t(enabled ? note : "canvas.menu.busy")}
                </span>
              </span>
            ),
            // On the item itself, where the assistant reads them.
            ...PICTURE_MARKS[id],
          };
        })}
        onClick={({ key }) => run(key as PictureEntryId)}
      />
    </div>
  );
}
