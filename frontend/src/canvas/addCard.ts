// Where a new card goes. Each rule takes an optional canvas point (`at`, canvas
// units): with none, the card goes where it always has, round the middle of what
// the window shows (a toolbar 文字稿 near its left edge); with one, round that
// point. Either way it is moved to the nearest free spot, never on top of a card.
import type { Asset, CanvasCard } from "../api";
import {
  cardSize,
  centerOf,
  newCardLongSide,
  placeCards,
  type Rect,
  type Size,
  type View,
} from "./geometry";
import { GROUP_DEFAULT_SIZE } from "./group";
import {
  SCRIPT_SIZE,
  newScriptSpot,
  scriptFootprint,
  takenSpace,
} from "./script";

/** A point in canvas units. */
export type CanvasPoint = { x: number; y: number };

/** New image cards for works, side by side. */
export function imageCardsAt(
  assets: Asset[],
  existing: CanvasCard[],
  view: View,
  area: Size,
  makeID: () => string,
  at?: CanvasPoint,
): CanvasCard[] {
  const long = newCardLongSide(view.k);
  const sizes = assets.map((a) => cardSize(a.width, a.height, long));
  const spots = placeCards(
    sizes,
    at ?? centerOf(view, area),
    existing,
    Math.max(long * 2, (area.w / view.k) * 0.8),
  );
  return assets.map((a, i) => ({
    id: makeID(),
    kind: "image",
    x: spots[i].x,
    y: spots[i].y,
    w: sizes[i].w,
    h: sizes[i].h,
    assetID: a.id,
  }));
}

/**
 * The top left corner of a new 文字稿 card. `middle`: the card itself is in the
 * middle of the window (the entry of an empty canvas); a point does the same
 * round that point. Otherwise it sits to the left with room for its shots on
 * the right.
 */
export function scriptSpotAt({
  cards,
  ratio,
  view,
  area,
  middle,
  at,
}: {
  cards: CanvasCard[];
  ratio: string;
  view: View;
  area: Size;
  middle: boolean;
  at?: CanvasPoint;
}): CanvasPoint {
  const foot = scriptFootprint(ratio);
  const mid = at ?? centerOf(view, area);
  // Room for the script and the shots to its right: the script itself sits
  // near the left edge of the view, clear of the cards and of the shot rows
  // the scripts already there keep (0.9.14).
  const wide = area.w / view.k;
  return middle || at
    ? placeCards(
        [SCRIPT_SIZE],
        mid,
        takenSpace(cards, ratio),
        SCRIPT_SIZE.w * 2,
      )[0]
    : newScriptSpot(
        cards,
        { x: mid.x - wide / 2 + wide * 0.05 + foot.w / 2, y: mid.y },
        ratio,
      );
}

/** Where a new, empty group goes. */
export function emptyGroupAt(
  cards: CanvasCard[],
  view: View,
  area: Size,
  at?: CanvasPoint,
): Rect {
  const mid = at ?? centerOf(view, area);
  const [spot] = placeCards(
    [GROUP_DEFAULT_SIZE],
    mid,
    cards,
    GROUP_DEFAULT_SIZE.w * 2,
  );
  return {
    x: spot.x,
    y: spot.y,
    w: GROUP_DEFAULT_SIZE.w,
    h: GROUP_DEFAULT_SIZE.h,
  };
}
