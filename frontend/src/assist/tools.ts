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
  subjects: 8,
  subjectName: 60,
  objectWords: 6,
  frames: 2,
  metres: 1e13,
} as const;

/** One thing a shot is about, with its real longest side. */
export type PlanSubject = {
  name: string;
  sizeM: number;
  /** A thing with a form, or only a dot, a glint or a thin streak. */
  shownAs: "shape" | "point";
  /** For a point: the English words that would name it as an object, which the
   * prompt must not contain. */
  objectWords?: string[];
  /** The linked picture that shows it. */
  picture?: CanvasCard;
};

/** What the assistant states before a video it wrote is asked for: the world
 * divides size by view (spec 0.9.22). Never stored. */
export type SizePlan = {
  /** The metres the frame spans from left to right at the main subject. */
  viewM?: number;
  subjects?: PlanSubject[];
  /** The linked pictures that are the first or the last frame of the shot. */
  frames: CanvasCard[];
};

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
  | { tool: "read_text"; card: CanvasCard }
  | { tool: "set_options"; card: CanvasGenCard; patch: GenPatch }
  | { tool: "connect" | "disconnect"; from: CanvasCard; to: CanvasCard }
  | {
      tool: "move_cards";
      moves: { card: CanvasCard; x: number; y: number }[];
    }
  | { tool: "arrange" }
  | { tool: "point_at"; cards: CanvasCard[]; note: string }
  | { tool: "delete_cards"; cards: CanvasCard[] }
  /** again: the person asked for another try of exactly the same card. plan:
   * read for a video card only, empty for the others. */
  | {
      tool: "request_generation";
      card: CanvasGenCard;
      again: boolean;
      plan: SizePlan;
    }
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
  read_text: ["card"],
  set_options: ["card", ...OPTIONS],
  connect: ["from", "to"],
  disconnect: ["from", "to"],
  move_cards: ["moves"],
  arrange: [],
  point_at: ["cards", "note"],
  delete_cards: ["cards"],
  request_generation: ["card", "again", "view_m", "subjects", "frames"],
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

/** How much of a text is over, so that it is cut enough at the first try. */
const over = (length: number, max: number) =>
  `${length} characters, at most ${max}: shorten it by at least ${length - max}`;

const atMost = (text: string, field: string, max: number) =>
  runeCount(text) <= max
    ? text
    : wrong(`${field} is too long: ${over(runeCount(text), max)}`);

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

const metres = (value: unknown, field: string) =>
  typeof value === "number" && value > 0 && value <= TOOL_LIMITS.metres
    ? value
    : wrong(
        `${field} must be a number of metres, more than 0 and at most 1e13`,
      );

const OBJECT_WORD = /^[a-z][a-z-]{1,23}$/;
/** Words that only say how a point looks, not what it is. */
const POINT_LOOKS = [
  "glint",
  "dot",
  "speck",
  "spark",
  "light",
  "streak",
  "line",
  "trail",
  "point",
  "pinpoint",
  "flash",
  "glare",
  "star",
];

/** The object_words of a subject shown as a point. */
function objectWords(value: unknown, at: string): string[] {
  const words =
    Array.isArray(value) && value.length <= TOOL_LIMITS.objectWords
      ? value.map((w) => (typeof w === "string" ? w.trim().toLowerCase() : ""))
      : [];
  if (!words.length || !words.every((w) => OBJECT_WORD.test(w)))
    return wrong(
      `${at}.object_words: for a thing shown as a point, list 1 to ${TOOL_LIMITS.objectWords} English nouns that would name it as an object (for example "probe", "drone", "bird"); the prompt must not contain them`,
    );
  // (In the plural too: "lights" says no more what it is.)
  const looks = (w: string) =>
    [w, w.replace(/s$/, ""), w.replace(/es$/, "")].some((one) =>
      POINT_LOOKS.includes(one),
    );
  if (words.some(looks))
    return wrong(
      `${at}.object_words must name the thing itself (probe, drone, bird), not the light it shows as`,
    );
  return [...new Set(words)];
}

function sizePlan(
  lookup: ToolLookup,
  input: Record<string, unknown>,
): SizePlan {
  const plan: SizePlan = { frames: [] };
  if (input.view_m !== undefined) plan.viewM = metres(input.view_m, "view_m");
  const { subjects, frames } = input;
  if (subjects !== undefined) {
    const shape = "{name, size_m, shown_as, picture}";
    if (
      !Array.isArray(subjects) ||
      subjects.length < 1 ||
      subjects.length > TOOL_LIMITS.subjects
    )
      return wrong(
        `subjects must be a list of 1 to ${TOOL_LIMITS.subjects} of ${shape}`,
      );
    plan.subjects = subjects.map((entry: unknown, i) => {
      const at = `subjects[${i}]`;
      if (!object(entry)) return wrong(`${at} must be ${shape}`);
      const name = atMost(
        filled(entry.name, `${at}.name`),
        `${at}.name`,
        TOOL_LIMITS.subjectName,
      );
      const sizeM = metres(entry.size_m, `${at}.size_m`);
      const shownAs = entry.shown_as;
      if (shownAs !== "shape" && shownAs !== "point")
        return wrong(`${at}.shown_as must be shape or point`);
      const picture =
        entry.picture === undefined || entry.picture === ""
          ? undefined
          : card(lookup, entry.picture, `${at}.picture`);
      return {
        name,
        sizeM,
        shownAs,
        // (For a shape it says nothing, whatever it holds.)
        ...(shownAs === "point"
          ? { objectWords: objectWords(entry.object_words, at) }
          : {}),
        ...(picture ? { picture } : {}),
      };
    });
  }
  if (frames !== undefined) {
    if (!Array.isArray(frames) || frames.length > TOOL_LIMITS.frames)
      return wrong(
        `frames must be a list of at most ${TOOL_LIMITS.frames} refs`,
      );
    plan.frames = frames.map((ref, i) => card(lookup, ref, `frames[${i}]`));
  }
  return plan;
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
            `text is too long to append: the card would hold ${over(runeCount(total), max)}`,
          );
      } else atMost(text, "text", max);
      return { tool: name, card: target, text, mode };
    }
    case "read_text": {
      const target = card(lookup, input.card, "card");
      // The kinds whose words the canvas state can cut short.
      if (!textMax(target) && target.kind !== "shot")
        wrong(
          `read_text works on script, shot, image_gen, video_gen and audio_gen cards; ${String(input.card)} is a card of kind ${MODEL_KIND[target.kind]}`,
        );
      return { tool: name, card: target };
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
      const plan =
        target.kind === "videogen" ? sizePlan(lookup, input) : { frames: [] };
      return { tool: name, card: target, again, plan };
    }
    case "press":
      return { tool: name, control: filled(input.control, "control") };
    case "type_text": {
      const control = filled(input.control, "control");
      const text = string(input.text, "text");
      const length = runeCount(text);
      if (length > TOOL_LIMITS.typed)
        wrong(
          `text is too long: ${over(length, TOOL_LIMITS.typed)}; the words of a card are written with write_text`,
        );
      return { tool: name, control, text };
    }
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
