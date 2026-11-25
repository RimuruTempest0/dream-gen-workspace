// One image card on the canvas (0.9.0). Memoised: while the viewport moves, a
// card is rendered again only when its own props change (its place, selection
// or the size of image it needs). Dragging and resizing write the card's style
// straight to the element (see CanvasEditor) and commit once at the end.
import { memo, useEffect, useRef, useState } from "react";
import { Button } from "antd";
import { mediaURL } from "../ui";
import { useI18n } from "../i18n";
import type { CanvasCard } from "../api";
import type { Corner, Tier } from "./geometry";

// Addresses already shown in this session: a card that comes back into view
// (or a tier already fetched) appears at once, without the placeholder.
const shown = new Set<string>();
const RETRY_DELAY = 1200;

// The image of a card. The size on screen decides which of the three sizes the
// server is asked for; a new size is fetched and decoded in the background and
// swapped in when it is ready, so zooming never blanks a card.
function CanvasImage({ assetID, tier }: { assetID: string; tier: Tier }) {
  const { t } = useI18n();
  const base = mediaURL(assetID, tier);
  // Tries for this address. A new size (another address) starts again from
  // none, so an earlier failure never carries over to it.
  const [tries, setTries] = useState({ base, n: 0, failed: false });
  const own = tries.base === base ? tries : { base, n: 0, failed: false };
  const want = own.n ? `${base}&retry=${own.n}` : base;
  const [current, setCurrent] = useState<string | null>(() =>
    shown.has(want) ? want : null,
  );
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
    img.src = want;
    // decode() settles when the picture is ready to paint, so the swap does not
    // show a half-decoded image.
    img.decode().then(
      () => {
        if (dead) return;
        shown.add(want);
        setTries((s) => (s.base === base ? { ...s, failed: false } : s));
        setCurrent(want);
      },
      () => {
        if (dead) return;
        // Once more after a moment (the app may be busy); then say so.
        if (own.n === 0)
          timer = window.setTimeout(
            () => setTries({ base, n: 1, failed: false }),
            RETRY_DELAY,
          );
        else setTries({ base, n: own.n, failed: true });
      },
    );
    return () => {
      dead = true;
      window.clearTimeout(timer);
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
      {!current && own.failed && (
        <span className="canvas-image-error" data-nodrag>
          {t("ui.image.unreadable")}
          <Button
            type="link"
            size="small"
            onClick={() => setTries({ base, n: own.n + 1, failed: false })}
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
  /** The one card in the Tab order (roving tabindex); the others are reached
   *  with the arrow keys. */
  tabbable: boolean;
  tier: Tier;
  register: (id: string, el: HTMLElement | null) => void;
};

export const CanvasCardView = memo(function CanvasCardView({
  card,
  n,
  selected,
  handles,
  tabbable,
  tier,
  register,
}: CardViewProps) {
  // Read for the language: a switch renders the card again in the new one.
  const { t } = useI18n();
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
      tabIndex={tabbable ? 0 : -1}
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
