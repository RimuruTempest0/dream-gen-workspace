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
import { isFileDrag, isInnerDrag, sortDrop } from "./fileDrop";
import { boundsOf, type Size, type View } from "./geometry";
import type { History } from "./history";
import { hasOpenCanvasModal, type CanvasWindows } from "./keyScope";
import { revealView } from "./tour";
import type { useAddCards } from "./useAddCards";

/** Room kept round the new cards, and under them for the toolbar (pixels). */
const ROOM = { pad: 24, below: 56 };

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
  glideTo: (next: View) => void;
  announce: (text: string) => void;
  notification: {
    warning: (m: { message: string; description: ReactNode }) => void;
  };
}) {
  const { t } = useI18n();
  const [over, setOver] = useState(false);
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

  const put = async (files: File[], at: CanvasPoint) => {
    const { images, unsupported, tooLarge } = sortDrop(files);
    const skipped = [
      ...unsupported.map((f) => t("canvas.drop.unsupported", { name: f.name })),
      ...tooLarge.map((f) => t("canvas.drop.tooLarge", { name: f.name })),
    ];
    const assets: Asset[] = [];
    // Asked before anything is saved: all of them fit, or none is taken.
    if (images.length && addRefusal(hist.current.present.cards, images.length))
      warnCardsMax();
    else
      for (const file of images) {
        try {
          assets.push(
            await call<Asset>(
              "ImportCanvasImage",
              canvasID,
              file.name,
              await dataURL(file),
            ),
          );
        } catch (e) {
          skipped.push(
            t("canvas.drop.refused", {
              name: file.name,
              reason: canvasErrorText(e),
            }),
          );
        }
      }
    // The page was left meanwhile: the pictures are in the library.
    if (!mounted.current) return;
    if (skipped.length)
      notification.warning({
        message: t("canvas.drop.skipped", { count: skipped.length }),
        description: skipped.map((line, i) => <div key={i}>{line}</div>),
      });
    if (!assets.length) return;
    const ids = addCard({ kind: "images", assets }, { at });
    if (!ids) return;
    announce(t("canvas.drop.added", { count: ids.length }));
    const added = boundsOf(
      hist.current.present.cards.filter((c) => ids.includes(c.id)),
    );
    if (!added) return;
    const next = revealView(view.current, live.current.size, added, ROOM);
    if (next !== view.current) glideTo(next);
  };

  return {
    over,
    handlers: {
      onDragOver: (e: DragEvent<HTMLElement>) => {
        const yes = takes(e);
        setOver(yes);
        if (!yes) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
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
        void put(Array.from(e.dataTransfer.files), canvasPointAt(e));
      },
    },
  };
}

/** What the canvas says while files are over it (drawn inside the stage). */
export function CanvasDropHint({ over }: { over: boolean }) {
  const { t } = useI18n();
  return (
    <div className="canvas-drop" role="status">
      {over && (
        <div className="canvas-drop-frame">
          <p>{t("canvas.drop.hint")}</p>
        </div>
      )}
    </div>
  );
}
