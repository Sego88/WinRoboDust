// photo-ai.js — l'IA locale GUARDA le foto e le organizza per argomento.
// Usa un modello "con la vista" di Ollama che gira sul tuo PC (es. qwen3.5): le immagini
// non escono dal computer (connessione solo su 127.0.0.1).
// Non sposta, non copia, non cancella: scrive solo le etichette in foto-ia.json.
// I file OneDrive "solo nel cloud" non vengono MAI aperti (Windows li scaricherebbe).
'use strict';
const fs = require('fs');
const { execFile } = require('child_process');
const llm = require('./llm');

const HOST = 'http://127.0.0.1:11434';
const CATS = ['Persone e famiglia', 'Bambini', 'Animali', 'Natura e paesaggi', 'Viaggi e città', 'Casa e interni',
  'Cibo', 'Auto e mezzi', 'Lavoro e cantiere', 'Documenti e testo', 'Schermate e app', 'Disegni e grafica',
  'Eventi e feste', 'Sport e tempo libero', 'Oggetti', 'Altro'];
const SCHEMA = {
  type: 'object',
  properties: {
    categoria: { type: 'string', enum: CATS },
    descrizione: { type: 'string' },
    tag: { type: 'array', items: { type: 'string' } },
    persone: { type: 'integer' },
    luogo: { type: 'string', enum: ['interno', 'esterno', 'nessuno'] },
  },
  required: ['categoria', 'descrizione', 'tag', 'persone', 'luogo'],
};
const PROMPT = 'Guarda questa immagine e catalogala per un archivio fotografico di famiglia. Rispondi in italiano:\n'
  + '- categoria: la più adatta tra quelle ammesse;\n'
  + '- descrizione: cosa si vede, al massimo 14 parole, senza iniziare con "immagine di" o "foto di";\n'
  + '- tag: da 3 a 6 parole chiave brevi in minuscolo (oggetti, luoghi, attività, colori importanti);\n'
  + '- persone: quante persone si vedono (0 se nessuna);\n'
  + '- luogo: interno, esterno, oppure nessuno se è una schermata, un disegno o un documento.';
const CLOUD = 0x1000 | 0x40000 | 0x400000;
const key = (p) => p.size + '|' + p.mtime;

