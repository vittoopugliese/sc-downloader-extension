// The landing's live SEIB studio. It runs the extension's own audio code on a demo song:
// the Player Tools FX (audio-effects-core.js), the parametric EQ and its panel, the
// recorder and its panel, and the Stem Extractor's Keep Tone processor (Signalsmith Stretch).
import { createEqualizedOutput } from './local-audio-output.mjs';
import { createKnob } from './ui-knob.mjs';
import { renderSong, mixDown, STEM_KEYS, SAMPLE_RATE, BPM } from './landing-song.mjs';

const studio = document.getElementById('studio');
const { t } = window.PTLandingI18n;
const $ = id => document.getElementById(id);
const PAD_KEYS = ['z', 'x', 'c', 'v', 'b', 'n', 'm', 'l'];
const KIT = ['kick1', 'clap1', 'hat1', 'kick2', 'snare1', 'tom1', 'clap2', 'hat2'];
const COLORS = { vocals: '#ff5500', drums: '#ff8a4c', bass: '#ffb98f', other: '#9a9a9a', original: '#ff7b38' };
const MAX_FILE_SECONDS = 600;

let context = null, toneNode = null, toneReady = null;
const mix = createEqualizedOutput({ audioContext: () => context ||= new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' }) });

// Session: the demo stems, or one "original" lane when the visitor opens a file.
let demo = null, lanes = [], mixBuffer = null, spectrum = null, duration = 0, source = 'demo';
let playing = false, rate = 1, keepTone = false, loop = null, offset = 0, startedAt = 0, voices = [];
let bank = 'chops';
const kit = new Map();

const fmt = seconds => {
  const safe = Math.max(0, seconds || 0), minutes = Math.floor(safe / 60), rest = safe - minutes * 60;
  return `${minutes}:${rest.toFixed(1).padStart(4, '0')}`;
};

/* ---------- Audio graph ---------- */

async function prepareTone(audio) {
  if (!toneReady) toneReady = (async () => {
    await audio.audioWorklet.addModule(new URL('./stem-tone-processor.mjs', import.meta.url));
    const node = new AudioWorkletNode(audio, 'scdl-stem-tone', { outputChannelCount: [2], channelCount: 2 });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Tone processor timeout')), 15000);
      node.port.onmessage = ({ data }) => {
        clearTimeout(timer);
        if (data.type === 'ready') resolve(); else reject(new Error(data.message));
      };
      node.onprocessorerror = () => { clearTimeout(timer); reject(new Error('Tone processor failed')); };
    }).catch(error => { node.port.postMessage({ type: 'dispose' }); node.disconnect(); throw error; });
    node.connect(mix.input());
    toneNode = node;
  })().catch(error => { toneReady = null; throw error; });
  return toneReady;
}

// Every lane has a bus: playback goes through Keep Tone, pads skip it like in SEIB.
async function songOutput() {
  const audio = mix.getPlaybackContext();
  if (audio.state === 'suspended') await audio.resume();
  try { await prepareTone(audio); return toneNode; } catch (error) { console.warn('[SEIB studio] Keep Tone unavailable', error); keepToneInput.disabled = true; return mix.input(); }
}

function laneGain(lane) {
  const soloed = lanes.some(item => item.solo);
  return lane.muted || (soloed && !lane.solo) ? 0 : lane.volume;
}

function ensureBuses(output) {
  const audio = mix.getPlaybackContext();
  for (const lane of lanes) {
    if (lane.bus?.context === audio && lane.busOutput === output) continue;
    lane.bus?.disconnect();
    lane.bus = audio.createGain();
    lane.bus.gain.value = laneGain(lane);
    lane.bus.connect(output); lane.busOutput = output;
  }
}

function applyLaneGains() {
  for (const lane of lanes) {
    if (lane.bus) lane.bus.gain.setTargetAtTime(laneGain(lane), lane.bus.context.currentTime, .012);
    lane.element.classList.toggle('silent', laneGain(lane) === 0);
  }
  drawLanes();
}

const bounds = () => loop ? [loop.start, loop.end] : [0, duration];

function position() {
  if (!playing || !context) return offset;
  const [start, end] = bounds();
  let at = offset + Math.max(0, context.currentTime - startedAt) * rate;
  if (at >= end) at = start + (at - start) % (end - start);
  return at;
}

function stopVoices() {
  for (const voice of voices) { try { voice.stop(); } catch {} voice.disconnect(); }
  voices = [];
}

