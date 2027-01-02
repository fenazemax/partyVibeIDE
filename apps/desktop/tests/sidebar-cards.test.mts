import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  loadSidebarCards,
  saveSidebarCards,
  SIDEBAR_CARDS_STORAGE_KEY,
  spaceBodyClass,
  spaceContainerClass,
  spaceHeaderButtonClass,
  spaceHeaderClass,
  spaceListClass,
  worktreeContainerClass,
  worktreeHeaderClass,
  worktreeListClass,
  worktreeSessionCreatorClass,
  worktreeSessionsTreeClass,
  type SidebarCardsStorage,
} from '../src/renderer/src/utils/sidebarCards.ts';
import { flatListRow } from '../src/renderer/src/utils/flatControls.ts';

function memoryStorage(initial?: string): SidebarCardsStorage & { value: string | null } {
  const store: SidebarCardsStorage & { value: string | null } = {
    value: initial ?? null,
    getItem(key: string) {
      return key === SIDEBAR_CARDS_STORAGE_KEY ? store.value : null;
    },
    setItem(key: string, value: string) {
      if (key === SIDEBAR_CARDS_STORAGE_KEY) store.value = value;
    },
  };
  return store;
}

test('sidebarCards defaults to false and tolerates corrupt or unavailable storage', () => {
  assert.equal(loadSidebarCards(undefined), false);
  assert.equal(loadSidebarCards(memoryStorage()), false);
  assert.equal(loadSidebarCards(memoryStorage('0')), false);
  assert.equal(loadSidebarCards(memoryStorage('false')), false);
  assert.equal(loadSidebarCards(memoryStorage('garbage')), false);
  assert.equal(loadSidebarCards(memoryStorage('1')), true);
  assert.equal(loadSidebarCards(memoryStorage('true')), true);

  const throwingStorage: SidebarCardsStorage = {
    getItem() {
      throw new Error('storage blocked');
    },
    setItem() {
      throw new Error('storage blocked');
    },
  };
  assert.equal(loadSidebarCards(throwingStorage), false);
  assert.doesNotThrow(() => saveSidebarCards(true, throwingStorage));
});

test('saveSidebarCards persists setting across restarts', () => {
  const storage = memoryStorage();
  assert.equal(loadSidebarCards(storage), false);

  saveSidebarCards(true, storage);
  assert.equal(storage.value, '1');
  assert.equal(loadSidebarCards(storage), true);

  saveSidebarCards(false, storage);
  assert.equal(storage.value, '0');
  assert.equal(loadSidebarCards(storage), false);
});

test('when sidebarCards is false, classes remain strictly flat without cards-enabled', () => {
  assert.equal(worktreeListClass(false), 'space-y-1.5');
  assert.equal(worktreeContainerClass(false, false), 'space-y-0.5');
  assert.equal(worktreeContainerClass(false, true), 'space-y-0.5');
  assert.equal(
    worktreeHeaderClass(false, false),
    `group flex cursor-pointer items-start justify-between gap-1.5 px-2 py-1.5 ${flatListRow(false)}`,
  );
  assert.equal(
    worktreeHeaderClass(false, true),
    `group flex cursor-pointer items-start justify-between gap-1.5 px-2 py-1.5 ${flatListRow(true)}`,
  );
  assert.equal(worktreeSessionCreatorClass(false), 'flex items-center gap-1 pl-4 pr-1 py-1');
  assert.equal(worktreeSessionsTreeClass(false), 'space-y-0.5 pl-3');

  assert.equal(spaceListClass(false), 'space-y-3');
  assert.equal(spaceContainerClass(false, false), 'space-y-1.5');
  assert.equal(spaceContainerClass(false, true), 'space-y-1.5');
  assert.equal(spaceHeaderClass(false), 'relative flex items-center justify-between gap-1');
  assert.equal(
    spaceHeaderButtonClass(false, false),
    `flex min-w-0 flex-1 items-center gap-2 px-1.5 py-1 text-left ${flatListRow(false)}`,
  );
  assert.equal(
    spaceHeaderButtonClass(false, true),
    `flex min-w-0 flex-1 items-center gap-2 px-1.5 py-1 text-left ${flatListRow(true)}`,
  );
  assert.equal(spaceBodyClass(false), 'space-y-2.5 pl-1 pt-1');

  const flatClasses = [
    worktreeListClass(false),
    worktreeContainerClass(false, false),
    worktreeContainerClass(false, true),
    spaceListClass(false),
    spaceContainerClass(false, false),
    spaceContainerClass(false, true),
  ];
  for (const cls of flatClasses) {
    assert.equal(cls.includes('cards-enabled'), false);
    assert.equal(cls.includes('rounded-lg'), false);
  }
});

