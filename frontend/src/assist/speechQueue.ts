// Reading the assistant's words aloud: the text is cut into sentences while it is
// still arriving, each is synthesized (at most 500 runes a request) and they are
// played in order. clear() is the barge-in: it stops the sound, drops what is
// waiting and cancels its requests. A failure is reported once and the queue is
// then quiet until begin() (the next turn); it never stops the task. Pure.
import { ASSIST_LIMITS, type AssistSound } from "./contract";

// A full stop ends a sentence only before a space, so that 3.5 stays whole.
const ENDS = /[。！？!?；;…．\n]/;
const CLOSERS = /[。！？!?；;…．.”’」』）】》)\]"']/;
const SAYABLE = /[\p{L}\p{N}]/u;

/** A long sentence in pieces of at most max runes, cut after a comma or a space
 * where there is one in the second half. */
function split(sentence: string, max: number): string[] {
  const out: string[] = [];
  let runes = [...sentence];
  while (runes.length > max) {
    let at = max;
    for (let i = max - 1; i >= max / 2; i--)
      if (/[，,、：:\s]/.test(runes[i])) {
        at = i + 1;
        break;
      }
    out.push(runes.slice(0, at).join(""));
    runes = runes.slice(at);
  }
  out.push(runes.join(""));
  return out;
}

/**
 * The whole sentences at the start of text, ready to be read, and what is left.
 * With final, nothing is left. Pieces without a letter or a digit are dropped.
 */
export function cutSentences(
  text: string,
  final: boolean,
  max: number = ASSIST_LIMITS.speech,
): { pieces: string[]; rest: string } {
  const sentences: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const stop = text[i] === ".";
    if (!stop && !ENDS.test(text[i])) continue;
    let end = i + 1;
    while (end < text.length && CLOSERS.test(text[end])) end++;
    if (stop && !/\s/.test(text[end] ?? "")) continue;
    sentences.push(text.slice(start, end));
    start = end;
    i = end - 1;
  }
  let rest = text.slice(start);
  if (final) {
    sentences.push(rest);
    rest = "";
  } else if ([...rest].length > max) {
    const parts = split(rest, max);
    rest = parts.pop()!;
    sentences.push(...parts);
  }
  const pieces = sentences
    .flatMap((sentence) => split(sentence.trim(), max))
    .map((piece) => piece.trim())
    .filter((piece) => SAYABLE.test(piece));
  return { pieces, rest };
}

/** What of the whole text comes after what has been taken from the stream,
 * spaces aside. The whole text is what counts when the two differ. */
function remainder(whole: string, taken: string): string {
  const read = taken.replace(/\s+/g, "");
  let matched = 0;
  let at = 0;
  for (; at < whole.length && matched < read.length; at++) {
    if (/\s/.test(whole[at])) continue;
    if (whole[at] !== read[matched]) break;
    matched++;
  }
  return whole.slice(at);
}

export type SpeechQueueDeps = {
  /** Reading is on and there is something to read with. */
  enabled(): boolean;
  synthesize(requestID: string, text: string): Promise<AssistSound>;
  cancel(requestID: string): void;
  play(sound: AssistSound, signal: AbortSignal): Promise<void>;
  silence(): void;
  newID(): string;
  onError(error: unknown): void;
};

type Item = {
  text: string;
  requestID?: string;
  sound?: Promise<AssistSound>;
  settled?: boolean;
};

export function createSpeechQueue(deps: SpeechQueueDeps) {
  let queue: Item[] = [];
  // A new epoch after every clear(): the worker of an old one stops.
  let epoch = 0;
  let working = -1;
  let playing: AbortController | undefined;
  let failed = false;
  // The reply that is arriving: all it sent, and what is not a sentence yet.
  let streamed = "";
  let rest = "";

  function synthesize(item: Item) {
    if (!item.sound) {
      item.requestID = deps.newID();
      item.sound = deps.synthesize(item.requestID, item.text);
      // Looked at again when its turn comes; a failure waits until then.
      item.sound.then(
        () => (item.settled = true),
        () => (item.settled = true),
      );
    }
    return item.sound;
  }

  function clear() {
    epoch++;
    playing?.abort();
    playing = undefined;
    for (const item of queue)
      if (item.requestID && !item.settled) deps.cancel(item.requestID);
    queue = [];
    deps.silence();
  }

  async function work() {
    const mine = epoch;
    if (working === mine) return;
    working = mine;
    while (mine === epoch && queue.length) {
      const item = queue[0];
      const control = (playing = new AbortController());
      try {
        const sound = await synthesize(item);
        if (mine !== epoch) return;
        // The next one is fetched while this one is read.
        if (queue[1]) synthesize(queue[1]);
        await deps.play(sound, control.signal);
        if (mine !== epoch) return;
        queue.shift();
      } catch (error) {
        if (mine !== epoch) return;
        failed = true;
        item.settled = true;
        clear();
        deps.onError(error);
        return;
      }
    }
    if (mine === epoch) working = -1;
  }

  function add(pieces: string[]) {
    if (failed || !deps.enabled() || !pieces.length) return;
    queue.push(...pieces.map((text) => ({ text })));
    if (queue.length > 1 && queue[0].settled) synthesize(queue[1]);
    void work();
  }

  return {
    /** A new turn: speech may be tried again. */
    begin() {
      failed = false;
    },
    /** A new reply starts to arrive. */
    newReply() {
      streamed = rest = "";
    },
    stream(delta: string) {
      const cut = cutSentences(rest + delta, false);
      streamed += delta;
      rest = cut.rest;
      add(cut.pieces);
    },
    /** The reply is whole; its text is what counts. */
    finish(whole: string) {
      const taken = streamed.slice(0, streamed.length - rest.length);
      streamed = rest = "";
      add(cutSentences(remainder(whole, taken), true).pieces);
    },
    /** Something that is not part of a reply's stream (a question card). */
    say(text: string) {
      add(cutSentences(text, true).pieces);
    },
    clear,
    /** Something is being read or waits to be. */
    pending: () => queue.length > 0,
  };
}

export type SpeechQueue = ReturnType<typeof createSpeechQueue>;