async function start() {
  if (!lanes.length) return;
  const output = await songOutput();
  const audio = mix.getPlaybackContext();
  ensureBuses(output);
  stopVoices();
  const [from, to] = bounds();
  if (offset < from || offset >= to - .01) offset = from;
  startedAt = audio.currentTime + .02;
  voices = lanes.map(lane => {
    const node = audio.createBufferSource();
    node.buffer = lane.buffer; node.loop = true; node.loopStart = from; node.loopEnd = to;
    node.playbackRate.value = rate;
    node.connect(lane.bus); node.start(startedAt, offset);
    return node;
  });
  toneNode?.port.postMessage({ rate, keepTone, reset: true });
  playing = true; renderTransport(); tick();
}

function pause() {
  if (!playing) return;
  offset = position(); stopVoices(); playing = false; renderTransport();
}

function restart() { if (playing) { offset = position(); start(); } else drawPlayhead(); }

function seek(seconds) { offset = Math.max(0, Math.min(duration - .01, seconds)); restart(); }

function setRate(value, preserve = keepTone) {
  const next = Math.round(Math.max(.1, Math.min(3, Number(value) || 1)) * 10000) / 10000;
  if (playing) { offset = position(); startedAt = context.currentTime; }
  rate = next; keepTone = preserve;
  for (const voice of voices) voice.playbackRate.setValueAtTime(rate, context.currentTime);
  toneNode?.port.postMessage({ rate, keepTone });
  renderTempo();
}

/* ---------- Pads ---------- */

async function loadKit() {
  const audio = mix.getPlaybackContext();
  await Promise.all(KIT.map(async name => {
    if (kit.has(name)) return;
    kit.set(name, fetch(new URL(`../assets/drums/${name}.wav`, import.meta.url))
      .then(response => response.arrayBuffer()).then(bytes => audio.decodeAudioData(bytes)).catch(() => null));
  }));
}

const padVoices = new Map();
async function hitPad(index) {
  const button = padButtons[index];
  button.classList.add('hit'); setTimeout(() => button.classList.remove('hit'), 110);
  const audio = mix.getPlaybackContext();
  if (audio.state === 'suspended') audio.resume();
  const input = mix.input(), now = audio.currentTime;
  padVoices.get(index)?.forEach(voice => { try { voice.stop(now + .008); } catch {} });
  const started = [];
  if (bank === 'kit') {
    loadKit();
    const buffer = await kit.get(KIT[index]);
    if (!buffer) return;
    const node = audio.createBufferSource(); node.buffer = buffer; node.connect(input); node.start(); started.push(node);
  } else {
    // A chop: one eighth of the loop (or of the whole song), from every audible lane.
    const [from, to] = bounds(), length = (to - from) / 8, at = from + index * length;
    for (const lane of lanes) {
      const level = laneGain(lane);
      if (!level) continue;
      const node = audio.createBufferSource(), envelope = audio.createGain();
      node.buffer = lane.buffer; node.playbackRate.value = rate;
      envelope.gain.setValueAtTime(0, now); envelope.gain.linearRampToValueAtTime(level, now + .004);
      const end = now + length / rate;
      envelope.gain.setValueAtTime(level, Math.max(now + .005, end - .012)); envelope.gain.linearRampToValueAtTime(0, end);
      node.connect(envelope).connect(input); node.start(now, at, length + .01); started.push(node);
    }
    flashChop(index);
  }
  padVoices.set(index, started);
}

/* ---------- Drawing ---------- */

const wave = $('st-wave'), waveCanvas = wave.querySelector('canvas'), loopBox = $('st-loop'), playhead = $('st-playhead');

function sizeCanvas(canvas) {
  const ratio = Math.min(2, devicePixelRatio || 1), rect = canvas.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width * ratio)), height = Math.max(1, Math.round(rect.height * ratio));
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  return canvas.getContext('2d');
}

