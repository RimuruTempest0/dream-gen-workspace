// The controls the person can see on the canvas, for the assistant (spec 0.9.18
// §5.2, §5.4): the buttons and fields of the toolbar, the bars, the cards in
// sight, the open menu and the app dialog opened from the canvas, with the names
// a screen reader would say and the marks that keep what only the person may do
// out of the assistant's reach. A port of the reference's collect / label /
// visibility (assistControl.ts) with Ant Design's selectors. It reads the
// document only: nothing here presses anything, and nothing is written to the
// elements (their ids are kept in a WeakMap).
import table from "../i18n/messages/assistWorld.json" with { type: "json" };
import type { ClientRect, PageControl, PageDialog } from "./page";

/** Marks the canvas's own code puts on elements. */
export const MARKS = {
  /** Only the person may press it: it spends, confirms, deletes, exports,
   * changes a connection or leaves the canvas. */
  person: "[data-assist-person]",
  /** The assistant has a tool of its own for it, or it would change the
   * person's selection, focus, open editor or pointer mode: not listed. */
  skip: "[data-assist-skip]",
  /** The assistant's own panel and pointer. */
  ui: "[data-assist-ui]",
  /** A line under a menu entry's name (canvas/assistMarks.ts): what it does
   * ("about") or why it is off ("off"). Told as its state, not its name. */
  note: "[data-assist-note]",
} as const;

/** A dialog that is the person's whole (rootClassName of its Modal). */
export const PERSON_DIALOG = "assist-person-dialog";
/** A window the canvas opened (rootClassName of its Modal). */
export const CANVAS_DIALOG = "canvas-dialog";

// ---- what only the person may do ---------------------------------------------

export type ControlFacts = {
  /** A button of an app confirmation (actions.confirm, modal.confirm). */
  confirmButton: boolean;
  /** Marked data-assist-person. */
  marked: boolean;
  /** Inside a dialog that is the person's (the save conflict, the leave question). */
  personDialog: boolean;
  /** A danger button or menu item. */
  danger: boolean;
  /** A link: it leaves the canvas or the program. */
  link: boolean;
  /** A file chooser. */
  file: boolean;
};

export const isPersonOnly = (f: ControlFacts) =>
  f.confirmButton || f.marked || f.personDialog || f.danger || f.link || f.file;

// The words that name a key or a password, in all five languages (a "|" between
// them in the text table: a field may be named in another than the interface's).
const SECRET_NAMES = Object.values(
  table as Record<string, Record<string, string>>,
)
  .flatMap((language) => language["assistWorld.secretNames"].split("|"))
  .map(plain);

/** Lower case, and "API_Key", "api-key" and "API Key" alike. */
function plain(text: string) {
  return text.toLowerCase().replace(/[\s_-]+/g, "");
}

/** A field whose words are a key or a password: never listed, never filled. */
export function isSecretName(name: string): boolean {
  const said = plain(name);
  return SECRET_NAMES.some((word) => said.includes(word));
}

const DANGER =
  ".ant-btn-dangerous, .is-danger, .ant-dropdown-menu-item-danger, .ant-menu-item-danger";

export function factsOf(el: Element): ControlFacts {
  return {
    confirmButton: !!el.closest(".ant-modal-confirm-btns"),
    // (On the control, round it, or in it: a menu's item has its label inside.)
    marked: !!(el.closest(MARKS.person) || el.querySelector(MARKS.person)),
    personDialog: !!el.closest(`.${PERSON_DIALOG}`),
    danger: !!el.closest(DANGER),
    link: !!el.closest("a[href]"),
    file: el instanceof HTMLInputElement && el.type === "file",
  };
}

export const isPersonControl = (el: Element) => isPersonOnly(factsOf(el));

// ---- what can be seen ---------------------------------------------------------

const style = (el: Element) => window.getComputedStyle(el);

export function visible(el: Element): boolean {
  if (!el.isConnected || !el.getClientRects().length) return false;
  if (style(el).visibility === "hidden") return false;
  if (el.closest("[hidden], [aria-hidden='true'], [inert]")) return false;
  return true;
}

/** A box's part inside another, or null when there is none. */
function cut(a: ClientRect, b: ClientRect): ClientRect | null {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const width = Math.min(a.left + a.width, b.left + b.width) - left;
  const height = Math.min(a.top + a.height, b.top + b.height) - top;
  return width > 1 && height > 1 ? { left, top, width, height } : null;
}

