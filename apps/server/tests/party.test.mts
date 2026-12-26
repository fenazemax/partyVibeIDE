import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { FileDiffDetail, PartyChatMessage, PartyWsServerMsg, RemoteExecRequest } from '@partyvibe/shared';
import { PartyNetworkClient } from '../../desktop/src/daemon/party-client.js';
import { LocalStateStore } from '../../desktop/src/daemon/store.js';

async function waitFor<T>(description: string, read: () => T | undefined | false) {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const result = read();
    if (result) return result;
    await delay(20);
  }
  assert.fail(`Timed out waiting for ${description}`);
}

async function fixture(t: TestContext) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'party-test-')));
  const clients: PartyNetworkClient[] = [];
  let relay: ChildProcess | undefined;
  let port = '0';

  async function stop() {
    if (relay?.exitCode === null && relay.signalCode === null) {
      const closed = once(relay, 'close');
      relay.kill();
      await closed;
    }
  }

  t.after(async () => {
    for (const client of clients) client.disconnectWs();
    await stop();
    rmSync(dir, { recursive: true, force: true });
  });

  async function start() {
    const child = spawn(process.execPath, [join(import.meta.dirname, '../dist/index.js')], {
      cwd: dir,
      env: { HOST: '127.0.0.1', PORT: port, PARTYVIBE_DATA_DIR: join(dir, 'relay') },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    relay = child;
    // Let the OS allocate a port, then reuse that same address and data on restart.
    let output = '';
    const collect = (chunk: Buffer) => { output += chunk; };
    child.stdout.on('data', collect);
    port = await waitFor('relay to listen', () => {
      assert.equal(child.exitCode, null, `Relay exited during startup: ${output}`);
      return output.match(/http:\/\/127\.0\.0\.1:([1-9]\d*)"/)?.[1];
    });
    child.stdout.off('data', collect);
    const url = `http://127.0.0.1:${port}`;
    const health = await fetch(`${url}/health`, { signal: AbortSignal.timeout(3_000) });
    assert.equal((await health.json() as { status: string }).status, 'ok');
    return url;
  }

  function desktop(name: string) {
    const store = new LocalStateStore(join(dir, name));
    const chat: PartyChatMessage[] = [];
    const requests: RemoteExecRequest[] = [];
    const decisions: boolean[] = [];
    const ptyStates: Array<Extract<PartyWsServerMsg, { type: 'pty.state' }>> = [];
    const ptyOutput: Array<Extract<PartyWsServerMsg, { type: 'pty.output' }>> = [];
    const ptyClears: string[] = [];
    const history: Array<Extract<PartyWsServerMsg, { type: 'worktree.history' }>> = [];
    const client = new PartyNetworkClient(store, (msg) => {
      if (msg.type === 'party.chat') chat.push(msg.message);
      if (msg.type === 'exec.request') requests.push(msg.request);
      if (msg.type === 'exec.decision') decisions.push(msg.approved);
      if (msg.type === 'pty.state') ptyStates.push(msg);
      if (msg.type === 'pty.output') ptyOutput.push(msg);
      if (msg.type === 'pty.clear') ptyClears.push(msg.worktreeId);
      if (msg.type === 'worktree.history') history.push(msg);
    }, () => {});
    clients.push(client);
    const snapshot = () => client.getSnapshot();
    const connected = () => {
      const state = snapshot();
      assert.notEqual(state.connectionState, 'expired',
        'Relay rejected the WebSocket session; check that apps/server/dist is current');
      return state.connected;
    };
    const space = (id: string) => snapshot().spaces.find((s) => s.id === id);
    return { client, store, chat, requests, decisions, ptyStates, ptyOutput, ptyClears, history,
      snapshot, connected, space };
  }

  return { dir, url: await start(), desktop, start, stop };
}

test('login persists the authenticated session and failed login leaves it intact', async (t) => {
  const { desktop, url } = await fixture(t);
  const alice = desktop('alice');
  const login = await alice.client.login(`${url}/`, 'alice', 'test-password');
  assert.ok(login.user?.hasPassword);
  assert.equal(login.serverUrl, url);
  assert.equal(login.activeSpaceId, login.spaces[0].id);
  await waitFor('authenticated sync', alice.connected);
  await assert.rejects(alice.client.login(url, login.user.handle, 'wrong'), /парол|password/i);
  assert.equal(alice.snapshot().connected, true);
  alice.client.disconnectWs();

  const reopened = desktop('alice');
  reopened.client.initAutoConnect();
  await waitFor('saved session to reconnect', reopened.connected);
  assert.equal(reopened.snapshot().user?.id, login.user.id);
  assert.equal(reopened.snapshot().activeSpaceId, login.activeSpaceId);
  reopened.client.logout();
  assert.equal(reopened.store.getState().party.token, null);
});

test('an expired saved login returns to sign-in and can reconnect', async (t) => {
  const { desktop, url } = await fixture(t);
  const alice = desktop('alice');
  alice.store.setPartyConfig({ serverUrl: url, token: 'expired' });
  alice.client.initAutoConnect();
  await waitFor('expired session', () => alice.snapshot().connectionState === 'expired');
  assert.equal(alice.store.getState().party.token, null);
  assert.equal(alice.snapshot().user, null);
  assert.equal(alice.snapshot().connected, false);
  await alice.client.login(url, 'alice');
  await waitFor('new session', alice.connected);
  assert.equal(alice.snapshot().connectionState, undefined);
});

async function joinedParty(t: TestContext) {
  const relay = await fixture(t);
  const alice = relay.desktop('alice');
  const bob = relay.desktop('bob');
  await alice.client.login(relay.url, 'alice');
  await bob.client.login(relay.url, 'bob');
  await waitFor('both connections', () => alice.connected() && bob.connected());
  const { id, inviteCode } = alice.snapshot().spaces[0];
  assert.equal(await bob.client.joinSpace(inviteCode), id);
  await waitFor('membership sync', () => alice.space(id)?.members.length === 2 && bob.space(id));
  return { relay, alice, bob, id };
}

test('party chat delivers live messages to both members, including the sender', async (t) => {
  const { alice, bob, id } = await joinedParty(t);
  alice.client.sendPartyChat(id, 'hello');
  await waitFor('Bob to receive hello', () => bob.chat.length === 1);
  bob.client.sendPartyChat(id, 'hi');
  await waitFor('both echoes', () => alice.chat.length === 2 && bob.chat.length === 2);
  assert.deepEqual(alice.chat, bob.chat);
  assert.deepEqual(bob.chat.map((m) => [m.spaceId, m.authorId, m.text]), [
    [id, alice.snapshot().user?.id, 'hello'],
    [id, bob.snapshot().user?.id, 'hi'],
  ]);
  assert.deepEqual(bob.space(id)?.chatMessages, bob.chat);
});

async function sharedProject(t: TestContext, visibility: 'party' | 'diff_only' = 'party') {
  const party = await joinedParty(t);
  const { relay, alice, bob, id } = party;
  const rootPath = join(relay.dir, 'project');
  const git = (...args: string[]) => execFileSync('git', args, {
    cwd: relay.dir, env: { HOME: relay.dir, PATH: process.env.PATH },
  });
  git('init', '--quiet', rootPath);
  if (visibility === 'diff_only') {
    const file = join(rootPath, 'note.txt');
    writeFileSync(file, 'original line\n');
    git('-C', rootPath, 'add', 'note.txt');
    git('-C', rootPath, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
      'commit', '--quiet', '-m', 'Fixture baseline');
    writeFileSync(file, 'modified line\n');
  }
  writeFileSync(join(rootPath, 'package.json'), '{"scripts":{"test":"echo test"}}');
  alice.store.upsertProject({
    id: 'project', name: 'project', rootPath, remoteUrl: null,
    autoInitializedGit: false, addedAt: Date.now(),
  });
  alice.store.setWorktreeVisibility(rootPath, visibility);
  await alice.client.publishAllLocalWorktrees();
  const worktree = await waitFor('live worktree', () => bob.space(id)?.worktrees.find((w) => w.isOnline));
  assert.equal(worktree.visibility, visibility);
  return { ...party, worktree, rootPath };
}

test('streams owner agent pty output to spectators with buffer, exit state and visibility cleanup', async (t) => {
  const { alice, bob, worktree, rootPath } = await sharedProject(t);
  const session = 'agent:claude:pty-1';
  alice.client.emitLocalPtyState(worktree.localId, session, 'claude', true, null);
  await waitFor('active terminal state', () =>
    bob.ptyStates.find((s) => s.worktreeId === worktree.id && s.sessionId === session && s.active));
  alice.client.emitLocalPtyOutput(worktree.localId, session, 'hello \x1b[32mworld\x1b[0m\n');
  alice.client.emitLocalPtyOutput(worktree.localId, session, 'token sk-123456789012345678901234567890');
  await waitFor('terminal output', () =>
    bob.ptyOutput.map((o) => o.data).join('').includes('world'));
  const output = bob.ptyOutput.map((o) => o.data).join('');
  assert.match(output, /hello/);
  assert.match(output, /\[REDACTED_SECRET\]/);
  assert.ok(!output.includes('sk-123456789012345678901234567890'));

  // A late watcher receives the buffered terminal in worktree.history.
  bob.client.watchRemoteWorktree(worktree.id);
  const history = await waitFor('terminal history', () =>
    bob.history.find((h) => h.worktreeId === worktree.id && h.terminal?.sessionId === session));
  assert.equal(history.terminal?.active, true);
  assert.equal(history.terminal?.agentType, 'claude');
  assert.match(history.terminal?.data ?? '', /hello/);
  assert.match(history.terminal?.data ?? '', /\[REDACTED_SECRET\]/);

  alice.client.emitLocalPtyState(worktree.localId, session, 'claude', false, 0);
  await waitFor('inactive terminal state', () =>
    bob.ptyStates.find((s) => s.sessionId === session && s.active === false));
  assert.equal(bob.ptyStates.filter((s) => s.sessionId === session).at(-1)?.exitCode, 0);

  // Hiding the worktree clears the server-side terminal and stops future output.
  alice.store.setWorktreeVisibility(rootPath, 'diff_only');
  await alice.client.publishAllLocalWorktrees();
  await waitFor('terminal clear on visibility change', () => bob.ptyClears.includes(worktree.id));
  const before = bob.ptyOutput.length;
  alice.client.emitLocalPtyOutput(worktree.localId, session, 'must not leak');
  await delay(120);
  assert.equal(bob.ptyOutput.slice(before).some((o) => o.data.includes('must not leak')), false);

  bob.client.watchRemoteWorktree(null);
  bob.client.watchRemoteWorktree(worktree.id);
  await waitFor('cleared terminal history', () => {
    const latest = bob.history.at(-1);
    return latest?.worktreeId === worktree.id && latest.terminal === null;
  });
});

test('reopening both desktops restores the selected party, live files and two-way chat', async (t) => {
  const { relay, alice, bob, id, worktree } = await sharedProject(t);
  bob.client.sendPartyChat(id, 'before closing');
  await waitFor('first message', () => alice.chat.length === 1);
  alice.client.disconnectWs();
  bob.client.disconnectWs();

  const owner = relay.desktop('alice');
  const viewer = relay.desktop('bob');
  viewer.client.initAutoConnect();
  await waitFor('saved room', () => viewer.connected() && viewer.space(id));
  assert.equal(viewer.snapshot().activeSpaceId, id);
  assert.deepEqual(viewer.space(id)?.chatMessages, alice.chat);
  owner.client.initAutoConnect();
  await waitFor('same worktree published again', () => owner.connected() &&
    viewer.space(id)?.worktrees.find((w) => w.id === worktree.id && w.isOnline));
  const file = await viewer.client.callRpc<{ content: string }>(worktree.id, 'fs.read', { relPath: 'package.json' });
  assert.equal(JSON.parse(file.content).scripts.test, 'echo test');
  owner.client.sendPartyChat(id, 'back online');
  await waitFor('owner message', () => viewer.chat.length === 1);
  viewer.client.sendPartyChat(id, 'received');
  await waitFor('viewer reply', () => owner.chat.length === 2 && viewer.chat.length === 2);
  assert.deepEqual(owner.chat, viewer.chat);
});

test('relay restart restores chat history, publication and watch without another login', async (t) => {
  const { relay, alice, bob, id, worktree } = await sharedProject(t);
  const watched = () => alice.space(id)?.worktrees.find((w) =>
    w.id === worktree.id && w.isOnline &&
    w.watchers.some((watcher) => watcher.id === bob.snapshot().user?.id && watcher.activity === 'diff'));
  bob.client.watchRemoteWorktree(worktree.id, 'diff');
  await waitFor('watch', watched);
  alice.client.sendPartyChat(id, 'before');
  await waitFor('initial chat', () => bob.chat.length === 1);

  await relay.stop();
  await waitFor('both clients to retry', () =>
    alice.snapshot().connectionState === 'retrying' && bob.snapshot().connectionState === 'retrying');
  assert.equal(bob.snapshot().connected, false);
  assert.deepEqual(bob.space(id)?.chatMessages, bob.chat);
  assert.equal(bob.space(id)?.worktrees[0].isOnline, false);
  assert.deepEqual(bob.space(id)?.worktrees[0].whitelistedScripts, []);
  assert.ok(bob.space(id)?.members.every((m) => !m.online));
  assert.throws(() => bob.client.sendPartyChat(id, 'offline'));
  await relay.start();

  await waitFor('automatic republish and rewatch', () => alice.connected() && bob.connected() && watched());
  assert.equal(bob.snapshot().activeSpaceId, id);
  assert.deepEqual(bob.space(id)?.chatMessages, [bob.chat[0]]);
  bob.client.sendPartyChat(id, 'after');
  await waitFor('live chat after restart', () => alice.chat.some((m) => m.text === 'after'));
});

test('an online owner in another space does not make the cached worktree live', async (t) => {
  const { alice, bob, id, worktree } = await sharedProject(t);
  const original = () => bob.space(id)?.worktrees.find((w) => w.id === worktree.id);
  alice.client.sharePort(worktree.localId, 3000);
  await waitFor('shared port', () => original()?.sharedPorts.length);
  alice.client.emitLocalAgentEvent(worktree.localId, {
    type: 'status', id: 'busy', ts: Date.now(), state: 'thinking',
  });
  await waitFor('busy agent', () => original()?.agentStatus === 'thinking');
  assert.ok(original()?.diffSummary.length);
  assert.deepEqual(original()?.whitelistedScripts, ['test']);

  const other = await alice.client.createSpace('Other');
  const live = await waitFor('publication in other space', () =>
    alice.space(other)?.worktrees.find((w) => w.localId === worktree.localId && w.isOnline));
  assert.notEqual(live.id, worktree.id);
  await waitFor('cached worktree to go offline', () => original()?.isOnline === false);
  assert.ok(bob.space(id)?.members.some((m) => m.id === worktree.ownerId && m.online));
  const cached = original()!;
  assert.equal(cached.agentStatus, 'idle');
  assert.deepEqual(cached.diffSummary, []);
  assert.deepEqual(cached.sharedPorts, []);
  assert.deepEqual(cached.whitelistedScripts, []);
  await assert.rejects(bob.client.callRpc(cached.id, 'fs.tree', {}), /офлайн|offline/i);
});

test('a declined script request or a request from a former member cannot be approved later', async (t) => {
  const { alice, bob, id, worktree } = await sharedProject(t);
  bob.client.requestRemoteExec(worktree.id, 'test');
  const first = await waitFor('first request', () => alice.requests[0]);
  alice.client.respondRemoteExec(first.execId, false);
  await waitFor('decline', () => bob.decisions.length === 1);
  assert.deepEqual(bob.decisions, [false]);
  assert.equal(alice.client.respondRemoteExec(first.execId, true), false);

  bob.client.requestRemoteExec(worktree.id, 'test');
  const second = await waitFor('second request', () => alice.requests[1]);
  await bob.client.leaveSpace(id);
  await waitFor('member departure', () => alice.space(id)?.members.length === 1);
  assert.equal(alice.client.respondRemoteExec(second.execId, true), false);
});

test('diff_only worktree RPCs', async (t) => {
  const { bob, worktree } = await sharedProject(t, 'diff_only');
  assert.deepEqual(worktree.whitelistedScripts, []);
  const file = worktree.diffSummary.find((entry) => entry.path === 'note.txt');
  assert.ok(file);
  assert.equal(file.status, 'M');

  for (const method of ['fs.tree', 'fs.read', 'git.exportSnapshot'] as const) {
    await t.test(`denies ${method}`, async () => {
      await assert.rejects(bob.client.callRpc(worktree.id, method, { relPath: file.path }), /недоступен|скрыт|denied/i);
    });
  }

  await t.test('returns unified changes without either file body', async () => {
    const diff = await bob.client.callRpc<FileDiffDetail>(worktree.id, 'git.fileDiff', {
      relPath: file.path, status: file.status,
    });
    assert.match(diff.unifiedDiff, /^-original line$/m);
    assert.match(diff.unifiedDiff, /^\+modified line$/m);
    assert.deepEqual([diff.oldContent, diff.newContent], ['', '']);
  });
});
