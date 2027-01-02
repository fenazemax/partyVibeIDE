import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  applyJsonSchemaDefaults,
  extractJsonFromText,
  redactSecrets,
  validateJsonSchemaValue,
  WORKFLOW_VALID_AGENTS,
  type AgentEvent,
  type AgentType,
  type ProjectRecord,
  type UnifiedSessionRecord,
  type WorkflowChangeSummary,
  type WorkflowCliAgent,
  type WorkflowContext,
  type WorkflowDefinition,
  type WorkflowJsonSchema,
  type WorkflowLogEntry,
  type WorkflowRunRecord,
  type WorkflowRunRequest,
  type WorkflowScope,
  type WorkflowSettings,
  type WorkflowSnapshot,
  type WorkflowStepRecord,
  type WorkflowTrigger,
} from '@partyvibe/shared';
import type { AgentModelOption } from '@partyvibe/agent-adapters';
import { parseWorkflowSource } from './workflow-meta';
import type { WorkflowRegistry } from './workflow-registry';
import {
  runWorkflowInSandbox,
  type SandboxHelperOptions,
  type SandboxRunHandle,
} from './workflow-sandbox';
import type {
  CachedWorkflowStepResult,
  StoredWorkflowRunEnvelope,
  WorkflowRunStore,
} from './workflow-store';

export const WORKFLOW_SCHEMA_MAX_RETRIES = 2;
const MAX_LOG_ENTRIES = 300;
const MAX_RESULT_PREVIEW_CHARS = 800;

export interface WorkflowEngineDeps {
  registry: WorkflowRegistry;
  runStore: WorkflowRunStore;
  getSettings: () => WorkflowSettings;
  getProjects: () => ProjectRecord[];
  getSession: (sessionId: string) => UnifiedSessionRecord | null;
  getLastAssistantText: (sessionId: string) => string;
  createStepSession: (opts: {
    worktreeId: string;
    parentSessionId?: string;
    privateChat?: boolean;
    title: string;
    agentType: WorkflowCliAgent;
    model?: string;
    effort?: string;
    workflowRunId: string;
    workflowStepId: string;
  }) => UnifiedSessionRecord;
  updateStepSession: (
    sessionId: string,
    patch: {
      helperStatus?: 'running' | 'completed' | 'failed' | 'blocked' | 'closed';
      helperSummary?: string | null;
    },
  ) => void;
  resolveWorktree: (
    worktreeId: string,
    isolated?: boolean,
  ) => Promise<{
    worktreeId: string;
    path: string;
    branch: string;
    projectId?: string;
    projectName?: string;
  }>;
  getChangesContext: (worktreePath: string) => Promise<WorkflowChangeSummary>;
  isAgentAvailable: (provider: WorkflowCliAgent) => Promise<boolean>;
  fetchAgentModels: (
    provider: WorkflowCliAgent,
    cwd?: string,
  ) => Promise<AgentModelOption[]>;
  runSessionTurn: (opts: {
    session: UnifiedSessionRecord;
    cwd: string;
    prompt: string;
    onEvent: (event: AgentEvent) => void;
  }) => Promise<void>;
  stopSessionTurn: (worktreeId: string, sessionId: string) => Promise<void>;
  emitEventToSession: (
    worktreeId: string,
    sessionId: string,
    agentType: AgentType,
    event: AgentEvent,
    opts?: { shareWithParty?: boolean },
  ) => void;
  wakeParentSession: (opts: {
    parentSession: UnifiedSessionRecord;
    workflowName: string;
    runId: string;
    reportText: string;
  }) => Promise<void>;
  announceToParty: (opts: {
    worktreeId: string;
    privateChat: boolean;
    message: string;
  }) => Promise<{ sent: boolean; reason?: string }>;
  onStateChanged?: (snapshot: WorkflowSnapshot) => void;
  sandboxTiming?: {
    syncTimeoutMs?: number;
    scriptSpinTimeoutMs?: number;
    maxOldGenerationSizeMb?: number;
    maxYoungGenerationSizeMb?: number;
  };
  now?: () => number;
}

class AsyncSemaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  async acquire(): Promise<void> {
    if (this.active < this.limit) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve) => {
      this.waiters.push(() => {
        this.active++;
        resolve();
      });
    });
  }

  release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiters.shift();
    if (next) next();
  }
}

interface ActiveRunControl {
  runId: string;
  stopped: boolean;
  sandbox?: SandboxRunHandle;
  activeSubthreads: Map<string, { worktreeId: string; sessionId: string; reject?: (err: Error) => void }>;
  reported: boolean;
}

interface PendingTurnTrigger {
  sessionId: string;
  worktreeId: string;
  worktreePath: string;
  branch: string;
  projectId?: string;
  projectName?: string;
  changes: WorkflowChangeSummary;
}

interface QueuedRunTask {
  envelope: StoredWorkflowRunEnvelope;
  priorCache: CachedWorkflowStepResult[];
  resolveDone: () => void;
}

function isWorkflowCliAgent(value: unknown): value is WorkflowCliAgent {
  return (
    typeof value === 'string' &&
    (WORKFLOW_VALID_AGENTS as readonly string[]).includes(value)
  );
}

function formatResultText(result: unknown): string {
  if (typeof result === 'string') return result;
  if (result === undefined) return '';
  try {
    return JSON.stringify(result, null, 2);
  } catch {
    return String(result);
  }
}

