// Channel pitch automation: a 440 Hz clip under a +12 st automation clip sounds at 880 Hz,
// live and in the WAV export, stays on time (the shifter latency is compensated), and
// returns to 440 Hz once the automation is removed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');

(async () => {
  const root = path.resolve(__dirname, '..');
  const server = http.createServer((req, res) => {
    const file = path.join(root, new URL(req.url, 'http://localhost').pathname);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.setHeader('Content-Type', /\.m?js$/.test(file) ? 'text/javascript' : /\.wasm$/.test(file) ? 'application/wasm' : 'text/html');
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
    const page = await browser.newPage();
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/stems.html`);
    const result = await page.evaluate(async () => {
      const { createStretchCache, createPlaylistEngine, renderArrangement } = await import('./scripts/stem-playlist-audio.mjs');
      const sampleRate = 44100, seconds = 6;
      const buffer = new AudioBuffer({ numberOfChannels: 2, length: sampleRate * seconds, sampleRate });
      for (let c = 0; c < 2; c++) { const data = buffer.getChannelData(c); for (let i = 0; i < data.length; i++) data[i] = Math.sin(2 * Math.PI * 440 * i / sampleRate) * .5; }
      const assets = new Map([['a', { id: 'a', buffer, version: 0 }]]), problems = [];
      const clip = { id: 'c', asset: 'a', track: 't', at: 0, in: 0, out: seconds, pitch: 0, cents: 0, speed: 1, keepLength: false, gain: 1, mute: false, reverse: false, fadeIn: 0, fadeOut: 0 };
      const automation = [{ id: 'p', track: 'lane', target: { track: 't', param: 'pitch' }, at: 0, duration: seconds,
        points: [{ at: 0, value: 12, curve: 'linear' }, { at: seconds, value: 12, curve: 'linear' }] }];
      const tracks = [{ id: 't', name: 'T', gain: 1, mute: false, solo: false }, { id: 'lane', kind: 'automation', name: 'Pitch', gain: 1, mute: false, solo: false }];
      const pitched = { version: 1, bpm: 120, tracks, clips: [clip], automation };
      const plain = { ...pitched, automation: [] };
      // Zero crossings over one second from `from` seconds.
      const frequency = (data, from) => { let crossings = 0; for (let i = from * sampleRate + 1; i < (from + 1) * sampleRate; i++) if (data[i - 1] <= 0 && data[i] > 0) crossings++; return crossings; };

      // Offline export.
      const cache = createStretchCache();
      const exported = await renderArrangement(pitched, assets, cache, { normalize: false });
      const data = exported.getChannelData(0);
      let onset = 0; while (onset < data.length && Math.abs(data[onset]) < .05) onset++;
      const offline = { duration: exported.duration, frequency: frequency(data, 2), onset: onset / sampleRate };
      const exportedPlain = await renderArrangement(plain, assets, cache, { normalize: false });
      offline.plain = frequency(exportedPlain.getChannelData(0), 2);

      // Realtime.
      const context = new AudioContext({ sampleRate }); await context.resume();
      const analyser = context.createAnalyser(); analyser.fftSize = 8192; analyser.connect(context.destination);
      const engine = createPlaylistEngine({ context, output: analyser, cache, assets: () => assets, onError: error => problems.push(error.message) });
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      await wait(1000);
      const peak = () => { const bins = new Float32Array(analyser.frequencyBinCount); analyser.getFloatFrequencyData(bins); let best = 1; for (let i = 1; i < bins.length; i++) if (bins[i] > bins[best]) best = i; return best * sampleRate / analyser.fftSize; };
      engine.play(pitched, 0, { rate: 1, loop: null });
      await wait(900);
      const live = { pitched: peak() };
      engine.update(plain, { rate: 1, loop: null });
      await wait(700);
      live.plain = peak();
      engine.dispose(); await context.close();
      return { offline, live, problems };
    });
    assert.deepEqual(result.problems, []);
    assert.ok(Math.abs(result.offline.frequency - 880) < 15, `Export transposes +12 st: ${result.offline.frequency} Hz`);
    assert.ok(Math.abs(result.offline.plain - 440) < 10, `Export without automation keeps 440 Hz: ${result.offline.plain} Hz`);
    assert.ok(result.offline.onset < .06, `Export compensates the shifter latency: onset ${result.offline.onset}s`);
    assert.ok(Math.abs(result.offline.duration - 6) < .01, `Export keeps the arrangement length: ${result.offline.duration}s`);
    assert.ok(Math.abs(result.live.pitched - 880) < 15, `Playback transposes +12 st: ${result.live.pitched} Hz`);
    assert.ok(Math.abs(result.live.plain - 440) < 15, `Removing the automation returns to 440 Hz: ${result.live.plain} Hz`);
    assert.deepEqual(errors, []);
    console.log('Pitch automation: live, export and latency compensation passed.', result);
  } finally {
    await browser?.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
