import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileCode2,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Square,
  Workflow,
  X,
  XCircle,
} from 'lucide-react';
import type {
  WorkflowDefinition,
  WorkflowJsonSchema,
  WorkflowRunRecord,
  WorkflowRunStatus,
  WorkflowSettingsUpdate,
  WorkflowSnapshot,
  WorkflowStepStatus,
} from '@partyvibe/shared';
import { useAdeStore } from '../store/adeStore';
import { formatUiError } from '../utils/errors';
import { ProviderIcon } from './ProviderIcon';

type WorkflowsTab = 'workflows' | 'runs' | 'limits';

const WRITE_WORKFLOW_PROMPT = [
  'Напиши новый workflow для PartyVibeIDE в `.partyvibe/workflows/` (или в `~/.partyvibe/workflows/`, если он должен быть глобальным).',
  'Сначала уточни или сразу реализуй сценарий по стандарту PartyVibeIDE Workflows:',
  '- Статический `export const meta = { name, description, triggers: ["manual" | "turn_finished"], inputs?: JSONSchema }` в начале файла;',
  '- Top-level JS с API: `helper(prompt, { title, provider, model, effort, isolated, schema, timeoutMs })` (алиас `agent()`), `pipeline(items, ...stages)`, `parallel([...thunks])`, `phase(name)`, `log(msg)`, `report(res, { wake })`, `party.announce(msg)`, `args`, `ctx`;',
  '- После создания проверь файл командой `pv workflow validate <path>`.',
  '',
  'Задача сценария: ',
].join('\n');

function formatDurationMs(startMs?: number, endMs?: number, nowMs = Date.now()): string {
  if (!startMs) return '—';
  const totalSec = Math.max(1, Math.round(((endMs ?? nowMs) - startMs) / 1000));
  if (totalSec < 60) return `${totalSec} с`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return sec > 0 ? `${min} мин ${sec} с` : `${min} мин`;
}

function formatClock(ts?: number): string {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleTimeString('ru-RU', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return String(ts);
  }
}

function renderRunStatusBadge(status: WorkflowRunStatus) {
  switch (status) {
    case 'running':
      return (
        <span className="inline-flex items-center gap-1 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)]">
          <Loader2 className="size-3 animate-spin" />
          Выполняется
        </span>
      );
    case 'queued':
      return (
        <span className="inline-flex items-center gap-1 rounded bg-[var(--bg-hover)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
          <Clock className="size-3" />
          В очереди
        </span>
      );
    case 'done':
      return (
        <span className="inline-flex items-center gap-1 rounded bg-[var(--sem-add)]/15 px-1.5 py-0.5 text-[11px] font-medium text-[var(--sem-add)]">
          <CheckCircle2 className="size-3" />
          Готово
        </span>
      );
    case 'failed':
      return (
        <span className="inline-flex items-center gap-1 rounded bg-[var(--sem-del)]/15 px-1.5 py-0.5 text-[11px] font-medium text-[var(--sem-del)]">
          <XCircle className="size-3" />
          Ошибка
        </span>
      );
    case 'stopped':
      return (
        <span className="inline-flex items-center gap-1 rounded bg-[var(--bg-hover)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
          <Square className="size-3" />
          Остановлен
        </span>
      );
    case 'interrupted':
      return (
        <span className="inline-flex items-center gap-1 rounded bg-[var(--sem-warn)]/15 px-1.5 py-0.5 text-[11px] font-medium text-[var(--sem-warn)]">
          <AlertTriangle className="size-3" />
          Прерван
        </span>
      );
  }
}

function renderStepStatusIcon(status: WorkflowStepStatus) {
  switch (status) {
    case 'running':
      return <Loader2 className="size-3.5 shrink-0 animate-spin text-[var(--accent)]" />;
    case 'queued':
      return <Clock className="size-3.5 shrink-0 text-[var(--text-muted)]" />;
    case 'done':
      return <CheckCircle2 className="size-3.5 shrink-0 text-[var(--sem-add)]" />;
    case 'failed':
      return <XCircle className="size-3.5 shrink-0 text-[var(--sem-del)]" />;
    case 'stopped':
      return <Square className="size-3.5 shrink-0 text-[var(--text-muted)]" />;
  }
}

function primarySchemaType(schema: WorkflowJsonSchema): string {
  if (Array.isArray(schema.type)) return schema.type[0] ?? 'string';
  return schema.type ?? 'string';
}

