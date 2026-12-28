// The arguments of the assistant's tools, checked before anything is done (spec
// 0.9.18 §5.3). The words of a refusal are for the model to correct itself from:
// English, short, naming the field and what is allowed. Pure; never throws.
import type { CanvasCard } from "../api";
import {
  GEN_MAX_COUNT,
  GEN_MAX_SECONDS,
  GEN_MIN_SECONDS,
  GEN_PROMPT_MAX,
  GEN_RATIOS,
  GEN_VOICES,
  isGenCard,
  type CanvasGenCard,
} from "../canvas/gen";
import type { GenPatch } from "../canvas/genDriver";
import { GROUP_TITLE_MAX } from "../canvas/group";
import { SCRIPT_MAX } from "../canvas/script";
import { MODEL_KIND } from "./observation";
import type { AddRequest } from "./page";
import { runeCount } from "./turns";

export const TOOL_LIMITS = {
  moves: 20,
  point: 8,
  note: 40,
  delete: 20,
  links: 12,
  typed: 2000,
  coordinate: 1_000_000,
} as const;

export type ToolCommand =
  | {
      tool: "add_card";
      kind: AddRequest["kind"];
      text: string;
      near?: CanvasCard;
      links: CanvasCard[];
      /** The options of the new card ({} when none are given). */
      patch: GenPatch;
    }
  | {
      tool: "write_text";
      card: CanvasCard;
      text: string;
      mode: "replace" | "append";
    }
  | { tool: "set_options"; card: CanvasGenCard; patch: GenPatch }
  | { tool: "connect" | "disconnect"; from: CanvasCard; to: CanvasCard }
  | {
      tool: "move_cards";
      moves: { card: CanvasCard; x: number; y: number }[];
    }
  | { tool: "arrange" }
  | { tool: "point_at"; cards: CanvasCard[]; note: string }
  | { tool: "delete_cards"; cards: CanvasCard[] }
  /** again: the person asked for another try of exactly the same card. */
  | { tool: "request_generation"; card: CanvasGenCard; again: boolean }
  | { tool: "press"; control: string }
  | { tool: "type_text"; control: string; text: string }
  | { tool: "press_key"; key: "Escape" | "Enter" }
  | { tool: "look_at_image"; card: CanvasCard }
  /** at: the second of the one frame asked for; without it four are shown. */
  | { tool: "look_at_video"; card: CanvasGenCard; at?: number };

export type Checked =
  | { ok: true; cmd: ToolCommand }
  | { ok: false; content: string };

/** The card a ref names now: "gone" for one that was there, else undefined. */
export type ToolLookup = (ref: string) => CanvasCard | "gone" | undefined;

const ADD_KINDS: Record<string, AddRequest["kind"]> = {
  script: "script",
  image_gen: "imagegen",
  video_gen: "videogen",
  audio_gen: "audiogen",
  group: "group",
};

/** The options of the cards that generate, as add_card and set_options take
 * them; a kind that is not here takes none. */
const OPTIONS = ["ratio", "count", "seconds", "voice"] as const;
const TAKES: Partial<Record<CanvasCard["kind"], readonly string[]>> = {
  imagegen: ["ratio", "count"],
  videogen: ["ratio", "seconds"],
  audiogen: ["voice"],
};

const FIELDS: Record<ToolCommand["tool"], readonly string[]> = {
  add_card: ["kind", "text", "near", "link_from", ...OPTIONS],
  write_text: ["card", "text", "mode"],
  set_options: ["card", ...OPTIONS],
  connect: ["from", "to"],
  disconnect: ["from", "to"],
  move_cards: ["moves"],
  arrange: [],
  point_at: ["cards", "note"],
  delete_cards: ["cards"],
  request_generation: ["card", "again"],
  press: ["control"],
  type_text: ["control", "text"],
  press_key: ["key"],
  look_at_image: ["card"],
  look_at_video: ["card", "at"],
};

/** Thrown inside this file only, and turned into the refusal at its door. */
class Wrong extends Error {}
const wrong = (words: string): never => {
  throw new Wrong(words);
};

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const string = (value: unknown, field: string): string =>
  typeof value === "string" ? value : wrong(`${field} must be a string`);

const filled = (value: unknown, field: string): string => {
  const text = string(value, field).trim();
  return text ? text : wrong(`${field} must not be empty`);
};

const atMost = (text: string, field: string, max: number) =>
  runeCount(text) <= max
    ? text
    : wrong(
        `${field} is too long: ${runeCount(text)} characters, at most ${max}`,
      );

const whole = (value: unknown, field: string, lo: number, hi: number) =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= lo &&
  value <= hi
    ? value
    : wrong(`${field} must be a whole number from ${lo} to ${hi}`);

