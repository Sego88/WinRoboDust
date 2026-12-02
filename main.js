'use strict';
// WinRoboDust — il robot vive in OVERLAY sul desktop vero: niente finestre.
// Si vedono solo la base di ricarica e il robottino; il resto dello schermo e' "trasparente ai clic".
require('./diag');   // registro dell'avvio, solo se acceso a mano (vedi diag.js)
const { app, BrowserWindow, ipcMain, shell, nativeTheme, screen, Tray, Menu, nativeImage, dialog } = require('electron');
const photos = require('./photos');
const photoAI = require('./photo-ai');
const path = require('path');
const fs = require('fs');
const os = require('os');
const ops = require('./fileops');
const helper = require('./deskhelper');
const llm = require('./llm');
const aiSetup = require('./ai-setup');

const BASE = path.join(process.env.LOCALAPPDATA || app.getPath('userData'), 'RoboDust');
const SETTINGS = path.join(BASE, 'impostazioni.json');
// dove il robot "scarica" quello che aspira: la cartella "Riordinati" creata dalla prima pulizia
// (file divisi per tipo, collegamenti in "Programmi - <tipo di software>")
let DOCK;
// cose che il robot non tocca mai: la base, se stesso, desktop.ini e i nomi scelti dall'utente
// (impostazioni.json → "excludeNames": ["..."]: basta che il nome o il percorso li contenga, senza maiuscole)
const NEVER_BASE = [/^riordinati$/i, /^(win)?robodust/i, /^desktop\.ini$/i];
let NEVER = NEVER_BASE, EXCLUDE = [];
let win, tray;

