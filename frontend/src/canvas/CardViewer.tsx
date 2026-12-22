// 看大图 and 保存到电脑 on the canvas (0.9.16): the app's large image viewer
// (ImageViewer) over the editor, walking a shot's 候选图 with the card's own
// "choose this one", and the app's own way of saving an image to a file.
import { useCallback, useRef, useState, type ReactNode } from "react";
import { Button } from "antd";
import { CheckOutlined, DownloadOutlined } from "@ant-design/icons";
import type { CanvasCard } from "../api";
import { useI18n } from "../i18n";
import { ImageViewer, useImageDownloads } from "../ui";
import { firstViewOf, picturesOf, savableOf, shownChosen } from "./viewer";

export function useCardViewer({
  cards,
  choose,
  splitting,
  root,
}: {
  cards: CanvasCard[];
  /** The card's own choose: one undo step. */
  choose: (cardID: string, assetID: string) => void;
  /** A shot about to be replaced cannot be chosen for. */
  splitting: (card: CanvasCard) => boolean;
  root: { current: HTMLElement | null };
}): {
  open: (cardID: string, assetID?: string, opener?: HTMLElement) => void;
  save: (cardID: string) => void;
  element: ReactNode;
} {
  const { t } = useI18n();
  const downloads = useImageDownloads();
  const latest = useRef(cards);
  latest.current = cards;
  // The last target stays after closing, so the window keeps its picture while
  // it fades out.
  const [target, setTarget] = useState({
    cardID: "",
    assetID: "",
    open: false,
  });
  const opener = useRef<HTMLElement | null>(null);

  const open = useCallback(
    (cardID: string, assetID?: string, from?: HTMLElement) => {
      const card = latest.current.find((c) => c.id === cardID);
      const first = card ? (assetID ?? firstViewOf(card)) : "";
      if (!first) return;
      opener.current = from ?? (document.activeElement as HTMLElement | null);
      setTarget({ cardID, assetID: first, open: true });
    },
    [],
  );
  const save = (cardID: string) => {
    const card = latest.current.find((c) => c.id === cardID);
    const id = card ? savableOf(card) : "";
    if (id) void downloads.downloadAsset(id);
  };

  const card = cards.find((c) => c.id === target.cardID);
  const ids = card ? picturesOf(card) : [];
  const at = ids.indexOf(target.assetID);
  const label =
    card?.kind === "shot"
      ? t("canvas.shot.title", { n: card.order })
      : t("ui.viewer.image");
  const element = (
    <ImageViewer
      items={ids.map((assetID) => ({ assetID, label }))}
      index={target.open && at >= 0 ? at : null}
      onIndex={(i) => setTarget((v) => ({ ...v, assetID: ids[i] }))}
      onClose={() => setTarget((v) => ({ ...v, open: false }))}
      sizeText={(w, h) => t("canvas.viewer.size", { w, h })}
      getContainer={() => root.current ?? document.body}
      afterClose={() => {
        const el = opener.current;
        if (el?.isConnected) el.focus({ preventScroll: true });
      }}
      actions={(item) => {
        const chosen = card?.kind === "shot" && shownChosen(card, item.assetID);
        return (
          <>
            {card?.kind === "shot" && (
              <Button
                type={chosen ? "default" : "primary"}
                className="canvas-viewer-choose"
                icon={chosen && <CheckOutlined aria-hidden="true" />}
                // Kept in the Tab order once chosen: a disabled button would
                // drop the keyboard out of the window.
                aria-disabled={chosen || splitting(card) || undefined}
                onClick={() => {
                  if (!chosen) choose(card.id, item.assetID);
                }}
              >
                {t(chosen ? "canvas.viewer.chosen" : "canvas.viewer.choose")}
              </Button>
            )}
            <Button
              icon={<DownloadOutlined aria-hidden="true" />}
              disabled={downloads.busy}
              onClick={() => void downloads.downloadAsset(item.assetID)}
            >
              {t("canvas.viewer.save")}
            </Button>
          </>
        );
      }}
    />
  );
  return { open, save, element };
}
