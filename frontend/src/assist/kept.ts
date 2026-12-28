// A conversation as 历史对话 keeps it (0.9.21): the panel's list, written down as
// it is shown. Reading one back trusts nothing in it (the file is the person's
// own data, but an older or a damaged record must not break the panel), and going
// on with one starts from the words alone: the model's own blocks and its tool
// results are not kept. Pure.
import type { AssistItem, AssistTurn } from "./contract";
import { ASSIST_LIMITS } from "./contract";
import { clampRunes, trimTurns } from "./turns";

/** Runes of a kept conversation's title (assistChatMaxTitle in Go). */
export const CHAT_TITLE_RUNES = 60;
/** Runes of one kept text: far above what the panel ever shows in one item. */
const TEXT_RUNES = 40_000;
const CARDS = 200;

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const words = (value: unknown, max = TEXT_RUNES): string =>
  typeof value === "string" ? clampRunes(value, max) : "";

const strings = (value: unknown, most: number): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string").slice(0, most)
    : [];

/**
 * The items of a kept conversation, from what was read back: only well formed
 * ones, in their order. Nothing in it is still under way: a reply that was
 * arriving stands as far as it came, an act that was running counts as
 * stopped, an open question as dropped.
 */
export function keptItems(read: unknown): AssistItem[] {
  if (!Array.isArray(read)) return [];
  const items: AssistItem[] = [];
  for (const [i, value] of read.entries()) {
    const item = record(value);
    if (!item) continue;
    const id = `k${i + 1}`;
    switch (item.kind) {
      case "user": {
        const text = words(item.text, ASSIST_LIMITS.message);
        if (text.trim())
          items.push({
            kind: "user",
            id,
            text,
            ...(item.spoken === true ? { spoken: true } : {}),
          });
        break;
      }
      case "assistant": {
        const text = words(item.text);
        if (text.trim()) items.push({ kind: "assistant", id, text });
        break;
      }
      case "action": {
        const label = words(item.label, 400);
        if (!label) break;
        const state =
          item.state === "done" ||
          item.state === "refused" ||
          item.state === "stopped"
            ? item.state
            : item.state === "running"
              ? "stopped"
              : "failed";
        const cards = strings(item.cards, CARDS);
        items.push({
          kind: "action",
          id,
          tool: words(item.tool, 64),
          label,
          state,
          ...(item.plain === true ? { plain: true } : {}),
          ...(cards.length ? { cards } : {}),
        });
        break;
      }
      case "question": {
        const question = words(item.question, 2000);
        if (!question) break;
        const answered = item.state === "answered";
        items.push({
          kind: "question",
          id,
          question,
          options: strings(item.options, 12),
          purpose: item.purpose === "approve" ? "approve" : "ask",
          state: answered ? "answered" : "dropped",
          ...(answered ? { answer: words(item.answer, 2000) } : {}),
        });
        break;
      }
      case "note": {
        const text = words(item.text, 2000);
        if (text)
          items.push({
            kind: "note",
            id,
            text,
            tone: item.tone === "error" ? "error" : "info",
          });
        break;
      }
    }
  }
  return items;
}

/** The title a conversation is listed under: the person's first message on one
 * line; "" while they have said nothing (it is not kept then). */
export function chatTitle(items: readonly AssistItem[]): string {
  const first = items.find((item) => item.kind === "user");
  if (!first || first.kind !== "user") return "";
  return clampRunes(first.text.replace(/\s+/g, " ").trim(), CHAT_TITLE_RUNES);
}

/** How many messages the person and the assistant wrote. */
export const chatCount = (items: readonly AssistItem[]): number =>
  items.filter((item) => item.kind === "user" || item.kind === "assistant")
    .length;

/**
 * What was said, as the history a kept conversation goes on from: the person's
 * messages and the assistant's words, a question it asked and the answer it
 * got. What the assistant did is not in it (the canvas as it is now goes with
 * the next message anyway). It begins with the person and is within the limits
 * of one step.
 */
export function wordsOf(items: readonly AssistItem[]): AssistTurn[] {
  const turns: AssistTurn[] = [];
  const said = (text: string) => {
    const last = turns[turns.length - 1];
    // Before the person's first message there is nothing to reply to.
    if (!last) return;
    const block = { type: "text", text };
    if (last.role === "assistant") last.blocks.push(block);
    else turns.push({ role: "assistant", blocks: [block] });
  };
  const asked = (text: string) =>
    turns.push({
      role: "user",
      text: clampRunes(text, ASSIST_LIMITS.message),
    });
  for (const [i, item] of items.entries()) {
    if (item.kind === "user") asked(item.text);
    else if (item.kind === "assistant") said(item.text);
    else if (
      item.kind === "question" &&
      item.purpose === "ask" &&
      item.state === "answered" &&
      item.answer?.trim()
    ) {
      said(item.question);
      // An answer typed or spoken also stands as the person's message right
      // after the question: it is not said twice.
      const next = items[i + 1];
      const repeated =
        next?.kind === "user" && next.text.trim() === item.answer.trim();
      // (Not when the question came before any message: it was not kept.)
      if (turns.length && !repeated) asked(item.answer);
    }
  }
  return trimTurns(turns);
}
