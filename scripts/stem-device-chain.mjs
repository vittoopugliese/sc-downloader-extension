import { createChannelFx } from './stem-channel-fx.mjs';

// Every channel processes its audio through an ordered chain of devices, as in Ableton
// Live: clips → device 1 → device 2 → … → fader. A device is plain data,
// `{ id, type, on, params }`, saved with the project; DEVICE_TYPES says how each type
// sounds and which controls it shows. Adding a device to the library means adding one
// entry here: the chain, the chain editor, automation, exports and pattern renders all
// work from this table and never special-case a type.
//
// A type is { label, icon, category, params, chart, actions?, create(context), render?(buffer, params, options) }.
// `chart` names its chart in scripts/stem-device-charts.mjs. `actions` are momentary buttons
// ({ key, label, hold }) that call node.actions[key](on) on the live device.
// `icon` names an icon of the extension's own set (scripts/icons.js).
// - params: [{ key, label, min, max, step, unit, default, log?, options?, toggle?, group? }]
//   (`options` makes a select, `toggle` a switch; the rest are knobs). Params with a `group`
//   are shown in titled sections, in order.
// - create(context) returns { input, output, apply(params), schedule?(key, events),
//   cancel?(at), meter?(), actions?, graph?, dispose() }. meter() returns { reduction, input, output } in dB.
// - render is optional: without one the device is rendered offline through create().

export const MAX_DEVICES = 16;

// One accent per family, used on the device header and the add menu.
export const CATEGORIES = Object.freeze({
  eq: { label: 'EQ', color: '#4fc3f7' },
  dynamics: { label: 'Dynamics', color: '#ff6b6b' },
  drive: { label: 'Drive', color: '#ffb347' },
  space: { label: 'Space', color: '#a78bfa' },
  modulation: { label: 'Modulation', color: '#4ade80' },
});

const percent = (key, label, fallback = 50) => ({ key, label, min: 0, max: 100, step: 1, unit: '%', default: fallback });
const dbToGain = value => 10 ** (value / 20);

// The Player Tools effects, one device each. Their DSP is the shared SCTempoEffects
// engine (scripts/audio-effects-core.js) with only that effect turned up; `mix` is its
// wet amount and the other keys are its character settings, under the engine's names.
function fxType(name, label, category, character, extra = {}) {
  const defaults = () => globalThis.SCTempoEffects?.DEFAULTS || {};
  const params = [{ ...percent('mix', 'Mix', 35) }, ...character.map(item => ({ ...item, default: defaults()[item.key] ?? item.default }))];
  const settings = params => {
    const value = { [name]: params.mix };
    for (const item of character) value[item.key] = params[item.key];
    return value;
  };
  return {
    label, icon: name, category, params, fx: name, chart: name, ...extra,
    create(context) {
      const output = context.createGain();
      const fx = createChannelFx({ context, output });
      return {
        input: fx.input, output,
        apply: params => fx.apply(settings(params)),
        schedule: (key, events) => fx.schedule(key === 'mix' ? name : key, events),
        cancel: at => fx.cancelAutomation(at),
        // Echo's Hold to Freeze: the repeats loop while held (the engine's own freeze).
        actions: { freeze: on => fx.setDelayFreeze(on) },
        frozen: () => fx.isDelayFrozen(),
        dispose() { fx.setDelayFreeze(false); fx.dispose(); output.disconnect(); },
      };
    },
    // The engine's own offline render, effect tails included.
    async render(buffer, params, { signal, automation = {}, maxBytes } = {}) {
      const events = Object.fromEntries(Object.entries(automation).map(([key, list]) => [key === 'mix' ? name : key, list]));
      return globalThis.SCTempoEffects.renderSample(buffer, settings(params), signal, { maxBytes, automation: events });
    },
  };
}

// Soft clipper for the limiter's drive; cached per amount.
const driveCurves = new Map();
function driveCurve(amount) {
  const key = Math.round(amount);
  if (!driveCurves.has(key)) {
    const k = 1 + key / 100 * 9, curve = new Float32Array(2049), norm = Math.tanh(k);
    for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh(k * (i / 1024 - 1)) / norm;
    driveCurves.set(key, curve);
  }
  return driveCurves.get(key);
}

