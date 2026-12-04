const { contextBridge, ipcRenderer } = require('electron');

function invoke(channel) {
  return ipcRenderer.invoke(channel).catch((error) => ({ ok: false, error: error?.message || String(error) }));
}

contextBridge.exposeInMainWorld('personalCloud', {
  retryBackend: () => invoke('app:retry-backend'),
  openLogs: () => invoke('app:open-logs'),
  openSetup: () => invoke('app:open-setup'),
  quit: () => invoke('app:quit'),
});