function buildInitialInputDrafts(schema?: WorkflowJsonSchema): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  if (!schema?.properties) return out;
  for (const [key, prop] of Object.entries(schema.properties)) {
    const type = primarySchemaType(prop);
    if (type === 'boolean') {
      out[key] = typeof prop.default === 'boolean' ? prop.default : false;
    } else if (prop.default !== undefined) {
      out[key] =
        typeof prop.default === 'string' ? prop.default : JSON.stringify(prop.default);
    } else {
      out[key] = '';
    }
  }
  return out;
}

function parseInputDrafts(
  drafts: Record<string, string | boolean>,
  schema?: WorkflowJsonSchema,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!schema?.properties) return out;
  for (const [key, prop] of Object.entries(schema.properties)) {
    const type = primarySchemaType(prop);
    const raw = drafts[key];
    if (type === 'boolean') {
      out[key] = Boolean(raw);
      continue;
    }
    const text = typeof raw === 'string' ? raw : '';
    if (!text.trim()) {
      if (prop.default !== undefined) {
        out[key] = prop.default;
      }
      continue;
    }
    if (type === 'number' || type === 'integer') {
      const n = Number(text);
      if (!Number.isFinite(n)) {
        throw new Error(`Поле «${key}» должно быть числом`);
      }
      out[key] = type === 'integer' ? Math.trunc(n) : n;
    } else if (type === 'array' || type === 'object') {
      try {
        out[key] = JSON.parse(text);
      } catch {
        throw new Error(`Поле «${key}» должно содержать валидный JSON`);
      }
    } else {
      out[key] = text;
    }
  }
  return out;
}

