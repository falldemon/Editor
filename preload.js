const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('electronAPI', {
  onOpenFile: (cb) => ipcRenderer.on('open-file', (_e, payload) => cb(payload)),
  openFileDialog: () => ipcRenderer.invoke('open-file-dialog'),
 // 新增：界面状态
  loadState: () => ipcRenderer.invoke('state:load'),
  saveState: (snap) => ipcRenderer.invoke('state:save', snap),

  // 新增：保存文件
  saveFile: (payload) => ipcRenderer.invoke('file:save', payload),

  // 新增：设置
  getSettings: () => ipcRenderer.invoke('settings:get'),
  chooseAutoSaveDir: () => ipcRenderer.invoke('settings:chooseDir'),
  clearAutoSaveDir: () => ipcRenderer.invoke('settings:clear'),
  setAutoSaveEnabled: (v) => ipcRenderer.invoke('settings:setEnabled', v),
  
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  onUpdateStatus: (cb) => ipcRenderer.on('update-status', (_e, payload) => cb(payload)),
});