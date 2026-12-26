// Pure copy/paste & clipboard disambiguation helpers for the canvas (0.9.11).
import type {
  CanvasCard,
  CanvasImageGenCard,
  CanvasGroupCard,
  CanvasImageCard,
  CanvasLink,
  CanvasScriptCard,
} from "../api";
import {
  GEN_KINDS,
  MAX_GEN_CARDS,
  emptySized,
  isGenCard,
  type CanvasGenCard,
} from "./gen";
import { isCenterInGroup } from "./group";
import {
  MAX_CARDS,
  MAX_SCRIPTS,
  SCRIPT_MAX,
  isScript,
  newScriptCard,
  type Doc,
} from "./script";

export const CANVAS_CLIPBOARD_MARKER = "[imageworkbench-canvas-v1]";
export const PASTE_STEP = 36;

export type CopyableCard =
  | CanvasImageCard
  | CanvasScriptCard
  | CanvasGroupCard
  | CanvasGenCard;

export type ClipboardCardEntry = {
  sourceId: string;
  card: CopyableCard;
};

export type ClipboardLinkEntry = {
  fromSourceId: string;
  toSourceId: string;
  role: CanvasLink["role"];
};

export type ClipboardPayload = {
  marker: string;
  cards: ClipboardCardEntry[];
  links: ClipboardLinkEntry[];
  pasteCount: number;
};

export type CopyResult =
  | { kind: "empty" }
  | { kind: "refused"; reason: "non-copyable-only" }
  | { kind: "copied"; payload: ClipboardPayload; skippedCount: number };

export type PasteCanvasResult =
  | { ok: true; doc: Doc; addedIds: string[]; nextPasteCount: number }
  | { ok: false; reason: "cards-max" | "scripts-max" | "gen-max" };

export type PasteTextResult =
  | { ok: true; doc: Doc; addedId: string }
  | { ok: false; reason: "empty" | "cards-max" | "scripts-max" }
  | { ok: false; reason: "text-too-long"; length: number; max: number };

export type PasteKind = "image" | "canvas" | "text" | "none";

export function isCopyableCard(card: CanvasCard): card is CopyableCard {
  return (
    card.kind === "image" ||
    card.kind === "script" ||
    card.kind === "group" ||
    isGenCard(card)
  );
}

/** A copy of a card that generates: the prompt and the options, no results and no requests. */
function stripGenCard(card: CanvasGenCard): CanvasGenCard {
  const base = {
    id: card.id,
    x: card.x,
    y: card.y,
    w: card.w,
    h: card.h,
    ...(card.prompt !== undefined ? { prompt: card.prompt } : {}),
  };
  if (card.kind === "audiogen")
    return emptySized({
      ...base,
      kind: card.kind,
      ...(card.voice !== undefined ? { voice: card.voice } : {}),
    });
  const ratio = card.ratio !== undefined ? { ratio: card.ratio } : {};
  if (card.kind === "videogen")
    return emptySized({
      ...base,
      ...ratio,
      kind: card.kind,
      ...(card.seconds !== undefined ? { seconds: card.seconds } : {}),
    });
  const image: CanvasImageGenCard = {
    ...base,
    ...ratio,
    kind: card.kind,
    ...(card.count !== undefined ? { count: card.count } : {}),
  };
  return emptySized(image);
}

function stripCopyableCard(card: CopyableCard): CopyableCard {
  if (isGenCard(card)) return stripGenCard(card);
  if (card.kind === "image") {
    return {
      id: card.id,
      kind: "image",
      x: card.x,
      y: card.y,
      w: card.w,
      h: card.h,
      assetID: card.assetID,
    };
  }
  if (card.kind === "group") {
    return {
      id: card.id,
      kind: "group",
      x: card.x,
      y: card.y,
      w: card.w,
      h: card.h,
      ...(card.title !== undefined ? { title: card.title } : {}),
    };
  }
  // Script card: keep text, look, pace, shotCount, w, h; clear splitAt, splitJob, shotGot.
  return {
    id: card.id,
    kind: "script",
    x: card.x,
    y: card.y,
    w: card.w,
    h: card.h,
    ...(card.text !== undefined ? { text: card.text } : {}),
    ...(card.look !== undefined ? { look: card.look } : {}),
    ...(card.pace !== undefined ? { pace: card.pace } : {}),
    ...(card.shotCount !== undefined ? { shotCount: card.shotCount } : {}),
  };
}

/**
 * Builds a clipboard payload from the selected cards.
 * - Refuses when only shot/film cards are selected.
 * - Includes copyable cards whose centers lie inside any selected group.
 */
