import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { OpenCode } from '@opencode/client';
import {
  extractBackgroundTaskFromToolCall,
  extractBackgroundTaskUpdateFromLine,
  extractQuestionFromToolInput,
  extractTodoItemsFromToolInput,
  parseAgentOutputLine,
} from '@partyvibe/agent-adapters';
import {
  AgentEventSchema,
  redactAgentEvent,
  type AgentEvent,
  type PartySessionSnapshot,
} from '@partyvibe/shared';
import {
  mapFormToQuestionEvent,
  mapJobToBackgroundTask,
  OpenCodeSessions,
  type OpenCodeInboxUpdate,
} from '../src/daemon/opencode-sessions.ts';
import type { LocalStateStore } from '../src/daemon/store.ts';
import type { PartyVibeAPI } from '../src/preload/index.ts';
import {
  enqueuePromptItem,
  loadBusySendMode,
  MAX_PROMPT_QUEUE,
  parseBusySendMode,
  removeQueuedPromptItem,
  saveBusySendMode,
  shiftNextLocalQueuedItem,
  updateQueuedItemDelivery,
  type QueuedPromptItem,
} from '../src/renderer/src/store/chatQueue.ts';
import {
  describeToolStep,
  groupEventsIntoTurns,
} from '../src/renderer/src/components/AgentTurnBlock.tsx';

function makeQueued(overrides: Partial<QueuedPromptItem> = {}): QueuedPromptItem {
  return {
    id: overrides.id ?? crypto.randomUUID(),
    chatId: overrides.chatId ?? 'chat-1',
    worktreeId: overrides.worktreeId ?? 'wt-1',
    cwd: overrides.cwd ?? '/repo',
    prompt: overrides.prompt ?? 'hello',
    privateTurn: overrides.privateTurn ?? false,
    agentType: overrides.agentType ?? 'claude',
    model: overrides.model ?? 'claude-sonnet-4-5',
    effort: overrides.effort ?? 'medium',
    delivery: overrides.delivery ?? 'queue',
    status: overrides.status ?? 'queued',
    createdAt: overrides.createdAt ?? 1,
    ...overrides,
  };
}

test('#22 busySendMode defaults to queue and persists cleanly', () => {
  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v); },
  };
  assert.equal(loadBusySendMode(storage), 'queue');
  assert.equal(parseBusySendMode('invalid'), 'queue');
  saveBusySendMode('steer', storage);
  assert.equal(loadBusySendMode(storage), 'steer');
  saveBusySendMode('ask', storage);
  assert.equal(loadBusySendMode(storage), 'ask');
});

test('#22 prompt queue preserves FIFO, snapshot params, limit, remove, promote, and skips opencode inbox items', () => {
  let queue: QueuedPromptItem[] = [];
  const first = makeQueued({ id: '1', prompt: 'first', agentType: 'claude', model: 'm1', effort: 'high' });
  const ocItem = makeQueued({ id: '2', prompt: 'oc', agentType: 'opencode', inboxId: 'inb-1' });
  const third = makeQueued({ id: '3', prompt: 'third', agentType: 'codex', model: 'o3', effort: 'low' });

  for (const item of [first, ocItem, third]) {
    const res = enqueuePromptItem(queue, item, 3);
    assert.equal(res.ok, true);
    queue = res.queue;
  }
  const overflow = enqueuePromptItem(queue, makeQueued({ id: '4' }), 3);
  assert.equal(overflow.ok, false);
  assert.equal(MAX_PROMPT_QUEUE, 20);

  const promoted = updateQueuedItemDelivery(queue, '2', 'steer');
  assert.equal(promoted[1]?.delivery, 'steer');

  const shifted1 = shiftNextLocalQueuedItem(promoted);
  assert.equal(shifted1.next?.id, '1');
  assert.equal(shifted1.next?.model, 'm1');
  assert.equal(shifted1.next?.effort, 'high');

  // Next local shift skips opencode item with inboxId and picks '3'
  const shifted2 = shiftNextLocalQueuedItem(shifted1.rest);
  assert.equal(shifted2.next?.id, '3');
  assert.equal(shifted2.rest.length, 1);
  assert.equal(shifted2.rest[0]?.id, '2');

  const removed = removeQueuedPromptItem(shifted2.rest, '2');
  assert.equal(removed.removed?.id, '2');
  assert.equal(removed.queue.length, 0);
});

