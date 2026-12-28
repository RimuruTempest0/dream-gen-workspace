// The few words that are obeyed at once, without asking the language model:
// stop, pause and resume, in all five languages (the person may speak a language
// other than the interface's), and the interjections that are no message when
// spoken. The words are in the text table, a "|" between them. Only a message
// that is nothing but such words counts. Pure.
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
for (const language of Object.values(table) as Record<string, string>[]) {
  for (const command of COMMANDS)
    for (const word of language[`assistSession.cmd.${command}`].split("|"))
      words.set(plainWords(word), command);
  for (const word of language["assistSession.filler"].split("|"))
    fillers.add(plainWords(word));
}

export function localCommand(text: string): LocalCommand | null {
  return words.get(plainWords(text)) ?? null;
}

// Chinese, Japanese and Korean repeat one without a space between.
const UNSPACED =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー]+$/u;
const repeated = new RegExp(
  `^(?:${[...fillers].filter((word) => UNSPACED.test(word)).join("|")})+$`,
  "u",
);

/** Whether what was heard is only an interjection, once or again and again (a
 * breath written down as 嘶, "uh uh"). Typed text is never taken for one. */
export function isFiller(text: string): boolean {
  const parts = plainWords(text)
    .split(/[\p{P}\p{S}\s]+/u)
    .filter(Boolean);
  return (
    parts.length > 0 &&
    parts.every((part) => fillers.has(part) || repeated.test(part))
  );
}
