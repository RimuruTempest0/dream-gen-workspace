// The assistant on the canvas (0.9.18): the types its parts agree on. No code
// that touches a window, a page or the text tables may live here, so the pure
// unit tests can import it.
//
//   backend  Go: one language model step at a time, speech in and out
//   session  the conversation loop and its state (assist/session.ts)
//   world    what the assistant can see and do on the canvas page (the page
//            implements it; every act is shown with the assistant's own pointer)
//   panel    draws the session's state
//
// The spec is .scratch/canvas-0.9.18/spec.md.

/** The tools the language model may call. The Go side declares the same list
 * (AssistToolNames); a test compares the two. */
export const ASSIST_TOOLS = [
  "add_card",
  "write_text",
  "read_text",
  "set_options",
  "connect",
  "disconnect",
  "move_cards",
  "arrange",
  "point_at",
  "delete_cards",
  "request_generation",
  "press",
  "type_text",
  "press_key",
  "look_at_image",
  "look_at_video",
  "ask_user",
  "wait",
] as const;
export type AssistToolName = (typeof ASSIST_TOOLS)[number];

/** The session answers these two itself; every other tool goes to the world. */
export const SESSION_TOOLS: readonly AssistToolName[] = ["ask_user", "wait"];

export type AssistCall = {
  id: string;
  name: string;
  input: Record<string, unknown>;
};

export type AssistToolResult = {
  /** The id of the call this answers. */
  id: string;
  /** What the model reads: short JSON or a sentence. */
  content: string;
  /** A picture to show the model with the result: an asset of the library, or
   * one the program keeps in memory (AssistKeepPicture). */
  image?: string;
};

/** One turn of the conversation as the page keeps it. An assistant turn holds
 * the content blocks exactly as the model returned them (thinking and tool
 * calls included): they go back unchanged. */
export type AssistTurn =
  | { role: "user"; text: string }
  | { role: "assistant"; blocks: unknown[] }
  | { role: "tool"; results: AssistToolResult[] };

export type AssistStepInput = {
  /** Made by the page, new for every step; CancelAssist takes it. */
  requestID: string;
  canvasID: string;
  turns: AssistTurn[];
  /** The canvas as it is now, JSON text made by the world. Only the newest
   * one is sent; it is attached to the last turn. */
  observation: string;
};

export type AssistReply = {
  /** Empty (with no text and no calls) when the model ends its turn without a
   * word after tool results: the turn is finished, not failed. */
  blocks: unknown[];
  /** The text blocks joined: what the assistant says. */
  text: string;
  calls: AssistCall[];
  /** end_turn, tool_use, max_tokens… as the model gave it. */
  stopReason: string;
  inputTokens: number;
  outputTokens: number;
};

export type AssistLine = { id: string; name: string; model: string };

export type AssistSettings = {
  /** False: no usable language model, or the licence does not allow it;
   * blocked then says why, in the interface language. */
  available: boolean;
  blocked: string;
  /** The hosted edition: there is no assistant at all, and none of it shows. */
  hosted?: boolean;
  lines: AssistLine[];
  /** The language model the assistant uses ("" when none). */
  lineID: string;
  /** Whether that line's service has speech: not tried yet, works, or not there. */
  speech: "unknown" | "yes" | "no";
  /** "" (the service's default), "stella" or "tide". */
  voice: string;
  /** Read the assistant's words aloud. */
  speak: boolean;
  /** The person has read what is sent to the model and agreed. */
  consent: boolean;
  /** The language model the assistant uses takes pictures. */
  sees: boolean;
};

export type AssistSound = {
  /** A whole WAV file (16-bit PCM), base64. */
  wav: string;
  seconds: number;
};

