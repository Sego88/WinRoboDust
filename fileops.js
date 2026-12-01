// fileops.js — l'UNICO file di RoboDust che cambia qualcosa sul disco.
// Regola d'oro: niente viene mai cancellato. I file vengono SPOSTATI
// (in cartelle ordinate oppure nel "sacchetto" recuperabile) e ogni
// spostamento viene registrato, cosi si puo annullare.
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const RECENT_MS = 10 * 60 * 1000;          // non tocca cose modificate negli ultimi 10 minuti
const BAG_DAYS = 30;                       // il sacchetto tiene le cose per 30 giorni
const OLD_INSTALLER_DAYS = 30;
const SORT_FOLDER = 'Riordinati';
const FILE_ATTRIBUTE_OFFLINE = 0x1000;
const FILE_ATTRIBUTE_RECALL_ON_OPEN = 0x40000;
const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS = 0x400000;

let BASE = null;        // %LOCALAPPDATA%\RoboDust
let hooks = { trashItem: null, readShortcutLink: null };
let lastScan = new Map(); // percorso -> item (solo questi si possono spostare)

function init(baseDir, h = {}) {
  BASE = baseDir;
  hooks = { ...hooks, ...h };
  fs.mkdirSync(path.join(BASE, 'Sacchetto'), { recursive: true });
}
const bagRoot = () => path.join(BASE, 'Sacchetto');
const historyFile = () => path.join(BASE, 'cronologia.json');

function log(line) {
  try { fs.appendFileSync(path.join(BASE, 'robodust.log'), `${new Date().toISOString()} ${line}\n`); } catch {}
}

// ---------- categorie ----------
const CATS = [
  ['Immagini', 'jpg jpeg png gif bmp webp heic heif tif tiff svg ico raw cr2 nef avif'],
  ['Video', 'mp4 mov avi mkv wmv webm m4v mpg mpeg'],
  ['Audio', 'mp3 wav flac m4a aac ogg wma opus'],
  ['Documenti', 'pdf doc docx odt rtf txt md log epub pages'],
  ['Fogli di calcolo', 'xls xlsx xlsm xlsb csv ods numbers'],
  ['Presentazioni', 'ppt pptx pps ppsx odp key'],
  ['Archivi', 'zip rar 7z tar gz tgz bz2 xz iso cab'],
  ['Installer', 'exe msi msix msixbundle appx appxbundle'],
  ['Codice', 'php js ts jsx tsx py sql json html htm css xml yml yaml java c cpp h cs bat cmd ps1 sh ipynb ini cfg toml'],
  ['CAD e progetti', 'dwg dxf dwf step stp stl ifc rvt rfa skp 3dm obj fbx igs iges sldprt sldasm'],
  ['Backup', 'bak old tmp backup'],
  ['Collegamenti', 'lnk url website'],
];
const EXT2CAT = {};
for (const [cat, exts] of CATS) for (const e of exts.split(' ')) EXT2CAT[e] = cat;
const SCREENSHOT_RE = /(screenshot|screen shot|schermata|cattura|snip|istantanea)/i;

function categoryOf(name, isDir) {
  if (isDir) return 'Cartelle';
  const ext = path.extname(name).slice(1).toLowerCase();
  const cat = EXT2CAT[ext] || 'Altro';
  if (cat === 'Immagini' && SCREENSHOT_RE.test(name)) return 'Screenshot';
  return cat;
}

