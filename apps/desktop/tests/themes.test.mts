import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  APP_THEMES,
  applyThemeToDocument,
  getThemeById,
  isAppThemeId,
  loadSavedThemeId,
  THEME_STORAGE_KEY,
} from '../src/renderer/src/themes.ts';

test('APP_THEMES includes default, nord, dracula, cursor-dark, and monochrome black themes', () => {
  const ids = APP_THEMES.map((t) => t.id);
  assert.deepEqual(ids, ['default', 'nord', 'dracula', 'cursor-dark', 'black']);
  for (const theme of APP_THEMES) {
    assert.match(theme.windowBg, /^#[0-9a-fA-F]{6}$/);
    assert.match(theme.titleBarSymbol, /^#[0-9a-fA-F]{6}$/);
    assert.equal(theme.swatches.length, 4);
    assert.ok(theme.terminal.background);
    assert.ok(theme.terminal.foreground);
  }
});

test('getThemeById and isAppThemeId validate theme IDs with safe default fallback', () => {
  assert.equal(isAppThemeId('nord'), true);
  assert.equal(isAppThemeId('dracula'), true);
  assert.equal(isAppThemeId('cursor-dark'), true);
  assert.equal(isAppThemeId('black'), true);
  assert.equal(isAppThemeId('unknown'), false);
  assert.equal(getThemeById('dracula').id, 'dracula');
  assert.equal(getThemeById('invalid').id, 'default');
  assert.equal(getThemeById(null).id, 'default');
});

test('applyThemeToDocument updates data-theme, persists to localStorage, and notifies window theme IPC', () => {
  const attrs = new Map<string, string>();
  const storage = new Map<string, string>();
  const ipcCalls: Array<{ themeId?: string; backgroundColor: string; symbolColor: string }> = [];

  (globalThis as unknown as Record<string, unknown>).document = {
    documentElement: {
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      removeAttribute: (k: string) => attrs.delete(k),
    },
  };
  (globalThis as unknown as Record<string, unknown>).localStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
  };
  (globalThis as unknown as Record<string, unknown>).window = {
    partyvibe: {
      setWindowTheme: async (opts: { themeId?: string; backgroundColor: string; symbolColor: string }) => {
        ipcCalls.push(opts);
        return { ok: true };
      },
    },
  };

  try {
    applyThemeToDocument('nord');
    assert.equal(attrs.get('data-theme'), 'nord');
    assert.equal(storage.get(THEME_STORAGE_KEY), 'nord');
    assert.equal(loadSavedThemeId(), 'nord');
    assert.deepEqual(ipcCalls[0], { themeId: 'nord', backgroundColor: '#2e3440', symbolColor: '#eceff4' });

    applyThemeToDocument('black');
    assert.equal(attrs.get('data-theme'), 'black');
    assert.deepEqual(ipcCalls[1], { themeId: 'black', backgroundColor: '#000000', symbolColor: '#f5f5f5' });

    applyThemeToDocument('default');
    assert.equal(attrs.has('data-theme'), false);
    assert.equal(loadSavedThemeId(), 'default');
    assert.deepEqual(ipcCalls[2], { themeId: 'default', backgroundColor: '#111210', symbolColor: '#f3f1ea' });
  } finally {
    delete (globalThis as unknown as Record<string, unknown>).document;
    delete (globalThis as unknown as Record<string, unknown>).localStorage;
    delete (globalThis as unknown as Record<string, unknown>).window;
  }
});
