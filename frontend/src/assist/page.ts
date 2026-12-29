// The canvas page as the assistant's world sees it (0.9.18, spec §5.1 to §5.4):
// everything world.ts needs from pages/CanvasEditor, and nothing else. The page
// implements it (with the functions the person's own actions use); the pure
// tests fake it. Types only: nothing here touches a window.
//
// Rules for every member:
// - Cards are named by their document id. Refs ("s1", "g2") are the world's.
// - Reads are cheap, have no side effect (takePersonActs apart) and answer for
//   the document as it is now (hist.current.present, not the last render).
// - Acts never change the person's selection, focus, open editor, open menu or
//   pointer mode, and never move the view (reveal apart). Each act that changes
//   the document is one undo step.
// - An ordinary refusal is a result with a reason in the interface language,
//   never a throw, and is not also shown to the person as a notification.
// - A change the world makes through an act is not one of takePersonActs.
import type { CanvasCard, CanvasLink } from "../api";
import type { GenKind, GenPatch } from "../canvas/genDriver";
import type { View } from "../canvas/geometry";
import type { AssistPointer } from "./AssistPointer";

export type Awaitable<T> = T | Promise<T>;

/** A rectangle of the window (a getBoundingClientRect). */
export type ClientRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

/** How a card's work stands. "unknown": a paid result nobody knows about. */
export type CardState =
  | "idle"
  | "working"
  | "done"
  | "failed"
  | "unknown"
  | "paused";

export type CardActivity = {
  /** A card that generates: its status (gen.ts genStatus, null is "idle"). A
   * 镜头: its pictures. A 成片: its film. A 文字稿: "working" while it is being
   * split or 一键做成视频 runs on it. Other cards: "idle". */
  state: CardState;
  /** A 镜头: its video clip. */
  clip?: CardState;
  /** A 文字稿: the step it is at (nextStep.ts STEP_KEYS), or "done". */
  step?: string;
  /** A card that generates whose state is "failed": why, in the words the card
   * itself shows. */
  error?: string;
  /** A card that generates: the results the last request it holds has brought.
   * (A finished request is forgotten: a failed one that is kept, or one of
   * unknown result, may be older than the newest.) */
  brought?: string[];
  /** What that request made can still be had for nothing. */
  recoverable?: boolean;
};

/** A control the person can see and the assistant may be able to use. */
export type PageControl = {
  /** Made by the page ("c1", "c2"…): the same for the same control while it is
   * there, never used again for another one. */
  id: string;
  /** "button", "menuitem", "textbox", "select", "checkbox"… */
  role: string;
  /** What the person reads or a screen reader says. */
  name: string;
  /** "toolbar", "card", "composer", "menu", "dialog", "zoom"… */
  where: string;
  /** Words for how it stands (pressed, value, why it is off). */
  state?: string;
  /** Switched off: it cannot be used now. */
  off?: boolean;
  /** The card it belongs to (its own buttons, its composer). */
  cardID?: string;
  /** Spec §5.2: confirms, spends, deletes, exports, changes a key or leaves the
   * canvas. Listed, never pressed or typed into by the assistant. */
  personOnly?: boolean;
  /** A key or password field. The page does not list them; this is the belt:
   * the world drops and refuses what carries it. */
  secret?: boolean;
  /** A text field typeInto can fill. */
  fillable?: boolean;
};

export type PageDialog = {
  title: string;
  /** It needs the person: a cost confirmation, a delete question, any
   * actions.confirm, the save conflict, the leave question. */
  personOnly: boolean;
  /** What it shows now, only to tell whether it changed. */
  content?: string;
};

/** Something the person did on the canvas, in coarse words. */
export type PersonAct = {
  act:
    | "added"
    | "deleted"
    | "moved"
    | "resized"
    | "edited"
    | "chose"
    | "linked"
    | "unlinked"
    | "selected"
    | "arranged"
    | "undid"
    | "redid"
    | "confirmed"
    | "declined";
  cardID?: string;
  /** linked / unlinked: the card that takes (cardID is the one that gives). */
  otherID?: string;
  /** confirmed / declined: what the confirmation asked. */
  title?: string;
};

