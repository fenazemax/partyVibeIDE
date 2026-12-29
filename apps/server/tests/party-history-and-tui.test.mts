import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CACHED_EVENT_LIMIT, PartyServerStore } from '../src/store.js';
import { parseClientMessage } from '../src/messages.js';

test('PartyServerStore.recordAgentEvent compacts thinking/tool_call/status and preserves dialog messages under eviction (#111)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pv-srv-111-'));
  try {
    const store = new PartyServerStore(dir);
    const { user } = store.loginOrRegister('alice', 'secret123');
    const space = store.createSpace(user.id, 'dev-room');
    const conn = {};
    store.publishWorktrees(
      user.id,
      space.id,
      [
        {
          localId: 'p1:/wt',
          projectName: 'demo',
          name: 'wt',
          branch: 'main',
          visibility: 'party',
          agentStatus: 'idle',
          agentType: 'claude',
          diffSummary: [],
          sharedPorts: [],
          whitelistedScripts: [],
        },
      ],
      conn,
    );

    const thread = { id: 'claude_t1', agentType: 'claude' as const };
    // Initial conversation turn (must survive heavy tool/thinking burst).
    store.recordAgentEvent(user.id, space.id, 'p1:/wt', {
      id: 'u-first',
      ts: 1000,
      type: 'user_message',
      text: 'Первое сообщение диалога',
      thread,
      runId: 'run-1',
    });
    store.recordAgentEvent(user.id, space.id, 'p1:/wt', {
      id: 'a-first',
      ts: 1001,
      type: 'assistant_text',
      messageId: 'm-first',
      delta: 'Первый ответ агента',
      done: true,
      thread,
      runId: 'run-1',
    });

    // Stream 150 thinking chunks for the same messageId -> must coalesce into 1 event.
    for (let i = 0; i < 150; i++) {
      store.recordAgentEvent(user.id, space.id, 'p1:/wt', {
        id: `th-${i}`,
        ts: 2000 + i,
        type: 'thinking',
        messageId: 'm-think',
        delta: 'a',
        thread,
        runId: 'run-2',
      });
    }
    // Emit repeated updates for the same tool_call -> must update in-place.
    store.recordAgentEvent(user.id, space.id, 'p1:/wt', {
      id: 'tc-1',
      ts: 3000,
      type: 'tool_call',
      callId: 'call-1',
      name: 'bash',
      inputSummary: 'pnpm test',
      status: 'running',
      thread,
      runId: 'run-2',
    });
    store.recordAgentEvent(user.id, space.id, 'p1:/wt', {
      id: 'tc-2',
      ts: 3001,
      type: 'tool_call',
      callId: 'call-1',
      name: 'bash',
      inputSummary: '',
      status: 'done',
      thread,
      runId: 'run-2',
    });
    // Emit repeated status updates for same run -> deduplicated.
    for (let i = 0; i < 20; i++) {
      store.recordAgentEvent(user.id, space.id, 'p1:/wt', {
        id: `st-${i}`,
        ts: 3100 + i,
        type: 'status',
        state: i % 2 === 0 ? 'thinking' : 'tool_running',
        thread,
        runId: 'run-2',
      });
    }

    const wt = store.findPublication(user.id, space.id, 'p1:/wt')!;
    const thinkingEvents = wt.cachedEvents.filter((e) => e.type === 'thinking');
    assert.equal(thinkingEvents.length, 1);
    if (thinkingEvents[0]?.type === 'thinking') {
      assert.equal(thinkingEvents[0].delta.length, 150);
    }
    const toolCalls = wt.cachedEvents.filter((e) => e.type === 'tool_call');
    assert.equal(toolCalls.length, 1);
    if (toolCalls[0]?.type === 'tool_call') {
      assert.equal(toolCalls[0].status, 'done');
      assert.equal(toolCalls[0].inputSummary, 'pnpm test');
    }
    const statusEvents = wt.cachedEvents.filter((e) => e.type === 'status');
    assert.equal(statusEvents.length, 1);

    // Now push > CACHED_EVENT_LIMIT tool_result events and verify initial user_message & assistant_text survive!
    for (let i = 0; i < CACHED_EVENT_LIMIT + 50; i++) {
      store.recordAgentEvent(user.id, space.id, 'p1:/wt', {
        id: `tr-${i}`,
        ts: 4000 + i,
        type: 'tool_result',
        callId: `call-x-${i}`,
        outputSnippet: 'ok',
        exitCode: 0,
        thread,
        runId: 'run-3',
      });
    }
    assert.equal(wt.cachedEvents.length, CACHED_EVENT_LIMIT);
    assert.ok(wt.cachedEvents.some((e) => e.type === 'user_message' && e.id === 'u-first'));
    assert.ok(wt.cachedEvents.some((e) => e.type === 'assistant_text' && e.messageId === 'm-first'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('PartyServerStore tracks lastActivityByMode across chat/tui/pty and parseClientMessage accepts channel (#112)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pv-srv-112-'));
  try {
    const store = new PartyServerStore(dir);
    const { user } = store.loginOrRegister('bob', 'secret123');
    const space = store.createSpace(user.id, 'party-room');
    const conn = {};
    store.publishWorktrees(
      user.id,
      space.id,
      [
        {
          localId: 'p1:/wt',
          projectName: 'demo',
          name: 'wt',
          branch: 'main',
          visibility: 'party',
          agentStatus: 'idle',
          agentType: 'claude',
          diffSummary: [],
          sharedPorts: [],
          whitelistedScripts: [],
        },
      ],
      conn,
    );

    store.recordAgentEvent(
      user.id,
      space.id,
      'p1:/wt',
      { id: 'u1', ts: 1000, type: 'user_message', text: 'chat prompt' },
      'chat',
    );
    const tuiAct = store.recordModeActivity(user.id, space.id, 'p1:/wt', 'tui', 2000);
    assert.equal(tuiAct?.leadingChanged, true);
    const ptyAct = store.recordModeActivity(user.id, space.id, 'p1:/wt', 'pty', 1500);
    assert.equal(ptyAct?.leadingChanged, false);

    const snap = store.buildSnapshotForUser(
      user.id,
      new Set([user.id]),
      new Map(),
      new Map(),
    );
    const rwt = snap?.spaces.find((s) => s.id === space.id)?.worktrees[0];
    assert.deepEqual(rwt?.lastActivityByMode, { chat: 1000, tui: 2000, pty: 1500 });

    const parsedPtyState = parseClientMessage({
      type: 'pty.state',
      spaceId: space.id,
      localWorktreeId: 'p1:/wt',
      sessionId: 'tui:123',
      channel: 'tui',
      active: true,
    });
    assert.equal(parsedPtyState?.type, 'pty.state');
    if (parsedPtyState?.type === 'pty.state') {
      assert.equal(parsedPtyState.channel, 'tui');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
