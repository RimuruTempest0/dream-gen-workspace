// 看大图 and 保存到电脑 on the canvas (0.9.16): the app's large image viewer
// (ImageViewer) over the editor, walking a shot's 候选图 with the card's own
// "choose this one", and the app's own way of saving an image to a file.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button } from "antd";
import { CheckOutlined, DownloadOutlined } from "@ant-design/icons";
import type { CanvasCard, CanvasShotCard } from "../api";
import { useI18n } from "../i18n";
import { ImageViewer, useImageDownloads } from "../ui";
import {
  allPicked,
  firstViewOf,
  nextToPick,
  picturesOf,
  savableOf,
  saveNameOf,
  shownChosen,
} from "./viewer";

export function useCardViewer({
  cards,
  choose,
  splitting,
  root,
  onNextShot,
}: {
  cards: CanvasCard[];
  /** The card's own choose: one undo step. */
  choose: (cardID: string, assetID: string) => void;
  /** A shot about to be replaced cannot be chosen for. */
  splitting: (card: CanvasCard) => boolean;
  root: { current: HTMLElement | null };
  /** 下一个 took the window on to this shot. */
  onNextShot: (cardID: string) => void;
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
  const [target, setTarget] = useState<{
    cardID: string;
    assetID: string;
    open: boolean;
    /** The middle of the picture it was opened from, to grow out of. */
    at?: { x: number; y: number };
    /** Counts the steps to the next shot inside the window. */
    jump?: number;
  }>({ cardID: "", assetID: "", open: false });
  const opener = useRef<HTMLElement | null>(null);
  // 下一个：镜头 N is gone once pressed: the keyboard goes to the new shot's 用这张.
  const chooseButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (target.jump) chooseButton.current?.focus({ preventScroll: true });
  }, [target.jump]);

  const open = useCallback(
    (cardID: string, assetID?: string, from?: HTMLElement) => {
      const card = latest.current.find((c) => c.id === cardID);
      const first = card ? (assetID ?? firstViewOf(card)) : "";
      if (!first) return;
      opener.current = from ?? (document.activeElement as HTMLElement | null);
      // From the picture itself, however the window was asked for.
      const host = root.current?.querySelector(
        `[data-card="${CSS.escape(cardID)}"]`,
      );
      const picture =
        from?.closest(".doc-thumb-cell")?.querySelector(".canvas-image") ??
        // (A shot's card shows its reference pictures too.)
        host?.querySelector(
          `.doc-thumb img[src*="/${encodeURIComponent(first)}?"]`,
        ) ??
        host?.querySelector(".canvas-image");
      const box = picture?.getBoundingClientRect();
      const at = box && {
        x: box.x + box.width / 2 + window.scrollX,
        y: box.y + box.height / 2 + window.scrollY,
      };
      setTarget({ cardID, assetID: first, open: true, at });
    },
    [root],
  );
  const download = (card: CanvasCard, assetID: string) =>
    void downloads.downloadAsset(
      assetID,
      card.kind === "shot"
        ? saveNameOf(card, assetID, t("canvas.shot.title", { n: card.order }))
        : undefined,
    );
  const save = (cardID: string) => {
    const card = latest.current.find((c) => c.id === cardID);
    const id = card ? savableOf(card) : "";
    if (card && id) download(card, id);
  };

  const card = cards.find((c) => c.id === target.cardID);
  const ids = card ? picturesOf(card) : [];
  const at = ids.indexOf(target.assetID);
  // The picture went (its shot was cut again): the window is over for good, and
  // does not come back by itself when an undo brings the shot back.
  const gone = target.open && at < 0;
  useEffect(() => {
    if (gone) setTarget((v) => ({ ...v, open: false }));
  }, [gone]);
  // A card with several pictures of its own: they are walked, and one is picked.
  const many = card?.kind === "shot" || card?.kind === "imagegen";
  const label =
    card?.kind === "shot"
      ? t("canvas.shot.title", { n: card.order })
      : card?.kind === "imagegen"
        ? t("canvas.make.name.imagegen")
        : t("ui.viewer.image");
  const items = ids.map((assetID, i) => ({
    assetID,
    label,
    ...(many && {
      alt: `${label} · ${t("canvas.shot.candidate", { n: i + 1 })}`,
      position:
        ids.length > 1
          ? t("canvas.viewer.position", { n: i + 1, total: ids.length })
          : undefined,
    }),
  }));
  // Back to what opened the window; when that has gone, to its card, and when
  // the card has gone too, to the canvas.
  const giveBack = () => {
    const from = opener.current;
    if (from?.isConnected && from !== document.body) {
      from.focus({ preventScroll: true });
      if (document.activeElement === from) return;
    }
    const host = root.current;
    const to =
      host?.querySelector<HTMLElement>(
        `[data-card="${CSS.escape(target.cardID)}"]`,
      ) ?? host?.querySelector<HTMLElement>(".canvas-stage");
    to?.focus({ preventScroll: true });
  };
  const element = (
    <ImageViewer
      items={items}
      index={target.open && at >= 0 ? at : null}
      onIndex={(i) => setTarget((v) => ({ ...v, assetID: ids[i] }))}
      onClose={() => setTarget((v) => ({ ...v, open: false }))}
      sizeText={(w, h) => t("canvas.viewer.size", { w, h })}
      getContainer={() => root.current ?? document.body}
      afterClose={giveBack}
      from={target.at}
      actions={(item) => {
        const chosen =
          (card?.kind === "shot" || card?.kind === "imagegen") &&
          shownChosen(card, item.assetID);
        const off = !!card && !chosen && splitting(card);
        // With a shot's picture picked, what is next: the next shot that waits,
        // or that none does. Nothing moves on by itself.
        let next: CanvasShotCard | null = null;
        let done = false;
        if (card?.kind === "shot" && chosen) {
          next = nextToPick(cards, card);
          done = !next && allPicked(cards, card);
          if (next && splitting(next)) next = null;
        }
        const goNext = (shot: CanvasShotCard) => {
          onNextShot(shot.id);
          setTarget((v) => ({
            ...v,
            cardID: shot.id,
            assetID: picturesOf(shot)[0],
            jump: (v.jump ?? 0) + 1,
          }));
        };
        // Keyed: a part that comes or goes must not put a new button in the
        // place of the one that has the keyboard.
        const parts: ReactNode[] = [];
        if (card?.kind === "shot" || card?.kind === "imagegen") {
          if (off)
            parts.push(
              <span
                key="why"
                id="canvas-viewer-why"
                className="canvas-viewer-why"
              >
                {t("canvas.shot.splitting")}
              </span>,
            );
          // Before 已挑中, so that nothing under the pointer moves.
          if (next) {
            const shot = next;
            parts.push(
              <Button key="next" type="primary" onClick={() => goNext(shot)}>
                {t("canvas.viewer.nextShot", { n: shot.order })}
              </Button>,
            );
          }
          if (done)
            parts.push(
              <span
                key="done"
                id="canvas-viewer-done"
                className="canvas-viewer-done"
              >
                {t("canvas.viewer.allPicked")}
              </span>,
            );
          parts.push(
            <Button
              key="choose"
              ref={chooseButton}
              type={chosen || off ? "default" : "primary"}
              className={
                off ? "canvas-viewer-choose is-off" : "canvas-viewer-choose"
              }
              // Kept in the Tab order once chosen: a disabled button would
              // drop the keyboard out of the window.
              aria-disabled={chosen || off || undefined}
              aria-describedby={
                off
                  ? "canvas-viewer-why"
                  : done
                    ? "canvas-viewer-done"
                    : undefined
              }
              onClick={() => {
                if (!chosen && !off) choose(card.id, item.assetID);
              }}
            >
              {/* The other face lies unseen in the same place (the style
                  sheet draws it, so no one reads it): the button is as wide
                  for either, and 下一个 does not slide under the pointer. */}
              <span
                className="canvas-viewer-face"
                data-other={t(
                  chosen ? "canvas.viewer.choose" : "canvas.viewer.chosen",
                )}
                data-other-mark={chosen ? undefined : true}
              >
                <span>
                  {chosen && <CheckOutlined aria-hidden="true" />}
                  {t(chosen ? "canvas.viewer.chosen" : "canvas.viewer.choose")}
                </span>
              </span>
            </Button>,
          );
        }
        parts.push(
          <Button
            key="save"
            icon={<DownloadOutlined aria-hidden="true" />}
            // Not `disabled`: the focused button would lose the keyboard,
            // and Esc with it.
            aria-disabled={downloads.busy || undefined}
            aria-busy={downloads.busy || undefined}
            // A file written to this computer: the person's.
            data-assist-person
            onClick={() => {
              if (card && !downloads.busy) download(card, item.assetID);
            }}
          >
            {t("canvas.viewer.save")}
          </Button>,
        );
        return parts;
      }}
    />
  );
  return { open, save, element };
}
