import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentEvent, WorktreeInfo } from '@partyvibe/shared';
import { AgentSessionManager } from '../src/daemon/agent-manager.ts';

const wt: WorktreeInfo = {
  id: 'project:/work/main', projectId: 'project', path: '/work/main',
  name: 'main', branch: 'main', head: 'abc123', isMain: true, visibility: 'private',
};

test('switching chats keeps the editor and routes late native, CLI and spectator events independently', async () => {
  const storage = new Map<string, string>();
  const requests: string[] = [];
  const resets: string[] = [];
  let watches = 0;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    setItem: (key: string, value: string) => storage.set(key, value),
    getItem: (key: string) => storage.get(key) ?? null,
  } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    confirm: () => false,
    partyvibe: {
      partyWatchWorktree: async () => {},
      watchWorktree: async () => { watches++; },
      getDiffSummary: async () => [],
      getFileTree: async () => [],
      runAgentPrompt: async ({ chatId }: { chatId: string }) => {
        requests.push(chatId);
        return { ok: true };
      },
      newOpenCodeSession: async (id: string) => { resets.push(id); },
    },
  } });
  const { useAdeStore, chatKey } = await import('../src/renderer/src/store/adeStore.ts');
  const state = useAdeStore.getState;
  useAdeStore.setState({
    setToast: () => {},
    agents: (['opencode', 'agy'] as const).map((type) => ({ type, label: type, command: type, available: true })),
  });
  state().setSelectedAgent('opencode');
  await state().selectWorktree(wt);
  const first = state().activeSessionIdByWorktree[wt.id]!;
  assert.equal(first, wt.id, 'retain pre-upgrade OpenCode history');
  await state().sendPrompt('one');
  const push = state().pushAgentEvent;
  push(wt.id, { type: 'status', id: 'start', ts: 1, state: 'thinking' }, first, 'opencode');
  push(wt.id, { type: 'user_message', id: 'm1', ts: 2, text: 'one' }, first, 'opencode');
  useAdeStore.setState({ openFilePath: 'notes', openFileContent: 'draft', openFileDirty: true });
  await state().createChatSession(wt);
  const second = state().activeSessionIdByWorktree[wt.id]!;
  assert.notEqual(first, second);
  state().deleteChatSession(wt.id, first);
  assert.deepEqual(resets, [], 'cannot remove a running chat');
  push(wt.id, { type: 'assistant_text', messageId: 'a', id: 'a1', ts: 3, delta: 'first' }, first, 'opencode');
  push(wt.id, { type: 'assistant_text', messageId: 'a', id: 'a2', ts: 4, delta: ' reply', done: true }, first, 'opencode');
  push(wt.id, { type: 'status', id: 'done', ts: 5, state: 'idle' }, first, 'opencode');
  assert.equal(state().chatEventsBySession[chatKey(second, 'opencode')], undefined);
  const answer = state().chatEventsBySession[chatKey(first, 'opencode')]![1];
  assert.equal(answer?.type === 'assistant_text' && answer.delta, 'first reply');
  state().setSelectedAgent('agy');
  await state().sendPrompt('two');
  assert.deepEqual(requests, [first, second]);
  push(wt.id, { type: 'user_message', id: 'm2', ts: 6, text: 'two' }, second, 'agy');
  await state().selectChatSession(wt, first);
  push(wt.id, { type: 'assistant_text', messageId: 'b', id: 'b1', ts: 7, delta: 'CLI reply', done: true }, second, 'agy');
  push('remote', { type: 'user_message', id: 'r', ts: 8, text: 'spectating' });
  assert.equal(state().selectedAgent, 'opencode');
  assert.equal(state().chatEventsByWorktree.remote?.length, 1);
  assert.equal(state().chatEventsBySession[second]?.length, 2);
  assert.equal(watches, 1);
  assert.equal(state().openFileDirty, true);
  assert.equal(state().openFileContent, 'draft');
  await state().createChatSession({ ...wt, id: 'other', path: '/work/other' });
  assert.equal(state().sessionsByWorktree.other, undefined, 'declining to discard edits cancels the switch');
  const saved = JSON.parse(storage.get('partyvibe:chatSessions:v1')!);
  assert.equal(saved.activeSessionIdByWorktree[wt.id], first);
  assert.deepEqual(
    Object.keys(saved.chatEventsBySession).sort(),
    [first, second].sort(),
    'unified session history is keyed by sessionId regardless of provider',
  );
  state().deleteChatSession(wt.id, first);
  assert.deepEqual(resets, [first]);
  assert.equal(state().activeSessionIdByWorktree[wt.id], second);
  assert.equal(state().selectedAgent, 'agy');
  assert.equal(state().chatEventsBySession[chatKey(first, 'opencode')], undefined);

  useAdeStore.setState({ openFileDirty: false });
  const other = { ...wt, id: 'other', path: '/work/other' };
  await state().selectWorktree(other);
  state().setSelectedAgent('opencode');
  push(other.id, { type: 'user_message', id: 'm3', ts: 9, text: 'three' }, other.id, 'opencode');
  state().setCenterMode('tui');
  await state().selectWorktree(wt);
  assert.equal(state().centerMode, 'chat', 'switching worktree restores that worktree’s own mode');
  assert.equal(state().selectedAgent, 'agy');
  await state().selectWorktree(other);
  assert.equal(state().centerMode, 'tui', 'switching back restores the other worktree’s TUI mode');
  state().setSelectedAgent('pty');
  assert.equal(state().centerMode, 'tui', 'late shell discovery cannot replace a private pane');
  state().setCenterMode('chat');
  assert.equal(state().selectedAgent, 'opencode', 'returning to chat restores the worktree’s own agent');
  assert.equal(state().activeSessionIdByWorktree.other, other.id);
});

