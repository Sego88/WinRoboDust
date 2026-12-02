// llm.js — il "cervello" del robot: un modello che gira SUL TUO PC tramite Ollama.
// Funziona offline. Al modello arrivano solo i NOMI dei file (mai il contenuto),
// e la connessione resta su 127.0.0.1: niente esce dal computer.
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const HOST = 'http://127.0.0.1:11434';
// in ordine di preferenza: buoni in italiano e abbastanza leggeri
const PREFERRED = ['qwen3:8b', 'qwen3.5', 'qwen3', 'qwen2.5', 'llama3.1', 'llama3', 'gemma3', 'mistral'];

let state = { available: false, model: null, models: [], error: null };

async function get(url, ms = 2500) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(url, { signal: ctl.signal }); return r.ok ? await r.json() : null; }
  catch { return null; } finally { clearTimeout(t); }
}

function findOllamaExe() {
  const cands = [
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe'),
    'C:\\Program Files\\Ollama\\ollama.exe',
  ];
  return cands.find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || 'ollama';
}

async function startServer() {
  try {
    // Meglio il lanciatore ufficiale («ollama app.exe»): avvia il server nascosto. Lanciando
    // «ollama serve» staccato e senza console, i suoi processi figli (ricerca della scheda video)
    // aprivano ciascuno una finestra di terminale all'avvio del PC.
    const exe = findOllamaExe();
    const tray = path.join(path.dirname(exe), 'ollama app.exe');
    const p = fs.existsSync(tray)
      ? spawn(tray, [], { detached: true, stdio: 'ignore', windowsHide: true })
      // senza lanciatore: console nascosta che i figli ereditano (niente finestre; si chiude con WinRoboDust)
      : spawn(exe, ['serve'], { stdio: 'ignore', windowsHide: true });
    p.on('error', () => {});
    p.unref();
  } catch { return false; }
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (await get(`${HOST}/api/tags`, 1000)) return true;
  }
  return false;
}

function pickModel(names, wanted) {
  if (wanted && names.includes(wanted)) return wanted;
  for (const pref of PREFERRED) {
    const hit = names.find((n) => n === pref || n.startsWith(pref + ':') || n.startsWith(pref));
    if (hit) return hit;
  }
  // altrimenti il modello piu piccolo disponibile (niente modelli da 20+ GB per una pulizia)
  return names[0] || null;
}

async function detect(wanted) {
  let tags = await get(`${HOST}/api/tags`);
  if (!tags) { await startServer(); tags = await get(`${HOST}/api/tags`, 4000); }
  if (!tags) { state = { available: false, model: null, models: [], error: 'Ollama non trovato o spento' }; return state; }
  const models = (tags.models || [])
    .filter((m) => !/embed/i.test(m.name))
    .sort((a, b) => a.size - b.size)
    .map((m) => ({ name: m.name, gb: +(m.size / 1e9).toFixed(1) }));
  const model = pickModel(models.map((m) => m.name), wanted);
  state = { available: !!model, model, models, error: model ? null : 'Nessun modello scaricato in Ollama', tps: state.tps || null };
  return state;
}

// La risposta arriva a pezzi (stream) mentre il modello scrive: cosi' i tok/s si aggiornano dal vivo
// (ogni pezzo e' circa un token) e alla fine si usa il conto esatto di Ollama.
async function streamChat(body, signal) {
  const r = await fetch(`${HOST}/api/chat`, { method: 'POST', signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, stream: true }) });
  if (!r.ok) { const e = new Error((await r.text()).slice(0, 200)); e.status = r.status; throw e; }
  const dec = new TextDecoder();
  let buf = '', out = '', n = 0, t1 = 0;
  const line = (l) => {
    if (!l.trim()) return;
    let j; try { j = JSON.parse(l); } catch { return; }
    if (j.error) throw new Error(String(j.error).slice(0, 200));
    const piece = j.message?.content || '';
    if (piece) {
      out += piece; n++;
      if (!t1) t1 = Date.now();
      const s = (Date.now() - t1) / 1000;
      if (n > 3 && s > 0.5) state.tps = Math.round(n / s);
    }
    if (j.done && j.eval_count && j.eval_duration) state.tps = Math.round(j.eval_count / (j.eval_duration / 1e9));
  };
  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { line(buf.slice(0, i)); buf = buf.slice(i + 1); }
  }
  line(buf);
  return out;
}

