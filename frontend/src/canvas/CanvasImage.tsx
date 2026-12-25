// The image of a canvas card (0.9.0), also used for the 候选图 of a shot. The
// size on screen decides which of the three sizes the server is asked for; a new
// size is fetched and decoded in the background and swapped in when it is ready,
// so zooming never blanks a card.
//
// A picture that was just made comes up from the dark once (the app's one
// arrival), and one just put on the canvas shows where it landed. Both are told
// to this file before the commit that draws them and forgotten after it: a card
// mounted later (a pan, a zoom, an undo) plays nothing. Nor does a picture that
// is in the page but not displayed as it comes in (PartShown): its animation
// would start when it is looked at.
import { useContext, useEffect, useLayoutEffect, useState } from "react";
import { Button } from "antd";
import { mediaURL } from "../ui";
import { useI18n } from "../i18n";
import { PartShown } from "./Entering";
import type { Tier } from "./geometry";

// Addresses already shown in this session: a card that comes back into view
// (or a tier already fetched) appears at once, without the placeholder.
const shown = new Set<string>();
const RETRY_DELAY = 1200;

// Asset ids, between the change that brings them and the commit that draws it.
const arriving = new Set<string>();
const landing = new Set<string>();
/** These were just asked for and paid: they arrive. */
export function markArriving(assetIDs: Iterable<string>) {
  for (const id of assetIDs) arriving.add(id);
}
/** A card of this picture was just put on the canvas: it shows where. */
export function markLanding(assetID: string) {
  landing.add(assetID);
}
/** For the canvas: what no card in view drew is forgotten with that commit. */
export function useForgetMarks() {
  useLayoutEffect(() => {
    arriving.clear();
    landing.clear();
  });
}
const marksOf = (assetID: string, quiet: boolean) => ({
  assetID,
  arrive: !quiet && arriving.has(assetID),
  land: !quiet && landing.has(assetID),
});

export function CanvasImage({
  assetID,
  tier,
  onSize,
  quiet = false,
}: {
  assetID: string;
  tier: Tier;
  /** The picture's own shape, once it is shown (any tier keeps it). */
  onSize?: (width: number, height: number) => void;
  /** A small copy of a picture shown elsewhere: it neither arrives nor lands. */
  quiet?: boolean;
}) {
  const { t } = useI18n();
  const [marks, setMarks] = useState(() => marksOf(assetID, quiet));
  if (marks.assetID !== assetID) setMarks(marksOf(assetID, quiet));
  const base = mediaURL(assetID, tier);
  // Tries for this address. A new size (another address) starts again from
  // none, so an earlier failure never carries over to it.
  const [tries, setTries] = useState({ base, n: 0, failed: false });
  const own = tries.base === base ? tries : { base, n: 0, failed: false };
  const want = own.n ? `${base}&retry=${own.n}` : base;
  const [current, setCurrent] = useState<string | null>(() =>
    shown.has(want) ? want : null,
  );
  // It had to be fetched: it fades in, once.
  const [waited, setWaited] = useState(current === null);
  const displayed = useContext(PartShown);
  if (!displayed && current && (waited || marks.arrive)) {
    setWaited(false);
    setMarks((m) => ({ ...m, arrive: false }));
  }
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
  // (Until the new one is decoded, the old picture is still the one shown.)
  const arrive =
    marks.arrive &&
    !!current?.startsWith(`${mediaURL(assetID, "thumb").split("?")[0]}?`);
  return (
    <div
      className={"canvas-image" + (marks.land ? " is-landed" : "")}
      onAnimationEnd={(e) => {
        // (The ring is the wrapper's own, on its ::after.)
        if (e.target === e.currentTarget)
          setMarks((m) => ({ ...m, land: false }));
      }}
    >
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
          className={arrive ? "is-arrived" : waited ? "is-waited" : undefined}
          onAnimationEnd={() => {
            // Once: without the class, nothing plays it again.
            setWaited(false);
            if (arrive) setMarks((m) => ({ ...m, arrive: false }));
          }}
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
