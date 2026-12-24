// The 「AI 协作」 panel (0.9.18) at the right of the canvas: its header (what the
// assistant is doing, 暂停, 新对话, settings, close), what is shown before there is
// a conversation, the conversation and the box to type or speak into. It draws a
// session's state (assist/contract.ts) and hands it what the person does; it
// keeps no conversation of its own.
//
// Keys and pastes inside it stay inside (the canvas listens on the document), and
// everything it opens is drawn inside it (data-assist-ui), so that a press there
// never counts as taking the canvas back from the assistant.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { App as AntApp, Button, ConfigProvider, Tooltip } from "antd";
import type { TextAreaRef } from "antd/es/input/TextArea";
import { ArrowDown, Pause, Play, SquarePen, X } from "lucide-react";
import { errorText } from "../api";
import { useI18n } from "../i18n";
import { useLineNames } from "../ui";
import { AssistComposer } from "./AssistComposer";
import {
  AssistDisclosure,
  AssistUnavailable,
  AssistWelcome,
} from "./AssistIntro";
import { AssistItemView } from "./AssistList";
import type { AssistPointer } from "./AssistPointer";
import { AssistSettingsMenu } from "./AssistSettingsMenu";
import type { AssistSession, AssistState } from "./contract";
import { atEnd, canPause } from "./panelLogic";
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
  steps: 0,
};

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

export function AssistPanel({
  assist,
  session,
  pointer,
  overlay,
  onShow,
}: {
  assist: Assist;
  session: AssistSession | null;
  /** The drawn pointer on the stage: told when the person takes over. */
  pointer: AssistPointer | null;
  /** The window is narrow: the panel lies over the canvas. */
  overlay: boolean;
  /** 看看: bring these cards into view and ring them. */
  onShow: (cards: string[]) => void;
}) {
  const { t } = useI18n();
  const { notification } = AntApp.useApp();
  const { settings, save, refresh, wantFocus, setOpen } = assist;
  const state = useSessionState(session);
  const lineName = useLineNames();
  const [draft, setDraftState] = useState(assist.draft.current);
  const setDraft = (value: string) => {
    assist.draft.current = value;
    setDraftState(value);
  };
  // No conversation to send to yet: said in one line (goes when it is mounted).
  const [unmounted, setUnmounted] = useState(false);
  const [starting, setStarting] = useState(false);
  // The suggestion the box was filled with: sent unchanged, it says so.
  const suggested = useRef("");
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

  // A closed panel (or a canvas left) shows no sign of an open microphone, so it
  // does not keep one.
  useEffect(
    () => () => {
      if (session?.getState().mic) void session.setMic(false);
    },
    [session],
  );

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
    if (!settings || !wantFocus.current) return;
    wantFocus.current = false;
    if (ready) focusComposer();
    else
      (
        panel.current?.querySelector<HTMLElement>("[data-assist-start]") ??
        panel.current
      )?.focus({ preventScroll: true });
  }, [!!settings, ready]);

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
    if (el && pinned.current && state.items.length)
      el.scrollTop = el.scrollHeight;
    if (!state.items.length && behind) setBehind(false);
  }, [state.items, state.transcribing, ready]);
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

  const send = () => {
    const text = draft.trim();
    if (!text) return;
    if (!session) {
      setUnmounted(true);
      return;
    }
    session.send(text, text === suggested.current ? "suggestion" : "typed");
    suggested.current = "";
    setDraft("");
    toEnd();
  };

  const lines = (settings?.lines ?? []).map((l) => ({
    value: l.id,
    label: lineName(l.name),
  }));
  const speakOff = noSpeech ? t("assist.composer.noSpeech") : "";
  const micOff = speakOff || (session ? "" : t("assist.composer.connecting"));
  const setSpeak = (on: boolean) => {
    session?.setSpeak(on);
    void persist({ speak: on });
  };
  const paused = state.phase === "paused";
  const streaming = state.items.some(
    (i) => i.kind === "assistant" && i.streaming,
  );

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
        className={overlay ? "assist-panel is-over" : "assist-panel"}
        aria-label={t("assist.title")}
        data-assist-ui
        data-phase={state.phase}
        tabIndex={-1}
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
          <h2>{t("assist.title")}</h2>
          {ready && (
            <span className="assist-phase" data-phase={state.phase}>
              {t(`assist.phase.${state.phase}`)}
            </span>
          )}
          {/* Read out only when it is the person's turn: a turn of many steps
              would otherwise talk over its own words. */}
          <span className="sr-only" role="status" data-assist-announce>
            {ready && NEEDS_PERSON.includes(state.phase)
              ? t(`assist.phase.${state.phase}`)
              : ""}
          </span>
          <div className="assist-head-actions">
            {session && (paused || canPause(state.phase, state.busy)) && (
              <button
                type="button"
                className="assist-pause"
                onClick={() => {
                  if (paused) session.resume();
                  else {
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
                {t(paused ? "assist.resume" : "assist.pause")}
              </button>
            )}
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
                  setUnmounted(false);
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
            <Tooltip title={t("assist.close")}>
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
                <X size={16} aria-hidden="true" />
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
            {ready && !state.items.length && (
              <AssistWelcome
                onPick={(prompt) => {
                  suggested.current = prompt;
                  setDraft(prompt);
                  focusComposer();
                }}
              />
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
                    onAnswer={(id, text) => {
                      session?.answer(id, text);
                      focusComposer();
                    }}
                    onShow={onShow}
                  />
                ))}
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
            {state.transcribing && (
              <p className="assist-line-note" role="status">
                {t("assist.composer.transcribing")}
              </p>
            )}
            {state.speechError && (
              <p className="assist-line-note is-error" role="alert">
                {state.speechError}
              </p>
            )}
            {unmounted && !session && (
              <p className="assist-line-note" role="status">
                {t("assist.panel.notConnected")}
              </p>
            )}
            <AssistComposer
              ref={composer}
              value={draft}
              onChange={setDraft}
              onSend={send}
              onStop={() => session?.stop()}
              busy={state.busy}
              lines={lines}
              lineID={settings!.lineID}
              onLine={(id) => void persist({ lineID: id })}
              mic={state.mic}
              micLevel={state.micLevel}
              micOff={micOff}
              onMic={() => void session?.setMic(!state.mic)}
              speak={settings!.speak}
              speakOff={speakOff}
              onSpeak={() => setSpeak(!settings!.speak)}
            />
          </footer>
        )}
      </aside>
    </ConfigProvider>
  );
}
