import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { detectInstalledAgents, getAgentDescriptor } from '@partyvibe/agent-adapters';
import type {
  AgentType,
  DiffFileStatus,
  ProjectRecord,
  WorktreeVisibility,
} from '@partyvibe/shared';
import * as pty from 'node-pty';
import { AgentSessionManager } from '../daemon/agent-manager';
import {
  listFileTree,
  readWorktreeFile,
  WorktreeWatcher,
  writeWorktreeFile,
} from '../daemon/fs-service';
import {
  createWorktree,
  ensureGitRepo,
  getDiffSummary,
  getFileDiff,
  listWorktrees,
  removeWorktree,
} from '../daemon/git-service';
import {
  ensureProjectSpannerCgConfig,
  getSpannerCgStatus,
  syncProjectSpannerCg,
} from '../daemon/spannercg-service';
import { LocalStateStore } from '../daemon/store';
import { EmbeddedBrowserManager } from './browser-manager';

const CDP_PORT = Number(process.env.PARTYVIBE_CDP_PORT ?? 9333);
app.commandLine.appendSwitch('remote-debugging-port', String(CDP_PORT));

let mainWindow: BrowserWindow | null = null;
let browserManager: EmbeddedBrowserManager | null = null;
let stateStore: LocalStateStore;
const worktreeWatcher = new WorktreeWatcher();
const agentManager = new AgentSessionManager();
const ptySessions = new Map<string, pty.IPty>();

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#0b0d12',
    title: 'PartyVibeIDE',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  browserManager = new EmbeddedBrowserManager(mainWindow, CDP_PORT, (state) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('browser:state', state);
    }
  });

  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error('[renderer] did-fail-load:', code, desc, url);
  });
  mainWindow.webContents.on('console-message', (details) => {
    if (details.level === 'error' || details.level === 'warning') {
      console.error(`[renderer:${details.level}] ${details.message} (${details.sourceId}:${details.lineNumber})`);
    }
  });
  mainWindow.webContents.on('preload-error', (_e, preloadPath, err) => {
    console.error('[preload-error]', preloadPath, err);
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    const devUrl = process.env.ELECTRON_RENDERER_URL.replace('://localhost:', '://127.0.0.1:');
    const loadWithRetry = (attempt = 0): void => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      void mainWindow.loadURL(devUrl).catch(() => {
        if (attempt < 10) {
          setTimeout(() => loadWithRetry(attempt + 1), 300);
        }
      });
    };
    loadWithRetry();
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'));
  }

  mainWindow.on('closed', () => {
    worktreeWatcher.stop();
    agentManager.stopAll();
    browserManager?.destroy();
    browserManager = null;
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
    cdpPort: CDP_PORT,
  }));

  // --- Projects & Worktrees ---
  ipcMain.handle('projects:list', () => stateStore.getState().projects);

  async function registerFolderAsProject(folderPath: string) {
    const { rootPath, remoteUrl, autoInitializedGit } = await ensureGitRepo(folderPath);
    const spanner = ensureProjectSpannerCgConfig(rootPath, remoteUrl);
    const project: ProjectRecord = {
      id: `proj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: basename(rootPath),
      rootPath,
      remoteUrl,
      autoInitializedGit,
      spannerCgRepoId: spanner.repoId,
      addedAt: Date.now(),
    };
    const projects = stateStore.upsertProject(project);
    // Non-blocking background sync if machine SpannerCG config exists
    void syncProjectSpannerCg(rootPath).then((st) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('spannercg:status', { projectRoot: rootPath, status: st });
      }
    });
    return { project, projects, spannerCreated: spanner.created };
  }

  ipcMain.handle('projects:pickAndAdd', async () => {
    if (!mainWindow) return null;
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Выберите папку проекта',
      properties: ['openDirectory'],
    });
    if (picked.canceled || picked.filePaths.length === 0) return null;
    return registerFolderAsProject(picked.filePaths[0]!);
  });

  ipcMain.handle('projects:createNew', async (_e, name: string) => {
    if (!mainWindow) return null;
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Выберите родительскую папку для нового проекта',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || picked.filePaths.length === 0) return null;
    const safeName =
      name
        .trim()
        .replace(/[<>:"/\\|?*]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'new-party-project';
    const targetDir = join(picked.filePaths[0]!, safeName);
    mkdirSync(targetDir, { recursive: true });
    return registerFolderAsProject(targetDir);
  });

  ipcMain.handle('spannercg:status', async (_e, projectRoot: string) => {
    return getSpannerCgStatus(projectRoot);
  });

  ipcMain.handle('spannercg:sync', async (_e, projectRoot: string) => {
    const status = await syncProjectSpannerCg(projectRoot);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('spannercg:status', { projectRoot, status });
    }
    return status;
  });

  ipcMain.handle('projects:remove', (_e, projectId: string) => {
    return stateStore.removeProject(projectId);
  });

  ipcMain.handle('worktrees:list', async (_e, projectId: string) => {
    const project = stateStore.getState().projects.find((p) => p.id === projectId);
    if (!project) return [];
    return listWorktrees(project.rootPath, project.id, (wtPath) =>
      stateStore.getWorktreeVisibility(wtPath),
    );
  });

  ipcMain.handle(
    'worktrees:create',
    async (_e, opts: { projectId: string; name: string }) => {
      const project = stateStore.getState().projects.find((p) => p.id === opts.projectId);
      if (!project) throw new Error('Project not found');
      await createWorktree(project.rootPath, opts.name);
      return listWorktrees(project.rootPath, project.id, (wtPath) =>
        stateStore.getWorktreeVisibility(wtPath),
      );
    },
  );

  ipcMain.handle(
    'worktrees:remove',
    async (_e, opts: { projectId: string; worktreePath: string; force?: boolean }) => {
      const project = stateStore.getState().projects.find((p) => p.id === opts.projectId);
      if (!project) throw new Error('Project not found');
      await removeWorktree(project.rootPath, opts.worktreePath, opts.force ?? false);
      return listWorktrees(project.rootPath, project.id, (wtPath) =>
        stateStore.getWorktreeVisibility(wtPath),
      );
    },
  );

  ipcMain.handle(
    'worktrees:setVisibility',
    (_e, opts: { worktreePath: string; visibility: WorktreeVisibility }) => {
      stateStore.setWorktreeVisibility(opts.worktreePath, opts.visibility);
      return { ok: true };
    },
  );

  ipcMain.handle('worktrees:watch', (_e, worktreePath: string | null) => {
    if (!worktreePath) {
      worktreeWatcher.stop();
      return { ok: true };
    }
    worktreeWatcher.watch(worktreePath, () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('worktree:changed', { worktreePath });
      }
    });
    return { ok: true };
  });

  // --- Git Diff & Files ---
  ipcMain.handle('git:diffSummary', async (_e, worktreePath: string) => {
    return getDiffSummary(worktreePath);
  });

  ipcMain.handle(
    'git:fileDiff',
    async (
      _e,
      opts: { worktreePath: string; relPath: string; status: DiffFileStatus },
    ) => {
      return getFileDiff(opts.worktreePath, opts.relPath, opts.status);
    },
  );

  ipcMain.handle('fs:tree', (_e, worktreePath: string) => {
    return listFileTree(worktreePath);
  });

  ipcMain.handle('fs:read', (_e, opts: { worktreePath: string; relPath: string }) => {
    return readWorktreeFile(opts.worktreePath, opts.relPath);
  });

  ipcMain.handle(
    'fs:write',
    (_e, opts: { worktreePath: string; relPath: string; content: string }) => {
      writeWorktreeFile(opts.worktreePath, opts.relPath, opts.content);
      return { ok: true };
    },
  );

  // --- External Editor / Explorer ---
  ipcMain.handle(
    'shell:openInEditor',
    (_e, opts: { path: string; editor?: 'code' | 'cursor' }) => {
      const cmd = opts.editor ?? stateStore.getState().preferredEditor;
      execFile(cmd, [opts.path], { shell: process.platform === 'win32', windowsHide: true }, () => {
        // best-effort launch
      });
      return { ok: true, editor: cmd };
    },
  );

  ipcMain.handle('shell:openPath', async (_e, targetPath: string) => {
    await shell.openPath(targetPath);
    return { ok: true };
  });

  // --- Agents ---
  ipcMain.handle('agents:detect', async () => detectInstalledAgents());

  ipcMain.handle(
    'agents:runPrompt',
    (
      _e,
      opts: { worktreeId: string; cwd: string; agentType: AgentType; prompt: string },
    ) => {
      agentManager.runPrompt(opts.worktreeId, opts.cwd, opts.agentType, opts.prompt, (wtId, ev) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('agents:event', { worktreeId: wtId, event: ev });
        }
      });
      return { ok: true };
    },
  );

  ipcMain.handle('agents:stop', (_e, worktreeId: string) => {
    agentManager.stop(worktreeId);
    return { ok: true };
  });

  // --- PTY Terminals ---
  ipcMain.handle(
    'pty:spawn',
    (
      _event,
      opts: {
        id: string;
        cwd?: string;
        cols?: number;
        rows?: number;
        agentType?: AgentType;
      },
    ) => {
      const existing = ptySessions.get(opts.id);
      if (existing) {
        existing.kill();
        ptySessions.delete(opts.id);
      }

      const defaultShell =
        process.platform === 'win32'
          ? 'powershell.exe'
          : process.env.SHELL || '/bin/zsh';

      const descriptor = opts.agentType ? getAgentDescriptor(opts.agentType) : null;
      const file = descriptor
        ? process.platform === 'win32'
          ? 'powershell.exe'
          : descriptor.command
        : defaultShell;
      const args = descriptor
        ? process.platform === 'win32'
          ? ['-NoExit', '-Command', descriptor.command]
          : descriptor.interactiveArgs
        : [];

      const term = pty.spawn(file, args, {
        name: 'xterm-256color',
        cols: opts.cols ?? 90,
        rows: opts.rows ?? 24,
        cwd: opts.cwd || process.cwd(),
        env: process.env as Record<string, string>,
      });

      ptySessions.set(opts.id, term);

      term.onData((data) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('pty:data', { id: opts.id, data });
        }
      });

      term.onExit(({ exitCode }) => {
        ptySessions.delete(opts.id);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('pty:exit', { id: opts.id, exitCode });
        }
      });

      return { ok: true, pid: term.pid, shell: descriptor ? descriptor.command : file };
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

  // --- Embedded Browser (WebContentsView + CDP) ---
  ipcMain.handle(
    'browser:setBounds',
    (_e, rect: { x: number; y: number; width: number; height: number; visible: boolean }) => {
      browserManager?.setBounds(rect);
      return { ok: true };
    },
  );

  ipcMain.handle('browser:navigate', async (_e, url: string) => {
    await browserManager?.navigate(url);
    return browserManager?.getState();
  });

  ipcMain.handle('browser:back', () => browserManager?.goBack());
  ipcMain.handle('browser:forward', () => browserManager?.goForward());
  ipcMain.handle('browser:reload', () => browserManager?.reload());
  ipcMain.handle('browser:devtools', () => browserManager?.toggleDevTools());
  ipcMain.handle('browser:getState', () => browserManager?.getState());
}

app.whenReady().then(() => {
  stateStore = new LocalStateStore(app.getPath('userData'));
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
