const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bridge', {
  login: (email, password) => ipcRenderer.invoke('login', { email, password }),
  logout: () => ipcRenderer.invoke('logout'),
  connectVDJ: () => ipcRenderer.invoke('connect-vdj'),
  disconnectVDJ: () => ipcRenderer.invoke('disconnect-vdj'),
  getState: () => ipcRenderer.invoke('get-state'),
  onStatusUpdate: (cb) => ipcRenderer.on('status-update', (_, data) => cb(data)),
  onVDJConnected: (cb) => ipcRenderer.on('vdj-connected', (_, data) => cb(data)),
  onRefresh: (cb) => ipcRenderer.on('refresh', () => cb())
});
