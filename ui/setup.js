'use strict';
// Finestra «Configura l'IA»: mostra il PC, cosa c'è già in Ollama e il modello consigliato; scarica se serve.
const $ = (id) => document.getElementById(id);
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const gb = (b) => (b / 2 ** 30).toFixed(b > 10 * 2 ** 30 ? 0 : 1) + ' GB';

let info = null, choice = null;   // choice = { kind: 'have'|'pull', name }

function stat(value, label) { const d = el('div', 'stat'); d.innerHTML = `<b>${esc(value)}</b><span>${esc(label)}</span>`; return d; }

function render() {
  const { hw, installed, running, models, rec, catalog } = info;
  const h = $('hw'); h.innerHTML = '';
  h.append(stat(hw.ramGB + ' GB', 'memoria RAM'));
  const g = hw.gpus.find((x) => x.vramGB === hw.vramGB) || hw.gpus[0];
  h.append(stat(hw.vramGB ? hw.vramGB + ' GB' : 'nessuna dedicata', g ? g.name : 'scheda video'));
  h.append(stat(hw.cores + ' core', hw.cpu.replace(/\s+/g, ' ').slice(0, 40)));
  if (hw.freeGB != null) h.append(stat(hw.freeGB + ' GB', 'spazio libero'));

  $('ollama').innerHTML = installed
    ? (running ? '<span class="ok">● Installato e acceso.</span>' : '<span class="warn">● Installato ma non risponde.</span> Provo ad accenderlo quando scarichi.')
    : '<span class="warn">● Non installato.</span> Lo scarico da <b>ollama.com</b> (circa 1 GB, gratis e open source) e ti apro il suo installatore: basta cliccare «Install».';

  // modelli già presenti: quelli con la vista possono fare tutto (anche le foto)
  const vis = models.filter((m) => m.vision);
  const have = $('have'); have.innerHTML = '';
  $('haveBox').classList.toggle('hidden', !models.length);
  for (const m of models) {
    const li = el('li', m.vision ? '' : 'off');
    li.innerHTML = `<span class="radio"></span><div class="grow"><div class="name">${esc(m.name)}</div><div class="desc">${m.params ? esc(m.params) + ' parametri' : ''}</div></div>
      ${m.vision ? '<span class="badge">👁 vede le foto</span>' : '<span class="badge no">solo testo</span>'}<span class="size">${m.gb} GB</span>`;
    if (m.vision) li.onclick = () => select({ kind: 'have', name: m.name });
    li.dataset.key = 'have:' + m.name;
    have.append(li);
  }

  // taglie scaricabili
  const pick = $('pick'); pick.innerHTML = '';
  $('why').innerHTML = vis.length
    ? `Hai già un modello che vede le foto: puoi usare quello. Se preferisci, per questo PC consiglio <b>${esc(rec.name)}</b> perché ${esc(rec.why)}.`
    : `Per questo PC consiglio <b>${esc(rec.name)}</b> perché ${esc(rec.why)}. Un solo modello basta per tutto: file, battute e foto.`;
  for (const m of catalog) {
    const hit = models.find((x) => x.name === m.name) || (m.name === 'qwen3.5:9b' && models.find((x) => x.name === 'qwen3.5:latest'));   // latest = 9b
    const present = !!hit;
    const tooBig = hw.freeGB != null && m.gb + 1 > hw.freeGB;
    const li = el('li', tooBig ? 'off' : '');
    li.innerHTML = `<span class="radio"></span><div class="grow"><div class="name">${esc(m.name)} <span class="muted small">· ${esc(m.label)}</span></div><div class="desc">adatto con ${esc(m.need)}</div></div>
      ${m.name === rec.name ? '<span class="badge rec">consigliato</span>' : ''}${present ? '<span class="badge">già presente</span>' : ''}${tooBig ? '<span class="badge no">spazio insufficiente</span>' : ''}<span class="size">${m.gb} GB</span>`;
    li.dataset.key = 'pull:' + m.name;
    if (!tooBig || present) li.onclick = () => select(present ? { kind: 'have', name: hit.name } : { kind: 'pull', name: m.name, size: m.gb });
    pick.append(li);
  }

  // preselezione: il modello con la vista già presente (il più grande), altrimenti quello consigliato
  const best = vis.slice().sort((a, b) => b.gb - a.gb)[0];
  select(best ? { kind: 'have', name: best.name } : { kind: 'pull', name: rec.name, size: (catalog.find((c) => c.name === rec.name) || {}).gb });
  $('loading').classList.add('hidden');
  $('content').classList.remove('hidden');
  window.scrollTo(0, 0);
}

