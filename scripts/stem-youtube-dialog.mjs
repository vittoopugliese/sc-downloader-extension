import { createButton } from './ui-button.mjs';

// "Empty project from YouTube URL": paste a link, and the video opens on YouTube with the
// Player Tools panel already open. There the user marks A–B on the live waveform and
// presses Stems; SEIB records that part while it plays (no file is downloaded: YouTube
// offers none, and fetching its streams is off limits) and opens it here, ready to
// separate. Up to 2 minutes, like every separation.

// The video ID of any usual YouTube link, or null. Also accepts a bare 11-character ID.
export function youtubeVideoId(value) {
  const text = String(value || '').trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(text)) return text;
  let url;
  try { url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`); } catch { return null; }
  const host = url.hostname.replace(/^(www\.|m\.|music\.)/, '');
  let id = null;
  if (host === 'youtu.be') id = url.pathname.split('/')[1];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (url.pathname === '/watch') id = url.searchParams.get('v');
    else id = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/?#]+)/)?.[1] || null;
  }
  return /^[A-Za-z0-9_-]{11}$/.test(id || '') ? id : null;
}

// Seconds from a link's `t`/`start` (90, 90s, 1m30s, 1:30), or 0.
export function youtubeStart(value) {
  let raw = '';
  try { const url = new URL(/^[a-z]+:\/\//i.test(value) ? value : `https://${value}`); raw = url.searchParams.get('t') || url.searchParams.get('start') || ''; } catch { return 0; }
  return parseTime(raw);
}
function parseTime(raw) {
  const text = String(raw || '').trim();
  if (!text) return 0;
  if (/^\d+(?:\.\d+)?s?$/.test(text)) return Math.floor(parseFloat(text));
  const clock = text.match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})$/);
  if (clock) return (Number(clock[1]) || 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
  const units = text.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  return units ? (Number(units[1]) || 0) * 3600 + (Number(units[2]) || 0) * 60 + (Number(units[3]) || 0) : 0;
}

