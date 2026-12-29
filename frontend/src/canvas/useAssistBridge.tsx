// What the canvas page hands the 协作助手's world (0.9.18; assist/page.ts): the
// document as it is now, acts made through the page's own functions (each one an
// ordinary undo step, under the same rules as the person's own), the controls in
// sight, and what the person is doing. Nothing here changes the person's
// selection, focus, open editor, open menu or pointer mode, and nothing confirms
// anything for them.
import {
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  call,
  type CanvasCard,
  type CanvasGeneration,
  type ClipState,
  type FilmState,
  type ShotImageState,
} from "../api";
import { t } from "../i18n";
import { APP_CONFIRM, APP_CONFIRM_FAILED } from "../ui";
import { cardActivity } from "../assist/activity";
import {
  cardOfElement,
  createControls,
  dialogInfo,
  dialogOpen,
  isFillable,
  isOff,
  isPersonControl,
  isSecret,
  openPopups,
  openSurfaces,
  surfaceOf,
  surfaceOpen,
  topDialog,
} from "../assist/controls";
import type { AssistSettings } from "../assist/contract";
import type {
  ActResult,
  AddRequest,
  AddResult,
  AssistPage,
  ClipFrames,
  GenTurn,
  KeptPicture,
  PersonAct,
  PersonInput,
  PressResult,
  Verdict,
} from "../assist/page";
import { restPoint, showPlan } from "../assist/panelLogic";
import { commandKey, personActs } from "../assist/personLog";
import { typeOn } from "../assist/typing";
import { ASSIST_SETTINGS_KEY } from "../assist/useAssist";
import {
  addRefusal,
  emptyGroupAt,
  putGenCard,
  scriptSpotAt,
  type CanvasPoint,
} from "./addCard";
import { arrangeCards } from "./arrange";
import { clipFrameAt, clipSheet } from "./frame";
import {
  GEN_PROMPT_MAX,
  GEN_SIZE,
  MAX_GEN_CARDS,
  addInputs,
  cutPrompt,
  isGenCard,
  isGenKind,
  withOptions,
} from "./gen";
import { generationProblem, openSlots } from "./generate";
import {
  GAP,
  boundsOf,
  placeCards,
  type Rect,
  type Size,
  type View,
} from "./geometry";
import {
  GROUP_DEFAULT_SIZE,
  membersOfGroup,
  normalizeGroupTitle,
} from "./group";
import type { Doc, History } from "./history";
import { typing } from "./keyScope";
import {
  MAX_CARDS,
  MAX_SCRIPTS,
  SCRIPT_MAX,
  SCRIPT_SIZE,
  newScriptCard,
  removeCards,
  takenSpace,
  unlink,
  withDependents,
} from "./script";
import { judgeLink } from "./connect";
import type { ConnectApi } from "./useCanvasConnect";
import type { useGenCards } from "./useGenCards";
import { VIEW_MS } from "./useZoomGlide";

/** The page's own things, as the last render left them. */
export type AssistBridgeDeps = {
  root: RefObject<HTMLDivElement | null>;
  stage: RefObject<HTMLDivElement | null>;
  hist: MutableRefObject<History>;
  view: MutableRefObject<View>;
  /** size: the part of the stage in sight. */
  live: MutableRefObject<{ size: Size; selected: Set<string> }>;
  cardEls: MutableRefObject<Map<string, HTMLElement>>;
  editSession: MutableRefObject<string>;
  generations: MutableRefObject<CanvasGeneration[]>;
  /** Those of them that surely were never sent. */
  unsentGenerations: string[];
  connect: MutableRefObject<ConnectApi | null>;
  /** The document as drawn: a change to it is when the person's acts are read. */
  doc: Doc;
  canvasID: string;
  name: string;
  ratio: string;
  /** The card edited in place ("" none). */
  editing: string;
  genCards: ReturnType<typeof useGenCards>;
  images: Map<string, ShotImageState>;
  clips: Map<string, ClipState>;
  films: Map<string, FilmState>;
  splitting: (scriptID: string) => boolean;
  /** 一键做成视频 runs on this 文字稿. */
  autoGoing: (scriptID: string) => boolean;
  stepOf: (cardID: string) => string;
  /** The cards being dragged or resized now. */
  gestureCards: () => string[];
  apply: (h: History) => void;
  change: (next: Doc) => void;
  select: (next: Set<string>) => void;
  glideTo: (next: View, ms?: number) => void;
  glideBase: () => View;
  /** Why 整理画布 is off ("" when it is not). */
  arrangeBlocked: "" | "empty" | "editing" | "autopilot";
  /** Why these cards cannot be deleted now ("" when they can). */
  removalProblem: (ids: ReadonlySet<string>) => string;
  /** 从作品添加 with the selection left alone. */
  addWorks: () => void;
  /** The canvas asks it before each of its confirmations: true keeps one from
   * opening (an assistant's press was stopped, or the person is typing). */
  confirmHold: MutableRefObject<() => boolean>;
};

/** How long after the person touched something a change counts as theirs. */
const THEIRS_MS = 1500;
/** A field with the keyboard and a key this recent: the person is typing. */
const TYPING_MS = 4000;
/** How long an act that would take the keyboard waits for them to pause. */
const PAUSE_MS = 20_000;
/** How long a press may take to open its confirmation. */
const PRESS_MS = 8000;
/** However long the program goes on answering, a press's confirmation is not
 * waited for past this. */
