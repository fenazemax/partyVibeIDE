import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { OpenCode } from '@opencode/client';
import type { AgentEvent } from '@partyvibe/shared';
import { OpenCodeSessions } from '../src/daemon/opencode-sessions.ts';
import type { LocalStateStore } from '../src/daemon/store.ts';

const cwd = '/workspace/a';
const location = { directory: cwd };
const model = { providerID: 'mock', id: 'chat' };
const source = { id: 'ses_source', location, title: 'Review', model, time: { created: 1, updated: 2 } };
const archived = { ...source, id: 'ses_archived', time: { ...source.time, archived: 3 } };
const foreign = { ...source, id: 'ses_foreign', location: { directory: `${cwd}/nested` } };
const fork = { ...source, id: 'ses_copy' };
const command = { name: 'team/review', description: 'Review changes' };
type Call = { route: string; query: URLSearchParams; body: unknown };

// Use the installed promise client (including its real query encoding and SSE decoder).
// Neither service discovery nor the user's state/credentials are involved.
function fixture(t: TestContext) {
  const saved: Record<string, string> = { existing: source.id };
  const store = {
    getState: () => ({ openCodeSessions: saved }),
    setOpenCodeSession(id: string, value: string) { saved[id] = value; },
  } as LocalStateStore;
  const calls: Call[] = [];
  const events: AgentEvent[] = [];
  let stream: ReadableStreamDefaultController<Uint8Array>;
  let seq = 0;
  function send(type: string, fields = {}) {
    const data = type === 'server.connected' ? {} : { sessionID: source.id, ...fields };
    const event = { type, id: `event-${++seq}`, created: seq, data };
    stream.enqueue(Buffer.from(`data: ${JSON.stringify(event)}\n\n`));
  }
  const routes: Record<string, (call: Call) => unknown> = {
    'GET command': () => ({ location, data: [{ ...command, template: 'private' }] }),
    'GET session/active': () => ({ data: {} }),
    'GET session/ses_source': () => ({ data: source }),
    'GET session/ses_archived': () => ({ data: archived }),
    'POST session/ses_source/fork': () => ({ data: fork }),
    'POST session/ses_source/command': () => undefined,
    'POST session/ses_source/prompt': () => ({ data: { id: 'user', time: { created: 1 } } }),
    'POST session/ses_source/permission/p/reply': () => undefined,
    'POST session/ses_source/interrupt': () => ({ interrupted: true }),
    'PATCH session/ses_source': () => undefined,
    'PATCH session/ses_archived': () => undefined,
  };
  const client = OpenCode.make({
    baseUrl: 'http://mock.invalid',
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const route = `${init?.method ?? 'GET'} ${url.pathname.slice('/api/'.length)}`;
      const call = { route, query: url.searchParams, body: init?.body ? JSON.parse(String(init.body)) : undefined };
      calls.push(call);
      if (route === 'GET event') {
        return new Response(new ReadableStream({
          start(controller) {
            stream = controller;
            init?.signal?.addEventListener('abort', () => controller.error(), { once: true });
            send('server.connected');
          },
        }), { headers: { 'content-type': 'text/event-stream' } });
      }
      assert.ok(routes[route], `Unexpected request: ${route}`);
      const result = await routes[route](call);
      if (result instanceof Response) return result;
      return result === undefined ? new Response(null, { status: 204 }) : Response.json(result);
    },
  });
  const sessions = new OpenCodeSessions(store, async () => true, async () => client);
  t.after(() => sessions.stopAll());
  return {
    calls, events, routes, saved, sessions, send,
    run: (text: string, chat = 'existing') => sessions.run(chat, cwd, text, 'mock/chat', (e) => events.push(e)),
  };
}

test('discovers worktree commands and acknowledges the original slash text only after 204; keeps streaming and approvals', async (t) => {
  const f = fixture(t);
  assert.deepEqual(await f.sessions.commands(cwd), [command]);
  assert.equal(f.calls[0].query.get('location[directory]'), cwd);
  const ack = Promise.withResolvers<void>();
  f.routes['POST session/ses_source/command'] = () => ack.promise;
  const args = '"two words"  x\nnext line';
  const run = f.run(`/team/review ${args}`);
  await flush();
  assert.deepEqual(f.calls.at(-1)?.body, { name: command.name, text: args });
  f.send('permission.asked', { id: 'p', action: 'read', resources: ['a'] });
  f.send('session.text.ended', { assistantMessageID: 'm', ordinal: 0, text: 'reply' });
  f.send('session.execution.succeeded');
  assert.deepEqual(f.events.map((e) => e.type), ['status']);
  ack.resolve();
  await run;
  assert.deepEqual(f.calls.at(-1)?.body, { decision: 'once' });
  assert.equal(f.calls.some((c) => c.route.endsWith('/prompt')), false);
  assert.deepEqual(f.events.map((e) => e.type === 'status' ? e.state : e.type),
    ['thinking', 'user_message', 'waiting_approval', 'thinking', 'assistant_text', 'idle']);
  assert.equal(f.events[1].type === 'user_message' && f.events[1].text, `/team/review ${args}`);
  assert.ok(!JSON.stringify(f.events).includes(source.id));
});

test('unknown slash and escaped // use literal prompt; command failures do not fall back or clear the draft', async (t) => {
  const f = fixture(t);
  for (const text of ['/unknown arg', '//team/review arg']) {
    const run = f.run(text);
    await flush();
    f.send('session.execution.succeeded');
    await run;
  }
  assert.equal(f.calls.filter((c) => c.route === 'GET command').length, 1);
  assert.deepEqual(f.calls.filter((c) => c.route.endsWith('/prompt')).map((c) => c.body),
    [{ text: '/unknown arg' }, { text: '/team/review arg' }]);
  f.routes['POST session/ses_source/command'] = () => Response.json({ message: 'rejected' }, { status: 500 });
  await assert.rejects(f.run('/team/review'), /rejected/);
  assert.deepEqual(f.calls.at(-1)?.body, { name: command.name, text: '' });
  assert.equal(f.events.filter((e) => e.type === 'user_message').length, 2);
});

