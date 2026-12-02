'use strict';
// RoboDust overlay: robot + base sul desktop vero. Tutto il resto dello schermo lascia passare i clic.
const $ = (id) => document.getElementById(id);
const api = window.robo;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const fmtSize = (b) => { if (!b) return '0 B'; const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; } return (i ? b.toFixed(b < 10 ? 1 : 0) : b) + ' ' + u[i]; };
const pick = (a) => a[Math.floor(Math.random() * a.length)];

const R = 38;                       // raggio del robot (px)
const SPEED = 300;                  // px/s
const TURN = Math.PI * 2.2;         // rad/s
const DW = 150, DH = 200;           // misure della base
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const state = { x: 0, y: 0, a: -Math.PI / 2, busy: false, ai: null, stats: { files: 0, space: 0 }, dockCount: 0, panelView: 'home',
  dockPos: null, zones: [], showZones: true, trail: [], battery: 100, icons: {}, dust: [] };
const robotEl = $('robot'), dockEl = $('dock'), bubble = $('bubble'), panel = $('panel'), view = $('view');

// ---------- clic: la finestra riceve il mouse solo sopra robot / base / pannello ----------
let interactive = false;
let dragging = false;
let lastXY = [-1, -1];
function hoverAt(x, y) {
  lastXY = [x, y];
  if (dragging) return;   // mentre trascini la base la finestra resta "cliccabile"
  const on = x >= 0 && !!(document.elementFromPoint(x, y) || document.body).closest('.hit');
  if (on !== interactive) { interactive = on; api.setInteractive(on); }
}
// dopo che qualcosa ha forzato «non cliccabile», ricontrolla subito cosa c'è sotto il cursore
function recheckHover() { setTimeout(() => hoverAt(lastXY[0], lastXY[1]), 30); }
window.addEventListener('mousemove', (e) => hoverAt(e.clientX, e.clientY));
api.onCursor(hoverAt);   // arriva anche quando la finestra non riceve il mouse
// Su alcuni PC Windows smette di consegnare la PRESSIONE del tasto alla finestra (arriva solo il
// rilascio) finché non si apre un menu: per questo serviva «tasto destro e poi sinistro».
// Se arriva un rilascio senza la sua pressione sopra robot/base/pannello, il clic lo facciamo noi.
const pressed = new Set();
document.addEventListener('pointerdown', (e) => pressed.add(e.button), true);
document.addEventListener('pointerup', (e) => {
  if (pressed.delete(e.button)) return;          // clic normale: ci pensa il browser
  const t = document.elementFromPoint(e.clientX, e.clientY);
  if (!t || !t.closest('.hit')) return;
  if (e.button === 0) t.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, clientX: e.clientX, clientY: e.clientY, button: 0 }));
  else if (e.button === 2) api.showMenu();
}, true);
document.addEventListener('mouseleave', () => { if (interactive) { interactive = false; api.setInteractive(false); } });

// ---------- posizioni ----------
function dockXY() {
  const W = innerWidth, H = innerHeight;
  if (state.dockPos) return { x: clamp(state.dockPos.fx * W, 0, W - DW), y: clamp(state.dockPos.fy * H, 0, H - DH) };
  return { x: W - DW - 24, y: H - DH - 6 };
}
function layout() {
  const p = dockXY();
  dockEl.style.left = p.x + 'px'; dockEl.style.top = p.y + 'px';
  placePanel();
}
// il pannello si apre accanto alla base, sopra o sotto a seconda di dove sta
function placePanel() {
  if (panel.classList.contains('hidden')) return;
  const W = innerWidth, H = innerHeight, pw = 350;
  if (state.panelPos) {   // spostato a mano: resta dove l'hai messo, indipendente dalla base
    const ph = Math.min(panel.offsetHeight || 300, H - 16);
    panel.style.right = 'auto'; panel.style.bottom = 'auto';
    const top = clamp(state.panelPos.fy * H, 8, Math.max(8, H - ph - 8));
    panel.style.left = clamp(state.panelPos.fx * W, 8, W - pw - 8) + 'px';
    panel.style.top = top + 'px'; panel.style.maxHeight = (H - top - 8) + 'px';
    return;
  }
  const r = dockEl.getBoundingClientRect();
  panel.style.right = 'auto';
  panel.style.left = clamp(r.right - pw, 8, W - pw - 8) + 'px';
  if (r.top + r.height / 2 > H / 2) {
    panel.style.top = 'auto'; panel.style.bottom = (H - r.top + 10) + 'px'; panel.style.maxHeight = Math.max(200, r.top - 20) + 'px';
  } else {
    panel.style.bottom = 'auto'; panel.style.top = (r.bottom + 10) + 'px'; panel.style.maxHeight = Math.max(200, H - r.bottom - 20) + 'px';
  }
}
// il robot si parcheggia sulla pedana, con il muso verso la torre
function parkPoint() { const r = dockEl.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.bottom - R - 2 }; }
function drawRobot() {
  robotEl.style.transform = `translate(${state.x - R}px, ${state.y - R}px) rotate(${state.a}rad)`;
  placeBubble();
  if (state.busy) {
    const t = state.trail, l = t[t.length - 1];
    const d = l ? Math.hypot(l.x - state.x, l.y - state.y) : 99;
    if (d >= 15) { t.push({ x: Math.round(state.x), y: Math.round(state.y) }); if (t.length > 4000) t.splice(0, 1000); state.battery = Math.max(12, state.battery - d * 0.0025); }
  }
  if (mapOn()) drawMapRobot();
}

