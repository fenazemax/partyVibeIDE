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
  } finally {
    delete (globalThis as unknown as Record<string, unknown>).localStorage;
  }
});

test('parseTuiAccountAgent and reconcileWorktreePrefsWithAgents handle TUI accounts and unavailable CLIs', () => {
  assert.equal(parseTuiAccountAgent('cli:claude'), 'claude');
  assert.equal(parseTuiAccountAgent('cli:agy'), 'agy');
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

    // 8b. Explicitly clicking a chat session in A switches ONLY A to chat + session agent, leaving tuiAgent & B intact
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
    assert.equal(useAdeStore.getState().centerMode, 'chat');
    assert.equal(useAdeStore.getState().selectedAgent, 'agy');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-a']?.tuiAgent, 'codex');
    assert.equal(useAdeStore.getState().worktreePrefsById['wt-b']?.chatAgent, 'agy');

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