// Same coloring as the Player Tools waveform: bass, mids and treble mixed into RGB.
function drawWave() {
  const ctx = sizeCanvas(waveCanvas), { width, height } = waveCanvas;
  ctx.clearRect(0, 0, width, height);
  if (!spectrum) return;
  const { peaks, bands } = spectrum, count = peaks.length;
  let maximum = 0;
  for (const peak of peaks) maximum = Math.max(maximum, peak);
  if (!maximum) return;
  const [from, to] = loop ? [loop.start / duration, loop.end / duration] : [0, 1];
  for (let x = 0; x < width; x++) {
    const a = Math.floor(x / width * count), b = Math.max(a + 1, Math.floor((x + 1) / width * count));
    let peak = 0, low = 0, mid = 0, high = 0;
    for (let i = a; i < Math.min(count, b); i++) { peak = Math.max(peak, peaks[i]); low += bands[i * 3]; mid += bands[i * 3 + 1]; high += bands[i * 3 + 2]; }
    const energy = Math.max(low, mid, high);
    ctx.fillStyle = energy > 0 ? `rgb(${[low, mid, high].map(value => Math.round(55 + 190 * Math.sqrt(value / energy))).join(',')})` : '#858d96';
    const inside = !loop || (x / width >= from && x / width <= to);
    ctx.globalAlpha = inside ? .96 : .4;
    const bar = peak / maximum * height * .9;
    ctx.fillRect(x, (height - bar) / 2, 1, bar);
  }
  ctx.globalAlpha = 1;
}

function drawLanes() {
  for (const lane of lanes) {
    const ctx = sizeCanvas(lane.canvas), { width, height } = lane.canvas;
    ctx.clearRect(0, 0, width, height);
    const step = Math.max(1, Math.round(width / 180)), data = lane.peaks;
    ctx.fillStyle = COLORS[lane.key] || COLORS.original;
    ctx.globalAlpha = laneGain(lane) ? 1 : .22;
    for (let x = 0; x < width; x += step) {
      const index = Math.floor(x / width * data.length), bar = Math.max(1.5, data[index] * height * .92);
      ctx.fillRect(x, (height - bar) / 2, Math.max(1, step - 1), bar);
    }
  }
}

function lanePeaks(buffer, count = 600) {
  const out = new Float32Array(count), size = Math.floor(buffer.length / count);
  const channels = [0, Math.min(1, buffer.numberOfChannels - 1)].map(channel => buffer.getChannelData(channel));
  let maximum = 0;
  for (let i = 0; i < count; i++) {
    let peak = 0;
    for (let j = i * size; j < (i + 1) * size; j += 4) peak = Math.max(peak, Math.abs(channels[0][j]), Math.abs(channels[1][j]));
    out[i] = peak; maximum = Math.max(maximum, peak);
  }
  if (maximum) for (let i = 0; i < count; i++) out[i] /= maximum;
  return out;
}

function renderLoop() {
  loopBox.hidden = !loop;
  $('st-loop-clear').disabled = !loop;
  if (loop) {
    loopBox.style.left = `${loop.start / duration * 100}%`;
    loopBox.style.width = `${(loop.end - loop.start) / duration * 100}%`;
  }
  drawWave(); renderChops();
}

function renderChops() {
  const [from, to] = bounds(), marks = $('st-chops');
  marks.hidden = bank !== 'chops';
  marks.replaceChildren(...Array.from({ length: 7 }, (_, index) => {
    const mark = document.createElement('i');
    mark.style.left = `${(from + (to - from) * (index + 1) / 8) / duration * 100}%`;
    return mark;
  }));
}

function flashChop(index) {
  const [from, to] = bounds(), flash = $('st-chop-flash');
  flash.style.left = `${(from + (to - from) * index / 8) / duration * 100}%`;
  flash.style.width = `${(to - from) / 8 / duration * 100}%`;
  flash.classList.remove('on'); void flash.offsetWidth; flash.classList.add('on');
}

function drawPlayhead() {
  const at = position();
  playhead.style.transform = `translateX(${(duration ? at / duration : 0) * wave.clientWidth}px)`;
  $('st-time').textContent = fmt(at);
  studio.style.setProperty('--progress', duration ? at / duration : 0);
}

function tick() {
  drawPlayhead();
  if (playing) requestAnimationFrame(tick);
}

/* ---------- Transport UI ---------- */

const playButton = $('st-play'), rateInput = $('st-rate'), keepToneInput = $('st-keep-tone');

function renderTransport() {
  playButton.setAttribute('aria-pressed', String(playing));
  playButton.querySelector('[data-l10n]').textContent = t(playing ? 'studio_pause' : 'studio_play');
  studio.dataset.playing = String(playing);
}