/** The Go side as the session sees it. */
export interface AssistBackend {
  /** One request to the language model. When no HTTP answer arrives, the Go
   * side already sends it once more by itself (the one automatic retry of a
   * step), so the session never retries a failed step on its own. */
  step(
    input: AssistStepInput,
    onDelta: (text: string) => void,
  ): Promise<AssistReply>;
  /** Stops a step, a reading or a recognition by its request id. */
  cancel(requestID: string): void;
  speak(requestID: string, text: string, voice: string): Promise<AssistSound>;
  /** wav: base64 of a 16 kHz mono 16-bit WAV, at most 120 s. */
  transcribe(requestID: string, wav: string): Promise<string>;
}

export type AssistRunContext = {
  signal: AbortSignal;
  /** Asks the person in the panel (for example before cards are deleted).
   * Resolves false when they say no or the turn ends. */
  approve(question: string): Promise<boolean>;
  /** The call now waits for something only the person can do (a confirmation
   * of the app is open): true when the wait begins, false when it is over.
   * While it waits, a sound of the person does not end the turn. */
  waiting?(on: boolean): void;
  /** The reply that carries this call has words for the person. */
  said?: boolean;
};

export type AssistOutcome = {
  ok: boolean;
  /** What the model reads back. */
  content: string;
  /** What was done, in the interface language, for the row in the panel. */
  label: string;
  /** Cards this touched; the row offers to show them. */
  cards?: string[];
  image?: string;
  /** The act was not carried out because only the person may do it. */
  refused?: boolean;
  /** The label is a whole sentence about how it went (a request that was not
   * made): the row adds no word about its state. */
  plain?: boolean;
};

/** The canvas page as the session sees it. */
export interface AssistWorld {
  /** The canvas now, for the model (JSON text, bounded in size). */
  observe(): string;
  /** A reply to the step that carried the last observe() has arrived: what the
   * person did need not be told again. Until then observe() repeats it (a step
   * that was stopped or failed never reached the model). */
  heard?(): void;
  /** These turns are what the model is sent with the step that follows: what
   * only older ones held (a text written or read) it no longer has. */
  sending?(turns: readonly AssistTurn[]): void;
  /** A short fingerprint of what observe() would return, for noticing that
   * nothing changes. */
  signature(): string;
  /** Something on the canvas is being made: a generation, a split, the pictures
   * or clips of shots, a final video. wait is only for that. */
  working?(): boolean;
  /** Carries out one tool call, showing it with the assistant's pointer.
   * Never throws for something the model got wrong: that is an outcome with
   * ok false and the reason in content. */
  run(call: AssistCall, context: AssistRunContext): Promise<AssistOutcome>;
  /** The conversation is another one (新对话, one of 历史对话): it has read no
   * card, so what was read in the last one counts no more. */
  forget?(): void;
  /** The session tells the world what it is doing, for the pointer and frame. */
  setPhase(phase: AssistPhase): void;
  /** Called when the person takes over what the assistant is working on. */
  onTakeover(listener: () => void): () => void;
  /** Called whenever the person does something on the canvas (not in the
   * assistant's interface, and not by only looking around), during a turn or
   * not. */
  onAct(listener: () => void): () => void;
}

export type AssistPhase =
  | "ready"
  | "listening"
  | "thinking"
  | "acting"
  | "asking"
  | "waiting"
  | "paused";

export type AssistItem =
  | { kind: "user"; id: string; text: string; spoken?: boolean }
  | { kind: "assistant"; id: string; text: string; streaming?: boolean }
  | {
      kind: "action";
      id: string;
      tool: string;
      label: string;
      /** stopped: the person ended the turn while it ran. */
      state: "running" | "done" | "failed" | "refused" | "stopped";
      /** The label says how it went: no word about the state follows it. */
      plain?: boolean;
      cards?: string[];
    }
  | {
      kind: "question";
      id: string;
      question: string;
      options: string[];
      /** approve: a yes/no the assistant needs before it acts. */
      purpose: "ask" | "approve";
      state: "open" | "answered" | "dropped";
      answer?: string;
    }
  | { kind: "note"; id: string; text: string; tone: "info" | "error" };