function readSettings() { try { return JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch { return {}; } }
function writeSettings(s) { fs.writeFileSync(SETTINGS, JSON.stringify(s, null, 1)); refreshExclude(); }
function refreshExclude() {
  const names = (readSettings().excludeNames || []).filter((n) => typeof n === 'string' && n.trim()).map((n) => n.trim());
  EXCLUDE = names.map((n) => new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  NEVER = [...EXCLUDE, ...NEVER_BASE];
}
const userExcluded = (p) => EXCLUDE.some((re) => re.test(p));
// PREFERITI: app/file che restano sempre sul desktop (niente polvere, il robot non li porta mai in base)
const favKey = (n) => stripExt(String(n || '')).toLowerCase();
const isFav = (n) => (readSettings().favorites || []).includes(favKey(n));
refreshExclude();
const desktopDir = () => app.getPath('desktop');
const inside = (p, d) => { const a = path.resolve(p).toLowerCase(), b = path.resolve(d).toLowerCase(); return a === b || a.startsWith(b + path.sep); };

// ---------- finestra overlay ----------
function createOverlay() {
  const wa = screen.getPrimaryDisplay().workArea;
  win = new BrowserWindow({
    x: wa.x, y: wa.y, width: wa.width, height: wa.height,
    transparent: true, frame: false, resizable: false, movable: false, hasShadow: false,
    skipTaskbar: true, focusable: false, show: false, backgroundColor: '#00000000',
    alwaysOnTop: false,                           // sta sopra il desktop ma SEMPRE sotto le altre app
    title: 'WinRoboDust',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  // NB: il «mouse passante» si imposta SOLO dopo che la finestra e' visibile (vedi ready-to-show).
  // Se lo si chiama prima, con Electron 45 Windows disegna tutta la finestra grigia e opaca
  // sopra il desktop, e i clic sulla base non arrivano finche' non si apre un menu.
  // Con la finestra NON in primo piano, Windows non inoltra i movimenti del mouse alla pagina
  // (forward:true non basta): leggiamo il cursore qui e lo passiamo all'overlay, che decide se
  // rendersi cliccabile. Dove un'altra app copre il robot, i clic vanno comunque a quell'app.
  let lastCur = '', curSame = 0;
  const curTimer = setInterval(() => {
    if (!win || win.isDestroyed()) return clearInterval(curTimer);
    if (!win.isVisible()) return;
    const p = screen.getCursorScreenPoint(), b = win.getBounds();
    const x = p.x - b.x, y = p.y - b.y, k = x + ',' + y;
    // anche a cursore fermo lo rimandiamo ogni ~0,5 s: se la pagina ha perso lo stato «cliccabile»
    // (chiusura del pannello, mouseleave arrivato tardi...) si rimette a posto da sola
    if (k === lastCur && ++curSame < 10) return;
    lastCur = k; curSame = 0;
    if (x >= 0 && y >= 0 && x < b.width && y < b.height) win.webContents.send('cursor', x, y);
    else win.webContents.send('cursor', -1, -1);
  }, 50);
  // «Mostra desktop» (Win+D) non deve far sparire il robot: se Windows riduce a icona l'overlay, torna subito
  win.on('minimize', () => setTimeout(() => { if (win && !win.isDestroyed()) { win.restore(); win.showInactive(); } }, 80));
  win.loadFile(path.join(__dirname, 'ui', 'overlay.html'));
  win.once('ready-to-show', () => { win.showInactive(); win.setIgnoreMouseEvents(true, { forward: true }); ignoring = true; console.log('[overlay] visibile', JSON.stringify(win.getBounds())); });
  win.webContents.on('console-message', (e) => { if (e.level === 'warning' || e.level === 'error') console.log(`[overlay ${e.level}] ${e.message} (${path.basename(e.sourceId || '')}:${e.lineNumber})`); });
  // solo per prove: ROBODUST_SNAP=percorso.png salva un'immagine dell'overlay (e, con ROBODUST_JS, esegue prima quel codice)
  if (process.env.ROBODUST_SNAP) win.webContents.once('did-finish-load', () => setTimeout(async () => {
    if (process.env.ROBODUST_JS) { try { await win.webContents.executeJavaScript(process.env.ROBODUST_JS); } catch (e) { console.log('[snap]', e.message); } await new Promise((r) => setTimeout(r, 2500)); }
    const img = await win.webContents.capturePage(); fs.writeFileSync(process.env.ROBODUST_SNAP, img.toPNG()); console.log('[snap] salvata');
  }, 6000));
  win.webContents.on('render-process-gone', (_e, d) => console.log('[overlay] renderer chiuso', d.reason));
  win.webContents.on('did-fail-load', (_e, c, d) => console.log('[overlay] caricamento fallito', c, d));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // se cambia la risoluzione o la barra delle applicazioni, la finestra segue
  const fit = () => { if (!win.isDestroyed()) { win.setBounds(screen.getPrimaryDisplay().workArea); win.webContents.send('cmd', 'resize'); } };
  screen.on('display-metrics-changed', fit);
  screen.on('display-added', fit);
  screen.on('display-removed', fit);
}

function send(cmd) { if (win && !win.isDestroyed()) win.webContents.send('cmd', cmd); }

// AVVIO CON WINDOWS: in sviluppo (non installato) electron.exe deve ricevere la cartella dell'app
const loginOpts = () => (app.isPackaged ? {} : { path: process.execPath, args: [path.resolve(__dirname)] });
const startsWithWindows = () => { try { return !!app.getLoginItemSettings(loginOpts()).openAtLogin; } catch { return false; } };
function setStartWithWindows(on) { try { app.setLoginItemSettings({ openAtLogin: !!on, ...loginOpts() }); } catch (e) { console.log('[login]', e.message); } }

// trasparenza del vetro (pannello e riquadri): 0.15 = quasi invisibile, 1 = pieno
const OPACITY_STEPS = [0.2, 0.35, 0.5, 0.65, 0.8, 1];
const opacityNow = () => { const v = +readSettings().opacity; return Number.isFinite(v) && v > 0 ? v : 0.72; };
function setOpacity(v) { writeSettings({ ...readSettings(), opacity: v }); send('opacity'); }

// il MENU con tutte le impostazioni: lo stesso nell'icona vicino all'orologio e col tasto destro su robot / base
function menuTemplate() {
  const st = readSettings(), op = opacityNow();
  return [
    { label: 'Avvia pulizia', click: () => send('clean') },
    { label: 'Demo (file finti)', click: () => send('demo') },
    { label: 'Apri la base (file raccolti)', click: () => send('panel') },
    { label: 'Raccontami una battuta', click: () => send('joke') },
    { type: 'separator' },
    { label: '📷 Catalogo foto', click: () => openPhotos() },
    { label: '🧠 Configura IA…', click: () => openSetup() },
    { type: 'separator' },
    { label: 'Riordina le icone per tipo', click: () => send('arrange') },
    { label: 'Ripristina la disposizione delle icone', click: () => send('restoreLayout') },
    { label: 'Mostra zone e polvere', type: 'checkbox', checked: st.showZones !== false, click: (m) => { writeSettings({ ...readSettings(), showZones: m.checked }); send('zones'); } },
    { label: '➕ Nuova area', click: () => send('zoneNew') },
    { type: 'separator' },
    { label: 'Trasparenza del vetro', submenu: OPACITY_STEPS.map((v) => ({
      label: v === 1 ? 'Pieno (100%)' : `${Math.round(v * 100)}%`, type: 'radio', checked: Math.abs(op - v) < 0.075, click: () => setOpacity(v) })) },
    { label: 'Pannello compatto', type: 'checkbox', checked: !!st.panelCompact, click: (m) => { writeSettings({ ...readSettings(), panelCompact: m.checked }); send('compact'); } },
    { label: 'Riporta il pannello accanto alla base', click: () => { const s = readSettings(); delete s.panelPos; writeSettings(s); send('panelReset'); } },
    { type: 'separator' },
    { label: 'Avvia all\'avvio di Windows', type: 'checkbox', checked: startsWithWindows(), click: (m) => { setStartWithWindows(m.checked); refreshTray(); } },
    // nasconde solo robot, base e pannello: le aree sul desktop restano sempre visibili
    { label: 'Nascondi il robot', type: 'checkbox', checked: !!st.robotHidden, click: (m) => { writeSettings({ ...readSettings(), robotHidden: m.checked }); send('robot'); refreshTray(); } },
    { label: 'Apri la cartella della base', click: () => { fs.mkdirSync(DOCK, { recursive: true }); shell.openPath(DOCK); } },
    { type: 'separator' },
    { label: 'Esci', click: () => app.quit() },
  ];
}
function refreshTray() { if (tray && !tray.isDestroyed()) tray.setContextMenu(Menu.buildFromTemplate(menuTemplate())); }

function createTray() {
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'ui', 'icon.png')).resize({ width: 16, height: 16 }));
  tray.setToolTip('WinRoboDust — il robottino del desktop');
  refreshTray();
  tray.on('click', () => send('panel'));
  // il menu si ricostruisce ogni volta: le spunte restano allineate a quello che cambi altrove
  tray.on('right-click', refreshTray);
}

// ---------- CATALOGO FOTO (solo indice: niente viene spostato, copiato o cancellato) ----------
const PHOTO_INDEX = () => path.join(BASE, 'foto-indice.json');
let photoWin = null, photoIndex = null, photoScanning = false;
// Cartelle del catalogo: all'inizio quelle standard; appena l'utente aggiunge o toglie qualcosa
// l'elenco diventa suo (settings.photoRootList) e le cartelle standard non tornano da sole.
function defaultPhotoRoots() {
  const home = os.homedir(), extra = readSettings().photoRoots || [];   // photoRoots = vecchie aggiunte
  return [desktopDir(), app.getPath('documents'), path.join(home, 'Documents'), app.getPath('downloads'), app.getPath('pictures'), path.join(home, 'Pictures'), ...extra];
}
function photoRoots() {
  const st = readSettings();
  const list = Array.isArray(st.photoRootList) ? st.photoRootList : defaultPhotoRoots();
  const seen = new Set();
  return list.filter((r) => { const k = path.resolve(r).toLowerCase(); if (seen.has(k) || !fs.existsSync(r) || userExcluded(r)) return false; seen.add(k); return true; })
    .filter((r, _i, all) => !all.some((o) => o !== r && inside(r, o)));   // niente cartelle dentro altre già incluse
}
const photoExclude = () => readSettings().photoExclude || [];
const rootsInfo = () => ({ roots: photoRoots(), exclude: photoExclude() });
function getPhotoIndex() { if (!photoIndex) photoIndex = photos.load(PHOTO_INDEX()); return photoIndex; }
const known = (p) => { const ix = getPhotoIndex(); return ix && ix.byPath[p]; };
function openPhotos() {
  if (photoWin && !photoWin.isDestroyed()) { photoWin.show(); photoWin.focus(); return; }
  photoWin = new BrowserWindow({
    width: 1280, height: 820, minWidth: 900, minHeight: 560, title: 'WinRoboDust · Catalogo foto', backgroundColor: '#07080d',
    icon: path.join(__dirname, 'ui', 'icon.png'), autoHideMenuBar: true, show: false,
    webPreferences: { preload: path.join(__dirname, 'photos-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  photoWin.loadFile(path.join(__dirname, 'ui', 'photos.html'));
  photoWin.once('ready-to-show', () => photoWin.show());
  photoWin.webContents.on('will-navigate', (e) => e.preventDefault());
  photoWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  photoWin.webContents.on('console-message', (e) => { if (e.level === 'error') console.log('[foto]', e.message); });
  photoWin.on('closed', () => { photoWin = null; });
  if (process.env.ROBODUST_PHOTO_SNAP) photoWin.webContents.once('did-finish-load', () => setTimeout(async () => {
    if (process.env.ROBODUST_JS) { try { await photoWin.webContents.executeJavaScript(process.env.ROBODUST_JS); } catch (e) { console.log('[snap]', e.message); } await new Promise((r) => setTimeout(r, 3000)); }
    if (!photoWin || photoWin.isDestroyed()) return console.log('[snap] finestra chiusa prima della foto');
    const img = await photoWin.webContents.capturePage(); fs.writeFileSync(process.env.ROBODUST_PHOTO_SNAP, img.toPNG()); console.log('[snap] foto salvata');
  }, 4000));
}
// ---------- IA che guarda le foto (modello locale di Ollama con la vista) ----------
let ai;
function getAI() {
  if (!ai) ai = photoAI.create({
    file: path.join(BASE, 'foto-ia.json'),
    // anteprima JPEG di 512 px: al modello arriva solo questa, il file originale non viene toccato
    thumb: async (p) => {
      let img = null;
      try { img = await nativeImage.createThumbnailFromPath(p, { width: 512, height: 512 }); } catch {}
      if (!img || img.isEmpty()) { try { img = nativeImage.createFromPath(p); if (!img.isEmpty()) img = img.resize({ width: Math.min(512, img.getSize().width) }); } catch {} }
      return img && !img.isEmpty() ? img.toJPEG(80) : null;
    },
    onProgress: (s) => { if (photoWin && !photoWin.isDestroyed()) photoWin.webContents.send('photos:ai', s); },
    model: () => readSettings().model,
  });
  return ai;
}
ipcMain.handle('photos:aiLabels', () => getAI().labels(getPhotoIndex()));
ipcMain.handle('photos:aiStatus', () => ({ ...getAI().status(), todo: getAI().todoCount(getPhotoIndex()) }));
ipcMain.handle('photos:aiStart', () => { const ix = getPhotoIndex(); if (!ix) return { error: 'Prima crea il catalogo.' }; getAI().run(ix); return getAI().status(); });
ipcMain.handle('photos:aiStop', () => { getAI().stop(); return getAI().status(); });
ipcMain.handle('photos:openWindow', () => { openPhotos(); return true; });
ipcMain.handle('photos:index', () => ({ index: getPhotoIndex(), roots: photoRoots(), scanning: photoScanning }));
ipcMain.handle('photos:scan', async (e) => {
  if (photoScanning) return { error: 'Sto già catalogando.' };
  photoScanning = true;
  const t0 = Date.now();
  try {
    photoIndex = await photos.scan(photoRoots(), PHOTO_INDEX(), (pr) => { if (!e.sender.isDestroyed()) e.sender.send('photos:progress', pr); }, photoExclude(), EXCLUDE);
    return { ok: true, total: Object.keys(photoIndex.byPath).length, secs: Math.round((Date.now() - t0) / 1000) };
  } catch (err) { return { error: err.message }; } finally { photoScanning = false; }
});
// miniature: solo per i file già sul PC (quelli "solo nel cloud" verrebbero scaricati)
ipcMain.handle('photos:thumb', async (_e, p, size = 220) => {
  const it = known(p);
  if (!it || it.cloud) return null;
  try { const img = await nativeImage.createThumbnailFromPath(p, { width: size, height: size }); return img.isEmpty() ? null : img.toDataURL(); }
  catch { try { const img = nativeImage.createFromPath(p); return img.isEmpty() ? null : img.resize({ width: size }).toDataURL(); } catch { return null; } }
});
ipcMain.handle('photos:open', (_e, p) => (known(p) ? shell.openPath(p) : 'non nel catalogo'));
ipcMain.handle('photos:reveal', (_e, p) => { if (known(p)) shell.showItemInFolder(p); });
ipcMain.handle('photos:map', (_e, lat, lon) => { if (Number.isFinite(lat) && Number.isFinite(lon)) shell.openExternal(`https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=15/${lat}/${lon}`); });
async function pickFolder(title) {
  const r = await dialog.showOpenDialog(photoWin || undefined, { title, properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0] || null;
}
ipcMain.handle('photos:roots', () => rootsInfo());
ipcMain.handle('photos:addRoot', async () => {
  const d = await pickFolder('Aggiungi una cartella al catalogo');
  if (!d) return rootsInfo();
  if (userExcluded(d)) return { error: 'Questa cartella ha un nome escluso nelle impostazioni e resta fuori.', ...rootsInfo() };
  const st = readSettings();
  st.photoRootList = [...photoRoots(), d];
  st.photoExclude = (st.photoExclude || []).filter((x) => !(inside(d, x) || path.resolve(d).toLowerCase() === path.resolve(x).toLowerCase()));   // se la riaggiungo, non è più esclusa
  writeSettings(st);
  return { added: d, ...rootsInfo() };
});
ipcMain.handle('photos:removeRoot', (_e, d) => {
  const st = readSettings(); const k = path.resolve(d).toLowerCase();
  st.photoRootList = photoRoots().filter((x) => path.resolve(x).toLowerCase() !== k);
  writeSettings(st); return rootsInfo();
});
ipcMain.handle('photos:excludeFolder', async () => {
  const d = await pickFolder('Scegli una sottocartella da NON catalogare');
  if (!d) return rootsInfo();
  if (!photoRoots().some((r) => inside(d, r))) return { error: 'Quella cartella non è dentro le cartelle catalogate: non serve escluderla.', ...rootsInfo() };
  const st = readSettings(); st.photoExclude = [...new Set([...(st.photoExclude || []), d])]; writeSettings(st);
  return { excluded: d, ...rootsInfo() };
});
ipcMain.handle('photos:unexclude', (_e, d) => { const st = readSettings(); st.photoExclude = (st.photoExclude || []).filter((x) => x !== d); writeSettings(st); return rootsInfo(); });

// ---------- CONFIGURA L'IA (si apre da sola al primo avvio, cioè anche a fine installazione) ----------
let setupWin = null, setupBusy = false;
function openSetup() {
  if (setupWin && !setupWin.isDestroyed()) { setupWin.show(); setupWin.focus(); return; }
  setupWin = new BrowserWindow({
    width: 760, height: 800, minWidth: 560, minHeight: 520, title: "WinRoboDust · Configura l'IA", backgroundColor: '#07080d',
    icon: path.join(__dirname, 'ui', 'icon.png'), autoHideMenuBar: true, show: false,
    webPreferences: { preload: path.join(__dirname, 'setup-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  setupWin.loadFile(path.join(__dirname, 'ui', 'setup.html'));
  setupWin.once('ready-to-show', () => setupWin.show());
  setupWin.webContents.on('will-navigate', (e) => e.preventDefault());
  setupWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  setupWin.webContents.on('console-message', (e) => { if (e.level === 'error') console.log('[setup]', e.message); });
  setupWin.on('close', (e) => { if (setupBusy && dialog.showMessageBoxSync(setupWin, { type: 'question', buttons: ['Continua il download', 'Chiudi e interrompi'], defaultId: 0, message: 'Sto ancora scaricando. Vuoi interrompere?', detail: 'Potrai riprendere dopo: riparte da dove si era fermato.' }) === 0) e.preventDefault(); else aiSetup.cancel(); });
  setupWin.on('closed', () => { setupWin = null; if (!readSettings().aiSetupDone) writeSettings({ ...readSettings(), aiSetupDone: true }); });
  if (process.env.ROBODUST_SETUP_SNAP) setupWin.webContents.once('did-finish-load', () => setTimeout(async () => {
    if (!setupWin || setupWin.isDestroyed()) return;
    const img = await setupWin.webContents.capturePage(); fs.writeFileSync(process.env.ROBODUST_SETUP_SNAP, img.toPNG()); console.log('[snap] setup salvata');
  }, 12000));
}
const setupSend = (p) => { if (setupWin && !setupWin.isDestroyed()) setupWin.webContents.send('setup:progress', p); };
const useModel = (m) => { writeSettings({ ...readSettings(), model: m, aiSetupDone: true }); ai = null; llm.detect(m).then(() => send('aiChanged')).catch(() => {}); };
ipcMain.handle('setup:check', () => aiSetup.check());
ipcMain.handle('setup:use', (_e, m) => { useModel(m); return true; });
ipcMain.handle('setup:skip', () => { writeSettings({ ...readSettings(), aiSetupDone: true }); return true; });
ipcMain.handle('setup:cancel', () => { aiSetup.cancel(); return true; });
ipcMain.handle('setup:close', () => { if (setupWin && !setupWin.isDestroyed()) setupWin.close(); });
ipcMain.handle('setup:install', async (_e, model, needOllama) => {
  if (setupBusy) return { error: 'Sto già scaricando.' };
  if (!aiSetup.MODELS.some((m) => m.name === model)) return { error: 'Modello non previsto.' };
  setupBusy = true;
  try {
    if (needOllama) await aiSetup.installOllama(setupSend);
    else await llm.detect();                     // accende Ollama se è spento
    await aiSetup.pull(model, setupSend);
    useModel(model);
    return { ok: true };
  } catch (err) {
    if (err.name === 'AbortError') return { cancelled: true };
    return { error: err.message };
  } finally { setupBusy = false; }
});

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', (_e, argv) => { if (argv.includes('--setup')) return openSetup(); if (win) { win.showInactive(); const s = readSettings(); if (s.robotHidden) { writeSettings({ ...s, robotHidden: false }); send('robot'); refreshTray(); } send('panel'); } });

app.whenReady().then(() => {
  nativeTheme.themeSource = 'dark';
  fs.mkdirSync(BASE, { recursive: true });
  // l'opzione «sempre in primo piano» non esiste piu': si toglie dalle impostazioni salvate
  { const s = readSettings(); if ('onTop' in s) { delete s.onTop; writeSettings(s); } }
  DOCK = path.join(desktopDir(), ops.SORT_FOLDER);
  ops.init(BASE, { trashItem: (p) => shell.trashItem(p), readShortcutLink: (p) => shell.readShortcutLink(p) });
  createOverlay();
  createTray();
  readIcons();                                  // scalda l'aiutante (compila il codice una volta sola)
  if (process.env.ROBODUST_PHOTO_SNAP) openPhotos();
  if (!readSettings().aiSetupDone || process.argv.includes('--setup') || process.env.ROBODUST_SETUP_SNAP) openSetup();
});
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => helper.stop());

// ---------- posizioni delle icone sul desktop ----------
// aiutante PowerShell sempre acceso: la prima volta compila (qualche secondo), poi risponde in millisecondi
async function readIcons() {
  const r = await helper.call({ cmd: 'read' }, 30000);
  if (!r || r.error) return { error: (r && r.error) || 'lettura icone fallita', items: [] };
  return r;
}

// pixel fisici dello schermo -> coordinate della finestra overlay
function toOverlay(r) {
  const wa = screen.getPrimaryDisplay().workArea;
  const a = screen.screenToDipPoint({ x: r.x, y: r.y });
  const b = screen.screenToDipPoint({ x: r.x + r.w, y: r.y + r.h });
  return { x: a.x - wa.x, y: a.y - wa.y, w: b.x - a.x, h: b.y - a.y };
}

function iconMap(raw) {
  const wa = screen.getPrimaryDisplay().workArea;
  const m = new Map();
  for (const ic of raw.items || []) {
    const r = toOverlay(ic);
    if (r.x < -5 || r.y < -5 || r.x > wa.width || r.y > wa.height) continue;   // su un altro schermo
    m.set(ic.name.toLowerCase(), r);
  }
  return m;
}
const stripExt = (n) => n.replace(/\.[^.\\]+$/, '');
const findIcon = (m, name) => m.get(name.toLowerCase()) || m.get(stripExt(name).toLowerCase());

// tipo di software dal nome (se l'IA e' spenta)
const GUESS = [
  ['Browser', /browser|opera|chrome|firefox|edge|brave|tor\b|vivaldi/i],
  ['Sviluppo', /code|codex|docker|git|python|node|deploy|studio|terminal|agent|beside|claude|cursor/i],
  ['Giochi', /steam|epic|game|gioco|minecraft|riot|battle\.net|xbox|ubisoft|gog/i],
  ['Musica e video', /rekordbox|spotify|vlc|sky|netflix|music|audio|video|obs|prime video|dazn/i],
  ['Grafica e 3D', /fusion|autocad|cricut|blender|photoshop|gimp|illustrator|sketch|revit|inkscape|3d|cad/i],
  ['Ufficio e finanza', /bilancio|excel|word|office|banca|trading|metatrader|quant|pdf|fattur|energy/i],
  ['Comunicazione', /teams|zoom|whatsapp|telegram|discord|skype|outlook|mail/i],
  ['Utilita', /benchmark|ccleaner|7-zip|winrar|driver|update|cpu|gpu|monitor|pda|iba/i],
];
const guessGroup = (n) => (GUESS.find(([, re]) => re.test(n)) || ['Altro'])[0];

// ---------- IPC ----------
let ignoring = null;   // stato attuale del «mouse passante», per non ripetere chiamate inutili
const setIgnore = (ignore) => { if (win && !win.isDestroyed() && ignore !== ignoring) { ignoring = ignore; win.setIgnoreMouseEvents(ignore, { forward: true }); } };
ipcMain.on('mouse', (_e, interactive) => setIgnore(!interactive));
ipcMain.handle('settings:get', () => readSettings());
ipcMain.handle('settings:set', (_e, s) => { writeSettings({ ...readSettings(), ...s }); refreshTray(); return true; });
// tasto destro su robot o base: lo stesso menu dell'icona vicino all'orologio
// clic sulla pillola verde del modello: menu a tendina con i modelli installati in Ollama
ipcMain.on('ai:modelMenu', async (_e, x, y) => {
  if (!win || win.isDestroyed()) return;
  const st = await llm.detect(readSettings().model).catch(() => llm.getState());
  const items = (st.models || []).map((m) => ({
    label: `${m.name}  (${m.gb} GB)`, type: 'radio', checked: m.name === st.model,
    click: async () => { if (m.name === st.model) return; writeSettings({ ...readSettings(), model: m.name }); ai = null; await llm.detect(m.name).catch(() => {}); send('aiChanged'); },
  }));
  if (!items.length) items.push({ label: st.error || 'Nessun modello installato', enabled: false });
  items.push({ type: 'separator' }, { label: '🧠 Configura IA…', click: () => openSetup() });
  Menu.buildFromTemplate(items).popup({ window: win, x: Math.round(x), y: Math.round(y) });
});
ipcMain.on('menu:popup', () => { if (win && !win.isDestroyed()) Menu.buildFromTemplate(menuTemplate()).popup({ window: win }); });
// la finestra di solito non prende la tastiera (non ruba il fuoco): solo mentre rinomini un'area
ipcMain.on('keyboard', (_e, on) => {
  if (!win || win.isDestroyed()) return;
  win.setFocusable(!!on);
  if (on) win.focus(); else win.blur();
});
ipcMain.handle('ai:tps', () => llm.getState().tps || null);

// scansione della Scrivania + dove sta ogni icona
ipcMain.handle('desk:scan', async () => {
  const dir = desktopDir();
  const [items, raw] = await Promise.all([
    ops.scan(dir, { includeFolders: true, includeLinks: true, selfNames: ['WinRoboDust.lnk', 'RoboDust.lnk', 'RoboDust per Windows.lnk'] }),
    readIcons(),
  ]);
  const icons = iconMap(raw);
  const out = [];
  for (const it of items) {
    const rect = findIcon(icons, it.name);
    if (!rect) continue;                                  // non visibile su questo schermo
    const never = NEVER.some((re) => re.test(it.name));
    const fav = isFav(it.name);
    let icon = null;
    if (!it.cloudOnly) { try { icon = (await app.getFileIcon(it.path, { size: 'large' })).toDataURL(); } catch {} }
    out.push({
      path: it.path, name: it.name, label: it.category === 'Collegamenti' ? stripExt(it.name) : it.name,
      size: it.size, isDir: it.isDir, category: it.category, cloudOnly: it.cloudOnly,
      target: it.linkTarget ? path.basename(it.linkTarget) : '', broken: !!it.flags.brokenLink, duplicateOf: it.flags.duplicateOf || null,
      fav, blocked: never ? 'escluso dalle regole di casa' : fav ? '⭐ preferito' : it.protected ? ({ recent: 'modificato da poco', office: 'aperto in Office', git: 'progetto git', open: 'in uso' }[it.protected] || it.protected) : null,
      icon, rect, guess: it.category === 'Collegamenti' ? guessGroup(it.name + ' ' + (it.linkTarget || '')) : it.category,
    });
  }
  return { visible: raw.visible !== false, error: raw.error || null, items: out };
});

// dopo ogni spostamento le icone possono scorrere (disposizione automatica): rileggiamo le posizioni
ipcMain.handle('desk:icons', async () => {
  const icons = iconMap(await readIcons());
  return Object.fromEntries(icons);
});

ipcMain.handle('ai:detect', async () => llm.detect(readSettings().model));
ipcMain.handle('ai:comments', async (_e, list) => {
  const t0 = Date.now();
  const res = await llm.comments(list.slice(0, 40));
  const st = llm.getState();
  return { items: res, model: st.model, tps: st.tps || null, ms: Date.now() - t0 };
});
ipcMain.handle('ai:quip', (_e, stats) => llm.quip(stats));

// pulizia vera, un file alla volta (cosi l'icona sparisce mentre il robot la aspira)
ipcMain.handle('run:begin', () => ops.beginRun({ room: 'Scrivania', roomDir: desktopDir(), mode: 'sort', dest: DOCK }));
ipcMain.handle('run:move', (_e, runId, req) => {
  if (!req || !inside(req.path, desktopDir())) return { ok: false, reason: 'fuori dalla Scrivania' };
  if (NEVER.some((re) => re.test(path.basename(req.path)))) return { ok: false, reason: 'escluso dalle regole di casa' };
  return ops.moveOne(runId, { path: req.path, folder: req.folder });
});
ipcMain.handle('run:end', (_e, runId) => { const r = ops.endRun(runId); return r && { moved: r.moved.length, failed: r.failedCount }; });

// contenuto della base: tutto quello che e' stato aspirato e non ancora rimesso a posto
ipcMain.handle('dock:list', () => {
  const list = [];
  for (const e of ops.readHistory()) {
    if (!e.dest || !inside(e.dest, DOCK)) continue;
    for (const m of e.moved || []) {
      if (m.restored || e.undone || !fs.existsSync(m.to)) continue;
      list.push({ runId: e.id, date: e.date, name: m.name, size: m.size || 0, to: m.to, from: m.from, folder: path.basename(path.dirname(m.to)) });
    }
  }
  return { dir: DOCK, items: list.reverse() };
});
ipcMain.handle('dock:restore', (_e, runId, to) => ops.undoItem(runId, to));
ipcMain.handle('dock:open', (_e, p) => {
  fs.mkdirSync(DOCK, { recursive: true });
  if (!p) return shell.openPath(DOCK);
  if (inside(p, DOCK) && fs.existsSync(p)) return shell.openPath(p);       // es. lancia un collegamento dalla base
});
ipcMain.handle('dock:reveal', (_e, p) => { if (inside(p, DOCK) && fs.existsSync(p)) shell.showItemInFolder(p); });

ipcMain.handle('demo:items', () => {
  const names = [
    'CV_2025_definitivo.docx', 'CV_2025_definitivo (1).docx', 'Screenshot 2025-11-14 093001.png', 'Fattura_Enel_gennaio.pdf',
    'setup_zoom_installer.exe', 'foto_mare_001.jpg', 'Nuova cartella', 'backup_vecchio.zip', 'appunti riunione.txt',
    'Steam.lnk', 'Spotify.lnk', 'Google Chrome.lnk',
  ];
  return names.map((name, i) => {
    const isDir = !/\.[a-z0-9]+$/i.test(name);
    const category = ops.categoryOf(name, isDir);
    return { path: 'demo://' + name, name, label: category === 'Collegamenti' ? stripExt(name) : name, isDir, category,
      size: Math.round(1e6 * (0.3 + ((i * 37) % 11) * 1.7)), guess: category === 'Collegamenti' ? guessGroup(name) : category, demo: true };
  });
});

// =====================================================================
// RIORDINO A ZONE: il robot spinge le icone vere in "stanze" per tipo.
// Si cambiano solo le POSIZIONI (nessun file si sposta). Prima si salva la disposizione,
// cosi «Ripristina disposizione» rimette tutto com'era.
// =====================================================================
const LAYOUTS = path.join(BASE, 'disposizioni.json');
const PUBLIC_DESKTOP = path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop');
const ZONES = ['Sistema', 'Cartelle', 'Programmi', 'Documenti', 'Fogli di calcolo', 'Presentazioni', 'Immagini', 'Screenshot',
  'Video', 'Audio', 'Archivi', 'Installer', 'Codice', 'CAD e progetti', 'Backup', 'Altro'];
let lastPlan = null;

const physWorkArea = () => screen.dipToScreenRect(null, screen.getPrimaryDisplay().workArea);
function toPhys(x, y) {   // coordinate della finestra overlay -> pixel fisici
  const wa = screen.getPrimaryDisplay().workArea;
  return screen.dipToScreenPoint({ x: x + wa.x, y: y + wa.y });
}
function onPrimary(ic, pw) { return ic.x >= pw.x - 5 && ic.y >= pw.y - 5 && ic.x < pw.x + pw.width && ic.y < pw.y + pw.height; }

// griglia di Windows ("Allinea icone alla griglia"): passo e scostamento ricavati dalle icone stesse
function gridOf(raw, pw) {
  const cx = (raw.spacing && raw.spacing.cx) || 93, cy = (raw.spacing && raw.spacing.cy) || 125;
  const mode = (arr) => { const c = new Map(); let best = 0, bv = 0; for (const v of arr) { const n = (c.get(v) || 0) + 1; c.set(v, n); if (n > bv) { bv = n; best = v; } } return best; };
  const ox = mode(raw.items.map((i) => ((i.x % cx) + cx) % cx));
  const oy = mode(raw.items.map((i) => ((i.y % cy) + cy) % cy));
  const c0 = Math.ceil((pw.x - ox) / cx), r0 = Math.ceil((pw.y - oy) / cy);
  const c1 = Math.floor((pw.x + pw.width - cx - ox) / cx), r1 = Math.floor((pw.y + pw.height - (cy - 8) - oy) / cy);
  const iw = Math.min(cx, mode(raw.items.map((i) => i.w || 0)) || cx - 1);   // larghezza tipica di un'icona
  return {
    cx, cy, iw, cols: c1 - c0 + 1, rows: r1 - r0 + 1,
    xy: (c, r) => ({ x: ox + (c0 + c) * cx, y: oy + (r0 + r) * cy }),
    cell: (x, y) => ({ c: Math.round((x - ox) / cx) - c0, r: Math.round((y - oy) / cy) - r0 }),
  };
}

// GEOMETRIA UNICA DELLE AREE (automatiche, fatte a mano, ridimensionate, spostate): i bordi seguono le colonne
// della griglia e sopra la prima riga di icone c'e' una fascia per il titolo. Nell'overlay il titolo e' alto 37 px
// (DIP, vedi .zone-tag in overlay.css): qui serve in pixel fisici, quindi dipende dal ridimensionamento di Windows.
const zoneTitle = () => Math.round(37 * (screen.getPrimaryDisplay().scaleFactor || 1));
function zoneBox(g, c, r, cols, rows) {
  const p = g.xy(c, r), T = zoneTitle();
  return { x: p.x - Math.round((g.cx - g.iw) / 2), y: p.y - T, w: cols * g.cx, h: rows * g.cy + T - 14 };
}
// un rettangolo qualsiasi -> l'area allineata piu' vicina (stesse colonne/righe di icone)
function snapZone(g, ph) {
  const T = zoneTitle(), a = g.cell(ph.x + Math.round((g.cx - g.iw) / 2), ph.y + T);
  return zoneBox(g, a.c, a.r, Math.max(1, Math.round(ph.w / g.cx)), Math.max(1, Math.round((ph.h - T + 14) / g.cy)));
}
const sameRect = (a, b) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

// in che zona va ogni icona
async function zoneMap() {
  const items = await ops.scan(desktopDir(), { includeFolders: true, includeLinks: true });
  const by = new Map();
  for (const it of items) { by.set(it.name.toLowerCase(), it); if (!by.has(stripExt(it.name).toLowerCase())) by.set(stripExt(it.name).toLowerCase(), it); }
  let pub = [];
  try { pub = fs.readdirSync(PUBLIC_DESKTOP).map((n) => n.toLowerCase()); } catch {}
  return (name) => {
    const low = name.toLowerCase();
    if (NEVER.some((re) => re.test(name))) return { zone: null };
    const it = by.get(low);
    if (it) {
      if (it.category === 'Collegamenti') { const gr = guessGroup(it.name + ' ' + (it.linkTarget || '')); return { zone: 'Programmi', group: gr, key: gr + ' ' + low }; }
      return { zone: ZONES.includes(it.category) ? it.category : 'Altro', key: low };
    }
    if (pub.includes(low) || pub.includes(low + '.lnk') || pub.includes(low + '.url') || pub.some((p) => stripExt(p) === low)) return { zone: 'Programmi', group: guessGroup(name), key: guessGroup(name) + ' ' + low };
    return { zone: 'Sistema', key: low };   // Questo PC, Cestino, Rete...
  };
}

function readLayouts() { try { return JSON.parse(fs.readFileSync(LAYOUTS, 'utf8')); } catch { return []; } }

// calcola dove va ogni icona. reserved = zona della base + robot (coordinate overlay)
ipcMain.handle('desk:arrange-plan', async (_e, reserved) => {
  const raw = await readIcons();
  if (raw.error) return { error: 'Non riesco a leggere le icone: ' + raw.error };
  if (raw.visible === false) return { error: 'Le icone del desktop sono nascoste.' };
  if (raw.autoArrange) return { error: 'Sul desktop è attiva «Disponi automaticamente»: tasto destro sul desktop → Visualizza → toglila, poi riprova.' };
  const pw = physWorkArea();
  const icons = raw.items.filter((ic) => onPrimary(ic, pw));
  if (!icons.length) return { error: 'Non vedo icone su questo schermo.' };

  // fotografia della disposizione attuale (le ultime 5), per poter tornare indietro
  const snaps = readLayouts();
  snaps.push({ date: new Date().toISOString(), items: icons.map((ic) => ({ name: ic.name, x: ic.x, y: ic.y })) });
  fs.writeFileSync(LAYOUTS, JSON.stringify(snaps.slice(-5)));

  const g = gridOf(raw, pw);
  const used = new Set();
  // la base (e il robot parcheggiato) occupano delle celle
  if (reserved) {
    const a = toPhys(reserved.x, reserved.y), b = toPhys(reserved.x + reserved.w, reserved.y + reserved.h);
    for (let c = 0; c < g.cols; c++) for (let r = 0; r < g.rows; r++) {
      const p = g.xy(c, r);
      if (p.x < b.x && p.x + g.cx > a.x && p.y < b.y && p.y + g.cy > a.y) used.add(c + ',' + r);
    }
  }
  // LE AREE CHE CI SONO GIA' (fatte a mano o da un riordino precedente) restano dove sono
  // e le icone che l'utente ha sistemato dentro NON si toccano. Si muovono solo le icone FUORI dalle aree:
  // vanno nell'area piu' affine (decide l'IA locale se c'e', altrimenti le regole) e solo quelle che
  // non c'entrano con nessuna area finiscono in riquadri nuovi.
  const stNow = readSettings(), labels = stNow.zoneLabels || {};
  const keep = (stNow.zones || []).map((z) => ({ ...z, phys: snapZone(g, z.phys) }));
  const centerIn = (ic, r) => { const cx = ic.x + (ic.w || 60) / 2, cy = ic.y + (ic.h || 60) / 2; return cx > r.x && cx < r.x + r.w && cy > r.y && cy < r.y + r.h; };
  const zoneOf = await zoneMap();
  const inAny = (ic) => keep.some((z) => centerIn(ic, zoneBody(z.phys)));
  const loose = [];
  for (const ic of icons) {
    const z = zoneOf(ic.name);
    if (!z.zone || inAny(ic)) { const k = g.cell(ic.x, ic.y); used.add(k.c + ',' + k.r); continue; }   // escluse o gia' in un'area: restano li'
    loose.push({ ...ic, zone: z.zone, group: z.group, key: z.key });
  }
  const kept = icons.filter((ic) => inAny(ic) && !NEVER.some((re) => re.test(ic.name))).length;
  const members = keep.map((z) => icons.filter((ic) => centerIn(ic, zoneBody(z.phys)) && !NEVER.some((re) => re.test(ic.name))).map((ic) => ({ name: ic.name, ...zoneOf(ic.name) })));
  keep.forEach((z, j) => { z.count = members[j].length; });
  const areaName = (z) => z.label || labels[z.name] || z.name;

  // a quale area va ogni icona sciolta (-1 = nessuna: riquadro nuovo)
  const target = new Map();
  let aiUsed = false;
  if (keep.length && loose.length && llm.getState().available) {
    try {
      const r = await llm.pickAreas(keep.map((z, j) => ({ name: areaName(z), members: members[j].map((m) => m.name) })),
        loose.map((l) => ({ name: l.name, kind: l.zone === 'Programmi' ? 'programma, ' + (l.group || 'Altro') : l.zone })));
      for (const [n, a] of r) { const j = a == null ? -1 : keep.findIndex((z) => areaName(z) === a); if (a == null || j >= 0) target.set(n, j); }
      aiUsed = target.size > 0;
    } catch { /* si usano le regole */ }
  }
  const toks = (t) => String(t || '').toLowerCase().split(/[^a-z0-9àèéìòù]+/).filter((w) => w.length >= 3 || /\d/.test(w));
  const affinity = (l, z, m) => {
    let sc = 0;
    if (m.length) {
      sc += m.filter((x) => x.zone === l.zone).length / m.length;
      if (l.group && l.group !== 'Altro') sc += 2 * m.filter((x) => x.group === l.group).length / m.length;
    }
    const lab = toks(areaName(z)), nm = l.name.toLowerCase();
    if (z.name === l.zone || areaName(z).toLowerCase() === l.zone.toLowerCase()) sc += 1.5;
    if (l.group && toks(l.group).some((w) => lab.includes(w))) sc += 1;
    if (lab.some((w) => nm.includes(w))) sc += 1;
    return sc;
  };
  for (const l of loose) {
    if (target.has(l.name)) continue;
    let best = -1, bs = 0.99;
    keep.forEach((z, j) => { const sc = affinity(l, z, members[j]); if (sc > bs) { bs = sc; best = j; } });
    target.set(l.name, best);
  }

  // dentro le aree: celle libere dopo le icone che ci sono gia'; se non bastano l'area si allunga verso il basso
  const moves = [], zones = [], skipped = [];
  let into = 0;
  const iw = (icons[0] && icons[0].w) || 60, ih = (icons[0] && icons[0].h) || 60;
  const cellIn = (c, r, ph) => { ph = zoneBody(ph); const q = g.xy(c, r), cx = q.x + iw / 2, cy = q.y + ih / 2; return cx > ph.x && cx < ph.x + ph.w && cy > ph.y && cy < ph.y + ph.h; };
  const freeIn = (ph) => { const out = []; for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) if (!used.has(c + ',' + r) && cellIn(c, r, ph)) out.push({ c, r }); return out; };
  const rest = loose.filter((l) => target.get(l.name) < 0);
  keep.forEach((z, j) => {
    const list = loose.filter((l) => target.get(l.name) === j).sort((a, b) => a.key.localeCompare(b.key, 'it'));
    if (!list.length) return;
    let free = freeIn(z.phys);
    while (free.length < list.length) {
      const to = { ...z.phys, h: z.phys.h + g.cy };
      if (to.y + to.h > pw.y + pw.height + 4 || keep.some((q, k) => k !== j && zonesClash(to, q.phys))) break;
      const before = free.length; z.phys = to; free = freeIn(to);
      if (free.length === before) { z.phys = { ...to, h: to.h - g.cy }; free = freeIn(z.phys); break; }   // la riga nuova e' gia' occupata
    }
    list.forEach((ic, i) => {
      const p = free[i];
      if (!p) { rest.push(ic); return; }   // l'area non si allunga: va in un riquadro nuovo
      used.add(p.c + ',' + p.r); into++; z.count++;
      const t = g.xy(p.c, p.r);
      moves.push({ i: ic.i, name: ic.name, zone: areaName(z), px: t.x, py: t.y, from: toOverlay(ic), to: toOverlay({ x: t.x, y: t.y, w: ic.w, h: ic.h }) });
    });
  });
  // le celle delle aree esistenti non si usano per i riquadri nuovi
  for (const z of keep) for (let c = 0; c < g.cols; c++) for (let r = 0; r < g.rows; r++) {
    const p = g.xy(c, r);
    if (overlaps({ x: p.x, y: p.y, w: g.cx, h: g.cy }, zoneBody(z.phys))) used.add(c + ',' + r);
  }
  const groups = new Map();
  for (const l of rest) { if (!groups.has(l.zone)) groups.set(l.zone, []); groups.get(l.zone).push(l); }
  // le zone con 1-2 icone finiscono in «Altro»: meglio pochi riquadri pieni che tanti minuscoli
  for (const [z, list] of [...groups]) {
    if (z === 'Altro' || z === 'Sistema' || list.length > 2) continue;
    if (!groups.has('Altro')) groups.set('Altro', []);
    groups.get('Altro').push(...list); groups.delete(z);
  }
  const order = ZONES.filter((z) => groups.has(z)).map((z) => ({ zone: z, items: groups.get(z).sort((a, b) => a.key.localeCompare(b.key, 'it')) }));

  // RIQUADRI (stile "fences"): colonne larghe FW icone; ogni riquadro ha una riga per il titolo + le sue righe di icone.
  // Le colonne partono dal bordo destro dello schermo: si riempie la prima dall'alto in basso, poi quella a sinistra.
  const FW = Math.min(6, g.cols), NC = Math.max(1, Math.floor(g.cols / FW));
  const ptr = new Array(NC).fill(0);
  const colX = (fc) => g.cols - (fc + 1) * FW;   // fc 0 = colonna più a destra
  const fits = (fc, row, h, k) => {   // riga titolo libera + abbastanza celle libere sotto
    const c0 = colX(fc);
    if (row + 1 + h > g.rows) return null;
    for (let c = c0; c < c0 + FW; c++) if (used.has(c + ',' + row)) return null;
    const free = [];
    for (let r = row + 1; r < row + 1 + h; r++) for (let c = c0; c < c0 + FW; c++) if (!used.has(c + ',' + r)) free.push({ c, r });
    return free.length >= k ? free.slice(0, k) : null;
  };
  for (const z of order) {
    const k = z.items.length;
    let best = null;
    for (const fc of ptr.keys()) {
      for (let row = ptr[fc]; row < g.rows && !best; row++) {
        for (let h = Math.ceil(k / FW); row + 1 + h <= g.rows; h++) { const cells = fits(fc, row, h, k); if (cells) { best = { fc, row, h, cells }; break; } }
      }
      if (best) break;
    }
    if (!best) { skipped.push(...z.items.map((i) => i.name)); continue; }
    const { fc, row, cells } = best;
    for (let c = colX(fc); c < colX(fc) + FW; c++) used.add(c + ',' + row);
    cells.forEach((p) => used.add(p.c + ',' + p.r));
    const rmax = Math.max(...cells.map((p) => p.r));
    z.items.forEach((ic, i) => {
      const p = cells[i], t = g.xy(p.c, p.r);
      moves.push({ i: ic.i, name: ic.name, zone: z.zone, px: t.x, py: t.y,
        from: toOverlay(ic), to: toOverlay({ x: t.x, y: t.y, w: ic.w, h: ic.h }) });
    });
    const taken = keep.some((q) => q.name === z.zone);   // c'e' gia' un'area con questo nome (piena): la nuova si chiama «… 2»
    zones.push({ name: taken ? z.zone + ' 2' : z.zone, label: taken ? undefined : labels[z.zone] || undefined, count: k, phys: zoneBox(g, colX(fc), row + 1, FW, rmax - row) });
    ptr[fc] = rmax + 1;
  }
  zones.unshift(...keep);
  zones.forEach((z) => { z.rect = toOverlay(z.phys); });
  lastPlan = { moves, zones };
  return { items: moves, zones, skipped, kept, into, fresh: zones.length - keep.length, ai: aiUsed };
});

// sposta icone: {i, name, x, y} in coordinate overlay (angolo dell'icona) oppure {px, py} in pixel fisici
ipcMain.handle('desk:move', async (_e, list) => {
  const items = (list || []).filter((m) => !NEVER.some((re) => re.test(m.name))).map((m) => {
    if (m.px != null) return { i: m.i, name: m.name, x: Math.round(m.px), y: Math.round(m.py) };
    const p = toPhys(m.x, m.y); return { i: m.i, name: m.name, x: Math.round(p.x), y: Math.round(p.y) };
  });
  if (!items.length) return [];
  return helper.call({ cmd: 'set', items });
});

// fine riordino: ricontrolla (Windows a volte scansa un'icona se la cella era ancora occupata) e salva le zone
ipcMain.handle('desk:arrange-done', async () => {
  if (!lastPlan) return { zones: [] };
  for (let pass = 0; pass < 3; pass++) {
    const raw = await readIcons();
    const now = new Map((raw.items || []).map((ic) => [ic.name, ic]));
    const wrong = lastPlan.moves.filter((m) => { const ic = now.get(m.name); return ic && (Math.abs(ic.x - m.px) > 8 || Math.abs(ic.y - m.py) > 8); });
    if (!wrong.length) break;
    await helper.call({ cmd: 'set', items: wrong.map((m) => ({ i: now.get(m.name).i, name: m.name, x: m.px, y: m.py })) });
  }
  writeSettings({ ...readSettings(), zones: lastPlan.zones.map(zoneRec) });
  return { zones: lastPlan.zones };
});

const zoneRec = (z) => ({ name: z.name, label: z.label || undefined, manual: z.manual || undefined, count: z.count, phys: z.phys });
const zonesOut = (zones) => zones.map((q) => ({ ...q, rect: toOverlay(q.phys) }));
// i riquadri si aggiornano su quello che c'è davvero: conteggio dal vivo, i riquadri vuoti spariscono
ipcMain.handle('zones:get', async () => {
  const st = readSettings(); let zones = st.zones || [];
  if (zones.length) {
    const raw = await readIcons();
    if (!raw.error) {
      const pw = physWorkArea();
      // il conteggio dice quante icone si VEDONO nell'area: anche quelle che il robot non sposta mai
      // (WinRoboDust, Riordinati, esclusioni). NEVER vale per gli spostamenti, non per il numero.
      const icons = raw.items.filter((ic) => onPrimary(ic, pw) && !/^desktop\.ini$/i.test(ic.name));
      // aree salvate storte (versioni vecchie, titolo troppo basso, fuori griglia): si raddrizzano, se non finiscono sopra un'altra
      const g = gridOf(raw, pw);
      let fixed = false;
      zones = zones.map((z) => ({ ...z }));
      zones.forEach((z, j) => {
        const s = snapZone(g, z.phys);
        if (sameRect(s, z.phys) || zones.some((q, k) => k !== j && zonesClash(s, q.phys))) return;
        z.phys = s; fixed = true;
      });
      const inside = (ic, r) => { const cx = ic.x + (ic.w || 60) / 2, cy = ic.y + (ic.h || 60) / 2; return cx > r.x && cx < r.x + r.w && cy > r.y && cy < r.y + r.h; };
      const live = zones.map((z) => ({ ...z, count: icons.filter((ic) => inside(ic, zoneBody(z.phys))).length })).filter((z) => z.manual || z.count > 0);
      if (fixed || live.length !== zones.length || live.some((z, j) => z.count !== zones[j].count)) writeSettings({ ...readSettings(), zones: live });
      zones = live;
    }
  }
  return zones.map((z) => ({ ...z, rect: toOverlay(z.phys) }));
});
// RIQUADRI SPOSTABILI: trascini un riquadro per il titolo e le sue icone lo seguono (a scatti di una cella)
const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
// due aree si scontrano solo se si toccano le parti con le icone: la fascia del titolo puo' stare
// sopra il fondo dell'area di sopra, cosi' le aree si possono mettere attaccate (anche una sotto l'altra)
const zoneBody = (z) => { const T = zoneTitle(); return { x: z.x, y: z.y + T, w: z.w, h: Math.max(1, z.h - T) }; };
const zonesClash = (a, b) => overlaps(zoneBody(a), zoneBody(b));
ipcMain.handle('zone:move', async (_e, idx, dx, dy) => {
  const st = readSettings(), zones = st.zones || [], z = zones[idx];
  if (!z) return { error: 'Riquadro non trovato.' };
  const raw = await readIcons();
  if (raw.error) return { error: 'Non riesco a leggere le icone: ' + raw.error };
  const pw = physWorkArea(), g = gridOf(raw, pw);
  const a = toPhys(0, 0), b = toPhys(dx, dy);
  let dc = Math.round((b.x - a.x) / g.cx), dr = Math.round((b.y - a.y) / g.cy);
  // non uscire dallo schermo
  while (dc && (z.phys.x + dc * g.cx < pw.x - 4 || z.phys.x + z.phys.w + dc * g.cx > pw.x + pw.width + 4)) dc -= Math.sign(dc);
  while (dr && (z.phys.y + dr * g.cy < pw.y - 4 || z.phys.y + z.phys.h + dr * g.cy > pw.y + pw.height + 4)) dr -= Math.sign(dr);
  if (!dc && !dr) return { zones: zones.map((q) => ({ ...q, rect: toOverlay(q.phys) })) };
  const to = { ...z.phys, x: z.phys.x + dc * g.cx, y: z.phys.y + dr * g.cy };
  const clash = zones.find((q, j) => j !== idx && zonesClash(to, q.phys) && !zonesClash(z.phys, q.phys));
  if (clash) return { error: `Lì c'è già il riquadro «${clash.name}»: lascia un po' di spazio.` };
  const icons = raw.items.filter((ic) => onPrimary(ic, pw));
  const centerIn = (ic, r) => { const cx = ic.x + (ic.w || 60) / 2, cy = ic.y + (ic.h || 60) / 2; return cx > r.x && cx < r.x + r.w && cy > r.y && cy < r.y + r.h; };
  // si porta dietro TUTTO quello che sta nell'area, anche le icone messe li' a mano che il robot non riordina
  // mai da solo (WinRoboDust, Riordinati, esclusioni): se le hai messe tu nell'area, seguono l'area
  const members = icons.filter((ic) => centerIn(ic, zoneBody(z.phys)) && !/^desktop\.ini$/i.test(ic.name));
  const blocker = icons.find((ic) => !members.includes(ic) && centerIn(ic, zoneBody(to)));
  if (blocker) return { error: `Lì c'è già «${blocker.name}»: scegli un posto libero.` };
  const items = members.map((ic) => ({ i: ic.i, name: ic.name, x: ic.x + dc * g.cx, y: ic.y + dr * g.cy }));
  if (items.length) { await helper.call({ cmd: 'set', items }); await helper.call({ cmd: 'set', items }); }
  z.phys = to;
  writeSettings({ ...readSettings(), zones });
  return { zones: zones.map((q) => ({ ...q, rect: toOverlay(q.phys) })), moved: items.length };
});
// TRASCINA E RILASCIA: la finestra trasparente copre il desktop, quindi Windows consegna il rilascio a noi.
// Qui si mette l'icona nella cella sotto il cursore (se il file non e' sul Desktop, prima ce lo porta).
ipcMain.handle('desk:drop', async (_e, paths, ox, oy) => {
  const desk = desktopDir();
  const wanted = [];
  for (const src of (paths || []).filter(Boolean)) {
    try {
      if (path.dirname(path.resolve(src)).toLowerCase() === path.resolve(desk).toLowerCase()) { wanted.push(path.basename(src)); continue; }
      if (!fs.existsSync(src)) continue;
      const ext = path.extname(src), base = path.basename(src, ext);
      let dest = path.join(desk, base + ext), n = 2;
      while (fs.existsSync(dest)) dest = path.join(desk, `${base} (${n++})${ext}`);
      // stesso disco: si sposta (come fa Windows); disco diverso: si copia
      if (path.parse(src).root.toLowerCase() === path.parse(desk).root.toLowerCase()) fs.renameSync(src, dest);
      else fs.cpSync(src, dest, { recursive: true });
      wanted.push(path.basename(dest));
    } catch (e) { return { error: 'Non riesco a portare «' + path.basename(src) + '» sul Desktop: ' + e.message }; }
  }
  if (!wanted.length) return { error: 'Non ho ricevuto file da sistemare.' };
  const match = (ic, n) => { const a = ic.name.toLowerCase(), b = n.toLowerCase(); return a === b || a === stripExt(b) || stripExt(a) === stripExt(b); };
  // le icone dei file appena arrivati compaiono dopo un attimo
  let raw;
  for (let t = 0; t < 12; t++) {
    raw = await readIcons();
    if (!raw.error && wanted.every((n) => raw.items.some((ic) => match(ic, n)))) break;
    await new Promise((r) => setTimeout(r, 400));
  }
  if (raw.error) return { error: 'Non riesco a leggere le icone: ' + raw.error };
  if (raw.autoArrange) return { error: 'Sul desktop è attiva «Disponi automaticamente»: tasto destro sul desktop → Visualizza → toglila, poi riprova.' };
  const pw = physWorkArea(), g = gridOf(raw, pw);
  const moving = wanted.map((n) => raw.items.find((ic) => match(ic, n))).filter(Boolean);
  const used = new Set();
  for (const ic of raw.items) if (!moving.includes(ic) && onPrimary(ic, pw)) { const c = g.cell(ic.x, ic.y); used.add(c.c + ',' + c.r); }
  const p = toPhys(ox, oy);
  const start = g.cell(p.x - g.cx / 2, p.y - g.cy / 2);
  // rilasciata dentro un'area? allora l'icona va SOLO nelle celle di quell'area (e se e' piena l'area si allunga)
  const st = readSettings(), zones = st.zones || [];
  const zi = zones.findIndex((z) => p.x > z.phys.x && p.x < z.phys.x + z.phys.w && p.y > z.phys.y && p.y < z.phys.y + z.phys.h);
  const zone = zi >= 0 ? zones[zi] : null;
  const iw = (moving[0] && moving[0].w) || 60, ih = (moving[0] && moving[0].h) || 60;
  const inZone = (c, r) => { if (!zone) return true; const b = zoneBody(zone.phys), q = g.xy(c, r), cx = q.x + iw / 2, cy = q.y + ih / 2; return cx > b.x && cx < b.x + b.w && cy > b.y && cy < b.y + b.h; };
  const free = (c, r) => c >= 0 && r >= 0 && c < g.cols && r < g.rows && !used.has(c + ',' + r) && inZone(c, r);
  const room = () => { let n = 0; for (let c = 0; c < g.cols; c++) for (let r = 0; r < g.rows; r++) if (free(c, r)) n++; return n; };
  let grown = 0;
  while (zone && room() < moving.length) {
    const to = { ...zone.phys, h: zone.phys.h + g.cy };
    if (to.y + to.h > pw.y + pw.height + 4 || zones.some((q, j) => j !== zi && zonesClash(to, q.phys))) break;
    const before = room(); zone.phys = to; grown++;
    if (room() === before) { zone.phys = { ...to, h: to.h - g.cy }; grown--; break; }   // la riga nuova e' occupata da altre icone
  }
  if (zone && room() === 0) return { error: `L'area «${zone.label || zone.name}» è piena e non riesco ad allungarla: allargala trascinando un bordo, poi riprova.` };
  if (grown) writeSettings({ ...readSettings(), zones });
  const items = [];
  for (const ic of moving) {
    let best = null;
    for (let d = 0; d < Math.max(g.cols, g.rows) && !best; d++)
      for (let dc = -d; dc <= d && !best; dc++) for (let dr = -d; dr <= d && !best; dr++)
        if (Math.max(Math.abs(dc), Math.abs(dr)) === d && free(start.c + dc, start.r + dr)) best = { c: start.c + dc, r: start.r + dr };
    if (!best) break;
    used.add(best.c + ',' + best.r);
    const xy = g.xy(best.c, best.r);
    items.push({ i: ic.i, name: ic.name, x: xy.x, y: xy.y });
  }
  if (items.length) { await helper.call({ cmd: 'set', items }); await helper.call({ cmd: 'set', items }); }
  return { moved: items.length, missing: wanted.length - moving.length, zone: zone ? (zone.label || zone.name) : null, grown };
});
// AREE MODIFICABILI: ridimensiona trascinando i bordi, rinomina, crea, elimina (le icone non si spostano)
ipcMain.handle('zone:resize', async (_e, idx, rect) => {
  const st = readSettings(), zones = st.zones || [], z = zones[idx];
  if (!z || !rect) return { error: 'Area non trovata.' };
  const raw = await readIcons();
  const pw = physWorkArea(), g = gridOf(raw.error ? { items: [] } : raw, pw);
  const a = toPhys(rect.x, rect.y), b = toPhys(rect.x + rect.w, rect.y + rect.h);
  const TITLE = zoneTitle();
  // a scatti di una cella, partendo dall'origine attuale dell'area
  let x = z.phys.x + Math.round((a.x - z.phys.x) / g.cx) * g.cx;
  let right = z.phys.x + z.phys.w + Math.round((b.x - (z.phys.x + z.phys.w)) / g.cx) * g.cx;
  if (right - x < g.cx) right = x + g.cx;
  let y = z.phys.y + Math.round((a.y - z.phys.y) / g.cy) * g.cy;
  const rows = Math.max(1, Math.round((b.y - y - TITLE) / g.cy));
  let h = rows * g.cy + TITLE, w = right - x;
  // dentro lo schermo
  if (x < pw.x - 4) { w -= Math.ceil((pw.x - x) / g.cx) * g.cx; x = pw.x + ((x - pw.x) % g.cx + g.cx) % g.cx; }
  while (x + w > pw.x + pw.width + 4 && w > g.cx) w -= g.cx;
  if (y < pw.y - 4) y = pw.y;
  while (y + h > pw.y + pw.height + 4 && h > g.cy + TITLE) h -= g.cy;
  const to = snapZone(g, { x: Math.round(x), y: Math.round(y), w: Math.round(Math.max(g.cx, w)), h: Math.round(h) });
  const clash = zones.find((q, j) => j !== idx && zonesClash(to, q.phys));
  if (clash) return { error: `Si sovrappone all'area «${clash.label || clash.name}».`, zones: zonesOut(zones) };
  z.phys = to;
  writeSettings({ ...readSettings(), zones });
  return { zones: zonesOut(zones) };
});
ipcMain.handle('zone:rename', async (_e, idx, label) => {
  const st = readSettings(), zones = st.zones || [], z = zones[idx];
  if (!z) return { error: 'Area non trovata.' };
  const t = String(label || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const labels = { ...(st.zoneLabels || {}) };
  if (!t || t === z.name) { delete z.label; if (!z.manual) delete labels[z.name]; }
  else { z.label = t; if (z.manual) z.name = t; else labels[z.name] = t; }   // le aree automatiche ricordano il nome anche dopo un nuovo riordino
  writeSettings({ ...readSettings(), zones, zoneLabels: labels });
  return { zones: zonesOut(zones) };
});
ipcMain.handle('zone:add', async () => {
  const st = readSettings(), zones = st.zones || [];
  const raw = await readIcons();
  const pw = physWorkArea(), g = gridOf(raw.error ? { items: [] } : raw, pw);
  const icons = raw.error ? [] : raw.items.filter((ic) => onPrimary(ic, pw));
  const W = 3, H = 2;
  // cerca un posto libero di 3x2 celle, partendo da destra in alto (come i riquadri automatici)
  for (let c = g.cols - W; c >= 0; c--) for (let r = 0; r + H <= g.rows; r++) {
    const rect = zoneBox(g, c, r, W, H);
    if (rect.y < pw.y - 4 || rect.x < pw.x - 4 || rect.x + rect.w > pw.x + pw.width + 4 || rect.y + rect.h > pw.y + pw.height + 4) continue;
    if (zones.some((q) => overlaps(rect, q.phys))) continue;
    if (icons.some((ic) => overlaps({ x: ic.x, y: ic.y, w: ic.w || 60, h: ic.h || 60 }, rect))) continue;
    const base = 'Nuova area'; let name = base, n = 2;
    while (zones.some((q) => (q.label || q.name) === name)) name = `${base} ${n++}`;
    zones.push({ name, manual: true, count: 0, phys: rect });
    writeSettings({ ...readSettings(), zones, showZones: true });
    return { zones: zonesOut(zones), idx: zones.length - 1 };
  }
  return { error: 'Non trovo uno spazio libero sul desktop per una nuova area.' };
});
ipcMain.handle('zone:delete', async (_e, idx) => {
  const st = readSettings(), zones = st.zones || [];
  if (!zones[idx]) return { error: 'Area non trovata.' };
  zones.splice(idx, 1);
  writeSettings({ ...readSettings(), zones });
  return { zones: zonesOut(zones) };
});
ipcMain.handle('layout:has', () => readLayouts().length > 0);
ipcMain.handle('layout:restore', async () => {
  const snaps = readLayouts();
  const last = snaps.pop();
  if (!last) return { ok: false, reason: 'nessuna disposizione salvata' };
  const raw = await readIcons();
  const now = new Map((raw.items || []).map((ic) => [ic.name, ic]));
  const items = last.items.filter((s) => now.has(s.name)).map((s) => ({ i: now.get(s.name).i, name: s.name, x: s.x, y: s.y }));
  // due giri: il primo libera le celle, il secondo sistema chi era stato scansato
  await helper.call({ cmd: 'set', items });
  await helper.call({ cmd: 'set', items });
  fs.writeFileSync(LAYOUTS, JSON.stringify(snaps));
  const s = readSettings(); s.zones = (s.zones || []).filter((z) => z.manual); writeSettings(s);
  return { ok: true, count: items.length };
});

// il desktop e' in primo piano? (zone e polvere si vedono solo allora, non sopra le altre finestre)
ipcMain.handle('desk:fg', async () => {
  const r = await helper.call({ cmd: 'fg' }, 5000);
  if (!r || r.error) return true;
  return /^(Progman|WorkerW)$/.test(r.cls) || r.pid === process.pid;
});

// POLVERE: da quanto non usi ogni icona (Windows lo annota gia': UserAssist + documenti recenti)
let usageCache = { t: 0, map: {} };
async function usageMap() {
  if (Date.now() - usageCache.t > 10 * 60 * 1000) {
    const r = await helper.call({ cmd: 'usage' }, 30000);
    if (r && !r.error) usageCache = { t: Date.now(), map: r };
  }
  return usageCache.map;
}
ipcMain.handle('fav:toggle', async (_e, name) => {
  const st = readSettings(), k = favKey(name);
  const favs = new Set(st.favorites || []);
  const on = !favs.has(k); if (on) favs.add(k); else favs.delete(k);
  writeSettings({ ...st, favorites: [...favs] });
  return { on, favorites: [...favs] };
});
ipcMain.handle('desk:dust', async () => {
  const [items, use] = await Promise.all([ops.scan(desktopDir(), { includeFolders: true, includeLinks: true }), usageMap()]);
  const now = Date.now(), out = [], favs = readSettings().favorites || [];
  for (const it of items) {
    if (NEVER.some((re) => re.test(it.name)) || it.protected === 'dest' || favs.includes(favKey(it.name))) continue;
    const keys = [it.name.toLowerCase(), stripExt(it.name).toLowerCase()];
    if (it.linkTarget) keys.push(path.basename(it.linkTarget).toLowerCase());
    let last = it.mtime || 0;
    for (const k of keys) if (use[k] > last) last = use[k];
    const days = Math.floor((now - last) / 864e5);
    const level = days >= 120 ? 3 : days >= 60 ? 2 : days >= 21 ? 1 : 0;
    if (level) out.push({ name: it.name, label: it.category === 'Collegamenti' ? stripExt(it.name) : it.name, days, level });
  }
  return out.sort((a, b) => b.days - a.days);
});
