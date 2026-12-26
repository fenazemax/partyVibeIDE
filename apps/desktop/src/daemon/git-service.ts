import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  isSecretFile,
  type FileDiffDetail,
  type DiffFileStatus,
  type DiffFileSummary,
  type WorktreeInfo,
  type WorktreeVisibility,
} from '@partyvibe/shared';

const execFileAsync = promisify(execFile);

const DEFAULT_GITIGNORE = `# Added automatically by PartyVibeIDE
node_modules/
dist/
out/
build/
.env
.env.*
!.env.example
.DS_Store
Thumbs.db
`;

async function runGit(cwd: string, args: string[], allowNonZero = false): Promise<{
  stdout: string;
  stderr: string;
  code: number;
}> {
  try {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
    });
    return { stdout, stderr, code: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; code?: number; message?: string };
    if (allowNonZero) {
      return {
        stdout: e.stdout ?? '',
        stderr: e.stderr ?? e.message ?? '',
        code: typeof e.code === 'number' ? e.code : 1,
      };
    }
    throw new Error(e.stderr?.trim() || e.message || `git ${args.join(' ')} failed`);
  }
}

function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'wt'
  );
}

export async function ensureGitRepo(folderPath: string): Promise<{
  rootPath: string;
  remoteUrl: string | null;
  autoInitializedGit: boolean;
}> {
  const topRes = await runGit(folderPath, ['rev-parse', '--show-toplevel'], true);
  let rootPath = folderPath;
  let autoInitializedGit = false;

  if (topRes.code === 0 && topRes.stdout.trim()) {
    rootPath = resolve(topRes.stdout.trim());
  } else {
    autoInitializedGit = true;
    await runGit(folderPath, ['init']);
    const gitignorePath = join(folderPath, '.gitignore');
    if (!existsSync(gitignorePath)) {
      writeFileSync(gitignorePath, DEFAULT_GITIGNORE, 'utf8');
    }
    await runGit(folderPath, ['add', '-A']);
    await runGit(
      folderPath,
      [
        '-c',
        'user.name=PartyVibe',
        '-c',
        'user.email=partyvibe@local',
        'commit',
        '--allow-empty',
        '-m',
        'chore: initial commit (PartyVibeIDE)',
      ],
      true,
    );
    rootPath = resolve(folderPath);
  }

  const remoteRes = await runGit(rootPath, ['remote', 'get-url', 'origin'], true);
  const remoteUrl = remoteRes.code === 0 ? remoteRes.stdout.trim() || null : null;

  return { rootPath, remoteUrl, autoInitializedGit };
}

export async function listWorktrees(
  repoPath: string,
  projectId: string,
  getVisibility: (wtPath: string) => WorktreeVisibility,
): Promise<WorktreeInfo[]> {
  const { stdout } = await runGit(repoPath, ['worktree', 'list', '--porcelain']);
  const blocks = stdout
    .trim()
    .split(/\r?\n\r?\n/)
    .filter(Boolean);

  const normalizedRepo = resolve(repoPath).toLowerCase();
  const worktrees: WorktreeInfo[] = [];

  for (const block of blocks) {
    const lines = block.split(/\r?\n/);
    let wtPath = '';
    let head = '';
    let branch = 'detached';

    for (const line of lines) {
      if (line.startsWith('worktree ')) {
        wtPath = resolve(line.slice('worktree '.length).trim());
      } else if (line.startsWith('HEAD ')) {
        head = line.slice('HEAD '.length).trim().slice(0, 8);
      } else if (line.startsWith('branch ')) {
        branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '');
      }
    }

    if (!wtPath) continue;
    const isMain = wtPath.toLowerCase() === normalizedRepo;
    worktrees.push({
      id: `${projectId}:${wtPath.toLowerCase()}`,
      projectId,
      name: isMain ? `${basename(wtPath)} (main)` : basename(wtPath),
      path: wtPath,
      branch,
      head,
      isMain,
      visibility: getVisibility(wtPath),
    });
  }

  return worktrees;
}

