'use strict';
// Test su una cartella temporanea: non tocca mai Scrivania o Download veri.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const ops = require('./fileops');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'robodust-test-'));
const room = path.join(tmp, 'stanza');
const base = path.join(tmp, 'base');
fs.mkdirSync(room); fs.mkdirSync(base);

const old = (Date.now() - 3 * 864e5) / 1000;
function mk(name, content, isOld = true) {
  const p = path.join(room, name);
  fs.writeFileSync(p, content);
  if (isOld) fs.utimesSync(p, old, old);
  return p;
}

let ok = 0;
const t = async (name, fn) => { try { await fn(); ok++; console.log('  ✓', name); } catch (e) { console.log('  ✗', name, '\n   ', e.message); process.exitCode = 1; } };

(async () => {
  console.log('RoboDust test');
  await t('safeFolder pulisce i nomi pericolosi', () => {
    assert.strictEqual(ops.safeFolder('..\\..\\Windows'), 'Windows');
    assert.strictEqual(ops.safeFolder('a/b:c*d'), 'a b c d');
    assert.strictEqual(ops.safeFolder('CON'), '');
    assert.strictEqual(ops.safeFolder('...'), '');
    assert.strictEqual(ops.safeFolder('Bollette casa'), 'Bollette casa');
  });
  await t('categoryOf', () => {
    assert.strictEqual(ops.categoryOf('foto.JPG', false), 'Immagini');
    assert.strictEqual(ops.categoryOf('Screenshot 2025-01-01.png', false), 'Screenshot');
    assert.strictEqual(ops.categoryOf('setup.exe', false), 'Installer');
  });

  ops.init(base, { trashItem: async () => {}, readShortcutLink: () => ({ target: 'C:\\non\\esiste.exe' }) });
  mk('fattura.pdf', 'aaa');
  mk('fattura (1).pdf', 'aaa');
  mk('foto.jpg', 'immagine');
  mk('nuovo.txt', 'appena scritto', false);
  mk('lettera.docx', 'x'); mk('~$ttera.docx', 'lock');
  fs.mkdirSync(path.join(room, 'progetto', '.git'), { recursive: true });
  fs.utimesSync(path.join(room, 'progetto'), old, old);

  let items;
  await t('scan trova protezioni e doppioni', async () => {
    items = await ops.scan(room, { includeFolders: true });
    const by = (n) => items.find((i) => i.name === n);
    assert.ok(!by('~$ttera.docx'), 'il file di blocco non deve comparire');
    assert.strictEqual(by('nuovo.txt').protected, 'recent');
    assert.strictEqual(by('lettera.docx').protected, 'office');
    assert.strictEqual(by('progetto').protected, 'git');
    assert.strictEqual(by('fattura (1).pdf').flags.duplicateOf, 'fattura.pdf');
    assert.ok(!by('fattura.pdf').flags.duplicateOf);
  });

  let run;
  await t('apply sposta, rifiuta i protetti e i percorsi estranei', async () => {
    run = await ops.apply({
      mode: 'sort', room: 'test', roomDir: room, dest: path.join(room, ops.SORT_FOLDER),
      items: [
        { path: path.join(room, 'fattura.pdf'), folder: '../../fuori' },
        { path: path.join(room, 'foto.jpg'), folder: 'Vacanze' },
        { path: path.join(room, 'fattura (1).pdf'), toBag: true },
        { path: path.join(room, 'nuovo.txt'), folder: 'X' },
        { path: path.join(tmp, 'estraneo.txt'), folder: 'X' },
      ],
    });
    assert.strictEqual(run.moved.length, 3);
    assert.strictEqual(run.failed.length, 2);
    assert.ok(fs.existsSync(path.join(room, 'Riordinati', 'fuori', 'fattura.pdf')), 'il nome «../../fuori» deve restare dentro Riordinati');
    assert.ok(fs.existsSync(path.join(room, 'Riordinati', 'Vacanze', 'foto.jpg')));
    assert.ok(fs.existsSync(path.join(base, 'Sacchetto', run.runId, 'fattura (1).pdf')) || run.moved.some((m) => m.kind === 'bag' && fs.existsSync(m.to)));
    assert.ok(fs.existsSync(path.join(room, 'nuovo.txt')), 'il file recente non si tocca');
  });

  await t('undo rimette tutto a posto', async () => {
    const r = await ops.undo(run.runId);
    assert.strictEqual(r.restored, 3);
    for (const n of ['fattura.pdf', 'foto.jpg', 'fattura (1).pdf']) assert.ok(fs.existsSync(path.join(room, n)), n);
    assert.ok(!fs.existsSync(path.join(room, 'Riordinati')), 'la cartella vuota viene tolta');
    assert.strictEqual(ops.readHistory().at(-1).undone, true);
  });

  await t('dopo apply un secondo apply sullo stesso file viene rifiutato', async () => {
    const r = await ops.apply({ mode: 'sort', dest: path.join(room, ops.SORT_FOLDER), items: [{ path: path.join(room, 'foto.jpg'), folder: 'A' }] });
    assert.strictEqual(r.moved.length, 0);
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${ok} test passati`);
})();
