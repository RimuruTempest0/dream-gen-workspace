// The 「AI 协作」 panel (0.9.18) at the right of the canvas: its header (what the
// assistant is doing, 暂停, 历史对话, 新对话, settings, close), what is shown before
// there is a conversation, the conversation and the box to type or speak into. It
// draws a session's state (assist/contract.ts) and hands it what the person
// does; it keeps no conversation of its own.
//
// Keys and pastes inside it stay inside (the canvas listens on the document), and
// everything it opens is drawn inside it (data-assist-ui), so that a press there
// never counts as taking the canvas back from the assistant.
//
// Hidden, it stays in the page while it slides out: out of reach (inert), and
// with the microphone, the reading and the keyboard already let go.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MutableRefObject,
} from "react";
import { App as AntApp, Button, ConfigProvider, Tooltip } from "antd";
import type { TextAreaRef } from "antd/es/input/TextArea";
import {
  ArrowDown,
  PanelRightClose,
  Pause,
  Play,
  SquarePen,
} from "lucide-react";
import { errorText } from "../api";
import { useI18n } from "../i18n";
import { motion } from "../tokens";
import { useLineNames } from "../ui";
import { AssistComposer, pressedOnce, RESUME_GUARD_MS } from "./AssistComposer";
import { AssistHistoryMenu } from "./AssistHistoryMenu";
import { AssistHome } from "./AssistHome";
import {
  AssistDisclosure,
  AssistNotice,
  AssistUnavailable,
  AssistWelcome,
  markTold,
  untold,
} from "./AssistIntro";
import { AssistItemView } from "./AssistList";
import type { AssistPointer } from "./AssistPointer";
import { AssistSettingsMenu } from "./AssistSettingsMenu";
import type { ChatKeeper } from "./chats";
import {
  ASSIST_LIMITS,
  type AssistSession,
  type AssistState,
} from "./contract";
import { atEnd, canPause, clampMessage, messageLength } from "./panelLogic";
import type { Assist, AssistPrefs } from "./useAssist";

