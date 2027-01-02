import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type {
  AgentEvent,
  AgentNotificationPayload,
  VoiceParticipant,
} from '@partyvibe/shared';
import { NOTIFICATION_SOUND_PATTERNS } from '../src/renderer/src/services/notificationSounds.ts';
import {
  addAttentionChat,
  attentionChatKey,
  buildAgentDoneNotification,
  buildAgentQuestionNotification,
  clearAttentionChatsForWorktree,
  doneNotificationId,
  isViewingNotificationTarget,
  pruneAttentionChatsForWorktree,
  questionNotificationId,
  removeAttentionChat,
  shouldShowSystemNotification,
  type NotificationContext,
} from '../src/renderer/src/utils/agentNotifications.ts';
import { diffVoiceRoster, voiceRosterIds } from '../src/renderer/src/utils/voiceRoster.ts';

test('notification sounds are distinct and use different voice directions', () => {
  const names = Object.keys(NOTIFICATION_SOUND_PATTERNS) as Array<
    keyof typeof NOTIFICATION_SOUND_PATTERNS
  >;
  assert.deepEqual(names.sort(), ['agentDone', 'agentQuestion', 'voiceJoin', 'voiceLeave']);
  const serialized = names.map((name) => JSON.stringify(NOTIFICATION_SOUND_PATTERNS[name]));
  assert.equal(new Set(serialized).size, 4, 'every event has its own sound pattern');

  const join = NOTIFICATION_SOUND_PATTERNS.voiceJoin.map((tone) => tone.freq);
  const leave = NOTIFICATION_SOUND_PATTERNS.voiceLeave.map((tone) => tone.freq);
  assert.ok(join[0]! < join[join.length - 1]!, 'voice join rises');
  assert.ok(leave[0]! > leave[leave.length - 1]!, 'voice leave falls');
  assert.equal(NOTIFICATION_SOUND_PATTERNS.agentDone.length, 3);
  assert.equal(NOTIFICATION_SOUND_PATTERNS.agentQuestion.length, 2);
});

const notificationContext: NotificationContext = {
  projects: [{ id: 'proj', name: 'Repo' }],
  worktreesByProject: {
    proj: [{ id: 'wt', projectId: 'proj', name: 'feature-login', branch: 'feat/login' }],
  },
  sessionsByWorktree: {
    wt: [{ id: 'chat', title: 'Fix login', agentType: 'claude' }],
  },
};

test('agent notification payloads include target context and redact secrets', () => {
  const done = buildAgentDoneNotification({
    worktreeId: 'wt',
    chatId: 'chat',
    eventId: 'evt-1',
    state: 'idle',
    context: notificationContext,
  });
  assert.equal(done.id, doneNotificationId('wt', 'chat', 'evt-1'));
  assert.equal(done.kind, 'done');
  assert.equal(done.title, 'Агент завершил работу · feature-login');
  assert.match(done.body, /Repo/);
  assert.match(done.body, /feature-login/);
  assert.match(done.body, /feat\/login/);
  assert.match(done.body, /Fix login/);

  const permission = buildAgentQuestionNotification({
    worktreeId: 'wt',
    chatId: 'chat',
    requestId: 'req-1',
    kind: 'permission',
    question: 'Разрешить запуск npm test?',
    context: notificationContext,
  });
  assert.equal(permission.id, questionNotificationId('wt', 'chat', 'req-1'));
  assert.equal(permission.kind, 'question');
  assert.equal(permission.requestId, 'req-1');
  assert.equal(permission.title, 'Агент просит разрешение · feature-login');
  assert.match(permission.body, /Разрешить запуск npm test\?/);
  assert.match(permission.body, /Fix login/);

  const sensitive = buildAgentQuestionNotification({
    worktreeId: 'wt',
    chatId: 'chat',
    requestId: 'req-2',
    kind: 'question',
    question: 'Использовать DB_PASSWORD=super-secret-value?',
    context: notificationContext,
  });
  assert.doesNotMatch(sensitive.body, /super-secret-value/);
  assert.match(sensitive.body, /Вопрос требует вашего внимания/);
});

test('system notifications are skipped only when the exact chat is visible in a focused window', () => {
  const base = {
    windowFocused: true,
    activeWorktreeId: 'wt',
    activeChatId: 'chat',
    centerMode: 'chat',
  };
  assert.equal(isViewingNotificationTarget(base, 'wt', 'chat'), true);
  assert.equal(shouldShowSystemNotification(base, 'wt', 'chat'), false);
  assert.equal(shouldShowSystemNotification({ ...base, windowFocused: false }, 'wt', 'chat'), true);
  assert.equal(shouldShowSystemNotification({ ...base, activeWorktreeId: 'other' }, 'wt', 'chat'), true);
  assert.equal(shouldShowSystemNotification({ ...base, activeChatId: 'other' }, 'wt', 'chat'), true);
  assert.equal(shouldShowSystemNotification({ ...base, centerMode: 'tui' }, 'wt', 'chat'), true);
});

