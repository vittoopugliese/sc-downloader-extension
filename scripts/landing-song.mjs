// The landing studio's demo song. It is synthesized in the browser and rendered one stem at a
// time, so the studio can mute and solo truly isolated parts. Nothing here comes from the
// separation model: it stands in for the four stems the Stem Extractor gives you.
// Drums use the default pad samples the extension ships in assets/drums.

export const BPM = 96;
export const BARS = 8;
export const SAMPLE_RATE = 44100;
export const STEM_KEYS = ['vocals', 'drums', 'bass', 'other'];
const BEAT = 60 / BPM, BAR = BEAT * 4, STEP = BEAT / 4;
export const DURATION = BAR * BARS;
const TAIL = 0; // The song loops seamlessly, so nothing may ring past the last bar.
const DRUM_SAMPLES = ['kick1', 'snare1', 'clap1', 'hat1', 'hat2', 'tom1'];

const hz = midi => 440 * 2 ** ((midi - 69) / 12);
// A minor, two bars per chord: Am, F, C, G.
const CHORDS = [[57, 60, 64], [53, 57, 60], [55, 60, 64], [55, 59, 62]];
const ROOTS = [33, 29, 36, 31];
const chordAt = bar => Math.floor(bar / 2) % 4;

// One phrase per chord: [beat, length in beats, MIDI note, vowel].
const MELODY = [
  [[0, 1.5, 76, 'a'], [1.5, .5, 74, 'o'], [2, 1, 72, 'a'], [3, 1, 69, 'o'], [4, 1, 72, 'e'], [5, 1, 74, 'a'], [6, 1.75, 76, 'a']],
  [[0, 1.5, 77, 'a'], [1.5, .5, 76, 'o'], [2, 1, 74, 'a'], [3, 1, 72, 'o'], [4, 1.75, 72, 'e'], [6, 1, 69, 'a'], [7, .75, 72, 'o']],
  [[0, 1, 79, 'a'], [1, 1, 76, 'o'], [2, 1.5, 72, 'a'], [3.5, .5, 74, 'e'], [4, 1.75, 76, 'a'], [6, 1.75, 72, 'o']],
  [[0, 1, 74, 'a'], [1, 1, 71, 'o'], [2, 1, 74, 'e'], [3, 1, 76, 'a'], [4, 2.75, 74, 'a']],
];
const VOWELS = { a: [850, 1220, 2810], o: [570, 960, 2600], e: [360, 2200, 2950] };

// Seeded noise keeps every render identical.
function noise(seed) {
  let state = seed >>> 0;
  return () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296 * 2 - 1; };
}

function impulse(context, seconds, decay, seed) {
  const length = Math.round(seconds * context.sampleRate), random = noise(seed);
  const buffer = context.createBuffer(2, length, context.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < length; i++) data[i] = random() * (1 - i / length) ** decay;
  }
  return buffer;
}

function sample(context, output, buffer, time, gain = 1, pan = 0) {
  if (!buffer) return;
  const source = context.createBufferSource(), level = context.createGain(), panner = context.createStereoPanner();
  source.buffer = buffer; level.gain.value = gain; panner.pan.value = pan;
  source.connect(level).connect(panner).connect(output);
  source.start(time);
  // Cut the sample at the loop point so its tail never spills into bar 1.
  source.stop(Math.min(DURATION, time + buffer.duration));
}

function renderDrums(context, output, kit) {
  for (let bar = 0; bar < BARS; bar++) {
    const start = bar * BAR, last = bar === BARS - 1;
    const kicks = bar % 2 ? [0, 6, 8, 10] : [0, 6, 10];
    for (const step of kicks) if (!(last && step > 10)) sample(context, output, kit.kick1, start + step * STEP, .95);
    for (const step of [4, 12]) {
      sample(context, output, kit.snare1, start + step * STEP, .7);
      sample(context, output, kit.clap1, start + step * STEP, .42, .08);
    }
    for (let step = 0; step < 16; step += 2) {
      if (last && step >= 12) continue;
      const open = step === 14 && bar % 2;
      sample(context, output, open ? kit.hat2 : kit.hat1, start + step * STEP, open ? .32 : step % 4 ? .34 : .2, -.22);
    }
    for (const step of [13, 15]) if (!last) sample(context, output, kit.hat1, start + step * STEP, .12, -.22);
    if (last) {
      sample(context, output, kit.tom1, start + 12 * STEP, .6, .25);
      sample(context, output, kit.tom1, start + 13 * STEP, .5, -.1);
      sample(context, output, kit.snare1, start + 14 * STEP, .5);
      sample(context, output, kit.snare1, start + 15 * STEP, .62);
    }
  }
}

