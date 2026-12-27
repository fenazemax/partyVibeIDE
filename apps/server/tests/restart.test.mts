import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { RelayRestart } from '@partyvibe/shared';
import { listenForUpdates, RestartWindow } from '../src/restart.ts';
import { PartyServerStore } from '../src/store.ts';

function fixture() {
  const sockets = ['desktop', 'second-device'];
  const results: boolean[] = [];
  const updates: RelayRestart[] = [];
  let busy = false;
  let failed = false;
  const gate = new RestartWindow(
    () => sockets, (notice) => updates.push(notice), () => busy,
    () => { if (failed) throw new Error('Disk unavailable'); },
  );
  const start = () => gate.request('a'.repeat(40), (result) => results.push(result));
  const id = () => updates.at(-1)!.requestId;
  return { sockets, gate, start, id, results, updates,
    block: () => { busy = true; }, fail: () => { failed = true; } };
}

test('restart is denied on silence, repeated votes, stale approval or an abandoned proposal', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { gate, updates, results, start, id } = fixture();
  start();
  const stale = id();
  gate.vote('desktop', stale, true);
  gate.vote('desktop', stale, true);
  gate.vote('stranger', stale, true);
  assert.equal(updates.at(-1)?.agreed, 1);
  assert.deepEqual(results, []);
  t.mock.timers.tick(60_001);
  assert.deepEqual(results, [false]);
  assert.equal(updates.at(-1)?.phase, 'cancelled');
  const abandon = start();
  gate.vote('desktop', id(), true);
  gate.vote('second-device', stale, true);
  abandon();
  assert.deepEqual(results, [false, false]);
  assert.equal(gate.paused, false);
});

test('a new voter, fresh activity or a failed final flush cancels the update', () => {
  for (const change of ['join', 'busy', 'disk']) {
    const { sockets, gate, results, start, id, block, fail } = fixture();
    start();
    gate.vote('desktop', id(), true);
    if (change === 'join') sockets.push('third');
    if (change === 'busy') block();
    if (change === 'disk') fail();
    gate.vote('second-device', id(), true);
    assert.deepEqual(results, [false], change);
    assert.equal(gate.paused, false);
  }
});

test('failed database flush keeps blocking activation until pending output is durable', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pv-flush-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new PartyServerStore(dir);
  const login = store.loginOrRegister('tester', 'test-password');
  assert.ok(login.ok);
  const owner = login.user.id;
  const space = store.createSpace(owner, 'room');
  store.publishWorktrees(owner, space.id, [{
    localId: 'local', name: 'main', projectName: 'test', visibility: 'party', branch: 'main',
    agentStatus: 'idle', agentType: 'claude', diffSummary: [], sharedPorts: [], whitelistedScripts: [],
  }], {});
  const path = join(dir, 'partyvibe-server.json');
  renameSync(path, `${path}.backup`);
  mkdirSync(path); // An atomic replacement must fail, even when tests run as root.
  store.recordAgentEvent(owner, space.id, 'local', {
    type: 'assistant_text', id: 'chunk', ts: 1, messageId: 'reply', delta: 'unsaved fragment',
  });
  const gate = new RestartWindow(() => [], () => {}, () => false, () => store.flushPendingSave());
  const results: boolean[] = [];
  const request = () => gate.request('f'.repeat(40), (result) => results.push(result));
  request();
  request();
  assert.deepEqual(results, [false, false]);
  rmSync(path, { recursive: true });
  request();
  assert.deepEqual(results, [false, false, true]);
  assert.match(readFileSync(path, 'utf8'), /unsaved fragment/);
});

test('approval is exclusive and automatically releases admission if activation stalls', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { gate, updates, results, start, id, sockets } = fixture();
  start();
  start();
  assert.deepEqual(results, [false]);
  for (const desktop of sockets) gate.vote(desktop, id(), true);
  assert.deepEqual(results, [false, true]);
  assert.equal(gate.paused, true);
  assert.equal(updates.at(-1)?.phase, 'approved');
  t.mock.timers.tick(10_001);
  assert.equal(gate.paused, false);
  assert.equal(updates.at(-1)?.phase, 'cancelled');
  assert.equal(gate.commit('a'.repeat(40), id()), false);
  const expired = id();
  sockets.length = 0;
  start();
  assert.equal(gate.paused, true);
  assert.deepEqual(results, [false, true, true]);
  assert.equal(gate.commit('a'.repeat(40), expired), false);
  assert.equal(gate.commit('b'.repeat(40), id()), false);
  assert.equal(gate.commit('a'.repeat(40), id()), true);
  assert.equal(gate.commit('a'.repeat(40), id()), false);
});

test('updater helper distinguishes explicit approval, deferral, and missing control socket', {
  skip: process.platform === 'win32',
}, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pv-vote-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'relay.sock');
  const { gate, sockets } = fixture();
  sockets.length = 0;
  const stop = await listenForUpdates(path, gate, () => assert.fail('unexpected stop'));
  t.after(stop);
  const invoke = async (socketPath = path) => {
    const client = spawn(process.execPath, [join(import.meta.dirname, '../../../ops/request-restart.mjs'), 'a'.repeat(40)],
      { env: { PARTYVIBE_UPDATE_SOCKET: socketPath }, timeout: 3000, stdio: 'ignore' });
    return (await once(client, 'exit'))[0];
  };
  assert.equal(await invoke(), 0);
  assert.equal(await invoke(), 75);
  assert.equal(await invoke(join(dir, 'absent')), 1);
});