function party(spaceId = 'room', worktreeId = 'published'): PartySessionSnapshot {
  return {
    connected: true, serverUrl: 'http://127.0.0.1', activeSpaceId: spaceId,
    user: { id: 'self', username: 'local', tag: '0001', handle: 'local#0001', avatarColor: '#888888', online: true },
    friends: [], incomingRequests: [], outgoingRequests: [],
    spaces: [{
      id: spaceId, name: spaceId, ownerId: 'self', inviteCode: 'test', members: [], chatMessages: [],
      worktrees: [{
        id: worktreeId, localId: 'wt', spaceId, visibility: 'party', isOnline: true,
        ownerId: 'self', ownerHandle: 'local#0001', ownerColor: '#888888', agentStatus: 'thinking',
        projectName: 'repo', name: 'main', branch: 'main', lastSeenAt: 1,
        diffSummary: [], sharedPorts: [], watchers: [], whitelistedScripts: [],
      }],
    }],
  };
}

async function busyChat(t: TestContext, agentType: 'claude' | 'opencode' = 'claude') {
  const sent: Parameters<PartyVibeAPI['runAgentPrompt']>[0][] = [];
  const stopped: string[] = [];
  const api: Partial<PartyVibeAPI> = {
    runAgentPrompt: async (opts) => { sent.push(opts); return { ok: true }; },
    stopAgent: async (id) => { stopped.push(id); return { ok: true }; },
  };
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { partyvibe: api } });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  const { useAdeStore, currentThreadTarget } = await import('../src/renderer/src/store/adeStore.ts');
  const state = useAdeStore.getState;
  const initial = state();
  t.after(() => useAdeStore.setState(initial));
  useAdeStore.setState({
    party: party(), selectedAgent: agentType, busySendMode: 'queue',
    activeWorktree: { id: 'wt', projectId: 'repo', path: '/workspace/a', name: 'main',
      branch: 'main', head: '12345678', isMain: true, visibility: 'party' },
    sessionsByWorktree: { wt: [{ id: 'chat', worktreeId: 'wt', threadId: 'thread', agentType,
      title: 'Chat', createdAt: 1, updatedAt: 1 }] },
    activeSessionIdByWorktree: { wt: 'chat' },
    setToast: (toast) => useAdeStore.setState({ toast }),
  });
  const status = (value: 'thinking' | 'idle') =>
    state().pushAgentEvent('wt', { id: value, type: 'status', ts: 1, state: value }, 'chat', agentType);
  status('thinking');
  return {
    api, state, sent, stopped, target: () => currentThreadTarget(state()),
    queue: () => state().promptQueueByChat.chat ?? [],
    idle: async () => { status('idle'); await flush(); },
  };
}

test('local prompts stay local on drain and steer even after the worktree is published', async (t) => {
  const { state, sent, stopped, queue, idle, target } = await busyChat(t);
  state().setPartySnapshot({ ...party(), connected: false });
  await state().sendPrompt('drain locally');
  await state().sendPrompt('steer locally');
  state().setPartySnapshot(party());
  assert.ok(target());
  await state().sendPrompt('private turn', true);
  await state().sendPrompt('password=');
  assert.deepEqual(queue().map((item) => item.audience), [undefined, undefined, undefined, undefined]);

  await state().promoteQueuedPromptToSteer('chat', queue()[1]!.id);
  assert.deepEqual(stopped, ['wt']);
  for (let i = 0; i < 3; i++) await idle();
  assert.deepEqual(sent.map(({ prompt, delivery, share }) => [prompt, delivery, share]), [
    ['steer locally', 'steer', undefined], ['drain locally', 'queue', undefined],
    ['private turn', 'queue', undefined], ['password=', 'queue', undefined],
  ]);
});

test('shared queue holds the original space and relay worktree across idle and explicit resume', async (t) => {
  const { state, sent, queue, idle } = await busyChat(t);
  await state().sendPrompt('for this room');
  const original = {
    serverUrl: 'http://127.0.0.1', ownerId: 'self', spaceId: 'room', worktreeId: 'published',
    thread: { id: 'claude_thread', agentType: 'claude' },
  };
  const [item] = queue();
  assert.deepEqual(item?.audience, { target: original, version: state().audienceVersion });
  state().setPartySnapshot(party('other'));
  await idle();
  assert.equal(state().queuePausedByChat.chat, 'stopped');
  await state().resumePromptQueue('chat');
  state().setPartySnapshot(party('room', 'replacement'));
  await state().resumePromptQueue('chat');
  assert.deepEqual(queue(), [item]);
  assert.equal(sent.length, 0);
  state().setPartySnapshot(party());
  await state().resumePromptQueue('chat');
  assert.deepEqual(sent.map(({ worktreeId, share }) => [worktreeId, share]), [['wt', original]]);
  assert.equal(queue().length, 0);
});

