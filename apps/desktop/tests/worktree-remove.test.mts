import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorktree, isBusyFsError, listWorktrees, removeWorktree } from '../src/daemon/git-service.ts';
import { isPathInside, terminateChildAndWait } from '../src/daemon/process-utils.ts';

function initTempRepo(): { root: string; repoDir: string; managedRoot: string } {
  const root = mkdtempSync(join(tmpdir(), 'partyvibe-wt-rm-'));
  const repoDir = join(root, 'repo');
  const managedRoot = join(root, 'worktrees');
  execFileSync('git', ['init', '-b', 'main', repoDir], { stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir });
  writeFileSync(join(repoDir, 'README.md'), 'hello\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: repoDir });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });
  return { root, repoDir, managedRoot };
}

test('isBusyFsError detects Windows EBUSY / EPERM / Permission denied errors', () => {
  assert.equal(isBusyFsError("EBUSY: resource busy or locked, rmdir 'C:\\wt'"), true);
  assert.equal(isBusyFsError('fatal: failed to delete: Permission denied'), true);
  assert.equal(isBusyFsError(Object.assign(new Error('locked'), { code: 'EPERM' })), true);
  assert.equal(isBusyFsError('error: contains modified or untracked files'), false);
});

test('isPathInside matches exact directory and subdirectories safely', () => {
  const base = join(tmpdir(), 'wt-alpha');
  assert.equal(isPathInside(base, base), true);
  assert.equal(isPathInside(join(base, 'sub', 'dir'), base), true);
  assert.equal(isPathInside(join(tmpdir(), 'wt-alpha-2'), base), false);
});

test('removeWorktree succeeds cleanly after terminating a child process holding worktree cwd', async () => {
  const { root, repoDir, managedRoot } = initTempRepo();
  try {
    const { path: wtPath } = await createWorktree(repoDir, 'locked-wt', managedRoot);
    assert.equal(existsSync(wtPath), true);

    // Spawn a child process holding cwd inside the worktree (simulating an agent/PTY on Windows).
    const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      cwd: wtPath,
      stdio: 'ignore',
    });
    assert.ok(holder.pid);

    // Terminate the process tree and wait for exit before removing.
    await terminateChildAndWait(holder);
    await removeWorktree(repoDir, wtPath, false, managedRoot, [50, 100, 200]);

    assert.equal(existsSync(wtPath), false, 'worktree directory must be completely removed');
    const remaining = await listWorktrees(repoDir, 'proj_1', () => 'private');
    assert.equal(
      remaining.some((w) => w.path.toLowerCase() === wtPath.toLowerCase()),
      false,
      'worktree must not remain in git worktree list',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('removeWorktree force removes dirty managed worktree without leaving an empty directory', async () => {
  const { root, repoDir, managedRoot } = initTempRepo();
  try {
    const { path: wtPath } = await createWorktree(repoDir, 'dirty-wt', managedRoot);
    writeFileSync(join(wtPath, 'untracked.txt'), 'uncommitted data', 'utf8');

    await assert.rejects(
      () => removeWorktree(repoDir, wtPath, false, managedRoot, [50]),
      /modified or untracked|not empty|use --force/i,
    );

    await removeWorktree(repoDir, wtPath, true, managedRoot, [50, 100]);
    assert.equal(existsSync(wtPath), false, 'dirty worktree directory must be completely removed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
