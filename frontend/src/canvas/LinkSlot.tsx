// The slot on a 文字稿 card (角色图) and a 镜头 card (参考图), 0.9.6: the images
// linked to the card as small pictures, each with a button that cuts its link,
// and "＋ 添加" that opens the picker. Always there, so the customer sees where
// a picture goes without knowing about links. The cap is MAX_REFERENCES
// (see linkSlot in script.ts); a full slot says so instead of offering "＋".
import { memo } from "react";
import { CloseOutlined, PlusOutlined } from "@ant-design/icons";
import { useI18n } from "../i18n";
import { CanvasImage } from "./CanvasImage";
import { MAX_REFERENCES, type LinkRole, type LinkedImage } from "./script";

/** What a slot shows (the same content is the same object, so the card is not drawn again). */
export type SlotInfo = {
  images: LinkedImage[];
  /** How many more fit. */
  room: number;
  /** How many places the 角色图 of the script take from a shot's own. */
  shared: number;
};

export const LinkSlot = memo(function LinkSlot({
  id,
  role,
  slot,
  tab,
  locked = false,
  onAdd,
  onRemove,
}: {
  id: string;
  role: LinkRole;
  slot: SlotInfo;
  /** tabIndex of the buttons (the card is selected or has the keyboard). */
  tab: number;
  /** The card is about to be replaced: nothing can be changed. */
  locked?: boolean;
  onAdd: (id: string) => void;
  onRemove: (linkID: string) => void;
}) {
  const { t } = useI18n();
  const label = t(
    role === "character" ? "canvas.slot.character" : "canvas.slot.reference",
  );
  const full = slot.room <= 0;
  return (
    <div
      className="doc-slot"
      role="group"
      aria-label={label}
      data-slot={role}
      data-nodrag
    >
      <span className="doc-slot-label">{label}</span>
      <ul className="doc-slot-list">
        {slot.images.map((img, i) => (
          <li className="doc-slot-item" key={img.linkID}>
            <span
              className="doc-slot-thumb"
              role="img"
              aria-label={t("canvas.slot.image", { n: i + 1 })}
            >
              <CanvasImage assetID={img.assetID} tier="thumb" quiet />
            </span>
            <button
              type="button"
              className="doc-slot-x"
              aria-label={t("canvas.slot.unlink", { n: i + 1 })}
              title={t("canvas.link.remove")}
              tabIndex={tab}
              disabled={locked}
              onClick={() => onRemove(img.linkID)}
            >
              <CloseOutlined aria-hidden="true" />
            </button>
          </li>
        ))}
        {!full && (
          <li className="doc-slot-item">
            <button
              type="button"
              className="doc-slot-add"
              aria-label={t(
                role === "character"
                  ? "canvas.slot.addCharacter"
                  : "canvas.slot.addReference",
              )}
              tabIndex={tab}
              disabled={locked}
              onClick={() => onAdd(id)}
            >
              <PlusOutlined aria-hidden="true" />
              {t("canvas.slot.add")}
            </button>
          </li>
        )}
      </ul>
      {full ? (
        <span className="doc-slot-note" data-slot-full>
          {slot.shared > 0
            ? t("canvas.slot.fullShared", {
                max: MAX_REFERENCES,
                shared: slot.shared,
              })
            : t("canvas.slot.full", { max: MAX_REFERENCES })}
        </span>
      ) : (
        slot.shared > 0 && (
          <span className="doc-slot-note">
            {t("canvas.slot.shared", { shared: slot.shared, room: slot.room })}
          </span>
        )
      )}
    </div>
  );
});