// Chrome's DynamicsCompressorNode adds its own makeup gain (Chromium's
// DynamicsCompressorKernel: (1 / gain at 0 dBFS) ^ 0.6). The limiter has explicit Makeup
// and Ceiling controls instead, so this returns the gain that cancels it.
const dbOf = value => 20 * Math.log10(value), linear = value => 10 ** (value / 20);
function kneeCurve(x, k, threshold) { return x < threshold ? x : threshold + (1 - Math.exp(-k * (x - threshold))) / k; }
function autoMakeupCompensation(thresholdDb, kneeDb, ratio) {
  const threshold = linear(thresholdDb), kneeEnd = linear(thresholdDb + kneeDb), slope = 1 / ratio;
  let k = 5;
  if (kneeDb > 0) {
    // The knee's curvature makes its end slope equal 1 / ratio (binary search, as Chromium).
    const slopeAt = (x, k) => (dbOf(kneeCurve(x * 1.001, k, threshold)) - dbOf(kneeCurve(x, k, threshold))) / (dbOf(x * 1.001) - dbOf(x));
    let low = .1, high = 10000;
    for (let i = 0; i < 15; i++) { if (slopeAt(kneeEnd, k) < slope) high = k; else low = k; k = Math.sqrt(low * high); }
  }
  const fullRange = 1 < kneeEnd ? kneeCurve(1, k, threshold) : linear(dbOf(kneeCurve(kneeEnd, k, threshold)) + slope * -dbOf(kneeEnd));
  return fullRange ** .6;
}
// Brick wall at the ceiling: the last guard of the limiter, cached per ceiling.
const clipCurves = new Map();
function clipCurve(ceilingDb) {
  const key = Math.round(ceilingDb * 10);
  if (!clipCurves.has(key)) {
    const limit = linear(key / 10), curve = new Float32Array(4097);
    for (let i = 0; i < curve.length; i++) curve[i] = Math.max(-limit, Math.min(limit, i / 2048 - 1));
    clipCurves.set(key, curve);
  }
  return clipCurves.get(key);
}

