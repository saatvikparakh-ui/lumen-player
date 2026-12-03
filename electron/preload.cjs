const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electron', true);
contextBridge.exposeInMainWorld('isElectron', true);

contextBridge.exposeInMainWorld('lumenAPI', {
  // Folder & File Operations
  selectMusicFolder: () => ipcRenderer.invoke('dialog:openFolder'),
  scanMusicFolder: (folderPath) => ipcRenderer.invoke('scan:folder', folderPath),
  
  // Local Server & Audio Bridge
  getLocalServerInfo: () => ipcRenderer.invoke('server:getInfo'),
  getAudioUrl: (filePath) => ipcRenderer.invoke('audio:getUrl', filePath),
  getArtworkUrl: (filePath) => ipcRenderer.invoke('artwork:getUrl', filePath),
  fetchAudioBuffer: (url, opts) => ipcRenderer.invoke('audio:fetchBuffer', { url, ...(opts || {}) }),

  // App-Private Offline Vault (Spotify-style hidden internal storage, never in public device files)
  vaultSaveBytes: (relativePath, bytes) => ipcRenderer.invoke('vault:saveBytes', { relativePath, bytes }),
  vaultReadBytes: (relativePath) => ipcRenderer.invoke('vault:readBytes', { relativePath }),
  vaultDeleteFile: (relativePath) => ipcRenderer.invoke('vault:deleteFile', { relativePath }),
  vaultCleanupPartials: () => ipcRenderer.invoke('vault:cleanupPartials'),
  
  // Window Controls
  minimizeWindow: () => ipcRenderer.send('window:minimize'),
  maximizeWindow: () => ipcRenderer.send('window:maximize'),
  closeWindow: () => ipcRenderer.send('window:close'),

  // Home Sharing Info (Layer 2)
  getHomeSharingInfo: () => ipcRenderer.invoke('server:getHomeSharingInfo'),

  // Scan Progress Listener
  onScanProgress: (callback) => {
    const subscription = (_event, progress) => callback(progress);
    ipcRenderer.on('scan:progress', subscription);
    return () => ipcRenderer.removeListener('scan:progress', subscription);
  },

  // Automatic Background Updater (Electron)
  getAppInfo: () => ipcRenderer.invoke('ota:getAppInfo'),
  checkForUpdates: () => ipcRenderer.invoke('ota:checkForUpdates'),
  downloadUpdate: () => ipcRenderer.invoke('ota:downloadUpdate'),
  installUpdate: () => ipcRenderer.invoke('ota:installUpdate'),
  onUpdateStatus: (callback) => {
    const subscription = (_event, status) => callback(status);
    ipcRenderer.on('ota:status', subscription);
    return () => ipcRenderer.removeListener('ota:status', subscription);
  }
});
