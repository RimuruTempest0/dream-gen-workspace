// Picture files dragged onto the canvas become image cards where they are let
// go, all of them in one undo step. Nothing here is paid: the pictures are only
// saved (ImportCanvasImage, the same way a pasted one is).
//
// The stage takes the drag; everything over it (toolbar, panels, windows) is not
// inside it, so a drop there is refused by the app's guard (fileDrop.ts).
import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type MutableRefObject,
  type ReactNode,
} from "react";
import { call, type Asset } from "../api";
import { useI18n } from "../i18n";
import { addRefusal, type CanvasPoint } from "./addCard";
import { canvasErrorText } from "./errors";
import {
  DROP_MAX_PICTURES,
  isFileDrag,
  isInnerDrag,
  sortDrop,
} from "./fileDrop";
import { boundsOf, type Size, type View } from "./geometry";
import type { History } from "./history";
import { hasOpenCanvasModal, typing, type CanvasWindows } from "./keyScope";
import { revealView } from "./tour";
import type { useAddCards } from "./useAddCards";
import { VIEW_MS } from "./useZoomGlide";

/** Room kept round the new cards, and under them for the toolbar (pixels). */
const ROOM = { pad: 24, below: 56 };
/** How many skipped files a notice names. */
const NAMED = 5;
/** What the customer does while a drop is read in: the view is theirs then. */
const OWN_MOVES = ["pointerdown", "wheel", "keydown"] as const;

const dataURL = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error(file.name));
    reader.readAsDataURL(file);
  });

