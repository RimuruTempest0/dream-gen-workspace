// The rules of linking by dragging from a card's handle (0.9.16), without a
// window: which cards have a handle, whether two cards may be linked (and why
// not), which card is under the pointer, and what can be made on blank canvas
// already linked. The legality and the cap are linkBetween's and linkSlot's, and
// for the cards that generate (0.9.18) judgeInput's (gen.ts).
import type { CanvasCard } from "../api";
import type { CanvasPoint } from "./addCard";
import { isGenCard, judgeInput, type InputRefusal } from "./gen";
import type { Doc } from "./history";
import type { AddKind } from "./menu";
import { linkBetween, linkSlot, type LinkRole } from "./script";

/**
 * A card that has something to give: an image, a 文字稿, a 镜头 or an 出图卡片.
 * A 成片, a 分组, a 视频卡片 and an 音频卡片 give nothing.
 */
export const canLinkFrom = (card: CanvasCard) =>
  card.kind === "image" ||
  card.kind === "script" ||
  card.kind === "shot" ||
  card.kind === "imagegen";

export type Refusal =
  /** The same card, or one that is gone. */
  | { why: "gone" }
  /** From an image: the other card is no 文字稿 and no 镜头. */
  | { why: "pair" }
  /** From a 文字稿 or a 镜头: the other card is no image. */
  | { why: "needImage" }
  | { why: "linked" }
  /** The slot holds as many pictures as go along; `shared`: of the script's. */
  | { why: "full"; shared: number }
  /** The 镜头 is about to be replaced by a new split. */
  | { why: "splitting" }
  /** A card that generates is one of the two (gen.ts). */
  | InputRefusal;

export type Verdict =
  | { ok: true; from: string; to: string; role: LinkRole }
  | ({ ok: false } & Refusal);

/** The script of a 文字稿 or 镜头 card. */
const scriptOf = (c: CanvasCard) =>
  c.kind === "script" ? c.id : c.kind === "shot" ? c.scriptID : "";

/**
 * May these two be linked, `sourceID` being the card dragged? Between old cards
 * the image is always the link's `from`, whichever was dragged; with a card that
 * generates the dragged card is the one that gives.
 */
export function judgeLink(
  doc: Doc,
  sourceID: string,
  targetID: string,
  splitting: (scriptID: string) => boolean = () => false,
): Verdict {
  const source = doc.cards.find((c) => c.id === sourceID);
  const target = doc.cards.find((c) => c.id === targetID);
  if (!source || !target || source === target)
    return { ok: false, why: "gone" };
  if (isGenCard(source) || isGenCard(target))
    return judgeInput(doc, source.id, target.id);
  const spec = linkBetween(source, target);
  if (!spec)
    return { ok: false, why: source.kind === "image" ? "pair" : "needImage" };
  const image = source.id === spec.from ? source : target;
  const other = source.id === spec.to ? source : target;
  if (other.kind === "shot" && splitting(other.scriptID))
    return { ok: false, why: "splitting" };
  if (
    doc.links.some(
      (l) => l.from === spec.from && l.to === spec.to && l.role === spec.role,
    )
  )
    return { ok: false, why: "linked" };
  const slot = linkSlot(doc, other)!;
  if (
    slot.room === 0 &&
    !(image.kind === "image" && slot.counted.has(image.assetID))
  )
    return { ok: false, why: "full", shared: slot.shared };
  return { ok: true, ...spec };
}

/**
 * Why nothing new can be linked to this card before there is another card at
 * all: a 文字稿 or 镜头 with a full slot, or a 镜头 being split again.
 */
export function closedSlot(
  doc: Doc,
  card: CanvasCard,
  splitting: (scriptID: string) => boolean = () => false,
): Refusal | null {
  if (card.kind === "shot" && splitting(scriptOf(card)))
    return { why: "splitting" };
  const slot = linkSlot(doc, card);
  return slot && slot.room === 0 ? { why: "full", shared: slot.shared } : null;
}

