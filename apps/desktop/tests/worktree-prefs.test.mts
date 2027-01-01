import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DetectedAgent, RemoteWorktree, WorktreeInfo } from '@partyvibe/shared';
import {
  LEGACY_AGENT_STORAGE_KEY,
  LEGACY_OPENCODE_MODEL_STORAGE_KEY,
  WORKTREE_PREFS_STORAGE_KEY,
  createDefaultWorktreePrefs,
  getActiveAgentForMode,
  getModelForAgent,
  loadPersistedWorktreePrefs,
  parseTuiAccountAgent,
  reconcileWorktreePrefsWithAgents,
  removeWorktreePrefs,
  savePersistedWorktreePrefs,
  type WorktreePrefs,
} from '../src/renderer/src/store/worktreePrefs.ts';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    storage: {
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
    },
  };
}

const SAMPLE_AGENTS: DetectedAgent[] = [
  { type: 'claude', command: 'claude', label: 'Claude Code', available: true },
  { type: 'agy', command: 'agy', label: 'Antigravity', available: true },
  { type: 'opencode', command: 'opencode', label: 'OpenCode', available: true },
  { type: 'codex', command: 'codex', label: 'Codex', available: true },
  { type: 'pty', command: '', label: 'Universal PTY Shell', available: true },
];

test('worktreePrefs migrates legacy partyvibe:agent and partyvibe:openCodeModel keys', () => {
  const { map, storage } = createMemoryStorage();
  map.set(LEGACY_AGENT_STORAGE_KEY, 'claude');
  map.set(LEGACY_OPENCODE_MODEL_STORAGE_KEY, 'anthropic/claude-sonnet');
  (globalThis as unknown as Record<string, unknown>).localStorage = storage;

  try {
    const loaded = loadPersistedWorktreePrefs();
    assert.deepEqual(loaded.byWorktree, {});
    assert.equal(loaded.lastAgent, 'claude');
    assert.equal(loaded.lastOpenCodeModel, 'anthropic/claude-sonnet');

    const defaults = createDefaultWorktreePrefs(loaded.lastAgent ?? 'agy', {
      fallbackOpenCodeModel: loaded.lastOpenCodeModel,
    });
    assert.equal(defaults.centerMode, 'chat');
    assert.equal(defaults.chatAgent, 'claude');
    assert.equal(defaults.tuiAgent, 'claude');
    assert.equal(defaults.ptyAgent, 'claude');
    assert.equal(getModelForAgent(defaults, 'opencode', loaded.lastOpenCodeModel), 'anthropic/claude-sonnet');
  } finally {
    delete (globalThis as unknown as Record<string, unknown>).localStorage;
  }
});

