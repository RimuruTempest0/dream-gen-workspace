// Reading the assistant's words aloud. The session chooses what the person must
// hear; this cuts it into sentences and reads them, at most 500 runes a request.
// The newest one wins: there is at most one thing being read and one waiting for
// its sound, so that nothing is heard long after what it was about. A sentence
// that is nearly at its end is let end first, and an opening whose sound is slow
// to come is not read at all. clear() is the barge-in: it stops the sound at
// once, drops what is waiting and cancels its requests. What cannot be read is
// dropped by itself, what is being read goes on, and one failure is reported;
// after two in a row the queue is quiet until begin() (the next turn, or the
// person's answer). A failure never stops the task. Pure.
import { ASSIST_LIMITS, type AssistSound } from "./contract";

// A full stop ends a sentence only before a space, so that 3.5 stays whole.
const ENDS = /[。！？!?；;…．\n]/;
const CLOSERS = /[。！？!?；;…．.”’」』）】》)\]"']/;
const SAYABLE = /[\p{L}\p{N}]/u;
// A character that takes about two Latin ones to say.
const WIDE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー]/u;

const wide = (rune: string) => (WIDE.test(rune) ? 2 : 1);
/** How long a text takes to say, in Latin characters. */
export const weight = (text: string) =>
  [...text].reduce((sum, rune) => sum + wide(rune), 0);

/** How much of a reply is read, by weight: the longest first sentence, the most
 * that two may weigh to be read both, and what a start must weigh to be read
 * by itself. (90 is 45 Chinese characters, about nine seconds: a sentence of
 * 50 was measured at ten, which was too long to listen to.) */
const HEADLINE = { first: 90, both: 90, alone: 9 };

/** A sentence with no more than this left to be read is not cut by a newer
 * one: the newer one follows it. Cutting would save a second and cost the
 * sentence. */
const NEARLY_DONE_MS = 1500;

/** An opening whose sound has not come this long after it was asked for is not
 * read: by then it is about what is over. The quiet line about a failure has
 * longer; what the person must hear has no limit. */
const OPENING_MAX_MS = 6000;
const QUIET_MAX_MS = 15_000;

/** This many sentences in a row that cannot be read, and no more are asked for. */
const FAILURES_MAX = 2;

/** A full stop after one of these is part of it. */
const SHORT_FORMS = new Set(
  "No Nr Dr Mr Mrs Ms vs etc e.g i.e St Fig approx".split(" "),
);
// The word a full stop stands after, with the stops inside it ("e.g").
const LAST_WORD =
  /(?<![\p{Script=Latin}\p{N}])(?:\p{Script=Latin}+\.)*\p{Script=Latin}+$/u;

/** Whether the full stop before a space at `at` ends no sentence: it belongs to
 * a short form or to a capital letter, or what follows (from `end` on) goes on
 * in lower case or with a number. */
function goesOn(text: string, at: number, end: number): boolean {
  const word = LAST_WORD.exec(text.slice(0, at))?.[0] ?? "";
  return (
    SHORT_FORMS.has(word) ||
    /^\p{Lu}$/u.test(word) ||
    /^\s*[\p{Nd}\p{Ll}]/u.test(text.slice(end))
  );
}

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
    if (stop && (!/\s/.test(text[end] ?? "") || goesOn(text, i, end))) continue;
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
  /** The time, and a wait. Without it a newer sentence cuts at once, however
   * little of the one being read is left. */
  clock?: { now(): number; wait(ms: number): Promise<void> };
};

/** 1: an opening, dropped when anything else is read or waits. 2: what the
 * person must hear (a question, a result, a failure); it cuts what is read. */
export type SpeechRank = 1 | 2;

type Part = {
  text: string;
  requestID?: string;
  sound?: Promise<AssistSound>;
  settled?: boolean;
  /** Read to its end. */
  heard?: boolean;
  /** Its sound could not be had or played. */
  failed?: boolean;
};

/** Without punctuation, spaces and case. */
const bare = (text: string) =>
  text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s]/gu, "");
/** Whether the part says text: by itself, at the end of one of its sentences
 * (all of it, or what follows a comma or a colon), or anywhere when the text is
 * long enough to say something by itself. ("Delete?" is not asked by "I will
 * delete two cards.", nor by "I will delete.") */
