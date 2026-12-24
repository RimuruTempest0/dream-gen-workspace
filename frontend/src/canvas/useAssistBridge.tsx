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
import type {
  CanvasCard,
  CanvasGeneration,
  ClipState,
  FilmState,
  ShotImageState,
} from "../api";
import { t } from "../i18n";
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
  topDialog,
} from "../assist/controls";
import type {
  ActResult,
  AddRequest,
  AddResult,
  AssistPage,
  PersonAct,
  PersonInput,
  PressResult,
} from "../assist/page";
import { showPlan } from "../assist/panelLogic";
import { personActs } from "../assist/personLog";
import {
  addRefusal,
  emptyGroupAt,
  putGenCard,
  scriptSpotAt,
  type CanvasPoint,
} from "./addCard";
import { arrangeCards } from "./arrange";
import {
  GEN_PROMPT_MAX,
  GEN_SIZE,
  MAX_GEN_CARDS,
  addInputs,
  cutPrompt,
  isGenCard,
  isGenKind,
} from "./gen";
import { openSlots } from "./generate";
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
import { amend, type Doc, type History } from "./history";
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
  connect: MutableRefObject<ConnectApi | null>;
  /** The document as drawn: a change to it is when the person's acts are read. */
  doc: Doc;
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
  glideTo: (next: View) => void;
  glideBase: () => View;
  /** Why 整理画布 is off ("" when it is not). */
  arrangeBlocked: "" | "empty" | "editing" | "autopilot";
  /** Why these cards cannot be deleted now ("" when they can). */
  removalProblem: (ids: ReadonlySet<string>) => string;
  /** 从作品添加 with the selection left alone. */
  addWorks: () => void;
};

/** How long after the person touched something a change counts as theirs. */
const THEIRS_MS = 1500;
/** A field with the keyboard and a touch this recent: the person is typing. */
const TYPING_MS = 4000;
/** How long a press may take to open its confirmation. */
const PRESS_MS = 8000;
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

/** Calls to the program still waiting for their answer. */
const calling = () =>
  Object.keys(
    (window as unknown as { wails?: { callbacks?: object } }).wails
      ?.callbacks ?? {},
  ).length;

/** The app confirmations open now. */
const confirmations = () =>
  [...document.querySelectorAll<HTMLElement>(".ant-modal-wrap")].filter(
    (w) => !!w.querySelector(".ant-modal-confirm") && dialogOpen(w),
  );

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

