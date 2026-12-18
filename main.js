const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const fs = require('fs');

let win = null;
let pendingPath = null;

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
    width: 1100, height: 820, minWidth: 720, minHeight: 540,
    title: '作文编辑器',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  win.loadFile('index.html');
}

function sendFile(p) {
  try {
    const buf = fs.readFileSync(p);
    if (win && !win.isDestroyed()) {
      win.webContents.send('open-file', { path: p, name: path.basename(p), data: buf });
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  } catch (e) { dialog.showErrorBox('打开失败', String(e)); }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const p = fileFromArgs(argv);
    if (p) sendFile(p);
    else if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });

  app.whenReady().then(() => {
    pendingPath = fileFromArgs(process.argv);
    createWindow();

    win.webContents.once('did-finish-load', () => {
      if (pendingPath) { sendFile(pendingPath); pendingPath = null; }
    });

    // 仅在打包后的正式版中检查更新
    if (app.isPackaged) {
      autoUpdater.on('error', (err) => {
        console.error('更新出错:', err);
      });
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
  if (win) sendFile(p); else pendingPath = p;
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

ipcMain.handle('open-file-dialog', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '打开文本文档',
    filters: [{ name: '文本文档', extensions: ['txt', 'md', 'text'] }, { name: '所有文件', extensions: ['*'] }],
    properties: ['openFile']
  });
  if (r.canceled || !r.filePaths.length) return null;
  const p = r.filePaths[0];
  try { return { path: p, name: path.basename(p), data: fs.readFileSync(p) }; }
  catch (e) { return null; }
});