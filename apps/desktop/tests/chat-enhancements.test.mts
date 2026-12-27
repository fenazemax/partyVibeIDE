import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { OpenCode } from '@opencode/client';
import {
  extractTodoItemsFromToolInput,
  parseAgentOutputLine,
} from '@partyvibe/agent-adapters';
import {
  AgentEventSchema,
  redactAgentEvent,
  type AgentEvent,
} from '@partyvibe/shared';
import {
  mapFormToQuestionEvent,
  mapJobToBackgroundTask,
  OpenCodeSessions,
  type OpenCodeInboxUpdate,
} from '../src/daemon/opencode-sessions.ts';
import type { LocalStateStore } from '../src/daemon/store.ts';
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

test('#22 & #23 OpenCodeSessions supports interactive questions, jobs, reasoning, and queue/steer inbox', async (t: TestContext) => {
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

  const run = sessions.run('c1', cwd, 'first', 'mock/org/chat', (e) => events.push(e));
  await flush();
  send('server.connected');
  await flush();

  // Submit queued message to running session + update delivery to steer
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
