// A canvas page for the pure tests of the assistant's world (assist/page.ts),
// built on the canvas's own pure rules (links, caps, undo steps), with a pointer
// and a sleep the test can hold.
import type { CanvasCard, CanvasLink } from "../src/api";
import { judgeLink } from "../src/canvas/connect";
import { newGenCard, withOptions } from "../src/canvas/gen";
import type { View } from "../src/canvas/geometry";
import {
  amend,
  commit,
  startHistory,
  type Doc,
  type History,
} from "../src/canvas/history";
import {
  newScriptCard,
  removeCards,
  withDependents,
} from "../src/canvas/script";
import type {
  ActResult,
  AddRequest,
  AssistPage,
  CardActivity,
  ClipFrames,
  GenDecision,
  GenTurn,
  KeptPicture,
  PageControl,
  PageDialog,
  PersonAct,
  PersonInput,
  PressResult,
  WorldPointer,
} from "../src/assist/page";

export const image = (id: string, x = 0, y = 0): CanvasCard => ({
  id,
  kind: "image",
  assetID: `asset-${id}`,
  x,
  y,
  w: 200,
  h: 200,
});
export const script = (id: string, x = 0, y = 0, text = ""): CanvasCard => ({
  id,
  kind: "script",
  x,
  y,
  w: 380,
  h: 448,
  ...(text ? { text } : {}),
});
export const gen = (
  kind: "imagegen" | "videogen" | "audiogen",
  id: string,
  x = 0,
  y = 0,
  more: Record<string, unknown> = {},
): CanvasCard => ({ ...newGenCard(kind, id, { x, y }), ...more }) as CanvasCard;
export const link = (from: string, to: string, role = "input"): CanvasLink => ({
  id: `${from}>${to}`,
  from,
  to,
  role,
});

export const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
};

export const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};

