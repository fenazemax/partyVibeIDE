import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { GitCommitSummary } from '@partyvibe/shared';
import { buildCommitGraph } from '../src/renderer/src/utils/commitGraph.ts';
import { commitWorktreeChanges, getGitLog } from '../src/daemon/git-service.ts';

function commit(hash: string, parents: string[] = []): GitCommitSummary {
  return {
    hash,
    parents,
    author: 'Test',
    date: '2026-01-01T00:00:00Z',
    subject: `commit ${hash}`,
    refs: [],
  };
}

test('buildCommitGraph lays out linear history on one lane', () => {
  const rows = buildCommitGraph([
    commit('A', ['B']),
    commit('B', ['C']),
    commit('C'),
  ]);
  assert.deepEqual(rows.map((row) => row.lane), [0, 0, 0]);
  assert.deepEqual(rows.map((row) => row.parentLanes), [[0], [0], []]);
  assert.deepEqual(rows.map((row) => row.laneCount), [1, 1, 1]);
});

test('buildCommitGraph opens a second lane for a merge parent and converges later', () => {
  const rows = buildCommitGraph([
    commit('M', ['A', 'B']),
    commit('A', ['C']),
    commit('B', ['C']),
    commit('C'),
  ]);
  assert.equal(rows[0]?.lane, 0);
  assert.deepEqual(rows[0]?.parentLanes, [0, 1]);
  assert.equal(rows[0]?.laneCount, 2);
  assert.equal(rows[1]?.lane, 0);
  assert.equal(rows[2]?.lane, 1);
  assert.deepEqual(rows[2]?.parentLanes, [0]);
  assert.equal(rows[3]?.lane, 0);
});

test('buildCommitGraph treats a new branch tip as a fresh lane below existing lanes', () => {
  const rows = buildCommitGraph([
    commit('tip', ['base']),
    commit('other', ['base']),
    commit('base'),
  ]);
  assert.equal(rows[0]?.lane, 0);
  assert.equal(rows[1]?.lane, 1);
  assert.deepEqual(rows[1]?.parentLanes, [0]);
  assert.equal(rows[2]?.lane, 0);
});

function tempRepo(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'pv-commit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: dir });
  writeFileSync(join(dir, 'a.txt'), 'one\n', 'utf8');
  return dir;
}

test('commitWorktreeChanges stages, validates and creates commits; getGitLog reads them back', async (t) => {
  const dir = tempRepo(t);
  const initial = await commitWorktreeChanges(dir, 'initial');
  assert.ok(initial.hash.length > 0);
  assert.equal((await getGitLog(dir))[0]?.subject, 'initial');

  await assert.rejects(() => commitWorktreeChanges(dir, '   '), /сообщение коммита/);
  await assert.rejects(() => commitWorktreeChanges(dir, 'nothing', true), /Нет изменений/);
  await assert.rejects(() => commitWorktreeChanges(dir, 'nothing staged', false), /Нет проиндексированных/);

  writeFileSync(join(dir, 'a.txt'), 'two\n', 'utf8');
  writeFileSync(join(dir, 'b.txt'), 'new\n', 'utf8');
  const second = await commitWorktreeChanges(dir, 'second commit');
  assert.ok(second.hash.length > 0);
  const log = await getGitLog(dir, 10);
  assert.equal(log[0]?.subject, 'second commit');
  assert.equal(log[1]?.subject, 'initial');
  assert.equal(log[0]?.parents[0], (await getGitLog(dir, 10))[1]?.hash);

  writeFileSync(join(dir, 'a.txt'), 'three\n', 'utf8');
  execFileSync('git', ['add', 'a.txt'], { cwd: dir });
  const stagedOnly = await commitWorktreeChanges(dir, 'staged only', false);
  assert.ok(stagedOnly.hash.length > 0);
  assert.equal((await getGitLog(dir, 1))[0]?.subject, 'staged only');
});