/**
 * What the add menu may offer on blank canvas, to be made already linked with
 * this card (in the menu's order). From an image: a 文字稿 (a 镜头 is not added
 * by hand) or a card that takes its picture. From a 文字稿: the cards that take
 * its text, or image cards. From a 镜头: image cards. From an 出图卡片: the cards
 * that take its picture. 生成图片 and 分组 take no link.
 */
export function linkableKinds(card: CanvasCard): AddKind[] {
  switch (card.kind) {
    case "image":
      return ["script", "imagegen", "videogen"];
    case "script":
      return ["imagegen", "videogen", "audiogen", "pick", "import"];
    case "shot":
      return ["pick", "import"];
    case "imagegen":
      return ["imagegen", "videogen"];
    default:
      return [];
  }
}

/** The kinds that need no place in the card's own slot (角色图 / 参考图). */
export const freeOfSlot = (kind: AddKind) =>
  kind !== "pick" && kind !== "import";

/**
 * The card under the point `p` of a link being dragged: the topmost one that
 * takes it, else the topmost other card (to say why not). A 分组 counts as
 * background.
 */
export function cardUnder(
  cards: ReadonlyArray<CanvasCard>,
  p: CanvasPoint,
  takes: (card: CanvasCard) => boolean,
): CanvasCard | null {
  let other: CanvasCard | null = null;
  for (let i = cards.length - 1; i >= 0; i--) {
    const c = cards[i];
    if (c.kind === "group") continue;
    if (p.x < c.x || p.y < c.y || p.x > c.x + c.w || p.y > c.y + c.h) continue;
    if (takes(c)) return c;
    other ??= c;
  }
  return other;
}

/** A card smaller than this on screen (either way) has no handle for the pointer. */
const HANDLE_ROOM = 60;
/** The handle on screen (canvas.css): this big, half on each side of the edge. */
const HANDLE = 28;

/**
 * "": the handle is in its place, half over the card's right edge. "inside": a
 * card beside this one is in the way, so it sits wholly inside. "off": not for
 * the pointer (the keyboard still has it).
 */
export type Cramped = "" | "inside" | "off";

/**
 * Where this card's handle can be at this zoom without lying over another card
 * and taking its clicks. A card too small on screen has none. A card that holds
 * the whole of this one (it lies on it) is its background, not a neighbour; so
 * is a 分组.
 */
export function handleCramped(
  card: CanvasCard,
  cards: ReadonlyArray<CanvasCard>,
  k: number,
): Cramped {
  if (card.w * k < HANDLE_ROOM || card.h * k < HANDLE_ROOM) return "off";
  const size = HANDLE / k;
  const x = card.x + card.w;
  const y = card.y + card.h / 2;
  const covers = (left: number) =>
    cards.some(
      (o) =>
        o.id !== card.id &&
        o.kind !== "group" &&
        o.x < left + size &&
        o.x + o.w > left &&
        o.y < y + size / 2 &&
        o.y + o.h > y - size / 2 &&
        !(
          o.x <= card.x &&
          o.y <= card.y &&
          o.x + o.w >= x &&
          o.y + o.h >= card.y + card.h
        ),
    );
  if (!covers(x - size / 2)) return "";
  return covers(x - size) ? "off" : "inside";
}

/**
 * The card new pictures were to be linked with, judged again when they land
 * (the library window or an import may have taken a while): gone, or a 镜头
 * about to be replaced by a new split.
 */
export function sourceStanding(
  doc: Doc,
  linkFrom: string,
  splitting: (scriptID: string) => boolean,
): "gone" | "splitting" | "ok" {
  const source = doc.cards.find((c) => c.id === linkFrom);
  if (!source) return "gone";
  return source.kind === "shot" && splitting(source.scriptID)
    ? "splitting"
    : "ok";
}