test('attention chat set adds unique chats, removes opened ones and prunes stale entries', () => {
  const first = attentionChatKey('wt:1', 'chat:2');
  const second = attentionChatKey('wt', 'chat-2');
  assert.notEqual(first, second);

  let keys: string[] = [];
  keys = addAttentionChat(keys, first);
  assert.deepEqual(keys, [first]);
  assert.equal(addAttentionChat(keys, first), keys);
  keys = addAttentionChat(keys, second);
  assert.deepEqual(keys, [first, second]);

  assert.equal(removeAttentionChat(keys, attentionChatKey('other', 'chat')), keys);
  assert.deepEqual(removeAttentionChat(keys, first), [second]);
  assert.deepEqual(pruneAttentionChatsForWorktree(keys, 'wt:1', ['chat:2']), keys);
  assert.deepEqual(pruneAttentionChatsForWorktree(keys, 'wt:1', ['other']), [second]);
  assert.deepEqual(clearAttentionChatsForWorktree(keys, 'wt'), [first]);
  assert.deepEqual(clearAttentionChatsForWorktree([second], 'wt'), []);
});

test('voice roster diff ignores initial snapshot, mute updates and the local user', () => {
  const participants = (items: Array<[string, boolean?]>): VoiceParticipant[] =>
    items.map(([userId, muted]) => ({ userId, handle: `${userId}#0001`, avatarColor: '#888', muted: !!muted }));
  const seed = participants([
    ['self', false],
    ['alice', false],
  ]);
  const baseline = voiceRosterIds(seed, 'self');
  assert.deepEqual([...baseline], ['alice']);

  const mutedUpdate = diffVoiceRoster(baseline, participants([['self'], ['alice', true]]), 'self');
  assert.deepEqual(mutedUpdate.diff, { joined: [], left: [] });

  const joined = diffVoiceRoster(mutedUpdate.next, participants([['self'], ['alice'], ['bob']]), 'self');
  assert.deepEqual(joined.diff, { joined: ['bob'], left: [] });

  const left = diffVoiceRoster(joined.next, participants([['self'], ['bob']]), 'self');
  assert.deepEqual(left.diff, { joined: [], left: ['alice'] });
  assert.deepEqual([...left.next], ['bob']);
});

async function storeFixture(t: TestContext) {
  const shown: AgentNotificationPayload[] = [];
  const closed: string[] = [];
  const calls: string[] = [];
  const attentionCalls: boolean[] = [];
  let focused = false;
  const storage = new Map<string, string>();
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
    },
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { hasFocus: () => focused },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      confirm: () => false,
      partyvibe: {
        showNotification: async (payload: AgentNotificationPayload) => {
          shown.push(payload);
          return true;
        },
        closeNotification: async (id: string) => {
          closed.push(id);
          return { ok: true };
        },
        setAttentionIndicator: async (active: boolean) => {
          attentionCalls.push(active);
          return { ok: true };
        },
        newOpenCodeSession: async () => {},
        stopAgent: async (id: string) => {
          calls.push(`stop:${id}`);
          return { ok: true };
        },
        watchWorktree: async () => {},
        partyWatchWorktree: async () => {},
        getDiffSummary: async () => [],
        getFileTree: async () => [],
      },
    },
  });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
    if (previousLocalStorage) Object.defineProperty(globalThis, 'localStorage', previousLocalStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });

  const { useAdeStore } = await import('../src/renderer/src/store/adeStore.ts');
  const state = useAdeStore.getState;
  const initial = state();
  t.after(() => useAdeStore.setState(initial));
  useAdeStore.setState({
    setToast: () => {},
    projects: [{
      id: 'proj', name: 'Repo', rootPath: '/repo', remoteUrl: null,
      autoInitializedGit: false, addedAt: 1,
    }],
    worktreesByProject: {
      proj: [{
        id: 'wt', projectId: 'proj', path: '/repo/wt', name: 'feature-login',
        branch: 'feat/login', head: 'abc12345', isMain: false, visibility: 'private',
      }],
    },
    activeWorktree: null,
    activeRemoteWorktree: null,
    sessionsByWorktree: {
      wt: [{
        id: 'chat', threadId: 'thread', worktreeId: 'wt', title: 'Fix login',
        agentType: 'claude', createdAt: 1, updatedAt: 1,
      }],
    },
    activeSessionIdByWorktree: { wt: 'chat' },
    attentionChatKeys: [],
    runningChatByWorktree: {},
    agentStatusByWorktree: {},
    pendingQuestionsByChat: {},
    centerMode: 'chat',
  });
  return {
    state,
    shown,
    closed,
    calls,
    attentionCalls,
    setFocused: (value: boolean) => { focused = value; },
    setState: (partial: Partial<ReturnType<typeof state>>) => useAdeStore.setState(partial),
  };
}

