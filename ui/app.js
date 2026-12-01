'use strict';
/* RoboDust per Windows — interfaccia.
   Tutto ciò che si vede qui è solo animazione: i file veri si spostano
   SOLO quando premi «Conferma e riordina». */

const $ = (s) => document.querySelector(s);
const cv = $('#room'), ctx = cv.getContext('2d');
const BAG = '__bag';
const PALETTE = ['#5ee6c8', '#7c8cff', '#ff9ec7', '#ffd36b', '#8fe388', '#6bc8ff', '#c79bff', '#ff9f6b', '#a6e1ff', '#e6e36b', '#ff7b9c', '#9be0c0'];
const CAT_COLORS = { Immagini: '#ff9ec7', Screenshot: '#ff9ec7', Video: '#ff7b9c', Audio: '#c79bff', Documenti: '#7c8cff', 'Fogli di calcolo': '#8fe388',
  Presentazioni: '#ff9f6b', Archivi: '#ffd36b', Installer: '#6bc8ff', Codice: '#a6e1ff', 'CAD e progetti': '#5ee6c8', Backup: '#999', Collegamenti: '#9be0c0', Cartelle: '#ffd36b', Altro: '#aaa' };
const WHY = { recent: 'modificato da poco', office: 'aperto in Office', git: 'progetto git', self: 'è RoboDust', dest: 'cartella del robot',
  folders: 'è una cartella', links: 'collegamento funzionante', age: 'troppo recente', cloud: 'solo su OneDrive' };

const S = {
  rooms: [], room: null, items: [], ai: { available: false }, aiMap: {}, plan: null, phase: 'empty',
  tiles: [], bins: [], flyers: [], sparks: [], lastRun: null, W: 0, H: 0, hover: null,
};
const robot = { x: 120, y: 300, tx: 120, ty: 300, angle: 0, mood: 'idle', say: '', sayUntil: 0, blink: 0, carry: 0, queue: [], speed: 260, wob: 0 };

const fmtSize = (b) => b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b >= 1e6 ? (b / 1e6).toFixed(1) + ' MB' : b >= 1e3 ? Math.round(b / 1e3) + ' KB' : b + ' B';
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function rng(seed) { let s = seed >>> 0 || 1; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; }
function hashStr(s) { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; }
function say(text, ms = 2600) { robot.say = text; robot.sayUntil = performance.now() + ms; }

// ---------------- canvas ----------------
function resize() {
  const r = cv.parentElement.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  cv.width = r.width * dpr; cv.height = r.height * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  S.W = r.width; S.H = r.height;
  if (S.phase === 'loaded' || S.phase === 'empty') layoutTiles();
  layoutBins();
}
window.addEventListener('resize', resize);

const SHELF_H = 96;
function layoutTiles() {
  const n = S.items.length; if (!n) { S.tiles = []; return; }
  const top = SHELF_H + 30, left = 30, w = S.W - 60, h = S.H - top - 30;
  const size = Math.max(24, Math.min(52, Math.sqrt((w * h) / n) * 0.55));
  const cols = Math.max(1, Math.floor(w / (size * 1.5)));
  const rows = Math.ceil(n / cols);
  const cellW = w / cols, cellH = Math.max(size * 1.2, h / Math.max(rows, 1));
  const R = rng(hashStr(S.room?.id || 'x'));
  // ordine "a caso" ma stabile: sembra disordine vero
  const order = S.items.map((_, i) => i).sort(() => R() - 0.5);
  S.tiles = S.items.map((it, i) => {
    const k = order.indexOf(i), c = k % cols, r = Math.floor(k / cols);
    const x = left + c * cellW + cellW / 2 + (R() - 0.5) * cellW * 0.45;
    const y = top + r * cellH + cellH / 2 + (R() - 0.5) * cellH * 0.35;
    const t = { it, x, y, hx: x, hy: y, size, rot: (R() - 0.5) * 0.5, scale: 1, alpha: 1, gone: false, img: null };
    if (it.icon) { t.img = new Image(); t.img.src = it.icon; }
    return t;
  });
}

function layoutBins() {
  const keys = S.plan ? S.plan.groups.map((g) => g.key) : [];
  const n = keys.length; if (!n) { S.bins = []; return; }
  const pad = 12, w = Math.min(150, (S.W - pad * (n + 1)) / n);
  const total = n * w + (n - 1) * pad, x0 = (S.W - total) / 2;
  const old = new Map(S.bins.map((b) => [b.key, b]));
  S.bins = S.plan.groups.map((g, i) => {
    const b = old.get(g.key) || { count: 0, bounce: 0 };
    return Object.assign(b, { key: g.key, label: g.folder, color: g.color, x: x0 + i * (w + pad), y: 14, w, h: SHELF_H - 24 });
  });
}

