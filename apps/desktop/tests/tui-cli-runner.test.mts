import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cliAccountId,
  isCliAccount,
  listCliModels,
  parseCliAgentType,
  resolveCliModelName,
} from '../src/daemon/tui/cli-runner.ts';
import { TuiInput } from '../src/daemon/tui/input.ts';

test('CLI account helpers recognize all registered providers and reject unknown or non-CLI IDs', () => {
  for (const agent of ['agy', 'claude', 'codex', 'opencode', 'kimi', 'cursor'] as const) {
    const id = cliAccountId(agent);
    assert.equal(isCliAccount(id), true);
    assert.equal(parseCliAgentType(id), agent);
    assert.ok(resolveCliModelName(agent, 'default').length > 0);
  }
  assert.equal(isCliAccount('cli:pty'), false);
  assert.equal(isCliAccount('cli:unknown'), false);
  assert.equal(isCliAccount('550e8400-e29b-41d4-a716-446655440000'), false);
  assert.equal(parseCliAgentType('550e8400-e29b-41d4-a716-446655440000'), null);
});

test('listCliModels returns a non-empty catalog with default option for registered providers', async () => {
  const catalog = await listCliModels('claude');
  assert.equal(catalog.type, 'models');
  assert.equal(catalog.account, 'cli:claude');
  assert.ok(catalog.models.length >= 1);
  assert.equal(catalog.models[0]?.slug, 'default');
});

test('TuiInput recovers from missing ConPTY paste acknowledgement instead of deadlocking input', async () => {
  const written: string[] = [];
  const pasted: string[] = [];
  const input = new TuiInput(
    (text) => written.push(text),
    (text) => pasted.push(text),
  );
  input.acknowledge('ready');
  input.push('hello', false);
  input.push('CLIPBOARD', true);
  input.push('after', false);

  assert.deepEqual(written, ['hello', '\x19']);
  assert.deepEqual(pasted, []);

  // Wait past the 1500ms recovery timeout for 'pull' -> 'pasted' -> flush
  await new Promise((r) => setTimeout(r, 3200));
  assert.deepEqual(pasted, ['CLIPBOARD']);
  assert.deepEqual(written, ['hello', '\x19', 'after']);
});