/** In the window, and not under something else (a card drawn under the open
 * panel is in the document and not in sight). */
function inSight(el: Element): boolean {
  const view = {
    left: 0,
    top: 0,
    width: window.innerWidth,
    height: window.innerHeight,
  };
  const part = cut(el.getBoundingClientRect(), view);
  // The toolbar scrolls sideways in a narrow window: what it holds can all be
  // used.
  if (el.closest(".canvas-toolbar")) return true;
  if (!part) return false;
  const hit = document.elementFromPoint(
    part.left + part.width / 2,
    part.top + part.height / 2,
  );
  return !!hit && (el.contains(hit) || !!hit.closest("label")?.contains(el));
}

// ---- windows ------------------------------------------------------------------

/** The app dialog on top, if one is open (a closing one is gone already). */
export function topDialog(): HTMLElement | null {
  const open = [...document.querySelectorAll<HTMLElement>(".ant-modal-wrap")]
    .filter((wrap) => !wrap.closest(MARKS.ui))
    .filter((wrap) => dialogOpen(wrap));
  return open.at(-1) ?? null;
}

export function dialogOpen(wrap: HTMLElement): boolean {
  if (!wrap.isConnected || style(wrap).display === "none") return false;
  const box = wrap.querySelector(".ant-modal");
  return !!box && !/-leave(\s|-|$)/.test(box.className);
}

/** Opened from the canvas: in the editor, or marked so, or an app confirmation. */
function canvasOwns(wrap: HTMLElement, root: HTMLElement): boolean {
  return (
    root.contains(wrap) ||
    !!wrap.closest(`.${CANVAS_DIALOG}`) ||
    !!wrap.querySelector(".ant-modal-confirm")
  );
}

export function dialogInfo(root: HTMLElement): PageDialog | null {
  const wrap = topDialog();
  if (!wrap) return null;
  const title = words(
    wrap.querySelector(".ant-modal-confirm-title, .ant-modal-title"),
  );
  return {
    title,
    content: shown(wrap),
    personOnly:
      !!wrap.querySelector(".ant-modal-confirm") ||
      !!wrap.closest(`.${PERSON_DIALOG}`) ||
      // Not the canvas's: not the assistant's to touch.
      !canvasOwns(wrap, root),
  };
}

/** A counter of the seconds that have gone by: it moves by itself. */
const CLOCKS = "[data-draft-elapsed]";

/** The words of an element, those of the parts that `apart` matches left
 * out. */
function wordsBut(el: Element, apart: string): string {
  let text = "";
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode())
    if (!node.parentElement?.closest(apart)) text += node.textContent;
  return clean(text);
}

/** What a window shows, for telling whether it changed: its words and its
 * pictures. */
const shown = (wrap: HTMLElement) =>
  [
    wordsBut(wrap, CLOCKS),
    ...[...wrap.querySelectorAll("img")].map((img) => img.getAttribute("src")),
  ].join(" ");

const POPUPS =
  ".ant-dropdown:not(.ant-dropdown-hidden), .ant-select-dropdown:not(.ant-select-dropdown-hidden), .ant-popover:not(.ant-popover-hidden)";
const TRIGGERS =
  ".ant-dropdown-open, .ant-select-open, .ant-popover-open, [aria-haspopup][aria-expanded='true']";

/** The lists and menus that something in `scope` has open. */
export function openPopups(scope: HTMLElement): HTMLElement[] {
  const triggers = [...scope.querySelectorAll(TRIGGERS)].filter(
    (el) => !el.closest(MARKS.ui),
  );
  // (A list the person opened on something only they may choose stays theirs.)
  if (!triggers.length || triggers.some(isPersonControl)) return [];
  return [...document.querySelectorAll<HTMLElement>(POPUPS)].filter(
    (popup) =>
      !popup.closest(MARKS.ui) &&
      visible(popup) &&
      !/-leave(\s|-|$)/.test(popup.className),
  );
}

// ---- the windows and menus that can be open -----------------------------------

const SURFACES = `.ant-modal-wrap, .canvas-menu, ${POPUPS}`;

/** The window, list or menu this element is in. */
export const surfaceOf = (el: Element) => el.closest<HTMLElement>(SURFACES);

export function surfaceOpen(el: HTMLElement): boolean {
  if (el.classList.contains("ant-modal-wrap")) return dialogOpen(el);
  return visible(el) && !/-leave(\s|-|$)/.test(el.className);
}

