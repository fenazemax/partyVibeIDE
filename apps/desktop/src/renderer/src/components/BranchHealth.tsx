import { useEffect, useState } from 'react';
import { ChevronRight, RefreshCw } from 'lucide-react';
import type { WorktreeInfo } from '@partyvibe/shared';
import {
  useBranchHealthStore,
  type BranchHealthInfo,
} from '../store/branchHealth';

function summary(info: BranchHealthInfo): string {
  switch (info.status) {
    case 'unavailable': return 'Статус Git недоступен';
    case 'unborn': return 'Нет коммитов';
    case 'no-base': return info.bases.length ? 'Выберите базу' : 'Нет удалённых веток';
    case 'invalid-base': return 'Выбранная база недоступна';
    case 'up-to-date': return 'Совпадает с базой';
    case 'ahead': return `Впереди на ${info.ahead}`;
    case 'behind': return `Отстаёт на ${info.behind}`;
    case 'diverged': return `Отстаёт на ${info.behind} · ↑${info.ahead}`;
  }
}

export function BranchHealth({ worktree }: { worktree: WorktreeInfo }) {
  return <WorktreeHealth key={worktree.id} worktreeId={worktree.id} cwd={worktree.path} />;
}

function WorktreeHealth({ worktreeId, cwd }: { worktreeId: string; cwd: string }) {
  const entry = useBranchHealthStore((s) => s.byWorktreeId[worktreeId]);
  const ensureEntry = useBranchHealthStore((s) => s.ensureEntry);
  const configure = useBranchHealthStore((s) => s.configure);
  const refresh = useBranchHealthStore((s) => s.refresh);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const existing = ensureEntry(worktreeId);
    if (!existing.info) {
      void refresh(worktreeId, cwd);
    }
  }, [worktreeId, cwd, ensureEntry, refresh]);

  const base = entry?.preferences.base;
  const autoFetch = entry?.preferences.autoFetch ?? false;
  const info = entry?.info ?? null;
  const busy = entry?.busy ?? true;
  const lastFetch = entry?.lastFetch ?? null;

  const label = info ? summary(info) : busy ? 'Проверка Git…' : 'Статус Git недоступен';
  const fetched = lastFetch?.base === info?.base ? lastFetch : null;
  const canFetch = !!(info?.base && info.remote);
  const behind = !!info?.behind;

  return (
    <div className="min-w-0 shrink-0 border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)]/55 px-3 py-1.5 text-[12px] text-[var(--text-secondary)]">
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left hover:text-[var(--text-primary)]"
        >
          <ChevronRight className={`h-3.5 w-3.5 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
          <span className={`max-w-full truncate tabular ${behind ? 'font-medium text-[var(--sem-warn)]' : ''}`}>
            {label}
          </span>
          {info?.dirty && (
            <span title="Есть незакоммиченные изменения" className="text-[var(--sem-warn)]">
              ●
            </span>
          )}
          <span className="min-w-0 flex-1 truncate font-mono-code text-[var(--text-muted)]" title={info?.base ?? undefined}>
            {info?.base}
          </span>
        </button>
        {info?.base && (
          <span className={`shrink-0 truncate text-[11.5px] ${fetched?.failed ? 'text-[var(--sem-warn)]' : 'text-[var(--text-muted)]'}`}>
            {fetched?.label ?? 'Локально'}
          </span>
        )}
        <button
          type="button"
          title="Обновить локальный статус без сети"
          aria-label="Обновить локальный статус"
          disabled={busy}
          onClick={() => void refresh(worktreeId, cwd)}
          className="shrink-0 rounded p-1 hover:bg-[var(--bg-hover)]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
        </button>
      </div>
      {open && (
        <div className="space-y-1.5 pt-2 pb-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <select
              aria-label="Базовая ветка"
              value={base ?? ''}
              disabled={busy}
              onChange={(e) => {
                const nextBase = e.target.value || undefined;
                configure(worktreeId, { base: nextBase, autoFetch: false });
                void refresh(worktreeId, cwd);
              }}
              className="min-w-0 max-w-full grow basis-36 truncate rounded border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-1 font-mono-code text-[var(--text-primary)]"
            >
              <option value="">База: автоматически</option>
              {base && !info?.bases.includes(base) && (
                <option value={base} disabled>
                  База недоступна
                </option>
              )}
              {info?.bases.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={busy || !canFetch}
              onClick={() => info?.base && void refresh(worktreeId, cwd, info.base)}
              title="Обновить данные о базовой ветке без изменения рабочих файлов"
              className="rounded border border-[var(--border-strong)] px-2 py-1 hover:bg-[var(--bg-hover)] disabled:opacity-40"
            >
              git fetch
            </button>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={autoFetch}
                disabled={busy || (!autoFetch && !canFetch)}
                onChange={(e) =>
                  configure(worktreeId, {
                    base: base ?? info?.base ?? undefined,
                    autoFetch: e.target.checked,
                  })
                }
                className="accent-[var(--accent)]"
              />
              Fetch каждые 5 мин
            </label>
          </div>
          {info && info.dirty !== null && (
            <p className="[overflow-wrap:anywhere]">
              {info.branch ?? 'HEAD (без ветки)'} ·{' '}
              {info.dirty ? 'Есть незакоммиченные изменения' : 'Рабочая копия чистая'}.
              {info.base && ' Сравнение с локальной копией базы.'}
            </p>
          )}
          {behind && (
            <p className="text-[var(--sem-warn)]">
              {info?.dirty && 'Сначала сохраните изменения. '}Перед PR или push обновите ветку вручную.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
