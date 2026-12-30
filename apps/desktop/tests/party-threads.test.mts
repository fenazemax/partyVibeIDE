import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupEventsIntoTurns } from '../src/renderer/src/components/AgentTurnBlock.tsx';
import type { PartySessionSnapshot, PartyThread, RemoteWorktree, WorktreeInfo } from '@partyvibe/shared';
import { legacyThread, linkedPeers, overlappingFiles, remoteProjectKey, sensitivePrompt, threadEvents, threadList } from '../src/renderer/src/store/threads.ts';

const storage = new Map<string, string>();
const historyRequests: string[] = [];
const sent: Array<{ chatId: string; share?: { thread: PartyThread } }> = [];
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
} });
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  partyvibe: {
    runAgentPrompt: async (opts: typeof sent[number]) => { sent.push(opts); return { ok: true }; },
    partyWatchWorktree: async () => {},
    partyRefreshThreadHistory: async (id: string) => { historyRequests.push(id); },
    watchWorktree: async () => {},
    getDiffSummary: async () => [],
    getFileTree: async () => [],
  },
} });
const { useAdeStore, currentThreadTarget } = await import('../src/renderer/src/store/adeStore.ts');
const state = useAdeStore.getState;
const wt: WorktreeInfo = {
  id: 'project:/local/secret-path', projectId: 'project', path: '/local/secret-path',
  name: 'local', branch: 'feature', head: '12345678', isMain: true, visibility: 'party',
};
const remote: RemoteWorktree = {
  id: 'remote', localId: 'other', ownerId: 'friend', visibility: 'party', isOnline: true, diffSummary: [],
  spaceId: 'room', projectName: 'remote project', name: 'remote', branch: 'feature',
  ownerHandle: 'friend#0002', ownerColor: '#888888', agentStatus: 'idle', watchers: [], lastSeenAt: 1,
  sharedPorts: [], whitelistedScripts: [],
};
const own = { ...remote, id: 'published', ownerId: 'self', localId: wt.id };
const party: PartySessionSnapshot = {
  connected: true, serverUrl: 'https://example.invalid', activeSpaceId: 'room', supportsDrafts: true,
  supportsThreadHistory: true,
  friends: [], incomingRequests: [], outgoingRequests: [],
  user: { id: 'self', username: 'local', tag: '0001', handle: 'local#0001', avatarColor: '#888888', online: true },
  spaces: [{ id: 'room', name: 'Room', inviteCode: 'test', ownerId: 'self',
    members: [], worktrees: [own, remote], chatMessages: [] }],
};

test('late answers in the same thread stay with their run even when IDs repeat', () => {
  const prompt = { type: 'user_message', id: '1', ts: 1, text: 'one', runId: 'a' } as const;
  const answer = { type: 'assistant_text', id: '2', messageId: 'm', ts: 3, delta: 'first', runId: 'a' } as const;
  const turns = groupEventsIntoTurns([
    prompt, { ...prompt, text: 'two', runId: 'b' }, { ...answer, runId: 'b', delta: 'second' }, answer,
  ]);
  assert.notEqual(turns[0]?.id, turns[1]?.id);
  assert.deepEqual(turns.map((turn) => turn.assistantTexts.map((event) => event.delta)), [['first'], ['second']]);
});

test('legacy prompts can take over active following, and a draft temporarily takes priority', () => {
  const thread = { id: 'named', agentType: 'claude' } as const;
  const published = { ...remote, threads: [thread] };
  const prompt = { type: 'user_message', id: 'old', ts: 1, text: 'old' } as const;
  const mixed = [{ ...prompt, thread }, { ...prompt, ts: 2, id: 'new', text: 'new' }];
  assert.equal(threadList(published, mixed)[0]?.id, legacyThread);
  assert.equal(threadList(published, mixed, { thread, text: 'typing' })[0]?.id, thread.id);
});

