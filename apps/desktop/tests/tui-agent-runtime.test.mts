import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { TuiRuntime, type AgentTurn, type NativeAgent, type RuntimeEvent } from '../src/daemon/tui/runtime.ts';

type State = Extract<RuntimeEvent, { type: 'state' }>;
interface Call {
  turn: AgentTurn;
  delta(text: string): void;
  finish(text?: string): Promise<void>;
  fail(error: unknown): Promise<void>;
}

const primary = { account: 'account-a', model: 'chat-1', name: 'First Chat' };
const alternate = { ...primary, model: 'chat-2', name: 'Second Chat' };
const other = { ...primary, account: 'account-b' };
const user = (content: string) => ({ role: 'user', content });
const assistant = (content: string) => ({ role: 'assistant', content });

function state(event: RuntimeEvent) {
  assert.equal(event?.type, 'state');
  return event;
}

function selection(snapshot: State, expected: typeof primary) {
  assert.deepEqual({ account: snapshot.account, model: snapshot.model, name: snapshot.modelName }, expected);
}

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-tui-agent-'));
  const file = join(dir, 'history.sqlite');
  const calls: Call[] = [];
  const activity: boolean[] = [];
  // Intentionally ignore abort: the runtime must also guard against a late provider callback.
  const agent: NativeAgent = (turn, delta) => new Promise<void>((resolve, reject) => {
    calls.push({
      turn, delta,
      async finish(text) {
        if (text) delta(text);
        resolve();
        await flush();
      },
      async fail(error) {
        reject(error);
        await flush();
      },
    });
  });
  let runtime: TuiRuntime;
  t.after(() => {
    try { runtime?.close(); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });
  function restart() {
    runtime?.close();
    runtime = new TuiRuntime(file, busy => activity.push(busy), agent);
  }
  restart();

  function attach(tree = 'project:main', client = tree, legacyTree?: string) {
    const events: RuntimeEvent[] = [];
    const updates = new EventEmitter();
    runtime.attach(client, tree, 'main', event => {
      events.push(structuredClone(event));
      if (event.type === 'delta' && event.status !== 'streaming') updates.emit('end');
    }, legacyTree);
    const initial = state(events[0]);
    function dispatch(input: unknown) {
      const index = events.length;
      runtime.dispatch(client, input);
      return events[index];
    }
    function open(session: string) {
      const snapshot = state(dispatch({ type: 'open', session }));
      assert.equal(snapshot.active, session);
      return snapshot;
    }
    function select(session: string, choice = primary) {
      const snapshot = state(dispatch({ type: 'select', session, ...choice }));
      selection(snapshot, choice);
      return snapshot;
    }
    async function send(session: string, text: string) {
      const index = calls.length;
      const snapshot = state(dispatch({ type: 'send', session, text }));
      assert.equal(snapshot.accepted, session);
      const reply = snapshot.messages.at(-1)!;
      assert.equal(reply.role, 'assistant');
      assert.equal(reply.status, 'streaming');
      assert.equal(reply.model, snapshot.modelName);
      await flush();
      assert.equal(calls.length, index + 1);
      const { turn } = calls[index];
      assert.equal(turn.signal.aborted, false);
      assert.deepEqual([turn.account, turn.model, turn.tree, turn.session],
        [snapshot.account, snapshot.model, tree, session]);
      return calls[index];
    }
    return { initial, events, updates, dispatch, open, select, send, detach: () => runtime.detach(client) };
  }
  return { attach, restart, calls, activity, file, logout: (account: string) => runtime.logout(account) };
}

test('adopt legacy demo history once without restoring a different checkout’s ChatGPT binding', t => {
  const f = fixture(t);
  const old = f.attach();
  const demo = old.initial.active;
  const bound = old.select(state(old.dispatch({ type: 'new' })).active);
  f.restart();
  const first = f.attach('checkout-a', 'a', 'project:main');
  assert.equal(first.initial.active, demo);
  assert.equal(first.dispatch({ type: 'open', session: bound.active }).type, 'error');
  first.select(demo);
  f.restart();
  const second = f.attach('checkout-b', 'b', 'project:main');
  assert.notEqual(second.initial.active, demo);
  assert.equal(second.initial.account, undefined);
  assert.equal(second.dispatch({ type: 'open', session: demo }).type, 'error');
  selection(f.attach('checkout-a', 'a', 'project:main').initial, primary);
});

