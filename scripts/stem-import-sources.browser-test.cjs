// "Empty project from a YouTube loop" (opens YouTube with the panel request, no download)
// and the region picker of "Empty project from imported audio" on a long song.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');

function wav(seconds, sampleRate = 8000) {
  const frames = seconds * sampleRate, bytes = Buffer.alloc(44 + frames * 2);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(36 + frames * 2, 4); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(sampleRate, 24); bytes.writeUInt32LE(sampleRate * 2, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(frames * 2, 40);
  // A tone whose level rises minute by minute, so the waveform shows the song's shape.
  for (let i = 0; i < frames; i++) bytes.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 220 * i / sampleRate) * 3000 * (1 + Math.floor(i / sampleRate / 60))), 44 + i * 2);
  return bytes;
}

(async () => {
  const root = path.resolve(__dirname, '..');
  const server = http.createServer((req, res) => {
    const file = path.join(root, new URL(req.url, 'http://localhost').pathname);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.setHeader('Content-Type', /\.m?js$/.test(file) ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.png') ? 'image/png' : 'text/html');
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'en-US' });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      globalThis.openedTabs = [];
      globalThis.chrome = { runtime: { sendMessage: async () => ({ success: false }) }, tabs: { create: async ({ url }) => { openedTabs.push(url); return { id: 1 }; } } };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/stems.html`);
    await page.locator('#stem-presets:not(:disabled)').click();
    await page.getByRole('option', { name: /Empty project from a YouTube loop/ }).or(page.locator('#stem-presets-menu .row-menu-row', { hasText: 'Empty project from a YouTube loop' }).locator('button').first()).first().click();
    const dialog = page.locator('#youtube-dialog');
    await dialog.waitFor();
    const open = dialog.getByRole('button', { name: 'Open on YouTube' });
    assert.equal(await open.isDisabled(), true, 'Nothing to open yet');
    await page.locator('#youtube-url').fill('vimeo.com/42');
    assert.match(await dialog.locator('.youtube-error').textContent(), /YouTube video link/);
    await page.locator('#youtube-url').fill('https://youtu.be/dQw4w9WgXcQ?t=1m30s');
    assert.equal(await page.locator('#youtube-start').inputValue(), '1:30', 'The link start fills the start field');
    assert.equal(await dialog.locator('.youtube-preview').isVisible(), true);
    const artifacts = path.join(root, 'test-results'); fs.mkdirSync(artifacts, { recursive: true });
    await dialog.screenshot({ path: path.join(artifacts, 'youtube-import.png') });
    await open.click();
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(await page.evaluate(() => openedTabs), ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90s#seib-stems']);

    // A 3.5-minute song: its whole waveform, a region drawn on it, then imported.
    await page.locator('#audio-file').setInputFiles({ name: 'long-song.wav', mimeType: 'audio/wav', buffer: wav(210) });
    await page.locator('#import-dialog[open]').waitFor();
    const canvas = page.locator('#import-wave canvas');
    await canvas.waitFor();
    assert.equal(await page.locator('#import-end').inputValue(), '120', 'The default region is the first 2 minutes');
    const box = await canvas.boundingBox();
    const x = seconds => box.x + box.width * seconds / 210, y = box.y + box.height / 2;
    // Outside the region a drag draws a new one; inside it, the region moves.
    await page.mouse.move(x(150), y); await page.mouse.down(); await page.mouse.move(x(180), y, { steps: 5 }); await page.mouse.up();
    await page.mouse.move(x(165), y); await page.mouse.down(); await page.mouse.move(x(75), y, { steps: 5 }); await page.mouse.up();
    const start = Number(await page.locator('#import-start').inputValue()), end = Number(await page.locator('#import-end').inputValue());
    assert.ok(Math.abs(start - 60) < 1.5 && Math.abs(end - 90) < 1.5, `Drawn region ${start}–${end}`);
    // Dragging past two minutes keeps the region at the limit.
    await page.mouse.move(x(200), y); await page.mouse.down(); await page.mouse.move(x(5), y, { steps: 5 }); await page.mouse.up();
    const longest = Number(await page.locator('#import-end').inputValue()) - Number(await page.locator('#import-start').inputValue());
    assert.ok(Math.abs(longest - 120) < .01, `A region is at most 2 minutes: ${longest}`);
    await page.locator('#import-start').fill('60'); await page.locator('#import-end').fill('90');
    await page.locator('#import-preview').click();
    assert.equal(await page.locator('#import-preview').getAttribute('aria-pressed'), 'true', 'The region can be heard before importing');
    await page.locator('#import-preview').click();
    await page.locator('#import-dialog').screenshot({ path: path.join(artifacts, 'import-region.png') });
    await page.locator('#import-confirm').click();
    await page.locator('#extract-dialog[open]').waitFor();
    assert.match(await page.locator('#track').getAttribute('data-range'), /A 60(\.00)? s → B 90(\.00)? s/);
    assert.deepEqual(errors, []);
    console.log('YouTube import dialog and long-song region import passed.');
  } finally { await browser?.close(); server.close(); }
})().catch(error => { console.error(error); process.exit(1); });