export const DEVICE_TYPES = Object.freeze({
  eq: {
    label: 'EQ', icon: 'eq', category: 'eq', chart: 'eq', params: [],
    defaults: () => ({ eq: globalThis.SCParametricEQ?.normalize({ enabled: true, bands: [] }) || { enabled: true, bands: [] } }),
    create(context) {
      const graph = globalThis.SCParametricEQ.createGraph(context, { analyse: true });
      let applied = null;
      return {
        input: graph.input, output: graph.output, graph,
        apply(params) {
          const key = JSON.stringify(params.eq);
          if (key === applied) return;
          graph.apply(params.eq, false, applied === null); applied = key;
        },
        dispose: () => graph.dispose(),
      };
    },
    async render(buffer, params, options) {
      if (!globalThis.SCParametricEQ?.isActive(params.eq)) return buffer;
      return renderThrough(DEVICE_TYPES.eq, buffer, params, options);
    },
  },
  // Inspired by Fruity Limiter: input trim, drive, a compressor, makeup, a brick-wall
  // limiter at the ceiling, then output. The device draws input, output and gain reduction
  // over time, like Fruity Limiter's display.
  compressor: {
    label: 'Limiter', icon: 'volume', category: 'dynamics', chart: 'limiter',
    // Fruity Limiter's order: LOUDNESS (gain, saturation, ceiling) and ENVELOPE (attack,
    // release, sustain) on the first row; the compressor and the output on the second.
    params: [
      { key: 'input', label: 'Gain', group: 'Loudness', min: -24, max: 24, step: .1, unit: 'dB', default: 0 },
      { ...percent('drive', 'Sat', 0), group: 'Loudness' },
      { key: 'ceiling', label: 'Ceil', group: 'Loudness', min: -12, max: 0, step: .1, unit: 'dB', default: -.3 },
      { key: 'attack', label: 'Att', group: 'Envelope', min: .1, max: 100, step: .1, unit: 'ms', default: 5, log: true },
      { key: 'release', label: 'Rel', group: 'Envelope', min: 10, max: 1000, step: 1, unit: 'ms', default: 150, log: true },
      { key: 'sustain', label: 'Sustain', group: 'Envelope', min: 0, max: 500, step: 1, unit: 'ms', default: 0 },
      { key: 'threshold', label: 'Thres', group: 'Comp', min: -60, max: 0, step: .1, unit: 'dB', default: -12 },
      { key: 'ratio', label: 'Ratio', group: 'Comp', min: 1, max: 20, step: .1, unit: ':1', default: 4 },
      { key: 'knee', label: 'Knee', group: 'Comp', min: 0, max: 40, step: .5, unit: 'dB', default: 6 },
      { key: 'makeup', label: 'Makeup', group: 'Output', min: 0, max: 24, step: .1, unit: 'dB', default: 0 },
      { key: 'output', label: 'Out', group: 'Output', min: -24, max: 12, step: .1, unit: 'dB', default: 0 },
      { key: 'limit', label: 'Limit', group: 'Output', toggle: true, default: true },
    ],
    create(context) {
      const input = context.createGain(), drive = context.createWaveShaper(), compressor = context.createDynamicsCompressor();
      const makeup = context.createGain(), limiter = context.createDynamicsCompressor(), unlimit = context.createGain(), clip = context.createWaveShaper(), output = context.createGain();
      drive.oversample = '2x'; clip.oversample = '4x';
      // Level taps for the display: after the input trim, and at the output.
      // Read each channel separately so an out-of-phase pair cannot cancel in
      // AnalyserNode's mono downmix. Taps never enter the audible path.
      const taps = [], samples = new Float32Array(512);
      function meterTap(node) {
        const splitter = context.createChannelSplitter(2);
        node.connect(splitter); taps.push(splitter);
        const channels = [0, 1].map(index => {
          const analyser = context.createAnalyser(); analyser.fftSize = samples.length;
          splitter.connect(analyser, index); taps.push(analyser);
          return analyser;
        });
        return () => {
          let max = 0;
          for (const analyser of channels) {
            analyser.getFloatTimeDomainData(samples);
            for (let i = 0; i < samples.length; i++) max = Math.max(max, Math.abs(samples[i]));
          }
          return max > 1e-5 ? dbOf(max) : -100;
        };
      }
      const inputPeak = meterTap(input), outputPeak = meterTap(output);
      input.connect(drive); drive.connect(compressor); compressor.connect(makeup); makeup.connect(limiter); limiter.connect(unlimit); unlimit.connect(clip); clip.connect(output);
      const targets = new Map();
      const set = (param, value, immediate) => {
        if (targets.get(param) === value) return;
        targets.set(param, value);
        param.cancelScheduledValues(context.currentTime);
        if (immediate) param.value = value; else param.setTargetAtTime(value, context.currentTime, .003);
      };
      let previous = null;
      return {
        input, output,
        apply(params) {
          const immediate = previous === null;
          set(input.gain, dbToGain(params.input), immediate);
          if (previous?.drive !== params.drive) drive.curve = params.drive > 0 ? driveCurve(params.drive) : null;
          set(compressor.threshold, params.threshold, immediate);
          set(compressor.ratio, params.ratio, immediate);
          set(compressor.knee, params.knee, immediate);
          // Sustain holds the reduction before it lets go; Web Audio's compressor has no hold
          // stage, so it lengthens the release by the same time.
          compressor.attack.value = params.attack / 1000; compressor.release.value = Math.min(1, (params.release + params.sustain) / 1000);
          // Makeup is the user's alone: each stage's automatic makeup is cancelled here.
          set(makeup.gain, dbToGain(params.makeup) * autoMakeupCompensation(params.threshold, params.knee, params.ratio), immediate);
          // Off, the limiter stage stays in place at 1:1 so its latency does not jump.
          set(limiter.threshold, params.limit ? params.ceiling : 0, immediate);
          set(limiter.ratio, params.limit ? 20 : 1, immediate);
          limiter.knee.value = 0; limiter.attack.value = .001; limiter.release.value = .05;
          set(unlimit.gain, params.limit ? autoMakeupCompensation(params.ceiling, 0, 20) : 1, immediate);
          if (previous?.limit !== params.limit || previous?.ceiling !== params.ceiling) clip.curve = params.limit ? clipCurve(params.ceiling) : null;
          set(output.gain, dbToGain(params.output), immediate);
          previous = params;
        },
        // Total gain reduction (≤ 0) and peak levels, in dB.
        meter: () => ({ reduction: (compressor.reduction || 0) + (limiter.reduction || 0), input: inputPeak(), output: outputPeak() }),
        dispose() { for (const node of [input, drive, compressor, makeup, limiter, unlimit, clip, output, ...taps]) node.disconnect(); },
      };
    },
  },
  saturation: fxType('saturation', 'Saturation', 'drive', [percent('saturationDrive', 'Drive'), percent('saturationTone', 'Tone')]),
  bitcrusher: fxType('bitcrusher', 'Bitcrusher', 'drive', [
    { key: 'bitDepth', label: 'Bits', min: 2, max: 16, step: 1, unit: '', default: 8 }, percent('sampleRateReduction', 'Downsample')]),
  reverb: fxType('reverb', 'Reverb', 'space', [
    percent('reverbSize', 'Size'), { key: 'reverbDecay', label: 'Decay', min: .2, max: 12, step: .1, unit: 's', default: 2.4 },
    { key: 'reverbPreDelay', label: 'Pre-delay', min: 0, max: 200, step: 1, unit: 'ms', default: 20 }, percent('reverbTone', 'Tone'),
    { key: 'reverbRoom', label: 'Room', options: () => Object.keys(globalThis.SCTempoEffects?.REVERB_ROOMS || { hall: 1 }), default: 'hall' }]),
  delay: fxType('delay', 'Echo', 'space', [
    { key: 'delayTime', label: 'Time', min: 60, max: 800, step: 1, unit: 'ms', default: 250 }, percent('delayFeedback', 'Feedback'), percent('delayTone', 'Tone')],
    { actions: [{ key: 'freeze', label: 'Hold to Freeze', hold: true }] }),
  flanger: fxType('flanger', 'Flanger', 'modulation', [
    { key: 'flangerRate', label: 'Rate', min: .05, max: 5, step: .05, unit: 'Hz', default: .25 }, percent('flangerDepth', 'Depth'), percent('flangerFeedback', 'Feedback')]),
  phaser: fxType('phaser', 'Phaser', 'modulation', [
    { key: 'phaserRate', label: 'Rate', min: .05, max: 5, step: .05, unit: 'Hz', default: .2 }, percent('phaserDepth', 'Depth'), percent('phaserFeedback', 'Feedback')]),
});