function hashStepCacheKey(parts: {
  prompt: string;
  provider: string;
  model?: string;
  effort?: string;
  isolated: boolean;
  schema?: WorkflowJsonSchema;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        parts.prompt,
        parts.provider,
        parts.model ?? '',
        parts.effort ?? '',
        parts.isolated,
        parts.schema ?? null,
      ]),
    )
    .digest('hex');
}

function buildSchemaPromptInstruction(schema: WorkflowJsonSchema): string {
  return [
    '<structured_output_requirement>',
    'Верни ТОЛЬКО валидный JSON, строго соответствующий следующей JSON Schema (без пояснений вне JSON или внутри ```json ... ``` блока):',
    JSON.stringify(schema, null, 2),
    '</structured_output_requirement>',
  ].join('\n');
}

export class WorkflowEngine {
  private readonly activeControls = new Map<string, ActiveRunControl>();
  private readonly runQueue: QueuedRunTask[] = [];
  private runningCount = 0;

  // Per-session coalescing for turn_finished event triggers (max 1 active chain per session,
  // and at most 1 latest pending trigger — never accumulating a queue).
  private readonly activeEventSessionIds = new Set<string>();
  private readonly pendingTurnBySession = new Map<string, PendingTurnTrigger>();
  // Sessions whose current turn was started by a wakeup (helper report or workflow report).
  private readonly suppressedTriggerTurnSessions = new Set<string>();

  constructor(private readonly deps: WorkflowEngineDeps) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  start(): void {
    this.deps.registry.start();
    this.deps.runStore.markInterruptedOnStartup(this.now());
    this.emitState();
  }

  async stopAll(): Promise<void> {
    this.deps.registry.stop();
    const ids = [...this.activeControls.keys()];
    await Promise.all(ids.map((id) => this.stopRun(id).catch(() => {})));
  }

  getSnapshot(projectId?: string): WorkflowSnapshot {
    return {
      workflows: this.deps.registry.listWorkflows(projectId),
      runs: this.deps.runStore.listRuns(60),
      settings: this.deps.getSettings(),
    };
  }

  refreshWorkflows(projectId?: string): WorkflowSnapshot {
    this.deps.registry.refresh();
    const snap = this.getSnapshot(projectId);
    this.emitState();
    return snap;
  }

  emitState(): void {
    this.deps.onStateChanged?.(this.getSnapshot());
  }

  getRun(runId: string): WorkflowRunRecord | null {
    return this.deps.runStore.getRun(runId);
  }

  /**
   * Marks a session as executing a system-initiated wake turn (from helper report or workflow report)
   * so that finishing this wake turn does NOT trigger `turn_finished` workflows (loop protection).
   */
  markSessionWakeTurn(sessionId: string, active: boolean): void {
    if (active) this.suppressedTriggerTurnSessions.add(sessionId);
    else this.suppressedTriggerTurnSessions.delete(sessionId);
  }

  isSessionWakeTurnSuppressed(sessionId: string): boolean {
    return this.suppressedTriggerTurnSessions.has(sessionId);
  }

  /**
   * Starts a workflow manually (from UI, agent, or `pv workflow run`).
   */
  async startManualRun(
    req: WorkflowRunRequest,
    opts?: { allowDisabledProject?: boolean },
  ): Promise<WorkflowRunRecord> {
    const wt = await this.deps.resolveWorktree(req.worktreeId, false);
    const workflow = this.deps.registry.resolveWorkflow({
      workflowId: req.workflowId,
      name: req.name,
      scope: req.scope,
      projectId: wt.projectId,
    });
    if (!workflow) {
      throw new Error(
        `Workflow не найден: ${req.workflowId || req.name || '(не указан)'}`,
      );
    }
    if (!workflow.valid) {
      throw new Error(
        `Workflow '${workflow.name}' содержит ошибку: ${workflow.error ?? 'невалидный скрипт'}`,
      );
    }
    if (!workflow.enabled && !(opts?.allowDisabledProject && workflow.scope === 'project')) {
      throw new Error(
        workflow.scope === 'project'
          ? `Проектный workflow '${workflow.name}' выключен. Включите его явно в интерфейсе Workflows перед запуском.`
          : `Workflow '${workflow.name}' выключен.`,
      );
    }

    const changes = await this.deps.getChangesContext(wt.path);
    const { envelope } = await this.prepareRunEnvelope({
      workflow,
      trigger: 'manual',
      worktree: wt,
      sessionId: req.sessionId,
      rawInputs: req.inputs ?? {},
      changes,
    });

    this.enqueueRun(envelope, []);
    return envelope.run;
  }

  /**
   * Resumes an interrupted (or failed/stopped) run using its snapshotted scriptSource
   * and cached successful helper() step results.
   */
  async resumeRun(runId: string): Promise<WorkflowRunRecord> {
    const stored = this.deps.runStore.getRunEnvelope(runId);
    if (!stored) {
      throw new Error(`Запуск workflow не найден: ${runId}`);
    }
    if (stored.run.status === 'running' || stored.run.status === 'queued') {
      return stored.run;
    }
    if (!stored.scriptSource) {
      throw new Error('Невозможно продолжить запуск: снимок скрипта отсутствует');
    }

    const now = this.now();
    const resumedRun: WorkflowRunRecord = {
      ...stored.run,
      status: 'queued',
      error: undefined,
      failedStepId: undefined,
      finishedAt: undefined,
      updatedAt: now,
      logs: [
        ...stored.run.logs.slice(-MAX_LOG_ENTRIES + 1),
        {
          ts: now,
          level: 'info',
          message: `Продолжение запуска (кешировано шагов: ${stored.stepCache.length})`,
        },
      ],
    };

    const envelope: StoredWorkflowRunEnvelope = {
      run: resumedRun,
      scriptSource: stored.scriptSource,
      initialContext: stored.initialContext,
      stepCache: [...stored.stepCache],
    };
    this.deps.runStore.saveRun(envelope);
    this.emitRunUpdate(resumedRun);
    this.enqueueRun(envelope, [...stored.stepCache]);
    return resumedRun;
  }

