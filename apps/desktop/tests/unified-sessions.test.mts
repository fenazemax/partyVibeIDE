import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  buildInteractiveLaunchArgs,
  formatInteractiveAgentCommand,
} from '@partyvibe/agent-adapters';
import { UnifiedSessionStore } from '../src/daemon/session-store.ts';
import { TuiRuntime, type RuntimeEvent } from '../src/daemon/tui/runtime.ts';

test('buildInteractiveLaunchArgs produces provider-specific resume flags', () => {
  assert.deepEqual(buildInteractiveLaunchArgs('claude', { sessionId: 'cl-123' }), [
    '--resume',
    'cl-123',
  ]);
  assert.deepEqual(buildInteractiveLaunchArgs('codex', { sessionId: 'cx-456' }), [
    'resume',
    'cx-456',
  ]);
  assert.deepEqual(
    buildInteractiveLaunchArgs('opencode', { sessionId: 'oc-789', serverUrl: 'http://127.0.0.1:4096' }),
    ['--server', 'http://127.0.0.1:4096', '--session', 'oc-789'],
  );
  assert.deepEqual(buildInteractiveLaunchArgs('agy', { sessionId: 'agy-11' }), [
    '--resume',
    'agy-11',
    '--dangerously-skip-permissions',
  ]);
  assert.deepEqual(buildInteractiveLaunchArgs('grok', { sessionId: 'grok-22' }), [
    '--resume',
    'grok-22',
  ]);
  assert.deepEqual(buildInteractiveLaunchArgs('kimi', { sessionId: 'km-33' }), [
    '-S',
    'km-33',
  ]);
  assert.deepEqual(buildInteractiveLaunchArgs('claude'), []);
});

test('formatInteractiveAgentCommand safely quotes special characters per shell', () => {
  assert.equal(
    formatInteractiveAgentCommand('claude', ['--resume', 'sess-123'], 'bash'),
    'claude --resume sess-123',
  );
  assert.equal(
    formatInteractiveAgentCommand('claude', ['--resume', "a'b c"], 'bash'),
    "claude --resume 'a'\\''b c'",
  );
  assert.equal(
    formatInteractiveAgentCommand('claude', ['--resume', "a'b c"], 'powershell'),
    "claude --resume 'a''b c'",
  );
  assert.equal(
    formatInteractiveAgentCommand('claude', ['--resume', 'a "b" c'], 'cmd'),
    'claude --resume "a ""b"" c"',
  );
});

