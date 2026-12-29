// What the language model is told of the canvas before every step (spec 0.9.18
// §5.4): the refs, the names, the observation JSON within its size, and the
// fingerprint that says whether anything changed. Pure. Card text is the
// person's content: it goes in as data and is never read for orders.
import type { CanvasCard, CanvasLink } from "../api";
import {
  countOf,
  genInputs,
  genResults,
  isGenCard,
  ratioOf,
  screenRect,
  secondsOf,
  type CanvasGenCard,
} from "../canvas/gen";
import type { Rect, Size, View } from "../canvas/geometry";
import { ASSIST_LIMITS, type AssistText } from "./contract";
import type { CardActivity, PageControl, PageDialog, PersonAct } from "./page";
import { clampRunes, runeCount } from "./turns";

export const OBSERVATION_LIMITS = {
  controls: 60,
  person: 12,
  /** Cards in sight kept whole when not even all cards can be named. */
  whole: 30,
} as const;

/** Runes of the reason a card gives for having failed. */
const ERROR_RUNES = 160;

// ---- kinds and refs ---------------------------------------------------------

/** The kind as the model knows it (the names add_card takes). */
export const MODEL_KIND = {
  script: "script",
  image: "image",
  imagegen: "image_gen",
  videogen: "video_gen",
  audiogen: "audio_gen",
  shot: "shot",
  film: "film",
  group: "group",
} as const satisfies Record<CanvasCard["kind"], string>;

const PREFIX: Record<CanvasCard["kind"], string> = {
  script: "s",
  image: "i",
  imagegen: "g",
  videogen: "v",
  audiogen: "a",
  shot: "h",
  film: "f",
  group: "b",
};

export type Refs = {
  /** The card's ref, made at first sight and its own from then on. */
  of(card: Pick<CanvasCard, "id" | "kind">): string;
  /** The ref a card id has, if it was ever seen (the card may be gone). */
  known(cardID: string): string | undefined;
  /** The card id a ref stands for. */
  id(ref: string): string | undefined;
  assign(cards: readonly CanvasCard[]): void;
};

/** One map for as long as the canvas is open: a ref is never used again. */
export function createRefs(): Refs {
  const byID = new Map<string, string>();
  const byRef = new Map<string, string>();
  const counts = new Map<string, number>();
  const of: Refs["of"] = (card) => {
    let ref = byID.get(card.id);
    if (!ref) {
      const prefix = PREFIX[card.kind];
      const n = (counts.get(prefix) ?? 0) + 1;
      counts.set(prefix, n);
      ref = `${prefix}${n}`;
      byID.set(card.id, ref);
      byRef.set(ref, card.id);
    }
    return ref;
  };
  return {
    of,
    known: (cardID) => byID.get(cardID),
    id: (ref) => byRef.get(ref),
    assign: (cards) => cards.forEach(of),
  };
}

// ---- names ------------------------------------------------------------------

/** The names the person knows the cards by (the numbers of the canvas's own
 * accessible names). */
export function cardNames(cards: readonly CanvasCard[], t: AssistText) {
  const counts = new Map<string, number>();
  const numbers = new Map<string, number>();
  cards.forEach((card, index) => {
    const n = (counts.get(card.kind) ?? 0) + 1;
    counts.set(card.kind, n);
    numbers.set(card.id, card.kind === "image" ? index + 1 : n);
  });
  const byID = new Map(cards.map((c) => [c.id, c]));
  return (cardID: string): string => {
    const card = byID.get(cardID);
    if (!card) return "";
    switch (card.kind) {
      case "shot":
        return t("assistWorld.name.shot", {
          script: numbers.get(card.scriptID) ?? 0,
          n: card.order,
        });
      case "film":
        return t("assistWorld.name.film", {
          script: numbers.get(card.scriptID) ?? 0,
        });
      case "group":
        return card.title || t("assistWorld.name.group");
      default:
        return t(`assistWorld.name.${card.kind}`, {
          n: numbers.get(card.id)!,
        });
    }
  };
}

// ---- what is in sight -------------------------------------------------------

/** At least this much of a card (screen pixels, each way) makes it in view. */
const IN_SIGHT = 64;

