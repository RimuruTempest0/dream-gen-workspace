// 音频卡片 (0.9.18): what only this kind knows. The calls (PlanCardAudio,
// GenerateCardAudio, CanvasAudioStates in internal/core/canvas_gencard_audio.go),
// the voice option, the compact player of a recording and 保存到电脑.
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button, Select } from "antd";
import { CaretRightFilled, PauseOutlined } from "@ant-design/icons";
import { call, type CanvasCard } from "../api";
import type { AssistSettings } from "../assist/contract";
import { useI18n, t } from "../i18n";
import { hostedLineName, useLineNames } from "../ui";
import { GEN_VOICES, genSlots } from "./gen";
import {
  useAssistChanges,
  type GenDriver,
  type GenModule,
  type GenOptionsProps,
} from "./genDriver";

type CardAudioPlan = {
  line: { id: string; name: string; model: string; managed: string };
  characters: number;
  billed: number;
  voice: "" | "stella" | "tide";
  blocked: string;
  token: string;
  repeat: boolean;
};

type CardAudioState = {
  requestID: string;
  state: "waiting" | "done" | "failed" | "unknown" | "unsent";
  audioID?: string;
  seconds?: number;
  error?: string;
  startedAt?: string;
};

/** "0:03", "1:02:05"; a dash while the length is not known. */
function clock(seconds: number) {
  if (!(seconds >= 0) || !Number.isFinite(seconds)) return "–:––";
  const all = Math.floor(seconds);
  const s = String(all % 60).padStart(2, "0");
  const m = Math.floor(all / 60) % 60;
  const h = Math.floor(all / 3600);
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** The keys that move the player's position, in seconds. */
const STEPS: Record<string, number> = {
  ArrowLeft: -1,
  ArrowDown: -1,
  ArrowRight: 1,
  ArrowUp: 1,
  PageDown: -10,
  PageUp: 10,
};

/**
 * The card's recording: play or pause, the time, and a slider to move in it.
 * Its keys are its own; Delete and the arrows are not the cards'.
 */
function Body({ result, active }: { result: string; active: boolean }) {
  const { t } = useI18n();
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [now, setNow] = useState(0);
  const [length, setLength] = useState(0);
  const [broken, setBroken] = useState(false);
  const tab = active ? 0 : -1;
  // An element taken off the page may go on sounding until it is collected.
  useEffect(() => {
    const el = audio.current;
    return () => el?.pause();
  }, []);

  const measure = (el: HTMLAudioElement) =>
    setLength(Number.isFinite(el.duration) ? el.duration : 0);
  const toggle = () => {
    const el = audio.current;
    if (!el) return;
    if (el.paused) void el.play().catch(() => {});
    else el.pause();
  };
  const seek = (to: number) => {
    const el = audio.current;
    if (!el || !length) return;
    const at = Math.min(length, Math.max(0, to));
    el.currentTime = at;
    setNow(at);
  };
  const onSeekKey = (e: KeyboardEvent<HTMLInputElement>) => {
    const step = STEPS[e.key];
    if (step === undefined && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const at = audio.current?.currentTime ?? 0;
    seek(e.key === "Home" ? 0 : e.key === "End" ? length : at + step);
  };

  return (
    <div
      className="canvas-gen-audio"
      data-nodrag
      role="group"
      aria-label={t("canvas.make.audioPlayer")}
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <audio
        ref={audio}
        className="gen-audio-media"
        src={`/media/audio/${encodeURIComponent(result)}`}
        preload="metadata"
        onLoadedMetadata={(e) => measure(e.currentTarget)}
        onDurationChange={(e) => measure(e.currentTarget)}
        onTimeUpdate={(e) => setNow(e.currentTarget.currentTime)}
        onPlay={(e) => {
          // One recording is heard at a time.
          for (const other of document.querySelectorAll<HTMLAudioElement>(
            "audio.gen-audio-media",
          ))
            if (other !== e.currentTarget) other.pause();
          setPlaying(true);
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={() => setBroken(true)}
      />
      {broken ? (
        <p className="gen-audio-broken" role="alert">
          {t("genAudio.broken")}
        </p>
      ) : (
        <>
          <Button
            type="primary"
            shape="circle"
            className="gen-audio-play"
            icon={
              playing ? (
                <PauseOutlined aria-hidden="true" />
              ) : (
                <CaretRightFilled aria-hidden="true" />
              )
            }
            aria-label={t(playing ? "genAudio.pause" : "genAudio.play")}
            title={t(playing ? "genAudio.pause" : "genAudio.play")}
            tabIndex={tab}
            onClick={toggle}
          />
          <input
            type="range"
            className="gen-audio-seek"
            min={0}
            max={length || 1}
            step="any"
            value={Math.min(now, length)}
            disabled={!length}
            aria-label={t("genAudio.seek")}
            aria-valuetext={t("genAudio.position", {
              now: clock(now),
              total: clock(length || NaN),
            })}
            tabIndex={tab}
            onChange={(e) => seek(Number(e.target.value))}
            onKeyDown={onSeekKey}
          />
          <span className="gen-audio-time" aria-hidden="true">
            {clock(now)} / {clock(length || NaN)}
          </span>
        </>
      )}
    </div>
  );
}

/** The voice, and the language model service that will read. */
function Line({ saved }: { saved: boolean }) {
  const { t } = useI18n();
  const named = useLineNames();
  const [name, setName] = useState("");
  const assist = useAssistChanges();
  useEffect(() => {
    if (!saved) return;
    let alive = true;
    call<AssistSettings>("AssistSettings").then(
      (s) =>
        alive && setName(s.lines.find((l) => l.id === s.lineID)?.name ?? ""),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [saved, assist]);
  if (!name) return null;
  const words = t("genAudio.line", { name: named(name) });
  return (
    <span className="canvas-composer-line" title={words}>
      {words}
    </span>
  );
}

const voiceName = (voice: string) =>
  t(
    `canvas.make.voice.${(voice || "default") as "default" | "stella" | "tide"}`,
  );

function Options({ card, saved, set }: GenOptionsProps) {
  const { t } = useI18n();
  if (card.kind !== "audiogen") return null;
  return (
    <>
      <Select
        size="small"
        className="canvas-composer-voice"
        aria-label={t("canvas.make.voice")}
        popupMatchSelectWidth={false}
        value={card.voice ?? ""}
        onChange={(voice: "" | "stella" | "tide") => set({ voice })}
        options={GEN_VOICES.map((v) => ({ value: v, label: voiceName(v) }))}
      />
      <Line saved={saved} />
    </>
  );
}

const driver: GenDriver = {
  ...genSlots("audiogen"),
  plan: async (canvasID, card) => {
    const p = await call<CardAudioPlan>("PlanCardAudio", canvasID, card.id);
    const billed = p.billed;
    return {
      ok: !p.blocked,
      blocked: p.blocked,
      token: p.token,
      repeat: p.repeat,
      cost: t("genAudio.cost", { billed }),
      summary: p.blocked
        ? []
        : [
            t("genAudio.plan.words", { characters: p.characters, billed }),
            t("genAudio.plan.line", { name: hostedLineName(p.line) }),
            t("genAudio.plan.voice", { voice: voiceName(p.voice) }),
            t("genAudio.plan.cost", { billed }),
          ],
    };
  },
  // An error means nothing was sent. What happens to a request that was sent,
  // a cut connection too, is told by states.
  start: (canvasID, card, requestID, plan) =>
    call("GenerateCardAudio", canvasID, card.id, requestID, plan.token),
  states: async (requestIDs) => {
    const all = await call<CardAudioState[]>("CanvasAudioStates", requestIDs);
    return all.map((s) => ({
      requestID: s.requestID,
      state: s.state,
      stage: s.state === "waiting" ? t("genAudio.reading") : undefined,
      startedAt: s.startedAt,
      results: s.audioID ? [s.audioID] : [],
      error: s.error,
      mayBeCharged: s.state === "unknown",
    }));
  },
  Body,
};

/** The name the save dialog offers: the card's first words. */
function fileName(card: CanvasCard) {
  const words = card.kind === "audiogen" ? (card.prompt ?? "") : "";
  const head = [...words.replace(/[\s\\/:*?"<>|]+/g, " ").trim()]
    .slice(0, 24)
    .join("")
    .trim();
  return `${head || t("genAudio.fileName")}.wav`;
}

export const audioGen: GenModule = {
  driver,
  Options,
  // Resolves to the words to say, "" when the dialog was closed.
  save: async (result, card) => {
    const path = await call<string>("ChooseExportPath", fileName(card));
    if (!path) return "";
    await call("ExportAudioToPath", result, path);
    return t("genAudio.saved");
  },
};