test('worktreePrefs persists per-worktree modes, agents, models, effort and sanitizes corrupt data', () => {
  const { map, storage } = createMemoryStorage();
  (globalThis as unknown as Record<string, unknown>).localStorage = storage;

  try {
    const prefsA: WorktreePrefs = {
      centerMode: 'tui',
      chatAgent: 'agy',
      tuiAgent: 'claude',
      ptyAgent: 'codex',
      modelByAgent: { opencode: 'openai/gpt-5', claude: 'sonnet' },
      effort: 'high',
    };
    savePersistedWorktreePrefs({
      byWorktree: { 'wt-a': prefsA },
      lastAgent: 'agy',
      lastOpenCodeModel: 'openai/gpt-5',
    });

    assert.ok(map.has(WORKTREE_PREFS_STORAGE_KEY));
    const loaded = loadPersistedWorktreePrefs();
    assert.deepEqual(loaded.byWorktree['wt-a'], prefsA);
    assert.equal(getActiveAgentForMode(loaded.byWorktree['wt-a']!), 'claude');
    assert.equal(getActiveAgentForMode(loaded.byWorktree['wt-a']!, 'chat'), 'agy');
    assert.equal(getActiveAgentForMode(loaded.byWorktree['wt-a']!, 'pty'), 'codex');

    const cleaned = removeWorktreePrefs(loaded.byWorktree, ['wt-a']);
    assert.deepEqual(cleaned, {});

    // Corrupt payload falls back cleanly
    map.set(WORKTREE_PREFS_STORAGE_KEY, '{not-json');
    const fallback = loadPersistedWorktreePrefs();
    assert.deepEqual(fallback.byWorktree, {});
    assert.equal(fallback.lastAgent, 'agy');

    // Legacy 'cursor' agent preferences map cleanly to 'grok' (#181)
    map.set(LEGACY_AGENT_STORAGE_KEY, 'cursor');
    map.set(
      WORKTREE_PREFS_STORAGE_KEY,
      JSON.stringify({
        lastAgent: 'cursor',
        byWorktree: {
          'wt-cur': {
            centerMode: 'chat',
            chatAgent: 'cursor',
            tuiAgent: 'cursor',
            ptyAgent: 'cursor',
            modelByAgent: { cursor: 'composer-1', grok: 'grok-4.7' },
            effort: 'high',
          },
        },
      }),
    );
    const migrated = loadPersistedWorktreePrefs();
    assert.equal(migrated.lastAgent, 'grok');
    assert.equal(migrated.byWorktree['wt-cur']?.chatAgent, 'grok');
    assert.equal(migrated.byWorktree['wt-cur']?.tuiAgent, 'grok');
    assert.equal(migrated.byWorktree['wt-cur']?.ptyAgent, 'grok');
    assert.deepEqual(migrated.byWorktree['wt-cur']?.modelByAgent, { grok: 'grok-4.7' });
  } finally {
    delete (globalThis as unknown as Record<string, unknown>).localStorage;
  }
});

test('parseTuiAccountAgent and reconcileWorktreePrefsWithAgents handle TUI accounts and unavailable CLIs', () => {
  assert.equal(parseTuiAccountAgent('cli:claude'), 'claude');
  assert.equal(parseTuiAccountAgent('cli:agy'), 'agy');
  assert.equal(parseTuiAccountAgent('cli:grok'), 'grok');
  assert.equal(parseTuiAccountAgent('cli:cursor'), 'grok');
  assert.equal(parseTuiAccountAgent('cli:pty'), null);
  assert.equal(parseTuiAccountAgent('chatgpt:acct-1'), null);
  assert.equal(parseTuiAccountAgent(undefined), null);

  const partialAgents: DetectedAgent[] = [
    { type: 'claude', command: 'claude', label: 'Claude Code', available: false },
    { type: 'agy', command: 'agy', label: 'Antigravity', available: true },
    { type: 'pty', command: '', label: 'Universal PTY Shell', available: true },
  ];
  const saved: WorktreePrefs = {
    centerMode: 'tui',
    chatAgent: 'agy',
    tuiAgent: 'claude',
    ptyAgent: 'claude',
    modelByAgent: {},
    effort: 'medium',
  };
  const reconciled = reconcileWorktreePrefsWithAgents(saved, partialAgents, 'agy');
  assert.equal(reconciled.centerMode, 'tui');
  assert.equal(reconciled.chatAgent, 'agy');
  assert.equal(reconciled.tuiAgent, 'agy');
  assert.equal(reconciled.ptyAgent, 'agy');
});