// ---------- movimento ----------
function anim(dur, step) {
  return new Promise((res) => {
    const t0 = performance.now();
    const f = (t) => { const k = Math.min(1, (t - t0) / dur); step(k); if (k < 1) requestAnimationFrame(f); else res(); };
    requestAnimationFrame(f);
  });
}
const ease = (k) => (k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
async function turnTo(target) {
  let d = target - state.a;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  if (Math.abs(d) < .02) return;
  const a0 = state.a;
  await anim(Math.abs(d) / TURN * 1000, (k) => { state.a = a0 + d * ease(k); drawRobot(); });
}
async function driveTo(x, y) {
  const dx = x - state.x, dy = y - state.y, dist = Math.hypot(dx, dy);
  if (dist < 2) return;
  await turnTo(Math.atan2(dy, dx));
  const x0 = state.x, y0 = state.y;
  // piccolo "serpeggio" come un vero aspirapolvere
  await anim(dist / SPEED * 1000 + 150, (k) => {
    const e = ease(k);
    state.x = x0 + dx * e; state.y = y0 + dy * e; drawRobot();
  });
}
async function goHome() {
  const p = parkPoint();
  // si avvicina da davanti alla pedana e ci sale dritto
  const ay = Math.min(innerHeight - R, p.y + 70);
  if (ay - p.y > 20) { await driveTo(p.x, ay); await turnTo(-Math.PI / 2); }
  await driveTo(p.x, p.y);
  await turnTo(-Math.PI / 2);
}
function setMood(m) { if (m === 'sleep' && typeof play !== 'undefined' && play) return; robotEl.classList.remove('sleep', 'happy', 'sad', 'working'); if (m) robotEl.classList.add(...m.split(' ')); }
function wiggle() { robotEl.classList.remove('wiggle'); void robotEl.offsetWidth; robotEl.classList.add('wiggle'); }

// ---------- fumetto ----------
let bubbleTimer;
function say(text, meta = '', ms) {
  clearTimeout(bubbleTimer);
  $('bubbleText').textContent = text;
  $('bubbleMeta').textContent = meta;
  bubble.classList.remove('hidden');
  bubble.style.animation = 'none'; void bubble.offsetWidth; bubble.style.animation = '';
  placeBubble();
  const dur = ms ?? Math.min(9000, 2200 + text.length * 55);
  if (dur > 0) bubbleTimer = setTimeout(() => bubble.classList.add('hidden'), dur);
  return dur;
}
function placeBubble() {
  if (bubble.classList.contains('hidden')) return;
  const bw = bubble.offsetWidth, bh = bubble.offsetHeight;
  let left = state.x - bw / 2, top = state.y - R - bh - 12, below = false;
  if (top < 6) { top = state.y + R + 12; below = true; }
  left = Math.max(8, Math.min(innerWidth - bw - 8, left));
  bubble.style.left = left + 'px'; bubble.style.top = top + 'px';
  bubble.classList.toggle('below', below);
  bubble.style.setProperty('--tail', Math.max(16, Math.min(bw - 16, state.x - left)) + 'px');
}

// ---------- display della base ----------
function dockDisplay(stateTxt, sub, mode) {
  $('dockState').textContent = stateTxt;
  $('dockSub').textContent = sub;
  dockEl.classList.toggle('active', mode === 'active');
  dockEl.classList.toggle('returning', mode === 'returning');
}
function dockIdle() { dockDisplay(state.dockCount ? 'IN BASE' : 'IN BASE · PRONTO', state.dockCount ? `${state.dockCount} file · Clicca` : 'Clicca qui', null); }

// ---------- battute di scorta (se l'IA locale e' spenta o lenta) ----------
function localJoke(it) {
  const n = it.name.toLowerCase(), g = it.group || it.guess || it.category;
  if (/\(\d+\)/.test(n)) return pick(['Una copia della copia. Il multiverso dei documenti.', 'Il gemello cattivo del file originale. Lo prendo io.']);
  if (/definitiv|finale|final/.test(n)) return pick(['«Definitivo». Certo. Come le altre sei versioni.', 'Definitivo... fino alla prossima modifica.']);
  if (/screenshot|schermata|cattura/.test(n)) return pick(['Uno screenshot salvato "per dopo". Il dopo è arrivato.', 'Prova fotografica di qualcosa che nessuno ricorda.']);
  if (/nuova cartella|new folder/.test(n)) return 'Nuova cartella. Nome creativo, complimenti.';
  if (it.category === 'Installer') return 'Un installer già installato. Lo rottamo con rispetto.';
  if (it.category === 'Archivi') return 'Un pacco compresso. Lo comprimo anche io, nel serbatoio.';
  if (it.category === 'Collegamenti') {
    return ({
      'Browser': pick(['Un altro browser? Collezioni schede come figurine.', 'Il browser va in garage, insieme agli altri browser.']),
      'Giochi': 'Il gioco lo metto al sicuro. Il salvataggio no, quello è affar tuo.',
      'Sviluppo': pick(['Roba da sviluppatori: maneggio con i guanti.', 'Docker, deploy, agent... qui si lavora sul serio.']),
      'Musica e video': 'Musica in arrivo nel serbatoio. Lo sento ballare.',
      'Grafica e 3D': 'Strumento da creativi: lo parcheggio con eleganza.',
      'Ufficio e finanza': 'Conti e bilanci: li tratto meglio del commercialista.',
      'Comunicazione': 'Lo metto via: per un po\' niente notifiche.',
      'Utilita': 'Utilità. Utile per me, che la sposto.',
    })[g] || 'Un collegamento solitario. Gli trovo una famiglia.';
  }
  if (it.isDir) return 'Una cartella intera. Il pranzo della domenica!';
  return pick(['Gnam. Questo lo archivio io.', 'Preso! Il desktop respira.', 'Un file in meno, un sorriso in più.', 'Questo stava qui da troppo tempo.']);
}
const IDLE = [
  'Zzz... sogno desktop vuoti.', 'Sono carico al 100%. Tu?', 'Se ti serve, sono qui in base.',
  'Fun fact: il Cestino non è un archivio.', 'Ho contato le tue icone. Non dico il numero.', 'Pulire è il mio cardio.',
];
const CLICK = ['Ehi! Mi fai il solletico!', 'Bip bop! Vuoi che pulisca? Clicca la base.', 'Attento, ho le spazzole sensibili.', 'Ciao! Sono un robot, non un pulsante. Ok, anche un pulsante.', 'Ancora un clic e chiedo gli straordinari.'];

// ---------- IA locale ----------
async function aiInit() {
  const pill = $('aiPill');
  try {
    const s = await api.aiDetect();
    state.ai = s.available ? s : null;
    pill.textContent = s.available ? `${s.model} · locale` : 'IA spenta · battute di scorta';
    pill.classList.toggle('on', !!s.available);
    pill.title = s.available ? 'Il modello gira sul tuo PC (Ollama): legge solo i nomi dei file. Clicca per scegliere un altro modello' : (s.error || 'Clicca per scegliere un modello');
  } catch { pill.textContent = 'IA spenta'; }
  updateTps();
}
// clic sulla pillola del modello: tendina per scegliere un altro modello installato
$('aiPill').onclick = (e) => { e.stopPropagation(); const r = $('aiPill').getBoundingClientRect(); api.modelMenu(r.left, r.bottom + 4); };
async function updateTps() {
  let t = null;
  try { t = await api.aiTps(); } catch {}
  if (!t && state.aiMeta && state.aiMeta.tps) t = state.aiMeta.tps;
  $('statTps').textContent = t ? String(t) : (state.ai ? '—' : 'off');
}
setInterval(() => { if (!panel.classList.contains('hidden')) updateTps(); }, 1000);   // dal vivo mentre l'IA scrive
async function aiComments(items) {
  if (!state.ai) return null;
  try { return await api.aiComments(items.map((i) => ({ name: i.name, target: i.target || '' }))); } catch { return null; } finally { updateTps(); }
}

// ---------- pannello ----------
function openPanel(viewName) {
  state.panelView = viewName || 'home';
  panel.classList.remove('hidden');
  placePanel(); refreshIcons().then(renderMap); updateMeters(); updateTps();
  if (state.panelView === 'home') renderHome();
  requestAnimationFrame(placePanel);   // ora che conosco l'altezza vera
}
function closePanel() { panel.classList.add('hidden'); interactive = false; api.setInteractive(false); recheckHover(); }
$('closePanel').onclick = closePanel;

// ---------- trasparenza del vetro ----------
const opSlider = $('opacity');
function applyOpacity(v) {
  v = clamp(+v || 0.72, 0.15, 1);
  document.documentElement.style.setProperty('--alpha', v.toFixed(2));
  opSlider.value = Math.round(v * 100); $('opacityTxt').textContent = Math.round(v * 100) + '%';
  return v;
}
opSlider.addEventListener('input', () => applyOpacity(opSlider.value / 100));
opSlider.addEventListener('change', () => api.setSettings({ opacity: applyOpacity(opSlider.value / 100) }));
opSlider.addEventListener('wheel', (e) => { e.preventDefault(); const v = applyOpacity(opSlider.value / 100 + (e.deltaY < 0 ? .05 : -.05)); clearTimeout(opSlider._t); opSlider._t = setTimeout(() => api.setSettings({ opacity: v }), 300); }, { passive: false });

// ---------- pannello compatto ----------
function setCompact(on, save) {
  panel.classList.toggle('compact', !!on);
  $('btnCompact').textContent = on ? '▴' : '▾';
  $('btnCompact').title = on ? 'Espandi il pannello' : 'Comprimi il pannello';
  if (save) api.setSettings({ panelCompact: !!on });
  requestAnimationFrame(placePanel);
}
$('btnCompact').onclick = () => setCompact(!panel.classList.contains('compact'), true);

// ---------- pannello libero: si trascina dall'intestazione ----------
const panelHead = panel.querySelector('header');
panelHead.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || e.target.closest('button, input, a')) return;
  const r = panel.getBoundingClientRect(), sx = e.clientX, sy = e.clientY, id = e.pointerId;
  let moved = false;
  const move = (ev) => {
    const dx = ev.clientX - sx, dy = ev.clientY - sy;
    if (!moved) { if (Math.hypot(dx, dy) < 4) return; moved = true; dragging = true; panel.classList.add('moving'); try { panelHead.setPointerCapture(id); } catch {} }
    panel.style.right = 'auto'; panel.style.bottom = 'auto';
    const top = clamp(r.top + dy, 8, innerHeight - 60);
    panel.style.left = clamp(r.left + dx, 8, innerWidth - r.width - 8) + 'px';
    panel.style.top = top + 'px'; panel.style.maxHeight = (innerHeight - top - 8) + 'px';
  };
  const up = () => {
    panelHead.removeEventListener('pointermove', move); panelHead.removeEventListener('pointerup', up); panelHead.removeEventListener('pointercancel', up);
    try { panelHead.releasePointerCapture(id); } catch {}
    dragging = false; panel.classList.remove('moving');
    if (!moved) return;
    const p = panel.getBoundingClientRect();
    state.panelPos = { fx: p.left / innerWidth, fy: p.top / innerHeight };
    api.setSettings({ panelPos: state.panelPos });
  };
  panelHead.addEventListener('pointermove', move); panelHead.addEventListener('pointerup', up); panelHead.addEventListener('pointercancel', up);
});
panelHead.addEventListener('dblclick', (e) => { if (!e.target.closest('button, input')) setCompact(!panel.classList.contains('compact'), true); });

