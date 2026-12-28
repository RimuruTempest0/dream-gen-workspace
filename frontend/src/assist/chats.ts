// 历史对话 (0.9.21): the conversation in the panel is written into the program's
// data as it grows, a canvas's kept conversations can be listed, and one of them
// taken up again. No React and no text tables here; the store is the Go side
// (backend.ts) or a test's own.
import type { AssistItem, AssistSession } from "./contract";
import { chatCount, chatTitle, keptItems } from "./kept";

export type ChatSummary = {
  id: string;
  title: string;
  /** Messages of the person and the assistant. */
  count: number;
  createdAt: string;
  updatedAt: string;
};

/** What is handed over to be kept. id "": a new conversation. */
export type ChatToKeep = {
  id: string;
  canvasID: string;
  title: string;
  count: number;
  /** The panel's list as JSON text. */
  items: string;
};

export interface ChatStore {
  /** The canvas's kept conversations, the one changed last first. */
  list(canvasID: string): Promise<ChatSummary[]>;
  /** The list of one of them, as JSON text. */
  load(canvasID: string, id: string): Promise<string>;
  save(chat: ChatToKeep): Promise<ChatSummary>;
  remove(canvasID: string, id: string): Promise<void>;
  /** Whether a conversation, of any canvas, still waits to be written: closing
   * the program waits while one does. */
  pending(on: boolean): void;
}

export type ChatKeeper = {
  /** The kept conversation the panel shows ("" while it is not kept yet). */
  current(): string;
  /** Told when current() changes. */
  subscribe(listener: () => void): () => void;
  /** What the canvas has kept, with what is in the panel now written first. */
  list(): Promise<ChatSummary[]>;
  /** Shows a kept conversation in the panel, to read or go on with. Resolves to
   * whether it did: not when it is there already, or was let go or overtaken. */
  open(id: string): Promise<boolean>;
  /** Lets go of an open() that is still being read: it shows nothing. */
  cancelOpen(): void;
  /** Forgets one. The one in the panel takes the panel's list with it. */
  remove(id: string): Promise<void>;
  /** Writes what waits, and stops. */
  dispose(): void;
};

// ---- what closing the program waits for (canvas_close.go) -----------------------

// Every keeper with something still to write, by the function that writes it:
// also one whose canvas has been left, until its write is done.
const unwritten = new Set<() => Promise<void>>();
let reported = false;

/** Writes everything that waits, of every canvas; resolves once each is written,
 * or could not be. */
export async function flushChats(): Promise<void> {
  await Promise.all([...unwritten].map((flush) => flush()));
}

/** A conversation while the panel has it: its id comes with the first save. */
type Talk = { id: string; gone?: boolean };

export function createChatKeeper({
  canvasID,
  session,
  store,
  delay = 1000,
  longest = 6000,
}: {
  canvasID: string;
  session: AssistSession;
  store: ChatStore;
  /** A change is written this long after the last one (ms)… */
  delay?: number;
  /** …and at the latest this long after the first that waits. */
  longest?: number;
}): ChatKeeper {
  let talk: Talk = { id: "" };
  let seen = session.getState().items;
  let waiting: { of: Talk; items: AssistItem[] } | null = null;
  let waitingSince = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // One write after another: the second of a new conversation needs the id the
  // first one was given.
  let writes: Promise<void> = Promise.resolve();
  // The session is being handed a kept list: that is no change to write.
  let quiet = false;
  let disposed = false;
  // Which open() was asked last: an earlier one that reads slower, one that
  // 新对话 overtook or one that was let go (cancelOpen) shows nothing.
  let asked = 0;
  const listeners = new Set<() => void>();
  const tell = () => {
    for (const listener of [...listeners]) listener();
  };

  // Writes handed to the store and not answered yet.
  let underWay = 0;

  /** Keeps this keeper's place among those with something to write. */
  function note() {
    if (underWay || (waiting && chatTitle(waiting.items))) unwritten.add(flush);
    else unwritten.delete(flush);
    const on = unwritten.size > 0;
    if (on === reported) return;
    reported = on;
    store.pending(on);
  }

  function write(of: Talk, items: AssistItem[]) {
    const title = chatTitle(items);
    // Nothing of the person yet: nothing to list it under.
    if (!title) return;
    underWay++;
    writes = writes.then(async () => {
      try {
        if (of.gone) return;
        const saved = await store.save({
          id: of.id,
          canvasID,
          title,
          count: chatCount(items),
          items: JSON.stringify(items),
        });
        if (!of.id) {
          of.id = saved.id;
          if (of === talk) tell();
        }
      } catch {
        // Not said: the conversation itself goes on, and its next change is
        // written again whole.
      } finally {
        underWay--;
        note();
      }
    });
    note();
  }

  function flush(): Promise<void> {
    clearTimeout(timer);
    timer = undefined;
    const due = waiting;
    waiting = null;
    if (due) write(due.of, due.items);
    note();
    return writes;
  }

  function changed() {
    const items = session.getState().items;
    if (items === seen) return;
    seen = items;
    if (quiet || disposed) return;
    if (!items.length) {
      // 新对话: what was said last is written, and the next is another one.
      asked++;
      void flush();
      talk = { id: "" };
      tell();
      return;
    }
    if (!waiting) waitingSince = Date.now();
    waiting = { of: talk, items };
    note();
    clearTimeout(timer);
    const left = longest - (Date.now() - waitingSince);
    timer = setTimeout(() => void flush(), Math.max(0, Math.min(delay, left)));
  }
  const off = session.subscribe(changed);
  // Said once as it begins: the program may still hold the report of a page that
  // was loaded again before its conversation was written.
  reported = unwritten.size > 0;
  store.pending(reported);

  return {
    current: () => talk.id,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async list() {
      await flush();
      return store.list(canvasID);
    },
    async open(id) {
      if (!id || id === talk.id) return false;
      const mine = ++asked;
      await flush();
      const items = keptItems(JSON.parse(await store.load(canvasID, id)));
      if (disposed || mine !== asked) return false;
      // A record nothing can be read from would empty the panel without a word.
      if (!items.length) throw new Error("");
      // What came while it was read belongs to the conversation that is left:
      // taken now, so that the next change cannot take its place.
      void flush();
      quiet = true;
      try {
        session.restore(items);
      } finally {
        quiet = false;
      }
      seen = session.getState().items;
      talk = { id };
      tell();
      return true;
    },
    cancelOpen() {
      asked++;
    },
    async remove(id) {
      if (!id) return;
      if (id !== talk.id) {
        // A write of it that still waits would bring it back.
        await flush();
        await store.remove(canvasID, id);
        return;
      }
      // Nothing of it is written any more, and the panel starts anew.
      const forgotten = talk;
      forgotten.gone = true;
      clearTimeout(timer);
      timer = undefined;
      waiting = null;
      note();
      try {
        await writes;
        await store.remove(canvasID, id);
      } catch (error) {
        // It is still there, and goes on being kept, with what came meanwhile.
        forgotten.gone = false;
        const items = session.getState().items;
        if (forgotten === talk) write(forgotten, items);
        throw error;
      }
      // (新对话 while it was being forgotten: the panel is another one by now.)
      if (forgotten !== talk) return;
      quiet = true;
      try {
        session.reset();
      } finally {
        quiet = false;
      }
      seen = session.getState().items;
      talk = { id: "" };
      tell();
    },
    dispose() {
      if (disposed) return;
      void flush();
      disposed = true;
      off();
      listeners.clear();
    },
  };
}
