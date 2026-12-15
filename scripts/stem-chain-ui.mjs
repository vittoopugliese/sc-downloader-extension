import { CATEGORIES, DEVICE_TYPES, MAX_DEVICES, createDevice, deviceColor, legacyChain } from './stem-device-chain.mjs';
import { createKnob } from './ui-knob.mjs';
import { mountDeviceChart } from './stem-device-charts.mjs';

// The device chain of the master ('master') or of one channel, shown in the FXs window like
// Ableton's device view: devices left to right in processing order. Every device shows a
// chart of what it does (scripts/stem-device-charts.mjs) that can be dragged to edit it. Drag a device by its header to move it;
// each one can be switched off, duplicated or removed, and "+" adds any device of the
// library (DEVICE_TYPES). The editor only edits data through the playlist
// (`setTrackChain`), so undo, saving and playback follow on their own.
//
// host: element to fill. channelName(track) and channelColor(track) label the strip.
// Each type shows its icon from the extension's icon set (DEVICE_TYPES[type].icon).
// onEditEq(key, deviceId) opens the EQ editor on an EQ device. onAutomate(key, type, param, value)
// creates an automation clip. meter(key, deviceId) returns a device's meter (see DEVICE_TYPES).
// onLive(key) runs while a control is dragged (audition buses follow). action(key, deviceId,
// name, on) runs a device's momentary action (Echo's freeze); frozen(key, deviceId) tells.
export function mountChainEditor({ host, playlist, t, contextMenu, channelName, channelColor, onEditEq, onAutomate, meter, action, frozen, onLive, onToggle }) {
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const iconButton = (name, title, action, className = '') => {
    const button = element('button', `chain-icon ${className}`.trim()); button.type = 'button';
    button.append(globalThis.SCIcons.create(name)); button.dataset.scdlTooltip = title; button.setAttribute('aria-label', title);
    button.onclick = event => { event.stopPropagation(); action(event); };
    return button;
  };
  const strip = element('section', 'chain-strip');
  strip.setAttribute('aria-label', t('Effect chain', 'Cadena de efectos')); strip.hidden = true;
  const head = element('header', 'chain-head');
  const swatch = element('span', 'chain-swatch'), title = element('h3', 'chain-title'), flow = element('span', 'chain-flow');
  const add = element('button', 'chain-add-main'); add.type = 'button';
  add.append(globalThis.SCIcons.create('add'), element('span', '', t('Add device', 'Agregar dispositivo')));
  // The whole chain: presets, bypass and clear, as the master rack had.
  const textButton = (className, text, tip, run) => {
    const button = element('button', `chain-tool ${className}`, text); button.type = 'button'; button.dataset.scdlTooltip = tip;
    button.onclick = event => { event.stopPropagation(); run(event); };
    return button;
  };
  const presets = textButton('chain-presets', t('Presets', 'Presets'), t('Replace the chain with a preset of the Player Tools effects', 'Reemplazar la cadena por un preset de los efectos de Player Tools'), event => presetMenu(event));
  const bypass = textButton('chain-bypass', t('Bypass', 'Omitir'), t('Turn every device off, or back on', 'Apagar todos los dispositivos, o volver a encenderlos'), () => bypassAll());
  bypass.prepend(globalThis.SCIcons.create('bypass'));
  const clear = textButton('chain-clear', t('Clear', 'Vaciar'), t('Remove every device', 'Quitar todos los dispositivos'), () => save([]));
  head.append(swatch, title, flow, presets, bypass, clear, add);
  const list = element('div', 'chain-list'); list.setAttribute('role', 'list');
  const empty = element('p', 'chain-empty', t('No devices yet. Add an EQ, a limiter or an effect: audio runs through them left to right.',
    'Todavía no hay dispositivos. Agregá un EQ, un limiter o un efecto: el audio pasa por ellos de izquierda a derecha.'));
  strip.append(head, list);
  host.append(strip);

  let key = null, shape = '', knobs = new Map(), charts = new Map(), dragging = null, frame = 0, visible = true;
  // Paint each card once, then pause offscreen meters and LFO animation.
  const offscreen = new WeakSet();
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) offscreen.delete(entry.target);
      else offscreen.add(entry.target);
    }
  });
  const typeIcon = type => { const icon = globalThis.SCIcons.create(DEVICE_TYPES[type].icon); icon.classList.add('chain-type-icon'); return icon; };
  const MASTER = { name: 'Master', master: true };
  const track = () => key && (key === 'master' ? MASTER : playlist.track(key));
  const chain = () => playlist.trackChain(key);
  const label = type => t(DEVICE_TYPES[type].label, { Echo: 'Eco', Limiter: 'Limiter', Saturation: 'Saturación' }[DEVICE_TYPES[type].label] || DEVICE_TYPES[type].label);
  const paramLabel = item => t(item.label, PARAM_ES[item.label] || item.label);

  function save(next, options) { playlist.setTrackChain(key, next, options); if (options?.live) onLive?.(key); }
  function editDevice(id, change, options) {
    const next = chain(), device = next.find(item => item.id === id);
    if (!device) return;
    change(device); save(next, options);
    // Live changes skip the full playlist render. Keep just this chart and
    // its changed controls current, including both axes of a single gesture.
    if (options?.live) showDevice(device);
  }
  function showDevice(device) {
    const view = charts.get(device.id), controls = knobs.get(device.id);
    DEVICE_TYPES[device.type].params.forEach(({ key }, index) => {
      if (view?.params[key] !== device.params[key]) controls?.[index]?.show(device.params);
    });
    if (view) view.params = device.params;
  }
  function insert(type, at = chain().length) {
    const next = chain();
    if (next.length >= MAX_DEVICES) return;
    next.splice(at, 0, createDevice(type)); save(next);
  }
  function duplicate(id) {
    const next = chain(), index = next.findIndex(item => item.id === id);
    if (index < 0 || next.length >= MAX_DEVICES) return;
    next.splice(index + 1, 0, { ...structuredClone(next[index]), id: crypto.randomUUID() }); save(next);
  }
  function remove(id) { save(chain().filter(item => item.id !== id)); }
  function move(id, to) {
    const next = chain(), from = next.findIndex(item => item.id === id);
    if (from < 0) return;
    const [device] = next.splice(from, 1);
    next.splice(Math.max(0, Math.min(next.length, to > from ? to - 1 : to)), 0, device); save(next);
  }
  // Presets of the Player Tools effects become devices, in the engine's order.
  function presetMenu(event) {
    const names = Object.keys(globalThis.SCTempoEffects?.PRESETS || {});
    contextMenu(event, names.map(name => ({ label: t(name[0].toUpperCase() + name.slice(1), PRESET_ES[name] || name), icon: 'fx',
      action: () => save(legacyChain(globalThis.SCTempoEffects.PRESETS[name], null)) })));
  }
  // Off when any is on; otherwise all back on.
  function bypassAll() {
    const next = chain(), on = next.some(device => device.on);
    for (const device of next) device.on = !on;
    save(next);
  }
  // The library, by family, each with its icon and accent.
  function addMenu(event, at) {
    const items = [];
    for (const [category, info] of Object.entries(CATEGORIES)) {
      const types = Object.entries(DEVICE_TYPES).filter(([, spec]) => spec.category === category);
      if (!types.length) continue;
      items.push({ heading: t(info.label, CATEGORY_ES[info.label] || info.label) });
      for (const [type, spec] of types) items.push({ label: label(type), icon: spec.icon, disabled: chain().length >= MAX_DEVICES, action: () => insert(type, at) });
    }
    contextMenu(event, items);
  }
  add.onclick = event => addMenu(event);

  function knobFor(device, item) {
    const id = device.id, spec = DEVICE_TYPES[device.type];
    const unit = item.unit === undefined ? '' : item.unit;
    const format = value => item.key === 'ratio' ? `${value}:1` : `${Number.isInteger(value) ? value : value.toFixed(item.step < .1 ? 2 : 1)}${unit === ':1' ? '' : unit}`;
    const set = options => value => editDevice(id, current => { current.params[item.key] = value; }, options);
    const knob = createKnob({ label: `${label(device.type)} · ${paramLabel(item)}`, short: paramLabel(item), min: item.min, max: item.max, step: item.step,
      coarse: item.step * 10, value: device.params[item.key], reset: item.default, log: !!item.log, size: 'sm', format,
      hint: t('drag vertically · Shift for fine adjustment · double-click resets', 'arrastrá en vertical · Shift para ajuste fino · doble clic restablece'),
      onInput: set({ live: true }), onCommit: set() });
    knob.wrap.classList.add('chain-knob');
    // The scheduler targets Mix on the first enabled instance of each effect.
    if (spec.fx && item.key === 'mix' && onAutomate) knob.dial.addEventListener('contextmenu', event => {
      event.preventDefault(); event.stopPropagation();
      const target = chain().find(entry => entry.on && entry.type === device.type);
      contextMenu(event, [{ label: t('Create automation clip', 'Crear clip de automatización'), icon: 'waveform',
        disabled: target?.id !== id, action: () => onAutomate(key, device.type, spec.fx, target.params.mix) }]);
    });
    return knob;
  }
  function controlFor(device, item) {
    if (item.toggle) {
      const button = element('button', 'chain-toggle', paramLabel(item)); button.type = 'button';
      button.setAttribute('aria-pressed', String(!!device.params[item.key]));
      button.onclick = () => editDevice(device.id, current => { current.params[item.key] = !current.params[item.key]; });
      return { node: button, show: params => button.setAttribute('aria-pressed', String(!!params[item.key])) };
    }
    if (item.options) {
      const wrap = element('label', 'chain-select'), select = element('select');
      wrap.append(element('span', '', paramLabel(item)), select);
      for (const option of item.options()) { const name = option[0].toUpperCase() + option.slice(1); select.add(new Option(name, option)); }
      select.value = device.params[item.key];
      select.onchange = () => editDevice(device.id, current => { current.params[item.key] = select.value; });
      return { node: wrap, show: params => { select.value = params[item.key]; } };
    }
    const knob = knobFor(device, item);
    return { node: knob.wrap, show: params => knob.show(params[item.key]) };
  }
  // EQ devices show their curve in the chart; it is edited in the EQ window.
  function eqEdit(device) {
    const edit = element('button', 'chain-eq-edit', t('Edit curve', 'Editar curva')); edit.type = 'button';
    edit.onclick = () => onEditEq?.(key, device.id);
    return edit;
  }
  // A momentary button, e.g. Echo's Hold to Freeze: on while pressed.
  function actionButton(device, item) {
    const button = element('button', 'chain-action', t(item.label, ACTION_ES[item.label] || item.label)); button.type = 'button';
    button.setAttribute('aria-pressed', 'false');
    const set = on => {
      const done = action?.(key, device.id, item.key, on) || false;
      button.setAttribute('aria-pressed', String(on && done));
    };
    button.onpointerdown = event => { if (event.button) return; event.preventDefault(); event.stopPropagation(); button.setPointerCapture(event.pointerId); set(true); };
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']) button.addEventListener(type, () => { if (button.getAttribute('aria-pressed') === 'true') set(false); });
    button.onkeydown = event => { if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) { event.preventDefault(); event.stopPropagation(); set(true); } };
    button.onkeyup = event => { if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); set(false); } };
    button.dataset.scdlTooltip = t('Hold: the repeats loop while pressed (the device must be sounding)', 'Mantené: las repeticiones se repiten mientras lo apretás (el dispositivo tiene que estar sonando)');
    return button;
  }
  function card(device, index) {
    const spec = DEVICE_TYPES[device.type], item = element('article', 'chain-device');
    item.setAttribute('role', 'listitem'); item.dataset.device = device.id; item.dataset.type = device.type;
    item.style.setProperty('--device-color', deviceColor(device.type));
    item.classList.toggle('is-off', !device.on);
    const header = element('div', 'chain-device-head'); header.draggable = true;
    header.dataset.scdlTooltip = t('Drag to reorder · Alt + ←/→ moves it · right-click for options', 'Arrastrá para reordenar · Alt + ←/→ lo mueve · clic derecho para opciones');
    header.tabIndex = 0;
    const power = element('button', 'chain-power'); power.type = 'button';
    power.append(globalThis.SCIcons.create('bypass'));
    power.setAttribute('aria-pressed', String(device.on)); power.setAttribute('aria-label', `${t(device.on ? 'Turn off' : 'Turn on', device.on ? 'Apagar' : 'Encender')} ${label(device.type)}`);
    power.dataset.scdlTooltip = power.getAttribute('aria-label');
    power.onclick = event => { event.stopPropagation(); editDevice(device.id, current => { current.on = !current.on; }); };
    const name = element('span', 'chain-device-name');
    name.append(typeIcon(device.type), element('span', '', label(device.type)));
    const order = element('span', 'chain-order', String(index + 1));
    header.append(power, name, order,
      iconButton('copy', t('Duplicate', 'Duplicar'), () => duplicate(device.id)),
      iconButton('trash', t('Remove', 'Quitar'), () => remove(device.id), 'is-danger'));
    const menu = event => contextMenu(event, [
      { label: t('Move left', 'Mover a la izquierda'), icon: 'left', disabled: index === 0, action: () => move(device.id, index - 1) },
      { label: t('Move right', 'Mover a la derecha'), icon: 'right', disabled: index === chain().length - 1, action: () => move(device.id, index + 2) },
      { label: t('Insert device before…', 'Insertar dispositivo antes…'), icon: 'add', action: () => addMenu(event, index) },
      { label: t('Duplicate', 'Duplicar'), icon: 'copy', action: () => duplicate(device.id) },
      '-',
      { label: t('Remove', 'Quitar'), icon: 'trash', danger: true, action: () => remove(device.id) },
    ]);
    header.oncontextmenu = menu;
    header.onkeydown = event => {
      if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault(); event.stopPropagation();
        move(device.id, event.key === 'ArrowLeft' ? index - 1 : index + 2);
        requestAnimationFrame(() => list.querySelector(`[data-device="${device.id}"] .chain-device-head`)?.focus());
      } else if (event.key === 'Delete') { event.preventDefault(); event.stopPropagation(); remove(device.id); }
    };
    header.ondragstart = event => {
      dragging = device.id; item.classList.add('is-dragging');
      event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('application/x-seib-device', device.id);
    };
    header.ondragend = () => { dragging = null; item.classList.remove('is-dragging'); clearDrop(); };
    const body = element('div', 'chain-device-body'), grid = element('div', 'chain-controls');
    const controls = [];
    // Its chart, above the controls: what the settings do, and a place to drag them.
    if (spec.chart) {
      const view = { params: device.params };
      view.display = mountDeviceChart(spec.chart, { host: body, t, specs: spec.params,
        read: () => meter?.(key, device.id) ?? null, settings: () => view.params,
        state: spec.actions ? () => ({ frozen: frozen?.(key, device.id) || false }) : null,
        onEdit: (values, options) => editDevice(device.id, current => Object.assign(current.params, values), options),
        onOpen: () => onEditEq?.(key, device.id) });
      if (view.display) charts.set(device.id, view);
    }
    if (device.type === 'eq') grid.append(eqEdit(device));
    else if (spec.params.some(param => param.group)) {
      // Titled sections in order (Fruity Limiter's LOUDNESS, ENVELOPE…), two per row.
      grid.classList.add('is-grouped');
      const rows = new Map();
      for (const param of spec.params) {
        if (!rows.has(param.group)) {
          const section = element('div', 'chain-group'), row = element('div', 'chain-group-row');
          section.append(element('span', 'chain-group-title', param.group), row); grid.append(section); rows.set(param.group, row);
        }
        const control = controlFor(device, param); controls.push(control); rows.get(param.group).append(control.node);
      }
    } else for (const param of spec.params) { const control = controlFor(device, param); controls.push(control); grid.append(control.node); }
    for (const item of spec.actions || []) grid.append(actionButton(device, item));
    body.append(grid);
    knobs.set(device.id, controls);
    item.append(header, body);
    return item;
  }
  function clearDrop() { for (const node of list.querySelectorAll('.drop-before,.drop-after')) node.classList.remove('drop-before', 'drop-after'); }
  // Where a dragged device lands: before the first card whose middle is right of the pointer.
  function dropIndex(event) {
    const cards = [...list.querySelectorAll('.chain-device')];
    const index = cards.findIndex(node => { const box = node.getBoundingClientRect(); return event.clientX < box.left + box.width / 2; });
    return index < 0 ? cards.length : index;
  }
  list.addEventListener('dragover', event => {
    if (!dragging) return;
    event.preventDefault(); event.dataTransfer.dropEffect = 'move';
    clearDrop();
    const cards = [...list.querySelectorAll('.chain-device')], index = dropIndex(event);
    if (cards[index]) cards[index].classList.add('drop-before'); else cards.at(-1)?.classList.add('drop-after');
  });
  list.addEventListener('dragleave', event => { if (!list.contains(event.relatedTarget)) clearDrop(); });
  list.addEventListener('drop', event => {
    if (!dragging) return;
    event.preventDefault(); const id = dragging; dragging = null; clearDrop(); move(id, dropIndex(event));
  });

  function render() {
    const current = track();
    if (!current) { api.close(); return; }
    const devices = chain();
    const nextShape = JSON.stringify([key, current.name, devices.map(device => [device.id, device.type, device.on])]);
    swatch.style.background = channelColor?.(current) || '#ff9955';
    title.textContent = `${channelName(current)} · ${t('Effect chain', 'Cadena de efectos')}`;
    // Signal flow at a glance: the icons of the devices that are on.
    const on = devices.filter(device => device.on);
    flow.replaceChildren(...on.flatMap((device, index) => [...(index ? [element('span', 'chain-flow-arrow', '›')] : []), typeIcon(device.type)]));
    if (devices.length && !on.length) flow.textContent = t('all off', 'todo apagado');
    add.disabled = devices.length >= MAX_DEVICES; bypass.disabled = clear.disabled = !devices.length;
    bypass.setAttribute('aria-pressed', String(devices.length > 0 && !devices.some(device => device.on)));
    if (nextShape !== shape) {
      observer.disconnect();
      shape = nextShape; knobs = new Map(); charts = new Map();
      const plus = element('button', 'chain-add-slot'); plus.type = 'button';
      plus.append(globalThis.SCIcons.create('add')); plus.dataset.scdlTooltip = t('Add device', 'Agregar dispositivo'); plus.setAttribute('aria-label', plus.dataset.scdlTooltip);
      plus.onclick = event => addMenu(event); plus.disabled = devices.length >= MAX_DEVICES;
      list.replaceChildren(...devices.map(card), ...(devices.length ? [] : [empty]), plus);
    } else devices.forEach(showDevice);
    watchMeters();
  }
  // Charts draw only while the chain is on screen.
  function watchMeters() {
    cancelAnimationFrame(frame);
    if (strip.hidden || !visible || !charts.size) return;
    const tick = () => {
      for (const view of charts.values()) {
        if (offscreen.has(view.display.element)) continue;
        view.display.tick();
        if (!view.observed) { observer.observe(view.display.element); view.observed = true; }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }
  const api = {
    element: strip,
    open(next) {
      if (next !== 'master' && !playlist.track(next)) return;
      if (key !== next) shape = '';
      key = next; strip.hidden = false; render(); onToggle?.(key);
    },
    toggle(next) { if (!strip.hidden && key === next) api.close(); else api.open(next); },
    close() { const was = key; strip.hidden = true; key = null; shape = ''; cancelAnimationFrame(frame); if (was) onToggle?.(null); },
    // The playlist changed (edit, undo, project load).
    sync() { if (!strip.hidden) render(); },
    // The window holding the editor was shown or hidden.
    setVisible(value) { visible = value; watchMeters(); },
    channel: () => (strip.hidden ? null : key),
    dispose() { cancelAnimationFrame(frame); observer.disconnect(); strip.remove(); },
  };
  return api;
}

// Fruity Limiter's names (Gain, Sat, Ceil, Att, Rel, Sustain, Thres…) stay as in FL Studio.
const PARAM_ES = { Mix: 'Mezcla', Size: 'Tamaño', Decay: 'Caída', 'Pre-delay': 'Pre-delay', Tone: 'Tono', Room: 'Sala', Time: 'Tiempo',
  Feedback: 'Realim.', Rate: 'Vel.', Depth: 'Prof.', Drive: 'Drive', Bits: 'Bits', Downsample: 'Downsample', Limit: 'Limitar' };
const ACTION_ES = { 'Hold to Freeze': 'Mantené para congelar' };
const PRESET_ES = { subtle: 'Sutil', studio: 'Estudio', wide: 'Amplio', dub: 'Dub' };
const CATEGORY_ES = { EQ: 'EQ', Dynamics: 'Dinámica', Drive: 'Distorsión', Space: 'Espacio', Modulation: 'Modulación' };