// ---------- tasto destro su robot, base o intestazione: tutte le impostazioni ----------
for (const t of [robotEl, dockEl, panelHead]) t.addEventListener('contextmenu', (e) => { e.preventDefault(); api.showMenu(); });
function updateStats() { $('statFiles').textContent = state.statsLabel || String(state.stats.files); $('statSpace').textContent = fmtSize(state.stats.space); }

async function renderHome() {
  view.replaceChildren();
  $('btnClean').disabled = $('btnDemo').disabled = $('btnArrange').disabled = state.busy;
  let d;
  try { d = await api.dockList(); } catch { d = { items: [] }; }
  state.dockCount = d.items.length; if (!state.busy) dockIdle();
  updateMeters();
  view.append(el('div', 'ok-note', '✔ Nessun file eliminato: tutto è nella cartella «Riordinati» e si può rimettere a posto.'));
  renderDustSection();
  renderLayoutSection();
  if (!d.items.length) { view.append(el('div', 'note', 'La base è vuota. Premi «Avvia Pulizia» e guardami lavorare.')); return; }
  const groups = new Map();
  for (const it of d.items) { if (!groups.has(it.folder)) groups.set(it.folder, []); groups.get(it.folder).push(it); }
  for (const [g, list] of groups) {
    const t = el('div', 'group-title'); t.append(el('span', null, g), el('span', null, String(list.length))); view.append(t);
    for (const it of list.slice(0, 60)) {
      const row = el('div', 'row');
      row.append(el('span', 'em', /\.(lnk|url)$/i.test(it.name) ? '🔗' : '📄'), el('span', 'nm', it.name.replace(/\.(lnk|url)$/i, '')));
      row.title = `Da: ${it.from}\nOra in: ${it.to}`;
      if (it.size) row.append(el('span', 'sz', fmtSize(it.size)));
      const open = el('button', 'small', /\.(lnk|url)$/i.test(it.name) ? '▶' : '📂');
      open.title = /\.(lnk|url)$/i.test(it.name) ? 'Avvia il programma' : 'Mostra in Esplora File';
      open.onclick = () => (/\.(lnk|url)$/i.test(it.name) ? api.dockOpen(it.to) : api.dockReveal(it.to));
      const back = el('button', 'small', 'Ripristina');
      back.onclick = async () => {
        back.disabled = true;
        const r = await api.dockRestore(it.runId, it.to);
        if (r.ok) { say(pick(['Rimesso sul desktop, come nuovo!', 'Ok ok, lo riporto dov\'era.', 'Ripristinato. Non dirò niente.']), '', 2500); wiggle(); renderHome(); }
        else { say('Non riesco: ' + (r.reason || 'errore'), '', 3000); back.disabled = false; }
      };
      row.append(open, back);
      view.append(row);
    }
  }
  const acts = el('div', 'bottom-actions');
  const openBtn = el('button', null, 'Apri in Esplora File'); openBtn.onclick = () => api.dockOpen();
  const allBtn = el('button', null, 'Ripristina tutto');
  allBtn.onclick = async () => {
    allBtn.disabled = true; let ok = 0;
    for (const it of d.items) { const r = await api.dockRestore(it.runId, it.to); if (r.ok) ok++; }
    say(`Ho rimesso ${ok} elementi sul desktop. Il caos è tornato, evviva!`, '', 3500); renderHome();
  };
  acts.append(openBtn, allBtn);
  view.append(acts);
}

function folderFor(it) { return it.category === 'Collegamenti' ? 'Programmi - ' + (it.group || it.guess || 'Altro') : (it.category || 'Altro'); }
const GROUPS = ['Browser', 'Sviluppo', 'Giochi', 'Musica e video', 'Grafica e 3D', 'Ufficio e finanza', 'Comunicazione', 'Utilita', 'Lavoro', 'Altro'];

// elenco da confermare prima di toccare file veri
function renderConfirm(items, onGo) {
  view.replaceChildren();
  const ok = items.filter((i) => !i.blocked);
  view.append(el('div', 'note', ''));
  view.lastChild.append('Trovati ', el('b', null, String(ok.length)), ' elementi da aspirare. Finiranno sulla Scrivania in ', el('b', null, 'Riordinati'), ', divisi per tipo (i collegamenti per tipo di software). Togli la spunta a quello che vuoi lasciare.');
  const order = [...items].sort((a, b) => (!!a.blocked - !!b.blocked) || folderFor(a).localeCompare(folderFor(b)));
  for (const it of order) {
    const row = el('div', 'row' + (it.blocked ? ' off' : ''));
    const cb = el('input'); cb.type = 'checkbox'; cb.checked = !it.blocked && !it.isDir; cb.disabled = !!it.blocked;
    it.chk = cb;
    const img = it.icon ? Object.assign(el('img'), { src: it.icon, alt: '' }) : el('span', 'em', it.isDir ? '📁' : '📄');
    row.append(cb, img, el('span', 'nm', it.label));
    row.title = it.name + (it.target ? `\n→ ${it.target}` : '');
    if (!it.blocked || it.fav) row.append(favButton(it.name, it.label, !!it.fav, (on) => {
      it.fav = on; it.blocked = on ? '⭐ preferito' : null; if (on) { cb.checked = false; cb.disabled = true; row.classList.add('off'); } else { cb.disabled = false; row.classList.remove('off'); }
    }));
    if (it.blocked && !it.fav) row.append(el('span', 'why', it.blocked));
    else if (it.category === 'Collegamenti') {
      const sel = el('select'); for (const g of GROUPS) sel.append(Object.assign(el('option', null, g), { value: g }));
      sel.value = it.group || it.guess || 'Altro'; sel.onchange = () => { it.group = sel.value; it.userGroup = true; };
      it.sel = sel; row.append(sel);
    } else row.append(el('span', 'sz', it.isDir ? 'cartella' : fmtSize(it.size)));
    view.append(row);
  }
  const acts = el('div', 'bottom-actions');
  const go = el('button', 'primary', 'Aspira!');
  const no = el('button', null, 'Annulla');
  no.onclick = () => { say('Va bene, torno a sonnecchiare.', '', 2500); setMood('sleep'); openPanel('home'); };
  go.onclick = () => { const sel = items.filter((i) => i.chk && i.chk.checked && !i.blocked); if (!sel.length) return say('Non hai scelto niente!', '', 2000); onGo(sel); };
  acts.append(no, go);
  view.append(acts);
}

// ---------- pulizia ----------
function routeFrom(start, items) {
  const left = [...items], out = []; let p = start;
  while (left.length) {
    let bi = 0, bd = Infinity;
    left.forEach((it, i) => { const c = center(it.rect); const d = Math.hypot(c.x - p.x, c.y - p.y); if (d < bd) { bd = d; bi = i; } });
    const [it] = left.splice(bi, 1); out.push(it); p = center(it.rect);
  }
  return out;
}
const center = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

function sizeTag(it) {
  const c = center(it.rect);
  const t = el('div', 'size-tag', it.isDir ? 'cartella' : fmtSize(it.size));
  t.style.left = c.x + 'px'; t.style.top = (it.rect.y - 4) + 'px';
  $('fx').append(t); return t;
}
async function suck(it) {
  const src = it.icon;
  if (!src) return;
  const g = Object.assign(el('img', 'ghost'), { src, alt: '' });
  const c = center(it.rect);
  g.style.left = (c.x - 24) + 'px'; g.style.top = (c.y - 24) + 'px';
  $('fx').append(g);
  await sleep(20);
  g.style.transform = `translate(${state.x - c.x}px, ${state.y - c.y}px) scale(.1) rotate(220deg)`; g.style.opacity = '0';
  await sleep(600); g.remove();
}