export const openSurfaces = () =>
  [...document.querySelectorAll<HTMLElement>(SURFACES)].filter(
    (el) => !el.closest(MARKS.ui) && surfaceOpen(el),
  );

// ---- names and states ---------------------------------------------------------

const clean = (text: string) => text.replace(/\s+/g, " ").trim();
const words = (el: Element | null | undefined) =>
  el ? clean(el.textContent ?? "") : "";

const byIds = (ids: string | null) =>
  clean(
    (ids ?? "")
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => words(document.getElementById(id)))
      .join(" "),
  );

function nameOf(el: HTMLElement): string {
  // An antd select is named by its inner box.
  const field = el.classList.contains("ant-select")
    ? (el.querySelector<HTMLInputElement>("input") ?? el)
    : el;
  const own =
    clean(field.getAttribute("aria-label") ?? "") ||
    byIds(field.getAttribute("aria-labelledby"));
  if (own) return own;
  if (
    field instanceof HTMLInputElement ||
    field instanceof HTMLTextAreaElement ||
    field instanceof HTMLSelectElement
  ) {
    const label = words(field.labels?.[0]);
    if (label) return label;
    return clean(field.title || field.getAttribute("placeholder") || "");
  }
  return wordsBut(el, MARKS.note) || clean(el.getAttribute("title") ?? "");
}

function roleOf(el: HTMLElement): string {
  if (el.classList.contains("ant-select")) return "select";
  const role = el.getAttribute("role");
  if (role) return role;
  if (el instanceof HTMLTextAreaElement) return "textbox";
  if (el instanceof HTMLInputElement)
    return el.type === "checkbox" || el.type === "radio" ? el.type : "textbox";
  if (el instanceof HTMLAnchorElement) return "link";
  if (el.classList.contains("ant-select-item-option")) return "option";
  return "button";
}

export function isOff(el: HTMLElement): boolean {
  return (
    el.matches(":disabled") ||
    el.getAttribute("aria-disabled") === "true" ||
    el.classList.contains("ant-select-disabled") ||
    !!el.closest(".ant-dropdown-menu-item-disabled, .canvas-menu-is-off")
  );
}

/** Text can be typed into it. */
export function isFillable(el: Element): el is HTMLInputElement {
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (!(el instanceof HTMLInputElement)) return false;
  return (
    ["text", "search", "number", ""].includes(el.getAttribute("type") ?? "") &&
    !el.readOnly &&
    !el.disabled &&
    !el.closest(".ant-select")
  );
}

export function isSecret(el: Element): boolean {
  if (el instanceof HTMLInputElement) {
    if (el.type === "password") return true;
    if (/password/i.test(el.autocomplete)) return true;
  }
  return isFillable(el) && isSecretName(nameOf(el as HTMLElement));
}

function stateOf(el: HTMLElement, off: boolean): string {
  const parts: string[] = [];
  const pressed = el.getAttribute("aria-pressed");
  if (pressed) parts.push(pressed === "true" ? "pressed" : "not pressed");
  if (
    el.getAttribute("aria-checked") === "true" ||
    (el instanceof HTMLInputElement && el.checked)
  )
    parts.push("checked");
  if (el.getAttribute("aria-selected") === "true") parts.push("selected");
  if (el.getAttribute("aria-expanded") === "true") parts.push("open");
  if (el.classList.contains("ant-select"))
    parts.push(
      `value: ${words(el.querySelector(".ant-select-selection-item"))}`,
    );
  else if (isFillable(el) && el.value)
    parts.push(`value: ${clean(el.value).slice(0, 40)}`);
  if (off) {
    const why = byIds(el.getAttribute("aria-describedby"));
    if (why) parts.push(why);
  }
  // A menu entry's own lines; why it is off first, as the state is cut short.
  for (const kind of ["off", "about"])
    for (const line of el.querySelectorAll(`[data-assist-note="${kind}"]`))
      parts.push(words(line));
  return parts.join(", ");
}

function whereOf(el: Element): string {
  if (el.closest(".ant-modal-wrap")) return "dialog";
  if (el.closest(`.canvas-menu, ${POPUPS}`)) return "menu";
  if (el.closest("[data-composer]")) return "composer";
  if (el.closest(".canvas-toolbar")) return "toolbar";
  if (el.closest(".canvas-selection-bar")) return "selection";
  if (el.closest(".canvas-blank")) return "empty canvas";
  if (el.closest("[data-card]")) return "card";
  if (el.closest(".canvas-zoom")) return "zoom";
  if (el.closest(".canvas-bar")) return "header";
  return "canvas";
}