test('adeStore keeps mode, agents, model, effort and spectator view isolated per worktree', async () => {
  const { storage } = createMemoryStorage();
  const prevWindow = (globalThis as unknown as Record<string, unknown>).window;
  const prevLocalStorage = (globalThis as unknown as Record<string, unknown>).localStorage;

  (globalThis as unknown as Record<string, unknown>).localStorage = storage;
  (globalThis as unknown as Record<string, unknown>).window = {
    confirm: () => true,
    partyvibe: {
      partyWatchWorktree: async () => undefined,
      watchWorktree: async () => undefined,
      getDiffSummary: async () => [],
      getFileTree: async () => [],
      partyRemoteDiffSummary: async () => [],
      partyRemoteFileTree: async () => [],
      removeWorktree: async () => [],
      partyPublishWorktrees: async () => undefined,
      confirmDialog: async () => true,
    },
  };

  try {
    const { useAdeStore } = await import('../src/renderer/src/store/adeStore.ts');

    const wtA: WorktreeInfo = {
      id: 'wt-a',
      projectId: 'proj-1',
      name: 'main',
      path: '/repo/a',
      branch: 'main',
      isMain: true,
      visibility: 'private',
    };
    const wtB: WorktreeInfo = {
      id: 'wt-b',
      projectId: 'proj-1',
      name: 'feat-b',
      path: '/repo/b',
      branch: 'feat/b',
      isMain: false,
      visibility: 'private',
    };
    const remoteWt: RemoteWorktree = {
      id: 'remote-1',
      localId: 'friend-wt-1',
      spaceId: 'space-1',
      ownerId: 'friend-1',
      ownerHandle: 'alice#1234',
      projectName: 'friend-proj',
      name: 'main',
      branch: 'main',
      isMain: true,
      visibility: 'party',
      isOnline: true,
      agentStatus: 'idle',
      diffSummary: [],
    };

    // Reset relevant store slices cleanly
    useAdeStore.setState({
      agents: SAMPLE_AGENTS,
      worktreesByProject: { 'proj-1': [wtA, wtB] },
      activeWorktree: null,
      activeRemoteWorktree: null,
      worktreePrefsById: {},
      defaultAgent: 'claude',
      defaultOpenCodeModel: '',
      selectedAgent: 'claude',
      selectedModel: '',
      selectedEffort: 'medium',
      centerMode: 'chat',
      remoteCenterMode: 'chat',
      sessionsByWorktree: {},
      activeSessionIdByWorktree: {},
    });

    // 1. Open worktree A in TUI mode with Claude
    await useAdeStore.getState().selectWorktree(wtA);
    useAdeStore.getState().setCenterMode('tui');
    useAdeStore.getState().setSelectedAgent('claude');
    assert.equal(useAdeStore.getState().centerMode, 'tui');
    assert.equal(useAdeStore.getState().selectedAgent, 'claude');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-a']?.tuiAgent, 'claude');

    // 2. Open worktree B in ChatUI mode with agy, custom model & high effort
    await useAdeStore.getState().selectWorktree(wtB);
    assert.equal(useAdeStore.getState().centerMode, 'chat');
    useAdeStore.getState().setSelectedAgent('agy');
    useAdeStore.getState().setSelectedModel('gemini-pro');
    useAdeStore.getState().setSelectedEffort('high');
    assert.equal(useAdeStore.getState().selectedAgent, 'agy');
    assert.equal(useAdeStore.getState().selectedModel, 'gemini-pro');
    assert.equal(useAdeStore.getState().selectedEffort, 'high');

    // Verify A was NOT modified by B
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-a']?.centerMode, 'tui');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-a']?.tuiAgent, 'claude');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-a']?.effort, 'medium');

    // 3. Switch B -> A: restores TUI + claude
    await useAdeStore.getState().selectWorktree(wtA);
    assert.equal(useAdeStore.getState().centerMode, 'tui');
    assert.equal(useAdeStore.getState().selectedAgent, 'claude');
    assert.equal(useAdeStore.getState().selectedEffort, 'medium');

    // 4. Switch A -> B: restores ChatUI + agy + gemini-pro + high effort
    await useAdeStore.getState().selectWorktree(wtB);
    assert.equal(useAdeStore.getState().centerMode, 'chat');
    assert.equal(useAdeStore.getState().selectedAgent, 'agy');
    assert.equal(useAdeStore.getState().selectedModel, 'gemini-pro');
    assert.equal(useAdeStore.getState().selectedEffort, 'high');

    // 5. Switch to friend's remote worktree (spectator) and toggle remote terminal
    await useAdeStore.getState().selectWorktree(wtA);
    assert.equal(useAdeStore.getState().centerMode, 'tui');
    await useAdeStore.getState().selectRemoteWorktree(remoteWt);
    assert.equal(useAdeStore.getState().activeWorktree, null);
    assert.equal(useAdeStore.getState().activeRemoteWorktree?.id, 'remote-1');
    assert.equal(useAdeStore.getState().remoteCenterMode, 'chat');
    useAdeStore.getState().setRemoteCenterMode('pty');
    assert.equal(useAdeStore.getState().remoteCenterMode, 'pty');
    // Local prefs for A must remain untouched
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-a']?.centerMode, 'tui');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-a']?.tuiAgent, 'claude');

    // 6. Return to A: restores TUI + claude
    await useAdeStore.getState().selectWorktree(wtA);
    assert.equal(useAdeStore.getState().centerMode, 'tui');
    assert.equal(useAdeStore.getState().selectedAgent, 'claude');

    // 7. Within A: switching between TUI, Chat, and PTY keeps separate agents per mode
    useAdeStore.getState().setCenterMode('chat');
    useAdeStore.getState().setSelectedAgent('opencode');
    useAdeStore.getState().setSelectedModel('openai/gpt-5');
    useAdeStore.getState().setCenterMode('pty');
    useAdeStore.getState().setSelectedAgent('codex');
    useAdeStore.getState().setCenterMode('tui');
    assert.equal(useAdeStore.getState().selectedAgent, 'claude');
    useAdeStore.getState().setCenterMode('chat');
    assert.equal(useAdeStore.getState().selectedAgent, 'opencode');
    assert.equal(useAdeStore.getState().selectedModel, 'openai/gpt-5');
    useAdeStore.getState().setCenterMode('pty');
    assert.equal(useAdeStore.getState().selectedAgent, 'codex');

    // 8. Syncing TUI agent from Rust TUI appearance updates only that worktree's tuiAgent
    useAdeStore.getState().setWorktreeTuiAgent('wt-a', 'codex');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-a']?.tuiAgent, 'codex');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-a']?.chatAgent, 'opencode');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-b']?.chatAgent, 'agy');

    // 8b. Clicking a chat session or creating a new chat on a TUI worktree preserves TUI mode (#94)
    useAdeStore.getState().setCenterMode('tui');
    assert.equal(useAdeStore.getState().centerMode, 'tui');
    useAdeStore.setState((s) => ({
      sessionsByWorktree: {
        ...s.sessionsByWorktree,
        'wt-a': [
          {
            id: 'sess-agy',
            threadId: 'thread-agy',
            worktreeId: 'wt-a',
            title: 'Agy chat',
            agentType: 'agy',
            createdAt: 1,
            updatedAt: 1,
          },
          ...(s.sessionsByWorktree['wt-a'] ?? []),
        ],
      },
    }));
    await useAdeStore.getState().selectChatSession(wtA, 'sess-agy');
    assert.equal(useAdeStore.getState().centerMode, 'tui');
    assert.equal(useAdeStore.getState().activeSessionIdByWorktree['wt-a'], 'sess-agy');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-a']?.centerMode, 'tui');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-a']?.tuiAgent, 'codex');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-b']?.chatAgent, 'agy');

    await useAdeStore.getState().createChatSession(wtA);
    assert.equal(useAdeStore.getState().centerMode, 'tui');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-a']?.centerMode, 'tui');

    // 8c. Switching A(TUI) -> B(ChatUI) -> A via session row or notification preserves TUI (#94)
    await useAdeStore.getState().selectWorktree(wtB);
    assert.equal(useAdeStore.getState().centerMode, 'chat');
    // Closing/updating a hidden panel scoped to wt-a must not clobber active wt-b
    useAdeStore.getState().setCenterMode('chat', 'wt-a');
    assert.equal(useAdeStore.getState().centerMode, 'chat');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-a']?.centerMode, 'chat');
    // Restore wt-a to TUI and verify openNotificationTarget preserves TUI
    useAdeStore.getState().setCenterMode('tui', 'wt-a');
    await useAdeStore.getState().openNotificationTarget({ worktreeId: 'wt-a', chatId: 'sess-agy' });
    assert.equal(useAdeStore.getState().activeWorktree?.id, 'wt-a');
    assert.equal(useAdeStore.getState().centerMode, 'tui');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-a']?.centerMode, 'tui');

    // 9. Removing worktree B cleans up its persisted preferences
    await useAdeStore.getState().removeWorktree('proj-1', wtB.path);
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-b'], undefined);
    assert.ok(useAdeStore.getState().worktreePrefsById['wt-a']);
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

