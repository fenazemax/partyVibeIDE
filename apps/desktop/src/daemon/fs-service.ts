import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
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

const MAX_FILE_BYTES = 512 * 1024;

// Use the same portable path syntax for the editor, Git and received snapshots.
// Missing components are allowed for deleted files and new snapshot directories.
export function worktreeFilePath(rootPath: string, relPath: string): string {
  const parts = relPath.split('/');
  let target = resolve(rootPath);
  for (const [index, part] of parts.entries()) {
    if (!part || /[\\:\0]|[. ]$/.test(part) || /^\.git$/i.test(part)) {
      throw new Error('Invalid worktree file path');
    }
    target = join(target, part);
    const st = lstatSync(target, { throwIfNoEntry: false });
    if (st && (index === parts.length - 1 ? !st.isFile() : !st.isDirectory())) {
      throw new Error('Only regular files within the worktree are supported');
    }
  }
  return target;
}

export function listFileTree(rootPath: string, maxDepth = 4, shared = false): FileTreeEntry[] {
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
      if (shared && isSecretFile(relPath)) continue;
      try {
        const st = lstatSync(fullPath);
        if (st.isDirectory()) {
          dirs.push({
            name,
            path: relPath,
            type: 'dir',
            isSecret: false,
            children: depth < maxDepth ? walk(fullPath, depth + 1) : [],
          });
        } else if (st.isFile()) {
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
  const target = worktreeFilePath(rootPath, relPath);
  if (lstatSync(target).size > MAX_FILE_BYTES) throw new Error('Файл больше 512 КиБ');
  const buf = readFileSync(target);
  if (buf.includes(0) || !Buffer.from(buf.toString('utf8')).equals(buf)) {
    return { content: '', isBinary: true };
  }
  return { content: buf.toString('utf8'), isBinary: false };
}

export function writeWorktreeFile(rootPath: string, relPath: string, content: string): void {
  const target = worktreeFilePath(rootPath, relPath);
  if (Buffer.byteLength(content) > MAX_FILE_BYTES ||
      (lstatSync(target, { throwIfNoEntry: false })?.size ?? 0) > MAX_FILE_BYTES) {
    throw new Error('Файл больше 512 КиБ');
  }
  writeFileSync(target, content, 'utf8');
}

const GIT_STATE_FILES = new Set([
  'HEAD',
  'index',
  'packed-refs',
  'MERGE_HEAD',
  'REBASE_HEAD',
  'CHERRY_PICK_HEAD',
  'ORIG_HEAD',
]);

function normalizePathForCompare(p: string): string {
  const norm = resolve(p).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? norm.toLowerCase() : norm;
}

export function resolveGitDirs(worktreePath: string): {
  gitDir: string;
  commonDir: string;
} | null {
  const dotGit = join(worktreePath, '.git');
  const st = lstatSync(dotGit, { throwIfNoEntry: false });
  if (!st) return null;

  let gitDir: string | null = null;
  if (st.isDirectory()) {
    gitDir = resolve(dotGit);
  } else if (st.isFile()) {
    try {
      const content = readFileSync(dotGit, 'utf8');
      const match = /^gitdir:\s*(.+)$/m.exec(content);
      if (match?.[1]) {
        gitDir = resolve(worktreePath, match[1].trim());
      }
    } catch {
      return null;
    }
  }
  if (!gitDir || !existsSync(gitDir)) return null;

  let commonDir = gitDir;
  const commonDirFile = join(gitDir, 'commondir');
  const commonSt = lstatSync(commonDirFile, { throwIfNoEntry: false });
  if (commonSt?.isFile()) {
    try {
      const rel = readFileSync(commonDirFile, 'utf8').trim();
      if (rel) {
        const resolved = resolve(gitDir, rel);
        if (existsSync(resolved)) {
          commonDir = resolved;
        }
      }
    } catch {
      // fall back to gitDir
    }
  }

  return { gitDir, commonDir };
}

export class WorktreeWatcher {
  private watcher: FSWatcher | null = null;
  private gitWatcher: FSWatcher | null = null;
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
      followSymlinks: false,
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
    this.watcher.on('error', (error) => console.warn('Worktree watcher:', error));

    const gitDirs = resolveGitDirs(worktreePath);
    if (gitDirs) {
      const { gitDir, commonDir } = gitDirs;
      const refsHeadsDir = join(commonDir, 'refs', 'heads');
      const watchTargets = [gitDir];
      if (existsSync(refsHeadsDir)) watchTargets.push(refsHeadsDir);
      if (commonDir !== gitDir) watchTargets.push(commonDir);

      const normGitDir = normalizePathForCompare(gitDir);
      const normCommonDir = normalizePathForCompare(commonDir);
      const normRefsHeads = normalizePathForCompare(refsHeadsDir);

      this.gitWatcher = chokidar.watch(watchTargets, {
        ignoreInitial: true,
        followSymlinks: false,
        ignored: (p: string) => {
          const norm = normalizePathForCompare(p);
          if (norm === normGitDir || norm === normCommonDir || norm === normRefsHeads) {
            return false;
          }
          if (norm.startsWith(`${normRefsHeads}/`)) {
            return norm.endsWith('.lock');
          }
          const parent = normalizePathForCompare(dirname(p));
          const name = basename(p);
          if (parent === normGitDir) {
            return !GIT_STATE_FILES.has(name);
          }
          if (normCommonDir !== normGitDir && parent === normCommonDir) {
            return name !== 'packed-refs';
          }
          return true;
        },
        depth: 6,
      });

      this.gitWatcher.on('add', trigger);
      this.gitWatcher.on('change', trigger);
      this.gitWatcher.on('unlink', trigger);
      this.gitWatcher.on('error', (error) => console.warn('Worktree git watcher:', error));
    }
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
    if (this.gitWatcher) {
      void this.gitWatcher.close();
      this.gitWatcher = null;
    }
    this.currentPath = null;
  }
}
