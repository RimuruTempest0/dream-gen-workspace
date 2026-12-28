// A scripted stand-in for the assistant's conversation (assist/contract.ts
// AssistSession) for desktop checks of the panel: page.evaluate(installFakeSession)
// puts it at window.__assistPanelQA.session, which a program built for QA reads
// when the canvas is drawn. The spec moves its state with window.__fake.set and
// .push and reads what the panel asked of it from window.__fake.calls.
//
// It runs inside the page, so it must not use anything from outside itself.
import type { AssistItem, AssistState } from "../src/assist/contract";

export type FakeWindow = {
  __assistPanelQA?: {
    session?: unknown;
    pointer?: any;
    /** What the pointer waits after a turn, shortened (assist/panelLogic.ts). */
    times?: { words?: number; dim?: number; home?: number };
  };
  __fake: {
    calls: unknown[][];
    state: AssistState;
    set(patch: Partial<AssistState>): void;
    push(...items: AssistItem[]): void;
  };
};

export function installFakeSession() {
  const w = window as unknown as FakeWindow;
  const listeners = new Set<() => void>();
  const calls: unknown[][] = [];
  let state: AssistState = {
    phase: "ready",
    items: [],
    busy: false,
    mic: false,
    micLevel: 0,
    transcribing: false,
    speak: true,
    speechError: "",
    reading: false,
    steps: 0,
    paused: false,
  };
  let n = 0;
  const set = (patch: Partial<AssistState>) => {
    // As the conversation says it: a phase carries its pause with it, unless the
    // patch says otherwise.
    const paused = patch.phase ? { paused: patch.phase === "paused" } : {};
    state = { ...state, ...paused, ...patch };
    w.__fake.state = state;
    listeners.forEach((l) => l());
  };
  const push = (...items: AssistItem[]) =>
    set({ items: [...state.items, ...items] });
  w.__fake = { calls, state, set, push };
  w.__assistPanelQA = {
    session: {
      getState: () => state,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      send(text: string, source: string) {
        calls.push(["send", text, source]);
        push({ kind: "user", id: `sent${n++}`, text });
      },
      answer(questionID: string, text: string) {
        calls.push(["answer", questionID, text]);
        set({
          items: state.items.map((i) =>
            i.kind === "question" && i.id === questionID
              ? { ...i, state: "answered", answer: text }
              : i,
          ),
        });
      },
      personTyping() {
        calls.push(["personTyping"]);
      },
      stop() {
        calls.push(["stop"]);
        set({ phase: "ready", busy: false });
      },
      pause() {
        calls.push(["pause"]);
        set({ phase: "paused", busy: false });
      },
      resume() {
        calls.push(["resume"]);
        set({ phase: "thinking", busy: true });
      },
      reset() {
        calls.push(["reset"]);
        set({ items: [], phase: "ready", busy: false });
      },
      restore(kept: AssistItem[]) {
        calls.push(["restore", kept.length]);
        set({
          items: kept.map((item) => ({ ...item, id: `kept${n++}` })),
          phase: "ready",
          busy: false,
        });
      },
      async setMic(on: boolean) {
        calls.push(["setMic", on]);
        set({
          mic: on,
          micLevel: on ? 0.7 : 0,
          phase: on ? "listening" : "ready",
        });
      },
      setPanelOpen() {},
      setSpeak(on: boolean) {
        calls.push(["setSpeak", on]);
        set({ speak: on });
      },
      dispose() {
        calls.push(["dispose"]);
      },
    },
  };
}