function drawRoom(t) {
  const { W, H } = S;
  // pavimento a piastrelle
  const g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#141833'); g.addColorStop(1, '#0d1020');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#ffffff08'; ctx.lineWidth = 1;
  for (let x = 0; x < W; x += 48) { ctx.beginPath(); ctx.moveTo(x, SHELF_H); ctx.lineTo(x, H); ctx.stroke(); }
  for (let y = SHELF_H; y < H; y += 48) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
  // mensola
  ctx.fillStyle = '#1a1f3d'; ctx.fillRect(0, 0, W, SHELF_H);
  ctx.fillStyle = '#2b3160'; ctx.fillRect(0, SHELF_H - 4, W, 4);
  if (!S.bins.length) {
    ctx.fillStyle = '#9aa3d055'; ctx.font = '13px Segoe UI'; ctx.textAlign = 'center';
    ctx.fillText(S.phase === 'empty' ? 'Scegli una stanza in alto' : 'Qui compariranno le scatole delle cartelle', W / 2, SHELF_H / 2 + 4);
  }
  for (const b of S.bins) drawBin(b, t);
}

function roundRect(x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); }

function drawBin(b, t) {
  const bo = Math.sin(b.bounce * Math.PI) * 6; b.bounce = Math.max(0, b.bounce - 0.05);
  const y = b.y - bo;
  ctx.save();
  ctx.fillStyle = b.key === BAG ? '#3a3120' : '#232850';
  roundRect(b.x, y + 14, b.w, b.h - 14, 10); ctx.fill();
  ctx.fillStyle = b.color; roundRect(b.x, y + 10, b.w, 10, 5); ctx.fill();
  ctx.fillStyle = '#e9ecff'; ctx.font = '600 12px Segoe UI'; ctx.textAlign = 'center';
  let label = b.label; while (ctx.measureText(label).width > b.w - 12 && label.length > 3) label = label.slice(0, -2);
  if (label !== b.label) label += '…';
  ctx.fillText(label, b.x + b.w / 2, y + 42);
  ctx.fillStyle = b.color; ctx.font = '700 18px Segoe UI';
  ctx.fillText(b.count || '', b.x + b.w / 2, y + 64);
  ctx.restore();
}

function drawTile(tl) {
  if (tl.gone || tl.alpha <= 0) return;
  const { it } = tl; const s = tl.size * tl.scale;
  ctx.save(); ctx.globalAlpha = tl.alpha; ctx.translate(tl.x, tl.y); ctx.rotate(tl.rot);
  const hov = S.hover === tl;
  if (hov) { ctx.shadowColor = '#7c8cff'; ctx.shadowBlur = 16; }
  if (tl.img && tl.img.complete && tl.img.naturalWidth) {
    ctx.drawImage(tl.img, -s / 2, -s / 2, s, s);
  } else {
    const c = CAT_COLORS[it.category] || '#aaa';
    ctx.fillStyle = c + '33'; ctx.strokeStyle = c; ctx.lineWidth = 1.5;
    roundRect(-s / 2, -s / 2, s, s, s * 0.18); ctx.fill(); ctx.stroke();
    ctx.fillStyle = c; ctx.font = `700 ${Math.max(9, s * 0.26)}px Segoe UI`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(it.isDir ? '📁' : (it.ext || '?').slice(0, 4).toUpperCase(), 0, 1);
  }
  ctx.shadowBlur = 0;
  // badge: lucchetto, doppione, rotto, nuvola
  const badge = (txt, col) => { ctx.fillStyle = col; ctx.beginPath(); ctx.arc(s / 2 - 2, -s / 2 + 2, 8, 0, 7); ctx.fill(); ctx.fillStyle = '#0b0e1d'; ctx.font = '700 10px Segoe UI'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(txt, s / 2 - 2, -s / 2 + 3); };
  if (it.protected) badge('🔒', '#ffb86b');
  else if (it.flags?.duplicateOf) badge('2×', '#ff6b8a');
  else if (it.flags?.brokenLink) badge('✕', '#ff6b8a');
  else if (it.cloudOnly) badge('☁', '#6bc8ff');
  ctx.restore();
}

