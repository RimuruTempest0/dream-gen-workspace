// Adding cards to the canvas. `addCard(what, { at, linkFrom })` is the one way
// to ask for a new card of any kind: at a canvas point (canvas units; with none
// each kind goes where it always has, addCard.ts), linked to a card that is
// there. The other functions returned are the same ways in, for the callers
// that had them by name.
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
import {
  addRefusal,
  emptyGroupAt,
  imageCardsAt,
  putCards,
  putGenCard,
  scriptSpotAt,
} from "./addCard";
import type { CanvasPoint } from "./addCard";
import { sourceStanding } from "./connect";
import {
  GEN_MAX_PICTURES,
  MAX_GEN_CARDS,
  isGenKind,
  type CanvasGenCard,
} from "./gen";
import type { GenKind } from "./genDriver";
import {
  focusView,
  visibleRect,
  type Rect,
  type Size,
  type View,
} from "./geometry";
import { resolveGroupAction } from "./group";
import type { Doc, History } from "./history";
import {
  MAX_CARDS,
  MAX_REFERENCES,
  MAX_SCRIPTS,
  linkBetween,
  newScriptCard,
} from "./script";
import { VIEW_MS } from "./useZoomGlide";

export type NewCard =
  /** A 文字稿 card, opened for typing. `middle`: see scriptSpotAt. */
  | { kind: "script"; middle?: boolean }
  /** Image cards for works that are at hand. */
  | { kind: "images"; assets: Asset[] }
  /** Files of this computer: the program asks which, then they are cards. */
  | { kind: "import" }
  /** Works picked from the library window. */
  | { kind: "pick" }
  /**
   * The 生成图片 window; its pictures go round the point. `linkFrom` is ignored:
   * the reference pictures of a generation are chosen in its window.
   */
  | { kind: "generate" }
  /**
   * A group: round the selected cards, or an empty one (only then at the point).
   * A group is linked to nothing.
   */
  | { kind: "group" }
  /**
   * An 出图卡片, 视频卡片 or 音频卡片, its composer open. With no `linkFrom` the
   * selected image cards are linked into it.
   */
  | { kind: GenKind };

