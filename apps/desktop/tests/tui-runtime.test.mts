import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { TuiRuntime } from '../src/daemon/tui/runtime.ts';

type Event = Parameters<Parameters<TuiRuntime['attach']>[3]>[0];
type Message = Extract<Event, { type: 'state' }>['messages'][number];

function fixture(t: TestContext, activity?: (busy: boolean) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-tui-'));
  const file = join(dir, 'history.sqlite');
  let runtime: TuiRuntime | undefined;
  t.after(() => {
    try { runtime?.close(); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });
  function restart(setupSql?: string) {
    runtime?.close();
    runtime = undefined;
    if (setupSql) {
      const db = new DatabaseSync(file);
      try { db.exec(setupSql); }
      finally { db.close(); }
    }
    runtime = new TuiRuntime(file, activity);
    return runtime;
  }
  return { runtime: restart(), restart, file };
}

function state(event: Event, accepted?: string) {
  assert.equal(event?.type, 'state');
  assert.equal(event.worktree, 'main');
  if (accepted === undefined) assert.ok(!('accepted' in event));
  else assert.equal(event.accepted, accepted);
  assert.ok(event.active && event.sessions.some((s) => s.id === event.active));
  return event;
}

function attach(runtime: TuiRuntime, client = 'client', worktree = 'project:main') {
  const events: Event[] = [];
  const updates = new EventEmitter();
  runtime.attach(client, worktree, 'main', (event) => {
    events.push(structuredClone(event));
    updates.emit('update');
  });
  const initial = state(events[0]);

  function dispatch(command: unknown) {
    const index = events.length;
    runtime.dispatch(client, command);
    return events[index];
  }
  function reject(command: unknown) {
    const index = events.length;
    const error = dispatch(command);
    assert.equal(error?.type, 'error');
    assert.match(error.message, /\S/);
    assert.equal(events.length, index + 1);
  }
  function open(session: string) {
    const result = state(dispatch({ type: 'open', session }));
    assert.equal(result.active, session);
    return result;
  }
  function send(session: string, text: string) {
    const result = state(dispatch({ type: 'send', session, text }), session);
    assert.equal(result.active, session);
    assert.equal(result.sessions.find((s) => s.id === session)?.busy, true);
    const [user, assistant] = result.messages.slice(-2);
    assert.deepEqual([user.role, user.text, user.status], ['user', text, 'complete']);
    assert.deepEqual([assistant.role, assistant.status], ['assistant', 'streaming']);
    assert.ok(Number.isSafeInteger(user.id) && Number.isSafeInteger(assistant.id) && user.id < assistant.id);
    assert.match(user.run, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
    assert.equal(assistant.run, user.run);
    assert.equal(user.seq, 0);
    assert.equal(assistant.seq, 0);
    assert.ok(!result.messages.slice(0, -2).some((m) => m.run === user.run));
    return { user, assistant, result };
  }
  async function waitFor(session: string, assistant: Message, status: Message['status']) {
    const signal = AbortSignal.timeout(3_000);
    // Replay from the snapshot, including any deltas emitted synchronously by cancel.
    for (;;) {
      const deltas = events.filter((e) => e.type === 'delta')
        .filter((d) => d.session === session && d.id === assistant.id);
      const last = deltas.at(-1);
      if (last && (last.status !== 'streaming' || (status === 'streaming' && last.text))) {
        assert.equal(last.status, status);
        assert.ok(deltas.slice(0, -1).every((d) => d.status === 'streaming'));
        let { text, seq } = assistant;
        for (const delta of deltas) {
          assert.equal(delta.run, assistant.run);
          assert.equal(delta.seq, ++seq);
          text += delta.text;
        }
        return { ...assistant, text, seq, status };
      }
      await once(updates, 'update', { signal });
    }
  }
  return { initial, events, dispatch, reject, open, send, waitFor };
}

test('new and open select independent sessions; detach and restart restore the selection and history', async (t) => {
  const { runtime, restart } = fixture(t);
  const first = attach(runtime);
  const session = first.initial.active;
  assert.equal(first.initial.sessions.length, 1);
  assert.equal(first.initial.sessions[0].busy, false);
  assert.deepEqual(first.initial.messages, []);
  assert.equal(first.initial.more, false);
  const other = state(first.dispatch({ type: 'new' }));
  assert.notEqual(other.active, session);
  assert.equal(other.sessions.length, 2);
  assert.deepEqual(other.messages, []);
  first.open(session);
  const { user, assistant } = first.send(session, 'keep this conversation');
  const partial = await first.waitFor(session, assistant, 'streaming');
  runtime.detach('client');
  const detachedAt = first.events.length;

  const next = attach(runtime, 'replacement');
  assert.equal(next.initial.active, session);
  assert.equal(next.initial.sessions.find((s) => s.id === session)?.busy, true);
  assert.deepEqual(next.initial.messages, [user, partial]);
  const complete = await next.waitFor(session, partial, 'complete');
  assert.equal(first.events.length, detachedAt);

  const restored = attach(restart());
  assert.equal(restored.initial.active, session);
  assert.equal(restored.initial.sessions.length, 2);
  assert.ok(restored.initial.sessions.every((s) => !s.busy && typeof s.title === 'string'));
  assert.deepEqual(restored.initial.messages, [user, complete]);
  assert.deepEqual(restored.open(other.active).messages, []);
});

test('reattaching after missed deltas restores the completed run and its latest sequence', async (t) => {
  const activity = new EventEmitter();
  const { runtime, restart } = fixture(t, (busy) => {
    if (!busy) activity.emit('idle');
  });
  const c = attach(runtime);
  const session = c.initial.active;
  const { user, assistant } = c.send(session, 'finish while detached');
  const partial = await c.waitFor(session, assistant, 'streaming');
  const idle = once(activity, 'idle', { signal: AbortSignal.timeout(3_000) });
  runtime.detach('client');
  const detachedAt = c.events.length;
  await idle;
  assert.equal(c.events.length, detachedAt);

  const { initial } = attach(runtime, 'replacement');
  const complete = initial.messages[1];
  assert.equal(initial.active, session);
  assert.equal(initial.sessions[0].busy, false);
  assert.ok(Number.isSafeInteger(complete.seq) && complete.seq > partial.seq);
  assert.ok(complete.text.startsWith(partial.text) && complete.text.length > partial.text.length);
  assert.deepEqual(initial.messages, [user, {
    ...partial, status: 'complete', seq: complete.seq, text: complete.text,
  }]);
  assert.deepEqual(attach(restart()).initial.messages, initial.messages);
});

test('malformed commands and oversized UTF-8 prompts have no effect; the exact byte limit is accepted', (t) => {
  const c = attach(fixture(t).runtime);
  const session = c.initial.active;
  const limit = '🌿'.repeat(4096);
  for (const bad of [
    null, {}, { type: 'unknown', session }, { type: 'open' }, { type: 'open', session: 'missing' },
    { type: 'cancel', session }, { type: 'send', text: 'missing session' },
    ...[123, '', ' \t\n', 'a\0b', limit + '!'].map((text) => ({ type: 'send', session, text })),
    ...[0, -1, 1.5, NaN, 2 ** 53, '1'].map((before) => ({ type: 'older', session, before })),
  ]) c.reject(bad);
  assert.deepEqual(c.open(session).messages, []);
  c.send(session, limit);
  c.reject({ type: 'send', session, text: 'already running' });
  assert.equal(c.open(session).messages.length, 2);
});

test('worktree IDs isolate same-label clients and stale commands cannot target a background session', async (t) => {
  const { runtime } = fixture(t);
  const a = attach(runtime);
  const session = a.initial.active;
  const { assistant } = a.send(session, 'only in A');
  const other = state(a.dispatch({ type: 'new' }));
  assert.deepEqual(other.messages, []);
  const b = attach(runtime, 'second', 'another:main');
  assert.equal(b.initial.sessions.length, 1);
  assert.notEqual(b.initial.active, session);
  assert.deepEqual(b.initial.messages, []);
  b.reject({ type: 'open', session });
  for (const client of [a, b]) {
    client.reject({ type: 'older', session, before: assistant.id });
    client.reject({ type: 'cancel', session });
  }
  b.reject({ type: 'send', session: other.active, text: 'foreign' });
  const count = b.events.length;
  await a.waitFor(session, assistant, 'streaming');
  assert.equal(a.open(session).messages[1].status, 'streaming');
  a.reject({ type: 'send', session: other.active, text: 'stale' });
  a.dispatch({ type: 'cancel', session });
  await a.waitFor(session, assistant, 'cancelled');
  assert.equal(b.events.length, count);
  assert.deepEqual(a.open(other.active).messages, []);
});

test('session creation failure detaches only the affected client and leaves another worktree streaming', async (t) => {
  const { restart } = fixture(t);
  const runtime = restart(`
    CREATE TRIGGER reject_b BEFORE INSERT ON sessions WHEN NEW.tree = 'B'
    BEGIN SELECT RAISE(ABORT, 'injected session failure'); END;
  `);
  const a = attach(runtime, 'client-a', 'A');
  const session = a.initial.active;
  const { user, assistant } = a.send(session, 'keep streaming');
  await a.waitFor(session, assistant, 'streaming');

  // Reuse a client ID so a failed attach must also remove its previous binding.
  const b: Event[] = [];
  const emitB = (event: Event) => b.push(event);
  runtime.attach('client-b', 'previous', 'main', emitB);
  state(b[0]);
  b.length = 0;
  assert.doesNotThrow(() => runtime.attach('client-b', 'B', 'main', emitB));
  assert.equal(b.length, 1);
  assert.equal(b[0].type, 'error');
  assert.match(b[0].message, /\S/);
  runtime.dispatch('client-b', { type: 'new' });

  assert.equal(a.open(session).sessions[0].busy, true);
  const complete = await a.waitFor(session, assistant, 'complete');
  assert.deepEqual(a.open(session).messages, [user, complete]);
  assert.notEqual(state(a.dispatch({ type: 'new' })).active, session);
  assert.ok(!a.events.some((event) => event.type === 'error'));
  assert.equal(b.length, 1);
});

test('concurrent replies stream append-only deltas through completion even in the background', async (t) => {
  const c = attach(fixture(t).runtime);
  const first = c.initial.active;
  const a = c.send(first, 'first prompt');
  const second = state(c.dispatch({ type: 'new' })).active;
  const b = c.send(second, 'different prompt');
  assert.notEqual(a.user.run, b.user.run);
  assert.equal(b.result.sessions.find((s) => s.id === first)?.busy, true);
  const [replyA, replyB] = await Promise.all([
    c.waitFor(first, a.assistant, 'complete'), c.waitFor(second, b.assistant, 'complete'),
  ]);
  const deltas = c.events.filter((e) => e.type === 'delta');
  for (const session of [first, second]) {
    assert.ok(deltas.some((d) => d.session === session && d.status === 'streaming' && d.text));
  }
  for (const delta of deltas) {
    assert.ok((delta.session === first && delta.id === a.assistant.id) ||
      (delta.session === second && delta.id === b.assistant.id));
  }
  const result = c.open(first);
  assert.ok(result.sessions.every((s) => !s.busy));
  assert.deepEqual(result.messages, [a.user, replyA]);
  assert.deepEqual(c.open(second).messages, [b.user, replyB]);
});

test('cancel preserves partial output and reopening marks only the unfinished reply interrupted', async (t) => {
  const { runtime, restart } = fixture(t);
  const c = attach(runtime);
  const session = c.initial.active;
  const { user, assistant } = c.send(session, 'cancel this');
  await c.waitFor(session, assistant, 'streaming');
  c.dispatch({ type: 'cancel', session });
  const cancelled = await c.waitFor(session, assistant, 'cancelled');
  const after = c.open(session);
  assert.equal(after.sessions[0].busy, false);
  assert.deepEqual(after.messages, [user, cancelled]);

  const pending = c.send(session, 'still running');
  const partial = await c.waitFor(session, pending.assistant, 'streaming');
  const restored = attach(restart());
  assert.equal(restored.initial.sessions[0].busy, false);
  assert.deepEqual(restored.initial.messages, [user, cancelled, pending.user,
    { ...partial, seq: partial.seq + 1, status: 'interrupted' }]);
  const reopened = attach(restart());
  assert.deepEqual(reopened.initial.messages, restored.initial.messages);
  reopened.send(session, 'can continue');
});

test('an exclusive writer rejects a second runtime without interrupting the live reply', async (t) => {
  const { runtime, file, restart } = fixture(t);
  const c = attach(runtime);
  const session = c.initial.active;
  const { user, assistant } = c.send(session, 'keep running');
  const partial = await c.waitFor(session, assistant, 'streaming');

  assert.throws(() => new TuiRuntime(file).close(), /locked|busy/i);
  const active = c.open(session);
  assert.equal(active.sessions[0].busy, true);
  assert.deepEqual(active.messages, [user, partial]);
  const complete = await c.waitFor(session, assistant, 'complete');
  assert.deepEqual(attach(restart()).initial.messages, [user, complete]);
});

test('activity stays busy across detach and cancellation until the last session stops', (t) => {
  const activity: boolean[] = [];
  const { runtime } = fixture(t, (busy) => activity.push(busy));
  const c = attach(runtime);
  const first = c.initial.active;
  c.send(first, 'background');
  const second = state(c.dispatch({ type: 'new' })).active;
  c.send(second, 'foreground');
  runtime.detach('client');
  runtime.dispatch('client', { type: 'cancel', session: second });
  assert.deepEqual(activity, [true, true]);

  const next = attach(runtime, 'replacement');
  assert.equal(next.initial.sessions.filter((s) => s.busy).length, 2);
  next.dispatch({ type: 'cancel', session: second });
  assert.deepEqual(activity, [true, true, true]);
  assert.deepEqual(next.open(first).sessions.filter((s) => s.busy).map((s) => s.id), [first]);
  next.dispatch({ type: 'cancel', session: first });
  assert.deepEqual(activity, [true, true, true, false]);
  assert.ok(next.open(first).sessions.every((s) => !s.busy));
});

test('state and exclusive older cursors reconstruct 102 messages in order without gaps or overlap', async (t) => {
  const { runtime, restart } = fixture(t);
  const c = attach(runtime);
  const session = c.initial.active;
  const expected: Message[] = [];
  // Use public commands rather than seeding the runtime's private database schema.
  for (let i = 0; i < 51; i++) {
    const { user, assistant, result } = c.send(session, `turn ${i}`);
    assert.equal(result.more, expected.length + 2 > 50);
    c.dispatch({ type: 'cancel', session });
    expected.push(user, await c.waitFor(session, assistant, 'cancelled'));
  }
  assert.ok(expected.every((message, i) => i === 0 || message.id > expected[i - 1].id));
  const history = attach(restart());
  assert.equal(history.initial.more, true);
  let received = history.initial.messages;
  assert.deepEqual(received, expected.slice(-50));
  for (const remaining of [2, 0]) {
    const page = history.dispatch({ type: 'older', session, before: received[0].id });
    assert.equal(page?.type, 'older');
    assert.equal(page.session, session);
    assert.equal(page.more, remaining > 0);
    received = [...page.messages, ...received];
    assert.deepEqual(received, expected.slice(remaining));
  }
});

test('10,002 messages survive restart and page back to the first turn in bounded batches', (t) => {
  const { runtime, restart } = fixture(t);
  const c = attach(runtime);
  const session = c.initial.active;
  // Keep only the IDs (~80 KiB), not thousands of overlapping state snapshots.
  const ids = new Float64Array(10_002);
  for (let i = 0; i < ids.length; i += 2) {
    const { user, assistant, result } = c.send(session, `turn ${i / 2}`);
    assert.equal(result.messages.length, Math.min(i + 2, 50));
    const end = c.dispatch({ type: 'cancel', session });
    assert.equal(end.type, 'delta');
    assert.equal(end.status, 'cancelled');
    assert.equal(end.run, assistant.run);
    assert.equal(end.seq, 1);
    ids[i] = user.id;
    ids[i + 1] = assistant.id;
    c.events.length = 0;
  }

  const history = attach(restart());
  assert.equal(history.initial.active, session);
  let page: Pick<typeof history.initial, 'messages' | 'more'> = history.initial;
  for (let end = ids.length; end > 0; end -= 50) {
    const start = Math.max(0, end - 50);
    assert.equal(page.more, start > 0);
    assert.deepEqual(page.messages.map((m) => m.id), Array.from(ids.subarray(start, end)));
    for (let i = 0; i < page.messages.length; i += 2) {
      const user = page.messages[i];
      const assistant = page.messages[i + 1];
      assert.equal(user.text, `turn ${(start + i) / 2}`);
      assert.equal(assistant.status, 'cancelled');
      assert.equal(assistant.run, user.run);
      assert.equal(user.seq, 0);
      assert.equal(assistant.seq, 1);
    }
    const older = history.dispatch({ type: 'older', session, before: page.messages[0].id });
    assert.equal(older.type, 'older');
    assert.equal(older.session, session);
    history.events.length = 0;
    page = older;
  }
  assert.deepEqual(page.messages, []);
  assert.equal(page.more, false);
});

test('effort persists in bindings, updates in place, migrates legacy bindings table, and passes to agent turns', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-tui-effort-'));
  const file = join(dir, 'history.sqlite');
  let runtime: TuiRuntime | undefined;
  t.after(() => {
    try { runtime?.close(); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });

  // Seed legacy database without effort column on bindings
  {
    const db = new DatabaseSync(file);
    try {
      db.exec(`
        CREATE TABLE sessions (id TEXT PRIMARY KEY, tree TEXT NOT NULL, title TEXT, visited INTEGER NOT NULL) STRICT;
        CREATE TABLE bindings (session TEXT PRIMARY KEY REFERENCES sessions(id), account TEXT NOT NULL, model TEXT NOT NULL, modelName TEXT NOT NULL) STRICT;
        INSERT INTO sessions(id, tree, title, visited) VALUES ('legacy-sess', 'project:main', 'Legacy', 1);
        INSERT INTO bindings(session, account, model, modelName) VALUES ('legacy-sess', 'cli:agy', 'default', 'Antigravity');
      `);
    } finally {
      db.close();
    }
  }

  const seenEfforts: string[] = [];
  runtime = new TuiRuntime(file, () => {}, async (turn, delta) => {
    seenEfforts.push(turn.effort);
    delta('ok');
  });

  const c = attach(runtime);
  assert.equal(c.initial.active, 'legacy-sess');
  assert.equal(c.initial.effort, 'medium');

  // Update effort in place without creating a new session
  const highState = state(c.dispatch({ type: 'effort', session: 'legacy-sess', effort: 'high' }));
  assert.equal(highState.active, 'legacy-sess');
  assert.equal(highState.effort, 'high');

  // Invalid effort rejected
  c.reject({ type: 'effort', session: 'legacy-sess', effort: 'ultra' });

  // Send a turn and verify AgentTurn receives effort = 'high'
  const { assistant } = c.send('legacy-sess', 'ping');
  await c.waitFor('legacy-sess', assistant, 'complete');
  assert.deepEqual(seenEfforts, ['high']);

  // Select with explicit effort resets/updates effort
  const xhighState = state(c.dispatch({
    type: 'select',
    session: 'legacy-sess',
    account: 'cli:agy',
    model: 'gemini-3-pro',
    name: 'Antigravity · Gemini 3 Pro',
    effort: 'xhigh',
  }));
  assert.equal(xhighState.active, 'legacy-sess');
  assert.equal(xhighState.effort, 'xhigh');

  // Local demo session rejects /effort
  const demo = state(c.dispatch({ type: 'demo' }));
  c.reject({ type: 'effort', session: demo.active, effort: 'low' });

  // Persists across restart
  runtime.close();
  runtime = new TuiRuntime(file);
  const reopened = attach(runtime, 'client-2');
  const legacyAfter = reopened.open('legacy-sess');
  assert.equal(legacyAfter.effort, 'xhigh');
});