function drawRobot(t) {
  const r = 30; const { x, y } = robot;
  const moving = Math.hypot(robot.tx - x, robot.ty - y) > 2;
  robot.wob += moving ? 0.35 : 0.06;
  const bob = Math.sin(robot.wob) * (moving ? 1.6 : 1);
  ctx.save(); ctx.translate(x, y + bob);
  // ombra
  ctx.fillStyle = '#0006'; ctx.beginPath(); ctx.ellipse(0, r * 0.95, r * 0.9, r * 0.25, 0, 0, 7); ctx.fill();
  // spazzole che girano
  for (const sx of [-1, 1]) {
    ctx.save(); ctx.translate(sx * r * 0.7, r * 0.75); ctx.rotate(t / (moving ? 60 : 400) * sx);
    ctx.strokeStyle = '#5ee6c8aa'; ctx.lineWidth = 2;
    for (let k = 0; k < 3; k++) { ctx.rotate(2.09); ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(9, 0); ctx.stroke(); }
    ctx.restore();
  }
  // corpo
  const body = ctx.createRadialGradient(-r * 0.3, -r * 0.4, r * 0.2, 0, 0, r * 1.1);
  body.addColorStop(0, '#ffffff'); body.addColorStop(0.6, '#dfe5ff'); body.addColorStop(1, '#9aa6e0');
  ctx.fillStyle = body; ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.fill();
  // antenna con lucina
  ctx.strokeStyle = '#9aa6e0'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(0, -r); ctx.lineTo(0, -r - 12); ctx.stroke();
  const think = robot.mood === 'think';
  const glow = think ? (Math.sin(t / 120) > 0 ? '#ffd36b' : '#7c8cff') : '#5ee6c8';
  ctx.fillStyle = glow; ctx.shadowColor = glow; ctx.shadowBlur = 14; ctx.beginPath(); ctx.arc(0, -r - 14, 5, 0, 7); ctx.fill(); ctx.shadowBlur = 0;
  // visiera
  ctx.fillStyle = '#141833'; roundRect(-r * 0.72, -r * 0.42, r * 1.44, r * 0.72, r * 0.36); ctx.fill();
  // occhi: guardano dove va il robot
  const lx = Math.cos(robot.angle) * 3, ly = Math.sin(robot.angle) * 2;
  robot.blink = robot.blink > 0 ? robot.blink - 1 : (Math.random() < 0.006 ? 8 : 0);
  ctx.fillStyle = '#5ee6c8'; ctx.shadowColor = '#5ee6c8'; ctx.shadowBlur = 10;
  for (const ex of [-r * 0.32, r * 0.32]) {
    ctx.beginPath();
    if (robot.mood === 'happy') { ctx.lineWidth = 3; ctx.strokeStyle = '#5ee6c8'; ctx.arc(ex + lx, -r * 0.02 + ly, 6, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke(); }
    else if (robot.blink > 0) { ctx.fillRect(ex - 6 + lx, -r * 0.08 + ly, 12, 2.5); }
    else { ctx.ellipse(ex + lx, -r * 0.06 + ly, 5, think ? 3 : 6.5, 0, 0, 7); ctx.fill(); }
  }
  ctx.shadowBlur = 0;
  // guance
  ctx.fillStyle = '#ff9ec755'; ctx.beginPath(); ctx.arc(-r * 0.62, r * 0.42, 5, 0, 7); ctx.arc(r * 0.62, r * 0.42, 5, 0, 7); ctx.fill();
  // pancia: quante cose ha in pancia
  if (robot.carry) { ctx.fillStyle = '#7c8cff'; ctx.font = '700 11px Segoe UI'; ctx.textAlign = 'center'; ctx.fillText(robot.carry, 0, r * 0.62); }
  ctx.restore();

  // fumetto
  const now = performance.now();
  if (robot.say && now < robot.sayUntil) {
    ctx.font = '600 13px Segoe UI';
    const tw = Math.min(320, ctx.measureText(robot.say).width) + 22;
    let bx = Math.min(Math.max(8, x - tw / 2), S.W - tw - 8), by = y - r - 64;
    if (by < SHELF_H + 4) by = y + r + 20;
    ctx.fillStyle = '#ffffffee'; roundRect(bx, by, tw, 30, 12); ctx.fill();
    ctx.fillStyle = '#141833'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(robot.say, bx + 11, by + 15, tw - 22);
  }
}

function drawFx() {
  for (const f of S.flyers) {
    const k = f.k, ease = k * k * (3 - 2 * k);
    const x = f.x0 + (f.x1 - f.x0) * ease, y = f.y0 + (f.y1 - f.y0) * ease - Math.sin(k * Math.PI) * 120;
    ctx.save(); ctx.globalAlpha = 1 - k * 0.3; ctx.fillStyle = f.color; ctx.translate(x, y); ctx.rotate(k * 6);
    roundRect(-8, -8, 16, 16, 4); ctx.fill(); ctx.restore();
  }
  for (const p of S.sparks) { ctx.globalAlpha = Math.max(0, p.life); ctx.fillStyle = p.c; ctx.fillRect(p.x, p.y, p.s, p.s); }
  ctx.globalAlpha = 1;
}

function step(dt, t) {
  // robot verso il bersaglio
  const dx = robot.tx - robot.x, dy = robot.ty - robot.y, d = Math.hypot(dx, dy);
  if (d > 1) {
    const v = Math.min(d, robot.speed * dt);
    robot.x += (dx / d) * v; robot.y += (dy / d) * v;
    const a = Math.atan2(dy, dx); robot.angle += Math.atan2(Math.sin(a - robot.angle), Math.cos(a - robot.angle)) * 0.2;
  } else if (robot.queue.length && S.phase === 'collecting') {
    pickUp(robot.queue.shift());
  } else if (S.phase === 'collecting' && !robot.queue.length && !S.flyers.length) {
    finishCollect();
  } else if (S.phase === 'loaded' || S.phase === 'empty' || S.phase === 'review' || S.phase === 'done') {
    // gironzola
    if (Math.random() < 0.01) { robot.tx = 60 + Math.random() * (S.W - 120); robot.ty = SHELF_H + 60 + Math.random() * (S.H - SHELF_H - 120); }
  }
  // oggetti risucchiati
  for (const tl of S.tiles) if (tl.sucking) {
    tl.x += (robot.x - tl.x) * 0.25; tl.y += (robot.y - tl.y) * 0.25; tl.scale *= 0.85; tl.rot += 0.3;
    if (tl.scale < 0.1) { tl.sucking = false; tl.gone = true; }
  }
  for (const f of S.flyers) f.k = Math.min(1, f.k + dt * 1.6);
  for (const f of S.flyers.filter((f) => f.k >= 1)) {
    const b = S.bins.find((b) => b.key === f.key); if (b) { b.count++; b.bounce = 1; }
    burst(f.x1, f.y1, f.color, 6); robot.carry = Math.max(0, robot.carry - 1);
  }
  S.flyers = S.flyers.filter((f) => f.k < 1);
  for (const p of S.sparks) { p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 300 * dt; p.life -= dt * 1.4; }
  S.sparks = S.sparks.filter((p) => p.life > 0);
}

function burst(x, y, c, n = 10) {
  for (let i = 0; i < n; i++) S.sparks.push({ x, y, vx: (Math.random() - 0.5) * 260, vy: -Math.random() * 260, life: 1, c, s: 2 + Math.random() * 3 });
}

let last = performance.now();
function frame(t) {
  const dt = Math.min(0.05, (t - last) / 1000); last = t;
  step(dt, t);
  drawRoom(t);
  for (const tl of S.tiles) drawTile(tl);
  drawRobot(t);
  drawFx();
  requestAnimationFrame(frame);
}

// tooltip con il nome del file
cv.addEventListener('mousemove', (e) => {
  const r = cv.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
  S.hover = S.tiles.find((tl) => !tl.gone && Math.abs(tl.x - mx) < tl.size / 2 && Math.abs(tl.y - my) < tl.size / 2) || null;
  const tip = $('#tip');
  if (S.hover) {
    const it = S.hover.it;
    let txt = `${it.name} · ${it.isDir ? 'cartella' : fmtSize(it.size)}`;
    if (it.protected) txt += ` · non lo tocco: ${WHY[it.protected]}`;
    else if (it.flags.duplicateOf) txt += ` · doppione di ${it.flags.duplicateOf}`;
    else if (it.flags.brokenLink) txt += ' · collegamento rotto';
    tip.textContent = txt; tip.hidden = false;
    tip.style.left = Math.min(mx + 14, S.W - 330) + 'px'; tip.style.top = (my + 16) + 'px';
  } else tip.hidden = true;
});
cv.addEventListener('mouseleave', () => { S.hover = null; $('#tip').hidden = true; });
cv.addEventListener('click', () => { if (S.phase !== 'collecting') { robot.mood = 'happy'; say(['Ciao!', 'Bip bup!', 'Pronto a pulire!', 'Solletico!'][Math.floor(Math.random() * 4)], 1500); setTimeout(() => robot.mood = 'idle', 1200); } });

// ---------------- stanze ----------------
async function loadRooms() {
  S.rooms = await robo.rooms();
  const nav = $('#rooms'); nav.innerHTML = '';
  for (const r of S.rooms) {
    const b = document.createElement('button'); b.textContent = r.name; b.onclick = () => openRoom(r.id); b.dataset.id = r.id; nav.append(b);
  }
}

async function openRoom(id) {
  if (S.phase === 'thinking' || S.phase === 'collecting') return;
  S.room = S.rooms.find((r) => r.id === id);
  document.querySelectorAll('#rooms button').forEach((b) => b.classList.toggle('on', b.dataset.id === id));
  showPanel('setup'); S.plan = null; S.bins = []; S.phase = 'loaded';
  $('#roomInfo').textContent = 'Guardo cosa c\'è…'; $('#goBtn').disabled = true;
  robot.mood = 'think'; say('Do un\'occhiata…', 4000);
  try {
    S.items = id === 'demo' ? await robo.demoItems() : await robo.scan(id, scanOpts());
  } catch (e) { S.items = []; $('#roomInfo').textContent = 'Non riesco a leggere questa stanza: ' + e.message; robot.mood = 'idle'; return; }
  layoutTiles();
  robot.mood = 'idle';
  const movable = S.items.filter((i) => !i.protected).length;
  const dups = S.items.filter((i) => i.flags?.duplicateOf).length, broken = S.items.filter((i) => i.flags?.brokenLink).length;
  $('#roomInfo').innerHTML = `${esc(S.room.dir || 'Stanza finta per provare: nessun file vero viene toccato.')}<br><b>${S.items.length}</b> oggetti, <b>${movable}</b> che posso riordinare` +
    (dups ? `, <b>${dups}</b> doppioni` : '') + (broken ? `, <b>${broken}</b> collegamenti rotti` : '') + '.';
  $('#goBtn').disabled = movable === 0;
  say(movable ? `Vedo ${movable} cose da sistemare!` : 'Qui è già tutto in ordine!', 3000);
  const ban = $('#banner');
  if (S.room.cloud) {
    ban.hidden = false;
    ban.textContent = 'Questa cartella è sincronizzata con OneDrive: gli spostamenti valgono anche sugli altri PC collegati. Puoi sempre annullare dalla Cronologia.';
  } else ban.hidden = true;
}

function scanOpts() {
  return { includeFolders: $('#optFolders').checked, includeLinks: $('#optLinks').checked, minAgeDays: Number($('#optAge').value) };
}
for (const id of ['#optFolders', '#optLinks', '#optAge']) $(id).addEventListener('change', () => { if (S.room) openRoom(S.room.id); });

// ---------------- IA locale ----------------
async function detectAI(wanted) {
  const box = $('#ai'), sel = $('#aiModel');
  $('#aiText').textContent = 'Cerco l\'IA locale…';
  S.ai = await robo.aiDetect(wanted);
  box.classList.toggle('on', S.ai.available);
  if (S.ai.available) {
    $('#aiText').textContent = 'IA locale · offline';
    sel.hidden = false; sel.innerHTML = S.ai.models.map((m) => `<option value="${esc(m.name)}" ${m.name === S.ai.model ? 'selected' : ''}>${esc(m.name)} (${m.gb} GB)</option>`).join('');
  } else {
    $('#aiText').textContent = 'IA spenta · uso le regole'; sel.hidden = true;
    box.title = (S.ai.error || '') + ' — installa Ollama (ollama.com) e scarica un modello, es. «ollama pull qwen3:8b».';
    $('#optAI').checked = false; $('#optAI').disabled = true;
  }
}
$('#aiModel').addEventListener('change', async (e) => { await robo.setSettings({ model: e.target.value }); await detectAI(e.target.value); say('Cervello cambiato!', 1800); });
robo.onAiProgress((d, t) => { if (S.phase === 'thinking') say(`Sto pensando… ${d}/${t}`, 60000); });

// ---------------- pulizia ----------------
$('#goBtn').addEventListener('click', start);

async function start() {
  if (!S.items.length) return;
  const cands = S.items.filter((i) => !i.protected);
  S.aiMap = {};
  if ($('#optAI').checked && S.ai.available) {
    const forAI = cands.filter((i) => !i.flags.duplicateOf && !i.flags.brokenLink && !(i.flags.oldInstaller && S.room.id === 'downloads'));
    S.phase = 'thinking'; robot.mood = 'think'; say(`Sto pensando… 0/${forAI.length}`, 60000);
    robot.tx = S.W / 2; robot.ty = SHELF_H + 80;
    try { S.aiMap = await robo.aiGroup(forAI.map((i) => ({ name: i.name, category: i.category }))); }
    catch { say('Il cervello fa i capricci, uso le regole', 2500); }
  }
  buildPlan(cands);
  layoutBins();
  // percorso del robot: il vicino più vicino ogni volta
  const todo = S.tiles.filter((tl) => !tl.it.protected);
  const path = []; let cx = robot.x, cy = robot.y;
  while (todo.length) {
    let bi = 0, bd = Infinity;
    todo.forEach((tl, i) => { const d = (tl.x - cx) ** 2 + (tl.y - cy) ** 2; if (d < bd) { bd = d; bi = i; } });
    const tl = todo.splice(bi, 1)[0]; path.push(tl); cx = tl.x; cy = tl.y;
  }
  let len = 0; for (let i = 1; i < path.length; i++) len += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
  robot.speed = Math.max(280, len / 16);  // ~16 secondi di spettacolo, anche con tanti file
  robot.queue = path; S.phase = 'collecting'; robot.mood = 'work';
  say('Al lavoro!', 1500);
  if (path.length) { robot.tx = path[0].x; robot.ty = path[0].y; }
}

function pickUp(tl) {
  tl.sucking = true; robot.carry++;
  burst(tl.x, tl.y, '#ffffff', 4);
  const entry = S.plan.byId.get(tl.it.id);
  const b = S.bins.find((b) => b.key === entry?.key);
  if (b) S.flyers.push({ x0: robot.x, y0: robot.y, x1: b.x + b.w / 2, y1: b.y + 40, k: 0, color: b.color, key: b.key });
  const next = robot.queue[0];
  if (next) { robot.tx = next.x; robot.ty = next.y; }
  if (Math.random() < 0.06) say(['Gnam!', 'Questo va di là', 'Ecco fatto', 'Che disordine!', 'Bip!'][Math.floor(Math.random() * 5)], 1200);
}

function finishCollect() {
  S.phase = 'review'; robot.mood = 'happy'; say('Ecco il piano! Controlla tu.', 3500);
  setTimeout(() => { if (robot.mood === 'happy') robot.mood = 'idle'; }, 2500);
  renderReview();
}

function buildPlan(cands) {
  const groups = new Map();
  const byId = new Map();
  const add = (key, folder, it, reason) => {
    if (!groups.has(key)) groups.set(key, { key, folder, entries: [], open: key === BAG });
    const e = { it, key, on: true, reason }; groups.get(key).entries.push(e); byId.set(it.id, e);
  };
  for (const it of cands) {
    if (it.flags.duplicateOf) add(BAG, 'Sacchetto (30 giorni)', it, 'doppione di ' + it.flags.duplicateOf);
    else if (it.flags.brokenLink) add(BAG, 'Sacchetto (30 giorni)', it, 'collegamento rotto');
    else if (it.flags.oldInstaller && S.room.id === 'downloads') add(BAG, 'Sacchetto (30 giorni)', it, 'installer vecchio');
    else { const f = S.aiMap[it.name] || it.category; add('f:' + f.toLowerCase(), f, it); }
  }
  // gruppi grandi prima, sacchetto in fondo
  const list = [...groups.values()].sort((a, b) => (a.key === BAG) - (b.key === BAG) || b.entries.length - a.entries.length);
  list.forEach((g, i) => g.color = g.key === BAG ? '#ffb86b' : PALETTE[i % PALETTE.length]);
  S.plan = { groups: list, byId };
}

// ---------------- pannello ----------------
function showPanel(which) { for (const id of ['setup', 'review', 'done']) $('#' + id).hidden = id !== which; }

function renderReview() {
  showPanel('review');
  const wrap = $('#groups'); wrap.innerHTML = '';
  for (const g of S.plan.groups) {
    const div = document.createElement('div'); div.className = 'group' + (g.key === BAG ? ' bag' : '') + (g.open ? '' : ' closed');
    const head = document.createElement('div'); head.className = 'ghead';
    head.innerHTML = `<span class="sw" style="background:${g.color}"></span>`;
    if (g.key === BAG) { const s = document.createElement('b'); s.textContent = 'Sacchetto'; s.title = 'Cartella recuperabile: dopo 30 giorni va nel Cestino di Windows'; s.style.flex = '1'; head.append(s); }
    else {
      const inp = document.createElement('input'); inp.type = 'text'; inp.value = g.folder; inp.title = 'Puoi rinominare la cartella';
      inp.oninput = () => { g.folder = inp.value; const b = S.bins.find((b) => b.key === g.key); if (b) b.label = inp.value; };
      head.append(inp);
    }
    const n = document.createElement('span'); n.className = 'n'; head.append(n);
    const fold = document.createElement('button'); fold.className = 'fold'; fold.textContent = g.open ? '▾' : '▸';
    fold.onclick = () => { g.open = !g.open; div.classList.toggle('closed', !g.open); fold.textContent = g.open ? '▾' : '▸'; };
    head.append(fold);
    const ul = document.createElement('ul'); ul.className = 'gitems';
    const upd = () => { const on = g.entries.filter((e) => e.on); n.textContent = `${on.length}/${g.entries.length} · ${fmtSize(on.reduce((s, e) => s + e.it.size, 0))}`; updateSum(); };
    for (const e of g.entries) {
      const li = document.createElement('li');
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = e.on;
      cb.onchange = () => { e.on = cb.checked; li.classList.toggle('off', !e.on); upd(); };
      li.append(cb);
      if (e.it.icon) { const im = document.createElement('img'); im.src = e.it.icon; li.append(im); }
      else { const ph = document.createElement('span'); ph.className = 'ph'; ph.style.background = CAT_COLORS[e.it.category] || '#888'; li.append(ph); }
      const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = e.it.name; nm.title = e.it.path + ' — clic per vederlo in Esplora risorse';
      nm.onclick = () => { if (!S.room.dir) return; robo.reveal(e.it.path); };
      li.append(nm);
      if (e.reason) { const w = document.createElement('span'); w.className = 'why'; w.textContent = e.reason; li.append(w); }
      ul.append(li);
    }
    div.append(head, ul); wrap.append(div); upd();
  }
  const skipped = S.items.filter((i) => i.protected);
  const det = $('#skipped'); det.hidden = !skipped.length;
  det.querySelector('summary').textContent = `Non tocco ${skipped.length} oggetti`;
  det.querySelector('ul').innerHTML = skipped.map((i) => `<li>${esc(i.name)} — ${esc(WHY[i.protected] || i.protected)}</li>`).join('');
  updateSum();
}

function updateSum() {
  const all = S.plan.groups.flatMap((g) => g.entries.filter((e) => e.on));
  const bag = S.plan.groups.find((g) => g.key === BAG)?.entries.filter((e) => e.on) || [];
  const folders = S.plan.groups.filter((g) => g.key !== BAG && g.entries.some((e) => e.on)).length;
  $('#reviewSum').innerHTML = `Sposto <b>${all.length - bag.length}</b> oggetti in <b>${folders}</b> cartelle dentro «Riordinati»` +
    (bag.length ? ` e <b>${bag.length}</b> nel sacchetto (${fmtSize(bag.reduce((s, e) => s + e.it.size, 0))})` : '') + '. Togli la spunta a quello che vuoi lasciare dov\'è.' +
    (Object.keys(S.aiMap).length ? `<br>Cartelle scelte dall'IA locale (${esc(S.ai.model)}).` : '');
  $('#applyBtn').disabled = !all.length;
}

$('#cancelBtn').addEventListener('click', () => { say('Va bene, lascio tutto com\'era', 2000); openRoom(S.room.id); });

$('#applyBtn').addEventListener('click', async () => {
  const entries = S.plan.groups.flatMap((g) => g.entries.filter((e) => e.on).map((e) => ({ e, g })));
  $('#applyBtn').disabled = true;
  let res;
  if (S.room.id === 'demo') {
    res = { runId: null, moved: entries.map(({ e }) => ({ name: e.it.name, size: e.it.size, kind: e.key === BAG ? 'bag' : 'sort' })), failed: [] };
  } else {
    const items = entries.map(({ e, g }) => ({ path: e.it.path, folder: g.key === BAG ? null : g.folder, toBag: g.key === BAG }));
    try { res = await robo.apply(S.room.id, { mode: 'sort', items }); }
    catch (err) { say('Ops, qualcosa non va', 2500); $('#applyBtn').disabled = false; alertBox(err.message); return; }
  }
  S.lastRun = res.runId;
  showDone(res);
});

function alertBox(msg) { const b = $('#banner'); b.hidden = false; b.textContent = msg; setTimeout(() => (b.hidden = !S.room?.cloud), 6000); }

async function showDone(res) {
  S.phase = 'done'; showPanel('done'); robot.mood = 'happy';
  for (let i = 0; i < 6; i++) setTimeout(() => burst(Math.random() * S.W, SHELF_H + Math.random() * 100, PALETTE[i % PALETTE.length], 18), i * 140);
  const sorted = res.moved.filter((m) => m.kind === 'sort').length, bagged = res.moved.filter((m) => m.kind === 'bag');
  const freed = bagged.reduce((s, m) => s + (m.size || 0), 0);
  $('#doneStats').innerHTML =
    `<div class="stat"><b>${sorted}</b><span>riordinati</span></div><div class="stat"><b>${bagged.length}</b><span>nel sacchetto</span></div>` +
    `<div class="stat"><b>${fmtSize(freed)}</b><span>di doppioni e scarti</span></div><div class="stat"><b>${res.failed.length}</b><span>saltati</span></div>`;
  $('#doneFail').innerHTML = res.failed.map((f) => `<li>${esc(f.name)}: ${esc(f.reason)}</li>`).join('');
  $('#undoBtn').hidden = !res.runId; $('#openSortedBtn').hidden = !res.runId;
  $('#quip').textContent = S.room.id === 'demo' ? 'Questa era una prova: nessun file è stato toccato.' : '';
  const stats = { riordinati: sorted, nel_sacchetto: bagged.length, cartelle: S.plan.groups.filter((g) => g.key !== BAG).map((g) => g.folder).slice(0, 6) };
  say('Tutto in ordine!', 3000);
  if (S.ai.available) { const q = await robo.aiQuip(stats).catch(() => ''); if (q && S.phase === 'done') { $('#quip').textContent = (S.room.id === 'demo' ? '(prova) ' : '') + q; say(q.slice(0, 60), 5000); } }
}

$('#againBtn').addEventListener('click', () => openRoom(S.room.id));
$('#openSortedBtn').addEventListener('click', () => robo.openSorted(S.room.id));
$('#undoBtn').addEventListener('click', async () => {
  if (!S.lastRun) return;
  const r = await robo.undo(S.lastRun); S.lastRun = null;
  say(`Rimesso a posto ${r.restored} oggetti`, 3000);
  openRoom(S.room.id);
  if (r.failed.length) alertBox('Non ho potuto rimettere: ' + r.failed.map((f) => f.name).join(', '));
});

// ---------------- cronologia e sacchetto ----------------
$('#histBtn').addEventListener('click', openHist);
$('#histClose').addEventListener('click', () => ($('#hist').hidden = true));

async function openHist() {
  $('#hist').hidden = false;
  const bag = await robo.bagInfo();
  $('#bag').innerHTML = `<b>Sacchetto</b>: ${bag.count} oggetti · ${fmtSize(bag.size)}<br><span class="muted">Le cose restano qui ${bag.days} giorni, poi vanno nel Cestino di Windows, da dove puoi ancora recuperarle.</span>
    <div class="actions"><button class="ghost" id="bagOpen">Apri sacchetto</button><button class="ghost danger" id="bagEmpty" ${bag.count ? '' : 'disabled'}>Sposta tutto nel Cestino ora</button></div>`;
  $('#bagOpen').onclick = () => robo.bagOpen();
  $('#bagEmpty').onclick = async () => { await robo.bagEmpty(); openHist(); };
  const h = await robo.history();
  const list = $('#histList');
  list.innerHTML = h.length ? '' : '<p class="muted">Ancora nessuna pulizia.</p>';
  for (const run of h) {
    const d = document.createElement('div'); d.className = 'run';
    const when = new Date(run.date).toLocaleString('it-IT', { dateStyle: 'medium', timeStyle: 'short' });
    const bagN = run.moved.filter((m) => m.kind === 'bag').length;
    d.innerHTML = `<div><b>${esc(run.room || '')}</b> · ${when}<p class="muted">${run.moved.length - bagN} riordinati, ${bagN} nel sacchetto${run.undone ? ' · <i>annullata</i>' : ''}</p></div>`;
    if (!run.undone) {
      const b = document.createElement('button'); b.className = 'ghost'; b.textContent = 'Annulla';
      b.onclick = async () => { b.disabled = true; const r = await robo.undo(run.id); say(`Rimesso a posto ${r.restored} oggetti`, 2500); openHist(); if (S.room && S.room.id !== 'demo' && S.phase !== 'collecting') openRoom(S.room.id); };
      d.append(b);
    }
    list.append(d);
  }
}

// ---------------- avvio ----------------
(async () => {
  resize(); requestAnimationFrame(frame);
  robot.x = robot.tx = S.W / 2; robot.y = robot.ty = S.H / 2;
  say('Ciao! Sono Dusty. Scegli una stanza da pulire.', 4000);
  await loadRooms();
  detectAI();
})();
