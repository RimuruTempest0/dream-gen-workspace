// The microphone and the loudspeaker of the assistant (port of the reference's
// createVoice; what is heard is written down and what is said is synthesized
// elsewhere, by the session). The microphone is off until listen() and released
// by mute() and dispose(). The only part of assist/ that touches the window.
//
// Desktop QA (a program with the ResetDesktopQA binding) opens no microphone and
// plays no sound: a spec speaks with window.__assistQA.utter and reads what
// would have been played from window.__assistQA.sounds.
import type { AssistSound, AssistText, AssistVoice } from "./contract";
import { fromBase64, segmentSpeech, toBase64 } from "./vad";

/** public/assist-recorder.js, next to index.html. */
export const RECORDER_URL = "./assist-recorder.js";

export type AssistQASound = {
  seconds: number;
  /** Bytes of the WAV file. */
  bytes: number;
  /** Stopped before it was over (barge-in, stop, mute). */
  stopped: boolean;
};

export type AssistQA = {
  /** One utterance: a 16 kHz mono WAV as base64, or samples at 16 kHz between
   * -1 and 1 that go through the voice detector. False while the microphone is
   * off. */
  utter(input: number[] | string): boolean;
  /** What play() was given, oldest first. */
  sounds: AssistQASound[];
  /** How long a sound lasts at most, for a test that acts while one plays. */
  playMs?: number;
};

declare global {
  interface Window {
    __assistQA?: AssistQA;
  }
}

type Handlers = Parameters<AssistVoice["listen"]>[0];

export type AssistVoiceOptions = {
  /** Words for what goes wrong; without it the text keys are given. */
  t?: AssistText;
  /** For tests. */
  window?: Window;
};

const CHUNK = 512;
/** How long a QA "sound" lasts at most, unless a test says otherwise. */
const QA_PLAY_MS = 300;
/** How long a sound that is stopped takes to fade out. */
const FADE_SECONDS = 0.12;
/** What the loudspeaker and the room may still add to a sound that has ended,
 * beside the delay the system reports. */
const TAIL_SECONDS = 0.2;