test('a background pin replaces stale fragments with bounded relay history after reconnect', () => {
  useAdeStore.setState({ party, activeRemoteWorktree: null });
  state().pinThread({ worktreeId: remote.id, threadId: 'named' });
  const event = { type: 'assistant_text', messageId: 'm', delta: 'partial', ts: 1, id: '1',
    thread: { id: 'named', agentType: 'claude' } } as const;
  state().handlePartyEvent({ type: 'agent.event', worktreeId: remote.id, event });
  state().setPartySnapshot({ ...party, connected: false });
  state().setPartySnapshot(party);
  assert.deepEqual(historyRequests, [remote.id]);
  assert.deepEqual(state().chatEventsByWorktree, {});
  const events = [{ ...event, delta: 'complete answer' }];
  state().handlePartyEvent({ type: 'agent.history', worktreeId: remote.id, events });
  assert.deepEqual(state().chatEventsByWorktree.remote, events);
  state().pinThread(null);
  state().handlePartyEvent({ type: 'agent.history', worktreeId: remote.id, events: [] });
  assert.deepEqual(state().chatEventsByWorktree.remote, events);
  useAdeStore.setState({ chatEventsByWorktree: {} });
});

test('a heartbeat refreshes the draft expiry; switching rooms cancels it and clears the pin', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  useAdeStore.setState({ party });
  const message = { type: 'agent.draft', worktreeId: remote.id, thread: { id: 'live', agentType: 'codex' }, text: 'hello' } as const;
  state().handlePartyEvent(message);
  t.mock.timers.tick(5000);
  state().handlePartyEvent(message);
  t.mock.timers.tick(11_999);
  assert.equal(state().draftsByWorktree.remote?.text, message.text);
  t.mock.timers.tick(1);
  assert.deepEqual(state().draftsByWorktree, {});
  state().handlePartyEvent(message);
  state().pinThread({ worktreeId: remote.id, threadId: message.thread.id });
  const version = state().audienceVersion;
  state().setPartySnapshot({ ...party, activeSpaceId: 'another' });
  state().handlePartyEvent(message);
  assert.ok(state().audienceVersion > version);
  assert.equal(state().pinnedThread, null);
  assert.deepEqual(state().draftsByWorktree, {});
});

test('only explicitly linked projects warn about same-file edits, scoped to owner, account, relay and room', () => {
  const files = ['common.ts', 'private.env', 'other.ts'].map((path) => ({
    path, status: 'M' as const, isSecret: path === 'private.env', additions: 1, deletions: 0,
  }));
  const colleague = { ...remote, spaceId: 'room', projectKey: 'a', diffSummary: files, ownerHandle: 'alex', branch: 'feature' };
  const snapshot = { ...party, spaces: [{ ...party.spaces[0]!, worktrees: [
    colleague, { ...colleague, id: 'wrong-owner', ownerId: 'another' },
    { ...colleague, id: 'same-name', projectKey: 'b' },
  ] }] };
  const links = { [remoteProjectKey(snapshot, colleague)]: 'local' };
  assert.deepEqual(linkedPeers(snapshot, {}, 'local'), []);
  assert.deepEqual(linkedPeers(snapshot, links, 'local'), [colleague]);
  assert.deepEqual(linkedPeers({ ...snapshot, serverUrl: 'https://other.invalid' }, links, 'local'), []);
  assert.deepEqual(linkedPeers({ ...snapshot, user: { ...snapshot.user!, id: 'another' } }, links, 'local'), []);
  assert.deepEqual(linkedPeers({ ...snapshot, activeSpaceId: 'another' }, links, 'local'), []);
  assert.deepEqual([...overlappingFiles(files.slice(0, 2), [colleague])], [['common.ts', ['alex · feature']]]);
  assert.equal(overlappingFiles(files, [{ ...colleague, isOnline: false }]).size, 0);
});