export function inSight(card: Rect, view: View, area: Size): boolean {
  const r = screenRect(card, view);
  const w = Math.min(r.x + r.w, area.w) - Math.max(r.x, 0);
  const h = Math.min(r.y + r.h, area.h) - Math.max(r.y, 0);
  return (
    w > 0 &&
    h > 0 &&
    w >= Math.min(IN_SIGHT, r.w) &&
    h >= Math.min(IN_SIGHT, r.h)
  );
}

// ---- a card as data ---------------------------------------------------------

/** Runes of a card's text that are shown when nothing has to give: a shorter
 * text is known whole from the canvas state. */
export const TEXT_SHOWN = 400;

type Cut = { long: number; short: number };
/** How hard long texts are cut, from what the spec asks to the least. */
const CUTS: Cut[] = [
  { long: TEXT_SHOWN, short: 200 },
  { long: 120, short: 80 },
  { long: 40, short: 40 },
];

function put(
  out: Record<string, unknown>,
  key: string,
  text: string | undefined,
  max: number,
) {
  if (!text) return;
  out[key] = clampRunes(text, max);
  // So that a cut text is not taken for the whole.
  if (runeCount(text) > max) out[`${key}Chars`] = runeCount(text);
}

/** The options of a card that generates, as they would be sent. */
export function genOptions(card: CanvasGenCard, canvasRatio: string) {
  switch (card.kind) {
    case "imagegen":
      return { ratio: ratioOf(card, canvasRatio), count: countOf(card) };
    case "videogen":
      return { ratio: ratioOf(card, canvasRatio), seconds: secondsOf(card) };
    default:
      return { voice: card.voice ?? "" };
  }
}

/** The refs of what is linked into a card that generates, in link order. */
export function inputRefs(
  doc: { cards: CanvasCard[]; links: CanvasLink[] },
  cardID: string,
  refs: Refs,
): string[] {
  const { pictures, texts } = genInputs(doc, cardID);
  return [...pictures, ...texts].map((i) => refs.of(i.card));
}

export type ObservationInput = {
  name: string;
  ratio: string;
  cards: CanvasCard[];
  links: CanvasLink[];
  view: View;
  /** The part of the stage in sight. */
  area: Size;
  selected: ReadonlySet<string>;
  inUse: ReadonlySet<string>;
  activity(cardID: string): CardActivity;
  controls: PageControl[];
  dialog: PageDialog | null;
  person: PersonAct[];
};

function cardData(
  card: CanvasCard,
  input: ObservationInput,
  refs: Refs,
  name: string,
  cut: Cut,
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    ref: refs.of(card),
    kind: MODEL_KIND[card.kind],
    name: clampRunes(name, 80),
    x: Math.round(card.x),
    y: Math.round(card.y),
    w: Math.round(card.w),
    h: Math.round(card.h),
    inView: inSight(card, input.view, input.area),
  };
  if (input.selected.has(card.id)) out.selected = true;
  if (input.inUse.has(card.id)) out.inUse = true;
  if (isGenCard(card)) {
    put(out, "prompt", card.prompt, cut.long);
    out.options = genOptions(card, input.ratio);
    out.results = genResults(card).length;
    // How many videos or recordings there are, to speak of the newest one.
    if (card.kind !== "imagegen" && out.results) out.versions = out.results;
    const { state, error } = input.activity(card.id);
    out.state = state;
    // Why it failed, cut as the shorter texts are when there is too much.
    put(out, "error", error, Math.min(ERROR_RUNES, cut.short));
    const inputs = inputRefs(input, card.id, refs);
    if (inputs.length) out.inputs = inputs;
    return out;
  }
  switch (card.kind) {
    case "script": {
      put(out, "text", card.text, cut.long);
      const { step, state } = input.activity(card.id);
      if (step) out.step = step;
      if (state !== "idle") out.state = state;
      break;
    }
    case "shot": {
      const script = input.cards.find((c) => c.id === card.scriptID);
      if (script) out.of = refs.of(script);
      out.order = card.order;
      put(out, "visual", card.visual, cut.short);
      put(out, "narration", card.narration, cut.short);
      const candidates = card.candidates ?? [];
      out.pictures = candidates.length;
      out.picked = !!card.chosen && candidates.includes(card.chosen);
      const { state, clip } = input.activity(card.id);
      if (state !== "idle") out.state = state;
      out.clip = clip ?? (card.clips?.length ? "done" : "idle");
      break;
    }
    case "film": {
      const script = input.cards.find((c) => c.id === card.scriptID);
      if (script) out.of = refs.of(script);
      out.films = card.films?.length ?? 0;
      out.state = input.activity(card.id).state;
      break;
    }
  }
  return out;
}

