import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { TuiRuntime, type RuntimeEvent } from '../src/daemon/tui/runtime.ts';

test('TuiRuntime persists structured tool calls in SQLite and reloads them across restarts', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-tui-tools-'));
  const dbPath = join(dir, 'tui.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const events: RuntimeEvent[] = [];
  const runtime = new TuiRuntime(
    dbPath,
    () => {},
    async (_turn, delta, tool) => {
      tool?.({
        callId: 'c1',
        name: 'bash',
        summary: 'pnpm test',
        status: 'running',
        startedAt: Date.now() - 120,
      });
      tool?.({
        callId: 'c1',
        name: 'bash',
        summary: 'pnpm test',
        status: 'done',
        output: 'all tests passed',
        startedAt: Date.now() - 120,
        durationMs: 120,
      });
      delta('Done!');
    },
  );

  runtime.attach('pane-1', 'tree-1', 'repo · main', (ev) => events.push(ev));
  const initialState = events.find((e) => e.type === 'state');
  assert.ok(initialState && initialState.type === 'state');
  const session = initialState.active;

  runtime.dispatch('pane-1', {
    type: 'select',
    session,
    account: 'cli:claude',
    model: 'default',
    name: 'Claude Code',
  });
  const boundState = [...events].reverse().find((e) => e.type === 'state');
  assert.ok(boundState && boundState.type === 'state');
  const activeSession = boundState.active;

  runtime.dispatch('pane-1', { type: 'send', session: activeSession, text: 'run tests' });
  await new Promise((r) => setTimeout(r, 80));

  const toolEvents = events.filter((e) => e.type === 'tool');
  assert.equal(toolEvents.length, 2);
  assert.equal(toolEvents[0]!.tool.status, 'running');
  assert.equal(toolEvents[1]!.tool.status, 'done');
  assert.equal(toolEvents[1]!.tool.output, 'all tests passed');

  runtime.close();

  // Reopen fresh TuiRuntime and verify persisted tool_calls are loaded with messages
  const reloadedEvents: RuntimeEvent[] = [];
  const runtime2 = new TuiRuntime(dbPath);
  try {
    runtime2.attach('pane-2', 'tree-1', 'repo · main', (ev) => reloadedEvents.push(ev));
    const state2 = reloadedEvents.find((e) => e.type === 'state');
    assert.ok(state2 && state2.type === 'state');
    const assistantMsg = state2.messages.find((m) => m.role === 'assistant');
    assert.ok(assistantMsg);
    assert.equal(assistantMsg.text, 'Done!');
    assert.equal(assistantMsg.tools?.length, 1);
    assert.equal(assistantMsg.tools?.[0]?.name, 'bash');
    assert.equal(assistantMsg.tools?.[0]?.status, 'done');
    assert.equal(assistantMsg.tools?.[0]?.output, 'all tests passed');
  } finally {
    runtime2.close();
  }
});
