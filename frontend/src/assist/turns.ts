// The conversation as the page keeps it: the rules of a well formed history (the
// same ones internal/core/assist.go checks) and dropping old exchanges so that it
// stays within the limits of one step. Pure.
import { ASSIST_LIMITS, type AssistTurn } from "./contract";

/** Runes of one tool result (assistMaxToolResult in Go). */
export const TOOL_RESULT_RUNES = 8000;
/** Bytes of all assistant blocks together, as the Go side counts them. */
export const BLOCK_BYTES = 256 * 1024;
// The trimming keeps a little below the limit: the two JSON writers differ in
// small ways (numbers, key order does not matter).
const BLOCK_ROOM = BLOCK_BYTES - 8 * 1024;

export const runeCount = (text: string) => [...text].length;

/** At most max runes; a cut text ends with an ellipsis. */
export function clampRunes(text: string, max: number): string {
  // A string never has more runes than UTF-16 units.
  if (text.length <= max) return text;
  const runes = [...text];
  return runes.length <= max ? text : `${runes.slice(0, max - 1).join("")}…`;
}

/** A new request id in the form the Go side takes: 1 to 64 of [0-9A-Za-z_-]. */
export const newRequestID = (): string => globalThis.crypto.randomUUID();

export type ToolUse = {
  id: string;
  name: string;
  input: Record<string, unknown>;
};

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** The tool calls an assistant turn's blocks hold, in their order. Each of them
 * must be answered by the next turn. */
export function toolUses(blocks: unknown[]): ToolUse[] {
  const uses: ToolUse[] = [];
  for (const block of blocks) {
    const b = record(block);
    if (b.type !== "tool_use") continue;
    uses.push({
      id: String(b.id ?? ""),
      name: String(b.name ?? ""),
      input: record(b.input),
    });
  }
  return uses;
}

/** The size of blocks as Go writes them: its JSON escapes <, > and & (and the two
 * line separators) as six bytes each. */
export function blockBytes(blocks: unknown[]): number {
  const json = JSON.stringify(blocks);
  const short = json.match(/[<>&]/g)?.length ?? 0;
  const separators = json.match(/[\u2028\u2029]/g)?.length ?? 0;
  return new TextEncoder().encode(json).length + short * 5 + separators * 3;
}

const assistantBytes = (turns: readonly AssistTurn[]) =>
  turns.reduce(
    (sum, turn) =>
      turn.role === "assistant" ? sum + blockBytes(turn.blocks) : sum,
    0,
  );

/** Why the Go side would refuse this history; "" when it would take it. */
export function historyProblem(turns: readonly AssistTurn[]): string {
  if (turns.length === 0) return "empty";
  if (turns.length > ASSIST_LIMITS.turns) return "too many turns";
  let previous = "";
  let open = new Set<string>();
  for (const turn of turns) {
    if (open.size > 0 && turn.role !== "tool")
      return "a tool call not answered";
    if (turn.role === "user") {
      if (!turn.text.trim()) return "an empty message";
      if (runeCount(turn.text) > ASSIST_LIMITS.message)
        return "a message too long";
    } else if (turn.role === "assistant") {
      if (previous !== "user" && previous !== "tool")
        return "an assistant turn out of place";
      const uses = toolUses(turn.blocks);
      open = new Set(uses.map((use) => use.id));
      if (open.size !== uses.length || uses.some((u) => !u.id || !u.name))
        return "a tool call without id or name";
    } else {
      if (open.size === 0 || turn.results.length !== open.size)
        return "results that answer no call";
      for (const result of turn.results) {
        if (!open.delete(result.id)) return "results that answer no call";
        if (runeCount(result.content) > TOOL_RESULT_RUNES)
          return "a result too long";
      }
    }
    previous = turn.role;
  }
  if (previous === "assistant") return "nothing to reply to";
  if (assistantBytes(turns) > BLOCK_BYTES) return "too large";
  return "";
}

/**
 * The history within the limits of one step: at most 40 turns and the assistant
 * blocks within their size. Old exchanges (a message of the person and all that
 * followed it) are dropped whole. When the running exchange alone is too long,
 * its oldest steps are dropped, each tool call together with its result, and the
 * person's message stays.
 */
export function trimTurns(turns: AssistTurn[]): AssistTurn[] {
  let kept = turns;
  while (
    kept.length > ASSIST_LIMITS.turns ||
    assistantBytes(kept) > BLOCK_ROOM
  ) {
    const next = kept.findIndex((turn, i) => i > 0 && turn.role === "user");
    if (next > 0) {
      kept = kept.slice(next);
      continue;
    }
    const at = kept.findIndex((turn) => turn.role === "assistant");
    // The newest step stays: the model needs what it just did.
    if (at < 0 || kept[at + 1]?.role !== "tool" || at + 2 >= kept.length) break;
    kept = [...kept.slice(0, at), ...kept.slice(at + 2)];
  }
  return kept;
}