// ---- the other parts --------------------------------------------------------

function personWords(acts: readonly PersonAct[], refs: Refs): string[] {
  const named = (id: string | undefined) => (id && refs.known(id)) || "a card";
  const out: string[] = [];
  for (const { act, cardID, otherID, title } of acts) {
    let words: string;
    if (act === "linked" || act === "unlinked")
      words = `${act} ${named(cardID)} ${act === "linked" ? "to" : "from"} ${named(otherID)}`;
    else if (act === "confirmed" || act === "declined")
      // Not every confirmation starts something paid: say what it asked.
      words = cardID
        ? `${act} the confirmation of ${named(cardID)}`
        : title
          ? `${act}: ${clampRunes(title, 60)}`
          : `${act} a confirmation`;
    else if (act === "arranged") words = "tidied the canvas";
    else if (act === "undid") words = "undid a change";
    else if (act === "redid") words = "redid a change";
    else words = `${act} ${named(cardID)}`;
    // A run of the same (nudges, keystrokes) is said once.
    if (out[out.length - 1] !== words) out.push(words);
  }
  return out.slice(-OBSERVATION_LIMITS.person);
}

/** An open dialog and an open menu come first when not all controls fit. */
const WHERE_FIRST = ["dialog", "menu", "composer", "toolbar", "card"];
const rank = (c: PageControl) => {
  const at = WHERE_FIRST.indexOf(c.where);
  return at < 0 ? WHERE_FIRST.length : at;
};

function controlData(c: PageControl, refs: Refs, states: boolean) {
  const out: Record<string, unknown> = {
    id: c.id,
    role: c.role,
    name: clampRunes(c.name, 60),
    where: c.where,
  };
  const card = c.cardID ? refs.known(c.cardID) : undefined;
  if (card) out.card = card;
  if (states && c.state) out.state = clampRunes(c.state, 60);
  if (c.off) out.off = true;
  if (c.personOnly) out.personOnly = true;
  return out;
}

// ---- the whole, within its size ---------------------------------------------

type Plan = {
  states: boolean;
  cut: number;
  /** Cards with all their fields; the other listed ones by ref, kind, name. */
  full: number;
  listed: number;
  links: number;
  controls: number;
};