test('issue #67: ChatUI provider syncs to PTY and TUI until explicitly overridden, including v1 persisted prefs', async () => {
  const { map, storage } = createMemoryStorage();
  const prevWindow = (globalThis as unknown as Record<string, unknown>).window;
  const prevLocalStorage = (globalThis as unknown as Record<string, unknown>).localStorage;

  (globalThis as unknown as Record<string, unknown>).localStorage = storage;
  (globalThis as unknown as Record<string, unknown>).window = {
    confirm: () => true,
    partyvibe: {
      partyWatchWorktree: async () => undefined,
      watchWorktree: async () => undefined,
      getDiffSummary: async () => [],
      getFileTree: async () => [],
      partyRemoteDiffSummary: async () => [],
      partyRemoteFileTree: async () => [],
      removeWorktree: async () => [],
      partyPublishWorktrees: async () => undefined,
      confirmDialog: async () => true,
    },
  };

  try {
    // createDefaultWorktreePrefs initializes ptyAgent and tuiAgent from chatAgent
    const fromChat = createDefaultWorktreePrefs('agy', { chatAgent: 'opencode' });
    assert.equal(fromChat.chatAgent, 'opencode');
    assert.equal(fromChat.ptyAgent, 'opencode');
    assert.equal(fromChat.tuiAgent, 'opencode');

    // Legacy v1 persisted entry without explicit flags
    map.set(
      WORKTREE_PREFS_STORAGE_KEY,
      JSON.stringify({
        byWorktree: {
          'wt-legacy': {
            centerMode: 'chat',
            chatAgent: 'opencode',
            tuiAgent: 'agy',
            ptyAgent: 'agy',
            modelByAgent: {},
            effort: 'medium',
          },
        },
        lastAgent: 'agy',
      }),
    );
    const loaded = loadPersistedWorktreePrefs();
    assert.equal(loaded.byWorktree['wt-legacy']?.ptyAgentExplicit, undefined);
    assert.equal(loaded.byWorktree['wt-legacy']?.tuiAgentExplicit, undefined);

    const { useAdeStore } = await import('../src/renderer/src/store/adeStore.ts');
    const wtFresh: WorktreeInfo = {
      id: 'wt-fresh',
      projectId: 'proj-1',
      name: 'fresh',
      path: '/repo/fresh',
      branch: 'feat/fresh',
      isMain: false,
      visibility: 'private',
    };
    const wtLegacy: WorktreeInfo = {
      id: 'wt-legacy',
      projectId: 'proj-1',
      name: 'legacy',
      path: '/repo/legacy',
      branch: 'feat/legacy',
      isMain: false,
      visibility: 'private',
    };

    useAdeStore.setState({
      agents: SAMPLE_AGENTS,
      worktreesByProject: { 'proj-1': [wtFresh, wtLegacy] },
      activeWorktree: null,
      activeRemoteWorktree: null,
      worktreePrefsById: loaded.byWorktree,
      defaultAgent: 'agy',
      defaultOpenCodeModel: '',
      selectedAgent: 'agy',
      selectedModel: '',
      selectedEffort: 'medium',
      centerMode: 'chat',
      remoteCenterMode: 'chat',
      sessionsByWorktree: {},
      activeSessionIdByWorktree: {},
    });

    // 1. Fresh worktree: selecting OpenCode in ChatUI syncs PTY and TUI
    await useAdeStore.getState().selectWorktree(wtFresh);
    useAdeStore.getState().setSelectedAgent('opencode');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-fresh']?.ptyAgent, 'opencode');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-fresh']?.tuiAgent, 'opencode');

    useAdeStore.getState().setCenterMode('pty');
    assert.equal(useAdeStore.getState().selectedAgent, 'opencode');
    useAdeStore.getState().setCenterMode('tui');
    assert.equal(useAdeStore.getState().selectedAgent, 'opencode');

    // Initial TUI report of the same agent ('opencode') must NOT lock tuiAgentExplicit
    useAdeStore.getState().setWorktreeTuiAgent('wt-fresh', 'opencode');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-fresh']?.tuiAgentExplicit, undefined);

    // Changing ChatUI to claude still propagates to TUI & PTY
    useAdeStore.getState().setCenterMode('chat');
    useAdeStore.getState().setSelectedAgent('claude');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-fresh']?.ptyAgent, 'claude');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-fresh']?.tuiAgent, 'claude');

    // Explicitly switching inside TUI locks tuiAgentExplicit
    useAdeStore.getState().setWorktreeTuiAgent('wt-fresh', 'codex');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-fresh']?.tuiAgentExplicit, true);
    useAdeStore.getState().setSelectedAgent('opencode');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-fresh']?.tuiAgent, 'codex');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-fresh']?.ptyAgent, 'opencode');

    // 2. Existing v1 worktree with stale agy in ptyAgent/tuiAgent picks up chatAgent (opencode) on mode switch
    await useAdeStore.getState().selectWorktree(wtLegacy);
    assert.equal(useAdeStore.getState().selectedAgent, 'opencode');
    useAdeStore.getState().setCenterMode('pty');
    assert.equal(useAdeStore.getState().selectedAgent, 'opencode');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-legacy']?.ptyAgent, 'opencode');
    useAdeStore.getState().setCenterMode('tui');
    assert.equal(useAdeStore.getState().selectedAgent, 'opencode');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-legacy']?.tuiAgent, 'opencode');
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

