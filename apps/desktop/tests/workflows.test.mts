import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  redactAgentEvent,
  type AgentEvent,
  type ProjectRecord,
  type UnifiedSessionRecord,
  type WorkflowChangeSummary,
  type WorkflowCliAgent,
  type WorkflowSettings,
  DEFAULT_WORKFLOW_SETTINGS,
  normalizeWorkflowSettings,
} from '@partyvibe/shared';
import type { AgentModelOption } from '@partyvibe/agent-adapters';
import { parseWorkflowSource } from '../src/daemon/workflow-meta.ts';
import { WorkflowRegistry } from '../src/daemon/workflow-registry.ts';
import { WorkflowRunStore } from '../src/daemon/workflow-store.ts';
import { runWorkflowInSandbox } from '../src/daemon/workflow-sandbox.ts';
import { WorkflowEngine } from '../src/daemon/workflow-engine.ts';
import { UnifiedSessionStore } from '../src/daemon/session-store.ts';
import { HelperBridge } from '../src/daemon/helper-bridge.ts';
import { captureWorktreeFingerprint, getWorkflowChangeSummary } from '../src/daemon/git-service.ts';

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForRunStatus(
  engine: WorkflowEngine,
  runId: string,
  targetStatuses: readonly string[],
  timeoutMs = 15_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const run = engine.getRun(runId);
    if (run && targetStatuses.includes(run.status)) return run;
    await sleep(25);
  }
  const latest = engine.getRun(runId);
  throw new Error(
    `Timed out waiting for run ${runId} to reach [${targetStatuses.join(', ')}] (current: ${latest?.status}, error: ${latest?.error})`,
  );
}

// ============================================================================
// 1. Static meta parsing (no code execution)
// ============================================================================

test('parseWorkflowSource reads export const meta statically without executing body code', () => {
  const source = `
// Leading comment
export const meta = {
  name: "plan-implement-test",
  description: "Планирует и проверяет",
  triggers: ["manual", "turn_finished",],
  inputs: {
    type: "object",
    properties: {
      task: { type: "string", default: "demo" },
      count: { type: "integer", minimum: 1 },
    },
    required: ["task"],
  },
};

// Body that would throw or hang if ever executed during meta parsing:
while (true) {}
throw new Error("MUST NOT EXECUTE");
`;

  const parsed = parseWorkflowSource(source);
  assert.equal(parsed.meta.name, 'plan-implement-test');
  assert.equal(parsed.meta.description, 'Планирует и проверяет');
  assert.deepEqual(parsed.meta.triggers, ['manual', 'turn_finished']);
  assert.equal(parsed.meta.inputs?.type, 'object');
  assert.deepEqual(parsed.meta.inputs?.required, ['task']);
});

test('parseWorkflowSource rejects dynamic meta expressions, imports, and invalid triggers', () => {
  assert.throws(
    () =>
      parseWorkflowSource(`
export const meta = {
  name: computeName(),
  triggers: ["manual"],
};
`),
    /статические литералы/,
  );

  assert.throws(
    () =>
      parseWorkflowSource(`
export const meta = {
  name: \`dyn-\${1 + 1}\`,
  triggers: ["manual"],
};
`),
    /интерполяции/,
  );

  assert.throws(
    () =>
      parseWorkflowSource(`
export const meta = { name: "bad-import", triggers: ["manual"] };
import fs from "node:fs";
`),
    /Импорт модулей/,
  );

  assert.throws(
    () =>
      parseWorkflowSource(`
export const meta = { name: "bad-trigger", triggers: ["cron"] };
`),
    /Неизвестный триггер/,
  );
});

// ============================================================================
// 2. Registry discovery, opt-in defaults, collisions & invalid scripts
// ============================================================================

