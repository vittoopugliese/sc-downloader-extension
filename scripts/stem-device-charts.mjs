import { mountLimiterDisplay } from './stem-limiter-display.mjs';

// One chart per device type, above its controls, like Fruity Limiter's display: it shows
// what the settings do, and dragging it edits them. A type names its chart in
// DEVICE_TYPES (`chart`); a new chart is one entry in CHARTS.
//
// A chart is { x?, y?, animated?, hint, draw(context, view) }. `x` and `y` name the params
// that a horizontal and a vertical drag change (log params move geometrically); without
// either, a click calls onOpen (the EQ opens its editor). view = { width, height, params, time }.
//
// mountDeviceChart(name, { host, t, settings, specs, onEdit, onOpen, read }) returns
// { element, tick(), dispose() }; tick() runs once per animation frame while visible.

const GRID = '#1d2629', AXIS = '#3b4a50', TEXT = '#8fa1a8';
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function frame(context, { width, height }) {
  const background = context.createLinearGradient(0, 0, 0, height);
  background.addColorStop(0, '#1a2124'); background.addColorStop(1, '#0d1214');
  context.fillStyle = background; context.fillRect(0, 0, width, height);
  context.strokeStyle = GRID; context.lineWidth = 1;
  for (let x = 1; x < 8; x++) { const at = Math.round(width * x / 8) + .5; context.beginPath(); context.moveTo(at, 0); context.lineTo(at, height); context.stroke(); }
  for (let y = 1; y < 4; y++) { const at = Math.round(height * y / 4) + .5; context.beginPath(); context.moveTo(0, at); context.lineTo(width, at); context.stroke(); }
}
function label(context, text, x, y, align = 'left', color = TEXT) {
  context.font = '600 10px ui-monospace, monospace'; context.textAlign = align;
  context.strokeStyle = '#101719'; context.lineWidth = 3; context.strokeText(text, x, y);
  context.fillStyle = color; context.fillText(text, x, y);
}
// Deterministic noise, so a reverb tail does not shimmer between frames.
const noise = index => { const value = Math.sin(index * 127.1 + 311.7) * 43758.5453; return value - Math.floor(value); };
// `tone` (0–100) blends a dark colour into a bright one.
function toneColor(tone, cool, warm) {
  const rgb = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)), a = rgb(cool), b = rgb(warm), share = clamp(tone, 0, 100) / 100;
  return `rgb(${a.map((value, i) => Math.round(value + (b[i] - value) * share)).join(',')})`;
}

let responseContext = null;
const responses = new Map();
// The EQ's magnitude in dB at `frequencies`, from the same graph the audio uses.
function eqResponse(eq, frequencies) {
  const key = JSON.stringify([frequencies.length, eq]);
  if (responses.has(key)) return responses.get(key);
  const equalizer = globalThis.SCParametricEQ;
  let values = new Float32Array(frequencies.length);
  if (equalizer?.isActive(eq)) {
    responseContext ||= new OfflineAudioContext(1, 128, 44100);
    const graph = equalizer.createGraph(responseContext);
    try { graph.apply(eq, false, true); values = graph.response(frequencies); } finally { graph.dispose(); }
  }
  if (responses.size > 32) responses.clear();
  responses.set(key, values);
  return values;
}

