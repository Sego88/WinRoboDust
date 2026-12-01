'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const call = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);
contextBridge.exposeInMainWorld('robo', {
  // true = il mouse e' sopra il robot/base/pannello: la finestra deve ricevere i clic
  setInteractive: (on) => ipcRenderer.send('mouse', !!on),
  onCmd: (fn) => ipcRenderer.on('cmd', (_e, c) => fn(c)),
  getSettings: call('settings:get'),
  setSettings: call('settings:set'),
  deskScan: call('desk:scan'),
  deskIcons: call('desk:icons'),
  demoItems: call('demo:items'),
  aiDetect: call('ai:detect'),
  aiComments: call('ai:comments'),
  aiQuip: call('ai:quip'),
  runBegin: call('run:begin'),
  runMove: call('run:move'),
  runEnd: call('run:end'),
  dockList: call('dock:list'),
  dockRestore: call('dock:restore'),
  dockOpen: call('dock:open'),
  dockReveal: call('dock:reveal'),
  arrangePlan: call('desk:arrange-plan'),
  deskMove: call('desk:move'),
  arrangeDone: call('desk:arrange-done'),
  zonesGet: call('zones:get'),
  zoneMove: call('zone:move'),
  photosOpen: call('photos:openWindow'),
  layoutRestore: call('layout:restore'),
  layoutHas: call('layout:has'),
  deskFg: call('desk:fg'),
  deskDust: call('desk:dust'),
});
