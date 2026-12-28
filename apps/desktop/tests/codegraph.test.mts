import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  ensureProjectCodeGraphIgnore,
  getCodeGraphStatus,
  initOrSyncProjectCodeGraph,
  type CodeGraphCmdRunner,
} from '../src/daemon/codegraph-service.ts';

test('ensureProjectCodeGraphIgnore adds .codegraph/ idempotently', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-cg-ignore-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  assert.equal(ensureProjectCodeGraphIgnore(dir), true);
  assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), '.codegraph/\n');

  // Second call is a no-op
  assert.equal(ensureProjectCodeGraphIgnore(dir), false);
  assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), '.codegraph/\n');

  // Appends to existing .gitignore cleanly
  writeFileSync(join(dir, '.gitignore'), 'node_modules/\ndist/', 'utf8');
  assert.equal(ensureProjectCodeGraphIgnore(dir), true);
  assert.equal(
    readFileSync(join(dir, '.gitignore'), 'utf8'),
    'node_modules/\ndist/\n.codegraph/\n',
  );
});

test('getCodeGraphStatus reports missing_cli, needs_init, and synced states', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-cg-status-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const missingRunner: CodeGraphCmdRunner = async () => ({ ok: false, output: 'ENOENT' });
  const missing = await getCodeGraphStatus(dir, missingRunner);
  assert.equal(missing.cliInstalled, false);
  assert.equal(missing.initialized, false);
  assert.equal(missing.syncState, 'missing_cli');

  const installedRunner: CodeGraphCmdRunner = async (_cwd, args) => {
    if (args[0] === '--version') return { ok: true, output: '1.6.0' };
    if (args[0] === 'status') return { ok: true, output: JSON.stringify({ files: 42, symbols: 310 }) };
    return { ok: false, output: 'unexpected' };
  };

  const needsInit = await getCodeGraphStatus(dir, installedRunner);
  assert.equal(needsInit.cliInstalled, true);
  assert.equal(needsInit.initialized, false);
  assert.equal(needsInit.syncState, 'needs_init');

  mkdirSync(join(dir, '.codegraph'));
  const synced = await getCodeGraphStatus(dir, installedRunner);
  assert.equal(synced.cliInstalled, true);
  assert.equal(synced.initialized, true);
  assert.equal(synced.syncState, 'synced');
  assert.ok(synced.lastMessage?.includes('42'));
  assert.ok(synced.lastMessage?.includes('310'));
});

test('initOrSyncProjectCodeGraph runs init -y for new projects, sync for existing, and falls back to index', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-cg-init-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const calls: string[][] = [];
  const initRunner: CodeGraphCmdRunner = async (cwd, args) => {
    calls.push(args);
    if (args[0] === '--version') return { ok: true, output: '1.6.0' };
    if (args[0] === 'init' && args[1] === '-y') {
      mkdirSync(join(cwd, '.codegraph'), { recursive: true });
      return { ok: true, output: 'initialized' };
    }
    return { ok: false, output: 'unexpected' };
  };

  const resInit = await initOrSyncProjectCodeGraph(dir, initRunner);
  assert.equal(resInit.syncState, 'synced');
  assert.equal(resInit.initialized, true);
  assert.ok(readFileSync(join(dir, '.gitignore'), 'utf8').includes('.codegraph/'));
  assert.deepEqual(calls, [['--version'], ['init', '-y']]);

  // Existing .codegraph/ runs sync, and falls back to index when sync fails
  calls.length = 0;
  const fallbackRunner: CodeGraphCmdRunner = async (_cwd, args) => {
    calls.push(args);
    if (args[0] === '--version') return { ok: true, output: '1.6.0' };
    if (args[0] === 'sync') return { ok: false, output: 'stale index' };
    if (args[0] === 'index') return { ok: true, output: 'rebuilt' };
    return { ok: false, output: 'unexpected' };
  };

  const resSync = await initOrSyncProjectCodeGraph(dir, fallbackRunner);
  assert.equal(resSync.syncState, 'synced');
  assert.deepEqual(calls, [['--version'], ['sync'], ['index']]);
});
