// Linking cards by the handle (0.9.16). The pointer hook runs the gesture and
// tells this one where the line's end is; this one marks the cards that may take
// the link, makes it, and on blank canvas opens the add menu for a card that is
// linked already. Every way of linking two cards that are there goes through
// `link` (the handle, Alt-drop, the selection bar), so all refuse alike.
import {
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from "react";
import type { CanvasCard } from "../api";
import { useI18n } from "../i18n";
import type { CanvasPoint } from "./addCard";
import {
  canLinkFrom,
  cardUnder,
  closedSlot,
  freeOfSlot,
  judgeLink,
  linkableKinds,
  type Refusal,
} from "./connect";
import { visibleRect, type Size, type View } from "./geometry";
import type { Doc, History } from "./history";
import { linkByDrop, MAX_REFERENCES, type LinkRole } from "./script";
import type { AddMenuRequest } from "./useCanvasMenu";

/** What the pointer hook asks of this one. */
export type ConnectApi = {
  /** A press on the handle of this card: false when no link can start now. */
  begin: (id: string) => boolean;
  /** The line's end is at this canvas point; `inside` as for `end`. */
  move: (p: CanvasPoint, inside: boolean) => void;
  /**
   * The pointer was let go. `moved`: it was dragged (else it was a press on the
   * handle). `inside`: over the canvas, not over a bar lying on it.
   */
  end: (at: CanvasPoint, moved: boolean, inside: boolean) => void;
  cancel: () => void;
  /** Link two cards that are there; a refusal is told. */
  link: (a: string, b: string) => void;
  /** Why the two cannot be linked now, in words; "" when they can. `d`: in
   * that document (a card not on the canvas yet). */
  refusal: (a: string, b: string, d?: Doc) => string;
};

/** `over`: the card under the end; `menu`: the line waits for the add menu. */
type Drawn = {
  source: string;
  over: string;
  blank: boolean;
  menu: boolean;
  /** The words by the pointer go to its left, or above it: no room otherwise. */
  left?: boolean;
  up?: boolean;
};

/** What a link of each role says when made, and before it is let go. */
const DONE = {
  character: "canvas.connect.doneCharacter",
  reference: "canvas.connect.doneReference",
  input: "canvas.connect.doneInput",
} as const satisfies Record<LinkRole, string>;
const DROP = {
  character: "canvas.connect.dropCharacter",
  reference: "canvas.connect.dropReference",
  input: "canvas.connect.dropInput",
} as const satisfies Record<LinkRole, string>;

/** Where a link starts: the handle, in the middle of the card's right edge. */
const startOf = (c: CanvasCard) => ({ x: c.x + c.w, y: c.y + c.h / 2 });

export function useCanvasConnect({
  root,
  hist,
  view,
  live,
  doc,
  splitting,
  blocked,
  change,
  announce,
  notification,
  openAdd,
}: {
  root: RefObject<HTMLElement | null>;
  hist: MutableRefObject<History>;
  view: MutableRefObject<View>;
  live: MutableRefObject<{ size: Size }>;
  doc: Doc;
  /** This script is being split again: its 镜头 are about to be replaced. */
  splitting: (scriptID: string) => boolean;
  /** No link now: a window, the 新手指引 or the save conflict has the floor. */
  blocked: () => boolean;
  change: (next: Doc) => void;
  announce: (words: string) => void;
  notification: { info: (m: { message: string; duration?: number }) => void };
  openAdd: (request: AddMenuRequest) => boolean;
}) {
  const { t } = useI18n();
  const [drawn, setDrawn] = useState<Drawn | null>(null);
  const shown = useRef<Drawn | null>(null);
  const source = useRef("");
  const end = useRef<CanvasPoint>({ x: 0, y: 0 });
  const line = useRef<SVGLineElement>(null);
  const tail = useRef<HTMLDivElement>(null);

  const draw = (next: Drawn | null) => {
    shown.current = next;
    setDrawn(next);
  };
  const cardOf = (id: string) =>
    hist.current.present.cards.find((c) => c.id === id);

  /** `from`: the card dragged, for the words that depend on it. */
  const words = (r: Refusal, from?: CanvasCard) => {
    switch (r.why) {
      case "gone":
        return "";
      case "pair":
        return t("canvas.connect.notTarget");
      case "needImage":
        return t(
          from?.kind === "script"
            ? "canvas.connect.scriptTargets"
            : "canvas.connect.needImage",
        );
      case "cantTake":
        return t("canvas.connect.cantTake");
      case "cycle":
        return t("canvas.connect.cycle");
      case "pictures":
        return t("canvas.connect.picturesFull", { max: r.max });
      case "texts":
        return t("canvas.connect.textsFull", { max: r.max });
      case "linked":
        return t("canvas.connect.linked");
      case "splitting":
        return t("canvas.connect.splitting");
      case "full":
        return r.shared > 0
          ? t("canvas.slot.fullShared", {
              max: MAX_REFERENCES,
              shared: r.shared,
            })
          : t("canvas.slot.full", { max: MAX_REFERENCES });
    }
  };
  const tell = (r: Refusal, from?: CanvasCard) => {
    const message = words(r, from);
    if (message) notification.info({ message, duration: 4 });
  };

  const refusal = (a: string, b: string, d = hist.current.present) => {
    const v = judgeLink(d, a, b, splitting);
    return v.ok
      ? ""
      : words(
          v,
          d.cards.find((c) => c.id === a),
        );
  };
  const link = (a: string, b: string) => {
    const d = hist.current.present;
    const v = judgeLink(d, a, b, splitting);
    if (!v.ok) return tell(v, cardOf(a));
    change(linkByDrop(d, cardOf(a)!, cardOf(b)!));
    announce(t(DONE[v.role]));
  };

  /** The add menu at a canvas point, its card to be linked with `id`. */
  const openLinked = (id: string, at: CanvasPoint) => {
    const card = cardOf(id);
    if (!card || !canLinkFrom(card)) return draw(null);
    const closed = closedSlot(hist.current.present, card, splitting);
    // A full slot takes no more pictures; a card that generates can still be made.
    const kinds = linkableKinds(card).filter((k) => !closed || freeOfSlot(k));
    if (closed && !kinds.length) {
      draw(null);
      return tell(closed);
    }
    end.current = at;
    draw({ source: id, over: "", blank: false, menu: true });
    const opened = openAdd({
      at,
      linkFrom: id,
      kinds,
      onClose: () => {
        if (shown.current?.menu) draw(null);
      },
    });
    if (!opened) draw(null);
  };

  const api: ConnectApi = {
    begin: (id) => {
      const card = cardOf(id);
      if (blocked() || !card || !canLinkFrom(card)) return false;
      source.current = id;
      draw(null);
      return true;
    },
    move: (p, inside) => {
      end.current = p;
      const d = hist.current.present;
      const id = source.current;
      const under = inside
        ? cardUnder(d.cards, p, (c) => judgeLink(d, id, c.id, splitting).ok)
        : null;
      const v = view.current;
      const next = {
        source: id,
        over: under && under.id !== id ? under.id : "",
        blank: inside && !under,
        menu: false,
        left: p.x * v.k + v.x > live.current.size.w - 290,
        up: p.y * v.k + v.y > live.current.size.h - 90,
      };
      const was = shown.current;
      if (
        !was ||
        was.over !== next.over ||
        was.blank !== next.blank ||
        was.left !== next.left ||
        was.up !== next.up ||
        was.menu
      )
        draw(next);
      line.current?.setAttribute("x2", String(p.x));
      line.current?.setAttribute("y2", String(p.y));
      if (tail.current)
        tail.current.style.transform = `translate(${p.x}px, ${p.y}px)`;
    },
    end: (at, moved, inside) => {
      const id = source.current;
      source.current = "";
      const d = hist.current.present;
      const card = cardOf(id);
      draw(null);
      // (A window may have opened while the line was out: a save conflict.)
      if (!card || blocked()) return;
      if (!moved) return fromHandle(id);
      if (!inside) return;
      const under = cardUnder(
        d.cards,
        at,
        (c) => judgeLink(d, id, c.id, splitting).ok,
      );
      if (!under) openLinked(id, at);
      else if (under.id !== id) link(id, under.id);
    },
    cancel: () => {
      source.current = "";
      draw(null);
    },
    link,
    refusal,
  };

  /** A press on the handle, or Enter or Space on it: the menu beside the card. */
  const fromHandle = (id: string) => {
    const c = cardOf(id);
    if (!c) return;
    const v = view.current;
    const seen = visibleRect(v, live.current.size, 0);
    const from = startOf(c);
    openLinked(id, {
      x: Math.min(from.x + 48 / v.k, seen.x + seen.w - 24 / v.k),
      y: Math.max(
        seen.y + 24 / v.k,
        Math.min(from.y, seen.y + seen.h - 24 / v.k),
      ),
    });
  };
  const fromKey = useRef(fromHandle);
  fromKey.current = fromHandle;

  // Enter or Space on the handle (a pointer's press is the pointer hook's, which
  // captures the pointer: no click reaches the button).
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onClick = (e: MouseEvent) => {
      if (e.detail !== 0) return;
      const id = (e.target as Element)
        .closest("[data-link-handle]")
        ?.closest<HTMLElement>("[data-card]")?.dataset.card;
      if (id) fromKey.current(id);
    };
    el.addEventListener("click", onClick);
    return () => el.removeEventListener("click", onClick);
  }, [root]);

  // The words by the pointer: what letting go here does, or why nothing.
  const say = (d: Drawn) => {
    if (d.blank) {
      const card = doc.cards.find((c) => c.id === d.source);
      const closed =
        card &&
        !linkableKinds(card).some(freeOfSlot) &&
        closedSlot(doc, card, splitting);
      return closed
        ? { words: words(closed), off: true }
        : { words: t("canvas.connect.dropNew"), off: false };
    }
    if (!d.over) return null;
    const source = doc.cards.find((c) => c.id === d.source);
    const v = judgeLink(doc, d.source, d.over, splitting);
    if (!v.ok) return { words: words(v, source), off: true };
    return { words: t(DROP[v.role]), off: false };
  };

  // Drawn inside the canvas layer (canvas units).
  let element: ReactNode = null;
  const from = drawn && doc.cards.find((c) => c.id === drawn.source);
  if (drawn && from) {
    const a = startOf(from);
    const b = end.current;
    const label = drawn.menu ? null : say(drawn);
    element = (
      <>
        {!drawn.menu &&
          doc.cards.map((c) => {
            if (c.id === from.id || c.kind === "group") return null;
            const ok = judgeLink(doc, from.id, c.id, splitting).ok;
            return (
              <div
                key={c.id}
                className={
                  "canvas-connect-mark " +
                  (ok ? "is-target" : "is-off") +
                  (drawn.over === c.id ? " is-over" : "")
                }
                data-connect={c.id}
                aria-hidden="true"
                style={{
                  transform: `translate(${c.x}px, ${c.y}px)`,
                  width: c.w,
                  height: c.h,
                }}
              />
            );
          })}
        <svg className="canvas-connect-line" aria-hidden="true">
          <line ref={line} x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
        </svg>
        {!drawn.menu && (
          <div
            ref={tail}
            className={
              "canvas-connect-tail" +
              (drawn.left ? " is-left" : "") +
              (drawn.up ? " is-up" : "")
            }
            aria-hidden="true"
            style={{ transform: `translate(${b.x}px, ${b.y}px)` }}
          >
            {label && (
              <span className={label.off ? "is-off" : undefined}>
                {label.words}
              </span>
            )}
          </div>
        )}
      </>
    );
  }

  return { api, element };
}
