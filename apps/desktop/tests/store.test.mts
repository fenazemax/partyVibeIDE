import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { LocalStateStore } from '../src/daemon/store.ts';

function profile(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-state-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, file: join(dir, 'partyvibe-state.json') };
}

test('re-adding a legacy project retains its visibility, OpenCode history key and saved party', (t) => {
  const { dir, file } = profile(t);
  const project = { id: 'original', rootPath: dir, name: 'example', remoteUrl: null,
    autoInitializedGit: false, addedAt: 1 };
  writeFileSync(file, JSON.stringify({ projects: [project], party: { token: 'saved', activeSpaceId: 'room' } }));
  const store = new LocalStateStore(dir);
  assert.deepEqual(store.getState().openCodeSessions, {});
  store.setOpenCodeSession('original:main', 'session');
  store.setWorktreeVisibility(dir, 'private');
  const picked = { ...project, id: 'new' };
  store.upsertProject(picked);
  assert.equal(picked.id, project.id);
  const reopened = new LocalStateStore(dir);
  assert.deepEqual(reopened.getState().projects, [project]);
  assert.equal(reopened.getState().party.activeSpaceId, 'room');
  assert.equal(reopened.getState().party.token, 'saved');
  assert.equal(reopened.getWorktreeVisibility(dir), 'private');
  assert.equal(reopened.getState().openCodeSessions['original:main'], 'session');
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o077, 0);
});

test('invalid local state is preserved and parser diagnostics omit its contents', (t) => {
  const { dir, file } = profile(t);
  for (const bad of ['{"party":{"token":"private-data"', '{"worktreeVisibility":{"project":"unknown"}}']) {
    writeFileSync(file, bad);
    assert.throws(() => new LocalStateStore(dir), (error: Error) => {
      assert.doesNotMatch(error.message, /private-data/);
      return error.message.includes('partyvibe-state.json');
    });
    assert.equal(readFileSync(file, 'utf8'), bad);
  }
});

test('minimizeToTray defaults to true and persists across restarts', (t) => {
  const { dir } = profile(t);
  const store = new LocalStateStore(dir);
  assert.equal(store.getMinimizeToTray(), true);
  assert.equal(store.setMinimizeToTray(false), false);
  assert.equal(new LocalStateStore(dir).getMinimizeToTray(), false);
  assert.equal(store.setMinimizeToTray(true), true);
  assert.equal(new LocalStateStore(dir).getMinimizeToTray(), true);
});
