// One image card on the canvas (0.9.0). Memoised: while the viewport moves, a
// card is rendered again only when its own props change (its place, selection
// or the size of image it needs). Dragging and resizing write the card's style
// straight to the element (see CanvasEditor) and commit once at the end.
import { memo, useEffect, useRef, useState } from "react";
import { Button } from "antd";
import { mediaURL } from "../ui";
import { t } from "../i18n";
import type { CanvasCard } from "../api";
import type { Corner, Tier } from "./geometry";

// Addresses already shown in this session: a card that comes back into view
// (or a tier already fetched) appears at once, without the placeholder.
const shown = new Set<string>();
const RETRY_DELAY = 1200;

// The image of a card. The size on screen decides which of the three sizes the
// server is asked for; a new size is fetched in the background and swapped in
// when it is ready, so zooming never blanks a card.
function CanvasImage({ assetID, tier }: { assetID: string; tier: Tier }) {
  const base = mediaURL(assetID, tier);
  const [attempt, setAttempt] = useState(0);
  const want = attempt ? `${base}&retry=${attempt}` : base;
  const [current, setCurrent] = useState<string | null>(() =>
    shown.has(want) ? want : null,
  );
  const [failed, setFailed] = useState(false);
  const waited = useRef(current === null);
  useEffect(() => {
    if (current === want) return;
    if (shown.has(want)) {
      setCurrent(want);
      return;
    }
    let dead = false;
    let timer: number | undefined;
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      if (dead) return;
      shown.add(want);
      setFailed(false);
      setCurrent(want);
    };
    img.onerror = () => {
      if (dead) return;
      // Once more after a moment (the app may be busy); then say so.
      if (attempt === 0)
        timer = window.setTimeout(() => setAttempt(1), RETRY_DELAY);
      else setFailed(true);
    };
    img.src = want;
    return () => {
      dead = true;
      window.clearTimeout(timer);
      img.onload = img.onerror = null;
    };
  }, [want]);
  return (
    <div className="canvas-image">
      {current && (
        <img
          src={current}
          alt=""
          draggable={false}
          decoding="async"
          onDragStart={(e) => e.preventDefault()}
          className={waited.current ? "is-waited" : undefined}
        />
      )}
      {!current && failed && (
        <span className="canvas-image-error" data-nodrag>
          {t("ui.image.unreadable")}
          <Button
            type="link"
            size="small"
            onClick={() => {
              setFailed(false);
              setAttempt((n) => n + 1);
            }}
          >
            {t("ui.image.retry")}
          </Button>
        </span>
      )}
    </div>
  );
}

const corners: Corner[] = ["nw", "ne", "sw", "se"];

export type CardViewProps = {
  card: CanvasCard;
  /** 1-based number in the canvas, for the accessible name. */
  n: number;
  selected: boolean;
  /** Show the corner handles: this is the only selected card. */
  handles: boolean;
  tier: Tier;
  register: (id: string, el: HTMLElement | null) => void;
};

export const CanvasCardView = memo(function CanvasCardView({
  card,
  n,
  selected,
  handles,
  tier,
  register,
}: CardViewProps) {
  const label =
    t("canvas.card.label", { n }) +
    (selected ? `, ${t("canvas.card.selected")}` : "");
  return (
    <div
      ref={(el) => register(card.id, el)}
      className={selected ? "canvas-card is-selected" : "canvas-card"}
      data-card={card.id}
      role="group"
      aria-label={label}
      style={{
        transform: `translate(${card.x}px, ${card.y}px)`,
        width: card.w,
        height: card.h,
      }}
    >
      <CanvasImage assetID={card.assetID} tier={tier} />
      {handles &&
        corners.map((c) => (
          <span
            key={c}
            className={`canvas-handle canvas-handle-${c}`}
            data-handle={c}
            aria-hidden="true"
          />
        ))}
    </div>
  );
});
