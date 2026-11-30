// The picker behind "＋ 添加" in the slot of a 文字稿 or 镜头 card (0.9.6): the
// image cards on the canvas, or the works (the same list as "从作品添加"). Up to
// as many as the slot has room for can be ticked, from both lists together; a
// picture that is counted already (linked, or a 角色图 of the script) cannot be
// ticked again. The page puts a picture from the works on the canvas as an image
// card first, then links it, all as one undo step.
import { useEffect, useState } from "react";
import { Button, Modal, Tabs } from "antd";
import { CheckOutlined } from "@ant-design/icons";
import type { Asset } from "../api";
import { t } from "../i18n";
import { WorksGrid, useWorks } from "./AssetPicker";
import { CanvasImage } from "./CanvasImage";
import type { LinkRole } from "./script";

/** One ticked picture: the card it was ticked on (if on the canvas) or its asset (from the works). */
export type LinkPick = { assetID: string; cardID?: string; asset?: Asset };

export function LinkPicker({
  open,
  role,
  room,
  counted,
  cards,
  onCanvas,
  onClose,
  onConfirm,
}: {
  open: boolean;
  role: LinkRole;
  /** How many more pictures the slot takes. */
  room: number;
  /** Assets that take a place already. */
  counted: Set<string>;
  /** The image cards on the canvas, in the order they are listed. */
  cards: { cardID: string; assetID: string }[];
  /** Asset ids that have a card. */
  onCanvas: Set<string>;
  onClose: () => void;
  onConfirm: (picks: LinkPick[]) => void;
}) {
  const works = useWorks(open);
  const [tab, setTab] = useState("canvas");
  // In the order they were ticked, which is the order they are linked.
  const [picked, setPicked] = useState<LinkPick[]>([]);
  // However it closes, the next time starts clean.
  useEffect(() => {
    if (open) return;
    setPicked([]);
    setTab("canvas");
  }, [open]);
  const ids = picked.map((p) => p.assetID);
  const full = picked.length >= room;
  const toggle = (pick: LinkPick) =>
    setPicked((now) =>
      now.some((p) => p.assetID === pick.assetID)
        ? now.filter((p) => p.assetID !== pick.assetID)
        : [...now, pick],
    );
  const close = () => {
    setPicked([]);
    setTab("canvas");
    onClose();
  };
  const add = () => {
    onConfirm(picked);
    close();
  };
  return (
    <Modal
      title={t(
        role === "character"
          ? "canvas.slotPick.titleCharacter"
          : "canvas.slotPick.titleReference",
      )}
      open={open}
      onCancel={close}
      width={860}
      destroyOnHidden
      footer={
        <div className="canvas-picker-footer">
          <span aria-live="polite" data-pick-status>
            {picked.length
              ? t("canvas.slotPick.picked", {
                  count: picked.length,
                  room: room - picked.length,
                })
              : t("canvas.slotPick.hint", { count: room })}
          </span>
          <Button
            type="primary"
            disabled={!picked.length}
            onClick={add}
            data-pick-confirm
          >
            {t("canvas.pick.confirm", { count: picked.length })}
          </Button>
        </div>
      }
    >
      <Tabs
        activeKey={tab}
        onChange={setTab}
        items={[
          {
            key: "canvas",
            label: t("canvas.slotPick.tabCanvas"),
            children: cards.length ? (
              <div className="canvas-picker-grid" data-pick-list="canvas">
                {cards.map((c, i) => {
                  const on = ids.includes(c.assetID);
                  const taken = counted.has(c.assetID);
                  return (
                    <button
                      key={c.cardID}
                      type="button"
                      className={on ? "canvas-pick is-picked" : "canvas-pick"}
                      aria-pressed={on}
                      aria-label={t("canvas.slotPick.card", { n: i + 1 })}
                      disabled={taken || (full && !on)}
                      onClick={() =>
                        toggle({ assetID: c.assetID, cardID: c.cardID })
                      }
                    >
                      <CanvasImage assetID={c.assetID} tier="thumb" />
                      <span className="canvas-pick-box" aria-hidden="true">
                        {on && <CheckOutlined />}
                      </span>
                      {taken && (
                        <small className="canvas-pick-note">
                          {t("canvas.slotPick.linked")}
                        </small>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="canvas-picker-empty">
                {t("canvas.slotPick.emptyCanvas")}
              </p>
            ),
          },
          {
            key: "works",
            label: t("canvas.slotPick.tabWorks"),
            children: (
              <WorksGrid
                works={works}
                picked={ids}
                toggle={(asset) => toggle({ assetID: asset.id, asset })}
                onCanvas={onCanvas}
                blocked={counted}
                blockedNote={t("canvas.slotPick.linked")}
                full={full}
              />
            ),
          },
        ]}
      />
    </Modal>
  );
}
