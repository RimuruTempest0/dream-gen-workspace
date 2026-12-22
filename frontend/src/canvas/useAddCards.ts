// Adding cards to the canvas. `addCard(what, at)` is the one way to ask for a
// new card of any kind at a canvas point (canvas units); with no point each kind
// goes where it always has (addCard.ts). The other functions returned are the
// same ways in, for the callers that had them by name.
import { useCallback, useRef, type MutableRefObject } from "react";
import {
  call,
  type Asset,
  type Canvas,
  type CanvasCard,
  type CanvasGroupCard,
} from "../api";
import type { useActions } from "../ui";
import type { useI18n } from "../i18n";
import { emptyGroupAt, imageCardsAt, scriptSpotAt } from "./addCard";
import type { CanvasPoint } from "./addCard";
import {
  focusView,
  visibleRect,
  type Rect,
  type Size,
  type View,
} from "./geometry";
import { resolveGroupAction } from "./group";
import type { Doc, History } from "./history";
import { MAX_CARDS, MAX_SCRIPTS, isScript, newScriptCard } from "./script";

export type NewCard =
  /** A 文字稿 card, opened for typing. `middle`: see scriptSpotAt. */
  | { kind: "script"; middle?: boolean }
  /** Image cards for works that are at hand. */
  | { kind: "images"; assets: Asset[] }
  /** Files of this computer: the program asks which, then they are cards. */
  | { kind: "import" }
  /** Works picked from the library window. */
  | { kind: "pick" }
  /** The 生成图片 window; its pictures go round the point. */
  | { kind: "generate" }
  /** A group: round the selected cards, or an empty one (only then at the point). */
  | { kind: "group" };

type Notifier = {
  info: (m: { message: string; duration?: number }) => void;
  warning: (m: { message: string }) => void;
};

