import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { OpenCode } from '@opencode/client';
import type { AgentEvent } from '@partyvibe/shared';
import { modelRef, OpenCodeSessions } from '../src/daemon/opencode-sessions.ts';
import type { LocalStateStore } from '../src/daemon/store.ts';

const cwd = '/workspace/a';
const model = { providerID: 'mock', id: 'org/chat' };
const selection = 'mock/org/chat';
const inbox = { id: 'user', sessionID: 's', time: { created: 42 }, type: 'user' };
type Call = { path: string; query: URLSearchParams; body: unknown; signal: AbortSignal };

// Exercise the installed V2 client's lazy subscription, queue and abort behavior.
// Only the in-memory fetch below is reachable; no service or real store is used.
function fixture(t: TestContext, approve: ConstructorParameters<typeof OpenCodeSessions>[1] = async () => false) {
  const saved: Record<string, string> = {};
  const store = {
    getState: () => ({ openCodeSessions: saved }),
    setOpenCodeSession(id: string, value: string | null) {
      if (value) saved[id] = value;
      else delete saved[id];
    },
  } as LocalStateStore;
  const session = { id: 's', location: { directory: cwd }, model, time: {} };
  const routes: Record<string, (call: Call) => unknown> = {
    session: () => ({ data: session }),
    'session/active': () => ({ data: {} }),
    'session/s': () => ({ data: session }),
    'session/s/prompt': () => ({ data: inbox }),
    'session/s/interrupt': () => ({ interrupted: true }),
    'session/s/model': () => undefined,
  };
  const calls: Call[] = [];
  let feed: ReadableStreamDefaultController<Uint8Array>;
  const client = OpenCode.make({
    baseUrl: 'http://mock.invalid',
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const path = url.pathname.replace(/^\/api\//, '');
      const signal = init!.signal!;
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const call = { path, query: url.searchParams, body, signal };
      calls.push(call);
      if (path === 'event') {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            feed = controller;
            signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
          },
        });
        return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
      }
      const response = await routes[path](call);
      if (response instanceof Response) return response;
      return response === undefined ? new Response(null, { status: 204 }) : Response.json(response);
    },
  });
  const sessions = new OpenCodeSessions(store, approve, async () => client);
  t.after(() => sessions.stopAll());
  const events: AgentEvent[] = [];
  let seq = 0;
  function send(type: string, fields = {}) {
    const data = type === 'server.connected' ? {} : { sessionID: 's', ...fields };
    const event = { id: `evt-${++seq}`, created: seq, type, data };
    feed.enqueue(Buffer.from(`data: ${JSON.stringify(event)}\n\n`));
  }
  return {
    sessions, saved, routes, calls, events, session, send,
    run: (selected = selection) => sessions.run('a', cwd, 'hello', selected, (e) => events.push(e)),
    states: () => events.map((e) => e.type === 'status' ? e.state : e.type),
    paths: () => calls.map((c) => c.path),
    close: () => feed.close(),
    keepAlive: () => feed.enqueue(Buffer.from(': keepalive\n\n')),
  };
}