test('store notifies once per completed turn and per question, and closes resolved question notifications', async (t) => {
  const fixture = await storeFixture(t);
  const { state, shown, closed } = fixture;
  const push = (event: AgentEvent, chatId?: string, source: 'claude' | 'opencode' = 'claude') =>
    state().pushAgentEvent('wt', event, chatId, source);

  // Initial idle and remote/spectator events never notify.
  push({ id: 'idle-0', ts: 1, type: 'status', state: 'idle' }, 'chat');
  push({ id: 'remote-0', ts: 2, type: 'status', state: 'thinking' });
  push({ id: 'remote-1', ts: 3, type: 'status', state: 'idle' });
  assert.equal(shown.length, 0);

  push({ id: 'work-1', ts: 4, type: 'status', state: 'thinking' }, 'chat');
  push({ id: 'done-1', ts: 5, type: 'status', state: 'idle' }, 'chat');
  assert.equal(shown.length, 1);
  assert.equal(shown[0]?.kind, 'done');
  assert.equal(shown[0]?.id, doneNotificationId('wt', 'chat', 'done-1'));
  assert.equal(shown[0]?.worktreeId, 'wt');
  assert.equal(shown[0]?.chatId, 'chat');
  assert.match(shown[0]!.body, /Repo/);

  // Repeated idle events for the same turn do not spam.
  push({ id: 'idle-2', ts: 6, type: 'status', state: 'idle' }, 'chat');
  assert.equal(shown.length, 1);

  // A question notifies once per requestId and closes when resolved.
  const question: AgentEvent = {
    id: 'q-evt',
    ts: 7,
    type: 'question',
    requestId: 'req-1',
    kind: 'question',
    question: 'Which database should I use?',
  };
  push({ id: 'work-2', ts: 6.5, type: 'status', state: 'thinking' }, 'chat');
  push(question, 'chat');
  push({ ...question, id: 'q-evt-2', ts: 8 }, 'chat');
  assert.equal(shown.length, 2);
  assert.equal(shown[1]?.kind, 'question');
  assert.equal(shown[1]?.requestId, 'req-1');
  assert.match(shown[1]!.body, /Which database should I use\?/);

  push({
    id: 'resolved',
    ts: 9,
    type: 'question_resolved',
    requestId: 'req-1',
    kind: 'question',
    status: 'answered',
  }, 'chat');
  assert.deepEqual(closed, [questionNotificationId('wt', 'chat', 'req-1')]);
});

test('store skips system notifications and attention when the exact chat is already focused', async (t) => {
  const fixture = await storeFixture(t);
  const { state, shown, attentionCalls, setFocused, setState } = fixture;
  setFocused(true);
  setState({
    activeWorktree: {
      id: 'wt', projectId: 'proj', path: '/repo/wt', name: 'feature-login',
      branch: 'feat/login', head: 'abc12345', isMain: false, visibility: 'private',
    },
    activeSessionIdByWorktree: { wt: 'chat' },
    centerMode: 'chat',
  });
  state().pushAgentEvent('wt', { id: 'w', ts: 1, type: 'status', state: 'thinking' }, 'chat', 'claude');
  state().pushAgentEvent('wt', { id: 'd', ts: 2, type: 'status', state: 'idle' }, 'chat', 'claude');
  assert.equal(shown.length, 0);
  assert.deepEqual(state().attentionChatKeys, []);
  assert.deepEqual(attentionCalls, []);

  // Switching to another worktree makes the next completion notify and light the indicator.
  setState({ activeWorktree: null });
  state().pushAgentEvent('wt', { id: 'w2', ts: 3, type: 'status', state: 'thinking' }, 'chat', 'claude');
  state().pushAgentEvent('wt', { id: 'd2', ts: 4, type: 'status', state: 'idle' }, 'chat', 'claude');
  assert.equal(shown.length, 1);
  assert.deepEqual(state().attentionChatKeys, [attentionChatKey('wt', 'chat')]);
  assert.deepEqual(attentionCalls, [true]);
});