async function startClean() {
  if (state.busy) return;
  state.busy = true; closePanel();
  setMood('working'); wiggle();
  say('Scansiono la scrivania... 🔍', '', 0);
  dockDisplay('SCANSIONE', 'Leggo le icone', 'active');
  let scan;
  try { scan = await api.deskScan(); } catch (e) { scan = { items: [], error: e.message }; }
  if (!scan.visible) { finishIdle('Le icone del desktop sono nascoste (tasto destro sul desktop → Visualizza → Mostra icone).'); return; }
  const items = scan.items;
  if (!items.some((i) => !i.blocked)) {
    // niente da aspirare: passo subito al riordino delle icone
    state.busy = false;
    say('Niente da aspirare. Passo al riordino delle icone!', '', 3000); await sleep(1500);
    return arrange();
  }
  // battute + tipo di software dall'IA locale, intanto che decidi
  const aiP = aiComments(items.filter((i) => !i.blocked));
  aiP.then((r) => {
    if (!r) return;
    for (const it of items) { const c = r.items[it.name]; if (!c) continue; it.joke = c.text; if (!it.userGroup && it.category === 'Collegamenti') { it.group = c.group; if (it.sel) it.sel.value = c.group; } }
    state.aiMeta = r;
  });
  setMood(null);
  say(`Ho trovato ${items.filter((i) => !i.blocked).length} cose da aspirare. Controlla l'elenco e dimmi tu!`, '', 6000);
  dockDisplay('IN ATTESA', 'Conferma la lista', null);
  openPanel('confirm');
  renderConfirm(items, (sel) => { closePanel(); runClean(sel, aiP, false, true); });
  // se chiudi il pannello senza scegliere, il robot torna libero
  state.busy = false; state.pendingConfirm = true;
}

async function runClean(sel, aiP, demo, thenArrange) {
  state.busy = true; state.pendingConfirm = false;
  state.trail = [{ x: state.x, y: state.y }];
  setMood('working');
  const total = sel.length; let done = 0, freed = 0;
  state.statsLabel = `0/${total}`; updateStats();
  let runId = null;
  if (!demo) runId = await api.runBegin();
  // aspetta un attimo le battute dell'IA (non troppo)
  await Promise.race([aiP, sleep(demo ? 12000 : 6000)]);
  const meta = () => (state.aiMeta && state.aiMeta.model ? `${state.aiMeta.model}${state.aiMeta.tps ? ' · ' + state.aiMeta.tps + ' tok/s' : ''} · locale` : 'battuta di scorta');
  const route = routeFrom({ x: state.x, y: state.y }, sel);
  for (const it of route) {
    dockDisplay(`ATTIVO · ${done + 1}/${total}`, 'Pulizia in corso', 'active');
    if (!demo) {
      // le icone possono essersi spostate (disposizione automatica): rileggo le posizioni
      try { const icons = await api.deskIcons(); const r = icons[it.label.toLowerCase()] || icons[it.name.toLowerCase()]; if (r) it.rect = r; } catch {}
    }
    const c = center(it.rect);
    await driveTo(c.x, c.y);
    const tag = sizeTag(it);
    const joke = it.joke || localJoke(it);
    const dur = say(joke, it.joke ? meta() : 'battuta di scorta', 0);
    await sleep(Math.min(3200, 1300 + joke.length * 30));
    let ok = true, reason = '';
    if (demo) { it.node.classList.add('gone'); }
    else {
      const r = await api.runMove(runId, { path: it.path, folder: folderFor(it) });
      ok = !!r.ok; reason = r.reason || '';
    }
    if (ok) { suck(it); done++; freed += it.size || 0; wiggle(); }
    else { setMood('sad'); say(`Questo non lo tocco: ${reason}.`, '', 0); await sleep(1800); setMood('working'); }
    state.stats.files += ok ? 1 : 0; state.stats.space += ok ? (it.size || 0) : 0;
    state.statsLabel = `${done}/${total}`; updateStats();
    tag.remove();
    await sleep(250);
  }
  bubble.classList.add('hidden');
  dockDisplay('RIENTRO BASE', `${done} file a bordo`, 'returning');
  await goHome();
  setMood('happy');
  say(`Agganciato! Scarico ${done} file... 🔌`, '', 0);
  dockDisplay('SCARICO', `${done} file`, 'active');
  await sleep(1800);
  if (runId) await api.runEnd(runId);
  let fin = demo ? `Demo finita: ${done} file finti aspirati, ${fmtSize(freed)} di desktop liberato. Quelli veri non li ho toccati.` : null;
  if (!demo) {
    let q = null;
    if (state.ai) { try { q = await Promise.race([api.aiQuip({ file_raccolti: done, spazio: fmtSize(freed) }), sleep(8000)]); } catch {} }
    fin = (q || `Fatto! ${done} elementi in «Riordinati». Desktop splendente ✨`) + ' (Si annulla dalla base.)';
  }
  state.busy = false; state.statsLabel = null;
  if (!demo) { const d = await api.dockList(); state.dockCount = d.items.length; }
  if (thenArrange) { say(fin + ' Ora riordino le icone rimaste.', '', 5000); await sleep(3500); return arrange(true); }
  say(fin, '', 9000);
  dockIdle();
  setTimeout(() => { if (!state.busy) setMood('sleep'); }, 9000);
}

function finishIdle(msg) {
  say(msg, '', 7000); state.busy = false; setMood('sleep'); dockIdle();
}

// ---------- demo con icone finte (non tocca niente) ----------
const EMO = { Immagini: '🖼️', Screenshot: '📸', Documenti: '📄', 'Fogli di calcolo': '📊', Installer: '💿', Archivi: '🗜️', Cartelle: '📁', Collegamenti: '🔗', Video: '🎞️', Audio: '🎵', Presentazioni: '📽️' };
async function startDemo() {
  if (state.busy) return;
  state.busy = true; closePanel();
  const items = await api.demoItems();
  const layer = $('demoLayer'); layer.replaceChildren();
  const cols = 4, x0 = Math.round(innerWidth * 0.32), y0 = Math.round(innerHeight * 0.18);
  items.forEach((it, i) => {
    const n = el('div', 'demo-icon'); n.append(el('div', 'ico', EMO[it.category] || '📄'), el('span', null, it.label));
    const x = x0 + (i % cols) * 120 + ((i * 53) % 40), y = y0 + Math.floor(i / cols) * 120 + ((i * 29) % 30);
    n.style.left = x + 'px'; n.style.top = y + 'px';
    layer.append(n); it.node = n; it.rect = { x: x + 18, y, w: 48, h: 44 };
  });
  say('Demo! Questi file sono finti: guarda come lavoro 😎', '', 3500);
  await sleep(1500);
  const aiP = aiComments(items).then((r) => { if (r) { for (const it of items) { const c = r.items[it.name]; if (c) { it.joke = c.text; if (it.category === 'Collegamenti') it.group = c.group; } } state.aiMeta = r; } return r; });
  await runClean(items, aiP, true);
  await sleep(1500); layer.replaceChildren();
}

// ---------- interazioni ----------
// ---------- easter egg: troppi clic sul robottino ----------
var clicks = 0, streak = 0, lastClick = 0, play = false, strikeUntil = 0;
let pokes = 0; try { pokes = +localStorage.getItem('robodust.pokes') || 0; } catch {}
const MILESTONES = { 50: '🏆 50 colpetti! Ormai siamo amici.', 100: '🏆 100 colpetti. Sei ufficialmente il mio fan n°1.', 250: '🏆 250 colpetti?! Dovrei farti pagare l\'abbonamento.', 500: '🏆 500. Ti ho dedicato un angolino della memoria. Uno piccolo.', 1000: '🏆 1000 colpetti. Leggenda. Ti nomino Aspiratore Onorario. 🎖' };
function burst(chars, n = 14, spread = 90) {
  for (let k = 0; k < n; k++) {
    const p = el('span', 'fxp', pick(chars));
    const a = Math.random() * Math.PI * 2, d = spread * (.5 + Math.random() * .7);
    p.style.left = state.x + 'px'; p.style.top = state.y + 'px';
    p.style.setProperty('--dx', Math.cos(a) * d + 'px'); p.style.setProperty('--dy', Math.sin(a) * d - 30 + 'px');
    p.style.setProperty('--r', (Math.random() * 360 - 180) + 'deg');
    p.style.animationDelay = (Math.random() * .15) + 's';
    $('fx').append(p); setTimeout(() => p.remove(), 1700);
  }
}
const robotClass = (c, on) => robotEl.classList.toggle(c, on);
async function spinAround(turns, ms) { const a0 = state.a; await anim(ms, (k) => { state.a = a0 + turns * Math.PI * 2 * ease(k); drawRobot(); }); }
async function show(fn) { play = true; try { await fn(); } finally { play = false; ['dizzy', 'angry', 'disco'].forEach((c) => robotClass(c, false)); if (!state.busy) setTimeout(() => !state.busy && !play && setMood('sleep'), 2500); } }

