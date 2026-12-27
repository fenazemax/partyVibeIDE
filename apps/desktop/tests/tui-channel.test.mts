import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { existsSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { TuiChannel } from '../src/daemon/tui/channel.ts';
import { TuiInput } from '../src/daemon/tui/input.ts';

test('input waits for initial state and pasted newlines never pass through the PTY', () => {
  const sent: string[] = [];
  const input = new TuiInput(text => sent.push(`key:${text}`), text => sent.push(`paste:${text}`));
  assert.equal(input.pending, false);
  input.push('a', false);
  input.push('b\r\nc', true);
  input.push('\n', true);
  input.push('\r', false);
  assert.equal(input.pending, true);
  input.acknowledge('pasted');
  assert.deepEqual(sent, []);
  input.acknowledge('ready');
  input.acknowledge('ready');
  assert.deepEqual(sent, ['key:a', 'key:\x19']);
  input.acknowledge('pull');
  assert.equal(sent.at(-1), 'paste:b\r\nc');
  input.acknowledge('pasted');
  assert.equal(sent.at(-1), 'key:\x19');
  input.acknowledge('pull');
  assert.equal(sent.at(-1), 'paste:\n');
  assert.equal(input.pending, true);
  input.acknowledge('pasted');
  assert.equal(sent.at(-1), 'key:\r');
  assert.equal(input.pending, false);
  assert.equal(input.push('x'.repeat(65_537), true), false);
  assert.equal(input.pending, false);
});

test('a rejected session switch drops held input and cannot submit in the previous session', () => {
  const sent: string[] = [];
  const input = new TuiInput(text => sent.push(text), text => sent.push(text));
  input.acknowledge('ready');
  input.push('/new\r', false);
  input.push('new session only', true);
  input.push('\r', false);
  assert.deepEqual(sent, ['/new\r', '\x19']);
  input.discard();
  input.acknowledge('pull');
  assert.equal(input.pending, false);
  assert.deepEqual(sent, ['/new\r', '\x19']);
  input.push('next', false);
  assert.equal(sent.at(-1), 'next');
});

test('TUI RPC requires a versioned one-use hello, handles split UTF-8 and drops oversized frames',
  { timeout: 5_000 }, async t => {
    const events: unknown[] = [];
    const signal = new EventEmitter();
    const disconnected = once(signal, 'disconnected');
    const channel = new TuiChannel(
      () => events.push('connected'),
      command => {
        events.push(command);
        channel.send({ type: 'received' });
      },
      () => signal.emit('disconnected'),
    );
    t.after(() => channel.close());
    await channel.listen();
    if (process.platform !== 'win32') {
      assert.equal(statSync(dirname(channel.path)).mode & 0o077, 0);
    }
    const hello = { type: 'hello', token: channel.token, version: 1 };
    for (const frame of [{ type: 'new' }, { ...hello, version: 2 }, { ...hello, token: 'other' }]) {
      const bad = connect(channel.path);
      const closed = once(bad, 'close');
      bad.write(`${JSON.stringify(frame)}\n{"type":"new"}\n`);
      await closed;
      assert.deepEqual(events, []);
    }

    // A client already waiting at handshake time must be cut off as soon as
    // the first valid hello claims the channel, on pipes and sockets alike.
    const waiting = connect(channel.path);
    t.after(() => { waiting.destroy(); });
    await once(waiting, 'connect');
    const rejected = once(waiting, 'close');
    const peer = connect(channel.path);
    t.after(() => { peer.destroy(); });
    const reply = once(peer, 'data');
    const command = { type: 'send', text: 'привет\n🌿' };
    const bytes = Buffer.from(`${JSON.stringify(hello)}\n${JSON.stringify(command)}\n`);
    const split = bytes.indexOf('🌿') + 1;
    peer.write(bytes.subarray(0, split));
    peer.write(bytes.subarray(split));
    assert.equal(String((await reply)[0]), '{"type":"received"}\n');
    await rejected;
    assert.deepEqual(events, ['connected', command]);

    // Windows can queue a new connect while the last pipe instance is busy,
    // even after server.close(). Release that instance before probing again.
    const closed = once(peer, 'close');
    peer.write('x'.repeat(100_001));
    await Promise.all([disconnected, closed]);
    const replay = connect(channel.path);
    t.after(() => { replay.destroy(); });
    await once(replay, 'error');
    assert.deepEqual(events, ['connected', command]);
    channel.close();
    if (process.platform !== 'win32') assert.equal(existsSync(dirname(channel.path)), false);
  });
