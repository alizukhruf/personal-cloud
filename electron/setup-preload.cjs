const { contextBridge, ipcRenderer } = require('electron');

function invoke(channel, ...args) {
  return ipcRenderer.invoke(channel, ...args);
}

contextBridge.exposeInMainWorld('personalCloudSetup', {
  begin: () => invoke('setup:begin'),
  getState: () => invoke('setup:get-state'),
  pickFolder: () => invoke('setup:pick-folder'),
  validateStorage: (storagePath) => invoke('setup:validate-storage', storagePath),
  testTailscale: () => invoke('setup:test-tailscale'),
  openTailscaleDownload: () => invoke('setup:open-tailscale-download'),
  openTailscaleAdmin: () => invoke('setup:open-tailscale-admin'),
  finish: (payload) => invoke('setup:finish', payload),
  openApp: () => invoke('setup:open-app'),
  openLogs: () => invoke('setup:open-logs'),
  openStorage: (storagePath) => invoke('setup:open-storage', storagePath),
  close: () => invoke('setup:close'),
  quit: () => invoke('setup:quit'),
  onTailscaleState: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('setup:tailscale-state', listener);
    return () => ipcRenderer.removeListener('setup:tailscale-state', listener);
  },
});