test('#224: composer keeps the full provider-prefixed model id when sending to OpenCode', async (t) => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const calls: Array<{ model?: string; agentType?: string }> = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      confirm: () => false,
      partyvibe: {
        runAgentPrompt: async (payload: { model?: string; agentType?: string }) => {
          calls.push(payload);
          return { ok: true };
        },
      },
    },
  });
  t.after(() => {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow });
  });

  const { useAdeStore } = await import('../src/renderer/src/store/adeStore.ts');
  const issueWt = { ...wt, id: 'project:/work/issue-224', path: '/work/issue-224' };
  useAdeStore.setState({
    activeWorktree: issueWt,
    activeSessionIdByWorktree: { [issueWt.id]: 'chat-224' },
    chatEventsBySession: {},
    sessionsByWorktree: {},
    worktreePrefsById: {},
    agentStatusBySession: {},
    agentStatusByWorktree: {},
    runningChatByWorktree: {},
    selectedAgent: 'opencode',
    selectedModel: 'opencode-go/deepseek-v4.1-flash',
    selectedEffort: '',
    busySendMode: 'queue',
    promptQueueByChat: {},
    party: null,
    relayRestart: null,
    audienceVersion: 0,
    setToast: () => {},
  });

  await useAdeStore.getState().sendPrompt('ping');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.agentType, 'opencode');
  assert.equal(calls[0]?.model, 'opencode-go/deepseek-v4.1-flash');
  assert.equal(useAdeStore.getState().selectedModel, 'opencode-go/deepseek-v4.1-flash');
});