export function fakePage(cards: CanvasCard[] = [], links: CanvasLink[] = []) {
  let history: History = startHistory({ cards, links });
  let session = "";
  let ids = 0;
  const newID = () => `new${++ids}`;
  const listeners = new Set<(input: PersonInput) => void>();
  const doc = () => history.present;
  const change = (next: Doc) => {
    session = "";
    history = commit(history, next);
  };
  const ok: ActResult = { ok: true };
  const no = (reason: string): ActResult => ({ ok: false, reason });

  const state = {
    name: "Canvas A",
    ratio: "9:16",
    view: { x: 0, y: 0, k: 1 } as View,
    area: { left: 100, top: 50, width: 1000, height: 700 },
    selected: new Set<string>(),
    inUse: new Set<string>(),
    touched: 0,
    activity: new Map<string, CardActivity>(),
    /** Pictures asked for from the toolbar are still being made. */
    generating: false,
    controls: [] as PageControl[],
    dialog: null as PageDialog | null,
    acts: [] as PersonAct[],
    /** Every act the world asked for, in order. */
    calls: [] as unknown[][],
    /** Set to have addCard's links, or an act, refused with these words. */
    refuse: {} as Record<string, string>,
    generation: null as null | ReturnType<typeof deferred<GenDecision>>,
    /** The plan of a generation is still being made: no window yet. */
    planning: false,
    /** The plan says the card is as it was for its newest request. */
    repeat: false,
    /** A confirmation of a generation is open. */
    window: false,
    /** The person has pressed 确认: the request is under way. */
    confirmed: false,
    /** What the world passed for the last request. */
    turn: null as null | GenTurn,
    press: { ok: true } as PressResult | Promise<PressResult>,
    /** The language model takes pictures. */
    sees: true,
    /** What a capture answers instead of the frames of a 10 s video. */
    frames: null as null | ClipFrames | Promise<ClipFrames>,
    /** The signal of the newest capture. */
    capture: null as null | AbortSignal,
    /** What keeping a picture answers instead of an id. */
    keeping: null as null | Promise<KeptPicture>,
    /** The canvas's video model needs a prompt form: an empty prompt is wrong. */
    videoForm: true,
    /** What the check says of a prompt that is not empty ("": it has the form);
     * an Error makes the check fail. */
    formAnswer: "" as string | Error,
  };
  const log = (...call: unknown[]) => state.calls.push(call);

  const page: AssistPage = {
    info: () => ({ name: state.name, ratio: state.ratio }),
    doc,
    view: () => state.view,
    area: () => state.area,
    selection: () => state.selected,
    inUse: () => state.inUse,
    lastTouch: () => state.touched,
    activity: (id) => state.activity.get(id) ?? { state: "idle" },
    generating: () => state.generating,
    checkVideoPrompt(prompt, pictures, seconds) {
      log("checkVideoPrompt", prompt, pictures, seconds);
      if (state.formAnswer instanceof Error)
        return Promise.reject(state.formAnswer);
      if (!state.videoForm) return Promise.resolve("");
      return Promise.resolve(
        prompt.trim() ? state.formAnswer : "The prompt is empty.",
      );
    },
    controls: () => state.controls,
    controlRect: (id) =>
      state.controls.some((c) => c.id === id)
        ? { left: 500, top: 700, width: 40, height: 40 }
        : null,
    dialog: () => state.dialog,
    takePersonActs: () => state.acts.splice(0),
    onPersonInput(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    sees: () => state.sees,
    captureClip(clipID, at, signal) {
      log("captureClip", clipID, at);
      state.capture = signal;
      return Promise.resolve(
        state.frames ?? {
          ok: true,
          data: "data:image/jpeg;base64,AAAA",
          times: at === undefined ? [1, 3.7, 6.3, 9] : [at],
          duration: 10,
        },
      );
    },
    keepPicture(data) {
      log("keepPicture", data);
      if (state.keeping) return state.keeping;
      return Promise.resolve(
        state.refuse.keep
          ? { ok: false, reason: state.refuse.keep }
          : { ok: true, id: "kept-1" },
      );
    },
    addCard(request: AddRequest) {
      log("addCard", request);
      if (state.refuse.addCard)
        return { ok: false, reason: state.refuse.addCard };
      const id = newID();
      const spot = { x: 40 * ids, y: 500 };
      let card: CanvasCard;
      if (request.kind === "script")
        card = {
          ...newScriptCard(id, spot),
          ...(request.text ? { text: request.text } : {}),
        };
      else if (request.kind === "group")
        card = {
          id,
          kind: "group",
          ...spot,
          w: 480,
          h: 360,
          ...(request.text ? { title: request.text } : {}),
        };
      else {
        card = gen(request.kind, id, spot.x, spot.y, {
          ...(request.text ? { prompt: request.text } : {}),
        });
        card = (request.options && withOptions(card, request.options)) || card;
      }
      let next: Doc = { ...doc(), cards: [...doc().cards, card] };
      const refused: { from: string; reason: string }[] = [];
      for (const from of request.links ?? []) {
        const v = judgeLink(next, from, id);
        if (v.ok)
          next = {
            ...next,
            links: [...next.links, link(v.from, v.to, v.role)],
          };
        else refused.push({ from, reason: `no: ${v.why}` });
      }
      change(next);
      return { ok: true, id, refused };
    },
    writeText(id, text, step) {
      log("writeText", id, text, step);
      if (state.refuse.writeText) return no(state.refuse.writeText);
      const next = {
        ...doc(),
        cards: doc().cards.map((c) =>
          c.id === id
            ? ({
                ...c,
                [c.kind === "script" ? "text" : "prompt"]: text,
              } as CanvasCard)
            : c,
        ),
      };
      if (session === step) history = amend(history, next);
      else {
        change(next);
        session = step;
      }
      return ok;
    },
    setOptions(id, patch) {
      log("setOptions", id, patch);
      const card = doc().cards.find((c) => c.id === id)!;
      const next = withOptions(card, patch);
      if (next)
        change({
          ...doc(),
          cards: doc().cards.map((c) => (c.id === id ? next : c)),
        });
      return ok;
    },
    link(from, to) {
      log("link", from, to);
      const v = judgeLink(doc(), from, to);
      if (!v.ok) return no(`no: ${v.why}`);
      change({ ...doc(), links: [...doc().links, link(v.from, v.to, v.role)] });
      return ok;
    },
    unlink(linkID) {
      log("unlink", linkID);
      change({ ...doc(), links: doc().links.filter((l) => l.id !== linkID) });
      return ok;
    },
    move(moves) {
      log("move", moves);
      change({
        ...doc(),
        cards: doc().cards.map((c) => {
          const m = moves.find((x) => x.id === c.id);
          return m ? { ...c, x: m.x, y: m.y } : c;
        }),
      });
      return ok;
    },
    arrange() {
      log("arrange");
      if (state.refuse.arrange) return no(state.refuse.arrange);
      change({
        ...doc(),
        cards: doc().cards.map((c, i) => ({ ...c, x: i * 500, y: 0 })),
      });
      return ok;
    },
    removalPlan(list) {
      return state.refuse.remove
        ? { ok: false, reason: state.refuse.remove }
        : {
            ok: true,
            ids: [...withDependents(doc().cards, new Set(list))],
          };
    },
    remove(list) {
      log("remove", list);
      change(removeCards(doc(), new Set(list)));
      return ok;
    },
    // As useGenCards.send and ui.tsx's confirm do it: the plan is asked about
    // before the window opens, and a signal takes back a window that the person
    // has not confirmed.
    requestGeneration(id, turn) {
      log("requestGeneration", id);
      state.turn = turn;
      const asked = deferred<GenDecision>();
      state.generation = asked;
      if (state.planning) return asked.promise;
      if (!turn.planned({ repeat: state.repeat })) {
        asked.resolve("unchanged");
        return asked.promise;
      }
      turn.opening();
      state.window = true;
      turn.signal.addEventListener("abort", () => {
        if (!state.window || state.confirmed) return;
        state.window = false;
        asked.resolve("withdrawn");
      });
      return asked.promise.finally(() => (state.window = false));
    },
    reveal(list) {
      log("reveal", list);
      const first = doc().cards.find((c) => c.id === list[0]);
      if (first) state.view = { x: 300 - first.x, y: 100 - first.y, k: 1 };
    },
    pressControl(id) {
      log("pressControl", id);
      return state.press;
    },
    typeInto(id, text) {
      log("typeInto", id, text);
      return ok;
    },
    pressKey(key) {
      log("pressKey", key);
      return state.press;
    },
  };
  return {
    page,
    state,
    doc,
    steps: () => history.past.length,
    /** The person changes the document themselves. */
    change,
    /** The person presses on something, or Escape. */
    input: (input: PersonInput) => {
      for (const listener of [...listeners]) listener(input);
    },
    listening: () => listeners.size,
    named: (name: string) => state.calls.filter((c) => c[0] === name),
  };
}

export function fakePointer() {
  const moves: { x: number; y: number; intent?: string }[] = [];
  const acts: string[] = [];
  const rings: unknown[] = [];
  const phases: string[] = [];
  const state = { hold: false, takeovers: 0 };
  const pointer: WorldPointer = {
    moveTo(x, y, intent) {
      moves.push({ x, y, intent });
      // Held: it never arrives.
      return state.hold ? new Promise<void>(() => {}) : Promise.resolve();
    },
    act: (kind) => void acts.push(kind),
    ring: (rect, label) => void rings.push(rect && { ...rect, label }),
    setPhase: (phase) => void phases.push(phase),
    takeover: () => void state.takeovers++,
  };
  return { pointer, state, moves, acts, rings, phases };
}

/** A sleep that ends at once, or when the test says, and counts what was asked. */
export function fakeSleep() {
  const asked: number[] = [];
  const waiting: (() => void)[] = [];
  const state = { hold: false };
  const sleep = (ms: number, signal: AbortSignal) => {
    asked.push(ms);
    if (!state.hold) return Promise.resolve();
    return new Promise<void>((resolve) => {
      waiting.push(resolve);
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
  };
  return { sleep, asked, state, wake: () => waiting.shift()?.() };
}

export const words = (key: string, params?: Record<string, string | number>) =>
  params ? `${key} ${JSON.stringify(params)}` : key;
