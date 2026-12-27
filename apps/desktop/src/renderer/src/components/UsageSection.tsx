import { RefreshCw } from 'lucide-react';
import type { AgentUsageSummary } from '@partyvibe/shared';
import { useAdeStore } from '../store/adeStore';

export function getMaxUsagePercent(agentUsage: AgentUsageSummary[]): number | null {
  let max: number | null = null;
  for (const u of agentUsage) {
    for (const pct of [u.limitPercent, u.secondaryPercent, u.tertiaryPercent]) {
      if (typeof pct === 'number' && Number.isFinite(pct)) {
        max = max === null ? pct : Math.max(max, pct);
      }
    }
  }
  return max === null ? null : Math.round(max);
}

export function UsageSection() {
  const { agentUsage, refreshAgents } = useAdeStore();

  const visibleUsage = agentUsage.filter(
    (u) =>
      u.available ||
      u.type === 'opencode' ||
      u.limitPercent !== null ||
      u.secondaryPercent !== null ||
      u.tertiaryPercent !== null,
  );

  const getBarColor = (pct: number) =>
    pct >= 80
      ? 'var(--sem-del)'
      : pct >= 50
        ? 'var(--accent)'
        : 'var(--sem-add)';

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="text-[12px] text-[var(--text-muted)]">Квоты локальных агентов</span>
        <button
          type="button"
          onClick={() => void refreshAgents()}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11.5px] text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          title="Обновить usage"
        >
          <RefreshCw className="h-3 w-3" />
          <span>Обновить</span>
        </button>
      </div>

      <div className="max-h-72 space-y-2.5 overflow-y-auto pr-1">
        {visibleUsage.map((u) => {
          const hasRateLimits =
            u.limitPercent !== null ||
            (u.secondaryPercent !== null && u.secondaryPercent !== undefined) ||
            (u.tertiaryPercent !== null && u.tertiaryPercent !== undefined);

          return (
            <div key={u.type} className="space-y-1.5" title={u.detail}>
              <div className="flex items-baseline justify-between gap-2 text-[13px]">
                <span className="truncate font-medium text-[var(--text-primary)]">
                  {u.label}
                </span>
                {u.resetLabel ? (
                  <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                    Сброс {u.resetLabel}
                  </span>
                ) : u.type === 'opencode' ? (
                  u.accountSource === 'cookie' ? (
                    <button
                      type="button"
                      onClick={() =>
                        void window.partyvibe
                          .openCodeDisconnect()
                          .then(() => refreshAgents())
                      }
                      className="shrink-0 text-[11px] text-[var(--text-muted)] hover:text-[var(--sem-del)]"
                      title="Отключить аккаунт OpenCode Go"
                    >
                      Выйти
                    </button>
                  ) : u.connectedAccount && hasRateLimits ? (
                    <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                      {u.accountSource === 'env' ? 'ENV' : 'CLI'}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        void window.partyvibe
                          .openCodeLogin()
                          .then(() => refreshAgents())
                      }
                      className="shrink-0 text-[11px] font-medium text-[var(--accent)] hover:underline"
                    >
                      Квота Go
                    </button>
                  )
                ) : (
                  <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                    {hasRateLimits ? '' : 'CLI'}
                  </span>
                )}
              </div>

              {hasRateLimits ? (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px]">
                  {u.limitPercent !== null && (
                    <div className="flex min-w-[78px] flex-1 items-center gap-1.5">
                      <span className="text-[11px] text-[var(--text-muted)]">5h</span>
                      <div className="h-[4px] flex-1 overflow-hidden rounded-full bg-[var(--bg-canvas)]">
                        <div
                          className="h-full rounded-full transition-[width] duration-300"
                          style={{
                            width: `${u.limitPercent}%`,
                            backgroundColor: getBarColor(u.limitPercent),
                          }}
                        />
                      </div>
                      <span className="tabular font-mono-code text-[11px] text-[var(--text-primary)]">
                        {u.limitPercent}%
                      </span>
                    </div>
                  )}
                  {u.secondaryPercent !== null && u.secondaryPercent !== undefined && (
                    <div className="flex min-w-[82px] flex-1 items-center gap-1.5">
                      <span className="text-[11px] text-[var(--text-muted)]">нед.</span>
                      <div className="h-[4px] flex-1 overflow-hidden rounded-full bg-[var(--bg-canvas)]">
                        <div
                          className="h-full rounded-full transition-[width] duration-300"
                          style={{
                            width: `${u.secondaryPercent}%`,
                            backgroundColor: getBarColor(u.secondaryPercent),
                          }}
                        />
                      </div>
                      <span className="tabular font-mono-code text-[11px] text-[var(--text-primary)]">
                        {u.secondaryPercent}%
                      </span>
                    </div>
                  )}
                  {u.tertiaryPercent !== null && u.tertiaryPercent !== undefined && (
                    <div className="flex min-w-[82px] flex-1 items-center gap-1.5">
                      <span className="text-[11px] text-[var(--text-muted)]">30d</span>
                      <div className="h-[4px] flex-1 overflow-hidden rounded-full bg-[var(--bg-canvas)]">
                        <div
                          className="h-full rounded-full transition-[width] duration-300"
                          style={{
                            width: `${u.tertiaryPercent}%`,
                            backgroundColor: getBarColor(u.tertiaryPercent),
                          }}
                        />
                      </div>
                      <span className="tabular font-mono-code text-[11px] text-[var(--text-primary)]">
                        {u.tertiaryPercent}%
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-[12px] text-[var(--text-muted)]">
                  {u.type === 'opencode' && !u.connectedAccount
                    ? u.available ? 'Локальные модели · Go не обязателен' : 'Установи OpenCode v2'
                    : u.detail || 'Квота % недоступна'}
                </div>
              )}
            </div>
          );
        })}
        {agentUsage.filter((u) => u.available || u.weekTokens > 0).length === 0 && (
          <div className="text-[12px] text-[var(--text-muted)]">
            Локальные CLI-агенты пока не найдены.
          </div>
        )}
      </div>
    </div>
  );
}
