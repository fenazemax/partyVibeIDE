import { FLAT_FOCUS_RING, flatListRow } from './flatControls';

export const SIDEBAR_CARDS_STORAGE_KEY = 'partyvibe:sidebarCards:v1';

export interface SidebarCardsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): SidebarCardsStorage | undefined {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : undefined;
  } catch {
    return undefined;
  }
}

export function loadSidebarCards(storage: SidebarCardsStorage | undefined = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(SIDEBAR_CARDS_STORAGE_KEY);
    return raw === '1' || raw === 'true';
  } catch {
    return false;
  }
}

export function saveSidebarCards(
  enabled: boolean,
  storage: SidebarCardsStorage | undefined = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(SIDEBAR_CARDS_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Keep the setting for this session when storage is unavailable.
  }
}

export function worktreeListClass(cardsEnabled: boolean): string {
  return cardsEnabled ? 'cards-enabled space-y-2' : 'space-y-1.5';
}

export function worktreeContainerClass(cardsEnabled: boolean, isActive: boolean): string {
  if (!cardsEnabled) return 'space-y-0.5';
  return `cards-enabled rounded-lg border transition-colors duration-150 ${
    isActive
      ? 'border-[var(--border-strong)] bg-[var(--bg-elevated)]/70'
      : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]/50 hover:border-[var(--border-strong)]'
  }`;
}

export function worktreeHeaderClass(cardsEnabled: boolean, isActive: boolean): string {
  if (!cardsEnabled) {
    return `group flex cursor-pointer items-start justify-between gap-1.5 px-2 py-1.5 ${flatListRow(isActive)}`;
  }
  return 'group flex cursor-pointer items-start justify-between gap-1.5 px-2.5 py-2';
}

export function worktreeSessionCreatorClass(cardsEnabled: boolean): string {
  return cardsEnabled
    ? 'flex items-center gap-1 border-t border-[var(--border-hairline)] px-2 py-1.5'
    : 'flex items-center gap-1 pl-4 pr-1 py-1';
}

export function worktreeSessionsTreeClass(cardsEnabled: boolean): string {
  return cardsEnabled
    ? 'space-y-0.5 border-t border-[var(--border-hairline)] px-1.5 py-1.5'
    : 'space-y-0.5 pl-3';
}

export function spaceListClass(cardsEnabled: boolean): string {
  return cardsEnabled ? 'cards-enabled space-y-2' : 'space-y-3';
}

export function spaceContainerClass(cardsEnabled: boolean, isActiveSpace: boolean): string {
  if (!cardsEnabled) return 'space-y-1.5';
  return `cards-enabled rounded-lg border transition-colors duration-150 ${
    isActiveSpace
      ? 'border-[var(--accent)]/40 bg-[var(--bg-canvas)]/80'
      : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]/40'
  }`;
}

export function spaceHeaderClass(cardsEnabled: boolean): string {
  return cardsEnabled
    ? 'relative flex items-center justify-between gap-1 px-2.5 py-2'
    : 'relative flex items-center justify-between gap-1';
}

export function spaceHeaderButtonClass(cardsEnabled: boolean, isActiveSpace: boolean): string {
  if (!cardsEnabled) {
    return `flex min-w-0 flex-1 items-center gap-2 px-1.5 py-1 text-left ${flatListRow(isActiveSpace)}`;
  }
  return `flex min-w-0 flex-1 items-center gap-2 rounded-md text-left ${FLAT_FOCUS_RING}`;
}

export function spaceBodyClass(cardsEnabled: boolean): string {
  return cardsEnabled
    ? 'space-y-2.5 border-t border-[var(--border-hairline)] px-2.5 py-2.5'
    : 'space-y-2.5 pl-1 pt-1';
}
