export interface LocalReaderFile {
  path: string;
  name: string;
  content: string;
  isBinary: boolean;
  mtimeMs: number;
  size: number;
}

export interface LocalReaderWriteResult {
  path: string;
  mtimeMs: number;
  size: number;
}

export interface ReaderFileChangeEvent {
  path: string;
  event: 'change' | 'unlink';
  mtimeMs?: number;
}

export interface CliInstallStatus {
  supported: boolean;
  installed: boolean;
  commandName: string;
  installPath: string;
  platform: string;
  inPath: boolean;
  message?: string;
}
