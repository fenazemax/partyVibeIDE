import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REMOTE_TERMINAL_BUFFER_LIMIT } from '@partyvibe/shared';

const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    setItem: (key: string, value: string) => storage.set(key, value),
    getItem: (key: string) => storage.get(key) ?? null,
  },
});

const { useAdeStore } = await import('../src/renderer/src/store/adeStore.ts');

test('stores remote terminal snapshots, output chunks, exit state and clears', () => {
  const state = useAdeStore.getState();
  const worktreeId = 'wt:owner:space:project:/work';
  state.handlePartyEvent({
    type: 'pty.state',
    worktreeId,
    sessionId: 's1',
    agentType: 'claude',
    active: true,
    exitCode: null,
  });
  state.handlePartyEvent({
    type: 'pty.output', worktreeId, sessionId: 's1', data: 'hello ',
  });
  state.handlePartyEvent({
    type: 'pty.output', worktreeId, sessionId: 's1', data: 'world',
  });
  let terminal = useAdeStore.getState().remoteTerminalByWorktree[worktreeId];
  assert.equal(terminal?.data, 'hello world');
  assert.equal(terminal?.active, true);
  assert.equal(terminal?.agentType, 'claude');

  // Output larger than the buffer stays bounded and keeps the tail.
  useAdeStore.getState().handlePartyEvent({
    type: 'pty.output',
    worktreeId,
    sessionId: 's1',
    data: 'x'.repeat(REMOTE_TERMINAL_BUFFER_LIMIT + 10) + 'END',
  });
  terminal = useAdeStore.getState().remoteTerminalByWorktree[worktreeId];
  assert.equal(terminal?.data.length, REMOTE_TERMINAL_BUFFER_LIMIT);
  assert.ok(terminal?.data.endsWith('END'));

  // A stale exit from an older session is ignored; the active session exits cleanly.
  useAdeStore.getState().handlePartyEvent({
    type: 'pty.state', worktreeId, sessionId: 'old', active: false, exitCode: 1,
  });
  assert.equal(useAdeStore.getState().remoteTerminalByWorktree[worktreeId]?.active, true);
  useAdeStore.getState().handlePartyEvent({
    type: 'pty.state', worktreeId, sessionId: 's1', active: false, exitCode: 0,
  });
  terminal = useAdeStore.getState().remoteTerminalByWorktree[worktreeId];
  assert.equal(terminal?.active, false);
  assert.equal(terminal?.exitCode, 0);
  assert.equal(terminal?.data.length, REMOTE_TERMINAL_BUFFER_LIMIT);

  // A new session starts from a clean buffer.
  useAdeStore.getState().handlePartyEvent({
    type: 'pty.state', worktreeId, sessionId: 's2', agentType: 'agy', active: true, exitCode: null,
  });
  terminal = useAdeStore.getState().remoteTerminalByWorktree[worktreeId];
  assert.equal(terminal?.sessionId, 's2');
  assert.equal(terminal?.data, '');
  assert.equal(terminal?.agentType, 'agy');

  // Re-announcing the same session with a snapshot replaces the buffer without duplicating it.
  useAdeStore.getState().handlePartyEvent({
    type: 'pty.state',
    worktreeId,
    sessionId: 's2',
    agentType: 'agy',
    active: true,
    exitCode: null,
    data: 'agy-line-1\n',
  });
  terminal = useAdeStore.getState().remoteTerminalByWorktree[worktreeId];
  assert.equal(terminal?.sessionId, 's2');
  assert.equal(terminal?.data, 'agy-line-1\n');

  useAdeStore.getState().handlePartyEvent({
    type: 'pty.state',
    worktreeId,
    sessionId: 's2',
    agentType: 'agy',
    active: true,
    exitCode: null,
    data: 'agy-line-1\nagy-line-2\n',
  });
  terminal = useAdeStore.getState().remoteTerminalByWorktree[worktreeId];
  assert.equal(terminal?.data, 'agy-line-1\nagy-line-2\n');

  // Switching back to another live agent terminal replaces the screen with its snapshot.
  useAdeStore.getState().handlePartyEvent({
    type: 'pty.state',
    worktreeId,
    sessionId: 's1',
    agentType: 'claude',
    active: true,
    exitCode: null,
    data: 'claude-bg-output\n',
  });
  terminal = useAdeStore.getState().remoteTerminalByWorktree[worktreeId];
  assert.equal(terminal?.sessionId, 's1');
  assert.equal(terminal?.agentType, 'claude');
  assert.equal(terminal?.active, true);
  assert.equal(terminal?.data, 'claude-bg-output\n');

  // Snapshot data larger than the buffer limit keeps the tail.
  useAdeStore.getState().handlePartyEvent({
    type: 'pty.state',
    worktreeId,
    sessionId: 's1',
    agentType: 'claude',
    active: true,
    exitCode: null,
    data: 'y'.repeat(REMOTE_TERMINAL_BUFFER_LIMIT + 5) + 'TAIL',
  });
  terminal = useAdeStore.getState().remoteTerminalByWorktree[worktreeId];
  assert.equal(terminal?.data.length, REMOTE_TERMINAL_BUFFER_LIMIT);
  assert.ok(terminal?.data.endsWith('TAIL'));

  // History replaces or clears the buffered terminal.
  useAdeStore.getState().handlePartyEvent({
    type: 'worktree.history',
    worktreeId,
    events: [],
    comments: [],
    strokes: [],
    pins: [],
    terminal: { sessionId: 's3', agentType: 'codex', active: true, exitCode: null, data: 'late' },
  });
  assert.equal(useAdeStore.getState().remoteTerminalByWorktree[worktreeId]?.data, 'late');
  useAdeStore.getState().handlePartyEvent({ type: 'pty.clear', worktreeId });
  assert.equal(useAdeStore.getState().remoteTerminalByWorktree[worktreeId], undefined);
});