const FLOW_MS = 60_000;
/** Time enough for a press to have taken the focus or the selection. */
const TAKEN_MS = 40;
/** How long a dialog that just opened may still give its button the focus. */
const ARM_MS = 1500;
/** A button or a choice of a list or menu. */
const CHOICES =
  "button, [role='button'], [role='menuitem'], [role='option'], .ant-select, .ant-select-item-option";
/** What the program answers that says nothing about a press. */
const UNRELATED = /Assist(Step|Speak|Transcribe|CheckVideoPrompt)|States-/;
/** The words the program may still be answering are quiet this long. */
const QUIET_TICKS = 5;
const GLIDE_CLASS = "is-assist-gliding";
const GLIDE_MS = 320;

const wait = (ms: number) =>
  new Promise<void>((done) => window.setTimeout(done, ms));
const no = (reason: string): { ok: false; reason: string } => ({
  ok: false,
  reason,
});
const ok: ActResult = { ok: true };

/** Calls to the program still waiting for their answer (speech and the polls
 * apart: they come and go by themselves). */
const calling = () =>
  Object.keys(
    (window as unknown as { wails?: { callbacks?: object } }).wails
      ?.callbacks ?? {},
  ).filter((id) => !UNRELATED.test(id));

/** The app confirmations open now. */
const confirmations = () =>
  [...document.querySelectorAll<HTMLElement>(".ant-modal-wrap")].filter(
    (w) => !!w.querySelector(".ant-modal-confirm") && dialogOpen(w),
  );

/** A window is fading away: its mask still covers what is behind it, so a
 * look now would miss those controls. */
const leaving = () => !!document.querySelector(".ant-modal[class*='-leave']");

/** A keydown as antd and the canvas's menu read one. */
function keydown(target: Element, key: "Escape" | "Enter") {
  const keyCode = key === "Escape" ? 27 : 13;
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      code: key,
      keyCode,
      which: keyCode,
      bubbles: true,
      cancelable: true,
    } as KeyboardEventInit),
  );
}

/** Beside a box, to its right, its top level with it. */
const beside = (box: Rect, size: Size): CanvasPoint => ({
  x: box.x + box.w + GAP * 3 + size.w / 2,
  y: box.y + size.h / 2,
});

// ---- looking at a video --------------------------------------------------------

async function captureClip(
  clipID: string,
  at: number | undefined,
  signal: AbortSignal,
): Promise<ClipFrames> {
  try {
    if (at === undefined)
      return { ok: true, ...(await clipSheet(clipID, signal)) };
    const { data, time, duration } = await clipFrameAt(clipID, at, signal);
    return { ok: true, data, times: [time], duration };
  } catch {
    return no(t("assistWorld.why.frames"));
  }
}

async function keepPicture(data: string): Promise<KeptPicture> {
  try {
    const id = await call<string>(
      "AssistKeepPicture",
      data.slice(data.indexOf(",") + 1),
    );
    return { ok: true, id };
  } catch (e) {
    return no(e instanceof Error ? e.message : String(e));
  }
}

