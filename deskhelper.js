'use strict';
// Aiutante PowerShell sempre acceso (desktop-icons.ps1 -Serve): legge e sposta le icone del desktop
// senza ricompilare il codice a ogni chiamata, cosi il robot puo "spingere" un'icona in tempo reale.
// Un comando alla volta: si scrive una riga JSON, si legge una riga JSON.
const { spawn } = require('child_process');
const path = require('path');

let proc = null, buf = '', waiting = null;
const queue = [];

function start() {
  proc = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname.replace('app.asar', 'app.asar.unpacked'), 'desktop-icons.ps1'), '-Serve'],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  buf = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).replace(/^﻿/, '').trim();
      buf = buf.slice(nl + 1);
      if (!line || !waiting) continue;
      const w = waiting; waiting = null; clearTimeout(w.timer);
      try { w.resolve(JSON.parse(line)); } catch { w.resolve({ error: 'risposta non valida' }); }
      next();
    }
  });
  proc.stderr.on('data', (d) => console.log('[icone]', String(d).trim()));
  proc.on('exit', () => {
    proc = null;
    if (waiting) { const w = waiting; waiting = null; clearTimeout(w.timer); w.resolve({ error: 'aiutante chiuso' }); }
    next();
  });
}

function next() {
  if (waiting || !queue.length) return;
  if (!proc) start();
  const job = queue.shift();
  waiting = job;
  // la prima chiamata compila il codice C# (qualche secondo), poi bastano pochi millisecondi
  job.timer = setTimeout(() => { if (waiting === job) { waiting = null; job.resolve({ error: 'tempo scaduto' }); stop(); next(); } }, job.ms);
  proc.stdin.write(JSON.stringify(job.cmd) + '\n');
}

function call(cmd, ms = 20000) {
  return new Promise((resolve) => { queue.push({ cmd, ms, resolve }); next(); });
}
const busy = () => !!waiting || queue.length > 0;
function stop() { if (proc) { try { proc.kill(); } catch {} proc = null; } }

module.exports = { call, busy, stop };