test('reconnecting to the same audience still requires an explicit resume', async (t) => {
  const { state, sent, idle, target } = await busyChat(t);
  await state().sendPrompt('hold after reconnect');
  state().setPartySnapshot({ ...party(), connected: false });
  state().setPartySnapshot(party());
  await idle();
  assert.equal(sent.length, 0);
  assert.equal(state().queuePausedByChat.chat, 'stopped');
  await state().resumePromptQueue('chat');
  assert.deepEqual(sent.map((opts) => opts.share), [target()]);
});

test('queued steer checks the audience both before and after stopping the CLI', async (t) => {
  const { state, sent, stopped, queue } = await busyChat(t);
  await state().sendPrompt('steer here');
  const item = queue()[0]!;
  state().setPartySnapshot(party('room', 'replacement'));
  await state().promoteQueuedPromptToSteer('chat', item.id);
  assert.deepEqual(stopped, []);
  assert.deepEqual(queue(), [item]);

  state().setPartySnapshot(party());
  const steering = state().promoteQueuedPromptToSteer('chat', item.id);
  assert.deepEqual(stopped, ['wt']);
  state().setPartySnapshot(party('other'));
  await steering;
  assert.equal(sent.length, 0);
  assert.deepEqual(queue(), [item]);
  assert.equal(state().queuePausedByChat.chat, 'stopped');
  assert.equal(state().runningChatByWorktree.wt, undefined);
  assert.equal(state().agentStatusByWorktree.wt, 'idle');
});

test('direct CLI steer does not retarget while the stop is in flight', async (t) => {
  const { state, sent, stopped } = await busyChat(t);
  const steering = state().sendPrompt('steer here', false, undefined, 'steer');
  state().setPartySnapshot(party('other'));
  await assert.rejects(steering, /Аудитория/);
  assert.deepEqual(stopped, ['wt']);
  assert.equal(sent.length, 0);
  assert.equal(state().runningChatByWorktree.wt, undefined);
});

test('#6 parseAgentOutputLine produces distinct chronological thinking blocks and #23 extracts todo_list', () => {
  const agyStep1 = parseAgentOutputLine(
    JSON.stringify({ event: 'step_update', step_update: { step_index: 1, step_type: 'thinking', text_delta: 'plan A' } }),
    'm1',
  );
  const agyTool = parseAgentOutputLine(
    JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 2,
        step_type: 'tool',
        tool_name: 'TodoWrite',
        state: 'DONE',
        input: { todos: [{ id: 't1', content: 'Fix bug', status: 'in_progress' }] },
      },
    }),
    'm1',
  );
  const agyStep3 = parseAgentOutputLine(
    JSON.stringify({ event: 'step_update', step_update: { step_index: 3, step_type: 'thinking', text_delta: 'plan B' } }),
    'm1',
  );

  assert.equal(agyStep1[0]?.type, 'thinking');
  assert.equal(agyStep3[0]?.type, 'thinking');
  if (agyStep1[0]?.type === 'thinking' && agyStep3[0]?.type === 'thinking') {
    assert.notEqual(agyStep1[0].messageId, agyStep3[0].messageId);
  }
  assert.equal(agyTool.some((e) => e.type === 'todo_list'), true);

  const claudeBlocks = parseAgentOutputLine(
    JSON.stringify({
      type: 'assistant',
      message: {
        id: 'msg-1',
        content: [
          { type: 'thinking', thinking: 'first thought' },
          { type: 'tool_use', id: 'c1', name: 'Read', input: { file_path: '/src/app.ts' } },
          { type: 'thinking', thinking: 'second thought' },
        ],
      },
    }),
    'm2',
  );
  const claudeThinkIds = claudeBlocks
    .filter((e): e is Extract<AgentEvent, { type: 'thinking' }> => e.type === 'thinking')
    .map((e) => e.messageId);
  assert.equal(claudeThinkIds.length, 2);
  assert.notEqual(claudeThinkIds[0], claudeThinkIds[1]);

  assert.deepEqual(describeToolStep('view_file', '/repo/src/App.tsx'), {
    icon: 'read',
    label: 'Прочитано',
    detail: 'App.tsx',
  });
  assert.deepEqual(describeToolStep('grep_search', 'pushAgentEvent'), {
    icon: 'search',
    label: 'Ищет',
    detail: 'pushAgentEvent',
  });
  assert.deepEqual(describeToolStep('bash', 'pnpm test'), {
    icon: 'shell',
    label: '',
    detail: 'pnpm test',
  });
});

