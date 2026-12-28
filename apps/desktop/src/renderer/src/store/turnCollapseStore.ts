import { create } from 'zustand';

const STORAGE_KEY = 'partyvibe:chat-turn-collapse:v1';
const MAX_ENTRIES = 500;

function loadOverrides(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'boolean') result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}

function persistOverrides(overrides: Record<string, boolean>) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides));
  } catch {
    // Ignore storage quota or restricted-mode errors.
  }
}

function pruneOverrides(overrides: Record<string, boolean>): Record<string, boolean> {
  const keys = Object.keys(overrides);
  if (keys.length <= MAX_ENTRIES) return overrides;
  const trimmed: Record<string, boolean> = {};
  for (const key of keys.slice(keys.length - MAX_ENTRIES)) {
    trimmed[key] = overrides[key]!;
  }
  return trimmed;
}

interface TurnCollapseState {
  overrides: Record<string, boolean>;
  setExpanded: (key: string, value: boolean) => void;
}

export const useTurnCollapseStore = create<TurnCollapseState>((set) => ({
  overrides: typeof window !== 'undefined' ? loadOverrides() : {},
  setExpanded: (key, value) =>
    set((state) => {
      // Re-insert key at the end so recently interacted entries survive pruning.
      const next: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(state.overrides)) {
        if (k !== key) next[k] = v;
      }
      next[key] = value;
      const pruned = pruneOverrides(next);
      persistOverrides(pruned);
      return { overrides: pruned };
    }),
}));
