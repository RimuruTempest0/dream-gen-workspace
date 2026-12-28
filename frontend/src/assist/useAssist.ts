// What the canvas page holds for the 协作助手 (0.9.18): whether collaboration is
// on and its panel shown (remembered while the program runs), its settings, the
// conversation it shows, the drawn pointer on the stage, and showing the cards an
// action row is about.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MutableRefObject,
  type RefObject,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { call } from "../api";
import { t } from "../i18n";
import { useHosted } from "../License";
import type { Size, View } from "../canvas/geometry";
import type { History } from "../canvas/history";
import { VIEW_MS } from "../canvas/useZoomGlide";
import {
  createPointer,
  type AssistPointer,
  type PointerHome,
} from "./AssistPointer";
import type { AssistItem, AssistSession, AssistSettings } from "./contract";
import {
  arrowTip,
  OVERLAY_QUERY,
  showPlan,
  type PointerTimes,
} from "./panelLogic";

/** What SetAssistSettings takes: all four, every time. */
export type AssistPrefs = Pick<
  AssistSettings,
  "lineID" | "voice" | "speak" | "consent"
>;

export const ASSIST_SETTINGS_KEY = ["assist-settings"];
const OPEN_KEY = "canvas-assist-open";
/** The one remembered value: collaboration off, on with the panel hidden, on
 * with the panel shown. */
type Shown = "" | "hidden" | "1";
/** How long the ring of 看看 stays. */
const SHOWN_MS = 2400;

// Desktop QA only (a program built for it has ResetDesktopQA): a spec hands in a
// scripted conversation, gets the pointer to move it itself, and may shorten
// what the pointer waits after a turn.
type QA = {
  session?: AssistSession;
  pointer?: AssistPointer;
  times?: Partial<PointerTimes>;
};
const qa = (): QA | undefined =>
  window.go?.main?.App?.ResetDesktopQA
    ? (window as unknown as { __assistPanelQA?: QA }).__assistPanelQA
    : undefined;

function remembered(): Shown {
  try {
    const kept = sessionStorage.getItem(OPEN_KEY);
    return kept === "1" || kept === "hidden" ? kept : "";
  } catch {
    return "";
  }
}

export function useAssist() {
  const qc = useQueryClient();
  const [shown, setShown] = useState(remembered);
  // The person opened the panel just now: it takes the keyboard. (Not when the
  // canvas is opened with the panel as it was left.)
  const wantFocus = useRef(false);
  // What is typed and not sent stays while the panel is closed.
  const draft = useRef("");

  const query = useQuery<AssistSettings>({
    queryKey: ASSIST_SETTINGS_KEY,
    queryFn: () => call<AssistSettings>("AssistSettings"),
  });
  // The hosted edition has no assistant: no switch, no panel, no frame, and the
  // remembered mode is ignored. (The licence, read by the whole program, says so
  // before the settings have answered.)
  const hosted = useHosted();
  const absent = hosted || !!query.data?.hosted;
  const open = !absent && shown === "1";
  /** Collaboration is on and can send: the frame shows, the header says so.
   * Not before the person has agreed, or while it cannot be used. */
  const live =
    !absent && shown !== "" && !!query.data?.available && query.data.consent;
  const now = useRef({ open, live });
  now.current = { open, live };
  const keep = useCallback((next: Shown) => {
    try {
      sessionStorage.setItem(OPEN_KEY, next);
    } catch {}
    setShown(next);
  }, []);
  /** Shows the panel (turning collaboration on) or hides it. Hidden while
   * nothing can be sent yet, the mode ends with it. */
  const setOpen = useCallback(
    (next: boolean) => {
      wantFocus.current = next;
      keep(next ? "1" : now.current.live ? "hidden" : "");
    },
    [keep],
  );
  const toggle = useCallback(() => setOpen(!now.current.open), [setOpen]);
  /** Collaboration off (结束协作; the page stops the turn and the rest first). */
  const end = useCallback(() => {
    wantFocus.current = false;
    keep("");
  }, [keep]);
  /** Saves some of the four choices; the panel shows them at once. */
  const save = useCallback(
    async (patch: Partial<AssistPrefs>) => {
      const now = qc.getQueryData<AssistSettings>(ASSIST_SETTINGS_KEY);
      if (!now) return;
      const next = { ...now, ...patch };
      qc.setQueryData(ASSIST_SETTINGS_KEY, next);
      try {
        const saved = await call<AssistSettings>("SetAssistSettings", {
          lineID: next.lineID,
          voice: next.voice,
          speak: next.speak,
          consent: next.consent,
        } satisfies AssistPrefs);
        qc.setQueryData(ASSIST_SETTINGS_KEY, saved);
      } catch (e) {
        await qc.invalidateQueries({ queryKey: ASSIST_SETTINGS_KEY });
        throw e;
      }
    },
    [qc],
  );
  const refresh = useCallback(
    () => void qc.invalidateQueries({ queryKey: ASSIST_SETTINGS_KEY }),
    [qc],
  );

  return {
    absent,
    open,
    live,
    setOpen,
    toggle,
    end,
    wantFocus,
    draft,
    settings: query.data,
    settingsError: query.error,
    refresh,
    save,
    // Desktop QA's scripted conversation, when there is one (else the real one
    // is made by useAssistSession).
    scripted: qa()?.session ?? null,
  };
}

