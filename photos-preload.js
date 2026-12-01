'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const call = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);
contextBridge.exposeInMainWorld('foto', {
  index: call('photos:index'),
  scan: call('photos:scan'),
  thumb: call('photos:thumb'),
  open: call('photos:open'),
  reveal: call('photos:reveal'),
  map: call('photos:map'),
  addRoot: call('photos:addRoot'),
  removeRoot: call('photos:removeRoot'),
  roots: call('photos:roots'),
  excludeFolder: call('photos:excludeFolder'),
  unexclude: call('photos:unexclude'),
  aiLabels: call('photos:aiLabels'),
  aiStatus: call('photos:aiStatus'),
  aiStart: call('photos:aiStart'),
  aiStop: call('photos:aiStop'),
  onAI: (fn) => ipcRenderer.on('photos:ai', (_e, s) => fn(s)),
  onProgress: (fn) => ipcRenderer.on('photos:progress', (_e, p) => fn(p)),
});