export function createVoice(options: AssistVoiceOptions = {}): AssistVoice {
  const win = options.window ?? window;
  const t: AssistText = options.t ?? ((key) => key);
  let context: AudioContext | undefined;
  let loaded: Promise<void> | undefined;
  let input: MediaStream | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let recorder: AudioWorkletNode | undefined;
  // Every mute() starts a new generation: a permission granted late, a chunk or
  // a track that ends after it belongs to nobody.
  let generation = 0;
  let handlers: Handlers | undefined;
  // Ends the sound that is playing (and lets its play() resolve).
  let stopPlaying: (() => void) | undefined;
  let playing = false;
  // Until when (on the audio clock) a sound that was stopped is still fading
  // out, or one that ended may still be coming from the loudspeaker: that must
  // not count as the person speaking.
  let fadeEnds = 0;
  // Every silence() starts a new one, for a sound still being decoded.
  let playRun = 0;
  let disposed = false;

  const qa: AssistQA | undefined = win.go?.main?.App?.ResetDesktopQA
    ? { sounds: [], utter: utterQA }
    : undefined;
  if (qa) win.__assistQA = qa;

  function utterQA(spoken: number[] | string): boolean {
    const now = handlers;
    if (!now) return false;
    if (typeof spoken === "string") {
      now.onStart();
      now.onUtterance(spoken);
      return true;
    }
    let finished = false;
    const feed = segmentSpeech(
      16000,
      () => now.onStart(),
      (wav) => {
        finished = true;
        now.onUtterance(toBase64(wav));
      },
      (level) => now.onLevel(level),
    );
    for (let at = 0; at < spoken.length && !finished; at += CHUNK) {
      const chunk = new Float32Array(CHUNK);
      chunk.set(spoken.slice(at, at + CHUNK));
      feed(chunk, false);
    }
    // The silence that ends the utterance.
    for (let i = 0; i < 30 && !finished; i++)
      feed(new Float32Array(CHUNK), false);
    return true;
  }

  const audio = () =>
    (context ??= new (
      win as unknown as typeof globalThis
    ).AudioContext()) as AudioContext;

  function unlock() {
    if (disposed || !(win as unknown as typeof globalThis).AudioContext) return;
    void audio()
      .resume()
      .catch(() => {});
  }

  function mute() {
    generation++;
    handlers = undefined;
    if (recorder) recorder.port.onmessage = null;
    recorder?.port.close();
    recorder?.disconnect();
    source?.disconnect();
    input?.getTracks().forEach((track) => track.stop());
    source = recorder = input = undefined;
  }

  function micError(error: unknown): Error {
    const name = (error as { name?: string } | null)?.name;
    if (name === "NotAllowedError" || name === "SecurityError")
      return new Error(t("assistSession.voice.denied"));
    if (name === "NotFoundError")
      return new Error(t("assistSession.voice.none"));
    return new Error(t("assistSession.voice.failed"));
  }

  async function listen(next: Handlers) {
    mute();
    if (disposed) return;
    handlers = next;
    if (qa) return;
    const run = generation;
    const current = () => run === generation;
    const media = win.navigator.mediaDevices;
    try {
      const can = typeof media?.getUserMedia === "function";
      const ctx = can ? audio() : undefined;
      if (!ctx?.audioWorklet)
        throw new Error(t("assistSession.voice.noSupport"));
      await ctx.resume();
      if (!current()) return;
      let stream: MediaStream;
      try {
        stream = await media.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        });
      } catch (error) {
        throw micError(error);
      }
      if (!current()) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      input = stream;
      try {
        await (loaded ??= ctx.audioWorklet.addModule(RECORDER_URL));
      } catch {
        loaded = undefined;
        throw new Error(t("assistSession.voice.failed"));
      }
      if (!current()) return;
      const feed = segmentSpeech(
        ctx.sampleRate,
        () => next.onStart(),
        (wav) => next.onUtterance(toBase64(wav)),
        (level) => next.onLevel(level),
      );
      recorder = new AudioWorkletNode(ctx, "assist-recorder", {
        numberOfOutputs: 0,
      });
      recorder.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
        if (current()) feed(data, playing || ctx.currentTime < fadeEnds);
      };
      source = ctx.createMediaStreamSource(stream);
      source.connect(recorder);
      stream.getAudioTracks()[0].onended = () => {
        if (!current()) return;
        mute();
        next.onError(t("assistSession.voice.lost"));
      };
    } catch (error) {
      // Muted meanwhile: nobody is waiting to hear of it.
      if (!current()) return;
      mute();
      throw error;
    }
  }

  function silence() {
    playRun++;
    playing = false;
    stopPlaying?.();
    stopPlaying = undefined;
  }

  async function play(sound: AssistSound, signal: AbortSignal) {
    silence();
    if (disposed || signal.aborted) return;
    const run = playRun;
    const stale = () => run !== playRun || signal.aborted;
    if (qa) return playQA(sound, signal);
    const ctx = audio();
    const buffer = await ctx.decodeAudioData(fromBase64(sound.wav).buffer);
    if (stale()) return;
    if (ctx.state !== "running") await ctx.resume().catch(() => {});
    if (stale()) return;
    if (ctx.state !== "running")
      throw new Error(t("assistSession.voice.blocked"));
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    // Its own, so that the next sound starts at full while this one fades.
    const level = ctx.createGain();
    node.connect(level);
    level.connect(ctx.destination);
    await new Promise<void>((resolve) => {
      const release = () => {
        node.onended = null;
        node.disconnect();
        level.disconnect();
      };
      let fadeEnd = 0;
      const end = () => {
        signal.removeEventListener("abort", stop);
        if (stopPlaying === stop) stopPlaying = undefined;
        resolve();
      };
      // Softly: whoever waited for this sound goes on at once, and the node is
      // let go when it has faded.
      const stop = () => {
        playing = false;
        const now = ctx.currentTime;
        level.gain.setValueAtTime(1, now);
        level.gain.linearRampToValueAtTime(0, now + FADE_SECONDS);
        fadeEnds = fadeEnd = now + FADE_SECONDS;
        node.onended = () => {
          // (A newer fade keeps its own end.)
          if (fadeEnds === fadeEnd) fadeEnds = 0;
          release();
        };
        node.stop(now + FADE_SECONDS);
        end();
      };
      node.onended = () => {
        playing = false;
        fadeEnds = ctx.currentTime + (ctx.outputLatency ?? 0) + TAIL_SECONDS;
        release();
        end();
      };
      signal.addEventListener("abort", stop, { once: true });
      stopPlaying = stop;
      playing = true;
      node.start();
    });
  }

  function playQA(sound: AssistSound, signal: AbortSignal) {
    const heard: AssistQASound = {
      seconds: sound.seconds,
      bytes: fromBase64(sound.wav).length,
      stopped: false,
    };
    qa!.sounds.push(heard);
    return new Promise<void>((resolve) => {
      const end = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
        playing = false;
        stopPlaying = undefined;
        resolve();
      };
      const stop = () => {
        heard.stopped = true;
        end();
      };
      const timer = setTimeout(
        end,
        Math.min(qa!.playMs ?? QA_PLAY_MS, Math.max(0, sound.seconds * 1000)),
      );
      signal.addEventListener("abort", stop, { once: true });
      stopPlaying = stop;
      playing = true;
    });
  }

  function dispose() {
    mute();
    silence();
    disposed = true;
    void context?.close().catch(() => {});
    context = loaded = undefined;
    if (qa && win.__assistQA === qa) delete win.__assistQA;
  }

  return { listen, mute, play, silence, unlock, dispose };
}
