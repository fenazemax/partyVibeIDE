export interface DesktopUpdateState {
  phase: 'disabled' | 'checking' | 'idle' | 'available' | 'manual' | 'downloading' | 'verifying'
    | 'ready' | 'installing' | 'error';
  currentVersion: string;
  version?: string;
  manualAsset?: string;
  percent?: number;
  size?: number;
  notes?: string;
  message?: string;
  logPath?: string;
  canForceInstall?: boolean;
}
