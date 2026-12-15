// FXs window on the master: a device chain with presets, bypass, freeze, charts, saving and WAVs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');

// The extraction window opens on arrival and blocks the page, like FL Studio's. Close it to
// use the header; reopen it from the Original clip's right-click menu.
async function closeExtract(page) { await page.locator('#extract-dialog[open]').waitFor(); await page.keyboard.press('Escape'); await page.locator('#extract-dialog').waitFor({ state: 'hidden' }); }
async function reopenExtract(page) {
  const title = page.locator('.pl-grid-row:has([data-stem="original"]) .pl-clip-title').first();
  await title.scrollIntoViewIfNeeded(); const box = await title.boundingBox();
  await page.mouse.click(box.x + Math.min(box.width - 10, 240), box.y + 5, { button: 'right' });
  await page.locator('.pl-menu-item', { hasText: /Extract stems|Separar stems/ }).click();
  await page.locator('#extract-dialog[open]').waitFor();
}

(async () => {
  const root = path.resolve(__dirname, '..');
  const { encodeWav } = await import('./stem-audio.mjs');
  const pcm = Float32Array.from({ length: 44100 }, (_, i) => i < 4410 ? .08 * Math.sin(2 * Math.PI * 440 * i / 44100) : 0);
  const dataUrl = `data:audio/wav;base64,${Buffer.from(encodeWav([pcm, pcm])).toString('base64')}`;
  const server = http.createServer((req, res) => {
    const file = path.join(root, new URL(req.url, 'http://localhost').pathname);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.setHeader('Content-Type', /\.m?js$/.test(file) ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.svg') ? 'image/svg+xml' : file.endsWith('.png') ? 'image/png' : 'text/html');
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, locale: 'en-US', acceptDownloads: true });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(({ dataUrl }) => {
      globalThis.fxWorklets = [];
      globalThis.AudioWorkletNode = new Proxy(AudioWorkletNode, {
        construct(target, args) { fxWorklets.push(args[1]); return Reflect.construct(target, args); },
      });
      globalThis.chrome = { runtime: { sendMessage: async ({ type }) => type === 'STEM_LOOP_INFO'
        ? { success: true, title: 'FX fixture', trimRange: { startMs: 0, endMs: 1000 } }
        : { success: true, instrument: { dataUrl } } } };
      globalThis.Worker = class {
        postMessage({ channels }) { this.timer = setTimeout(() => this.onmessage?.({ data: { type: 'complete', seconds: .01,
          outputs: [1, 0, 0, 0].map(gain => channels.map(channel => channel.map(v => v * gain))) } }), 20); }
        terminate() { clearTimeout(this.timer); }
      };
    }, { dataUrl });
    const url = `http://127.0.0.1:${server.address().port}/stems.html?job=fx-fixture`;
    await page.goto(url);
    await page.locator('#separate:not(:disabled)').click();
    await page.locator('.pl-stem-head[data-stem=vocals]').waitFor();
    const fx = page.locator('#stem-fx'), strip = fx.locator('.chain-strip');
    assert.equal(await fx.isVisible(), false);
    await page.locator('#transport').getByRole('button', { name: 'FXs', exact: true }).click();
    assert.equal(await fx.isVisible(), true);
    // The master is a device chain like any channel's: empty until devices are added.
    assert.equal(await fx.getByLabel('FX channel').inputValue(), 'master');
    assert.equal(await strip.locator('.chain-device').count(), 0, 'The master chain starts empty');
    assert.equal(await fx.locator('.fx-card').count(), 0, 'No fixed master rack');
    await fx.getByRole('button', { name: 'Dock under the Playlist' }).click();
    const order = () => strip.locator('.chain-device').evaluateAll(nodes => nodes.map(node => node.dataset.type));
    // The master rack's presets, bypass and reset work on the chain.
    await strip.locator('.chain-presets').click(); await page.getByRole('menuitem', { name: 'Studio' }).click();
    const studio = await page.evaluate(() => SCTempoEffects.EFFECT_NAMES.filter(name => SCTempoEffects.PRESETS.studio[name] > 0));
    assert.deepEqual(await order(), studio);
    await strip.locator('.chain-bypass').click();
    assert.equal(await strip.locator('.chain-device.is-off').count(), studio.length, 'Bypass turns every device off');
    await strip.locator('.chain-bypass').click();
    assert.equal(await strip.locator('.chain-device.is-off').count(), 0);
    await strip.locator('.chain-clear').click();
    assert.deepEqual(await order(), []);
    await page.keyboard.press('Control+z');
    assert.deepEqual(await order(), studio, 'Clearing is one undo step');
    await strip.locator('.chain-clear').click();
    // Every device type draws a chart.
    for (const name of ['EQ', 'Limiter', 'Saturation', 'Bitcrusher', 'Reverb', 'Echo', 'Flanger', 'Phaser']) {
      await strip.locator('.chain-add-main').click(); await page.getByRole('menuitem', { name, exact: true }).click();
    }
    const types = await order();
    assert.equal(await strip.locator('.chain-device canvas').count(), types.length, 'One chart per device');
    await page.waitForTimeout(100);
    const painted = await strip.locator('.chain-device canvas').evaluateAll(nodes => nodes.map(canvas => {
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      let lit = 0; for (let i = 0; i < data.length; i += 4) if (data[i] + data[i + 1] + data[i + 2] > 300) lit++;
      return lit;
    }));
    assert.ok(painted.every(lit => lit > 20), `Every chart is drawn: ${painted}`);
    // Every two-axis gesture updates both dials and their visible readouts before
    // pointerup. Undo must restore the entire gesture in one step.
    for (const [type, xLabel, yLabel] of [
      ['saturation', 'Mix', 'Drive'], ['bitcrusher', 'Downsample', 'Bits'],
      ['reverb', 'Decay', 'Size'], ['flanger', 'Rate', 'Depth'], ['phaser', 'Rate', 'Depth'],
    ]) {
      const card = strip.locator(`.chain-device[data-type=${type}]`), canvas = card.locator('canvas');
      await canvas.scrollIntoViewIfNeeded();
      const read = () => card.locator('.ui-knob').evaluateAll((nodes, labels) => labels.map(label => {
        const wrap = nodes.find(node => node.querySelector('.ui-knob-label').textContent === label);
        const dial = wrap.querySelector('.ui-knob-dial');
        return [Number(dial.getAttribute('aria-valuenow')), dial.style.getPropertyValue('--knob-angle'), wrap.querySelector('output').textContent];
      }), [xLabel, yLabel]);
      const before = await read(), area = await canvas.boundingBox();
      const x = area.x + area.width / 2, y = area.y + area.height / 2;
      await page.mouse.move(x, y); await page.mouse.down();
      await page.mouse.move(x + 22, y - 12, { steps: 3 });
      const during = await read();
      for (const axis of [0, 1]) {
        assert.ok(during[axis][0] > before[axis][0], type);
        assert.notEqual(during[axis][1], before[axis][1], type);
        assert.notEqual(during[axis][2], before[axis][2], type);
      }
      await page.mouse.up();
      assert.deepEqual(await read(), during);
      await page.keyboard.press('Control+z');
      assert.deepEqual(await read(), before, type);
    }
    // Dragging the Echo chart sideways changes its time; up, its feedback.
    const echo = strip.locator('.chain-device[data-type=delay]'), echoChart = echo.locator('canvas');
    await echoChart.scrollIntoViewIfNeeded();
    const dial = label => echo.getByRole('slider', { name: `Echo · ${label}`, exact: true });
    const time = async () => Number(await dial('Time').getAttribute('aria-valuenow'));
    const feedback = async () => Number(await dial('Feedback').getAttribute('aria-valuenow'));
    const pixels = () => echoChart.evaluate(async canvas => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return canvas.toDataURL();
    });
    const before = await time(), initialFeedback = await feedback(), box = await echoChart.boundingBox();
    const originalCurve = await pixels();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 - 10, { steps: 4 });
    assert.ok(await time() > before && await feedback() > initialFeedback, 'Echo tracks both axes during drag');
    assert.notEqual(await pixels(), originalCurve, 'Echo redraws before release');
    await page.mouse.up();
    assert.ok(await time() > before, 'The chart edits the device');
    await page.keyboard.press('Control+z');
    assert.equal(await time(), before, 'A chart drag is one undo step');
    assert.equal(await feedback(), initialFeedback);
    assert.equal(await pixels(), originalCurve);
    const timeBox = await dial('Time').boundingBox();
    await page.mouse.move(timeBox.x + 10, timeBox.y + 10); await page.mouse.down();
    await page.mouse.move(timeBox.x + 10, timeBox.y - 10);
    assert.notEqual(await pixels(), originalCurve, 'The knob redraws the chart before release');
    await page.mouse.up();
    await page.keyboard.press('Control+z');
    assert.equal(await time(), before);
    // Only an Echo stays: full wet, for the freeze and the WAV.
    for (const type of types.filter(type => type !== 'delay')) await strip.locator(`.chain-device[data-type=${type}] .chain-icon[aria-label=Remove]`).click();
    await dial('Mix').focus(); await page.keyboard.press('End');
    await page.locator('#play').click();
    await page.waitForTimeout(120);
    const freeze = echo.locator('.chain-action');
    await freeze.focus(); await page.keyboard.down('Enter');
    assert.equal(await freeze.getAttribute('aria-pressed'), 'true', 'Hold to Freeze works on the master echo');
    await page.keyboard.up('Enter');
    assert.equal(await freeze.getAttribute('aria-pressed'), 'false');
    await page.locator('#play').click();
    async function exported() {
      const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#transport').getByLabel('Export WAV').click()]);
      return page.evaluate(async bytes => {
        const buffer = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(new Uint8Array(bytes).buffer);
        const data = buffer.getChannelData(0);
        const rms = (a, b) => Math.sqrt(data.slice(a, b).reduce((sum, v) => sum + v * v, 0) / (b - a));
        return { duration: buffer.duration, echo: rms(12000, 15000), dry: rms(1000, 3000) };
      }, [...fs.readFileSync(await download.path())]);
    }
    const wet = await exported();
    assert.ok(wet.echo > .01 && wet.duration > 1, `WAV includes the master echo and its tail: ${JSON.stringify(wet)}`);
    // Saved with the project.
    await page.locator('#save-project').click(); await page.locator('#save-confirm').click();
    await page.waitForFunction(() => document.querySelector('#stem-presets').value.startsWith('stem-'));
    const id = await page.locator('#stem-presets').evaluate(node => node.value);
    await page.reload();
    await closeExtract(page);
    await page.locator('#stem-presets:not(:disabled)').waitFor();
    await page.locator('#stem-presets').click();
    await page.locator(`#stem-presets-menu .row-menu-row[data-id="${id}"] .row-menu-load`).click();
    await page.locator('.pl-stem-head[data-stem=vocals]').waitFor();
    if (!await fx.isVisible()) await page.keyboard.press('F4');
    assert.deepEqual(await order(), ['delay'], 'The master chain is saved with the project');
    assert.equal(await dial('Mix').getAttribute('aria-valuenow'), '100');
    await echo.locator('.chain-power').click();
    const dry = await exported();
    assert.ok(dry.echo < .00001 && Math.abs(dry.duration - 1) < .001, 'A device turned off leaves the WAV dry');
    await echo.locator('.chain-power').click();
    // Layout and window lifecycle, including small viewport scrolling.
    await fx.getByRole('button', { name: 'Detach: float this window' }).click();
    await fx.getByRole('button', { name: 'Maximize', exact: true }).click();
    assert.ok((await fx.boundingBox()).width > 1240);
    await fx.getByRole('button', { name: 'Restore size' }).click();
    const artifacts = path.join(root, 'test-results'); fs.mkdirSync(artifacts, { recursive: true });
    await fx.screenshot({ path: path.join(artifacts, 'stem-fx.png') });
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 780 });
      assert.equal(await fx.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
      assert.equal(await fx.locator('.stem-plugin-body').evaluate(node => node.scrollWidth <= node.clientWidth + 1), true, 'The chain scrolls inside its list');
    }
    await page.screenshot({ path: path.join(artifacts, 'stem-fx-mobile.png') });
    await page.keyboard.press('F4'); assert.equal(await fx.isVisible(), false);
    await page.keyboard.press('F4'); assert.equal(await fx.isVisible(), true);
    assert.deepEqual(errors, []);
    console.log('Master FX chain test passed.', { wet, dry });
  } finally { await browser?.close(); server.close(); }
})().catch(error => { console.error(error); process.exit(1); });