// ---------- utilita ----------
function psAttributes(dir) {
  // Legge gli attributi Windows (serve per capire se un file e solo nel cloud OneDrive).
  return new Promise((resolve) => {
    const lit = dir.replace(/'/g, "''");
    const cmd = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-ChildItem -LiteralPath '${lit}' -Force | ForEach-Object { $_.Name + '|' + [int64]$_.Attributes }`;
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, maxBuffer: 16 << 20, timeout: 20000 }, (err, out) => {
      const map = new Map();
      if (!err && out) for (const line of out.split(/\r?\n/)) {
        const i = line.lastIndexOf('|');
        if (i > 0) map.set(line.slice(0, i), Number(line.slice(i + 1)));
      }
      resolve(map);
    });
  });
}

async function dirSize(dir, budget = { n: 4000 }) {
  let total = 0;
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    if (--budget.n < 0) break;
    const p = path.join(dir, e.name);
    try {
      if (e.isDirectory()) total += await dirSize(p, budget);
      else if (e.isFile()) total += (await fsp.stat(p)).size;
    } catch {}
  }
  return total;
}

function hashFile(p) {
  return new Promise((resolve) => {
    const h = crypto.createHash('sha1');
    const s = fs.createReadStream(p);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', () => resolve(null));
  });
}

// nome di cartella sicuro: niente percorsi, niente caratteri vietati da Windows
function safeFolder(name) {
  if (!name || typeof name !== 'string') return '';
  let n = name.replace(/[<>:"\/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[. ]+|[. ]+$/g, '');
  if (!n || /^\.+$/.test(n) || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(n)) return '';
  return n.slice(0, 60);
}

function isRemote(p) { return /^\\\\|^[a-z]+:\/\//i.test(p || ''); }

// ---------- scansione ----------
// Non cambia niente: legge solo.
async function scan(roomDir, opts = {}) {
  const now = Date.now();
  const includeLinks = !!opts.includeLinks;
  const includeFolders = opts.includeFolders !== false;
  const minAgeDays = Number(opts.minAgeDays || 0);
  const selfNames = new Set((opts.selfNames || []).map((s) => s.toLowerCase()));

  const names = await fsp.readdir(roomDir);
  const attrs = await psAttributes(roomDir);

  // file di blocco di Office (~$documento.docx) => documento aperto
  const officeLocks = names.filter((n) => n.startsWith('~$')).map((n) => n.slice(2).toLowerCase());
  const isOpenInOffice = (n) => officeLocks.some((r) => { const l = n.toLowerCase(); return l.endsWith(r) && l.length - r.length <= 2; });

  const items = [];
  for (const name of names) {
    const low = name.toLowerCase();
    if (low === 'desktop.ini' || low === 'thumbs.db' || name.startsWith('~$')) continue;
    const full = path.join(roomDir, name);
    let st;
    try { st = await fsp.lstat(full); } catch { continue; }
    const isDir = st.isDirectory();
    const attr = attrs.get(name) || 0;
    const cloudOnly = !!(attr & (FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS | FILE_ATTRIBUTE_RECALL_ON_OPEN));
    const item = {
      id: crypto.createHash('md5').update(full).digest('hex').slice(0, 12),
      name, path: full, isDir,
      ext: isDir ? '' : path.extname(name).slice(1).toLowerCase(),
      size: isDir ? 0 : st.size,
      mtime: st.mtimeMs,
      category: categoryOf(name, isDir),
      cloudOnly,
      protected: null,   // motivo per cui il robot NON lo prende
      flags: {},         // duplicateOf, brokenLink, oldInstaller
    };

    if (isDir) item.size = cloudOnly ? 0 : await dirSize(full);

    // collegamenti: rotti?
    if (item.ext === 'lnk' && hooks.readShortcutLink) {
      try {
        const t = hooks.readShortcutLink(full).target;
        item.linkTarget = t || '';
        if (t && !isRemote(t) && !fs.existsSync(t)) item.flags.brokenLink = true;
      } catch {}
    }
    if (item.category === 'Installer' && now - item.mtime > OLD_INSTALLER_DAYS * 864e5) item.flags.oldInstaller = true;

    // protezioni
    if (selfNames.has(low)) item.protected = 'self';
    else if (name === SORT_FOLDER) item.protected = 'dest';
    else if (now - item.mtime < RECENT_MS) item.protected = 'recent';
    else if (!isDir && isOpenInOffice(name)) item.protected = 'office';
    else if (isDir && fs.existsSync(path.join(full, '.git'))) item.protected = 'git';
    else if (isDir && !includeFolders) item.protected = 'folders';
    else if (item.category === 'Collegamenti' && !includeLinks && !item.flags.brokenLink) item.protected = 'links';
    else if (minAgeDays > 0 && now - item.mtime < minAgeDays * 864e5) item.protected = 'age';

    items.push(item);
  }

  // doppioni: stessa dimensione + stesso contenuto (non scarica file che sono solo nel cloud)
  const bySize = new Map();
  for (const it of items) {
    if (it.isDir || it.cloudOnly || it.size <= 0 || it.size > 2 * 1024 ** 3) continue;
    if (!bySize.has(it.size)) bySize.set(it.size, []);
    bySize.get(it.size).push(it);
  }
  for (const group of bySize.values()) {
    if (group.length < 2) continue;
    const byHash = new Map();
    for (const it of group) {
      const h = await hashFile(it.path);
      if (!h) continue;
      if (!byHash.has(h)) byHash.set(h, []);
      byHash.get(h).push(it);
    }
    for (const same of byHash.values()) {
      if (same.length < 2) continue;
      // l'originale: nome piu corto, poi il piu vecchio
      same.sort((a, b) => a.name.length - b.name.length || a.mtime - b.mtime);
      for (const dup of same.slice(1)) dup.flags.duplicateOf = same[0].name;
    }
  }

  lastScan = new Map(items.map((it) => [it.path, { ...it, room: roomDir }]));
  return items;
}

// ---------- spostamenti ----------
async function exists(p) { try { await fsp.lstat(p); return true; } catch { return false; } }

async function uniqueTarget(dir, name) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let cand = path.join(dir, name);
  for (let i = 2; await exists(cand); i++) cand = path.join(dir, `${base} (${i})${ext}`);
  return cand;
}

async function moveSafe(from, to) {
  try {
    await fsp.rename(from, to);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    // disco diverso: copia, verifica, poi rimuove l'originale
    await fsp.cp(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
    await fsp.rm(from, { recursive: true });
  }
}

function recheck(it) {
  // ricontrolla subito prima di agire: se qualcosa e cambiato, non si tocca
  let st;
  try { st = fs.lstatSync(it.path); } catch { return 'sparito'; }
  if (Math.abs(st.mtimeMs - it.mtime) > 2000) return 'modificato durante la pulizia';
  if (Date.now() - st.mtimeMs < RECENT_MS) return 'modificato da poco';
  if (it.isDir && fs.existsSync(path.join(it.path, '.git'))) return 'progetto git';
  return null;
}

function readHistory() {
  try { return JSON.parse(fs.readFileSync(historyFile(), 'utf8')); } catch { return []; }
}
function writeHistory(h) { fs.writeFileSync(historyFile(), JSON.stringify(h.slice(-50), null, 1)); }

// ---- una pulizia "a passi": il robot sposta un file alla volta mentre ci passa sopra ----
const runs = new Map(); // runId -> voce di cronologia in corso

function beginRun(meta = {}) {
  let runId = new Date().toISOString().replace(/[:.]/g, '-');
  while (runs.has(runId)) runId += 'x';
  runs.set(runId, { id: runId, date: new Date().toISOString(), room: meta.room, roomDir: meta.roomDir, mode: meta.mode || 'sort', dest: meta.dest, moved: [], failedCount: 0, undone: false });
  return runId;
}

// req = { path, folder, toBag } -> { ok, move } | { ok:false, reason }
async function moveOne(runId, req) {
  const run = runs.get(runId);
  if (!run) return { ok: false, name: path.basename(req.path || ''), reason: 'pulizia non avviata' };
  const fail = (reason, it) => { run.failedCount++; return { ok: false, path: req.path, name: it ? it.name : path.basename(req.path || ''), reason }; };
  const it = lastScan.get(req.path);
  if (!it) return fail('non fa parte della scansione');
  if (it.protected && !(it.protected === 'links' && it.flags.brokenLink)) return fail('protetto', it);
  const why = recheck(it);
  if (why) return fail(why, it);

  const toBag = run.mode === 'bag' || req.toBag;
  const targetDir = toBag ? path.join(bagRoot(), runId) : path.join(run.dest, safeFolder(req.folder) || it.category);
  try {
    if (!toBag && path.resolve(targetDir).toLowerCase().startsWith(path.resolve(it.path).toLowerCase() + path.sep)) throw new Error('destinazione dentro se stesso');
    await fsp.mkdir(targetDir, { recursive: true });
    const to = await uniqueTarget(targetDir, it.name);
    await moveSafe(it.path, to);
    const m = { from: it.path, to, name: it.name, size: it.size, kind: toBag ? 'bag' : 'sort', category: it.category, folder: toBag ? null : path.basename(targetDir) };
    run.moved.push(m);
    lastScan.delete(it.path);
    // salva subito: se il PC si spegne a meta, la cronologia c'e' gia'
    saveRun(run);
    return { ok: true, move: m };
  } catch (e) {
    return fail(e.code === 'EBUSY' || e.code === 'EPERM' ? 'in uso da un altro programma' : (e.message || String(e)), it);
  }
}

function saveRun(run) {
  if (!run.moved.length) return;
  const h = readHistory();
  const i = h.findIndex((e) => e.id === run.id);
  if (i >= 0) h[i] = run; else h.push(run);
  writeHistory(h);
}

function endRun(runId) {
  const run = runs.get(runId);
  if (!run) return null;
  runs.delete(runId);
  saveRun(run);
  log(`RUN ${run.mode} moved=${run.moved.length} failed=${run.failedCount}`);
  return run;
}

// plan = { mode: 'sort'|'bag', dest, items: [{ path, folder, toBag }] }
async function apply(plan) {
  const runId = beginRun(plan);
  const moved = [], failed = [];
  for (const req of plan.items || []) {
    const r = await moveOne(runId, req);
    if (r.ok) moved.push(r.move); else failed.push(r);
  }
  endRun(runId);
  return { runId, moved, failed };
}

// rimette a posto UN solo file di una pulizia
async function undoItem(runId, to) {
  const h = readHistory();
  const entry = h.find((e) => e.id === runId);
  const m = entry && entry.moved.find((x) => x.to === to && !x.restored);
  if (!m) return { ok: false, reason: 'non trovato' };
  if (!(await exists(m.to))) return { ok: false, reason: 'non si trova piu' };
  if (await exists(m.from)) return { ok: false, reason: 'al suo posto ora c\'e un altro file' };
  await fsp.mkdir(path.dirname(m.from), { recursive: true });
  await moveSafe(m.to, m.from);
  m.restored = true;
  try { await fsp.rmdir(path.dirname(m.to)); } catch {}
  if (entry.moved.every((x) => x.restored)) entry.undone = true;
  writeHistory(h);
  const live = runs.get(runId); if (live) { const lm = live.moved.find((x) => x.to === to); if (lm) lm.restored = true; }
  log(`UNDO1 ${runId} ${m.name}`);
  return { ok: true };
}

async function undo(runId) {
  const h = readHistory();
  const entry = h.find((e) => e.id === runId);
  if (!entry || entry.undone) return { restored: 0, failed: [{ name: '-', reason: 'niente da annullare' }] };
  let restored = 0; const failed = [];
  for (const m of [...entry.moved].reverse()) {
    if (m.restored) continue;
    try {
      if (!(await exists(m.to))) { failed.push({ name: m.name, reason: 'non si trova piu (spostato o svuotato)' }); continue; }
      if (await exists(m.from)) { failed.push({ name: m.name, reason: 'al suo posto ora c\'e un altro file' }); continue; }
      await fsp.mkdir(path.dirname(m.from), { recursive: true });
      await moveSafe(m.to, m.from);
      restored++;
      // rimuove le cartelle rimaste vuote (rmdir fallisce se non sono vuote: sicuro)
      try { await fsp.rmdir(path.dirname(m.to)); } catch {}
    } catch (e) { failed.push({ name: m.name, reason: e.message }); }
  }
  if (entry.dest) { try { await fsp.rmdir(entry.dest); } catch {} }
  entry.undone = true; entry.restored = restored;
  writeHistory(h);
  log(`UNDO ${runId} restored=${restored} failed=${failed.length}`);
  return { restored, failed };
}

// ---------- sacchetto ----------
async function bagInfo() {
  let runs = [];
  try { runs = (await fsp.readdir(bagRoot(), { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name); } catch {}
  let count = 0, size = 0;
  for (const r of runs) {
    const d = path.join(bagRoot(), r);
    try { const n = await fsp.readdir(d); count += n.length; size += await dirSize(d); } catch {}
  }
  return { count, size, runs: runs.length, dir: bagRoot(), days: BAG_DAYS };
}

// Passa al Cestino di Windows (recuperabile anche da li) le buste piu vecchie di 30 giorni,
// oppure tutte se all=true.
async function emptyBag(all = false) {
  if (!hooks.trashItem) return 0;
  let n = 0;
  let runs = [];
  try { runs = await fsp.readdir(bagRoot(), { withFileTypes: true }); } catch {}
  for (const d of runs) {
    if (!d.isDirectory()) continue;
    const p = path.join(bagRoot(), d.name);
    const st = await fsp.stat(p);
    if (!all && Date.now() - st.mtimeMs < BAG_DAYS * 864e5) continue;
    try { await hooks.trashItem(p); n++; } catch (e) { log(`TRASH fail ${p} ${e.message}`); }
  }
  if (n) log(`BAG -> Cestino: ${n} buste`);
  return n;
}

module.exports = { safeFolder, init, scan, apply, beginRun, moveOne, endRun, undoItem, undo, readHistory, bagInfo, emptyBag, categoryOf, SORT_FOLDER, CATS };
