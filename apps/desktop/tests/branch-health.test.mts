import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { branchHealth } from '../src/daemon/branch-health.ts';

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', ...args],
    { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-branch-health-'));
  // Isolate both setup and branchHealth's child processes from inherited repositories and URL rewrites.
  const saved = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith('GIT_')));
  const isolated = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'), GIT_ALLOW_PROTOCOL: 'file' };
  for (const key of Object.keys(saved)) delete process.env[key];
  Object.assign(process.env, isolated);
  t.after(() => {
    for (const key of Object.keys(isolated)) delete process.env[key];
    Object.assign(process.env, saved);
    rmSync(dir, { recursive: true, force: true });
  });

  const upstream = join(dir, 'upstream');
  const fork = join(dir, 'fork.git');
  const work = join(dir, 'working copy');
  git(dir, 'init', '-q', '-b', 'main', upstream);
  writeFileSync(join(upstream, 'note.txt'), 'original\n');
  git(upstream, 'add', 'note.txt');
  git(upstream, 'commit', '-qm', 'initial');
  git(dir, 'clone', '-q', '--bare', upstream, fork);
  git(dir, 'clone', '-q', fork, work);
  git(upstream, 'checkout', '-qb', 'trunk');
  git(work, 'remote', 'add', 'upstream', upstream);
  git(work, 'fetch', '-q', 'upstream');
  git(work, 'remote', 'set-head', 'upstream', 'trunk');

  function advanceUpstream() {
    writeFileSync(join(upstream, 'note.txt'), 'upstream edit\n');
    git(upstream, 'commit', '-qam', 'advance trunk');
    git(upstream, 'branch', '-f', 'main', 'HEAD');
    return git(upstream, 'rev-parse', 'HEAD');
  }
  return { dir, work, upstream, fork, advanceUpstream };
}

function localState(work: string) {
  return {
    commit: git(work, 'rev-parse', 'HEAD'),
    head: readFileSync(join(work, '.git', 'HEAD')),
    index: readFileSync(join(work, '.git', 'index')),
    fetchHead: readFileSync(join(work, '.git', 'FETCH_HEAD')),
    files: readdirSync(work).filter((name) => name !== '.git').map((name) => [name, readFileSync(join(work, name))]),
  };
}

test('prefers upstream HEAD over the fork and fetches just that base without disturbing local edits', async (t) => {
  const { work, advanceUpstream } = fixture(t);
  const clean = await branchHealth(work);
  assert.deepEqual({ ...clean, bases: [...clean.bases].sort() }, {
    bases: ['origin/main', 'upstream/main', 'upstream/trunk'], base: 'upstream/trunk', remote: 'upstream',
    branch: 'main', ahead: 0, behind: 0, dirty: false, status: 'up-to-date', fetch: 'skipped',
  });

  const newTip = advanceUpstream();
  writeFileSync(join(work, 'note.txt'), 'staged\n');
  git(work, 'add', 'note.txt');
  writeFileSync(join(work, 'note.txt'), 'unstaged\n');
  writeFileSync(join(work, 'untracked.txt'), 'keep me\n');
  const before = localState(work);
  const cached = await branchHealth(work);
  assert.deepEqual(cached, { ...clean, dirty: true });
  assert.equal(git(work, 'rev-parse', 'upstream/trunk'), before.commit);
  assert.deepEqual(localState(work), before);

  const refreshed = await branchHealth(work, 'upstream/HEAD', true);
  assert.deepEqual(refreshed, { ...cached, behind: 1, status: 'behind', fetch: 'ok' });
  assert.equal(git(work, 'rev-parse', 'upstream/trunk'), newTip);
  assert.equal(git(work, 'rev-parse', 'upstream/main'), before.commit);
  assert.deepEqual(await branchHealth(work, 'origin/main'), { ...cached, base: 'origin/main', remote: 'origin' });
  assert.deepEqual(localState(work), before);
});

