import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Info,
  Loader2,
  MessageSquare,
  Play,
  RotateCcw,
  ShieldCheck,
  Wrench,
  X,
} from 'lucide-react';
import {
  countReviewFindingsBySeverity,
  type AgentType,
  type DetectedAgent,
  type ReviewFindingSeverity,
  type WorktreeReviewState,
} from '@partyvibe/shared';
import type { EffortLevel } from '../store/adeStore';
import {
  ProviderModelPopover,
  getAgentLoadingModels,
  setAgentLoadingModels,
  setAgentModelError,
  type ModelErrorsByAgent,
  type ModelLoadingByAgent,
  type PopoverModelOption,
} from './ProviderModelPopover';

export interface DisplayReviewFinding {
  id: string;
  file: string;
  line?: number;
  severity: ReviewFindingSeverity;
  message: string;
  suggestion?: string;
  stale?: boolean;
  resolved?: boolean;
  authorHandle?: string;
}

const SEVERITY_META: Record<
  ReviewFindingSeverity,
  { label: string; colorClass: string; borderClass: string }
> = {
  error: {
    label: 'Ошибка',
    colorClass: 'text-[var(--sem-del)]',
    borderClass: 'border-l-[var(--sem-del)]',
  },
  warning: {
    label: 'Предупреждение',
    colorClass: 'text-[var(--sem-warn)]',
    borderClass: 'border-l-[var(--sem-warn)]',
  },
  info: {
    label: 'Инфо',
    colorClass: 'text-[var(--text-secondary)]',
    borderClass: 'border-l-[var(--border-strong)]',
  },
};

function SeverityIcon({
  severity,
  className = 'size-3.5 shrink-0',
}: {
  severity: ReviewFindingSeverity;
  className?: string;
}) {
  if (severity === 'error') {
    return <AlertCircle className={`${className} text-[var(--sem-del)]`} />;
  }
  if (severity === 'warning') {
    return <AlertTriangle className={`${className} text-[var(--sem-warn)]`} />;
  }
  return <Info className={`${className} text-[var(--text-secondary)]`} />;
}