export const deviceColor = type => CATEGORIES[DEVICE_TYPES[type]?.category]?.color || '#ff9955';

function defaultParams(type) {
  const spec = DEVICE_TYPES[type], params = spec.defaults?.() || {};
  for (const item of spec.params) params[item.key] = item.default;
  return params;
}

function normalizeParams(type, saved) {
  const spec = DEVICE_TYPES[type], params = defaultParams(type);
  if (type === 'eq') {
    try { if (saved?.eq) params.eq = globalThis.SCParametricEQ?.validate(saved.eq) || saved.eq; } catch { /* keep the flat default */ }
    return params;
  }
  for (const item of spec.params) {
    const value = saved?.[item.key];
    if (item.toggle) { if (typeof value === 'boolean') params[item.key] = value; continue; }
    if (item.options) { if (item.options().includes(value)) params[item.key] = value; continue; }
    const number = Number(value);
    if (value == null || !Number.isFinite(number)) continue;
    params[item.key] = Math.round(Math.max(item.min, Math.min(item.max, number)) / item.step) * item.step;
    params[item.key] = Number(params[item.key].toFixed(4));
  }
  return params;
}

export function createDevice(type, params = null) {
  if (!Object.hasOwn(DEVICE_TYPES, type)) throw new RangeError(`Unknown device: ${type}`);
  return { id: crypto.randomUUID(), type, on: true, params: normalizeParams(type, params) };
}

