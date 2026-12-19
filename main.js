const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const fs = require('fs');
const fsp = require('fs').promises;

// ---------- 轻量持久化 store ----------
const store = (() => {
  let file = null, data = {}, timer = null;
  function init() {
    if (file) return;
    file = path.join(app.getPath('userData'), 'app-state.json');
    try { data = JSON.parse(fs.readFileSync(file, 'utf-8')); } catch { data = {}; }
  }
  function flush() {
    clearTimeout(timer); timer = null;
    if (!file) return;
    try { fs.writeFileSync(file, JSON.stringify(data)); } catch (e) { console.error('store flush', e); }
  }
  function get(key, def) { init(); return key in data ? data[key] : def; }
  function set(key, val) {
    init();
    data[key] = val;
    clearTimeout(timer);
    timer = setTimeout(flush, 300);
  }
  return { get, set, flush };
})();

app.on('before-quit', () => store.flush());

let win = null;
let pendingPath = null;

// ---------- 界面状态 ----------
ipcMain.handle('state:load', () => store.get('uiState', null));
ipcMain.handle('state:save', (_, snap) => {
  store.set('uiState', snap);
  return true;
});

// ---------- 设置 ----------
ipcMain.handle('settings:get', () => ({
  autoSavePath: store.get('autoSavePath', null),
  autoSaveEnabled: !!store.get('autoSaveEnabled', false),
}));

ipcMain.handle('settings:chooseDir', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: '选择自动保存文件夹',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (canceled || !filePaths[0]) return null;
  store.set('autoSavePath', filePaths[0]);
  store.set('autoSaveEnabled', true);
  return filePaths[0];
});

ipcMain.handle('settings:clear', () => {
  store.set('autoSavePath', null);
  store.set('autoSaveEnabled', false);
  return true;
});

ipcMain.handle('settings:setEnabled', (_, v) => {
  store.set('autoSaveEnabled', !!v);
  return true;
});

// ---------- 保存文件 ----------
function sanitizeFileName(name) {
  return (name || '未命名.txt')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/^\.+/, '')
    .trim() || '未命名.txt';
}

ipcMain.handle('file:save', async (_, { defaultName, content }) => {
  let targetPath = null;
  const autoPath = store.get('autoSavePath', null);
  const enabled = !!store.get('autoSaveEnabled', false);

  if (enabled && autoPath && fs.existsSync(autoPath)) {
    targetPath = path.join(autoPath, sanitizeFileName(defaultName));
  } else {
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: '保存作文',
      defaultPath: defaultName,
      filters: [{ name: '文本文件', extensions: ['txt'] }],
    });
    if (canceled || !filePath) return { success: false };
    targetPath = filePath;
  }

  try {
    await fsp.writeFile(targetPath, '\ufeff' + (content || ''), 'utf-8');
    return { success: true, filePath: targetPath };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// ---------- 打开文件 ----------
ipcMain.handle('open-file-dialog', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '打开文本文档',
    filters: [
      { name: '文本文档', extensions: ['txt', 'md', 'text'] },
      { name: '所有文件', extensions: ['*'] },
    ],
    properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths.length) return null;
  const p = r.filePaths[0];
  try {
    return { path: p, name: path.basename(p), data: fs.readFileSync(p) };
  } catch {
    return null;
  }
});

function fileFromArgs(argv) {
  const start = app.isPackaged ? 1 : 2;
  for (let i = start; i < argv.length; i++) {
    const a = argv[i];
    if (a && !a.startsWith('-') && fs.existsSync(a) && /\.(txt|md|text)$/i.test(a)) return a;
  }
  return null;
}

function createWindow() {
  win = new BrowserWindow({
    name: 'main-window',
    width: 1100,
    height: 820,
    minWidth: 720,
    minHeight: 540,
    title: '作文编辑器',
    autoHideMenuBar: true,
    windowStatePersistence: true, // 恢复上次窗口位置/大小
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.loadFile(path.join(__dirname, 'index.html'));
}

function sendFile(p) {
  try {
    const buf = fs.readFileSync(p);
    if (win && !win.isDestroyed()) {
      win.webContents.send('open-file', {
        path: p,
        name: path.basename(p),
        data: buf,
      });
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  } catch (e) {
    dialog.showErrorBox('打开失败', String(e));
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const p = fileFromArgs(argv);
    if (p) sendFile(p);
    else if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    pendingPath = fileFromArgs(process.argv);
    createWindow();

    win.webContents.once('did-finish-load', () => {
      if (pendingPath) {
        sendFile(pendingPath);
        pendingPath = null;
      }
    });

    if (app.isPackaged) {
      autoUpdater.on('error', (err) => console.error('更新出错:', err));
      autoUpdater.checkForUpdatesAndNotify().catch((err) => {
        console.error('检查更新失败:', err);
      });
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('open-file', (e, p) => {
  e.preventDefault();
  if (win) sendFile(p);
  else pendingPath = p;
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});