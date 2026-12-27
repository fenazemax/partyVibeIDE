import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type {
  AgentEvent, FileDiffDetail, PartyChatMessage, PartyWsClientMsg, PartyWsServerMsg, RemoteExecRequest,
} from '@partyvibe/shared';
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

async function fixture(t: TestContext, updates = false) {
  const temp = realpathSync.native(tmpdir());
  // Leave room for the Unix socket name even on hosts with a long TMPDIR.
  const root = updates && Buffer.byteLength(join(temp, 'pv-XXXXXX/u')) >= 100 ? '/tmp' : temp;
  const dir = realpathSync.native(mkdtempSync(join(root, updates ? 'pv-' : 'party-test-')));
  const updateSocket = join(dir, 'u');
  if (updates) chmodSync(dir, 0o700);
  const clients: PartyNetworkClient[] = [];
  let relay: ChildProcess | undefined;
  let port = '0';

  async function stop() {
    if (relay?.exitCode === null && relay.signalCode === null) {
      const child = relay;
      const closed = once(child, 'close');
      const deadline = setTimeout(() => child.kill('SIGKILL'), 8_000);
      try {
        child.kill('SIGTERM');
        return await closed;
      } finally {
        clearTimeout(deadline);
      }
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
      env: {
        HOST: '127.0.0.1', PORT: port, PARTYVIBE_DATA_DIR: join(dir, 'relay'),
        ...(updates ? { PARTYVIBE_UPDATE_SOCKET: updateSocket } : {}),
      },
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

  // A second authenticated connection, without the desktop's automatic publication or visibility checks.
  function openSocket(store: LocalStateStore) {
    const token = store.getState().party.token;
    assert.ok(token);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);
    t.after(() => ws.close());
    return ws;
  }

  async function connectSocket(store: LocalStateStore) {
    const ws = openSocket(store);
    const [first] = await once(ws, 'message', { signal: AbortSignal.timeout(3_000) });
    const sync = JSON.parse(first.data) as PartyWsServerMsg;
    assert.equal(sync.type, 'state.sync');
    assert.equal(sync.snapshot.supportsDrafts, true);
    return ws;
  }

  async function sender(store: LocalStateStore) {
    const ws = await connectSocket(store);
    return (message: PartyWsClientMsg) => ws.send(JSON.stringify(message));
  }

  function desktop(name: string, onPublished?: () => void) {
    const store = new LocalStateStore(join(dir, name));
    const chat: PartyChatMessage[] = [];
    const requests: RemoteExecRequest[] = [];
    const decisions: boolean[] = [];
    const ptyStates: Array<Extract<PartyWsServerMsg, { type: 'pty.state' }>> = [];
    const ptyOutput: Array<Extract<PartyWsServerMsg, { type: 'pty.output' }>> = [];
    const ptyClears: string[] = [];
    const history: Array<Extract<PartyWsServerMsg, { type: 'worktree.history' }>> = [];
    const pinned: Array<Extract<PartyWsServerMsg, { type: 'agent.history' }>> = [];
    const agentMessages: Array<Extract<PartyWsServerMsg, { type: 'agent.event' | 'agent.draft' }>> = [];
    const restarts: Array<Extract<PartyWsServerMsg, { type: 'relay.restart' }>['restart']> = [];
    const client = new PartyNetworkClient(store, (msg) => {
      if (msg.type === 'party.chat') chat.push(msg.message);
      if (msg.type === 'exec.request') requests.push(msg.request);
      if (msg.type === 'exec.decision') decisions.push(msg.approved);
      if (msg.type === 'pty.state') ptyStates.push(msg);
      if (msg.type === 'pty.output') ptyOutput.push(msg);
      if (msg.type === 'pty.clear') ptyClears.push(msg.worktreeId);
      if (msg.type === 'worktree.history') history.push(msg);
      if (msg.type === 'agent.history') pinned.push(msg);
      if (msg.type === 'agent.event' || msg.type === 'agent.draft') agentMessages.push(msg);
      if (msg.type === 'relay.restart') restarts.push(msg.restart);
    }, () => {}, onPublished);
    clients.push(client);
    const snapshot = () => client.getSnapshot();
    const connected = () => {
      const state = snapshot();
      assert.notEqual(state.connectionState, 'expired',
        'Relay rejected the WebSocket session; check that apps/server/dist is current');
      return state.connected;
    };
    const space = (id: string) => snapshot().spaces.find((s) => s.id === id);
    return { client, store, chat, requests, decisions, ptyStates, ptyOutput, ptyClears, history, pinned, agentMessages,
      restarts, snapshot, connected, space };
  }

  const database = () => readFileSync(join(dir, 'relay', 'partyvibe-server.json'), 'utf8');
  return { dir, url: await start(), desktop, openSocket, connectSocket, sender, database,
    updateSocket, pid: () => relay?.pid, closed: () => once(relay!, 'close', { signal: AbortSignal.timeout(8000) }),
    start, stop };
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

async function joinedParty(t: TestContext, updates = false) {
  const relay = await fixture(t, updates);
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

async function sharedProject(t: TestContext, visibility: 'party' | 'diff_only' = 'party', updates = false) {
  const party = await joinedParty(t, updates);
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
  await waitFor('owner publication', () => alice.space(id)?.worktrees.find((w) => w.id === worktree.id && w.isOnline));
  const target = {
    serverUrl: relay.url, spaceId: id, ownerId: worktree.ownerId, worktreeId: worktree.id,
    thread: { id: 'chat_A', agentType: 'claude' } as const,
  };
  const local = { spaceId: id, localWorktreeId: worktree.localId };
  const current = () => bob.space(id)?.worktrees.find((w) => w.id === worktree.id);
  return { ...party, worktree, rootPath, target, local, current };
}

test('interleaved agent streams sharing a message ID stay separate by thread and run in history', async (t) => {
  const { relay, alice, bob, id, worktree, target, local, current } = await sharedProject(t);
  const send = await relay.sender(alice.store);
  send({ type: 'worktree.publish', spaceId: id, worktrees: [worktree] });
  const first = target.thread;
  const second = { ...first, id: 'chat_B' };
  const streams = [
    { thread: first, runId: 'run_1' },
    { thread: second, runId: 'run_1' },
    { thread: first, runId: 'run_2' },
    {}, // Legacy clients can reuse that same message ID too.
  ];
  const chunks = (done: boolean) => streams.map((stream, i) => ({
    ...stream, type: 'assistant_text' as const, id: `${i}-${done}`, ts: Date.now(), messageId: 'm',
    delta: done ? `end${i}` : `start${i}`, done,
  }));
  const events = [...chunks(false), ...chunks(true).reverse()];
  for (const event of events) send({ type: 'agent.event', ...local, event });
  await waitFor('all live deltas', () => bob.agentMessages.length >= events.length);
  assert.deepEqual(bob.agentMessages, events.map((event) => ({ type: 'agent.event', worktreeId: worktree.id, event })));
  const threads = current()?.threads ?? [];
  assert.deepEqual([...threads].sort((a, b) => a.id.localeCompare(b.id)), [first, second]);

  bob.client.watchRemoteWorktree(worktree.id);
  const history = await waitFor('merged agent history', () => bob.history[0]);
  assert.deepEqual(history.events.map((event) => {
    assert.equal(event.type, 'assistant_text');
    return [event.thread, event.runId, event.delta, event.done];
  }), streams.map((stream, i) => [stream.thread, stream.runId, `start${i}end${i}`, true]));
});

test('redacted drafts and clears are live only, even when another thread is saved', async (t) => {
  const { relay, alice, bob, worktree, rootPath, target, current } = await sharedProject(t);
  assert.equal(alice.snapshot().supportsDrafts, true);
  const secret = 'sk-123456789012345678901234567890';
  const other = { ...target, thread: { id: 'draft_only', agentType: 'codex' as const } };
  assert.ok(alice.client.sendDraft(target, `unsent one ${secret}`));
  assert.ok(alice.client.sendDraft(other, 'unsent two'));
  assert.ok(alice.client.sendDraft(target, ''));
  const publish = alice.client.beginAgentRun(worktree.localId, rootPath, target.thread.agentType, target);
  publish({ type: 'user_message', id: 'prompt', ts: 1, text: `sent ${secret}` });
  await waitFor('saved prompt after drafts', () => bob.agentMessages.some((m) => m.type === 'agent.event'));
  const draft = { type: 'agent.draft', worktreeId: worktree.id, thread: target.thread };
  assert.deepEqual(bob.agentMessages.slice(0, 3), [
    { ...draft, text: 'unsent one [REDACTED_SECRET]' },
    { ...draft, thread: other.thread, text: 'unsent two' },
    { ...draft, text: '' },
  ]);
  assert.deepEqual(alice.agentMessages, []);
  const prompt = bob.agentMessages[3];
  assert.equal(prompt.type, 'agent.event');
  assert.ok(prompt.event.runId);
  assert.deepEqual(prompt.event, {
    type: 'user_message', id: 'prompt', ts: 1, text: 'sent [REDACTED_SECRET]',
    thread: target.thread, runId: prompt.event.runId,
  });

  bob.client.refreshThreadHistory(worktree.id);
  const pin = await waitFor('history without moving watch', () => bob.pinned[0]);
  assert.deepEqual(pin, { type: 'agent.history', worktreeId: worktree.id, events: [prompt.event] });
  assert.deepEqual(current()?.watchers, []);
  assert.deepEqual(bob.history, []);

  bob.client.watchRemoteWorktree(worktree.id);
  const history = await waitFor('prompt history', () => bob.history[0]);
  assert.deepEqual(history.events, [prompt.event]);
  await waitFor('snapshot after watch', () => current()?.watchers.length);
  assert.deepEqual(current()?.threads, [target.thread]);
  assert.equal(bob.agentMessages.length, 4, 'watching must not replay drafts');
  const db = relay.database();
  assert.match(db, /sent \[REDACTED_SECRET\]/);
  for (const data of [db, JSON.stringify(history), JSON.stringify(bob.snapshot())]) {
    assert.doesNotMatch(data, /unsent|draft_only|sk-123456789012345678901234567890/);
  }
});

test('the owner and relay suppress credential assignments and redact fragmented output before sending or saving', async (t) => {
  const { relay, alice, bob, id, worktree, rootPath, target, local } = await sharedProject(t);
  const publish = alice.client.beginAgentRun(worktree.localId, rootPath, target.thread.agentType, target);
  const first = { type: 'assistant_text', messageId: 'r', id: 'a', ts: 1, delta: 'Review sk-12345678' } as const;
  const last = { ...first, id: 'b', ts: 2, delta: '9012345678901234567890 done', done: true };
  assert.ok(alice.client.sendDraft(target, 'DB_PASSWORD=never-share'));
  publish(first);
  publish(last);
  await waitFor('desktop redaction', () => bob.agentMessages.length >= 3);
  const send = await relay.sender(alice.store);
  send({ type: 'worktree.publish', spaceId: id, worktrees: [worktree] });
  send({ type: 'agent.draft', ...local, thread: target.thread, text: '{"password":"never-share"}' });
  for (const event of [first, last]) send({ type: 'agent.event', ...local, event });
  await waitFor('legacy relay redaction', () => bob.agentMessages.length >= 6);
  const text = bob.agentMessages.map((msg) => msg.type === 'agent.draft' ? msg.text
    : msg.event.type === 'assistant_text' ? msg.event.delta : '').join('');
  assert.doesNotMatch(text + relay.database(), /never-share|12345678|9012345678/);
  assert.match(text, /Review .*doneReview .*done/);
});

test('switching a running chat to private ends its broadcast and drops late output', async (t) => {
  const { alice, bob, worktree, rootPath, target } = await sharedProject(t);
  assert.equal(worktree.projectKey, 'project');
  const publish = alice.client.beginAgentRun(worktree.localId, rootPath, target.thread.agentType, target, 'local-chat');
  alice.client.endAgentRun(worktree.localId, 'different-chat');
  publish({ type: 'user_message', id: 'shared', ts: 1, text: 'shared' });
  alice.client.endAgentRun(worktree.localId, 'local-chat');
  publish({ type: 'assistant_text', id: 'private', ts: 2, delta: 'private answer', messageId: 'stopped' });
  alice.client.sendPartyChat(target.spaceId, 'barrier');
  await waitFor('after private switch', () => bob.chat.length);
  assert.deepEqual(bob.agentMessages.map((m) => m.type === 'agent.event' && m.event.type), ['user_message', 'status']);
  const last = bob.agentMessages.at(-1);
  assert.ok(last?.type === 'agent.event' && last.event.type === 'status' && last.event.state === 'idle');
});

test('only the publishing connection can share agent messages, and only with party members', async (t) => {
  const { relay, alice, bob, id, worktree, target, local } = await sharedProject(t);
  const outsider = relay.desktop('outsider');
  await outsider.client.login(relay.url, 'outsider');
  await waitFor('nonmember connection', outsider.connected);
  // Bypass desktop redaction to check the relay itself, including the saved event.
  const secret = 'sk-123456789012345678901234567890';
  const event: AgentEvent = { type: 'user_message', id: 'm', ts: 1, text: `message ${secret}`, thread: target.thread };
  const draft = { type: 'agent.draft', ...local, thread: target.thread, text: `draft ${secret}` } as const;
  const otherSocket = await relay.sender(alice.store);
  const member = await relay.sender(bob.store);
  for (const send of [otherSocket, member]) {
    send(draft);
    send({ type: 'agent.event', ...local, event });
    send({ type: 'party.chat', spaceId: id, text: 'barrier' });
  }
  await waitFor('both sockets processed', () => alice.chat.length === 2 && bob.chat.length === 2);
  assert.deepEqual(alice.agentMessages, []);
  assert.deepEqual(bob.agentMessages, []);

  // The same socket and payloads succeed once it takes over the publication.
  otherSocket({ type: 'worktree.publish', spaceId: id, worktrees: [worktree] });
  otherSocket(draft);
  otherSocket({ type: 'agent.event', ...local, event });
  await waitFor('publisher messages', () => bob.agentMessages.length >= 2);
  const redacted = { ...event, text: 'message [REDACTED_SECRET]' };
  assert.deepEqual(bob.agentMessages, [
    { type: 'agent.draft', worktreeId: worktree.id, thread: target.thread, text: 'draft [REDACTED_SECRET]' },
    { type: 'agent.event', worktreeId: worktree.id, event: redacted },
  ]);
  outsider.client.watchRemoteWorktree(worktree.id);
  const unauthorized = await relay.connectSocket(outsider.store);
  const received: PartyWsServerMsg[] = [];
  unauthorized.addEventListener('message', (e) => received.push(JSON.parse(e.data)));
  unauthorized.send(JSON.stringify({ type: 'agent.history', worktreeId: worktree.id }));
  unauthorized.send(JSON.stringify({ type: 'party.chat', spaceId: outsider.snapshot().spaces[0].id, text: 'barrier' }));
  await waitFor('nonmember requests processed', () => received.some((msg) => msg.type === 'party.chat'));
  assert.ok(!received.some((msg) => msg.type === 'agent.history'));
  assert.deepEqual(outsider.pinned, []);
  assert.deepEqual(outsider.agentMessages, []);
  assert.deepEqual(outsider.history, []);
  bob.client.watchRemoteWorktree(worktree.id);
  assert.deepEqual((await waitFor('authorized history', () => bob.history[0])).events, [redacted]);
  assert.ok(!relay.database().includes(secret));
});

test('downgrading a party worktree removes its threads and prevents further events and drafts', async (t) => {
  const { relay, alice, bob, id, worktree, target, local, current } = await sharedProject(t);
  const send = await relay.sender(alice.store);
  const event: AgentEvent = { type: 'user_message', id: 'm', ts: 1, text: 'before downgrade', thread: target.thread };
  send({ type: 'worktree.publish', spaceId: id, worktrees: [worktree] });
  send({ type: 'agent.event', ...local, event });
  await waitFor('shared thread', () => current()?.threads?.length);
  send({ type: 'worktree.publish', spaceId: id, worktrees: [{ ...worktree, visibility: 'diff_only' }] });
  send({ type: 'agent.event', ...local, event: { ...event, text: 'after downgrade' } });
  send({ type: 'agent.draft', ...local, thread: target.thread, text: 'draft after downgrade' });
  send({ type: 'party.chat', spaceId: id, text: 'barrier' });
  await waitFor('downgraded publication', () => current()?.visibility === 'diff_only' && bob.chat.length);
  assert.equal(current()?.threads, undefined);
  assert.deepEqual(bob.agentMessages, [{ type: 'agent.event', worktreeId: worktree.id, event }]);
  bob.client.watchRemoteWorktree(worktree.id);
  assert.deepEqual((await waitFor('diff-only history', () => bob.history[0])).events, []);
  assert.doesNotMatch(relay.database(), /chat_A|before downgrade|after downgrade/);
});

test('streams owner agent pty output to spectators with buffer, exit state and visibility cleanup', async (t) => {
  const { alice, bob, worktree, rootPath } = await sharedProject(t);
  const session = 'agent:claude:pty-1';
  alice.client.emitLocalPtyState(worktree.localId, session, 'claude', true, null, '', { cols: 140, rows: 42, seq: 0 });
  const initialState = await waitFor('active terminal state', () =>
    bob.ptyStates.find((s) => s.worktreeId === worktree.id && s.sessionId === session && s.active));
  assert.equal(initialState.cols, 140);
  assert.equal(initialState.rows, 42);
  assert.equal(initialState.seq, 0);
  alice.client.emitLocalPtyOutput(worktree.localId, session, 'hello \x1b[32mworld\x1b[0m\n', 1);
  alice.client.emitLocalPtyOutput(worktree.localId, session, 'token sk-123456789012345678901234567890', 2);
  await waitFor('terminal output', () =>
    bob.ptyOutput.map((o) => o.data).join('').includes('world'));
  const output = bob.ptyOutput.map((o) => o.data).join('');
  assert.match(output, /hello/);
  assert.match(output, /\[REDACTED_SECRET\]/);
  assert.ok(!output.includes('sk-123456789012345678901234567890'));
  assert.equal(bob.ptyOutput.find((o) => o.data.includes('world'))?.seq, 1);

  // Resizing updates cols/rows in both live pty.state and worktree.history.
  alice.client.emitLocalPtyState(
    worktree.localId,
    session,
    'claude',
    true,
    null,
    'hello \x1b[32mworld\x1b[0m\ntoken [REDACTED_SECRET]',
    { cols: 110, rows: 34, seq: 2 },
  );
  const resizedState = await waitFor('resized terminal state', () =>
    bob.ptyStates.find((s) => s.sessionId === session && s.cols === 110 && s.rows === 34));
  assert.equal(resizedState.seq, 2);

  // A late watcher receives the buffered terminal with exact cols/rows/seq in worktree.history.
  bob.client.watchRemoteWorktree(worktree.id);
  const history = await waitFor('terminal history', () =>
    bob.history.find((h) => h.worktreeId === worktree.id && h.terminal?.sessionId === session));
  assert.equal(history.terminal?.active, true);
  assert.equal(history.terminal?.agentType, 'claude');
  assert.equal(history.terminal?.cols, 110);
  assert.equal(history.terminal?.rows, 34);
  assert.equal(history.terminal?.seq, 2);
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

test('announces already-open terminal buffer on party connect, agent switch and relay reconnect', async (t) => {
  const relay = await fixture(t);
  let activeSession: { localWorktreeId: string; sessionId: string; agentType: 'claude' | 'codex'; buffer: string } | null = null;
  let ownerClient: PartyNetworkClient | null = null;
  const alice = relay.desktop('alice', () => {
    if (!activeSession || !ownerClient) return;
    ownerClient.emitLocalPtyState(
      activeSession.localWorktreeId,
      activeSession.sessionId,
      activeSession.agentType,
      true,
      null,
      activeSession.buffer,
    );
  });
  ownerClient = alice.client;
  const bob = relay.desktop('bob');

  // Set up the local project and an already-running PTY with buffered output BEFORE connecting to party.
  const rootPath = join(relay.dir, 'preopen-project');
  execFileSync('git', ['init', '--quiet', rootPath], {
    cwd: relay.dir, env: { HOME: relay.dir, PATH: process.env.PATH },
  });
  alice.store.upsertProject({
    id: 'preopen', name: 'preopen', rootPath, remoteUrl: null,
    autoInitializedGit: false, addedAt: Date.now(),
  });
  alice.store.setWorktreeVisibility(rootPath, 'party');
  const localWorktreeId = `preopen:${rootPath.toLowerCase()}`;
  const claudeSession = {
    localWorktreeId,
    sessionId: 'agent:claude:preopen-1',
    agentType: 'claude' as const,
    buffer: 'booted before party\nsecret sk-123456789012345678901234567890\n',
  };
  const codexSession = {
    localWorktreeId,
    sessionId: 'agent:codex:preopen-2',
    agentType: 'codex' as const,
    buffer: 'codex ready\n',
  };
  activeSession = claudeSession;

  // Connect both users and join the space; Alice publishes and announces her already-open PTY.
  await alice.client.login(relay.url, 'alice');
  await bob.client.login(relay.url, 'bob');
  await waitFor('both connected', () => alice.connected() && bob.connected());
  const { id, inviteCode } = alice.snapshot().spaces[0];
  assert.equal(await bob.client.joinSpace(inviteCode), id);
  await waitFor('membership sync', () => alice.space(id)?.members.length === 2 && bob.space(id));
  await alice.client.publishAllLocalWorktrees();
  const worktree = await waitFor('live worktree', () => bob.space(id)?.worktrees.find((w) => w.isOnline));

  const initialAnnounce = await waitFor('initial buffered pty.state', () =>
    bob.ptyStates.find((s) => s.worktreeId === worktree.id && s.sessionId === claudeSession.sessionId && s.data !== undefined));
  assert.equal(initialAnnounce.active, true);
  assert.equal(initialAnnounce.agentType, 'claude');
  assert.match(initialAnnounce.data ?? '', /booted before party/);
  assert.match(initialAnnounce.data ?? '', /\[REDACTED_SECRET\]/);
  assert.ok(!(initialAnnounce.data ?? '').includes('sk-123456789012345678901234567890'));

  // Switch active agent terminal to codex, then switch back to claude with updated background buffer.
  activeSession = codexSession;
  alice.client.emitLocalPtyState(
    localWorktreeId,
    codexSession.sessionId,
    codexSession.agentType,
    true,
    null,
    codexSession.buffer,
  );
  const switchedToCodex = await waitFor('switch to codex', () =>
    bob.ptyStates.find((s) => s.sessionId === codexSession.sessionId && s.data === 'codex ready\n'));
  assert.equal(switchedToCodex.agentType, 'codex');

  claudeSession.buffer += 'background output while hidden\n';
  activeSession = claudeSession;
  alice.client.emitLocalPtyState(
    localWorktreeId,
    claudeSession.sessionId,
    claudeSession.agentType,
    true,
    null,
    claudeSession.buffer,
  );
  const switchedBack = await waitFor('switch back to claude', () =>
    bob.ptyStates.find((s) =>
      s.sessionId === claudeSession.sessionId && (s.data ?? '').includes('background output while hidden')));
  assert.equal(switchedBack.agentType, 'claude');

  // Reconnect after a relay restart restores the active terminal buffer without duplicating it.
  const statesBeforeRestart = bob.ptyStates.length;
  await relay.stop();
  await waitFor('both retrying', () =>
    alice.snapshot().connectionState === 'retrying' && bob.snapshot().connectionState === 'retrying');
  await relay.start();
  await waitFor('both reconnected', () => alice.connected() && bob.connected());

  const reannounced = await waitFor('reannounced pty.state after reconnect', () =>
    bob.ptyStates.slice(statesBeforeRestart).find((s) =>
      s.worktreeId === worktree.id && s.sessionId === claudeSession.sessionId && s.data !== undefined));
  assert.match(reannounced.data ?? '', /booted before party/);
  assert.match(reannounced.data ?? '', /background output while hidden/);
  assert.equal((reannounced.data ?? '').split('booted before party').length - 1, 1);

  bob.client.watchRemoteWorktree(worktree.id);
  const restoredHistory = await waitFor('restored history after reconnect', () =>
    bob.history.at(-1)?.worktreeId === worktree.id ? bob.history.at(-1) : undefined);
  assert.equal(restoredHistory.terminal?.sessionId, claudeSession.sessionId);
  assert.equal(restoredHistory.terminal?.data, reannounced.data);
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

async function requestRestart(t: TestContext, party: Awaited<ReturnType<typeof joinedParty>>, revision: string) {
  const { relay, alice, bob } = party;
  const supervisor = createConnection({ path: relay.updateSocket });
  t.after(() => { supervisor.destroy(); });
  let reply = '';
  let failure: Error | undefined;
  supervisor.on('error', (error) => { failure = error; });
  supervisor.on('data', (chunk) => { reply += chunk; });
  await once(supervisor, 'connect', { signal: AbortSignal.timeout(3_000) });
  supervisor.write(`${revision}\n`); // Keep the supervisor connected while the friends decide.

  const pending = await waitFor('restart notice on both desktops', () => {
    if (failure) throw failure;
    const notice = alice.restarts.at(-1);
    return notice?.revision === revision && bob.restarts.at(-1)?.revision === revision && notice;
  });
  assert.ok(pending.requestId);
  assert.ok(pending.expiresAt > Date.now());
  function checkPending(agreed: number) {
    if (failure) throw failure;
    assert.equal(reply, '', 'the supervisor must wait for explicit consent');
    for (const peer of [alice, bob]) {
      const latest = peer.restarts.at(-1)!;
      assert.deepEqual(latest, { ...pending, expiresAt: latest.expiresAt, phase: 'pending', agreed, total: 2 });
      assert.ok(latest.expiresAt > Date.now());
    }
  }
  checkPending(0);

  async function finish(phase: 'approved' | 'cancelled', peers = [alice, bob]) {
    await waitFor('supervisor decision', () => {
      if (failure) throw failure;
      return reply.includes('\n');
    });
    if (phase === 'cancelled') assert.equal(reply, 'deferred\n');
    if (phase === 'cancelled') supervisor.destroy();
    for (const peer of peers) {
      const result = await waitFor(`restart ${phase}`, () => peer.restarts.find((notice) =>
        notice.requestId === pending.requestId && notice.phase === phase));
      assert.equal(result.revision, revision);
      if (phase === 'approved') {
        assert.deepEqual([result.agreed, result.total], [2, 2]);
        const [, pid, deadline, requestId] = reply.trim().split(' ');
        assert.equal(pid, String(relay.pid()));
        assert.equal(requestId, result.requestId);
        assert.ok(Number(deadline) > Date.now());
      }
    }
  }
  return { requestId: pending.requestId, checkPending, finish };
}

test('relay restart requires unanimous votes and a matching updater confirmation before stopping', {
  skip: process.platform === 'win32',
}, async (t) => {
  const party = await joinedParty(t, true);
  const { relay, alice, bob, id } = party;
  const rejected = await requestRestart(t, party, 'a'.repeat(40));
  assert.match(bob.client.desktopUpdateBlocker()!, /голосования/);
  assert.ok(bob.client.voteRestart(rejected.requestId, false));
  await rejected.finish('cancelled');

  const activity = await requestRestart(t, party, 'e'.repeat(40));
  assert.ok(alice.client.voteRestart(activity.requestId, true));
  bob.client.sendPartyChat(id, 'still working');
  await activity.finish('cancelled');
  await waitFor('chat delivery despite cancelled vote', () => alice.chat[0]?.text === 'still working');

  const next = await requestRestart(t, party, 'b'.repeat(40));
  assert.notEqual(next.requestId, rejected.requestId);
  assert.ok(alice.client.voteRestart(next.requestId, true));
  assert.equal(alice.client.voteRestart(next.requestId, true), false);
  assert.equal(bob.client.voteRestart(rejected.requestId, true), false);
  assert.throws(() => alice.client.sendPartyChat(id, 'retain until restart'), /приостановлена/);
  await waitFor('only the first vote is counted', () =>
    [alice, bob].every((peer) => peer.restarts.at(-1)?.agreed === 1));
  next.checkPending(1);
  assert.ok(bob.client.voteRestart(next.requestId, true));
  await next.finish('approved');

  const late = relay.openSocket(bob.store);
  let admitted = false;
  let refused = false;
  late.addEventListener('message', ({ data }) => {
    if (JSON.parse(data).type === 'state.sync') admitted = true;
  });
  late.addEventListener('error', () => { refused = true; });
  late.addEventListener('close', () => { refused = true; });
  await waitFor('admission decision after approval', () => admitted || refused);
  assert.equal(admitted, false);
  assert.ok(alice.connected() && bob.connected());
  const commit = async (requestId: string) => {
    const child = spawn(process.execPath, [join(import.meta.dirname, '../../../ops/request-restart.mjs'),
      'b'.repeat(40), requestId], { env: { PARTYVIBE_UPDATE_SOCKET: relay.updateSocket }, stdio: 'ignore', timeout: 4000 });
    return (await once(child, 'exit'))[0];
  };
  assert.equal(await commit(rejected.requestId), 1);
  assert.ok(alice.connected() && bob.connected());
  const closed = relay.closed();
  assert.equal(await commit(next.requestId), 0);
  assert.deepEqual(await closed, [0, null]);
  await relay.start();
  await waitFor('reconnection after unanimous vote', () => alice.connected() && bob.connected() &&
    !alice.client.getRelayRestart() && !bob.client.getRelayRestart());
  assert.equal(alice.client.voteRestart(next.requestId, true), false);
  alice.client.sendPartyChat(id, 'back after update');
  await waitFor('chat unblocked after restart', () => bob.chat.at(-1)?.text === 'back after update');
  assert.deepEqual(bob.chat.map((item) => item.text), ['still working', 'back after update']);
});

test('active work postpones voting; a desktop can withdraw consent before the last vote', {
  skip: process.platform === 'win32',
}, async (t) => {
  const party = await sharedProject(t, 'party', true);
  const { relay, alice, bob, id, worktree, rootPath, current, target } = party;
  async function blocked(reason: string) {
    const socket = createConnection({ path: relay.updateSocket });
    try {
      socket.write(`${'a'.repeat(40)}\n`);
      const [response] = await once(socket, 'data', { signal: AbortSignal.timeout(3000) });
      assert.equal(response.toString(), 'deferred\n', reason);
      assert.deepEqual(alice.restarts, []);
      assert.deepEqual(bob.restarts, []);
    } finally {
      socket.destroy();
    }
  }
  const barrier = async (label: string) => {
    alice.client.sendPartyChat(id, label);
    await waitFor(label, () => bob.chat.at(-1)?.text === label);
  };
  assert.ok(alice.client.sendDraft(target, 'writing'));
  await barrier('draft shared');
  await blocked('active draft');
  assert.ok(alice.client.sendDraft(target, ''));
  const publish = alice.client.beginAgentRun(worktree.localId, rootPath, target.thread.agentType, target);
  publish({ type: 'status', state: 'thinking', ts: 1, id: 'busy' });
  await waitFor('agent active', () => current()?.agentStatus === 'thinking');
  await blocked('agent turn');
  publish({ type: 'status', state: 'idle', ts: 2, id: 'idle' });
  alice.client.voiceJoin(id);
  await barrier('joined voice');
  await blocked('call');
  alice.client.voiceLeave(id);
  alice.client.sendCanvasPinAdd(worktree.id, 'note', 0.4, 0.3, 'keep this');
  await barrier('pinned on board');
  await blocked('unsaved board');
  alice.client.sendCanvasPinDelete(worktree.id, 'note');
  await barrier('board cleared');
  bob.client.requestRemoteExec(worktree.id, 'test');
  const script = await waitFor('script request', () => alice.requests[0]);
  await blocked('remote approval');
  alice.client.respondRemoteExec(script.execId, false);
  await waitFor('decline', () => bob.decisions.length);

  const vote = await requestRestart(t, party, 'c'.repeat(40));
  assert.ok(alice.client.voteRestart(vote.requestId, true));
  await waitFor('first yes', () => bob.restarts.at(-1)?.agreed === 1);
  assert.ok(alice.client.voteRestart(vote.requestId, false));
  await vote.finish('cancelled');
  await barrier('chat unblocked after withdrawal');
});

for (const change of ['joins', 'disconnects']) {
  test(`relay restart is deferred when a socket ${change} during voting`, { skip: process.platform === 'win32' }, async (t) => {
    const party = await joinedParty(t, true);
    const { relay, alice, bob } = party;
    const vote = await requestRestart(t, party, 'c'.repeat(40));
    assert.ok(alice.client.voteRestart(vote.requestId, true));
    await waitFor('first consent', () => [alice, bob].every((peer) => peer.restarts.at(-1)?.agreed === 1));
    vote.checkPending(1);
    if (change === 'joins') {
      // A new connection changes the electorate even if the user is already online.
      await relay.connectSocket(bob.store);
      await vote.finish('cancelled');
    } else {
      alice.client.disconnectWs();
      await vote.finish('cancelled', [bob]);
    }
  });
}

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

test('SIGTERM flushes a pending assistant delta and reconnects without replaying drafts or resuming old runs', {
  skip: process.platform === 'win32',
}, async (t) => {
  const { relay, alice, bob, id, worktree, rootPath, target, current } = await sharedProject(t);
  const observer = await relay.connectSocket(bob.store);
  const sessions = [alice, bob].map((desktop) => ({
    desktop, userId: desktop.snapshot().user?.id, token: desktop.store.getState().party.token,
  }));
  const watched = () => current()?.isOnline && alice.space(id)?.worktrees.some((w) =>
    w.id === worktree.id && w.isOnline &&
    w.watchers.some((watcher) => watcher.id === bob.snapshot().user?.id && watcher.activity === 'chat'));
  bob.client.watchRemoteWorktree(worktree.id, 'chat');
  await waitFor('initial watch', () => watched() && bob.history[0]);

  const begin = () => alice.client.beginAgentRun(worktree.localId, rootPath, target.thread.agentType, target);
  const publish = begin();
  const draft = 'unsent during restart';
  assert.ok(alice.client.sendDraft(target, draft));
  const chunk = {
    type: 'assistant_text', id: 'first', ts: 1, messageId: 'reply', delta: 'pending on shutdown. ', done: false,
  } as const;
  publish(chunk);
  const live = await waitFor('live nonfinal delta', () => bob.agentMessages.find((m) => m.type === 'agent.event'));
  // No completion, status, chat or other save between the live token and SIGTERM.
  const before = relay.database();
  const closing = once(observer, 'close', { signal: AbortSignal.timeout(10_000) });
  const [exit, [close]] = await Promise.all([relay.stop(), closing]);
  const saved = relay.database();
  assert.deepEqual(bob.agentMessages[0], {
    type: 'agent.draft', worktreeId: worktree.id, thread: target.thread, text: draft,
  });
  assert.ok(live.event.runId);
  assert.deepEqual(live.event, { ...chunk, thread: target.thread, runId: live.event.runId });
  assert.ok(!before.includes(chunk.delta), 'the delta must still be queued when shutdown starts');
  assert.deepEqual({ exit, closeCode: close.code, flushed: saved.includes(chunk.delta) },
    { exit: [0, null], closeCode: 1012, flushed: true });
  assert.ok(!saved.includes(draft));

  await waitFor('both desktops retrying', () => sessions.every(({ desktop }) =>
    desktop.snapshot().connectionState === 'retrying'));
  await relay.start();
  const restored = await waitFor('automatic republish and rewatch', () =>
    alice.connected() && bob.connected() && watched() && bob.history[1]);
  for (const { desktop, userId, token } of sessions) {
    assert.ok(token && desktop.store.getState().party.token === token, 'saved authentication changed');
    assert.equal(desktop.snapshot().user?.id, userId);
    assert.equal(desktop.snapshot().activeSpaceId, id);
  }
  assert.equal(restored.worktreeId, worktree.id);
  assert.deepEqual(restored.events, [live.event]);
  assert.ok(!JSON.stringify([restored, bob.snapshot()]).includes(draft));

  // Exercise the old callback before starting a new run, which would itself revoke the old one.
  publish({ ...chunk, id: 'late', ts: 2, delta: 'stale output', done: true });
  const fresh = begin();
  fresh({ type: 'user_message', id: 'fresh', ts: 3, text: 'new run' });
  await waitFor('fresh run after restart', () => bob.agentMessages.some((m) =>
    m.type === 'agent.event' && m.event.id === 'fresh'));
  assert.deepEqual(bob.agentMessages.map((m) => m.type === 'agent.event' ? m.event.id : m.text),
    [draft, 'first', 'fresh']);
  assert.doesNotMatch(relay.database(), /stale output|unsent during restart/);
});

test('an online owner in another space does not make the cached worktree live', async (t) => {
  const { alice, bob, id, worktree, rootPath, target } = await sharedProject(t);
  const original = () => bob.space(id)?.worktrees.find((w) => w.id === worktree.id);
  alice.client.sharePort(worktree.localId, 3000);
  await waitFor('shared port', () => original()?.sharedPorts.length);
  const publish = alice.client.beginAgentRun(worktree.localId, rootPath, target.thread.agentType, target);
  publish({ type: 'status', id: 'busy', ts: Date.now(), state: 'thinking' });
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

test('desktop installation waits for shared ports, script approval and the process even after disconnect', async (t) => {
  const { alice, bob, worktree } = await sharedProject(t);
  assert.equal(alice.client.desktopUpdateBlocker(), undefined);
  alice.client.sharePort(worktree.localId, 3000);
  assert.match(alice.client.desktopUpdateBlocker()!, /портам/);
  alice.client.unsharePort(worktree.localId, 3000);
  assert.equal(alice.client.desktopUpdateBlocker(), undefined);

  bob.client.requestRemoteExec(worktree.id, 'test');
  const request = await waitFor('owner approval prompt', () => alice.requests[0]);
  assert.equal(request.worktreeId, worktree.id);
  assert.equal(request.localWorktreeId, worktree.localId);
  assert.equal(request.scriptName, 'test');
  assert.match(alice.client.desktopUpdateBlocker()!, /запросы запуска/);
  assert.equal(alice.client.respondRemoteExec(request.execId, true), true);
  alice.client.disconnectWs();
  assert.match(alice.client.desktopUpdateBlocker()!, /завершения.*скриптов/);
  await waitFor('test script to exit', () => !alice.client.desktopUpdateBlocker());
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