test('#23 AgentEventSchema validates and redactAgentEvent redacts new HUD/question events', () => {
  const secret = 'sk-proj-1234567890abcdefghij1234567890';
  const events: AgentEvent[] = [
    {
      id: 'q1',
      ts: 1,
      type: 'question',
      requestId: 'req-1',
      kind: 'permission',
      header: 'Запрос',
      question: `Run with ${secret}`,
      resources: [`API_KEY=${secret}`],
      allowAlways: true,
    },
    {
      id: 'qr1',
      ts: 2,
      type: 'question_resolved',
      requestId: 'req-1',
      kind: 'permission',
      status: 'approved',
      question: `Token ${secret}`,
      answerSummary: `Used ${secret}`,
    },
    {
      id: 'td1',
      ts: 3,
      type: 'todo_list',
      items: [{ id: '1', content: `Rotate ${secret}`, status: 'in_progress' }],
    },
    {
      id: 'bg1',
      ts: 4,
      type: 'background_tasks',
      tasks: [
        {
          id: 'j1',
          kind: 'shell',
          title: `Shell ${secret}`,
          command: `TOKEN=${secret} npm test`,
          status: 'running',
          startedAt: 100,
        },
      ],
    },
  ];

  for (const ev of events) {
    assert.equal(AgentEventSchema.safeParse(ev).success, true);
    const redacted = JSON.stringify(redactAgentEvent(ev));
    assert.equal(redacted.includes(secret), false);
    assert.equal(redacted.includes('[REDACTED_SECRET]'), true);
  }
});

test('#23 & #6 groupEventsIntoTurns ignores HUD events and preserves chronological reasoning + question_resolved', () => {
  const events: AgentEvent[] = [
    { id: 'u1', ts: 1, type: 'user_message', text: 'do work' },
    { id: 'td1', ts: 2, type: 'todo_list', items: [{ id: '1', content: 'step 1', status: 'in_progress' }] },
    { id: 'bg1', ts: 3, type: 'background_tasks', tasks: [] },
    { id: 'q1', ts: 4, type: 'question', requestId: 'r1', kind: 'permission', question: 'allow?' },
    { id: 't1', ts: 5, type: 'thinking', messageId: 'm:1', delta: 'thought 1' },
    { id: 'c1', ts: 6, type: 'tool_call', callId: 'call1', name: 'read', inputSummary: 'a.ts', status: 'done' },
    { id: 'qr1', ts: 7, type: 'question_resolved', requestId: 'r1', kind: 'permission', status: 'approved', answerSummary: 'Разрешено' },
    { id: 't2', ts: 8, type: 'thinking', messageId: 'm:2', delta: 'thought 2' },
    { id: 'a1', ts: 9, type: 'assistant_text', messageId: 'a:1', delta: 'done', done: true },
  ];

  const turns = groupEventsIntoTurns(events);
  assert.equal(turns.length, 1);
  assert.deepEqual(
    turns[0]!.steps.map((s) => s.kind),
    ['thinking', 'tool', 'question_resolved', 'thinking'],
  );

  // Standalone HUD events must not create phantom turns
  const hudOnly = groupEventsIntoTurns([
    { id: 'td2', ts: 10, type: 'todo_list', items: [] },
    { id: 'bg2', ts: 11, type: 'background_tasks', tasks: [] },
    { id: 'q2', ts: 12, type: 'question', requestId: 'r2', kind: 'question', question: '?' },
  ]);
  assert.equal(hudOnly.length, 0);
});

test('#23 mapFormToQuestionEvent, mapJobToBackgroundTask, and extractTodoItemsFromToolInput', () => {
  const q = mapFormToQuestionEvent(
    {
      id: 'f1',
      sessionID: 's1',
      title: 'Выбери вариант',
      fields: [
        {
          key: 'choice',
          title: 'Какой фреймворк?',
          type: 'multiselect',
          options: [{ label: 'React', value: 'react', description: 'UI' }],
        } as never,
      ],
    },
    { id: 'ev1', ts: 10 },
  );
  assert.equal(q.requestId, 'f1');
  assert.equal(q.multiple, true);
  assert.equal(q.options?.[0]?.label, 'React');

  const job = mapJobToBackgroundTask({
    kind: 'shell',
    id: 'job-1',
    sessionID: 's1',
    status: 'running',
    command: 'pnpm test',
    shellID: 'sh-1',
    time: { created: 1000 },
  } as never);
  assert.equal(job.kind, 'shell');
  assert.equal(job.command, 'pnpm test');
  assert.equal(job.status, 'running');

  const todos = extractTodoItemsFromToolInput('todowrite', {
    todos: [
      { id: '1', content: 'A', status: 'done' },
      { id: '2', content: 'B', status: 'in_progress' },
    ],
  });
  assert.deepEqual(todos, [
    { id: '1', content: 'A', status: 'completed' },
    { id: '2', content: 'B', status: 'in_progress' },
  ]);
  assert.equal(extractTodoItemsFromToolInput('bash', { command: 'ls' }), null);
});