function card(lookup: ToolLookup, value: unknown, field: string): CanvasCard {
  const ref = string(value, field);
  const found = lookup(ref);
  if (found === "gone")
    return wrong(`${field}: the card ${ref} is no longer on the canvas`);
  return (
    found ??
    wrong(
      `${field}: there is no card with ref "${ref.slice(0, 40)}"; use the refs in the newest canvas_state`,
    )
  );
}

function cardList(
  lookup: ToolLookup,
  value: unknown,
  field: string,
  max: number,
): CanvasCard[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > max)
    return wrong(`${field} must be a list of 1 to ${max} refs`);
  // The same card twice is once.
  return [...new Set(value.map((ref) => card(lookup, ref, field)))];
}

/** The text a card holds that write_text writes. */
export const textOf = (c: CanvasCard) =>
  c.kind === "script" ? (c.text ?? "") : isGenCard(c) ? (c.prompt ?? "") : "";

/** What stands before appended words. */
export const appendBase = (before: string) =>
  !before || before.endsWith("\n") ? before : `${before}\n`;

const textMax = (c: CanvasCard) =>
  c.kind === "script" ? SCRIPT_MAX : isGenCard(c) ? GEN_PROMPT_MAX[c.kind] : 0;

const takesWords = (kind: CanvasCard["kind"]) =>
  `a ${MODEL_KIND[kind]} card takes ${TAKES[kind]?.join(" and ") ?? "no options"}`;

/** The options in the input, checked for a card of this kind. */
function options(
  kind: CanvasCard["kind"],
  input: Record<string, unknown>,
): GenPatch {
  const other = OPTIONS.find(
    (key) => input[key] !== undefined && !TAKES[kind]?.includes(key),
  );
  if (other)
    wrong(`${other} is not an option of this card: ${takesWords(kind)}`);
  const patch: GenPatch = {};
  if (input.ratio !== undefined) {
    const ratio = string(input.ratio, "ratio");
    if (ratio && !(GEN_RATIOS as readonly string[]).includes(ratio))
      wrong(
        `ratio must be one of ${GEN_RATIOS.join(", ")}, or "" for the canvas's own`,
      );
    patch.ratio = ratio;
  }
  if (input.count !== undefined)
    patch.count = whole(input.count, "count", 1, GEN_MAX_COUNT);
  if (input.seconds !== undefined)
    patch.seconds = whole(
      input.seconds,
      "seconds",
      GEN_MIN_SECONDS,
      GEN_MAX_SECONDS,
    );
  if (input.voice !== undefined) {
    const voice = string(input.voice, "voice");
    if (!(GEN_VOICES as readonly string[]).includes(voice))
      wrong('voice must be "", stella or tide');
    patch.voice = voice as GenPatch["voice"];
  }
  return patch;
}