export const CHARTS = Object.freeze({
  // Frequency response, 20 Hz–20 kHz, ±18 dB. Click opens the curve editor.
  eq: {
    hint: ['Frequency response · click to edit the curve', 'Respuesta en frecuencia · clic para editar la curva'],
    draw(context, { width, height, params }) {
      frame(context, { width, height });
      const frequencies = new Float32Array(Math.max(2, Math.floor(width)));
      for (let i = 0; i < frequencies.length; i++) frequencies[i] = 20 * 1000 ** (i / (frequencies.length - 1));
      const values = eqResponse(params.eq, frequencies), y = db => height / 2 - clamp(db, -18, 18) / 18 * (height / 2 - 4);
      context.strokeStyle = AXIS; context.beginPath(); context.moveTo(0, Math.round(height / 2) + .5); context.lineTo(width, Math.round(height / 2) + .5); context.stroke();
      context.beginPath(); context.moveTo(0, height / 2);
      for (let i = 0; i < values.length; i++) context.lineTo(i, y(values[i]));
      context.lineTo(width, height / 2); context.closePath();
      context.fillStyle = 'rgba(79, 195, 247, .18)'; context.fill();
      context.beginPath(); for (let i = 0; i < values.length; i++) context.lineTo(i, y(values[i]));
      context.strokeStyle = '#4fc3f7'; context.lineWidth = 1.5; context.stroke();
      for (const [hz, text] of [[100, '100'], [1000, '1k'], [10000, '10k']]) label(context, text, Math.log(hz / 20) / Math.log(1000) * width + 2, height - 3);
      if (!(params.eq?.bands || []).length) label(context, 'FLAT', width - 4, 10, 'right');
    },
  },
  // The room's impulse: the dry hit, pre-delay, then the room's decay envelope.
  // Size makes it denser, tone brighter; mix is the tail's height.
  reverb: {
    x: 'reverbDecay', y: 'reverbSize',
    hint: ['Impulse: drag ↔ decay, ↕ size', 'Impulso: arrastrá ↔ caída, ↕ tamaño'],
    draw(context, { width, height, params }) {
      frame(context, { width, height });
      const fx = globalThis.SCTempoEffects, exponent = fx.reverbExponent(params.reverbRoom, params.reverbSize);
      const tail = params.mix / 100 * fx.MAX_SEND.reverb, decay = params.reverbDecay, start = params.reverbPreDelay / 1000;
      const seconds = Math.max(6, start + decay), x = time => time / seconds * width, base = height - 3;
      context.strokeStyle = '#e6e0f5'; context.lineWidth = 2; context.beginPath(); context.moveTo(1.5, base); context.lineTo(1.5, 4); context.stroke();
      const density = 1 + Math.round(params.reverbSize / 100 * 3), color = toneColor(params.reverbTone, '#5b4b8a', '#c4b5fd');
      context.strokeStyle = color; context.lineWidth = 1; context.beginPath();
      for (let column = Math.max(3, Math.round(x(start))); column < width; column++) {
        const time = column / width * seconds;
        if (time >= start + decay) break;
        const envelope = (1 - Math.max(0, time - start) / decay) ** exponent;
        for (let k = 0; k < density; k++) {
          // Square root: a level scale closer to hearing, so the tail stays visible.
          const size = Math.sqrt(envelope * tail) * (base - 4) * (.35 + .65 * noise(column * 4 + k));
          context.moveTo(column + .5, base); context.lineTo(column + .5, base - size);
        }
      }
      context.stroke();
      // End of the generated impulse.
      const end = Math.min(width - 1, x(start + decay));
      context.setLineDash([3, 3]); context.strokeStyle = '#a78bfa'; context.beginPath(); context.moveTo(end + .5, 0); context.lineTo(end + .5, height); context.stroke(); context.setLineDash([]);
      label(context, `${decay.toFixed(1)} s`, width - 4, 10, 'right', '#c4b5fd');
      label(context, `SIZE ${Math.round(params.reverbSize)}%`, 6, 10);
    },
  },
  // Echo taps: the dry hit, then one repeat per delay time, each quieter by the feedback.
  delay: {
    x: 'delayTime', y: 'delayFeedback',
    hint: ['Repeats: drag ↔ time, ↕ feedback', 'Repeticiones: arrastrá ↔ tiempo, ↕ realimentación'],
    draw(context, { width, height, params, frozen }) {
      frame(context, { width, height });
      const seconds = 2.4, base = height - 3, time = params.delayTime / 1000, feedback = frozen ? .985 : params.delayFeedback / 100 * .82;
      const color = toneColor(params.delayTone, '#4c3f86', '#c4b5fd');
      context.fillStyle = '#e6e0f5'; context.fillRect(1, 4, 3, base - 4);
      let level = params.mix / 100 * globalThis.SCTempoEffects.MAX_SEND.delay;
      for (let tap = 1; tap * time < seconds && level > .01; tap++) {
        const at = tap * time / seconds * width, size = Math.sqrt(level) * (base - 4);
        context.fillStyle = color; context.fillRect(Math.round(at) - 1, base - size, 3, size);
        level *= feedback;
      }
      label(context, `${Math.round(params.delayTime)} ms`, 6, 10);
      label(context, frozen ? 'FREEZE' : `FB ${Math.round(params.delayFeedback)}%`, width - 4, 10, 'right', frozen ? '#ffd166' : TEXT);
    },
  },
  // The flanger's sweep: its delay time moving with the LFO; feedback leaves echoes of it.
  flanger: {
    x: 'flangerRate', y: 'flangerDepth', animated: true,
    hint: ['Sweep: drag ↔ rate, ↕ depth', 'Barrido: arrastrá ↔ velocidad, ↕ profundidad'],
    draw(context, { width, height, params, time }) {
      frame(context, { width, height });
      const seconds = 4, middle = height / 2, amplitude = params.flangerDepth / 100 * (height / 2 - 5);
      const wave = (x, lag = 0) => middle - Math.sin(2 * Math.PI * params.flangerRate * (x / width * seconds - time - lag)) * amplitude;
      for (let echo = 3; echo >= 0; echo--) {
        if (echo && params.flangerFeedback < echo * 25) continue;
        context.strokeStyle = echo ? `rgba(74, 222, 128, ${.15 / echo})` : '#4ade80'; context.lineWidth = echo ? 3 : 1.5;
        context.beginPath(); for (let x = 0; x <= width; x += 2) context.lineTo(x, wave(x, echo * .04)); context.stroke();
      }
      context.fillStyle = '#d9ffe6'; context.beginPath(); context.arc(width - 3, wave(width), 2.5, 0, Math.PI * 2); context.fill();
      label(context, `${params.flangerRate.toFixed(2)} Hz`, 6, 10);
      label(context, `DEPTH ${Math.round(params.flangerDepth)}%`, width - 10, 10, 'right');
    },
  },
  // The phaser's notches across the spectrum, swept by the LFO; feedback sharpens them.
  phaser: {
    x: 'phaserRate', y: 'phaserDepth', animated: true,
    hint: ['Notches: drag ↔ rate, ↕ depth', 'Muescas: arrastrá ↔ velocidad, ↕ profundidad'],
    draw(context, { width, height, params, time }) {
      frame(context, { width, height });
      const sweep = Math.sin(2 * Math.PI * params.phaserRate * time) * params.phaserDepth / 100;
      const sharp = 1 + params.phaserFeedback / 100 * 6, top = 6, base = height - 3;
      context.beginPath(); context.moveTo(0, base);
      for (let x = 0; x <= width; x += 1) {
        const position = x / width; let gain = 1;
        for (let notch = 0; notch < 4; notch++) {
          const centre = .18 + notch * .2 + sweep * .12, distance = Math.abs(position - centre) * 40;
          gain *= 1 - .9 / (1 + distance ** 2 * sharp / 4);
        }
        context.lineTo(x, base - gain * (base - top));
      }
      context.lineTo(width, base); context.closePath();
      context.fillStyle = 'rgba(74, 222, 128, .22)'; context.fill();
      context.strokeStyle = '#4ade80'; context.lineWidth = 1.5; context.stroke();
      label(context, `${params.phaserRate.toFixed(2)} Hz`, 6, 10);
      label(context, `DEPTH ${Math.round(params.phaserDepth)}%`, width - 4, 10, 'right');
    },
  },
  // Dry plus the parallel saturation send, before tone filtering and limiting.
  saturation: {
    x: 'mix', y: 'saturationDrive',
    hint: ['Curve: drag ↕ drive, ↔ mix', 'Curva: arrastrá ↕ drive, ↔ mezcla'],
    draw(context, { width, height, params }) {
      frame(context, { width, height });
      const fx = globalThis.SCTempoEffects, drive = fx.saturationAmount(params.saturationDrive);
      const mix = params.mix / 100 * fx.MAX_SEND.saturation, size = Math.min(width, height) / 2 - 4;
      const centreX = width / 2, centreY = height / 2, scaleX = (width / 2 - 6);
      context.strokeStyle = AXIS; context.beginPath(); context.moveTo(6, centreY + size); context.lineTo(width - 6, centreY - size); context.stroke();
      const color = toneColor(params.saturationTone, '#b45309', '#ffd08a');
      context.strokeStyle = color; context.lineWidth = 2; context.beginPath();
      for (let x = 6; x <= width - 6; x++) {
        const input = (x - centreX) / scaleX, curve = Math.tanh(drive * input) / Math.tanh(drive);
        context.lineTo(x, centreY - (input + mix * curve) / (1 + mix) * size);
      }
      context.stroke();
      label(context, `DRIVE ${Math.round(params.saturationDrive)}%`, 6, 10);
      label(context, `MIX ${Math.round(params.mix)}%`, width - 4, height - 4, 'right');
    },
  },
  // One sine cycle after the crusher: fewer bits mean coarser steps, downsampling longer ones.
  bitcrusher: {
    x: 'sampleRateReduction', y: 'bitDepth',
    hint: ['Steps: drag ↕ bits, ↔ downsample', 'Escalones: arrastrá ↕ bits, ↔ downsample'],
    draw(context, { width, height, params }) {
      frame(context, { width, height });
      const middle = height / 2, size = height / 2 - 5, levels = 2 ** (params.bitDepth - 1), hold = globalThis.SCTempoEffects.crusherHold(params.sampleRateReduction);
      const ideal = x => Math.sin(2 * Math.PI * x / width);
      context.strokeStyle = AXIS; context.lineWidth = 1; context.beginPath(); for (let x = 0; x <= width; x += 2) context.lineTo(x, middle - ideal(x) * size); context.stroke();
      const mix = params.mix / 100 * globalThis.SCTempoEffects.MAX_SEND.bitcrusher;
      context.strokeStyle = '#ffb347'; context.lineWidth = 1.5; context.beginPath();
      for (let x = 0; x <= width; x++) {
        const held = Math.floor(x / hold) * hold, crushed = Math.round(ideal(held) * levels) / levels;
        context.lineTo(x, middle - (ideal(x) + mix * crushed) / (1 + mix) * size);
      }
      context.stroke();
      label(context, `${params.bitDepth} BITS`, 6, 10);
      label(context, `DS ${Math.round(params.sampleRateReduction)}%`, width - 4, 10, 'right');
    },
  },
});

