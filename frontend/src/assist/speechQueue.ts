// Reading the assistant's words aloud. The session chooses what the person must
// hear; this cuts it into sentences and reads them, at most 500 runes a request.
// The newest one wins: there is at most one thing being read and one waiting for
// its sound, so that nothing is heard long after what it was about. clear() is
// the barge-in: it stops the sound, drops what is waiting and cancels its
// requests. A failure is reported once and the queue is then quiet until
// begin() (the next turn); it never stops the task. Pure.
import { ASSIST_LIMITS, type AssistSound } from "./contract";

// A full stop ends a sentence only before a space, so that 3.5 stays whole.
const ENDS = /[。！？!?；;…．\n]/;
const CLOSERS = /[。！？!?；;…．.”’」』）】》)\]"']/;
const SAYABLE = /[\p{L}\p{N}]/u;
// A character that takes about two Latin ones to say.
const WIDE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー]/u;

const wide = (rune: string) => (WIDE.test(rune) ? 2 : 1);
const weight = (text: string) =>
  [...text].reduce((sum, rune) => sum + wide(rune), 0);

/** How much of a reply is read, by weight: the longest first sentence, the most
 * that two may weigh to be read both, and what a start must weigh to be read
 * by itself. */
const HEADLINE = { first: 140, both: 120, alone: 9 };

/** Two sentences as one thing to read. */
const joined = (a: string, b: string) =>
  /[ -~]$/.test(a) ? `${a} ${b}` : a + b;

/** A long sentence in pieces of at most max (runes, or what weigh makes of
 * them), cut after a comma or a space where there is one in the second half. */