function command(
  name: ToolCommand["tool"],
  input: Record<string, unknown>,
  lookup: ToolLookup,
): ToolCommand {
  switch (name) {
    case "add_card": {
      const kind =
        ADD_KINDS[string(input.kind, "kind")] ??
        wrong(`kind must be one of ${Object.keys(ADD_KINDS).join(", ")}`);
      const max =
        kind === "script"
          ? SCRIPT_MAX
          : kind === "group"
            ? GROUP_TITLE_MAX
            : GEN_PROMPT_MAX[kind];
      const text =
        input.text === undefined
          ? ""
          : atMost(string(input.text, "text"), "text", max);
      const near =
        input.near === undefined || input.near === ""
          ? undefined
          : card(lookup, input.near, "near");
      const links =
        input.link_from === undefined ||
        (Array.isArray(input.link_from) && !input.link_from.length)
          ? []
          : cardList(lookup, input.link_from, "link_from", TOOL_LIMITS.links);
      if (links.length && (kind === "script" || kind === "group"))
        wrong(
          "link_from is only for image_gen, video_gen and audio_gen; to give an image card to a script use connect",
        );
      const patch = options(kind, input);
      return { tool: name, kind, text, near, links, patch };
    }
    case "write_text": {
      const target = card(lookup, input.card, "card");
      const max = textMax(target);
      if (!max)
        wrong(
          `write_text works on script, image_gen, video_gen and audio_gen cards; ${String(input.card)} is a card of kind ${MODEL_KIND[target.kind]}`,
        );
      const mode = input.mode === undefined ? "replace" : input.mode;
      if (mode !== "replace" && mode !== "append")
        return wrong("mode must be replace or append");
      const text = string(input.text, "text");
      if (mode === "append") {
        if (!text) wrong("text must not be empty when appending");
        const total = appendBase(textOf(target)) + text;
        if (runeCount(total) > max)
          wrong(
            `text is too long to append: the card would hold ${runeCount(total)} characters, at most ${max}`,
          );
      } else atMost(text, "text", max);
      return { tool: name, card: target, text, mode };
    }
    case "set_options": {
      const target = card(lookup, input.card, "card");
      if (!isGenCard(target))
        return wrong(
          `set_options works on image_gen, video_gen and audio_gen cards; ${String(input.card)} is a card of kind ${MODEL_KIND[target.kind]}`,
        );
      if (!OPTIONS.some((key) => input[key] !== undefined))
        wrong(`nothing to set: ${takesWords(target.kind)}`);
      return { tool: name, card: target, patch: options(target.kind, input) };
    }
    case "connect":
    case "disconnect": {
      const from = card(lookup, input.from, "from");
      const to = card(lookup, input.to, "to");
      if (from.id === to.id) wrong("from and to must be two different cards");
      return { tool: name, from, to };
    }
    case "move_cards": {
      const list = input.moves;
      if (
        !Array.isArray(list) ||
        list.length < 1 ||
        list.length > TOOL_LIMITS.moves
      )
        return wrong(
          `moves must be a list of 1 to ${TOOL_LIMITS.moves} of {card, x, y}`,
        );
      const seen = new Set<string>();
      const coordinate = (value: unknown, field: string) =>
        typeof value === "number" &&
        Number.isFinite(value) &&
        Math.abs(value) <= TOOL_LIMITS.coordinate
          ? value
          : wrong(`${field} must be a number in canvas units`);
      const moves = list.map((entry: unknown, i) => {
        if (!object(entry)) return wrong(`moves[${i}] must be {card, x, y}`);
        const target = card(lookup, entry.card, `moves[${i}].card`);
        if (seen.has(target.id))
          wrong(`moves[${i}].card: ${String(entry.card)} is moved twice`);
        seen.add(target.id);
        return {
          card: target,
          x: coordinate(entry.x, `moves[${i}].x`),
          y: coordinate(entry.y, `moves[${i}].y`),
        };
      });
      return { tool: name, moves };
    }
    case "arrange":
      return { tool: name };
    case "point_at":
      return {
        tool: name,
        cards: cardList(lookup, input.cards, "cards", TOOL_LIMITS.point),
        note:
          input.note === undefined
            ? ""
            : atMost(
                string(input.note, "note").trim(),
                "note",
                TOOL_LIMITS.note,
              ),
      };
    case "delete_cards":
      return {
        tool: name,
        cards: cardList(lookup, input.cards, "cards", TOOL_LIMITS.delete),
      };
    case "request_generation": {
      const target = card(lookup, input.card, "card");
      if (!isGenCard(target))
        return wrong(
          `request_generation works on image_gen, video_gen and audio_gen cards; ${String(input.card)} is a card of kind ${MODEL_KIND[target.kind]}`,
        );
      const again = input.again === undefined ? false : input.again;
      if (typeof again !== "boolean")
        return wrong("again must be true or false");
      return { tool: name, card: target, again };
    }
    case "press":
      return { tool: name, control: filled(input.control, "control") };
    case "type_text":
      return {
        tool: name,
        control: filled(input.control, "control"),
        text: atMost(string(input.text, "text"), "text", TOOL_LIMITS.typed),
      };
    case "press_key": {
      const key = input.key;
      if (key !== "Escape" && key !== "Enter")
        return wrong("key must be Escape or Enter");
      return { tool: name, key };
    }
    case "look_at_image": {
      const target = card(lookup, input.card, "card");
      if (
        target.kind !== "image" &&
        target.kind !== "shot" &&
        target.kind !== "imagegen"
      )
        wrong(
          `look_at_image works on image, shot and image_gen cards; ${String(input.card)} is a card of kind ${MODEL_KIND[target.kind]}`,
        );
      return { tool: name, card: target };
    }
    case "look_at_video": {
      const target = card(lookup, input.card, "card");
      if (target.kind !== "videogen")
        return wrong(
          `look_at_video works on video_gen cards with a finished video; ${String(input.card)} is a card of kind ${MODEL_KIND[target.kind]}`,
        );
      const at = input.at;
      if (at === undefined) return { tool: name, card: target };
      if (typeof at !== "number" || !(at >= 0 && at <= 600))
        return wrong("at must be a number of seconds from 0 to 600");
      return { tool: name, card: target, at };
    }
  }
}

/** ask_user and wait are the session's own: here they are unknown. */
export function checkTool(
  name: string,
  input: unknown,
  lookup: ToolLookup,
): Checked {
  if (!Object.hasOwn(FIELDS, name))
    return { ok: false, content: `there is no tool "${name.slice(0, 60)}"` };
  const tool = name as ToolCommand["tool"];
  try {
    if (!object(input)) wrong("the input must be an object");
    const fields = input as Record<string, unknown>;
    const unknown = Object.keys(fields).find((k) => !FIELDS[tool].includes(k));
    if (unknown !== undefined)
      wrong(
        `unknown field ${unknown.slice(0, 40)}; ${tool} takes ${FIELDS[tool].join(", ") || "no fields"}`,
      );
    return { ok: true, cmd: command(tool, fields, lookup) };
  } catch (error) {
    if (error instanceof Wrong) return { ok: false, content: error.message };
    return { ok: false, content: `${tool}: the input cannot be read` };
  }
}