test('waits for server.connected, submits once and drains fast events after the prompt acknowledgement', async (t) => {
  const f = fixture(t);
  const ack = Promise.withResolvers<void>();
  f.routes['session/s/prompt'] = async () => { await ack.promise; return { data: inbox }; };
  const run = f.run();
  await flush();
  assert.deepEqual(f.paths(), ['session', 'event']);
  f.send('server.connected');
  f.send('server.connected');
  const part = { assistantMessageID: 'm', ordinal: 0 };
  f.send('session.text.delta', { ...part, delta: 'Hi' });
  f.send('session.text.ended', { ...part, text: 'Hi!' });
  f.send('session.tool.input.started', { id: 'c', name: 'read' });
  f.send('session.tool.called', { id: 'c' });
  f.send('session.tool.success', { id: 'c' });
  f.send('session.text.ended', { ...part, ordinal: 2, text: 'Done' });
  f.send('session.execution.succeeded');
  await flush();
  assert.deepEqual(f.states(), ['thinking']);
  assert.deepEqual(f.calls.at(-1)?.body, { text: 'hello' });
  ack.resolve();
  await run;
  assert.deepEqual(f.paths(), ['session', 'event', 'session/s/prompt']);
  assert.equal(f.calls[1].signal.aborted, true);
  assert.deepEqual(f.states(), ['thinking', 'user_message', 'assistant_text', 'assistant_text',
    'tool_running', 'tool_call', 'tool_result', 'thinking', 'assistant_text', 'idle']);
  assert.deepEqual(f.events[1], { type: 'user_message', id: 'user', text: 'hello', ts: 42 });
  assert.deepEqual(f.events.filter((e) => e.type === 'assistant_text').map((e) => [e.messageId, e.delta, e.done]),
    [['m:0', 'Hi', false], ['m:0', '!', true], ['m:2', 'Done', true]]);
  assert.equal(f.events.find((e) => e.type === 'tool_call')?.name, 'read');
});

test('context usage follows the latest step request, not cumulative session usage (#208)', async (t) => {
  const f = fixture(t);
  const run = f.run();
  await flush();
  f.send('server.connected');
  f.send('session.step.ended', {
    assistantMessageID: 'm1',
    tokens: { input: 60_000, output: 2000, reasoning: 0, cache: { read: 40_000, write: 0 } },
  });
  f.send('session.usage.updated', {
    cost: 1,
    tokens: { input: 600_000, output: 20_000, reasoning: 0, cache: { read: 1_000_000, write: 0 } },
  });
  f.send('session.step.ended', {
    assistantMessageID: 'm2',
    tokens: { input: 20_000, output: 1000, reasoning: 500, cache: { read: 80_000, write: 0 } },
  });
  f.send('session.execution.succeeded');
  await run;
  const usageEvents = f.events.filter(
    (e): e is Extract<AgentEvent, { type: 'context_usage' }> => e.type === 'context_usage',
  );
  assert.deepEqual(usageEvents.map((e) => e.usedTokens), [100_000, 100_000]);
  assert.equal(usageEvents[1]?.cacheReadTokens, 80_000);
  assert.equal(usageEvents[1]?.outputTokens, 1000);
});

test('only lists enabled chat models, preserves nested IDs and switches variants in the saved session', async (t) => {
  const f = fixture(t);
  const chat = { ...model, type: 'chat', enabled: true, variants: [{ id: 'high' }] };
  f.routes.model = () => ({ data: [chat, { ...chat, enabled: false }, { ...chat, type: 'image' }] });
  f.routes['model/default'] = () => ({ data: chat });
  assert.deepEqual((await f.sessions.models(cwd)).map((m) => m.id), ['', selection, `${selection}#high`]);
  assert.equal(f.calls[0].query.get('location[directory]'), cwd);
  assert.equal(f.calls[0].query.get('types'), 'chat');
  for (const bad of ['model', '/model', 'p/', 'p/m#', 'p/m#a#b']) assert.throws(() => modelRef(bad));
  for (const selected of ['', selection, `${selection}#high`]) {
    const run = f.run(selected);
    await flush();
    f.send('server.connected');
    f.send('session.execution.succeeded');
    await run;
  }
  assert.deepEqual(f.saved, { a: 's' });
  assert.deepEqual(f.calls.filter((c) => c.path === 'session').map((c) => c.body),
    [{ location: { directory: cwd }, model, title: 'PartyVibeIDE' }]);
  assert.deepEqual(f.calls.filter((c) => c.path === 'session/s/model').map((c) => c.body),
    [{ model: { ...model, variant: 'high' } }]);
  assert.equal(f.paths().filter((p) => p === 'model/default').length, 1);
  f.routes['model/default'] = () => ({ data: null });
  await assert.rejects(f.run(''), /модель/);
});

