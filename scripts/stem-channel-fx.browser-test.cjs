// Real Web Audio evidence for per-channel device chains: isolation, order, on/off, the
// limiter, export tails and automation; then the chain editor docked under the playlist.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');

(async () => {
  const root = path.resolve(__dirname, '..');
  const server = http.createServer((req, res) => {
    if (req.url === '/audio-test') {
      res.setHeader('Content-Type', 'text/html');
      res.end('<script src="/scripts/parametric-eq.js"></script><script src="/scripts/audio-effects-core.js"></script>'); return;
    }
    const file = path.join(root, new URL(req.url, 'http://localhost').pathname);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.setHeader('Content-Type', /\.m?js$/.test(file) ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.svg') ? 'image/svg+xml' : file.endsWith('.png') ? 'image/png' : 'text/html');
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, locale: 'en-US', acceptDownloads: true });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    const origin = `http://127.0.0.1:${server.address().port}`;
    await page.goto(`${origin}/audio-test`);
    const measured = await page.evaluate(async () => {
      const { renderArrangement, createPlaylistEngine } = await import('./scripts/stem-playlist-audio.mjs');
      const { createChannelFx } = await import('./scripts/stem-channel-fx.mjs');
      const { newClip } = await import('./scripts/stem-playlist-core.mjs');
      const { createDevice, createDeviceChain, renderChain } = await import('./scripts/stem-device-chain.mjs');
      const rms = (buffer, channel, from, to) => {
        const data = buffer.getChannelData(channel), a = Math.round(from * buffer.sampleRate), b = Math.min(data.length, Math.round(to * buffer.sampleRate));
        let sum = 0; for (let i = a; i < b; i++) sum += data[i] ** 2; return Math.sqrt(sum / Math.max(1, b - a));
      };
      const signal = (side, continuous = false) => {
        const buffer = new AudioBuffer({ numberOfChannels: 2, length: 44100, sampleRate: 44100 });
        for (let i = 0; i < (continuous ? 44100 : 4410); i++) buffer.getChannelData(side)[i] = .08 * Math.sin(2 * Math.PI * 440 * i / 44100);
        return buffer;
      };
      const a = { id: 'a', buffer: signal(0) }, b = { id: 'b', buffer: signal(1) }, assets = new Map([['a', a], ['b', b]]);
      const state = { version: 1, bpm: 120, tracks: [
        { id: 'left', name: 'Left', gain: 1, mute: false, solo: false, chain: [createDevice('delay', { mix: 100 })] },
        { id: 'right', name: 'Right', gain: 1, mute: false, solo: false },
      ], clips: [newClip(a, 'left'), newClip(b, 'right')], automation: [] };
      const cache = { has: () => true, retain() {}, busy: () => 0 };
      const summary = buffer => ({ duration: buffer.duration, echoLeft: rms(buffer, 0, .27, .32), echoRight: rms(buffer, 1, .27, .32), dry: rms(buffer, 0, .025, .075) });
      const wet = summary(await renderArrangement(state, assets, cache));
      state.tracks[0].chain[0].on = false;
      const dry = summary(await renderArrangement(state, assets, cache));
      state.tracks[0].chain = [createDevice('delay', { mix: 0 })];
      state.automation = [{ id: 'echo', track: 'left', at: 0, duration: 1, target: { track: 'left', param: 'fx.delay' }, points: [
        { at: 0, value: 0, curve: 'linear' }, { at: .2, value: 100, curve: 'hold' }, { at: 1, value: 100, curve: 'hold' },
      ] }];
      const animated = summary(await renderArrangement(state, assets, cache));
      const context = new OfflineAudioContext(2, 44100 * 2, 44100);
      const engine = createPlaylistEngine({ context, output: context.destination, assets: () => assets, cache, onError: error => { throw error; } });
      engine.play(state, 0, { rate: 1 });
      const live = await context.startRendering(); engine.dispose();
      const liveEcho = rms(live, 0, .3, .35);
      // A dry channel allocates no controller. Starting an audition and returning
      // to bypass keeps a single unity route, even after repeated FX edits.
      const directContext = new OfflineAudioContext(2, 44100, 44100);
      const insert = createChannelFx({ context: directContext, output: directContext.destination });
      const initiallyLazy = !insert.snapshot().initialized;
      insert.apply({ delay: 100 }); insert.apply({ delay: 100, bypassed: true });
      const bypassLazy = !insert.snapshot().initialized;
      const source = directContext.createBufferSource(); source.buffer = signal(0, true); source.connect(insert.input); source.start();
      const audition = await directContext.startRendering(); insert.dispose();
      state.automation = [{ id: 'fade', track: 'left', at: 0, duration: 1, target: { track: 'left', param: 'gain' }, points: [{ at: 0, value: 0, curve: 'linear' }, { at: 1, value: 1, curve: 'linear' }] }];
      a.buffer = signal(0, true);
      const volume = await renderArrangement(state, assets, cache);
      state.automation = []; state.clips[0].normalizationGain = 5;
      const normalized = await renderArrangement(state, assets, cache, { normalize: false });
      // Order matters: a hard limiter after a +24 dB trim caps the level; before it, it does not.
      state.clips[0].normalizationGain = 1;
      const tone = signal(0, true);
      const trim = createDevice('compressor', { input: 24, threshold: 0, ratio: 1, ceiling: -12, limit: true });
      const gain = createDevice('compressor', { input: 24, threshold: 0, ratio: 1, limit: false });
      const peak = buffer => { let max = 0; for (const value of buffer.getChannelData(0).subarray(22050)) max = Math.max(max, Math.abs(value)); return max; };
      const limitedLast = peak(await renderChain(tone, [gain, trim]));
      const limitedFirst = peak(await renderChain(tone, [trim, gain]));
      // The live chain sounds like the offline one and rewires when the order changes.
      const liveContext = new OfflineAudioContext(2, 44100, 44100), liveChain = createDeviceChain({ context: liveContext, output: liveContext.destination });
      liveChain.apply([gain, trim]); liveChain.apply([trim, gain]); liveChain.apply([gain, trim]);
      const liveSource = liveContext.createBufferSource(); liveSource.buffer = tone; liveSource.connect(liveChain.input); liveSource.start();
      const liveLimited = peak(await liveContext.startRendering()); liveChain.dispose();
      // Measure an edit in audio time, including both compressor stages' lookahead.
      const probe = new OfflineAudioContext(2, 44100, 44100);
      const chain = createDeviceChain({ context: probe, output: probe.destination });
      const neutral = createDevice('compressor', { ratio: 1, threshold: 0, knee: 0, limit: false });
      chain.apply([neutral]);
      const constant = probe.createConstantSource(); constant.offset.value = .1; constant.connect(chain.input); constant.start();
      const pause = probe.suspend(.25), render = probe.startRendering();
      await pause;
      const editedAt = probe.currentTime;
      neutral.params.input = -12; chain.apply([neutral]);
      await probe.resume();
      const result = await render;
      const gainAfter30ms = rms(result, 0, editedAt + .030, editedAt + .032) / rms(result, 0, .15, .2);
      chain.dispose();
      // An analyser that sums channels would report silence for this stereo pair.
      const stereo = new OfflineAudioContext(2, 44100, 44100);
      const meterChain = createDeviceChain({ context: stereo, output: stereo.destination });
      neutral.params.input = 0;
      meterChain.apply([neutral]);
      const pair = stereo.createBufferSource(); pair.buffer = signal(0, true);
      pair.buffer.copyToChannel(pair.buffer.getChannelData(0).map(value => -value), 1);
      pair.connect(meterChain.input); pair.start();
      await stereo.startRendering();
      const stereoLevels = meterChain.meter(neutral.id);
      meterChain.dispose();
      // A burst of room previews must neither build every impulse nor overwrite
      // the committed value when the preview timer would have run.
      const room = new OfflineAudioContext(2, 128, 44100);
      const roomChain = createDeviceChain({ context: room, output: room.destination });
      const impulseLengths = [], allocate = room.createBuffer.bind(room);
      room.createBuffer = (...args) => { impulseLengths.push(args[1]); return allocate(...args); };
      const reverb = createDevice('reverb', { reverbDecay: 1 });
      roomChain.apply([reverb]);
      for (const decay of [.3, .4, .5]) {
        reverb.params.reverbDecay = decay;
        roomChain.apply([reverb], { live: true });
      }
      reverb.params.reverbDecay = .6;
      roomChain.apply([reverb]);
      await new Promise(resolve => setTimeout(resolve, 75));
      roomChain.dispose();
      // Multi-channel rack patterns bake each source channel's inserts before mixing.
      const { createInstruments } = await import('./scripts/stem-instruments.mjs');
      const instrumentContext = new AudioContext();
      const rackTracks = [{ key: 'left', name: 'Left', buffer: signal(0) }, { key: 'right', name: 'Right', buffer: signal(1) }];
      let patternAssets = [];
      const leftEcho = createDevice('delay', { mix: 100 });
      const rack = createInstruments({
        playlist: { bpm: () => 120, pause() {}, setPatterns: list => { patternAssets = list; }, trackChain: key => key === 'left' ? [leftEcho] : [] },
        tracks: () => rackTracks,
        audio: async () => ({ context: instrumentContext, output: instrumentContext.destination }), rate: () => 1,
      });
      rack.restore({ instruments: { left: { mode: 'oneShot' }, right: { mode: 'oneShot' } },
        patterns: [{ id: 'stereo-pattern', track: 'left', name: 'Stereo', bars: 1, hits: [1], channels: { right: { hits: [1] } } }] });
      rack.focusPattern('stereo-pattern'); await rack.play();
      const patternBuffer = rack.focused().pattern;
      // Publishing a rendered buffer is normally done by the scheduled sync pass.
      rack.sync();
      await new Promise(resolve => setTimeout(resolve, 100));
      const rackAudio = patternAssets.find(asset => asset.id === `pattern:${patternBuffer.id}`).buffer;
      const rackEcho = [rms(rackAudio, 0, .27, .32), rms(rackAudio, 1, .27, .32)];
      rack.dispose(); await instrumentContext.close();
      return { wet, dry, animated, liveEcho, stereoLevels, impulseLengths, gainAfter30ms, initiallyLazy, bypassLazy, auditionDry: rms(audition, 0, .1, .2),
        volumeEarly: rms(volume, 0, .05, .1), volumeLate: rms(volume, 0, .8, .9), normalized: rms(normalized, 0, .1, .2), rackEcho, limitedLast, limitedFirst, liveLimited };
    });
    assert.ok(measured.wet.echoLeft > .02 && measured.wet.echoRight < 1e-6, `FX stay on their channel: ${JSON.stringify(measured)}`);
    assert.ok(measured.wet.duration > 1 && measured.dry.duration === 1, 'Channel effects include tails; bypass has no tail');
    assert.ok(measured.dry.echoLeft < 1e-6 && measured.animated.echoLeft > .02 && measured.liveEcho > .02, 'Automated zero-baseline echo reaches export and playback');
    assert.ok(measured.initiallyLazy && measured.bypassLazy, 'Inactive channel effects allocate no DSP');
    assert.ok(Math.abs(measured.auditionDry - .08 / Math.sqrt(2)) < .0001, 'Audition bypass has exactly unity gain');
    assert.ok(measured.volumeLate > measured.volumeEarly * 8, 'Playlist volume automation changes rendered audio');
    assert.ok(Math.abs(measured.normalized - .4 / Math.sqrt(2)) < .001, 'Normalization gain reaches the rendered audio');
    assert.ok(measured.rackEcho[0] > .01 && measured.rackEcho[1] < 1e-6, `Multi-channel patterns keep source FX isolated: ${measured.rackEcho}`);
    assert.ok(measured.limitedLast < .3 && measured.limitedFirst > .9, `Device order changes the sound: ${measured.limitedLast} vs ${measured.limitedFirst}`);
    assert.ok(Math.abs(measured.liveLimited - measured.limitedLast) < .05, `Live chain matches the offline render after rewiring: ${measured.liveLimited}`);
    assert.deepEqual(measured.impulseLengths, [44100, 26460], 'Commit supersedes pending reverb previews');
    assert.ok(measured.stereoLevels.input > -23 && measured.stereoLevels.output > -23, JSON.stringify(measured.stereoLevels));
    assert.ok(Math.abs(measured.gainAfter30ms - 10 ** (-12 / 20)) < .015, `Limiter gain after 30 ms: ${measured.gainAfter30ms}`);
    const { encodeWav } = await import('./stem-audio.mjs');
    const pcm = Float32Array.from({ length: 44100 }, (_, i) => i < 4410 ? .08 * Math.sin(2 * Math.PI * 440 * i / 44100) : 0);
    const dataUrl = `data:audio/wav;base64,${Buffer.from(encodeWav([pcm, pcm])).toString('base64')}`;
    await page.addInitScript(({ dataUrl }) => {
      globalThis.chrome = { runtime: { sendMessage: async ({ type }) => type === 'STEM_LOOP_INFO'
        ? { success: true, title: 'Channel FX fixture', trimRange: { startMs: 0, endMs: 1000 } }
        : { success: true, instrument: { dataUrl } } } };
      globalThis.Worker = class {
        postMessage({ channels }) { this.timer = setTimeout(() => this.onmessage?.({ data: { type: 'complete', seconds: .01,
          outputs: [1, 0, 0, 0].map(gain => channels.map(channel => channel.map(value => value * gain))) } }), 20); }
        terminate() { clearTimeout(this.timer); }
      };
    }, { dataUrl });
    await page.goto(`${origin}/stems.html?job=channel-fx`);
    await page.locator('#separate:not(:disabled)').click();
    await page.locator('.pl-stem-head[data-stem=vocals]').waitFor();
    // The drums FX button opens its chain in the FXs window, in place of the master rack;
    // devices come from the library. There is no second chain panel anywhere else.
    const fxWindow = page.locator('#stem-fx'), strip = fxWindow.locator('.chain-strip');
    await page.locator('.pl-stem-head[data-stem=drums] .stem-chain-button').click();
    await strip.waitFor();
    assert.equal(await page.locator('.chain-strip').count(), 1, 'One chain editor, in the FXs window');
    assert.match(await fxWindow.locator('.tool-section-title').textContent(), /FXs · Drums/);
    assert.equal(await fxWindow.getByLabel('FX channel').inputValue(), 'drums');
    assert.equal(await page.locator('.pl-stem-head[data-stem=drums] .stem-chain-button').getAttribute('aria-pressed'), 'true');
    const addDevice = async name => { await strip.locator('.chain-add-main').click(); await page.getByRole('menuitem', { name: new RegExp(name) }).click(); };
    await addDevice('Echo'); await addDevice('Limiter'); await addDevice('Reverb');
    const order = () => strip.locator('.chain-device').evaluateAll(nodes => nodes.map(node => node.dataset.type));
    assert.deepEqual(await order(), ['delay', 'compressor', 'reverb']);
    // Icons from the extension's set, no emoji; the limiter draws its Fruity-style display.
    assert.deepEqual(await strip.locator('.chain-device-name sc-icon').evaluateAll(nodes => nodes.map(node => node.getAttribute('name'))), ['delay', 'volume', 'reverb']);
    assert.ok(!/\p{Extended_Pictographic}/u.test(await fxWindow.innerText()), 'No emoji in the FXs window');
    const display = strip.locator('.chain-device[data-type=compressor] .limiter-display canvas');
    assert.ok((await display.boundingBox()).width >= 200, 'The limiter display is drawn');
    // Fruity Limiter's controls lead, and the chart edits the compression: dragging the
    // lower band down raises the ratio; the threshold line follows the pointer.
    const limiter = strip.locator('.chain-device[data-type=compressor]');
    assert.deepEqual((await limiter.locator('.ui-knob-label').allTextContents()).slice(0, 6), ['Gain', 'Sat', 'Ceil', 'Att', 'Rel', 'Sustain']);
    const knob = name => limiter.getByRole('slider', { name: `Limiter · ${name}`, exact: true });
    // Observe the real compressor parameter on the playback bus. A UI-only
    // update or a commit deferred until pointerup must both fail this test.
    await page.evaluate(() => {
      const create = BaseAudioContext.prototype.createDynamicsCompressor;
      window.ratios = [];
      BaseAudioContext.prototype.createDynamicsCompressor = function () {
        const node = create.call(this), set = node.ratio.setTargetAtTime.bind(node.ratio);
        node.ratio.setTargetAtTime = (value, ...args) => { ratios.push(value); return set(value, ...args); };
        return node;
      };
    });
    await page.locator('#play').click();
    await page.waitForFunction(() => document.querySelector('#play').getAttribute('aria-label') === 'Pause');
    const area = await display.boundingBox(), centre = area.x + area.width / 2;
    await page.mouse.move(centre, area.y + area.height * .8); await page.mouse.down();
    await page.mouse.move(centre, area.y + area.height * .8 + 30, { steps: 4 });
    assert.ok(Number(await knob('Ratio').getAttribute('aria-valuenow')) > 4, 'Ratio follows chart before pointerup');
    assert.equal(await page.evaluate(() => ratios.at(-1)), Number(await knob('Ratio').getAttribute('aria-valuenow')), 'AudioParam follows chart before pointerup');
    await page.mouse.up();
    if (await page.locator('#play').getAttribute('aria-label') === 'Pause') await page.locator('#play').click();
    await display.focus();
    assert.ok(Number(await knob('Ratio').getAttribute('aria-valuenow')) > 4, 'Dragging the gain band sets the ratio');
    await page.keyboard.press('Control+z');
    assert.equal(await knob('Ratio').getAttribute('aria-valuenow'), '4');
    const middle = area.y + area.height * .46 / 2, threshold = Number(await knob('Thres').getAttribute('aria-valuenow'));
    const lineY = middle - (threshold + 60) / 66 * (area.height * .46 / 2 - 3);
    await page.mouse.move(centre, lineY); await page.mouse.down();
    await page.mouse.move(centre, lineY + 8, { steps: 3 }); await page.mouse.up();
    assert.ok(Number(await knob('Thres').getAttribute('aria-valuenow')) < threshold, `Dragging the threshold line lowers it: ${threshold} → ${await knob('Thres').getAttribute('aria-valuenow')} · ceil ${await knob('Ceil').getAttribute('aria-valuenow')} · y ${lineY - area.y}`);
    await page.keyboard.press('Control+z');
    const echoMix = strip.locator('.chain-device[data-type=delay] .ui-knob-dial').first();
    await echoMix.focus(); await page.keyboard.press('End');
    assert.equal(await echoMix.getAttribute('aria-valuenow'), '100');
    // Alt+← moves a device; dragging a header reorders too; undo restores the order.
    await strip.locator('.chain-device[data-type=reverb] .chain-device-head').focus(); await page.keyboard.press('Alt+ArrowLeft');
    assert.deepEqual(await order(), ['delay', 'reverb', 'compressor']);
    await strip.locator('.chain-device[data-type=compressor] .chain-device-head').dragTo(strip.locator('.chain-device[data-type=delay]'), { targetPosition: { x: 5, y: 40 } });
    assert.deepEqual(await order(), ['compressor', 'delay', 'reverb']);
    await page.keyboard.press('Control+z');
    assert.deepEqual(await order(), ['delay', 'reverb', 'compressor'], 'Undo restores the previous order');
    await strip.locator('.chain-device[data-type=reverb] .chain-power').click();
    assert.ok(await strip.locator('.chain-device[data-type=reverb]').evaluate(node => node.classList.contains('is-off')));
    await strip.locator('.chain-device[data-type=reverb] .chain-icon[aria-label=Remove]').click();
    assert.deepEqual(await order(), ['delay', 'compressor']);
    assert.equal(await page.locator('.pl-stem-head[data-stem=drums] .stem-chain-count').textContent(), '2');
    await page.locator('.pl-stem-head[data-stem=vocals] .stem-chain-button').click();
    assert.equal(await strip.locator('.chain-device').count(), 0, 'Each channel has its own chain');
    // The pressed button closes the window again; Master brings the rack back.
    await page.locator('.pl-stem-head[data-stem=vocals] .stem-chain-button').click();
    assert.equal(await fxWindow.isVisible(), false);
    await page.keyboard.press('F4'); await fxWindow.getByLabel('FX channel').selectOption('master');
    assert.match(await strip.locator('.chain-title').textContent(), /Master/, 'The master has a chain of its own');
    assert.equal(await strip.locator('.chain-device').count(), 0);
    await page.locator('#save-project').click(); await page.locator('#save-confirm').click();
    await page.waitForFunction(() => document.querySelector('#stem-presets').value.startsWith('stem-'));
    const id = await page.locator('#stem-presets').evaluate(node => node.value);
    await page.reload(); await page.locator('#extract-dialog[open]').waitFor(); await page.keyboard.press('Escape');
    await page.locator('#stem-presets:not(:disabled)').click();
    await page.locator(`#stem-presets-menu .row-menu-row[data-id="${id}"] .row-menu-load`).click();
    await page.locator('.pl-stem-head[data-stem=vocals]').waitFor();
    await page.locator('.pl-stem-head[data-stem=drums] .stem-chain-button').click();
    assert.deepEqual(await order(), ['delay', 'compressor'], 'The chain persists in the saved project');
    assert.equal(await strip.locator('.chain-device[data-type=delay] .ui-knob-dial').first().getAttribute('aria-valuenow'), '100', 'Device settings persist');
    // "Channel EQ" adds an EQ device and opens the EQ window on it.
    await page.locator('.pl-stem-head[data-stem=drums] .stem-more').click();
    await page.getByRole('menuitem', { name: 'Channel EQ', exact: true }).click();
    assert.deepEqual(await order(), ['delay', 'compressor', 'eq']);
    assert.match(await page.getByLabel('EQ channel').inputValue(), /^drums\|/);
    await strip.locator('.chain-device[data-type=delay] .ui-knob-dial').first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Create automation clip', exact: true }).click();
    await page.locator('.pl-automation-clip').first().waitFor();
    const artifacts = path.join(root, 'test-results'); fs.mkdirSync(artifacts, { recursive: true });
    await strip.screenshot({ path: path.join(artifacts, 'channel-chain.png') });
    assert.deepEqual(errors, []);
    console.log('Channel device chains: audio, order, limiter, editor and persistence passed.', measured);
  } finally { await browser?.close(); server.close(); }
})().catch(error => { console.error(error); process.exit(1); });
