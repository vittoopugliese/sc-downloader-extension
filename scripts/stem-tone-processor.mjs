import createSignalsmith from './vendor/signalsmith/wasm-factory.mjs';

// One processor after the shared mix keeps all five sources sample-aligned.
// BufferSource playbackRate supplies speed; reciprocal transposition keeps tone.
// The `semitones` parameter transposes on top of that: the playlist's channel pitch
// automation. `always` keeps the stretcher running at factor 1 too, so its latency stays
// constant while that automation crosses 0 st.
class StemToneProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'semitones', defaultValue: 0, minValue: -48, maxValue: 48, automationRate: 'k-rate' }];
  }
  constructor(options) {
    super();
    this.factor = 1;
    this.active = false;
    this.always = options?.processorOptions?.always === true;
    this.semitones = 0;
    this.port.onmessage = ({ data }) => {
      if (data.type === 'dispose') { this.disposed = true; this.wasm = null; return; }
      if (typeof data.always === 'boolean') this.always = data.always;
      // `transpose` sets the pitch factor directly: the playlist's live stretch of one clip.
      const transpose = Number(data.transpose), direct = Number.isFinite(transpose) && transpose > 0;
      const active = direct ? transpose !== 1 : !!data.keepTone && data.rate !== 1;
      this.factor = direct ? Math.max(1 / 16, Math.min(16, transpose)) : 1 / Math.max(.1, Math.min(3, Number(data.rate) || 1));
      if (active !== this.active || data.reset) this.wasm?._reset();
      this.active = active;
      this.applyFactor();
    };
    createSignalsmith().then(wasm => {
      if (this.disposed) return;
      wasm._main();
      wasm._configure(2, Math.round(sampleRate * .12), Math.round(sampleRate * .03), true);
      wasm._reset();
      this.pointer = wasm._setBuffers(2, 128);
      this.wasm = wasm;
      this.applyFactor();
      this.port.postMessage({ type: 'ready', latency: (wasm._inputLatency() + wasm._outputLatency()) / sampleRate });
    }).catch(error => this.port.postMessage({ type: 'error', message: String(error) }));
  }
  applyFactor() {
    this.wasm?._setTransposeFactor(Math.max(1 / 16, Math.min(16, this.factor * 2 ** (this.semitones / 12))), 8000 / sampleRate);
  }
  process(inputs, outputs, parameters) {
    if (this.disposed) return false;
    const input = inputs[0], output = outputs[0];
    const semitones = parameters?.semitones?.[0] ?? 0;
    if (Math.abs(semitones - this.semitones) > 1e-4) { this.semitones = semitones; this.applyFactor(); }
    if (!this.wasm || !(this.active || this.always || this.semitones !== 0)) {
      output.forEach((channel, index) => { if (input[index]) channel.set(input[index]); else channel.fill(0); });
      return true;
    }
    const wasm = this.wasm;
    for (let i = 0; i < 2; i++) {
      const channel = new Float32Array(wasm.HEAP8.buffer, this.pointer + i * 128 * 4, 128);
      if (input[i]) channel.set(input[i]); else channel.fill(0);
    }
    wasm._process(128, 128);
    output.forEach((channel, i) => channel.set(new Float32Array(wasm.HEAP8.buffer, this.pointer + (i + 2) * 128 * 4, 128)));
    return true;
  }
}
registerProcessor('scdl-stem-tone', StemToneProcessor);