test('restores chronological history without reasoning, and ignores a late response after reset', async (t) => {
  const f = fixture(t);
  assert.deepEqual(await f.sessions.history('a', cwd), []);
  assert.deepEqual(f.paths(), []);
  f.saved.a = 's';
  const data = [
    { type: 'assistant', id: 'm', time: { created: 2 }, content: [
      { type: 'reasoning', text: 'private' }, { type: 'text', text: 'answer' },
      ...['completed', 'error', 'streaming', 'running'].map((status) =>
        ({ type: 'tool', id: status, name: 'read', state: { status } })),
    ] },
    { type: 'user', id: 'u', time: { created: 1 }, text: 'hello' },
  ];
  f.routes['session/s/message'] = () => ({ data });
  const history = await f.sessions.history('a', cwd);
  assert.equal(f.calls.at(-1)?.query.get('order'), 'desc');
  assert.equal(f.calls.at(-1)?.query.get('limit'), '100');
  assert.deepEqual(history.slice(0, 2), [
    { type: 'user_message', id: 'u', ts: 1, text: 'hello' },
    { type: 'assistant_text', id: 'm:1', messageId: 'm:1', ts: 2, delta: 'answer', done: true },
  ]);
  assert.deepEqual(history.slice(2).map((e) => e.type === 'tool_call' && e.status), ['done', 'error', 'running', 'running']);
  f.routes['session/s/message'] = () => { f.sessions.reset('a'); return { data }; };
  assert.deepEqual(await f.sessions.history('a', cwd), []);
  assert.deepEqual(f.saved, {});
});

test('refuses moved, mismatched or archived sessions before reading or prompting', async (t) => {
  const f = fixture(t);
  f.saved.a = 's';
  for (const patch of [{ location: { directory: '/other' } }, { id: 'other' }, { time: { archived: 1 } }]) {
    f.routes['session/s'] = () => ({ data: { ...f.session, ...patch } });
    await assert.rejects(f.sessions.history('a', cwd), /новый чат/);
    await assert.rejects(f.run(), /новый чат/);
  }
  assert.ok(f.paths().every((p) => p === 'session/s'));
});

test('original worktree binding checks external activity before model switch or prompt even without time.busy', async (t) => {
  const f = fixture(t);
  f.saved.a = 's';
  f.routes['session/active'] = () => ({ data: { s: { type: 'running' } } });
  await assert.rejects(f.run(`${selection}#high`), /занята/);
  await assert.rejects(f.run(), /занята/);
  assert.deepEqual(f.paths(), ['session/s', 'session/active', 'session/s', 'session/active']);
  assert.deepEqual(f.states(), ['thinking', 'error', 'thinking', 'error']);
  assert.deepEqual(f.saved, { a: 's' });
});

test('failed or malformed activity checks never submit, switch models or interrupt a saved session', async (t) => {
  const f = fixture(t);
  f.saved.a = 's';
  f.routes['session/active'] = () => new Response(null, { status: 503 });
  await assert.rejects(f.run(`${selection}#high`));
  f.routes['session/active'] = () => ({ data: [] });
  await assert.rejects(f.run(), /занятость/);
  assert.deepEqual(f.paths(), ['session/s', 'session/active', 'session/s', 'session/active']);
  assert.deepEqual(f.states(), ['thinking', 'error', 'thinking', 'error']);
  assert.deepEqual(f.saved, { a: 's' });
});

test('concurrent worktrees share a feed but cannot consume or stop each other’s turns', async (t) => {
  const f = fixture(t);
  f.saved.b = 'other';
  f.routes['session/other'] = () => ({ data: { ...f.session, id: 'other', location: { directory: '/other' } } });
  f.routes['session/other/prompt'] = () => ({ data: { ...inbox, sessionID: 'other' } });
  const other: AgentEvent[] = [];
  const first = f.run();
  const second = f.sessions.run('b', '/other', 'other', selection, (e) => other.push(e));
  await assert.rejects(f.run(), /уже работает/);
  assert.throws(() => f.sessions.reset('a'), /останови/);
  await flush();
  f.send('server.connected');
  f.send('session.text.ended', { sessionID: 'other', assistantMessageID: 'b', ordinal: 0, text: 'only b' });
  await flush();
  f.sessions.stop('a');
  f.sessions.stop('a');
  await first;
  assert.deepEqual(f.states(), ['thinking', 'user_message', 'idle']);
  assert.deepEqual(f.paths().filter((p) => p.endsWith('/interrupt')), ['session/s/interrupt']);
  f.send('session.execution.failed', { error: { message: 'not b' } });
  f.send('session.execution.interrupted', { sessionID: 'other', reason: 'user' });
  await second;
  assert.deepEqual(other.map((e) => e.type === 'assistant_text' ? e.delta : e.type),
    ['status', 'user_message', 'only b', 'status']);
});