// Unknown types (from a newer version) and malformed entries are dropped.
export function normalizeChain(chain) {
  if (!Array.isArray(chain)) return [];
  const ids = new Set();
  return chain.filter(device => device && typeof device.type === 'string' && Object.hasOwn(DEVICE_TYPES, device.type) && typeof device.id === 'string' && !ids.has(device.id) && ids.add(device.id))
    .slice(0, MAX_DEVICES)
    .map(device => ({ id: device.id, type: device.type, on: device.on !== false, params: normalizeParams(device.type, device.params) }));
}

// The device type whose control `key` is: a mix (`reverb`) or a character key (`reverbSize`).
export function deviceForKey(key) {
  for (const [type, spec] of Object.entries(DEVICE_TYPES)) {
    if (spec.fx === key) return { type, param: 'mix' };
    if (spec.fx && spec.params.some(item => item.key === key)) return { type, param: key };
  }
  return null;
}

// Automation `fx.<key>` on a channel drives the first device of that type in its chain.
export function chainValue(chain, key) {
  const target = deviceForKey(key);
  const device = target && normalizeChain(chain).find(item => item.on && item.type === target.type);
  return device ? device.params[target.param] : null;
}

// Whether the chain changes the sound at all, so silent work can be skipped.
export function chainActive(chain) {
  return normalizeChain(chain).some(device => device.on && (device.type === 'eq' ? globalThis.SCParametricEQ?.isActive(device.params.eq)
    : DEVICE_TYPES[device.type].fx ? device.params.mix > 0 : true));
}

// Projects from before the chain kept one bank of Player Tools FX and one EQ per channel,
// FX first. Each active effect becomes a device in the bank's order, then the EQ.
// `automated` lists effect keys that automation drives, which need their device too.
export function legacyChain(fx, eq, automated = []) {
  const chain = [], core = globalThis.SCTempoEffects, wanted = new Set(automated.map(key => deviceForKey(key)?.type).filter(Boolean));
  if (core && fx && typeof fx === 'object' && fx.bypassed !== true) {
    for (const name of core.EFFECT_NAMES) {
      if (!(Number(fx[name]) > 0) && !wanted.has(name)) continue;
      const params = { mix: Number(fx[name]) || 0 };
      for (const item of DEVICE_TYPES[name].params) if (item.key !== 'mix' && fx[item.key] !== undefined) params[item.key] = fx[item.key];
      chain.push(createDevice(name, params));
    }
  } else for (const name of wanted) chain.push(createDevice(name, { mix: 0 }));
  if (eq && typeof eq === 'object' && globalThis.SCParametricEQ?.isActive(eq)) chain.push(createDevice('eq', { eq }));
  return chain;
}