  /**
   * Stops a queued or running workflow and immediately terminates its sandbox
   * and all active helper subthreads.
   */
  async stopRun(runId: string): Promise<{ ok: boolean }> {
    // 1. Check if still queued
    const queueIdx = this.runQueue.findIndex((item) => item.envelope.run.id === runId);
    if (queueIdx >= 0) {
      const [item] = this.runQueue.splice(queueIdx, 1);
      if (item) {
        const now = this.now();
        item.envelope.run.status = 'stopped';
        item.envelope.run.finishedAt = now;
        item.envelope.run.updatedAt = now;
        item.envelope.run.canResume = true;
        this.appendLog(item.envelope, 'warn', 'Запуск остановлен до старта');
        this.deps.runStore.saveRun(item.envelope);
        this.emitRunUpdate(item.envelope.run);
        item.resolveDone();
        return { ok: true };
      }
    }

    // 2. Check active running workflow
    const control = this.activeControls.get(runId);
    if (!control) {
      return { ok: false };
    }
    control.stopped = true;
    control.sandbox?.abort('Остановлено пользователем');

    const subthreads = [...control.activeSubthreads.values()];
    control.activeSubthreads.clear();
    await Promise.all(
      subthreads.map(async (sub) => {
        sub.reject?.(new Error('Остановлено пользователем'));
        await this.deps.stopSessionTurn(sub.worktreeId, sub.sessionId).catch(() => {});
      }),
    );

    return { ok: true };
  }

  /**
   * Handles a completed normal agent turn for `turn_finished` event triggers.
   * Enforces all loop-protection and per-session coalescing rules.
   */
  async handleTurnFinished(opts: {
    sessionId: string;
    worktreeId: string;
    finalState: 'idle' | 'error' | 'waiting_input' | 'stopped';
    hasChanges: boolean;
  }): Promise<{ triggered: boolean; reason?: string }> {
    // 1. Only successful turns with real changes trigger workflows
    if (opts.finalState !== 'idle') {
      return { triggered: false, reason: `finalState=${opts.finalState}` };
    }
    if (!opts.hasChanges) {
      return { triggered: false, reason: 'no_changes' };
    }

    // 2. Loop protection: never trigger from helpers, workflow subthreads, or wake turns
    if (this.suppressedTriggerTurnSessions.has(opts.sessionId)) {
      return { triggered: false, reason: 'wake_turn_suppressed' };
    }
    const session = this.deps.getSession(opts.sessionId);
    if (!session) {
      return { triggered: false, reason: 'session_not_found' };
    }
    if (session.sessionKind === 'helper' || session.workflowRunId) {
      return { triggered: false, reason: 'helper_or_workflow_session' };
    }

    const wt = await this.deps.resolveWorktree(opts.worktreeId, false);
    const matchingWorkflows = this.findEnabledTurnFinishedWorkflows(wt.projectId);
    if (matchingWorkflows.length === 0) {
      return { triggered: false, reason: 'no_enabled_workflows' };
    }

    const changes = await this.deps.getChangesContext(wt.path);
    const triggerPayload: PendingTurnTrigger = {
      sessionId: opts.sessionId,
      worktreeId: wt.worktreeId,
      worktreePath: wt.path,
      branch: wt.branch,
      projectId: wt.projectId,
      projectName: wt.projectName,
      changes,
    };

    // 3. Per-session coalescing: max 1 active event-triggered workflow chain per session.
    // Newer turn_finished overwrites pending state without building up a queue.
    if (this.activeEventSessionIds.has(opts.sessionId)) {
      this.pendingTurnBySession.set(opts.sessionId, triggerPayload);
      return { triggered: false, reason: 'coalesced_pending' };
    }

    this.activeEventSessionIds.add(opts.sessionId);
    void this.runSessionEventChain(triggerPayload);
    return { triggered: true };
  }

  private findEnabledTurnFinishedWorkflows(projectId?: string): WorkflowDefinition[] {
    const all = this.deps.registry.refresh();
    const candidates = all.filter(
      (wf) =>
        wf.valid &&
        wf.enabled &&
        wf.triggers.includes('turn_finished') &&
        (wf.scope === 'global' || wf.projectId === projectId),
    );
    // Deduplicate shadowed global workflows when an enabled project workflow has the same name
    const enabledProjectNames = new Set(
      candidates.filter((wf) => wf.scope === 'project').map((wf) => wf.name),
    );
    return candidates.filter(
      (wf) => !(wf.scope === 'global' && enabledProjectNames.has(wf.name)),
    );
  }

  private async runSessionEventChain(initialPayload: PendingTurnTrigger): Promise<void> {
    let payload: PendingTurnTrigger | undefined = initialPayload;
    const sessionId = initialPayload.sessionId;
    try {
      while (payload) {
        const workflows = this.findEnabledTurnFinishedWorkflows(payload.projectId);
        // Execute matching workflows sequentially within this session's single event slot
        for (const workflow of workflows) {
          try {
            const { envelope } = await this.prepareRunEnvelope({
              workflow,
              trigger: 'turn_finished',
              worktree: {
                worktreeId: payload.worktreeId,
                path: payload.worktreePath,
                branch: payload.branch,
                projectId: payload.projectId,
                projectName: payload.projectName,
              },
              sessionId: payload.sessionId,
              rawInputs: {},
              changes: payload.changes,
            });
            await this.enqueueRunAndWait(envelope, []);
          } catch {
            // Individual workflow failure shouldn't break the next enabled workflow or leave session stuck
          }
        }
        // Check if a newer turn finished while we were running; run once with freshest state
        payload = this.pendingTurnBySession.get(sessionId);
        if (payload) {
          this.pendingTurnBySession.delete(sessionId);
        }
      }
    } finally {
      this.activeEventSessionIds.delete(sessionId);
    }
  }

