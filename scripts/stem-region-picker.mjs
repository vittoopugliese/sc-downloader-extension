// The whole file as a waveform with one draggable region, for choosing what to import or
// separate from a long song. Drag inside the region to move it, its edges to resize it,
// or anywhere else to draw a new one; arrows nudge it (Shift: 1 s steps). The region is
// at most `maxSeconds` long. Peaks are computed once per width, so a 20-minute song
// stays light.
const format = seconds => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;

export function mountRegionPicker({ host, buffer, maxSeconds, start = 0, end = Math.min(buffer.duration, maxSeconds), label = 'Region', onChange }) {
  const wrap = document.createElement('div'); wrap.className = 'region-picker';
  const canvas = document.createElement('canvas'); canvas.className = 'region-canvas';
  canvas.tabIndex = 0; canvas.setAttribute('role', 'slider'); canvas.setAttribute('aria-label', label);
  const readout = document.createElement('div'); readout.className = 'region-readout';
  wrap.append(canvas, readout); host.replaceChildren(wrap);
  const duration = buffer.duration;
  let region = { start, end }, peaks = null, peakWidth = 0, drag = null, playhead = null;
  const clampRegion = (a, b) => {
    let from = Math.max(0, Math.min(duration, Math.min(a, b))), to = Math.max(0, Math.min(duration, Math.max(a, b)));
    if (to - from > maxSeconds) { if (b >= a) from = to - maxSeconds; else to = from + maxSeconds; }
    return { start: from, end: to };
  };
  function computePeaks(width) {
    if (peaks && peakWidth === width) return;
    peakWidth = width; peaks = new Float32Array(width * 2);
    const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, index) => buffer.getChannelData(index));
    const step = buffer.length / width;
    for (let x = 0; x < width; x++) {
      let low = 0, high = 0;
      const from = Math.floor(x * step), to = Math.min(buffer.length, Math.floor((x + 1) * step));
      // Long buckets are sampled: about 400 reads per pixel is plenty for a peak overview.
      const stride = Math.max(1, Math.floor((to - from) / 400));
      for (const data of channels) for (let i = from; i < to; i += stride) { const v = data[i]; if (v < low) low = v; if (v > high) high = v; }
      peaks[x * 2] = low; peaks[x * 2 + 1] = high;
    }
  }
  function draw() {
    const width = Math.max(1, Math.round(canvas.clientWidth)), height = Math.max(1, Math.round(canvas.clientHeight)), scale = Math.min(2, devicePixelRatio || 1);
    if (canvas.width !== width * scale || canvas.height !== height * scale) { canvas.width = width * scale; canvas.height = height * scale; }
    computePeaks(width);
    const g = canvas.getContext('2d'); g.setTransform(scale, 0, 0, scale, 0, 0); g.clearRect(0, 0, width, height);
    const a = region.start / duration * width, b = region.end / duration * width, middle = height / 2;
    g.fillStyle = '#ff8a4c22'; g.fillRect(a, 0, b - a, height);
    for (let x = 0; x < width; x++) {
      const inside = x >= a && x <= b;
      g.fillStyle = inside ? '#ffb27f' : '#6d665f';
      const top = middle - peaks[x * 2 + 1] * middle * .95, bottom = middle - peaks[x * 2] * middle * .95;
      g.fillRect(x, top, 1, Math.max(1, bottom - top));
    }
    g.fillStyle = '#ff8a4c'; g.fillRect(a - 1, 0, 2, height); g.fillRect(b - 1, 0, 2, height);
    if (playhead !== null) { g.fillStyle = '#fff'; g.fillRect(playhead / duration * width, 0, 1, height); }
    // Minute ticks along the bottom.
    g.fillStyle = '#ffffff33';
    for (let minute = 60; minute < duration; minute += 60) g.fillRect(minute / duration * width, height - 6, 1, 6);
    readout.textContent = `${format(region.start)} → ${format(region.end)} · ${(region.end - region.start).toFixed(2)} s / ${format(duration)}`;
    canvas.setAttribute('aria-valuetext', readout.textContent);
  }
  function set(next, notify = true) {
    region = clampRegion(next.start, next.end); draw();
    if (notify) onChange?.({ ...region });
  }
  const timeAt = event => Math.max(0, Math.min(duration, (event.clientX - canvas.getBoundingClientRect().left) / canvas.clientWidth * duration));
  canvas.onpointerdown = event => {
    if (event.button !== 0) return;
    event.preventDefault(); canvas.focus(); canvas.setPointerCapture(event.pointerId);
    const at = timeAt(event), edge = 6 / canvas.clientWidth * duration;
    const kind = Math.abs(at - region.start) < edge ? 'start' : Math.abs(at - region.end) < edge ? 'end' : at > region.start && at < region.end ? 'move' : 'new';
    drag = { kind, at, region: { ...region } };
    if (kind === 'new') set({ start: at, end: at });
  };
  canvas.onpointermove = event => {
    const at = timeAt(event);
    if (!drag) {
      const edge = 6 / canvas.clientWidth * duration;
      canvas.style.cursor = Math.abs(at - region.start) < edge || Math.abs(at - region.end) < edge ? 'ew-resize' : at > region.start && at < region.end ? 'grab' : 'crosshair';
      return;
    }
    const { kind, region: before } = drag;
    if (kind === 'move') {
      const length = before.end - before.start, from = Math.max(0, Math.min(duration - length, before.start + at - drag.at));
      set({ start: from, end: from + length });
    } else if (kind === 'start') set({ start: Math.min(at, before.end), end: before.end });
    else if (kind === 'end') set({ start: before.start, end: Math.max(at, before.start) });
    else set({ start: drag.at, end: at });
  };
  canvas.onpointerup = canvas.onpointercancel = () => { drag = null; };
  canvas.onkeydown = event => {
    const step = event.shiftKey ? 1 : .1, length = region.end - region.start;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const from = Math.max(0, Math.min(duration - length, region.start + (event.key === 'ArrowLeft' ? -step : step)));
      set({ start: from, end: from + length });
    }
  };
  const resize = new ResizeObserver(() => draw()); resize.observe(canvas);
  draw();
  return {
    set: (start, end) => set({ start, end }, false),
    region: () => ({ ...region }),
    setPlayhead(seconds) { playhead = seconds; draw(); },
    dispose() { resize.disconnect(); wrap.remove(); },
  };
}