function mockOpenCode(t: TestContext) {
  const cwd = '/workspace/a';
  const model = { providerID: 'mock', id: 'org/chat' };
  const saved: Record<string, string> = {};
  const store = {
    getState: () => ({ openCodeSessions: saved }),
    setOpenCodeSession(id: string, value: string | null) {
      if (value) saved[id] = value;
      else delete saved[id];
    },
  } as LocalStateStore;
  const session = { id: 's', location: { directory: cwd }, model, time: {} };
  const calls: Array<{ path: string; body: unknown }> = [];
  let feed: ReadableStreamDefaultController<Uint8Array>;

  const routes: Record<string, (body: unknown) => unknown> = {
    session: () => ({ data: session }),
    'session/active': () => ({ data: {} }),
    'session/s': () => ({ data: session }),
    'session/s/prompt': (body) => ({
      data: { id: (body as { delivery?: string })?.delivery ? 'inb-2' : 'user-1', sessionID: 's', time: { created: 42 }, type: 'user' },
    }),
    'session/s/inbox/inb-2': () => undefined,
    'session/s/interrupt': () => ({ interrupted: true }),
    'permission/s/perm-1/reply': () => undefined,
    'session/s/form/form-1/reply': () => undefined,
  };

  const client = OpenCode.make({
    baseUrl: 'http://mock.invalid',
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const path = url.pathname.replace(/^\/api\//, '');
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ path, body });
      if (path === 'event') {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            feed = controller;
            init!.signal!.addEventListener('abort', () => controller.error(init!.signal!.reason), { once: true });
          },
        });
        return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
      }
      const res = routes[path]?.(body);
      return res === undefined ? new Response(null, { status: 204 }) : Response.json(res);
    },
  });

  const inboxUpdates: OpenCodeInboxUpdate[] = [];
  const sessions = new OpenCodeSessions(
    store,
    async () => false,
    async () => client,
    {
      interactiveQuestions: true,
      onInboxEvent: (_chatId, update) => inboxUpdates.push(update),
    },
  );
  t.after(() => sessions.stopAll());

  const events: AgentEvent[] = [];
  let seq = 0;
  const send = (type: string, data: Record<string, unknown> = {}) => {
    const payload = type === 'server.connected' ? {} : type === 'experimental.job.updated' || type === 'form.created' ? data : { sessionID: 's', ...data };
    feed.enqueue(Buffer.from(`data: ${JSON.stringify({ id: `e-${++seq}`, created: seq, type, data: payload })}\n\n`));
  };
  return { sessions, cwd, calls, send, events, inboxUpdates };
}

test('OpenCode inbox rejects a different audience before submission and keeps accepted items scoped', async (t) => {
  const { api, state, target, queue, stopped } = await busyChat(t, 'opencode');
  const { sessions, cwd, calls, send, events } = mockOpenCode(t);
  const original = target();
  assert.ok(original);
  const run = sessions.run('chat', cwd, 'first', 'mock/org/chat', (e) => events.push(e), undefined, original);
  await flush();
  send('server.connected');
  await flush();

  api.runAgentPrompt = async ({ chatId, prompt, delivery, share }) => {
    assert.ok(delivery);
    return { ok: true, ...await sessions.submitToRunning(chatId, prompt, delivery, undefined, share) };
  };
  api.openCodeInboxUpdate = async ({ chatId, inboxId, delivery }) => {
    await sessions.updateInboxDelivery(chatId, inboxId, delivery);
    return { ok: true };
  };
  await assert.rejects(state().sendPrompt('private', true), /Видимость/);
  await assert.rejects(state().sendPrompt('password=', false, undefined, 'steer'), /Видимость/);
  state().setPartySnapshot(party('other'));
  await assert.rejects(state().sendPrompt('other room'), /Видимость/);
  state().setPartySnapshot(party('room', 'replacement'));
  await assert.rejects(state().sendPrompt('other publication'), /Видимость/);
  assert.equal(queue().length, 0);
  assert.equal(calls.filter(({ path }) => path === 'session/s/prompt').length, 1);

  state().setPartySnapshot(party());
  await state().sendPrompt('same audience');
  const item = queue()[0]!;
  assert.equal(item.inboxId, 'inb-2');
  assert.deepEqual(item.audience?.target, original);
  state().setPartySnapshot(party('room', 'replacement'));
  await state().promoteQueuedPromptToSteer('chat', item.id);
  assert.equal(queue()[0]?.delivery, 'queue');
  assert.equal(calls.some(({ path }) => path.includes('/inbox/')), false);
  state().setPartySnapshot(party());
  await state().promoteQueuedPromptToSteer('chat', item.id);
  assert.equal(queue()[0]?.delivery, 'steer');
  assert.equal(calls.filter(({ path }) => path === 'session/s/inbox/inb-2').length, 1);
  assert.deepEqual(stopped, []);
  send('session.inbox.delivered', { inboxID: 'inb-2' });
  send('session.execution.succeeded');
  await run;
  assert.deepEqual(events.filter((e) => e.type === 'user_message').map((e) => e.text), ['first', 'same audience']);
  state().handleOpenCodeInbox('chat', { type: 'delivered', inboxId: 'inb-2' });
  await assert.rejects(state().sendPrompt('late delivery'), /не активна/);
  assert.equal(queue().length, 0);
  assert.equal(calls.filter(({ path }) => path === 'session/s/prompt').length, 2);
});

