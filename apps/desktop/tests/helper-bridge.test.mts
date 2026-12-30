import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentEvent, UnifiedSessionRecord } from '@partyvibe/shared';
import { UnifiedSessionStore } from '../src/daemon/session-store.ts';
import {
  HelperBridge,
  MAX_CONCURRENT_HELPERS_PER_WORKTREE,
} from '../src/daemon/helper-bridge.ts';

function setupBridge(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'pv-helper-bridge-'));
  const store = new UnifiedSessionStore(':memory:');
  const emitted: Array<{ worktreeId: string; sessionId: string; event: AgentEvent }> = [];
  const started: Array<{ helperId: string; prompt: string; cwd: string }> = [];
  const stopped: string[] = [];
  const woken: Array<{ parentId: string; helperId: string; status: string; summary: string }> = [];
  const changedWorktrees: string[] = [];

  const wtId = 'proj1:/repo/wt1';
  const now = Date.now();
  const parent: UnifiedSessionRecord = {
    id: 'parent-1',
    worktreeId: wtId,
    mode: 'chat',
    title: 'Главная задача',
    agentType: 'agy',
    model: 'gemini-neon',
    threadId: 'thr-parent',
    handoffGroupId: 'parent-1',
    createdAt: now,
    updatedAt: now,
  };
  store.upsertSession(parent);

  const bridge = new HelperBridge(store, {
    resolveWorktreeCwd: async (id, isolated) => ({
      worktreeId: isolated ? `${id}-iso` : id,
      cwd: isolated ? '/repo/wt1-iso' : '/repo/wt1',
    }),
    startHelperTurn: async ({ helperSession, cwd, prompt }) => {
      started.push({ helperId: helperSession.id, prompt, cwd });
    },
    stopHelperTurn: async (_wtId, helperId) => {
      stopped.push(helperId);
    },
    emitEventToSession: (worktreeId, sessionId, _agentType, event) => {
      store.appendEvent(sessionId, event);
      emitted.push({ worktreeId, sessionId, event });
    },
    notifySessionsChanged: (worktreeId) => {
      changedWorktrees.push(worktreeId);
    },
    wakeParentSession: async ({ parentSession, helperSession, status, summary }) => {
      woken.push({ parentId: parentSession.id, helperId: helperSession.id, status, summary });
    },
  });

  t.after(async () => {
    await bridge.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  return { dir, store, bridge, parent, wtId, emitted, started, stopped, woken, changedWorktrees };
}

test('HelperBridge HTTP API spawns helpers, polls status_update, reports back with wakeup, and permanently deletes on close (#140)', async (t) => {
  const { dir, store, bridge, parent, emitted, started, stopped, woken } = setupBridge(t);
  await bridge.start(dir);
  assert.ok(bridge.apiUrl.startsWith('http://127.0.0.1:'));

  const headers = {
    Authorization: `Bearer ${bridge.authToken}`,
    'Content-Type': 'application/json',
  };

  // Unauthorized request is rejected
  const unauth = await fetch(`${bridge.apiUrl}/v1/helpers/status?parentSessionId=${parent.id}`);
  assert.equal(unauth.status, 401);

  // 1. Spawn helper
  const spawnRes = await fetch(`${bridge.apiUrl}/v1/helpers/spawn`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      parentSessionId: parent.id,
      title: 'Ревью auth.ts',
      prompt: 'Проверь auth.ts на баги',
      agentType: 'opencode',
    }),
  });
  assert.equal(spawnRes.status, 200);
  const spawnJson = (await spawnRes.json()) as { ok: boolean; helper: { id: string; status: string } };
  assert.equal(spawnJson.ok, true);
  assert.equal(spawnJson.helper.status, 'running');
  const helperId = spawnJson.helper.id;

  // Verify helper persisted in SQLite + started + helper_update emitted to parent
  const helperRow = store.getSession(helperId);
  assert.ok(helperRow);
  assert.equal(helperRow.sessionKind, 'helper');
  assert.equal(helperRow.parentSessionId, parent.id);
  assert.equal(started.length, 1);
  assert.ok(started[0]!.prompt.includes('<partyvibe_helper_role>'));
  assert.ok(emitted.some((e) => e.sessionId === parent.id && e.event.type === 'helper_update' && e.event.status === 'running'));

  // 2. Poll status_update
  const statusRes = await fetch(
    `${bridge.apiUrl}/v1/helpers/status?parentSessionId=${parent.id}&helperId=${helperId}`,
    { headers },
  );
  assert.equal(statusRes.status, 200);
  const statusJson = (await statusRes.json()) as { helpers: Array<{ id: string; running: boolean; possiblyStuck: boolean }> };
  assert.equal(statusJson.helpers.length, 1);
  assert.equal(statusJson.helpers[0]!.running, true);
  assert.equal(statusJson.helpers[0]!.possiblyStuck, false);

  // 3. Helper reports completion -> updates parent pill and wakes parent session
  const reportRes = await fetch(`${bridge.apiUrl}/v1/helpers/report`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      helperSessionId: helperId,
      status: 'done',
      summary: 'Найдено 2 бага в проверке токенов',
    }),
  });
  assert.equal(reportRes.status, 200);
  assert.equal(store.getSession(helperId)?.helperStatus, 'completed');
  assert.equal(woken.length, 1);
  assert.equal(woken[0]!.parentId, parent.id);
  assert.equal(woken[0]!.status, 'completed');
  assert.ok(woken[0]!.summary.includes('Найдено 2 бага'));

  // 4. Close helper -> stops process, emits closed pill update, and permanently deletes from SQLite
  const closeRes = await fetch(`${bridge.apiUrl}/v1/helpers/close`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ parentSessionId: parent.id, helperId }),
  });
  assert.equal(closeRes.status, 200);
  assert.deepEqual(stopped, [helperId]);
  assert.equal(store.getSession(helperId), null, 'closed helper must be permanently deleted from SQLite');
  assert.ok(emitted.some((e) => e.sessionId === parent.id && e.event.type === 'helper_update' && e.event.status === 'closed'));
});