test('switching models on one account keeps complete turns in order and preserves each reply label', async t => {
  const c = fixture(t).attach();
  const session = c.select(c.initial.active).active;
  const first = await c.send(session, 'one');
  assert.deepEqual(first.turn.input, [user('one')]);
  first.delta('answer ');
  await first.finish('one');
  const deltas = c.events.filter(e => e.type === 'delta');
  assert.equal(deltas[0].status, 'streaming');
  assert.equal(deltas.at(-1)?.status, 'complete');
  assert.equal(deltas.map(d => d.text).join(''), 'answer one');

  const switched = c.select(session, alternate);
  assert.equal(switched.active, session);
  assert.equal(switched.messages[1].model, primary.name);
  const second = await c.send(session, 'two');
  const history = [user('one'), assistant('answer one'), user('two')];
  assert.deepEqual(second.turn.input, history);
  await second.finish('answer two');
  const third = await c.send(session, 'three');
  assert.deepEqual(third.turn.input, [...history, assistant('answer two'), user('three')]);
  await third.finish('answer three');
  const replies = c.open(session).messages.filter(m => m.role === 'assistant');
  assert.deepEqual(replies.map(m => m.model), [primary.name, alternate.name, alternate.name]);

  const fresh = state(c.dispatch({ type: 'new' }));
  selection(fresh, alternate);
  assert.notEqual(fresh.active, session);
  assert.deepEqual(fresh.messages, []);
  const isolated = await c.send(fresh.active, 'fresh');
  assert.deepEqual(isolated.turn.input, [user('fresh')]);
  await isolated.finish('new answer');
});

test('demo and account changes start private sessions without forwarding earlier conversations', async t => {
  const f = fixture(t);
  const c = f.attach();
  const original = c.select(c.initial.active);
  const demo = state(c.dispatch({ type: 'demo' }));
  assert.notEqual(demo.active, original.active);
  assert.deepEqual(demo.messages, []);
  assert.deepEqual([demo.account, demo.model, demo.modelName],
    [c.initial.account, c.initial.model, c.initial.modelName]);
  state(c.dispatch({ type: 'send', session: demo.active, text: 'offline only' }));
  await once(c.updates, 'end', { signal: AbortSignal.timeout(3_000) });
  assert.equal(c.open(demo.active).messages[1].status, 'complete');
  assert.equal(f.calls.length, 0);

  const a = c.select(demo.active);
  assert.notEqual(a.active, demo.active);
  assert.deepEqual(a.messages, []);
  const first = await c.send(a.active, 'private A');
  assert.deepEqual(first.turn.input, [user('private A')]);
  await first.finish('reply A');
  const b = c.select(a.active, other);
  assert.notEqual(b.active, a.active);
  assert.deepEqual(b.messages, []);
  const second = await c.send(b.active, 'private B');
  assert.deepEqual(second.turn.input, [user('private B')]);
  await second.finish('reply B');
  const previous = c.open(a.active);
  selection(previous, primary);
  assert.deepEqual(previous.messages.map(m => m.text), ['private A', 'reply A']);
});

test('cancel aborts the signal and late output or completion cannot affect a replacement run', async t => {
  const f = fixture(t);
  const c = f.attach();
  const session = c.select(c.initial.active).active;
  const old = await c.send(session, 'discard this prompt');
  old.delta('partial');
  const stop = c.dispatch({ type: 'cancel', session });
  assert.equal(stop.type, 'delta');
  assert.equal(stop.status, 'cancelled');
  assert.equal(old.turn.signal.aborted, true);
  assert.equal(f.activity.at(-1), false);

  const next = await c.send(session, 'retry');
  assert.deepEqual(next.turn.input, [user('retry')]);
  const count = c.events.length;
  await old.finish('stale');
  assert.equal(c.events.length, count);
  assert.equal(f.activity.at(-1), true);
  await next.finish('current');
  const replies = c.open(session).messages.filter(m => m.role === 'assistant');
  assert.deepEqual(replies.map(m => [m.text, m.status]), [['partial', 'cancelled'], ['current', 'complete']]);
});