test('#22 & #23 OpenCodeSessions supports interactive questions, jobs, reasoning, and queue/steer inbox', async (t: TestContext) => {
  const { sessions, cwd, send, events, inboxUpdates } = mockOpenCode(t);
  const run = sessions.run('c1', cwd, 'first', 'mock/org/chat', (e) => events.push(e));
  await flush();
  send('server.connected');
  await flush();

  // Submit queued message to running session + update delivery to steer
  await assert.rejects(sessions.submitToRunning('c1', 'shared', 'steer', undefined, {
    serverUrl: 'http://127.0.0.1', ownerId: 'self', spaceId: 'room', worktreeId: 'published',
    thread: { id: 'opencode_thread', agentType: 'opencode' },
  }), /Видимость/);
  const queued = await sessions.submitToRunning('c1', 'follow-up', 'queue');
  assert.equal(queued.inboxId, 'inb-2');
  await sessions.updateInboxDelivery('c1', 'inb-2', 'steer');

  // Reasoning, todo tool, background job, permission, form, inbox delivered
  send('session.reasoning.delta', { assistantMessageID: 'm1', ordinal: 0, delta: 'thinking...' });
  send('session.tool.input.started', { id: 't1', name: 'todowrite' });
  send('session.tool.called', { id: 't1', input: { todos: [{ id: '1', content: 'Task', status: 'in_progress' }] }, executed: true });
  send('experimental.job.updated', {
    info: { kind: 'shell', id: 'j1', sessionID: 's', status: 'running', command: 'npm test', shellID: 'sh1', time: { created: 10 } },
  });
  send('permission.asked', { id: 'perm-1', action: 'tool.use', resources: ['bash'], save: ['bash'] });
  send('form.created', {
    form: { id: 'form-1', sessionID: 's', title: 'Confirm', fields: [{ key: 'ok', type: 'string', title: 'Proceed?' }] },
  });
  send('session.inbox.delivered', { inboxID: 'inb-2' });
  await flush();

  await sessions.replyPermission('c1', 'perm-1', 'always');
  await sessions.replyForm('c1', 'form-1', { ok: 'yes' }, 'yes');

  send('session.execution.succeeded');
  await run;

  assert.equal(events.some((e) => e.type === 'thinking' && e.delta === 'thinking...'), true);
  assert.equal(events.some((e) => e.type === 'todo_list' && e.items.length === 1), true);
  assert.equal(events.some((e) => e.type === 'background_tasks' && e.tasks.length === 1), true);
  assert.equal(events.some((e) => e.type === 'question' && e.requestId === 'perm-1' && e.allowAlways), true);
  assert.equal(events.some((e) => e.type === 'question' && e.requestId === 'form-1'), true);
  assert.equal(events.some((e) => e.type === 'question_resolved' && e.requestId === 'perm-1' && e.status === 'approved_always'), true);
  assert.equal(events.some((e) => e.type === 'question_resolved' && e.requestId === 'form-1' && e.status === 'answered'), true);
  assert.equal(events.some((e) => e.type === 'user_message' && e.text === 'follow-up' && e.delivery === 'steer'), true);
  assert.equal(inboxUpdates.some((u) => u.type === 'delivered' && u.inboxId === 'inb-2'), true);
});