test('store tracks multiple attention chats and clears the indicator only after all are opened', async (t) => {
  const fixture = await storeFixture(t);
  const { state, shown, attentionCalls, setFocused, setState } = fixture;
  const secondChat = {
    id: 'chat-2', threadId: 'thread-2', worktreeId: 'wt', title: 'Second chat',
    agentType: 'claude' as const, createdAt: 2, updatedAt: 2,
  };
  setState({
    sessionsByWorktree: {
      wt: [
        {
          id: 'chat', threadId: 'thread', worktreeId: 'wt', title: 'Fix login',
          agentType: 'claude', createdAt: 1, updatedAt: 1,
        },
        secondChat,
      ],
    },
    activeSessionIdByWorktree: { wt: 'chat' },
    activeWorktree: null,
    attentionChatKeys: [],
  });
  const push = (event: AgentEvent, chatId: string) =>
    state().pushAgentEvent('wt', event, chatId, 'claude');

  push({ id: 'w1', ts: 1, type: 'status', state: 'thinking' }, 'chat');
  push({ id: 'd1', ts: 2, type: 'status', state: 'idle' }, 'chat');
  assert.deepEqual(state().attentionChatKeys, [attentionChatKey('wt', 'chat')]);
  assert.deepEqual(attentionCalls, [true]);

  push({ id: 'q-work', ts: 3, type: 'status', state: 'thinking' }, 'chat-2');
  push({
    id: 'q1', ts: 4, type: 'question', requestId: 'req-1',
    kind: 'question', question: 'Proceed?',
  }, 'chat-2');
  assert.equal(shown.length, 2);
  assert.deepEqual(state().attentionChatKeys, [
    attentionChatKey('wt', 'chat'),
    attentionChatKey('wt', 'chat-2'),
  ]);
  assert.deepEqual(attentionCalls, [true]);

  // Focusing the window without opening a chat must not clear the dot.
  setFocused(true);
  assert.equal(state().attentionChatKeys.length, 2);
  assert.deepEqual(attentionCalls, [true]);

  const worktree = state().worktreesByProject.proj[0]!;
  await state().selectWorktree(worktree, { id: 'chat' });
  assert.deepEqual(state().attentionChatKeys, [attentionChatKey('wt', 'chat-2')]);
  assert.deepEqual(attentionCalls, [true]);

  await state().selectWorktree(worktree, { id: 'chat-2' });
  assert.deepEqual(state().attentionChatKeys, []);
  assert.deepEqual(attentionCalls, [true, false]);
});

test('store removes attention for a deleted chat', async (t) => {
  const fixture = await storeFixture(t);
  const { state, attentionCalls, setState } = fixture;
  setState({
    sessionsByWorktree: {
      wt: [
        {
          id: 'chat', threadId: 'thread', worktreeId: 'wt', title: 'Fix login',
          agentType: 'claude', createdAt: 1, updatedAt: 1,
        },
        {
          id: 'chat-2', threadId: 'thread-2', worktreeId: 'wt', title: 'Second chat',
          agentType: 'claude', createdAt: 2, updatedAt: 2,
        },
      ],
    },
    activeSessionIdByWorktree: { wt: 'chat-2' },
    activeWorktree: null,
    attentionChatKeys: [],
  });
  state().pushAgentEvent('wt', { id: 'w', ts: 1, type: 'status', state: 'thinking' }, 'chat', 'claude');
  state().pushAgentEvent('wt', { id: 'd', ts: 2, type: 'status', state: 'idle' }, 'chat', 'claude');
  assert.deepEqual(state().attentionChatKeys, [attentionChatKey('wt', 'chat')]);

  state().deleteChatSession('wt', 'chat');
  assert.deepEqual(state().attentionChatKeys, []);
  assert.deepEqual(attentionCalls, [true, false]);
});

test('store opens the target worktree/chat from a notification click and suppresses user-stop notifications', async (t) => {
  const fixture = await storeFixture(t);
  const { state, shown, calls } = fixture;
  await state().openNotificationTarget({ worktreeId: 'wt', chatId: 'chat', requestId: 'req-1' });
  assert.equal(state().activeWorktree?.id, 'wt');
  assert.equal(state().activeSessionIdByWorktree.wt, 'chat');
  assert.equal(state().centerMode, 'chat');

  state().pushAgentEvent('wt', { id: 'w', ts: 1, type: 'status', state: 'thinking' }, 'chat', 'claude');
  await state().stopAgent();
  assert.deepEqual(calls, ['stop:wt']);
  state().pushAgentEvent('wt', { id: 'd', ts: 2, type: 'status', state: 'idle' }, 'chat', 'claude');
  assert.equal(shown.length, 0);
});