export function mountYouTubeDialog({ t, open }) {
  const dialog = document.createElement('dialog');
  dialog.id = 'youtube-dialog'; dialog.className = 'extract-dialog youtube-dialog';
  dialog.setAttribute('aria-labelledby', 'youtube-title');
  const head = document.createElement('header'); head.className = 'extract-head';
  const heading = document.createElement('div');
  const title = document.createElement('h3'); title.id = 'youtube-title'; title.textContent = t('Import from YouTube', 'Importar desde YouTube');
  const subtitle = document.createElement('p'); subtitle.className = 'extract-source';
  subtitle.textContent = t('Empty project from a YouTube loop', 'Proyecto vacío desde un loop de YouTube');
  heading.append(title, subtitle);
  const close = createButton({ icon: 'close', title: t('Close', 'Cerrar'), variant: 'ghost', className: 'extract-close' });
  head.append(heading, close);

  const form = document.createElement('form'); form.className = 'extract-body youtube-form'; form.noValidate = true;
  const urlLabel = document.createElement('label'); urlLabel.className = 'youtube-field';
  const urlCaption = document.createElement('span'); urlCaption.textContent = t('YouTube URL', 'URL de YouTube');
  const url = document.createElement('input'); url.type = 'url'; url.id = 'youtube-url'; url.required = true; url.autocomplete = 'off'; url.spellcheck = false;
  url.placeholder = 'https://youtube.com/watch?v=…';
  urlLabel.append(urlCaption, url);
  const startLabel = document.createElement('label'); startLabel.className = 'youtube-field youtube-start';
  const startCaption = document.createElement('span'); startCaption.textContent = t('Start at (optional)', 'Empezar en (opcional)');
  const start = document.createElement('input'); start.id = 'youtube-start'; start.placeholder = '1:30'; start.autocomplete = 'off'; start.inputMode = 'numeric';
  startLabel.append(startCaption, start);
  const preview = document.createElement('div'); preview.className = 'youtube-preview'; preview.hidden = true;
  const thumb = document.createElement('img'); thumb.alt = ''; thumb.referrerPolicy = 'no-referrer'; thumb.width = 120; thumb.height = 68;
  const previewText = document.createElement('span');
  preview.append(thumb, previewText);
  const steps = document.createElement('ol'); steps.className = 'youtube-steps';
  for (const [en, es] of [
    ['The video opens on YouTube with Player Tools open.', 'El video se abre en YouTube con Player Tools abierto.'],
    ['Play it and mark the loop: A and B on the waveform (up to 2 minutes).', 'Reproducilo y marcá el loop: A y B en la waveform (hasta 2 minutos).'],
    ['Press Stems. The loop is recorded while it plays and opens here as a new project, ready to separate.', 'Tocá Stems. El loop se graba mientras suena y se abre acá como proyecto nuevo, listo para separar.'],
  ]) { const step = document.createElement('li'); step.textContent = t(en, es); steps.append(step); }
  const note = document.createElement('p'); note.className = 'extract-note';
  note.textContent = t('Nothing is downloaded: SEIB records what plays, at its original speed and without effects. Use music you own or have permission to use.',
    'No se descarga nada: SEIB graba lo que suena, a su velocidad original y sin efectos. Usá música propia o con permiso.');
  const error = document.createElement('p'); error.className = 'youtube-error'; error.setAttribute('role', 'alert');
  form.append(urlLabel, startLabel, preview, steps, note, error);

  const footer = document.createElement('footer'); footer.className = 'extract-actions';
  const cancel = createButton({ label: t('Cancel', 'Cancelar'), variant: 'neutral' });
  const submit = createButton({ icon: 'youtube', label: t('Open on YouTube', 'Abrir en YouTube'), variant: 'accent' }); submit.type = 'submit';
  submit.setAttribute('form', 'youtube-form'); form.id = 'youtube-form';
  const spacer = document.createElement('span'); spacer.className = 'extract-spacer';
  footer.append(spacer, cancel, submit);
  dialog.append(head, form, footer);
  document.body.append(dialog);
  dialog.addEventListener('keydown', event => event.stopPropagation());

  function render() {
    const id = youtubeVideoId(url.value);
    preview.hidden = !id; submit.disabled = !id;
    if (id) {
      if (preview.dataset.id !== id) { preview.dataset.id = id; thumb.src = `https://i.ytimg.com/vi/${id}/mqdefault.jpg`; }
      previewText.textContent = `youtube.com/watch?v=${id}`;
    }
    error.textContent = url.value.trim() && !id ? t('That does not look like a YouTube video link.', 'Eso no parece un link de un video de YouTube.') : '';
  }
  url.addEventListener('input', () => {
    render();
    const from = youtubeStart(url.value);
    if (from && !start.value) start.value = `${Math.floor(from / 60)}:${String(from % 60).padStart(2, '0')}`;
  });
  thumb.onerror = () => { thumb.removeAttribute('src'); };
  form.onsubmit = async event => {
    event.preventDefault();
    const id = youtubeVideoId(url.value);
    if (!id) { render(); url.focus(); return; }
    const seconds = parseTime(start.value);
    const target = `https://www.youtube.com/watch?v=${id}${seconds ? `&t=${seconds}s` : ''}#seib-stems`;
    submit.disabled = true;
    try { await open(target); dialog.close(); }
    catch (cause) { console.error('[YouTube import]', cause); error.textContent = t('Could not open YouTube.', 'No se pudo abrir YouTube.'); }
    finally { submit.disabled = !youtubeVideoId(url.value); }
  };
  cancel.onclick = () => dialog.close();
  close.onclick = () => dialog.close();
  return {
    open(initial = '') {
      url.value = initial; start.value = ''; render();
      if (!dialog.open) dialog.showModal();
      url.focus();
    },
    close: () => dialog.close(),
  };
}