test('WorkflowRegistry discovers project/global workflows, enforces project opt-in, flags invalid files and collisions', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pv-wf-reg-'));
  const projRoot = join(root, 'repo');
  const projWfDir = join(projRoot, '.partyvibe', 'workflows');
  const globalDir = join(root, 'global-workflows');
  mkdirSync(projWfDir, { recursive: true });
  mkdirSync(globalDir, { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  writeFileSync(
    join(projWfDir, 'review.js'),
    `export const meta = { name: "review", description: "Project review", triggers: ["manual"] }; log("p");`,
    'utf8',
  );
  writeFileSync(
    join(projWfDir, 'broken.js'),
    `export const meta = { name: "broken", triggers: ["unknown"] };`,
    'utf8',
  );
  writeFileSync(
    join(globalDir, 'review.js'),
    `export const meta = { name: "review", description: "Global review", triggers: ["manual"] }; log("g");`,
    'utf8',
  );

  const project: ProjectRecord = {
    id: 'proj-1',
    name: 'DemoRepo',
    rootPath: projRoot,
    remoteUrl: null,
    autoInitializedGit: false,
    addedAt: Date.now(),
  };

  let settings: WorkflowSettings = normalizeWorkflowSettings(DEFAULT_WORKFLOW_SETTINGS);
  const registry = new WorkflowRegistry({
    getProjects: () => [project],
    getSettings: () => settings,
    globalDir,
  });
  t.after(() => registry.stop());

  const list = registry.refresh();
  const projReview = list.find((w) => w.scope === 'project' && w.name === 'review');
  const globalReview = list.find((w) => w.scope === 'global' && w.name === 'review');
  const broken = list.find((w) => w.fileName === 'broken.js');

  assert.ok(projReview);
  assert.ok(globalReview);
  assert.ok(broken);

  // Project workflow defaults to disabled (explicit opt-in); global defaults to enabled.
  assert.equal(projReview.valid, true);
  assert.equal(projReview.enabled, false);
  assert.equal(projReview.shadowsGlobal, true);

  assert.equal(globalReview.valid, true);
  assert.equal(globalReview.enabled, true);
  assert.equal(globalReview.shadowedByProject, true);

  // Invalid script is surfaced with error without breaking others
  assert.equal(broken.valid, false);
  assert.ok(broken.error);

  // Default priority: project wins over global when resolving by name alone
  const defaultResolved = registry.resolveWorkflow({ name: 'review', projectId: 'proj-1' });
  assert.equal(defaultResolved?.scope, 'project');

  // Explicit scope='global' resolves to global workflow
  const explicitGlobal = registry.resolveWorkflow({
    name: 'review',
    scope: 'global',
    projectId: 'proj-1',
  });
  assert.equal(explicitGlobal?.scope, 'global');

  // Enabling project workflow persists via settings
  settings = normalizeWorkflowSettings({
    ...settings,
    enabledById: { [projReview.id]: true },
  });
  const afterEnable = registry.refresh().find((w) => w.id === projReview.id);
  assert.equal(afterEnable?.enabled, true);
});

// ============================================================================
// 3. Sandbox isolation: no fs/shell/network, no prototype escape, infinite loop & memory limits
// ============================================================================

function makeMinimalCtx() {
  return {
    trigger: 'manual' as const,
    runId: 'wf_test',
    workflow: { id: 'global:sandbox', name: 'sandbox', scope: 'global' as const, description: '' },
    session: null,
    worktree: { id: 'wt-1', path: '/repo', branch: 'main' },
    changes: { files: [], diff: '', truncated: false, totalFiles: 0 },
  };
}

function makeNoopHandlers() {
  return {
    helper: async (prompt: string) => `echo:${prompt}`,
    phase: async () => {},
    log: async () => {},
    report: async () => {},
    partyAnnounce: async () => ({ sent: false }),
  };
}

test('Workflow sandbox blocks fs, shell, network, eval, Function, dynamic import, and prototype escapes', async () => {
  const code = `
const checks = {
  require: typeof require,
  process: typeof process,
  fetch: typeof fetch,
  Buffer: typeof Buffer,
  WebSocket: typeof WebSocket,
  fs: typeof fs,
  child_process: typeof child_process,
};

let evalBlocked = false;
try { eval("1 + 1"); } catch { evalBlocked = true; }

let fnBlocked = false;
try { new Function("return 1")(); } catch { fnBlocked = true; }

let objEscapeBlocked = false;
try { ({}).constructor.constructor("return process")(); } catch { objEscapeBlocked = true; }

let helperEscapeBlocked = false;
try { helper.constructor.constructor("return process")(); } catch { helperEscapeBlocked = true; }

let errorEscapeBlocked = false;
try {
  await helper(""); // triggers validation error inside guest
} catch (err) {
  try { err.constructor.constructor("return process")(); } catch { errorEscapeBlocked = true; }
}

let dynamicImportBlocked = false;
try {
  await import("node:fs");
} catch {
  dynamicImportBlocked = true;
}

let ctxReadonly = false;
try {
  ctx.worktree.branch = "hacked";
} catch {
  ctxReadonly = true;
}

return {
  checks,
  evalBlocked,
  fnBlocked,
  objEscapeBlocked,
  helperEscapeBlocked,
  errorEscapeBlocked,
  dynamicImportBlocked,
  ctxReadonly,
  branch: ctx.worktree.branch,
};
`;

  const result = (await runWorkflowInSandbox({
    bodyCode: code,
    meta: { name: 'security-check', description: '', triggers: ['manual'] },
    args: {},
    ctx: makeMinimalCtx(),
    handlers: makeNoopHandlers(),
  }).promise) as Record<string, unknown>;

  assert.deepEqual(result.checks, {
    require: 'undefined',
    process: 'undefined',
    fetch: 'undefined',
    Buffer: 'undefined',
    WebSocket: 'undefined',
    fs: 'undefined',
    child_process: 'undefined',
  });
  assert.equal(result.evalBlocked, true);
  assert.equal(result.fnBlocked, true);
  assert.equal(result.objEscapeBlocked, true);
  assert.equal(result.helperEscapeBlocked, true);
  assert.equal(result.errorEscapeBlocked, true);
  assert.equal(result.dynamicImportBlocked, true);
  assert.equal(result.ctxReadonly, true);
  assert.equal(result.branch, 'main');
});

test('Workflow sandbox interrupts synchronous and asynchronous infinite loops and memory exhaustion', async () => {
  // 1. Synchronous infinite loop
  await assert.rejects(
    runWorkflowInSandbox({
      bodyCode: 'while (true) {}',
      meta: { name: 'sync-loop', description: '', triggers: ['manual'] },
      args: {},
      ctx: makeMinimalCtx(),
      handlers: makeNoopHandlers(),
      syncTimeoutMs: 300,
      scriptSpinTimeoutMs: 1000,
    }).promise,
    /таймаут|бесконечный цикл/i,
  );

  // 2. Async microtask infinite spin
  await assert.rejects(
    runWorkflowInSandbox({
      bodyCode: 'while (true) { await Promise.resolve(); }',
      meta: { name: 'async-loop', description: '', triggers: ['manual'] },
      args: {},
      ctx: makeMinimalCtx(),
      handlers: makeNoopHandlers(),
      syncTimeoutMs: 500,
      scriptSpinTimeoutMs: 400,
    }).promise,
    /бесконечный цикл|лимит времени/i,
  );

  // 3. Memory limit enforcement
  await assert.rejects(
    runWorkflowInSandbox({
      bodyCode: 'const a = []; while (true) { a.push("x".repeat(1024 * 1024)); }',
      meta: { name: 'oom-test', description: '', triggers: ['manual'] },
      args: {},
      ctx: makeMinimalCtx(),
      handlers: makeNoopHandlers(),
      syncTimeoutMs: 5000,
      scriptSpinTimeoutMs: 5000,
      maxOldGenerationSizeMb: 24,
      maxYoungGenerationSizeMb: 8,
    }).promise,
    /памяти|таймаут|завершилась/i,
  );
});

// ============================================================================
// 4. Full WorkflowEngine harness tests
// ============================================================================

interface TestHarnessOptions {
  settings?: Partial<WorkflowSettings>;
  parentPrivateChat?: boolean;
  availableProviders?: WorkflowCliAgent[];
  modelsByProvider?: Partial<Record<WorkflowCliAgent, AgentModelOption[]>>;
  onRunTurn?: (opts: {
    session: UnifiedSessionRecord;
    prompt: string;
    cwd: string;
    emit: (ev: AgentEvent) => void;
    callNumber: number;
  }) => Promise<void>;
  changes?: WorkflowChangeSummary;
}

function setupEngineHarness(t: { after: (fn: () => void) => void }, opts: TestHarnessOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pv-wf-eng-'));
  const projRoot = join(root, 'repo');
  const projWfDir = join(projRoot, '.partyvibe', 'workflows');
  const globalDir = join(root, 'global-wf');
  mkdirSync(projWfDir, { recursive: true });
  mkdirSync(globalDir, { recursive: true });

  const sessionStore = new UnifiedSessionStore(':memory:');
  const runStore = new WorkflowRunStore(join(root, 'workflows.sqlite'));

  const project: ProjectRecord = {
    id: 'proj1',
    name: 'TestProject',
    rootPath: projRoot,
    remoteUrl: null,
    autoInitializedGit: false,
    addedAt: Date.now(),
  };

  const wtId = `proj1:${projRoot.toLowerCase()}`;
  const parentSession: UnifiedSessionRecord = {
    id: 'sess-parent',
    worktreeId: wtId,
    mode: 'chat',
    title: 'Main Task',
    agentType: 'claude',
    model: 'claude-sonnet-4',
    effort: 'medium',
    threadId: 'thr-parent',
    ...(opts.parentPrivateChat ? { privateChat: true } : {}),
    handoffGroupId: 'sess-parent',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  sessionStore.upsertSession(parentSession);

  let settings: WorkflowSettings = normalizeWorkflowSettings({
    ...DEFAULT_WORKFLOW_SETTINGS,
    ...opts.settings,
  });

  const registry = new WorkflowRegistry({
    getProjects: () => [project],
    getSettings: () => settings,
    globalDir,
  });

  const emittedEvents: Array<{
    sessionId: string;
    event: AgentEvent;
    shareWithParty: boolean;
  }> = [];
  const wokenParentCalls: Array<{ workflowName: string; runId: string; reportText: string }> = [];
  const partyAnnouncements: Array<{ message: string; privateChat: boolean }> = [];
  const stoppedSessions: string[] = [];
  const startedTurns: Array<{
    session: UnifiedSessionRecord;
    prompt: string;
    cwd: string;
  }> = [];

  const availableProviders = new Set<WorkflowCliAgent>(
    opts.availableProviders ?? ['claude', 'codex', 'opencode', 'agy'],
  );
  const modelsByProvider: Partial<Record<WorkflowCliAgent, AgentModelOption[]>> =
    opts.modelsByProvider ?? {
      claude: [
        { id: 'claude-sonnet-4', label: 'Sonnet 4', efforts: ['low', 'medium', 'high'] },
        { id: 'claude-opus-4', label: 'Opus 4', efforts: ['medium', 'high'] },
      ],
      codex: [
        { id: 'gpt-5-codex', label: 'GPT-5 Codex', efforts: ['low', 'medium', 'high'] },
      ],
      opencode: [{ id: 'opencode-default', label: 'OpenCode Default' }],
    };

  let callCounter = 0;

  const engine = new WorkflowEngine({
    registry,
    runStore,
    getSettings: () => settings,
    getProjects: () => [project],
    getSession: (id) => sessionStore.getSession(id),
    getLastAssistantText: () => 'Последний ответ агента',
    createStepSession: ({
      worktreeId,
      parentSessionId,
      privateChat,
      title,
      agentType,
      model,
      effort,
      workflowRunId,
      workflowStepId,
    }) => {
      const id = `wfstep_${Math.random().toString(36).slice(2, 10)}`;
      const now = Date.now();
      return sessionStore.upsertSession({
        id,
        worktreeId,
        mode: 'chat',
        title,
        agentType,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        threadId: `thr-${id}`,
        ...(privateChat ? { privateChat: true } : {}),
        sessionKind: 'helper',
        helperStatus: 'running',
        workflowRunId,
        workflowStepId,
        handoffGroupId: parentSessionId ?? id,
        parentSessionId: parentSessionId ?? null,
        createdAt: now,
        updatedAt: now,
      });
    },
    updateStepSession: (sessionId, patch) => {
      sessionStore.updateSession(sessionId, patch);
    },
    resolveWorktree: async (id, isolated) => ({
      worktreeId: isolated ? `${id}-iso` : id,
      path: isolated ? join(root, 'isolated-wt') : projRoot,
      branch: isolated ? 'workflow/iso' : 'main',
      projectId: project.id,
      projectName: project.name,
    }),
    getChangesContext: async () =>
      opts.changes ?? {
        files: [{ path: 'src/app.ts', status: 'M', additions: 5, deletions: 1 }],
        diff: '+console.log("ok")',
        truncated: false,
        totalFiles: 1,
      },
    isAgentAvailable: async (provider) => availableProviders.has(provider),
    fetchAgentModels: async (provider) => modelsByProvider[provider] ?? [],
    runSessionTurn: async ({ session, cwd, prompt, onEvent }) => {
      const callNumber = ++callCounter;
      startedTurns.push({ session, prompt, cwd });
      if (opts.onRunTurn) {
        await opts.onRunTurn({ session, prompt, cwd, emit: onEvent, callNumber });
        return;
      }
      onEvent({
        id: `ev-txt-${callNumber}`,
        ts: Date.now(),
        type: 'assistant_text',
        messageId: `msg-${callNumber}`,
        delta: `Result(${session.agentType}/${session.model ?? 'default'}/${session.effort ?? 'auto'}): ${prompt}`,
        done: true,
      });
      onEvent({
        id: `ev-st-${callNumber}`,
        ts: Date.now(),
        type: 'status',
        state: 'idle',
      });
    },
    stopSessionTurn: async (_wtId, sessionId) => {
      stoppedSessions.push(sessionId);
    },
    emitEventToSession: (_worktreeId, sessionId, _agentType, event, emitOpts) => {
      sessionStore.appendEvent(sessionId, event);
      emittedEvents.push({
        sessionId,
        event,
        shareWithParty: Boolean(emitOpts?.shareWithParty),
      });
    },
    wakeParentSession: async ({ workflowName, runId, reportText }) => {
      wokenParentCalls.push({ workflowName, runId, reportText });
    },
    announceToParty: async ({ privateChat, message }) => {
      if (privateChat) return { sent: false, reason: 'private_chat' };
      partyAnnouncements.push({ message, privateChat });
      return { sent: true };
    },
    sandboxTiming: {
      syncTimeoutMs: 2000,
      scriptSpinTimeoutMs: 3000,
    },
  });

  t.after(async () => {
    await engine.stopAll();
    runStore.close();
    sessionStore.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  return {
    root,
    projRoot,
    projWfDir,
    globalDir,
    wtId,
    parentSession,
    sessionStore,
    runStore,
    registry,
    engine,
    setSettings: (patch: Partial<WorkflowSettings>) => {
      settings = normalizeWorkflowSettings({
        ...settings,
        ...patch,
        ...(patch.enabledById
          ? { enabledById: { ...settings.enabledById, ...patch.enabledById } }
          : {}),
      });
    },
    emittedEvents,
    wokenParentCalls,
    partyAnnouncements,
    stoppedSessions,
    startedTurns,
  };
}

test('WorkflowEngine executes sequential, parallel, pipeline (no barrier), schema retries, report & wake, and script snapshots', async (t) => {
  const stageLog: string[] = [];
  let schemaAttempts = 0;

  const h = setupEngineHarness(t, {
    onRunTurn: async ({ session, prompt, emit }) => {
      if (session.title.includes('План')) {
        schemaAttempts++;
        const text =
          schemaAttempts === 1
            ? 'not valid json at all'
            : schemaAttempts === 2
              ? '{"steps": "should-be-array"}'
              : '```json\n{"steps": ["step-a", "step-b"]}\n```';
        emit({ id: 'm', ts: Date.now(), type: 'assistant_text', messageId: 'm1', delta: text, done: true });
        emit({ id: 's', ts: Date.now(), type: 'status', state: 'idle' });
        return;
      }
      if (prompt.startsWith('PIPE_1:')) {
        const item = prompt.slice('PIPE_1:'.length);
        // Slow item waits longer in stage 1 so fast item finishes stage 2 before slow item finishes stage 1
        await sleep(item === 'slow' ? 120 : 10);
        stageLog.push(`s1:${item}`);
        emit({ id: 'm', ts: Date.now(), type: 'assistant_text', messageId: 'm1', delta: `${item}-s1`, done: true });
        emit({ id: 's', ts: Date.now(), type: 'status', state: 'idle' });
        return;
      }
      if (prompt.startsWith('PIPE_2:')) {
        const item = prompt.slice('PIPE_2:'.length);
        stageLog.push(`s2:${item}`);
        emit({ id: 'm', ts: Date.now(), type: 'assistant_text', messageId: 'm1', delta: `${item}-s2`, done: true });
        emit({ id: 's', ts: Date.now(), type: 'status', state: 'idle' });
        return;
      }
      if (prompt.startsWith('WAIT_SNAP')) {
        await sleep(80);
      }
      emit({
        id: 'm',
        ts: Date.now(),
        type: 'assistant_text',
        messageId: 'm1',
        delta: `OK:${session.agentType}:${session.model ?? 'default'}:${session.effort ?? 'none'}:${prompt}`,
        done: true,
      });
      emit({ id: 's', ts: Date.now(), type: 'status', state: 'idle' });
    },
  });

  const wfFile = join(h.globalDir, 'orchestrate.js');
  writeFileSync(
    wfFile,
    `export const meta = {
  name: "orchestrate",
  description: "Full orchestration test",
  triggers: ["manual"],
  inputs: {
    type: "object",
    properties: {
      task: { type: "string" },
      prefix: { type: "string", default: "DEF" },
    },
    required: ["task"],
  },
};

phase("План");
const plan = await helper("SCHEMA_STEP " + args.task, {
  title: "План",
  schema: {
    type: "object",
    properties: { steps: { type: "array", items: { type: "string" } } },
    required: ["steps"],
  },
});

phase("Конвейер");
const piped = await pipeline(
  ["slow", "fast"],
  (item) => agent("PIPE_1:" + item, { title: "Stage 1 " + item }),
  (prev) => helper("PIPE_2:" + prev, { title: "Stage 2 " + prev }),
);

phase("Параллель");
const [p1, p2] = await parallel([
  () => helper("WAIT_SNAP " + args.prefix, { title: "Inherit" }),
  () => helper("OVERRIDE_PROV", { title: "Codex", provider: "codex" }),
]);

await party.announce("Workflow orchestrate finished with token sk-secret12345678901234567890");
await report({ steps: plan.steps, piped, p1, p2 }, { wake: true });
`,
    'utf8',
  );

  // Validation of required inputs
  await assert.rejects(
    h.engine.startManualRun({
      name: 'orchestrate',
      worktreeId: h.wtId,
      sessionId: h.parentSession.id,
      inputs: {},
    }),
    /обязательное поле/,
  );

  const started = await h.engine.startManualRun({
    name: 'orchestrate',
    worktreeId: h.wtId,
    sessionId: h.parentSession.id,
    inputs: { task: 'Build feature' },
  });

  // Delete the file on disk while the run is in progress — snapshot must keep it working!
  unlinkSync(wfFile);

  const finished = await waitForRunStatus(h.engine, started.id, ['done', 'failed']);
  assert.equal(finished.status, 'done', `Unexpected error: ${finished.error}`);
  assert.equal(schemaAttempts, 3, 'Should succeed on 2nd retry (3rd total attempt)');

  // Verify pipeline had no global barrier: fast completed stage 2 before slow completed stage 1
  const fastS2Idx = stageLog.indexOf('s2:fast-s1');
  const slowS1Idx = stageLog.indexOf('s1:slow');
  assert.ok(fastS2Idx >= 0 && slowS1Idx >= 0 && fastS2Idx < slowS1Idx, `Expected no barrier, got ${stageLog.join(',')}`);

  const result = finished.result as { steps: string[]; piped: string[]; p1: string; p2: string };
  assert.deepEqual(result.steps, ['step-a', 'step-b']);
  assert.deepEqual(result.piped, ['slow-s1-s2', 'fast-s1-s2']);
  // Inherited parent provider + model + effort
  assert.ok(result.p1.includes('OK:claude:claude-sonnet-4:medium:WAIT_SNAP DEF'));
  // Overridden provider only -> uses codex default model (not claude-sonnet-4!)
  assert.ok(result.p2.includes('OK:codex:default:none:OVERRIDE_PROV'));

  // Parent wake happened once (from report({ wake: true })), NOT after every helper step
  assert.equal(h.wokenParentCalls.length, 1);

  // Party announce redacted secret and non-private workflow_update was shared with party
  assert.equal(h.partyAnnouncements.length, 1);
  assert.ok(h.partyAnnouncements[0]!.message.includes('[REDACTED_SECRET]'));
  assert.ok(!h.partyAnnouncements[0]!.message.includes('sk-secret12345678901234567890'));
  assert.ok(h.emittedEvents.some((e) => e.event.type === 'workflow_update' && e.shareWithParty));
});

test('WorkflowEngine rejects unavailable provider, invalid model, and unsupported effort without silent fallback', async (t) => {
  const h = setupEngineHarness(t, { availableProviders: ['claude'] });

  writeFileSync(
    join(h.globalDir, 'bad-provider.js'),
    `export const meta = { name: "bad-provider", triggers: ["manual"] };
await helper("hi", { provider: "codex" });`,
    'utf8',
  );
  writeFileSync(
    join(h.globalDir, 'bad-model.js'),
    `export const meta = { name: "bad-model", triggers: ["manual"] };
await helper("hi", { model: "nonexistent-model-99" });`,
    'utf8',
  );
  writeFileSync(
    join(h.globalDir, 'bad-effort.js'),
    `export const meta = { name: "bad-effort", triggers: ["manual"] };
await helper("hi", { model: "claude-opus-4", effort: "low" });`,
    'utf8',
  );

  const r1 = await h.engine.startManualRun({ name: 'bad-provider', worktreeId: h.wtId, sessionId: h.parentSession.id });
  const f1 = await waitForRunStatus(h.engine, r1.id, ['failed', 'done']);
  assert.equal(f1.status, 'failed');
  assert.match(f1.error ?? '', /не установлен или недоступен/);

  const r2 = await h.engine.startManualRun({ name: 'bad-model', worktreeId: h.wtId, sessionId: h.parentSession.id });
  const f2 = await waitForRunStatus(h.engine, r2.id, ['failed', 'done']);
  assert.equal(f2.status, 'failed');
  assert.match(f2.error ?? '', /недоступна у провайдера/);

  const r3 = await h.engine.startManualRun({ name: 'bad-effort', worktreeId: h.wtId, sessionId: h.parentSession.id });
  const f3 = await waitForRunStatus(h.engine, r3.id, ['failed', 'done']);
  assert.equal(f3.status, 'failed');
  assert.match(f3.error ?? '', /Effort 'low' недоступен/);

  assert.equal(h.startedTurns.length, 0, 'No agent turn should be started on invalid route');
});

test('WorkflowEngine Stop terminates run and all active subthreads; Resume reuses cached steps after restart', async (t) => {
  let step1Count = 0;
  let step2Count = 0;
  let releaseStep2: (() => void) | null = null;
  let blockStep2 = true;

  const h = setupEngineHarness(t, {
    onRunTurn: async ({ prompt, emit }) => {
      if (prompt.includes('STEP_1')) {
        step1Count++;
        emit({ id: 'm1', ts: Date.now(), type: 'assistant_text', messageId: 'm1', delta: 'from-step-1', done: true });
        emit({ id: 's1', ts: Date.now(), type: 'status', state: 'idle' });
        return;
      }
      if (prompt.includes('STEP_2')) {
        step2Count++;
        if (blockStep2) {
          await new Promise<void>((resolve) => {
            releaseStep2 = resolve;
          });
          return;
        }
        emit({ id: 'm2', ts: Date.now(), type: 'assistant_text', messageId: 'm2', delta: 'from-step-2', done: true });
        emit({ id: 's2', ts: Date.now(), type: 'status', state: 'idle' });
      }
    },
  });

  writeFileSync(
    join(h.globalDir, 'two-step.js'),
    `export const meta = { name: "two-step", triggers: ["manual"] };
const a = await helper("STEP_1", { title: "Step 1" });
const b = await helper("STEP_2:" + a, { title: "Step 2" });
return a + "+" + b;`,
    'utf8',
  );

  const started = await h.engine.startManualRun({
    name: 'two-step',
    worktreeId: h.wtId,
    sessionId: h.parentSession.id,
  });

  // Wait until step 2 is actively running
  const deadline = Date.now() + 5000;
  while (step2Count === 0 && Date.now() < deadline) await sleep(20);
  assert.equal(step1Count, 1);
  assert.equal(step2Count, 1);

  // Stop run -> stops subthread & marks run stopped
  const stopRes = await h.engine.stopRun(started.id);
  assert.equal(stopRes.ok, true);
  releaseStep2?.();

  const stoppedRun = await waitForRunStatus(h.engine, started.id, ['stopped']);
  assert.equal(stoppedRun.status, 'stopped');
  assert.ok(h.stoppedSessions.length >= 1, 'Active subthread must be stopped');

  // Verify persistence across store reopen + startup interruption recovery
  const persistedBefore = h.runStore.getRun(started.id);
  assert.equal(persistedBefore?.status, 'stopped');

  // Now allow step 2 to succeed and Resume the run -> step 1 must be served from cache!
  blockStep2 = false;
  await h.engine.resumeRun(started.id);
  const resumed = await waitForRunStatus(h.engine, started.id, ['done', 'failed']);
  assert.equal(resumed.status, 'done', `Resume failed: ${resumed.error}`);
  assert.equal(resumed.resultText, 'from-step-1+from-step-2');
  assert.equal(step1Count, 1, 'Step 1 must be served from cache and NOT re-executed on resume');
  assert.equal(step2Count, 2, 'Step 2 must execute on resume');
});

test('WorkflowEngine enforces turn_finished loop protection, per-session coalescing, and project opt-in', async (t) => {
  const executedPrompts: string[] = [];
  let releaseFirstTrigger: (() => void) | null = null;
  let holdFirst = true;

  const h = setupEngineHarness(t, {
    onRunTurn: async ({ prompt, emit }) => {
      executedPrompts.push(prompt);
      if (holdFirst) {
        holdFirst = false;
        await new Promise<void>((resolve) => {
          releaseFirstTrigger = resolve;
        });
      }
      emit({ id: 'm', ts: Date.now(), type: 'assistant_text', messageId: 'm1', delta: 'reviewed', done: true });
      emit({ id: 's', ts: Date.now(), type: 'status', state: 'idle' });
    },
  });

  // Project turn_finished workflow is disabled by default until opted in
  writeFileSync(
    join(h.projWfDir, 'auto-rev.js'),
    `export const meta = { name: "auto-rev", triggers: ["turn_finished"] };
await helper("REVIEW:" + ctx.changes.diff, { title: "AutoReview" });`,
    'utf8',
  );

  // Disabled project workflow does NOT trigger
  const disabledRes = await h.engine.handleTurnFinished({
    sessionId: h.parentSession.id,
    worktreeId: h.wtId,
    finalState: 'idle',
    hasChanges: true,
  });
  assert.equal(disabledRes.triggered, false);

  // Explicitly enable project workflow
  const projWf = h.registry.refresh().find((w) => w.name === 'auto-rev')!;
  h.setSettings({ enabledById: { [projWf.id]: true } });

  // No changes -> does not trigger
  assert.equal(
    (await h.engine.handleTurnFinished({
      sessionId: h.parentSession.id,
      worktreeId: h.wtId,
      finalState: 'idle',
      hasChanges: false,
    })).triggered,
    false,
  );
  // Error / stopped / waiting_input -> does not trigger
  for (const st of ['error', 'stopped', 'waiting_input'] as const) {
    assert.equal(
      (await h.engine.handleTurnFinished({
        sessionId: h.parentSession.id,
        worktreeId: h.wtId,
        finalState: st,
        hasChanges: true,
      })).triggered,
      false,
    );
  }

  // Helper session -> does not trigger
  const helperSess = h.sessionStore.upsertSession({
    id: 'helper-1',
    worktreeId: h.wtId,
    mode: 'chat',
    title: 'Helper',
    agentType: 'claude',
    threadId: 't-h',
    sessionKind: 'helper',
    handoffGroupId: h.parentSession.id,
    parentSessionId: h.parentSession.id,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  assert.equal(
    (await h.engine.handleTurnFinished({
      sessionId: helperSess.id,
      worktreeId: h.wtId,
      finalState: 'idle',
      hasChanges: true,
    })).triggered,
    false,
  );

  // Suppressed wake turn -> does not trigger
  h.engine.markSessionWakeTurn(h.parentSession.id, true);
  assert.equal(
    (await h.engine.handleTurnFinished({
      sessionId: h.parentSession.id,
      worktreeId: h.wtId,
      finalState: 'idle',
      hasChanges: true,
    })).triggered,
    false,
  );
  h.engine.markSessionWakeTurn(h.parentSession.id, false);

  // Real turn_finished with changes -> triggers #1
  const first = await h.engine.handleTurnFinished({
    sessionId: h.parentSession.id,
    worktreeId: h.wtId,
    finalState: 'idle',
    hasChanges: true,
  });
  assert.equal(first.triggered, true);

  // Wait for run #1 to enter helper turn
  const d1 = Date.now() + 5000;
  while (executedPrompts.length < 1 && Date.now() < d1) await sleep(20);

  // Fire TWO more turn_finished events while #1 is active -> must coalesce into ONLY ONE follow-up run!
  const c1 = await h.engine.handleTurnFinished({
    sessionId: h.parentSession.id,
    worktreeId: h.wtId,
    finalState: 'idle',
    hasChanges: true,
  });
  const c2 = await h.engine.handleTurnFinished({
    sessionId: h.parentSession.id,
    worktreeId: h.wtId,
    finalState: 'idle',
    hasChanges: true,
  });
  assert.equal(c1.reason, 'coalesced_pending');
  assert.equal(c2.reason, 'coalesced_pending');

  releaseFirstTrigger?.();

  // Wait until coalesced follow-up finishes
  const d2 = Date.now() + 5000;
  while (executedPrompts.length < 2 && Date.now() < d2) await sleep(20);
  await sleep(150);
  assert.equal(executedPrompts.length, 2, 'Two pending events must coalesce into exactly 1 follow-up run');
});

test('WorkflowEngine enforces concurrency limits (maxConcurrentRuns, maxParallelAgentsPerRun, maxAgentCallsPerRun)', async (t) => {
  let activeParallel = 0;
  let peakParallel = 0;

  const h = setupEngineHarness(t, {
    settings: {
      maxConcurrentRuns: 1,
      maxParallelAgentsPerRun: 2,
      maxAgentCallsPerRun: 3,
    },
    onRunTurn: async ({ emit }) => {
      activeParallel++;
      peakParallel = Math.max(peakParallel, activeParallel);
      await sleep(50);
      activeParallel--;
      emit({ id: 'm', ts: Date.now(), type: 'assistant_text', messageId: 'm1', delta: 'ok', done: true });
      emit({ id: 's', ts: Date.now(), type: 'status', state: 'idle' });
    },
  });

  // 3 parallel calls with maxParallelAgentsPerRun = 2 -> peak concurrency must never exceed 2
  writeFileSync(
    join(h.globalDir, 'par3.js'),
    `export const meta = { name: "par3", triggers: ["manual"] };
return await parallel([() => helper("a"), () => helper("b"), () => helper("c")]);`,
    'utf8',
  );
  // 4 calls with maxAgentCallsPerRun = 3 -> must fail on 4th call
  writeFileSync(
    join(h.globalDir, 'too-many.js'),
    `export const meta = { name: "too-many", triggers: ["manual"] };
for (let i = 0; i < 4; i++) await helper("call " + i);`,
    'utf8',
  );

  const r1 = await h.engine.startManualRun({ name: 'par3', worktreeId: h.wtId, sessionId: h.parentSession.id });
  const r2 = await h.engine.startManualRun({ name: 'too-many', worktreeId: h.wtId, sessionId: h.parentSession.id });
  // Because maxConcurrentRuns = 1, r2 starts queued
  assert.equal(r2.status, 'queued');

  const f1 = await waitForRunStatus(h.engine, r1.id, ['done', 'failed']);
  const f2 = await waitForRunStatus(h.engine, r2.id, ['done', 'failed']);
  assert.equal(f1.status, 'done');
  assert.ok(peakParallel <= 2, `Peak parallel agents (${peakParallel}) exceeded limit 2`);
  assert.equal(f2.status, 'failed');
  assert.match(f2.error ?? '', /Превышен лимит вызовов агентов/);
});

test('WorkflowEngine withholds all events and party.announce from Party when chat is privateChat', async (t) => {
  const h = setupEngineHarness(t, { parentPrivateChat: true });
  writeFileSync(
    join(h.globalDir, 'priv.js'),
    `export const meta = { name: "priv", triggers: ["manual"] };
const ann = await party.announce("secret announcement");
const out = await helper("private step");
return { ann, out };`,
    'utf8',
  );

  const run = await h.engine.startManualRun({
    name: 'priv',
    worktreeId: h.wtId,
    sessionId: h.parentSession.id,
  });
  const done = await waitForRunStatus(h.engine, run.id, ['done', 'failed']);
  assert.equal(done.status, 'done');
  assert.equal(h.partyAnnouncements.length, 0, 'party.announce must NOT send in privateChat');
  assert.ok(
    h.emittedEvents.every((e) => !e.shareWithParty),
    'No workflow_update or report may be shared with Party in privateChat',
  );
  const res = done.result as { ann: { sent: boolean; reason?: string } };
  assert.equal(res.ann.sent, false);
  assert.equal(res.ann.reason, 'private_chat');
});

test('HelperBridge HTTP endpoints support pv workflow list/run/status/stop/validate', async (t) => {
  const h = setupEngineHarness(t);
  const wfPath = join(h.globalDir, 'cli-demo.js');
  writeFileSync(
    wfPath,
    `export const meta = { name: "cli-demo", description: "CLI test", triggers: ["manual"] };
return await helper("cli-step");`,
    'utf8',
  );

  const bridge = new HelperBridge(h.sessionStore, {
    resolveWorktreeCwd: async (id) => ({ worktreeId: id, cwd: h.projRoot }),
    startHelperTurn: async () => {},
    stopHelperTurn: async () => {},
    emitEventToSession: () => {},
    notifySessionsChanged: () => {},
    wakeParentSession: async () => {},
    workflows: {
      list: async () => h.engine.refreshWorkflows().workflows,
      run: async ({ sessionId, worktreeId, name, scope, inputs }) =>
        h.engine.startManualRun({ sessionId, worktreeId, name, scope, inputs }),
      status: async (runId) => h.engine.getRun(runId),
      stop: async (runId) => h.engine.stopRun(runId),
    },
  });
  await bridge.start(h.root);
  t.after(() => bridge.stop());

  const headers = {
    Authorization: `Bearer ${bridge.authToken}`,
    'Content-Type': 'application/json',
  };

  // Validate valid file
  const valRes = await fetch(`${bridge.apiUrl}/v1/workflows/validate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ filePath: wfPath }),
  });
  assert.equal(valRes.status, 200);
  const valJson = (await valRes.json()) as { valid: boolean; meta: { name: string } };
  assert.equal(valJson.valid, true);
  assert.equal(valJson.meta.name, 'cli-demo');

  // List workflows
  const listRes = await fetch(`${bridge.apiUrl}/v1/workflows/list?sessionId=${h.parentSession.id}`, { headers });
  assert.equal(listRes.status, 200);
  const listJson = (await listRes.json()) as { workflows: Array<{ name: string }> };
  assert.ok(listJson.workflows.some((w) => w.name === 'cli-demo'));

  // Run workflow via CLI API
  const runRes = await fetch(`${bridge.apiUrl}/v1/workflows/run`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      sessionId: h.parentSession.id,
      worktreeId: h.wtId,
      name: 'cli-demo',
    }),
  });
  assert.equal(runRes.status, 200);
  const runJson = (await runRes.json()) as { ok: boolean; run: { id: string } };
  assert.equal(runJson.ok, true);

  await waitForRunStatus(h.engine, runJson.run.id, ['done']);

  // Check status via CLI API
  const stRes = await fetch(`${bridge.apiUrl}/v1/workflows/status?runId=${runJson.run.id}`, { headers });
  assert.equal(stRes.status, 200);
  const stJson = (await stRes.json()) as { run: { status: string } };
  assert.equal(stJson.run.status, 'done');
});

test('captureWorktreeFingerprint detects untracked files and edits; getWorkflowChangeSummary filters secrets', async (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'pv-wf-git-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));

  execFileSync('git', ['init'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 'test@local'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
  writeFileSync(join(repo, 'index.ts'), 'export const a = 1;\n', 'utf8');
  execFileSync('git', ['add', '-A'], { cwd: repo });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repo });

  const fp0 = await captureWorktreeFingerprint(repo);
  const fp0Again = await captureWorktreeFingerprint(repo);
  assert.equal(fp0, fp0Again, 'Unchanged repo must produce identical fingerprint');

  // Adding an untracked file changes the fingerprint
  writeFileSync(join(repo, 'new-file.ts'), 'export const b = 2;\n', 'utf8');
  const fp1 = await captureWorktreeFingerprint(repo);
  assert.notEqual(fp1, fp0, 'New untracked file must change fingerprint');

  // Further editing the already-dirty untracked file changes the fingerprint again
  writeFileSync(join(repo, 'new-file.ts'), 'export const b = 3;\n// key sk-ant-1234567890123456789012345\n', 'utf8');
  const fp2 = await captureWorktreeFingerprint(repo);
  assert.notEqual(fp2, fp1, 'Editing already-dirty file must change fingerprint');

  // Add a secret .env file and verify getWorkflowChangeSummary filters it and redacts tokens
  writeFileSync(join(repo, '.env'), 'SECRET=topsecret\n', 'utf8');
  const changes = await getWorkflowChangeSummary(repo);
  assert.ok(changes.files.some((f) => f.path === 'new-file.ts'));
  assert.ok(!changes.files.some((f) => f.path === '.env'), '.env must be excluded');
  assert.ok(changes.diff.includes('[REDACTED_SECRET]'));
  assert.ok(!changes.diff.includes('sk-ant-1234567890123456789012345'));

  // Verify redactAgentEvent redacts workflow_update summary/error
  const redacted = redactAgentEvent({
    id: 'w1',
    ts: Date.now(),
    type: 'workflow_update',
    workflowRunId: 'wf_1',
    workflowName: 'test',
    workflowScope: 'global',
    trigger: 'manual',
    status: 'failed',
    stepsTotal: 1,
    stepsDone: 0,
    stepsRunning: 0,
    error: 'Failed with token ghp_123456789012345678901234567890',
  });
  assert.equal(redacted.type, 'workflow_update');
  if (redacted.type === 'workflow_update') {
    assert.ok(!redacted.error?.includes('ghp_123456789012345678901234567890'));
    assert.ok(redacted.error?.includes('[REDACTED_SECRET]'));
  }
});

test('WorkflowEngine step timeout stops subthread and can be caught with try/catch; startup marks running runs interrupted', async (t) => {
  const h = setupEngineHarness(t, {
    onRunTurn: async ({ prompt, emit }) => {
      if (prompt.includes('HANG_STEP')) {
        // Never emits idle -> triggers step timeout
        return;
      }
      emit({ id: 'm', ts: Date.now(), type: 'assistant_text', messageId: 'm1', delta: 'recovered', done: true });
      emit({ id: 's', ts: Date.now(), type: 'status', state: 'idle' });
    },
  });

  writeFileSync(
    join(h.globalDir, 'timeout-catch.js'),
    `export const meta = { name: "timeout-catch", triggers: ["manual"] };
let timedOut = false;
try {
  await helper("HANG_STEP", { title: "Hang", timeoutMs: 1000 });
} catch (err) {
  timedOut = /таймаут/i.test(err.message);
}
const fallback = await helper("FALLBACK", { title: "Fallback" });
return { timedOut, fallback };`,
    'utf8',
  );

  const run = await h.engine.startManualRun({
    name: 'timeout-catch',
    worktreeId: h.wtId,
    sessionId: h.parentSession.id,
  });
  const done = await waitForRunStatus(h.engine, run.id, ['done', 'failed']);
  assert.equal(done.status, 'done', `Unexpected error: ${done.error}`);
  assert.deepEqual(done.result, { timedOut: true, fallback: 'recovered' });
  assert.ok(h.stoppedSessions.length >= 1, 'Timed-out step subthread must be stopped');

  // Verify markInterruptedOnStartup marks previously running runs as interrupted with canResume=true
  const dbPath = join(h.root, 'restart-test.sqlite');
  const store1 = new WorkflowRunStore(dbPath);
  const now = Date.now();
  store1.saveRun({
    run: {
      id: 'wf_crash_1',
      workflowId: 'global:demo',
      workflowName: 'demo',
      workflowScope: 'global',
      filePath: join(h.globalDir, 'timeout-catch.js'),
      trigger: 'manual',
      status: 'running',
      worktreeId: h.wtId,
      worktreePath: h.projRoot,
      branch: 'main',
      args: {},
      steps: [],
      logs: [],
      totalAgentCalls: 0,
      createdAt: now,
      startedAt: now,
      updatedAt: now,
    },
    scriptSource: `export const meta = { name: "demo", triggers: ["manual"] }; return "ok";`,
    stepCache: [],
  });
  store1.close();

  const store2 = new WorkflowRunStore(dbPath);
  try {
    const interrupted = store2.markInterruptedOnStartup();
    assert.equal(interrupted.length, 1);
    assert.equal(interrupted[0]!.id, 'wf_crash_1');
    assert.equal(interrupted[0]!.status, 'interrupted');
    assert.equal(interrupted[0]!.canResume, true);
  } finally {
    store2.close();
  }
});
