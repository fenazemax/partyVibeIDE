import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { readWorktreeFile, worktreeFilePath } from './fs-service';
import {
  isSecretFile,
  redactSecrets,
  sanitizeGitHubTokenFromText,
  type FileDiffDetail,
  type DiffFileStatus,
  type DiffFileSummary,
  type GitCommitResult,
  type GitCommitSummary,
  type WorktreeInfo,
  type WorktreeSnapshot,
  type WorktreeVisibility,
  type WorkflowChangeSummary,
} from '@partyvibe/shared';

const execFileAsync = promisify(execFile);

export const MAX_GIT_ERROR_OUTPUT_CHARS = 1800;

export interface PushWorktreeBranchOptions {
  noVerify?: boolean;
}

export function formatGitErrorOutput(
  stdout: string | null | undefined,
  stderr: string | null | undefined,
  fallback: string,
  opts?: {
    githubToken?: string | null;
    maxChars?: number;
  },
): string {
  const maxChars = Math.max(100, opts?.maxChars ?? MAX_GIT_ERROR_OUTPUT_CHARS);
  const cleanStdout = sanitizeGitHubTokenFromText((stdout ?? '').trim(), opts?.githubToken);
  const cleanStderr = sanitizeGitHubTokenFromText((stderr ?? '').trim(), opts?.githubToken);

  const parts: string[] = [];
  if (cleanStdout) parts.push(cleanStdout);
  if (cleanStderr && cleanStderr !== cleanStdout) parts.push(cleanStderr);

  const combined = parts.join('\n').trim();
  if (!combined) {
    return sanitizeGitHubTokenFromText(fallback, opts?.githubToken);
  }
  if (combined.length <= maxChars) {
    return combined;
  }

  const prefix = '…(обрезано начало вывода)\n';
  const tailBudget = Math.max(1, maxChars - prefix.length);
  return `${prefix}${combined.slice(-tailBudget).trimStart()}`;
}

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

async function runGit(
  cwd: string,
  args: string[],
  allowNonZero = false,
  extraEnv?: Record<string, string>,
): Promise<{
  stdout: string;
  stderr: string;
  code: number;
}> {
  try {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
      ...(extraEnv ? { env: { ...process.env, ...extraEnv } } : {}),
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
    throw new Error(
      formatGitErrorOutput(
        e.stdout,
        e.stderr,
        e.message || `git ${args.join(' ')} failed`,
      ),
    );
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
    let prunable = false;

    for (const line of lines) {
      if (line.startsWith('worktree ')) {
        wtPath = resolve(line.slice('worktree '.length).trim());
      } else if (line.startsWith('HEAD ')) {
        head = line.slice('HEAD '.length).trim().slice(0, 8);
      } else if (line.startsWith('branch ')) {
        branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '');
      } else if (line === 'prunable' || line.startsWith('prunable ')) {
        prunable = true;
      }
    }

    if (!wtPath) continue;
    const isMain = wtPath.toLowerCase() === normalizedRepo;
    if (prunable && !isMain && !existsSync(wtPath)) continue;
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
  const suffix = Date.now().toString(36).slice(-4);
  const baseDir = join(homedir(), '.partyvibe', 'worktrees', repoSlug);
  mkdirSync(baseDir, { recursive: true });

  // Clean up any stale/prunable worktree references first
  await runGit(repoPath, ['worktree', 'prune'], true);

  let branch = `party/${wtSlug}`;
  const targetPath = join(baseDir, `${wtSlug}-${suffix}`);

  // If branch already exists (may be checked out in another worktree), create a unique branch name
  const branchCheck = await runGit(repoPath, ['rev-parse', '--verify', branch], true);
  if (branchCheck.code === 0) {
    branch = `party/${wtSlug}-${suffix}`;
  }

  await runGit(repoPath, ['worktree', 'add', '-b', branch, targetPath]);

  return { path: resolve(targetPath), branch };
}

function buildGitHubHttpsAuthEnv(githubToken?: string | null): Record<string, string> | undefined {
  const token = githubToken?.trim();
  if (!token) return undefined;
  const basic = Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64');
  return {
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
  };
}

function isLikelyGitAuthError(text: string): boolean {
  return /authentication failed|could not read username|permission denied|terminal prompts disabled|403|401|access denied/i.test(
    text,
  );
}

async function isHttpsGitHubOrigin(repoPath: string): Promise<boolean> {
  const res = await runGit(repoPath, ['remote', 'get-url', 'origin'], true);
  if (res.code !== 0) return false;
  return /^https:\/\/github\.com\//i.test(res.stdout.trim());
}

async function runGitWithOptionalTokenFallback(
  cwd: string,
  args: string[],
  githubToken?: string | null,
): Promise<{ stdout: string; stderr: string; code: number }> {
  const first = await runGit(cwd, args, true, { GIT_TERMINAL_PROMPT: '0' });
  if (first.code === 0) return first;

  const combined = `${first.stderr}\n${first.stdout}`;
  if (githubToken?.trim() && isLikelyGitAuthError(combined) && (await isHttpsGitHubOrigin(cwd))) {
    const authEnv = buildGitHubHttpsAuthEnv(githubToken);
    const second = await runGit(cwd, args, true, authEnv);
    return {
      code: second.code,
      stdout: sanitizeGitHubTokenFromText(second.stdout, githubToken),
      stderr: sanitizeGitHubTokenFromText(second.stderr, githubToken),
    };
  }
  return {
    code: first.code,
    stdout: sanitizeGitHubTokenFromText(first.stdout, githubToken),
    stderr: sanitizeGitHubTokenFromText(first.stderr, githubToken),
  };
}

export const GIT_LOCK_RETRY_DELAYS_MS = [150, 300, 600, 1200] as const;

const repoGitLocks = new Map<string, Promise<unknown>>();

