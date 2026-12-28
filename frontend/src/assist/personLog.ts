// What the person did on the canvas, in coarse words for the assistant (spec
// 0.9.18 §5.4 "person"): read from how the document and its undo history
// changed. The page asks only when the person has just touched the canvas, so
// that what the program does by itself (results that arrive) is not theirs.
// Pure.
import type { CanvasCard, CanvasLink } from "../api";
import type { History } from "../canvas/history";
import type { PersonAct } from "./page";

/** Keys that are only held, for another to be pressed with them. */
const HELD = ["Control", "Meta", "Shift", "Alt", "AltGraph"];

/**
 * Whether a key of the person does something to the canvas, rather than only
 * moving about or being held: Delete, Backspace or Enter outside a field (in a
 * field their typing is heard as such), and any key with Ctrl or Meta (undo,
 * paste, copy, select all and the like).
 */
export function commandKey(
  e: { key: string; ctrlKey: boolean; metaKey: boolean },
  inField: boolean,
): boolean {
  if (e.ctrlKey || e.metaKey) return !HELD.includes(e.key);
  return !inField && ["Delete", "Backspace", "Enter"].includes(e.key);
}

/** More cards than this moved at once is a tidy-up, said once. */
const MANY = 5;

/** What the person can change of a card besides its place and size. */
const WRITTEN = [
  "text",
  "look",
  "title",
  "prompt",
  "pace",
  "shotCount",
  "count",
  "ratio",
  "seconds",
  "voice",
  "transition",
  "subtitles",
  "musicID",
  "musicVolume",
] as const;
/** What they pick, and the list it is picked from. */
const PICKED = [
  ["chosen", "candidates"],
  ["chosenClip", "clips"],
  ["chosenAudio", "audios"],
  ["chosenFilm", "films"],
] as const;

type Fields = Record<string, unknown>;
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

function cardActs(before: CanvasCard, after: CanvasCard): PersonAct[] {
  if (before === after) return [];
  const a = before as unknown as Fields;
  const b = after as unknown as Fields;
  const out: PersonAct[] = [];
  const cardID = after.id;
  // A card that generates takes the shape of what arrives: its height alone is
  // no act of the person.
  const generates =
    after.kind === "imagegen" ||
    after.kind === "videogen" ||
    after.kind === "audiogen";
  const resized = before.w !== after.w || (!generates && before.h !== after.h);
  if (resized) out.push({ act: "resized", cardID });
  else if (before.x !== after.x || before.y !== after.y)
    out.push({ act: "moved", cardID });
  if (WRITTEN.some((key) => !same(a[key], b[key])))
    out.push({ act: "edited", cardID });
  if (
    PICKED.some(
      ([pick, from]) => !same(a[pick], b[pick]) && same(a[from], b[from]),
    )
  )
    out.push({ act: "chose", cardID });
  return out;
}

const linkKey = (l: CanvasLink) => `${l.from}>${l.to}:${l.role}`;

/** The person's acts between two states of the canvas's history. */
export function personActs(before: History, after: History): PersonAct[] {
  const was = before.present;
  const now = after.present;
  if (was === now) return [];
  if (now === before.past[before.past.length - 1]) return [{ act: "undid" }];
  if (now === before.future[0]) return [{ act: "redid" }];

  const old = new Map(was.cards.map((c) => [c.id, c]));
  const ids = new Set(now.cards.map((c) => c.id));
  const added = now.cards.filter((c) => !old.has(c.id));
  const removed = was.cards.filter((c) => !ids.has(c.id));
  // A split brings its own 镜头 and takes the old ones: neither is a card the
  // person added or deleted by hand.
  const split = added.some((c) => c.kind === "shot");
  const out: PersonAct[] = [
    ...added
      .filter((c) => c.kind !== "shot")
      .map((c): PersonAct => ({ act: "added", cardID: c.id })),
    ...removed
      .filter((c) => !(split && c.kind === "shot"))
      .map((c): PersonAct => ({ act: "deleted", cardID: c.id })),
  ];

  const changed = now.cards.flatMap((c) => {
    const earlier = old.get(c.id);
    return earlier ? cardActs(earlier, c) : [];
  });
  const moved = changed.filter((a) => a.act === "moved");
  out.push(
    ...(moved.length > MANY
      ? [
          { act: "arranged" } as PersonAct,
          ...changed.filter((a) => a.act !== "moved"),
        ]
      : changed),
  );

  const had = new Set(was.links.map(linkKey));
  const has = new Set(now.links.map(linkKey));
  for (const l of now.links)
    if (!had.has(linkKey(l)))
      out.push({ act: "linked", cardID: l.from, otherID: l.to });
  // A link that went with its card is not said again.
  for (const l of was.links)
    if (!has.has(linkKey(l)) && ids.has(l.from) && ids.has(l.to))
      out.push({ act: "unlinked", cardID: l.from, otherID: l.to });
  return out;
}