export function useAddCards({
  hist,
  view,
  live,
  lineRef,
  saverRef,
  opening,
  notification,
  t,
  actions,
  change,
  select,
  glideTo,
  startEdit,
  setPicker,
  setGenDialog,
}: {
  hist: MutableRefObject<History>;
  view: MutableRefObject<View>;
  live: MutableRefObject<{ size: Size; selected: Set<string> }>;
  lineRef: MutableRefObject<{ ratio: Canvas["ratio"] }>;
  saverRef: MutableRefObject<{ flush: () => Promise<unknown> }>;
  opening: MutableRefObject<boolean>;
  notification: Notifier;
  t: ReturnType<typeof useI18n>["t"];
  actions: ReturnType<typeof useActions>;
  change: (next: Doc) => void;
  select: (next: Set<string>) => void;
  glideTo: (next: View) => void;
  startEdit: (id: string, field: "text") => void;
  setPicker: (open: boolean) => void;
  setGenDialog: (d: { selected: string[]; at?: CanvasPoint }) => void;
}) {
  // Where the library window's picks are to go (set each time it is opened).
  const pickAt = useRef<CanvasPoint | undefined>(undefined);

  /** New image cards for works, placed round a point or the middle of the view. */
  const imageCardsFor = useCallback(
    (assets: Asset[], existing: CanvasCard[], at?: CanvasPoint): CanvasCard[] =>
      imageCardsAt(
        assets,
        existing,
        view.current,
        live.current.size,
        () => crypto.randomUUID(),
        at,
      ),
    [],
  );
  /** The canvas is full: no more cards (the one message every way of adding a card gives). */
  const warnCardsMax = useCallback(
    () =>
      notification.warning({
        message: t("canvas.cardsMax", { max: MAX_CARDS }),
      }),
    [notification, t],
  );
  const addAssets = useCallback(
    (assets: Asset[], at?: CanvasPoint) => {
      if (!assets.length) return;
      const d = hist.current.present;
      if (d.cards.length + assets.length > MAX_CARDS) return warnCardsMax();
      const added = imageCardsFor(assets, d.cards, at);
      change({ ...d, cards: [...d.cards, ...added] });
      select(new Set(added.map((c) => c.id)));
    },
    [change, select, warnCardsMax, imageCardsFor],
  );
  const importAt = async (at?: CanvasPoint) => {
    const assets = await actions.run(() => call<Asset[]>("ImportFiles"));
    if (assets?.length) addAssets(assets, at);
  };
  // (A click handler: its event is not a point.)
  const importLocal = () => importAt();

  const openPicker = (at?: CanvasPoint) => {
    pickAt.current = at;
    setPicker(true);
  };
  const addPicked = useCallback(
    (assets: Asset[]) => addAssets(assets, pickAt.current),
    [addAssets],
  );

  const createGroup = useCallback(
    (at?: CanvasPoint) => {
      const d = hist.current.present;
      if (d.cards.length + 1 > MAX_CARDS) return warnCardsMax();
      const action = resolveGroupAction(d.cards, live.current.selected);
      if (action.kind === "only-groups") {
        notification.info({
          message: t("canvas.group.noNesting"),
          duration: 3,
        });
        return;
      }
      let rect: Rect;
      if (action.kind === "empty") {
        rect = emptyGroupAt(d.cards, view.current, live.current.size, at);
      } else {
        rect = action.rect;
      }
      const card: CanvasGroupCard = {
        id: crypto.randomUUID(),
        kind: "group",
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
      };
      change({ ...d, cards: [...d.cards, card] });
      select(new Set([card.id]));
    },
    [change, notification, select, t, warnCardsMax],
  );

  // `middle`: the card itself is in the middle of what the window shows (the
  // entry of an empty canvas); otherwise it sits to the left with room for its
  // shots on the right (the toolbar button).
  const addScript = useCallback(
    (middle = false, at?: CanvasPoint) => {
      const d = hist.current.present;
      if (d.cards.filter(isScript).length >= MAX_SCRIPTS) {
        notification.warning({
          message: t("canvas.scriptsMax", { max: MAX_SCRIPTS }),
        });
        return;
      }
      if (d.cards.length + 1 > MAX_CARDS) return warnCardsMax();
      const v = view.current;
      const area = live.current.size;
      const spot = scriptSpotAt({
        cards: d.cards,
        ratio: lineRef.current.ratio,
        view: v,
        area,
        middle,
        at,
      });
      const card = newScriptCard(crypto.randomUUID(), spot);
      change({ ...d, cards: [...d.cards, card] });
      // Below the scripts already there it may be out of the window: the
      // window goes to it, so what is typed is seen.
      const shown = visibleRect(v, area, 0);
      if (
        card.x < shown.x ||
        card.y < shown.y ||
        card.x + card.w > shown.x + shown.w ||
        card.y + card.h > shown.y + shown.h
      )
        glideTo(focusView(v, [card], area));
      startEdit(card.id, "text");
    },
    [change, glideTo, notification, startEdit, warnCardsMax],
  );

  /** Open the window: the selected image cards are the 参考图 it starts with. */
  const openGenerate = useCallback(async (at?: CanvasPoint) => {
    opening.current = true;
    // The canvas's 生成设置 are read from the saved canvas.
    await saverRef.current.flush();
    const assets: string[] = [];
    for (const c of hist.current.present.cards)
      if (
        c.kind === "image" &&
        live.current.selected.has(c.id) &&
        !assets.includes(c.assetID)
      )
        assets.push(c.assetID);
    setGenDialog({ selected: assets, at });
  }, []);

  const addCard = (what: NewCard, at?: CanvasPoint) => {
    switch (what.kind) {
      case "script":
        return addScript(what.middle, at);
      case "images":
        return addAssets(what.assets, at);
      case "import":
        return void importAt(at);
      case "pick":
        return openPicker(at);
      case "generate":
        return void openGenerate(at);
      case "group":
        return createGroup(at);
    }
  };

  return {
    addCard,
    addAssets,
    addPicked,
    addScript,
    createGroup,
    imageCardsFor,
    importLocal,
    openGenerate,
    warnCardsMax,
  };
}
