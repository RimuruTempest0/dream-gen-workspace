// Pure geometry & state helpers for canvas groups (0.9.11).
import type { CanvasCard, CanvasGroupCard, CanvasLink } from "../api";
import { MAX_CARD, type Corner, type Rect } from "./geometry";

export const GROUP_TITLE_MAX = 80;
export const GROUP_TITLE_H = 36;
export const GROUP_PAD = 24;
export const GROUP_DEFAULT_SIZE = { w: 480, h: 360 };
export const GROUP_MIN_SIZE = { w: 180, h: 120 };

export const isGroupCard = (c: CanvasCard): c is CanvasGroupCard =>
  c.kind === "group";

export function cardCenter(r: Rect): { x: number; y: number } {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

/** True when `card`'s center point lies inside `group` (inclusive of edges). */
export function isCenterInGroup(card: Rect, group: Rect): boolean {
  const { x, y } = cardCenter(card);
  return (
    x >= group.x &&
    x <= group.x + group.w &&
    y >= group.y &&
    y <= group.y + group.h
  );
}

/**
 * Single-layer non-nesting filter: returns non-group cards whose centers lie
 * inside `group`.
 */
export function membersOfGroup(
  cards: readonly CanvasCard[],
  group: Rect,
): CanvasCard[] {
  return cards.filter((c) => !isGroupCard(c) && isCenterInGroup(c, group));
}

/**
 * Computes a bounding box wrapping all non-group cards in `cards` with
 * `pad` on all sides and `titleH` reserved at the top for the group titlebar.
 */
export function boundsForGroup(
  cards: readonly CanvasCard[],
  pad = GROUP_PAD,
  titleH = GROUP_TITLE_H,
): Rect | null {
  const nonGroup = cards.filter((c) => !isGroupCard(c));
  if (nonGroup.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of nonGroup) {
    if (c.x < minX) minX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.x + c.w > maxX) maxX = c.x + c.w;
    if (c.y + c.h > maxY) maxY = c.y + c.h;
  }
  return {
    x: minX - pad,
    y: minY - pad - titleH,
    w: maxX - minX + pad * 2,
    h: maxY - minY + pad * 2 + titleH,
  };
}

export type GroupAction =
  | { kind: "empty" }
  | { kind: "wrap"; members: CanvasCard[]; rect: Rect }
  | { kind: "only-groups" };

/**
 * Resolves what creating a group from the current selection should do:
 * - nothing selected -> create an empty group
 * - only groups selected -> refuse nesting ("only-groups")
 * - at least one non-group card selected -> wrap those non-group cards
 */
export function resolveGroupAction(
  cards: readonly CanvasCard[],
  selectedIds: ReadonlySet<string>,
): GroupAction {
  if (selectedIds.size === 0) return { kind: "empty" };
  const selected = cards.filter((c) => selectedIds.has(c.id));
  const members = selected.filter((c) => !isGroupCard(c));
  if (members.length === 0) return { kind: "only-groups" };
  const rect = boundsForGroup(members);
  if (!rect) return { kind: "empty" };
  return { kind: "wrap", members, rect };
}

/**
 * Dissolves the specified group cards while keeping all non-group cards and
 * all links intact.
 */
export function dissolveGroups<
  T extends { cards: CanvasCard[]; links: CanvasLink[] },
>(doc: T, groupIds: ReadonlySet<string>): T {
  return {
    ...doc,
    cards: doc.cards.filter((c) => !(isGroupCard(c) && groupIds.has(c.id))),
  };
}

/**
 * Normalizes a group title to a single line of at most GROUP_TITLE_MAX runes.
 */
export function normalizeGroupTitle(raw: string): string {
  const singleLine = raw.replace(/[\r\n\t\u0000-\u001f\u007f]+/g, " ").trim();
  return [...singleLine].slice(0, GROUP_TITLE_MAX).join("");
}

/**
 * Resizes a group rect independently in width and height from `corner`,
 * keeping the opposite corner fixed and clamping to [minW/minH, MAX_CARD].
 */
export function resizeGroupFromCorner(
  card: Rect,
  corner: Corner,
  point: { x: number; y: number },
  minW = GROUP_MIN_SIZE.w,
  minH = GROUP_MIN_SIZE.h,
): Rect {
  const ax = corner === "nw" || corner === "sw" ? card.x + card.w : card.x;
  const ay = corner === "nw" || corner === "ne" ? card.y + card.h : card.y;
  const rawW = corner === "nw" || corner === "sw" ? ax - point.x : point.x - ax;
  const rawH = corner === "nw" || corner === "ne" ? ay - point.y : point.y - ay;
  const w = Math.round(Math.min(MAX_CARD, Math.max(minW, rawW)));
  const h = Math.round(Math.min(MAX_CARD, Math.max(minH, rawH)));
  return {
    x: corner === "nw" || corner === "sw" ? ax - w : ax,
    y: corner === "nw" || corner === "ne" ? ay - h : ay,
    w,
    h,
  };
}