/** The card a control belongs to. */
export const cardOfElement = (el: Element): string | undefined =>
  el.closest<HTMLElement>("[data-card]")?.dataset.card ??
  el.closest<HTMLElement>("[data-composer]")?.dataset.composer;

// ---- collecting ---------------------------------------------------------------

const CANDIDATES = [
  "button",
  "a[href]",
  "textarea",
  "input:not([type='hidden'])",
  "select",
  ".ant-select",
  ".ant-select-item-option",
  ...[
    "button",
    "menuitem",
    "menuitemradio",
    "tab",
    "checkbox",
    "radio",
    "switch",
  ].map((role) => `[role='${role}']`),
].join(", ");

export type Controls = {
  /** The controls in sight now, those nearest `near` (the assistant's work)
   * first. With a dialog open, only its own. */
  collect(near: { x: number; y: number } | null): PageControl[];
  /** The element of a listed control while it is there and can be seen. */
  element(id: string): HTMLElement | null;
  /** The id of the listed control this element is, or is in. */
  idOf(el: Element): string | undefined;
  /** It is one that would be listed now. */
  lists(el: HTMLElement): boolean;
};

export function createControls(root: () => HTMLElement | null): Controls {
  const ids = new WeakMap<Element, string>();
  const elements = new Map<string, WeakRef<HTMLElement>>();
  let count = 0;

  const idFor = (el: HTMLElement) => {
    let id = ids.get(el);
    if (!id) {
      id = `c${++count}`;
      ids.set(el, id);
      elements.set(id, new WeakRef(el));
    }
    return id;
  };

  /** Where to look, or nowhere when the open dialog is not the canvas's. */
  function scopes(): HTMLElement[] {
    const editor = root();
    if (!editor) return [];
    const dialog = topDialog();
    if (dialog)
      return canvasOwns(dialog, editor) ? [dialog, ...openPopups(dialog)] : [];
    return [editor, ...openPopups(editor)];
  }

  function listed(el: HTMLElement): boolean {
    if (el.closest(`${MARKS.ui}, ${MARKS.skip}`)) return false;
    if (el.querySelector(MARKS.skip)) return false;
    // The canvas itself, and the parts of a composite control.
    if (el.matches(".canvas-stage, .canvas-card")) return false;
    if (el.closest(".ant-select") && !el.matches(".ant-select")) return false;
    // A wrapper that only carries a role for a button inside it.
    if (!el.matches("button, input, textarea, a") && el.querySelector("button"))
      return false;
    return visible(el) && !isSecret(el) && inSight(el);
  }

  return {
    collect(near) {
      const seen = new Set<Element>();
      const found: { c: PageControl; d: number; i: number }[] = [];
      for (const scope of scopes())
        for (const el of scope.querySelectorAll<HTMLElement>(CANDIDATES)) {
          if (seen.has(el)) continue;
          seen.add(el);
          if (!listed(el)) continue;
          const name = nameOf(el);
          if (!name) continue;
          const off = isOff(el);
          const state = stateOf(el, off);
          const cardID = cardOfElement(el);
          const at = el.getBoundingClientRect();
          found.push({
            c: {
              id: idFor(el),
              role: roleOf(el),
              name,
              where: whereOf(el),
              ...(state ? { state } : {}),
              ...(off ? { off: true } : {}),
              ...(cardID ? { cardID } : {}),
              ...(isPersonControl(el) ? { personOnly: true } : {}),
              ...(isFillable(el) ? { fillable: true } : {}),
            },
            d: near
              ? Math.hypot(
                  at.left + at.width / 2 - near.x,
                  at.top + at.height / 2 - near.y,
                )
              : 0,
            i: found.length,
          });
        }
      for (const [id, ref] of elements) if (!ref.deref()) elements.delete(id);
      return found.sort((a, b) => a.d - b.d || a.i - b.i).map((f) => f.c);
    },
    element(id) {
      const el = elements.get(id)?.deref();
      return el && visible(el) && !el.closest(MARKS.ui) ? el : null;
    },
    idOf(el) {
      for (let at: Element | null = el; at; at = at.parentElement) {
        const id = ids.get(at);
        if (id) return id;
      }
      return undefined;
    },
    lists: (el) =>
      el.matches(CANDIDATES) &&
      scopes().some((scope) => scope.contains(el)) &&
      listed(el),
  };
}