const eggDizzy = () => show(async () => {
  setMood(null); robotClass('dizzy', true); say('Whoaaa… mi gira tutto 😵‍💫', '', 2600);
  burst(['⭐', '✦', '✧'], 8, 60);
  await spinAround(3, 1400); await turnTo(-Math.PI / 2); await sleep(900);
});
const eggAngry = () => show(async () => {
  setMood(null); robotClass('angry', true);
  say(pick(['Ok, adesso basta. 😤', 'Guarda che ho un sacchetto pieno e so usarlo. 😠', 'Un altro clic e ti svuoto il Cestino addosso!']), '', 2600);
  burst(['💢'], 3, 40); await sleep(2200);
});
const eggEscape = () => show(async () => {
  setMood('working'); say('Me ne vado! Addio! 🏃‍♂️💨', '', 2000);
  const home = parkPoint();
  const tx = clamp(home.x - 260 - Math.random() * 300, 60, innerWidth - 60), ty = clamp(home.y - 120 - Math.random() * 280, 60, innerHeight - 60);
  await driveTo(tx, ty); await driveTo(clamp(tx - 120, 60, innerWidth - 60), clamp(ty + 90, 60, innerHeight - 60));
  setMood(null); say('…ehm. Non ho un altro posto dove andare.', '', 2600); await sleep(2200);
  say('Vabbè, torno a casa. 🙄', '', 2000); await goHome();
});
const eggDance = () => show(async () => {
  setMood('happy'); robotClass('disco', true); say('Hai vinto tu. Balletto della vittoria! 🕺🎶', '', 4200);
  burst(['🎉', '🎊', '✨', '💚', '🎵'], 22, 140);
  for (let k = 0; k < 3; k++) { await turnTo(-Math.PI / 2 - .6); await turnTo(-Math.PI / 2 + .6); }
  await spinAround(2, 1100); burst(['🎉', '✨', '🎵'], 14, 120); await turnTo(-Math.PI / 2); await sleep(600);
});
const eggStrike = () => {
  strikeUntil = Date.now() + 12000; setMood('sleep');
  say('📢 Modalità sciopero attivata. Ripasso tra un po\'. 💤', '', 3500);
};
const eggSneeze = () => show(async () => {
  setMood(null); say('Ah… ah… ETCIÙ! 🤧', 'Scusa, troppa polvere.', 2600);
  burst(['·', '∘', '°', '⁂'], 18, 70); wiggle(); await sleep(1200);
});

robotEl.addEventListener('click', async () => {
  if (state.busy) return say(pick(['Sto lavorando, non distrarmi!', 'Shh, concentrazione massima.']), '', 1800);
  if (play) return;
  const now = Date.now();
  if (now < strikeUntil) { burst(['💤'], 2, 30); return say(pick(['Zzz…', 'Sono in sciopero. Zzz…', '…non ci sono per nessuno.']), '', 1500); }
  streak = now - lastClick < 1600 ? streak + 1 : 1; lastClick = now;
  clicks++; pokes++; try { localStorage.setItem('robodust.pokes', pokes); } catch {}
  if (MILESTONES[pokes]) { setMood('happy'); burst(['🏆', '⭐', '✨'], 12, 100); say(MILESTONES[pokes], '', 5000); return setTimeout(() => !state.busy && !play && setMood('sleep'), 5000); }
  if (streak === 5) return eggDizzy();
  if (streak === 8) return eggAngry();
  if (streak === 11) return eggEscape();
  if (streak === 15) return eggDance();
  if (streak >= 20) { streak = 0; return eggStrike(); }
  if (streak === 1 && Math.random() < .04) return eggSneeze();
  wiggle(); setMood(null);
  const wasAsleep = robotEl.classList.contains('sleep');
  say(streak > 1 ? pick(['Ehi ehi ehi!', 'Piano!', 'Clic clic clic…', 'Ma che fai? 😅', 'Ok ok, ci sono!'])
    : wasAsleep && Math.random() < .3 ? 'Zzz… eh? Chi è? Ah, sei tu. 😴'
    : clicks % 4 === 0 ? 'Vuoi una pulizia? Clicca la base qui sotto 👇' : pick(CLICK), '', 2200);
  setTimeout(() => { if (!state.busy && !play) setMood('sleep'); }, 3000);
});
dockEl.addEventListener('click', () => {
  if (suppressClick) { suppressClick = false; return; }
  if (play) return say('Un attimo, sto finendo lo spettacolo! 🎭', '', 1800);
  if (!panel.classList.contains('hidden')) return closePanel();
  openPanel(state.pendingConfirm ? 'confirm' : 'home');
});
$('btnClean').onclick = () => { state.pendingConfirm = false; startClean(); };
$('btnDemo').onclick = () => { state.pendingConfirm = false; startDemo(); };
$('btnPhotos').onclick = () => { api.photosOpen(); say('Apro il catalogo delle foto 📷'); };
$('btnArrange').onclick = () => { state.pendingConfirm = false; arrange(); };
api.onCmd((c) => {
  if (c === 'clean') startClean();
  else if (c === 'demo') startDemo();
  else if (c === 'panel') openPanel(state.pendingConfirm ? 'confirm' : 'home');
  else if (c === 'joke') { wiggle(); say(pick([...IDLE, ...CLICK]), '', 3000); }
  else if (c === 'resize') { layout(); if (!state.busy) { const p = parkPoint(); state.x = p.x; state.y = p.y; drawRobot(); } refreshZones(); }
  else if (c === 'arrange') { state.pendingConfirm = false; arrange(); }
  else if (c === 'restoreLayout') restoreLayout();
  else if (c === 'opacity') api.getSettings().then((s) => applyOpacity(s.opacity ?? 0.72));
  else if (c === 'compact') api.getSettings().then((s) => setCompact(!!s.panelCompact, false));
  else if (c === 'panelReset') { state.panelPos = null; placePanel(); if (panel.classList.contains('hidden')) openPanel('home'); }
  else if (c === 'zoneNew') addZone();
  else if (c === 'aiChanged') aiInit().then(() => say(state.ai ? `Ok, ora uso ${state.ai.model} 🧠` : 'Non riesco a usare quel modello 😕', '', 3000));
  else if (c === 'robot') api.getSettings().then((s) => setRobotHidden(!!s.robotHidden));
  else if (c === 'zones') api.getSettings().then((s) => { state.showZones = s.showZones !== false; renderZones(); renderDust(); });
});

// «Nascondi il robot»: spariscono robot, base, fumetto e pannello; le aree restano
function setRobotHidden(on) {
  document.body.classList.toggle('robot-off', on);
  if (on && interactive) { interactive = false; api.setInteractive(false); }
}

// battutine ogni tanto, se il robot non sta lavorando
setInterval(() => { if (!state.busy && bubble.classList.contains('hidden') && panel.classList.contains('hidden') && Math.random() < .35) { setMood(null); say(pick(IDLE), '', 3500); setTimeout(() => !state.busy && setMood('sleep'), 3800); } }, 4 * 60 * 1000);

// ---------- base trascinabile ----------
let drag = null, suppressClick = false;
dockEl.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const r = dockEl.getBoundingClientRect();
  drag = { sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, id: e.pointerId, moved: false };
});
dockEl.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
  if (!drag.moved) {
    if (Math.hypot(dx, dy) < 5) return;
    drag.moved = true; dragging = true;
    try { dockEl.setPointerCapture(drag.id); } catch {}
    dockEl.classList.add('dragging');
    if (!interactive) { interactive = true; api.setInteractive(true); }
  }
  const parked = !state.busy && Math.hypot(state.x - parkPoint().x, state.y - parkPoint().y) < 4;
  dockEl.style.left = clamp(drag.ox + dx, 0, innerWidth - DW) + 'px';
  dockEl.style.top = clamp(drag.oy + dy, 0, innerHeight - DH) + 'px';
  if (parked) { const p = parkPoint(); state.x = p.x; state.y = p.y; state.a = -Math.PI / 2; drawRobot(); }
  placePanel();
});
function endDrag() {
  if (!drag) return;
  if (drag.moved) {
    suppressClick = true; setTimeout(() => { suppressClick = false; }, 300);
    const r = dockEl.getBoundingClientRect();
    state.dockPos = { fx: r.left / innerWidth, fy: r.top / innerHeight };
    api.setSettings({ dockPos: state.dockPos });
    dockEl.classList.remove('dragging');
    try { dockEl.releasePointerCapture(drag.id); } catch {}
    if (!state.busy) { const p = parkPoint(); if (Math.hypot(state.x - p.x, state.y - p.y) > 4) goHome(); }
    renderMap();
  }
  drag = null; dragging = false;
}
dockEl.addEventListener('pointerup', endDrag);
dockEl.addEventListener('pointercancel', endDrag);

