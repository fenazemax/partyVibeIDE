import { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Cpu,
  GitBranch,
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

export function formatSubagentTimer(startedAt: number, now: number, completedAt?: number): string {
  const totalSec = Math.max(0, Math.floor(((completedAt ?? now) - startedAt) / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function formatSubagentModel(model?: string): string | null {
  if (!model) return null;
  const trimmed = model.trim();
  if (!trimmed || trimmed.toLowerCase() === 'inherit') return null;
  const slashIdx = trimmed.lastIndexOf('/');
  const short = slashIdx >= 0 && slashIdx < trimmed.length - 1 ? trimmed.slice(slashIdx + 1) : trimmed;
  return short.length > 26 ? `${short.slice(0, 25)}…` : short;
}

export function getSubagentActivityLine(task: AgentBackgroundTask): string {
  if (task.progress?.trim()) return task.progress.trim();
  if (task.status === 'running') {
    return task.description?.trim() || 'работает…';
  }
  if (task.status === 'error') {
    return task.resultSnippet?.trim().split(/\r?\n/)[0] || 'ошибка';
  }
  if (task.status === 'cancelled') return 'отменён';
  return 'done';
}

interface AgentHudProps {
  todos: AgentTodoItem[];
  backgroundTasks: AgentBackgroundTask[];
  isSpectator: boolean;
  isTurnActive?: boolean;
}

function SubagentTreeCard({
  task,
  now,
  isLast,
  expanded,
  onToggle,
}: {
  task: AgentBackgroundTask;
  now: number;
  isLast: boolean;
  expanded: boolean;
  onToggle: () => void;
}) {
  const isRunning = task.status === 'running';
  const isError = task.status === 'error';
  const isDone = task.status === 'completed';
  const displayName = task.role || task.title;
  const displayModel = formatSubagentModel(task.model);
  const activity = getSubagentActivityLine(task);
  const hasDetails = Boolean(task.description || task.resultSnippet || task.progress);

  const dotClass = isRunning
    ? 'bg-[var(--accent)]'
    : isDone
      ? 'bg-[var(--sem-add)]'
      : isError
        ? 'bg-[var(--sem-del)]'
        : 'bg-[var(--text-muted)]';

  const barClass = isRunning
    ? 'border-l-[var(--accent)]'
    : isDone
      ? 'border-l-[var(--sem-add)]'
      : isError
        ? 'border-l-[var(--sem-del)]'
        : 'border-l-[var(--text-muted)]';

  return (
    <div className="relative flex items-stretch pl-4">
      {/* Vertical tree rail */}
      <span
        aria-hidden="true"
        className={`absolute left-[3px] top-0 w-px bg-[var(--border-strong)] ${isLast ? 'h-4' : 'bottom-0'}`}
      />
      {/* Node dot */}
      <span
        aria-hidden="true"
        className={`absolute left-0 top-[13px] h-[7px] w-[7px] rounded-full ${dotClass}`}
      />
      {/* Horizontal branch */}
      <span
        aria-hidden="true"
        className="absolute left-[7px] top-[16px] h-px w-2.5 bg-[var(--border-strong)]"
      />

      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className={`mb-1.5 w-full min-w-0 rounded-lg border border-l-2 ${barClass} bg-[var(--bg-elevated)] px-2.5 py-1.5 text-left transition-colors ${
          expanded
            ? 'border-[var(--accent)]'
            : 'border-[var(--border-hairline)] hover:border-[var(--border-strong)]'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5">
            {isRunning ? (
              <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[var(--accent)]" aria-hidden="true" />
            ) : isDone ? (
              <Check className="h-3 w-3 shrink-0 text-[var(--sem-add)]" aria-hidden="true" />
            ) : isError ? (
              <XCircle className="h-3 w-3 shrink-0 text-[var(--sem-del)]" aria-hidden="true" />
            ) : (
              <Circle className="h-3 w-3 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
            )}
            <span className="truncate text-[12px] font-medium text-[var(--text-primary)]" title={displayName}>
              {displayName}
            </span>
            {displayModel && (
              <span
                className="truncate font-mono-code text-[11px] text-[var(--text-secondary)]"
                title={task.model}
              >
                · {displayModel}
              </span>
            )}
          </span>
          <span className="tabular shrink-0 font-mono-code text-[11px] text-[var(--text-muted)]">
            {formatSubagentTimer(task.startedAt, now, task.completedAt)}
          </span>
        </div>
        <div className="mt-0.5 truncate pl-[18px] text-[11.5px] text-[var(--text-secondary)]" title={activity}>
          {activity}
        </div>
        {expanded && hasDetails && (
          <div className="mt-1.5 space-y-1 border-t border-[var(--border-hairline)] pt-1.5 pl-[18px] text-[11.5px] leading-snug">
            {task.description && (
              <div className="whitespace-pre-wrap break-words text-[var(--text-secondary)]">
                {task.description}
              </div>
            )}
            {task.resultSnippet && (
              <div
                className={`whitespace-pre-wrap break-words font-mono-code text-[11px] ${
                  isError ? 'text-[var(--sem-del)]' : 'text-[var(--text-muted)]'
                }`}
              >
                {task.resultSnippet}
              </div>
            )}
          </div>
        )}
      </button>
    </div>
  );
}

export function AgentHud({ todos, backgroundTasks, isSpectator, isTurnActive = false }: AgentHudProps) {
  const [todoCollapsed, setTodoCollapsed] = useState(() => loadCollapsed('partyvibe:hud:todoCollapsed'));
  const [jobsCollapsed, setJobsCollapsed] = useState(() => loadCollapsed('partyvibe:hud:jobsCollapsed'));
  const [subagentsExpanded, setSubagentsExpanded] = useState(false);
  const [doneSubagentsExpanded, setDoneSubagentsExpanded] = useState(false);
  const [expandedSubagentId, setExpandedSubagentId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const subagentTasks = backgroundTasks.filter((t) => t.kind === 'subagent');
  const runningSubagents = subagentTasks.filter((t) => t.status === 'running');
  const doneSubagents = subagentTasks.filter((t) => t.status !== 'running');
  const doneOkCount = doneSubagents.filter((t) => t.status === 'completed').length;
  const doneErrCount = doneSubagents.filter((t) => t.status === 'error').length;
  const showSubagents = subagentTasks.length > 0 && (isTurnActive || runningSubagents.length > 0);

  const otherJobs = backgroundTasks.filter((t) => t.kind !== 'subagent');
  const activeJobs = otherJobs.filter(
    (t) => t.status === 'running' || t.status === 'error' || (t.completedAt && now - t.completedAt < 8000),
  );
  const hasRunningJobs = activeJobs.some((t) => t.status === 'running');
  const needsTimer =
    runningSubagents.length > 0 ||
    activeJobs.some(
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

  if (!showTodos && !showSubagents && !showJobs) return null;

  return (
    <div className="shrink-0 z-20 space-y-1.5 border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 py-2">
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

      {showSubagents && (
        <div className="mx-auto max-w-[70ch] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-rail)]">
          <button
            type="button"
            aria-expanded={subagentsExpanded}
            onClick={() => setSubagentsExpanded((v) => !v)}
            className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[12px] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
          >
            <span className="flex min-w-0 items-center gap-1.5 font-medium">
              {runningSubagents.length > 0 ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" aria-hidden="true" />
              ) : (
                <GitBranch className="h-3.5 w-3.5 shrink-0 text-[var(--sem-add)]" aria-hidden="true" />
              )}
              <span>Субагенты</span>
              {runningSubagents.length > 0 && (
                <span className="tabular font-mono-code text-[11px] text-[var(--accent)]">
                  {runningSubagents.length} активн.
                </span>
              )}
              {doneSubagents.length > 0 && (
                <span className="tabular font-mono-code text-[11px] text-[var(--text-muted)]">
                  · Готово {doneSubagents.length}
                </span>
              )}
              {isSpectator && (
                <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                  только чтение
                </span>
              )}
            </span>
            {subagentsExpanded ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
            )}
          </button>

          {subagentsExpanded && (
            <div className="max-h-64 overflow-y-auto border-t border-[var(--border-hairline)] px-3 py-2">
              {runningSubagents.length > 0 && (
                <div>
                  {runningSubagents.map((task, idx) => (
                    <SubagentTreeCard
                      key={task.id}
                      task={task}
                      now={now}
                      isLast={idx === runningSubagents.length - 1 && (!doneSubagentsExpanded || doneSubagents.length === 0)}
                      expanded={expandedSubagentId === task.id}
                      onToggle={() =>
                        setExpandedSubagentId((prev) => (prev === task.id ? null : task.id))
                      }
                    />
                  ))}
                </div>
              )}

              {doneSubagents.length > 0 && (
                <div className={runningSubagents.length > 0 ? 'mt-1' : ''}>
                  <button
                    type="button"
                    aria-expanded={doneSubagentsExpanded}
                    onClick={() => setDoneSubagentsExpanded((v) => !v)}
                    className="flex items-center gap-1.5 py-1 text-[11.5px] font-medium text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
                  >
                    {doneSubagentsExpanded ? (
                      <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="h-3 w-3 shrink-0" aria-hidden="true" />
                    )}
                    <span className="tabular font-mono-code">Готово {doneSubagents.length}</span>
                    {doneOkCount > 0 && (
                      <span className="tabular font-mono-code text-[var(--sem-add)]">✓{doneOkCount}</span>
                    )}
                    {doneErrCount > 0 && (
                      <span className="tabular font-mono-code text-[var(--sem-del)]">✗{doneErrCount}</span>
                    )}
                  </button>
                  {doneSubagentsExpanded && (
                    <div className="mt-1">
                      {doneSubagents.map((task, idx) => (
                        <SubagentTreeCard
                          key={task.id}
                          task={task}
                          now={now}
                          isLast={idx === doneSubagents.length - 1}
                          expanded={expandedSubagentId === task.id}
                          onToggle={() =>
                            setExpandedSubagentId((prev) => (prev === task.id ? null : task.id))
                          }
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}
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
