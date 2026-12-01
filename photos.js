// photos.js — CATALOGO delle foto: legge i metadati (data di scatto, fotocamera, GPS, dimensioni)
// e classifica le immagini. NON sposta, NON copia, NON cancella niente: scrive solo un indice
// (foto-indice.json) nella cartella dei dati di RoboDust.
// I file OneDrive "solo nel cloud" non vengono aperti (altrimenti Windows li scaricherebbe e
// occuperebbero spazio): per quelli si usano solo nome e data del file.
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const HOME_NAME = path.basename(require('os').homedir()).toLowerCase();   // la cartella utente non è un argomento
const crypto = require('crypto');
const { execFile } = require('child_process');

const EXT = ['.jpg', '.jpeg', '.png', '.heic', '.heif', '.webp', '.gif', '.tif', '.tiff', '.bmp'];
const CLOUD = 0x1000 | 0x40000 | 0x400000;   // offline / recall-on-open / recall-on-data-access
const SKIP_DIR = /[\\/](node_modules|\.[^\\/]+|appdata|\$recycle\.bin|(win)?robodust[^\\/]*)([\\/]|$)/i;
const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];

// ---------- elenco dei file (con gli attributi Windows, per riconoscere quelli solo nel cloud) ----------
function listImages(root) {
  return new Promise((resolve) => {
    const lit = root.replace(/'/g, "''");
    const inc = EXT.map((e) => "'" + e + "'").join(',');
    const cmd = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-ChildItem -LiteralPath '${lit}' -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object { @(${inc}) -contains $_.Extension.ToLower() } | ForEach-Object { $_.FullName + '|' + [int64]$_.Attributes + '|' + $_.Length + '|' + [int64]($_.LastWriteTimeUtc - [datetime]'1970-01-01').TotalMilliseconds }`;
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, maxBuffer: 64 << 20, timeout: 180000 }, (err, out) => {
      const list = [];
      for (const line of String(out || '').split(/\r?\n/)) {
        const p = line.split('|');
        if (p.length < 4) continue;
        const mtime = Number(p.pop()), size = Number(p.pop()), attr = Number(p.pop()), file = p.join('|');
        if (!EXT.includes(path.extname(file).toLowerCase())) continue;   // -Include non filtra con -LiteralPath
        if (SKIP_DIR.test(path.dirname(file))) continue;
        list.push({ path: file, size, mtime, cloud: !!(attr & CLOUD) });
      }
      resolve(list);
    });
  });
}

// ---------- lettura dei metadati (EXIF dentro i JPEG, dimensioni di PNG/GIF) ----------
async function readHead(file, n = 192 * 1024) {
  const fh = await fsp.open(file, 'r');
  try { const b = Buffer.alloc(n); const { bytesRead } = await fh.read(b, 0, n, 0); return b.subarray(0, bytesRead); }
  finally { await fh.close(); }
}

function parseTiff(b, t0) {
  const le = b.toString('ascii', t0, t0 + 2) === 'II';
  const u16 = (o) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
  const u32 = (o) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
  const SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
  const ifd = (off) => {
    const tags = {};
    const at = t0 + off;
    if (at + 2 > b.length) return tags;
    const n = u16(at);
    for (let i = 0; i < n; i++) {
      const e = at + 2 + i * 12;
      if (e + 12 > b.length) break;
      const tag = u16(e), type = u16(e + 2), count = u32(e + 4);
      const len = (SIZE[type] || 1) * count;
      const vo = len <= 4 ? e + 8 : t0 + u32(e + 8);
      if (vo + len > b.length) continue;
      if (type === 2) tags[tag] = b.toString('latin1', vo, vo + len).replace(/\0.*$/s, '').trim();
      else if (type === 3) tags[tag] = u16(vo);
      else if (type === 4) tags[tag] = u32(vo);
      else if (type === 5) { const r = []; for (let k = 0; k < count; k++) { const d = u32(vo + k * 8 + 4); r.push(d ? u32(vo + k * 8) / d : 0); } tags[tag] = r; }
    }
    return tags;
  };
  if (u16(t0 + 2) !== 42) return null;
  const i0 = ifd(u32(t0 + 4));
  const ex = i0[0x8769] ? ifd(i0[0x8769]) : {};
  const gp = i0[0x8825] ? ifd(i0[0x8825]) : {};
  const out = { make: i0[0x010F], model: i0[0x0110], software: i0[0x0131], taken: ex[0x9003] || ex[0x9004] || i0[0x0132], w: ex[0xA002], h: ex[0xA003] };
  const dms = (v) => (Array.isArray(v) && v.length === 3 ? v[0] + v[1] / 60 + v[2] / 3600 : null);
  const lat = dms(gp[2]), lon = dms(gp[4]);
  if (lat != null && lon != null && (lat || lon)) out.gps = { lat: +(gp[1] === 'S' ? -lat : lat).toFixed(5), lon: +(gp[3] === 'W' ? -lon : lon).toFixed(5) };
  return out;
}

function parseMeta(b) {
  if (b.length > 4 && b[0] === 0xFF && b[1] === 0xD8) {          // JPEG
    let o = 2, meta = {};
    while (o + 4 < b.length && b[o] === 0xFF) {
      const m = b[o + 1], len = b.readUInt16BE(o + 2);
      if (m === 0xE1 && b.toString('ascii', o + 4, o + 8) === 'Exif') { try { meta = { ...meta, ...(parseTiff(b, o + 10) || {}) }; } catch {} }
      else if (m >= 0xC0 && m <= 0xCF && ![0xC4, 0xC8, 0xCC].includes(m) && o + 9 < b.length) { meta.h = meta.h || b.readUInt16BE(o + 5); meta.w = meta.w || b.readUInt16BE(o + 7); }
      if (m === 0xDA) break;
      o += 2 + len;
    }
    return meta;
  }
  if (b.length > 24 && b.toString('ascii', 1, 4) === 'PNG') return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b.length > 10 && b.toString('ascii', 0, 3) === 'GIF') return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
  if (b.length > 8 && (b.toString('ascii', 0, 2) === 'II' || b.toString('ascii', 0, 2) === 'MM')) { try { return parseTiff(b, 0) || {}; } catch { return {}; } }
  return {};
}

// ---------- data, tipo e argomento ----------
const exifDate = (s) => { const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2})/.exec(s || ''); return m && +m[1] > 1980 ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]) : null; };
function nameDate(n) {
  const m = /(?:^|[^\d])(19[89]\d|20[0-4]\d)[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])(?!\d{3})/.exec(n);
  return m ? Date.UTC(+m[1], m[2] - 1, +m[3], 12) : null;
}

const RE = {
  whatsapp: /(^IMG-\d{8}-WA\d+)|whatsapp/i,
  screenshot: /screen ?shot|schermata|cattura|snip|^screenrecord|^capture/i,
  scan: /scan|scansion|fattura|ricevut|documento|patente|passaporto|carta.?d.?identit|tessera|codice.?fiscale|contratto|certificat/i,
  grafica: /logo|icon|banner|sfondo|wallpaper|sticker|emoji|avatar|favicon|sprite|mockup|render/i,
  scanner: /epson|brother|canon.*(lide|mf|pixma)|hp.*(scan|officejet|deskjet|laserjet)|fujitsu|scansnap|xerox|kyocera/i,
};
const GENERIC_DIR = /^(desktop|downloads?|documenti|documents|immagini|pictures|foto|photos|camera roll|rullino|screenshots?|riordinati|immagini salvate|saved pictures|onedrive|new folder|nuova cartella)$/i;

function classify(it, meta) {
  const n = path.basename(it.path), ext = path.extname(n).toLowerCase();
  const camera = meta.make || meta.model ? [meta.make, meta.model].filter(Boolean).join(' ').replace(/^(\w+) \1 /i, '$1 ').trim() : null;
  let tipo;
  if (RE.screenshot.test(n)) tipo = 'Screenshot';
  else if (RE.whatsapp.test(n)) tipo = 'WhatsApp';
  else if (RE.scan.test(n) || (camera && RE.scanner.test(camera))) tipo = 'Scansioni e documenti';
  else if (camera || meta.taken) tipo = 'Foto';
  else if (RE.grafica.test(n) || (meta.w && meta.h && Math.max(meta.w, meta.h) < 700) || ext === '.gif') tipo = 'Grafica e loghi';
  else if (['.heic', '.heif'].includes(ext) || /^(IMG|DSC|DCIM|PXL|P\d{7}|DSCN|DJI|GOPR)[_-]?\d/i.test(n)) tipo = 'Foto';
  else tipo = 'Immagini salvate';

  let date = exifDate(meta.taken), dateFrom = 'scatto';
  if (!date) { date = nameDate(n); dateFrom = 'nome'; }
  if (!date) { date = it.mtime; dateFrom = 'file'; }

  // "argomento": il nome della cartella in cui sta (se non è una cartella generica)
  const dirs = path.dirname(it.path).split(/[\\/]/).reverse();
  const topic = dirs.find((d) => d && !GENERIC_DIR.test(d) && !/^[a-z]:$/i.test(d) && !/^users$/i.test(d) && d.toLowerCase() !== HOME_NAME && !/^\d{4}([-_ ]\d{2})?$/.test(d)) || null;
  return {
    path: it.path, name: n, size: it.size, mtime: it.mtime, cloud: it.cloud,
    tipo, date, dateFrom, camera, gps: meta.gps || null, w: meta.w || null, h: meta.h || null,
    topic: topic && dirs.indexOf(topic) <= 3 ? topic : null,
  };
}

// ---------- scansione completa (incrementale: rilegge solo i file cambiati) ----------
async function scan(roots, indexFile, onProgress = () => {}, exclude = [], excludeNames = []) {
  let old = {};
  try { old = JSON.parse(fs.readFileSync(indexFile, 'utf8')).byPath || {}; } catch {}
  const seen = new Map();
  // sottocartelle escluse dall'utente (confronto senza maiuscole, sempre con la barra finale)
  const ex = exclude.map((d) => path.resolve(d).toLowerCase().replace(/[\\/]*$/, path.sep));
  const excluded = (p) => { const l = p.toLowerCase(); return ex.some((d) => l.startsWith(d)) || excludeNames.some((re) => re.test(p)); };   // + nomi esclusi dall'utente
  for (const r of roots) {
    if (!fs.existsSync(r)) continue;
    onProgress({ phase: 'elenco', root: r });
    for (const it of await listImages(r)) if (!excluded(it.path)) seen.set(it.path.toLowerCase(), it);
  }
  const all = [...seen.values()], byPath = {};
  let done = 0, read = 0;
  const worker = async () => {
    while (all.length) {
      const it = all.pop();
      const prev = old[it.path];
      if (prev && prev.size === it.size && prev.mtime === it.mtime && prev.cloud === it.cloud && prev.v === 2) { byPath[it.path] = prev; }
      else {
        let meta = {};
        if (!it.cloud) { try { meta = parseMeta(await readHead(it.path)); read++; } catch {} }
        byPath[it.path] = { ...classify(it, meta), v: 2 };
      }
      if (++done % 100 === 0) onProgress({ phase: 'metadati', done, total: seen.size });
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));

  // doppioni: stessa dimensione + stessa impronta (inizio e fine del file); i file solo-cloud si confrontano per nome+dimensione
  onProgress({ phase: 'doppioni' });
  const bySize = new Map();
  for (const p of Object.values(byPath)) { if (p.size < 2048) continue; const k = p.size; if (!bySize.has(k)) bySize.set(k, []); bySize.get(k).push(p); }
  for (const p of Object.values(byPath)) p.dup = null;
  for (const group of bySize.values()) {
    if (group.length < 2) continue;
    const byHash = new Map();
    for (const p of group) {
      let h;
      if (p.cloud) h = 'n:' + p.name.toLowerCase();
      else { try { h = await quickHash(p.path, p.size); } catch { continue; } }
      if (!byHash.has(h)) byHash.set(h, []);
      byHash.get(h).push(p);
    }
    for (const [h, list] of byHash) if (list.length > 1) list.forEach((p) => { p.dup = h.slice(0, 12); });
  }
  const index = { date: new Date().toISOString(), roots, byPath };
  fs.writeFileSync(indexFile, JSON.stringify(index));
  onProgress({ phase: 'fatto', total: seen.size, read });
  return index;
}

async function quickHash(file, size) {
  const fh = await fsp.open(file, 'r');
  try {
    const n = Math.min(65536, size), a = Buffer.alloc(n), z = Buffer.alloc(n);
    await fh.read(a, 0, n, 0); await fh.read(z, 0, n, Math.max(0, size - n));
    return crypto.createHash('sha1').update(a).update(z).update(String(size)).digest('hex');
  } finally { await fh.close(); }
}

function load(indexFile) { try { return JSON.parse(fs.readFileSync(indexFile, 'utf8')); } catch { return null; } }

module.exports = { scan, load, parseMeta, classify, nameDate, MESI, EXT };