test('reports execution and transport failures, interrupting only an unfinished turn', async (t) => {
  const f = fixture(t);
  const failed = assert.rejects(f.run(), /model failed/);
  await flush();
  f.send('server.connected');
  f.send('session.execution.failed', { error: { message: 'model failed' } });
  await failed;
  assert.deepEqual(f.states(), ['thinking', 'user_message', 'error']);
  const failStatus = f.events.at(-1);
  assert.equal(failStatus?.type === 'status' ? failStatus.error : undefined, 'model failed');
  assert.ok(!f.paths().includes('session/s/interrupt'));
  const dropped = assert.rejects(f.run(), /прервана/);
  await flush();
  f.send('server.connected');
  f.close();
  await dropped;
  assert.equal(f.paths().at(-1), 'session/s/interrupt');
  assert.equal(f.states().at(-1), 'error');
  const dropStatus = f.events.at(-1);
  assert.match(dropStatus?.type === 'status' ? (dropStatus.error ?? '') : '', /прервана/);
});

test('a rejected prompt unsubscribes without displaying a queued message or interrupting another turn', async (t) => {
  const f = fixture(t);
  f.routes['session/s/prompt'] = () => Response.json({ message: 'busy' }, { status: 409 });
  const result = assert.rejects(f.run(), /busy/);
  await flush();
  f.send('server.connected');
  await result;
  assert.deepEqual(f.states(), ['thinking', 'error']);
  assert.deepEqual(f.paths(), ['session', 'event', 'session/s/prompt']);
  assert.equal(f.calls[1].signal.aborted, true);
  f.sessions.reset('a');
});

test('times out a missing handshake; keepalives extend the active stream, not the prompt timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  const missing = assert.rejects(f.run(), /связи/);
  await flush();
  t.mock.timers.tick(20_001);
  await missing;
  assert.deepEqual(f.paths(), ['session', 'event']);
  const stalled = assert.rejects(f.run(), /связи/);
  await flush();
  f.send('server.connected');
  await flush();
  t.mock.timers.tick(45_000);
  f.keepAlive();
  await flush();
  t.mock.timers.tick(45_000);
  await flush();
  assert.deepEqual(f.states(), ['thinking', 'error', 'thinking', 'user_message']);
  t.mock.timers.tick(15_001);
  await stalled;
  assert.equal(f.paths().at(-1), 'session/s/interrupt');
  assert.equal(f.states().at(-1), 'error');
});