function says(part: Part, text: string): boolean {
  const asked = bare(text);
  if (weight(text) >= HEADLINE.alone && bare(part.text).includes(asked))
    return true;
  return cutSentences(part.text, true).pieces.some((sentence) =>
    sentence
      .split(/[，,、：:]/)
      .some((_, at, clauses) => bare(clauses.slice(at).join("")) === asked),
  );
}

/** One thing to say, its sentences read one after another. */
export type SpeechItem = {
  parts: Part[];
  /** When its sound cannot be had it is left out, and nobody is told. */
  quiet: boolean;
  /** A sound of it has been given to the loudspeaker. */
  started: boolean;
  /** It has been read to its end. */
  done: boolean;
  /** It was stopped or dropped by clear() before its end. */
  cut?: boolean;
  /** It could not be read: its sound failed, or did not come in time. */
  lost?: boolean;
  /** The person must hear it now: it is not dropped for being late. */
  kept?: boolean;
  /** What is said by itself should the item be lost before it was heard. */
  must: string[];
  control?: AbortController;
  /** When the sentence being read ends, by the clock. */
  until?: number;
  /** Settles when the sentence being read has ended or was stopped. */
  sentence?: Promise<void>;
  /** A newer one takes over when that sentence has ended: no more of this. */
  last?: boolean;
};

