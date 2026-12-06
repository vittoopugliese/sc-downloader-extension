#!/usr/bin/env node
// Loads the landing over HTTP in Chromium and drives the live studio: demo song render,
// playback, Keep Tone, loop, pads, FX presets, and the mounted EQ and recorder panels.
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const artifacts = path.join(root, 'test-results/landing-studio');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.wav': 'audio/wav', '.svg': 'image/svg+xml', '.json': 'application/json', '.wasm': 'application/wasm' };

(async () => {
  fs.mkdirSync(artifacts, { recursive: true });
  const server = http.createServer((request, response) => {
    const file = path.join(root, decodeURIComponent(new URL(request.url, 'http://x').pathname).replace(/\/$/, '/index.html'));
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(response);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, locale: process.env.LANDING_LOCALE || 'en-US' });
    page.on('pageerror', error => errors.push(error.message));
    // Fonts are blocked on purpose; any other failed request is a bug.
    page.on('requestfailed', request => { if (!/fonts\.g/.test(request.url())) errors.push(`request failed: ${request.url()}`); });
    page.on('console', message => { if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push(message.text()); });
    await page.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort());
    await page.goto(base);
    await page.waitForFunction(() => document.getElementById('studio').dataset.ready === 'true', null, { timeout: 30000 });
    const ready = await page.evaluate(() => globalThis.SEIBStudio.state());
    assert.deepStrictEqual(ready.lanes, ['vocals', 'drums', 'bass', 'other']);
    assert(ready.duration > 19 && ready.duration < 21, `Demo song is about 20 s, got ${ready.duration}`);
    assert.strictEqual(await page.locator('#st-lanes .st-lane').count(), 4);
    assert(await page.locator('#st-eq .peq').count() === 1, 'EQ panel mounted');
    assert(await page.locator('#st-rec .record-section').count() === 1, 'Recorder panel mounted');
    await page.screenshot({ path: path.join(artifacts, 'desktop-ready.png') });

    await page.click('#st-play');
    await page.waitForFunction(() => globalThis.SEIBStudio.state().playing && globalThis.SEIBStudio.state().position > .5, null, { timeout: 10000 });
    const playing = await page.evaluate(() => globalThis.SEIBStudio.state());
    assert(playing.tone, 'Keep Tone processor loaded');

    // Keep Tone and speed.
    await page.check('#st-keep-tone');
    await page.click('[data-rate="1.25"]');
    let state = await page.evaluate(() => globalThis.SEIBStudio.state());
    assert.strictEqual(state.rate, 1.25); assert.strictEqual(state.keepTone, true);
    assert.strictEqual(await page.textContent('#st-pitch'), '±0 st');

    // Drag a loop across the waveform; playback jumps into it.
    const box = await page.locator('#st-wave').boundingBox();
    await page.mouse.move(box.x + box.width * .25, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * .5, box.y + box.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(400);
    state = await page.evaluate(() => globalThis.SEIBStudio.state());
    assert(state.loop && state.loop.end > state.loop.start, 'Loop created');
    assert(state.position >= state.loop.start - .05 && state.position <= state.loop.end + .05, 'Playhead inside the loop');

    // Solo the drums, hit pads from the keyboard, switch banks.
    await page.click('.st-lane[data-stem="drums"] [data-act="solo"]');
    assert(await page.locator('.st-lane.silent').count() === 3, 'Solo silences the other three lanes');
    await page.click('body', { position: { x: 5, y: 5 } });
    await page.keyboard.press('z');
    await page.click('[data-bank="kit"]');
    await page.keyboard.press('b');

    // FX preset through the real Player Tools effects.
    await page.click('#tab-fx');
    await page.click('[data-preset="dub"]');
    const knobValues = await page.$$eval('#st-fx-knobs .ui-knob-value', nodes => nodes.map(node => node.textContent));
    assert(knobValues.some(value => value !== '0%'), 'Preset moved the knobs');
    await page.screenshot({ path: path.join(artifacts, 'desktop-fx.png') });
    await page.click('#tab-eq');
    await page.waitForTimeout(300);
    await page.locator('#studio').screenshot({ path: path.join(artifacts, 'desktop-eq.png') });
    await page.click('#tab-rec');
    await page.locator('#studio').screenshot({ path: path.join(artifacts, 'desktop-rec.png') });

    await page.click('#st-play');
    assert.strictEqual((await page.evaluate(() => globalThis.SEIBStudio.state())).playing, false);
    await page.screenshot({ path: path.join(artifacts, 'desktop-full.png'), fullPage: true });

    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    phone.on('pageerror', error => errors.push(`phone: ${error.message}`));
    await phone.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort());
    await phone.goto(base);
    await phone.waitForFunction(() => document.getElementById('studio').dataset.ready === 'true', null, { timeout: 30000 });
    const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert(overflow <= 0, `No horizontal scroll on phones (overflow ${overflow}px)`);
    await phone.screenshot({ path: path.join(artifacts, 'phone-full.png'), fullPage: true });

    assert.deepStrictEqual(errors, [], `Console errors:\n${errors.join('\n')}`);
    console.log(`Landing studio verification passed. Screenshots in ${path.relative(root, artifacts)}`);
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