test('origin/main follows its configured source, not its suffix, and respects the default wildcard again', async (t) => {
  const { work, fork, upstream, advanceUpstream } = fixture(t);
  const trunk = advanceUpstream();
  git(fork, 'fetch', '-q', upstream, 'refs/heads/trunk:refs/heads/trunk');
  const before = localState(work);
  assert.equal(git(fork, 'rev-parse', 'main'), before.commit);
  assert.notEqual(trunk, before.commit);

  git(work, 'config', 'remote.origin.fetch', 'refs/heads/trunk:refs/remotes/origin/main');
  const cached = await branchHealth(work, 'origin/main');
  assert.equal(cached.fetch, 'skipped');
  assert.equal(git(work, 'rev-parse', 'origin/main'), before.commit);
  const custom = await branchHealth(work, 'origin/main', true);
  assert.deepEqual(custom, { ...cached, status: 'behind', behind: 1, fetch: 'ok' });
  assert.equal(git(work, 'rev-parse', 'origin/main'), trunk);
  assert.equal(git(work, 'rev-parse', 'upstream/trunk'), before.commit);
  assert.deepEqual(localState(work), before);

  git(work, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
  const standard = await branchHealth(work, 'origin/HEAD', true);
  assert.deepEqual(standard, { ...cached, fetch: 'ok' });
  assert.equal(git(work, 'rev-parse', 'origin/main'), before.commit);
  assert.deepEqual(localState(work), before);
});

test('unsupported, ambiguous, negative or missing mappings leave cached comparisons and refs intact', async (t) => {
  const { work, upstream, advanceUpstream } = fixture(t);
  const cachedTip = advanceUpstream();
  git(work, 'fetch', '-q', 'upstream');
  git(upstream, 'branch', '-f', 'main', 'HEAD^');
  const before = localState(work);
  const wildcard = '+refs/heads/*:refs/remotes/upstream/*';
  const base = 'upstream/main';
  const cached = await branchHealth(work, base);
  assert.equal(cached.behind, 1);
  for (const rules of [
    ['refs/tags/main:refs/remotes/upstream/main'],
    ['+refs/heads/release/*:refs/remotes/upstream/*'],
    [wildcard, 'refs/heads/trunk:refs/remotes/upstream/main'],
    [wildcard, '^refs/heads/main'],
    ['refs/heads/trunk:refs/remotes/upstream/trunk'],
    [],
  ]) {
    git(work, 'config', '--unset-all', 'remote.upstream.fetch');
    for (const rule of rules) git(work, 'config', '--add', 'remote.upstream.fetch', rule);
    const result = await branchHealth(work, base, true);
    assert.deepEqual(result, { ...cached, remote: null, fetch: 'skipped' }, JSON.stringify(rules));
    assert.equal(git(work, 'rev-parse', base), cachedTip);
    assert.deepEqual(localState(work), before);
  }
  git(work, 'config', '--add', 'remote.upstream.fetch', wildcard);
  git(work, 'config', '--add', 'remote.origin.fetch', 'refs/heads/main:refs/remotes/upstream/main');
  assert.deepEqual(await branchHealth(work, base, true), { ...cached, remote: null, fetch: 'skipped' });
  assert.equal(git(work, 'rev-parse', base), cachedTip);
  assert.deepEqual(localState(work), before);
});

test('detached HEAD counts local commits and divergence without switching branches', async (t) => {
  const { work, advanceUpstream } = fixture(t);
  git(work, 'checkout', '-q', '--detach');
  git(work, 'commit', '--allow-empty', '-qm', 'local only');
  const before = localState(work);
  const local = await branchHealth(work);
  assert.equal(local.branch, null);
  assert.deepEqual([local.status, local.ahead, local.behind, local.dirty], ['ahead', 1, 0, false]);
  advanceUpstream();
  const diverged = await branchHealth(work, 'upstream/trunk', true);
  assert.deepEqual(diverged, { ...local, status: 'diverged', behind: 1, fetch: 'ok' });
  assert.deepEqual(localState(work), before);
});

test('rejects options, refspecs, revisions and missing tracking refs before fetching', async (t) => {
  const { work, advanceUpstream } = fixture(t);
  advanceUpstream();
  const before = localState(work);
  for (const base of ['--all', 'upstream/trunk:refs/heads/main', 'upstream/trunk^{commit}', 'main', 'upstream/missing']) {
    const info = await branchHealth(work, base, true);
    assert.deepEqual([info.status, info.fetch, info.base, info.remote, info.ahead, info.behind],
      ['invalid-base', 'skipped', null, null, null, null], base);
  }
  assert.equal(git(work, 'rev-parse', 'upstream/trunk'), before.commit);
  assert.deepEqual(localState(work), before);
});

test('failed fetch retains cached counts without exposing the remote path or Git diagnostics', async (t) => {
  const { dir, work, advanceUpstream } = fixture(t);
  advanceUpstream();
  git(work, 'fetch', '-q', 'upstream');
  const cached = await branchHealth(work);
  assert.equal(cached.behind, 1);
  git(work, 'remote', 'set-url', 'upstream', join(dir, 'missing-private-token-12345.git'));
  const failed = await branchHealth(work, 'upstream/trunk', true);
  assert.doesNotMatch(JSON.stringify(failed), /private-token|fatal:|git upload-pack/i);
  assert.deepEqual(failed, { ...cached, fetch: 'failed' });
});