test('stop aborts saved-session lookup and suppresses wrapped transport errors', async (t) => {
  const f = fixture(t);
  f.saved.a = 's';
  f.routes['session/s'] = ({ signal }) => new Promise((_resolve, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  const run = f.run();
  await flush();
  f.sessions.stopAll();
  await run;
  assert.equal(f.calls[0].signal.aborted, true);
  assert.deepEqual(f.paths(), ['session/s']);
  assert.deepEqual(f.states(), ['thinking', 'idle']);
});

test('stop before readiness sends nothing; a late prompt acknowledgement cannot revive a stopped turn', async (t) => {
  const f = fixture(t);
  const waiting = f.run();
  await flush();
  f.sessions.stop('a');
  await waiting;
  assert.deepEqual(f.paths(), ['session', 'event']);
  const ack = Promise.withResolvers<void>();
  f.routes['session/s/prompt'] = async () => { await ack.promise; return { data: inbox }; };
  const sending = f.run();
  await flush();
  f.send('server.connected');
  await flush();
  const prompt = f.calls.at(-1)!;
  f.sessions.stop('a');
  assert.equal(prompt.signal.aborted, true);
  assert.equal(f.calls.at(-1)?.path, 'session/s/interrupt');
  assert.equal(f.calls.at(-1)?.signal.aborted, false);
  ack.resolve();
  await sending;
  assert.deepEqual(f.states(), ['thinking', 'idle', 'thinking', 'idle']);
});

test('permission replies are session-scoped, once or reject, never persisted', async (t) => {
  const asked: unknown[] = [];
  const f = fixture(t, async (...args) => { asked.push(args); return args[1] === 'read'; });
  f.routes['session/s/permission/p/reply'] = f.routes['session/s/permission/q/reply'] = () => undefined;
  const run = f.run();
  await flush();
  f.send('server.connected');
  f.send('permission.asked', { sessionID: 'other', id: 'foreign', action: 'read', resources: ['/other'] });
  f.send('permission.asked', { id: 'p', action: 'read', resources: ['a'] });
  f.send('permission.asked', { id: 'q', action: 'write', resources: ['b'] });
  f.send('session.execution.succeeded');
  await run;
  assert.deepEqual(asked, [[cwd, 'read', ['a']], [cwd, 'write', ['b']]]);
  assert.deepEqual(f.calls.filter((c) => c.path.endsWith('/reply')).map((c) => [c.path, c.body]), [
    ['session/s/permission/p/reply', { decision: 'once' }],
    ['session/s/permission/q/reply', { decision: 'reject' }],
  ]);
  assert.deepEqual(f.states(), ['thinking', 'user_message', 'waiting_approval', 'thinking',
    'waiting_approval', 'thinking', 'idle']);
});

test('stop releases a pending dialog, ignores its late approval and waits for interrupt before reuse', async (t) => {
  const approval = Promise.withResolvers<boolean>();
  const interrupt = Promise.withResolvers<void>();
  const f = fixture(t, () => approval.promise);
  f.routes['session/s/interrupt'] = async () => { await interrupt.promise; return { interrupted: true }; };
  const run = f.run();
  await flush();
  f.send('server.connected');
  f.send('permission.asked', { id: 'p', action: 'read', resources: ['a'] });
  await flush();
  assert.equal(f.states().at(-1), 'waiting_approval');
  f.sessions.stop('a');
  await flush();
  await assert.rejects(f.run(), /уже работает/);
  interrupt.resolve();
  await run;
  f.sessions.reset('a');
  approval.resolve(true);
  await flush();
  assert.deepEqual(f.paths(), ['session', 'event', 'session/s/prompt', 'session/s/interrupt']);
  assert.deepEqual(f.states(), ['thinking', 'user_message', 'waiting_approval', 'idle']);
});

test('empty session.execution.succeeded emits an explicit fallback notice instead of a blank turn (#136)', async (t) => {
  const f = fixture(t);
  const run = f.run();
  await flush();
  f.send('server.connected');
  f.send('session.execution.succeeded');
  await run;
  const assistantTexts = f.events.filter((ev) => ev.type === 'assistant_text');
  assert.equal(assistantTexts.length, 1);
  assert.ok(
    assistantTexts[0]?.type === 'assistant_text' &&
      assistantTexts[0].delta.includes('без ответа'),
  );
});

test('session.execution.failed with HTTP status surfaces status code in error status event (#196)', async (t) => {
  const f = fixture(t);
  const failed = assert.rejects(f.run(), /HTTP 429: Provider overloaded/);
  await flush();
  f.send('server.connected');
  f.send('session.execution.failed', {
    error: { type: 'rate_limit', status: 429, message: 'Provider overloaded' },
  });
  await failed;
  const last = f.events.at(-1);
  assert.equal(last?.type, 'status');
  if (last?.type === 'status') {
    assert.equal(last.state, 'error');
    assert.equal(last.error, 'HTTP 429: Provider overloaded');
  }
});
