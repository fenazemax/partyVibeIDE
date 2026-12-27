import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { existsSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { TuiChannel } from '../src/daemon/tui/channel.ts';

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

    const peer = connect(channel.path);
    t.after(() => { peer.destroy(); });
    const reply = once(peer, 'data');
    const command = { type: 'send', text: 'привет\n🌿' };
    const bytes = Buffer.from(`${JSON.stringify(hello)}\n${JSON.stringify(command)}\n`);
    const split = bytes.indexOf('🌿') + 1;
    peer.write(bytes.subarray(0, split));
    peer.write(bytes.subarray(split));
    assert.equal(String((await reply)[0]), '{"type":"received"}\n');
    assert.deepEqual(events, ['connected', command]);
    const replay = connect(channel.path);
    await once(replay, 'error');
    assert.deepEqual(events, ['connected', command]);

    peer.write('x'.repeat(100_001));
    await disconnected;
    channel.close();
    if (process.platform !== 'win32') assert.equal(existsSync(dirname(channel.path)), false);
  });
