// The 协作助手 of one opened canvas (0.9.18): the world over the page, the voice,
// the Go side and the conversation between them. Made once per canvas, disposed
// when the page goes (a disposed session or voice is never used again, also not
// in React's double run of effects). Desktop QA may hand in a scripted
// conversation (useAssist): then nothing real is made.
import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { t, type MessageKey } from "../i18n";
import type { AssistPointer } from "./AssistPointer";
import { createAssistBackend, createChatStore } from "./backend";
import { createChatKeeper, type ChatKeeper } from "./chats";
import type {
  AssistBackend,
  AssistSession,
  AssistSettings,
  AssistText,
  AssistWorld,
} from "./contract";
import type { AssistPage } from "./page";
import { createAssistSession } from "./session";
import { ASSIST_SETTINGS_KEY } from "./useAssist";
import { createVoice } from "./voice";
import { createWorld } from "./world";

/** What holds until the settings have arrived. */
const NOT_YET: AssistSettings = {
  available: false,
  blocked: "",
  lines: [],
  lineID: "",
  speech: "unknown",
  voice: "",
  speak: false,
  consent: false,
  sees: false,
};

const words: AssistText = (key, params) => t(key as MessageKey, params);

/** The Go side, telling the world which turns each step sends, and the page
 * when it may have learnt whether the line has speech. */
function telling(
  backend: AssistBackend,
  world: AssistWorld,
  learnt: () => void,
): AssistBackend {
  return {
    step: (input, onDelta) => {
      world.sending?.(input.turns);
      return backend.step(input, onDelta);
    },
    cancel: (id) => backend.cancel(id),
    speak: (id, text, voice) => backend.speak(id, text, voice).finally(learnt),
    transcribe: (id, wav) => backend.transcribe(id, wav).finally(learnt),
  };
}

export function useAssistSession({
  canvasID,
  page,
  pointer,
  scripted,
  refresh,
}: {
  canvasID: string;
  page: AssistPage;
  /** The drawn pointer, which is made after the first render. */
  pointer: MutableRefObject<AssistPointer | null>;
  /** Desktop QA's own conversation; it takes the real one's place. */
  scripted: AssistSession | null;
  /** Reads the assistant's settings again. */
  refresh: () => void;
}): AssistSession | null {
  const qc = useQueryClient();
  const [session, setSession] = useState<AssistSession | null>(null);
  // One world for as long as the canvas is open: it holds the refs.
  const [world] = useState(() =>
    createWorld({ page, pointer: () => pointer.current, t: words }),
  );
  const learnt = useRef(refresh);
  learnt.current = refresh;
  const faked = !!scripted;
  useEffect(() => {
    if (faked) return;
    const made = createAssistSession({
      canvasID,
      backend: telling(createAssistBackend(), world, () => learnt.current()),
      world,
      voice: createVoice({ t: words }),
      t: words,
      settings: () =>
        qc.getQueryData<AssistSettings>(ASSIST_SETTINGS_KEY) ?? NOT_YET,
    });
    // Another conversation has not read what this one read.
    const { reset, restore } = made;
    made.reset = () => {
      world.forget?.();
      reset();
    };
    made.restore = (items) => {
      world.forget?.();
      restore(items);
    };
    setSession(made);
    return () => {
      made.dispose();
      setSession(null);
    };
  }, [canvasID, world, qc, faked]);
  return scripted ?? session;
}

/** 历史对话 of a canvas: what its conversation shows is written down while the
 * canvas is open (the panel shown or not), and the panel lists and reopens what
 * was kept. */
export function useAssistChats(
  canvasID: string,
  session: AssistSession | null,
): ChatKeeper | null {
  const [keeper, setKeeper] = useState<ChatKeeper | null>(null);
  useEffect(() => {
    if (!session) return;
    const made = createChatKeeper({
      canvasID,
      session,
      store: createChatStore(),
    });
    setKeeper(made);
    return () => {
      made.dispose();
      setKeeper(null);
    };
  }, [canvasID, session]);
  return keeper;
}
