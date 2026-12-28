// The few words that are obeyed at once, without asking the language model:
// stop, pause and resume, in all five languages (the person may speak a language
// other than the interface's); and what, spoken, is no message: interjections,
// sounds that are never words, and a plain yes while a confirmation is open.
// The words are in the text table, a "|" between them. Only a message that is
// nothing but such words counts. Also here: the words by which a sentence of
// the assistant asks for a click itself. Pure.
import table from "../i18n/messages/assistSession.json" with { type: "json" };

export type LocalCommand = "stop" | "pause" | "resume";

const COMMANDS: readonly LocalCommand[] = ["stop", "pause", "resume"];

/** Lower case, without the punctuation and spaces around the words. */
export function plainWords(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu, "")
    .replace(/\s+/g, " ");
}

const words = new Map<string, LocalCommand>();
const fillers = new Set<string>();
const noises = new Set<string>();
const yeses = new Set<string>();
const asking = new Set<string>();
for (const language of Object.values(table) as Record<string, string>[]) {
  for (const command of COMMANDS)
    for (const word of language[`assistSession.cmd.${command}`].split("|"))
      words.set(plainWords(word), command);
  for (const [key, set] of [
    ["filler", fillers],
    ["noise", noises],
    ["yes", yeses],
    ["asks", asking],
  ] as const)
    for (const word of language[`assistSession.${key}`].split("|"))
      set.add(plainWords(word));
}

export function localCommand(text: string): LocalCommand | null {
  return words.get(plainWords(text)) ?? null;
}

// Chinese, Japanese and Korean repeat one without a space between.
const UNSPACED =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー]+$/u;

const split = (text: string) =>
  plainWords(text)
    .split(/[\p{P}\p{S}\s]+/u)
    .filter(Boolean);

/** Whether each part of a text is one of the set, once or again and again. */
function madeOf(set: ReadonlySet<string>): (parts: string[]) => boolean {
  const unspaced = [...set].filter((word) => UNSPACED.test(word));
  // (A word that is another one twice over adds nothing, and would make a long
  // run that does not match slow to give up on.)
  const shortest = unspaced.filter(
    (word) => !unspaced.some((w) => w !== word && !word.replaceAll(w, "")),
  );
  const repeated = new RegExp(`^(?:${shortest.join("|")})+$`, "u");
  return (parts) =>
    parts.length > 0 &&
    parts.every((part) => set.has(part) || repeated.test(part));
}

const onlyFillers = madeOf(fillers);
const onlySounds = madeOf(new Set([...fillers, ...noises]));

/** Whether what was heard is only an interjection, once or again and again
 * ("uh uh"). Typed text is never taken for one. */
export function isFiller(text: string): boolean {
  return onlyFillers(split(text));
}

/** Whether what was heard is no words at all: nothing with a letter or a digit,
 * or a cough, a breath, a sigh (written down as 嘶, "ahem"), alone or among
 * interjections. It is no message and answers no question. */
export function isNoise(text: string): boolean {
  if (!/[\p{L}\p{N}]/u.test(text)) return true;
  const parts = split(text);
  return onlySounds(parts) && !onlyFillers(parts);
}

// Longest first: 好的 before 好.
const assents = [...new Set([...yeses, ...fillers])].sort(
  (a, b) => b.length - a.length,
);
/** Whether word stands at the start of text by itself: where no space is between
 * words, any place may end one. */
function startsWithWord(text: string, word: string): boolean {
  if (!text.startsWith(word)) return false;
  const next = text[word.length];
  return (
    next === undefined ||
    next === " " ||
    UNSPACED.test(next) ||
    UNSPACED.test(word.slice(-1))
  );
}

/** Whether spoken words are a plain yes and nothing more: one to three words of
 * assent and interjections, at least one of them assent. */
export function isYes(text: string): boolean {
  let rest = plainWords(text)
    .replace(/[\p{P}\p{S}\s]+/gu, " ")
    .trim();
  let yes = false;
  for (let count = 0; rest; count++) {
    const word = assents.find((w) => startsWithWord(rest, w));
    if (!word || count === 3) return false;
    yes ||= yeses.has(word);
    rest = rest.slice(word.length).trimStart();
  }
  return yes;
}

/** Whether a sentence of the assistant asks for the person's click itself: it
 * has one of the words for that (确认, "confirm", "click"). */
export function asksForClick(text: string): boolean {
  const plain = plainWords(text);
  return [...asking].some((word) => plain.includes(word));
}
