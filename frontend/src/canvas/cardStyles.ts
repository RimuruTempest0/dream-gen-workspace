// A drag or a resize writes a card element's style straight to it and commits
// once at the end (useCanvasPointer), so nothing is rendered while it goes on.
// What is drawn from the cards' places (the links, the lineage) follows those
// styles through here.
import type { CanvasCard } from "../api";
import type { Rect } from "./geometry";
import { styledRect } from "./lineage";

/**
 * Where the cards of a layer are now: the element's own style, or the
 * document's place for one that is not drawn (far off screen). Each card is
 * read once, however often it is asked for; reading a style forces no layout.
 */
export function cardPlaces(layer: Element, cardAt: Map<string, CanvasCard>) {
  const els = new Map<string, HTMLElement>();
  for (const el of layer.querySelectorAll<HTMLElement>(":scope > [data-card]"))
    els.set(el.dataset.card!, el);
  const read = new Map<string, Rect>();
  return (id: string): Rect => {
    let rect = read.get(id);
    if (!rect) {
      const el = els.get(id);
      rect = (el && styledRect(el.style)) || cardAt.get(id)!;
      read.set(id, rect);
    }
    return rect;
  };
}

/**
 * Calls `moved` with the ids of the cards whose style was written, before the
 * next frame is painted. Returns the way to stop.
 */
export function watchCards(
  layer: Element,
  moved: (ids: ReadonlySet<string>) => void,
) {
  const watch = new MutationObserver((changes) => {
    const ids = new Set<string>();
    for (const c of changes) {
      const id = (c.target as HTMLElement).dataset?.card;
      if (id) ids.add(id);
    }
    if (ids.size) moved(ids);
  });
  watch.observe(layer, {
    subtree: true,
    attributes: true,
    attributeFilter: ["style"],
  });
  return () => watch.disconnect();
}
