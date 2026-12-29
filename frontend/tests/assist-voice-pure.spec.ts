// The assistant's voice (0.9.18): the voice detector and the WAV writing, with
// the reference's three tests (assistVoice.test.ts) ported; the desktop QA hook;
// and the backend's handling of the reply's text as it arrives.
import { expect, test } from "@playwright/test";
import { createAssistBackend, DELTA_EVENT } from "../src/assist/backend";
import type { AssistReply, AssistStepInput } from "../src/assist/contract";
import {
  downsamplePcm,
  fromBase64,
  pcmWav,
  segmentSpeech,
  toBase64,
} from "../src/assist/vad";
import { createVoice } from "../src/assist/voice";

const view = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const ascii = (bytes: Uint8Array) =>
  String.fromCharCode(...bytes.subarray(0, 4));

test("a mono 16-bit WAV of the real length; loud samples do not overflow", () => {
  const wav = pcmWav([new Float32Array([-2, 0, 1])], 48000);
  const data = view(wav);
  expect(ascii(wav)).toBe("RIFF");
  expect(data.getUint32(4, true)).toBe(wav.byteLength - 8);
  expect(data.getUint32(24, true)).toBe(48000);
  expect(data.getUint32(40, true)).toBe(6);
  expect(data.getInt16(44, true)).toBe(-32768);
  expect(data.getInt16(48, true)).toBe(32767);
});

test("a short noise does not interrupt, a voice does at once, one clip at the pause", () => {
  let starts = 0;
  const clips: Uint8Array[] = [];
  const feed = segmentSpeech(
    16000,
    () => starts++,
    (wav) => clips.push(wav),
  );
  const send = (amplitude: number, frames: number) => {
    for (let i = 0; i < frames; i++)
      feed(new Float32Array(512).fill(amplitude), true);
  };
  send(0.2, 1);
  send(0.001, 50);
  expect(starts).toBe(0);
  send(0.1, 10);
  expect(starts).toBe(1);
  expect(clips).toHaveLength(0);
  send(0, 40);
  expect(clips).toHaveLength(1);
  expect(clips[0].byteLength).toBeGreaterThan(44);
});

test("48 kHz becomes 16 kHz; while playing, faint echo and short sounds are ignored", () => {
  const samples = new Float32Array(4800);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.sin(i / 20) * 0.2;
  const down = downsamplePcm([samples], 48000, 16000);
  expect(down.rate).toBe(16000);
  expect(down.chunks[0].length).toBe(1600);
  expect(view(pcmWav(down.chunks, down.rate)).getUint32(24, true)).toBe(16000);

  let starts = 0;
  const levels: number[] = [];
  const feed = segmentSpeech(
    16000,
    () => starts++,
    () => {},
    (level) => levels.push(level),
  );
  for (let i = 0; i < 12; i++) feed(new Float32Array(512).fill(0.035), true);
  expect(starts).toBe(0);
  for (let i = 0; i < 3; i++) feed(new Float32Array(512).fill(0.1), true);
  expect(starts).toBe(0);
  expect(levels.length).toBe(15);
});

test("quiet speech passes when nothing is playing; an utterance is at most 30 s", () => {
  let starts = 0;
  const clips: Uint8Array[] = [];
  const feed = segmentSpeech(
    16000,
    () => starts++,
    (wav) => clips.push(wav),
  );
  // 960 chunks of 32 ms are 30.7 s without a pause.
  for (let i = 0; i < 960; i++) feed(new Float32Array(512).fill(0.035), false);
  expect(starts).toBeGreaterThanOrEqual(1);
  expect(clips).toHaveLength(1);
  const seconds = (clips[0].byteLength - 44) / 2 / 16000;
  expect(seconds).toBeGreaterThan(29);
  expect(seconds).toBeLessThanOrEqual(30.05);
});

test("base64 and back", () => {
  const bytes = new Uint8Array(100_000).map((_, i) => i % 256);
  expect(toBase64(new Uint8Array([82, 73, 70, 70, 0]))).toBe("UklGRgA=");
  expect(fromBase64(toBase64(bytes))).toEqual(bytes);
});