function makePage(deps: () => AssistBridgeDeps) {
  const controls = createControls(() => deps().root.current);
  const listeners = new Set<(input: PersonInput) => void>();
  // The last touch of the person (not in the assistant's panel), on Date.now's
  // clock, and whether a press is held.
  let touched = 0;
  let held = false;
  const acts: PersonAct[] = [];
  let seen = deps().hist.current;
  // The field the person last pressed or typed in, and when.
  let theirField: Element | null = null;
  let theirFieldAt = 0;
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
    verdicts.set(wrap, said);
    logged({ act: said });
  };

  function listen() {
    const inUI = (target: EventTarget | null) =>
      target instanceof Element && !!target.closest("[data-assist-ui]");
    const tell = (input: PersonInput) => {
      for (const listener of [...listeners]) listener(input);
    };
    const press = (target: Element) => {
      const cardID = cardOfElement(target);
      const controlID = controls.idOf(target);
      tell({
        kind: "press",
        ...(cardID ? { cardID } : {}),
        ...(controlID ? { controlID } : {}),
      });
    };
    const touch = () => {
      touched = Date.now();
    };
    const inField = (target: EventTarget | null) => {
      if (!typing(target) || inUI(target)) return;
      theirField = target as Element;
      theirFieldAt = Date.now();
    };
    const down = (e: PointerEvent) => {
      if (!e.isTrusted || inUI(e.target)) return;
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
    // (What an input method composes arrives as input events.)
    const input = (e: Event) => {
      if (!e.isTrusted || inUI(e.target)) return;
      touch();
      inField(e.target);
    };
    const key = (e: KeyboardEvent) => {
      if (!e.isTrusted) return;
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
      inField(e.target);
    };
    const click = (e: MouseEvent) => {
      if (!e.isTrusted || inUI(e.target) || !(e.target instanceof Element))
        return;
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
      ["click", click],
      ["wheel", other],
      ["paste", other],
      ["drop", other],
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
  const theyType = () =>
    document.activeElement === theirField &&
    typing(theirField) &&
    Date.now() - theirFieldAt < TYPING_MS;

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
      card = {
        ...made.card,
        ...(text ? { prompt: cutPrompt(text, GEN_PROMPT_MAX[kind]) } : {}),
      };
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
    const key = `assist:${step}`;
    own(() => {
      // One undo step for all the pieces of one call.
      if (d.editSession.current === key) d.apply(amend(d.hist.current, next));
      else {
        d.change(next);
        d.editSession.current = key;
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

  /** Until the confirmation opens, or the program has been quiet for a while. */
  async function settled(opened: () => boolean) {
    const started = Date.now();
    let quiet = 0;
    while (Date.now() - started < PRESS_MS) {
      await wait(50);
      if (opened()) return;
      quiet = calling() ? 0 : quiet + 1;
      if (quiet >= QUIET_TICKS) return;
    }
  }

  /** What the person chooses in this confirmation, once it has gone. */
  const decisionOf = (wrap: HTMLElement) =>
    new Promise<"confirmed" | "declined">((resolve) => {
      const timer = window.setInterval(() => {
        if (dialogOpen(wrap)) return;
        window.clearInterval(timer);
        resolve(verdicts.get(wrap) ?? "declined");
      }, 100);
    });

  /**
   * Runs a press and leaves the person's selection and focus as they were: a
   * button that selects or focuses something for the person who presses it does
   * not do so for the assistant.
   */
  async function pressed(act: () => void): Promise<PressResult> {
    const d = deps();
    const before = new Set(confirmations());
    const selected = d.live.current.selected;
    const focus = document.activeElement;
    const at = touched;
    const opened = () => confirmations().find((w) => !before.has(w));
    see();
    act();
    skip();
    await settled(() => !!opened());
    const wrap = opened();
    if (wrap) return { ok: true, decision: decisionOf(wrap) };
    const root = d.root.current;
    // A window or a list that opened keeps the focus; so does whatever the
    // person went to meanwhile.
    if (touched !== at || !root || topDialog() || openPopups(root).length)
      return { ok: true };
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
      (active.matches("[data-card]") || typing(active))
    ) {
      if (focus instanceof HTMLElement && focus.isConnected)
        focus.focus({ preventScroll: true });
      if (document.activeElement === active) active.blur();
    }
    return { ok: true };
  }

  /** The listed control, when it may be used; else why not. */
  function usable(id: string): HTMLElement | { ok: false; reason: string } {
    const el = controls.element(id);
    if (!el) return no(t("assistWorld.why.gone"));
    // Asked again at the moment of the act, not only when it was listed.
    if (isPersonControl(el) || isSecret(el))
      return no(t("assistWorld.why.person"));
    if (isOff(el)) return no(t("assistWorld.why.off"));
    if (el === deps().stage.current) return no(t("assistWorld.why.gone"));
    if (theyType()) return no(t("assistWorld.why.typing"));
    return el;
  }

  async function pressControl(id: string): Promise<PressResult> {
    const el = usable(id);
    if (!(el instanceof HTMLElement)) return el;
    return pressed(() => {
      if (el.dataset.assistAdd === "pick") deps().addWorks();
      else if (el.classList.contains("ant-select"))
        // (An antd list opens on the press of the mouse, not on a click.)
        el.querySelector(".ant-select-selector")?.dispatchEvent(
          new MouseEvent("mousedown", { bubbles: true }),
        );
      else el.click();
    });
  }

  function typeInto(id: string, text: string): ActResult {
    const el = usable(id);
    if (!(el instanceof HTMLElement)) return el;
    if (!isFillable(el)) return no(t("assistWorld.why.notField"));
    // A field the person is in (not one a window merely focused as it opened).
    if (el === document.activeElement && el === theirField)
      return no(t("assistWorld.why.typing"));
    const value = el.maxLength > 0 ? text.slice(0, el.maxLength) : text;
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    own(() => {
      // React hears a value written through the element's own setter.
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      // Some fields take what was typed when the keyboard leaves them.
      el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    return ok;
  }

  async function pressKey(key: "Escape" | "Enter"): Promise<PressResult> {
    const root = deps().root.current;
    if (!root) return no(t("assistWorld.why.gone"));
    if (theyType()) return no(t("assistWorld.why.typing"));
    const dialog = topDialog();
    if (dialog && dialogInfo(root)?.personOnly)
      return no(t("assistWorld.why.person"));
    const menu = dialog ? null : root.querySelector(".canvas-menu");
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
      const target =
        active && scope.contains(active)
          ? active
          : (scope.querySelector("[role='menuitem']") ?? scope);
      return pressed(() => keydown(target, "Escape"));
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
    return pressed(() => button.click());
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
    controls() {
      // Nearest the assistant's work first.
      const at = document.querySelector(".assist-pointer:not([hidden])");
      const box = at?.getBoundingClientRect();
      return controls.collect(box ? { x: box.left, y: box.top } : null);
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
    async requestGeneration(id) {
      // The confirmation takes the keyboard: not from someone who is typing.
      if (theyType()) return { blocked: t("assistWorld.why.typing") };
      const out = await deps().genCards.send(id);
      return typeof out === "string" ? out : { blocked: out.blocked };
    },
    reveal(ids) {
      const d = deps();
      const plan = showPlan(
        d.glideBase(),
        cards().filter((c) => ids.includes(c.id)),
        d.live.current.size,
      );
      if (plan?.moved) d.glideTo(plan.view);
    },
    pressControl,
    typeInto,
    pressKey,
  };
  return { page, listen, see };
}

export function useAssistBridge(next: AssistBridgeDeps): AssistPage {
  const latest = useRef(next);
  latest.current = next;
  const [made] = useState(() => makePage(() => latest.current));
  useEffect(() => made.listen(), [made]);
  // Every change of the document is looked at while the touch that made it is
  // still fresh.
  useEffect(() => made.see(), [made, next.doc]);
  return made.page;
}