export function buildCopyPayload(
  cards: readonly CanvasCard[],
  links: readonly CanvasLink[],
  selectedIds: ReadonlySet<string>,
  token = "",
): CopyResult {
  if (selectedIds.size === 0) return { kind: "empty" };
  const selected = cards.filter((c) => selectedIds.has(c.id));
  if (selected.length === 0) return { kind: "empty" };

  const copyableSelected = selected.filter(isCopyableCard);
  const skippedCount = selected.length - copyableSelected.length;
  if (copyableSelected.length === 0) {
    return { kind: "refused", reason: "non-copyable-only" };
  }

  const seen = new Set<string>();
  const collected: CopyableCard[] = [];
  const addCard = (c: CopyableCard) => {
    if (seen.has(c.id)) return;
    seen.add(c.id);
    collected.push(c);
  };

  for (const c of copyableSelected) {
    addCard(c);
    if (c.kind === "group") {
      for (const candidate of cards) {
        if (
          candidate.kind !== "group" &&
          isCopyableCard(candidate) &&
          isCenterInGroup(candidate, c)
        ) {
          addCard(candidate);
        }
      }
    }
  }

  const copiedLinks: ClipboardLinkEntry[] = links
    .filter((l) => seen.has(l.from) && seen.has(l.to))
    .map((l) => ({
      fromSourceId: l.from,
      toSourceId: l.to,
      role: l.role,
    }));

  const marker = token
    ? `${CANVAS_CLIPBOARD_MARKER}:${token}`
    : `${CANVAS_CLIPBOARD_MARKER}:${Date.now().toString(36)}`;

  return {
    kind: "copied",
    skippedCount,
    payload: {
      marker,
      cards: collected.map((c) => ({
        sourceId: c.id,
        card: stripCopyableCard(c),
      })),
      links: copiedLinks,
      pasteCount: 0,
    },
  };
}

/**
 * Pastes an in-memory canvas payload into `doc` with staggering offset,
 * enforcing MAX_CARDS and MAX_SCRIPTS.
 */
export function pasteCanvasPayload(
  doc: Doc,
  payload: ClipboardPayload,
  makeId: () => string,
): PasteCanvasResult {
  if (doc.cards.length + payload.cards.length > MAX_CARDS) {
    return { ok: false, reason: "cards-max" };
  }
  const incomingScripts = payload.cards.filter(
    (entry) => entry.card.kind === "script",
  ).length;
  if (
    incomingScripts > 0 &&
    doc.cards.filter(isScript).length + incomingScripts > MAX_SCRIPTS
  ) {
    return { ok: false, reason: "scripts-max" };
  }

  for (const kind of GEN_KINDS) {
    const incoming = payload.cards.filter((e) => e.card.kind === kind).length;
    if (
      incoming > 0 &&
      doc.cards.filter((c) => c.kind === kind).length + incoming > MAX_GEN_CARDS
    )
      return { ok: false, reason: "gen-max" };
  }

  const step = (payload.pasteCount + 1) * PASTE_STEP;
  const idMap = new Map<string, string>();
  const added: CanvasCard[] = payload.cards.map((entry) => {
    const id = makeId();
    idMap.set(entry.sourceId, id);
    return {
      ...entry.card,
      id,
      x: entry.card.x + step,
      y: entry.card.y + step,
    };
  });

  const addedLinks: CanvasLink[] = payload.links.flatMap((l) => {
    const from = idMap.get(l.fromSourceId);
    const to = idMap.get(l.toSourceId);
    if (!from || !to) return [];
    return [{ id: makeId(), from, to, role: l.role }];
  });

  return {
    ok: true,
    doc: {
      cards: [...doc.cards, ...added],
      links: [...doc.links, ...addedLinks],
    },
    addedIds: added.map((c) => c.id),
    nextPasteCount: payload.pasteCount + 1,
  };
}

/**
 * Creates a new script card from plain clipboard text at `spot`, rejecting
 * empty text, >3000 runes (without silent truncation), >5 scripts, or >2000 cards.
 */
export function pasteTextAsScript(
  doc: Doc,
  text: string,
  spot: { x: number; y: number },
  makeId: () => string,
): PasteTextResult {
  if (text.trim().length === 0) return { ok: false, reason: "empty" };
  const length = [...text].length;
  if (length > SCRIPT_MAX) {
    return { ok: false, reason: "text-too-long", length, max: SCRIPT_MAX };
  }
  if (doc.cards.filter(isScript).length >= MAX_SCRIPTS) {
    return { ok: false, reason: "scripts-max" };
  }
  if (doc.cards.length + 1 > MAX_CARDS) {
    return { ok: false, reason: "cards-max" };
  }
  const card: CanvasScriptCard = {
    ...newScriptCard(makeId(), spot),
    text,
  };
  return {
    ok: true,
    doc: { ...doc, cards: [...doc.cards, card] },
    addedId: card.id,
  };
}

/**
 * Disambiguates a non-editing paste event:
 * 1) clipboard image data -> "image"
 * 2) text matching active internal copy payload marker -> "canvas"
 * 3) non-empty plain text -> "text"
 * 4) otherwise -> "none"
 */
export function classifyPasteInput(input: {
  hasImage: boolean;
  text: string;
  memoryPayload: ClipboardPayload | null;
}): PasteKind {
  if (input.hasImage) return "image";
  if (input.memoryPayload && input.text === input.memoryPayload.marker) {
    return "canvas";
  }
  if (input.text.trim().length > 0) return "text";
  return "none";
}
