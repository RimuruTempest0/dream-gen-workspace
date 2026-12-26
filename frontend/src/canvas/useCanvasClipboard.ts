// Copy and paste on the canvas: Ctrl+C on the selected cards, and the paste
// event (cards copied here, a picture, or plain text as a new 文字稿). Cards it
// pastes keep their own places; a picture or a text goes to the middle of the
// window.
import {
  useCallback,
  useEffect,
  useRef,
  type MutableRefObject,
  type RefObject,
} from "react";
import { call, type Asset, type Canvas } from "../api";
import type { useI18n } from "../i18n";
import {
  buildCopyPayload,
  classifyPasteInput,
  pasteCanvasPayload,
  pasteTextAsScript,
  type ClipboardPayload,
} from "./clipboard";
import { scriptSpotAt } from "./addCard";
import { MAX_GEN_CARDS } from "./gen";
import type { Size, View } from "./geometry";
import type { Doc, History } from "./history";
import { hasOpenCanvasModal, typing, type CanvasWindows } from "./keyScope";
import { MAX_CARDS, MAX_SCRIPTS } from "./script";

type Notifier = {
  info: (m: { message: string }) => void;
  warning: (m: { message: string }) => void;
  error: (m: { message: string; description?: string }) => void;
};

export function useCanvasClipboard({
  canvasID,
  root,
  hist,
  view,
  live,
  lineRef,
  notification,
  t,
  change,
  select,
  addAssets,
  warnCardsMax,
  announce,
}: {
  canvasID: string;
  /** The editor: a paste with the focus outside it is not the canvas's. */
  root: RefObject<HTMLElement | null>;
  hist: MutableRefObject<History>;
  view: MutableRefObject<View>;
  live: MutableRefObject<CanvasWindows & { selected: Set<string>; size: Size }>;
  lineRef: MutableRefObject<{ ratio: Canvas["ratio"] }>;
  notification: Notifier;
  t: ReturnType<typeof useI18n>["t"];
  change: (next: Doc) => void;
  select: (next: Set<string>) => void;
  addAssets: (assets: Asset[]) => void;
  warnCardsMax: () => void;
  /** Said to a screen reader. */
  announce: (text: string) => void;
}) {
  const clipboardRef = useRef<ClipboardPayload | null>(null);

  const copySelected = useCallback(() => {
    const d = hist.current.present;
    const res = buildCopyPayload(d.cards, d.links, live.current.selected);
    if (res.kind === "empty") return;
    if (res.kind === "refused") {
      notification.warning({
        message: t("canvas.clipboard.cannotCopyDependent"),
      });
      return;
    }
    clipboardRef.current = res.payload;
    navigator.clipboard?.writeText?.(res.payload.marker).catch(() => {});
    if (res.skippedCount > 0) {
      notification.info({
        message: t("canvas.clipboard.copiedSkipped", {
          count: res.skippedCount,
        }),
      });
    } else {
      announce(
        t("canvas.clipboard.copied", { count: res.payload.cards.length }),
      );
    }
  }, [notification, t]);

  const pasteFromPayload = useCallback(
    (payload: ClipboardPayload) => {
      const res = pasteCanvasPayload(hist.current.present, payload, () =>
        crypto.randomUUID(),
      );
      if (!res.ok) {
        if (res.reason === "cards-max") warnCardsMax();
        else if (res.reason === "gen-max") {
          notification.warning({
            message: t("canvas.make.pasteMax", { max: MAX_GEN_CARDS }),
          });
        } else if (res.reason === "scripts-max") {
          notification.warning({
            message: t("canvas.scriptsMax", { max: MAX_SCRIPTS }),
          });
        }
        return;
      }
      clipboardRef.current = { ...payload, pasteCount: res.nextPasteCount };
      change(res.doc);
      select(new Set(res.addedIds));
    },
    [change, notification, select, t, warnCardsMax],
  );

  const pastePlainText = useCallback(
    (text: string) => {
      const d = hist.current.present;
      const spot = scriptSpotAt({
        cards: d.cards,
        ratio: lineRef.current.ratio,
        view: view.current,
        area: live.current.size,
        middle: true,
      });
      const res = pasteTextAsScript(d, text, spot, () => crypto.randomUUID());
      if (!res.ok) {
        if (res.reason === "text-too-long") {
          notification.warning({
            message: t("canvas.clipboard.textTooLong", {
              length: res.length,
              max: res.max,
            }),
          });
        } else if (res.reason === "scripts-max") {
          notification.warning({
            message: t("canvas.scriptsMax", { max: MAX_SCRIPTS }),
          });
        } else if (res.reason === "cards-max") {
          warnCardsMax();
        }
        return;
      }
      change(res.doc);
      select(new Set([res.addedId]));
    },
    [change, notification, select, t, warnCardsMax],
  );

  const pasteImageFile = useCallback(
    async (file: File) => {
      if (hist.current.present.cards.length + 1 > MAX_CARDS) {
        warnCardsMax();
        return;
      }
      try {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () =>
            typeof reader.result === "string"
              ? resolve(reader.result)
              : reject(new Error("unreadable"));
          reader.onerror = () =>
            reject(reader.error ?? new Error("unreadable"));
          reader.readAsDataURL(file);
        });
        const asset = await call<Asset>(
          "ImportCanvasImage",
          canvasID,
          file.name || "clipboard.png",
          dataUrl,
        );
        addAssets([asset]);
        announce(t("canvas.clipboard.imagePasted"));
      } catch (e) {
        notification.error({
          message: t("canvas.clipboard.imageFailed"),
          description: e instanceof Error ? e.message : String(e),
        });
      }
    },
    [addAssets, canvasID, notification, t, warnCardsMax],
  );

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (hasOpenCanvasModal(live.current)) return;
      const target = e.target ?? document.activeElement;
      if (!(target instanceof Element) || typing(target)) return;
      if (target !== document.body && !root.current?.contains(target)) return;

      const dt = e.clipboardData;
      if (!dt) return;
      let imageFile: File | null = null;
      if (dt.items) {
        for (const item of Array.from(dt.items)) {
          if (item.kind === "file" && item.type.startsWith("image/")) {
            imageFile = item.getAsFile();
            if (imageFile) break;
          }
        }
      }
      if (!imageFile && dt.files) {
        for (const file of Array.from(dt.files)) {
          if (file.type.startsWith("image/")) {
            imageFile = file;
            break;
          }
        }
      }
      const text = dt.getData("text/plain") ?? "";
      const kind = classifyPasteInput({
        hasImage: !!imageFile,
        text,
        memoryPayload: clipboardRef.current,
      });
      if (kind === "image" && imageFile) {
        e.preventDefault();
        void pasteImageFile(imageFile);
      } else if (kind === "canvas" && clipboardRef.current) {
        e.preventDefault();
        pasteFromPayload(clipboardRef.current);
      } else if (kind === "text") {
        e.preventDefault();
        pastePlainText(text);
      }
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [pasteFromPayload, pastePlainText, pasteImageFile]);

  return { copySelected };
}
