// The image of a canvas card (0.9.0), also used for the 候选图 of a shot. The
// size on screen decides which of the three sizes the server is asked for; a new
// size is fetched and decoded in the background and swapped in when it is ready,
// so zooming never blanks a card.
import { useEffect, useRef, useState } from "react";
import { Button } from "antd";
import { mediaURL } from "../ui";
import { useI18n } from "../i18n";
import type { Tier } from "./geometry";

// Addresses already shown in this session: a card that comes back into view
// (or a tier already fetched) appears at once, without the placeholder.
const shown = new Set<string>();
const RETRY_DELAY = 1200;

export function CanvasImage({
  assetID,
  tier,
  onSize,
}: {
  assetID: string;
  tier: Tier;
  /** The picture's own shape, once it is shown (any tier keeps it). */
  onSize?: (width: number, height: number) => void;
}) {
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
          onLoad={
            onSize &&
            ((e) =>
              onSize(
                e.currentTarget.naturalWidth,
                e.currentTarget.naturalHeight,
              ))
          }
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