function split(
  sentence: string,
  max: number,
  weigh: (rune: string) => number = () => 1,
): string[] {
  const out: string[] = [];
  let runes = [...sentence];
  for (;;) {
    let fit = 0;
    for (let sum = 0; fit < runes.length; fit++)
      if ((sum += weigh(runes[fit])) > max) break;
    if (fit === runes.length) break;
    let at = fit;
    for (let i = fit - 1; i >= fit / 2; i--)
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

/**
 * What of a reply is read aloud: its first sentence, and with final (the reply
 * is whole) the second too when both are short. A start that says nothing by
 * itself (「好。」, "1.", "Dr.") is read together with the sentence after it. Of
 * a very long first sentence only the piece up to a comma or a space is read.
 * Without final, nothing until the first sentence is complete (or already too
 * long).
 */
export function headline(text: string, final: boolean): string[] {
  // (Cut by weight here, not at the 500 runes of a request.)
  const { pieces, rest } = cutSentences(text, final, Infinity);
  let first = pieces[0];
  let next = 1;
  while (
    first !== undefined &&
    weight(first) < HEADLINE.alone &&
    pieces[next] !== undefined
  )
    first = joined(first, pieces[next++]);
  // Still arriving: what there is of the sentence that is not complete yet.
  const coming = final ? "" : rest.trim();
  if (first === undefined || weight(first) < HEADLINE.alone) {
    if (final) return first === undefined ? [] : [first];
    const so = first === undefined ? coming : joined(first, coming);
    if (weight(so) <= HEADLINE.first || !SAYABLE.test(so)) return [];
    first = so;
  }
  if (weight(first) > HEADLINE.first)
    return [split(first, HEADLINE.first, wide)[0].trim()];
  const second = pieces[next];
  return final && second && weight(first) + weight(second) <= HEADLINE.both
    ? [first, second]
    : [first];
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
  /** A sound starts to play (true), or none plays any more (false). */
  onSound?(playing: boolean): void;
};

/** 1: an opening, dropped when anything else is read or waits. 2: what the
 * person must hear (a question, a result, a failure); it cuts what is read. */
export type SpeechRank = 1 | 2;

type Part = {
  text: string;
  requestID?: string;
  sound?: Promise<AssistSound>;
  settled?: boolean;
};

/** One thing to say, its sentences read one after another. */
export type SpeechItem = {
  parts: Part[];
  /** When its sound cannot be had it is left out, and nobody is told. */
  quiet: boolean;
  /** A sound of it has been given to the loudspeaker. */
  started: boolean;
  /** It has been read to its end. */
  done: boolean;
  control?: AbortController;
};

export function createSpeechQueue(deps: SpeechQueueDeps) {
  // What is being read, and the newer one whose sound is not there yet.
  let playing: SpeechItem | undefined;
  let waiting: SpeechItem | undefined;
  let failed = false;
  let sounding = false;

  function setSounding(on: boolean) {
    if (on === sounding) return;
    sounding = on;
    deps.onSound?.(on);
  }

  function synthesize(part: Part) {
    if (!part.sound) {
      part.requestID = deps.newID();
      part.sound = deps.synthesize(part.requestID, part.text);
      // Looked at when its turn comes; a failure waits until then.
      part.sound.then(
        () => (part.settled = true),
        () => (part.settled = true),
      );
    }
    return part.sound;
  }

  /** Its sound is stopped, and what was asked for and not answered is
   * cancelled. */
  function drop(item: SpeechItem) {
    item.control?.abort();
    for (const part of item.parts)
      if (part.requestID && !part.settled) deps.cancel(part.requestID);
  }

  function clear() {
    for (const item of [waiting, playing]) if (item) drop(item);
    waiting = playing = undefined;
    setSounding(false);
    deps.silence();
  }

  /** The waiting one is read as soon as its sound is there, in the place of what
   * is being read. */
  async function take(item: SpeechItem) {
    try {
      const sound = await synthesize(item.parts[0]);
      // Replaced or cleared meanwhile: it is never played.
      if (waiting !== item) return;
      waiting = undefined;
      if (playing) drop(playing);
      playing = item;
      await read(item, sound);
    } catch (error) {
      if (waiting !== item && playing !== item) return;
      if (item.quiet) {
        // Left out: what else is read goes on, and speech is not given up.
        drop(item);
        if (waiting === item) waiting = undefined;
        if (playing === item) {
          playing = undefined;
          setSounding(false);
        }
        return;
      }
      failed = true;
      clear();
      deps.onError(error);
    }
  }

  async function read(item: SpeechItem, sound: AssistSound) {
    for (let at = 0; ; ) {
      const control = (item.control = new AbortController());
      // The next sentence of the same thing is fetched while this one is read.
      if (item.parts[at + 1]) void synthesize(item.parts[at + 1]);
      item.started = true;
      setSounding(true);
      await deps.play(sound, control.signal);
      if (playing !== item) return;
      const next = item.parts[++at];
      // (No blink of the sound mark between two sentences that are ready.)
      if (!next?.settled) setSounding(false);
      if (!next) break;
      sound = await synthesize(next);
      if (playing !== item) return;
    }
    item.done = true;
    playing = undefined;
  }

  /** The item, or undefined when it is not going to be read. quiet: when its
   * sound cannot be had it is left out without a word (a line about a failure,
   * which may well fail for the same reason). */
  function say(
    texts: string[],
    rank: SpeechRank,
    quiet = false,
  ): SpeechItem | undefined {
    if (failed || !deps.enabled() || !texts.length) return;
    // An opening cuts nothing and waits for nothing.
    if (rank === 1 && (playing || waiting)) return;
    if (waiting) drop(waiting);
    const item: SpeechItem = {
      parts: texts.map((text) => ({ text })),
      quiet,
      started: false,
      done: false,
    };
    waiting = item;
    void take(item);
    return item;
  }

  return {
    /** A new turn: speech may be tried again. */
    begin() {
      failed = false;
    },
    say,
    /** One more sentence of a result whose start was given as item: it follows
     * without a cut, or is read by itself when item has been read. When item was
     * silenced or replaced, nothing: half a result is not read. */
    follow(item: SpeechItem, text: string) {
      if (failed || !deps.enabled()) return;
      if (item.done) return void say([text], 2);
      if (item !== playing && item !== waiting) return;
      const part: Part = { text };
      item.parts.push(part);
      if (item === playing) void synthesize(part);
    },
    /** What comes with item and must be heard (a question after the sentence
     * that leads to it): it follows item without a cut while item is read or
     * waits, and is said by itself when it is not. What item already says is
     * not said twice. */
    after(item: SpeechItem | undefined, texts: string[]) {
      if (failed || !deps.enabled() || !texts.length) return;
      if (!item || (item !== playing && item !== waiting))
        return void say(texts, 2);
      const more = texts
        .filter((text) => !item.parts.some((part) => part.text === text))
        .map((text): Part => ({ text }));
      if (!more.length) return;
      item.parts.push(...more);
      item.quiet = false;
      if (item === playing) void synthesize(more[0]);
    },
    /** Something of item was read, or is still going to be. */
    told: (item: SpeechItem | undefined) =>
      !!item && (item.started || item === playing || item === waiting),
    clear,
    /** Something is being read or waits to be. */
    pending: () => !!(playing || waiting),
  };
}

export type SpeechQueue = ReturnType<typeof createSpeechQueue>;
