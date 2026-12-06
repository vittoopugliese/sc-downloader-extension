// Requests window: a list of orders or ideas kept inside SEIB. It is a tool window like
// the channel rack (F2), and the list lives in this browser's localStorage, shared by
// every open Stem Extractor tab.
import { pluginShell } from './stem-channel-rack.mjs';
import { createButton } from './ui-button.mjs';

const KEY = 'seib.requests';
const MAX_ITEMS = 500, MAX_TEXT = 500;

function load() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY));
    return Array.isArray(list) ? list.filter(item => item && typeof item.id === 'string' && typeof item.text === 'string')
      .map(item => ({ id: item.id, text: item.text.slice(0, MAX_TEXT), done: item.done === true, created: Number(item.created) || Date.now() })) : [];
  } catch { return []; }
}

export function mountRequests({ container, t, locale = 'en' }) {
  const shell = pluginShell({ container, id: 'stem-requests', title: t('Requests', 'Pedidos'), icon: 'window-requests', className: 'stem-requests' });
  let items = load(), filter = 'all';
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(items)); } catch { /* storage blocked or full */ } };
  const date = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  const form = document.createElement('form'); form.className = 'req-form';
  const input = document.createElement('input');
  input.className = 'req-input'; input.maxLength = MAX_TEXT; input.autocomplete = 'off';
  input.placeholder = t('New request… (Enter to save)', 'Nuevo pedido… (Enter para guardar)');
  input.setAttribute('aria-label', t('New request', 'Nuevo pedido'));
  const add = createButton({ icon: 'add', title: t('Save request', 'Guardar pedido'), variant: 'accent', className: 'req-add' });
  add.type = 'submit';
  form.append(input, add);

  const bar = document.createElement('div'); bar.className = 'req-bar';
  const filters = document.createElement('div'); filters.className = 'req-filters'; filters.setAttribute('role', 'group');
  filters.setAttribute('aria-label', t('Show', 'Mostrar'));
  const filterButtons = [['all', t('All', 'Todos')], ['open', t('Pending', 'Pendientes')], ['done', t('Done', 'Hechos')]].map(([value, label]) => {
    const control = createButton({ label, variant: 'ghost', className: 'req-filter', onClick: () => { filter = value; render(); } });
    control.dataset.filter = value; filters.append(control); return control;
  });
  const count = document.createElement('span'); count.className = 'req-count'; count.setAttribute('aria-live', 'polite');
  const clearDone = createButton({ icon: 'trash', label: t('Clear done', 'Borrar hechos'), variant: 'ghost', className: 'req-clear',
    onClick: () => { items = items.filter(item => !item.done); save(); render(); } });
  bar.append(filters, count, clearDone);

  const list = document.createElement('ul'); list.className = 'req-list';
  const empty = document.createElement('p'); empty.className = 'req-empty';
  shell.body.append(form, bar, empty, list);

  form.addEventListener('submit', event => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || items.length >= MAX_ITEMS) return;
    items.unshift({ id: globalThis.crypto.randomUUID(), text, done: false, created: Date.now() });
    input.value = ''; save(); render();
  });

  function row(item) {
    const li = document.createElement('li'); li.className = 'req-item'; li.dataset.id = item.id;
    li.classList.toggle('is-done', item.done);
    const check = document.createElement('input'); check.type = 'checkbox'; check.className = 'req-check'; check.checked = item.done;
    check.setAttribute('aria-label', t('Done', 'Hecho'));
    check.onchange = () => { item.done = check.checked; save(); render(); };
    const text = document.createElement('input'); text.className = 'req-text'; text.value = item.text; text.maxLength = MAX_TEXT;
    text.setAttribute('aria-label', t('Request', 'Pedido'));
    text.onchange = () => {
      const value = text.value.trim();
      if (value) item.text = value; else items = items.filter(other => other !== item);
      save(); render();
    };
    text.onkeydown = event => { if (event.key === 'Enter') text.blur(); else if (event.key === 'Escape') { text.value = item.text; text.blur(); } };
    const when = document.createElement('time'); when.className = 'req-date';
    when.dateTime = new Date(item.created).toISOString(); when.textContent = date.format(item.created);
    const remove = createButton({ icon: 'trash', title: t('Delete request', 'Eliminar pedido'), variant: 'ghost', className: 'req-remove',
      onClick: () => { items = items.filter(other => other !== item); save(); render(); } });
    li.append(check, text, when, remove);
    return li;
  }

  function render() {
    const open = items.filter(item => !item.done).length, done = items.length - open;
    for (const control of filterButtons) control.setAttribute('aria-pressed', String(control.dataset.filter === filter));
    const shown = items.filter(item => filter === 'all' || (filter === 'done') === item.done);
    list.replaceChildren(...shown.map(row));
    count.textContent = t(`${open} pending · ${done} done`, `${open} pendientes · ${done} hechos`);
    clearDone.disabled = !done;
    empty.hidden = shown.length > 0;
    empty.textContent = items.length ? t('Nothing here.', 'Nada por acá.') : t('No requests yet. Write one above and press Enter.', 'Todavía no hay pedidos. Escribí uno arriba y apretá Enter.');
  }

  // Another Stem Extractor tab changed the list.
  addEventListener('storage', event => { if (event.key === KEY) { items = load(); render(); } });
  render();
  return { ...shell, open() { shell.open(); input.focus({ preventScroll: true }); } };
}