function renderBass(context, output) {
  const drive = context.createWaveShaper(), curve = new Float32Array(1025);
  for (let i = 0; i < curve.length; i++) { const x = i / 512 - 1; curve[i] = Math.tanh(x * 1.8) / Math.tanh(1.8); }
  drive.curve = curve; drive.connect(output);
  const pattern = [[0, 3, 0], [3, 2, 0], [6, 2, 0], [8, 3, 0], [11, 2, 0], [14, 2, 12]];
  for (let bar = 0; bar < BARS; bar++) for (const [step, length, octave] of pattern) {
    const time = bar * BAR + step * STEP, end = time + length * STEP * .92, frequency = hz(ROOTS[chordAt(bar)] + octave);
    const saw = context.createOscillator(), sub = context.createOscillator(), filter = context.createBiquadFilter(), level = context.createGain(), subLevel = context.createGain();
    saw.type = 'sawtooth'; saw.frequency.value = frequency;
    sub.type = 'sine'; sub.frequency.value = frequency; subLevel.gain.value = .9;
    filter.type = 'lowpass'; filter.Q.value = 5;
    filter.frequency.setValueAtTime(1500, time); filter.frequency.exponentialRampToValueAtTime(240, time + .2);
    level.gain.setValueAtTime(0, time); level.gain.linearRampToValueAtTime(.42, time + .006);
    level.gain.setValueAtTime(.42, end - .03); level.gain.linearRampToValueAtTime(0, end);
    saw.connect(filter).connect(level); sub.connect(subLevel).connect(level); level.connect(drive);
    for (const oscillator of [saw, sub]) { oscillator.start(time); oscillator.stop(end + .01); }
  }
}

function renderOther(context, output) {
  // Pads pump against the kick like a sidechained synth.
  const pump = context.createGain();
  pump.connect(output);
  for (let beat = 0; beat < BARS * 4; beat++) {
    const time = beat * BEAT;
    pump.gain.setValueAtTime(.4, time); pump.gain.linearRampToValueAtTime(1, time + BEAT * .6);
  }
  const padFilter = context.createBiquadFilter();
  padFilter.type = 'lowpass'; padFilter.frequency.value = 1700; padFilter.Q.value = .7; padFilter.connect(pump);
  for (let chord = 0; chord < BARS / 2; chord++) {
    const time = chord * 2 * BAR, end = time + 2 * BAR;
    for (const note of CHORDS[chord % 4]) for (const [detune, pan] of [[-8, -.45], [8, .45]]) {
      const oscillator = context.createOscillator(), level = context.createGain(), panner = context.createStereoPanner();
      oscillator.type = 'sawtooth'; oscillator.frequency.value = hz(note); oscillator.detune.value = detune; panner.pan.value = pan;
      level.gain.setValueAtTime(0, time); level.gain.linearRampToValueAtTime(.05, time + .18);
      level.gain.setValueAtTime(.05, end - .12); level.gain.linearRampToValueAtTime(0, end - .005);
      oscillator.connect(level).connect(panner).connect(padFilter);
      oscillator.start(time); oscillator.stop(end);
    }
  }
  // A plucked arpeggio joins halfway, through a dotted-eighth echo.
  const echo = context.createDelay(1), feedback = context.createGain(), wet = context.createGain(), dry = context.createGain();
  echo.delayTime.value = STEP * 3; feedback.gain.value = .32; wet.gain.value = .35;
  echo.connect(feedback).connect(echo); echo.connect(wet).connect(output); dry.connect(output); dry.connect(echo);
  for (let bar = 4; bar < BARS; bar++) {
    const notes = CHORDS[chordAt(bar)].map(note => note + 12);
    const order = [notes[0], notes[1], notes[2], notes[0] + 12, notes[2], notes[1], notes[0], notes[1]];
    order.forEach((note, index) => {
      const time = bar * BAR + index * STEP * 2;
      if (bar === BARS - 1 && index > 5) return;
      const oscillator = context.createOscillator(), filter = context.createBiquadFilter(), level = context.createGain(), panner = context.createStereoPanner();
      oscillator.type = 'triangle'; oscillator.frequency.value = hz(note);
      filter.type = 'lowpass'; filter.frequency.setValueAtTime(4200, time); filter.frequency.exponentialRampToValueAtTime(700, time + .25);
      level.gain.setValueAtTime(0, time); level.gain.linearRampToValueAtTime(.16, time + .004); level.gain.exponentialRampToValueAtTime(.001, time + .32);
      panner.pan.value = index % 2 ? .3 : -.3;
      oscillator.connect(filter).connect(level).connect(panner).connect(dry);
      oscillator.start(time); oscillator.stop(time + .34);
    });
  }
  // Stop the echo feeding past the loop point.
  feedback.gain.setValueAtTime(.32, DURATION - BEAT); feedback.gain.linearRampToValueAtTime(0, DURATION - .05);
}

