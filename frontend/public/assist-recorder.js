// The assistant's microphone on the audio thread: it only cuts the sound into
// chunks of 512 samples, so that a busy page cannot lose any. A real file of its
// own, because the page's CSP allows no blob: or data: modules. Loaded by
// src/assist/voice.ts. Ported from the reference's assistRecorder.js.
class AssistRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = new Float32Array(512);
    this.size = 0;
  }

  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (const sample of input) {
      this.chunk[this.size++] = sample;
      if (this.size === this.chunk.length) {
        this.port.postMessage(this.chunk);
        this.size = 0;
      }
    }
    return true;
  }
}
registerProcessor("assist-recorder", AssistRecorder);