/** The most `max` for which `fits` holds (fits(0) may fail too: then 0). */
function most(max: number, fits: (n: number) => boolean) {
  let lo = 0;
  let hi = max;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * The observation as JSON, never longer than the limit (in UTF-16 units, as the
 * session cuts it, so also in runes). When it would be, in this order: control
 * states go, long texts are cut harder, cards far from the view keep ref, kind
 * and name, then cards (and their links) are only counted. `notes` says which.
 */
export function buildObservation(
  input: ObservationInput,
  refs: Refs,
  t: AssistText,
  limit: number = ASSIST_LIMITS.observation,
): string {
  const { cards, view, area } = input;
  refs.assign(cards);
  const name = cardNames(cards, t);
  const middle = {
    x: (area.w / 2 - view.x) / view.k,
    y: (area.h / 2 - view.y) / view.k,
  };
  // The person's own cards first, then the ones in view, then by distance.
  const nearness = (c: CanvasCard) =>
    input.selected.has(c.id) || input.inUse.has(c.id)
      ? -1
      : inSight(c, view, area)
        ? 0
        : Math.hypot(c.x + c.w / 2 - middle.x, c.y + c.h / 2 - middle.y);
  const ranked = cards
    .map((c, i) => ({ id: c.id, d: nearness(c), i }))
    .sort((a, b) => a.d - b.d || a.i - b.i);
  const order = ranked.map((e) => e.id);
  const near = ranked.filter((e) => e.d <= 0).length;
  const controls = input.controls
    .filter((c) => !c.secret)
    .map((c, i) => ({ c, i }))
    .sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i)
    .map((e) => e.c);
  const person = personWords(input.person, refs);

  const render = (plan: Plan) => {
    const listed = new Set(order.slice(0, plan.listed));
    const full = new Set(order.slice(0, Math.min(plan.full, plan.listed)));
    const shown = cards.filter((c) => listed.has(c.id));
    const links = input.links
      .filter((l) => listed.has(l.from) && listed.has(l.to))
      .slice(0, plan.links)
      .map((l) => [refs.known(l.from), refs.known(l.to), l.role]);
    const listedControls = controls.slice(0, plan.controls);
    const notes: string[] = [];
    if (!plan.states && listedControls.some((c) => c.state))
      notes.push("control states are left out: the canvas is large");
    if (plan.cut) notes.push("long texts are cut short");
    const stubs = shown.length - full.size;
    if (stubs)
      notes.push(
        `${stubs} of ${cards.length} cards are listed by ref, kind and name only: far from the view`,
      );
    if (cards.length > shown.length)
      notes.push(
        `${cards.length - shown.length} of ${cards.length} cards are not listed: the canvas is too large`,
      );
    if (input.links.length > links.length)
      notes.push(`${input.links.length - links.length} links are not listed`);
    if (controls.length > listedControls.length)
      notes.push(
        `${controls.length - listedControls.length} controls are not listed`,
      );
    return JSON.stringify({
      canvas: {
        name: clampRunes(input.name, 80),
        ratio: input.ratio,
        cards: cards.length,
        // What is in sight, in the units the cards are placed in.
        view: {
          x: Math.round(-view.x / view.k),
          y: Math.round(-view.y / view.k),
          w: Math.round(area.w / view.k),
          h: Math.round(area.h / view.k),
          zoom: Math.round(view.k * 100) / 100,
        },
      },
      cards: shown.map((c) =>
        full.has(c.id)
          ? cardData(c, input, refs, name(c.id), CUTS[plan.cut])
          : {
              ref: refs.of(c),
              kind: MODEL_KIND[c.kind],
              name: clampRunes(name(c.id), 40),
            },
      ),
      links,
      controls: listedControls.map((c) => controlData(c, refs, plan.states)),
      ...(input.dialog
        ? {
            dialog: {
              title: clampRunes(input.dialog.title, 200),
              personOnly: input.dialog.personOnly,
            },
          }
        : {}),
      person,
      notes,
    });
  };

  const plan: Plan = {
    states: true,
    cut: 0,
    full: cards.length,
    listed: cards.length,
    links: input.links.length,
    controls: OBSERVATION_LIMITS.controls,
  };
  const fits = (patch: Partial<Plan> = {}) =>
    render({ ...plan, ...patch }).length <= limit;
  if (fits()) return render(plan);
  plan.states = false;
  while (!fits() && plan.cut < CUTS.length - 1) plan.cut++;
  if (!fits()) plan.full = most(cards.length, (full) => fits({ full }));
  if (!fits()) {
    // Not even all of them by name.
    plan.links = 0;
    plan.full = Math.min(near, OBSERVATION_LIMITS.whole);
    plan.listed = most(cards.length, (listed) => fits({ listed }));
    plan.links = most(input.links.length, (links) => fits({ links }));
  }
  if (!fits())
    plan.controls = most(plan.controls, (n) => fits({ controls: n }));
  return render(plan);
}

/** FNV-1a: short, and enough to tell two canvases apart. */
function hash(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${text.length.toString(36)}-${(h >>> 0).toString(36)}`;
}

/** Changes when what an observation would show does: the document, a card's
 * generation state, the view, the controls and the open window. The selection
 * and the person's acts are no part of it. */
export function canvasSignature(input: {
  view: View;
  controls: PageControl[];
  ratio: string;
  cards: CanvasCard[];
  links: CanvasLink[];
  activity(cardID: string): CardActivity;
  dialog: PageDialog | null;
}): string {
  return hash(
    JSON.stringify([
      input.ratio,
      input.cards,
      input.links,
      input.cards.map((c) => {
        const { state, clip, step, error } = input.activity(c.id);
        return `${state}/${clip ?? ""}/${step ?? ""}/${error ?? ""}`;
      }),
      input.dialog && [
        input.dialog.title,
        input.dialog.personOnly,
        input.dialog.content,
      ],
      [input.view.x, input.view.y].map(Math.round),
      Math.round(input.view.k * 100),
      // By what they say and how they stand: their ids and order are not the
      // canvas's.
      input.controls
        .map((c) => [c.where, c.name, c.state, c.off].join("|"))
        .sort(),
    ]),
  );
}
