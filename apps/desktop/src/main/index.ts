import { app, BrowserWindow, ipcMain } from 'electron';
import { join } from 'node:path';
import { detectInstalledAgents } from '@partyvibe/agent-adapters';
import * as pty from 'node-pty';

let mainWindow: BrowserWindow | null = null;
const ptySessions = new Map<string, pty.IPty>();

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#0b0d12',
    title: 'PartyVibeIDE',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'));
  }

  mainWindow.on('closed', () => {
    for (const session of ptySessions.values()) {
      session.kill();
    }
    ptySessions.clear();
    mainWindow = null;
  });
}

function registerIpcHandlers(): void {
  ipcMain.handle('system:info', () => ({
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
    node: process.versions.node,
    chrome: process.versions.chrome,
  }));

  ipcMain.handle('agents:detect', async () => {
    return detectInstalledAgents();
  });

  ipcMain.handle(
    'pty:spawn',
    (_event, opts: { id: string; cwd?: string; cols?: number; rows?: number }) => {
      const existing = ptySessions.get(opts.id);
      if (existing) {
        existing.kill();
        ptySessions.delete(opts.id);
      }

      const shell =
        process.platform === 'win32'
          ? 'powershell.exe'
          : process.env.SHELL || '/bin/zsh';

      const term = pty.spawn(shell, [], {
        name: 'xterm-256color',
        cols: opts.cols ?? 90,
        rows: opts.rows ?? 24,
        cwd: opts.cwd || process.cwd(),
        env: process.env as Record<string, string>,
      });

      ptySessions.set(opts.id, term);

      term.onData((data) => {
        mainWindow?.webContents.send('pty:data', { id: opts.id, data });
      });

      term.onExit(({ exitCode }) => {
        ptySessions.delete(opts.id);
        mainWindow?.webContents.send('pty:exit', { id: opts.id, exitCode });
      });

      return { ok: true, pid: term.pid, shell };
    },
  );

  ipcMain.on('pty:write', (_event, payload: { id: string; data: string }) => {
    ptySessions.get(payload.id)?.write(payload.data);
  });

  ipcMain.on(
    'pty:resize',
    (_event, payload: { id: string; cols: number; rows: number }) => {
      ptySessions.get(payload.id)?.resize(payload.cols, payload.rows);
    },
  );

  ipcMain.on('pty:kill', (_event, id: string) => {
    const term = ptySessions.get(id);
    if (term) {
      term.kill();
      ptySessions.delete(id);
    }
  });
}

app.whenReady().then(() => {
  registerIpcHandlers();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