test('#35 parses agy tool_info.parameters for update_steps, ask_question, invoke_subagent, and tool_info.output', () => {
  const stepsLine = JSON.stringify({
    event: 'step_update',
    step_update: {
      step_index: 2,
      state: 'DONE',
      step_type: 'tool',
      tool_name: 'update_steps',
      tool_info: {
        name: 'update_steps',
        parameters: {
          steps: [
            { status: 'in_progress', title: 'Inspect Canvas overlay' },
            { status: 'pending', title: 'Fix scroll container' },
          ],
        },
        output: 'OK',
      },
    },
  });
  const stepEvents = parseAgentOutputLine(stepsLine, 'm-agy-1');
  const todoEv = stepEvents.find((e) => e.type === 'todo_list');
  assert.ok(todoEv && todoEv.type === 'todo_list');
  assert.deepEqual(todoEv.items, [
    { id: 'todo-1', content: 'Inspect Canvas overlay', status: 'in_progress' },
    { id: 'todo-2', content: 'Fix scroll container', status: 'pending' },
  ]);
  const resEv = stepEvents.find((e) => e.type === 'tool_result');
  assert.ok(resEv && resEv.type === 'tool_result');
  assert.equal(resEv.outputSnippet, 'OK');

  const askLine = JSON.stringify({
    event: 'step_update',
    step_update: {
      step_index: 3,
      state: 'ACTIVE',
      step_type: 'tool',
      tool_name: 'ask_question',
      tool_info: {
        name: 'ask_question',
        parameters: {
          questions: [
            {
              question: 'Choose UI mode',
              is_multi_select: false,
              options: ['(Recommended) Modal', 'Inline'],
            },
            {
              question: 'Pick features',
              is_multi_select: true,
              options: ['Canvas', 'HUD'],
            },
          ],
        },
      },
    },
  });
  const askEvents = parseAgentOutputLine(askLine, 'm-agy-1');
  const qEv = askEvents.find((e) => e.type === 'question');
  assert.ok(qEv && qEv.type === 'question');
  assert.equal(qEv.fields?.length, 2);
  assert.equal(qEv.fields?.[0]?.type, 'select');
  assert.equal(qEv.fields?.[0]?.allowCustom, true);
  assert.equal(qEv.fields?.[1]?.type, 'multiselect');

  const subagentLine = JSON.stringify({
    event: 'step_update',
    step_update: {
      step_index: 4,
      state: 'ACTIVE',
      step_type: 'tool',
      tool_name: 'invoke_subagent',
      tool_info: {
        name: 'invoke_subagent',
        parameters: {
          Role: 'Codebase Researcher',
          TypeName: 'research',
          Prompt: 'Inspect canvas layout',
        },
      },
    },
  });
  const bg = extractBackgroundTaskUpdateFromLine(subagentLine, 5000);
  assert.ok(bg);
  assert.equal(bg.kind, 'subagent');
  assert.equal(bg.title, 'Codebase Researcher');
  assert.equal(bg.status, 'running');
});

test('#35 parses Claude AskUserQuestion and background Task/Bash tools, and OpenCode custom form fields', () => {
  const claudeAskLine = JSON.stringify({
    type: 'assistant',
    message: {
      id: 'msg-ask',
      content: [
        {
          type: 'tool_use',
          id: 'toolu_ask_1',
          name: 'AskUserQuestion',
          input: {
            questions: [
              {
                header: 'Storage',
                question: 'Which backend should we use?',
                multiSelect: false,
                options: [
                  { label: 'SQLite (Recommended)', description: 'Zero setup' },
                  { label: 'Postgres', description: 'Remote server' },
                ],
              },
            ],
          },
        },
      ],
    },
  });
  const events = parseAgentOutputLine(claudeAskLine, 'm-claude-1');
  const qEv = events.find((e) => e.type === 'question');
  assert.ok(qEv && qEv.type === 'question');
  assert.equal(qEv.requestId, 'toolu_ask_1');
  assert.equal(qEv.options?.length, 2);
  assert.equal(qEv.allowCustom, true);

  const claudeBgLine = JSON.stringify({
    type: 'assistant',
    message: {
      id: 'msg-bg',
      content: [
        {
          type: 'tool_use',
          id: 'toolu_bg_1',
          name: 'Bash',
          input: {
            command: 'pnpm test',
            description: 'Run test suite',
            run_in_background: true,
          },
        },
      ],
    },
  });
  const bgTask = extractBackgroundTaskUpdateFromLine(claudeBgLine, 1234);
  assert.ok(bgTask);
  assert.equal(bgTask.kind, 'shell');
  assert.equal(bgTask.title, 'Run test suite');
  assert.equal(bgTask.command, 'pnpm test');

  const formEv = mapFormToQuestionEvent(
    {
      id: 'f-multi',
      sessionID: 's1',
      title: 'Grill me',
      fields: [
        {
          key: 'q1',
          title: 'Scope',
          type: 'string',
          options: [{ label: 'Minimal', value: 'minimal' }],
          custom: true,
        } as never,
        {
          key: 'q2',
          title: 'Platforms',
          type: 'multiselect',
          options: [{ label: 'Windows', value: 'win' }, { label: 'macOS', value: 'mac' }],
          custom: true,
        } as never,
      ],
    },
    { id: 'ev-f', ts: 20 },
  );
  assert.equal(formEv.fields?.length, 2);
  assert.equal(formEv.fields?.[0]?.allowCustom, true);
  assert.equal(formEv.fields?.[1]?.allowCustom, true);
  assert.equal(extractQuestionFromToolInput('read_file', { path: 'a.ts' }, 'c1', { id: 'e1', ts: 1 }), null);
});