/** With no conversation mounted yet: nothing said, nothing running. */
const NOTHING: AssistState = {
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

/** A press as 暂停 or 停止 this soon after a press as 继续, or as 停止 after one
 * that sent, was the second of a double click: the turn goes on. */
const STOP_GUARD_MS = 400;

/** The phases that wait for the person. */
const NEEDS_PERSON: AssistState["phase"][] = ["ready", "asking", "paused"];

function useSessionState(session: AssistSession | null) {
  const subscribe = useCallback(
    (changed: () => void) =>
      session ? session.subscribe(changed) : () => undefined,
    [session],
  );
  return useSyncExternalStore(subscribe, () =>
    session ? session.getState() : NOTHING,
  );
}

type PanelProps = {
  assist: Assist;
  session: AssistSession | null;
  /** 历史对话 of this canvas; it goes on writing while the panel is away. */
  chats: ChatKeeper | null;
  /** The drawn pointer on the stage: told when the person takes over. */
  pointer: AssistPointer | null;
  /** The window is narrow: the panel lies over the canvas. */
  overlay: boolean;
  /** 看看: bring these cards into view and ring them. */
  onShow: (cards: string[]) => void;
  /** The canvas has a 文字稿 card: there is work to carry on with. */
  started: boolean;
};

/** The panel while it is out, and while it leaves: showing it again then turns
 * the same one back, with what it held. */
export function AssistPanel(props: PanelProps) {
  const shown = props.assist.open;
  const [was, setWas] = useState(shown);
  const [leaving, setLeaving] = useState(false);
  // (Set while drawing, so that no frame is without the panel.)
  if (was !== shown) {
    setWas(shown);
    setLeaving(!shown);
  }
  const gone = useCallback(() => setLeaving(false), []);
  // The suggestion the box was filled with: sent unchanged, it says so, and
  // another card takes its place. Kept with the draft while the panel is away.
  const suggested = useRef("");
  return shown || leaving ? (
    <Panel {...props} shown={shown} onGone={gone} suggested={suggested} />
  ) : null;
}

function Panel({
  assist,
  session,
  chats,
  pointer,
  overlay,
  onShow,
  started,
  shown,
  onGone,
  suggested,
}: PanelProps & {
  shown: boolean;
  onGone: () => void;
  suggested: MutableRefObject<string>;
}) {
  const { t } = useI18n();
  const { notification } = AntApp.useApp();
  const { settings, save, refresh, wantFocus, setOpen } = assist;
  const state = useSessionState(session);
  const lineName = useLineNames();
  // Opened by a press, it slides in; remembered from before, it is just there.
  const [slides] = useState(() => wantFocus.current);
  // What had been said when it was drawn: only what comes after fades in.
  const [there] = useState(() => new Set(state.items.map((i) => i.id)));
  // So was all of a kept conversation that is being taken up again.
  const takingUp = useRef(false);
  if (takingUp.current) for (const item of state.items) there.add(item.id);
  // The lines about what changed since they agreed: shown, fading away where
  // they stand, or gone.
  const [notices] = useState(untold);
  const [told, setTold] = useState<"new" | "read" | "none">(() =>
    notices.length ? "new" : "none",
  );
  const [draft, setDraftState] = useState(assist.draft.current);
  // A card's words did not fit after the typed ones: said until the box changes.
  const [tooLong, setTooLong] = useState(false);
  const setDraft = (value: string) => {
    assist.draft.current = value;
    setDraftState(value);
    setTooLong(false);
  };
  const [starting, setStarting] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const composer = useRef<TextAreaRef>(null);
  const focusComposer = () =>
    composer.current?.focus({ cursor: "end", preventScroll: true });

  const persist = (patch: Partial<AssistPrefs>) =>
    save(patch).catch((e) =>
      notification.error({
        message: t("assist.settings.failed"),
        description: errorText(e),
      }),
    );

  // A closed panel (or a canvas left) shows no sign of an open microphone and
  // has nothing to stop the voice with, so it keeps neither. Both go at the
  // press that hides it, not when it has slid out.
  useEffect(() => {
    if (!shown) return;
    session?.setPanelOpen(true);
    return () => {
      session?.setPanelOpen(false);
      if (session?.getState().mic) void session.setMic(false);
    };
  }, [session, shown]);
  // Out of the page when it has left. (A window that draws no frames ends no
  // transition.)
  useEffect(() => {
    if (shown) return;
    const late = setTimeout(onGone, 2 * Number.parseFloat(motion.base));
    return () => clearTimeout(late);
  }, [shown, onGone]);

  // Whether the line has speech is only known after a reading or a recognition.
  useEffect(() => refresh(), [state.busy, state.speechError, refresh]);
  // A line that turns out to have none (or one chosen that has none) is not
  // listened for: nothing more that is said goes to it.
  const noSpeech = settings?.speech === "no";
  useEffect(() => {
    if (noSpeech && state.mic) void session?.setMic(false);
  }, [session, noSpeech, state.mic]);

  // Opened by the person: the keyboard goes where the next thing is done.
  const ready = !!settings?.available && settings.consent;
  useEffect(() => {
    if (!shown || !settings || !wantFocus.current) return;
    wantFocus.current = false;
    if (ready) focusComposer();
    else
      (
        panel.current?.querySelector<HTMLElement>("[data-assist-start]") ??
        panel.current
      )?.focus({ preventScroll: true });
  }, [shown, !!settings, ready]);

  // A button that goes away with what it did (a question's answers, 暂停) must
  // not leave the keyboard on the page, where Delete would reach the canvas.
  const held = useRef(false);
  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (!panel.current?.contains(e.target as Node)) held.current = false;
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, []);
  useLayoutEffect(() => {
    // A panel on its way out lets the keyboard go.
    if (!shown) held.current = false;
    const at = document.activeElement;
    if (held.current && (!at || at === document.body))
      panel.current?.focus({ preventScroll: true });
  });

  // The list follows what is new while it is at the end.
  const scroll = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [behind, setBehind] = useState(false);
  const toEnd = () => {
    pinned.current = true;
    setBehind(false);
    const el = scroll.current;
    if (el) el.scrollTop = el.scrollHeight;
  };
  useLayoutEffect(() => {
    const el = scroll.current;
    if (el && pinned.current && (state.items.length || state.transcribing))
      el.scrollTop = el.scrollHeight;
    if (!state.items.length && behind) setBehind(false);
  }, [state.items, state.transcribing, state.phase, ready]);
  useEffect(() => {
    const el = scroll.current;
    if (!el) return;
    // The box below grows as it is typed into.
    const watch = new ResizeObserver(() => {
      if (pinned.current && el.querySelector(".assist-item"))
        el.scrollTop = el.scrollHeight;
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, [ready]);

  /** A kept conversation into the panel, shown from its end. */
  const takeUp = async (id: string) => {
    takingUp.current = true;
    let taken = false;
    try {
      taken = await chats!.open(id);
    } finally {
      takingUp.current = false;
    }
    // Let go meanwhile: the panel is as it was.
    if (!taken) return;
    suggested.current = "";
    // The list is another one: the faded line's place may close.
    setTold((was) => (was === "read" ? "none" : was));
    toEnd();
  };
  // So it may when the list empties (the one in the panel deleted) or begins.
  const empty = !state.items.length;
  useLayoutEffect(() => {
    setTold((was) => (was === "read" ? "none" : was));
  }, [empty]);

  // When words were last sent: 停止 comes where 发送 (or 回答) was.
  const sentAt = useRef(-Infinity);
  const send = () => {
    const text = draft.trim();
    // (No conversation only in the first frame of the page: the words stay.)
    if (!text || !session) return;
    sentAt.current = performance.now();
    session.send(text, text === suggested.current ? "suggestion" : "typed");
    suggested.current = "";
    setDraft("");
    toEnd();
  };

  /** A card's words go into the box, after what the person typed there; the
   * words of a card picked before give way. Nothing is sent. Where both do not
   * fit, the box stays as it is: half of a card's words would say another
   * thing. */
  const pick = (prompt: string) => {
    const last = suggested.current;
    const typed = (
      last && draft.endsWith(last) ? draft.slice(0, -last.length) : draft
    ).trimEnd();
    const next = typed ? `${typed}\n${prompt}` : prompt;
    if (typed && messageLength(next) > ASSIST_LIMITS.message) setTooLong(true);
    else {
      suggested.current = prompt;
      setDraft(clampMessage(next));
    }
    focusComposer();
  };

  // The question the assistant waits on: the box below is where it is answered.
  const question =
    state.phase === "asking"
      ? state.items
          .filter((i) => i.kind === "question" && i.state === "open")
          .at(-1)
      : undefined;
  const asking = question?.kind === "question" ? question : undefined;

  const lines = (settings?.lines ?? []).map((l) => ({
    value: l.id,
    label: lineName(l.name),
  }));
  const speakOff = noSpeech ? t("assist.composer.noSpeech") : "";
  const setSpeak = (on: boolean) => {
    session?.setSpeak(on);
    void persist({ speak: on });
  };
  // (Not the phase: while paused, a sound makes it "listening", and 继续 stays.)
  const paused = state.paused;
  // When the turn became paused, and 继续 came where 停止 or 暂停 was: kept here
  // for both 继续, the head's and the composer's.
  const pausedSince = useRef(0);
  useLayoutEffect(() => {
    if (paused) pausedSince.current = performance.now();
  }, [paused]);
  // When 继续 last went through: both buttons it was on stop or pause next.
  const resumedAt = useRef(-Infinity);
  const resume = () => {
    if (performance.now() - pausedSince.current < RESUME_GUARD_MS) return;
    resumedAt.current = performance.now();
    session?.resume();
  };
  const goesOn = () => performance.now() - resumedAt.current < STOP_GUARD_MS;
  const streaming = state.items.some(
    (i) => i.kind === "assistant" && i.streaming,
  );
  // Sent and not yet answered: said where the answer will come. Only until that
  // first answer: a row that came and went at each later step of a turn would
  // move the list every time (the head's state and the frame say it then).
  const thinking =
    state.phase === "thinking" && state.items.at(-1)?.kind === "user";
  const pauseWords = t(paused ? "assist.resume" : "assist.pause");

  const body = () => {
    if (!settings)
      return assist.settingsError ? (
        <div className="assist-intro" role="alert">
          <p>{errorText(assist.settingsError)}</p>
          <Button onClick={refresh}>{t("assist.retry")}</Button>
        </div>
      ) : (
        <p className="assist-intro assist-hint">{t("assist.loading")}</p>
      );
    if (!settings.available)
      return <AssistUnavailable reason={settings.blocked} />;
    if (!settings.consent)
      return (
        <AssistDisclosure
          line={lines.find((l) => l.value === settings.lineID)?.label ?? ""}
          saving={starting}
          onStart={() => {
            setStarting(true);
            wantFocus.current = true;
            markTold();
            setTold("none");
            void persist({ consent: true }).finally(() => setStarting(false));
          }}
        />
      );
    return null;
  };

  return (
    <ConfigProvider
      getPopupContainer={(node) => panel.current ?? node ?? document.body}
    >
      <aside
        ref={panel}
        className={
          "assist-panel" +
          (overlay ? " is-over" : "") +
          (slides ? " slides" : "") +
          (shown ? "" : " is-leaving")
        }
        aria-label={t("assist.title")}
        data-assist-ui
        data-phase={state.phase}
        inert={!shown}
        tabIndex={-1}
        onTransitionEnd={(e) => {
          if (!shown && e.target === e.currentTarget) onGone();
        }}
        onKeyDown={(e) => e.stopPropagation()}
        onPaste={(e) => e.stopPropagation()}
        onFocus={() => (held.current = true)}
        onBlur={(e) => {
          if (
            e.relatedTarget &&
            !e.currentTarget.contains(e.relatedTarget as Node)
          )
            held.current = false;
        }}
      >
        <header className="assist-head">
          {/* The state stands under the name, so that no word of it, in any
              language, can push the buttons onto a row of their own. */}
          <div>
            <div className="assist-name">
              <h2>{t("assist.title")}</h2>
              {ready && <AssistHome pointer={pointer} />}
            </div>
            {ready && (
              <span className="assist-phase" data-phase={state.phase}>
                {t(`assist.phase.${state.phase}`)}
              </span>
            )}
          </div>
          {/* Read out only when it is the person's turn: a turn of many steps
              would otherwise talk over its own words. */}
          <span className="sr-only" role="status" data-assist-announce>
            {ready && NEEDS_PERSON.includes(state.phase)
              ? t(`assist.phase.${state.phase}`)
              : ""}
          </span>
          <div className="assist-head-actions">
            {/* Over a narrow canvas an icon, so that the head stays one row. */}
            {session && (paused || canPause(state.phase, state.busy)) && (
              <Tooltip title={overlay ? pauseWords : ""}>
                <button
                  type="button"
                  className="assist-pause"
                  aria-label={overlay ? pauseWords : undefined}
                  onKeyDown={pressedOnce}
                  onClick={() => {
                    if (paused) resume();
                    else if (!goesOn()) {
                      pointer?.takeover();
                      session.pause();
                    }
                  }}
                >
                  {paused ? (
                    <Play size={13} aria-hidden="true" />
                  ) : (
                    <Pause size={13} aria-hidden="true" />
                  )}
                  {!overlay && pauseWords}
                </button>
              </Tooltip>
            )}
            <AssistHistoryMenu
              chats={chats}
              disabled={!ready}
              onOpen={takeUp}
              onOpened={focusComposer}
            />
            <Tooltip title={t("assist.new")}>
              <button
                type="button"
                className="assist-icon"
                aria-label={t("assist.new")}
                disabled={!ready}
                onClick={() => {
                  session?.reset();
                  suggested.current = "";
                  setDraft("");
                  // The list is another one: the faded line's place may close.
                  if (told === "read") setTold("none");
                  toEnd();
                  focusComposer();
                }}
              >
                <SquarePen size={16} aria-hidden="true" />
              </button>
            </Tooltip>
            <AssistSettingsMenu
              lines={lines}
              lineID={settings?.lineID ?? ""}
              voice={settings?.voice ?? ""}
              speak={settings?.speak ?? true}
              speakOff={speakOff}
              disabled={!settings?.available}
              onLine={(id) => void persist({ lineID: id })}
              onVoice={(voice) => void persist({ voice })}
              onSpeak={setSpeak}
            />
            {/* Hides the panel only: collaboration stays on (结束协作 is in
                the canvas's header). */}
            {/* (Its tooltip goes at the press, not out with the panel.) */}
            <Tooltip title={shown ? t("assist.close") : ""}>
              <button
                type="button"
                className="assist-icon"
                aria-label={t("assist.close")}
                onClick={() => {
                  setOpen(false);
                  // Back to the button that opens it.
                  document
                    .querySelector<HTMLElement>("[data-assist-toggle]")
                    ?.focus({ preventScroll: true });
                }}
              >
                <PanelRightClose size={16} aria-hidden="true" />
              </button>
            </Tooltip>
          </div>
        </header>
        <div className="assist-main">
          <div
            ref={scroll}
            className="assist-scroll"
            // A long conversation can be scrolled from the keyboard.
            tabIndex={ready ? 0 : -1}
            role="region"
            aria-label={t("assist.list")}
            onScroll={(e) => {
              pinned.current = atEnd(e.currentTarget);
              setBehind(!pinned.current && state.items.length > 0);
            }}
          >
            {body()}
            {ready && told !== "none" && (
              <AssistNotice
                notices={notices}
                gone={told === "read"}
                onOk={() => {
                  markTold();
                  setTold("read");
                  focusComposer();
                }}
              />
            )}
            {ready && !state.items.length && (
              <AssistWelcome started={started} onPick={pick} />
            )}
            {ready && (
              <div
                className="assist-log"
                role="log"
                aria-label={t("assist.log")}
                // Words still arriving are read when they are whole.
                aria-busy={streaming}
              >
                {state.items.map((item) => (
                  <AssistItemView
                    key={item.id}
                    item={item}
                    fresh={!there.has(item.id)}
                    onAnswer={(id, text) => {
                      session?.answer(id, text);
                      focusComposer();
                    }}
                    onShow={onShow}
                  />
                ))}
                {thinking && (
                  // (The head's state says this to a screen reader.)
                  <p className="assist-thinking" aria-hidden="true">
                    <i />
                    {t("assist.phase.thinking")}
                  </p>
                )}
              </div>
            )}
            {/* Where the words being written down will land. */}
            {ready && (
              <div role="status">
                {state.transcribing && (
                  <p className="assist-transcribing">
                    {t("assist.composer.transcribing")}
                  </p>
                )}
              </div>
            )}
          </div>
          {behind && (
            <button
              type="button"
              className="assist-latest"
              onClick={() => {
                toEnd();
                focusComposer();
              }}
            >
              <ArrowDown size={13} aria-hidden="true" />
              {t("assist.latest")}
            </button>
          )}
        </div>
        {ready && (
          <footer className="assist-foot">
            {state.speechError && (
              <p className="assist-line-note is-error" role="alert">
                {state.speechError}
              </p>
            )}
            {tooLong && (
              <p className="assist-line-note" role="alert">
                {t("assistSession.note.tooLong", {
                  max: ASSIST_LIMITS.message,
                })}
              </p>
            )}
            <AssistComposer
              ref={composer}
              value={draft}
              onChange={setDraft}
              onSend={send}
              onStop={() => {
                const justSent =
                  performance.now() - sentAt.current < STOP_GUARD_MS;
                if (!goesOn() && !justSent) session?.stop();
              }}
              busy={state.busy}
              paused={paused}
              onResume={resume}
              asking={asking?.purpose ?? ""}
              options={!!asking?.options.length}
              lines={lines}
              lineID={settings!.lineID}
              onLine={(id) => void persist({ lineID: id })}
              mic={state.mic}
              micLevel={state.micLevel}
              micOff={speakOff}
              onMic={() => void session?.setMic(!state.mic)}
              speak={settings!.speak}
              speakOff={speakOff}
              reading={state.reading}
              onSpeak={() => setSpeak(!settings!.speak)}
              onTyping={() => session?.personTyping()}
            />
          </footer>
        )}
      </aside>
    </ConfigProvider>
  );
}