export function mountDeviceChart(name, options) {
  if (name === 'limiter') return mountLimiterDisplay(options);
  const chart = CHARTS[name];
  if (!chart) return null;
  const { host, t, settings, specs, onEdit, onOpen, state } = options;
  const wrap = document.createElement('div'); wrap.className = `device-chart device-chart-${name}`;
  const canvas = document.createElement('canvas');
  canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', t(...chart.hint)); canvas.dataset.scdlTooltip = t(...chart.hint) +
    (chart.x || chart.y ? t(' · Shift fine · double-click resets', ' · Shift fino · doble clic restablece') : '');
  wrap.append(canvas); host.append(wrap);
  const context = canvas.getContext('2d'), spec = key => specs.find(item => item.key === key);
  let width = 0, height = 0, ratio = 1, drag = null, drawn = null, lastFrozen;
  canvas.style.cursor = chart.x && chart.y ? 'move' : chart.x ? 'ew-resize' : chart.y ? 'ns-resize' : 'pointer';
  function resize() {
    const nextRatio = Math.min(2, globalThis.devicePixelRatio || 1), nextWidth = Math.max(60, wrap.clientWidth), nextHeight = Math.max(30, wrap.clientHeight);
    if (nextWidth === width && nextHeight === height && nextRatio === ratio) return false;
    width = nextWidth; height = nextHeight; ratio = nextRatio;
    canvas.width = width * ratio; canvas.height = height * ratio; canvas.style.width = `${width}px`; canvas.style.height = `${height}px`;
    return true;
  }
  // A drag of the full width or height covers the param's whole range.
  function moved(key, start, distance, size, fine) {
    const item = spec(key), share = distance / size * fine;
    const value = item.log ? start * (item.max / item.min) ** share : start + share * (item.max - item.min);
    return Number((Math.round(clamp(value, item.min, item.max) / item.step) * item.step).toFixed(4));
  }
  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag || !event.isPrimary) return;
    event.preventDefault(); event.stopPropagation();
    if (!chart.x && !chart.y) { onOpen?.(); return; }
    canvas.setPointerCapture(event.pointerId);
    const box = canvas.getBoundingClientRect();
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, box, start: { ...settings() }, values: {} };
  });
  canvas.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const fine = event.shiftKey ? .25 : 1;
    let changed = false;
    for (const [key, distance, size] of [[chart.x, event.clientX - drag.x, drag.box.width], [chart.y, drag.y - event.clientY, drag.box.height * 1.5]]) {
      if (!key) continue;
      const value = moved(key, drag.start[key], distance, size, fine);
      if (value !== (drag.values[key] ?? drag.start[key])) { drag.values[key] = value; changed = true; }
    }
    if (changed) onEdit(drag.values, { live: true });
  });
  const finish = event => {
    if (drag?.id !== event.pointerId) return;
    const { values } = drag; drag = null;
    if (Object.keys(values).length) onEdit(values);
  };
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', finish);
  canvas.addEventListener('lostpointercapture', finish);
  canvas.addEventListener('dblclick', () => {
    const keys = [chart.x, chart.y].filter(Boolean);
    if (keys.length) onEdit(Object.fromEntries(keys.map(key => [key, spec(key).default])));
  });
  canvas.addEventListener('dragstart', event => event.preventDefault());
  return {
    element: wrap,
    tick() {
      if (!wrap.isConnected) return;
      const params = settings(), frozen = state?.().frozen;
      // Still charts redraw only when their settings or size change.
      if (!resize() && !chart.animated && params === drawn && frozen === lastFrozen) return;
      drawn = params; lastFrozen = frozen;
      context.setTransform(ratio, 0, 0, ratio, 0, 0); context.textBaseline = 'alphabetic';
      chart.draw(context, { width, height, params, time: performance.now() / 1000, frozen });
    },
    dispose() { wrap.remove(); },
  };
}
