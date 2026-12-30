'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld(
  'scarplineDesktop',
  Object.freeze({
    isDesktop: true,
    platform: process.platform,
    arch: process.arch,
    openCustomAssetsFolder: () => ipcRenderer.invoke('open-custom-assets'),
    getGpuInfo: () => ipcRenderer.invoke('get-gpu-info'),
  }),
);
