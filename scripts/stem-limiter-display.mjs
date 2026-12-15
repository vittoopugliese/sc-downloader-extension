// The Limiter device's display, modelled on Fruity Limiter's. Time scrolls right to left.
// - Top band: the signal around a centre line (input grey, output white), with the
//   threshold (orange, dashed) and the ceiling (green) as lines above and below it.
// - Bottom band: the gain, a mint area whose top is 0 dB; gain reduction cuts dark notches
//   down into it.
// The chart edits the device: drag the threshold or ceiling line, drag the signal up or down
// for gain, and drag the gain band down for more ratio or sideways for release. Shift drags
// finely; a double click resets what is under the pointer.
//
// read() returns { reduction, input, output } in dB, or null when nothing runs. settings()
// returns the device params; specs lists the type's params (ranges and defaults).
// onEdit(values, { live }) previews a gesture and commits it once on release.
const TOP = 6, BOTTOM = -60, REDUCTION_RANGE = 24, SILENT = -100;
const COLORS = { background: '#353d42', band: '#2b3236', centre: '#9d83db', input: '#8b969c', output: '#f1f5f6',
  mint: '#d3eedd', mintEdge: '#86d777', notch: '#2b3236', threshold: '#ffb347', ceiling: '#86d777', text: '#9aa7ad' };

