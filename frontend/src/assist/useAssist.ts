// What the canvas page holds for the 协作助手 (0.9.18): whether its panel is open
// (remembered while the program runs), its settings, the conversation it shows,
// the drawn pointer on the stage, and showing the cards an action row is about.
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MutableRefObject,
  type RefObject,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { call } from "../api";
import { t } from "../i18n";
import type { Size, View } from "../canvas/geometry";
import type { History } from "../canvas/history";
import { createPointer, type AssistPointer } from "./AssistPointer";
import type { AssistSession, AssistSettings } from "./contract";
import { OVERLAY_QUERY, showPlan } from "./panelLogic";

/** What SetAssistSettings takes: all four, every time. */
export type AssistPrefs = Pick<
  AssistSettings,
  "lineID" | "voice" | "speak" | "consent"
>;

export const ASSIST_SETTINGS_KEY = ["assist-settings"];
const OPEN_KEY = "canvas-assist-open";
/** How long the ring of 看看 stays. */
const SHOWN_MS = 2400;

// Desktop QA only (a program built for it has ResetDesktopQA): a spec hands in a
// scripted conversation, and gets the pointer to move it itself.
type QA = { session?: AssistSession; pointer?: AssistPointer };
const qa = (): QA | undefined =>
  window.go?.main?.App?.ResetDesktopQA
    ? (window as unknown as { __assistPanelQA?: QA }).__assistPanelQA
    : undefined;

function remembered() {
  try {
    return sessionStorage.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function useAssist() {
  const qc = useQueryClient();
  const [open, setOpenState] = useState(remembered);
  // The person opened the panel just now: it takes the keyboard. (Not when the
  // canvas is opened with the panel as it was left.)
  const wantFocus = useRef(false);
  // What is typed and not sent stays while the panel is closed.
  const draft = useRef("");
  const openRef = useRef(open);
  openRef.current = open;
  const setOpen = useCallback((next: boolean) => {
    wantFocus.current = next;
    try {
      sessionStorage.setItem(OPEN_KEY, next ? "1" : "");
    } catch {}
    setOpenState(next);
  }, []);
  const toggle = useCallback(() => setOpen(!openRef.current), [setOpen]);

  const query = useQuery<AssistSettings>({
    queryKey: ASSIST_SETTINGS_KEY,
    queryFn: () => call<AssistSettings>("AssistSettings"),
  });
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
    open,
    setOpen,
    toggle,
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

/** The drawn pointer in the element given to `host`, its phase following the
 * conversation's (so the frame and the pointer are right with the panel closed
 * too). */
export function useAssistPointer(session: AssistSession | null) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [pointer, setPointer] = useState<AssistPointer | null>(null);
  useEffect(() => {
    if (!host) return;
    const made = createPointer(host);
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
  return { host: setHost, pointer };
}

/** A question or a permission of the conversation waits for the person: the
 * closed panel's button says so (the panel is not opened for them). */
export function useAssistAsking(session: AssistSession | null) {
  const subscribe = useCallback(
    (changed: () => void) =>
      session ? session.subscribe(changed) : () => undefined,
    [session],
  );
  return useSyncExternalStore(
    subscribe,
    () => session?.getState().phase === "asking",
  );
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
  glideTo: (next: View) => void;
}) {
  return useCallback(
    (ids: string[]) => {
      const cards = hist.current.present.cards.filter((c) =>
        ids.includes(c.id),
      );
      // Undone or deleted since: said, so that the chip does not seem broken.
      if (!cards.length) return pointer?.note(t("assist.show.gone"));
      const plan = showPlan(view.current, cards, area);
      const at = stage.current?.getBoundingClientRect();
      if (!plan || !at) return;
      if (plan.moved) glideTo(plan.view);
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
    },
    [pointer, stage, view, hist, area.w, area.h, glideTo],
  );
}