test("desktop QA speaks through the hook and hears what would be played", async () => {
  let asked = 0;
  const win = {
    go: { main: { App: { ResetDesktopQA: async () => {} } } },
    navigator: {
      mediaDevices: { getUserMedia: async () => (asked++, null) },
    },
  } as unknown as Window;
  const voice = createVoice({ window: win });
  const qa = win.__assistQA!;
  expect(qa.sounds).toEqual([]);
  expect(qa.utter("abc")).toBe(false);
  const heard: string[] = [];
  await voice.listen({
    onStart: () => heard.push("start"),
    onUtterance: (wav) => heard.push(wav),
    onLevel: () => {},
    onError: () => {},
  });
  // No microphone is ever opened in QA.
  expect(asked).toBe(0);
  expect(qa.utter("abc")).toBe(true);
  expect(heard).toEqual(["start", "abc"]);
  heard.length = 0;
  expect(qa.utter(new Array(8000).fill(0.2))).toBe(true);
  expect(heard[0]).toBe("start");
  expect(ascii(fromBase64(heard[1]))).toBe("RIFF");
  heard.length = 0;
  qa.utter(new Array(8000).fill(0));
  expect(heard).toEqual([]);

  const sound = { wav: toBase64(new Uint8Array(100)), seconds: 0.02 };
  await voice.play(sound, new AbortController().signal);
  const stop = new AbortController();
  const playing = voice.play({ ...sound, seconds: 9 }, stop.signal);
  stop.abort();
  await playing;
  const second = voice.play(
    { ...sound, seconds: 9 },
    new AbortController().signal,
  );
  voice.silence();
  await second;
  expect(qa.sounds).toEqual([
    { seconds: 0.02, bytes: 100, stopped: false },
    { seconds: 9, bytes: 100, stopped: true },
    { seconds: 9, bytes: 100, stopped: true },
  ]);

  voice.mute();
  expect(qa.utter("abc")).toBe(false);
  voice.dispose();
  expect(win.__assistQA).toBeUndefined();
});

/** Web Audio as far as playing goes: what each sound was told to do. */
function fakeAudio() {
  const sounds: {
    ramps: [string, number, number][];
    stoppedAt?: number;
    started: boolean;
    released: boolean;
    end(): void;
  }[] = [];
  class Context {
    state = "running";
    currentTime = 5;
    destination = {};
    resume = async () => {};
    close = async () => {};
    decodeAudioData = async () => ({});
    createBufferSource() {
      const sound = {
        ramps: [] as [string, number, number][],
        stoppedAt: undefined as number | undefined,
        started: false,
        released: false,
        end: () => node.onended?.(),
      };
      sounds.push(sound);
      const node = {
        buffer: null as unknown,
        onended: null as (() => void) | null,
        connect() {},
        disconnect: () => (sound.released = true),
        start: () => (sound.started = true),
        stop: (when: number) => (sound.stoppedAt = when),
      };
      return node;
    }
    createGain() {
      const sound = () => sounds.at(-1)!;
      const own = sound();
      return {
        gain: {
          setValueAtTime: (value: number, at: number) =>
            own.ramps.push(["set", value, at]),
          linearRampToValueAtTime: (value: number, at: number) =>
            own.ramps.push(["ramp", value, at]),
        },
        connect() {},
        disconnect() {},
      };
    }
  }
  const win = {
    AudioContext: Context,
    go: { main: { App: {} } },
    navigator: {},
  } as unknown as Window;
  return { win, sounds };
}

test("a stopped sound fades out in 120 ms; the next one starts at full at once", async () => {
  const { win, sounds } = fakeAudio();
  const voice = createVoice({ window: win });
  const sound = { wav: toBase64(new Uint8Array(100)), seconds: 1 };
  const ready = () => new Promise((r) => setTimeout(r, 0));
  const abort = new AbortController();
  const first = voice.play(sound, abort.signal);
  await ready();
  expect(sounds[0]).toMatchObject({ started: true, ramps: [] });
  abort.abort();
  // Whoever waited goes on at once; the node goes when it has faded.
  await first;
  expect(sounds[0].ramps).toEqual([
    ["set", 1, 5],
    ["ramp", 0, 5.12],
  ]);
  expect(sounds[0].stoppedAt).toBeCloseTo(5.12);
  expect(sounds[0].released).toBe(false);
  const second = voice.play(sound, new AbortController().signal);
  await ready();
  expect(sounds[1]).toMatchObject({ started: true, ramps: [] });
  sounds[0].end();
  expect(sounds[0].released).toBe(true);
  // silence() fades the same way, and only once.
  voice.silence();
  voice.silence();
  await second;
  expect(sounds[1].ramps).toHaveLength(2);
  // One that plays to its end is not faded.
  const third = voice.play(sound, new AbortController().signal);
  await ready();
  sounds[2].end();
  await third;
  expect(sounds[2]).toMatchObject({ released: true, ramps: [] });
  voice.dispose();
});