/** A real (isTrusted) press or Escape of the person, as it happens; and "act":
 * they did something to the canvas page, outside the assistant's interface (a
 * press on a card or a control, typing, a command key, a paste or a drop).
 * Looking around (the wheel, the pointer, the empty canvas, keys that only move
 * or are held) is none. */
export type PersonInput =
  | { kind: "press"; cardID?: string; controlID?: string }
  | { kind: "escape" }
  | { kind: "act" };

export type ActResult = { ok: true } | { ok: false; reason: string };

/** Frames of a finished video as one JPEG (a data: address): four of them, or
 * the one asked for. */
export type ClipFrames =
  | {
      ok: true;
      data: string;
      /** When in the video each frame is, in seconds. */
      times: number[];
      /** How long the video is, in seconds. */
      duration: number;
    }
  | { ok: false; reason: string };

export type KeptPicture =
  | { ok: true; id: string }
  | { ok: false; reason: string };

export type AddRequest = {
  kind: "script" | "group" | GenKind;
  /** Put the new card in free space beside this one. */
  near?: string;
  /** The 文字稿's text, the prompt, or the group's name. */
  text?: string;
  /** Cards to link into a new card that generates, in this order. */
  links?: string[];
  /** The options of a new card that generates, checked already. */
  options?: GenPatch;
};

export type AddResult =
  | {
      ok: true;
      id: string;
      /** Links of the request that were not made, each with the page's words. */
      refused: { from: string; reason: string }[];
    }
  | { ok: false; reason: string };

/** What became of a confirmation: the person's choice, or "withdrawn" when the
 * turn ended while it was open and it was closed for that. */
export type Verdict = "confirmed" | "declined" | "withdrawn";

export type PressResult =
  | {
      ok: true;
      /** The press opened an app confirmation: what the person chooses in it. */
      decision?: Promise<Verdict>;
    }
  | { ok: false; reason: string };

export type RemovalPlan =
  | { ok: true; /** Every card that would go, dependents too. */ ids: string[] }
  | { ok: false; reason: string };

/** What a request for a generation is told of the turn it is part of. */
export type GenTurn = {
  /** Aborted: the confirmation is not opened any more, and one that is open and
   * not yet answered is closed. */
  signal: AbortSignal;
  /** The plan is there. repeat: the card is exactly as it was for its newest
   * request. False keeps the confirmation closed ("unchanged"). */
  planned(plan: { repeat: boolean }): boolean;
  /** The confirmation has opened: from here on it is the person's. (Not
   * called for a request that is turned down before its window.) */
  opening(): void;
};

/** What useGenCards.send resolves to. */
export type GenDecision = Verdict | "unchanged" | { blocked: string };

export interface AssistPage {
  // ---- reads ----------------------------------------------------------------
  /** The canvas's name and 画面比例. */
  info(): { name: string; ratio: string };
  doc(): { cards: CanvasCard[]; links: CanvasLink[] };
  /** Where the view is, or is going to when a glide is under way. */
  view(): View;
  /** The part of the stage in sight (not under the panel), in the window:
   * left and top are the stage's own, the size is live.current.size. */
  area(): ClientRect;
  selection(): ReadonlySet<string>;
  /** Cards that are the person's just now: dragged or resized, edited in place,
   * or being typed in (the focus is in the card's composer). */
  inUse(): ReadonlySet<string>;
  /** When the person last pressed, dragged, wheeled or typed on the canvas, on
   * the clock of the world's now() (Date.now by default); now while a press is
   * held; 0 when never. */
  lastTouch(): number;
  activity(cardID: string): CardActivity;
  /** Pictures asked for from the toolbar (生成图片) are still being made: they
   * are places kept on the canvas, not cards, until they arrive. A request that
   * failed, is held back or was never sent is not being made. */
  generating(): boolean;
  /** One sentence on what is wrong with the form of a 视频卡片's prompt for
   * the canvas's video model, with this many pictures linked in and this many
   * seconds; "" when it has the form or the model needs none (an empty prompt
   * is "" only for those). Rejects when it cannot be asked. */
  checkVideoPrompt(
    prompt: string,
    pictures: number,
    seconds: number,
  ): Promise<string>;
  /** The controls in sight: the toolbar, the buttons of cards in view, an open
   * menu, an open app dialog. While a modal dialog is open, only its own. */
  controls(): PageControl[];
  /** Where a listed control is now; null when it is gone. */
  controlRect(id: string): ClientRect | null;
  /** The app dialog or window that is open, if any. */
  dialog(): PageDialog | null;
  /** What the person did since the last call, oldest first; forgets it. */
  takePersonActs(): PersonAct[];
  /** Every press on a card or listed control and every Escape of the person on
   * the canvas page (not in the panel), and every "act" of theirs there. The
   * world decides what is a takeover. Returns the unsubscribe. */
  onPersonInput(listener: (input: PersonInput) => void): () => void;

