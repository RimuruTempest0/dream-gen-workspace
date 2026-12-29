// The assistant's conversation loop and its state (spec 0.9.18 §5.5): a message
// of the person goes to the language model, the reply is shown, its tool calls
// run one after another, their results go back with a fresh look at the canvas,
// until a reply calls nothing. Only what the person must hear is read aloud: the
// start of a turn's first reply and of its result, what they have to answer or
// click, and that a step failed. Ported from the reference's
// assistSession.ts, adapted to tool turns. The conversation is in memory here;
// what the panel shows of it is written down beside it for 历史对话 (chats.ts),
// and restore() takes such a record up again. Pure: the canvas is the
// AssistWorld, the Go side the AssistBackend, sound the AssistVoice.
//
// A turn that is interrupted (a new message, pause, stop, the person speaking)
// still writes a result for every tool call it was asked for, so the history
// stays one the Go side accepts; the next turn waits for that.
import {
  asksForClick,
  isFiller,
  isNoise,
  isYes,
  localCommand,
  plainWords,
} from "./commands";
import {
  ASSIST_LIMITS,
  type AssistCall,
  type AssistItem,
  type AssistOutcome,
  type AssistPhase,
  type AssistReply,
  type AssistSendSource,
  type AssistSession,
  type AssistSessionDeps,
  type AssistState,
  type AssistToolName,
  ASSIST_TOOLS,
  type AssistToolResult,
  type AssistTurn,
} from "./contract";
import { wordsOf } from "./kept";
import {
  createSpeechQueue,
  cutSentences,
  headline,
  type SpeechItem,
  weight,
} from "./speechQueue";
import {
  TOOL_RESULT_RUNES,
  clampRunes,
  newRequestID,
  runeCount,
  toolUses,
  trimTurns,
} from "./turns";

export type AssistSessionOptions = AssistSessionDeps & {
  /** The three below are for tests. */
  newID?: () => string;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** How long a tool that was running when the turn was interrupted may still
   * take to say how it went. */
  graceMs?: number;
};

const GRACE_MS = 1500;

/** A sentence of hers that leads to a confirmation is read there only when it
 * weighs no more (35 Chinese characters): the request for the click must not
 * come long after the window. */
const ASK_OWN_MAX = 70;

type Why = "message" | "pause" | "stop" | "voice" | "end";

const NOT_RUN: Record<Why, string> = {
  message: "not run: the person sent a new message",
  pause: "not run: the person paused",
  stop: "not run: the person pressed stop",
  voice: "not run: the person started speaking",
  end: "not run",
};
const NOT_RUN_REPEAT = "not run: the same action kept giving the same result";
/** A wait with nothing to wait for: it would only be waiting for the person. */
const NOT_WAITED =
  "not waited: nothing on the canvas is being made, and wait is only for that. If the next step is the person's, say which one and end your turn.";

type Run = {
  abort: AbortController;
  why: Why;
  phase: "thinking" | "acting" | "waiting";
  /** A call waits for something only the person can do (a confirmation of the
   * app is open): for the person the turn is asking. */
  confirming?: Confirmation;
  /** The request id of the step in flight. */
  stepID: string;
  /** The item of the reply that is arriving. */
  streamID: string;
  /** The person has said something (their message, their answer to a question)
   * that no reply with words has followed yet: the next such reply opens. */
  unanswered: boolean;
  count: Count;
};

/** What belongs to one message: what its limits count, and the newest words of
 * a reply that may not have been heard. A turn that goes on by itself after a
 * noise keeps it; only a new message or the person's 继续 starts again. */
type Count = {
  steps: number;
  seen: Map<string, number>;
  result?: { text: string; item?: SpeechItem };
  /** By the card asked for: what the first reply that asked for its generation
   * with words left to be read at its window (nothing, when those words were
   * the opening and have been heard). */
  asked: Map<string, string[]>;
};

/** A confirmation that is open. */
type Confirmation = {
  /** What asks for the click. */
  words: string[];
  /** The plain request: said by itself should words not be read. */
  request: string;
  /** Her own sentence among words, as it was given to speech. */
  own?: SpeechItem;
  /** The person was told that saying yes is no click. */
  nudged: boolean;
  /** words were said again after a noise. */
  repeated: boolean;
  /** The person did something since it opened: their click, most likely, which
   * the window outlives while the request is sent. Nothing more is said of it. */
  acted: boolean;
};

/** What a reply leaves for its calls: what of it is read, the sentence that
 * asks for a click, held back until the window is there, and the cards it asks
 * a generation for. */
type Lead = { told?: SpeechItem; ask: string[]; cards: string[] };

type Answer =
  | { kind: "answered"; text: string }
  | { kind: "skipped" }
  | { kind: "aborted" };

type Pending = {
  id: string;
  purpose: "ask" | "approve";
  text: string;
  /** It was said again after a noise. */
  repeated: boolean;
  options: string[];
  settle(answer: Answer): void;
};

type Utterance = {
  /** The request id of its recognition; cancel() takes it. */
  id: string;
  /** The question that was open when the person began to say it. */
  about: string | undefined;
  /** Likewise the confirmation, when no question was. */
  confirming: Confirmation | undefined;
  done: boolean;
  text: string;
  failed: string;
};