test("the tail of a sentence that ended is not taken for the person's voice", async () => {
  let feed!: (chunk: Float32Array) => void;
  let end!: () => void;
  const clock = { now: 5 };
  class Context {
    state = "running";
    sampleRate = 16000;
    // What the system says a slow loudspeaker is behind by.
    outputLatency = 0.15;
    destination = {};
    audioWorklet = { addModule: async () => {} };
    get currentTime() {
      return clock.now;
    }
    resume = async () => {};
    close = async () => {};
    decodeAudioData = async () => ({});
    createMediaStreamSource = () => ({ connect() {}, disconnect() {} });
    createBufferSource() {
      const node = {
        buffer: null as unknown,
        onended: null as (() => void) | null,
        connect() {},
        disconnect() {},
        start: () => (end = () => node.onended?.()),
        stop() {},
      };
      return node;
    }
    createGain = () => ({ gain: {}, connect() {}, disconnect() {} });
  }
  class Recorder {
    port = {
      set onmessage(listener: ((e: { data: Float32Array }) => void) | null) {
        if (listener) feed = (data) => listener({ data });
      },
      close() {},
    };
    disconnect() {}
  }
  const global = globalThis as Record<string, unknown>;
  const before = global.AudioWorkletNode;
  global.AudioWorkletNode = Recorder;
  try {
    const track = { stop() {} };
    const voice = createVoice({
      window: {
        AudioContext: Context,
        go: { main: { App: {} } },
        navigator: {
          mediaDevices: {
            getUserMedia: async () => ({
              getTracks: () => [track],
              getAudioTracks: () => [track],
            }),
          },
        },
      } as unknown as Window,
    });
    let starts = 0;
    await voice.listen({
      onStart: () => starts++,
      onUtterance: () => {},
      onLevel: () => {},
      onError: () => {},
    });
    const playing = voice.play(
      { wav: toBase64(new Uint8Array(100)), seconds: 1 },
      new AbortController().signal,
    );
    await new Promise((r) => setTimeout(r, 0));
    end();
    await playing;
    // Loud enough to be a voice in silence, not while something is played.
    const hear = () => {
      for (let i = 0; i < 3; i++) feed(new Float32Array(512).fill(0.035));
    };
    clock.now = 5.34;
    hear();
    expect(starts).toBe(0);
    clock.now = 5.36;
    hear();
    expect(starts).toBe(1);
    voice.dispose();
  } finally {
    global.AudioWorkletNode = before;
  }
});

test("a shipped program has no hook", () => {
  const win = { go: { main: { App: {} } } } as unknown as Window;
  createVoice({ window: win }).dispose();
  expect(win.__assistQA).toBeUndefined();
});

test("the backend passes on only the text of the step that is running", async () => {
  const calls: unknown[][] = [];
  type Listener = (data: { requestID?: string; text?: string }) => void;
  const listeners = new Set<Listener>();
  let finish!: (reply: Partial<AssistReply>) => void;
  const backend = createAssistBackend({
    call: <T>(name: string, ...args: unknown[]) => {
      calls.push([name, ...args]);
      return (
        name === "AssistStep"
          ? new Promise<Partial<AssistReply>>((r) => (finish = r))
          : Promise.resolve("ok")
      ) as Promise<T>;
    },
    on: (event, listener) => {
      expect(event).toBe(DELTA_EVENT);
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const emit: Listener = (data) => [...listeners].forEach((l) => l(data));
  const got: string[] = [];
  const input: AssistStepInput = {
    requestID: "r1",
    canvasID: "c",
    turns: [],
    observation: "{}",
  };
  const running = backend.step(input, (text) => got.push(text));
  emit({ requestID: "r1", text: "a" });
  emit({ requestID: "other", text: "x" });
  emit({ requestID: "r1", text: "" });
  emit({ requestID: "r1", text: "b" });
  finish({ text: "ab", stopReason: "end_turn" });
  expect(await running).toMatchObject({ text: "ab", blocks: [], calls: [] });
  emit({ requestID: "r1", text: "late" });
  expect(got).toEqual(["a", "b"]);
  expect(listeners.size).toBe(0);
  // A cancelled step hears nothing more, though its call is still out.
  const second = backend.step({ ...input, requestID: "r2" }, (t) =>
    got.push(t),
  );
  backend.cancel("r2");
  emit({ requestID: "r2", text: "no" });
  finish({});
  await second;
  expect(got).toEqual(["a", "b"]);
  await backend.speak("s1", "hello", "tide");
  await backend.transcribe("t1", "wav");
  expect(calls.slice(1)).toEqual([
    ["AssistStep", { ...input, requestID: "r2" }],
    ["CancelAssist", "r2"],
    ["AssistSpeak", "s1", "hello", "tide"],
    ["AssistTranscribe", "t1", "wav"],
  ]);
});