async function chat(messages, format, { timeoutMs = 180000, temperature = 0.2 } = {}) {
  if (!state.available) throw new Error('IA locale non disponibile');
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  const body = { model: state.model, think: false, keep_alive: '5m', format, options: { temperature }, messages };
  try {
    let text;
    try { text = await streamChat(body, ctl.signal); }
    catch (e) {
      // alcuni modelli non accettano "think": riprova senza
      if (!/think/i.test(e.message)) throw e;
      const { think, ...rest } = body;
      text = await streamChat(rest, ctl.signal);
    }
    return text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  } finally { clearTimeout(t); }
}

const GROUP_SCHEMA = {
  type: 'object',
  properties: {
    groups: { type: 'array', items: { type: 'object', properties: {
      folder: { type: 'string' }, files: { type: 'array', items: { type: 'string' } },
    }, required: ['folder', 'files'] } },
  },
  required: ['groups'],
};

const SYSTEM = `Sei il cervello di un robottino che riordina il desktop di Windows.
Ricevi un elenco di nomi di file (uno per riga, con il tipo tra parentesi quadre).
Raggruppali per ARGOMENTO in cartelle con nomi brevi e chiari in italiano (1-3 parole, es. "Bollette", "Lavoro", "Casa", "Viaggi", "Foto", "Universita").
Regole:
- usa ESATTAMENTE i nomi dei file ricevuti, senza modificarli e senza inventarne;
- ogni file in una sola cartella;
- preferisci poche cartelle (al massimo 10) e riusa queste se adatte: {{EXISTING}};
- se un file non ha un argomento chiaro, mettilo nella cartella del suo tipo.`;

// items: [{ name, category }] -> Map(name -> folder)
async function groupByTopic(items, onProgress = () => {}) {
  const out = new Map();
  const folders = new Set();
  const BATCH = 40;
  for (let i = 0; i < items.length; i += BATCH) {
    const batch = items.slice(i, i + BATCH);
    const valid = new Set(batch.map((b) => b.name));
    const list = batch.map((b) => `${b.name} [${b.category}]`).join('\n');
    const sys = SYSTEM.replace('{{EXISTING}}', folders.size ? [...folders].join(', ') : 'nessuna per ora');
    try {
      const txt = await chat([{ role: 'system', content: sys }, { role: 'user', content: list }], GROUP_SCHEMA);
      const j = JSON.parse(txt);
      for (const g of j.groups || []) {
        const folder = String(g.folder || '').trim().slice(0, 60);
        if (!folder) continue;
        for (const f of g.files || []) {
          if (valid.has(f) && !out.has(f)) { out.set(f, folder); folders.add(folder); }
        }
      }
    } catch (e) { /* il lotto resta con le categorie per tipo */ }
    onProgress(Math.min(items.length, i + BATCH), items.length);
  }
  return out;
}