test('only public chats can publish; local paths and native session IDs stay out of thread IDs', async () => {
  useAdeStore.setState({ party });
  state().setSelectedAgent('opencode');
  await state().selectWorktree(wt);
  const one = currentThreadTarget(state())!;
  assert.equal(one.worktreeId, own.id);
  assert.match(one.thread.id, /^opencode_[a-f0-9-]+$/);
  assert.equal(JSON.stringify(one).includes(wt.path), false);
  await state().sendPrompt('first message');
  await state().sendPrompt('private turn', true);
  assert.deepEqual(sent[0]?.share, one);
  assert.equal(sent[1]?.share, undefined);
  await state().createChatSession(wt);
  assert.notEqual(currentThreadTarget(state())?.thread.id, one.thread.id);
  state().attachOpenCodeChat(wt, 'sess_import', 'Imported');
  assert.equal(currentThreadTarget(state()), undefined);
  await state().sendPrompt('private session');
  assert.equal(sent[2]?.share, undefined);
  state().setChatPrivate(wt, 'sess_import', false);
  assert.ok(currentThreadTarget(state()));
  for (const visibility of ['diff_only', 'private'] as const) {
    useAdeStore.setState({ activeWorktree: { ...wt, visibility } });
    assert.equal(currentThreadTarget(state()), undefined);
  }
  assert.equal(sensitivePrompt('help me write tests'), false);
  assert.equal(sensitivePrompt('Bearer abcd'), true);
  assert.equal(sensitivePrompt('ghp_short'), true);
  assert.equal(sensitivePrompt('password=example'), true);
});

test('drafts are ephemeral, scoped, and separate from chat history even when switching threads', () => {
  useAdeStore.setState({ party, activeWorktree: null, activeRemoteWorktree: null });
  const a: PartyThread = { id: 'one', agentType: 'opencode' };
  const b: PartyThread = { id: 'two', agentType: 'codex' };
  const receive = state().handlePartyEvent;
  const draft = { type: 'agent.draft', worktreeId: remote.id, thread: a, text: 'never store this text' } as const;
  receive({ ...draft, worktreeId: 'not-in-space' });
  assert.deepEqual(state().draftsByWorktree, {});
  receive(draft);
  receive({ ...draft, thread: b, text: '' });
  assert.equal(state().draftsByWorktree.remote?.text, draft.text);
  assert.equal(state().chatEventsByWorktree.remote, undefined);
  assert.equal(threadList(remote, [], state().draftsByWorktree.remote)[0]?.id, a.id);
  assert.doesNotMatch([...storage.values()].join(), /never store this text/);
  const event = { type: 'agent.event', worktreeId: remote.id } as const;
  receive({ ...event, event: { id: '1', ts: 1, type: 'user_message', text: 'sent text', thread: a } });
  assert.equal(state().draftsByWorktree.remote, undefined);
  for (const [thread, runId, delta] of [[a, 'a', 'hello'], [b, 'b', 'other'], [a, 'a', '!'], [a, 'c', 'next']] as const) {
    receive({ ...event, event: {
      type: 'assistant_text', messageId: 'reused', id: delta, ts: 2, delta, thread, runId,
    } });
  }
  const messages = state().chatEventsByWorktree.remote!;
  assert.deepEqual(threadEvents(messages, a.id).map((e) => e.type === 'assistant_text' ? e.delta : e.type),
    ['user_message', 'hello!', 'next']);
  assert.equal(threadEvents(messages, b.id).length, 1);
  state().pinThread({ worktreeId: remote.id, threadId: b.id });
  assert.equal(state().sidebarSection, 'chat');
  assert.equal(state().rightTab, 'diff');
  receive(draft);
  state().setPartySnapshot({ ...party, connected: false });
  assert.deepEqual(state().draftsByWorktree, {});
  state().setPartySnapshot(party);
  receive(draft);
  state().setPartySnapshot({ ...party, spaces: [
    { ...party.spaces[0]!, worktrees: [{ ...remote, visibility: 'diff_only' }] },
  ] });
  receive(draft);
  assert.equal(state().pinnedThread, null);
  assert.deepEqual(state().draftsByWorktree, {});
  assert.deepEqual(state().chatEventsByWorktree, {});
});