test('detach keeps a live stream; restart interrupts only the unfinished pair and never replays it', async t => {
  const f = fixture(t);
  const c = f.attach();
  const session = c.select(c.initial.active).active;
  const live = await c.send(session, 'saved');
  live.delta('before ');
  c.detach();
  const count = c.events.length;
  live.delta('after');
  assert.equal(live.turn.signal.aborted, false);
  const next = f.attach('project:main', 'replacement');
  assert.equal(next.initial.active, session);
  assert.equal(next.initial.messages[1].text, 'before after');
  assert.equal(next.initial.messages[1].status, 'streaming');
  await live.finish('!');
  assert.equal(c.events.length, count);
  const pending = await next.send(session, 'unfinished');
  pending.delta('partial');
  f.restart();
  assert.equal(pending.turn.signal.aborted, true);
  await pending.finish('too late');
  const restored = f.attach();
  assert.equal(restored.initial.active, session);
  selection(restored.initial, primary);
  assert.equal(restored.initial.sessions.some(s => s.busy), false);
  assert.equal(f.calls.length, 2);
  const replies = restored.initial.messages.filter(m => m.role === 'assistant');
  assert.deepEqual(replies.map(m => [m.text, m.status, m.model]), [
    ['before after!', 'complete', primary.name], ['partial', 'interrupted', primary.name],
  ]);
  const retry = await restored.send(session, 'resume');
  assert.deepEqual(retry.turn.input, [user('saved'), assistant('before after!'), user('resume')]);
  await retry.finish('resumed');
});

test('logout aborts background and detached runs for only the specified account', async t => {
  const f = fixture(t);
  const a = f.attach();
  const b = f.attach('other:main');
  const first = a.select(a.initial.active).active;
  const background = await a.send(first, 'background');
  const second = b.select(b.initial.active, alternate).active;
  const detached = await b.send(second, 'detached');
  b.detach();
  const fresh = state(a.dispatch({ type: 'new' }));
  const third = a.select(fresh.active, other).active;
  const ongoing = await a.send(third, 'unrelated');

  f.logout(primary.account);
  assert.equal(background.turn.signal.aborted, true);
  assert.equal(detached.turn.signal.aborted, true);
  assert.equal(ongoing.turn.signal.aborted, false);
  assert.equal(f.activity.at(-1), true);
  await background.finish('late');
  await detached.fail(new Error('late rejection'));
  await ongoing.finish('unaffected');
  assert.equal(f.activity.at(-1), false);
  const active = a.open(third);
  assert.equal(active.messages[1].text, 'unaffected');
  assert.equal(active.messages[1].status, 'complete');
  for (const snapshot of [a.open(first), f.attach('other:main').open(second)]) {
    assert.ok(snapshot.sessions.every(s => !s.busy));
    assert.equal(snapshot.messages[1].status, 'cancelled');
    assert.equal(snapshot.messages[1].text, '');
  }
});

test('arbitrary agent errors are not exposed in events, stored history or subsequent input', async t => {
  const f = fixture(t);
  const c = f.attach();
  const session = c.select(c.initial.active).active;
  const failed = await c.send(session, 'failed prompt');
  failed.delta('incomplete');
  const marker = 'private-provider-detail-67d9';
  await failed.fail(new Error(`Upstream error: ${marker}`));
  assert.equal(f.activity.at(-1), false);
  const reply = c.open(session).messages[1];
  assert.deepEqual([reply.status, reply.text], ['interrupted', 'incomplete']);
  assert.ok(c.events.some(e => e.type === 'notice' && e.message.trim()));
  assert.ok(!JSON.stringify(c.events).includes(marker));
  f.restart();
  const restored = f.attach();
  assert.equal(restored.initial.messages[1].status, 'interrupted');
  assert.ok(!JSON.stringify(restored.initial).includes(marker));
  assert.equal(readFileSync(f.file).includes(marker), false);
  const next = await restored.send(session, 'try again');
  assert.deepEqual(next.turn.input, [user('try again')]);
  await next.finish('ok');
});

test('theme changes reach all attached worktrees, preserve their sessions and persist globally', t => {
  const f = fixture(t);
  const a = f.attach();
  const b = f.attach('other:main');
  assert.equal(a.initial.theme, 'lucent-orng');
  assert.equal(b.initial.theme, 'lucent-orng');
  const selected = a.select(a.initial.active);
  for (const name of ['black', 'lucent-orng', 'white']) {
    const index = b.events.length;
    const theme = { type: 'theme', name };
    assert.deepEqual(a.dispatch(theme), theme);
    assert.deepEqual(b.events[index], theme);
    assert.deepEqual(a.open(selected.active), { ...selected, theme: name });
    assert.deepEqual(b.open(b.initial.active), { ...b.initial, theme: name });
  }
  f.restart();
  assert.equal(f.attach().initial.theme, 'white');
  assert.equal(f.attach('unseen:main').initial.theme, 'white');
});