// ---------- riordino a zone: il robot spinge le icone vere ----------
let moveBusy = false;
function nudge(m, x, y) {   // spostamento "in corsa": se il precedente non e' finito, salto questo fotogramma
  if (moveBusy) return;
  moveBusy = true;
  api.deskMove([{ i: m.i, name: m.name, x, y }]).finally(() => { moveBusy = false; });
}
async function push(m) {
  const c0 = center(m.from), c1 = center(m.to);
  const dir = Math.atan2(c1.y - c0.y, c1.x - c0.x), back = R + 30;
  const ux = Math.cos(dir), uy = Math.sin(dir);
  await driveTo(c0.x - ux * back, c0.y - uy * back);
  await turnTo(dir);
  const dist = Math.hypot(c1.x - c0.x, c1.y - c0.y);
  const x0 = state.x, y0 = state.y;
  let last = 0;
  await anim(dist / SPEED * 1300 + 200, (k) => {
    const e = ease(k);
    state.x = x0 + ux * dist * e; state.y = y0 + uy * dist * e; drawRobot();
    const t = performance.now();
    if (t - last > 70) { last = t; nudge(m, m.from.x + (m.to.x - m.from.x) * e, m.from.y + (m.to.y - m.from.y) * e); }
  });
  while (moveBusy) await sleep(20);
  await api.deskMove([{ i: m.i, name: m.name, px: m.px, py: m.py }]);
  await anim(250, (k) => { state.x = x0 + ux * (dist - 18 * k); state.y = y0 + uy * (dist - 18 * k); drawRobot(); });  // si stacca un po'
}

async function arrange(afterClean) {
  if (state.busy) return;
  state.busy = true; closePanel(); setMood('working');
  if (!afterClean) state.trail = [{ x: state.x, y: state.y }];
  dockDisplay('RIORDINO', 'Calcolo le zone', 'active');
  const r = dockEl.getBoundingClientRect();
  let plan;
  try { plan = await api.arrangePlan({ x: r.left - 8, y: r.top - 8, w: r.width + 16, h: r.height + 16 }); } catch (e) { plan = { error: e.message }; }
  if (plan.error) { state.busy = false; setMood('sad'); say(plan.error, '', 9000); dockIdle(); setTimeout(() => !state.busy && setMood('sleep'), 9000); return; }
  const todo = plan.items.filter((m) => Math.hypot(m.from.x - m.to.x, m.from.y - m.to.y) > 20);
  if (!todo.length) {
    await api.arrangeDone().then((d) => { state.zones = d.zones || []; renderZones(); }).catch(() => {});
    state.busy = false; say(plan.kept ? 'Le icone sono già nelle tue aree: non tocco niente 👌' : 'Le icone sono già in ordine per tipo 👌', '', 4000); dockIdle(); setMood('happy');
    setTimeout(() => !state.busy && setMood('sleep'), 4500); return;
  }
  if (plan.kept) say(`Le ${plan.kept} icone che hai già sistemato nelle aree restano dove sono. Porto le altre ${todo.length} nelle aree affini` + (plan.ai ? ' (ha scelto l\'IA)' : '') + (plan.fresh ? ` e in ${plan.fresh} aree nuove` : '') + '. Spingo io! 💪', '', 6000);
  else say(`Riordino ${todo.length} icone in ${plan.zones.length} zone. Spingo io! 💪`, '', 4000);
  // le zone si vedono subito, cosi si capisce dove va ogni icona
  state.zones = plan.zones; renderZones();
  const route = routeFrom({ x: state.x, y: state.y }, todo.map((m) => ({ ...m, rect: m.from })));
  const PUSH = Math.min(12, route.length);
  let n = 0;
  for (const m of route.slice(0, PUSH)) {
    n++; dockDisplay(`RIORDINO ${n}/${todo.length}`, m.zone, 'active');
    await push(m);
  }
  // le altre in "turbo", a gruppetti, mentre il robot passa
  const rest = route.slice(PUSH);
  if (rest.length) say(`Le altre ${rest.length} le sistemo in modalità turbo ⚡`, '', 3000);
  for (let i = 0; i < rest.length; i += 8) {
    const batch = rest.slice(i, i + 8);
    const c = batch.map((m) => center(m.from)).reduce((a, b) => ({ x: a.x + b.x / batch.length, y: a.y + b.y / batch.length }), { x: 0, y: 0 });
    await driveTo(clamp(c.x, R, innerWidth - R), clamp(c.y, R, innerHeight - R));
    await api.deskMove(batch.map((m) => ({ i: m.i, name: m.name, px: m.px, py: m.py })));
    n += batch.length; dockDisplay(`RIORDINO ${n}/${todo.length}`, 'Turbo', 'active'); wiggle();
  }
  dockDisplay('CONTROLLO', 'Verifico le zone', 'active');
  try { const d = await api.arrangeDone(); state.zones = d.zones || []; } catch {}
  renderZones();
  dockDisplay('RIENTRO BASE', 'Riordino finito', 'returning');
  await goHome();
  state.busy = false; setMood('happy'); dockIdle();
  say(`Fatto! Icone divise in ${state.zones.length} zone. Se non ti piace: base → «Ripristina disposizione».`, '', 8000);
  refreshDust();
  setTimeout(() => { if (!state.busy) setMood('sleep'); }, 8000);
}

async function restoreLayout() {
  if (state.busy) return;
  state.busy = true; closePanel(); setMood('working');
  dockDisplay('RIPRISTINO', 'Disposizione', 'active');
  let r;
  try { r = await api.layoutRestore(); } catch (e) { r = { ok: false, reason: e.message }; }
  state.busy = false; dockIdle();
  if (r.ok) { state.zones = []; renderZones(); setMood('happy'); say(`Rimesse ${r.count} icone com'erano prima.`, '', 4000); refreshDust(); }
  else { setMood('sad'); say('Non posso: ' + (r.reason || 'errore'), '', 4000); }
  setTimeout(() => { if (!state.busy) setMood('sleep'); }, 4500);
}