export function WorkflowsModal() {
  const open = useAdeStore((s) => s.workflowsModalOpen);
  const initialRunId = useAdeStore((s) => s.workflowsModalInitialRunId);
  const closeModal = useAdeStore((s) => s.closeWorkflowsModal);
  const activeWorktree = useAdeStore((s) => s.activeWorktree);
  const activeSessionIdByWorktree = useAdeStore((s) => s.activeSessionIdByWorktree);
  const sessionsByWorktree = useAdeStore((s) => s.sessionsByWorktree);
  const worktreesByProject = useAdeStore((s) => s.worktreesByProject);
  const selectChatSession = useAdeStore((s) => s.selectChatSession);
  const insertIntoComposer = useAdeStore((s) => s.insertIntoComposer);
  const setToast = useAdeStore((s) => s.setToast);

  const [snapshot, setSnapshot] = useState<WorkflowSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [tab, setTab] = useState<WorkflowsTab>('workflows');
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [launchWorkflow, setLaunchWorkflow] = useState<WorkflowDefinition | null>(null);
  const [inputDrafts, setInputDrafts] = useState<Record<string, string | boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [nowTs, setNowTs] = useState(() => Date.now());
  const dialogRef = useRef<HTMLDivElement | null>(null);

  const activeSessionId = activeWorktree ? activeSessionIdByWorktree[activeWorktree.id] : undefined;

  useEffect(() => {
    if (!open) return;
    let mounted = true;
    setLoading(true);
    setError(null);
    void window.partyvibe
      .workflowsRefresh(activeWorktree?.projectId)
      .then((snap) => {
        if (!mounted) return;
        setSnapshot(snap);
        if (initialRunId) {
          setTab('runs');
          setSelectedRunId(initialRunId);
        } else if (!selectedRunId && snap.runs[0]) {
          setSelectedRunId(snap.runs[0].id);
        }
      })
      .catch((err) => {
        if (mounted) {
          setError(formatUiError(err, { fallback: 'Не удалось загрузить workflows' }));
        }
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });

    const unsub = window.partyvibe.onWorkflowsState((nextSnap) => {
      setSnapshot(nextSnap);
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (launchWorkflow) setLaunchWorkflow(null);
        else closeModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      mounted = false;
      unsub();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, activeWorktree?.projectId, initialRunId, closeModal, launchWorkflow, selectedRunId]);

  // Tick live durations while any run is active
  const hasActiveRun = Boolean(
    snapshot?.runs.some((r) => r.status === 'running' || r.status === 'queued'),
  );
  useEffect(() => {
    if (!open || !hasActiveRun) return;
    const id = setInterval(() => setNowTs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [open, hasActiveRun]);

  const projectWorkflows = useMemo(() => {
    const list = snapshot?.workflows ?? [];
    return list.filter(
      (wf) =>
        wf.scope === 'project' &&
        (!activeWorktree?.projectId || wf.projectId === activeWorktree.projectId),
    );
  }, [snapshot?.workflows, activeWorktree?.projectId]);

  const globalWorkflows = useMemo(() => {
    const list = snapshot?.workflows ?? [];
    return list.filter((wf) => wf.scope === 'global');
  }, [snapshot?.workflows]);

  const selectedRun: WorkflowRunRecord | null = useMemo(() => {
    const runs = snapshot?.runs ?? [];
    if (selectedRunId) {
      return runs.find((r) => r.id === selectedRunId) ?? runs[0] ?? null;
    }
    return runs[0] ?? null;
  }, [snapshot?.runs, selectedRunId]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      const snap = await window.partyvibe.workflowsRefresh(activeWorktree?.projectId);
      setSnapshot(snap);
    } catch (err) {
      setError(formatUiError(err, { fallback: 'Не удалось обновить список workflows' }));
    } finally {
      setRefreshing(false);
    }
  }, [activeWorktree?.projectId]);

  const handleToggleEnabled = async (wf: WorkflowDefinition, enabled: boolean) => {
    setError(null);
    try {
      const snap = await window.partyvibe.workflowsSetEnabled(wf.id, enabled);
      setSnapshot(snap);
    } catch (err) {
      setError(formatUiError(err, { fallback: 'Не удалось изменить состояние workflow' }));
    }
  };

  const startWorkflowNow = async (
    wf: WorkflowDefinition,
    inputs: Record<string, unknown>,
  ) => {
    if (!activeWorktree) {
      setError('Сначала выберите worktree для запуска workflow');
      return;
    }
    setBusyAction(wf.id);
    setError(null);
    try {
      const run = await window.partyvibe.workflowsRun({
        workflowId: wf.id,
        name: wf.name,
        scope: wf.scope,
        worktreeId: activeWorktree.id,
        sessionId: activeSessionId,
        inputs,
      });
      setLaunchWorkflow(null);
      setSelectedRunId(run.id);
      setTab('runs');
    } catch (err) {
      setError(formatUiError(err, { fallback: 'Не удалось запустить workflow' }));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRequestLaunch = (wf: WorkflowDefinition) => {
    setError(null);
    const props = wf.inputs?.properties;
    if (props && Object.keys(props).length > 0) {
      setLaunchWorkflow(wf);
      setInputDrafts(buildInitialInputDrafts(wf.inputs));
      return;
    }
    void startWorkflowNow(wf, {});
  };

  const handleStopRun = async (runId: string) => {
    setBusyAction(`stop:${runId}`);
    setError(null);
    try {
      await window.partyvibe.workflowsStop(runId);
    } catch (err) {
      setError(formatUiError(err, { fallback: 'Не удалось остановить запуск' }));
    } finally {
      setBusyAction(null);
    }
  };

  const handleResumeRun = async (runId: string) => {
    setBusyAction(`resume:${runId}`);
    setError(null);
    try {
      const resumed = await window.partyvibe.workflowsResume(runId);
      setSelectedRunId(resumed.id);
    } catch (err) {
      setError(formatUiError(err, { fallback: 'Не удалось продолжить запуск' }));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRestartRun = async (run: WorkflowRunRecord) => {
    setBusyAction(`restart:${run.id}`);
    setError(null);
    try {
      const started = await window.partyvibe.workflowsRun({
        workflowId: run.workflowId,
        name: run.workflowName,
        scope: run.workflowScope,
        worktreeId: run.worktreeId,
        sessionId: run.parentSessionId,
        inputs: run.args,
      });
      setSelectedRunId(started.id);
    } catch (err) {
      setError(formatUiError(err, { fallback: 'Не удалось перезапустить workflow' }));
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenSubthread = async (stepWorktreeId: string, helperSessionId: string) => {
    const allWorktrees = Object.values(worktreesByProject).flat();
    const targetWt =
      allWorktrees.find((w) => w.id === stepWorktreeId) ?? activeWorktree;
    if (!targetWt) return;
    const hasSession = (sessionsByWorktree[targetWt.id] ?? []).some(
      (s) => s.id === helperSessionId,
    );
    if (!hasSession) {
      setToast('Подтред больше не найден в списке сессий');
      return;
    }
    closeModal();
    await selectChatSession(targetWt, helperSessionId);
  };

  const handleAskAgentToWrite = () => {
    insertIntoComposer(WRITE_WORKFLOW_PROMPT);
    closeModal();
    setToast('Шаблон запроса вставлен в чат — опишите нужный сценарий');
  };

  const handleUpdateSettings = async (patch: WorkflowSettingsUpdate) => {
    setError(null);
    try {
      const snap = await window.partyvibe.workflowsUpdateSettings(patch);
      setSnapshot(snap);
    } catch (err) {
      setError(formatUiError(err, { fallback: 'Не удалось сохранить лимиты' }));
    }
  };

  if (!open) return null;

  const renderWorkflowRow = (wf: WorkflowDefinition) => {
    const canRun = wf.valid && wf.enabled && Boolean(activeWorktree);
    return (
      <div
        key={wf.id}
        className="flex items-start justify-between gap-3 py-2.5 transition-colors duration-150"
      >
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <input
            type="checkbox"
            checked={wf.enabled}
            disabled={!wf.valid}
            onChange={(e) => void handleToggleEnabled(wf, e.target.checked)}
            aria-label={`Включить workflow ${wf.name}`}
            className="mt-1 shrink-0 accent-[var(--accent)]"
          />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="truncate font-mono-code text-[12px] font-medium text-[var(--text-primary)]">
                {wf.name}
              </span>
              {wf.triggers.map((tr) => (
                <span
                  key={tr}
                  className="rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono-code text-[11px] text-[var(--text-secondary)]"
                >
                  {tr === 'turn_finished' ? 'после хода' : 'вручную'}
                </span>
              ))}
              {wf.shadowsGlobal && (
                <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                  приоритет проекта
                </span>
              )}
              {wf.shadowedByProject && (
                <span className="rounded bg-[var(--sem-warn)]/15 px-1.5 py-0.5 text-[11px] font-medium text-[var(--sem-warn)]">
                  переопределён проектным
                </span>
              )}
              {wf.scope === 'project' && wf.valid && !wf.enabled && (
                <span className="text-[11px] text-[var(--text-muted)]">
                  выключен (включите явно)
                </span>
              )}
            </div>
            {wf.description && (
              <div className="text-[12px] text-[var(--text-secondary)]">{wf.description}</div>
            )}
            {!wf.valid && wf.error && (
              <div className="flex items-start gap-1.5 text-[12px] text-[var(--sem-del)]">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                <span>{wf.error}</span>
              </div>
            )}
            <div className="truncate font-mono-code text-[11px] text-[var(--text-muted)]">
              {wf.fileName}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            disabled={!canRun || busyAction === wf.id}
            onClick={() => handleRequestLaunch(wf)}
            title={
              !wf.valid
                ? 'Исправьте ошибку в скрипте'
                : !wf.enabled
                  ? 'Включите workflow перед запуском'
                  : !activeWorktree
                    ? 'Выберите worktree'
                    : `Запустить ${wf.name} (${wf.scope})`
            }
            className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 text-[12px] font-medium text-[var(--accent-fg)] transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-40"
          >
            <Play className="size-3" />
            <span>Запустить</span>
          </button>
          <button
            type="button"
            onClick={() => void window.partyvibe.workflowsOpenFile(wf.filePath).catch(() => {})}
            title="Открыть файл скрипта"
            aria-label={`Открыть файл ${wf.fileName}`}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <FileCode2 className="size-3.5" />
            <span>Файл</span>
          </button>
        </div>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeModal();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Workflows"
        className="flex h-[min(680px,88vh)] w-[min(960px,94vw)] flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)] px-4 py-2.5">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <Workflow className="size-4 text-[var(--accent)]" />
              <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">Workflows</h2>
            </div>

            <div
              role="tablist"
              aria-label="Разделы Workflows"
              className="inline-flex rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5 text-[12px]"
            >
              {(
                [
                  { id: 'workflows' as const, label: 'Сценарии' },
                  {
                    id: 'runs' as const,
                    label: `Запуски (${snapshot?.runs.length ?? 0})`,
                  },
                  { id: 'limits' as const, label: 'Лимиты' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.id}
                  onClick={() => setTab(item.id)}
                  className={`rounded px-2.5 py-0.5 font-medium transition-colors duration-150 ${
                    tab === item.id
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleAskAgentToWrite}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title="Вставить в чат промпт для генерации нового workflow"
            >
              <Sparkles className="size-3.5 text-[var(--accent)]" />
              <span className="hidden sm:inline">Попросить агента написать workflow</span>
            </button>
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void handleRefresh()}
              aria-label="Обновить список workflows"
              title="Пересканировать каталоги workflows"
              className="inline-flex size-7 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
            >
              <RefreshCw className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={closeModal}
              aria-label="Закрыть Workflows"
              className="inline-flex size-7 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        {error && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--sem-del)]/10 px-4 py-2 text-[12px] text-[var(--sem-del)]">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label="Скрыть ошибку"
              className="rounded p-0.5 hover:bg-[var(--bg-hover)]"
            >
              <X className="size-3.5" />
            </button>
          </div>
        )}

        {/* Body */}
        {loading && !snapshot ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-[13px] text-[var(--text-muted)]">
            <Loader2 className="size-4 animate-spin" />
            <span>Загрузка сценариев…</span>
          </div>
        ) : tab === 'workflows' ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            {/* Dynamic JSON Schema launch form */}
            {launchWorkflow && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  try {
                    const parsed = parseInputDrafts(inputDrafts, launchWorkflow.inputs);
                    void startWorkflowNow(launchWorkflow, parsed);
                  } catch (err) {
                    setError(formatUiError(err, { fallback: 'Ошибка параметров запуска' }));
                  }
                }}
                className="mb-5 space-y-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                      Запуск «{launchWorkflow.name}» ({launchWorkflow.scope === 'project' ? 'проектный' : 'глобальный'})
                    </div>
                    {launchWorkflow.description && (
                      <div className="text-[12px] text-[var(--text-secondary)]">
                        {launchWorkflow.description}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setLaunchWorkflow(null)}
                    aria-label="Отменить запуск"
                    className="inline-flex size-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>

                <div className="space-y-2.5">
                  {Object.entries(launchWorkflow.inputs?.properties ?? {}).map(([key, prop]) => {
                    const type = primarySchemaType(prop);
                    const required = launchWorkflow.inputs?.required?.includes(key) ?? false;
                    const label = prop.title || key;
                    const val = inputDrafts[key];

                    return (
                      <div key={key} className="space-y-1">
                        <label className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-primary)]">
                          <span>{label}</span>
                          {required && <span className="text-[var(--accent)]">*</span>}
                          <span className="font-mono-code text-[11px] font-normal text-[var(--text-muted)]">
                            {type}
                          </span>
                        </label>
                        {prop.description && (
                          <div className="text-[11px] text-[var(--text-muted)]">
                            {prop.description}
                          </div>
                        )}
                        {type === 'boolean' ? (
                          <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] text-[var(--text-secondary)]">
                            <input
                              type="checkbox"
                              checked={Boolean(val)}
                              onChange={(e) =>
                                setInputDrafts((prev) => ({ ...prev, [key]: e.target.checked }))
                              }
                              className="accent-[var(--accent)]"
                            />
                            <span>Включено</span>
                          </label>
                        ) : Array.isArray(prop.enum) && prop.enum.length > 0 ? (
                          <select
                            value={typeof val === 'string' ? val : ''}
                            required={required}
                            onChange={(e) =>
                              setInputDrafts((prev) => ({ ...prev, [key]: e.target.value }))
                            }
                            className="h-7 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 text-[12px] text-[var(--text-primary)] focus-visible:border-[var(--accent)] focus-visible:outline-none"
                          >
                            {!required && <option value="">—</option>}
                            {prop.enum.map((opt) => {
                              const s = String(opt);
                              return (
                                <option key={s} value={s}>
                                  {s}
                                </option>
                              );
                            })}
                          </select>
                        ) : type === 'array' || type === 'object' ? (
                          <textarea
                            rows={3}
                            required={required}
                            value={typeof val === 'string' ? val : ''}
                            onChange={(e) =>
                              setInputDrafts((prev) => ({ ...prev, [key]: e.target.value }))
                            }
                            placeholder={type === 'array' ? '["item1", "item2"]' : '{"key": "value"}'}
                            className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2 font-mono-code text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:border-[var(--accent)] focus-visible:outline-none"
                          />
                        ) : (
                          <input
                            type={type === 'number' || type === 'integer' ? 'number' : 'text'}
                            required={required}
                            value={typeof val === 'string' ? val : ''}
                            onChange={(e) =>
                              setInputDrafts((prev) => ({ ...prev, [key]: e.target.value }))
                            }
                            placeholder={
                              prop.default !== undefined ? String(prop.default) : undefined
                            }
                            className="h-7 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:border-[var(--accent)] focus-visible:outline-none"
                          />
                        )}
                      </div>
                    );
                  })}
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setLaunchWorkflow(null)}
                    className="h-7 rounded-md px-2.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    Отмена
                  </button>
                  <button
                    type="submit"
                    disabled={busyAction === launchWorkflow.id}
                    className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 text-[12px] font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] disabled:opacity-40"
                  >
                    <Play className="size-3" />
                    <span>Запустить</span>
                  </button>
                </div>
              </form>
            )}

            <div className="space-y-6">
              {/* Project workflows group */}
              <section className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[13px] font-semibold text-[var(--text-primary)]">
                    Проектные ({projectWorkflows.length})
                  </h3>
                  <span className="font-mono-code text-[11px] text-[var(--text-muted)]">
                    .partyvibe/workflows/*.js
                  </span>
                </div>
                {projectWorkflows.length === 0 ? (
                  <div className="border-y border-[var(--border-hairline)] py-4 text-[12px] text-[var(--text-muted)]">
                    В текущем проекте нет файлов в <code className="font-mono-code">.partyvibe/workflows/</code>.
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border-hairline)] border-y border-[var(--border-hairline)]">
                    {projectWorkflows.map(renderWorkflowRow)}
                  </div>
                )}
              </section>

              {/* Global workflows group */}
              <section className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[13px] font-semibold text-[var(--text-primary)]">
                    Глобальные ({globalWorkflows.length})
                  </h3>
                  <span className="font-mono-code text-[11px] text-[var(--text-muted)]">
                    ~/.partyvibe/workflows/*.js
                  </span>
                </div>
                {globalWorkflows.length === 0 ? (
                  <div className="border-y border-[var(--border-hairline)] py-4 text-[12px] text-[var(--text-muted)]">
                    Глобальные сценарии не найдены. Создайте JS-файл в{' '}
                    <code className="font-mono-code">~/.partyvibe/workflows/</code> или попросите
                    агента написать его.
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border-hairline)] border-y border-[var(--border-hairline)]">
                    {globalWorkflows.map(renderWorkflowRow)}
                  </div>
                )}
              </section>
            </div>
          </div>
        ) : tab === 'runs' ? (
          <div className="grid min-h-0 flex-1 grid-cols-[260px_minmax(0,1fr)] overflow-hidden">
            {/* Run History list */}
            <div className="min-h-0 overflow-y-auto border-r border-[var(--border-hairline)] bg-[var(--bg-rail)]/50">
              {(snapshot?.runs ?? []).length === 0 ? (
                <div className="p-4 text-[12px] text-[var(--text-muted)]">
                  Запусков пока нет.
                </div>
              ) : (
                <div className="divide-y divide-[var(--border-hairline)]">
                  {(snapshot?.runs ?? []).map((run) => {
                    const isSelected = selectedRun?.id === run.id;
                    return (
                      <button
                        key={run.id}
                        type="button"
                        onClick={() => setSelectedRunId(run.id)}
                        className={`flex w-full flex-col gap-1 px-3 py-2.5 text-left transition-colors duration-150 ${
                          isSelected
                            ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]'
                            : 'hover:bg-[var(--bg-hover)]/60'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-mono-code text-[12px] font-medium text-[var(--text-primary)]">
                            {run.workflowName}
                          </span>
                          {renderRunStatusBadge(run.status)}
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                          <span>
                            {run.trigger === 'turn_finished' ? 'После хода' : 'Вручную'}
                          </span>
                          <span className="font-mono-code tabular">
                            {formatClock(run.createdAt)} ·{' '}
                            {formatDurationMs(run.startedAt, run.finishedAt, nowTs)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Live Run Detail */}
            <div className="min-h-0 overflow-y-auto px-5 py-4">
              {!selectedRun ? (
                <div className="py-12 text-center text-[13px] text-[var(--text-muted)]">
                  Выберите запуск из списка слева.
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-hairline)] pb-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate font-mono-code text-[14px] font-semibold text-[var(--text-primary)]">
                          {selectedRun.workflowName}
                        </h3>
                        {renderRunStatusBadge(selectedRun.status)}
                        {selectedRun.currentPhase && (
                          <span className="rounded bg-[var(--bg-canvas)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
                            Фаза: {selectedRun.currentPhase}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-3 font-mono-code text-[11px] text-[var(--text-muted)] tabular">
                        <span>{selectedRun.id}</span>
                        <span>ветка: {selectedRun.branch}</span>
                        <span>
                          шагов: {selectedRun.steps.length} · вызовов: {selectedRun.totalAgentCalls}
                        </span>
                        <span>
                          длительность:{' '}
                          {formatDurationMs(selectedRun.startedAt, selectedRun.finishedAt, nowTs)}
                        </span>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {(selectedRun.status === 'running' || selectedRun.status === 'queued') && (
                        <button
                          type="button"
                          disabled={busyAction === `stop:${selectedRun.id}`}
                          onClick={() => void handleStopRun(selectedRun.id)}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--sem-del)]/50 bg-[var(--sem-del)]/15 px-2.5 text-[12px] font-medium text-[var(--sem-del)] transition-colors duration-150 hover:bg-[var(--sem-del)]/25 disabled:opacity-40"
                        >
                          <Square className="size-3" />
                          <span>Остановить</span>
                        </button>
                      )}
                      {selectedRun.canResume &&
                        (selectedRun.status === 'interrupted' ||
                          selectedRun.status === 'stopped' ||
                          selectedRun.status === 'failed') && (
                          <button
                            type="button"
                            disabled={busyAction === `resume:${selectedRun.id}`}
                            onClick={() => void handleResumeRun(selectedRun.id)}
                            className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 text-[12px] font-medium text-[var(--accent-fg)] transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-40"
                          >
                            <RotateCcw className="size-3" />
                            <span>Продолжить</span>
                          </button>
                        )}
                      {selectedRun.status !== 'running' && selectedRun.status !== 'queued' && (
                        <button
                          type="button"
                          disabled={busyAction === `restart:${selectedRun.id}`}
                          onClick={() => void handleRestartRun(selectedRun)}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                        >
                          <Play className="size-3" />
                          <span>Заново</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {selectedRun.error && (
                    <div className="rounded-md border border-[var(--sem-del)]/40 bg-[var(--sem-del)]/10 px-3 py-2 text-[12px] text-[var(--sem-del)]">
                      {selectedRun.error}
                    </div>
                  )}

                  {selectedRun.resultText && (
                    <div className="space-y-1">
                      <div className="text-[12px] font-medium text-[var(--text-secondary)]">
                        Итог
                      </div>
                      <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2.5 font-mono-code text-[12px] text-[var(--text-primary)]">
                        {selectedRun.resultText}
                      </pre>
                    </div>
                  )}

                  {/* Steps */}
                  <div className="space-y-1.5">
                    <div className="text-[12px] font-medium text-[var(--text-secondary)]">
                      Шаги ({selectedRun.steps.length})
                    </div>
                    {selectedRun.steps.length === 0 ? (
                      <div className="text-[12px] text-[var(--text-muted)]">
                        Шаги агентов ещё не запускались.
                      </div>
                    ) : (
                      <div className="divide-y divide-[var(--border-hairline)] border-y border-[var(--border-hairline)]">
                        {selectedRun.steps.map((step) => (
                          <div key={step.id} className="space-y-1 py-2">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-2">
                                {renderStepStatusIcon(step.status)}
                                <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                                  {step.title}
                                </span>
                                {step.phase && (
                                  <span className="shrink-0 rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                                    {step.phase}
                                  </span>
                                )}
                                {step.cached && (
                                  <span className="shrink-0 rounded bg-[var(--sem-add)]/15 px-1.5 py-0.5 text-[11px] text-[var(--sem-add)]">
                                    из кеша
                                  </span>
                                )}
                              </div>

                              <div className="flex shrink-0 items-center gap-2">
                                <span className="inline-flex items-center gap-1 font-mono-code text-[11px] text-[var(--text-muted)]">
                                  <ProviderIcon provider={step.provider} className="size-3" />
                                  <span>{step.model || step.provider}</span>
                                  {step.effort && <span>· {step.effort}</span>}
                                </span>
                                <span className="font-mono-code text-[11px] text-[var(--text-muted)] tabular">
                                  {formatDurationMs(step.startedAt, step.finishedAt, nowTs)}
                                </span>
                                {step.helperSessionId && step.worktreeId && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleOpenSubthread(
                                        step.worktreeId!,
                                        step.helperSessionId!,
                                      )
                                    }
                                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--bg-hover)]"
                                    title="Открыть подтред шага"
                                  >
                                    <span>Подтред</span>
                                    <ExternalLink className="size-3" />
                                  </button>
                                )}
                              </div>
                            </div>
                            {step.error && (
                              <div className="pl-5 text-[12px] text-[var(--sem-del)]">
                                {step.error}
                              </div>
                            )}
                            {step.resultPreview && !step.error && (
                              <div className="truncate pl-5 text-[12px] text-[var(--text-secondary)]">
                                {step.resultPreview}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Logs */}
                  <div className="space-y-1.5">
                    <div className="text-[12px] font-medium text-[var(--text-secondary)]">
                      Журнал ({selectedRun.logs.length})
                    </div>
                    <div className="max-h-52 overflow-y-auto rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2.5 font-mono-code text-[11px] leading-relaxed">
                      {selectedRun.logs.map((entry, idx) => (
                        <div key={`${entry.ts}-${idx}`} className="flex gap-2">
                          <span className="shrink-0 text-[var(--text-muted)] tabular">
                            {formatClock(entry.ts)}
                          </span>
                          <span
                            className={
                              entry.level === 'error'
                                ? 'text-[var(--sem-del)]'
                                : entry.level === 'warn'
                                  ? 'text-[var(--sem-warn)]'
                                  : entry.level === 'phase'
                                    ? 'font-medium text-[var(--accent)]'
                                    : 'text-[var(--text-secondary)]'
                            }
                          >
                            {entry.level === 'phase' ? `[фаза] ${entry.message}` : entry.message}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          /* Limits tab */
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <div className="max-w-xl space-y-5">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="size-4 text-[var(--text-muted)]" />
                <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                  Лимиты и таймауты Workflows
                </h3>
              </div>

              {snapshot && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <label className="space-y-1">
                    <span className="block text-[12px] font-medium text-[var(--text-primary)]">
                      Активных запусков одновременно
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={16}
                      value={snapshot.settings.maxConcurrentRuns}
                      onChange={(e) =>
                        void handleUpdateSettings({
                          maxConcurrentRuns: Number(e.target.value) || 4,
                        })
                      }
                      className="h-7 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-[12px] text-[var(--text-primary)] tabular"
                    />
                    <span className="block text-[11px] text-[var(--text-muted)]">
                      Лишние запуски ждут в статусе queued (по умолчанию 4).
                    </span>
                  </label>

                  <label className="space-y-1">
                    <span className="block text-[12px] font-medium text-[var(--text-primary)]">
                      Параллельных агентов на запуск
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={16}
                      value={snapshot.settings.maxParallelAgentsPerRun}
                      onChange={(e) =>
                        void handleUpdateSettings({
                          maxParallelAgentsPerRun: Number(e.target.value) || 8,
                        })
                      }
                      className="h-7 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-[12px] text-[var(--text-primary)] tabular"
                    />
                    <span className="block text-[11px] text-[var(--text-muted)]">
                      Лишние шаги ждут слот (по умолчанию 8; не расходует лимит 4 ручных напарников).
                    </span>
                  </label>

                  <label className="space-y-1">
                    <span className="block text-[12px] font-medium text-[var(--text-primary)]">
                      Макс. вызовов агентов на запуск
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={500}
                      value={snapshot.settings.maxAgentCallsPerRun}
                      onChange={(e) =>
                        void handleUpdateSettings({
                          maxAgentCallsPerRun: Number(e.target.value) || 100,
                        })
                      }
                      className="h-7 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-[12px] text-[var(--text-primary)] tabular"
                    />
                    <span className="block text-[11px] text-[var(--text-muted)]">
                      При превышении запуск завершается ошибкой (по умолчанию 100).
                    </span>
                  </label>

                  <label className="space-y-1">
                    <span className="block text-[12px] font-medium text-[var(--text-primary)]">
                      Таймаут шага по умолчанию (мин)
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={120}
                      value={snapshot.settings.defaultStepTimeoutMinutes}
                      onChange={(e) =>
                        void handleUpdateSettings({
                          defaultStepTimeoutMinutes: Number(e.target.value) || 30,
                        })
                      }
                      className="h-7 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-[12px] text-[var(--text-primary)] tabular"
                    />
                    <span className="block text-[11px] text-[var(--text-muted)]">
                      Переопределяется в helper(..., {'{ timeoutMs }'}).
                    </span>
                  </label>

                  <label className="space-y-1">
                    <span className="block text-[12px] font-medium text-[var(--text-primary)]">
                      Общий таймаут запуска (мин)
                    </span>
                    <input
                      type="number"
                      min={5}
                      max={480}
                      value={snapshot.settings.maxRunTimeoutMinutes}
                      onChange={(e) =>
                        void handleUpdateSettings({
                          maxRunTimeoutMinutes: Number(e.target.value) || 120,
                        })
                      }
                      className="h-7 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-[12px] text-[var(--text-primary)] tabular"
                    />
                    <span className="block text-[11px] text-[var(--text-muted)]">
                      Останавливает песочницу и все подтреды при превышении.
                    </span>
                  </label>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