function normalizeRepoLockKey(repoPath: string): string {
  const resolved = resolve(repoPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

async function withRepoGitLock<T>(repoPath: string, fn: () => Promise<T>): Promise<T> {
  const key = normalizeRepoLockKey(repoPath);
  const prev = repoGitLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((r) => {
    release = r;
  });
  const chained = prev.then(() => next);
  repoGitLocks.set(key, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (repoGitLocks.get(key) === chained) {
      repoGitLocks.delete(key);
    }
  }
}

export function normalizeGitBranchName(branch: string): string {
  return branch
    .trim()
    .replace(/^refs\/remotes\/origin\//, '')
    .replace(/^origin\/refs\/heads\//, '')
    .replace(/^refs\/heads\//, '')
    .replace(/^origin\//, '');
}

export function isGitLockError(text: string): boolean {
  return /could not lock|cannot lock|unable to create[^\n]*\.lock|(?:\b|[/\\])(?:config|index|packed-refs|HEAD)\.lock\b|another git process seems to be running/i.test(
    text,
  );
}

async function runWithGitLockRetry<T extends { code: number; stdout: string; stderr: string }>(
  fn: () => Promise<T>,
  retryDelaysMs: readonly number[] = GIT_LOCK_RETRY_DELAYS_MS,
): Promise<T> {
  let res = await fn();
  for (let attempt = 0; attempt < retryDelaysMs.length && res.code !== 0; attempt++) {
    const combined = `${res.stderr}\n${res.stdout}`;
    if (!isGitLockError(combined)) break;
    await sleep(retryDelaysMs[attempt]!);
    res = await fn();
  }
  return res;
}

export async function createIssueWorktree(
  repoPath: string,
  opts: {
    branchName: string;
    baseBranch: string;
    reuseExisting?: boolean;
    githubToken?: string | null;
    retryDelaysMs?: readonly number[];
  },
): Promise<{ path: string; branch: string; reused: boolean }> {
  return withRepoGitLock(repoPath, async () => {
    const retryDelaysMs = opts.retryDelaysMs ?? GIT_LOCK_RETRY_DELAYS_MS;
    const baseBranch = normalizeGitBranchName(opts.baseBranch) || opts.baseBranch.trim();
    const repoSlug = slugify(basename(repoPath));
    const baseDir = join(homedir(), '.partyvibe', 'worktrees', repoSlug);
    mkdirSync(baseDir, { recursive: true });

    await runWithGitLockRetry(() => runGit(repoPath, ['worktree', 'prune'], true), retryDelaysMs);

    if (opts.reuseExisting) {
      const existingList = await listWorktrees(repoPath, 'tmp', () => 'private');
      const existingWt = existingList.find((wt) => wt.branch === opts.branchName);
      if (existingWt && existsSync(existingWt.path) && existsSync(join(existingWt.path, '.git'))) {
        return { path: resolve(existingWt.path), branch: existingWt.branch, reused: true };
      }
    }

    const fetchRes = await runWithGitLockRetry(
      () =>
        runGitWithOptionalTokenFallback(repoPath, ['fetch', 'origin', baseBranch], opts.githubToken),
      retryDelaysMs,
    );
    if (fetchRes.code !== 0) {
      throw new Error(
        formatGitErrorOutput(
          fetchRes.stdout,
          fetchRes.stderr,
          `Не удалось выполнить git fetch origin ${baseBranch}`,
          { githubToken: opts.githubToken },
        ),
      );
    }

    const pickFreeBranch = async (): Promise<string> => {
      let candidate = opts.branchName;
      let suffix = 2;
      while (true) {
        const check = await runGit(
          repoPath,
          ['rev-parse', '--verify', `refs/heads/${candidate}`],
          true,
        );
        if (check.code !== 0) return candidate;
        candidate = `${opts.branchName}-${suffix}`;
        suffix += 1;
        if (suffix > 20) {
          throw new Error(`Не удалось подобрать свободное имя ветки на основе ${opts.branchName}`);
        }
      }
    };

    const makeUniqueWorktreePath = (branchName: string): string => {
      const wtDirSlug = slugify(branchName.replace(/\//g, '-'));
      for (let i = 0; i < 20; i++) {
        const rand = Math.random().toString(36).slice(2, 6);
        const suffix = i === 0 ? Date.now().toString(36).slice(-4) : `${Date.now().toString(36).slice(-4)}-${rand}`;
        const candidate = join(baseDir, `${wtDirSlug}-${suffix}`);
        if (!existsSync(candidate)) return candidate;
      }
      return join(
        baseDir,
        `${wtDirSlug}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      );
    };

    const startPoint = `origin/${baseBranch}`;
    let branch = await pickFreeBranch();
    let targetPath = makeUniqueWorktreePath(branch);
    let addRes = await runGit(
      repoPath,
      ['worktree', 'add', '--no-track', '-b', branch, targetPath, startPoint],
      true,
    );

    for (let attempt = 0; attempt < retryDelaysMs.length && addRes.code !== 0; attempt++) {
      const combined = `${addRes.stderr}\n${addRes.stdout}`;
      if (!isGitLockError(combined)) break;
      await sleep(retryDelaysMs[attempt]!);
      await runGit(repoPath, ['worktree', 'prune'], true);
      if (existsSync(targetPath)) {
        rmSync(targetPath, { recursive: true, force: true });
      }
      branch = await pickFreeBranch();
      targetPath = makeUniqueWorktreePath(branch);
      addRes = await runGit(
        repoPath,
        ['worktree', 'add', '--no-track', '-b', branch, targetPath, startPoint],
        true,
      );
    }

    if (addRes.code !== 0) {
      throw new Error(
        addRes.stderr.trim() ||
          addRes.stdout.trim() ||
          `git worktree add --no-track -b ${branch} ${targetPath} ${startPoint} failed`,
      );
    }

    return { path: resolve(targetPath), branch, reused: false };
  });
}

export async function getWorktreeChangeState(
  worktreePath: string,
  baseBranch: string,
): Promise<{
  aheadCommits: number;
  uncommittedSafeFiles: string[];
  skippedSecretFiles: string[];
}> {
  const aheadRes = await runGit(
    worktreePath,
    ['rev-list', '--count', `origin/${baseBranch}..HEAD`],
    true,
  );
  const aheadCommits = aheadRes.code === 0 ? Number.parseInt(aheadRes.stdout.trim(), 10) || 0 : 0;

  const statusRes = await runGit(worktreePath, ['status', '--porcelain=v1', '-z', '-uall'], true);
  const uncommittedSafeFiles: string[] = [];
  const skippedSecretFiles: string[] = [];

  if (statusRes.code === 0 && statusRes.stdout) {
    const tokens = statusRes.stdout.split('\0');
    for (let i = 0; i < tokens.length; i++) {
      const entry = tokens[i];
      if (!entry || entry.length < 4) continue;
      const xy = entry.slice(0, 2);
      const filePath = entry.slice(3);
      if (xy.includes('R') || xy.includes('C')) {
        i += 1; // skip original path
      }
      if (!filePath) continue;
      if (isSecretFile(filePath)) {
        skippedSecretFiles.push(filePath);
      } else {
        uncommittedSafeFiles.push(filePath);
      }
    }
  }

  return { aheadCommits, uncommittedSafeFiles, skippedSecretFiles };
}

export type WorktreeCleanupSafetyReason =
  | 'uncommitted_changes'
  | 'unmerged_commits'
  | 'missing_worktree';

export interface WorktreeCleanupSafetyResult {
  safe: boolean;
  reason?: WorktreeCleanupSafetyReason;
  headSha?: string;
}

export async function getWorktreeCleanupSafety(
  worktreePath: string,
  opts: {
    prHeadSha?: string | null;
    branchName?: string;
    baseBranch?: string;
  } = {},
): Promise<WorktreeCleanupSafetyResult> {
  if (!existsSync(worktreePath)) {
    return { safe: true, reason: 'missing_worktree' };
  }

  const baseBranch = opts.baseBranch ? normalizeGitBranchName(opts.baseBranch) : '';
  const changeState = await getWorktreeChangeState(worktreePath, baseBranch || 'HEAD');
  if (changeState.uncommittedSafeFiles.length > 0 || changeState.skippedSecretFiles.length > 0) {
    return { safe: false, reason: 'uncommitted_changes' };
  }

  const headRes = await runGit(worktreePath, ['rev-parse', 'HEAD'], true);
  if (headRes.code !== 0 || !headRes.stdout.trim()) {
    return { safe: false, reason: 'unmerged_commits' };
  }
  const headSha = headRes.stdout.trim();

  const prHeadSha = opts.prHeadSha?.trim() || '';
  if (prHeadSha) {
    if (headSha === prHeadSha) {
      return { safe: true, headSha };
    }

    const hasPrHead = await runGit(worktreePath, ['cat-file', '-e', `${prHeadSha}^{commit}`], true);
    if (hasPrHead.code === 0) {
      const isAncestor = await runGit(
        worktreePath,
        ['merge-base', '--is-ancestor', 'HEAD', prHeadSha],
        true,
      );
      return isAncestor.code === 0
        ? { safe: true, headSha }
        : { safe: false, reason: 'unmerged_commits', headSha };
    }

    // PR head commit is not present locally (e.g. "Update branch" on GitHub).
    // Check whether local HEAD was already pushed to origin/<branchName> or is in origin/<baseBranch>.
    const branch = opts.branchName ? normalizeGitBranchName(opts.branchName) : '';
    if (branch) {
      const remoteRef = `refs/remotes/origin/${branch}`;
      const hasRemote = await runGit(worktreePath, ['rev-parse', '--verify', remoteRef], true);
      if (hasRemote.code === 0) {
        const isAncRemote = await runGit(
          worktreePath,
          ['merge-base', '--is-ancestor', 'HEAD', remoteRef],
          true,
        );
        if (isAncRemote.code === 0) {
          return { safe: true, headSha };
        }
      }
    }
  }

  if (baseBranch) {
    const isAncBase = await runGit(
      worktreePath,
      ['merge-base', '--is-ancestor', 'HEAD', `origin/${baseBranch}`],
      true,
    );
    if (isAncBase.code === 0) {
      return { safe: true, headSha };
    }
  }

  return { safe: false, reason: 'unmerged_commits', headSha };
}

export async function deleteLocalBranch(
  repoPath: string,
  branchName: string,
  opts?: {
    force?: boolean;
    retryDelaysMs?: readonly number[];
  },
): Promise<boolean> {
  const branch = normalizeGitBranchName(branchName);
  if (!branch) return false;
  const retryDelaysMs = opts?.retryDelaysMs ?? GIT_LOCK_RETRY_DELAYS_MS;

  return withRepoGitLock(repoPath, async () => {
    const existsRes = await runGit(repoPath, ['rev-parse', '--verify', `refs/heads/${branch}`], true);
    if (existsRes.code !== 0) return false;

    const flag = opts?.force ? '-D' : '-d';
    const delRes = await runWithGitLockRetry(
      () => runGit(repoPath, ['branch', flag, branch], true),
      retryDelaysMs,
    );
    if (delRes.code !== 0) {
      const combined = `${delRes.stderr}\n${delRes.stdout}`;
      if (/not found/i.test(combined)) return false;
      throw new Error(
        formatGitErrorOutput(
          delRes.stdout,
          delRes.stderr,
          `git branch ${flag} ${branch} failed`,
        ),
      );
    }
    return true;
  });
}

export type MainCloneSyncStatus =
  | 'updated'
  | 'up_to_date'
  | 'skipped_wrong_branch'
  | 'skipped_dirty'
  | 'failed';

export interface MainCloneSyncResult {
  status: MainCloneSyncStatus;
  targetBranch: string;
  currentBranch: string | null;
  message: string;
  gitOutput: string;
}

export async function syncMainCloneFastForward(
  repoPath: string,
  baseBranch: string,
  githubToken?: string | null,
  opts?: {
    retryDelaysMs?: readonly number[];
  },
): Promise<MainCloneSyncResult> {
  const targetBranch = normalizeGitBranchName(baseBranch) || 'dev';
  const retryDelaysMs = opts?.retryDelaysMs ?? GIT_LOCK_RETRY_DELAYS_MS;

  return withRepoGitLock(repoPath, async () => {
    const logChunks: string[] = [];
    const appendOutput = (label: string, res: { stdout: string; stderr: string }) => {
      const out = formatGitErrorOutput(res.stdout, res.stderr, '', {
        githubToken,
        maxChars: MAX_GIT_ERROR_OUTPUT_CHARS * 2,
      }).trim();
      if (out) {
        logChunks.push(`$ ${label}\n${out}`);
      } else {
        logChunks.push(`$ ${label}`);
      }
    };

    const fetchRes = await runWithGitLockRetry(
      () => runGitWithOptionalTokenFallback(repoPath, ['fetch', 'origin'], githubToken),
      retryDelaysMs,
    );
    appendOutput('git fetch origin', fetchRes);
    if (fetchRes.code !== 0) {
      const detail = formatGitErrorOutput(
        fetchRes.stdout,
        fetchRes.stderr,
        'git fetch origin failed',
        { githubToken },
      );
      return {
        status: 'failed',
        targetBranch,
        currentBranch: null,
        message: `Не удалось выполнить git fetch origin в главном клоне: ${detail}`,
        gitOutput: logChunks.join('\n'),
      };
    }

    const branchRes = await runGit(repoPath, ['symbolic-ref', '--short', 'HEAD'], true);
    const currentBranch = branchRes.code === 0 ? branchRes.stdout.trim() || null : null;
    if (currentBranch !== targetBranch) {
      const message = currentBranch
        ? `Главный клон на ветке ${currentBranch} вместо ${targetBranch} — выполнен только git fetch`
        : `Главный клон в состоянии detached HEAD вместо ${targetBranch} — выполнен только git fetch`;
      return {
        status: 'skipped_wrong_branch',
        targetBranch,
        currentBranch,
        message,
        gitOutput: logChunks.join('\n'),
      };
    }

    const statusRes = await runGit(repoPath, ['status', '--porcelain=v1', '-uall'], true);
    if (statusRes.code !== 0) {
      const detail = formatGitErrorOutput(
        statusRes.stdout,
        statusRes.stderr,
        'git status failed',
        { githubToken },
      );
      return {
        status: 'failed',
        targetBranch,
        currentBranch,
        message: `Не удалось проверить состояние главного клона: ${detail}`,
        gitOutput: logChunks.join('\n'),
      };
    }
    if (statusRes.stdout.trim().length > 0) {
      return {
        status: 'skipped_dirty',
        targetBranch,
        currentBranch,
        message: `В главном клоне есть незакоммиченные изменения — выполнен только git fetch`,
        gitOutput: logChunks.join('\n'),
      };
    }

    const beforeRes = await runGit(repoPath, ['rev-parse', 'HEAD'], true);
    const beforeSha = beforeRes.code === 0 ? beforeRes.stdout.trim() : '';

    const mergeRes = await runWithGitLockRetry(
      () => runGit(repoPath, ['merge', '--ff-only', `origin/${targetBranch}`], true),
      retryDelaysMs,
    );
    appendOutput(`git merge --ff-only origin/${targetBranch}`, mergeRes);
    if (mergeRes.code !== 0) {
      const detail = formatGitErrorOutput(
        mergeRes.stdout,
        mergeRes.stderr,
        `git merge --ff-only origin/${targetBranch} failed`,
        { githubToken },
      );
      return {
        status: 'failed',
        targetBranch,
        currentBranch,
        message: `Не удалось обновить ${targetBranch} через --ff-only: ${detail}`,
        gitOutput: logChunks.join('\n'),
      };
    }

    const afterRes = await runGit(repoPath, ['rev-parse', 'HEAD'], true);
    const afterSha = afterRes.code === 0 ? afterRes.stdout.trim() : '';

    if (beforeSha && afterSha && beforeSha === afterSha) {
      return {
        status: 'up_to_date',
        targetBranch,
        currentBranch,
        message: `Главный клон (${targetBranch}) уже актуален`,
        gitOutput: logChunks.join('\n'),
      };
    }

    const range =
      beforeSha && afterSha ? ` (${beforeSha.slice(0, 7)} → ${afterSha.slice(0, 7)})` : '';
    return {
      status: 'updated',
      targetBranch,
      currentBranch,
      message: `Главный клон обновлён: ${targetBranch}${range}`,
      gitOutput: logChunks.join('\n'),
    };
  });
}

export type ConflictWorktreePrepareStatus =
  | 'merged_cleanly'
  | 'conflicts'
  | 'dirty'
  | 'failed';

export interface ConflictWorktreePrepareResult {
  status: ConflictWorktreePrepareStatus;
  worktreePath?: string;
  branchName: string;
  reusedWorktree: boolean;
  conflictedFiles: string[];
  message: string;
  gitOutput: string;
}

export async function prepareWorktreeForConflictResolution(
  repoPath: string,
  opts: {
    worktreePath?: string;
    branchName: string;
    baseBranch: string;
    githubToken?: string | null;
    managedRoot?: string;
    retryDelaysMs?: readonly number[];
  },
): Promise<ConflictWorktreePrepareResult> {
  const branchName = normalizeGitBranchName(opts.branchName) || opts.branchName.trim();
  const baseBranch = normalizeGitBranchName(opts.baseBranch) || opts.baseBranch.trim();
  const retryDelaysMs = opts.retryDelaysMs ?? GIT_LOCK_RETRY_DELAYS_MS;

  return withRepoGitLock(repoPath, async () => {
    const logChunks: string[] = [];
    const appendOutput = (label: string, res: { stdout: string; stderr: string }) => {
      const out = formatGitErrorOutput(res.stdout, res.stderr, '', {
        githubToken: opts.githubToken,
        maxChars: MAX_GIT_ERROR_OUTPUT_CHARS * 2,
      }).trim();
      logChunks.push(out ? `$ ${label}\n${out}` : `$ ${label}`);
    };

    await runWithGitLockRetry(() => runGit(repoPath, ['worktree', 'prune'], true), retryDelaysMs);

    const fetchRes = await runWithGitLockRetry(
      () =>
        runGitWithOptionalTokenFallback(
          repoPath,
          ['fetch', 'origin', baseBranch, branchName],
          opts.githubToken,
        ),
      retryDelaysMs,
    );
    appendOutput(`git fetch origin ${baseBranch} ${branchName}`, fetchRes);
    if (fetchRes.code !== 0) {
      const detail = formatGitErrorOutput(
        fetchRes.stdout,
        fetchRes.stderr,
        `git fetch origin ${baseBranch} ${branchName} failed`,
        { githubToken: opts.githubToken },
      );
      return {
        status: 'failed',
        branchName,
        reusedWorktree: false,
        conflictedFiles: [],
        message: `Не удалось загрузить ветки с origin: ${detail}`,
        gitOutput: logChunks.join('\n'),
      };
    }

    let wtPath = '';
    let reusedWorktree = false;

    const existingCandidate = opts.worktreePath?.trim();
    if (
      existingCandidate &&
      existsSync(existingCandidate) &&
      existsSync(join(existingCandidate, '.git'))
    ) {
      wtPath = resolve(existingCandidate);
      reusedWorktree = true;
    } else {
      const existingList = await listWorktrees(repoPath, 'tmp', () => 'private');
      const existingWt = existingList.find((wt) => !wt.isMain && wt.branch === branchName);
      if (existingWt && existsSync(existingWt.path) && existsSync(join(existingWt.path, '.git'))) {
        wtPath = resolve(existingWt.path);
        reusedWorktree = true;
      }
    }

    if (reusedWorktree) {
      const statusRes = await runGit(wtPath, ['status', '--porcelain=v1', '-uall'], true);
      if (statusRes.code !== 0 || statusRes.stdout.trim().length > 0) {
        return {
          status: 'dirty',
          worktreePath: wtPath,
          branchName,
          reusedWorktree: true,
          conflictedFiles: [],
          message:
            'В worktree задачи есть незакоммиченные изменения — авторазрешение конфликтов пропущено',
          gitOutput: logChunks.join('\n'),
        };
      }

      const isAncRemote = await runGit(
        wtPath,
        ['merge-base', '--is-ancestor', 'HEAD', `origin/${branchName}`],
        true,
      );
      if (isAncRemote.code !== 0) {
        return {
          status: 'dirty',
          worktreePath: wtPath,
          branchName,
          reusedWorktree: true,
          conflictedFiles: [],
          message:
            'В worktree задачи есть локальные незапушенные коммиты — авторазрешение конфликтов пропущено',
          gitOutput: logChunks.join('\n'),
        };
      }

      const ffBranchRes = await runWithGitLockRetry(
        () => runGit(wtPath, ['merge', '--ff-only', `origin/${branchName}`], true),
        retryDelaysMs,
      );
      appendOutput(`git merge --ff-only origin/${branchName}`, ffBranchRes);
      if (ffBranchRes.code !== 0) {
        const detail = formatGitErrorOutput(
          ffBranchRes.stdout,
          ffBranchRes.stderr,
          `git merge --ff-only origin/${branchName} failed`,
          { githubToken: opts.githubToken },
        );
        return {
          status: 'failed',
          worktreePath: wtPath,
          branchName,
          reusedWorktree: true,
          conflictedFiles: [],
          message: `Не удалось синхронизировать ветку ${branchName} с origin: ${detail}`,
          gitOutput: logChunks.join('\n'),
        };
      }
    } else {
      const repoSlug = slugify(basename(repoPath));
      const baseDir = join(
        opts.managedRoot ?? join(homedir(), '.partyvibe', 'worktrees'),
        repoSlug,
      );
      mkdirSync(baseDir, { recursive: true });
      const wtDirSlug = slugify(branchName.replace(/\//g, '-'));
      const suffix = `${Date.now().toString(36).slice(-4)}-${Math.random().toString(36).slice(2, 6)}`;
      const targetPath = join(baseDir, `${wtDirSlug}-${suffix}`);

      const addRes = await runWithGitLockRetry(
        () =>
          runGit(
            repoPath,
            ['worktree', 'add', '--no-track', '-B', branchName, targetPath, `origin/${branchName}`],
            true,
          ),
        retryDelaysMs,
      );
      appendOutput(
        `git worktree add --no-track -B ${branchName} ${targetPath} origin/${branchName}`,
        addRes,
      );
      if (addRes.code !== 0) {
        const detail = formatGitErrorOutput(
          addRes.stdout,
          addRes.stderr,
          `git worktree add for ${branchName} failed`,
          { githubToken: opts.githubToken },
        );
        return {
          status: 'failed',
          branchName,
          reusedWorktree: false,
          conflictedFiles: [],
          message: `Не удалось создать worktree для разрешения конфликтов: ${detail}`,
          gitOutput: logChunks.join('\n'),
        };
      }
      wtPath = resolve(targetPath);
    }

    const mergeRes = await runWithGitLockRetry(
      () =>
        runGit(wtPath, ['merge', '--no-edit', `origin/${baseBranch}`], true, {
          GIT_EDITOR: 'true',
        }),
      retryDelaysMs,
    );
    appendOutput(`git merge --no-edit origin/${baseBranch}`, mergeRes);

    if (mergeRes.code === 0) {
      return {
        status: 'merged_cleanly',
        worktreePath: wtPath,
        branchName,
        reusedWorktree,
        conflictedFiles: [],
        message: `Ветка origin/${baseBranch} вмерджена в ${branchName} без конфликтов`,
        gitOutput: logChunks.join('\n'),
      };
    }

    const unmergedRes = await runGit(wtPath, ['diff', '--name-only', '--diff-filter=U'], true);
    const conflictedFiles =
      unmergedRes.code === 0
        ? unmergedRes.stdout
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean)
        : [];

    if (conflictedFiles.length > 0) {
      return {
        status: 'conflicts',
        worktreePath: wtPath,
        branchName,
        reusedWorktree,
        conflictedFiles,
        message: `Обнаружены конфликты мерджа с origin/${baseBranch}: ${conflictedFiles.join(', ')}`,
        gitOutput: logChunks.join('\n'),
      };
    }

    await runGit(wtPath, ['merge', '--abort'], true);
    const detail = formatGitErrorOutput(
      mergeRes.stdout,
      mergeRes.stderr,
      `git merge origin/${baseBranch} failed`,
      { githubToken: opts.githubToken },
    );
    return {
      status: 'failed',
      worktreePath: wtPath,
      branchName,
      reusedWorktree,
      conflictedFiles: [],
      message: `Не удалось выполнить git merge origin/${baseBranch}: ${detail}`,
      gitOutput: logChunks.join('\n'),
    };
  });
}

export interface ConflictMergeFinalizeResult {
  ok: boolean;
  reason?: 'unmerged_files' | 'merge_incomplete' | 'commit_failed';
  unmergedFiles?: string[];
  message: string;
  gitOutput: string;
}

export async function finalizeConflictResolutionMerge(
  worktreePath: string,
  baseBranch: string,
): Promise<ConflictMergeFinalizeResult> {
  const cleanBase = normalizeGitBranchName(baseBranch) || baseBranch.trim();
  const logChunks: string[] = [];
  const appendOutput = (label: string, res: { stdout: string; stderr: string }) => {
    const out = formatGitErrorOutput(res.stdout, res.stderr, '', {
      maxChars: MAX_GIT_ERROR_OUTPUT_CHARS * 2,
    }).trim();
    logChunks.push(out ? `$ ${label}\n${out}` : `$ ${label}`);
  };

  const unmergedRes = await runGit(worktreePath, ['diff', '--name-only', '--diff-filter=U'], true);
  const unmergedFiles =
    unmergedRes.code === 0
      ? unmergedRes.stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
      : [];
  if (unmergedFiles.length > 0) {
    return {
      ok: false,
      reason: 'unmerged_files',
      unmergedFiles,
      message: `Остались неразрешённые конфликтные файлы: ${unmergedFiles.join(', ')}`,
      gitOutput: logChunks.join('\n'),
    };
  }

  const mergeHeadRes = await runGit(worktreePath, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], true);
  const mergeInProgress = mergeHeadRes.code === 0;

  const changeState = await getWorktreeChangeState(worktreePath, cleanBase);
  if (changeState.uncommittedSafeFiles.length > 0) {
    const addRes = await runGit(
      worktreePath,
      ['add', '--', ...changeState.uncommittedSafeFiles],
      true,
    );
    appendOutput('git add (resolved files)', addRes);
    if (addRes.code !== 0) {
      const detail = formatGitErrorOutput(addRes.stdout, addRes.stderr, 'git add failed');
      return {
        ok: false,
        reason: 'commit_failed',
        message: `Не удалось проиндексировать разрешённые файлы: ${detail}`,
        gitOutput: logChunks.join('\n'),
      };
    }
  }

  if (mergeInProgress) {
    const commitRes = await runGit(worktreePath, ['commit', '--no-edit'], true, {
      GIT_EDITOR: 'true',
    });
    appendOutput('git commit --no-edit', commitRes);
    if (commitRes.code !== 0) {
      const detail = formatGitErrorOutput(commitRes.stdout, commitRes.stderr, 'git commit failed');
      return {
        ok: false,
        reason: 'commit_failed',
        message: `Не удалось завершить merge-коммит: ${detail}`,
        gitOutput: logChunks.join('\n'),
      };
    }
  } else {
    const staged = await runGit(worktreePath, ['diff', '--cached', '--quiet'], true);
    if (staged.code !== 0) {
      const commitRes = await runGit(
        worktreePath,
        ['commit', '-m', `chore: resolve merge conflicts with ${cleanBase}`],
        true,
      );
      appendOutput('git commit (post-conflict fixes)', commitRes);
      if (commitRes.code !== 0) {
        const detail = formatGitErrorOutput(commitRes.stdout, commitRes.stderr, 'git commit failed');
        return {
          ok: false,
          reason: 'commit_failed',
          message: `Не удалось закоммитить исправления после мерджа: ${detail}`,
          gitOutput: logChunks.join('\n'),
        };
      }
    }
  }

  const isMergedBase = await runGit(
    worktreePath,
    ['merge-base', '--is-ancestor', `origin/${cleanBase}`, 'HEAD'],
    true,
  );
  if (isMergedBase.code !== 0) {
    return {
      ok: false,
      reason: 'merge_incomplete',
      message: `Ветка origin/${cleanBase} не вошла в HEAD после работы агента`,
      gitOutput: logChunks.join('\n'),
    };
  }

  return {
    ok: true,
    message: `Конфликты с origin/${cleanBase} разрешены и закоммичены`,
    gitOutput: logChunks.join('\n'),
  };
}

export async function abortWorktreeMerge(worktreePath: string): Promise<void> {
  if (!existsSync(worktreePath)) return;
  const mergeHeadRes = await runGit(worktreePath, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], true);
  if (mergeHeadRes.code === 0) {
    await runGit(worktreePath, ['merge', '--abort'], true);
  }
}

/**
 * Captures a compact fingerprint of the current worktree state (HEAD + tracked/untracked
 * status + content hashes of dirty/untracked files) so turn_finished triggers reliably detect
 * whether an agent turn actually modified anything, including new untracked files or extra
 * edits to already-dirty files.
 */
export async function captureWorktreeFingerprint(worktreePath: string): Promise<string> {
  const hash = createHash('sha256');
  const headRes = await runGit(worktreePath, ['rev-parse', 'HEAD'], true);
  hash.update(`HEAD:${headRes.code === 0 ? headRes.stdout.trim() : ''}\n`);

  const statusRes = await runGit(worktreePath, ['status', '--porcelain=v1', '-z', '-uall'], true);
  if (statusRes.code !== 0) {
    return hash.digest('hex');
  }
  hash.update(`STATUS:${statusRes.stdout}\n`);

  const tokens = statusRes.stdout.split('\0');
  let inspected = 0;
  for (let i = 0; i < tokens.length && inspected < 200; i++) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const filePath = entry.slice(3);
    if (xy.includes('R') || xy.includes('C')) i++;
    if (!filePath) continue;
    inspected++;
    try {
      const abs = worktreeFilePath(worktreePath, filePath);
      const st = lstatSync(abs);
      if (st.isFile()) {
        hash.update(`F:${filePath}:${st.size}:${Math.trunc(st.mtimeMs)}\n`);
        if (st.size <= 128 * 1024) {
          hash.update(readFileSync(abs));
        }
      }
    } catch {
      hash.update(`D:${filePath}\n`);
    }
  }
  return hash.digest('hex');
}

export async function getWorkflowChangeSummary(
  worktreePath: string,
  maxDiffBytes = 64 * 1024,
): Promise<WorkflowChangeSummary> {
  const summary = await getDiffSummary(worktreePath);
  const safeFiles = summary.filter((f) => !f.isSecret);
  const files = safeFiles.map((f) => ({
    path: f.path,
    status: f.status,
    additions: f.additions,
    deletions: f.deletions,
  }));

  const diffChunks: string[] = [];
  let totalBytes = 0;
  let truncated = false;

  for (const file of safeFiles) {
    if (truncated) break;
    try {
      const detail = await getFileDiff(worktreePath, file.path, file.status);
      if (detail.isBinary || !detail.unifiedDiff) continue;
      const safeDiff = redactSecrets(detail.unifiedDiff);
      const chunk = `${safeDiff}\n`;
      const chunkBytes = Buffer.byteLength(chunk, 'utf8');
      if (totalBytes + chunkBytes > maxDiffBytes) {
        const remaining = Math.max(0, maxDiffBytes - totalBytes);
        if (remaining > 0) {
          diffChunks.push(chunk.slice(0, remaining));
        }
        truncated = true;
        break;
      }
      diffChunks.push(chunk);
      totalBytes += chunkBytes;
    } catch {
      // skip unreadable file
    }
  }

  return {
    files,
    diff: diffChunks.join(''),
    truncated,
    totalFiles: files.length,
  };
}

export async function commitSafeWorktreeChanges(
  worktreePath: string,
  message: string,
  files: readonly string[],
): Promise<GitCommitResult | null> {
  if (files.length === 0) return null;
  const addRes = await runGit(worktreePath, ['add', '--', ...files], true);
  if (addRes.code !== 0) {
    throw new Error(
      formatGitErrorOutput(addRes.stdout, addRes.stderr, 'Не удалось проиндексировать изменения'),
    );
  }
  const staged = await runGit(worktreePath, ['diff', '--cached', '--quiet'], true);
  if (staged.code === 0) return null;
  return commitWorktreeChanges(worktreePath, message, false);
}

export async function pushWorktreeBranch(
  worktreePath: string,
  branchName: string,
  githubToken?: string | null,
  opts?: PushWorktreeBranchOptions,
): Promise<void> {
  const args = ['push'];
  if (opts?.noVerify) args.push('--no-verify');
  args.push('-u', 'origin', branchName);
  const res = await runGitWithOptionalTokenFallback(worktreePath, args, githubToken);
  if (res.code !== 0) {
    throw new Error(
      formatGitErrorOutput(
        res.stdout,
        res.stderr,
        `git push origin ${branchName} failed`,
        { githubToken },
      ),
    );
  }
}

export function isManagedWorktreePath(targetPath: string, managedRoot?: string): boolean {
  const root = resolve(managedRoot ?? join(homedir(), '.partyvibe', 'worktrees'));
  const resolvedTarget = resolve(targetPath);
  const rel = relative(root, resolvedTarget);
  return Boolean(rel) && !rel.startsWith('..') && !/^[a-zA-Z]:/.test(rel) && rel !== resolvedTarget;
}

export const WORKTREE_REMOVE_RETRY_DELAYS_MS = [200, 400, 800, 1200, 1600] as const;

export function isBusyFsError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';
  return (
    /^(EBUSY|EPERM|EACCES|ENOTEMPTY)$/i.test(code) ||
    /EBUSY|EPERM|EACCES|permission denied|resource busy or locked|being used by another process/i.test(
      msg,
    )
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function rmDirWithRetries(
  targetPath: string,
  retryDelaysMs: readonly number[],
): Promise<void> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
    if (!existsSync(targetPath)) return;
    try {
      rmSync(targetPath, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 });
      if (!existsSync(targetPath)) return;
    } catch (err) {
      lastErr = err;
      if (!isBusyFsError(err)) throw err;
    }
    const waitMs = retryDelaysMs[attempt];
    if (waitMs !== undefined) {
      await sleep(waitMs);
    }
  }
  if (existsSync(targetPath)) {
    throw lastErr instanceof Error
      ? lastErr
      : new Error(`EBUSY: resource busy or locked, rmdir '${targetPath}'`);
  }
}

export async function removeWorktree(
  repoPath: string,
  worktreePath: string,
  force = false,
  managedRoot?: string,
  retryDelaysMs: readonly number[] = WORKTREE_REMOVE_RETRY_DELAYS_MS,
): Promise<void> {
  const resolvedTarget = resolve(worktreePath);
  const args = ['worktree', 'remove'];
  if (force) args.push('--force');
  args.push(resolvedTarget);

  let errText = '';
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
    const res = await runGit(repoPath, args, true);
    if (res.code === 0) {
      // Ensure no empty root directory remains on Windows after git removes contents.
      if (existsSync(resolvedTarget) && isManagedWorktreePath(resolvedTarget, managedRoot)) {
        await rmDirWithRetries(resolvedTarget, retryDelaysMs);
      }
      return;
    }

    errText = (res.stderr || res.stdout || '').trim();
    const notWorkingTree =
      /not a working tree/i.test(errText) ||
      /does not exist/i.test(errText) ||
      /no such file or directory/i.test(errText);

    if (notWorkingTree) {
      if (existsSync(resolvedTarget) && isManagedWorktreePath(resolvedTarget, managedRoot)) {
        await rmDirWithRetries(resolvedTarget, retryDelaysMs);
      }
      await runGit(repoPath, ['worktree', 'prune'], true);
      return;
    }

    // Retry transient Windows lock / permission errors before failing or falling back to rmSync.
    if (isBusyFsError(errText) && attempt < retryDelaysMs.length) {
      await sleep(retryDelaysMs[attempt]!);
      continue;
    }
    break;
  }

  // On Windows, `git worktree remove` can fail with permission denied / EBUSY even on a clean
  // worktree if a handle was just released; remove the managed dir with retries, then prune git.
  const canFallbackRm =
    isManagedWorktreePath(resolvedTarget, managedRoot) &&
    (force ||
      (isBusyFsError(errText) &&
        !/modified or untracked|contains modified|not empty/i.test(errText)));
  if (canFallbackRm) {
    if (existsSync(resolvedTarget)) {
      await rmDirWithRetries(resolvedTarget, retryDelaysMs);
    }
    await runGit(repoPath, ['worktree', 'prune'], true);
    if (!existsSync(resolvedTarget)) return;
  }

  throw new Error(errText || `git ${args.join(' ')} failed`);
}

export async function getDiffSummary(worktreePath: string): Promise<DiffFileSummary[]> {
  const statusRes = await runGit(worktreePath, ['status', '--porcelain=v1', '-z', '-uall'], true);
  if (statusRes.code !== 0) return [];

  const numstatRes = await runGit(worktreePath, ['diff', 'HEAD', '--numstat', '-z', '--no-renames'], true);
  const statsMap = new Map<string, { additions: number; deletions: number }>();

  for (const line of numstatRes.stdout.split('\0')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const additions = parts[0] === '-' ? 0 : Number.parseInt(parts[0], 10) || 0;
    const deletions = parts[1] === '-' ? 0 : Number.parseInt(parts[1], 10) || 0;
    const filePath = parts.slice(2).join('\t');
    statsMap.set(filePath, { additions, deletions });
  }

  const results: DiffFileSummary[] = [];
  const records = statusRes.stdout.split('\0');
  for (let i = 0; i < records.length; i++) {
    const line = records[i]!;
    if (line.length < 4) continue;
    const xy = line.slice(0, 2);
    const filePath = line.slice(3);
    if (/[RC]/.test(xy)) i++; // -z emits the old name in a separate record

    let status: DiffFileStatus = 'M';
    if (xy === '??') status = '?';
    else if (xy.includes('A')) status = 'A';
    else if (xy.includes('D')) status = 'D';
    else if (xy.includes('R')) status = 'R';

    let additions = statsMap.get(filePath)?.additions ?? 0;
    const deletions = statsMap.get(filePath)?.deletions ?? 0;

    if (status === '?') {
      try {
        const { content } = readWorktreeFile(worktreePath, filePath);
        additions = content ? content.split(/\r?\n/).length : 0;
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
  const posixPath = relPath;
  const absPath = worktreeFilePath(worktreePath, posixPath);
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
    const file = readWorktreeFile(worktreePath, posixPath);
    isBinary = file.isBinary;
    newContent = file.content;
  }

  let unifiedDiff = '';
  if (!isBinary) {
    if (status === '?') {
      const lines = newContent.split(/\r?\n/).map((l) => `+${l}`);
      unifiedDiff = `--- /dev/null\n+++ b/${posixPath}\n@@ -0,0 +1,${lines.length} @@\n${lines.join('\n')}`;
    } else {
      const diffRes = await runGit(worktreePath, [
        '--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', 'HEAD', '--', posixPath,
      ], true);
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

export async function getGitLog(
  worktreePath: string,
  maxCount = 80,
): Promise<GitCommitSummary[]> {
  const count = Math.max(1, Math.min(200, Math.floor(maxCount)));
  const format = '%H%x1f%P%x1f%an%x1f%aI%x1f%s%x1f%D%x1e';
  const result = await runGit(
    worktreePath,
    ['log', '--all', '--date-order', `--max-count=${count}`, `--pretty=format:${format}`],
    true,
  );
  if (result.code !== 0) return [];
  const commits: GitCommitSummary[] = [];
  for (const rawRecord of result.stdout.split('\x1e')) {
    const record = rawRecord.replace(/^\r?\n/, '');
    if (!record.trim()) continue;
    const [hash, parents, author, date, subject, decorate] = record.split('\x1f');
    if (!hash) continue;
    commits.push({
      hash: hash.trim(),
      parents: (parents ?? '').split(' ').filter(Boolean),
      author: (author ?? '').trim(),
      date: (date ?? '').trim(),
      subject: (subject ?? '').trim(),
      refs: (decorate ?? '')
        .split(',')
        .map((ref) => ref.trim())
        .filter(Boolean),
    });
  }
  return commits;
}

export async function commitWorktreeChanges(
  worktreePath: string,
  message: string,
  stageAll = true,
): Promise<GitCommitResult> {
  const trimmed = message.trim();
  if (!trimmed) throw new Error('Введите сообщение коммита');
  if (trimmed.length > 10_000) throw new Error('Слишком длинное сообщение коммита');
  if (trimmed.includes('\0')) throw new Error('Недопустимые символы в сообщении коммита');

  if (stageAll) {
    const addRes = await runGit(worktreePath, ['add', '-A'], true);
    if (addRes.code !== 0) {
      throw new Error(
        formatGitErrorOutput(addRes.stdout, addRes.stderr, 'Не удалось проиндексировать изменения'),
      );
    }
  }

  const staged = await runGit(worktreePath, ['diff', '--cached', '--quiet'], true);
  if (staged.code === 0) {
    throw new Error(stageAll ? 'Нет изменений для коммита' : 'Нет проиндексированных изменений');
  }
  if (staged.code !== 1) {
    throw new Error(
      formatGitErrorOutput(
        staged.stdout,
        staged.stderr,
        'Не удалось проверить проиндексированные изменения',
      ),
    );
  }

  const commitRes = await runGit(worktreePath, ['commit', '-m', trimmed], true);
  if (commitRes.code !== 0) {
    throw new Error(
      formatGitErrorOutput(commitRes.stdout, commitRes.stderr, 'Не удалось создать коммит'),
    );
  }
  const hashRes = await runGit(worktreePath, ['rev-parse', '--short', 'HEAD'], true);
  return { hash: hashRes.code === 0 ? hashRes.stdout.trim() : '' };
}

export function readPackageScripts(worktreePath: string): string[] {
  try {
    const parsed = JSON.parse(readWorktreeFile(worktreePath, 'package.json').content) as {
      scripts?: Record<string, string>;
    };
    return Object.keys(parsed.scripts ?? {}).filter((name) => /^[\w][\w:.-]*$/.test(name)).slice(0, 10);
  } catch {
    return [];
  }
}

const SNAPSHOT_IGNORED = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  'build',
  '.next',
  '.turbo',
  '.codegraph',
  'coverage',
]);

export function exportWorktreeSnapshot(
  worktreePath: string,
  meta: { ownerHandle: string; projectName: string; worktreeName: string; branch: string },
): WorktreeSnapshot {
  const files: Array<{ path: string; content: string }> = [];
  let totalBytes = 0;
  const maxTotalBytes = 2 * 1024 * 1024;
  const maxFiles = 180;
  let truncated = false;

  const walk = (dir: string, depth: number): void => {
    if (depth > 6 || truncated) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (SNAPSHOT_IGNORED.has(name) || truncated) continue;
      const abs = join(dir, name);
      const rel = relative(worktreePath, abs).replace(/\\/g, '/');
      try {
        const st = lstatSync(abs);
        if (st.isDirectory()) {
          walk(abs, depth + 1);
        } else if (st.isFile() && st.size <= 200 * 1024 && !isSecretFile(rel)) {
          if (files.length >= maxFiles || totalBytes + st.size > maxTotalBytes) {
            truncated = true;
            return;
          }
          const buf = readFileSync(abs);
          if (buf.subarray(0, 4000).includes(0)) continue; // skip binary
          const content = redactSecrets(buf.toString('utf8'));
          files.push({ path: rel, content });
          totalBytes += buf.length;
        }
      } catch {
        // skip unreadable
      }
    }
  };

  walk(worktreePath, 0);
  return { ...meta, files, truncated };
}

export function materializeWorktreeSnapshot(snapshot: WorktreeSnapshot): string {
  const ownerSlug = slugify(snapshot.ownerHandle.split('#')[0] ?? 'friend');
  const projSlug = slugify(snapshot.projectName);
  const wtSlug = slugify(snapshot.worktreeName);
  const parent = join(homedir(), '.partyvibe', 'snapshots');
  mkdirSync(parent, { recursive: true });
  if (!Array.isArray(snapshot.files) || snapshot.files.length > 180) throw new Error('Invalid snapshot');
  const targetDir = mkdtempSync(join(parent, `${ownerSlug}-${projSlug}-${wtSlug}-`));
  try {
    let bytes = 0;
    for (const file of snapshot.files) {
      const dest = worktreeFilePath(targetDir, file.path);
      if (isSecretFile(file.path) || typeof file.content !== 'string' ||
          (bytes += Buffer.byteLength(file.content)) > 2 * 1024 * 1024) {
        throw new Error('Invalid snapshot file');
      }
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, file.content, { encoding: 'utf8', flag: 'wx' });
    }
  } catch (err) {
    rmSync(targetDir, { recursive: true, force: true });
    throw err;
  }

  return resolve(targetDir);
}