  private async prepareRunEnvelope(opts: {
    workflow: WorkflowDefinition;
    trigger: WorkflowTrigger;
    worktree: {
      worktreeId: string;
      path: string;
      branch: string;
      projectId?: string;
      projectName?: string;
    };
    sessionId?: string;
    rawInputs: Record<string, unknown>;
    changes: WorkflowChangeSummary;
  }): Promise<{ envelope: StoredWorkflowRunEnvelope }> {
    // Snapshot the script source on start so later edits do not affect this run.
    const scriptSource = readFileSync(opts.workflow.filePath, 'utf8');
    const parsed = parseWorkflowSource(scriptSource);

    // Apply defaults & validate inputs against JSON Schema
    const normalizedArgs = applyJsonSchemaDefaults(opts.rawInputs, parsed.meta.inputs);
    if (parsed.meta.inputs) {
      const check = validateJsonSchemaValue(normalizedArgs, parsed.meta.inputs);
      if (!check.ok) {
        throw new Error(`Некорректные входные параметры: ${check.errors.join('; ')}`);
      }
    }

    const parentSession = opts.sessionId ? this.deps.getSession(opts.sessionId) : null;
    const now = this.now();
    const runId = `wf_${randomUUID().slice(0, 12)}`;
    const privateChat = Boolean(parentSession?.privateChat);

    const parentProvider: WorkflowCliAgent =
      parentSession && isWorkflowCliAgent(parentSession.agentType)
        ? parentSession.agentType
        : 'claude';

    const ctx: WorkflowContext = {
      trigger: opts.trigger,
      runId,
      workflow: {
        id: opts.workflow.id,
        name: parsed.meta.name,
        scope: opts.workflow.scope,
        description: parsed.meta.description,
      },
      session: parentSession
        ? {
            id: parentSession.id,
            title: parentSession.title,
            provider: parentProvider,
            ...(parentSession.model ? { model: parentSession.model } : {}),
            ...(parentSession.effort ? { effort: parentSession.effort } : {}),
            privateChat,
            lastAssistantText: this.deps.getLastAssistantText(parentSession.id),
          }
        : null,
      worktree: {
        id: opts.worktree.worktreeId,
        path: opts.worktree.path,
        branch: opts.worktree.branch,
        ...(opts.worktree.projectId ? { projectId: opts.worktree.projectId } : {}),
        ...(opts.worktree.projectName ? { projectName: opts.worktree.projectName } : {}),
      },
      changes: opts.changes,
    };

    const run: WorkflowRunRecord = {
      id: runId,
      workflowId: opts.workflow.id,
      workflowName: parsed.meta.name,
      workflowScope: opts.workflow.scope,
      filePath: opts.workflow.filePath,
      trigger: opts.trigger,
      status: 'queued',
      ...(opts.worktree.projectId ? { projectId: opts.worktree.projectId } : {}),
      worktreeId: opts.worktree.worktreeId,
      worktreePath: opts.worktree.path,
      branch: opts.worktree.branch,
      ...(parentSession ? { parentSessionId: parentSession.id } : {}),
      ...(privateChat ? { privateChat: true } : {}),
      args: normalizedArgs,
      steps: [],
      logs: [
        {
          ts: now,
          level: 'info',
          message: `Запуск workflow «${parsed.meta.name}» (${opts.trigger === 'manual' ? 'вручную' : 'по окончании хода'})`,
        },
      ],
      totalAgentCalls: 0,
      canResume: false,
      createdAt: now,
      updatedAt: now,
    };

    const envelope: StoredWorkflowRunEnvelope = {
      run,
      scriptSource,
      initialContext: ctx,
      stepCache: [],
    };
    this.deps.runStore.saveRun(envelope);
    this.emitRunUpdate(run);
    return { envelope };
  }

  private enqueueRun(
    envelope: StoredWorkflowRunEnvelope,
    priorCache: CachedWorkflowStepResult[],
  ): void {
    this.runQueue.push({ envelope, priorCache, resolveDone: () => {} });
    this.drainQueue();
  }

  private enqueueRunAndWait(
    envelope: StoredWorkflowRunEnvelope,
    priorCache: CachedWorkflowStepResult[],
  ): Promise<void> {
    return new Promise<void>((resolve) => {
      this.runQueue.push({ envelope, priorCache, resolveDone: resolve });
      this.drainQueue();
    });
  }

  private drainQueue(): void {
    const maxConcurrent = this.deps.getSettings().maxConcurrentRuns;
    while (this.runningCount < maxConcurrent && this.runQueue.length > 0) {
      const next = this.runQueue.shift()!;
      this.runningCount++;
      void this.executeRun(next.envelope, next.priorCache)
        .finally(() => {
          this.runningCount = Math.max(0, this.runningCount - 1);
          next.resolveDone();
          this.drainQueue();
        });
    }
  }

