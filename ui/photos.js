'use strict';
// Catalogo foto: legge l'indice creato da photos.js e permette di filtrare per tipo, data, argomento,
// fotocamera, luogo. Non sposta né copia niente.
const $ = (id) => document.getElementById(id);
const api = window.foto;
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
const fmtSize = (b) => { if (!b) return '0 B'; const u = ['B', 'KB', 'MB', 'GB']; let i = 0; while (b >= 1024 && i < 3) { b /= 1024; i++; } return (i ? b.toFixed(b < 10 ? 1 : 0) : b) + ' ' + u[i]; };
const fmtN = (n) => n.toLocaleString('it-IT');
const fmtDate = (t) => { const d = new Date(t); return `${d.getUTCDate()} ${MESI[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const TIPO_ICON = { Foto: '📸', Screenshot: '🖥', WhatsApp: '💬', 'Scansioni e documenti': '📄', 'Grafica e loghi': '🎨', 'Immagini salvate': '🖼' };
const place = (g) => (g ? `${g.lat.toFixed(1)}, ${g.lon.toFixed(1)}` : null);

let all = [], byDup = new Map(), roots = [];
const F = { tipo: null, aicat: null, tag: null, year: null, month: null, topic: null, camera: null, place: null, special: null, q: '' };
let aiLabels = {};
const CAT_ICON = { 'Persone e famiglia': '👨‍👩‍👧', Bambini: '🧒', Animali: '🐾', 'Natura e paesaggi': '🏞', 'Viaggi e città': '🏛', 'Casa e interni': '🛋', Cibo: '🍝', 'Auto e mezzi': '🚗', 'Lavoro e cantiere': '🏗', 'Documenti e testo': '📄', 'Schermate e app': '📱', 'Disegni e grafica': '🎨', 'Eventi e feste': '🎉', 'Sport e tempo libero': '⚽', Oggetti: '📦', Altro: '✳' };
const expanded = {};
let view = [], shown = 0, selected = null;

// ---------- filtri ----------
const SPECIAL = {
  dup: { label: '♊ Doppioni', test: (p) => !!p.dup },
  cloud: { label: '☁ Solo nel cloud', test: (p) => p.cloud },
  uncertain: { label: '❔ Data incerta', test: (p) => p.dateFrom === 'file' },
  gps: { label: '📍 Con posizione', test: (p) => !!p.gps },
  people: { label: '👥 Con persone (IA)', test: (p) => !!(p.ai && p.ai.pers > 0) },
  noai: { label: '✨ Non ancora viste dall’IA', test: (p) => !p.cloud && !p.ai },
};
const year = (p) => new Date(p.date).getUTCFullYear();
const month = (p) => new Date(p.date).getUTCMonth();
const TESTS = {
  tipo: (p, v) => p.tipo === v,
  aicat: (p, v) => !!p.ai && p.ai.cat === v,
  tag: (p, v) => !!p.ai && p.ai.tag.includes(v),
  year: (p, v) => year(p) === v,
  month: (p, v) => month(p) === v,
  topic: (p, v) => p.topic === v,
  camera: (p, v) => p.camera === v,
  place: (p, v) => place(p.gps) === v,
  special: (p, v) => SPECIAL[v].test(p),
  q: (p, v) => (p._s || (p._s = [p.name, p.topic, p.camera, p.path, p.tipo, p.ai && p.ai.desc, p.ai && p.ai.cat, p.ai && p.ai.tag.join(' ')].join(' ').toLowerCase())).includes(v),
};
const matches = (p, skip) => Object.keys(TESTS).every((k) => k === skip || F[k] == null || F[k] === '' || TESTS[k](p, F[k]));
function counts(key, fn, skip = key) {
  const m = new Map();
  for (const p of all) { if (!matches(p, skip)) continue; const v = fn(p); if (v == null) continue; m.set(v, (m.get(v) || 0) + 1); }
  return m;
}
function setF(k, v) {
  F[k] = F[k] === v ? null : v;
  if (k === 'year') F.month = null;
  render();
}

function renderSide() {
  const side = $('side'); side.replaceChildren();
  const facet = (title, key, map, label = (v) => v, opts = {}) => {
    if (!map.size) return;
    const box = el('div', 'facet'); box.append(el('h4', null, title));
    let entries = [...map.entries()];
    entries.sort(opts.sort || ((a, b) => b[1] - a[1]));
    const lim = opts.limit && !expanded[key] ? opts.limit : Infinity;
    for (const [v, n] of entries.slice(0, lim)) {
      const row = el('div', 'fi' + (F[key] === v ? ' on' : '')); row.append(el('span', 'nm', label(v)), el('span', 'ct', fmtN(n)));
      row.title = label(v); row.onclick = () => setF(key, v); box.append(row);
      if (opts.children && F[key] === v) opts.children(box);
    }
    if (entries.length > lim) { const m = el('div', 'fi more', `Mostra tutti (${entries.length})`); m.onclick = () => { expanded[key] = true; renderSide(); }; box.append(m); }
    side.append(box);
  };
  facet('✨ Argomento (IA)', 'aicat', counts('aicat', (p) => p.ai && p.ai.cat), (v) => `${CAT_ICON[v] || '✳'}  ${v}`);
  const tg = new Map(); for (const p of all) if (p.ai && matches(p, 'tag')) for (const t of p.ai.tag) tg.set(t, (tg.get(t) || 0) + 1);
  facet('🏷 Tag', 'tag', tg, (v) => '#' + v, { limit: 16 });
  facet('Tipo', 'tipo', counts('tipo', (p) => p.tipo), (v) => `${TIPO_ICON[v] || '🖼'}  ${v}`);
  facet('Quando', 'year', counts('year', year, 'year'), String, {
    sort: (a, b) => b[0] - a[0],
    children: (box) => {
      const mm = counts('month', month, 'month');
      [...mm.entries()].sort((a, b) => a[0] - b[0]).forEach(([m, n]) => {
        const r = el('div', 'fi sub' + (F.month === m ? ' on' : '')); r.append(el('span', 'nm', MESI[m]), el('span', 'ct', fmtN(n)));
        r.onclick = (e) => { e.stopPropagation(); setF('month', m); }; box.append(r);
      });
    },
  });
  const sp = new Map(); for (const k of Object.keys(SPECIAL)) { let n = 0; for (const p of all) if (matches(p, 'special') && SPECIAL[k].test(p)) n++; if (n) sp.set(k, n); }
  facet('Da controllare', 'special', sp, (k) => SPECIAL[k].label, { sort: () => 0 });
  facet('Cartella', 'topic', counts('topic', (p) => p.topic), String, { limit: 14 });
  facet('Fotocamera', 'camera', counts('camera', (p) => p.camera), String, { limit: 8 });
  facet('Luoghi', 'place', counts('place', (p) => place(p.gps)), (v) => '📍 ' + v, { limit: 8 });
}

function renderChips() {
  const c = $('chips'); c.replaceChildren();
  const lab = { aicat: (v) => `${CAT_ICON[v] || '✳'} ${v}`, tag: (v) => '#' + v, tipo: (v) => v, year: String, month: (v) => MESI[v], topic: (v) => '📁 ' + v, camera: (v) => '📷 ' + v, place: (v) => '📍 ' + v, special: (v) => SPECIAL[v].label, q: (v) => `«${v}»` };
  let any = false;
  for (const k of Object.keys(lab)) {
    if (F[k] == null || F[k] === '') continue; any = true;
    const ch = el('span', 'chip', lab[k](F[k])); const x = el('b', null, '✕');
    x.onclick = () => { if (k === 'q') { $('q').value = ''; F.q = ''; render(); } else setF(k, F[k]); }; ch.append(x); c.append(ch);
  }
  if (any) { const cl = el('span', 'chip clear', 'Togli tutti i filtri'); cl.onclick = () => { for (const k in F) F[k] = k === 'q' ? '' : null; $('q').value = ''; render(); }; c.append(cl); }
}

// ---------- griglia (per mese, a blocchi mentre scorri) ----------
let io, thumbIO;
function render() {
  renderSide(); renderChips();
  view = all.filter((p) => matches(p)).sort((a, b) => b.date - a.date);
  const grid = $('grid'); grid.replaceChildren(); shown = 0; lastMonth = null; curTiles = null;
  $('empty').classList.add('hidden');
  if (!all.length) return;
  if (!view.length) { grid.append(el('p', 'muted', 'Nessuna immagine con questi filtri.')); return; }
  const s = el('div'); s.id = 'sentinel'; grid.append(s);
  io && io.disconnect();
  io = new IntersectionObserver((en) => { if (en.some((e) => e.isIntersecting)) more(); }, { root: $('content'), rootMargin: '800px' });
  io.observe(s);
  more();
  $('content').scrollTop = 0;
  $('status').textContent = `${fmtN(view.length)} immagini mostrate`;
}
let lastMonth = null, curTiles = null;
function more() {
  const grid = $('grid'), s = $('sentinel');
  const end = Math.min(view.length, shown + 240);
  for (; shown < end; shown++) {
    const p = view[shown], d = new Date(p.date), key = d.getUTCFullYear() * 12 + d.getUTCMonth();
    if (key !== lastMonth) {
      lastMonth = key;
      let n = 0; for (let j = shown; j < view.length; j++) { const dj = new Date(view[j].date); if (dj.getUTCFullYear() * 12 + dj.getUTCMonth() !== key) break; n++; }
      const h = el('div', 'month'); h.append(el('h2', null, `${MESI[d.getUTCMonth()]} ${d.getUTCFullYear()}`), el('span', null, `${fmtN(n)} immagini`));
      curTiles = el('div', 'tiles'); grid.insertBefore(h, s); grid.insertBefore(curTiles, s);
    }
    curTiles.append(tile(p));
  }
  if (shown >= view.length) io && io.disconnect();
}
function tile(p) {
  const t = el('div', 'tile' + (selected === p ? ' sel' : '')); t._p = p;
  const ph = el('div', 'ph'); const big = el('big', null, p.cloud ? '☁' : TIPO_ICON[p.tipo] || '🖼');
  ph.append(big, document.createTextNode(p.cloud ? 'Solo nel cloud' : p.name.split('.').pop().toUpperCase())); t.append(ph);
  const b = el('div', 'badges');
  if (p.dup) b.append(el('i', null, '♊'));
  if (p.gps) b.append(el('i', null, '📍'));
  if (p.dateFrom === 'file') b.append(el('i', null, '❔'));
  if (p.ai && p.ai.pers > 0) b.append(el('i', null, '👥'));
  t.append(b, el('div', 'cap', p.ai && p.ai.desc ? p.ai.desc : p.name));
  t.title = `${p.name}\n${fmtDate(p.date)} · ${p.tipo}${p.topic ? ' · ' + p.topic : ''}${p.ai ? '\n✨ ' + p.ai.desc : ''}`;
  t.onclick = () => select(p, t);
  t.ondblclick = () => api.open(p.path);
  if (!p.cloud) thumbObserver().observe(t);
  return t;
}
// miniature: poche alla volta, solo quando la casella è visibile
const cache = new Map(); let queue = [], active = 0;
function thumbObserver() {
  if (!thumbIO) thumbIO = new IntersectionObserver((en) => { for (const e of en) if (e.isIntersecting) { thumbIO.unobserve(e.target); queue.push(e.target); pump(); } }, { root: $('content'), rootMargin: '300px' });
  return thumbIO;
}
function pump() {
  while (active < 4 && queue.length) {
    const t = queue.shift(); if (!t.isConnected) continue;
    active++;
    loadThumb(t._p.path).then((src) => { if (src) { const img = el('img'); img.onload = () => img.classList.add('ok'); img.src = src; t.prepend(img); t.querySelector('.ph')?.remove(); } }).finally(() => { active--; pump(); });
  }
}
async function loadThumb(path, size = 220) {
  const k = size + '|' + path;
  if (cache.has(k)) return cache.get(k);
  let src = null; try { src = await api.thumb(path, size); } catch {}
  if (cache.size > 1500) cache.delete(cache.keys().next().value);
  cache.set(k, src); return src;
}

// ---------- scheda di dettaglio ----------
async function select(p, t) {
  selected = p;
  document.querySelectorAll('.tile.sel').forEach((x) => x.classList.remove('sel'));
  if (t) t.classList.add('sel');
  const d = $('detail'); d.classList.remove('hidden'); d.replaceChildren();
  const close = el('button', 'close', '✕'); close.onclick = () => { d.classList.add('hidden'); selected = null; document.querySelectorAll('.tile.sel').forEach((x) => x.classList.remove('sel')); };
  const hero = el('div', 'hero', p.cloud ? '☁ Solo nel cloud' : 'Carico…');
  d.append(close, hero, el('h3', null, p.name));
  const dl = el('dl');
  const row = (k, v, cls) => { if (v == null || v === '') return; dl.append(el('dt', null, k)); const dd = el('dd', cls, v); dl.append(dd); return dd; };
  row('Data', fmtDate(p.date) + (p.dateFrom === 'scatto' ? ' (data di scatto)' : p.dateFrom === 'nome' ? ' (dal nome del file)' : ' (data del file — incerta)'), p.dateFrom === 'file' ? 'warn' : '');
  if (p.ai) {
    row('Cosa si vede', '✨ ' + p.ai.desc, 'ai');
    row('Argomento', `${CAT_ICON[p.ai.cat] || ''} ${p.ai.cat}`);
    const tg = row('Tag', ' '); if (tg) { tg.textContent = ''; for (const t of p.ai.tag) { const c = el('span', 'tagchip', '#' + t); c.onclick = () => { F.tag = t; render(); }; tg.append(c); } }
    row('Persone', p.ai.pers ? String(p.ai.pers) : 'nessuna');
    row('Ambiente', p.ai.luogo && p.ai.luogo !== 'nessuno' ? p.ai.luogo : null);
  } else if (!p.cloud) row('IA', 'non ancora guardata', 'muted');
  row('Tipo', `${TIPO_ICON[p.tipo] || ''} ${p.tipo}`);
  row('Cartella', p.topic);
  row('Fotocamera', p.camera);
  row('Misure', p.w && p.h ? `${p.w} × ${p.h} px` : null);
  row('Peso', fmtSize(p.size));
  if (p.gps) row('Posizione', `${p.gps.lat}, ${p.gps.lon}`);
  row('Percorso', p.path);
  d.append(dl);
  const btns = el('div', 'btns');
  const bo = el('button', 'primary', 'Apri'); bo.onclick = () => api.open(p.path);
  const br = el('button', null, 'Mostra nella cartella'); br.onclick = () => api.reveal(p.path);
  btns.append(bo, br);
  if (p.gps) { const bm = el('button', null, '🗺 Apri sulla mappa'); bm.onclick = () => api.map(p.gps.lat, p.gps.lon); btns.append(bm); }
  d.append(btns);
  if (p.cloud) d.append(el('div', 'note', 'Questo file è solo su OneDrive: non lo apro da solo per non occupare spazio. Se lo apri tu, Windows lo scarica sul PC.'));
  if (p.dup) {
    const others = (byDup.get(p.dup) || []).filter((x) => x !== p);
    if (others.length) {
      const box = el('div', 'dups'); box.append(el('b', null, `♊ Uguale a ${others.length === 1 ? 'un altro file' : others.length + ' altri file'}:`));
      for (const o of others) { const r = el('div', null, o.path); r.onclick = () => select(o, [...document.querySelectorAll('.tile')].find((x) => x._p === o)); box.append(r); }
      box.append(el('div', 'muted', 'Non cancello niente: decidi tu quale tenere.'));
      box.lastChild.style.cursor = 'default'; box.lastChild.style.color = '';
      d.append(box);
    }
  }
  if (!p.cloud) { const src = await loadThumb(p.path, 640); if (selected === p) { hero.replaceChildren(); if (src) { const i = el('img'); i.src = src; hero.append(i); } else hero.textContent = 'Anteprima non disponibile'; } }
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { if (!$('rootsPop').classList.contains('hidden')) return closeRoots(); $('detail').querySelector('.close')?.click(); }
  if (!selected || e.target === $('q') || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  const i = view.indexOf(selected) + (e.key === 'ArrowRight' ? 1 : -1);
  if (i < 0 || i >= view.length) return;
  while (i >= shown && shown < view.length) more();
  const t = [...document.querySelectorAll('.tile')].find((x) => x._p === view[i]);
  select(view[i], t); t && t.scrollIntoView({ block: 'nearest' });
});

// ---------- dati e catalogazione ----------
function load(index) {
  all = index ? Object.values(index.byPath) : [];
  for (const p of all) { p.ai = aiLabels[p.path] || null; p._s = null; }
  byDup = new Map(); for (const p of all) if (p.dup) { if (!byDup.has(p.dup)) byDup.set(p.dup, []); byDup.get(p.dup).push(p); }
  const cloud = all.filter((p) => p.cloud).length, dups = all.filter((p) => p.dup).length;
  $('summary').textContent = all.length
    ? `${fmtN(all.length)} immagini · ${fmtN(cloud)} solo nel cloud · ${fmtN(dups)} doppioni · aggiornato il ${new Date(index.date).toLocaleString('it-IT', { dateStyle: 'medium', timeStyle: 'short' })}`
    : 'Catalogo non ancora creato';
  if (!all.length) return showEmpty();
  render();
}
function showEmpty() {
  $('grid').replaceChildren(); $('side').replaceChildren();
  const e = $('empty'); e.classList.remove('hidden'); e.replaceChildren();
  e.append(el('div', 'big', '🗂'), el('h2', null, 'Creiamo il catalogo delle tue foto'),
    el('p', 'muted', 'Leggo data di scatto, fotocamera, posizione e cartella di ogni immagine e le divido per tipo e per mese. Non sposto, non copio e non cancello niente. I file che sono solo su OneDrive non li scarico.'));
  const ul = el('ul'); for (const r of roots) ul.append(el('li', null, r)); e.append(el('p', 'muted', 'Cartelle che guarderò:'), ul, el('br'));
  const b = el('button', 'primary', 'Crea il catalogo'); b.onclick = scan; e.append(b);
}
async function scan() {
  const btn = $('btnScan'); btn.disabled = true; btn.textContent = 'Catalogo in corso…';
  const pr = $('progress'); pr.classList.remove('hidden'); pr.classList.add('indet');
  $('status').textContent = 'Cerco le immagini…';
  const r = await api.scan();
  pr.classList.add('hidden'); btn.disabled = false; btn.textContent = '↻ Aggiorna catalogo';
  if (r.error) { $('status').textContent = '⚠ ' + r.error; return; }
  const ix = await api.index(); roots = ix.roots; load(ix.index);
  $('status').textContent = `Fatto: ${fmtN(r.total)} immagini catalogate in ${r.secs} s.`;
}
api.onProgress((p) => {
  const pr = $('progress'), bar = pr.firstElementChild;
  if (p.phase === 'elenco') $('status').textContent = 'Cerco le immagini in ' + p.root + '…';
  else if (p.phase === 'metadati') { pr.classList.remove('indet'); bar.style.width = Math.round(p.done / p.total * 100) + '%'; $('status').textContent = `Leggo i metadati: ${fmtN(p.done)} di ${fmtN(p.total)}…`; }
  else if (p.phase === 'doppioni') { pr.classList.add('indet'); $('status').textContent = 'Cerco i doppioni…'; }
});
$('btnScan').onclick = scan;
let qt; $('q').addEventListener('input', () => { clearTimeout(qt); qt = setTimeout(() => { F.q = $('q').value.trim().toLowerCase(); if (all.length) render(); }, 180); });

// cartelle: tutte si possono togliere; in più si possono escludere singole sottocartelle.
// Le modifiche valgono al prossimo catalogo, che parte da solo quando chiudi il riquadro.
let excludes = [], rootsChanged = false;
function rootRow(text, btnLabel, onClick, cls) {
  const li = el('li', cls); li.append(el('span', null, text));
  const b = el('button', null, btnLabel); b.onclick = async (e) => { e.stopPropagation(); await onClick(); }; li.append(b);
  return li;
}
function applyRoots(r) {
  roots = r.roots; excludes = r.exclude || [];
  if (r.error) $('status').textContent = '⚠ ' + r.error;
  else rootsChanged = true;
  renderRoots();
}
function renderRoots() {
  const ul = $('rootsList'); ul.replaceChildren();
  if (!roots.length) ul.append(el('li', 'muted', 'Nessuna cartella: aggiungine almeno una.'));
  for (const r of roots) ul.append(rootRow('📁 ' + r, 'Togli', async () => applyRoots(await api.removeRoot(r))));
  if (excludes.length) {
    ul.append(el('li', 'sep', 'Sottocartelle escluse'));
    for (const x of excludes) ul.append(rootRow('🚫 ' + x, 'Includi di nuovo', async () => applyRoots(await api.unexclude(x)), 'ex'));
  }
  $('rootsHint').textContent = rootsChanged ? 'Quando chiudi questo riquadro aggiorno il catalogo con le nuove cartelle.' : '';
}
async function openRoots() { const r = await api.roots(); roots = r.roots; excludes = r.exclude; renderRoots(); $('rootsPop').classList.remove('hidden'); }
function closeRoots() {
  const p = $('rootsPop'); if (p.classList.contains('hidden')) return;
  p.classList.add('hidden');
  if (rootsChanged) { rootsChanged = false; scan(); }
}
$('btnRoots').onclick = () => ($('rootsPop').classList.contains('hidden') ? openRoots() : closeRoots());
$('btnAddRoot').onclick = async () => applyRoots(await api.addRoot());
$('btnExclude').onclick = async () => applyRoots(await api.excludeFolder());
$('btnRootsDone').onclick = closeRoots;
document.addEventListener('click', (e) => { const p = $('rootsPop'); if (!p.classList.contains('hidden') && !e.composedPath().includes(p) && e.target !== $('btnRoots')) closeRoots(); });

// ---------- l'IA locale guarda le foto ----------
const fmtEta = (s) => (s == null ? '' : s < 90 ? `${Math.max(1, Math.round(s))} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1).replace('.', ',')} ore`);
let aiRunning = false, aiLastReload = 0;
async function reloadLabels() {
  aiLabels = await api.aiLabels();
  let changed = 0; for (const p of all) { const a = aiLabels[p.path] || null; if (a !== p.ai && (!a || !p.ai || a.k !== p.ai.k || a.desc !== p.ai.desc)) changed++; p.ai = a; p._s = null; }
  if (changed && all.length) { const st = $('content').scrollTop; renderSide(); renderChips(); if (F.aicat || F.tag || F.q || F.special) render(); else $('content').scrollTop = st; }
}
function showAI(s) {
  const b = $('btnAI'), info = $('aiInfo'), bar = $('aiBar');
  aiRunning = s.running;
  b.textContent = s.running ? '⏸ Pausa' : (s.todo === 0 ? '✨ IA: tutto fatto' : '✨ Organizza con IA');
  b.classList.toggle('running', s.running);
  bar.classList.toggle('hidden', !s.running);
  if (s.running && s.total) bar.firstElementChild.style.width = Math.round(s.done / s.total * 100) + '%';
  if (s.error) info.textContent = '⚠ ' + s.error;
  else if (s.running) info.textContent = s.total ? `✨ ${fmtN(s.done)} / ${fmtN(s.total)}${s.eta ? ' · ancora ~' + fmtEta(s.eta) : ''}` : '✨ Preparo il modello…';
  else if (s.todo != null) info.textContent = s.todo ? `${fmtN(s.todo)} da guardare` : '';
  else info.textContent = '';
  info.title = s.model ? `Modello locale: ${s.model} (sul tuo PC, niente esce in rete)` : 'Usa un modello con la vista di Ollama, sul tuo PC';
}
$('btnAI').onclick = async () => {
  if (aiRunning) { await api.aiStop(); $('aiInfo').textContent = 'Mi fermo dopo questa foto…'; return; }
  const r = await api.aiStart();
  if (r && r.error) { $('aiInfo').textContent = '⚠ ' + r.error; return; }
  showAI({ running: true, done: 0, total: 0 });
};
api.onAI((s) => {
  showAI(s);
  if (!s.running || s.done - aiLastReload >= 20) { aiLastReload = s.running ? s.done : 0; reloadLabels(); if (!s.running) api.aiStatus().then(showAI); }
});

(async () => {
  const ix = await api.index(); roots = ix.roots;
  try { aiLabels = await api.aiLabels(); } catch {}
  load(ix.index);
  api.aiStatus().then(showAI).catch(() => {});
  if (ix.scanning) $('status').textContent = 'Catalogo in corso… riapri tra poco.';
})();
