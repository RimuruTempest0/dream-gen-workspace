// Which pictures of a card can be looked at large and saved (0.9.16): an image
// card's own picture, a shot's 候选图 or an 出图卡片's pictures. A picture still
// being made, failed or 结果未知 is not among them, so there is nothing of it to view.
import type { CanvasCard, CanvasImageGenCard, CanvasShotCard } from "../api";
import { genChosen } from "./gen";
import { needsPick } from "./nextStep";
import { chosenOf, shotsOf } from "./script";

/** The pictures 看大图 walks through, in the order the card shows them. */
export function picturesOf(card: CanvasCard): string[] {
  if (card.kind === "image") return [card.assetID];
  if (card.kind === "shot" || card.kind === "imagegen")
    return card.candidates ?? [];
  return [];
}

/** The picture 看大图 opens at from the selection bar ("" when there is none). */
export function firstViewOf(card: CanvasCard): string {
  if (card.kind === "shot") return chosenOf(card);
  if (card.kind === "imagegen") return genChosen(card);
  return picturesOf(card)[0] ?? "";
}

/**
 * The one picture 保存到电脑 on the selection bar means: none while a shot is
 * still waiting for its pick (the viewer saves whichever is shown).
 */
export function savableOf(card: CanvasCard): string {
  if (card.kind === "shot" && needsPick(card)) return "";
  return firstViewOf(card);
}

/**
 * The name a save from the canvas offers, without extension: a shot's own
 * title, with the candidate's number when there are several. None for an image
 * card, which has no title: its file keeps its name.
 */
export function saveNameOf(
  card: CanvasCard,
  assetID: string,
  shotTitle: string,
): string | undefined {
  if (card.kind !== "shot") return undefined;
  const all = picturesOf(card);
  return all.length > 1
    ? `${shotTitle}-${all.indexOf(assetID) + 1}`
    : shotTitle;
}

/**
 * The shot whose picture is picked next, after `card`: the shots of its script in
 * their order, starting after this one and wrapping round; the first other one
 * that waits for a pick. null when none does.
 */
export function nextToPick(
  cards: CanvasCard[],
  card: CanvasShotCard,
): CanvasShotCard | null {
  const shots = shotsOf(cards, card.scriptID);
  const at = shots.findIndex((s) => s.id === card.id);
  const after = [...shots.slice(at + 1), ...shots.slice(0, at + 1)];
  return after.find((s) => s.id !== card.id && needsPick(s)) ?? null;
}

/**
 * Picking the pictures of this shot's script is over: it has several shots, each
 * with a picture, and none waits for a pick. A script of one shot says nothing.
 */
export function allPicked(cards: CanvasCard[], card: CanvasShotCard): boolean {
  const shots = shotsOf(cards, card.scriptID);
  return (
    shots.length >= 2 &&
    shots.every((s) => picturesOf(s).length > 0 && !needsPick(s))
  );
}

/** Whether the card marks this picture as the chosen one. */
export function shownChosen(
  card: CanvasShotCard | CanvasImageGenCard,
  assetID: string,
) {
  if (card.kind === "imagegen") return genChosen(card) === assetID;
  return !needsPick(card) && chosenOf(card) === assetID;
}