// ---------- zone e polvere sul desktop ----------
const hueOf = (i) => [205, 150, 265, 35, 330, 180, 95, 0, 55, 230, 300, 120, 15, 250, 75, 190][i % 16];
function renderZones() {
  const L = $('zones'); L.replaceChildren();
  if (!state.showZones) return;
  state.zones.forEach((z, i) => {
    if (!z.rect) return;
    const d = el('div', 'zone');
    d.style.setProperty('--h', hueOf(i));
    d.style.left = z.rect.x + 'px'; d.style.top = z.rect.y + 'px';
    d.style.width = z.rect.w + 'px'; d.style.height = z.rect.h + 'px';
    if (z.manual) d.classList.add('manual');
    // area attaccata sotto un'altra: la fascia del titolo cade sui nomi delle icone di sopra,
    // quindi il titolo diventa un'etichetta compatta sulla linea di separazione
    const r = z.rect;
    if (state.zones.some((o, j) => j !== i && o.rect && o.rect.x < r.x + r.w && o.rect.x + o.rect.w > r.x
        && o.rect.y < r.y && o.rect.y + o.rect.h > r.y)) d.classList.add('stacked');
    const t = el('div', 'zone-tag hit', z.label || z.name); t.append(el('small', '', String(z.count)));
    t.title = 'Trascina per spostare · doppio clic per rinominare';
    t.addEventListener('pointerdown', (e) => zoneDragStart(e, i, d, t));
    t.addEventListener('dblclick', (e) => { e.preventDefault(); renameZone(i, t); });
    const x = el('button', 'zone-x', '✕'); x.title = 'Elimina l\'area (le icone restano dove sono)';
    x.addEventListener('pointerdown', (e) => e.stopPropagation());
    x.addEventListener('dblclick', (e) => e.stopPropagation());
    x.addEventListener('click', (e) => { e.stopPropagation(); deleteZone(i, x); });
    t.append(x);
    d.append(t);
    for (const dir of ['e', 'w', 's', 'se', 'sw']) {
      const h = el('div', 'zrs hit ' + dir); h.title = 'Trascina per ridimensionare l\'area';
      h.addEventListener('pointerdown', (e) => zoneResizeStart(e, i, d, h, dir));
      d.append(h);
    }
    L.append(d);
  });
}
// trascinare un riquadro per il titolo: si muove il riquadro, al rilascio le icone lo seguono
let zdrag = null;
function zoneDragStart(e, i, box, handle) {
  if (e.button !== 0 || state.busy) return;
  zdrag = { i, box, handle, sx: e.clientX, sy: e.clientY, id: e.pointerId, moved: false };
  try { handle.setPointerCapture(e.pointerId); } catch {}
  dragging = true;
  const move = (ev) => {
    const dx = ev.clientX - zdrag.sx, dy = ev.clientY - zdrag.sy;
    if (!zdrag.moved && Math.hypot(dx, dy) < 5) return;
    zdrag.moved = true; box.classList.add('dragging');
    box.style.transform = `translate(${dx}px, ${dy}px)`;
  };
  const up = async (ev) => {
    handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up);
    try { handle.releasePointerCapture(zdrag.id); } catch {}
    dragging = false;
    const z = zdrag; zdrag = null;
    if (!z.moved) return;
    box.classList.add('saving');
    let r;
    try { r = await api.zoneMove(z.i, ev.clientX - z.sx, ev.clientY - z.sy); } catch (err) { r = { error: err.message }; }
    if (r && r.error) say(r.error, '', 4500);
    if (r && r.zones) state.zones = r.zones;
    renderZones(); renderMap();
    setTimeout(refreshDust, 600);
  };
  handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
}
// ridimensionare un'area trascinandone i bordi (le icone non si spostano)
let zresize = null;
function zoneResizeStart(e, i, box, handle, dir) {
  if (e.button !== 0 || state.busy) return;
  e.stopPropagation();
  const r0 = { x: box.offsetLeft, y: box.offsetTop, w: box.offsetWidth, h: box.offsetHeight }, sx = e.clientX, sy = e.clientY;
  let rect = { ...r0 };
  zresize = { i }; dragging = true;
  try { handle.setPointerCapture(e.pointerId); } catch {}
  box.classList.add('resizing');
  const move = (ev) => {
    const dx = ev.clientX - sx, dy = ev.clientY - sy;
    rect = { ...r0 };
    if (dir.includes('e')) rect.w = Math.max(70, r0.w + dx);
    if (dir.includes('w')) { const w = Math.max(70, r0.w - dx); rect.x = r0.x + r0.w - w; rect.w = w; }
    if (dir.includes('s')) rect.h = Math.max(80, r0.h + dy);
    box.style.left = rect.x + 'px'; box.style.width = rect.w + 'px'; box.style.height = rect.h + 'px';
  };
  const up = async (ev) => {
    handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up);
    try { handle.releasePointerCapture(ev.pointerId); } catch {}
    dragging = false;
    box.classList.remove('resizing'); box.classList.add('saving');
    let r;
    try { r = await api.zoneResize(i, rect); } catch (err) { r = { error: err.message }; }
    zresize = null;
    if (r && r.error) say(r.error, '', 4000);
    if (r && r.zones) state.zones = r.zones;
    renderZones(); renderMap();
  };
  handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
}
// rinominare: doppio clic sul titolo (la finestra prende la tastiera solo per il tempo necessario)
let zedit = false;
function renameZone(i, tag) {
  const z = state.zones[i];
  if (!z || zedit) return;
  zedit = true;
  const inp = el('input', 'zone-input'); inp.value = z.label || z.name; inp.maxLength = 40;
  tag.replaceChildren(inp);
  api.keyboard(true);
  setTimeout(() => { inp.focus(); inp.select(); }, 60);
  let done = false;
  const finish = async (save) => {
    if (done) return; done = true;
    api.keyboard(false);
    if (save && inp.value.trim() !== (z.label || z.name)) {
      try { const r = await api.zoneRename(i, inp.value); if (r && r.zones) state.zones = r.zones; if (r && r.error) say(r.error, '', 3000); } catch {}
    }
    zedit = false; renderZones(); renderMap();
  };
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') finish(false); e.stopPropagation(); });
  inp.addEventListener('blur', () => finish(true));
  inp.addEventListener('pointerdown', (e) => e.stopPropagation());
}
// eliminare: primo clic arma il pulsante, il secondo conferma (niente finestre di dialogo)
async function deleteZone(i, btn) {
  if (!btn.classList.contains('armed')) {
    btn.classList.add('armed'); btn.textContent = 'Elimina?';
    setTimeout(() => { btn.classList.remove('armed'); btn.textContent = '✕'; }, 3000);
    return;
  }
  try { const r = await api.zoneDelete(i); if (r && r.zones) state.zones = r.zones; } catch {}
  renderZones(); renderMap();
}
async function addZone() {
  let r;
  try { r = await api.zoneAdd(); } catch (err) { r = { error: err.message }; }
  if (r && r.error) return say(r.error, '', 4000);
  state.showZones = true; state.zones = r.zones; renderZones(); renderMap();
  say('Ecco una nuova area: trascina i bordi per ingrandirla e dalle un nome ✏️', '', 4500);
  const tag = $('zones').children[r.idx] && $('zones').children[r.idx].querySelector('.zone-tag');
  if (tag) renameZone(r.idx, tag);
}
async function refreshZones() {
  if (zedit || zresize || zdrag) return;
  try { state.zones = await api.zonesGet(); } catch { state.zones = []; }
  await refreshIcons();   // anche i puntini della mappa devono seguire le icone spostate
  renderZones(); renderMap(); renderDust();
}
function renderDust() {
  const L = $('dust'); L.replaceChildren();
  if (!state.showZones) return;
  for (const d of state.dust) {
    const r = state.icons[d.label.toLowerCase()] || state.icons[d.name.toLowerCase()];
    if (!r) continue;
    const s = el('div', 'dustspot l' + d.level);
    s.style.left = (r.x - 6) + 'px'; s.style.top = (r.y - 4) + 'px'; s.style.width = (r.w + 12) + 'px'; s.style.height = (r.h + 8) + 'px';
    s.title = `Non usato da ${d.days} giorni`;
    L.append(s);
  }
}
async function refreshIcons() { try { state.icons = await api.deskIcons(); } catch {} }
async function refreshDust() {
  try { state.dust = await api.deskDust(); } catch { state.dust = []; }
  await refreshIcons();
  renderDust();
  if (!zdrag) refreshZones();
}
// zone e polvere solo quando si vede il desktop (non sopra le finestre)
let tick = 0;
setInterval(async () => {
  if (state.busy || dragging) { document.body.classList.remove('away'); return; }
  let fg = true;
  try { fg = await api.deskFg(); } catch {}
  document.body.classList.toggle('away', !fg);
  if (fg && ++tick % 4 === 0 && state.dust.length && state.showZones) { await refreshIcons(); renderDust(); }
  if (fg && tick % 8 === 0 && state.zones.length) refreshZones();
  else if (fg && tick % 2 === 0 && mapOn()) { await refreshIcons(); renderMap(); }   // mappa aperta: posizioni ogni 3 s
}, 1500);

// ⭐ preferito: resta sempre sul desktop (niente polvere, il robot non lo porta in base)
function favButton(name, label, on, after) {
  const b = el('button', 'fav' + (on ? ' on' : ''), on ? '★' : '☆');
  const tip = () => { b.title = b.classList.contains('on') ? 'Preferita: resta sul desktop. Clic per togliere' : 'Segna come preferita: resta sempre sul desktop e non prende polvere'; };
  tip();
  b.onclick = async (e) => {
    e.stopPropagation();
    let r; try { r = await api.favToggle(name); } catch { return; }
    b.classList.toggle('on', r.on); b.textContent = r.on ? '★' : '☆'; tip();
    say(r.on ? `«${label}» è tra le preferite: resta sul desktop ⭐` : `«${label}» non è più tra le preferite.`, '', 2600);
    if (after) after(r.on);
  };
  return b;
}

