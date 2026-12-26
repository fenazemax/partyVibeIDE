import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import { isSecretFile, type FileTreeEntry } from '@partyvibe/shared';

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  'build',
  '.next',
  '.turbo',
  '.cache',
  'coverage',
]);

function assertInsideRoot(rootPath: string, relPath: string): string {
  const absRoot = resolve(rootPath);
  const target = resolve(absRoot, relPath);
  const rel = relative(absRoot, target);
  if (rel.startsWith('..') || resolve(target) === resolve('..')) {
    throw new Error('Access outside worktree root is denied');
  }
  return target;
}

export function listFileTree(rootPath: string, maxDepth = 4): FileTreeEntry[] {
  const walk = (dir: string, depth: number): FileTreeEntry[] => {
    if (depth > maxDepth) return [];
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return [];
    }

    const dirs: FileTreeEntry[] = [];
    const files: FileTreeEntry[] = [];

    for (const name of entries) {
      if (IGNORED_DIRS.has(name)) continue;
      const fullPath = join(dir, name);
      const relPath = relative(rootPath, fullPath).replace(/\\/g, '/');
      try {
        const st = statSync(fullPath);
        if (st.isDirectory()) {
          dirs.push({
            name,
            path: relPath,
            type: 'dir',
            isSecret: false,
            children: depth < maxDepth ? walk(fullPath, depth + 1) : [],
          });
        } else {
          files.push({
            name,
            path: relPath,
            type: 'file',
            isSecret: isSecretFile(relPath),
          });
        }
      } catch {
        // skip unreadable entries
      }
    }

    dirs.sort((a, b) => a.name.localeCompare(b.name));
    files.sort((a, b) => a.name.localeCompare(b.name));
    return [...dirs, ...files];
  };

  return walk(rootPath, 0);
}

export function readWorktreeFile(rootPath: string, relPath: string): {
  content: string;
  isBinary: boolean;
} {
  const target = assertInsideRoot(rootPath, relPath);
  const buf = readFileSync(target);
  if (buf.subarray(0, 8000).includes(0)) {
    return { content: '', isBinary: true };
  }
  return { content: buf.subarray(0, 512 * 1024).toString('utf8'), isBinary: false };
}

export function writeWorktreeFile(rootPath: string, relPath: string, content: string): void {
  const target = assertInsideRoot(rootPath, relPath);
  writeFileSync(target, content, 'utf8');
}

export class WorktreeWatcher {
  private watcher: FSWatcher | null = null;
  private timer: NodeJS.Timeout | null = null;
  private currentPath: string | null = null;

  watch(worktreePath: string, onChange: () => void): void {
    if (this.currentPath === worktreePath && this.watcher) return;
    this.stop();
    this.currentPath = worktreePath;

    const trigger = () => {
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.timer = null;
        onChange();
      }, 250);
    };

    this.watcher = chokidar.watch(worktreePath, {
      ignoreInitial: true,
      ignored: (p: string) => {
        const norm = p.replace(/\\/g, '/');
        return (
          norm.includes('/.git/') ||
          norm.includes('/node_modules/') ||
          norm.includes('/dist/') ||
          norm.includes('/out/') ||
          norm.includes('/.turbo/')
        );
      },
      depth: 6,
    });

    this.watcher.on('add', trigger);
    this.watcher.on('change', trigger);
    this.watcher.on('unlink', trigger);
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.watcher) {
      void this.watcher.close();
      this.watcher = null;
    }
    this.currentPath = null;
  }
}
