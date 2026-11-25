// "从作品添加": the paged list of works (the same ListAssets the 作品与素材 page
// uses), several images can be ticked, and they go onto the canvas together.
import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Button, Modal } from "antd";
import { CheckOutlined } from "@ant-design/icons";
import { call, type Asset, type Page } from "../api";
import { AssetImage, DataState, assetLabel } from "../ui";
import { t } from "../i18n";

const PAGE = 24;

export function AssetPicker({
  open,
  onClose,
  onAdd,
  onCanvas,
}: {
  open: boolean;
  onClose: () => void;
  onAdd: (assets: Asset[]) => void;
  /** Asset ids that already have a card (shown as a note, still pickable). */
  onCanvas: Set<string>;
}) {
  const pages = useInfiniteQuery({
    queryKey: ["assets", "canvas-picker"],
    initialPageParam: 0,
    enabled: open,
    queryFn: ({ pageParam }) =>
      call<Page<Asset>>("ListAssets", "", pageParam, PAGE),
    getNextPageParam: (last, all) => {
      const count = all.reduce((sum, p) => sum + p.items.length, 0);
      return count < last.total ? count : undefined;
    },
  });
  const items = pages.data?.pages.flatMap((p) => p.items) ?? [];
  const total = pages.data?.pages[0]?.total ?? 0;
  // Kept in the order they were ticked, so the cards land in that order.
  const [picked, setPicked] = useState<string[]>([]);
  const toggle = (id: string) =>
    setPicked((now) =>
      now.includes(id) ? now.filter((x) => x !== id) : [...now, id],
    );
  const close = () => {
    setPicked([]);
    onClose();
  };
  const add = () => {
    const byID = new Map(items.map((a) => [a.id, a]));
    onAdd(picked.flatMap((id) => byID.get(id) ?? []));
    close();
  };
  return (
    <Modal
      title={t("canvas.pick.title")}
      open={open}
      onCancel={close}
      width={860}
      destroyOnHidden
      footer={
        <div className="canvas-picker-footer">
          <span aria-live="polite">
            {picked.length
              ? t("assets.picked", { count: picked.length })
              : t("canvas.pick.hint")}
          </span>
          <Button type="primary" disabled={!picked.length} onClick={add}>
            {t("canvas.pick.confirm", { count: picked.length })}
          </Button>
        </div>
      }
    >
      <DataState
        query={pages}
        empty={!items.length}
        emptyText={t("assets.empty")}
      >
        <div className="canvas-picker-grid">
          {items.map((a) => {
            const on = picked.includes(a.id);
            return (
              <button
                key={a.id}
                type="button"
                className={on ? "canvas-pick is-picked" : "canvas-pick"}
                aria-pressed={on}
                aria-label={t("assets.select", { name: assetLabel(a) })}
                onClick={() => toggle(a.id)}
              >
                <AssetImage id={a.id} />
                <span className="canvas-pick-box" aria-hidden="true">
                  {on && <CheckOutlined />}
                </span>
                {onCanvas.has(a.id) && (
                  <small className="canvas-pick-note">
                    {t("canvas.pick.onCanvas")}
                  </small>
                )}
              </button>
            );
          })}
        </div>
        {items.length < total && (
          <div className="load-more">
            <Button
              onClick={() => pages.fetchNextPage()}
              loading={pages.isFetchingNextPage}
            >
              {t("assets.loadMore")}
            </Button>
          </div>
        )}
      </DataState>
    </Modal>
  );
}
