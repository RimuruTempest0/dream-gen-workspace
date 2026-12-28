// The AssistBackend of the desktop program: the Go bindings of app_assist.go and
// the assist:delta event, which carries a reply's text while it is written.
// api.ts is not imported (it would bring the text tables, which the pure tests
// cannot load); its Window type is the program's.
import type { ChatStore, ChatSummary } from "./chats";
import type {
  AssistBackend,
  AssistReply,
  AssistSound,
  AssistStepInput,
} from "./contract";

export { newRequestID } from "./turns";

export const DELTA_EVENT = "assist:delta";

type Delta = { requestID?: string; text?: string };

export type AssistBindings = {
  call<T>(name: string, ...args: unknown[]): Promise<T>;
  /** Wails' EventsOn: gives back the function that stops listening. */
  on(event: string, listener: (data: Delta) => void): (() => void) | void;
};

const wails: AssistBindings = {
  async call<T>(name: string, ...args: unknown[]) {
    const fn = window.go?.main?.App?.[name];
    if (!fn) throw new Error(`no binding ${name}`);
    return (await fn(...args)) as T;
  },
  on: (event, listener) => window.runtime?.EventsOn(event, listener),
};

// Every report of what waits carries a rising number, as the save jobs' do
// (useCanvasSaver.ts): the calls can reach the program out of order.
let seq = 0;

/** 历史对话 in the program's data (app_assist.go, internal/core/assist_chat.go). */
export function createChatStore(bindings: AssistBindings = wails): ChatStore {
  return {
    pending(on) {
      seq = Math.max(seq + 1, Date.now());
      void bindings.call("SetAssistChatPending", on, seq).catch(() => {});
    },
    list: async (canvasID) =>
      (await bindings.call<ChatSummary[] | null>("AssistChats", canvasID)) ??
      [],
    load: async (canvasID, id) =>
      (await bindings.call<{ items: string }>("AssistChat", canvasID, id))
        .items,
    save: (chat) => bindings.call<ChatSummary>("SaveAssistChat", chat),
    remove: (canvasID, id) =>
      bindings.call<void>("DeleteAssistChat", canvasID, id),
  };
}

export function createAssistBackend(
  bindings: AssistBindings = wails,
): AssistBackend {
  // The steps in flight by request id: a piece of text for any other one (a
  // finished or stopped step, another page's) is dropped.
  const open = new Map<string, (text: string) => void>();
  return {
    async step(input: AssistStepInput, onDelta) {
      const id = input.requestID;
      open.set(id, onDelta);
      const off = bindings.on(DELTA_EVENT, (data) => {
        if (data?.requestID === id && data.text) open.get(id)?.(data.text);
      });
      try {
        const reply = await bindings.call<AssistReply>("AssistStep", input);
        return {
          ...reply,
          blocks: reply.blocks ?? [],
          calls: reply.calls ?? [],
        };
      } finally {
        open.delete(id);
        off?.();
      }
    },
    cancel(requestID) {
      open.delete(requestID);
      // Nothing to tell the person when stopping fails: the answer is dropped.
      void bindings.call("CancelAssist", requestID).catch(() => {});
    },
    speak: (requestID, text, voice) =>
      bindings.call<AssistSound>("AssistSpeak", requestID, text, voice),
    transcribe: (requestID, wav) =>
      bindings.call<string>("AssistTranscribe", requestID, wav),
  };
}