test('HelperBridge enforces max depth = 1, max concurrent helpers = 4, and automatic fallback report (#140)', async (t) => {
  const { bridge, parent, woken } = setupBridge(t);

  // Spawn MAX_CONCURRENT_HELPERS_PER_WORKTREE helpers
  const spawnedIds: string[] = [];
  for (let i = 0; i < MAX_CONCURRENT_HELPERS_PER_WORKTREE; i++) {
    const info = await bridge.spawnHelper({
      parentSessionId: parent.id,
      title: `Напарник ${i + 1}`,
      prompt: `Задача ${i + 1}`,
    });
    spawnedIds.push(info.id);
  }

  // Depth guardrail: helper cannot spawn another helper
  await assert.rejects(
    bridge.spawnHelper({
      parentSessionId: spawnedIds[0]!,
      title: 'Вложенный',
      prompt: 'Нельзя',
    }),
    /глубина/,
  );

  // Concurrency guardrail: 5th concurrent running helper is rejected
  await assert.rejects(
    bridge.spawnHelper({
      parentSessionId: parent.id,
      title: 'Лишний напарник',
      prompt: 'Превышение лимита',
    }),
    /лимит/,
  );

  // Automatic fallback report when a helper finishes its turn without calling `pv helper report`
  await bridge.onHelperTurnFinished(spawnedIds[0]!, 'idle', 'Итоговый ответ без явного report');
  assert.equal(woken.length, 1);
  assert.equal(woken[0]!.helperId, spawnedIds[0]);
  assert.equal(woken[0]!.status, 'completed');
  assert.equal(woken[0]!.summary, 'Итоговый ответ без явного report');
});