test('adeStore syncs active session agentType on setSelectedAgent and preserves chosen agent across handoff (#128)', async () => {
  const { storage } = createMemoryStorage();
  const prevWindow = (globalThis as unknown as Record<string, unknown>).window;
  const prevLocalStorage = (globalThis as unknown as Record<string, unknown>).localStorage;

  const updatedSessions: Array<{ sessionId: string; patch: Record<string, unknown> }> = [];
  const handoffCalls: Array<Record<string, unknown>> = [];

  (globalThis as unknown as Record<string, unknown>).localStorage = storage;
  (globalThis as unknown as Record<string, unknown>).window = {
    confirm: () => true,
    partyvibe: {
      partyWatchWorktree: async () => undefined,
      watchWorktree: async () => undefined,
      getDiffSummary: async () => [],
      getFileTree: async () => [],
      partyRemoteDiffSummary: async () => [],
      partyRemoteFileTree: async () => [],
      removeWorktree: async () => [],
      partyPublishWorktrees: async () => undefined,
      confirmDialog: async () => true,
      upsertSession: async (s: unknown) => s,
      updateSession: async (sessionId: string, patch: Record<string, unknown>) => {
        updatedSessions.push({ sessionId, patch });
        return null;
      },
      getSessionEvents: async () => [],
      handoffSession: async (opts: {
        sourceSessionId: string;
        targetMode: 'chat' | 'tui' | 'pty';
        targetAgentType?: string;
      }) => {
        handoffCalls.push(opts);
        const now = Date.now();
        return {
          session: {
            id: `handoff-${opts.targetMode}`,
            worktreeId: 'wt-old',
            mode: opts.targetMode,
            title: 'Старый чат',
            agentType: opts.targetAgentType ?? 'agy',
            threadId: 'thr-1',
            handoffGroupId: 'wt-old',
            createdAt: now,
            updatedAt: now,
          },
          events: [],
          reused: false,
          switchedInPlace: false,
        };
      },
    },
  };

  try {
    const { useAdeStore } = await import('../src/renderer/src/store/adeStore.ts');
    const wtOld: WorktreeInfo = {
      id: 'wt-old',
      projectId: 'proj-1',
      name: 'old',
      path: '/repo/old',
      branch: 'feat/old',
      isMain: false,
      visibility: 'private',
    };

    const now = Date.now();
    useAdeStore.setState({
      agents: SAMPLE_AGENTS,
      worktreesByProject: { 'proj-1': [wtOld] },
      activeWorktree: wtOld,
      activeRemoteWorktree: null,
      worktreePrefsById: {
        'wt-old': {
          centerMode: 'chat',
          chatAgent: 'agy',
          tuiAgent: 'agy',
          ptyAgent: 'agy',
          modelByAgent: {},
          effort: 'medium',
        },
      },
      defaultAgent: 'agy',
      defaultOpenCodeModel: '',
      selectedAgent: 'agy',
      selectedModel: '',
      selectedEffort: 'medium',
      centerMode: 'chat',
      remoteCenterMode: 'chat',
      sessionsByWorktree: {
        'wt-old': [
          {
            id: 'wt-old',
            threadId: 'thr-old',
            worktreeId: 'wt-old',
            title: 'Старый чат',
            agentType: 'agy',
            mode: 'chat',
            handoffGroupId: 'wt-old',
            createdAt: now - 5000,
            updatedAt: now - 1000,
          },
        ],
      },
      activeSessionIdByWorktree: { 'wt-old': 'wt-old' },
      chatEventsBySession: {},
    });

    // 1. Selecting OpenCode in header updates both worktreePrefs and active session (store + IPC).
    useAdeStore.getState().setSelectedAgent('opencode');
    assert.equal(useAdeStore.getState().selectedAgent, 'opencode');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-old']?.chatAgent, 'opencode');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-old']?.ptyAgent, 'opencode');
    assert.equal(useAdeStore.getState().sessionsByWorktree['wt-old']?.[0]?.agentType, 'opencode');
    assert.deepEqual(updatedSessions[0], {
      sessionId: 'wt-old',
      patch: { agentType: 'opencode' },
    });

    // 2. Handoff to PTY passes 'opencode' (not stale 'agy') and keeps worktreePrefs on 'opencode'.
    await useAdeStore.getState().handoffActiveSession('pty');
    assert.equal(handoffCalls[0]?.targetMode, 'pty');
    assert.equal(handoffCalls[0]?.targetAgentType, 'opencode');
    assert.equal(useAdeStore.getState().centerMode, 'pty');
    assert.equal(useAdeStore.getState().selectedAgent, 'opencode');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-old']?.ptyAgent, 'opencode');

    // 3. Switching agent while in PTY updates both ptyAgent and the active PTY session's agentType.
    useAdeStore.getState().setSelectedAgent('claude');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-old']?.ptyAgent, 'claude');
    assert.equal(useAdeStore.getState().sessionsByWorktree['wt-old']?.[0]?.agentType, 'claude');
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

test('adeStore manages Party Chat sidebar tab, popout hiding, unread counter, and openPartyChat (#131)', async () => {
  const { storage } = createMemoryStorage();
  const prevWindow = (globalThis as unknown as Record<string, unknown>).window;
  const prevLocalStorage = (globalThis as unknown as Record<string, unknown>).localStorage;

  let popoutOpenCalls = 0;
  (globalThis as unknown as Record<string, unknown>).localStorage = storage;
  (globalThis as unknown as Record<string, unknown>).window = {
    confirm: () => true,
    partyvibe: {
      openPartyChatWindow: async () => {
        popoutOpenCalls++;
        return { open: true, alwaysOnTop: false };
      },
    },
  };

  try {
    const { useAdeStore } = await import('../src/renderer/src/store/adeStore.ts');
    useAdeStore.setState({
      sidebarSection: 'local',
      partyChatPoppedOut: false,
      partyChatUnread: 2,
      partyChatOpenRequestId: 0,
    });

    // Opening party chat in docked mode switches left sidebar to 'chat' and clears unread.
    useAdeStore.getState().openPartyChat();
    assert.equal(useAdeStore.getState().sidebarSection, 'chat');
    assert.equal(useAdeStore.getState().partyChatUnread, 0);
    assert.equal(useAdeStore.getState().partyChatOpenRequestId, 1);

    // Popping out hides the sidebar 'chat' tab and falls back from 'chat' to 'local'.
    useAdeStore.getState().setPartyChatPoppedOut(true);
    assert.equal(useAdeStore.getState().partyChatPoppedOut, true);
    assert.equal(useAdeStore.getState().sidebarSection, 'local');

    // Cannot select 'chat' in sidebar while popped out.
    useAdeStore.getState().setSidebarSection('chat');
    assert.equal(useAdeStore.getState().sidebarSection, 'local');

    // Calling openPartyChat while popped out focuses the popout window instead.
    useAdeStore.getState().openPartyChat();
    assert.equal(popoutOpenCalls, 1);

    // Closing popout restores ability to select 'chat' in sidebar.
    useAdeStore.getState().setPartyChatPoppedOut(false);
    useAdeStore.getState().setSidebarSection('chat');
    assert.equal(useAdeStore.getState().sidebarSection, 'chat');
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

test('refreshDiffAndFiles syncs updated git branch for activeWorktree, worktreesByProject, and Party (#170)', async () => {
  const { storage } = createMemoryStorage();
  const prevWindow = (globalThis as unknown as Record<string, unknown>).window;
  const prevLocalStorage = (globalThis as unknown as Record<string, unknown>).localStorage;

  let currentBranch = 'party/new-features-7o09';
  let publishCalls = 0;

  const makeWt = (branch: string): WorktreeInfo => ({
    id: 'proj-1:c:/repo/wt',
    projectId: 'proj-1',
    name: 'wt',
    path: 'C:/repo/wt',
    branch,
    isMain: false,
    visibility: 'party',
  });

  (globalThis as unknown as Record<string, unknown>).localStorage = storage;
  (globalThis as unknown as Record<string, unknown>).window = {
    confirm: () => true,
    partyvibe: {
      getDiffSummary: async () => [],
      getFileTree: async () => [],
      listWorktrees: async () => [makeWt(currentBranch)],
      partyPublishWorktrees: async () => {
        publishCalls += 1;
        return { ok: true };
      },
    },
  };

  try {
    const { useAdeStore } = await import('../src/renderer/src/store/adeStore.ts');
    const initialWt = makeWt(currentBranch);
    useAdeStore.setState({
      activeWorktree: initialWt,
      activeRemoteWorktree: null,
      worktreesByProject: { 'proj-1': [initialWt] },
      activeSessionIdByWorktree: { [initialWt.id]: 'sess-1' },
      party: {
        connected: true,
        relayUrl: 'http://localhost:4780',
        user: null,
        activeSpaceId: null,
        spaces: [],
        friends: [],
        incomingRequests: [],
        outgoingRequests: [],
        supportsDrafts: false,
      },
    });

    // Simulate git checkout -b feat/new-branch inside the worktree
    currentBranch = 'feat/new-branch';
    await useAdeStore.getState().refreshDiffAndFiles();

    assert.equal(useAdeStore.getState().activeWorktree?.branch, 'feat/new-branch');
    assert.equal(
      useAdeStore.getState().worktreesByProject['proj-1']?.[0]?.branch,
      'feat/new-branch',
    );
    assert.equal(useAdeStore.getState().activeSessionIdByWorktree[initialWt.id], 'sess-1');
    assert.equal(publishCalls, 1);

    // Second refresh without branch change must not re-publish worktrees
    await useAdeStore.getState().refreshDiffAndFiles();
    assert.equal(publishCalls, 1);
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
