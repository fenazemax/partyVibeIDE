import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  WorkflowContext,
  WorkflowRunRecord,
  WorkflowRunStatus,
  WorkflowStepRecord,
} from '@partyvibe/shared';

export interface CachedWorkflowStepResult {
  stepIndex: number;
  cacheKey: string;
  result: unknown;
  step: WorkflowStepRecord;
}

export interface StoredWorkflowRunEnvelope {
  run: WorkflowRunRecord;
  scriptSource: string;
  initialContext?: WorkflowContext;
  stepCache: CachedWorkflowStepResult[];
}

interface RawRunRow {
  id: string;
  status: string;
  workflow_id: string;
  worktree_id: string;
  parent_session_id: string | null;
  payload: string;
  script_source: string;
  initial_context: string | null;
  step_cache: string;
  created_at: number;
  updated_at: number;
}

const MAX_STORED_RUNS = 120;

export class WorkflowRunStore {
  private readonly db: DatabaseSync;

  constructor(filePath: string) {
    if (filePath !== ':memory:') {
      mkdirSync(dirname(filePath), { recursive: true });
    }
    this.db = new DatabaseSync(filePath);
    try {
      this.db.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS workflow_runs (
          id TEXT PRIMARY KEY,
          status TEXT NOT NULL,
          workflow_id TEXT NOT NULL,
          worktree_id TEXT NOT NULL,
          parent_session_id TEXT,
          payload TEXT NOT NULL,
          script_source TEXT NOT NULL,
          initial_context TEXT,
          step_cache TEXT NOT NULL DEFAULT '[]',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS idx_workflow_runs_created ON workflow_runs(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_workflow_runs_status ON workflow_runs(status);
      `);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  saveRun(envelope: StoredWorkflowRunEnvelope): void {
    const { run, scriptSource, initialContext, stepCache } = envelope;
    this.db
      .prepare(
        `INSERT INTO workflow_runs (
          id, status, workflow_id, worktree_id, parent_session_id,
          payload, script_source, initial_context, step_cache, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          status = excluded.status,
          workflow_id = excluded.workflow_id,
          worktree_id = excluded.worktree_id,
          parent_session_id = excluded.parent_session_id,
          payload = excluded.payload,
          script_source = excluded.script_source,
          initial_context = excluded.initial_context,
          step_cache = excluded.step_cache,
          updated_at = excluded.updated_at`,
      )
      .run(
        run.id,
        run.status,
        run.workflowId,
        run.worktreeId,
        run.parentSessionId ?? null,
        JSON.stringify(run),
        scriptSource,
        initialContext ? JSON.stringify(initialContext) : null,
        JSON.stringify(stepCache),
        run.createdAt,
        run.updatedAt,
      );

    // Keep history bounded
    this.db
      .prepare(
        `DELETE FROM workflow_runs WHERE id NOT IN (
          SELECT id FROM workflow_runs ORDER BY created_at DESC LIMIT ?
        )`,
      )
      .run(MAX_STORED_RUNS);
  }

  getRunEnvelope(runId: string): StoredWorkflowRunEnvelope | null {
    const row = this.db
      .prepare('SELECT * FROM workflow_runs WHERE id = ?')
      .get(runId) as unknown as RawRunRow | undefined;
    if (!row) return null;
    try {
      const run = JSON.parse(row.payload) as WorkflowRunRecord;
      const stepCache = JSON.parse(row.step_cache || '[]') as CachedWorkflowStepResult[];
      const initialContext = row.initial_context
        ? (JSON.parse(row.initial_context) as WorkflowContext)
        : undefined;
      return {
        run,
        scriptSource: row.script_source,
        ...(initialContext ? { initialContext } : {}),
        stepCache: Array.isArray(stepCache) ? stepCache : [],
      };
    } catch {
      return null;
    }
  }

  getRun(runId: string): WorkflowRunRecord | null {
    return this.getRunEnvelope(runId)?.run ?? null;
  }

  listRuns(limit = 60): WorkflowRunRecord[] {
    const rows = this.db
      .prepare('SELECT payload FROM workflow_runs ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Array<{ payload: string }>;
    const out: WorkflowRunRecord[] = [];
    for (const row of rows) {
      try {
        out.push(JSON.parse(row.payload) as WorkflowRunRecord);
      } catch {
        // ignore corrupted row
      }
    }
    return out;
  }

  /**
   * Marks any runs left in `running` or `queued` state from a previous IDE process
   * as `interrupted` so the user can resume or restart them cleanly.
   */
  markInterruptedOnStartup(now = Date.now()): WorkflowRunRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM workflow_runs WHERE status IN ('running', 'queued')")
      .all() as unknown as RawRunRow[];

    const updated: WorkflowRunRecord[] = [];
    for (const row of rows) {
      try {
        const run = JSON.parse(row.payload) as WorkflowRunRecord;
        const stepCache = JSON.parse(row.step_cache || '[]') as CachedWorkflowStepResult[];
        const initialContext = row.initial_context
          ? (JSON.parse(row.initial_context) as WorkflowContext)
          : undefined;
        const nextSteps = run.steps.map((s) =>
          s.status === 'running' || s.status === 'queued'
            ? { ...s, status: 'stopped' as const, finishedAt: s.finishedAt ?? now }
            : s,
        );
        const nextRun: WorkflowRunRecord = {
          ...run,
          status: 'interrupted' as WorkflowRunStatus,
          steps: nextSteps,
          error: run.error ?? 'Запуск прерван закрытием IDE',
          canResume: Boolean(row.script_source),
          finishedAt: run.finishedAt ?? now,
          updatedAt: now,
        };
        this.saveRun({
          run: nextRun,
          scriptSource: row.script_source,
          ...(initialContext ? { initialContext } : {}),
          stepCache: Array.isArray(stepCache) ? stepCache : [],
        });
        updated.push(nextRun);
      } catch {
        // skip corrupted row
      }
    }
    return updated;
  }
}