  private async executeRun(
    envelope: StoredWorkflowRunEnvelope,
    priorCache: CachedWorkflowStepResult[],
  ): Promise<void> {
    const { run, scriptSource } = envelope;
    const settings = this.deps.getSettings();
    const parsed = parseWorkflowSource(scriptSource);
    const ctx = envelope.initialContext!;

    const control: ActiveRunControl = {
      runId: run.id,
      stopped: false,
      activeSubthreads: new Map(),
      reported: false,
    };
    this.activeControls.set(run.id, control);

    const startTs = this.now();
    run.status = 'running';
    run.startedAt = run.startedAt ?? startTs;
    run.updatedAt = startTs;
    this.deps.runStore.saveRun(envelope);
    this.emitRunUpdate(run);

    const agentSemaphore = new AsyncSemaphore(settings.maxParallelAgentsPerRun);
    const maxAgentCalls = settings.maxAgentCallsPerRun;
    const defaultStepTimeoutMs = settings.defaultStepTimeoutMinutes * 60_000;
    const maxRunTimeoutMs = settings.maxRunTimeoutMinutes * 60_000;

    let stepCallSeq = 0;
    let cacheDiverged = false;
    const activeCache: CachedWorkflowStepResult[] = [];
    let lastFailedStepId: string | undefined;

    const persistAndEmit = () => {
      run.updatedAt = this.now();
      envelope.stepCache = activeCache;
      this.deps.runStore.saveRun(envelope);
      this.emitRunUpdate(run);
    };

    try {
      const handle = runWorkflowInSandbox({
        bodyCode: parsed.bodyCode,
        meta: parsed.meta,
        args: run.args,
        ctx,
        runTimeoutMs: maxRunTimeoutMs,
        syncTimeoutMs: this.deps.sandboxTiming?.syncTimeoutMs,
        scriptSpinTimeoutMs: this.deps.sandboxTiming?.scriptSpinTimeoutMs,
        maxOldGenerationSizeMb: this.deps.sandboxTiming?.maxOldGenerationSizeMb,
        maxYoungGenerationSizeMb: this.deps.sandboxTiming?.maxYoungGenerationSizeMb,
        handlers: {
          phase: async (name) => {
            if (control.stopped) throw new Error('Остановлено пользователем');
            const clean = name.trim();
            run.currentPhase = clean || undefined;
            if (clean) {
              this.appendLog(envelope, 'phase', clean);
            }
            persistAndEmit();
          },
          log: async (message, level = 'info') => {
            if (control.stopped) return;
            this.appendLog(envelope, level, message);
            persistAndEmit();
          },
          partyAnnounce: async (message) => {
            if (control.stopped) return { sent: false, reason: 'stopped' };
            const clean = message.trim();
            if (!clean) return { sent: false, reason: 'empty' };
            if (run.privateChat) {
              this.appendLog(
                envelope,
                'info',
                'party.announce пропущено: чат приватный',
              );
              persistAndEmit();
              return { sent: false, reason: 'private_chat' };
            }
            const res = await this.deps.announceToParty({
              worktreeId: run.worktreeId,
              privateChat: Boolean(run.privateChat),
              message: redactSecrets(clean),
            });
            this.appendLog(
              envelope,
              'info',
              res.sent
                ? `Объявление в пати: ${clean.slice(0, 120)}`
                : `party.announce не отправлено (${res.reason ?? 'нет подключения'})`,
            );
            persistAndEmit();
            return res;
          },
          report: async (result, reportOpts) => {
            if (control.stopped) throw new Error('Остановлено пользователем');
            control.reported = true;
            const text = formatResultText(result);
            run.result = result;
            run.resultText = text;
            this.appendLog(
              envelope,
              'info',
              `Отчёт передан в родительский тред${reportOpts?.wake ? ' (с пробуждением)' : ''}`,
            );
            persistAndEmit();
            await this.deliverReportToParent(run, text, Boolean(reportOpts?.wake));
          },
          helper: async (prompt, stepOpts) => {
            if (control.stopped) {
              throw new Error('Запуск остановлен: новые шаги не стартуют');
            }
            const callIndex = stepCallSeq++;
            if (run.totalAgentCalls >= maxAgentCalls) {
              throw new Error(
                `Превышен лимит вызовов агентов на запуск (${maxAgentCalls})`,
              );
            }

            // Resolve provider, model, effort (strict validation, no silent fallback)
            const resolvedRoute = await this.resolveAndValidateStepRoute(
              ctx,
              stepOpts,
              run.worktreePath,
            );
            const isolated = Boolean(stepOpts?.isolated);
            const cacheKey = hashStepCacheKey({
              prompt,
              provider: resolvedRoute.provider,
              model: resolvedRoute.model,
              effort: resolvedRoute.effort,
              isolated,
              schema: stepOpts?.schema,
            });

            // Deterministic resume: reuse cached result if step sequence & inputs match exactly
            if (!cacheDiverged) {
              const cached = priorCache.find(
                (entry) => entry.stepIndex === callIndex && entry.cacheKey === cacheKey,
              );
              if (cached) {
                run.totalAgentCalls++;
                const reusedStep: WorkflowStepRecord = {
                  ...cached.step,
                  cached: true,
                };
                if (!run.steps.some((s) => s.id === reusedStep.id)) {
                  run.steps.push(reusedStep);
                }
                activeCache.push(cached);
                this.appendLog(
                  envelope,
                  'info',
                  `Шаг «${reusedStep.title}» восстановлен из кеша`,
                );
                persistAndEmit();
                return cached.result;
              }
              cacheDiverged = true;
            }

            run.totalAgentCalls++;
            const stepId = `step_${callIndex + 1}_${randomUUID().slice(0, 6)}`;
            const stepTitle =
              stepOpts?.title?.trim().slice(0, 80) ||
              (run.currentPhase ? `${run.currentPhase} #${callIndex + 1}` : `Шаг ${callIndex + 1}`);
            const stepTimeoutMs =
              typeof stepOpts?.timeoutMs === 'number' && Number.isFinite(stepOpts.timeoutMs)
                ? Math.max(1_000, Math.min(maxRunTimeoutMs, Math.round(stepOpts.timeoutMs)))
                : defaultStepTimeoutMs;

            const stepRecord: WorkflowStepRecord = {
              id: stepId,
              index: callIndex,
              title: stepTitle,
              ...(run.currentPhase ? { phase: run.currentPhase } : {}),
              status: 'queued',
              provider: resolvedRoute.provider,
              ...(resolvedRoute.model ? { model: resolvedRoute.model } : {}),
              ...(resolvedRoute.effort ? { effort: resolvedRoute.effort } : {}),
              ...(isolated ? { isolated: true } : {}),
              startedAt: this.now(),
            };
            run.steps.push(stepRecord);
            persistAndEmit();

            await agentSemaphore.acquire();
            try {
              if (control.stopped) {
                stepRecord.status = 'stopped';
                stepRecord.finishedAt = this.now();
                persistAndEmit();
                throw new Error('Запуск остановлен: новые шаги не стартуют');
              }

              const targetWt = await this.deps.resolveWorktree(run.worktreeId, isolated);
              const helperSession = this.deps.createStepSession({
                worktreeId: targetWt.worktreeId,
                parentSessionId: run.parentSessionId,
                privateChat: run.privateChat,
                title: `[${run.workflowName}] ${stepTitle}`,
                agentType: resolvedRoute.provider,
                model: resolvedRoute.model,
                effort: resolvedRoute.effort,
                workflowRunId: run.id,
                workflowStepId: stepId,
              });

              stepRecord.status = 'running';
              stepRecord.helperSessionId = helperSession.id;
              stepRecord.worktreeId = targetWt.worktreeId;
              stepRecord.startedAt = this.now();
              this.appendLog(
                envelope,
                'info',
                `Старт шага «${stepTitle}» (${resolvedRoute.provider}${resolvedRoute.model ? ` / ${resolvedRoute.model}` : ''}${resolvedRoute.effort ? ` · ${resolvedRoute.effort}` : ''})`,
              );
              persistAndEmit();

              const result = await this.executeStepWithSchemaRetries({
                control,
                helperSession,
                cwd: targetWt.path,
                prompt,
                schema: stepOpts?.schema,
                timeoutMs: stepTimeoutMs,
              });

              const preview = formatResultText(result).slice(0, MAX_RESULT_PREVIEW_CHARS);
              stepRecord.status = 'done';
              stepRecord.resultPreview = preview;
              stepRecord.finishedAt = this.now();
              this.deps.updateStepSession(helperSession.id, {
                helperStatus: 'completed',
                helperSummary: preview,
              });
              activeCache.push({
                stepIndex: callIndex,
                cacheKey,
                result,
                step: { ...stepRecord },
              });
              this.appendLog(envelope, 'info', `Шаг «${stepTitle}» завершён`);
              persistAndEmit();
              return result;
            } catch (err) {
              const errMsg = err instanceof Error ? err.message : String(err);
              stepRecord.status = control.stopped ? 'stopped' : 'failed';
              stepRecord.error = errMsg;
              stepRecord.finishedAt = this.now();
              if (!control.stopped) {
                lastFailedStepId = stepRecord.id;
              }
              if (stepRecord.helperSessionId) {
                this.deps.updateStepSession(stepRecord.helperSessionId, {
                  helperStatus: 'failed',
                  helperSummary: errMsg.slice(0, 500),
                });
              }
              this.appendLog(envelope, 'error', `Шаг «${stepTitle}»: ${errMsg}`);
              persistAndEmit();
              throw err;
            } finally {
              agentSemaphore.release();
            }
          },
        },
      });
      control.sandbox = handle;

      const returnValue = await handle.promise;
      if (control.stopped) {
        const endTs = this.now();
        run.status = 'stopped';
        run.finishedAt = endTs;
        run.canResume = true;
        this.appendLog(envelope, 'warn', 'Запуск остановлен');
        persistAndEmit();
        return;
      }

      // If the script did not call report(), treat its return value as the run result.
      if (!control.reported && returnValue !== undefined) {
        const text = formatResultText(returnValue);
        run.result = returnValue;
        run.resultText = text;
        if (text) {
          await this.deliverReportToParent(run, text, false);
        }
      }

      const endTs = this.now();
      run.status = 'done';
      run.finishedAt = endTs;
      run.canResume = false;
      this.appendLog(envelope, 'info', 'Workflow успешно завершён');
      persistAndEmit();
    } catch (err) {
      const endTs = this.now();
      const errMsg = err instanceof Error ? err.message : String(err);
      if (control.stopped) {
        run.status = 'stopped';
        run.error = 'Остановлено пользователем';
        run.canResume = true;
        this.appendLog(envelope, 'warn', 'Запуск остановлен пользователем');
      } else {
        run.status = 'failed';
        run.error = errMsg;
        if (lastFailedStepId) run.failedStepId = lastFailedStepId;
        run.canResume = true;
        this.appendLog(envelope, 'error', `Ошибка workflow: ${errMsg}`);
      }
      run.finishedAt = endTs;
      // Stop any remaining active subthreads
      const remaining = [...control.activeSubthreads.values()];
      control.activeSubthreads.clear();
      await Promise.all(
        remaining.map((sub) =>
          this.deps.stopSessionTurn(sub.worktreeId, sub.sessionId).catch(() => {}),
        ),
      );
      persistAndEmit();
    } finally {
      this.activeControls.delete(run.id);
    }
  }