type Question = Extract<AssistItem, { kind: "question" }>;

/** What of one step's reply has been given to speech. */
type Reading = {
  /** The first reply after the person said something, while its first sentence
   * is still to be taken from the stream: the text as far as it has arrived.
   * Else null. */
  opening: string | null;
  item?: SpeechItem;
};

const ABORTED = Symbol("aborted");

const errorWords = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** The promise, or ABORTED as soon as the signal says so (plus, with grace, only
 * after that long without the promise). What comes late is ignored here. */
function unlessAborted<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  graceMs = 0,
): Promise<T | typeof ABORTED> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = () => {
      if (graceMs) timer = setTimeout(() => resolve(ABORTED), graceMs);
      else resolve(ABORTED);
    };
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    };
    promise.then(
      (value) => {
        done();
        resolve(value);
      },
      (error) => {
        done();
        reject(error);
      },
    );
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      resolve();
    };
    const timer = setTimeout(end, ms);
    signal.addEventListener("abort", end, { once: true });
  });
}

/** The same input with its keys in order, to see that a call is the same. */
const sameForm = (value: unknown): string =>
  JSON.stringify(value, (_, v) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v as object)
            .sort()
            .map((k) => [k, (v as Record<string, unknown>)[k]]),
        )
      : v,
  );

