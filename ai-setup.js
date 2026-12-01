// ai-setup.js — prima configurazione dell'IA locale.
// Guarda com'è fatto il PC (RAM, scheda video, spazio libero), controlla se Ollama e un modello
// ci sono già e, se manca qualcosa, consiglia e scarica il modello giusto per quel computer.
// Un solo modello "con la vista" (qwen3.5) serve sia al robot (nomi dei file) sia al catalogo foto.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');
const llm = require('./llm');

const HOST = 'http://127.0.0.1:11434';
const OLLAMA_SETUP_URL = 'https://ollama.com/download/OllamaSetup.exe';

// taglie di qwen3.5 (tutte vedono le immagini). GB = download dalla pagina ufficiale di Ollama.
const MODELS = [
  { name: 'qwen3.5:9b', gb: 6.6, label: 'Grande · il più preciso', need: 'scheda video con almeno 8 GB' },
  { name: 'qwen3.5:4b', gb: 3.3, label: 'Medio · buon equilibrio', need: 'scheda video da 4 GB, oppure 16 GB di RAM' },
  { name: 'qwen3.5:2b', gb: 2.7, label: 'Piccolo · per PC leggeri', need: '8 GB di RAM' },
  { name: 'qwen3.5:0.8b', gb: 1.2, label: 'Mini · per PC datati', need: 'meno di 8 GB di RAM (più impreciso)' },
];

function ps(cmd, timeout = 20000) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; ' + cmd],
      { windowsHide: true, timeout, maxBuffer: 4 << 20 }, (_e, out) => resolve(String(out || '').trim()));
  });
}

// schede video con la loro memoria dedicata (dal registro: Win32_VideoController si ferma a 4 GB)
async function gpus() {
  const out = await ps(`$r=@(); Get-ItemProperty 'HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue | Where-Object { $_.DriverDesc } | ForEach-Object {
    $m = $_.'HardwareInformation.qwMemorySize'; if ($m -eq $null) { $m = $_.'HardwareInformation.MemorySize' }
    if ($m -is [byte[]]) { if ($m.Length -ge 8) { $m = [BitConverter]::ToInt64($m,0) } else { $m = [BitConverter]::ToUInt32($m,0) } }
    $r += [pscustomobject]@{ name = $_.DriverDesc; vram = [int64]$m } }; $r | ConvertTo-Json -Compress`);
  let list = [];
  try { list = JSON.parse(out || '[]'); } catch {}
  if (!Array.isArray(list)) list = [list];
  const seen = new Set();
  return list.filter((g) => g && g.name && !/basic|remote|virtual|parsec|meta/i.test(g.name) && !seen.has(g.name) && seen.add(g.name))
    .map((g) => ({ name: g.name, vramGB: +((Number(g.vram) || 0) / 2 ** 30).toFixed(1) }));
}

function freeGB(dir) {
  try { const s = fs.statfsSync(dir); return +((s.bavail * s.bsize) / 2 ** 30).toFixed(1); } catch { return null; }
}

async function hardware() {
  const g = await gpus();
  const best = g.reduce((a, b) => (b.vramGB > (a ? a.vramGB : -1) ? b : a), null);
  const modelsDir = process.env.OLLAMA_MODELS || path.join(os.homedir(), '.ollama', 'models');
  return {
    cpu: (os.cpus()[0] || {}).model || '?', cores: os.cpus().length,
    ramGB: Math.round(os.totalmem() / 2 ** 30),
    gpus: g, vramGB: best && best.vramGB >= 1 ? best.vramGB : 0,
    freeGB: freeGB(fs.existsSync(modelsDir) ? modelsDir : os.homedir()),
  };
}