test('UnifiedSessionStore forks history, copies providerSessionId, reuses linked session, and switches empty sessions in-place', () => {
  const store = new UnifiedSessionStore(':memory:');
  try {
    const wtId = 'proj1:/repo/wt1';
    const now = Date.now();
    store.upsertSession({
      id: 'sess-empty',
      worktreeId: wtId,
      mode: 'chat',
      title: 'Новая сессия',
      agentType: 'claude',
      threadId: 'thr-empty',
      handoffGroupId: 'sess-empty',
      createdAt: now,
      updatedAt: now,
    });

    // Empty session switches mode in-place instead of creating clutter.
    const inPlace = store.handoffSession({ sourceSessionId: 'sess-empty', targetMode: 'tui' });
    assert.equal(inPlace.switchedInPlace, true);
    assert.equal(inPlace.reused, false);
    assert.equal(inPlace.session.id, 'sess-empty');
    assert.equal(inPlace.session.mode, 'tui');

    // Add messages and provider session binding to the session.
    store.appendEvent('sess-empty', {
      id: 'ev-1',
      ts: now + 1,
      type: 'user_message',
      text: 'Исправь баг с авторизацией',
    });
    store.appendEvent('sess-empty', {
      id: 'ev-2',
      ts: now + 2,
      type: 'assistant_text',
      messageId: 'm-1',
      delta: 'Проверяю ',
      done: false,
    });
    store.appendEvent('sess-empty', {
      id: 'ev-3',
      ts: now + 3,
      type: 'assistant_text',
      messageId: 'm-1',
      delta: 'auth.ts',
      done: true,
    });
    store.setAgentSession('claude', 'sess-empty', 'claude-sid-999', '/repo/wt1');

    // Handoff from TUI -> ChatUI forks snapshot + copies providerSessionId + appends handoff_marker.
    const forked = store.handoffSession({ sourceSessionId: 'sess-empty', targetMode: 'chat' });
    assert.equal(forked.switchedInPlace, false);
    assert.equal(forked.reused, false);
    assert.notEqual(forked.session.id, 'sess-empty');
    assert.equal(forked.session.mode, 'chat');
    assert.equal(forked.session.handoffGroupId, 'sess-empty');
    assert.equal(forked.session.parentSessionId, 'sess-empty');
    assert.equal(forked.session.handoffSourceMode, 'tui');
    assert.equal(forked.session.title, 'Исправь баг с авторизацией');

    // Provider session was inherited by the forked session.
    const inherited = store.getAgentSession('claude', forked.session.id, '/repo/wt1');
    assert.equal(inherited?.sessionId, 'claude-sid-999');

    // Snapshot has coalesced assistant message + handoff_marker.
    assert.equal(forked.events.length, 3);
    assert.equal(forked.events[1]?.type, 'assistant_text');
    if (forked.events[1]?.type === 'assistant_text') {
      assert.equal(forked.events[1].delta, 'Проверяю auth.ts');
    }
    assert.equal(forked.events[2]?.type, 'handoff_marker');

    // New messages in forked session do NOT mutate source session.
    store.appendEvent(forked.session.id, {
      id: 'ev-4',
      ts: now + 10,
      type: 'user_message',
      text: 'Продолжаем в чате',
    });
    assert.equal(store.getSessionEvents('sess-empty').length, 2);
    assert.equal(store.getSessionEvents(forked.session.id).length, 4);

    // Repeating handoff to 'chat' reuses the linked session.
    const reused = store.handoffSession({ sourceSessionId: 'sess-empty', targetMode: 'chat' });
    assert.equal(reused.reused, true);
    assert.equal(reused.session.id, forked.session.id);

    // Handoff from PTY with terminal buffer context exposes note in getConversationTurns.
    const ptyHandoff = store.handoffSession({
      sourceSessionId: forked.session.id,
      targetMode: 'pty',
    });
    assert.equal(ptyHandoff.session.mode, 'pty');
    assert.equal(store.getAgentSession('claude', ptyHandoff.session.id)?.sessionId, 'claude-sid-999');

    const backToChat = store.handoffSession({
      sourceSessionId: ptyHandoff.session.id,
      targetMode: 'chat',
      terminalContextText: '$ pnpm test\nPASS 42 tests',
      forceNew: true,
    });
    const turns = store.getConversationTurns(backToChat.session.id);
    assert.ok(turns.some((t) => t.text.includes('PASS 42 tests')));
  } finally {
    store.close();
  }
});

