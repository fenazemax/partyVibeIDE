import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Cpu,
  ListTodo,
  Loader2,
  Terminal,
  XCircle,
} from 'lucide-react';
import type { AgentBackgroundTask, AgentTodoItem } from '@partyvibe/shared';

function loadCollapsed(key: string, fallback = false): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === '1') return true;
    if (raw === '0') return false;
  } catch {
    // ignore
  }
  return fallback;
}

function saveCollapsed(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch {
    // ignore
  }
}

function formatElapsed(startedAt: number, now: number, completedAt?: number): string {
  const sec = Math.max(0, Math.floor(((completedAt ?? now) - startedAt) / 1000));
  if (sec < 60) return `${sec}с`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min}м ${rem}с`;
}

interface AgentHudProps {
  todos: AgentTodoItem[];
  backgroundTasks: AgentBackgroundTask[];
  isSpectator: boolean;
}

export function AgentHud({ todos, backgroundTasks, isSpectator }: AgentHudProps) {
  const [todoCollapsed, setTodoCollapsed] = useState(() => loadCollapsed('partyvibe:hud:todoCollapsed'));
  const [jobsCollapsed, setJobsCollapsed] = useState(() => loadCollapsed('partyvibe:hud:jobsCollapsed'));
  const [now, setNow] = useState(() => Date.now());

  const activeJobs = backgroundTasks.filter(
    (t) => t.status === 'running' || t.status === 'error' || (t.completedAt && now - t.completedAt < 8000),
  );
  const hasRunningJobs = activeJobs.some((t) => t.status === 'running');
  const needsTimer = activeJobs.some(
    (t) => t.status === 'running' || (t.status === 'completed' && Boolean(t.completedAt)),
  );

  useEffect(() => {
    if (!needsTimer) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [needsTimer]);

  const completedTodos = todos.filter((t) => t.status === 'completed').length;
  const allTodosDone = todos.length > 0 && todos.every((t) => t.status === 'completed' || t.status === 'cancelled');
  const showTodos = todos.length > 0 && !allTodosDone;
  const showJobs = activeJobs.length > 0;

  if (!showTodos && !showJobs) return null;

  return (
    <div className="shrink-0 z-20 space-y-1.5 border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)]/95 px-4 py-2 backdrop-blur-sm">
      {showTodos && (
        <div className="mx-auto max-w-[70ch] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-rail)]/90">
          <button
            type="button"
            onClick={() => {
              const next = !todoCollapsed;
              setTodoCollapsed(next);
              saveCollapsed('partyvibe:hud:todoCollapsed', next);
            }}
            className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <span className="flex min-w-0 items-center gap-1.5 font-medium">
              <ListTodo className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
              <span>План агента</span>
              <span className="tabular font-mono-code text-[11px] text-[var(--text-muted)]">
                {completedTodos}/{todos.length}
              </span>
              {isSpectator && (
                <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                  только чтение
                </span>
              )}
            </span>
            {todoCollapsed ? (
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            )}
          </button>
          {!todoCollapsed && (
            <div className="max-h-36 space-y-1 overflow-y-auto border-t border-[var(--border-hairline)] px-3 py-2">
              {todos.map((item) => (
                <div
                  key={item.id}
                  className={`flex items-start gap-2 text-[12px] leading-snug ${
                    item.status === 'in_progress'
                      ? 'font-medium text-[var(--text-primary)]'
                      : item.status === 'completed'
                        ? 'text-[var(--text-muted)] line-through'
                        : item.status === 'cancelled'
                          ? 'text-[var(--text-muted)] line-through opacity-70'
                          : 'text-[var(--text-secondary)]'
                  }`}
                >
                  {item.status === 'completed' ? (
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--sem-add)]" />
                  ) : item.status === 'in_progress' ? (
                    <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                  ) : item.status === 'cancelled' ? (
                    <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  ) : (
                    <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  )}
                  <span className="min-w-0 break-words">{item.content}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {showJobs && (
        <div className="mx-auto max-w-[70ch] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-rail)]/90">
          <button
            type="button"
            onClick={() => {
              const next = !jobsCollapsed;
              setJobsCollapsed(next);
              saveCollapsed('partyvibe:hud:jobsCollapsed', next);
            }}
            className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <span className="flex min-w-0 items-center gap-1.5 font-medium">
              {hasRunningJobs ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
              ) : (
                <Cpu className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              )}
              <span>Фоновые задачи: {activeJobs.length}</span>
            </span>
            {jobsCollapsed ? (
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            )}
          </button>
          {!jobsCollapsed && (
            <div className="max-h-32 space-y-1 overflow-y-auto border-t border-[var(--border-hairline)] px-3 py-2">
              {activeJobs.map((job) => (
                <div
                  key={job.id}
                  className="flex items-center justify-between gap-2 text-[12px]"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    {job.status === 'running' ? (
                      <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[var(--accent)]" />
                    ) : job.status === 'error' ? (
                      <XCircle className="h-3 w-3 shrink-0 text-[var(--sem-del)]" />
                    ) : (
                      <CheckCircle2 className="h-3 w-3 shrink-0 text-[var(--sem-add)]" />
                    )}
                    {job.kind === 'shell' && (
                      <Terminal className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                    )}
                    <span className="truncate text-[var(--text-primary)]" title={job.command ?? job.description ?? job.title}>
                      {job.title}
                    </span>
                    {job.progress && (
                      <span className="shrink-0 font-mono-code text-[11px] text-[var(--text-muted)]">
                        {job.progress}
                      </span>
                    )}
                  </span>
                  <span className="tabular shrink-0 font-mono-code text-[11px] text-[var(--text-muted)]">
                    {formatElapsed(job.startedAt, now, job.completedAt)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
