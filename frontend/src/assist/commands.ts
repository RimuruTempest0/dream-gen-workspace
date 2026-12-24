// The few words that are obeyed at once, without asking the language model:
// stop, pause and resume, in all five languages (the person may speak a language
// other than the interface's). The words are in the text table, a "|" between
// them. Only a message that is nothing but such a word counts. Pure.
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
for (const language of Object.values(table) as Record<string, string>[])
  for (const command of COMMANDS)
    for (const word of language[`assistSession.cmd.${command}`].split("|"))
      words.set(plainWords(word), command);

export function localCommand(text: string): LocalCommand | null {
  return words.get(plainWords(text)) ?? null;
}