test('UnifiedSessionStore migrates localState, legacy renderer localStorage, and legacy TUI sqlite once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pv-unified-mig-'));
  try {
    const legacyTuiPath = join(dir, 'tui-legacy.sqlite');
    const tuiDb = new DatabaseSync(legacyTuiPath);
    tuiDb.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, tree TEXT NOT NULL, title TEXT, visited INTEGER NOT NULL);
      CREATE TABLE bindings (session TEXT PRIMARY KEY, account TEXT NOT NULL, model TEXT NOT NULL, modelName TEXT NOT NULL, effort TEXT NOT NULL DEFAULT 'medium');
      CREATE TABLE messages (id INTEGER PRIMARY KEY, session TEXT NOT NULL, run TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0, role TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL);
      INSERT INTO sessions VALUES ('tui-s1', 'proj1:/wt#123:456', 'Старый TUI', 1);
      INSERT INTO bindings VALUES ('tui-s1', 'cli:codex', 'o3', 'Codex · o3', 'high');
      INSERT INTO messages VALUES (1, 'tui-s1', 'r1', 0, 'user', 'Привет из TUI', 'complete', 1000);
      INSERT INTO messages VALUES (2, 'tui-s1', 'r1', 1, 'assistant', 'Ответ из TUI', 'complete', 1001);
    `);
    tuiDb.close();

    const store = new UnifiedSessionStore(join(dir, 'unified.sqlite'));
    try {
      store.migrateFromLocalState({
        agentSessions: {
          'claude:chat-1': {
            agentType: 'claude',
            sessionId: 'cl-legacy',
            cwd: '/wt',
            updatedAt: 2000,
          },
        },
        openCodeSessions: {
          'chat-1': 'oc-legacy',
        },
      });
      store.migrateFromTuiSqlite(legacyTuiPath);
      const res = store.migrateFromRendererLocalStorage({
        sessionsByWorktree: {
          'proj1:/wt': [
            {
              id: 'chat-1',
              worktreeId: 'proj1:/wt',
              title: 'Старый Чат',
              agentType: 'claude',
              createdAt: 1500,
              updatedAt: 2000,
            },
          ],
        },
        chatEventsBySession: {
          'chat-1': [{ id: 'u1', ts: 1500, type: 'user_message', text: 'Привет из ChatUI' }],
        },
      });
      assert.equal(res.importedSessions, 1);
      assert.equal(store.getAgentSession('claude', 'chat-1')?.sessionId, 'cl-legacy');
      assert.equal(store.getAgentSession('opencode', 'chat-1')?.sessionId, 'oc-legacy');

      const tuiSess = store.getSession('tui-s1');
      assert.ok(tuiSess);
      assert.equal(tuiSess.mode, 'tui');
      assert.equal(tuiSess.worktreeId, 'proj1:/wt');
      assert.equal(tuiSess.agentType, 'codex');
      assert.equal(store.getSessionEvents('tui-s1').length, 2);

      // Second call is a no-op (idempotent).
      const res2 = store.migrateFromRendererLocalStorage({
        sessionsByWorktree: {},
        chatEventsBySession: {},
      });
      assert.equal(res2.importedSessions, 0);
    } finally {
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('TuiRuntime importSession opens forked session and keeps session when switching provider', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pv-tui-rt-'));
  try {
    const rt = new TuiRuntime(join(dir, 'tui.sqlite'));
    const events: RuntimeEvent[] = [];
    try {
      rt.attach('c1', 'tree1', 'wt · main', (ev) => events.push(ev));
      rt.importSession('c1', {
        id: 'forked-tui-1',
        title: 'Передано из чата',
        binding: {
          account: 'cli:claude',
          model: 'default',
          modelName: 'Claude Code',
          effort: 'medium',
        },
        messages: [
          { role: 'user', text: 'Вопрос 1' },
          { role: 'assistant', text: 'Ответ 1' },
        ],
      });
      const lastImport = events[events.length - 1];
      assert.equal(lastImport?.type, 'state');
      if (lastImport?.type === 'state') {
        assert.equal(lastImport.active, 'forked-tui-1');
        assert.equal(lastImport.messages.length, 2);
        assert.equal(lastImport.account, 'cli:claude');
      }

      // Switching provider mid-session keeps the same session ID and history!
      rt.dispatch('c1', {
        type: 'select',
        session: 'forked-tui-1',
        account: 'cli:codex',
        model: 'default',
        name: 'Codex CLI',
      });
      const afterSwitch = events[events.length - 1];
      assert.equal(afterSwitch?.type, 'state');
      if (afterSwitch?.type === 'state') {
        assert.equal(afterSwitch.active, 'forked-tui-1');
        assert.equal(afterSwitch.account, 'cli:codex');
        assert.equal(afterSwitch.messages.length, 2);
      }
    } finally {
      rt.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('UnifiedSessionStore handoff updates reused linked session agentType and reconciles legacy worktreePrefs once', () => {
  const store = new UnifiedSessionStore(':memory:');
  try {
    const wtId = 'proj1:/repo/old-wt';
    const now = Date.now();

    // 1. Legacy migration ran earlier (0.9.11) with stale agentType='agy'
    const firstMig = store.migrateFromRendererLocalStorage({
      sessionsByWorktree: {
        [wtId]: [
          {
            id: wtId,
            worktreeId: wtId,
            title: 'Старый чат',
            agentType: 'agy',
            createdAt: now - 5000,
            updatedAt: now - 1000,
          },
          {
            id: 'sess-other',
            worktreeId: wtId,
            title: 'Другая сессия',
            agentType: 'claude',
            createdAt: now - 6000,
            updatedAt: now - 2000,
          },
        ],
      },
      chatEventsBySession: {
        [wtId]: [{ id: 'u1', ts: now - 1000, type: 'user_message', text: 'Привет' }],
      },
    });
    assert.equal(firstMig.importedSessions, 2);
    assert.equal(firstMig.reconciledSessions, 0);
    assert.equal(store.getSession(wtId)?.agentType, 'agy');

    // 2. One-time reconciliation runs even though migrated_renderer_localstorage_v1 is already '1'
    const rec = store.migrateFromRendererLocalStorage({
      sessionsByWorktree: {},
      chatEventsBySession: {},
      worktreePrefsById: {
        [wtId]: { chatAgent: 'opencode', tuiAgent: 'opencode', ptyAgent: 'opencode' },
      },
      activeSessionIdByWorktree: { [wtId]: wtId },
    });
    assert.equal(rec.importedSessions, 0);
    assert.equal(rec.reconciledSessions, 1);
    assert.equal(store.getSession(wtId)?.agentType, 'opencode');
    // Other sessions in the same worktree keep their own agentType.
    assert.equal(store.getSession('sess-other')?.agentType, 'claude');

    // 3. Subsequent calls do NOT re-overwrite user changes (idempotent meta flag).
    store.updateSession(wtId, { agentType: 'codex' });
    const rec2 = store.migrateFromRendererLocalStorage({
      sessionsByWorktree: {},
      chatEventsBySession: {},
      worktreePrefsById: {
        [wtId]: { chatAgent: 'opencode', tuiAgent: 'opencode', ptyAgent: 'opencode' },
      },
      activeSessionIdByWorktree: { [wtId]: wtId },
    });
    assert.equal(rec2.reconciledSessions, 0);
    assert.equal(store.getSession(wtId)?.agentType, 'codex');

    // 4. Handoff NEVER silently overwrites an already-linked session's agentType:
    //    different targetAgentType forks a new child session, same targetAgentType reuses it.
    const ptyFork = store.handoffSession({
      sourceSessionId: wtId,
      targetMode: 'pty',
      targetAgentType: 'agy',
    });
    assert.equal(ptyFork.session.agentType, 'agy');

    const ptyDifferentAgent = store.handoffSession({
      sourceSessionId: wtId,
      targetMode: 'pty',
      targetAgentType: 'opencode',
    });
    assert.equal(ptyDifferentAgent.reused, false);
    assert.notEqual(ptyDifferentAgent.session.id, ptyFork.session.id);
    assert.equal(ptyDifferentAgent.session.agentType, 'opencode');
    // Original agy session keeps its agentType untouched.
    assert.equal(store.getSession(ptyFork.session.id)?.agentType, 'agy');

    const ptySameAgent = store.handoffSession({
      sourceSessionId: wtId,
      targetMode: 'pty',
      targetAgentType: 'agy',
    });
    assert.equal(ptySameAgent.reused, true);
    assert.equal(ptySameAgent.session.id, ptyFork.session.id);
  } finally {
    store.close();
  }
});

test('UnifiedSessionStore protects active processes from in-place handoff and promotes children on parent delete (#137)', () => {
  const store = new UnifiedSessionStore(':memory:');
  try {
    const wtId = 'proj1:/repo/wt-iso';
    const now = Date.now();
    store.upsertSession({
      id: 'root-pty',
      worktreeId: wtId,
      mode: 'pty',
      title: 'Терминал OpenCode',
      agentType: 'opencode',
      threadId: 'thr-root',
      handoffGroupId: 'root-pty',
      createdAt: now,
      updatedAt: now,
    });

    // Even with zero recorded events, hasActiveProcess prevents mutating the PTY session in-place.
    const forked = store.handoffSession({
      sourceSessionId: 'root-pty',
      targetMode: 'chat',
      targetAgentType: 'opencode',
      hasActiveProcess: true,
    });
    assert.equal(forked.switchedInPlace, false);
    assert.notEqual(forked.session.id, 'root-pty');
    assert.equal(forked.session.parentSessionId, 'root-pty');
    assert.equal(store.getSession('root-pty')?.mode, 'pty');

    // Deleting the parent session promotes its child to a root session instead of orphaning it.
    assert.equal(store.deleteSession('root-pty'), true);
    const promoted = store.getSession(forked.session.id);
    assert.ok(promoted);
    assert.equal(promoted.parentSessionId, null);
  } finally {
    store.close();
  }
});

test('UnifiedSessionStore migrates legacy cursor sessions and provider bindings to grok (#181)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pv-cursor-sql-mig-'));
  try {
    const dbPath = join(dir, 'unified.sqlite');
    const seed = new UnifiedSessionStore(dbPath);
    seed.close();

    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      INSERT INTO sessions(
        id, worktree_id, mode, title, agent_type, thread_id, handoff_group_id, created_at, updated_at
      ) VALUES ('sess-cur', 'proj1:/wt', 'chat', 'Old Cursor', 'cursor', 'thr-cur', 'sess-cur', 1000, 1000);
      INSERT INTO provider_sessions(session_id, agent_type, provider_session_id, cwd, updated_at)
      VALUES ('sess-cur', 'cursor', 'cur-sid-1', '/wt', 1000);
    `);
    raw.close();

    const reopened = new UnifiedSessionStore(dbPath);
    try {
      assert.equal(reopened.getSession('sess-cur')?.agentType, 'grok');
      assert.equal(reopened.getAgentSession('grok', 'sess-cur', '/wt')?.sessionId, 'cur-sid-1');
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