test('a stopped CLI prompt cannot launch after its local prepare hook finishes', {
  skip: process.platform === 'win32',
}, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-prepare-'));
  const previous = process.env.PARTYVIBE_AGENT_CONFIG;
  const manager = new AgentSessionManager();
  t.after(() => {
    manager.stopAll();
    if (previous === undefined) delete process.env.PARTYVIBE_AGENT_CONFIG;
    else process.env.PARTYVIBE_AGENT_CONFIG = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const config = join(dir, 'agents.local.json');
  writeFileSync(config, JSON.stringify({ agents: { agy: { prepare: 'exit 0', command: '/bin/echo' } } }));
  process.env.PARTYVIBE_AGENT_CONFIG = config;
  const events: AgentEvent[] = [];
  const pending = manager.runPrompt(wt.id, dir, 'agy', 'cancelled', (_, event) => events.push(event));
  assert.equal(manager.stop(wt.id), true);
  assert.equal(await pending, false);
  assert.equal(manager.stop(wt.id), false);
  assert.deepEqual(events.map((event) => event.type), ['status']);
});

test('sessions in the same worktree isolate agentType, model, per-session status, and unified history (#137)', async (t) => {
  const storage = new Map<string, string>();
  const prevStorage = globalThis.localStorage;
  const prevWindow = (globalThis as { window?: unknown }).window;
  let resolvePendingUpsert: (() => void) | null = null;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      partyvibe: {
        partyWatchWorktree: async () => {},
        watchWorktree: async () => {},
        getDiffSummary: async () => [],
        getFileTree: async () => [],
        listFiles: async () => [],
        openCodeHistory: async () => [],
        newOpenCodeSession: async () => {},
        upsertSession: () =>
          new Promise<void>((resolve) => {
            resolvePendingUpsert = resolve;
          }),
        updateSession: async () => null,
        deleteSession: async () => ({ ok: true }),
      },
    },
  });
  t.after(() => {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevStorage });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow });
  });

  const { useAdeStore, chatKey } = await import('../src/renderer/src/store/adeStore.ts');
  const isoWt = { ...wt, id: 'project:/work/iso-137', path: '/work/iso-137' };
  useAdeStore.setState({
    agents: [
      { type: 'agy', name: 'Antigravity', command: 'agy', installed: true },
      { type: 'opencode', name: 'OpenCode', command: 'opencode', installed: true },
    ],
    activeWorktree: null,
    sessionsByWorktree: {},
    activeSessionIdByWorktree: {},
    chatEventsBySession: {},
    agentStatusByWorktree: {},
    agentStatusBySession: {},
    runningChatByWorktree: {},
    defaultAgent: 'agy',
    selectedAgent: 'agy',
    selectedModel: 'gemini-neon',
  });

  // 1. Create Session 1 with agy / gemini-neon and add messages
  await useAdeStore.getState().selectWorktree(isoWt);
  const s1 = useAdeStore.getState().activeSessionIdByWorktree[isoWt.id]!;
  useAdeStore.getState().setSelectedAgent('agy');
  useAdeStore.getState().setSelectedModel('gemini-neon');
  useAdeStore.getState().pushAgentEvent(
    isoWt.id,
    { id: 'u1', ts: 1, type: 'user_message', text: 'Привет Neon' },
    s1,
    'agy',
  );
  // Session 1 starts running
  useAdeStore.getState().pushAgentEvent(
    isoWt.id,
    { id: 'st1', ts: 2, type: 'status', state: 'thinking' },
    s1,
    'agy',
  );
  assert.equal(useAdeStore.getState().agentStatusBySession[s1], 'thinking');
  assert.equal(useAdeStore.getState().agentStatusByWorktree[isoWt.id], 'thinking');

  // 2. Create Session 2 in PTY with OpenCode; a racing sessions:changed must NOT wipe pending Session 2
  await useAdeStore.getState().createChatSession(isoWt, 'pty');
  const s2 = useAdeStore.getState().activeSessionIdByWorktree[isoWt.id]!;
  assert.notEqual(s2, s1);
  useAdeStore.getState().applySessionsChanged({
    worktreeId: isoWt.id,
    sessions: [
      {
        id: s1,
        worktreeId: isoWt.id,
        mode: 'chat',
        title: 'Привет Neon',
        agentType: 'agy',
        model: 'gemini-neon',
        threadId: 't1',
        handoffGroupId: s1,
        createdAt: 1,
        updatedAt: 2,
      },
    ],
  });
  assert.equal(
    useAdeStore.getState().sessionsByWorktree[isoWt.id]?.some((s) => s.id === s2),
    true,
    'pending newly-created session must not be wiped by concurrent sessions:changed',
  );
  resolvePendingUpsert?.();

  // Session 2 is idle even while Session 1 is thinking
  assert.equal(useAdeStore.getState().agentStatusBySession[s2], undefined);
  assert.equal(useAdeStore.getState().agentStatusByWorktree[isoWt.id], 'thinking');

  // Changing Session 2 to opencode + custom model does NOT mutate Session 1
  useAdeStore.getState().setSelectedAgent('opencode');
  useAdeStore.getState().setSelectedModel('opencode-go/deepseek-v4.1-flash');
  await useAdeStore.getState().selectChatSession(isoWt, s1);
  assert.equal(useAdeStore.getState().selectedAgent, 'agy');
  assert.equal(useAdeStore.getState().selectedModel, 'gemini-neon');
  assert.equal(useAdeStore.getState().centerMode, 'chat');
  assert.equal(useAdeStore.getState().chatEventsBySession[chatKey(s1, 'agy')]?.length, 1);

  // Switching provider inside Session 1 keeps its unified history intact
  useAdeStore.getState().setSelectedAgent('opencode');
  assert.equal(useAdeStore.getState().chatEventsBySession[chatKey(s1, 'opencode')]?.length, 1);

  // Late terminal status from a superseded run (e.g. after steer) must NOT flip active turn to idle (#139)
  useAdeStore.getState().pushAgentEvent(
    isoWt.id,
    { id: 'r1-start', ts: 10, type: 'status', state: 'thinking', runId: 'run-1' },
    s1,
    'agy',
  );
  useAdeStore.getState().pushAgentEvent(
    isoWt.id,
    { id: 'r2-start', ts: 11, type: 'status', state: 'thinking', runId: 'run-2' },
    s1,
    'agy',
  );
  // Stale idle from run-1 arrives after run-2 has started
  useAdeStore.getState().pushAgentEvent(
    isoWt.id,
    { id: 'r1-idle', ts: 12, type: 'status', state: 'idle', runId: 'run-1' },
    s1,
    'agy',
  );
  assert.equal(
    useAdeStore.getState().agentStatusBySession[s1],
    'thinking',
    'late idle from superseded run-1 must not mark active run-2 as idle',
  );
  // Terminal idle from active run-2 DOES transition back to idle
  useAdeStore.getState().pushAgentEvent(
    isoWt.id,
    { id: 'r2-idle', ts: 13, type: 'status', state: 'idle', runId: 'run-2' },
    s1,
    'agy',
  );
  assert.equal(useAdeStore.getState().agentStatusBySession[s1], 'idle');
});