  // ---- looking at a video (nothing on the canvas changes) --------------------
  /** The language model takes pictures: no frames are made for one that does
   * not. */
  sees(): boolean;
  /** Frames of a finished video, made offscreen: four across it, or with `at`
   * the one at that second. Gives up when the signal aborts. */
  captureClip(
    clipID: string,
    at: number | undefined,
    signal: AbortSignal,
  ): Promise<ClipFrames>;
  /** Keeps those frames in the program's memory for the model to be shown; the
   * id goes with a tool result. */
  keepPicture(data: string): Promise<KeptPicture>;

  // ---- acts on the document (at once, one undo step each) ---------------------
  /** Adds a card with its text and links, without selecting or focusing it.
   * The page chooses the place. One undo step for all of it. */
  addCard(request: AddRequest): AddResult;
  /** Writes the whole text of a 文字稿 or the whole prompt of a card that
   * generates. Calls with the same `step` are one undo step together. */
  writeText(cardID: string, text: string, step: string): ActResult;
  /** Values are already checked; nothing to change is ok. */
  setOptions(cardID: string, patch: GenPatch): ActResult;
  /** Links as the person's drag does, with the page's own rules and words. */
  link(fromID: string, toID: string): ActResult;
  unlink(linkID: string): ActResult;
  /** Top left corners in canvas units. A moved 分组 takes along its members that
   * are not named themselves, as a drag does. */
  move(moves: { id: string; x: number; y: number }[]): ActResult;
  /** 整理画布, without its toast and without moving the view. Already tidy is
   * ok; refused when empty, while a card is edited or 一键做成视频 runs. */
  arrange(): ActResult;
  /** What deleting these cards would take with it, or why it is refused now. */
  removalPlan(ids: string[]): RemovalPlan;
  /** Deletes them (the person has allowed it). */
  remove(ids: string[]): ActResult;

  // ---- acts that need the page's windows --------------------------------------
  /** genCards.send(id): opens the app's own cost confirmation and resolves to
   * what the person decided. Never presses it. The confirmation waits for a
   * pause while the person types, and does not open once the turn is aborted. */
  requestGeneration(cardID: string, turn: GenTurn): Promise<GenDecision>;
  /** Brings these cards into sight (no selection, no focus); nothing when they
   * are all in sight. view() answers the new view at once. */
  reveal(ids: string[]): void;
  /** Presses a listed control without moving the focus. Not in a window, list
   * or menu that the person has opened or used; waits while they type, and is
   * not done once the signal is aborted. A confirmation that the press opened
   * and the person has not confirmed is closed when the signal aborts (so too
   * for typeInto and pressKey). */
  pressControl(id: string, signal?: AbortSignal): Awaitable<PressResult>;
  /** Replaces the text of a listed text field, the same way as a press: a
   * field may take the text at once and ask the person about it. */
  typeInto(
    id: string,
    text: string,
    signal?: AbortSignal,
  ): Awaitable<PressResult>;
  /** To the open menu or dialog, else the focused control. Waits while the
   * person types; refused in a window or menu of theirs, and where the key
   * would press what only the person may or what is not listed. */
  pressKey(
    key: "Escape" | "Enter",
    signal?: AbortSignal,
  ): Awaitable<PressResult>;
}

/** The part of the drawn pointer (AssistPointer.ts) the world uses. */
export type WorldPointer = Pick<
  AssistPointer,
  "moveTo" | "act" | "ring" | "setPhase" | "takeover"
>;
