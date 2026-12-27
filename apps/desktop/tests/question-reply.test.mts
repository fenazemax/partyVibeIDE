import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DetectedAgent, WorktreeInfo } from '@partyvibe/shared';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => {
      map.clear();
    },
    get length() {
      return map.size;
    },
    key: (index: number) => Array.from(map.keys())[index] ?? null,
  };
}

test('replyAgentQuestion sends answers immediately on waiting_input or active run without queuing', async () => {
  const prevWindow = (globalThis as unknown as Record<string, unknown>).window;
  const prevLocalStorage = (globalThis as unknown as Record<string, unknown>).localStorage;

  const sentPrompts: Array<{ prompt: string; delivery?: string }> = [];
  const stoppedWorktrees: string[] = [];

  (globalThis as unknown as Record<string, unknown>).localStorage = createMemoryStorage();
  (globalThis as unknown as Record<string, unknown>).window = {
    confirm: () => true,
    partyvibe: {
      partyWatchWorktree: async () => undefined,
      watchWorktree: async () => undefined,
      getDiffSummary: async () => [],
      getFileTree: async () => [],
      runAgentPrompt: async (opts: { prompt: string; delivery?: string }) => {
        sentPrompts.push({ prompt: opts.prompt, delivery: opts.delivery });
        return { ok: true };
      },
      stopAgent: async (worktreeId: string) => {
        stoppedWorktrees.push(worktreeId);
      },
    },
  };

  try {
    const { useAdeStore } = await import('../src/renderer/src/store/adeStore.ts');

    const wt: WorktreeInfo = {
      id: 'wt-q',
      projectId: 'proj-q',
      name: 'main',
      path: '/repo/q',
      branch: 'main',
      isMain: true,
      visibility: 'private',
    };
    const agents: DetectedAgent[] = [
      { type: 'agy', command: 'agy', label: 'Antigravity', available: true },
      { type: 'pty', command: '', label: 'Universal PTY Shell', available: true },
    ];

    useAdeStore.setState({
      agents,
      worktreesByProject: { 'proj-q': [wt] },
      activeWorktree: null,
      activeRemoteWorktree: null,
      worktreePrefsById: {},
      defaultAgent: 'agy',
      selectedAgent: 'agy',
      centerMode: 'chat',
      busySendMode: 'queue',
      sessionsByWorktree: {},
      activeSessionIdByWorktree: {},
      promptQueueByChat: {},
      pendingQuestionsByChat: {},
      runningChatByWorktree: {},
      agentStatusByWorktree: {},
    });

    await useAdeStore.getState().selectWorktree(wt);
    const chatId = useAdeStore.getState().activeSessionIdByWorktree[wt.id]!;

    // Simulate active run that asks a question and transitions to waiting_input
    useAdeStore.getState().pushAgentEvent(wt.id, { id: 's1', ts: 1, type: 'status', state: 'thinking' }, chatId, 'agy');
    assert.equal(useAdeStore.getState().runningChatByWorktree[wt.id], chatId);

    useAdeStore.getState().pushAgentEvent(
      wt.id,
      {
        id: 'q1',
        ts: 2,
        type: 'question',
        requestId: 'req-1',
        kind: 'question',
        question: 'Choose option',
      },
      chatId,
      'agy',
    );
    useAdeStore.getState().pushAgentEvent(
      wt.id,
      { id: 's2', ts: 3, type: 'status', state: 'waiting_input' },
      chatId,
      'agy',
    );

    // waiting_input clears runningChatByWorktree so answers are not queued
    assert.equal(useAdeStore.getState().runningChatByWorktree[wt.id], undefined);
    assert.equal(useAdeStore.getState().agentStatusByWorktree[wt.id], 'waiting_input');

    // Reply while busySendMode === 'queue' -> must send immediately, NOT enqueue
    await useAdeStore.getState().replyAgentQuestion({
      chatId,
      requestId: 'req-1',
      kind: 'question',
      answerSummary: 'Option A',
      replyText: 'Option A',
    });

    assert.equal(sentPrompts.length, 1);
    assert.equal(sentPrompts[0]!.prompt, 'Option A');
    assert.equal(useAdeStore.getState().promptQueueByChat[chatId]?.length ?? 0, 0);
    assert.equal(useAdeStore.getState().pendingQuestionsByChat[chatId]?.length ?? 0, 0);

    // Race case: question arrives while runningChatByWorktree is still set
    useAdeStore.getState().pushAgentEvent(wt.id, { id: 's3', ts: 4, type: 'status', state: 'thinking' }, chatId, 'agy');
    useAdeStore.getState().pushAgentEvent(
      wt.id,
      {
        id: 'q2',
        ts: 5,
        type: 'question',
        requestId: 'req-2',
        kind: 'question',
        question: 'Second question',
      },
      chatId,
      'agy',
    );
    assert.equal(useAdeStore.getState().runningChatByWorktree[wt.id], chatId);

    await useAdeStore.getState().replyAgentQuestion({
      chatId,
      requestId: 'req-2',
      kind: 'question',
      answerSummary: 'Option B',
      replyText: 'Option B',
    });

    assert.equal(stoppedWorktrees.length, 1);
    assert.equal(sentPrompts.length, 2);
    assert.equal(sentPrompts[1]!.prompt, 'Option B');
    assert.equal(sentPrompts[1]!.delivery, 'steer');
    assert.equal(useAdeStore.getState().promptQueueByChat[chatId]?.length ?? 0, 0);

    // Cancel case: resets waiting_input back to idle and does not send a prompt
    useAdeStore.getState().pushAgentEvent(
      wt.id,
      {
        id: 'q3',
        ts: 6,
        type: 'question',
        requestId: 'req-3',
        kind: 'question',
        question: 'Third question',
      },
      chatId,
      'agy',
    );
    useAdeStore.getState().pushAgentEvent(
      wt.id,
      { id: 's4', ts: 7, type: 'status', state: 'waiting_input' },
      chatId,
      'agy',
    );

    await useAdeStore.getState().replyAgentQuestion({
      chatId,
      requestId: 'req-3',
      kind: 'question',
      cancelled: true,
    });

    assert.equal(sentPrompts.length, 2);
    assert.equal(useAdeStore.getState().agentStatusByWorktree[wt.id], 'idle');
    assert.equal(useAdeStore.getState().pendingQuestionsByChat[chatId]?.length ?? 0, 0);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as unknown as Record<string, unknown>).window;
    } else {
      (globalThis as unknown as Record<string, unknown>).window = prevWindow;
    }
    if (prevLocalStorage === undefined) {
      delete (globalThis as unknown as Record<string, unknown>).localStorage;
    } else {
      (globalThis as unknown as Record<string, unknown>).localStorage = prevLocalStorage;
    }
  }
});