function renderTempo() {
  rateInput.value = String(rate);
  const text = `${(Math.floor(rate * 1000 + 1e-9) / 1000).toFixed(3)}×`;
  $('st-rate-value').textContent = text;
  rateInput.setAttribute('aria-valuetext', text);
  keepToneInput.checked = keepTone;
  const semitones = keepTone ? 0 : 12 * Math.log2(rate), rounded = Math.round(semitones * 10) / 10;
  $('st-pitch').textContent = rounded === 0 ? '±0 st' : `${rounded > 0 ? '+' : '−'}${Math.abs(rounded).toFixed(1)} st`;
  $('st-bpm').textContent = source === 'demo' ? `${Math.round(BPM * rate)} BPM` : '';
  rateDots.forEach(dot => dot.setAttribute('aria-pressed', String(Math.abs(Number(dot.dataset.rate) - rate) < .001)));
}

playButton.addEventListener('click', () => (playing ? pause() : start().catch(error => console.error('[SEIB studio]', error))));
rateInput.addEventListener('input', () => setRate(rateInput.value));
rateInput.addEventListener('dblclick', () => setRate(1));
keepToneInput.addEventListener('change', () => setRate(rate, keepToneInput.checked));
const rateDots = [...studio.querySelectorAll('[data-rate]')];
rateDots.forEach(dot => dot.addEventListener('click', () => setRate(dot.dataset.rate)));
$('st-loop-clear').addEventListener('click', () => { loop = null; renderLoop(); restart(); });

// Waveform: drag to make an A–B loop, drag A or B to move it, click to jump.
let drag = null;
const timeAt = event => {
  const rect = wave.getBoundingClientRect();
  return Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * duration;
};
wave.addEventListener('pointerdown', event => {
  if (!duration || event.button !== 0) return;
  event.preventDefault(); wave.setPointerCapture(event.pointerId);
  const at = timeAt(event), slack = duration * 8 / wave.clientWidth;
  let kind = 'new';
  if (loop && Math.abs(at - loop.start) < slack) kind = 'start';
  else if (loop && Math.abs(at - loop.end) < slack) kind = 'end';
  drag = { id: event.pointerId, kind, anchor: at, x: event.clientX, moved: false };
});
wave.addEventListener('pointermove', event => {
  if (drag?.id !== event.pointerId) {
    if (!loop || !duration) return;
    const at = timeAt(event), slack = duration * 8 / wave.clientWidth;
    wave.style.cursor = Math.abs(at - loop.start) < slack || Math.abs(at - loop.end) < slack ? 'ew-resize' : '';
    return;
  }
  if (!drag.moved && Math.abs(event.clientX - drag.x) < 4) return;
  drag.moved = true;
  const at = timeAt(event), minimum = .25;
  if (drag.kind === 'new') loop = { start: Math.min(drag.anchor, at), end: Math.max(drag.anchor, at) };
  else if (drag.kind === 'start') loop = { start: Math.min(at, loop.end - minimum), end: loop.end };
  else loop = { start: loop.start, end: Math.max(at, loop.start + minimum) };
  if (loop.end - loop.start < minimum) loop.end = Math.min(duration, loop.start + minimum);
  renderLoop();
});
const endDrag = event => {
  if (drag?.id !== event.pointerId) return;
  const { moved, anchor } = drag; drag = null;
  // A new or moved loop starts playing from A, so the visitor hears it right away.
  if (moved) { offset = loop.start; if (playing) start(); else drawPlayhead(); return; }
  if (loop && (anchor < loop.start || anchor > loop.end)) { loop = null; renderLoop(); }
  seek(anchor);
};
wave.addEventListener('pointerup', endDrag);
wave.addEventListener('pointercancel', endDrag);
wave.addEventListener('keydown', event => {
  const steps = { ArrowLeft: -1, ArrowRight: 1 };
  if (!(event.key in steps)) return;
  event.preventDefault(); seek(position() + steps[event.key] * (event.shiftKey ? 5 : 1));
});

/* ---------- Lanes ---------- */