// Live chain on an AudioContext. `apply(chain)` rewires only when the order or the on/off
// set changes; otherwise each device updates its parameters in place. Devices that are
// off are routed around and keep their state until turned back on.
export function createDeviceChain({ context, output }) {
  const input = context.createGain(), nodes = new Map();
  let order = null, current = [];
  function wire() {
    input.disconnect();
    for (const entry of nodes.values()) entry.post.disconnect();
    let previous = input;
    for (const device of current) {
      if (!device.on) continue;
      const entry = nodes.get(device.id);
      previous.connect(entry.node.input); previous = entry.post;
    }
    previous.connect(output);
  }
  function drop(id) {
    const entry = nodes.get(id);
    clearTimeout(entry.timer);
    entry.post.disconnect(); entry.node.dispose(); nodes.delete(id);
  }
  function update(entry, params, live) {
    const settings = JSON.stringify(params);
    // Assigning a long impulse to a ConvolverNode can take several frames.
    // Sample live room changes at a bounded rate. Commit, undo and disposal
    // always supersede the pending preview.
    if (live && entry.type === 'reverb' && entry.applied && params.mix > 0 &&
        (params.reverbSize !== entry.applied.reverbSize || params.reverbDecay !== entry.applied.reverbDecay)) {
      entry.pending = params;
      entry.timer ??= setTimeout(() => update(entry, entry.pending, false), 50);
      return;
    }
    clearTimeout(entry.timer);
    entry.timer = entry.pending = null;
    if (entry.settings === settings) return;
    entry.node.apply(params);
    entry.applied = params;
    entry.settings = settings;
  }
  function apply(chain, { live = false } = {}) {
    current = normalizeChain(chain);
    const wanted = new Map(current.map(device => [device.id, device]));
    for (const [id, entry] of nodes) if (wanted.get(id)?.type !== entry.type) drop(id);
    for (const device of current) {
      if (!device.on || nodes.has(device.id)) continue;
      const node = DEVICE_TYPES[device.type].create(context), post = context.createGain();
      node.output.connect(post);
      nodes.set(device.id, { type: device.type, node, post });
    }
    const key = JSON.stringify(current.filter(device => device.on).map(device => [device.id, device.type]));
    if (key !== order) { order = key; wire(); }
    for (const device of current) {
      const entry = nodes.get(device.id);
      if (device.on) update(entry, device.params, live);
      else if (entry?.timer != null) {
        clearTimeout(entry.timer);
        entry.timer = entry.pending = null;
      }
    }
  }
  const firstOf = type => current.find(device => device.on && device.type === type);
  return {
    input, apply,
    // Automation `fx.<key>` → the first device of its type that is on.
    schedule(key, events) {
      const target = deviceForKey(key), device = target && firstOf(target.type);
      nodes.get(device?.id)?.node.schedule?.(target.param, events);
    },
    cancelAutomation(at = context.currentTime) { for (const entry of nodes.values()) entry.node.cancel?.(at); },
    // The EQ graph for the editor's spectrum: a given device, else the first EQ.
    eqGraph: (id = null) => nodes.get(id || firstOf('eq')?.id)?.node.graph || null,
    meter: id => current.some(device => device.on && device.id === id) ? nodes.get(id)?.node.meter?.() ?? null : null,
    // A device's momentary action (Echo's freeze); false when the device is not running.
    action(id, key, on) { const node = nodes.get(id)?.node; if (!node?.actions?.[key]) return false; node.actions[key](on); return true; },
    frozen: id => nodes.get(id)?.node.frozen?.() || false,
    dispose() { for (const id of [...nodes.keys()]) drop(id); input.disconnect(); },
  };
}

async function renderThrough(spec, buffer, params, { signal } = {}) {
  const context = new OfflineAudioContext(2, buffer.length, buffer.sampleRate);
  const source = context.createBufferSource(), node = spec.create(context);
  source.buffer = buffer; node.apply(params);
  source.connect(node.input); node.output.connect(context.destination); source.start();
  try {
    const rendered = await context.startRendering();
    signal?.throwIfAborted?.();
    return rendered;
  } finally { node.dispose(); }
}

// Offline: the buffer through each device in order, tails included. `automation` maps
// effect keys (as in `fx.<key>`) to events; the first device of each type receives them.
export async function renderChain(buffer, chain, { signal, automation = {}, maxBytes } = {}) {
  let output = buffer;
  const served = new Set();
  for (const device of normalizeChain(chain)) {
    if (!device.on) continue;
    const spec = DEVICE_TYPES[device.type], own = {};
    if (!served.has(device.type)) {
      served.add(device.type);
      for (const [key, events] of Object.entries(automation)) {
        const target = deviceForKey(key);
        if (target?.type === device.type && events?.length) own[target.param] = events;
      }
    }
    output = spec.render ? await spec.render(output, device.params, { signal, automation: own, maxBytes })
      : await renderThrough(spec, output, device.params, { signal });
    signal?.throwIfAborted?.();
  }
  return output;
}