export function createSpeechQueue(deps: SpeechQueueDeps) {
  // What is being read, and the newer one whose sound is not there yet.
  let playing: SpeechItem | undefined;
  let waiting: SpeechItem | undefined;
  // Sentences in a row that could not be read, and whether one was told.
  let failures = 0;
  let reported = false;
  let sounding = false;
  const muted = () => failures >= FAILURES_MAX;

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

  /** What was asked for of it and not answered is cancelled. */
  function forget(item: SpeechItem) {
    for (const part of item.parts)
      if (part.requestID && !part.settled) deps.cancel(part.requestID);
  }

  /** Its sound is stopped, and its requests are cancelled. */
  function drop(item: SpeechItem) {
    item.control?.abort();
    forget(item);
  }

  function clear() {
    for (const item of [waiting, playing])
      if (item) {
        item.cut = true;
        drop(item);
      }
    waiting = playing = undefined;
    setSounding(false);
    deps.silence();
  }

  /** It is not going to be read; what else is read goes on. */
  function lose(item: SpeechItem) {
    item.lost = true;
    drop(item);
    if (waiting === item) {
      waiting = undefined;
      // (The one being read goes on past its sentence again.)
      if (playing) playing.last = false;
    }
    if (playing === item) {
      playing = undefined;
      setSounding(false);
    }
  }

  /** What of a lost item must be heard all the same is said by itself: not what
   * was heard of it or could not be read itself, and not in the place of a newer
   * one. */
  function rescue(item: SpeechItem) {
    if (waiting) return;
    const texts = item.must.filter(
      (text) =>
        !item.parts.some(
          (part) =>
            (part.heard && says(part, text)) ||
            (part.failed && part.text === text),
        ),
    );
    say(texts, 2);
  }

  /** The waiting one is read as soon as its sound is there, in the place of what
   * is being read. */
  async function take(item: SpeechItem) {
    try {
      const sound = await synthesize(item.parts[0]);
      // Replaced or cleared meanwhile: it is never played.
      if (waiting !== item) return;
      const current = playing;
      const left =
        deps.clock && current?.until !== undefined
          ? current.until - deps.clock.now()
          : Infinity;
      if (current?.sentence && left <= NEARLY_DONE_MS) {
        // Nearly at its end: it ends, and this one follows it. (The wait is
        // for a sound that does not end when it should.)
        current.last = true;
        await Promise.race([
          current.sentence,
          deps.clock!.wait(Math.max(left, 0) + 500),
        ]);
        if (waiting !== item) return;
      }
      waiting = undefined;
      if (playing) drop(playing);
      playing = item;
      await read(item, sound);
    } catch (error) {
      if (waiting !== item && playing !== item) return;
      lose(item);
      // (A quiet line is left out without a word, and speech is not given up.)
      if (!item.quiet) {
        failures++;
        if (!reported) {
          reported = true;
          deps.onError(error);
        }
      }
      rescue(item);
    }
  }

  async function read(item: SpeechItem, sound: AssistSound) {
    for (let at = 0; ; ) {
      const control = (item.control = new AbortController());
      // The next sentence of the same thing is fetched while this one is read.
      if (item.parts[at + 1]) void synthesize(item.parts[at + 1]);
      item.started = true;
      setSounding(true);
      let ended!: () => void;
      item.sentence = new Promise<void>((resolve) => (ended = resolve));
      item.until = deps.clock
        ? deps.clock.now() + sound.seconds * 1000
        : undefined;
      // A sound that arrived ends a row of failures, unless it cannot be
      // played.
      const before = failures;
      failures = 0;
      try {
        await deps.play(sound, control.signal);
      } catch (error) {
        failures = Math.max(failures, before);
        item.parts[at].failed = true;
        throw error;
      } finally {
        ended();
      }
      if (!control.signal.aborted) item.parts[at].heard = true;
      if (playing !== item) return;
      if (item.last && waiting) {
        // The one that waited for this sentence takes over. (Nothing is
        // stopped, and the mark of a sound stays on between the two when the
        // other's sound is there.)
        forget(item);
        playing = undefined;
        if (!waiting.parts[0].settled) setSounding(false);
        return;
      }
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
    if (muted() || !deps.enabled() || !texts.length) return;
    // An opening cuts nothing and waits for nothing.
    if (rank === 1 && (playing || waiting)) return;
    if (waiting) {
      drop(waiting);
      // (The one being read was to end for it: not any more, unless this one
      // finds it nearly at its end too.)
      if (playing) playing.last = false;
    }
    const item: SpeechItem = {
      parts: texts.map((text) => ({ text })),
      quiet,
      started: false,
      done: false,
      must: [],
    };
    waiting = item;
    const limit = quiet ? QUIET_MAX_MS : rank === 1 ? OPENING_MAX_MS : 0;
    if (limit)
      void deps.clock?.wait(limit).then(() => {
        // Still no sound: it is not read late.
        if (waiting !== item || item.kept) return;
        lose(item);
        rescue(item);
      });
    void take(item);
    return item;
  }

  return {
    /** A new turn, or an answer of the person: speech may be tried again. */
    begin() {
      failures = 0;
      reported = false;
    },
    say,
    /** One more sentence of a result whose start was given as item: it follows
     * without a cut, or is read by itself when item has been read. When item was
     * silenced or replaced, nothing: half a result is not read. */
    follow(item: SpeechItem, text: string) {
      if (muted() || !deps.enabled()) return;
      if (item.done) return void say([text], 2);
      if (item !== playing && item !== waiting) return;
      // It is the result now.
      item.kept = true;
      const part: Part = { text };
      item.parts.push(part);
      if (item === playing) void synthesize(part);
    },
    /** What comes with item and must be heard (a question after the sentence
     * that leads to it): it follows item without a cut while item is read or
     * waits, and is said by itself when it is not, or when item is lost. What
     * item already says is not said twice. */
    after(item: SpeechItem | undefined, texts: string[]) {
      if (muted() || !deps.enabled() || !texts.length) return;
      const here = !!item && (item === playing || item === waiting);
      const known =
        item?.parts.filter((part) => part.heard || (here && !part.failed)) ??
        [];
      const more = texts.filter((text) => !known.some((p) => says(p, text)));
      if (!here) {
        // Should its first sentence not be read, the rest of a question is.
        const alone = say(more, 2);
        if (alone) alone.must = more.slice(1);
        return;
      }
      item.must.push(...texts);
      if (!more.length) return;
      const parts = more.map((text): Part => ({ text }));
      item.parts.push(...parts);
      item.quiet = false;
      if (item === playing) void synthesize(parts[0]);
    },
    /** Item is what the person must hear now: it is not dropped for being late,
     * and `words` are said by themselves should it not be read after all. */
    keep(item: SpeechItem | undefined, words: string[] = []) {
      if (!item || (item !== playing && item !== waiting)) return;
      item.kept = true;
      item.must.push(...words);
    },
    /** Item was read, or is still going to be. Not when clear() cut it: what
     * was heard of it may be half a sentence. */
    told: (item: SpeechItem | undefined) =>
      !!item &&
      !item.cut &&
      ((item.started && !item.lost) || item === playing || item === waiting),
    clear,
    /** Something is being read or waits to be. */
    pending: () => !!(playing || waiting),
  };
}

export type SpeechQueue = ReturnType<typeof createSpeechQueue>;