function buildLanes(buffers) {
  const container = $('st-lanes');
  for (const lane of lanes) lane.bus?.disconnect();
  lanes = Object.entries(buffers).map(([key, buffer]) => {
    const element = document.createElement('div');
    element.className = 'st-lane'; element.dataset.stem = key; element.style.setProperty('--c', COLORS[key] || COLORS.original);
    const name = t(`lane_${key}`);
    element.innerHTML = `<span class="st-lane-name"></span><div class="st-lane-buttons"><button type="button" data-act="mute" aria-pressed="false">M</button><button type="button" data-act="solo" aria-pressed="false">S</button></div><input class="st-vol" type="range" min="0" max="1.5" step="0.01" value="1"><canvas aria-hidden="true"></canvas>`;
    element.querySelector('.st-lane-name').textContent = name;
    const lane = { key, buffer, element, canvas: element.querySelector('canvas'), peaks: lanePeaks(buffer), muted: false, solo: false, volume: 1, bus: null };
    element.querySelector('[data-act="mute"]').setAttribute('aria-label', t('studio_mute', name));
    element.querySelector('[data-act="solo"]').setAttribute('aria-label', t('studio_solo', name));
    element.querySelector('.st-vol').setAttribute('aria-label', t('studio_volume', name));
    element.querySelectorAll('button').forEach(button => button.addEventListener('click', () => {
      const on = button.getAttribute('aria-pressed') !== 'true';
      button.setAttribute('aria-pressed', String(on));
      lane[button.dataset.act === 'mute' ? 'muted' : 'solo'] = on;
      applyLaneGains();
    }));
    element.querySelector('.st-vol').addEventListener('input', event => { lane.volume = Number(event.target.value); applyLaneGains(); });
    element.querySelector('.st-vol').addEventListener('dblclick', event => { event.target.value = '1'; lane.volume = 1; applyLaneGains(); });
    return lane;
  });
  container.replaceChildren(...lanes.map(lane => lane.element));
  requestAnimationFrame(drawLanes);
}

async function useBuffers(buffers, kind) {
  const wasPlaying = playing;
  pause();
  source = kind; loop = null; offset = 0;
  buildLanes(buffers);
  mixBuffer = kind === 'demo' ? mixDown(buffers) : Object.values(buffers)[0];
  duration = mixBuffer.duration;
  spectrum = await globalThis.SCSpectralWaveform.analyze(mixBuffer);
  $('st-duration').textContent = fmt(duration);
  studio.dataset.source = kind;
  studio.dataset.ready = 'true';
  renderLoop(); renderTempo(); drawPlayhead();
  if (wasPlaying) start();
}

/* ---------- Own audio ---------- */

const fileInput = $('st-file-input');
$('st-file').addEventListener('click', () => fileInput.click());
$('st-demo').addEventListener('click', () => demo && useBuffers(demo, 'demo'));
fileInput.addEventListener('change', () => { if (fileInput.files[0]) openFile(fileInput.files[0]); fileInput.value = ''; });
studio.addEventListener('dragover', event => { if ([...event.dataTransfer.types].includes('Files')) { event.preventDefault(); studio.classList.add('dropping'); } });
studio.addEventListener('dragleave', event => { if (!studio.contains(event.relatedTarget)) studio.classList.remove('dropping'); });
studio.addEventListener('drop', event => {
  event.preventDefault(); studio.classList.remove('dropping');
  const file = [...event.dataTransfer.files].find(item => item.type.startsWith('audio/') || /\.(wav|mp3|flac|m4a|ogg|aac|aiff?)$/i.test(item.name));
  if (file) openFile(file);
});

async function openFile(file) {
  const status = $('st-status');
  status.textContent = t('studio_reading', file.name); status.hidden = false;
  try {
    const decoder = new OfflineAudioContext(2, 1, SAMPLE_RATE);
    const buffer = await decoder.decodeAudioData(await file.arrayBuffer());
    if (buffer.duration > MAX_FILE_SECONDS) throw new Error('too long');
    await useBuffers({ original: buffer }, 'file');
    $('st-file-name').textContent = file.name;
    status.hidden = true;
  } catch (error) {
    console.warn('[SEIB studio] Could not open file', error);
    status.textContent = t('studio_file_error');
  }
}

/* ---------- Bottom tabs ---------- */

const tabs = [...studio.querySelectorAll('[role="tab"]')];
function selectTab(tab) {
  for (const item of tabs) {
    const selected = item === tab;
    item.setAttribute('aria-selected', String(selected)); item.tabIndex = selected ? 0 : -1;
    $(item.getAttribute('aria-controls')).hidden = !selected;
  }
  // The extension panels only draw while shown, like in the player panel.
  panels.eq?.setVisible(tab.id === 'tab-eq');
  panels.rec?.setVisible(tab.id === 'tab-rec');
  renderChops();
}
tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', event => {
    const move = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!move) return;
    const next = tabs[(index + move + tabs.length) % tabs.length]; next.focus(); selectTab(next);
  });
});

