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
  assert.deepEqual(Object.keys(saved.chatEventsBySession), [second], 'OpenCode manages its own transcripts');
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