function select(c) {
  choice = c;
  document.querySelectorAll('.list li').forEach((li) => li.classList.toggle('sel', li.dataset.key === `${c.kind}:${c.name}` || (c.kind === 'have' && li.dataset.key === 'pull:' + c.name)));
  const needOllama = !info.installed;
  $('btnGo').textContent = c.kind === 'have' ? `Usa ${c.name}` : needOllama ? `Installa Ollama e scarica (${c.size} GB)` : `Scarica e installa (${c.size} GB)`;
}

function busy(on) {
  $('btnGo').disabled = on; $('btnSkip').disabled = on;
  $('btnCancel').classList.toggle('hidden', !on);
  $('progress').classList.toggle('hidden', !on);
  document.querySelectorAll('.list li').forEach((li) => { li.style.pointerEvents = on ? 'none' : ''; });
}
function showErr(msg) { $('err').textContent = msg || ''; $('err').classList.toggle('hidden', !msg); }
function finished(text) { $('content').classList.add('hidden'); $('done').classList.remove('hidden'); $('doneText').textContent = text; }

window.setup.onProgress((p) => {
  const bar = $('pBar').parentElement;
  const pct = p.total ? Math.min(100, (p.done / p.total) * 100) : 0;
  bar.classList.toggle('indet', !p.total);
  $('pBar').style.width = pct.toFixed(1) + '%';
  if (p.phase === 'ollama-download') { $('pText').textContent = 'Scarico Ollama da ollama.com…'; $('pSub').textContent = p.total ? `${gb(p.done)} di ${gb(p.total)}` : gb(p.done); }
  else if (p.phase === 'ollama-install') { $('pText').textContent = 'Si è aperto l\'installatore di Ollama: clicca «Install» e aspetta che finisca.'; $('pSub').textContent = 'Poi continuo da solo.'; }
  else if (p.phase === 'pull') {
    $('pText').textContent = `Scarico il modello… ${p.total ? Math.round(pct) + '%' : ''}`;
    $('pSub').textContent = p.total ? `${gb(p.done)} di ${gb(p.total)} · ${p.status || ''}` : (p.status || '');
  }
});

$('btnGo').onclick = async () => {
  if (!choice) return;
  showErr('');
  if (choice.kind === 'have') { await window.setup.use(choice.name); return finished(`Userò ${choice.name}.`); }
  busy(true);
  $('pText').textContent = 'Preparo il download…'; $('pSub').textContent = '';
  const r = await window.setup.install(choice.name, !info.installed);
  busy(false);
  if (r && r.ok) return finished(`${choice.name} è installato e pronto.`);
  showErr(r && r.cancelled ? 'Download annullato. Puoi riprenderlo quando vuoi: riparte da dove si era fermato.' : 'Qualcosa è andato storto: ' + ((r && r.error) || 'errore sconosciuto'));
};
$('btnCancel').onclick = () => window.setup.cancel();
$('btnSkip').onclick = async () => { await window.setup.skip(); window.setup.close(); };
$('btnClose').onclick = () => window.setup.close();

window.setup.check().then((r) => { info = r; render(); }).catch((e) => { $('loading').innerHTML = '<p class="err">Non riesco a controllare il PC: ' + esc(e.message) + '</p>'; });