export type AssistState = {
  phase: AssistPhase;
  items: AssistItem[];
  /** A turn is running (thinking, acting, asking or waiting). */
  busy: boolean;
  mic: boolean;
  /** 0..1, for the level bars. */
  micLevel: number;
  transcribing: boolean;
  speak: boolean;
  /** The last thing that went wrong with speech, in the interface language. */
  speechError: string;
  /** A sound of the assistant's words is playing. */
  reading: boolean;
  /** Steps taken in the turn that is running. */
  steps: number;
  /** The turn is paused and nothing runs: 继续 goes on with it. Apart from the
   * phase, which is "listening" while the person makes a sound meanwhile. */
  paused: boolean;
};

export type AssistSendSource = "typed" | "spoken" | "suggestion";

export interface AssistSession {
  getState(): AssistState;
  subscribe(listener: () => void): () => void;
  /** A new message from the person. While a turn runs it ends that turn's
   * current step and continues with the message. */
  send(text: string, source?: AssistSendSource): void;
  /** Answers an open question card. A question (purpose "ask"): any text, and
   * "" skips it. An approval (purpose "approve"): the card's first option (or
   * "yes") allows it, anything else declines. */
  answer(questionID: string, text: string): void;
  /** The person writes in the panel's box (every change, the start of an input
   * method, a paste): what is being read, and what still waits for its sound,
   * is stale. The turn goes on. */
  personTyping(): void;
  /** Ends the running turn; what was done stays. */
  stop(): void;
  pause(): void;
  /** Goes on with the paused turn after looking at the canvas again. */
  resume(): void;
  /** A new conversation: forgets the turns and the list. */
  reset(): void;
  /** Takes up a kept conversation (历史对话): the list as it was shown, and what
   * the person and the assistant said as the history to go on from. Ends what
   * runs, as reset() does. */
  restore(items: AssistItem[]): void;
  setMic(on: boolean): Promise<void>;
  setSpeak(on: boolean): void;
  /** Whether the panel is there. While it is closed nothing is read aloud (what
   * waits is dropped); the choice to read aloud stays as it is. */
  setPanelOpen(open: boolean): void;
  dispose(): void;
}

/** Microphone and loudspeaker as the session sees them (assist/voice.ts). */
export interface AssistVoice {
  /** Opens the microphone and cuts what is said into utterances. */
  listen(handlers: {
    /** The person started to speak. */
    onStart(): void;
    /** One utterance: base64 WAV, 16 kHz mono. */
    onUtterance(wav: string): void;
    onLevel(level: number): void;
    onError(message: string): void;
  }): Promise<void>;
  mute(): void;
  /** Plays a WAV; resolves when it has been played or was stopped. */
  play(sound: AssistSound, signal: AbortSignal): Promise<void>;
  /** Stops what is being played. */
  silence(): void;
  /** Must be called from a click or key press, so sound may play later. */
  unlock(): void;
  dispose(): void;
}

export type AssistText = (
  key: string,
  params?: Record<string, string | number>,
) => string;

export type AssistSessionDeps = {
  canvasID: string;
  backend: AssistBackend;
  world: AssistWorld;
  voice: AssistVoice | null;
  /** The interface language's text for a key of the assist text table. */
  t: AssistText;
  settings(): AssistSettings;
};

/** Limits of one turn. */
export const ASSIST_LIMITS = {
  /** Model steps after one message of the person before the assistant stops
   * and says so. */
  steps: 16,
  /** Turns kept and sent; older ones are dropped whole. */
  turns: 40,
  /** Runes of one message of the person. */
  message: 2000,
  /** Runes of the observation. */
  observation: 24000,
  /** Runes read aloud in one request. */
  speech: 500,
  /** The same call with the same outcome this many times ends the turn. */
  repeats: 3,
} as const;