// ---------- sezioni del pannello ----------
function renderDustSection() {
  const list = state.dust;
  if (!list.length) return;
  const t = el('div', 'group-title'); t.append(el('span', null, '🕸 Polvere · non usati da tempo'), el('span', null, String(list.length)));
  view.append(t);
  for (const d of list.slice(0, 8)) {
    const row = el('div', 'row dust-row');
    row.append(el('span', 'em', ['', '·', '∴', '⁂'][d.level]), el('span', 'nm', d.label), el('span', 'days', d.days > 3650 ? 'mai' : d.days + ' gg'), favButton(d.name, d.label, false, () => {
      state.dust = state.dust.filter((x) => x !== d); renderDust(); row.remove();
    }));
    view.append(row);
  }
  const acts = el('div', 'bottom-actions');
  const b = el('button', null, 'Porta in base i più impolverati');
  b.title = 'Mostra l\'elenco da confermare: niente si sposta senza il tuo ok';
  b.onclick = async () => {
    if (state.busy) return;
    b.disabled = true;
    let scan; try { scan = await api.deskScan(); } catch { scan = { items: [] }; }
    const names = new Set(list.map((d) => d.name.toLowerCase()));
    const items = (scan.items || []).filter((i) => names.has(i.name.toLowerCase()));
    if (!items.some((i) => !i.blocked)) { b.disabled = false; return say('Quelli impolverati sono protetti: li lascio stare.', '', 3000); }
    const aiP = aiComments(items.filter((i) => !i.blocked));
    aiP.then((r) => { if (r) { for (const it of items) { const c = r.items[it.name]; if (c) it.joke = c.text; } state.aiMeta = r; } });
    state.panelView = 'confirm';
    renderConfirm(items, (sel) => { closePanel(); runClean(sel, aiP, false, false).then(refreshDust); });
  };
  acts.append(b); view.append(acts);
}
async function renderLayoutSection() {
  let has = false;
  try { has = await api.layoutHas(); } catch {}
  if (!has || state.panelView !== 'home') return;
  const acts = el('div', 'bottom-actions');
  const b = el('button', null, '↶ Ripristina disposizione icone');
  b.onclick = () => restoreLayout();
  acts.append(b);
  view.insertBefore(acts, view.children[1] || null);
}

// ---------- mappa (come nell'app: stanze colorate, percorso, base, robot) ----------
const SVGNS = 'http://www.w3.org/2000/svg';
const sv = (tag, attrs) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
const mapOn = () => !panel.classList.contains('hidden');
let mapRobot = null;
async function renderMap() {
  const m = $('map'); if (!mapOn()) return;
  const W = innerWidth, H = innerHeight;
  m.setAttribute('viewBox', `0 0 ${W} ${H}`);
  m.replaceChildren();
  m.append(sv('rect', { x: 0, y: 0, width: W, height: H, fill: '#0b0e13' }));
  // griglia leggera
  const grid = sv('g', { stroke: '#ffffff', 'stroke-opacity': '.035', 'stroke-width': 2 });
  for (let x = 0; x < W; x += 93) grid.append(sv('line', { x1: x, y1: 0, x2: x, y2: H }));
  for (let y = 0; y < H; y += 100) grid.append(sv('line', { x1: 0, y1: y, x2: W, y2: y }));
  m.append(grid);
  const legend = $('mapLegend'); legend.replaceChildren();
  state.zones.forEach((z, i) => {
    if (!z.rect) return;
    const h = hueOf(i);
    m.append(sv('rect', { x: z.rect.x - 4, y: z.rect.y, width: z.rect.w + 8, height: z.rect.h, rx: 14,
      fill: `hsla(${h},60%,55%,.2)`, stroke: `hsla(${h},70%,65%,.65)`, 'stroke-width': 3 }));
    const s = el('span', null, `${z.label || z.name} ${z.count}`); s.style.setProperty('--h', h); legend.append(s);
  });
  if (!Object.keys(state.icons).length) await refreshIcons();
  const dots = sv('g', { fill: '#c9d1dc', 'fill-opacity': '.55' });
  for (const r of Object.values(state.icons)) dots.append(sv('circle', { cx: r.x + r.w / 2, cy: r.y + r.h / 2, r: 9 }));
  m.append(dots);
  for (const d of state.dust) {
    const r = state.icons[d.label.toLowerCase()] || state.icons[d.name.toLowerCase()];
    if (r) m.append(sv('circle', { cx: r.x + r.w / 2, cy: r.y + r.h / 2, r: 17, fill: 'none', stroke: '#c9b98f', 'stroke-opacity': .25 + d.level * .2, 'stroke-width': 3, 'stroke-dasharray': '5 6' }));
  }
  if (state.trail.length > 1) {
    m.append(sv('polyline', { points: state.trail.map((p) => p.x + ',' + p.y).join(' '), fill: 'none', stroke: '#3ee0c8', 'stroke-opacity': .7,
      'stroke-width': 7, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  }
  const dr = dockEl.getBoundingClientRect();
  m.append(sv('rect', { x: dr.left + 14, y: dr.top + 4, width: dr.width - 28, height: 112, rx: 16, fill: '#1d2026', stroke: '#3ee08f', 'stroke-opacity': .8, 'stroke-width': 4 }));
  m.append(sv('path', { d: `M ${dr.left + 34} ${dr.top + 60} l 12 -16 v 12 h 10 l -12 16 v -12 z`, fill: '#3ee08f', transform: `translate(${dr.width / 2 - 40} 0)` }));
  mapRobot = sv('g', {});
  mapRobot.append(sv('circle', { r: R + 6, fill: '#e9edf2', stroke: '#0b0e13', 'stroke-width': 5 }), sv('circle', { r: 12, fill: '#4f8cff' }), sv('path', { d: `M ${R - 8} 0 L ${R - 22} -10 L ${R - 22} 10 Z`, fill: '#0b0e13' }));
  m.append(mapRobot);
  drawMapRobot();
}
function drawMapRobot() { if (mapRobot) mapRobot.setAttribute('transform', `translate(${state.x} ${state.y}) rotate(${state.a * 180 / Math.PI})`); }
function updateMeters() {
  const b = Math.round(state.battery);
  $('batFill').style.width = b + '%'; $('batTxt').textContent = b + '%';
  $('batFill').parentElement.classList.toggle('low', b < 30);
  const bin = Math.min(100, state.dockCount * 2);
  $('binFill').style.width = bin + '%'; $('binTxt').textContent = String(state.dockCount);
}
// in base si ricarica
setInterval(() => {
  if (!state.busy && state.battery < 100) { state.battery = Math.min(100, state.battery + 1.5); if (mapOn()) updateMeters(); }
}, 2000);

// ---------- avvio ----------
(async function boot() {
  try {
    const s = await api.getSettings(); state.dockPos = s.dockPos || null; state.showZones = s.showZones !== false;
    state.panelPos = s.panelPos || null; setRobotHidden(!!s.robotHidden); applyOpacity(s.opacity ?? 0.72); setCompact(!!s.panelCompact, false);
  } catch {}
  layout();
  const p = parkPoint(); state.x = p.x; state.y = p.y; drawRobot();
  try { const d = await api.dockList(); state.dockCount = d.items.length; } catch {}
  dockIdle(); updateStats();
  setMood(null);
  say('Ciao! Sono parcheggiato qui in base. Clicca la base per pulire il desktop 🧹', '', 6500);
  setTimeout(() => { if (!state.busy) setMood('sleep'); }, 7000);
  aiInit();
  refreshZones();
  setTimeout(refreshDust, 4000);
})();

// ---------- trascina e rilascia sul desktop ----------
// La finestra trasparente copre tutto lo schermo: Windows consegna a lei il rilascio delle icone.
// Lo accettiamo (come copia, così la sorgente non cancella mai niente) e chiediamo a main di
// mettere l'icona nella cella sotto il cursore, per esempio dentro un'area come «CAD & 3D».
const isFileDrag = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
for (const ev of ['dragenter', 'dragover']) {
  document.addEventListener(ev, (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
}
document.addEventListener('drop', async (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  const paths = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
  if (!paths.length) return;
  const x = e.clientX, y = e.clientY;
  let r;
  try { r = await api.deskDrop(paths, x, y); } catch (err) { r = { error: String(err.message || err) }; }
  if (r && r.error) say(r.error, '', 6000);
  else if (r && r.moved) say(r.zone ? `Messo in «${r.zone}» 👍` + (r.grown ? " (era piena: l'ho allungata)" : '') : "Fatto, l'ho messo lì 👍", '', 3000);
  await refreshIcons();
  await refreshZones();
});
