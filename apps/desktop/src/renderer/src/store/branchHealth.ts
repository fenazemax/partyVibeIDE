import { useEffect } from 'react';
import { create } from 'zustand';
import type { WorktreeInfo } from '@partyvibe/shared';

export type BranchHealthInfo = Awaited<ReturnType<typeof window.partyvibe.branchHealth>>;
export type BranchHealthPreferences = { base?: string; autoFetch: boolean };

export interface BranchHealthEntry {
  preferences: BranchHealthPreferences;
  info: BranchHealthInfo | null;
  busy: boolean;
  lastFetch: { base: string; label: string; failed: boolean } | null;
}

const pendingTokens = new Map<string, symbol>();

export function branchHealthStorageKey(worktreeId: string): string {
  return `partyvibe:branchHealth:${worktreeId}`;
}

export function loadBranchHealthPreferences(storageKey: string): BranchHealthPreferences {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (typeof saved?.base === 'string' && saved.base) {
      return { base: saved.base, autoFetch: saved.autoFetch === true };
    }
  } catch {
    // Storage can be disabled. In particular, never infer consent to fetch.
  }
  return { autoFetch: false };
}

function createInitialEntry(worktreeId: string): BranchHealthEntry {
  return {
    preferences: loadBranchHealthPreferences(branchHealthStorageKey(worktreeId)),
    info: null,
    busy: true,
    lastFetch: null,
  };
}

interface BranchHealthStore {
  byWorktreeId: Record<string, BranchHealthEntry>;
  ensureEntry: (worktreeId: string) => BranchHealthEntry;
  configure: (worktreeId: string, next: BranchHealthPreferences) => void;
  refresh: (worktreeId: string, cwd: string, fetchBase?: string) => Promise<void>;
}

export const useBranchHealthStore = create<BranchHealthStore>((set, get) => ({
  byWorktreeId: {},
  ensureEntry: (worktreeId) => {
    const existing = get().byWorktreeId[worktreeId];
    if (existing) return existing;
    const entry = createInitialEntry(worktreeId);
    set((s) => ({
      byWorktreeId: s.byWorktreeId[worktreeId]
        ? s.byWorktreeId
        : { ...s.byWorktreeId, [worktreeId]: entry },
    }));
    return entry;
  },
  configure: (worktreeId, next) => {
    const storageKey = branchHealthStorageKey(worktreeId);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // Keep the selection for this session.
    }
    set((s) => {
      const prev = s.byWorktreeId[worktreeId] ?? createInitialEntry(worktreeId);
      const baseChanged = next.base !== prev.preferences.base;
      if (baseChanged) {
        pendingTokens.delete(worktreeId);
      }
      return {
        byWorktreeId: {
          ...s.byWorktreeId,
          [worktreeId]: {
            ...prev,
            preferences: next,
            info: baseChanged ? null : prev.info,
            lastFetch: baseChanged ? null : prev.lastFetch,
          },
        },
      };
    });
  },
  refresh: async (worktreeId, cwd, fetchBase) => {
    if (pendingTokens.has(worktreeId)) return;
    const entry = get().ensureEntry(worktreeId);
    const request = Symbol();
    pendingTokens.set(worktreeId, request);
    set((s) => ({
      byWorktreeId: {
        ...s.byWorktreeId,
        [worktreeId]: {
          ...(s.byWorktreeId[worktreeId] ?? entry),
          busy: true,
        },
      },
    }));
    try {
      const currentBase = get().byWorktreeId[worktreeId]?.preferences.base;
      // Always pin a network request to the concrete ref the user opted into.
      const next = await window.partyvibe.branchHealth(
        cwd,
        fetchBase ?? currentBase,
        fetchBase !== undefined,
      );
      if (pendingTokens.get(worktreeId) !== request) return;
      let nextLastFetch = get().byWorktreeId[worktreeId]?.lastFetch ?? null;
      if (fetchBase) {
        const failed = next.fetch !== 'ok';
        const time = new Date().toLocaleTimeString('ru-RU', {
          hour: '2-digit',
          minute: '2-digit',
        });
        nextLastFetch = {
          base: fetchBase,
          failed,
          label: failed ? 'Ошибка fetch' : `fetch ${time}`,
        };
      }
      set((s) => ({
        byWorktreeId: {
          ...s.byWorktreeId,
          [worktreeId]: {
            ...(s.byWorktreeId[worktreeId] ?? entry),
            info: next,
            busy: false,
            lastFetch: nextLastFetch,
          },
        },
      }));
    } catch {
      if (pendingTokens.get(worktreeId) === request) {
        set((s) => ({
          byWorktreeId: {
            ...s.byWorktreeId,
            [worktreeId]: {
              ...(s.byWorktreeId[worktreeId] ?? entry),
              info: null,
              busy: false,
            },
          },
        }));
      }
    } finally {
      if (pendingTokens.get(worktreeId) === request) {
        pendingTokens.delete(worktreeId);
      }
    }
  },
}));

/**
 * Keeps branch health polling active for the currently active local worktree
 * so both the Diff panel and the compact behind badge under chat stay in sync.
 */
export function useBranchHealthSync(worktree: WorktreeInfo | null) {
  const worktreeId = worktree?.id ?? null;
  const cwd = worktree?.path ?? null;
  const entry = useBranchHealthStore((s) => (worktreeId ? s.byWorktreeId[worktreeId] : undefined));
  const base = entry?.preferences.base;
  const autoFetch = entry?.preferences.autoFetch ?? false;

  useEffect(() => {
    if (!worktreeId || !cwd) return;
    const store = useBranchHealthStore.getState();
    store.ensureEntry(worktreeId);
    void store.refresh(worktreeId, cwd);
    let minutes = 0;
    const timer = window.setInterval(() => {
      minutes++;
      const latest = useBranchHealthStore.getState().byWorktreeId[worktreeId];
      const latestBase = latest?.preferences.base;
      const latestAutoFetch = latest?.preferences.autoFetch ?? false;
      void useBranchHealthStore
        .getState()
        .refresh(
          worktreeId,
          cwd,
          latestAutoFetch && minutes % 5 === 0 ? latestBase : undefined,
        );
    }, 60_000);
    return () => {
      window.clearInterval(timer);
      pendingTokens.delete(worktreeId);
    };
  }, [worktreeId, cwd, base, autoFetch]);
}
