export interface DesktopUpdateState {
  phase: 'disabled' | 'checking' | 'idle' | 'available' | 'downloading' | 'verifying'
    | 'ready' | 'installing' | 'error';
  currentVersion: string;
  version?: string;
  percent?: number;
  size?: number;
  notes?: string;
  message?: string;
}
