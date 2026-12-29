'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pro', {
  info: () => ipcRenderer.invoke('app:info'),
  activate: key => ipcRenderer.invoke('license:activate', key),
  buy: () => ipcRenderer.invoke('license:buy'),
  deactivate: () => ipcRenderer.invoke('license:deactivate'),
  status: () => ipcRenderer.invoke('status:get'),
  updateOutput: (id, patch) => ipcRenderer.invoke('output:update', id, patch),
  setGroups: g => ipcRenderer.invoke('groups:set', g),
  setLan: on => ipcRenderer.invoke('lan:set', on),
  setLogin: on => ipcRenderer.invoke('login:set', on),
  setNdiNetwork: v => ipcRenderer.invoke('ndinet:set', v),
  openPanel: () => ipcRenderer.invoke('open:panel'),
  open: url => ipcRenderer.invoke('open:external', url),
  copy: t => ipcRenderer.invoke('copy', t),
  onStatus: fn => ipcRenderer.on('status', (_e, s) => fn(s)),
  onToast: fn => ipcRenderer.on('toast', (_e, s) => fn(s)),
});
