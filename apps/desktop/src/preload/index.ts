import { contextBridge, ipcRenderer } from 'electron';
import type { DetectedAgent } from '@partyvibe/shared';

export interface SystemInfo {
  platform: string;
  arch: string;
  electron: string;
  node: string;
  chrome: string;
}

export interface PartyVibeAPI {
  getSystemInfo: () => Promise<SystemInfo>;
  detectAgents: () => Promise<DetectedAgent[]>;
  spawnPty: (opts: {
    id: string;
    cwd?: string;
    cols?: number;
    rows?: number;
  }) => Promise<{ ok: boolean; pid: number; shell: string }>;
  writePty: (id: string, data: string) => void;
  resizePty: (id: string, cols: number, rows: number) => void;
  killPty: (id: string) => void;
  onPtyData: (cb: (payload: { id: string; data: string }) => void) => () => void;
  onPtyExit: (cb: (payload: { id: string; exitCode: number }) => void) => () => void;
}

const api: PartyVibeAPI = {
  getSystemInfo: () => ipcRenderer.invoke('system:info'),
  detectAgents: () => ipcRenderer.invoke('agents:detect'),
  spawnPty: (opts) => ipcRenderer.invoke('pty:spawn', opts),
  writePty: (id, data) => ipcRenderer.send('pty:write', { id, data }),
  resizePty: (id, cols, rows) => ipcRenderer.send('pty:resize', { id, cols, rows }),
  killPty: (id) => ipcRenderer.send('pty:kill', id),
  onPtyData: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, payload: { id: string; data: string }) =>
      cb(payload);
    ipcRenderer.on('pty:data', listener);
    return () => ipcRenderer.removeListener('pty:data', listener);
  },
  onPtyExit: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, payload: { id: string; exitCode: number }) =>
      cb(payload);
    ipcRenderer.on('pty:exit', listener);
    return () => ipcRenderer.removeListener('pty:exit', listener);
  },
};

contextBridge.exposeInMainWorld('partyvibe', api);
