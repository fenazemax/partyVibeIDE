import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  listFileTree,
  readWorktreeFile,
  resolveGitDirs,
  worktreeFilePath,
  WorktreeWatcher,
  writeWorktreeFile,
} from '../src/daemon/fs-service.ts';
import { exportWorktreeSnapshot, getDiffSummary, getFileDiff, readPackageScripts } from '../src/daemon/git-service.ts';

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-files-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'project');
  mkdirSync(root);
  return { root, dir };
}

test('only regular files under the selected root can be edited', (t) => {
  const { root } = fixture(t);
  for (const path of ['../outside', '/tmp/file', 'C:\\path', 'a/../b', '.git/config', 'folder/.Git/hooks/post-checkout']) {
    assert.throws(() => worktreeFilePath(root, path));
  }
  const large = Buffer.alloc(512 * 1024 + 1, 'a');
  writeFileSync(join(root, 'large'), large);
  assert.throws(() => readWorktreeFile(root, 'large'));
  assert.throws(() => writeWorktreeFile(root, 'large', ''));
  assert.deepEqual(readFileSync(join(root, 'large')), large);
  writeFileSync(join(root, 'binary'), Buffer.from([255, 254]));
  assert.equal(readWorktreeFile(root, 'binary').isBinary, true);
});

test('tree, editor, diff and export ignore links and protect private files', {
  skip: process.platform === 'win32',
}, async (t) => {
  const { root, dir } = fixture(t);
  writeFileSync(join(dir, 'other'), 'outside');
  symlinkSync(dir, join(root, 'linked'));
  symlinkSync(join(dir, 'other'), join(root, 'shortcut'));
  assert.deepEqual(listFileTree(root), []);
  for (const name of ['linked/other', 'shortcut']) {
    assert.throws(() => readWorktreeFile(root, name));
    assert.throws(() => writeWorktreeFile(root, name, 'change'));
    await assert.rejects(getFileDiff(root, name, '?'));
  }
  for (const name of ['.env', '.npmrc', 'auth.json', 'agents.local.json', '.git-credentials', 'partyvibe-state.json',
    'partyvibe-server.json', 'partyvibe-server.json.1234.tmp', 'partyvibe-server.key.1234.tmp']) {
    writeFileSync(join(root, name), 'private');
  }
  writeWorktreeFile(root, 'doc.md', 'hello');
  assert.ok(listFileTree(root).some((file) => file.path === 'partyvibe-state.json' && file.isSecret));
  assert.deepEqual(listFileTree(root, 4, true).map((file) => file.path), ['doc.md']);
  const snapshot = exportWorktreeSnapshot(root, {
    ownerHandle: 'test', projectName: 'project', worktreeName: 'wt', branch: 'main',
  });
  assert.deepEqual(snapshot.files, [{ path: 'doc.md', content: 'hello' }]);
});

test('Git paths with spaces, Unicode and metacharacters select only the requested file', async (t) => {
  const { root } = fixture(t);
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args]);
  git('init', '-q');
  const name = 'мой [1].txt';
  for (const path of [name, 'мой 1.txt']) writeWorktreeFile(root, path, 'old');
  git('add', '.');
  git('-c', 'user.email=test@example.org', '-c', 'user.name=test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'initial');
  writeWorktreeFile(root, name, 'new');
  writeWorktreeFile(root, 'мой 1.txt', 'unrelated');
  const files = await getDiffSummary(root);
  assert.equal(files.find((file) => file.path === name)?.additions, 1);
  const diff = await getFileDiff(root, name, 'M');
  assert.match(diff.unifiedDiff, /\+new/);
  assert.doesNotMatch(diff.unifiedDiff, /unrelated/);
  writeWorktreeFile(root, 'package.json', JSON.stringify({ scripts: { 'dev:web': '', '--help': '', 'bad name': '' } }));
  assert.deepEqual(readPackageScripts(root), ['dev:web']);
});

test('WorktreeWatcher detects git commit in linked worktrees', async (t) => {
  const { root, dir } = fixture(t);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' });
  const commit = (cwd: string, msg: string) =>
    git(cwd, '-c', 'user.email=test@example.org', '-c', 'user.name=test', '-c', 'commit.gpgsign=false', 'commit', '-qm', msg);

  git(root, 'init', '-q');
  writeWorktreeFile(root, 'file.txt', 'v1\n');
  git(root, 'add', '.');
  commit(root, 'initial');

  const linked = join(dir, 'linked-wt');
  git(root, 'worktree', 'add', '-q', '-b', 'feat/test', linked);

  const mainDirs = resolveGitDirs(root);
  assert.ok(mainDirs);
  assert.equal(mainDirs.gitDir, resolve(root, '.git'));
  assert.equal(mainDirs.commonDir, resolve(root, '.git'));

  const linkedDirs = resolveGitDirs(linked);
  assert.ok(linkedDirs);
  assert.equal(realpathSync.native(linkedDirs.commonDir), realpathSync.native(resolve(root, '.git')));
  assert.notEqual(realpathSync.native(linkedDirs.gitDir), realpathSync.native(linkedDirs.commonDir));

  // Stage a change before starting the watcher so git commit only touches gitdir/refs
  writeWorktreeFile(linked, 'file.txt', 'v2\n');
  git(linked, 'add', 'file.txt');

  let events = 0;
  let resolveEvent: (() => void) | null = null;
  const waitForEvent = () =>
    new Promise<void>((res, rej) => {
      const timer = setTimeout(() => rej(new Error('Timed out waiting for git watcher event')), 5000);
      resolveEvent = () => {
        clearTimeout(timer);
        res();
      };
    });

  const watcher = new WorktreeWatcher();
  t.after(() => watcher.stop());
  watcher.watch(linked, () => {
    events += 1;
    resolveEvent?.();
    resolveEvent = null;
  });

  // Give chokidar a moment to attach watchers before committing
  await new Promise((res) => setTimeout(res, 300));
  const pending = waitForEvent();
  commit(linked, 'commit in linked worktree');
  await pending;

  assert.ok(events >= 1);
  assert.deepEqual(await getDiffSummary(linked), []);
});