function makePage(deps: () => AssistBridgeDeps, sees: () => boolean) {
  const controls = createControls(() => deps().root.current);
  const listeners = new Set<(input: PersonInput) => void>();
  // The last touch of the person (not in the assistant's panel), on Date.now's
  // clock, and whether a press is held.
  let touched = 0;
  let held = false;
  const acts: PersonAct[] = [];
  let seen = deps().hist.current;
  // The field the person last pressed or typed in, and when; the same in the
  // assistant's panel, which is no touch of the canvas.
  let theirField: Element | null = null;
  let theirFieldAt = 0;
  let panelField: Element | null = null;
  let panelFieldAt = 0;
  let composing = false;
  /** Every press and key of the person anywhere: a count to compare. */
  let inputs = 0;
  /** The windows and lists that the assistant's own presses opened and that
   * the person has not used since. All others are theirs. */
  const ours = new Set<HTMLElement>();
  /** The assistant's press whose confirmation may still be on its way. */
  let flight: {
    signal?: AbortSignal;
    at: number;
    /** It was held back because the person was typing. */
    typed: boolean;
  } | null = null;
  /** The person's own act that the program is still answering: the next
   * confirmation may be theirs. */
  let theirFlow: object | null = null;
  /** The confirmations asked while there was one: a count to compare. */
  let theirAsks = 0;
  /** The undo step of the text being written now (assist/typing.ts). */
  let writing = { key: "", value: "", older: new WeakSet<Doc>() };
  /** What the person chose in a confirmation. */
  const verdicts = new WeakMap<Element, "confirmed" | "declined">();

  // ---- the person's acts -----------------------------------------------------

  const logged = (act: PersonAct) => {
    acts.push(act);
    if (acts.length > 50) acts.shift();
  };
  /** Reads what changed since the last look; theirs when they just touched. */
  const see = () => {
    const now = deps().hist.current;
    if (now.present !== seen.present && Date.now() - touched < THEIRS_MS)
      personActs(seen, now).forEach(logged);
    seen = now;
  };
  /** What changed just now was the assistant's. */
  const skip = () => {
    seen = deps().hist.current;
  };
  /** One act of the assistant on the document. */
  const own = <T,>(f: () => T): T => {
    see();
    try {
      return f();
    } finally {
      skip();
    }
  };

  const verdict = (wrap: Element, said: "confirmed" | "declined") => {
    // Once confirmed it stays so: a 取消 or Escape while it is being sent
    // takes nothing back.
    if (verdicts.get(wrap) === "confirmed") return;
    verdicts.set(wrap, said);
    const title = wrap
      .querySelector(".ant-modal-confirm-title")
      ?.textContent?.trim();
    logged({ act: said, ...(title ? { title } : {}) });
  };

  /** The person did something that may ask a question: a button, a key, a
   * field they leave. It is theirs while the calls it started, and those that
   * start as one of these is answered, are not answered; other calls under way
   * (a cost being worked out somewhere else) are none of it. */
  const theyAct = () => {
    const mine = (theirFlow = {});
    const asked = new Set(confirmations());
    const end = Date.now() + FLOW_MS;
    const chain = new Set<string>();
    let known = new Set(calling());
    let looks = 0;
    let quiet = 0;
    const look = () => {
      if (theirFlow !== mine) return;
      const now = new Set(calling());
      const answered = [...chain].filter((id) => !now.has(id));
      // (The first two looks: what the act itself started.)
      if (looks++ < 2 || answered.length)
        for (const id of now) if (!known.has(id)) chain.add(id);
      for (const id of answered) chain.delete(id);
      known = now;
      quiet = chain.size || leaving() ? 0 : quiet + 1;
      if (
        quiet >= QUIET_TICKS ||
        Date.now() > end ||
        confirmations().some((w) => !asked.has(w))
      )
        theirFlow = null;
      else window.setTimeout(look, 50);
    };
    // After the act's own handlers have run.
    window.setTimeout(look, 0);
  };

  const purge = () => {
    for (const s of ours) if (!surfaceOpen(s)) ours.delete(s);
  };
  /** The person pressed or typed: a window of ours they use is theirs now. */
  const used = (target: EventTarget | null) => {
    inputs++;
    purge();
    const surface = target instanceof Element ? surfaceOf(target) : null;
    if (surface) ours.delete(surface);
  };

  function listen() {
    const inUI = (target: EventTarget | null) =>
      target instanceof Element && !!target.closest("[data-assist-ui]");
    const tell = (input: PersonInput) => {
      for (const listener of [...listeners]) listener(input);
    };
    const acted = () => tell({ kind: "act" });
    const press = (target: Element) => {
      // A button or a choice of their own: what it asks is theirs. (A click on
      // the canvas or in a field is not: the assistant's press stays held.)
      if (target.closest(CHOICES)) flight = null;
      const cardID = cardOfElement(target);
      const controlID = controls.idOf(target);
      tell({
        kind: "press",
        ...(cardID ? { cardID } : {}),
        ...(controlID ? { controlID } : {}),
      });
      // (On the empty canvas it pans or starts a marquee: looking around. A
      // button the assistant has not listed yet is a control all the same, and
      // so is the × of a line between two cards, which is no button at all.)
      if (cardID || controlID || target.closest(`${CHOICES}, [data-link]`))
        acted();
    };
    const touch = () => {
      touched = Date.now();
    };
    const inField = (target: EventTarget | null) => {
      if (!typing(target)) return;
      if (inUI(target)) {
        panelField = target as Element;
        panelFieldAt = Date.now();
      } else {
        theirField = target as Element;
        theirFieldAt = Date.now();
      }
    };
    const down = (e: PointerEvent) => {
      if (!e.isTrusted) return;
      used(e.target);
      if (inUI(e.target)) return;
      held = true;
      touch();
      inField(e.target);
      if (e.target instanceof Element) press(e.target);
    };
    const up = () => {
      if (!held) return;
      held = false;
      touch();
    };
    const other = (e: Event) => {
      if (e.isTrusted && !inUI(e.target)) touch();
    };
    // A paste or a drop: it puts something on the page.
    const put = (e: Event) => {
      if (!e.isTrusted || inUI(e.target)) return;
      touch();
      acted();
    };
    // (What an input method composes arrives as input events.)
    const input = (e: Event) => {
      // (A click on a checkbox or radio, also the assistant's own, makes the
      // browser send a trusted one; the person's press was seen already.)
      const box = e.target instanceof HTMLInputElement ? e.target.type : "";
      if (!e.isTrusted || box === "checkbox" || box === "radio") return;
      used(e.target);
      inField(e.target);
      if (inUI(e.target)) return;
      touch();
      acted();
    };
    const composition = (e: Event) => {
      if (!e.isTrusted) return;
      composing = e.type === "compositionstart";
      inField(e.target);
    };
    const key = (e: KeyboardEvent) => {
      if (!e.isTrusted) return;
      used(e.target);
      inField(e.target);
      // Escape anywhere, the panel too (its keys stop there): "stop". Not the
      // one that only drops what an input method was composing.
      if (e.key === "Escape" && !e.isComposing) {
        const wrap = topDialog();
        if (!inUI(e.target) && wrap?.querySelector(".ant-modal-confirm"))
          verdict(wrap, "declined");
        tell({ kind: "escape" });
      }
      if (inUI(e.target)) return;
      touch();
      if (commandKey(e, typing(e.target))) acted();
      // Enter does things (in a text of several lines it is only a character);
      // Space presses a choice of a list or menu, elsewhere it pans.
      if (
        !e.isComposing &&
        !e.repeat &&
        e.target instanceof Element &&
        (e.key === "Enter"
          ? !(e.target instanceof HTMLTextAreaElement)
          : e.key === " " && !!e.target.closest(CHOICES))
      )
        theyAct();
    };
    // Leaving a field takes what was typed there (镜头数, for one).
    const left = (e: FocusEvent) => {
      if (e.isTrusted && !inUI(e.target) && e.target === theirField) theyAct();
    };
    const click = (e: MouseEvent) => {
      if (!e.isTrusted || inUI(e.target) || !(e.target instanceof Element))
        return;
      if (e.target.closest(CHOICES)) theyAct();
      const button = e.target.closest(".ant-modal-confirm-btns button");
      const wrap = button?.closest(".ant-modal-wrap");
      if (button && wrap)
        verdict(
          wrap,
          button.hasAttribute("data-assist-person") ? "confirmed" : "declined",
        );
      // A press from the keyboard.
      if (e.detail === 0) {
        touch();
        press(e.target);
      }
    };
    const events: [string, (e: never) => void][] = [
      ["pointerdown", down],
      ["pointerup", up],
      ["pointercancel", up],
      ["keydown", key],
      ["input", input],
      ["compositionstart", composition],
      ["compositionend", composition],
      ["focusout", left],
      ["click", click],
      ["wheel", other],
      ["paste", put],
      ["drop", put],
    ];
    for (const [name, on] of events)
      document.addEventListener(name, on as EventListener, true);
    window.addEventListener("blur", up);
    return () => {
      for (const [name, on] of events)
        document.removeEventListener(name, on as EventListener, true);
      window.removeEventListener("blur", up);
    };
  }

  /** The person is typing in a field of the canvas or its windows: one they
   * went to themselves (not one a window focused as it opened), lately. */
  const theyTypeHere = () =>
    document.activeElement === theirField &&
    typing(theirField) &&
    (composing || Date.now() - theirFieldAt < TYPING_MS);
  /** The same in the assistant's panel, while there are words not sent. */
  const theyTypeThere = () =>
    document.activeElement === panelField &&
    typing(panelField) &&
    (composing ||
      (!!(panelField as HTMLTextAreaElement).value?.trim() &&
        Date.now() - panelFieldAt < TYPING_MS));
  const theyType = () => theyTypeHere() || theyTypeThere();

  /** Before an act that would take the keyboard: waits while the person types.
   * Why to give it up, "" to go on. */
  async function pause(signal?: AbortSignal) {
    const end = Date.now() + PAUSE_MS;
    while (theyType() && !signal?.aborted && Date.now() < end) await wait(200);
    if (signal?.aborted) return t("assistWorld.why.stopped");
    return theyType() ? t("assistWorld.why.typing") : "";
  }

  /** A confirmation that the assistant's act opens keeps the keyboard itself
   * instead of handing it to 取消: a Space or Enter the person had under their
   * fingers answers nothing. Their own Tab reaches the buttons. */
  function guardButtons() {
    const at = inputs;
    const before = new Set(confirmations());
    const on = (e: FocusEvent) => {
      const wrap = (e.target as Element)
        .closest?.(".ant-modal-confirm-btns")
        ?.closest<HTMLElement>(".ant-modal-wrap");
      if (wrap && !before.has(wrap) && inputs === at)
        wrap.focus({ preventScroll: true });
    };
    document.addEventListener("focusin", on, true);
    window.setTimeout(
      () => document.removeEventListener("focusin", on, true),
      ARM_MS,
    );
  }

  /** Asked by the canvas before each of its confirmations. */
  function holds() {
    // Never one that may be the person's own.
    if (theirFlow) {
      theirAsks++;
      return false;
    }
    const mine = flight;
    // The first confirmation is the end of a press's flow.
    flight = null;
    if (!mine || Date.now() - mine.at > FLOW_MS) return false;
    if (mine.signal?.aborted) return true;
    if (theyType()) return (mine.typed = true);
    guardButtons();
    return false;
  }

  // ---- reads -----------------------------------------------------------------

  const cards = () => deps().hist.current.present.cards;
  const find = (id: string) => cards().find((c) => c.id === id);
  const gone = () => no(t("canvas.make.why.gone"));

  function inUse() {
    const d = deps();
    const ids = new Set(d.gestureCards());
    if (d.editing) ids.add(d.editing);
    const at = document.activeElement;
    if (at && d.root.current?.contains(at)) {
      const composer = at.closest<HTMLElement>("[data-composer]");
      const card = typing(at) ? at.closest<HTMLElement>("[data-card]") : null;
      const id = composer?.dataset.composer ?? card?.dataset.card;
      if (id) ids.add(id);
    }
    return ids;
  }

  // ---- acts on the document ---------------------------------------------------

  function addCard(request: AddRequest): AddResult {
    const d = deps();
    const doc = d.hist.current.present;
    const { size } = d.live.current;
    const newID = () => crypto.randomUUID();
    const near = doc.cards.find((c) => c.id === request.near);
    const kind = request.kind;
    const refusal = addRefusal(
      doc.cards,
      1,
      kind === "script" ? 1 : 0,
      isGenKind(kind) ? { [kind]: 1 } : {},
    );
    if (refusal === "scripts-max")
      return no(t("canvas.scriptsMax", { max: MAX_SCRIPTS }));
    if (refusal === "gen-max" && isGenKind(kind))
      return no(
        t("canvas.make.max", {
          max: MAX_GEN_CARDS,
          name: t(`canvas.make.name.${kind}`),
        }),
      );
    if (refusal) return no(t("canvas.cardsMax", { max: MAX_CARDS }));
    const text = request.text ?? "";
    let card: CanvasCard;
    if (kind === "script") {
      const spot = near
        ? placeCards(
            [SCRIPT_SIZE],
            beside(near, SCRIPT_SIZE),
            takenSpace(doc.cards, d.ratio),
            SCRIPT_SIZE.w * 2,
          )[0]
        : scriptSpotAt({
            cards: doc.cards,
            ratio: d.ratio,
            view: d.view.current,
            area: size,
            middle: false,
          });
      card = {
        ...newScriptCard(newID(), spot),
        ...(text ? { text: cutPrompt(text, SCRIPT_MAX) } : {}),
      };
    } else if (kind === "group") {
      const rect = emptyGroupAt(
        doc.cards,
        d.view.current,
        size,
        near ? beside(near, GROUP_DEFAULT_SIZE) : undefined,
      );
      const title = normalizeGroupTitle(text);
      card = {
        id: newID(),
        kind: "group",
        ...rect,
        ...(title ? { title } : {}),
      };
    } else {
      // Beside what it is made from, as a card made from a selection is.
      const from =
        near ??
        boundsOf(doc.cards.filter((c) => (request.links ?? []).includes(c.id)));
      const made = putGenCard(
        doc,
        kind,
        d.view.current,
        size,
        newID,
        [],
        from ? beside(from, GEN_SIZE[kind]) : undefined,
      );
      if (!made) return no(t("canvas.cardsMax", { max: MAX_CARDS }));
      const written: CanvasCard = {
        ...made.card,
        ...(text ? { prompt: cutPrompt(text, GEN_PROMPT_MAX[kind]) } : {}),
      };
      // Its options with it, so that adding the card is one undo step.
      card =
        (request.options && withOptions(written, request.options)) || written;
    }
    let next: Doc = { ...doc, cards: [...doc.cards, card] };
    const refused: { from: string; reason: string }[] = [];
    for (const from of request.links ?? []) {
      const judged = judgeLink(next, from, card.id, d.splitting);
      if (judged.ok) next = addInputs(next, card.id, [from], newID);
      else
        refused.push({
          from,
          reason: d.connect.current?.refusal(from, card.id, next) ?? "",
        });
    }
    own(() => d.change(next));
    return { ok: true, id: card.id, refused };
  }

  function writeText(id: string, text: string, step: string): ActResult {
    const d = deps();
    const doc = d.hist.current.present;
    const card = doc.cards.find((c) => c.id === id);
    if (!card || (card.kind !== "script" && !isGenCard(card))) return gone();
    if (card.kind === "script") {
      if (d.autoGoing(id)) return no(t("canvas.auto.locked"));
      if (d.splitting(id)) return no(t("canvas.connect.splitting"));
    }
    const field = card.kind === "script" ? "text" : "prompt";
    const value = cutPrompt(
      text,
      card.kind === "script" ? SCRIPT_MAX : GEN_PROMPT_MAX[card.kind],
    );
    if (((card as Record<string, unknown>)[field] ?? "") === value) return ok;
    const next: Doc = {
      ...doc,
      cards: doc.cards.map((c) =>
        c.id === id ? ({ ...c, [field]: value } as CanvasCard) : c,
      ),
    };
    own(() => {
      // One undo step for all the pieces of one call.
      if (writing.key === step) {
        d.apply(
          typeOn(
            d.hist.current,
            writing.older,
            id,
            field,
            writing.value,
            value,
          ),
        );
        writing.value = value;
      } else {
        const h = d.hist.current;
        writing = {
          key: step,
          value,
          older: new WeakSet([...h.past, h.present]),
        };
        d.change(next);
      }
    });
    return ok;
  }

  /** The cards glide to their new places (not while reduced motion is on:
   * the class's transition is a motion token, which is then nothing). */
  function glide(ids: string[]) {
    for (const id of ids) {
      const el = deps().cardEls.current.get(id);
      if (!el) continue;
      el.classList.add(GLIDE_CLASS);
      window.setTimeout(() => el.classList.remove(GLIDE_CLASS), GLIDE_MS);
    }
  }

  function move(moves: { id: string; x: number; y: number }[]): ActResult {
    const d = deps();
    const doc = d.hist.current.present;
    const to = new Map<string, { x: number; y: number }>();
    for (const m of moves) {
      const card = doc.cards.find((c) => c.id === m.id);
      if (!card) return gone();
      to.set(m.id, { x: m.x, y: m.y });
    }
    // A 分组 takes its members along, as a drag does.
    for (const m of moves) {
      const group = doc.cards.find((c) => c.id === m.id)!;
      if (group.kind !== "group") continue;
      for (const c of membersOfGroup(doc.cards, group))
        if (!to.has(c.id))
          to.set(c.id, { x: c.x + m.x - group.x, y: c.y + m.y - group.y });
    }
    glide([...to.keys()]);
    own(() =>
      d.change({
        ...doc,
        cards: doc.cards.map((c) => {
          const at = to.get(c.id);
          return at ? { ...c, x: at.x, y: at.y } : c;
        }),
      }),
    );
    return ok;
  }

  function arrange(): ActResult {
    const d = deps();
    if (d.arrangeBlocked)
      return no(t(`canvas.arrange.blocked.${d.arrangeBlocked}`));
    const doc = d.hist.current.present;
    const next = arrangeCards(
      doc.cards,
      doc.links,
      d.ratio,
      d.generations.current.flatMap(openSlots),
    );
    if (!next) return ok;
    glide(next.filter((c, i) => c !== doc.cards[i]).map((c) => c.id));
    own(() => d.change({ ...doc, cards: next }));
    return ok;
  }

  function removalPlan(ids: string[]) {
    const problem = deps().removalProblem(new Set(ids));
    return problem
      ? no(problem)
      : {
          ok: true as const,
          ids: [...withDependents(cards(), new Set(ids))],
        };
  }

  function remove(ids: string[]): ActResult {
    const d = deps();
    const plan = removalPlan(ids);
    if (!plan.ok) return plan;
    own(() => d.change(removeCards(d.hist.current.present, new Set(ids))));
    const selected = d.live.current.selected;
    const keep = new Set([...selected].filter((id) => !plan.ids.includes(id)));
    if (keep.size !== selected.size) d.select(keep);
    return ok;
  }

  // ---- windows and controls ----------------------------------------------------

  /** The program still has something to say about what was last done. */
  const answering = () => calling().length > 0 || leaving();

  /** Until the confirmation opens, or the program has been quiet for a while. */
  async function settled(opened: () => boolean, limit = PRESS_MS) {
    const started = Date.now();
    let quiet = 0;
    while (Date.now() - started < limit) {
      await wait(50);
      if (opened()) return;
      quiet = answering() ? 0 : quiet + 1;
      if (quiet >= QUIET_TICKS) return;
    }
  }

  /**
   * What the person chooses in this confirmation, once it has gone. The signal
   * aborting while it is open takes it back, by a press of its 取消 that is the
   * program's and so no act of the person: unless they have confirmed it and
   * what they confirmed is under way or done, and only a question about an
   * action (not one about closing the program).
   */
  const decisionOf = (wrap: HTMLElement, signal?: AbortSignal) =>
    new Promise<Verdict>((resolve) => {
      let closed = 0;
      let withdrawn = false;
      const withdraw = () => {
        const answered =
          verdicts.has(wrap) && !wrap.querySelector(`.${APP_CONFIRM_FAILED}`);
        if (answered || !dialogOpen(wrap)) return;
        if (!wrap.querySelector(`.${APP_CONFIRM}`)) return;
        const cancel = wrap.querySelector<HTMLButtonElement>(
          ".ant-modal-confirm-btns button:not([data-assist-person])",
        );
        if (!cancel) return;
        withdrawn = true;
        cancel.click();
      };
      const timer = window.setInterval(() => {
        if (dialogOpen(wrap)) {
          // (What they confirmed may fail after the signal has aborted.)
          if (signal?.aborted) withdraw();
          return;
        }
        closed ||= Date.now();
        if (leaving() && Date.now() - closed < 1000) return;
        window.clearInterval(timer);
        signal?.removeEventListener("abort", withdraw);
        resolve(verdicts.get(wrap) ?? (withdrawn ? "withdrawn" : "declined"));
      }, 100);
      if (signal?.aborted) withdraw();
      else signal?.addEventListener("abort", withdraw, { once: true });
    });

  /** What a press took from the person, given back. */
  function restore(selected: Set<string>, focus: Element | null) {
    const d = deps();
    const root = d.root.current;
    // A window or a list that opened keeps the focus.
    if (!root || topDialog() || openPopups(root).length) return;
    const now = d.live.current.selected;
    if (now !== selected) {
      const present = new Set(cards().map((c) => c.id));
      d.select(new Set([...selected].filter((id) => present.has(id))));
    }
    const active = document.activeElement;
    if (
      active !== focus &&
      active instanceof HTMLElement &&
      root.contains(active) &&
      !active.closest("[data-assist-ui]") &&
      (active.matches("[data-card]") || typing(active))
    ) {
      if (focus instanceof HTMLElement && focus.isConnected)
        focus.focus({ preventScroll: true });
      if (document.activeElement === active) active.blur();
    }
  }

  /**
   * Runs a press and leaves the person's selection and focus as they were: a
   * button that selects or focuses something for the person who presses it does
   * not do so for the assistant. What it opens is the assistant's.
   */
  async function pressed(
    act: () => void,
    signal?: AbortSignal,
  ): Promise<PressResult> {
    purge();
    const open = new Set(openSurfaces());
    const before = new Set(confirmations());
    const selected = deps().live.current.selected;
    const focus = document.activeElement;
    const at = inputs;
    const mine = (flight = { signal, at: Date.now(), typed: false });
    // The confirmation the press opens, caught as it appears: the person may
    // answer it before the next look. (Not one the person asked for meanwhile.)
    const asks = theirAsks;
    let asked: HTMLElement | undefined;
    const opened = () =>
      (asked ??=
        theirAsks === asks
          ? confirmations().find((w) => !before.has(w))
          : undefined);
    const watch = new MutationObserver(() => void opened());
    watch.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    // (Not when the person did something meanwhile: that may be theirs.)
    const claim = () => {
      if (inputs !== at) return;
      for (const s of openSurfaces()) if (!open.has(s)) ours.add(s);
    };
    guardButtons();
    see();
    act();
    skip();
    // Given back at once, before the person can have moved on.
    await wait(TAKEN_MS);
    claim();
    if (inputs === at && !signal?.aborted && !opened())
      restore(selected, focus);
    await settled(() => !!opened());
    claim();
    const wrap = opened();
    watch.disconnect();
    // A press leaves nothing behind: only while the program is still answering
    // it may its confirmation come.
    const drop = () => {
      if (flight === mine) flight = null;
    };
    if (flight === mine && answering())
      void settled(() => flight !== mine, FLOW_MS).then(drop);
    else drop();
    if (wrap) return { ok: true, decision: decisionOf(wrap, signal) };
    return mine.typed ? no(t("assistWorld.why.typing")) : { ok: true };
  }

  /** Whether this window, list or menu is the person's (none: it is not). */
  function theirs(surface: HTMLElement | null) {
    purge();
    return !!surface && !ours.has(surface);
  }

  /** The listed control, when it may be used; else why not. */
  function usable(id: string): HTMLElement | { ok: false; reason: string } {
    const el = controls.element(id);
    if (!el) return no(t("assistWorld.why.gone"));
    // (It may have opened while the act waited for the person to pause.)
    const root = deps().root.current;
    if (root && dialogInfo(root)?.personOnly)
      return no(t("assistWorld.why.person"));
    // Asked again at the moment of the act, not only when it was listed.
    if (isPersonControl(el) || isSecret(el))
      return no(t("assistWorld.why.person"));
    if (isOff(el)) return no(t("assistWorld.why.off"));
    if (el === deps().stage.current) return no(t("assistWorld.why.gone"));
    // The selection bar and a card's menu act on what is selected. (The 图片
    // menu only adds.)
    if (
      el.closest(
        ".canvas-selection-bar, .canvas-menu:not(.canvas-picture-menu)",
      )
    ) {
      const busy = inUse();
      if ([...deps().live.current.selected].some((c) => busy.has(c)))
        return no(t("assistWorld.why.inUse"));
    }
    return el;
  }

  /** A press on the button of an open menu (图片) shuts it: not one of theirs. */
  function shutsTheirs(el: Element) {
    return (
      el.matches("[aria-haspopup='menu'][aria-expanded='true']") &&
      theirs(
        deps().root.current?.querySelector<HTMLElement>(
          ".canvas-picture-menu",
        ) ?? null,
      )
    );
  }

  /** The control to press now; else why not. */
  function pressable(id: string): HTMLElement | { ok: false; reason: string } {
    const el = usable(id);
    if (!(el instanceof HTMLElement)) return el;
    if (theirs(surfaceOf(el)) || shutsTheirs(el))
      return no(t("assistWorld.why.theirs"));
    // Opening a list would close one the person has open.
    if (
      el.classList.contains("ant-select") &&
      openSurfaces().some(
        (s) => !s.classList.contains("ant-modal-wrap") && theirs(s),
      )
    )
      return no(t("assistWorld.why.theirs"));
    return el;
  }

  async function pressControl(
    id: string,
    signal?: AbortSignal,
  ): Promise<PressResult> {
    const first = pressable(id);
    if (!(first instanceof HTMLElement)) return first;
    const why = await pause(signal);
    if (why) return no(why);
    const el = pressable(id);
    if (!(el instanceof HTMLElement)) return el;
    return pressed(() => {
      if (el.dataset.assistAdd === "pick") deps().addWorks();
      else if (el.classList.contains("ant-select"))
        // (An antd list opens on the press of the mouse, not on a click.)
        el.querySelector(".ant-select-selector")?.dispatchEvent(
          new MouseEvent("mousedown", { bubbles: true }),
        );
      else el.click();
    }, signal);
  }

  /** The field that may be filled now; else why not. */
  function writable(
    id: string,
  ): HTMLInputElement | { ok: false; reason: string } {
    const el = usable(id);
    if (!(el instanceof HTMLElement)) return el;
    if (!isFillable(el)) return no(t("assistWorld.why.notField"));
    // A field the person is in (not one a window merely focused as it opened).
    if (el === document.activeElement && el === theirField)
      return no(t("assistWorld.why.typing"));
    // In their window only an empty box is filled.
    if (el.value && theirs(surfaceOf(el)))
      return no(t("assistWorld.why.theirs"));
    return el;
  }

  /** The same way as a press: a field may take what was typed when the
   * keyboard leaves it, and ask a question about it. */
  async function typeInto(
    id: string,
    text: string,
    signal?: AbortSignal,
  ): Promise<PressResult> {
    const first = writable(id);
    if (!(first instanceof HTMLElement)) return first;
    const why = await pause(signal);
    if (why) return no(why);
    const el = writable(id);
    if (!(el instanceof HTMLElement)) return el;
    const value = el.maxLength > 0 ? text.slice(0, el.maxLength) : text;
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    return pressed(() => {
      // React hears a value written through the element's own setter.
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      // Some fields take what was typed when the keyboard leaves them.
      el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    }, signal);
  }

  /** What the key would do now, or why it is not pressed. */
  function keyAct(
    key: "Escape" | "Enter",
  ): (() => void) | { ok: false; reason: string } {
    const root = deps().root.current;
    if (!root) return no(t("assistWorld.why.gone"));
    const dialog = topDialog();
    if (dialog && dialogInfo(root)?.personOnly)
      return no(t("assistWorld.why.person"));
    const menu = dialog
      ? null
      : root.querySelector<HTMLElement>(".canvas-menu");
    const active = document.activeElement;
    if (key === "Escape") {
      const popups = openPopups(dialog ?? root);
      const trigger = popups.length
        ? (dialog ?? root).querySelector(
            ".ant-select-open input, .ant-dropdown-open, .ant-popover-open, [aria-haspopup][aria-expanded='true']",
          )
        : null;
      const scope = trigger ?? menu ?? dialog;
      if (!scope) return no(t("assistWorld.why.nothingOpen"));
      // What it would close has to be the assistant's own.
      if (theirs(popups.at(-1) ?? menu ?? dialog))
        return no(t("assistWorld.why.theirs"));
      const target =
        active && scope.contains(active)
          ? active
          : (scope.querySelector("[role='menuitem']") ?? scope);
      return () => keydown(target, "Escape");
    }
    const scope = dialog ?? menu ?? root;
    const button =
      active instanceof HTMLElement &&
      scope.contains(active) &&
      !active.closest("[data-assist-ui]") &&
      active.matches(
        "button, [role='button'], [role='menuitem'], [role='option'], [role='tab']",
      )
        ? active
        : null;
    if (!button) return no(t("assistWorld.why.nothingToPress"));
    if (isPersonControl(button)) return no(t("assistWorld.why.person"));
    // Only what press could press: the person may have the keyboard on a
    // button that is kept from the assistant.
    if (!controls.lists(button)) return no(t("assistWorld.why.nothingToPress"));
    if (isOff(button)) return no(t("assistWorld.why.off"));
    const card = cardOfElement(button);
    if (card && inUse().has(card)) return no(t("assistWorld.why.inUse"));
    if (theirs(surfaceOf(button)) || shutsTheirs(button))
      return no(t("assistWorld.why.theirs"));
    return () => button.click();
  }

  async function pressKey(
    key: "Escape" | "Enter",
    signal?: AbortSignal,
  ): Promise<PressResult> {
    const first = keyAct(key);
    if (typeof first !== "function") return first;
    const why = await pause(signal);
    if (why) return no(why);
    const act = keyAct(key);
    return typeof act === "function" ? pressed(act, signal) : act;
  }

  const page: AssistPage = {
    info: () => ({ name: deps().name, ratio: deps().ratio }),
    doc: () => deps().hist.current.present,
    view: () => deps().glideBase(),
    area() {
      const d = deps();
      const at = d.stage.current?.getBoundingClientRect();
      return {
        left: at?.left ?? 0,
        top: at?.top ?? 0,
        width: d.live.current.size.w,
        height: d.live.current.size.h,
      };
    },
    selection: () => deps().live.current.selected,
    inUse,
    lastTouch: () => (held ? Date.now() : touched),
    activity(id) {
      const d = deps();
      const card = find(id);
      if (!card) return { state: "idle" };
      return cardActivity(card, {
        generating: d.genCards.states,
        images: d.images,
        clips: d.clips,
        films: d.films,
        busy: d.splitting(id) || d.autoGoing(id),
        step: d.stepOf(id),
      });
    },
    // As the places on the canvas say it: one with nothing wrong is waiting
    // for its picture.
    generating() {
      const d = deps();
      return d.generations.current.some(
        (g) =>
          openSlots(g).length > 0 &&
          !generationProblem(
            d.images.get(g.id),
            d.unsentGenerations.includes(g.id),
          ),
      );
    },
    checkVideoPrompt: (prompt, pictures, seconds) =>
      call<string>(
        "AssistCheckVideoPrompt",
        deps().canvasID,
        prompt,
        pictures,
        seconds,
      ),
    controls() {
      // Nearest the assistant's work first: its pointer while that is on the
      // canvas, else where it would rest (never its home, outside the stage).
      const d = deps();
      const box = document
        .querySelector(
          ".assist-pointer:not([hidden], .is-off, .is-small, .is-leaving)",
        )
        ?.getBoundingClientRect();
      if (box) return controls.collect({ x: box.left, y: box.top });
      const area = d.stage.current?.getBoundingClientRect();
      const rest = restPoint(d.live.current.size);
      return controls.collect(
        area ? { x: area.left + rest.x, y: area.top + rest.y } : null,
      );
    },
    controlRect(id) {
      const at = controls.element(id)?.getBoundingClientRect();
      return at
        ? { left: at.left, top: at.top, width: at.width, height: at.height }
        : null;
    },
    dialog() {
      const root = deps().root.current;
      return root ? dialogInfo(root) : null;
    },
    takePersonActs() {
      see();
      return acts.splice(0);
    },
    onPersonInput(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    sees,
    captureClip,
    keepPicture,
    addCard,
    writeText,
    setOptions(id, patch) {
      if (!find(id)) return gone();
      // False: nothing to change (the values are checked already).
      own(() => deps().genCards.setOptions(id, patch));
      return ok;
    },
    link(from, to) {
      const connect = deps().connect.current;
      if (!connect || !find(from) || !find(to)) return gone();
      const reason = connect.refusal(from, to);
      if (reason) return no(reason);
      own(() => connect.link(from, to));
      return ok;
    },
    unlink(linkID) {
      const d = deps();
      const next = unlink(d.hist.current.present, linkID);
      if (next === d.hist.current.present) return gone();
      own(() => d.change(next));
      return ok;
    },
    move,
    arrange,
    removalPlan,
    remove,
    async requestGeneration(id, turn: GenTurn) {
      // Its own confirmation, not one of an earlier press.
      flight = null;
      // Asked when the plan is there, just before the confirmation: it takes
      // the keyboard, so not from someone typing, and not after a stop.
      const out = await deps().genCards.send(id, "", {
        signal: turn.signal,
        planned: (plan) => turn.planned({ repeat: !!plan.repeat }),
        async gate() {
          const why = await pause(turn.signal);
          if (why) return why;
          guardButtons();
          return "";
        },
        // Only a window that is there is the person's to answer (and spoken
        // of): the request may still be turned down after the gate.
        opened: () => turn.opening(),
      });
      return typeof out === "string" ? out : { blocked: out.blocked };
    },
    reveal(ids) {
      const d = deps();
      const plan = showPlan(
        d.glideBase(),
        cards().filter((c) => ids.includes(c.id)),
        d.live.current.size,
      );
      if (plan?.moved) d.glideTo(plan.view, VIEW_MS);
    },
    pressControl,
    typeInto,
    pressKey,
  };
  return { page, listen, see, holds };
}

export function useAssistBridge(next: AssistBridgeDeps): AssistPage {
  const latest = useRef(next);
  latest.current = next;
  const qc = useQueryClient();
  const [made] = useState(() =>
    makePage(
      () => latest.current,
      () => !!qc.getQueryData<AssistSettings>(ASSIST_SETTINGS_KEY)?.sees,
    ),
  );
  useEffect(() => made.listen(), [made]);
  useEffect(() => {
    const { confirmHold } = latest.current;
    confirmHold.current = made.holds;
    return () => {
      confirmHold.current = () => false;
    };
  }, [made]);
  // Every change of the document is looked at while the touch that made it is
  // still fresh.
  useEffect(() => made.see(), [made, next.doc]);
  return made.page;
}
