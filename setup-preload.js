'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const call = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);
contextBridge.exposeInMainWorld('setup', {
  check: call('setup:check'),
  install: call('setup:install'),     // (model, needOllama) -> scarica Ollama se serve, poi il modello
  use: call('setup:use'),             // (model) -> usa un modello già presente
  skip: call('setup:skip'),
  cancel: call('setup:cancel'),
  close: call('setup:close'),
  onProgress: (fn) => ipcRenderer.on('setup:progress', (_e, p) => fn(p)),
});