test('when sidebarCards is true, worktree and space containers get cards-enabled and theme-token card styles', () => {
  assert.ok(worktreeListClass(true).includes('cards-enabled'));
  assert.ok(spaceListClass(true).includes('cards-enabled'));

  const wtInactive = worktreeContainerClass(true, false);
  const wtActive = worktreeContainerClass(true, true);
  assert.ok(wtInactive.includes('cards-enabled'));
  assert.ok(wtInactive.includes('rounded-lg'));
  assert.ok(wtInactive.includes('border-[var(--border-hairline)]'));
  assert.ok(wtInactive.includes('bg-[var(--bg-canvas)]/50'));
  assert.ok(wtActive.includes('cards-enabled'));
  assert.ok(wtActive.includes('border-[var(--border-strong)]'));
  assert.ok(wtActive.includes('bg-[var(--bg-elevated)]/70'));

  const spInactive = spaceContainerClass(true, false);
  const spActive = spaceContainerClass(true, true);
  assert.ok(spInactive.includes('cards-enabled'));
  assert.ok(spInactive.includes('rounded-lg'));
  assert.ok(spInactive.includes('border-[var(--border-hairline)]'));
  assert.ok(spInactive.includes('bg-[var(--bg-canvas)]/40'));
  assert.ok(spActive.includes('cards-enabled'));
  assert.ok(spActive.includes('border-[var(--accent)]/40'));
  assert.ok(spActive.includes('bg-[var(--bg-canvas)]/80'));

  assert.ok(spaceHeaderClass(true).includes('px-2.5 py-2'));
  assert.ok(spaceBodyClass(true).includes('border-t border-[var(--border-hairline)]'));
  assert.ok(worktreeSessionCreatorClass(true).includes('border-t border-[var(--border-hairline)]'));
  assert.ok(worktreeSessionsTreeClass(true).includes('border-t border-[var(--border-hairline)]'));

  const allCardClasses = [
    wtInactive,
    wtActive,
    spInactive,
    spActive,
    worktreeHeaderClass(true, true),
    spaceHeaderClass(true),
    spaceHeaderButtonClass(true, true),
    spaceBodyClass(true),
  ];
  for (const cls of allCardClasses) {
    assert.equal(cls.includes('transition-all'), false);
    assert.doesNotMatch(cls, /#[0-9a-fA-F]{3,8}/);
  }
});

test('adeStore initializes sidebarCards to false and persists immediate updates', async () => {
  const storage = new Map<string, string>();
  (globalThis as unknown as Record<string, unknown>).localStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
  };

  try {
    const { useAdeStore } = await import('../src/renderer/src/store/adeStore.ts');
    assert.equal(useAdeStore.getState().sidebarCards, false);

    useAdeStore.getState().setSidebarCards(true);
    assert.equal(useAdeStore.getState().sidebarCards, true);
    assert.equal(storage.get(SIDEBAR_CARDS_STORAGE_KEY), '1');

    useAdeStore.getState().setSidebarCards(false);
    assert.equal(useAdeStore.getState().sidebarCards, false);
    assert.equal(storage.get(SIDEBAR_CARDS_STORAGE_KEY), '0');
  } finally {
    delete (globalThis as unknown as Record<string, unknown>).localStorage;
  }
});
