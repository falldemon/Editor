const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const fs = require('fs');
const fsp = require('fs').promises;

let win = null;
let pendingPath = null;

// ---------- 手动确认更新 ----------
autoUpdater.autoDownload = false;          // 不自动下载
autoUpdater.autoInstallOnAppQuit = false;  // 退出时不自动安装

let updateChecking = false;

function setupUpdater() {
  autoUpdater.on('checking-for-update', () => {
    updateChecking = true;
    if (win && !win.isDestroyed()) {
      win.webContents.send('update-status', { status: 'checking' });
    }
  });

  autoUpdater.on('update-not-available', async () => {
    updateChecking = false;
    if (win && !win.isDestroyed()) {
      win.webContents.send('update-status', { status: 'latest' });
    }
    await dialog.showMessageBox(win, {
      type: 'info',
      title: '检查更新',
      message: '当前已经是最新版本。',
      buttons: ['好的'],
    });
  });

  autoUpdater.on('update-available', async (info) => {
    updateChecking = false;
    if (win && !win.isDestroyed()) {
      win.webContents.send('update-status', {
        status: 'available',
        version: info.version,
      });
    }

    const { response } = await dialog.showMessageBox(win, {
      type: 'info',
      title: '发现新版本',
      message: `发现新版本 ${info.version}，是否现在下载？`,
      buttons: ['下载更新', '暂不更新'],
      defaultId: 0,
      cancelId: 1,
    });

    if (response === 0) {
      autoUpdater.downloadUpdate().catch((e) => {
        dialog.showErrorBox('下载失败', String(e));
      });
    }
  });

  autoUpdater.on('download-progress', (p) => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('update-status', {
        status: 'downloading',
        percent: Math.round(p.percent),
      });
    }
  });

  autoUpdater.on('update-downloaded', async (info) => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('update-status', {
        status: 'downloaded',
        version: info.version,
      });
    }

    const { response } = await dialog.showMessageBox(win, {
      type: 'info',
      title: '更新已下载',
      message: `新版本 ${info.version} 已下载完成，是否立即重启安装？`,
      buttons: ['立即重启安装', '稍后安装'],
      defaultId: 0,
      cancelId: 1,
    });

    if (response === 0) {
      setImmediate(() => autoUpdater.quitAndInstall());
    }
  });

  autoUpdater.on('error', (err) => {
    updateChecking = false;
    console.error('更新出错:', err);
    if (win && !win.isDestroyed()) {
      win.webContents.send('update-status', {
        status: 'error',
        message: String(err),
      });
    }
  });
}

// 手动触发检查更新
ipcMain.handle('update:check', async () => {
  if (!app.isPackaged) {
    return { ok: false, message: '开发模式下不检查更新' };
  }
  if (updateChecking) {
    return { ok: false, message: '正在检查更新，请稍候' };
  }
  try {
    await autoUpdater.checkForUpdates();
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e.message };
  }
});

// ---------- 轻量持久化 store ----------
const store = (() => {
  let file = null;
  let data = {};
  let timer = null;

  function init() {
    if (file) return;
    file = path.join(app.getPath('userData'), 'app-state.json');
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf-8'));
    } catch {
      data = {};
    }
  }

  function flush() {
    clearTimeout(timer);
    timer = null;
    if (!file) return;
    try {
      fs.writeFileSync(file, JSON.stringify(data));
    } catch (e) {
      console.error('store flush', e);
    }
  }

  function get(key, def) {
    init();
    return key in data ? data[key] : def;
  }

  function set(key, val) {
    init();
    data[key] = val;
    clearTimeout(timer);
    timer = setTimeout(flush, 300);
  }

  return { get, set, flush };
})();

app.on('before-quit', () => store.flush());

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
    if (a && !a.startsWith('-') && fs.existsSync(a) && /\.(txt|md|text)$/i.test(a)) {
      return a;
    }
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
    windowStatePersistence: true,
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
    setupUpdater();

    pendingPath = fileFromArgs(process.argv);
    createWindow();

    win.webContents.once('did-finish-load', () => {
      if (pendingPath) {
        sendFile(pendingPath);
        pendingPath = null;
      }
    });

    // 启动时只检查、不自动下载；必须打包后才检查
    if (app.isPackaged) {
      autoUpdater.checkForUpdates().catch((err) => {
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