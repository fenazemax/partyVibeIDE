import { existsSync, lstatSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, resolve } from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';

export const MAX_READER_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_READER_IMAGE_BYTES = 8 * 1024 * 1024;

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

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
};

const INTERNAL_WRITE_GRACE_MS = 900;

export function normalizeFilePathKey(filePath: string): string {
  const resolved = resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function isMarkdownFilePath(filePath: string): boolean {
  const ext = extname(filePath).toLowerCase();
  return ext === '.md' || ext === '.markdown' || ext === '.mdx';
}

export function readLocalFile(filePath: string): LocalReaderFile {
  const trimmed = filePath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error('Некорректный путь к файлу');
  }
  const target = resolve(trimmed);
  let st;
  try {
    st = statSync(target);
  } catch {
    throw new Error('Файл не найден');
  }
  if (!st.isFile()) {
    throw new Error('Указанный путь не является обычным файлом');
  }
  if (st.size > MAX_READER_FILE_BYTES) {
    throw new Error('Файл больше 2 МБ');
  }
  const buf = readFileSync(target);
  const text = buf.toString('utf8');
  if (buf.includes(0) || !Buffer.from(text, 'utf8').equals(buf)) {
    return {
      path: target,
      name: basename(target),
      content: '',
      isBinary: true,
      mtimeMs: st.mtimeMs,
      size: st.size,
    };
  }
  return {
    path: target,
    name: basename(target),
    content: text,
    isBinary: false,
    mtimeMs: st.mtimeMs,
    size: st.size,
  };
}

export function writeLocalFile(filePath: string, content: string): LocalReaderWriteResult {
  const trimmed = filePath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error('Некорректный путь к файлу');
  }
  const target = resolve(trimmed);
  const byteLength = Buffer.byteLength(content, 'utf8');
  if (byteLength > MAX_READER_FILE_BYTES) {
    throw new Error('Файл больше 2 МБ');
  }
  const existing = lstatSync(target, { throwIfNoEntry: false });
  if (existing && !existing.isFile() && !existing.isSymbolicLink()) {
    throw new Error('Можно сохранять только обычные файлы');
  }
  writeFileSync(target, content, 'utf8');
  const st = statSync(target);
  return {
    path: target,
    mtimeMs: st.mtimeMs,
    size: st.size,
  };
}

export function readLocalImageDataUrl(
  baseFilePath: string,
  rawSrc: string,
): { dataUrl: string; mimeType: string } | null {
  const trimmed = rawSrc.trim().replace(/^<|>$/g, '').trim();
  if (!trimmed || /^(https?:|mailto:|data:|blob:|javascript:)/i.test(trimmed)) {
    return null;
  }

  let candidate: string;
  if (/^file:/i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      let pathname = decodeURIComponent(url.pathname);
      if (/^\/[a-zA-Z]:[\\/]/.test(pathname)) {
        pathname = pathname.slice(1);
      }
      candidate = resolve(pathname);
    } catch {
      return null;
    }
  } else if (isAbsolute(trimmed)) {
    candidate = resolve(trimmed);
  } else {
    candidate = resolve(dirname(resolve(baseFilePath)), trimmed);
  }

  const mimeType = IMAGE_MIME_BY_EXT[extname(candidate).toLowerCase()];
  if (!mimeType) return null;

  try {
    const st = statSync(candidate);
    if (!st.isFile() || st.size > MAX_READER_IMAGE_BYTES) return null;
    const buf = readFileSync(candidate);
    return {
      dataUrl: `data:${mimeType};base64,${buf.toString('base64')}`,
      mimeType,
    };
  } catch {
    return null;
  }
}