function renderVocals(context, output) {
  // A sung "ah/oh/ee" line: two detuned saws with vibrato through vowel formants, plus a room.
  const room = context.createConvolver(), roomLevel = context.createGain(), dry = context.createGain();
  room.buffer = impulse(context, 1.6, 3, 7); roomLevel.gain.value = .28; dry.gain.value = 1;
  room.connect(roomLevel).connect(output); dry.connect(output);
  const voice = context.createGain(); voice.gain.value = 0;
  const tone = context.createBiquadFilter(); tone.type = 'lowpass'; tone.frequency.value = 5200;
  voice.connect(tone); tone.connect(dry); tone.connect(room);
  const formants = [0, 1, 2].map(index => {
    const filter = context.createBiquadFilter(), level = context.createGain();
    filter.type = 'bandpass'; filter.Q.value = [9, 11, 13][index]; level.gain.value = [3.4, 1.8, .9][index];
    filter.connect(level).connect(voice); return filter;
  });
  const vibrato = context.createOscillator(), depth = context.createGain();
  vibrato.frequency.value = 5.3; depth.gain.value = 22; vibrato.connect(depth);
  const oscillators = [-6, 6].map(detune => {
    const oscillator = context.createOscillator();
    oscillator.type = 'sawtooth'; oscillator.detune.value = detune; depth.connect(oscillator.detune);
    for (const filter of formants) oscillator.connect(filter);
    return oscillator;
  });
  const notes = [];
  for (let phrase = 0; phrase < BARS / 2; phrase++) for (const [beat, length, midi, vowel] of MELODY[phrase % 4]) {
    notes.push({ time: phrase * 2 * BAR + beat * BEAT, end: phrase * 2 * BAR + (beat + length) * BEAT, midi, vowel });
  }
  notes.forEach((note, index) => {
    const next = notes[index + 1], legato = next && next.time - note.end < .02;
    for (const oscillator of oscillators) {
      if (index === 0) oscillator.frequency.setValueAtTime(hz(note.midi), 0);
      else oscillator.frequency.setTargetAtTime(hz(note.midi), note.time, .028);
    }
    VOWELS[note.vowel].forEach((frequency, band) => formants[band].frequency.setTargetAtTime(frequency, note.time, .045));
    voice.gain.setTargetAtTime(.2, note.time, .025);
    if (legato) voice.gain.setTargetAtTime(.13, note.end - .05, .02);
    else voice.gain.setTargetAtTime(0, note.end - .06, .035);
  });
  voice.gain.setValueAtTime(0, DURATION - .01);
  vibrato.start(0); vibrato.stop(DURATION);
  for (const oscillator of oscillators) { oscillator.start(0); oscillator.stop(DURATION); }
}

const RENDERERS = { vocals: renderVocals, drums: renderDrums, bass: renderBass, other: renderOther };
const LEVELS = { vocals: 1, drums: .9, bass: .85, other: .9 };

async function loadKit(base) {
  const decoder = new OfflineAudioContext(2, 1, SAMPLE_RATE);
  const entries = await Promise.all(DRUM_SAMPLES.map(async name => {
    try {
      const bytes = await (await fetch(new URL(`${name}.wav`, base))).arrayBuffer();
      return [name, await decoder.decodeAudioData(bytes)];
    } catch { return [name, null]; }
  }));
  return Object.fromEntries(entries);
}

async function renderStem(key, kit) {
  const context = new OfflineAudioContext(2, Math.round((DURATION + TAIL) * SAMPLE_RATE), SAMPLE_RATE);
  const output = context.createGain();
  output.gain.value = LEVELS[key];
  output.connect(context.destination);
  RENDERERS[key](context, output, kit);
  return context.startRendering();
}

// Renders the four stems and scales them together so the mix peaks just under full scale.
export async function renderSong({ drumsBase }) {
  const kit = await loadKit(drumsBase);
  const buffers = await Promise.all(STEM_KEYS.map(key => renderStem(key, kit)));
  let peak = 0;
  for (let channel = 0; channel < 2; channel++) {
    const data = buffers.map(buffer => buffer.getChannelData(channel));
    for (let i = 0; i < data[0].length; i++) peak = Math.max(peak, Math.abs(data[0][i] + data[1][i] + data[2][i] + data[3][i]));
  }
  const scale = peak > 0 ? .89 / peak : 1;
  for (const buffer of buffers) for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < data.length; i++) data[i] *= scale;
  }
  return Object.fromEntries(STEM_KEYS.map((key, index) => [key, buffers[index]]));
}

export function mixDown(buffers, sampleRate = SAMPLE_RATE) {
  const list = Object.values(buffers), length = Math.max(...list.map(buffer => buffer.length));
  const mix = new AudioBuffer({ numberOfChannels: 2, length, sampleRate });
  for (let channel = 0; channel < 2; channel++) {
    const target = mix.getChannelData(channel);
    for (const buffer of list) {
      const source = buffer.getChannelData(Math.min(channel, buffer.numberOfChannels - 1));
      for (let i = 0; i < source.length; i++) target[i] += source[i];
    }
  }
  return mix;
}