export function createAssistSession(deps: AssistSessionOptions): AssistSession {
  const { backend, world, voice, t } = deps;
  const newID = deps.newID ?? newRequestID;
  const sleep = deps.sleep ?? abortableSleep;
  const graceMs = deps.graceMs ?? GRACE_MS;

  let items: AssistItem[] = [];
  let history: AssistTurn[] = [];
  let itemCount = 0;
  // A new one after reset() and dispose(): what is still under way then writes
  // nothing any more.
  let generation = 0;
  let disposed = false;
  // The turn that is running, and the end of the newest one.
  let run: Run | null = null;
  let last: Promise<void> = Promise.resolve();
  let paused = false;
  // A turn that stopped because the person started to speak.
  let held = false;
  let pending: Pending | null = null;
  let steps = 0;
  let count: Count = { steps: 0, seen: new Map(), asked: new Map() };

  let mic = false;
  let micRun = 0;
  let micLevel = 0;
  let speaking = false;
  // A new one when what was said before no longer counts.
  let voiceEpoch = 0;
  let speakingEpoch = 0;
  let speakingAbout: string | undefined;
  let speakingConfirming: Confirmation | undefined;
  let utterances: Utterance[] = [];
  let speakChoice: boolean | undefined;
  let speechError = "";
  // A sound of the assistant's words is playing.
  let reading = false;
  // Closed, nothing in sight would stop the voice: it is not used.
  let panelOpen = true;
  let toldPhase: AssistPhase = "ready";

  const listeners = new Set<() => void>();

  const speakOn = () => speakChoice ?? deps.settings().speak;

  const speech = createSpeechQueue({
    enabled: () =>
      panelOpen && !!voice && speakOn() && deps.settings().speech !== "no",
    synthesize: (id, text) => backend.speak(id, text, deps.settings().voice),
    cancel: (id) => backend.cancel(id),
    play: (sound, signal) => voice!.play(sound, signal),
    silence: () => voice?.silence(),
    newID,
    onError: (error) => speechFailed(errorWords(error)),
    onSound: (on) => {
      reading = on;
      emit();
    },
    clock: {
      now: () => performance.now(),
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    },
  });

  function snapshot(): AssistState {
    // What waits for the person's answer or click: their words leave it be.
    const asking = !!pending || !!run?.confirming;
    const listening = !asking && (speaking || utterances.some((u) => !u.done));
    const phase: AssistPhase = listening
      ? "listening"
      : asking
        ? "asking"
        : run
          ? run.phase
          : paused
            ? "paused"
            : "ready";
    return {
      phase,
      items,
      busy: !!run || held,
      mic,
      micLevel,
      transcribing: utterances.some((u) => !u.done),
      speak: speakOn(),
      speechError,
      reading,
      steps,
      paused: paused && !run,
    };
  }

  let state = snapshot();

  // Several changes made as one: listeners see only where they end.
  let together = 0;
  function atOnce(change: () => void) {
    together++;
    try {
      change();
    } finally {
      together--;
    }
    emit();
  }

  function emit() {
    if (together) return;
    state = snapshot();
    if (state.phase !== toldPhase) {
      toldPhase = state.phase;
      world.setPhase(toldPhase);
    }
    for (const listener of [...listeners]) listener();
  }

  // ---- the list ---------------------------------------------------------------

  type New<T> = T extends unknown ? Omit<T, "id"> : never;

  const nextID = () => `i${++itemCount}`;

  function push(item: New<AssistItem>, id = nextID()): string {
    items = [...items, { ...item, id } as AssistItem];
    emit();
    return id;
  }

  function update(id: string, patch: Partial<AssistItem>) {
    // A turn that was ended (reset, restore) may still report on an item that
    // is gone: the list then stays the one it is, so nothing writes it anew.
    if (!items.some((item) => item.id === id)) return;
    items = items.map((item) =>
      item.id === id ? ({ ...item, ...patch } as AssistItem) : item,
    );
    emit();
  }

  const note = (text: string, tone: "info" | "error" = "info") =>
    push({ kind: "note", text, tone });

  /** The panel shows speechError as its one line about speech, so there is no
   * note in the list as well. */
  function speechFailed(message: string) {
    speechError = message;
    emit();
  }

  /** The text of the reply that was arriving stays as far as it came. */
  function closeStream(turn: Run) {
    if (turn.streamID) update(turn.streamID, { streaming: false });
    turn.streamID = "";
  }

  /** The reply's text as the model gave it in the end. */
  function setReply(turn: Run, text: string) {
    const id = turn.streamID;
    turn.streamID = "";
    if (!text.trim()) {
      if (id) {
        items = items.filter((item) => item.id !== id);
        emit();
      }
    } else if (id) update(id, { text, streaming: false });
    else push({ kind: "assistant", text });
  }

  // ---- what is read aloud -----------------------------------------------------

  /** (The line about a failure is best effort: its own sound may fail for the
   * same reason, and that is no second failure to tell of.) */
  const sayLine = (key: "problem" | "stopped") =>
    speech.say([t(`assistSession.say.${key}`)], 2, key === "problem");

  const asksToGenerate = (calls: { name: string }[]) =>
    calls.some((call) => call.name === "request_generation");

  /** What of a whole reply is read now. first: no reply with words has come
   * since the person last said something. */
  function readReply(
    { item }: Reading,
    first: boolean,
    text: string,
    calls: { name: string }[],
  ): Omit<Lead, "cards"> {
    if (!calls.length) {
      // The result. As the opening, only its first sentence has been given.
      const sentences = headline(text, true);
      if (!item || item.lost) speech.say(sentences, 2);
      else {
        speech.keep(item);
        if (sentences[1]) speech.follow(item, sentences[1]);
      }
      return { ask: [] };
    }
    // A reply in the middle of a turn is shown and not read. One that asks for
    // a generation keeps its first sentence for when the window is there: it
    // may be refused, and nobody is to be asked for a click then.
    if (asksToGenerate(calls))
      return {
        told: item,
        ask: item ? [] : headline(text, true).slice(0, 1),
      };
    if (item || !first) return { told: item, ask: [] };
    return {
      told: speech.say(headline(text, true).slice(0, 1), 1),
      ask: [],
    };
  }

  /** The turn ends without a word: the words that came before are read, when
   * the person has not been given them. */
  function sayResult({ result }: Count) {
    if (!result) return;
    const { text, item } = result;
    if (item && (speech.told(item) || (item.started && !item.lost)))
      speech.keep(item);
    else speech.say(headline(text, true), 2);
  }

  /** The window of a call is there: the person is asked for their click. For a
   * generation that is always said in so many words: by her own sentence when
   * it asks, else by the request after it (the sentence may be about the card,
   * and they may not be looking at the screen). left: what of her words is left
   * for this window; only a short sentence of it is read here. */
  function askForClick(tool: string, lead: Lead, left: string[]): Confirmation {
    const generation = tool === "request_generation";
    const line = t(
      generation ? "assistSession.say.confirm" : "assistSession.say.decide",
    );
    // The request by itself, after a sentence of hers and after a noise.
    const request = generation ? t("assistSession.say.confirmToo") : line;
    const made = (words: string[], own?: SpeechItem): Confirmation => ({
      words,
      request,
      own,
      nudged: false,
      repeated: false,
      acted: false,
    });
    const opening = speech.told(lead.told) ? lead.told : undefined;
    if (opening) {
      // What is being read of the reply (a window she opened by a press is
      // announced by it).
      const said = opening.parts.map((part) => part.text).join(" ");
      if (!generation || asksForClick(said)) speech.keep(opening, [line]);
      else speech.after(opening, [request]);
      return made([request]);
    }
    const own = left.filter((text) => weight(text) <= ASK_OWN_MAX);
    if (!own.length) {
      speech.say([line], 2);
      return made([request]);
    }
    const asks = !generation || own.some(asksForClick);
    // Should her sentence not be read, the request is said by itself.
    const item = speech.say(asks ? own : [...own, request], 2);
    speech.keep(item, [request]);
    return asks ? made(own, item) : made([request]);
  }

  /** After a noise: what waits for the person was cut by it, and is said once
   * more. */
  function sayAgain(noises: Utterance[]) {
    const open = run?.confirming;
    if (pending) {
      const { id, text, repeated } = pending;
      if (repeated || !noises.some((u) => u.about === id)) return;
      pending.repeated = true;
      speech.say(cutSentences(text, true).pieces, 2);
    } else if (open && !open.repeated && !open.acted) {
      open.repeated = true;
      // (A sentence whose sound could not be had is not tried again: the
      // request stands for it, also should the repeat itself fail.)
      const words = open.own?.lost ? [open.request] : open.words;
      speech.keep(speech.say(words, 2), [open.request]);
    }
  }

  // ---- turns ------------------------------------------------------------------

  function interrupt(why: Why) {
    speech.clear();
    const turn = run;
    if (!turn) return;
    run = null;
    turn.why = why;
    turn.abort.abort();
    if (turn.stepID) backend.cancel(turn.stepID);
    closeStream(turn);
    pending?.settle({ kind: "aborted" });
  }

  /** A turn that broke between a tool call and its result must not leave the
   * history one the Go side refuses for ever. */
  function answerOpenCalls() {
    const newest = history[history.length - 1];
    if (newest?.role !== "assistant") return;
    const uses = toolUses(newest.blocks);
    if (uses.length)
      history.push({
        role: "tool",
        results: uses.map((use) => ({ id: use.id, content: NOT_RUN.end })),
      });
  }

  /** text: the person's new message; null goes on with the history as it is.
   * byItself: nobody asked for it, so the limits go on counting. */
  function start(text: string | null, byItself = false) {
    if (!byItself) count = { steps: 0, seen: new Map(), asked: new Map() };
    const turn: Run = {
      count,
      abort: new AbortController(),
      why: "end",
      phase: "thinking",
      stepID: "",
      streamID: "",
      unanswered: true,
    };
    run = turn;
    paused = held = false;
    steps = count.steps;
    speechError = "";
    speech.begin();
    const before = last;
    const born = generation;
    last = loop(turn, before, text, born).catch((error) => {
      if (born !== generation) return;
      answerOpenCalls();
      const failed = run === turn;
      if (failed) run = null;
      note(errorWords(error), "error");
      if (failed) sayLine("problem");
    });
    emit();
  }

  async function loop(
    turn: Run,
    before: Promise<void>,
    text: string | null,
    born: number,
  ) {
    await before;
    if (born !== generation) return;
    if (text !== null) history.push({ role: "user", text });
    const signal = turn.abort.signal;
    const { count } = turn;
    while (!signal.aborted) {
      const newest = history[history.length - 1];
      if (!newest || newest.role === "assistant") break;
      if (count.steps >= ASSIST_LIMITS.steps) {
        run = null;
        paused = true;
        note(t("assistSession.note.maxSteps"));
        // She stopped by herself: the person may not be looking.
        sayLine("stopped");
        return;
      }
      history = trimTurns(history);
      steps = ++count.steps;
      turn.phase = "thinking";
      emit();
      const opening = turn.unanswered;
      const heard: Reading = { opening: opening ? "" : null };
      const reply = await step(turn, heard);
      if (!reply) break;
      // (A reply of tool calls only leaves the opening to the next one.)
      if ((reply.text ?? "").trim()) turn.unanswered = false;
      // The model has what that step told it.
      world.heard?.();
      const blocks = reply.blocks ?? [];
      // An empty reply after tool results is the end of the turn; it is not
      // part of the history.
      if (blocks.length) history.push({ role: "assistant", blocks });
      setReply(turn, reply.text ?? "");
      const uses = toolUses(blocks);
      const words = reply.text ?? "";
      const cards = uses.flatMap((use) =>
        use.name === "request_generation" && typeof use.input.card === "string"
          ? [use.input.card]
          : [],
      );
      const lead: Lead = { ...readReply(heard, opening, words, uses), cards };
      if (!uses.length) {
        if (reply.stopReason === "max_tokens")
          note(t("assistSession.note.maxTokens"));
        // A model often says how it went with its last call, and then nothing.
        if (!words.trim()) sayResult(count);
        break;
      }
      // A reply that asks again after a refusal speaks of the repair. So what
      // the first one said of a card's generation is kept for its window.
      if (lead.told || lead.ask.length) {
        const mine = lead.told ? [] : lead.ask;
        for (const card of cards)
          if (!count.asked.has(card)) count.asked.set(card, mine);
      }
      // (The words of a reply that asks for a generation are about the click:
      // over once it is made.)
      if (words.trim())
        count.result = asksToGenerate(uses)
          ? undefined
          : { text: words, item: lead.told };
      const results: AssistToolResult[] = [];
      let repeated = false;
      for (const use of uses) {
        const call: AssistCall =
          reply.calls?.find((c) => c.id === use.id) ?? use;
        if (signal.aborted || repeated) {
          results.push({
            id: use.id,
            content: repeated ? NOT_RUN_REPEAT : NOT_RUN[turn.why],
          });
          continue;
        }
        // A wait that waited for what is being made.
        let slept = false;
        const result = await runCall(turn, call, born, {
          lead,
          said: words.trim().length > 0,
          slept: () => (slept = true),
        });
        if (born !== generation) return;
        results.push(result);
        // Waiting for a generation and pointing change nothing by their nature;
        // the limit of steps still bounds them.
        if (signal.aborted || slept || call.name === "point_at") continue;
        const key = `${call.name} ${sameForm(call.input)} ${result.content} ${world.signature()}`;
        const times = (count.seen.get(key) ?? 0) + 1;
        count.seen.set(key, times);
        repeated = times >= ASSIST_LIMITS.repeats;
      }
      history.push({ role: "tool", results });
      if (repeated && !signal.aborted) {
        note(t("assistSession.note.repeat"));
        sayLine("stopped");
        break;
      }
    }
    // An interrupted turn has already been let go.
    if (run === turn) {
      run = null;
      emit();
    }
  }

  /** One request to the language model; null when it was stopped or failed. It
   * is never sent again by itself: the Go side already does the one retry. A
   * failure pauses the turn, so that 继续 sends the same history once more. */
  async function step(turn: Run, heard: Reading): Promise<AssistReply | null> {
    const signal = turn.abort.signal;
    const id = newID();
    turn.stepID = id;
    const delta = (piece: string) => {
      if (signal.aborted || turn.stepID !== id || !piece) return;
      const item = items.find((i) => i.id === turn.streamID);
      if (item?.kind === "assistant")
        update(item.id, { text: item.text + piece });
      else {
        turn.streamID = nextID();
        push(
          { kind: "assistant", text: piece, streaming: true },
          turn.streamID,
        );
      }
      if (heard.opening === null) return;
      // The opening is read while the rest of the reply still arrives.
      heard.opening += piece;
      const sentence = headline(heard.opening, false);
      if (!sentence.length) return;
      heard.opening = null;
      // One that asks for the click waits for the whole reply: that may ask
      // for a generation that is refused, and then there is no window.
      if (!sentence.some(asksForClick)) heard.item = speech.say(sentence, 1);
    };
    try {
      const reply = await unlessAborted(
        backend.step(
          {
            requestID: id,
            canvasID: deps.canvasID,
            turns: history.slice(),
            observation: world.observe().slice(0, ASSIST_LIMITS.observation),
          },
          delta,
        ),
        signal,
      );
      return reply === ABORTED || signal.aborted ? null : reply;
    } catch (error) {
      if (!signal.aborted) {
        atOnce(() => {
          closeStream(turn);
          // (As one change: it is never "ready" on the way to paused.)
          if (run === turn) run = null;
          paused = true;
          note(errorWords(error), "error");
        });
        sayLine("problem");
      }
      return null;
    } finally {
      turn.stepID = "";
    }
  }

  // ---- tools ------------------------------------------------------------------

  function result(
    call: AssistCall,
    content: string,
    image?: string,
  ): AssistToolResult {
    const out = {
      id: call.id,
      content: clampRunes(content, TOOL_RESULT_RUNES),
    };
    return image ? { ...out, image } : out;
  }

  const wrong = (call: AssistCall, error: string) =>
    result(call, JSON.stringify({ ok: false, error }));

  function toolLabel(name: string): string {
    if (!(ASSIST_TOOLS as readonly string[]).includes(name))
      return t("assistSession.tool.other");
    const tool = name as AssistToolName;
    return tool === "wait"
      ? t("assistSession.tool.waitPlain")
      : t(`assistSession.tool.${tool}`);
  }

  /** of: the reply that made the call. lead: what it leaves for it; said: it
   * has words for the person. slept() is called by a wait that waits. */
  async function runCall(
    turn: Run,
    call: AssistCall,
    born: number,
    of: { lead: Lead; said: boolean; slept(): void },
  ): Promise<AssistToolResult> {
    const { lead, said } = of;
    if (call.name === "ask_user") return askUser(turn, call, lead);
    if (call.name === "wait") return waitTool(turn, call, of.slept);
    turn.phase = "acting";
    const signal = turn.abort.signal;
    const itemID = push({
      kind: "action",
      tool: call.name,
      label: toolLabel(call.name),
      state: "running",
    });
    const show = (outcome: AssistOutcome) => {
      if (born !== generation) return;
      update(itemID, {
        ...(outcome.label ? { label: outcome.label } : {}),
        // What did not work because the turn was ended is not a failure.
        state: outcome.refused
          ? "refused"
          : outcome.ok
            ? "done"
            : signal.aborted
              ? "stopped"
              : "failed",
        ...(outcome.plain ? { plain: true } : {}),
        cards: outcome.cards,
      });
    };
    let returned = false;
    let waited = false;
    // What of her words was left for the window of this call.
    let left: string[] = [];
    const waiting = (on: boolean) => {
      // (A call of an ended turn may still say it: the new turn is left be.)
      if (returned || run !== turn || !!turn.confirming === on) return;
      if (on) {
        waited = true;
        // A generation reads what was first said of its own card.
        const kept =
          call.name === "request_generation" &&
          !lead.told &&
          typeof call.input.card === "string"
            ? turn.count.asked.get(call.input.card)
            : undefined;
        left = kept ?? lead.ask;
        turn.confirming = askForClick(call.name, lead, left);
      } else {
        turn.confirming = undefined;
        // What asked for the click is stale once the click was made.
        speech.clear();
      }
      emit();
    };
    const acting = Promise.resolve()
      .then(() =>
        world.run(call, {
          signal,
          approve: (question) => approve(turn, question, lead),
          waiting,
          said,
        }),
      )
      .catch(
        (error): AssistOutcome => ({
          ok: false,
          content: JSON.stringify({ ok: false, error: errorWords(error) }),
          label: "",
        }),
      );
    const outcome = await unlessAborted(acting, signal, graceMs);
    returned = true;
    turn.confirming = undefined;
    // A call that opened no window leaves the reading alone.
    if (waited) {
      if (!signal.aborted) speech.clear();
      // What was read at this window is read at no other, whichever reply asks
      // for the cards that hold it; and the other cards of this reply get the
      // fixed line, neither a repair nor the same sentence a second time.
      for (const [card, words] of turn.count.asked)
        if (words === left) turn.count.asked.set(card, []);
      for (const card of lead.cards) turn.count.asked.set(card, []);
      // What was said before their click is over: it asks for no other window
      // and is not read at the end.
      lead.told = undefined;
      lead.ask = [];
      turn.count.result = undefined;
      // (Another asking for this card is a new one.)
      if (call.name === "request_generation")
        turn.count.asked.delete(String(call.input.card));
    }
    if (outcome === ABORTED) {
      update(itemID, { state: "stopped" });
      void acting.then(show);
      return result(
        call,
        "interrupted while it was running; canvas_state shows what happened",
      );
    }
    show(outcome);
    return result(call, outcome.content, outcome.image);
  }

  /** Puts a question card in the panel and waits for the person. lead: what the
   * reply that asks leaves to be read; the question is read after what was told
   * of it, not over it. */
  async function question(
    turn: Run,
    purpose: "ask" | "approve",
    text: string,
    options: string[],
    lead: Lead,
  ): Promise<Answer> {
    if (turn.abort.signal.aborted) return { kind: "aborted" };
    const id = nextID();
    return new Promise<Answer>((resolve) => {
      pending = {
        id,
        purpose,
        text,
        repeated: false,
        options,
        settle(value) {
          pending = null;
          // What she said before this card, or with it, is older than the
          // person's answer (or their passing it by): none of it is read at a
          // later window or at the end of the turn. An answer to her question
          // may change what she makes, so what she says of a card after it is
          // said anew. A yes or no to a deletion changes no clip: what she
          // says next of a card she had asked for is about its repair, and
          // its window gets the plain request. So do the cards this reply
          // itself asks for.
          turn.count.result = undefined;
          if (purpose === "approve")
            for (const card of turn.count.asked.keys())
              turn.count.asked.set(card, []);
          else turn.count.asked.clear();
          for (const card of lead.cards) turn.count.asked.set(card, []);
          lead.told = undefined;
          lead.ask = [];
          const patch: Partial<Question> =
            value.kind === "answered"
              ? { state: "answered", answer: value.text }
              : { state: "dropped" };
          update(id, patch);
          resolve(value);
        },
      };
      push(
        { kind: "question", question: text, options, purpose, state: "open" },
        id,
      );
      speech.after(lead.told, cutSentences(text, true).pieces);
    });
  }

  async function approve(
    turn: Run,
    text: string,
    lead: Lead,
  ): Promise<boolean> {
    const options = [t("assistSession.allow"), t("assistSession.deny")];
    const answer = await question(turn, "approve", text, options, lead);
    return answer.kind === "answered" && answer.text === options[0];
  }

  async function askUser(
    turn: Run,
    call: AssistCall,
    lead: Lead,
  ): Promise<AssistToolResult> {
    const { question: asked, options } = call.input;
    if (typeof asked !== "string" || !asked.trim())
      return wrong(call, "question must be a text");
    const answer = await question(
      turn,
      "ask",
      clampRunes(asked.trim(), 300),
      (Array.isArray(options) ? options : [])
        .filter((o): o is string => typeof o === "string" && !!o.trim())
        .slice(0, 6)
        .map((o) => clampRunes(o.trim(), 60)),
      lead,
    );
    if (answer.kind === "answered") {
      // What she says to the answer is an opening again.
      turn.unanswered = true;
      return result(call, JSON.stringify({ answer: answer.text }));
    }
    return result(
      call,
      answer.kind === "skipped"
        ? "skipped"
        : NOT_RUN[turn.why].replace("not run", "not answered"),
    );
  }

  async function waitTool(
    turn: Run,
    call: AssistCall,
    slept: () => void,
  ): Promise<AssistToolResult> {
    const seconds = call.input.seconds;
    if (typeof seconds !== "number" || !(seconds >= 1 && seconds <= 20))
      return wrong(call, "seconds must be a number from 1 to 20");
    if (world.working && !world.working()) return result(call, NOT_WAITED);
    slept();
    const reason =
      typeof call.input.reason === "string" ? call.input.reason.trim() : "";
    turn.phase = "waiting";
    const id = push({
      kind: "action",
      tool: "wait",
      label: reason
        ? t("assistSession.tool.wait", { reason: clampRunes(reason, 100) })
        : toolLabel("wait"),
      state: "running",
    });
    await sleep(seconds * 1000, turn.abort.signal);
    // A wait cut short is stopped, as every other interrupted row is.
    update(id, { state: turn.abort.signal.aborted ? "stopped" : "done" });
    return result(
      call,
      turn.abort.signal.aborted
        ? `interrupted: ${NOT_RUN[turn.why].replace("not run: ", "")}`
        : JSON.stringify({ waited: seconds }),
    );
  }

  // ---- what the person does ---------------------------------------------------

  /** What is being said or written down no longer counts: its recognition is
   * stopped, so that nothing more of it is sent or billed. */
  function dropVoice() {
    voiceEpoch++;
    for (const u of utterances) if (!u.done) backend.cancel(u.id);
    utterances = [];
    speaking = false;
  }

  /** Something of the person's words has not been acted on yet. */
  const wordsOpen = () => speaking || utterances.length > 0;

  /** Words of the person, typed, spoken or a suggestion. about, at: the question
   * or the confirmation that was open when spoken words were begun. */
  function say(
    text: string,
    source: AssistSendSource,
    about?: string,
    at?: Confirmation,
  ) {
    if (disposed) return;
    const value = text.trim();
    if (!value) return;
    const show = () =>
      push({
        kind: "user",
        text: value,
        ...(source === "spoken" ? { spoken: true } : {}),
      });
    // What is typed or clicked wins over what is still being written down.
    const overrule = () => {
      if (source !== "spoken") dropVoice();
    };
    const command = source === "suggestion" ? null : localCommand(value);
    if (command === "stop" || command === "pause") {
      // Also with nothing running: it silences what is being read.
      show();
      if (command === "stop") stop();
      else pause();
      return;
    }
    // A spoken yes is no click: her window stays where their hand is going. One
    // begun at a window was for that window, also when their click was quicker
    // than the words were written down: it starts nothing.
    const open = pending ? undefined : run?.confirming;
    if (source === "spoken" && (at || open) && isYes(value)) {
      show();
      if (open && (!at || at === open) && !open.nudged && !open.acted) {
        open.nudged = true;
        const line = t("assistSession.say.click");
        note(line);
        speech.say([line], 2);
      }
      return;
    }
    // Spoken words answer only the question they were spoken for, never one that
    // opened afterwards and that the person may not have seen.
    if (pending && (source !== "spoken" || pending.id === about)) {
      const approval = pending.purpose === "approve";
      const chosen = approval
        ? pending.options.find((o) => plainWords(o) === plainWords(value))
        : value;
      // Anything else than yes or no to an approval is a new message.
      if (chosen !== undefined) {
        overrule();
        show();
        speech.clear();
        speech.begin();
        pending.settle({ kind: "answered", text: chosen });
        return;
      }
    }
    if (command === "resume" && (paused || held || run)) {
      overrule();
      show();
      resume();
      return;
    }
    if (runeCount(value) > ASSIST_LIMITS.message) {
      note(
        t("assistSession.note.tooLong", { max: ASSIST_LIMITS.message }),
        "error",
      );
      return;
    }
    overrule();
    show();
    atOnce(() => {
      interrupt("message");
      start(value);
    });
  }

  /** With no turn to end, the words under way are still dropped. */
  function dropWords() {
    if (!wordsOpen()) return;
    dropVoice();
    emit();
  }

  function stop() {
    speech.clear();
    if (!run && !held && !paused) return dropWords();
    atOnce(() => {
      interrupt("stop");
      held = paused = false;
      dropVoice();
      note(t("assistSession.note.stopped"));
    });
  }

  function pause() {
    speech.clear();
    if (!run && !held) return dropWords();
    atOnce(() => {
      interrupt("pause");
      held = false;
      paused = true;
      dropVoice();
    });
  }

  function resume() {
    if (disposed || run || (!paused && !held)) return;
    speech.clear();
    start(null);
  }

  // ---- speech in --------------------------------------------------------------

  function micOff() {
    micRun++;
    mic = false;
    micLevel = 0;
    voice?.mute();
    if (!wordsOpen()) return emit();
    atOnce(() => {
      dropVoice();
      // A turn that waited for these words does not go on without them: the
      // person may have said not to. They decide.
      if (held) {
        held = false;
        paused = true;
      }
      note(t("assistSession.note.micOff"));
    });
  }

  function micFailed(message: string) {
    micOff();
    speechFailed(message);
  }

  /** All that was said is written down: act on it. */
  function heard() {
    if (speaking || utterances.some((u) => !u.done)) return emit();
    const all = utterances;
    utterances = [];
    // A cough or a breath is nothing said. An "um" is no message either, but it
    // answers a question that was open when it began (not a yes or no, which it
    // cannot be).
    const said = all.filter(
      (u) =>
        u.text &&
        !isNoise(u.text) &&
        (!isFiller(u.text) ||
          (pending?.purpose === "ask" && u.about === pending.id)),
    );
    const text = said.map((u) => u.text).join(" ");
    const failed = all.find((u) => u.failed)?.failed;
    if (text) {
      // One answer only when all of it was said to the same question.
      const about = said.every((u) => u.about === said[0].about)
        ? said[0].about
        : undefined;
      // For a window only when all of it was begun at one.
      const at = said.every((u) => u.confirming)
        ? said[said.length - 1].confirming
        : undefined;
      say(clampRunes(text, ASSIST_LIMITS.message), "spoken", about, at);
      // (A yes at her window starts nothing.)
      if (held) goOn(!!failed);
      // A new turn clears the line: say again that part of the words was lost.
      if (failed) speechFailed(failed);
      return;
    }
    // Only a noise: what it cut that waits for the person is said again.
    if (!failed) sayAgain(all);
    if (held) return goOn(!!failed);
    emit();
  }

  /** A turn that stopped as the person began to speak, when nothing they said
   * ends it: it goes on by itself. Not when something they said could not be
   * written down: better they decide. */
  function goOn(lost: boolean) {
    if (!lost) return start(null, true);
    held = false;
    paused = true;
    emit();
  }

  function listenHandlers(mine: number) {
    const current = () => mine === micRun && !disposed;
    return {
      onStart() {
        if (!current()) return;
        speaking = true;
        speakingEpoch = voiceEpoch;
        speakingAbout = pending?.id;
        speakingConfirming = pending ? undefined : run?.confirming;
        speech.clear();
        // An open question or confirmation waits for the person; anything else
        // stops.
        if (run && !pending && !run.confirming) {
          interrupt("voice");
          held = true;
        }
        emit();
      },
      onUtterance(wav: string) {
        if (!current()) return;
        speaking = false;
        if (speakingEpoch !== voiceEpoch) return emit();
        const utterance: Utterance = {
          id: newID(),
          about: speakingAbout,
          confirming: speakingConfirming,
          done: false,
          text: "",
          failed: "",
        };
        const epoch = voiceEpoch;
        utterances.push(utterance);
        emit();
        void backend
          .transcribe(utterance.id, wav)
          .then(
            (text) => {
              utterance.text = text.trim();
            },
            (error) => {
              utterance.failed = errorWords(error);
            },
          )
          .then(() => {
            utterance.done = true;
            if (epoch !== voiceEpoch) return;
            if (utterance.failed) speechFailed(utterance.failed);
            heard();
          });
      },
      onLevel(level: number) {
        // In tenths, so that the panel is not redrawn a hundred times a second.
        const tenth = Math.round(level * 10) / 10;
        if (!current() || tenth === micLevel) return;
        micLevel = tenth;
        emit();
      },
      onError(message: string) {
        if (current()) micFailed(message);
      },
    };
  }

  const offTakeover = world.onTakeover(() => {
    if (!run && !held) return;
    pause();
    note(t("assistSession.note.takeover"));
  });
  // What is being said was true before their act: it stops. Nothing else does.
  const offAct = world.onAct(() => {
    if (run?.confirming) run.confirming.acted = true;
    speech.clear();
  });

  return {
    getState() {
      // The setting may have been loaded or changed since the last change here.
      if (speakChoice === undefined && state.speak !== speakOn())
        state = { ...state, speak: speakOn() };
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    send(text, source = "typed") {
      if (source !== "spoken") voice?.unlock();
      say(text, source);
    },
    answer(questionID, text) {
      if (pending?.id !== questionID) return;
      voice?.unlock();
      speech.clear();
      speech.begin();
      // What is still being said or written down was meant for this question.
      dropVoice();
      const value = text.trim();
      if (pending.purpose === "approve") {
        // "yes" for a panel that draws its own two buttons.
        const yes = value === pending.options[0] || value === "yes";
        pending.settle({
          kind: "answered",
          text: pending.options[yes ? 0 : 1],
        });
      } else if (value)
        pending.settle({
          kind: "answered",
          text: clampRunes(value, ASSIST_LIMITS.message),
        });
      else pending.settle({ kind: "skipped" });
    },
    personTyping() {
      speech.clear();
    },
    stop,
    pause() {
      pause();
    },
    resume,
    reset() {
      if (disposed) return;
      generation++;
      atOnce(() => {
        interrupt("end");
        dropVoice();
        history = [];
        items = [];
        last = Promise.resolve();
        paused = held = false;
        steps = 0;
        speechError = "";
      });
    },
    restore(kept) {
      if (disposed) return;
      generation++;
      atOnce(() => {
        interrupt("end");
        dropVoice();
        // Ids of this session's own: what comes next must not meet one of them.
        items = kept.map((item) => ({ ...item, id: nextID() }) as AssistItem);
        history = wordsOf(items);
        last = Promise.resolve();
        paused = held = false;
        steps = 0;
        speechError = "";
      });
    },
    async setMic(on) {
      if (disposed || !voice || on === mic) return;
      if (!on) return micOff();
      voice.unlock();
      mic = true;
      const mine = ++micRun;
      speechError = "";
      emit();
      try {
        await voice.listen(listenHandlers(mine));
      } catch (error) {
        if (mine === micRun) micFailed(errorWords(error));
      }
    },
    setSpeak(on) {
      speakChoice = on;
      speechError = "";
      if (on) {
        voice?.unlock();
        speech.begin();
      } else speech.clear();
      emit();
    },
    setPanelOpen(open) {
      panelOpen = open;
      if (!open) speech.clear();
    },
    dispose() {
      if (disposed) return;
      generation++;
      interrupt("end");
      disposed = true;
      offTakeover();
      offAct();
      micRun++;
      mic = false;
      dropVoice();
      held = paused = false;
      voice?.dispose();
      emit();
      listeners.clear();
    },
  };
}