function create({ file, thumb, onProgress = () => {}, model = () => null }) {
  let data = {};
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const st = { running: false, stop: false, model: null, done: 0, total: 0, errors: 0, current: null, secs: null, error: null };
  let dirty = 0;
  const save = () => { try { fs.writeFileSync(file, JSON.stringify(data)); dirty = 0; } catch {} };

  // un modello di Ollama che sa guardare le immagini (capacità "vision")
  async function visionModel() {
    const s = await llm.detect();
    if (!s.available && !s.models.length) throw new Error('Ollama non risponde: è installato e acceso?');
    const names = s.models.map((m) => m.name);
    const pref = ['qwen3.5', 'qwen2.5vl', 'qwen3-vl', 'gemma3', 'llama3.2-vision', 'minicpm-v', 'llava'];
    names.sort((a, b) => (pref.findIndex((p) => a.startsWith(p)) + 1 || 99) - (pref.findIndex((p) => b.startsWith(p)) + 1 || 99));
    const chosen = model();                       // quello scelto in «Configura l'IA» va provato per primo
    if (chosen && names.includes(chosen)) names.unshift(...names.splice(names.indexOf(chosen), 1));
    for (const n of names) {
      try {
        const r = await fetch(`${HOST}/api/show`, { method: 'POST', body: JSON.stringify({ model: n }) });
        const j = await r.json();
        if ((j.capabilities || []).includes('vision')) return n;
      } catch {}
    }
    throw new Error('Nessun modello con la vista in Ollama. Installane uno, ad esempio: ollama pull qwen3.5');
  }

  // ricontrolla gli attributi appena prima di aprire i file: se nel frattempo sono andati "solo nel cloud", si saltano
  function cloudNow(paths) {
    return new Promise((resolve) => {
      const list = paths.map((p) => "'" + p.replace(/'/g, "''") + "'").join(',');
      const cmd = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; foreach($p in @(${list})){ try { [int64](Get-Item -LiteralPath $p -Force -ErrorAction Stop).Attributes } catch { -1 } }`;
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, maxBuffer: 8 << 20, timeout: 60000 }, (err, out) => {
        const v = String(out || '').trim().split(/\r?\n/).map(Number);
        resolve(paths.map((_p, i) => (v.length === paths.length ? v[i] < 0 || !!(v[i] & CLOUD) : true)));
      });
    });
  }

  async function look(model, jpeg) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 120000);
    try {
      const r = await fetch(`${HOST}/api/chat`, {
        method: 'POST', signal: ctl.signal, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, stream: false, think: false, keep_alive: '10m', format: SCHEMA, options: { temperature: 0.1 },
          messages: [{ role: 'user', content: PROMPT, images: [jpeg.toString('base64')] }] }),
      });
      if (!r.ok) throw new Error((await r.text()).slice(0, 200));
      const j = JSON.parse((await r.json()).message?.content || '{}');
      const tag = [...new Set((j.tag || []).map((x) => String(x).toLowerCase().trim().slice(0, 30)).filter(Boolean))].slice(0, 6);
      return {
        cat: CATS.includes(j.categoria) ? j.categoria : 'Altro',
        desc: String(j.descrizione || '').trim().replace(/^(immagine|foto(grafia)?) (di|che mostra) /i, '').slice(0, 140),
        tag, pers: Math.max(0, Math.min(99, j.persone | 0)), luogo: j.luogo || null,
      };
    } finally { clearTimeout(t); }
  }

  // le foto ancora da guardare: solo sul PC, non già fatte (stessa dimensione e data), un solo esemplare per doppione
  function pending(index) {
    const out = [], dupSeen = new Set();
    for (const p of Object.values(index.byPath)) {
      if (p.cloud) continue;
      const d = data[p.path];
      if (d && d.k === key(p)) { if (p.dup) dupSeen.add(p.dup); continue; }
      if (p.dup) {
        const twin = Object.values(index.byPath).find((o) => o.dup === p.dup && data[o.path] && data[o.path].k === key(o));
        if (twin) { data[p.path] = { ...data[twin.path], k: key(p) }; dirty++; continue; }
        if (dupSeen.has(p.dup)) continue;
        dupSeen.add(p.dup);
      }
      out.push(p);
    }
    return out.sort((a, b) => b.date - a.date);   // prima le più recenti
  }

  async function run(index) {
    if (st.running) return { error: 'Sto già guardando le foto.' };
    Object.assign(st, { running: true, stop: false, done: 0, errors: 0, error: null, current: null });
    try {
      st.model = await visionModel();
      const todo = pending(index);
      st.total = todo.length;
      onProgress(status());
      const t0 = Date.now();
      for (let i = 0; i < todo.length && !st.stop; i += 25) {
        const batch = todo.slice(i, i + 25);
        const cloud = await cloudNow(batch.map((p) => p.path));
        for (let j = 0; j < batch.length && !st.stop; j++) {
          const p = batch[j];
          st.current = p.path;
          if (!cloud[j]) {
            try {
              const jpeg = await thumb(p.path);
              if (jpeg) { data[p.path] = { k: key(p), ...(await look(st.model, jpeg)) }; dirty++; }
            } catch (e) { st.errors++; if (/model|ollama|ECONNREFUSED|fetch failed/i.test(e.message) && st.errors > 5) throw e; }
          }
          st.done++;
          st.secs = (Date.now() - t0) / 1000 / st.done;
          if (dirty >= 10) save();
          onProgress(status());
        }
      }
      // le copie dei doppioni prendono le etichette dell'originale
      pending(index);
    } catch (e) { st.error = e.message; } finally {
      save();
      st.running = false; st.current = null;
      onProgress(status());
    }
    return status();
  }

  function status() {
    return { running: st.running, model: st.model, done: st.done, total: st.total, errors: st.errors, error: st.error,
      current: st.current, eta: st.running && st.secs ? Math.round(st.secs * (st.total - st.done)) : null, stopped: st.stop };
  }

  // per la finestra: solo le etichette delle foto ancora nel catalogo e non cambiate
  function labels(index) {
    const out = {};
    if (!index) return out;
    for (const p of Object.values(index.byPath)) { const d = data[p.path]; if (d && d.k === key(p)) out[p.path] = d; }
    return out;
  }
  function todoCount(index) { return index ? Object.values(index.byPath).filter((p) => !p.cloud && !(data[p.path] && data[p.path].k === key(p))).length : 0; }

  return { run, stop: () => { st.stop = true; }, status, labels, todoCount, CATS };
}

module.exports = { create, CATS };