// RIORDINO RISPETTOSO: l'utente ha gia' le sue aree sul desktop; per ogni icona rimasta fuori
// l'IA sceglie l'area piu' affine (o nessuna). areas: [{name, members:[nomi]}], items: [{name, kind}]
// -> Map(nome icona -> nome area | null)
const AREA_SCHEMA = {
  type: 'object',
  properties: { assign: { type: 'array', items: { type: 'object', properties: { file: { type: 'string' }, area: { type: 'string' } }, required: ['file', 'area'] } } },
  required: ['assign'],
};
async function pickAreas(areas, items) {
  const out = new Map();
  const names = new Set(areas.map((a) => a.name));
  const sys = `Sei il cervello di un robottino che riordina il desktop di Windows.
L'utente ha gia' diviso le icone in AREE (riquadri con un nome); dentro ogni area vedi le icone che ci ha messo.
Ti do le icone rimaste FUORI dalle aree. Per ognuna scegli l'area piu' adatta, guardando il nome dell'area
e soprattutto che cosa l'utente ci ha gia' messo dentro (es. un programma CAD va dove ci sono gli altri programmi CAD).
Se nessuna area c'entra davvero, rispondi "NESSUNA". Usa ESATTAMENTE i nomi dei file e delle aree ricevuti.`;
  const ctx = areas.map((a) => `AREA «${a.name}»: ${a.members.slice(0, 25).join(', ') || '(vuota)'}`).join('\n');
  for (let i = 0; i < items.length; i += 40) {
    const batch = items.slice(i, i + 40), valid = new Set(batch.map((b) => b.name));
    const list = batch.map((b) => `${b.name} [${b.kind}]`).join('\n');
    try {
      const txt = await chat([{ role: 'system', content: sys }, { role: 'user', content: `${ctx}\n\nICONE FUORI DALLE AREE:\n${list}` }], AREA_SCHEMA, { timeoutMs: 60000 });
      for (const a of JSON.parse(txt).assign || []) {
        if (!valid.has(a.file) || out.has(a.file)) continue;
        const area = String(a.area || '').trim();
        if (names.has(area)) out.set(a.file, area);
        else if (/^nessuna$/i.test(area)) out.set(a.file, null);
      }
    } catch { /* il lotto resta alle regole */ }
  }
  return out;
}

// una battuta del robot alla fine, in italiano
async function quip(stats) {
  try {
    const txt = await chat([
      { role: 'system', content: 'Sei un robottino aspirapolvere simpatico che ha appena riordinato un desktop. Rispondi con UNA sola frase breve (max 20 parole) in italiano, spiritosa e gentile, senza emoji.' },
      { role: 'user', content: JSON.stringify(stats) },
    ], undefined, { timeoutMs: 45000, temperature: 0.8 });
    return txt.split('\n')[0].replace(/^["«]|["»]$/g, '').slice(0, 160);
  } catch { return null; }
}

// Gruppi per i collegamenti, divisi per tipo di software
const APP_GROUPS = ['Browser', 'Sviluppo', 'Giochi', 'Musica e video', 'Grafica e 3D', 'Ufficio e finanza', 'Comunicazione', 'Utilita', 'Lavoro', 'Altro'];

const SAY_SCHEMA = {
  type: 'object',
  properties: { items: { type: 'array', items: { type: 'object', properties: { file: { type: 'string' }, text: { type: 'string' }, group: { type: 'string' } }, required: ['file', 'text', 'group'] } } },
  required: ['items'],
};

// Per ogni elemento che il robot raccoglie: una battuta e, per i collegamenti, il tipo di software.
// Al modello arrivano solo il NOME e (per i collegamenti) il nome del programma di destinazione.
async function comments(list) {
  const out = {};
  if (!list.length) return out;
  const lines = list.map((x) => (x.target ? `${x.name}  [programma: ${x.target}]` : x.name));
  try {
    const txt = await chat([
      { role: 'system', content: 'Sei un robottino aspirapolvere spiritoso che pulisce il desktop di Windows. Per OGNI elemento ricevuto:\n'
        + '- "text": una battuta in italiano (massimo 14 parole), ironica ma gentile, legata a quel file o programma (es. "definitivo", "(1)", screenshot, installer, giochi, browser). Al massimo una emoji.\n'
        + `- "group": il tipo di software o file, scelto tra: ${APP_GROUPS.join(', ')}.\n`
        + 'In "file" ripeti il nome esattamente come lo ricevi, senza la parte tra parentesi quadre.' },
      { role: 'user', content: lines.join('\n') },
    ], SAY_SCHEMA, { timeoutMs: 120000, temperature: 0.8 });
    const valid = new Set(list.map((x) => x.name));
    for (const c of JSON.parse(txt).items || []) {
      if (!valid.has(c.file)) continue;
      const g = APP_GROUPS.find((a) => a.toLowerCase() === String(c.group || '').toLowerCase()) || 'Altro';
      out[c.file] = { text: String(c.text || '').slice(0, 140), group: g };
    }
  } catch {}
  return out;
}

module.exports = { detect, groupByTopic, pickAreas, quip, comments, APP_GROUPS, getState: () => state };
