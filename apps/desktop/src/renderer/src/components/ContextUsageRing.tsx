import { useEffect, useRef, useState } from 'react';
import { Minimize2 } from 'lucide-react';
import {
  formatTokenCount,
  resolveKnownModelContextWindow,
  type AgentEvent,
  type AgentType,
} from '@partyvibe/shared';

export type ContextUsageEvent = Extract<AgentEvent, { type: 'context_usage' }>;

export interface ContextRingMetrics {
  usedTokens: number;
  contextWindow?: number;
  percent: number;
  level: 'normal' | 'warning' | 'critical';
  inputTokens?: number;
  outputTokens?: number;
  cacheTokens?: number;
  reasoningTokens?: number;
  hasLiveData: boolean;
}

export function deriveLatestContextUsage(events: AgentEvent[]): ContextUsageEvent | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (ev && ev.type === 'context_usage') return ev;
  }
  return null;
}

export function computeContextRingMetrics(opts: {
  usage: ContextUsageEvent | null;
  agentType: AgentType;
  model?: string;
  catalogContextWindow?: number;
}): ContextRingMetrics | null {
  const { usage, agentType, model, catalogContextWindow } = opts;

  // Hide indicator for providers that do not emit token usage (e.g. plain-text Kimi or raw PTY)
  if (!usage && (agentType === 'kimi' || agentType === 'pty')) {
    return null;
  }

  const contextWindow =
    usage?.contextWindow ??
    (catalogContextWindow && catalogContextWindow > 0 ? catalogContextWindow : undefined) ??
    resolveKnownModelContextWindow(usage?.model ?? model, agentType);

  if (!usage && !contextWindow) {
    return null;
  }

  const usedTokens = usage?.usedTokens ?? 0;
  const percent =
    contextWindow && contextWindow > 0
      ? Math.min(100, Math.round((usedTokens / contextWindow) * 100))
      : 0;
  const level: ContextRingMetrics['level'] =
    percent >= 90 ? 'critical' : percent >= 70 ? 'warning' : 'normal';
  const cacheTotal = (usage?.cacheReadTokens ?? 0) + (usage?.cacheWriteTokens ?? 0);

  return {
    usedTokens,
    ...(contextWindow ? { contextWindow } : {}),
    percent,
    level,
    ...(usage?.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
    ...(usage?.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
    ...(cacheTotal > 0 ? { cacheTokens: cacheTotal } : {}),
    ...(usage?.reasoningTokens !== undefined && usage.reasoningTokens > 0
      ? { reasoningTokens: usage.reasoningTokens }
      : {}),
    hasLiveData: Boolean(usage),
  };
}

interface ContextUsageRingProps {
  events: AgentEvent[];
  agentType: AgentType;
  model?: string;
  catalogContextWindow?: number;
  disabled?: boolean;
  onCompact?: () => void;
}

export function ContextUsageRing({
  events,
  agentType,
  model,
  catalogContextWindow,
  disabled,
  onCompact,
}: ContextUsageRingProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const usage = deriveLatestContextUsage(events);
  const metrics = computeContextRingMetrics({
    usage,
    agentType,
    model,
    catalogContextWindow,
  });

  if (!metrics) return null;

  const size = 18;
  const strokeWidth = 2.2;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - metrics.percent / 100);

  const strokeColor =
    metrics.level === 'critical'
      ? 'var(--sem-del)'
      : metrics.level === 'warning'
        ? 'var(--sem-warn)'
        : 'var(--accent)';

  const textColorClass =
    metrics.level === 'critical'
      ? 'text-[var(--sem-del)]'
      : metrics.level === 'warning'
        ? 'text-[var(--sem-warn)]'
        : 'text-[var(--text-primary)]';

  const barBgClass =
    metrics.level === 'critical'
      ? 'bg-[var(--sem-del)]'
      : metrics.level === 'warning'
        ? 'bg-[var(--sem-warn)]'
        : 'bg-[var(--accent)]';

  const summaryText = metrics.contextWindow
    ? `${formatTokenCount(metrics.usedTokens)} / ${formatTokenCount(metrics.contextWindow)} токенов (${metrics.percent}%)`
    : `${formatTokenCount(metrics.usedTokens)} токенов`;

  const breakdownParts: string[] = [];
  if (metrics.inputTokens !== undefined) {
    breakdownParts.push(`Input ${formatTokenCount(metrics.inputTokens)}`);
  }
  if (metrics.cacheTokens !== undefined) {
    breakdownParts.push(`Cache ${formatTokenCount(metrics.cacheTokens)}`);
  }
  if (metrics.outputTokens !== undefined) {
    breakdownParts.push(`Output ${formatTokenCount(metrics.outputTokens)}`);
  }
  if (metrics.reasoningTokens !== undefined) {
    breakdownParts.push(`Reasoning ${formatTokenCount(metrics.reasoningTokens)}`);
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={`Заполнение контекста модели: ${summaryText}`}
        aria-expanded={open}
        title={`Контекст: ${summaryText}`}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
      >
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="-rotate-90"
          aria-hidden="true"
        >
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeOpacity={0.22}
            strokeWidth={strokeWidth}
          />
          {metrics.percent > 0 && (
            <circle
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke={strokeColor}
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              style={{ transition: 'stroke-dashoffset 220ms ease, stroke 220ms ease' }}
            />
          )}
        </svg>
      </button>

      {open && (
        <div className="absolute right-0 bottom-full z-50 mb-2 w-64 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-rail)] p-3 text-[12px] shadow-2xl">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-[var(--text-primary)]">Контекст модели</span>
            <span className={`tabular font-semibold ${textColorClass}`}>
              {metrics.contextWindow ? `${metrics.percent}%` : formatTokenCount(metrics.usedTokens)}
            </span>
          </div>

          {metrics.contextWindow && (
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
              <div
                className={`h-full rounded-full transition-[width,background-color] duration-200 ${barBgClass}`}
                style={{ width: `${Math.max(metrics.percent > 0 ? 2 : 0, metrics.percent)}%` }}
              />
            </div>
          )}

          <div className="mt-2 tabular text-[12px] text-[var(--text-secondary)]">
            {metrics.contextWindow
              ? `${formatTokenCount(metrics.usedTokens)} / ${formatTokenCount(metrics.contextWindow)} токенов`
              : `${formatTokenCount(metrics.usedTokens)} токенов использовано`}
          </div>

          {breakdownParts.length > 0 && (
            <div className="mt-1.5 text-[11px] tabular text-[var(--text-muted)]">
              {breakdownParts.join(' · ')}
            </div>
          )}

          {onCompact && (
            <div className="mt-2.5 border-t border-[var(--border-hairline)] pt-2">
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  setOpen(false);
                  onCompact();
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Minimize2 className="h-3.5 w-3.5" />
                <span>Скомпактизировать (/compact)</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
