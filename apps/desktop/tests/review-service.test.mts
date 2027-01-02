import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  buildFixPromptForFinding,
  parseReviewResponse,
  type AgentEvent,
  type UnifiedSessionRecord,
  type WorktreeReviewState,
  type WorktreeVisibility,
} from '@partyvibe/shared';
import { HelperBridge } from '../src/daemon/helper-bridge.ts';
import {
  ReviewService,
  buildReviewPrompt,
  collectReviewPayload,
  findNearestReviewMd,
  type ReviewSyncPayload,
} from '../src/daemon/review-service.ts';
import { UnifiedSessionStore } from '../src/daemon/session-store.ts';

function createTempGitRepo(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(join(tmpdir(), 'pv-review-test-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@local'], { cwd: dir, stdio: 'ignore' });
  writeFileSync(join(dir, 'README.md'), '# demo\n', 'utf8');
  execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

test('findNearestReviewMd picks closest REVIEW.md upward and never escapes worktree', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pv-review-md-'));
  const outside = mkdtempSync(join(tmpdir(), 'pv-review-outside-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  // No REVIEW.md anywhere -> null
  mkdirSync(join(root, 'apps', 'server', 'src'), { recursive: true });
  writeFileSync(join(root, 'apps', 'server', 'src', 'index.ts'), 'export const x = 1;\n', 'utf8');
  assert.equal(findNearestReviewMd(root, 'apps/server/src/index.ts'), null);

  // Root REVIEW.md applies when nested directory has none
  writeFileSync(join(root, 'REVIEW.md'), '# Root rules\n- Check errors', 'utf8');
  const fromRoot = findNearestReviewMd(root, 'apps/server/src/index.ts');
  assert.deepEqual(fromRoot, { path: 'REVIEW.md', content: '# Root rules\n- Check errors' });

  // Closer REVIEW.md overrides (replaces) root REVIEW.md for nested files
  writeFileSync(join(root, 'apps', 'server', 'REVIEW.md'), '# Server rules\n- Validate WS', 'utf8');
  const fromNested = findNearestReviewMd(root, 'apps/server/src/index.ts');
  assert.deepEqual(fromNested, {
    path: 'apps/server/REVIEW.md',
    content: '# Server rules\n- Validate WS',
  });

  // Sibling directory still uses root REVIEW.md
  mkdirSync(join(root, 'packages', 'shared'), { recursive: true });
  const fromSibling = findNearestReviewMd(root, 'packages/shared/index.ts');
  assert.deepEqual(fromSibling, { path: 'REVIEW.md', content: '# Root rules\n- Check errors' });

  // Path traversal attempts are rejected
  assert.equal(findNearestReviewMd(root, '../outside.ts'), null);
  assert.equal(findNearestReviewMd(root, 'apps/../../outside.ts'), null);

  // Symlink REVIEW.md pointing outside worktree must be ignored
  writeFileSync(join(outside, 'SECRET_REVIEW.md'), '# Outside secret rules', 'utf8');
  mkdirSync(join(root, 'symdir'), { recursive: true });
  let symlinkCreated = false;
  try {
    symlinkSync(join(outside, 'SECRET_REVIEW.md'), join(root, 'symdir', 'REVIEW.md'));
    symlinkCreated = true;
  } catch {
    // Windows without Developer Mode / elevation may reject file symlinks
  }
  if (symlinkCreated) {
    const resolved = findNearestReviewMd(root, 'symdir/app.ts');
    // Must skip symlinked symdir/REVIEW.md and fall back to root REVIEW.md
    assert.equal(resolved?.path, 'REVIEW.md');
  }
});

test('parseReviewResponse parses raw JSON, fenced JSON, file-level findings, and rejects invalid payloads', () => {
  const validRaw = JSON.stringify({
    summary: 'Найдены 2 замечания',
    findings: [
      {
        file: './apps\\server\\src\\index.ts',
        line: 42,
        severity: 'ERROR',
        message: 'Ошибка не обработана',
        suggestion: 'Обернуть в try/catch',
      },
      {
        file: 'README.md',
        severity: 'info',
        message: 'Уточнить описание',
      },
    ],
  });

  const r1 = parseReviewResponse(validRaw);
  assert.equal(r1.ok, true);
  if (r1.ok) {
    assert.equal(r1.data.summary, 'Найдены 2 замечания');
    assert.equal(r1.data.findings.length, 2);
    assert.equal(r1.data.findings[0]?.file, 'apps/server/src/index.ts');
    assert.equal(r1.data.findings[0]?.line, 42);
    assert.equal(r1.data.findings[0]?.severity, 'error');
    assert.equal(r1.data.findings[1]?.line, undefined);
    assert.equal(r1.data.findings[1]?.suggestion, undefined);
  }

  const fenced = [
    'Вот результат ревью:',
    '```json',
    '{"summary": "Всё хорошо", "findings": []}',
    '```',
  ].join('\n');
  const r2 = parseReviewResponse(fenced);
  assert.equal(r2.ok, true);
  if (r2.ok) {
    assert.equal(r2.data.summary, 'Всё хорошо');
    assert.deepEqual(r2.data.findings, []);
  }

  assert.equal(parseReviewResponse('not json at all').ok, false);
  assert.equal(parseReviewResponse('{"summary": "ok"}').ok, false);
  assert.equal(
    parseReviewResponse(
      JSON.stringify({
        summary: 'bad severity',
        findings: [{ file: 'a.ts', line: 1, severity: 'critical', message: 'nope' }],
      }),
    ).ok,
    false,
  );
  assert.equal(
    parseReviewResponse(
      JSON.stringify({
        summary: 'bad line',
        findings: [{ file: 'a.ts', line: 0, severity: 'error', message: 'nope' }],
      }),
    ).ok,
    false,
  );
});

test('collectReviewPayload filters secret files, enforces diff budget, and tracks skipped files', async (t) => {
  const repo = createTempGitRepo(t);
  writeFileSync(join(repo, '.env'), 'SECRET_KEY=sk-123456789012345678901234567890\n', 'utf8');
  writeFileSync(join(repo, 'small.ts'), 'export const a = 1;\n', 'utf8');
  writeFileSync(join(repo, 'large.ts'), `${'const line = "abcdefghij";\n'.repeat(200)}`, 'utf8');
  writeFileSync(join(repo, 'REVIEW.md'), '# Rules\n- Check types', 'utf8');

  const payload = await collectReviewPayload(repo, { maxDiffChars: 1200 });
  assert.equal(payload.files.some((f) => f.path === '.env'), false);
  assert.equal(payload.skippedFiles.includes('.env'), false);
  assert.equal(payload.truncatedDiff, true);
  assert.ok(payload.files.length >= 1);
  assert.ok(payload.skippedFiles.includes('large.ts'));

  const prompt = buildReviewPrompt(payload);
  assert.match(prompt, /REVIEW\.md/);
  assert.match(prompt, /large\.ts/);
  assert.doesNotMatch(prompt, /SECRET_KEY/);
});

test('ReviewService runs helper without waking parent, preserves previous review on error/cancel, and enforces privacy', async (t) => {
  const repo = createTempGitRepo(t);
  writeFileSync(join(repo, 'app.ts'), 'export const answer = 42;\n', 'utf8');

  const sessionStore = new UnifiedSessionStore(':memory:');
  const worktreeId = `proj1:${repo.toLowerCase()}`;
  let visibility: WorktreeVisibility = 'party';

  const parent: UnifiedSessionRecord = {
    id: 'parent-main',
    worktreeId,
    mode: 'chat',
    title: 'Основная сессия',
    agentType: 'agy',
    model: 'gemini-neon',
    threadId: 'thr-main',
    privateChat: false,
    handoffGroupId: 'parent-main',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  sessionStore.upsertSession(parent);

  const wokenParents: string[] = [];
  const emittedEvents: Array<{ sessionId: string; event: AgentEvent }> = [];
  const syncedPayloads: ReviewSyncPayload[] = [];
  const reviewStates: WorktreeReviewState[] = [];
  const startedHelpers: Array<{ helperSession: UnifiedSessionRecord; prompt: string }> = [];
  const stoppedHelpers: string[] = [];

  const helperBridge = new HelperBridge(sessionStore, {
    resolveWorktreeCwd: async (id) => ({ worktreeId: id, cwd: repo }),
    startHelperTurn: async ({ helperSession, prompt }) => {
      startedHelpers.push({ helperSession, prompt });
    },
    stopHelperTurn: async (_wtId, helperId) => {
      stoppedHelpers.push(helperId);
    },
    emitEventToSession: (_wtId, sessionId, _agentType, event) => {
      sessionStore.appendEvent(sessionId, event);
      emittedEvents.push({ sessionId, event });
    },
    notifySessionsChanged: () => {},
    wakeParentSession: async ({ parentSession }) => {
      wokenParents.push(parentSession.id);
    },
  });

  t.after(async () => {
    await helperBridge.stop();
    sessionStore.close();
  });

  const service = new ReviewService({
    sessionStore,
    helperBridge,
    resolveWorktreePath: async () => repo,
    getWorktreeVisibility: () => visibility,
    emitReviewState: (st) => reviewStates.push(st),
    emitEventToSession: (_wtId, sessionId, _agentType, event) => {
      sessionStore.appendEvent(sessionId, event);
      emittedEvents.push({ sessionId, event });
    },
    syncReviewToParty: (payload) => syncedPayloads.push(payload),
  });

  // 1. Successful review run
  const runningState = await service.startReview({
    worktreeId,
    parentSessionId: parent.id,
  });
  assert.equal(runningState.status, 'running');
  assert.ok(runningState.helperSessionId);
  assert.equal(startedHelpers.length, 1);

  const validJson = JSON.stringify({
    summary: 'Найдено замечание',
    findings: [
      {
        file: 'app.ts',
        line: 1,
        severity: 'warning',
        message: 'Утечка токена sk-1234567890abcdefghijklmnop',
        suggestion: 'Удалить password=supersecret',
      },
      {
        file: '.env',
        line: 1,
        severity: 'error',
        message: 'Secret file finding must be dropped',
      },
    ],
  });
  await helperBridge.onHelperTurnFinished(runningState.helperSessionId!, 'idle', validJson);

  const completed = service.getState(worktreeId);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.result?.findings.length, 1);
  assert.equal(completed.result?.findings[0]?.file, 'app.ts');
  // Main chat must NOT be woken or spammed with helper_update
  assert.equal(wokenParents.length, 0);
  assert.equal(emittedEvents.some((e) => e.sessionId === parent.id), false);
  // Party sync received redacted text and no .env findings
  assert.equal(syncedPayloads.length, 1);
  assert.equal(syncedPayloads[0]?.comments.length, 1);
  assert.doesNotMatch(syncedPayloads[0]?.comments[0]?.text ?? '', /sk-1234567890/);
  assert.doesNotMatch(syncedPayloads[0]?.comments[0]?.reviewMeta.suggestion ?? '', /supersecret/);

  // 2. Invalid JSON on next run preserves previous review result
  const run2 = await service.startReview({ worktreeId, parentSessionId: parent.id });
  await helperBridge.onHelperTurnFinished(run2.helperSessionId!, 'idle', 'not valid json');
  const errored = service.getState(worktreeId);
  assert.equal(errored.status, 'error');
  assert.ok(errored.error);
  assert.equal(errored.result?.reviewId, completed.result?.reviewId);

  // 3. Cancel preserves previous review result
  const run3 = await service.startReview({ worktreeId, parentSessionId: parent.id });
  const cancelled = await service.cancelReview(worktreeId);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.result?.reviewId, completed.result?.reviewId);
  assert.ok(stoppedHelpers.includes(run3.helperSessionId!));

  // 4. Stale detection when file changes
  writeFileSync(join(repo, 'app.ts'), 'export const answer = 43;\n', 'utf8');
  await service.markStaleIfDiffChanged(worktreeId, repo);
  assert.equal(service.getState(worktreeId).stale, true);

  // 5. Private chat -> review stays local, never syncs to relay
  sessionStore.updateSession(parent.id, { privateChat: true });
  const syncCountBeforePrivate = syncedPayloads.length;
  const runPrivate = await service.startReview({ worktreeId, parentSessionId: parent.id });
  const privateHelper = sessionStore.getSession(runPrivate.helperSessionId!);
  assert.equal(privateHelper?.privateChat, true);
  await helperBridge.onHelperTurnFinished(
    runPrivate.helperSessionId!,
    'idle',
    JSON.stringify({
      summary: 'Приватное ревью',
      findings: [{ file: 'app.ts', line: 1, severity: 'info', message: 'Private note' }],
    }),
  );
  assert.equal(service.getState(worktreeId).result?.privateOnly, true);
  assert.equal(syncedPayloads.length, syncCountBeforePrivate);

  // 6. Private worktree -> review stays local even if chat is not private
  sessionStore.updateSession(parent.id, { privateChat: false });
  visibility = 'private';
  const runPrivWt = await service.startReview({ worktreeId, parentSessionId: parent.id });
  await helperBridge.onHelperTurnFinished(
    runPrivWt.helperSessionId!,
    'idle',
    JSON.stringify({
      summary: 'Приватный worktree',
      findings: [{ file: 'app.ts', line: 1, severity: 'info', message: 'Private wt note' }],
    }),
  );
  assert.equal(service.getState(worktreeId).result?.privateOnly, true);
  assert.equal(syncedPayloads.length, syncCountBeforePrivate);
});

test('buildFixPromptForFinding formats file, line, severity, message, and suggestion', () => {
  const prompt = buildFixPromptForFinding({
    file: 'apps/server/src/index.ts',
    line: 42,
    severity: 'error',
    message: 'Ошибка не обработана',
    suggestion: 'Добавить try/catch',
  });
  assert.match(prompt, /apps\/server\/src\/index\.ts:42/);
  assert.match(prompt, /Ошибка не обработана/);
  assert.match(prompt, /Добавить try\/catch/);
});