test('session browser follows cursors, scopes by exact directory and archive state, and reports active sessions', async (t) => {
  const f = fixture(t);
  f.routes['GET session'] = ({ query }) => query.get('cursor')
    ? { data: [fork], cursor: {} } : { data: [source, foreign, archived], cursor: { next: 'more' } };
  f.routes['GET session/active'] = () => ({ data: { [fork.id]: { type: 'running' } } });
  assert.deepEqual(await f.sessions.sessions(cwd, false, ' rev '), [
    { id: source.id, title: 'Review', updated: 2, busy: false },
    { id: fork.id, title: 'Review', updated: 2, busy: true },
  ]);
  const query = f.calls[0].query;
  assert.equal(query.get('directory'), cwd);
  assert.equal(query.get('archived'), 'false');
  assert.equal(query.get('search'), 'rev');
  assert.deepEqual((await f.sessions.sessions(cwd, true, '')).map((s) => s.id), [archived.id]);
});

test('resume and fork bind fresh chats only; rename and archive/restore patch native metadata, never delete or replay', async (t) => {
  const f = fixture(t);
  const sessionId = source.id;
  await f.sessions.manage(cwd, { action: 'resume', sessionId, chatId: 'sess_new' });
  await f.sessions.manage(cwd, { action: 'fork', sessionId, chatId: 'sess_copy' });
  await f.sessions.manage(cwd, { action: 'rename', sessionId, title: '  Example  ' });
  await f.sessions.manage(cwd, { action: 'archive', sessionId });
  await f.sessions.manage(cwd, { action: 'restore', sessionId: archived.id });
  assert.deepEqual(f.saved, { existing: source.id, sess_new: source.id, sess_copy: fork.id });
  assert.deepEqual(f.calls.filter((c) => c.route.startsWith('PATCH')).map((c) => c.body),
    [{ title: 'Example' }, { archived: true }, { archived: false }]);
  assert.ok(!f.calls.some((c) => c.route.includes('message') || c.route.startsWith('DELETE')));
  await assert.rejects(f.sessions.manage(cwd, { action: 'resume', sessionId }));
  await assert.rejects(f.sessions.manage(cwd, { action: 'fork', sessionId, chatId: 'sess_new' }));
  await assert.rejects(f.sessions.manage(cwd, { action: 'rename', sessionId, title: '   ' }));
  assert.equal(f.calls.filter((c) => c.route.endsWith('/fork')).length, 1);
});

test('management rechecks native id, worktree, archive and active state, including a misplaced fork response', async (t) => {
  const f = fixture(t);
  const input = { action: 'resume' as const, sessionId: source.id, chatId: 'sess_new' };
  for (const invalid of [{ ...source, id: 'wrong' }, { ...source, location: foreign.location }, { ...source, time: archived.time }]) {
    f.routes['GET session/ses_source'] = () => ({ data: invalid });
    await assert.rejects(f.sessions.manage(cwd, input), /новый чат/);
  }
  f.routes['GET session/ses_source'] = () => ({ data: source });
  f.routes['POST session/ses_source/fork'] = () => ({ data: foreign });
  await assert.rejects(f.sessions.manage(cwd, { ...input, action: 'fork' }), /worktree/);
  f.routes['GET session/active'] = () => ({ data: { [source.id]: { type: 'running' } } });
  await assert.rejects(f.sessions.manage(cwd, input), /занята/);
  await assert.rejects(f.sessions.manage(cwd, { ...input, action: 'archive' }), /занята/);
  assert.deepEqual(f.saved, { existing: source.id });
  assert.ok(!f.calls.some((c) => c.route.startsWith('PATCH')));
});

test('a pending attachment cannot be reused, and an external run after resume blocks submission', async (t) => {
  const f = fixture(t);
  const input = { action: 'resume' as const, sessionId: source.id, chatId: 'sess_new' };
  const resume = f.sessions.manage(cwd, input);
  await assert.rejects(f.sessions.manage(cwd, { ...input, sessionId: fork.id }), /новый локальный чат/);
  await resume;
  f.routes['GET session/active'] = () => ({ data: { [source.id]: { type: 'running' } } });
  await assert.rejects(f.run('/team/review', input.chatId), /занята/);
  assert.ok(!f.calls.some((c) => c.route.startsWith('POST') || c.route === 'GET event'));
});

test('a command reserves its native session across chat aliases until interrupt completes', async (t) => {
  const f = fixture(t);
  const input = { action: 'resume' as const, sessionId: source.id, chatId: 'sess_alias' };
  await f.sessions.manage(cwd, input);
  const run = f.run('/team/review');
  await assert.rejects(f.run('another turn', 'sess_alias'), /уже работает/);
  await flush();
  const stop = Promise.withResolvers<void>();
  f.routes['POST session/ses_source/interrupt'] = async () => { await stop.promise; return { interrupted: true }; };
  f.sessions.stop('existing');
  await assert.rejects(f.sessions.manage(cwd, { ...input, action: 'archive' }), /занята/);
  stop.resolve();
  await run;
  assert.equal(f.calls.at(-1)?.route, 'POST session/ses_source/interrupt');
  await f.sessions.manage(cwd, { ...input, action: 'archive' });
});