export function ReviewFindingCard({
  finding,
  canFix,
  onFix,
  onToggleResolved,
  mirrorHidden = false,
}: {
  finding: DisplayReviewFinding;
  canFix: boolean;
  onFix?: (finding: DisplayReviewFinding) => void;
  onToggleResolved?: (findingId: string) => void;
  mirrorHidden?: boolean;
}) {
  const meta = SEVERITY_META[finding.severity];

  return (
    <div
      aria-hidden={mirrorHidden || undefined}
      className={`my-1 mx-2 rounded-lg border border-[var(--border-hairline)] border-l-2 ${meta.borderClass} bg-[var(--bg-elevated)] px-3 py-2 font-sans text-[12px] leading-[1.45] ${
        finding.resolved ? 'opacity-60' : ''
      } ${mirrorHidden ? 'invisible pointer-events-none select-none' : ''}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <SeverityIcon severity={finding.severity} />
          <span className={`text-[11px] font-medium ${meta.colorClass}`}>{meta.label}</span>
          {finding.line !== undefined ? (
            <span className="font-mono-code text-[11px] tabular text-[var(--text-muted)]">
              :{finding.line}
            </span>
          ) : (
            <span className="text-[11px] text-[var(--text-muted)]">весь файл</span>
          )}
          {finding.stale && (
            <span className="rounded bg-[var(--bg-hover)] px-1.5 py-0.5 text-[11px] text-[var(--sem-warn)]">
              Устарело
            </span>
          )}
          {finding.resolved && (
            <span className="rounded bg-[var(--bg-hover)] px-1.5 py-0.5 text-[11px] text-[var(--sem-add)]">
              Решено
            </span>
          )}
          {finding.authorHandle && (
            <span className="truncate text-[11px] text-[var(--text-muted)]">
              · {finding.authorHandle}
            </span>
          )}
        </div>

        {canFix && !mirrorHidden && (
          <div className="flex shrink-0 items-center gap-1">
            {onToggleResolved && (
              <button
                type="button"
                onClick={() => onToggleResolved(finding.id)}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                title={finding.resolved ? 'Снять отметку «Решено»' : 'Отметить как решённое'}
              >
                <Check className="size-3 shrink-0" />
                <span>{finding.resolved ? 'Вернуть' : 'Решено'}</span>
              </button>
            )}
            {onFix && (
              <button
                type="button"
                onClick={() => onFix(finding)}
                className="inline-flex h-6 items-center gap-1 rounded-md bg-[var(--accent)] px-2 text-[11px] font-medium text-[var(--accent-fg)] transition-colors duration-150 hover:bg-[var(--accent-hover)]"
                title="Отправить это замечание родительскому агенту для исправления"
              >
                <Wrench className="size-3 shrink-0" />
                <span>Исправить</span>
              </button>
            )}
          </div>
        )}
      </div>

      <p className="mt-1 whitespace-pre-wrap break-words text-[var(--text-primary)]">
        {finding.message}
      </p>

      {finding.suggestion && (
        <div className="mt-1.5 border-t border-[var(--border-hairline)] pt-1.5 text-[var(--text-secondary)]">
          <span className="text-[11px] font-medium text-[var(--text-muted)]">Предложение: </span>
          <span className="whitespace-pre-wrap break-words">{finding.suggestion}</span>
        </div>
      )}
    </div>
  );
}

export function ReviewLaunchButton({
  worktreePath,
  agents,
  defaultAgent,
  defaultModel,
  defaultEffort,
  disabled,
  reviewState,
  onStart,
  onCancel,
}: {
  worktreePath: string;
  agents: DetectedAgent[];
  defaultAgent: AgentType;
  defaultModel: string;
  defaultEffort: EffortLevel;
  disabled: boolean;
  reviewState: WorktreeReviewState | null;
  onStart: (opts: { agentType: AgentType; model: string; effort: EffortLevel }) => Promise<void>;
  onCancel: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [pickedAgent, setPickedAgent] = useState<AgentType>(defaultAgent);
  const [pickedModel, setPickedModel] = useState<string>(defaultModel);
  const [pickedEffort, setPickedEffort] = useState<EffortLevel>(defaultEffort);
  const [modelsByAgent, setModelsByAgent] = useState<Partial<Record<AgentType, PopoverModelOption[]>>>({});
  const [loadingByAgent, setLoadingByAgent] = useState<ModelLoadingByAgent>({});
  const [errorsByAgent, setErrorsByAgent] = useState<ModelErrorsByAgent>({});
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ right: number; top: number } | null>(null);

  const isRunning = reviewState?.status === 'running';

  useEffect(() => {
    if (!open) {
      setPickedAgent(defaultAgent === 'pty' ? 'agy' : defaultAgent);
      setPickedModel(defaultModel);
      setPickedEffort(defaultEffort);
    }
  }, [open, defaultAgent, defaultModel, defaultEffort]);

  const updatePos = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setPos({
      right: Math.max(8, window.innerWidth - rect.right),
      top: Math.min(window.innerHeight - 160, rect.bottom + 6),
    });
  }, []);

  const loadModels = useCallback(
    (agent: AgentType, forceRefresh = false) => {
      if (agent === 'pty') return;
      if (!forceRefresh && getAgentLoadingModels(loadingByAgent, agent)) return;
      setLoadingByAgent((prev) => setAgentLoadingModels(prev, agent, true));
      setErrorsByAgent((prev) => setAgentModelError(prev, agent, ''));
      void window.partyvibe
        .fetchAgentModels(agent, forceRefresh, worktreePath)
        .then((list) => {
          if (list.length > 0) {
            setModelsByAgent((prev) => ({ ...prev, [agent]: list }));
          }
        })
        .catch(() => {
          setErrorsByAgent((prev) =>
            setAgentModelError(prev, agent, 'Не удалось загрузить список моделей'),
          );
        })
        .finally(() => {
          setLoadingByAgent((prev) => setAgentLoadingModels(prev, agent, false));
        });
    },
    [loadingByAgent, worktreePath],
  );

  useEffect(() => {
    if (!open) return;
    updatePos();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !popoverRef.current?.contains(target) &&
        !triggerRef.current?.contains(target)
      ) {
        // Don't close when clicking inside the nested ProviderModelPopover portal
        const insideDialog = (target as HTMLElement).closest?.('[role="dialog"]');
        if (!insideDialog) setOpen(false);
      }
    };
    window.addEventListener('resize', updatePos);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('resize', updatePos);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [open, updatePos]);

  if (isRunning) {
    return (
      <div className="inline-flex items-center gap-1">
        <span className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 text-[12px] text-[var(--text-secondary)]">
          <Loader2 className="size-3.5 shrink-0 animate-spin text-[var(--accent)]" />
          <span>Ревью…</span>
        </span>
        <button
          type="button"
          onClick={() => void onCancel()}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          title="Отменить ревью"
        >
          <X className="size-3.5 shrink-0" />
          <span>Отменить</span>
        </button>
      </div>
    );
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        title={disabled ? 'Нет незакоммиченных изменений для ревью' : 'Запустить ревью изменений агентом по REVIEW.md'}
        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 text-[12px] font-medium text-[var(--text-primary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
      >
        <ShieldCheck className="size-3.5 shrink-0 text-[var(--accent)]" />
        <span>Ревью агентом</span>
      </button>

      {open &&
        pos &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label="Запуск ревью агентом"
            style={{ right: pos.right, top: pos.top }}
            className="fixed z-40 w-[300px] rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3 text-[12px] text-[var(--text-primary)] shadow-2xl"
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-[13px] font-semibold">Ревью по REVIEW.md</span>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Закрыть"
                className="rounded p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="size-3.5" />
              </button>
            </div>

            <div className="mb-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-1.5">
              <div className="mb-1 text-[11px] text-[var(--text-muted)]">Провайдер и модель</div>
              <ProviderModelPopover
                agents={agents}
                selectedAgent={pickedAgent}
                selectedModel={pickedModel}
                selectedEffort={pickedEffort}
                isRunning={false}
                modelsByAgent={modelsByAgent}
                loadingModelsByAgent={loadingByAgent}
                modelErrorByAgent={errorsByAgent}
                onLoadModels={loadModels}
                onCommitSelection={(agent, model, effort) => {
                  setPickedAgent(agent);
                  setPickedModel(model);
                  if (effort !== undefined) setPickedEffort(effort);
                }}
                onChangeEffort={(effort, resolvedModel) => {
                  setPickedEffort(effort);
                  if (resolvedModel !== undefined) setPickedModel(resolvedModel);
                }}
              />
            </div>

            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="inline-flex h-7 items-center rounded-md px-2.5 text-[12px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  void onStart({
                    agentType: pickedAgent,
                    model: pickedModel,
                    effort: pickedEffort,
                  });
                }}
                className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 text-[12px] font-medium text-[var(--accent-fg)] transition-colors hover:bg-[var(--accent-hover)]"
              >
                <Play className="size-3 shrink-0" />
                <span>Запустить</span>
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

export function ReviewStatusBanner({
  reviewState,
  remoteFindings,
  onRetry,
  onOpenHelper,
}: {
  reviewState: WorktreeReviewState | null;
  remoteFindings?: DisplayReviewFinding[];
  onRetry?: () => void;
  onOpenHelper?: (helperSessionId: string) => void;
}) {
  const hasError = reviewState?.status === 'error' && Boolean(reviewState.error);
  const result = reviewState?.result ?? null;
  const findingsForCount = result ? result.findings : (remoteFindings ?? []);
  const counts = countReviewFindingsBySeverity(findingsForCount);
  const stale = result ? Boolean(reviewState?.stale) : Boolean(remoteFindings?.some((f) => f.stale));

  if (!hasError && !result && (!remoteFindings || remoteFindings.length === 0)) {
    return null;
  }

  return (
    <div className="shrink-0 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)] px-3 py-1.5 text-[12px]">
      {hasError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 text-[var(--sem-warn)]"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <AlertTriangle className="size-3.5 shrink-0" />
            <span className="min-w-0 break-words">{reviewState.error}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {reviewState.helperSessionId && onOpenHelper && (
              <button
                type="button"
                onClick={() => onOpenHelper(reviewState.helperSessionId!)}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <MessageSquare className="size-3" />
                <span>Подтред</span>
              </button>
            )}
            {onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex h-6 items-center gap-1 rounded-md bg-[var(--accent)] px-2 text-[11px] font-medium text-[var(--accent-fg)] transition-colors hover:bg-[var(--accent-hover)]"
              >
                <RotateCcw className="size-3" />
                <span>Повторить</span>
              </button>
            )}
          </div>
        </div>
      )}

      {(result || (remoteFindings && remoteFindings.length > 0)) && (
        <div className={`flex flex-wrap items-center justify-between gap-2 ${hasError ? 'mt-1.5 border-t border-[var(--border-hairline)] pt-1.5' : ''}`}>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {counts.total === 0 ? (
              <span className="inline-flex items-center gap-1 text-[var(--sem-add)]">
                <CheckCircle2 className="size-3.5 shrink-0" />
                <span>Замечаний нет</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-2 font-mono-code text-[11px] tabular">
                {counts.error > 0 && (
                  <span className="inline-flex items-center gap-1 text-[var(--sem-del)]">
                    <AlertCircle className="size-3" />
                    {counts.error}
                  </span>
                )}
                {counts.warning > 0 && (
                  <span className="inline-flex items-center gap-1 text-[var(--sem-warn)]">
                    <AlertTriangle className="size-3" />
                    {counts.warning}
                  </span>
                )}
                {counts.info > 0 && (
                  <span className="inline-flex items-center gap-1 text-[var(--text-secondary)]">
                    <Info className="size-3" />
                    {counts.info}
                  </span>
                )}
              </span>
            )}
            {stale && (
              <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[11px] text-[var(--sem-warn)]">
                Код изменился — ревью устарело
              </span>
            )}
            {result?.skippedFiles && result.skippedFiles.length > 0 && (
              <span
                className="truncate text-[11px] text-[var(--text-muted)]"
                title={`Не проверены: ${result.skippedFiles.join(', ')}`}
              >
                Не проверено файлов: {result.skippedFiles.length}
              </span>
            )}
          </div>

          {result?.helperSessionId && onOpenHelper && (
            <button
              type="button"
              onClick={() => onOpenHelper(result.helperSessionId)}
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <MessageSquare className="size-3" />
              <span>Сводка в подтреде</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