  private async resolveAndValidateStepRoute(
    ctx: WorkflowContext,
    opts: SandboxHelperOptions | undefined,
    cwd: string,
  ): Promise<{ provider: WorkflowCliAgent; model?: string; effort?: string }> {
    const parentProvider: WorkflowCliAgent = ctx.session?.provider ?? 'claude';
    const rawProvider = typeof opts?.provider === 'string' ? opts.provider.trim() : '';

    let provider: WorkflowCliAgent;
    let model: string | undefined;
    let effort: string | undefined;

    if (rawProvider) {
      if (!isWorkflowCliAgent(rawProvider)) {
        throw new Error(
          `Неизвестный провайдер '${rawProvider}'. Доступные провайдеры: ${WORKFLOW_VALID_AGENTS.join(', ')}`,
        );
      }
      provider = rawProvider;
      if (provider === parentProvider) {
        model =
          typeof opts?.model === 'string' && opts.model.trim()
            ? opts.model.trim()
            : ctx.session?.model;
        effort =
          typeof opts?.effort === 'string' && opts.effort.trim()
            ? opts.effort.trim()
            : ctx.session?.effort;
      } else {
        // When only provider is overridden, use that provider's default model (never inherit parent's model)
        model =
          typeof opts?.model === 'string' && opts.model.trim()
            ? opts.model.trim()
            : undefined;
        effort =
          typeof opts?.effort === 'string' && opts.effort.trim()
            ? opts.effort.trim()
            : undefined;
      }
    } else {
      provider = parentProvider;
      model =
        typeof opts?.model === 'string' && opts.model.trim()
          ? opts.model.trim()
          : ctx.session?.model;
      effort =
        typeof opts?.effort === 'string' && opts.effort.trim()
          ? opts.effort.trim()
          : ctx.session?.effort;
    }

    const available = await this.deps.isAgentAvailable(provider).catch(() => false);
    if (!available) {
      throw new Error(`Провайдер '${provider}' не установлен или недоступен`);
    }

    const models = await this.deps.fetchAgentModels(provider, cwd).catch(() => [] as AgentModelOption[]);
    const nonEmptyModels = models.filter((m) => m.id.trim().length > 0);

    let matchedModelOption: AgentModelOption | undefined;
    if (model) {
      if (nonEmptyModels.length > 0) {
        matchedModelOption = nonEmptyModels.find((m) => m.id === model);
        if (!matchedModelOption) {
          const sample = nonEmptyModels
            .slice(0, 8)
            .map((m) => m.id)
            .join(', ');
          const extra =
            nonEmptyModels.length > 8 ? ` и ещё ${nonEmptyModels.length - 8}` : '';
          throw new Error(
            `Модель '${model}' недоступна у провайдера '${provider}'. Доступные: ${sample}${extra}`,
          );
        }
      }
    }

    if (effort) {
      const allowedEfforts = matchedModelOption?.efforts;
      if (allowedEfforts && allowedEfforts.length > 0) {
        if (!allowedEfforts.includes(effort)) {
          throw new Error(
            `Effort '${effort}' недоступен для модели '${model ?? 'по умолчанию'}' (${provider}). Доступные: ${allowedEfforts.join(', ')}`,
          );
        }
      } else if (!matchedModelOption && nonEmptyModels.length > 0) {
        // Check if any model of this provider supports efforts and union them when using default model
        const union = new Set<string>();
        for (const m of nonEmptyModels) {
          for (const e of m.efforts ?? []) union.add(e);
        }
        if (union.size > 0 && !union.has(effort)) {
          throw new Error(
            `Effort '${effort}' недоступен для провайдера '${provider}'. Доступные: ${[...union].join(', ')}`,
          );
        }
      }
    }

    return {
      provider,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
    };
  }

