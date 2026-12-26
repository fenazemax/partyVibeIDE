import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getAgentDescriptor } from '@partyvibe/agent-adapters';

test('agy runs with --dangerously-skip-permissions in print and interactive modes', () => {
  const agy = getAgentDescriptor('agy');
  assert.ok(agy);
  const args = agy.buildPromptArgs('fix the bug', 'model-x');
  assert.ok(args.includes('--dangerously-skip-permissions'));
  assert.ok(agy.interactiveArgs.includes('--dangerously-skip-permissions'));
  assert.deepEqual(args.slice(0, 2), ['-p', 'fix the bug']);
});