// il consiglio: sulla scheda video il modello corre; senza, gira sul processore e conviene stare piccoli
function recommend(hw) {
  const v = hw.vramGB, r = hw.ramGB;
  let name, why;
  if (v >= 8 && r >= 12) { name = 'qwen3.5:9b'; why = `la scheda video ha ${v} GB: il modello grande ci sta tutto e va veloce`; }
  else if (v >= 4 && r >= 8) { name = 'qwen3.5:4b'; why = `la scheda video ha ${v} GB: il modello medio ci sta`; }
  else if (r >= 16) { name = 'qwen3.5:4b'; why = `nessuna scheda video adatta, ma ${r} GB di RAM bastano per il modello medio (più lento)`; }
  else if (r >= 8) { name = 'qwen3.5:2b'; why = `${r} GB di RAM: meglio il modello piccolo`; }
  else { name = 'qwen3.5:0.8b'; why = `solo ${r} GB di RAM: va bene solo il modello mini`; }
  // se manca lo spazio su disco scendo di taglia
  let i = MODELS.findIndex((m) => m.name === name);
  while (hw.freeGB != null && i < MODELS.length - 1 && MODELS[i].gb + 2 > hw.freeGB) { i++; why += ' (scelto più piccolo per lo spazio libero su disco)'; }
  return { name: MODELS[i].name, why };
}

function ollamaExe() {
  const c = [path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe'), 'C:\\Program Files\\Ollama\\ollama.exe'];
  return c.find((p) => fs.existsSync(p)) || null;
}

async function api(p, body, ms = 5000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(HOST + p, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), signal: ctl.signal }); return r.ok ? await r.json() : null; }
  catch { return null; } finally { clearTimeout(t); }
}

// cosa c'è già: Ollama installato/acceso e i modelli con la "vista"
async function status() {
  const s = await llm.detect();                 // se Ollama è installato ma spento, lo accende
  const installed = !!ollamaExe() || s.available || s.models.length > 0;
  const models = [];
  for (const m of s.models) {
    const j = await api('/api/show', { model: m.name });
    models.push({ ...m, vision: !!(j && (j.capabilities || []).includes('vision')), params: j && j.details ? j.details.parameter_size : null });
  }
  return { installed, running: s.error !== 'Ollama non trovato o spento', models };
}

async function check() {
  const hw = await hardware();
  const st = await status();
  return { hw, ...st, rec: recommend(hw), catalog: MODELS };
}

// scarica l'installatore ufficiale di Ollama e lo avvia (l'utente vede la sua finestra di installazione)
async function installOllama(onProgress) {
  const dest = path.join(os.tmpdir(), 'OllamaSetup.exe');
  const r = await fetch(OLLAMA_SETUP_URL);
  if (!r.ok || !r.body) throw new Error('Download di Ollama non riuscito (' + r.status + ')');
  const total = Number(r.headers.get('content-length')) || 0;
  const f = fs.createWriteStream(dest);
  let done = 0;
  for await (const chunk of r.body) {
    f.write(chunk); done += chunk.length;
    onProgress({ phase: 'ollama-download', done, total });
  }
  await new Promise((res) => f.end(res));
  onProgress({ phase: 'ollama-install' });
  await new Promise((res, rej) => { const p = spawn(dest, [], { detached: false, stdio: 'ignore' }); p.on('error', rej); p.on('exit', res); });
  // l'installatore di solito avvia Ollama da solo; altrimenti lo accendo io
  for (let i = 0; i < 60; i++) {
    if (await api('/api/tags', null, 1500)) return true;
    if (i === 5 || i === 30) await llm.detect();
    await new Promise((res) => setTimeout(res, 2000));
  }
  throw new Error('Ollama è installato ma non risponde: riavvia il PC e riapri WinRoboDust.');
}

// scarica il modello con Ollama, con l'avanzamento
let pullCtl = null;
async function pull(model, onProgress) {
  pullCtl = new AbortController();
  const r = await fetch(HOST + '/api/pull', { method: 'POST', body: JSON.stringify({ model, stream: true }), signal: pullCtl.signal });
  if (!r.ok || !r.body) throw new Error('Ollama non ha accettato il download: ' + (await r.text()).slice(0, 200));
  let buf = '';
  const dec = new TextDecoder();
  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let j; try { j = JSON.parse(line); } catch { continue; }
      if (j.error) throw new Error(j.error);
      onProgress({ phase: 'pull', status: j.status, done: j.completed || 0, total: j.total || 0 });
      if (j.status === 'success') return true;
    }
  }
  return true;
}
const cancel = () => { if (pullCtl) pullCtl.abort(); };

module.exports = { check, installOllama, pull, cancel, recommend, MODELS };