// Pads
const padButtons = [...studio.querySelectorAll('.st-pad')];
padButtons.forEach((pad, index) => {
  pad.addEventListener('pointerdown', event => { event.preventDefault(); hitPad(index); });
  pad.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); hitPad(index); } });
});
const bankButtons = [...studio.querySelectorAll('[data-bank]')];
function setBank(value) {
  bank = value;
  bankButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.bank === bank)));
  padButtons.forEach((pad, index) => {
    pad.querySelector('span').textContent = bank === 'kit' ? t(`pad_${['kick', 'clap', 'hat', 'kick', 'snare', 'tom', 'clap', 'hat'][index]}`) : t('studio_chop', index + 1);
  });
  if (bank === 'kit') loadKit();
  renderChops();
}
bankButtons.forEach(button => button.addEventListener('click', () => setBank(button.dataset.bank)));

document.addEventListener('keydown', event => {
  if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.closest?.('input, textarea, select, [contenteditable], [role="slider"], canvas')) return;
  const index = PAD_KEYS.indexOf(event.key.toLowerCase());
  if (index >= 0 && studio.dataset.ready === 'true') { hitPad(index); return; }
  if (event.key === ' ' && event.target === document.body && studioVisible) { event.preventDefault(); playButton.click(); }
});
let studioVisible = false;
new IntersectionObserver(([entry]) => { studioVisible = entry.isIntersecting; }, { threshold: .3 }).observe(studio);

// FX: the same six effects and presets as the Player Tools panel.
const fxNames = ['reverb', 'delay', 'flanger', 'phaser', 'bitcrusher', 'saturation'];
const knobs = new Map();
const fxGrid = $('st-fx-knobs');
for (const name of fxNames) {
  const knob = createKnob({
    label: t(`fx_${name === 'bitcrusher' ? 'crusher' : name}`), min: 0, max: 100, step: 1, coarse: 10, value: 0, reset: 0,
    format: value => `${value}%`,
    onInput: value => { mix.effects.set(name, value); renderPresets(); },
    onCommit: value => { mix.effects.set(name, value); renderPresets(); },
  });
  knobs.set(name, knob); fxGrid.append(knob.wrap);
}
const presetButtons = [...studio.querySelectorAll('[data-preset]')];
function renderPresets() {
  const state = mix.effects.snapshot();
  for (const name of fxNames) knobs.get(name).show(state[name]);
  presetButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.preset === state.preset)));
  $('st-bypass').setAttribute('aria-pressed', String(state.bypassed));
}
presetButtons.forEach(button => button.addEventListener('click', () => {
  if (button.dataset.preset === 'reset') mix.effects.reset(); else mix.effects.applyPreset(button.dataset.preset);
  renderPresets();
}));
$('st-bypass').addEventListener('click', () => { mix.effects.setBypassed(!mix.effects.snapshot().bypassed); renderPresets(); });

// The real Player Tools EQ and recorder panels, as they appear next to the player.
const panels = {};
function mountPanels() {
  document.documentElement.setAttribute('data-scdl-ui-language', window.PTLandingI18n.locale === 'pt' ? 'pt-BR' : window.PTLandingI18n.locale);
  panels.eq = globalThis.SCParametricEQUI?.mount({ container: $('st-eq'), effects: mix, isAllowed: () => true, authorize: async () => true, pro: false });
  panels.rec = globalThis.SCRecordUI?.mount({ container: $('st-rec'), effects: mix, moduleUrl: new URL('./record-processor.js', import.meta.url).href });
  panels.eq?.setCollapsed(false, { notify: false });
  panels.rec?.setCollapsed(false, { notify: false });
}

/* ---------- Boot ---------- */

addEventListener('resize', () => { drawWave(); drawLanes(); drawPlayhead(); });

async function boot() {
  mountPanels();
  setBank('chops');
  renderTempo(); renderTransport();
  try {
    demo = await renderSong({ drumsBase: new URL('../assets/drums/', import.meta.url) });
    await useBuffers(demo, 'demo');
  } catch (error) {
    console.error('[SEIB studio] Demo song failed', error);
    studio.dataset.ready = 'error';
  }
}

// Render the song once the studio is close to the screen; it fetches about 0.8 MB of drums.
new IntersectionObserver((entries, observer) => {
  if (!entries.some(entry => entry.isIntersecting)) return;
  observer.disconnect(); boot();
}, { rootMargin: '400px' }).observe(studio);

// Tests and the console can reach the engine.
globalThis.SEIBStudio = { start, pause, setRate, seek, hitPad, state: () => ({ playing, rate, keepTone, loop, position: position(), duration, source, lanes: lanes.map(lane => lane.key), tone: !!toneNode }) };