export async function createWorktree(
  repoPath: string,
  name: string,
): Promise<{ path: string; branch: string }> {
  const repoSlug = slugify(basename(repoPath));
  const wtSlug = slugify(name);
  const branch = `party/${wtSlug}`;
  const baseDir = join(homedir(), '.partyvibe', 'worktrees', repoSlug);
  mkdirSync(baseDir, { recursive: true });

  const targetPath = join(baseDir, `${wtSlug}-${Date.now().toString(36).slice(-4)}`);

  // Check if branch already exists
  const branchCheck = await runGit(repoPath, ['rev-parse', '--verify', branch], true);
  if (branchCheck.code === 0) {
    await runGit(repoPath, ['worktree', 'add', targetPath, branch]);
  } else {
    await runGit(repoPath, ['worktree', 'add', '-b', branch, targetPath]);
  }

  return { path: resolve(targetPath), branch };
}

export async function removeWorktree(
  repoPath: string,
  worktreePath: string,
  force = false,
): Promise<void> {
  const args = ['worktree', 'remove'];
  if (force) args.push('--force');
  args.push(worktreePath);
  await runGit(repoPath, args);
}

export async function getDiffSummary(worktreePath: string): Promise<DiffFileSummary[]> {
  const statusRes = await runGit(worktreePath, ['status', '--porcelain=v1', '-uall'], true);
  if (statusRes.code !== 0) return [];

  const numstatRes = await runGit(worktreePath, ['diff', 'HEAD', '--numstat'], true);
  const statsMap = new Map<string, { additions: number; deletions: number }>();

  for (const line of numstatRes.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const additions = parts[0] === '-' ? 0 : Number.parseInt(parts[0], 10) || 0;
    const deletions = parts[1] === '-' ? 0 : Number.parseInt(parts[1], 10) || 0;
    const filePath = parts.slice(2).join('\t').replace(/\\/g, '/');
    statsMap.set(filePath, { additions, deletions });
  }

  const results: DiffFileSummary[] = [];
  for (const line of statusRes.stdout.split(/\r?\n/)) {
    if (line.length < 4) continue;
    const xy = line.slice(0, 2);
    let filePath = line.slice(3).trim();
    if (filePath.includes(' -> ')) {
      filePath = filePath.split(' -> ').pop()!.trim();
    }
    filePath = filePath.replace(/^"|"$/g, '').replace(/\\/g, '/');

    let status: DiffFileStatus = 'M';
    if (xy === '??') status = '?';
    else if (xy.includes('A')) status = 'A';
    else if (xy.includes('D')) status = 'D';
    else if (xy.includes('R')) status = 'R';

    let additions = statsMap.get(filePath)?.additions ?? 0;
    const deletions = statsMap.get(filePath)?.deletions ?? 0;

    if (status === '?') {
      try {
        const abs = join(worktreePath, filePath);
        if (existsSync(abs)) {
          const content = readFileSync(abs, 'utf8');
          additions = content ? content.split(/\r?\n/).length : 0;
        }
      } catch {
        // ignore unreadable/binary
      }
    }

    results.push({
      path: filePath,
      status,
      additions,
      deletions,
      isSecret: isSecretFile(filePath),
    });
  }

  return results;
}

export async function getFileDiff(
  worktreePath: string,
  relPath: string,
  status: DiffFileStatus,
): Promise<FileDiffDetail> {
  const posixPath = relPath.replace(/\\/g, '/');
  const absPath = resolve(worktreePath, posixPath);
  const maxBytes = 512 * 1024;

  let oldContent = '';
  let newContent = '';
  let isBinary = false;

  if (status !== '?' && status !== 'A') {
    const oldRes = await runGit(worktreePath, ['show', `HEAD:${posixPath}`], true);
    if (oldRes.code === 0) {
      oldContent = oldRes.stdout.slice(0, maxBytes);
    }
  }

  if (status !== 'D' && existsSync(absPath)) {
    const buf = readFileSync(absPath);
    if (buf.subarray(0, 8000).includes(0)) {
      isBinary = true;
    } else {
      newContent = buf.subarray(0, maxBytes).toString('utf8');
    }
  }

  let unifiedDiff = '';
  if (!isBinary) {
    if (status === '?') {
      const lines = newContent.split(/\r?\n/).map((l) => `+${l}`);
      unifiedDiff = `--- /dev/null\n+++ b/${posixPath}\n@@ -0,0 +1,${lines.length} @@\n${lines.join('\n')}`;
    } else {
      const diffRes = await runGit(worktreePath, ['diff', 'HEAD', '--', posixPath], true);
      unifiedDiff = diffRes.stdout;
    }
  }

  return {
    path: posixPath,
    status,
    unifiedDiff,
    oldContent,
    newContent,
    isBinary,
  };
}
