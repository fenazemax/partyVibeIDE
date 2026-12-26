import { contextBridge, ipcRenderer } from 'electron';
import type {
  AgentEvent,
  AgentType,
  BrowserState,
  DetectedAgent,
  FileDiffDetail,
  DiffFileStatus,
  DiffFileSummary,
  FileTreeEntry,
  ProjectRecord,
  SpannerCgStatus,
  WorktreeInfo,
  WorktreeVisibility,
} from '@partyvibe/shared';

export interface SystemInfo {
  platform: string;
  arch: string;
  electron: string;
  node: string;
  chrome: string;
  cdpPort: number;
}

export interface PartyVibeAPI {
  getSystemInfo: () => Promise<SystemInfo>;

  // Projects & Worktrees
  listProjects: () => Promise<ProjectRecord[]>;
  pickAndAddProject: () => Promise<{
    project: ProjectRecord;
    projects: ProjectRecord[];
    spannerCreated: boolean;
  } | null>;
  createNewProject: (name: string) => Promise<{
    project: ProjectRecord;
    projects: ProjectRecord[];
    spannerCreated: boolean;
  } | null>;
  removeProject: (projectId: string) => Promise<ProjectRecord[]>;
  getSpannerCgStatus: (projectRoot: string) => Promise<SpannerCgStatus>;
  syncSpannerCg: (projectRoot: string) => Promise<SpannerCgStatus>;
  onSpannerCgStatus: (
    cb: (payload: { projectRoot: string; status: SpannerCgStatus }) => void,
  ) => () => void;
  listWorktrees: (projectId: string) => Promise<WorktreeInfo[]>;
  createWorktree: (projectId: string, name: string) => Promise<WorktreeInfo[]>;
  removeWorktree: (
    projectId: string,
    worktreePath: string,
    force?: boolean,
  ) => Promise<WorktreeInfo[]>;
  setWorktreeVisibility: (
    worktreePath: string,
    visibility: WorktreeVisibility,
  ) => Promise<{ ok: boolean }>;
  watchWorktree: (worktreePath: string | null) => Promise<{ ok: boolean }>;
  onWorktreeChanged: (cb: (payload: { worktreePath: string }) => void) => () => void;

  // Git & Files
  getDiffSummary: (worktreePath: string) => Promise<DiffFileSummary[]>;
  getFileDiff: (
    worktreePath: string,
    relPath: string,
    status: DiffFileStatus,
  ) => Promise<FileDiffDetail>;
  getFileTree: (worktreePath: string) => Promise<FileTreeEntry[]>;
  readFile: (
    worktreePath: string,
    relPath: string,
  ) => Promise<{ content: string; isBinary: boolean }>;
  writeFile: (
    worktreePath: string,
    relPath: string,
    content: string,
  ) => Promise<{ ok: boolean }>;
  openInEditor: (path: string, editor?: 'code' | 'cursor') => Promise<{ ok: boolean }>;
  openPath: (targetPath: string) => Promise<{ ok: boolean }>;

  // Agents
  detectAgents: () => Promise<DetectedAgent[]>;
  runAgentPrompt: (opts: {
    worktreeId: string;
    cwd: string;
    agentType: AgentType;
    prompt: string;
  }) => Promise<{ ok: boolean }>;
  stopAgent: (worktreeId: string) => Promise<{ ok: boolean }>;
  onAgentEvent: (
    cb: (payload: { worktreeId: string; event: AgentEvent }) => void,
  ) => () => void;

  // PTY
  spawnPty: (opts: {
    id: string;
    cwd?: string;
    cols?: number;
    rows?: number;
    agentType?: AgentType;
  }) => Promise<{ ok: boolean; pid: number; shell: string }>;
  writePty: (id: string, data: string) => void;
  resizePty: (id: string, cols: number, rows: number) => void;
  killPty: (id: string) => void;
  onPtyData: (cb: (payload: { id: string; data: string }) => void) => () => void;
  onPtyExit: (cb: (payload: { id: string; exitCode: number }) => void) => () => void;

  // Embedded Browser
  setBrowserBounds: (rect: {
    x: number;
    y: number;
    width: number;
    height: number;
    visible: boolean;
  }) => Promise<{ ok: boolean }>;
  navigateBrowser: (url: string) => Promise<BrowserState | undefined>;
  browserBack: () => Promise<void>;
  browserForward: () => Promise<void>;
  browserReload: () => Promise<void>;
  browserDevTools: () => Promise<void>;
  getBrowserState: () => Promise<BrowserState | undefined>;
  onBrowserState: (cb: (state: BrowserState) => void) => () => void;
}