  private async executeStepWithSchemaRetries(opts: {
    control: ActiveRunControl;
    helperSession: UnifiedSessionRecord;
    cwd: string;
    prompt: string;
    schema?: WorkflowJsonSchema;
    timeoutMs: number;
  }): Promise<unknown> {
    const initialPrompt = opts.schema
      ? `${opts.prompt.trim()}\n\n${buildSchemaPromptInstruction(opts.schema)}`
      : opts.prompt.trim();

    let currentPrompt = initialPrompt;
    const maxAttempts = opts.schema ? 1 + WORKFLOW_SCHEMA_MAX_RETRIES : 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const rawText = await this.executeSingleTurnWithTimeout({
        control: opts.control,
        session: opts.helperSession,
        cwd: opts.cwd,
        prompt: currentPrompt,
        timeoutMs: opts.timeoutMs,
      });

      if (!opts.schema) {
        return rawText;
      }

      const extracted = extractJsonFromText(rawText);
      if (!extracted.ok) {
        if (attempt >= maxAttempts) {
          throw new Error(
            `Ответ шага не является валидным JSON после ${maxAttempts} попыток: ${extracted.error}`,
          );
        }
        currentPrompt = `Твой предыдущий ответ не удалось разобрать как JSON (${extracted.error}). Верни ТОЛЬКО валидный JSON, соответствующий схеме:\n${JSON.stringify(opts.schema, null, 2)}`;
        continue;
      }

      const validated = validateJsonSchemaValue(extracted.value, opts.schema);
      if (!validated.ok) {
        if (attempt >= maxAttempts) {
          throw new Error(
            `Ответ шага не соответствует JSON Schema после ${maxAttempts} попыток: ${validated.errors.join('; ')}`,
          );
        }
        currentPrompt = `Твой JSON не прошёл проверку JSON Schema:\n- ${validated.errors.join('\n- ')}\n\nИсправь ошибки и верни ТОЛЬКО валидный JSON по схеме.`;
        continue;
      }

      return validated.value;
    }