export type Assist = ReturnType<typeof useAssist>;

const overlayQuery = () => window.matchMedia(OVERLAY_QUERY);
function watchOverlay(changed: () => void) {
  const media = overlayQuery();
  media.addEventListener("change", changed);
  return () => media.removeEventListener("change", changed);
}
/** A narrow window: the panel lies over the canvas's right edge. */
export function useAssistOverlay() {
  return useSyncExternalStore(watchOverlay, () => overlayQuery().matches);
}

/** The element's box, when some of it is in the window. */
function inSight(selector: string): DOMRect | null {
  const r = document.querySelector(selector)?.getBoundingClientRect();
  return r &&
    r.width > 0 &&
    r.right > 0 &&
    r.bottom > 0 &&
    r.left < window.innerWidth &&
    r.top < window.innerHeight
    ? r
    : null;
}

/** Where the pointer's home is now: the drawing beside the panel's name, or,
 * the panel hidden, the mark on the header's switch. */
function findHome(): PointerHome | null {
  const drawing = inSight(".assist-panel:not(.is-leaving) .assist-home svg");
  if (drawing) return { ...arrowTip(drawing), drawn: true };
  const mark = inSight("[data-assist-toggle] .canvas-assist-icon");
  return (
    mark && {
      x: mark.left + mark.width / 2,
      y: mark.top + mark.height / 2,
      drawn: false,
    }
  );
}

/** The drawn pointer in the element given to `host`, its phase following the
 * conversation's (so the frame and the pointer are right with the panel closed
 * too). `live` lights the frame; `dragging`: the person is moving the view or
 * cards, which takes the ring away; `view`: the canvas's, which carries the
 * pointer while it rests. */
export function useAssistPointer(
  session: AssistSession | null,
  live: boolean,
  dragging: boolean,
  view: View,
) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [pointer, setPointer] = useState<AssistPointer | null>(null);
  useEffect(() => {
    if (!host) return;
    const made = createPointer(host, findHome, () => qa()?.times);
    setPointer(made);
    const hook = qa();
    if (hook) hook.pointer = made;
    return () => {
      made.dispose();
      setPointer(null);
    };
  }, [host]);
  useEffect(() => {
    if (!session || !pointer) return;
    let phase = "";
    const read = () => {
      const next = session.getState().phase;
      if (next === phase) return;
      phase = next;
      pointer.setPhase(next);
    };
    read();
    return session.subscribe(read);
  }, [session, pointer]);
  useEffect(() => pointer?.setLive(live), [pointer, live]);
  // In the frame that moves the cards, so that it does not trail them.
  useLayoutEffect(() => pointer?.follow(view), [pointer, view]);
  // The ring marks a place on the stage and does not travel with it: the
  // person's own pan, zoom or drag takes it away. (看看 moves the view itself,
  // so this goes by what the person does, not by the view moving.)
  useEffect(() => {
    if (dragging) pointer?.ring(null);
  }, [pointer, dragging]);
  useEffect(() => {
    const ground = host?.parentElement;
    if (!ground || !pointer) return;
    const away = (e: Event) => {
      if (!e.isTrusted) return;
      const on = e.target as Element;
      if (e.type === "wheel" || on.closest(".canvas-zoom, .canvas-minimap"))
        pointer.ring(null);
    };
    const how = { capture: true, passive: true };
    ground.addEventListener("wheel", away, how);
    ground.addEventListener("pointerdown", away, how);
    return () => {
      ground.removeEventListener("wheel", away, how);
      ground.removeEventListener("pointerdown", away, how);
    };
  }, [host, pointer]);
  return { host: setHost, pointer };
}