export function extractCliFilePaths(
  argv: string[],
  opts: { cwd?: string; isPackaged?: boolean; fileExists?: (p: string) => boolean } = {},
): string[] {
  const cwd = opts.cwd ?? process.cwd();
  const isPackaged = opts.isPackaged ?? true;
  const checkFile =
    opts.fileExists ??
    ((p: string) => {
      try {
        return existsSync(p) && statSync(p).isFile();
      } catch {
        return false;
      }
    });

  // In packaged builds argv is [exe, ...args]. In dev mode argv may be [electron, appPath, ...args].
  const startIndex = isPackaged ? 1 : 2;
  const seen = new Set<string>();
  const result: string[] = [];

  for (let i = startIndex; i < argv.length; i++) {
    const raw = argv[i]?.trim();
    if (!raw) continue;
    if (raw === '--') continue;
    if (raw.startsWith('-')) continue;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw) && !/^file:\/\//i.test(raw)) continue;

    let candidate = raw;
    if (/^file:\/\//i.test(raw)) {
      try {
        const parsed = new URL(raw);
        candidate = decodeURIComponent(parsed.pathname);
        if (/^\/[a-zA-Z]:[\\/]/.test(candidate)) {
          candidate = candidate.slice(1);
        }
      } catch {
        continue;
      }
    }

    const lower = candidate.toLowerCase();
    if (lower.endsWith('.asar') || lower === '.' || lower === '..') continue;

    const resolved = isAbsolute(candidate) ? resolve(candidate) : resolve(cwd, candidate);
    if (!checkFile(resolved)) continue;
    const key = normalizeFilePathKey(resolved);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(resolved);
  }

  return result;
}

export class LocalFileWatcher {
  private watchers = new Map<string, { path: string; watcher: FSWatcher }>();
  private timers = new Map<string, NodeJS.Timeout>();
  private recentWrites = new Map<string, number>();
  private listener: ((event: ReaderFileChangeEvent) => void) | null = null;

  onChange(cb: (event: ReaderFileChangeEvent) => void): void {
    this.listener = cb;
  }

  markInternalWrite(filePath: string): void {
    this.recentWrites.set(normalizeFilePathKey(filePath), Date.now());
  }

  setWatchedPaths(paths: string[]): void {
    const desired = new Map<string, string>();
    for (const raw of paths) {
      if (!raw?.trim()) continue;
      const resolved = resolve(raw.trim());
      desired.set(normalizeFilePathKey(resolved), resolved);
    }

    for (const [key, entry] of this.watchers.entries()) {
      if (!desired.has(key)) {
        const timer = this.timers.get(key);
        if (timer) {
          clearTimeout(timer);
          this.timers.delete(key);
        }
        void entry.watcher.close();
        this.watchers.delete(key);
      }
    }

    for (const [key, filePath] of desired.entries()) {
      if (this.watchers.has(key)) continue;
      const watcher = chokidar.watch(filePath, {
        ignoreInitial: true,
        awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 40 },
      });

      const emit = (kind: 'change' | 'unlink') => {
        const wroteAt = this.recentWrites.get(key);
        if (kind === 'change' && wroteAt && Date.now() - wroteAt < INTERNAL_WRITE_GRACE_MS) {
          return;
        }
        const prev = this.timers.get(key);
        if (prev) clearTimeout(prev);
        this.timers.set(
          key,
          setTimeout(() => {
            this.timers.delete(key);
            let mtimeMs: number | undefined;
            if (kind === 'change') {
              try {
                mtimeMs = statSync(filePath).mtimeMs;
              } catch {
                // file may have been removed right after change
              }
            }
            this.listener?.({ path: filePath, event: kind, mtimeMs });
          }, 150),
        );
      };

      watcher.on('change', () => emit('change'));
      watcher.on('add', () => emit('change'));
      watcher.on('unlink', () => emit('unlink'));
      watcher.on('error', (error) => console.warn('Reader file watcher:', error));

      this.watchers.set(key, { path: filePath, watcher });
    }
  }

  stopAll(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const entry of this.watchers.values()) {
      void entry.watcher.close();
    }
    this.watchers.clear();
    this.recentWrites.clear();
  }
}
