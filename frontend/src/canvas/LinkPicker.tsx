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
      rootClassName="canvas-dialog"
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
                      <CanvasImage assetID={c.assetID} tier="thumb" quiet />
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

/**
 * The same window for a card that generates (0.9.18, the composer's ＋): the
 * image cards, the 出图卡片 with a picture and the 文字稿 on the canvas, or the
 * works, as far as the card takes pictures. Ticks are counted apart for pictures
 * and texts; what is linked already cannot be ticked again.
 */
export function InputPicker({
  open,
  pictureRoom,
  textRoom,
  linked,
  pictures,
  texts,
  takesPictures,
  onCanvas,
  onClose,
  onConfirm,
}: {
  open: boolean;
  pictureRoom: number;
  textRoom: number;
  /** Cards that are linked into the card already. */
  linked: Set<string>;
  pictures: { cardID: string; assetID: string }[];
  texts: { cardID: string; text: string }[];
  takesPictures: boolean;
  onCanvas: Set<string>;
  onClose: () => void;
  onConfirm: (picks: LinkPick[]) => void;
}) {
  const works = useWorks(open && takesPictures);
  const [tab, setTab] = useState("canvas");
  const [picked, setPicked] = useState<LinkPick[]>([]);
  const [words, setWords] = useState<string[]>([]);
  useEffect(() => {
    if (open) return;
    setPicked([]);
    setWords([]);
    setTab("canvas");
  }, [open]);
  const keyOf = (p: LinkPick) => p.cardID ?? p.assetID;
  const full = picked.length >= pictureRoom;
  const toggle = (pick: LinkPick) =>
    setPicked((now) =>
      now.some((p) => keyOf(p) === keyOf(pick))
        ? now.filter((p) => keyOf(p) !== keyOf(pick))
        : [...now, pick],
    );
  const toggleText = (id: string) =>
    setWords((now) =>
      now.includes(id) ? now.filter((x) => x !== id) : [...now, id],
    );
  const count = picked.length + words.length;
  const taken = new Set(
    pictures.filter((p) => linked.has(p.cardID)).map((p) => p.assetID),
  );
  const onCanvasTab = (
    <div className="canvas-input-pick">
      {takesPictures && pictures.length > 0 && (
        <div className="canvas-picker-grid" data-pick-list="canvas">
          {pictures.map((c, i) => {
            const on = picked.some((p) => p.cardID === c.cardID);
            const used = linked.has(c.cardID);
            return (
              <button
                key={c.cardID}
                type="button"
                className={on ? "canvas-pick is-picked" : "canvas-pick"}
                aria-pressed={on}
                aria-label={t("canvas.slotPick.card", { n: i + 1 })}
                disabled={used || (full && !on)}
                onClick={() => toggle({ assetID: c.assetID, cardID: c.cardID })}
              >
                <CanvasImage assetID={c.assetID} tier="thumb" quiet />
                <span className="canvas-pick-box" aria-hidden="true">
                  {on && <CheckOutlined />}
                </span>
                {used && (
                  <small className="canvas-pick-note">
                    {t("canvas.slotPick.linked")}
                  </small>
                )}
              </button>
            );
          })}
        </div>
      )}
      {texts.length > 0 && (
        <ul className="canvas-pick-texts" data-pick-list="texts">
          {texts.map((x, i) => {
            const on = words.includes(x.cardID);
            const used = linked.has(x.cardID);
            return (
              <li key={x.cardID}>
                <button
                  type="button"
                  className={
                    on ? "canvas-pick-text is-picked" : "canvas-pick-text"
                  }
                  aria-pressed={on}
                  disabled={used || (words.length >= textRoom && !on)}
                  onClick={() => toggleText(x.cardID)}
                >
                  <span className="canvas-pick-box" aria-hidden="true">
                    {on && <CheckOutlined />}
                  </span>
                  <strong>{t("canvas.slotPick.script", { n: i + 1 })}</strong>
                  <span className="canvas-pick-head">{x.text.trim()}</span>
                  {used && <small>{t("canvas.slotPick.linked")}</small>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {!(takesPictures && pictures.length) && !texts.length && (
        <p className="canvas-picker-empty">
          {t(
            takesPictures
              ? "canvas.slotPick.emptyInput"
              : "canvas.slotPick.emptyTexts",
          )}
        </p>
      )}
    </div>
  );
  return (
    <Modal
      rootClassName="canvas-dialog"
      title={t("canvas.make.addRef")}
      open={open}
      onCancel={onClose}
      width={860}
      destroyOnHidden
      footer={
        <div className="canvas-picker-footer">
          <span aria-live="polite" data-pick-status>
            {count
              ? t("canvas.slotPick.pickedInput", { count })
              : t(
                  takesPictures
                    ? "canvas.slotPick.hintInput"
                    : "canvas.slotPick.hintTexts",
                  {
                    pictures: Math.max(0, pictureRoom),
                    texts: Math.max(0, textRoom),
                  },
                )}
          </span>
          <Button
            type="primary"
            disabled={!count}
            onClick={() => {
              onConfirm([
                ...picked,
                ...words.map((cardID) => ({ assetID: "", cardID })),
              ]);
              onClose();
            }}
            data-pick-confirm
          >
            {t("canvas.slotPick.confirmInput", { count })}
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
            label: t("canvas.slotPick.tabCards"),
            children: onCanvasTab,
          },
          ...(takesPictures
            ? [
                {
                  key: "works",
                  label: t("canvas.slotPick.tabWorks"),
                  children: (
                    <WorksGrid
                      works={works}
                      picked={picked.flatMap((p) =>
                        p.cardID ? [] : [p.assetID],
                      )}
                      toggle={(asset) => toggle({ assetID: asset.id, asset })}
                      onCanvas={onCanvas}
                      blocked={taken}
                      blockedNote={t("canvas.slotPick.linked")}
                      full={full}
                    />
                  ),
                },
              ]
            : []),
        ]}
      />
    </Modal>
  );
}