export type AddCardOptions = {
  /** A canvas point. */
  at?: CanvasPoint;
  /**
   * The id of a card to link the new cards with, in the same undo step, when
   * the two go together (linkBetween); otherwise they are added unlinked.
   */
  linkFrom?: string;
  /**
   * What is selected stays selected, and nothing takes the keyboard or moves the
   * view (a card added for the customer, not by them).
   */
  keepSelection?: boolean;
  /** Cards that generate only: these cards are linked into the new one. */
  linkIn?: string[];
};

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
  reserved,
  announce,
  splits,
  genAdded,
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
  glideTo: (next: View, ms?: number) => void;
  startEdit: (id: string, field: "text") => void;
  setPicker: (open: boolean) => void;
  setGenDialog: (d: { selected: string[]; at?: CanvasPoint }) => void;
  /** The places kept for pictures still being made. */
  reserved: () => Rect[];
  /** For screen readers: what was linked. */
  announce: (words: string) => void;
  /** The scripts being split now, by id: their 镜头 are about to be replaced. */
  splits: MutableRefObject<ReadonlyMap<string, unknown>>;
  /** A card that generates was added by the customer: show it and its composer. */
  genAdded: (card: CanvasGenCard) => void;
}) {
  // Where the library window's picks are to go and what they are linked with
  // (set each time it is opened).
  const pickAt = useRef<AddCardOptions>({});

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
        reserved(),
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
  /**
   * `linkFrom` as it stands when the cards land (the library window or an import
   * may have taken a while); a link that has to be given up is told.
   */
  const linkStanding = useCallback(
    (d: Doc, linkFrom?: string) => {
      if (!linkFrom) return undefined;
      const standing = sourceStanding(d, linkFrom, (id) =>
        splits.current.has(id),
      );
      if (standing === "ok") return linkFrom;
      notification.warning({
        message: t(
          standing === "gone"
            ? "canvas.connect.sourceGone"
            : "canvas.connect.splitDropped",
        ),
      });
      return undefined;
    },
    [notification, splits, t],
  );
  /**
   * What came of `linkFrom`: said when all the new cards are linked, shown when
   * the slot had room for fewer.
   */
  const tellLinked = useCallback(
    (before: Doc, after: Doc, added: CanvasCard[], linkFrom?: string) => {
      const source = before.cards.find((c) => c.id === linkFrom);
      if (!source) return;
      const pairs = added.flatMap((c) => linkBetween(source, c) ?? []);
      if (!pairs.length) return;
      const linked = after.links.length - before.links.length;
      if (linked < pairs.length)
        notification.warning({
          message: t("canvas.connect.partial", {
            added: added.length,
            linked,
            max: MAX_REFERENCES,
          }),
        });
      else
        announce(
          t(
            pairs[0].role === "character"
              ? "canvas.connect.doneCharacter"
              : pairs[0].role === "reference"
                ? "canvas.connect.doneReference"
                : "canvas.connect.doneInput",
          ),
        );
    },
    [announce, notification, t],
  );
  const addAssets = useCallback(
    (assets: Asset[], { at, linkFrom, keepSelection }: AddCardOptions = {}) => {
      if (!assets.length) return [];
      const d = hist.current.present;
      const refuse = () => {
        warnCardsMax();
        return null;
      };
      // Asked before placing: placing that many cards is not free.
      if (addRefusal(d.cards, assets.length)) return refuse();
      const added = imageCardsFor(assets, d.cards, at);
      const link = linkStanding(d, linkFrom);
      const put = putCards(d, added, link, () => crypto.randomUUID());
      if (!put) return refuse();
      change(put.doc);
      tellLinked(d, put.doc, added, link);
      if (!keepSelection) select(new Set(put.ids));
      return put.ids;
    },
    [change, select, warnCardsMax, imageCardsFor, linkStanding, tellLinked],
  );
  const importAt = async (opts?: AddCardOptions) => {
    const assets = await actions.run(() => call<Asset[]>("ImportFiles"));
    if (assets?.length) addAssets(assets, opts);
  };
  // (A click handler: its event is not a point.)
  const importLocal = () => importAt();

  const openPicker = (opts: AddCardOptions = {}) => {
    pickAt.current = opts;
    setPicker(true);
  };
  const addPicked = useCallback(
    (assets: Asset[]) => addAssets(assets, pickAt.current),
    [addAssets],
  );

  const createGroup = useCallback(
    // `keepSelection`: an empty group, and the selection stays as it is.
    (at?: CanvasPoint, keepSelection?: boolean) => {
      const d = hist.current.present;
      if (addRefusal(d.cards, 1)) {
        warnCardsMax();
        return null;
      }
      const action = resolveGroupAction(
        d.cards,
        keepSelection ? new Set() : live.current.selected,
      );
      if (action.kind === "only-groups") {
        notification.info({
          message: t("canvas.group.noNesting"),
          duration: 3,
        });
        return null;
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
      if (!keepSelection) select(new Set([card.id]));
      return [card.id];
    },
    [change, notification, select, t, warnCardsMax],
  );

  // `middle`: the card itself is in the middle of what the window shows (the
  // entry of an empty canvas); otherwise it sits to the left with room for its
  // shots on the right (the toolbar button).
  const addScript = useCallback(
    (middle = false, { at, linkFrom, keepSelection }: AddCardOptions = {}) => {
      const d = hist.current.present;
      const refused = addRefusal(d.cards, 1, 1);
      if (refused === "scripts-max") {
        notification.warning({
          message: t("canvas.scriptsMax", { max: MAX_SCRIPTS }),
        });
        return null;
      }
      if (refused) {
        warnCardsMax();
        return null;
      }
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
      const link = linkStanding(d, linkFrom);
      const put = putCards(d, [card], link, () => crypto.randomUUID());
      if (!put) return null;
      change(put.doc);
      tellLinked(d, put.doc, [card], link);
      if (keepSelection) return put.ids;
      // Below the scripts already there it may be out of the window: the
      // window goes to it, so what is typed is seen.
      const shown = visibleRect(v, area, 0);
      if (
        card.x < shown.x ||
        card.y < shown.y ||
        card.x + card.w > shown.x + shown.w ||
        card.y + card.h > shown.y + shown.h
      )
        glideTo(focusView(v, [card], area), VIEW_MS);
      startEdit(card.id, "text");
      return put.ids;
    },
    [
      change,
      glideTo,
      linkStanding,
      notification,
      startEdit,
      tellLinked,
      warnCardsMax,
    ],
  );

  const addGen = useCallback(
    (
      kind: GenKind,
      { at, linkFrom, linkIn, keepSelection }: AddCardOptions = {},
    ) => {
      const d = hist.current.present;
      if (addRefusal(d.cards, 1, 0, { [kind]: 1 }) === "gen-max") {
        notification.warning({
          message: t("canvas.make.max", {
            max: MAX_GEN_CARDS,
            name: t(`canvas.make.name.${kind}`),
          }),
        });
        return null;
      }
      const link = linkStanding(d, linkFrom);
      // The selected pictures go along (in the order they were selected).
      const pictures =
        linkIn ??
        (keepSelection || linkFrom || !GEN_MAX_PICTURES[kind]
          ? []
          : [...live.current.selected].filter(
              (id) => d.cards.find((c) => c.id === id)?.kind === "image",
            ));
      const sources = link ? [link] : pictures;
      const put = putGenCard(
        d,
        kind,
        view.current,
        live.current.size,
        () => crypto.randomUUID(),
        sources,
        at,
      );
      if (!put) {
        warnCardsMax();
        return null;
      }
      change(put.doc);
      const linked = put.doc.links.length - d.links.length;
      if (linked < sources.length)
        notification.warning({
          message: t("canvas.make.partial", {
            count: linked,
            max: GEN_MAX_PICTURES[kind],
          }),
        });
      else if (linked) announce(t("canvas.make.linkedIn", { count: linked }));
      if (!keepSelection) {
        select(new Set([put.card.id]));
        genAdded(put.card);
      }
      return [put.card.id];
    },
    [
      announce,
      change,
      genAdded,
      linkStanding,
      notification,
      select,
      t,
      warnCardsMax,
    ],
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

  /**
   * The ids of the cards added now; null when refused (a full canvas, too many
   * 文字稿, a group round groups only), and the customer has been told. [] for
   * the kinds whose cards arrive later (pick, import, generate).
   */
  const addCard = (
    what: NewCard,
    opts: AddCardOptions = {},
  ): string[] | null => {
    if (isGenKind(what.kind)) return addGen(what.kind, opts);
    switch (what.kind) {
      case "script":
        return addScript(what.middle, opts);
      case "images":
        return addAssets(what.assets, opts);
      case "import":
        void importAt(opts);
        return [];
      case "pick":
        openPicker(opts);
        return [];
      case "generate":
        void openGenerate(opts.at);
        return [];
      case "group":
        return createGroup(opts.at, opts.keepSelection);
    }
    return null;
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
