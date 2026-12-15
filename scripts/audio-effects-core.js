/*
 * Small Web Audio effects graph for the SoundCloud Player Tools.
 * Native live effects and offline pad rendering.
 */
(() => {
  "use strict";

  if (globalThis.SCTempoEffects) return;
  // Observe sources from document_start: a media element can only have one.
  // Observe final outputs early so EQ preserves the site's volume/mute graph.
  const mediaSources = new WeakMap();
  const outputRoutes = new WeakMap();
  const bitcrusherModuleLoads = new WeakMap();
  const nodePrototype = globalThis.AudioNode?.prototype;
  const nativeConnect = nodePrototype?.connect;
  const nativeDisconnect = nodePrototype?.disconnect;
  function outputRoute(context) {
    let route = outputRoutes.get(context);
    if (!route) {
      route = { edges: [], eq: null };
      outputRoutes.set(context, route);
    }
    return route;
  }
  if (nodePrototype) {
    nodePrototype.connect = function (...args) {
      if (args[0] !== this.context.destination) return nativeConnect.apply(this, args);
      const route = outputRoute(this.context);
      const destination = args[0];
      if (route.eq) args[0] = route.eq.input;
      nativeConnect.apply(this, args);
      route.edges = route.edges.filter((edge) => edge.source.deref());
      if (!route.edges.some((edge) => edge.source.deref() === this && edge.output === (args[1] || 0))) {
        route.edges.push({ source: new WeakRef(this), output: args[1] || 0 });
      }
      return destination;
    };
    nodePrototype.disconnect = function (...args) {
      const route = outputRoutes.get(this.context);
      const destination = args[0] === this.context.destination;
      const actual = [...args];
      if (destination && route?.eq) actual[0] = route.eq.input;
      const result = nativeDisconnect.apply(this, actual);
      if (route) route.edges = route.edges.filter((edge) => {
        const source = edge.source.deref();
        if (!source) return false;
        if (source !== this) return true;
        if (!args.length) return false;
        if (typeof args[0] === "number") return edge.output !== args[0];
        return !destination || (args.length > 1 && edge.output !== args[1]);
      });
      return result;
    };
  }
  function rememberSource(target, source) {
    mediaSources.set(target, source);
    return source;
  }

  function insertEqualizer(context) {
    const route = outputRoute(context);
    if (!nativeConnect || !globalThis.SCParametricEQ) throw new Error("Reload the page to enable the equalizer.");
    if (route.eq) return route.eq;
    const eq = globalThis.SCParametricEQ.createGraph(context, { analyse: true });
    const moved = [];
    try {
      // Sum dry audio, effect returns and instrument voices before one final EQ.
      for (const edge of route.edges) {
        const source = edge.source.deref();
        if (!source) continue;
        nativeDisconnect.call(source, context.destination, edge.output, 0);
        moved.push({ source, output: edge.output });
        nativeConnect.call(source, eq.input, edge.output, 0);
      }
      nativeConnect.call(eq.output, context.destination);
      route.eq = eq;
      return eq;
    } catch (error) {
      eq.output.disconnect();
      for (const { source, output } of moved) {
        try { nativeDisconnect.call(source, eq.input, output, 0); } catch {}
        nativeConnect.call(source, context.destination, output, 0);
      }
      throw error;
    }
  }
  const contextPrototype = (globalThis.AudioContext || globalThis.webkitAudioContext)?.prototype;
  if (contextPrototype?.createMediaElementSource) {
    const nativeCreateSource = contextPrototype.createMediaElementSource;
    contextPrototype.createMediaElementSource = function (target) {
      const source = nativeCreateSource.call(this, target);
      return rememberSource(target, source);
    };
  }
  if (typeof globalThis.MediaElementAudioSourceNode === "function") {
    globalThis.MediaElementAudioSourceNode = new Proxy(globalThis.MediaElementAudioSourceNode, {
      construct(target, args, newTarget) {
        const source = Reflect.construct(target, args, newTarget);
        return rememberSource(source.mediaElement, source);
      },
    });
  }

  const DEFAULTS = Object.freeze({
    schemaVersion: 2,
    reverb: 0, delay: 0, reverbRoom: "hall", reverbSize: 55, reverbDecay: 2.4, reverbPreDelay: 20, reverbTone: 70,
    delayTime: 250, delayFeedback: 25, delayTone: 70,
    flanger: 0, flangerRate: 0.25, flangerDepth: 50, flangerFeedback: 15,
    phaser: 0, phaserRate: 0.2, phaserDepth: 50, phaserFeedback: 10,
    bitcrusher: 0, bitDepth: 12, sampleRateReduction: 25,
    saturation: 0, saturationDrive: 25, saturationTone: 60,
    preset: "custom",
  });
  const EFFECT_NAMES = Object.freeze(["reverb", "delay", "flanger", "phaser", "bitcrusher", "saturation"]);
  const MAX_SEND = Object.freeze({ reverb: 0.7, delay: 0.55, flanger: 0.55, phaser: 0.55, bitcrusher: 0.65, saturation: 0.65 });
  const REVERB_ROOMS = Object.freeze({ room: { seconds: 0.7, decay: 4.5 }, hall: { seconds: 2.4, decay: 2.7 }, plate: { seconds: 1.6, decay: 1.5 } });
  const PRESETS = Object.freeze({
    subtle: { reverb: 18, delay: 0, flanger: 0, phaser: 0, bitcrusher: 0, saturation: 0, reverbRoom: "room", reverbSize: 30, reverbDecay: 0.8, reverbPreDelay: 8, reverbTone: 70, delayTime: 180, delayFeedback: 15, delayTone: 70 },
    studio: { reverb: 35, delay: 12, flanger: 0, phaser: 0, bitcrusher: 0, saturation: 8, reverbRoom: "plate", reverbSize: 45, reverbDecay: 1.6, reverbPreDelay: 18, reverbTone: 72, delayTime: 220, delayFeedback: 22, delayTone: 68, saturationDrive: 18, saturationTone: 68 },
    wide: { reverb: 52, delay: 16, flanger: 14, phaser: 10, bitcrusher: 0, saturation: 0, reverbRoom: "hall", reverbSize: 75, reverbDecay: 4.8, reverbPreDelay: 45, reverbTone: 78, delayTime: 310, delayFeedback: 28, delayTone: 72 },
    dub: { reverb: 12, delay: 48, flanger: 0, phaser: 0, bitcrusher: 0, saturation: 12, reverbRoom: "room", reverbSize: 40, reverbDecay: 1.2, reverbPreDelay: 12, reverbTone: 55, delayTime: 380, delayFeedback: 60, delayTone: 42, saturationDrive: 30, saturationTone: 48 },
  });
  const RAMP_SECONDS = 0.02;
  const TRACK_RESET_MS = 900;
  const REVERB_IMPULSE_ENERGY = 0.15;
  const EFFECT_NODES = Object.freeze({ reverb: "reverbPreDelay", delay: "delayInput", flanger: "flangerInput", phaser: "phaserInput", bitcrusher: "bitcrusherInput", saturation: "saturationInput" });

  function clampPercent(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return 0;
    return Math.round(Math.max(0, Math.min(100, number)));
  }

  // The editor draws the same static response as the renderers use.
  const saturationAmount = drive => 1 + clampPercent(drive) / 100 * 49;
  const crusherHold = reduction => Math.round(1 + clampPercent(reduction) / 100 * 63);
  const reverbExponent = (room, size) => (REVERB_ROOMS[room] || REVERB_ROOMS.hall).decay * (1.3 - Number(size) / 100 * .6);

  function createSaturationCurve(drive) {
    const amount = saturationAmount(drive);
    const curve = new Float32Array(2049);
    const denominator = Math.tanh(amount);
    for (let index = 0; index < curve.length; index += 1) {
      const input = index / (curve.length - 1) * 2 - 1;
      curve[index] = Math.tanh(input * amount) / denominator;
    }
    return curve;
  }

  function createCrusherCurve(bitDepth) {
    const steps = Math.pow(2, clamp(bitDepth, 2, 16, DEFAULTS.bitDepth) - 1);
    const curve = new Float32Array(65537);
    for (let index = 0; index < curve.length; index += 1) {
      const input = index / (curve.length - 1) * 2 - 1;
      curve[index] = Math.round(input * steps) / steps;
    }
    return curve;
  }

  function crushBuffer(buffer, bitDepth, reduction) {
    const result = new AudioBuffer({
      length: buffer.length,
      numberOfChannels: buffer.numberOfChannels,
      sampleRate: buffer.sampleRate,
    });
    const steps = Math.pow(2, clamp(bitDepth, 2, 16, DEFAULTS.bitDepth) - 1);
    const hold = crusherHold(reduction);
    for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
      const input = buffer.getChannelData(channel);
      const output = result.getChannelData(channel);
      let sample = 0;
      for (let index = 0; index < input.length; index += 1) {
        if (index % hold === 0) sample = Math.round(input[index] * steps) / steps;
        output[index] = sample;
      }
    }
    return result;
  }

  function createImpulse(context, room, size, decaySeconds) {
    const seconds = Number(decaySeconds);
    const length = Math.max(1, Math.floor(context.sampleRate * seconds));
    const buffer = context.createBuffer(2, length, context.sampleRate);
    // Interpolate the smooth envelope over short blocks. At most 1/4096
    // of the impulse per block, avoiding a pow() for every stereo sample.
    const exponent = reverbExponent(room, size);
    const block = Math.max(1, Math.floor(length / 4096));
    let seed = 0x51c0ffee;
    let energy = 0;
    for (let channel = 0; channel < 2; channel += 1) {
      const samples = buffer.getChannelData(channel);
      let next = 1;
      for (let start = 0; start < length; start += block) {
        const end = Math.min(length, start + block);
        let decay = next;
        next = Math.pow(1 - end / length, exponent);
        const step = (next - decay) / (end - start);
        for (let index = start; index < end; index++, decay += step) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          const noise = (seed / 0xffffffff) * 2 - 1;
          samples[index] = noise * decay * (channel === 0 ? 1 : 0.87);
          energy += samples[index] * samples[index];
        }
      }
    }
    const scale = Math.sqrt(REVERB_IMPULSE_ENERGY / Math.max(energy, Number.EPSILON));
    for (let channel = 0; channel < 2; channel += 1) {
      const samples = buffer.getChannelData(channel);
      for (let index = 0; index < length; index += 1) samples[index] *= scale;
    }
    return buffer;
  }

  async function renderSample(buffer, settings, signal, { maxBytes = 64 * 1024 * 1024, automation = {} } = {}) {
    const wetFor = name => settings?.bypassed ? 0 : Math.max(clampPercent(settings?.[name]), ...(automation[name] || []).map(event => clampPercent(event.value)));
    const reverbWet = wetFor('reverb');
    const delayWet = wetFor('delay');
    const flangerWet = wetFor('flanger');
    const phaserWet = wetFor('phaser');
    const bitcrusherWet = wetFor('bitcrusher');
    const saturationWet = wetFor('saturation');
    const eqSettings = globalThis.SCParametricEQ?.validate(settings?.eq);
    const eqActive = settings?.bypassed !== true && globalThis.SCParametricEQ?.isActive(eqSettings);
    if (!reverbWet && !delayWet && !flangerWet && !phaserWet && !bitcrusherWet && !saturationWet && !eqActive) return buffer;
    if (signal?.aborted) throw new DOMException("Render aborted.", "AbortError");
    const sampleRate = buffer.sampleRate;
    const delaySeconds = clamp(settings?.delayTime, 60, 800, DEFAULTS.delayTime) / 1000;
    const feedbackValue = clampPercent(settings?.delayFeedback) / 100 * 0.82;
    const reverbSeconds = Math.max(0.2, Math.min(12, Number(settings?.reverbDecay) || DEFAULTS.reverbDecay));
    const reverbPreDelaySeconds = clamp(settings?.reverbPreDelay, 0, 200, DEFAULTS.reverbPreDelay) / 1000;
    const delayTail = delayWet ? delaySeconds * Math.ceil(Math.log(0.001) / Math.log(Math.max(0.05, feedbackValue))) : 0;
    const tailSeconds = Math.min(12, Math.max(reverbWet ? reverbSeconds + reverbPreDelaySeconds : 0, delayTail));
    const frameCount = buffer.length + Math.ceil(tailSeconds * sampleRate);
    if (frameCount * Math.min(buffer.numberOfChannels, 2) * 4 > maxBytes) {
      throw new Error("This loop is too large to save as a pad sample.");
    }
    const context = new OfflineAudioContext(Math.min(buffer.numberOfChannels, 2), frameCount, sampleRate);
    const setWet = (gain, name) => {
      gain.value = clampPercent(settings?.[name]) / 100 * MAX_SEND[name];
      for (const event of automation[name] || []) {
        const value = Math.max(0, Math.min(100, Number(event.value) || 0)) / 100 * MAX_SEND[name];
        if (event.curve === 'linear') gain.linearRampToValueAtTime(value, Math.max(0, event.at));
        else gain.setValueAtTime(value, Math.max(0, event.at));
      }
    };
    const source = context.createBufferSource();
    source.buffer = buffer;
    const master = context.createGain();
    const limiter = context.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 0;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.12;
    const effectSource = source;
    effectSource.connect(master);
    if (reverbWet) {
      const preDelay = context.createDelay(0.25);
      preDelay.delayTime.value = reverbPreDelaySeconds;
      const reverb = context.createConvolver();
      reverb.buffer = createImpulse(context, settings?.reverbRoom, settings?.reverbSize ?? DEFAULTS.reverbSize, reverbSeconds);
      const tone = context.createBiquadFilter();
      tone.type = "lowpass";
      tone.frequency.value = 600 + clampPercent(settings?.reverbTone ?? DEFAULTS.reverbTone) / 100 * 15400;
      const wet = context.createGain();
      setWet(wet.gain, 'reverb');
      effectSource.connect(preDelay);
      preDelay.connect(reverb);
      reverb.connect(tone);
      tone.connect(wet);
      wet.connect(master);
    }
    if (delayWet) {
      const delay = context.createDelay(1);
      delay.delayTime.value = delaySeconds;
      const tone = context.createBiquadFilter();
      tone.type = "lowpass";
      tone.frequency.value = 500 + clampPercent(settings?.delayTone ?? DEFAULTS.delayTone) / 100 * 15500;
      const feedback = context.createGain();
      feedback.gain.value = feedbackValue;
      const wet = context.createGain();
      setWet(wet.gain, 'delay');
      effectSource.connect(delay);
      delay.connect(tone);
      tone.connect(feedback);
      feedback.connect(delay);
      delay.connect(wet);
      wet.connect(master);
    }
    if (flangerWet) {
      const delay = context.createDelay(0.03);
      delay.delayTime.value = 0.0035;
      const feedback = context.createGain();
      feedback.gain.value = clampPercent(settings?.flangerFeedback ?? DEFAULTS.flangerFeedback) / 100 * 0.75;
      const lfo = context.createOscillator();
      lfo.frequency.value = clampFloat(settings?.flangerRate, 0.05, 5, DEFAULTS.flangerRate);
      const modulation = context.createGain();
      modulation.gain.value = clampPercent(settings?.flangerDepth ?? DEFAULTS.flangerDepth) / 100 * 0.008;
      const wet = context.createGain();
      setWet(wet.gain, 'flanger');
      effectSource.connect(delay);
      delay.connect(feedback);
      feedback.connect(delay);
      lfo.connect(modulation);
      modulation.connect(delay.delayTime);
      delay.connect(wet);
      wet.connect(master);
      lfo.start();
    }
    if (phaserWet) {
      const stages = [350, 700, 1400, 2800].map((frequency) => {
        const stage = context.createBiquadFilter();
        stage.type = "allpass";
        stage.frequency.value = frequency;
        stage.Q.value = 0.7;
        return stage;
      });
      const feedback = context.createGain();
      feedback.gain.value = clampPercent(settings?.phaserFeedback ?? DEFAULTS.phaserFeedback) / 100 * 0.7;
      const lfo = context.createOscillator();
      lfo.frequency.value = clampFloat(settings?.phaserRate, 0.05, 5, DEFAULTS.phaserRate);
      const depth = clampPercent(settings?.phaserDepth ?? DEFAULTS.phaserDepth) / 100;
      effectSource.connect(stages[0]);
      stages.forEach((stage, index) => {
        if (stages[index + 1]) stage.connect(stages[index + 1]);
        const modulation = context.createGain();
        modulation.gain.value = [250, 500, 900, 1600][index] * depth;
        lfo.connect(modulation);
        modulation.connect(stage.frequency);
      });
      stages.at(-1).connect(feedback);
      feedback.connect(stages[0]);
      const wet = context.createGain();
      setWet(wet.gain, 'phaser');
      stages.at(-1).connect(wet);
      wet.connect(master);
      lfo.start();
    }
    if (saturationWet) {
      const shaper = context.createWaveShaper();
      shaper.curve = createSaturationCurve(settings?.saturationDrive ?? DEFAULTS.saturationDrive);
      shaper.oversample = "4x";
      const tone = context.createBiquadFilter();
      tone.type = "lowpass";
      tone.frequency.value = 900 + clampPercent(settings?.saturationTone ?? DEFAULTS.saturationTone) / 100 * 15100;
      const wet = context.createGain();
      setWet(wet.gain, 'saturation');
      effectSource.connect(shaper);
      shaper.connect(tone);
      tone.connect(wet);
      wet.connect(master);
    }
    let crusherSource = null;
    if (bitcrusherWet) {
      crusherSource = context.createBufferSource();
      crusherSource.buffer = crushBuffer(buffer, settings?.bitDepth ?? DEFAULTS.bitDepth, settings?.sampleRateReduction ?? DEFAULTS.sampleRateReduction);
      const wet = context.createGain();
      setWet(wet.gain, 'bitcrusher');
      crusherSource.connect(wet);
      wet.connect(master);
      crusherSource.start();
    }
    master.connect(limiter);
    if (eqActive) {
      const equalizer = globalThis.SCParametricEQ.createGraph(context);
      equalizer.apply(eqSettings, false, true);
      limiter.connect(equalizer.input);
      equalizer.output.connect(context.destination);
    } else limiter.connect(context.destination);
    source.start();
    const rendered = await context.startRendering();
    if (signal?.aborted) throw new DOMException("Render aborted.", "AbortError");
    return rendered;
  }

  function clamp(value, min, max, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.round(Math.max(min, Math.min(max, number))) : fallback;
  }

  function clampFloat(value, min, max, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
  }

  function createWetBranches(context, returns) {
    const reverbPreDelay = context.createDelay(0.25);
    const reverb = context.createConvolver();
    const reverbTone = context.createBiquadFilter();
    reverbTone.type = "lowpass";
    reverbPreDelay.connect(reverb);
    reverb.connect(reverbTone);
    reverbTone.connect(returns.reverbReturn);

    const delayInput = context.createGain();
    const delay = context.createDelay(1);
    const delayTone = context.createBiquadFilter();
    delayTone.type = "lowpass";
    const feedback = context.createGain();
    delayInput.connect(delay);
    delay.connect(delayTone);
    delayTone.connect(feedback);
    feedback.connect(delay);
    delay.connect(returns.delayReturn);

    const flangerInput = context.createGain();
    const flangerDelay = context.createDelay(0.03);
    const flangerFeedback = context.createGain();
    const flangerLfo = context.createOscillator();
    const flangerModulation = context.createGain();
    flangerInput.connect(flangerDelay);
    flangerDelay.connect(flangerFeedback);
    flangerFeedback.connect(flangerDelay);
    flangerLfo.connect(flangerModulation);
    flangerModulation.connect(flangerDelay.delayTime);
    flangerDelay.connect(returns.flangerReturn);
    flangerLfo.start();

    const phaserInput = context.createGain();
    const phaserStages = [350, 700, 1400, 2800].map((frequency) => {
      const stage = context.createBiquadFilter();
      stage.type = "allpass";
      stage.frequency.value = frequency;
      stage.Q.value = 0.7;
      return stage;
    });
    const phaserFeedback = context.createGain();
    const phaserLfo = context.createOscillator();
    const phaserModulations = phaserStages.map(() => context.createGain());
    phaserInput.connect(phaserStages[0]);
    phaserStages.forEach((stage, index) => {
      if (phaserStages[index + 1]) stage.connect(phaserStages[index + 1]);
      phaserLfo.connect(phaserModulations[index]);
      phaserModulations[index].connect(stage.frequency);
    });
    phaserStages.at(-1).connect(phaserFeedback);
    phaserFeedback.connect(phaserStages[0]);
    phaserStages.at(-1).connect(returns.phaserReturn);
    phaserLfo.start();

    const bitcrusherInput = context.createGain();
    const bitcrusherShaper = context.createWaveShaper();
    const bitcrusherTone = context.createBiquadFilter();
    bitcrusherTone.type = "lowpass";
    bitcrusherInput.connect(bitcrusherShaper);
    bitcrusherShaper.connect(bitcrusherTone);
    bitcrusherTone.connect(returns.bitcrusherReturn);

    const saturationInput = context.createGain();
    const saturationShaper = context.createWaveShaper();
    saturationShaper.oversample = "4x";
    const saturationTone = context.createBiquadFilter();
    saturationTone.type = "lowpass";
    saturationInput.connect(saturationShaper);
    saturationShaper.connect(saturationTone);
    saturationTone.connect(returns.saturationReturn);

    const wetNodes = [reverbPreDelay, reverb, reverbTone, delayInput, delay, delayTone, feedback,
      flangerInput, flangerDelay, flangerFeedback, flangerLfo, flangerModulation,
      phaserInput, ...phaserStages, phaserFeedback, phaserLfo, ...phaserModulations,
      bitcrusherInput, bitcrusherShaper, bitcrusherTone, saturationInput, saturationShaper, saturationTone];
    return { reverbPreDelay, reverb, reverbTone, delayInput, delay, delayTone, feedback,
      flangerInput, flangerDelay, flangerFeedback, flangerLfo, flangerModulation,
      phaserInput, phaserStages, phaserFeedback, phaserLfo, phaserModulations,
      bitcrusherInput, bitcrusherShaper, bitcrusherTone,
      saturationInput, saturationShaper, saturationTone, wetNodes };
  }

  // localAudio optionally supplies { context, input, output } for an owned insert.
  // The caller owns the downstream EQ and recording tap in that mode.
  function create(options = {}) {
    const AudioContextConstructor = options.AudioContext ||
      globalThis.AudioContext || globalThis.webkitAudioContext;
    const getActiveAudio = options.getActiveAudio || (() => null);
    const onAvailabilityChange = options.onAvailabilityChange || (() => {});
    let audio = null;
    let context = null;
    let ownsContext = false;
    let graph = null;
    const automated = new Set();
    const graphs = new WeakMap();
    const graphReferences = new Set();
    const outputs = new Map();
    const outputListeners = new Set();
    let bypassed = false;
    let available = true;
    let reason = "";
    let resetTimer = null;
    const values = { ...DEFAULTS };
    let eqSettings = globalThis.SCParametricEQ?.normalize(null);
    let eqAllowed = false;
    let eqRequested = false;
    let eqRevision = 0;
    let delayFrozen = false;

    function installBitcrusherWorklet(targetGraph = graph) {
      const contextForGraph = targetGraph?.context;
      const WorkletNode = options.AudioWorkletNode || globalThis.AudioWorkletNode;
      const moduleUrl = options.bitcrusherModuleUrl || globalThis.document?.documentElement?.getAttribute?.("data-scdl-extension-bitcrusher-worklet-url");
      if (!contextForGraph?.audioWorklet?.addModule || typeof WorkletNode !== "function" || !moduleUrl || targetGraph.bitcrusherWorklet) return;
      let load = bitcrusherModuleLoads.get(contextForGraph);
      if (!load) {
        load = contextForGraph.audioWorklet.addModule(moduleUrl);
        bitcrusherModuleLoads.set(contextForGraph, load);
      }
      const expectedInput = targetGraph.bitcrusherInput;
      load.then(() => {
        if (targetGraph.bitcrusherInput !== expectedInput || targetGraph.bitcrusherWorklet) return;
        const processor = new WorkletNode(contextForGraph, "scdl-bitcrusher", { numberOfInputs: 1, numberOfOutputs: 1 });
        expectedInput.disconnect(targetGraph.bitcrusherShaper);
        expectedInput.connect(processor);
        processor.connect(targetGraph.bitcrusherReturn);
        targetGraph.bitcrusherWorklet = processor;
        targetGraph.wetNodes.push(processor);
        setParam(processor.parameters.get("bitDepth"), values.bitDepth, contextForGraph);
        setParam(processor.parameters.get("reduction"), values.sampleRateReduction, contextForGraph);
      }).catch(() => {
        bitcrusherModuleLoads.delete(contextForGraph);
      });
    }

    function snapshot() {
      return Object.freeze({ ...values, eq: globalThis.SCParametricEQ?.normalize(eqSettings), bypassed, available, reason, initialized: Boolean(graph) });
    }

    function updateEqualizer(targetGraph = graph) {
      // Local pages own their destination and the EQ/recorder after this insert.
      if (options.localAudio) return;
      if (targetGraph && !outputs.has(targetGraph.context)) outputs.set(targetGraph.context, {});
      const key = `${eqRevision}:${bypassed}:${eqAllowed}`;
      for (const [outputContext, output] of outputs) {
        if (outputContext.state === "closed") { outputs.delete(outputContext); continue; }
        if (((eqRequested && eqAllowed) || outputListeners.size) && !output.eq) output.eq = insertEqualizer(outputContext);
        if (output.eq && output.key !== key) {
          output.eq.apply(eqSettings, bypassed || !eqAllowed);
          output.key = key;
        }
        if (output.eq) for (const listener of outputListeners) listener(outputContext, output.eq.output);
      }
    }

    // A post-EQ tap follows every context, including old sampler voices during
    // an SPA player replacement. It never adds another audible output.
    function observeOutput(listener) {
      outputListeners.add(listener);
      try { getPlaybackContext(); updateEqualizer(); }
      catch (error) { outputListeners.delete(listener); throw error; }
      return () => outputListeners.delete(listener);
    }

    function getPlaybackContext() {
      if (options.localAudio) { if (!graph) initialize(); return context; }
      eqRequested = true;
      applyToActive();
      if (!context || context.state === "closed") {
        context = new AudioContextConstructor();
        ownsContext = true;
      }
      if (!outputs.has(context)) outputs.set(context, {});
      updateEqualizer();
      return context;
    }

    function setEqualizer(value) {
      eqSettings = globalThis.SCParametricEQ.validate(value);
      eqRevision++;
      eqRequested = true;
      if (eqAllowed) {
        if (!graph) initialize();
        else applyToActive();
        updateEqualizer();
      }
      return snapshot();
    }

    function setEqualizerAllowed(value) {
      if (eqAllowed === Boolean(value)) return;
      eqAllowed = Boolean(value);
      updateEqualizer();
    }

    function analyseEqualizer() {
      if (!eqAllowed) return null;
      eqRequested = true;
      applyToActive();
      if (!graph) initialize();
      updateEqualizer();
      const equalizers = [...outputs.values()].map((output) => output.eq).filter(Boolean);
      if (equalizers.length <= 1) return equalizers[0] || null;
      // A site can replace its AudioContext while old notes/tails still sound.
      // Combine their spectral power on the current output's frequency grid.
      const current = outputs.get(context)?.eq || equalizers[0];
      return { response: current.response, readSpectrum() {
        const spectra = equalizers.map((eq) => eq.readSpectrum());
        const reference = current.readSpectrum();
        const values = new Float32Array(reference.values.length);
        for (let index = 0; index < values.length; index++) {
          const hz = index * reference.sampleRate / reference.fftSize;
          let power = 0;
          for (const spectrum of spectra) {
            const bin = Math.round(hz * spectrum.fftSize / spectrum.sampleRate);
            if (bin < spectrum.values.length) power += 10 ** (spectrum.values[bin] / 10);
          }
          values[index] = power > 0 ? 10 * Math.log10(power) : -Infinity;
        }
        return { ...reference, values };
      } };
    }

    function updateImpulse(targetGraph) {
      const contextForGraph = targetGraph.context;
      const impulseKey = `${contextForGraph.sampleRate}:${values.reverbRoom}:${values.reverbSize}:${values.reverbDecay}`;
      if (!targetGraph.reverb.buffer || targetGraph.impulseKey !== impulseKey) {
        targetGraph.reverb.buffer = createImpulse(contextForGraph, values.reverbRoom, values.reverbSize, values.reverbDecay);
        targetGraph.impulseKey = impulseKey;
      }
    }

    function updateCharacter(targetGraph = graph) {
      if (!targetGraph?.context) return;
      const contextForGraph = targetGraph.context;
      if (targetGraph.connected.reverb) updateImpulse(targetGraph);
      setParam(targetGraph.reverbPreDelay.delayTime, values.reverbPreDelay / 1000, contextForGraph);
      setParam(targetGraph.reverbTone.frequency, 600 + values.reverbTone / 100 * 15400, contextForGraph);
      setParam(targetGraph.delayTone.frequency, 500 + values.delayTone / 100 * 15500, contextForGraph);
      setParam(targetGraph.delay.delayTime, values.delayTime / 1000, contextForGraph);
      setParam(targetGraph.feedback.gain, delayFrozen ? 0.985 : values.delayFeedback / 100 * 0.82, contextForGraph);
      setParam(targetGraph.delayInput.gain, delayFrozen ? 0 : 1, contextForGraph);
      setParam(targetGraph.flangerDelay.delayTime, 0.0035, contextForGraph);
      setParam(targetGraph.flangerLfo.frequency, values.flangerRate, contextForGraph);
      setParam(targetGraph.flangerModulation.gain, values.flangerDepth / 100 * 0.008, contextForGraph);
      setParam(targetGraph.flangerFeedback.gain, values.flangerFeedback / 100 * 0.75, contextForGraph);
      setParam(targetGraph.phaserLfo.frequency, values.phaserRate, contextForGraph);
      targetGraph.phaserModulations.forEach((modulation, index) =>
        setParam(modulation.gain, [250, 500, 900, 1600][index] * values.phaserDepth / 100, contextForGraph));
      setParam(targetGraph.phaserFeedback.gain, values.phaserFeedback / 100 * 0.7, contextForGraph);
      if (targetGraph.crusherDepth !== values.bitDepth || !targetGraph.bitcrusherShaper.curve) {
        targetGraph.bitcrusherShaper.curve = createCrusherCurve(values.bitDepth);
        targetGraph.crusherDepth = values.bitDepth;
      }
      targetGraph.bitcrusherTone.frequency.value = Math.max(800, contextForGraph.sampleRate / 2 * (1 - values.sampleRateReduction / 100 * 0.94));
      if (targetGraph.bitcrusherWorklet) {
        setParam(targetGraph.bitcrusherWorklet.parameters.get("bitDepth"), values.bitDepth, contextForGraph);
        setParam(targetGraph.bitcrusherWorklet.parameters.get("reduction"), values.sampleRateReduction, contextForGraph);
      }
      if (targetGraph.saturationDrive !== values.saturationDrive || !targetGraph.saturationShaper.curve) {
        targetGraph.saturationShaper.curve = createSaturationCurve(values.saturationDrive);
        targetGraph.saturationDrive = values.saturationDrive;
      }
      setParam(targetGraph.saturationTone.frequency, 900 + values.saturationTone / 100 * 15100, contextForGraph);
    }

    function rebuildWetBranches(targetGraph) {
      const contextForGraph = targetGraph.context;
      const oldNodes = targetGraph.wetNodes;
      for (const name of EFFECT_NAMES) {
        if (targetGraph.connected[name]) {
          targetGraph.source.disconnect(targetGraph[EFFECT_NODES[name]]);
        }
        targetGraph.connected[name] = false;
      }
      for (const node of oldNodes) {
        try { node.stop?.(); } catch {}
        try { node.disconnect(); } catch {}
      }
      targetGraph.bitcrusherWorklet = null;
      Object.assign(targetGraph, createWetBranches(contextForGraph, targetGraph));
      if (values.bitcrusher > 0) installBitcrusherWorklet(targetGraph);
    }

    function setParam(param, value, contextForParam = context) {
      const now = contextForParam.currentTime;
      param.cancelScheduledValues(now);
      param.setTargetAtTime(value, now, RAMP_SECONDS / 3);
    }

    function updateReturns(targetGraph = graph) {
      if (!targetGraph?.context) return;
      updateEqualizer(targetGraph);
      const contextForGraph = targetGraph.context;
      const active = !bypassed && available;
      for (const name of EFFECT_NAMES) {
        if (automated.has(name) && active) continue;
        setParam(targetGraph[`${name}Return`].gain, active ? values[name] / 100 * MAX_SEND[name] : 0, contextForGraph);
      }
      if (!targetGraph.ownsSource) return;
      const useLimiter = active && (automated.size > 0 || EFFECT_NAMES.some((name) => values[name] > 0));
      if (useLimiter && !targetGraph.processedOutput) {
        targetGraph.source.disconnect(targetGraph.destination);
        targetGraph.source.connect(targetGraph.master);
        targetGraph.processedOutput = true;
      } else if (!useLimiter && targetGraph.processedOutput) {
        targetGraph.source.disconnect(targetGraph.master);
        targetGraph.source.connect(targetGraph.destination);
        targetGraph.processedOutput = false;
      }
    }

    function updateAllReturns() {
      updateEqualizer();
      for (const reference of graphReferences) {
        const targetGraph = reference.deref();
        if (targetGraph) updateReturns(targetGraph);
        else graphReferences.delete(reference);
      }
    }

    function flushEffectTail(name) {
      if (!graph || !context) return;
      const targetGraph = graph;
      const effectNode = targetGraph[EFFECT_NODES[name]];
      if (!targetGraph.connected[name]) {
        setParam(targetGraph[`${name}Return`].gain, 0);
        return;
      }
      if (targetGraph.resetTimers[name] !== undefined) {
        clearTimeout(targetGraph.resetTimers[name]);
      }
      setParam(targetGraph[`${name}Return`].gain, 0);
      targetGraph.source.disconnect(effectNode);
      targetGraph.connected[name] = false;
      targetGraph.resetTimers[name] = setTimeout(() => {
        delete targetGraph.resetTimers[name];
        if (values[name] > 0) {
          if (name === "reverb") updateImpulse(targetGraph);
          targetGraph.source.connect(effectNode);
          targetGraph.connected[name] = true;
        }
        if (graph === targetGraph) updateReturns();
      }, TRACK_RESET_MS);
    }

    function ensureEffectConnected(name) {
      if (!graph || !context || (values[name] === 0 && !automated.has(name)) || graph.connected[name]) return;
      if (graph.resetTimers[name] !== undefined) return;
      if (name === "reverb") updateImpulse(graph);
      if (name === "bitcrusher") installBitcrusherWorklet(graph);
      graph.source.connect(graph[EFFECT_NODES[name]]);
      graph.connected[name] = true;
    }

    function connectAudio(target) {
      const cached = graphs.get(target);
      if (cached) {
        audio = target;
        graph = cached;
        context = cached.context;
        EFFECT_NAMES.forEach(ensureEffectConnected);
        updateReturns();
        return true;
      }
      try {
        const existingSource = options.localAudio ? null : mediaSources.get(target);
        if (existingSource) context = existingSource.context;
        const source = options.localAudio ? target : existingSource || context.createMediaElementSource(target);
        const destination = options.localAudio ? options.localAudio().output : context.destination;
        const ownsSource = !existingSource;
        const returns = Object.fromEntries(EFFECT_NAMES.map((name) => [`${name}Return`, context.createGain()]));
        const master = context.createGain();
        const limiter = context.createDynamicsCompressor();
        limiter.threshold.value = -6;
        limiter.knee.value = 0;
        limiter.ratio.value = 12;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.12;
        for (const name of EFFECT_NAMES) returns[`${name}Return`].gain.value = 0;

        if (ownsSource) source.connect(destination);
        for (const name of EFFECT_NAMES) returns[`${name}Return`].connect(master);
        master.connect(limiter);
        limiter.connect(destination);

        const targetGraph = {
          source, ...returns, master, limiter,
          context, ownsSource, destination,
          resetTimers: {},
          connected: Object.fromEntries(EFFECT_NAMES.map((name) => [name, false])),
          processedOutput: false,
        };
        Object.assign(targetGraph, createWetBranches(context, returns));
        if (values.bitcrusher > 0) installBitcrusherWorklet(targetGraph);
        graphs.set(target, targetGraph);
        graphReferences.add(new WeakRef(targetGraph));
        if (!options.localAudio) {
          target.addEventListener("loadstart", resetTail);
          target.addEventListener("emptied", resetTail);
          target.addEventListener("loadedmetadata", restoreAfterTrackChange);
        }
        audio = target;
        graph = targetGraph;
        updateCharacter(targetGraph);
        EFFECT_NAMES.forEach(ensureEffectConnected);
        updateReturns();
        return true;
      } catch (error) {
        available = false;
        reason = error?.message || "Could not connect this audio player.";
        onAvailabilityChange(false, error);
        return false;
      }
    }

    function initialize() {
      if (options.localAudio) {
        const local = options.localAudio();
        context = local.context;
        return connectAudio(local.input);
      }
      if (!available || typeof AudioContextConstructor !== "function") {
        available = false;
        reason = "Web Audio is unavailable in this browser.";
        onAvailabilityChange(false);
        return false;
      }
      const target = getActiveAudio();
      if (!target || typeof target.play !== "function") return false;
      const mediaUrl = target.currentSrc || target.src;
      if (!mediaUrl || target.readyState < 1) return false;
      let mediaOrigin = "";
      try { mediaOrigin = new URL(mediaUrl, globalThis.location?.href).origin; } catch {}
      if (
        globalThis.location?.origin && mediaOrigin &&
        mediaOrigin !== globalThis.location.origin &&
        !["anonymous", "use-credentials"].includes(target.crossOrigin)
      ) {
        available = false;
        reason = "This stream does not allow live audio effects.";
        onAvailabilityChange(false, new Error(reason));
        return false;
      }
      try {
        const existingSource = mediaSources.get(target);
        ownsContext = !existingSource;
        context = existingSource?.context || (context?.state !== "closed" && context) || new AudioContextConstructor();
        if (!connectAudio(target)) throw new Error(reason);
        if (context.state === "suspended") context.resume().catch(() => {});
        onAvailabilityChange(true);
        return true;
      } catch (error) {
        available = false;
        reason = error?.message || "Could not initialize live audio effects.";
        if (ownsContext) { try { context?.close()?.catch(() => {}); } catch {} }
        context = null;
        graph = null;
        audio = null;
        onAvailabilityChange(false, error);
        return false;
      }
    }

    function resetTail() {
      if (!graph || !context) return;
      if (resetTimer !== null) clearTimeout(resetTimer);
      setDelayFreeze(false);
      EFFECT_NAMES.forEach((name) => setParam(graph[`${name}Return`].gain, 0));
      resetTimer = setTimeout(() => {
        resetTimer = null;
        updateReturns();
      }, TRACK_RESET_MS);
    }

    function restoreAfterTrackChange() {
      if (resetTimer === null) updateReturns();
    }

    function set(name, value) {
      if (!EFFECT_NAMES.includes(name)) throw new RangeError(`Unknown audio effect: ${name}`);
      values[name] = clampPercent(value);
      values.preset = "custom";
      if (values[name] === 0) flushEffectTail(name);
      if (values[name] > 0) {
        const target = getActiveAudio();
        if (graph && context && target && target !== audio) connectAudio(target);
        else if (!graph && !initialize()) return snapshot();
        ensureEffectConnected(name);
      }
      updateReturns();
      return snapshot();
    }

    function assignCharacter(name, value) {
      if (!(name in DEFAULTS) || EFFECT_NAMES.includes(name) || ["schemaVersion", "preset"].includes(name)) throw new RangeError(`Unknown effect setting: ${name}`);
      if (name === "reverbRoom") values[name] = REVERB_ROOMS[value] ? value : DEFAULTS.reverbRoom;
      else if (name === "reverbDecay") values[name] = Math.round(Math.max(0.2, Math.min(12, Number(value) || DEFAULTS[name])) * 10) / 10;
      else if (["flangerRate", "phaserRate"].includes(name)) values[name] = Math.round(clampFloat(value, 0.05, 5, DEFAULTS[name]) * 100) / 100;
      else if (name === "bitDepth") values[name] = clamp(value, 2, 16, DEFAULTS[name]);
      else values[name] = clamp(value, name === "delayTime" ? 60 : 0, name === "delayTime" ? 800 : name === "reverbPreDelay" ? 200 : 100, DEFAULTS[name]);
      values.preset = "custom";
    }

    // Both axes of a chart land together, with at most one impulse rebuild.
    function setCharacters(settings) {
      for (const [name, value] of Object.entries(settings)) assignCharacter(name, value);
      updateCharacter();
      return snapshot();
    }

    function setCharacter(name, value) { return setCharacters({ [name]: value }); }

    function applyPreset(name) {
      const preset = PRESETS[name];
      if (!preset) throw new RangeError(`Unknown effect preset: ${name}`);
      Object.assign(values, preset, { preset: name });
      if (!graph && !initialize()) return snapshot();
      updateCharacter();
      for (const effectName of EFFECT_NAMES) {
        if (values[effectName] > 0) ensureEffectConnected(effectName);
        else flushEffectTail(effectName);
      }
      updateReturns();
      return snapshot();
    }

    function setBypassed(value) {
      bypassed = Boolean(value);
      if (bypassed) setDelayFreeze(false);
      updateAllReturns();
      return snapshot();
    }

    function setDelayFreeze(value) {
      delayFrozen = Boolean(value) && !bypassed && available && values.delay > 0;
      for (const reference of graphReferences) {
        const targetGraph = reference.deref();
        if (!targetGraph) { graphReferences.delete(reference); continue; }
        setParam(targetGraph.delayInput.gain, delayFrozen ? 0 : 1, targetGraph.context);
        setParam(targetGraph.feedback.gain, delayFrozen ? 0.985 : values.delayFeedback / 100 * 0.82, targetGraph.context);
      }
      return delayFrozen;
    }

    function isDelayFrozen() { return delayFrozen; }

    // Playlist automation uses native AudioParam scheduling, with absolute context
    // times. It leaves the saved/manual setting intact and can append lookahead windows.
    function schedule(name, events) {
      if (!EFFECT_NAMES.includes(name)) throw new RangeError(`Unknown audio effect: ${name}`);
      if (!events.length || bypassed) return;
      automated.add(name);
      if (!graph && !initialize()) return;
      // Re-enabling from zero must not wait for a pending manual tail flush.
      if (graph.resetTimers[name] !== undefined) { clearTimeout(graph.resetTimers[name]); delete graph.resetTimers[name]; }
      ensureEffectConnected(name);
      updateReturns();
      const param = graph[`${name}Return`].gain;
      for (const event of events) {
        const value = Math.max(0, Math.min(100, Number(event.value) || 0)) / 100 * MAX_SEND[name];
        const at = Math.max(context.currentTime, Number(event.at) || 0);
        if (event.curve === 'linear') param.linearRampToValueAtTime(value, at);
        else param.setValueAtTime(value, at);
      }
    }

    function cancelAutomation(at = context?.currentTime || 0) {
      for (const name of automated) graph?.[`${name}Return`].gain.cancelScheduledValues(at);
      automated.clear();
      updateReturns();
    }

    function reset() {
      cancelAutomation();
      Object.assign(values, DEFAULTS);
      bypassed = false;
      delayFrozen = false;
      eqSettings = globalThis.SCParametricEQ?.normalize(null);
      eqRevision += 1;
      updateEqualizer();
      if (resetTimer !== null) clearTimeout(resetTimer);
      resetTimer = null;
      for (const reference of graphReferences) {
        const targetGraph = reference.deref();
        if (!targetGraph) { graphReferences.delete(reference); continue; }
        for (const name of EFFECT_NAMES) {
          if (targetGraph.resetTimers[name] !== undefined) clearTimeout(targetGraph.resetTimers[name]);
          delete targetGraph.resetTimers[name];
          setParam(targetGraph[`${name}Return`].gain, 0, targetGraph.context);
        }
        // These nodes retain buffered audio after their input is disconnected.
        // Replace only the wet branches so old tails cannot return on re-enable.
        rebuildWetBranches(targetGraph);
        updateCharacter(targetGraph);
        updateEqualizer(targetGraph);
        updateReturns(targetGraph);
      }
      return snapshot();
    }

    function discover(candidate) {
      if (!candidate || typeof candidate.play !== "function") return;
      // Cache one graph per player element because SoundCloud can replace its
      // media element while navigating inside the single-page app.
      if (!graph) audio = candidate;
      else if (
        candidate !== audio && context &&
        (EFFECT_NAMES.some((name) => values[name] > 0) || (eqRequested && eqAllowed) || outputListeners.size > 0)
      ) connectAudio(candidate);
    }

    function applyToActive() {
      const candidate = getActiveAudio();
      if (candidate && candidate !== audio) {
        if (graph && context && (EFFECT_NAMES.some((name) => values[name] > 0) || (eqRequested && eqAllowed) || outputListeners.size > 0)) connectAudio(candidate);
        else audio = candidate;
      }
      if (!graph && available && (EFFECT_NAMES.some((name) => values[name] > 0) || (eqRequested && eqAllowed) || outputListeners.size > 0)) initialize();
      return snapshot();
    }

    // Only the local insert owns these nodes. Never close its caller's context.
    function dispose() {
      if (!options.localAudio) return;
      clearTimeout(resetTimer);
      for (const reference of graphReferences) {
        const item = reference.deref();
        if (!item) continue;
        Object.values(item.resetTimers).forEach(clearTimeout);
        item.bitcrusherInput = null; // Ignore pending worklet installation.
        for (const node of [item.source, item.master, item.limiter, ...EFFECT_NAMES.map(name => item[`${name}Return`]), ...item.wetNodes]) {
          try { node.stop?.(); } catch {}
          try { node.disconnect(); } catch {}
        }
      }
      graphReferences.clear(); graph = null; context = null;
    }

    return Object.freeze({ applyPreset, applyToActive, discover, dispose, isDelayFrozen, reset, set, setBypassed, setCharacter, setCharacters, setDelayFreeze, snapshot, schedule, cancelAutomation,
      setEqualizer, setEqualizerAllowed, analyseEqualizer, getPlaybackContext, observeOutput });
  }

  globalThis.SCTempoEffects = Object.freeze({ create, renderSample, clampPercent, DEFAULTS, EFFECT_NAMES, PRESETS, REVERB_ROOMS,
    MAX_SEND, saturationAmount, crusherHold, reverbExponent });
})();
