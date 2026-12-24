// Cutting what the microphone hears into utterances, and writing them as WAV.
// Ported from the reference's assistVoice.ts (segmentSpeech, pcmWav,
// downsamplePcm); the thresholds and times are its own. Pure.

/** A mono 16-bit PCM WAV file. */
export function pcmWav(chunks: Float32Array[], rate: number): Uint8Array {
  const size = chunks.reduce((sum, chunk) => sum + chunk.length, 0) * 2;
  const buffer = new ArrayBuffer(44 + size);
  const view = new DataView(buffer);
  const word = (offset: number, value: string) =>
    Array.from(value).forEach((char, i) =>
      view.setUint8(offset + i, char.charCodeAt(0)),
    );
  word(0, "RIFF");
  view.setUint32(4, 36 + size, true);
  word(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  word(36, "data");
  view.setUint32(40, size, true);
  let offset = 44;
  for (const chunk of chunks) {
    for (const value of chunk) {
      view.setInt16(
        offset,
        Math.max(-32768, Math.min(32767, Math.round(value * 32768))),
        true,
      );
      offset += 2;
    }
  }
  return new Uint8Array(buffer);
}

export function downsamplePcm(
  chunks: Float32Array[],
  fromRate: number,
  targetRate = 16000,
): { chunks: Float32Array[]; rate: number } {
  if (!chunks.length || fromRate <= targetRate) {
    return { chunks, rate: fromRate };
  }
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const merged = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  const ratio = fromRate / targetRate;
  const length = Math.max(1, Math.floor(total / ratio));
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(total, Math.floor((i + 1) * ratio));
    if (end <= start) {
      out[i] = merged[Math.min(start, total - 1)];
      continue;
    }
    let sum = 0;
    for (let j = start; j < end; j++) sum += merged[j];
    out[i] = sum / (end - start);
  }
  return { chunks: [out], rate: targetRate };
}

/**
 * Feed it the microphone's chunks one by one. It calls start when the person
 * begins to speak and finish with the utterance (16 kHz WAV, at most 30 s) after
 * 700 ms of silence. While something is being played (playing), the threshold is
 * higher and the voice must last longer, so the loudspeaker's echo does not
 * interrupt.
 */
export function segmentSpeech(
  rate: number,
  start: () => void,
  finish: (wav: Uint8Array) => void,
  onLevel?: (level: number) => void,
) {
  const chunks: Float32Array[] = [];
  let active = false;
  let voiced = 0;
  let silence = 0;
  let floor = 0.003;
  return (chunk: Float32Array, playing: boolean) => {
    const ms = (1000 * chunk.length) / rate;
    const rms = Math.sqrt(
      chunk.reduce((sum, value) => sum + value * value, 0) / chunk.length,
    );
    onLevel?.(Math.min(1, rms / 0.12));
    const loud =
      rms > Math.max(playing ? 0.042 : 0.012, floor * (playing ? 3.6 : 2.8));
    chunks.push(chunk);
    if (!active) {
      if (!loud) floor = 0.96 * floor + 0.04 * rms;
      if (chunks.length * ms > 400) chunks.shift();
      voiced = loud ? voiced + ms : 0;
      if (voiced < (playing ? 160 : 95)) return;
      active = true;
      start();
    }
    silence = loud ? 0 : silence + ms;
    if (silence >= 700 || chunks.length * ms >= 30000) {
      active = false;
      voiced = silence = 0;
      onLevel?.(0);
      const downsampled = downsamplePcm(chunks.splice(0), rate, 16000);
      finish(pcmWav(downsampled.chunks, downsampled.rate));
    }
  };
}

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  // In slices: String.fromCharCode takes its bytes as arguments.
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** The page's CSP has no data: fetch, so base64 is read with atob. */
export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