export function mountLimiterDisplay({ host, read, settings, specs, onEdit, t }) {
  const wrap = document.createElement('div'); wrap.className = 'limiter-display';
  const canvas = document.createElement('canvas');
  canvas.tabIndex = -1;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', t('Limiter display: drag the lines for threshold and ceiling, the signal for gain, and the gain band for ratio and release',
    'Pantalla del limiter: arrastrá las líneas para umbral y techo, la señal para ganancia y la banda de ganancia para ratio y release'));
  canvas.dataset.scdlTooltip = t('Drag: lines = Thres / Ceil · signal = Gain · lower band ↕ Ratio, ↔ Rel · Shift fine · double-click resets',
    'Arrastrá: líneas = Thres / Ceil · señal = Gain · banda inferior ↕ Ratio, ↔ Rel · Shift fino · doble clic restablece');
  wrap.append(canvas); host.append(wrap);
  const context = canvas.getContext('2d');
  const spec = key => specs.find(item => item.key === key);
  let columns = 0, input = null, output = null, reduction = null, index = 0, width = 0, height = 0, ratio = 1;
  let hover = null, drag = null;

  // Geometry, in CSS pixels.
  const split = () => Math.round(height * .46);
  const centre = () => split() / 2;
  const half = () => split() / 2 - 3;
  const offset = db => Math.max(0, Math.min(1, (Math.max(BOTTOM, Math.min(TOP, db)) - BOTTOM) / (TOP - BOTTOM))) * half();
  const gainTop = () => split() + 4;
  const notch = db => Math.min(1, Math.max(0, -db) / REDUCTION_RANGE) * (height - gainTop() - 2);

  function resize() {
    // The canvas is positioned out of flow, so the box's size never depends on it.
    const nextRatio = Math.min(2, globalThis.devicePixelRatio || 1);
    const nextWidth = Math.max(60, wrap.clientWidth), nextHeight = Math.max(40, wrap.clientHeight);
    if (nextWidth === width && nextHeight === height && nextRatio === ratio) return;
    width = nextWidth; height = nextHeight; ratio = nextRatio;
    canvas.width = width * ratio; canvas.height = height * ratio;
    canvas.style.width = `${width}px`; canvas.style.height = `${height}px`;
    // One column per pixel; the newest history is kept when the width changes.
    const keep = (buffer, fill) => {
      const next = new Float32Array(width).fill(fill);
      if (buffer) for (let x = 1; x <= Math.min(width, columns); x++) next[width - x] = buffer[(index - x + columns) % columns];
      return next;
    };
    input = keep(input, SILENT); output = keep(output, SILENT); reduction = keep(reduction, 0);
    columns = width; index = 0;
  }
  const at = (buffer, x) => buffer[(index + x) % columns];

  function signal(buffer, color) {
    const middle = centre();
    context.beginPath();
    for (let x = 0; x < columns; x++) { const size = offset(at(buffer, x)); context.moveTo(x + .5, middle - size); context.lineTo(x + .5, middle + size); }
    context.strokeStyle = color; context.lineWidth = 1; context.stroke();
  }
  function level(db, color, dashed, active) {
    const middle = centre(), size = offset(db);
    context.save(); context.setLineDash(dashed ? [4, 3] : []);
    context.strokeStyle = color; context.lineWidth = active ? 2 : 1; context.globalAlpha = active ? 1 : .85;
    for (const y of [middle - size, middle + size]) { context.beginPath(); context.moveTo(0, Math.round(y) + .5); context.lineTo(width, Math.round(y) + .5); context.stroke(); }
    context.restore();
  }
  function handle(label, color, left) {
    // Opposite corners double as handles, even when both lines coincide.
    context.font = '700 10px ui-monospace, monospace';
    context.textAlign = left ? 'left' : 'right';
    context.fillStyle = '#141b20';
    context.fillRect(left ? 0 : width - 78, 0, 78, 14);
    context.fillStyle = color;
    context.fillText(label, left ? 4 : width - 4, 11);
  }
  function draw() {
    const params = settings() || {};
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.font = '600 8px ui-monospace, monospace'; context.textBaseline = 'alphabetic';
    context.fillStyle = COLORS.background; context.fillRect(0, 0, width, split());
    context.fillStyle = COLORS.band; context.fillRect(0, split(), width, height - split());
    context.strokeStyle = COLORS.centre; context.lineWidth = 1;
    context.beginPath(); context.moveTo(0, Math.round(centre()) + .5); context.lineTo(width, Math.round(centre()) + .5); context.stroke();
    signal(input, COLORS.input);
    signal(output, COLORS.output);
    const hasCeiling = params.limit && Number.isFinite(params.ceiling);
    if (Number.isFinite(params.threshold)) level(params.threshold, COLORS.threshold, true, hover === 'threshold' || drag?.key === 'threshold');
    if (hasCeiling) level(params.ceiling, COLORS.ceiling, false, hover === 'ceiling' || drag?.key === 'ceiling');
    if (Number.isFinite(params.threshold)) handle(`THRES ${params.threshold.toFixed(1)}`, COLORS.threshold, true);
    if (hasCeiling) handle(`CEIL ${params.ceiling.toFixed(1)}`, COLORS.ceiling, false);
    // Gain: mint from 0 dB down, notched by the reduction.
    const top = gainTop();
    context.fillStyle = COLORS.mint;
    context.beginPath(); context.moveTo(0, height);
    for (let x = 0; x < columns; x++) context.lineTo(x, top + notch(at(reduction, x)));
    context.lineTo(columns, height); context.closePath(); context.fill();
    context.strokeStyle = COLORS.mintEdge; context.lineWidth = 1;
    context.beginPath(); context.moveTo(0, top + .5); context.lineTo(width, top + .5); context.stroke();
    const editingBand = hover === 'band' || drag?.key === 'ratio' || drag?.key === 'release' || drag?.key === 'band';
    if (editingBand) { context.fillStyle = 'rgba(255, 255, 255, .06)'; context.fillRect(0, split(), width, height - split()); }
    const now = at(reduction, columns - 1);
    context.fillStyle = COLORS.mint; context.fillRect(width - 91, height - 16, 91, 16);
    context.fillStyle = '#2f5a3c'; context.textAlign = 'right'; context.font = '700 9px ui-monospace, monospace';
    const detail = drag?.key === 'release' ? `REL ${Math.round(params.release)} ms` : drag?.key === 'ratio' || editingBand ? `RATIO ${Number(params.ratio).toFixed(1)}:1` : `GR ${now.toFixed(1)} dB`;
    context.fillText(detail, width - 4, height - 5);
    if (drag?.key === 'input' || hover === 'input') { context.textAlign = 'left'; context.fillText(`GAIN ${Number(params.input).toFixed(1)} dB`, 4, height - 5); }
  }

  // What the pointer would edit at (x, y).
  function target({ x, y }) {
    const params = settings() || {};
    if (y >= split()) return 'band';
    if (y <= 14 && x < 78) return 'threshold';
    if (y <= 14 && params.limit && x > width - 78) return 'ceiling';
    // The nearest line within 5 px; elsewhere the signal itself (gain).
    const distance = Math.abs(y - centre());
    const lines = [['threshold', params.threshold], ...(params.limit ? [['ceiling', params.ceiling]] : [])]
      .map(([key, db]) => [key, Math.abs(distance - offset(db))]).filter(([, gap]) => gap <= 5).sort((a, b) => a[1] - b[1]);
    return lines[0]?.[0] || 'input';
  }
  const clampValue = (key, value) => {
    const item = spec(key);
    const stepped = Math.round(Math.max(item.min, Math.min(item.max, value)) / item.step) * item.step;
    return Number(stepped.toFixed(4));
  };
  function local(event) {
    const box = canvas.getBoundingClientRect();
    return { x: (event.clientX - box.left) * width / box.width, y: (event.clientY - box.top) * height / box.height };
  }
  const CURSORS = { threshold: 'ns-resize', ceiling: 'ns-resize', input: 'ns-resize', band: 'move' };

  canvas.addEventListener('pointermove', event => {
    const point = local(event);
    if (!drag) { hover = target(point); canvas.style.cursor = CURSORS[hover]; return; }
    if (drag.id !== event.pointerId) return;
    const fine = event.shiftKey ? .25 : 1, dx = point.x - drag.x, dy = point.y - drag.y;
    let key = drag.key, value;
    if (key === 'band') {
      // The first clear direction decides: up and down is ratio, sideways is release.
      if (Math.hypot(dx, dy) < 4) return;
      key = drag.key = Math.abs(dx) > Math.abs(dy) ? 'release' : 'ratio';
    }
    // Relative to the grabbed side. Crossing the centre must not reverse the drag.
    if (key === 'threshold' || key === 'ceiling') {
      // The labels offer more travel than the lines, especially for Ceil's 12 dB range.
      const scale = drag.handle ? (spec(key).max - spec(key).min) / height : (TOP - BOTTOM) / half();
      value = drag.start[key] + (drag.y < centre() ? -dy : dy) * scale * fine;
    }
    else if (key === 'input') value = drag.start.input - dy * .25 * fine;
    else if (key === 'ratio') value = drag.start.ratio + dy * .12 * fine;
    else value = drag.start.release * 2 ** (dx * fine / 70);
    value = clampValue(key, value);
    if (value === drag.value && key === drag.applied) return;
    drag.value = value; drag.applied = key;
    onEdit({ [key]: value }, { live: true });
  });
  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag || !event.isPrimary) return;
    event.preventDefault(); event.stopPropagation();
    resize();
    canvas.setPointerCapture(event.pointerId); canvas.focus({ preventScroll: true });
    const point = local(event);
    const handle = point.y <= 14 && (point.x < 78 || point.x > width - 78);
    drag = { id: event.pointerId, key: target(point), handle, ...point, start: { ...settings() }, value: null, applied: null };
  });
  const finish = event => {
    if (drag?.id !== event.pointerId) return;
    const { applied, value } = drag; drag = null;
    hover = null;
    if (applied && value !== null) onEdit({ [applied]: value });
  };
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', finish);
  canvas.addEventListener('lostpointercapture', finish);
  canvas.addEventListener('pointerleave', () => { if (!drag) hover = null; });
  canvas.addEventListener('dblclick', event => {
    const kind = target(local(event)), keys = kind === 'band' ? ['ratio', 'release'] : [kind];
    onEdit(Object.fromEntries(keys.map(key => [key, spec(key).default])));
  });
  // The device header drags the device; the chart must not start that.
  canvas.addEventListener('dragstart', event => event.preventDefault());

  return {
    element: wrap,
    tick() {
      if (!wrap.isConnected) return;
      resize();
      const value = read();
      input[index] = value ? value.input : SILENT; output[index] = value ? value.output : SILENT;
      reduction[index] = value ? Math.min(0, value.reduction) : 0;
      index = (index + 1) % columns;
      draw();
    },
    dispose() { wrap.remove(); },
  };
}
