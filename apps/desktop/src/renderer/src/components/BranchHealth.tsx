import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight, RefreshCw } from 'lucide-react';
import type { WorktreeInfo } from '@partyvibe/shared';

type Health = Awaited<ReturnType<typeof window.partyvibe.branchHealth>>;
type Preferences = { base?: string; autoFetch: boolean };

function loadPreferences(key: string): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (typeof saved?.base === 'string' && saved.base) {
      return { base: saved.base, autoFetch: saved.autoFetch === true };
    }
  } catch {
    // Storage can be disabled. In particular, never infer consent to fetch.
  }
  return { autoFetch: false };
}

function summary(info: Health): string {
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
  return <WorktreeHealth key={worktree.id} cwd={worktree.path} storageKey={`partyvibe:branchHealth:${worktree.id}`} />;
}

function WorktreeHealth({ cwd, storageKey }: { cwd: string; storageKey: string }) {
  const [{ base, autoFetch }, setPreferences] = useState(() => loadPreferences(storageKey));
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<Health | null>(null);
  const [busy, setBusy] = useState(true);
  const [lastFetch, setLastFetch] = useState<{ base: string; label: string; failed: boolean } | null>(null);
  const pending = useRef<symbol | null>(null);

  function configure(next: Preferences) {
    if (next.base !== base) {
      setInfo(null);
      setLastFetch(null);
    }
    setPreferences(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // Keep the selection for this session.
    }
  }

  const refresh = useCallback(async (fetchBase?: string) => {
    if (pending.current) return;
    const request = Symbol();
    pending.current = request;
    setBusy(true);
    try {
      // Always pin a network request to the concrete ref the user opted into.
      const next = await window.partyvibe.branchHealth(cwd, fetchBase ?? base, fetchBase !== undefined);
      if (pending.current !== request) return;
      setInfo(next);
      if (fetchBase) {
        const failed = next.fetch !== 'ok';
        const time = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
        setLastFetch({ base: fetchBase, failed, label: failed ? 'Ошибка fetch' : `fetch ${time}` });
      }
    } catch {
      if (pending.current === request) setInfo(null);
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setBusy(false);
      }
    }
  }, [cwd, base]);

  useEffect(() => {
    void refresh();
    let minutes = 0;
    const timer = window.setInterval(() => {
      minutes++;
      void refresh(autoFetch && minutes % 5 === 0 ? base : undefined);
    }, 60_000);
    return () => {
      window.clearInterval(timer);
      pending.current = null;
    };
  }, [refresh, autoFetch, base]);

  const label = info ? summary(info) : busy ? 'Проверка Git…' : 'Статус Git недоступен';
  const fetched = lastFetch?.base === info?.base ? lastFetch : null;
  const canFetch = !!(info?.base && info.remote);
  const behind = !!info?.behind;

  return (
    <div className="min-w-0 shrink-0 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)] px-4 py-1 text-[12px] text-[var(--text-secondary)]">
      <div className="flex min-w-0 items-center gap-2">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left hover:text-[var(--text-primary)]">
          <ChevronRight className={`h-3.5 w-3.5 shrink-0 ${open ? 'rotate-90' : ''}`} />
          <span className={`max-w-full truncate tabular ${behind ? 'font-medium text-[var(--sem-warn)]' : ''}`}>{label}</span>
          {info?.dirty && <span title="Есть незакоммиченные изменения" className="text-[var(--sem-warn)]">●</span>}
          <span className="min-w-0 flex-1 truncate font-mono-code" title={info?.base ?? undefined}>{info?.base}</span>
        </button>
        {info?.base && (
          <span className={`truncate ${fetched?.failed ? 'text-[var(--sem-warn)]' : 'text-[var(--text-muted)]'}`}>
            {fetched?.label ?? 'Локально'}
          </span>
        )}
        <button type="button" title="Обновить локальный статус без сети" aria-label="Обновить локальный статус"
          disabled={busy} onClick={() => void refresh()}
          className="shrink-0 rounded p-1 hover:bg-[var(--bg-hover)]">
          <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
        </button>
      </div>
      {open && (
        <div className="space-y-1.5 py-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <select aria-label="Базовая ветка" value={base ?? ''} disabled={busy}
              onChange={(e) => configure({ base: e.target.value || undefined, autoFetch: false })}
              className="min-w-0 max-w-full grow basis-40 truncate rounded border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-1 font-mono-code text-[var(--text-primary)]">
              <option value="">База: автоматически</option>
              {base && !info?.bases.includes(base) && <option value={base} disabled>База недоступна</option>}
              {info?.bases.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
            <button type="button" disabled={busy || !canFetch} onClick={() => info?.base && void refresh(info.base)}
              title="Обновить данные о базовой ветке без изменения рабочих файлов"
              className="rounded border border-[var(--border-strong)] px-2 py-1 hover:bg-[var(--bg-hover)] disabled:opacity-40">
              git fetch
            </button>
            <label className="inline-flex items-center gap-1.5">
              <input type="checkbox" checked={autoFetch} disabled={busy || (!autoFetch && !canFetch)}
                onChange={(e) => configure({ base: base ?? info?.base ?? undefined, autoFetch: e.target.checked })}
                className="accent-[var(--accent)]" />
              Fetch каждые 5 мин
            </label>
          </div>
          {info && info.dirty !== null && (
            <p className="[overflow-wrap:anywhere]">
              {info.branch ?? 'HEAD (без ветки)'} · {info.dirty ? 'Есть незакоммиченные изменения' : 'Рабочая копия чистая'}.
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