const api: PartyVibeAPI = {
  getSystemInfo: () => ipcRenderer.invoke('system:info'),

  listProjects: () => ipcRenderer.invoke('projects:list'),
  pickAndAddProject: () => ipcRenderer.invoke('projects:pickAndAdd'),
  createNewProject: (name) => ipcRenderer.invoke('projects:createNew', name),
  removeProject: (projectId) => ipcRenderer.invoke('projects:remove', projectId),
  getSpannerCgStatus: (projectRoot) => ipcRenderer.invoke('spannercg:status', projectRoot),
  syncSpannerCg: (projectRoot) => ipcRenderer.invoke('spannercg:sync', projectRoot),
  onSpannerCgStatus: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: { projectRoot: string; status: SpannerCgStatus },
    ) => cb(payload);
    ipcRenderer.on('spannercg:status', listener);
    return () => ipcRenderer.removeListener('spannercg:status', listener);
  },
  listWorktrees: (projectId) => ipcRenderer.invoke('worktrees:list', projectId),
  createWorktree: (projectId, name) =>
    ipcRenderer.invoke('worktrees:create', { projectId, name }),
  removeWorktree: (projectId, worktreePath, force) =>
    ipcRenderer.invoke('worktrees:remove', { projectId, worktreePath, force }),
  setWorktreeVisibility: (worktreePath, visibility) =>
    ipcRenderer.invoke('worktrees:setVisibility', { worktreePath, visibility }),
  watchWorktree: (worktreePath) => ipcRenderer.invoke('worktrees:watch', worktreePath),
  onWorktreeChanged: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: { worktreePath: string },
    ) => cb(payload);
    ipcRenderer.on('worktree:changed', listener);
    return () => ipcRenderer.removeListener('worktree:changed', listener);
  },

  getDiffSummary: (worktreePath) => ipcRenderer.invoke('git:diffSummary', worktreePath),
  getFileDiff: (worktreePath, relPath, status) =>
    ipcRenderer.invoke('git:fileDiff', { worktreePath, relPath, status }),
  getFileTree: (worktreePath) => ipcRenderer.invoke('fs:tree', worktreePath),
  readFile: (worktreePath, relPath) =>
    ipcRenderer.invoke('fs:read', { worktreePath, relPath }),
  writeFile: (worktreePath, relPath, content) =>
    ipcRenderer.invoke('fs:write', { worktreePath, relPath, content }),
  openInEditor: (path, editor) =>
    ipcRenderer.invoke('shell:openInEditor', { path, editor }),
  openPath: (targetPath) => ipcRenderer.invoke('shell:openPath', targetPath),

  detectAgents: () => ipcRenderer.invoke('agents:detect'),
  runAgentPrompt: (opts) => ipcRenderer.invoke('agents:runPrompt', opts),
  stopAgent: (worktreeId) => ipcRenderer.invoke('agents:stop', worktreeId),
  onAgentEvent: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: { worktreeId: string; event: AgentEvent },
    ) => cb(payload);
    ipcRenderer.on('agents:event', listener);
    return () => ipcRenderer.removeListener('agents:event', listener);
  },

  spawnPty: (opts) => ipcRenderer.invoke('pty:spawn', opts),
  writePty: (id, data) => ipcRenderer.send('pty:write', { id, data }),
  resizePty: (id, cols, rows) => ipcRenderer.send('pty:resize', { id, cols, rows }),
  killPty: (id) => ipcRenderer.send('pty:kill', id),
  onPtyData: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: { id: string; data: string },
    ) => cb(payload);
    ipcRenderer.on('pty:data', listener);
    return () => ipcRenderer.removeListener('pty:data', listener);
  },
  onPtyExit: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: { id: string; exitCode: number },
    ) => cb(payload);
    ipcRenderer.on('pty:exit', listener);
    return () => ipcRenderer.removeListener('pty:exit', listener);
  },

  setBrowserBounds: (rect) => ipcRenderer.invoke('browser:setBounds', rect),
  navigateBrowser: (url) => ipcRenderer.invoke('browser:navigate', url),
  browserBack: () => ipcRenderer.invoke('browser:back'),
  browserForward: () => ipcRenderer.invoke('browser:forward'),
  browserReload: () => ipcRenderer.invoke('browser:reload'),
  browserDevTools: () => ipcRenderer.invoke('browser:devtools'),
  getBrowserState: () => ipcRenderer.invoke('browser:getState'),
  onBrowserState: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, state: BrowserState) => cb(state);
    ipcRenderer.on('browser:state', listener);
    return () => ipcRenderer.removeListener('browser:state', listener);
  },
};

contextBridge.exposeInMainWorld('partyvibe', api);