/** What a hidden panel holds up, for the header's button (it is not opened for
 * them): a question or a permission waits for the person, the turn is paused,
 * or, the turn over, the list holds what the panel has not shown ("news"). */
export function useAssistHeld(session: AssistSession | null, open: boolean) {
  // The list as it was while the panel was last open, or, for a conversation
  // first met with the panel hidden, as it was then.
  const seen = useRef<{ of: AssistSession; items: AssistItem[] } | null>(null);
  useEffect(() => {
    if (!session) return;
    const keep = () => {
      seen.current = { of: session, items: session.getState().items };
    };
    // Open: at every change. Hidden: once, after the panel has let go, so that
    // what closing it adds (the microphone's note) is no news. (Declared before
    // the store below, which must find this done.)
    keep();
    return open ? session.subscribe(keep) : undefined;
  }, [session, open]);
  const subscribe = useCallback(
    (changed: () => void) =>
      session ? session.subscribe(changed) : () => undefined,
    [session],
  );
  return useSyncExternalStore(subscribe, () => {
    if (!session) return "";
    const { phase, items } = session.getState();
    if (phase === "asking" || phase === "paused") return phase;
    const kept = seen.current;
    // (An emptied list, a conversation deleted on the way out, holds no reply.)
    return !open &&
      phase === "ready" &&
      items.length &&
      kept?.of === session &&
      kept.items !== items
      ? "news"
      : "";
  });
}

/** The pause at the end of the list is the person's own taking over (`words`:
 * the note it left), which the pointer's note has said already. */
export function takenOver(session: AssistSession | null, words: string) {
  const last = session?.getState().items.at(-1);
  return last?.kind === "note" && last.text === words;
}

/** The 看看 chip: the cards of an action brought into view and ringed, without
 * changing the selection. */
export function useShowCards({
  pointer,
  stage,
  view,
  hist,
  area,
  glideTo,
}: {
  pointer: AssistPointer | null;
  stage: RefObject<HTMLElement | null>;
  view: MutableRefObject<View>;
  hist: MutableRefObject<History>;
  /** The part of the stage the panel does not cover. */
  area: Size;
  glideTo: (next: View, ms?: number, arrived?: () => void) => void;
}) {
  return useCallback(
    (ids: string[]) => {
      const cards = hist.current.present.cards.filter((c) =>
        ids.includes(c.id),
      );
      // Undone or deleted since: said, so that the chip does not seem broken.
      if (!cards.length) return pointer?.note(t("assist.show.gone"));
      const plan = showPlan(view.current, cards, area);
      if (!plan) return;
      // The ring is drawn where the cards come to rest, so once they have: a
      // trip the person stops on the way has none.
      const ring = () => {
        const at = stage.current?.getBoundingClientRect();
        if (!at) return;
        pointer?.ring(
          {
            left: at.left + plan.rect.x,
            top: at.top + plan.rect.y,
            width: plan.rect.w,
            height: plan.rect.h,
          },
          "",
          SHOWN_MS,
        );
      };
      if (!plan.moved) return ring();
      pointer?.ring(null);
      glideTo(plan.view, VIEW_MS, ring);
    },
    [pointer, stage, view, hist, area.w, area.h, glideTo],
  );
}