    throw new Error('Не удалось получить валидный результат от шага');
  }

  private async executeSingleTurnWithTimeout(opts: {
    control: ActiveRunControl;
    session: UnifiedSessionRecord;
    cwd: string;
    prompt: string;
    timeoutMs: number;
  }): Promise<string> {
    if (opts.control.stopped) {
      throw new Error('Остановлено пользователем');
    }

    let settled = false;
    let assistantText = '';
    let lastErrorText = '';

    return await new Promise<string>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        opts.control.activeSubthreads.delete(opts.session.id);
      };

      const finishOk = (text: string) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(text);
      };

      const finishErr = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      opts.control.activeSubthreads.set(opts.session.id, {
        worktreeId: opts.session.worktreeId,
        sessionId: opts.session.id,
        reject: finishErr,
      });

      const timer = setTimeout(() => {
        void this.deps
          .stopSessionTurn(opts.session.worktreeId, opts.session.id)
          .catch(() => {});
        finishErr(
          new Error(
            `Превышен таймаут шага (${Math.max(1, Math.round(opts.timeoutMs / 1000))} с)`,
          ),
        );
      }, opts.timeoutMs);

      const onEvent = (event: AgentEvent) => {
        if (settled) return;
        if (event.type === 'assistant_text' && event.delta) {
          assistantText += event.delta;
        } else if (event.type === 'status') {
          if (event.state === 'idle') {
            finishOk(assistantText.trim());
          } else if (event.state === 'error') {
            if (event.error?.trim()) lastErrorText = event.error.trim();
            finishErr(new Error(lastErrorText || 'Агент шага завершился с ошибкой'));
          } else if (event.state === 'waiting_input') {
            void this.deps
              .stopSessionTurn(opts.session.worktreeId, opts.session.id)
              .catch(() => {});
            finishErr(new Error('Агент шага запросил ввод пользователя (waiting_input)'));
          }
        }
      };

      void this.deps
        .runSessionTurn({
          session: opts.session,
          cwd: opts.cwd,
          prompt: opts.prompt,
          onEvent,
        })
        .catch((err) => {
          finishErr(err instanceof Error ? err : new Error(String(err)));
        });
    });
  }

  private async deliverReportToParent(
    run: WorkflowRunRecord,
    reportText: string,
    wake: boolean,
  ): Promise<void> {
    if (!run.parentSessionId) return;
    const parent = this.deps.getSession(run.parentSessionId);
    if (!parent) return;

    const clean = reportText.trim();
    if (clean) {
      const event: AgentEvent = {
        id: `wfr-${randomUUID().slice(0, 10)}`,
        ts: this.now(),
        type: 'assistant_text',
        messageId: `wf-report-${run.id}-${randomUUID().slice(0, 6)}`,
        delta: `**Workflow «${run.workflowName}»:**\n\n${clean}`,
        done: true,
      };
      this.deps.emitEventToSession(parent.worktreeId, parent.id, parent.agentType, event, {
        shareWithParty: !run.privateChat && !parent.privateChat,
      });
    }

    if (wake && clean) {
      this.markSessionWakeTurn(parent.id, true);
      try {
        await this.deps.wakeParentSession({
          parentSession: parent,
          workflowName: run.workflowName,
          runId: run.id,
          reportText: clean,
        });
      } finally {
        this.markSessionWakeTurn(parent.id, false);
      }
    }
  }

  private appendLog(
    envelope: StoredWorkflowRunEnvelope,
    level: WorkflowLogEntry['level'],
    message: string,
  ): void {
    const entry: WorkflowLogEntry = {
      ts: this.now(),
      level,
      message: message.slice(0, 1000),
    };
    envelope.run.logs = [...envelope.run.logs, entry].slice(-MAX_LOG_ENTRIES);
  }

  private emitRunUpdate(run: WorkflowRunRecord): void {
    if (run.parentSessionId) {
      const parent = this.deps.getSession(run.parentSessionId);
      if (parent) {
        const stepsDone = run.steps.filter((s) => s.status === 'done').length;
        const stepsRunning = run.steps.filter((s) => s.status === 'running').length;
        const durationMs =
          run.startedAt !== undefined
            ? Math.max(1000, (run.finishedAt ?? this.now()) - run.startedAt)
            : undefined;
        const event: AgentEvent = {
          id: `wfu-${randomUUID().slice(0, 10)}`,
          ts: this.now(),
          type: 'workflow_update',
          workflowRunId: run.id,
          workflowName: run.workflowName,
          workflowScope: run.workflowScope,
          trigger: run.trigger,
          status: run.status,
          ...(run.currentPhase ? { phase: run.currentPhase } : {}),
          stepsTotal: run.steps.length,
          stepsDone,
          stepsRunning,
          ...(run.resultText ? { summary: run.resultText.slice(0, 400) } : {}),
          ...(run.error ? { error: run.error.slice(0, 400) } : {}),
          ...(durationMs !== undefined ? { durationMs } : {}),
        };
        this.deps.emitEventToSession(parent.worktreeId, parent.id, parent.agentType, event, {
          shareWithParty: !run.privateChat && !parent.privateChat,
        });
      }
    }
    this.emitState();
  }
}