export function useCanvasDrop({
  canvasID,
  live,
  opening,
  hist,
  view,
  canvasPointAt,
  addCard,
  warnCardsMax,
  glideTo,
  announce,
  notification,
}: {
  canvasID: string;
  live: MutableRefObject<CanvasWindows & { size: Size }>;
  /** A window of the canvas is on its way. */
  opening: MutableRefObject<boolean>;
  hist: MutableRefObject<History>;
  view: MutableRefObject<View>;
  canvasPointAt: (e: { clientX: number; clientY: number }) => CanvasPoint;
  addCard: ReturnType<typeof useAddCards>["addCard"];
  warnCardsMax: () => void;
  glideTo: (next: View, ms?: number) => void;
  announce: (text: string) => void;
  notification: {
    warning: (m: {
      message: string;
      description?: ReactNode;
      duration?: number;
    }) => void;
  };
}) {
  const { t } = useI18n();
  const [over, setOver] = useState(false);
  /** Which file of how many is being added. */
  const [adding, setAdding] = useState<{ n: number; total: number } | null>(
    null,
  );
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Files from outside, over the canvas itself, with no window open.
  const takes = (e: DragEvent<HTMLElement>) =>
    isFileDrag(e.dataTransfer.types) &&
    !isInnerDrag() &&
    // (React events also come through portals, whose DOM is elsewhere.)
    e.currentTarget.contains(e.target as Node) &&
    !opening.current &&
    !hasOpenCanvasModal(live.current);

  // Names the files a drop left out; stays until it is closed.
  const tell = (lines: string[], beyond: number) => {
    if (!lines.length && !beyond) return;
    const shown = lines.slice(0, NAMED);
    if (lines.length > NAMED)
      shown.push(t("canvas.drop.more", { count: lines.length - NAMED }));
    if (beyond)
      shown.push(
        t("canvas.drop.tooMany", { max: DROP_MAX_PICTURES, count: beyond }),
      );
    notification.warning({
      message: t("canvas.drop.skipped", { count: lines.length + beyond }),
      description: shown.map((line, i) => <div key={i}>{line}</div>),
      duration: 0,
    });
  };

  /** The file as a data URL, saved as a work; a line about it when it is not. */
  const save = async (file: File): Promise<Asset | string> => {
    let data: string;
    try {
      data = await dataURL(file);
    } catch {
      // A folder with a picture's name, a file that is locked or has gone.
      return t("canvas.drop.unreadable", { name: file.name });
    }
    try {
      return await call<Asset>("ImportCanvasImage", canvasID, file.name, data);
    } catch (e) {
      return t("canvas.drop.refused", {
        name: file.name,
        reason: canvasErrorText(e),
      });
    }
  };

  const put = async (files: File[], at: CanvasPoint) => {
    const sorted = sortDrop(files);
    const { unsupported, tooLarge } = sorted;
    const images = sorted.images.slice(0, DROP_MAX_PICTURES);
    const skipped = [
      ...unsupported.map((f) => t("canvas.drop.unsupported", { name: f.name })),
      ...tooLarge.map((f) => t("canvas.drop.tooLarge", { name: f.name })),
    ];
    const assets: Asset[] = [];
    let moved = false;
    const own = () => {
      moved = true;
    };
    for (const type of OWN_MOVES) window.addEventListener(type, own, true);
    try {
      // Asked before anything is saved: all of them fit, or none is taken.
      if (
        images.length &&
        addRefusal(hist.current.present.cards, images.length)
      )
        warnCardsMax();
      else
        for (const [i, file] of images.entries()) {
          // The page was left: nothing more goes into the library.
          if (!mounted.current) break;
          setAdding({ n: i + 1, total: images.length });
          const got = await save(file);
          if (typeof got === "string") skipped.push(got);
          else assets.push(got);
        }
    } finally {
      for (const type of OWN_MOVES) window.removeEventListener(type, own, true);
      setAdding(null);
    }
    if (!mounted.current) {
      // (The app's own notices: they outlive the page.)
      if (assets.length)
        notification.warning({
          message: t("canvas.drop.left", { count: assets.length }),
          duration: 0,
        });
      return;
    }
    tell(skipped, sorted.images.length - images.length);
    if (!assets.length) return;
    // Something else is in hand by now: the cards are added and nothing more.
    const leave = moved || typing(document.activeElement);
    const ids = addCard(
      { kind: "images", assets },
      { at, keepSelection: leave },
    );
    if (!ids) return;
    announce(t("canvas.drop.added", { count: ids.length }));
    const added = boundsOf(
      hist.current.present.cards.filter((c) => ids.includes(c.id)),
    );
    if (leave || !added) return;
    const next = revealView(view.current, live.current.size, added, ROOM);
    if (next !== view.current) glideTo(next, VIEW_MS);
  };

  const dropped = async (files: File[], at: CanvasPoint) => {
    if (!files.length)
      return notification.warning({ message: t("canvas.drop.empty") });
    if (busy.current)
      return notification.warning({ message: t("canvas.drop.busy") });
    busy.current = true;
    try {
      await put(files, at);
    } finally {
      busy.current = false;
    }
  };

  return {
    over,
    adding,
    handlers: {
      onDragOver: (e: DragEvent<HTMLElement>) => {
        const yes = takes(e);
        // While a drop is being read in, its progress stays and no more is
        // taken.
        setOver(yes && !busy.current);
        if (!yes) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = busy.current ? "none" : "copy";
      },
      onDragLeave: (e: DragEvent<HTMLElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null))
          setOver(false);
      },
      onDrop: (e: DragEvent<HTMLElement>) => {
        setOver(false);
        if (!takes(e)) return;
        e.preventDefault();
        // The point is read now: the view may move while the files are saved.
        void dropped(Array.from(e.dataTransfer.files), canvasPointAt(e));
      },
    },
  };
}

/**
 * What the canvas says while files are over it and while they are being added
 * (drawn inside the stage).
 */
export function CanvasDropHint({
  over,
  adding,
}: {
  over: boolean;
  adding: { n: number; total: number } | null;
}) {
  const { t } = useI18n();
  return (
    <div className="canvas-drop" role="status">
      {over ? (
        <div className="canvas-drop-frame">
          <p>{t("canvas.drop.hint")}</p>
        </div>
      ) : (
        adding && (
          <div className="canvas-drop-progress">
            <p>{t("canvas.drop.adding", adding)}</p>
          </div>
        )
      )}
    </div>
  );
}