test('#35 replyAgentQuestion resolves CLI agent questions locally and sends formatted answers back', async (t) => {
  const { state, sent, idle } = await busyChat(t, 'claude');
  await idle();
  state().pushAgentEvent(
    'wt',
    {
      id: 'q-cli-1',
      ts: 10,
      type: 'question',
      requestId: 'toolu_q1',
      kind: 'question',
      header: 'Вопросы агента (2)',
      question: 'Ответьте на вопросы агента (2)',
      fields: [
        { key: 'q1', title: 'Mode', type: 'select', options: [{ label: 'Modal', value: 'Modal' }], allowCustom: true },
        { key: 'q2', title: 'Scope', type: 'multiselect', options: [{ label: 'HUD', value: 'HUD' }], allowCustom: true },
      ],
    },
    'chat',
    'claude',
  );
  assert.equal(state().pendingQuestionsByChat.chat?.length, 1);

  await state().replyAgentQuestion({
    chatId: 'chat',
    requestId: 'toolu_q1',
    kind: 'question',
    answer: { q1: 'Modal', q2: ['HUD'] },
    answerSummary: '1. Modal · 2. HUD',
    replyText: '1. Mode: Modal\n2. Scope: HUD',
  });
  assert.equal(state().pendingQuestionsByChat.chat?.length ?? 0, 0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.prompt, '1. Mode: Modal\n2. Scope: HUD');
});

test('#153 subagent metadata extraction, model fallback, and secret redaction', () => {
  const explicit = extractBackgroundTaskFromToolCall(
    'invoke_subagent',
    { Role: 'Codebase Auditor', Model: 'gemini-2.5-pro', Prompt: 'Audit auth flow' },
    'call-1',
    'running',
    1000,
    { model: 'claude-sonnet-4', agentType: 'agy' },
  );
  assert.ok(explicit);
  assert.equal(explicit.kind, 'subagent');
  assert.equal(explicit.role, 'Codebase Auditor');
  assert.equal(explicit.model, 'gemini-2.5-pro');
  assert.equal(explicit.agentType, 'agy');
  assert.equal(explicit.description, 'Audit auth flow');

  const inherited = extractBackgroundTaskFromToolCall(
    'Task',
    { subagent_type: 'general', model: 'inherit', description: 'Run tests' },
    'call-2',
    'running',
    2000,
    { model: 'claude-sonnet-4', agentType: 'claude' },
  );
  assert.ok(inherited);
  assert.equal(inherited.role, 'general');
  assert.equal(inherited.model, 'claude-sonnet-4');
  assert.equal(inherited.agentType, 'claude');

  const opencodeJob = mapJobToBackgroundTask(
    {
      id: 'job-sub-1',
      sessionID: 'sess-1',
      kind: 'subagent',
      title: 'Explore',
      agent: 'explore',
      description: 'Find routes',
      status: 'running',
      progress: { message: 'grep tests' },
      time: { created: 3000 },
    } as Parameters<typeof mapJobToBackgroundTask>[0],
    { model: 'openai/gpt-5.2' },
  );
  assert.equal(opencodeJob.role, 'explore');
  assert.equal(opencodeJob.model, 'openai/gpt-5.2');
  assert.equal(opencodeJob.progress, 'grep tests');

  const ev: AgentEvent = {
    id: 'ev-sub-1',
    ts: 4000,
    type: 'background_tasks',
    tasks: [
      {
        ...explicit,
        resultSnippet: 'Found API_KEY=sk-1234567890abcdef1234567890abcdef',
      },
    ],
  };
  assert.ok(AgentEventSchema.safeParse(ev).success);
  const redacted = redactAgentEvent(ev);
  assert.equal(redacted.type, 'background_tasks');
  assert.ok(!redacted.tasks[0].resultSnippet?.includes('sk-1234567890abcdef1234567890abcdef'));
});
