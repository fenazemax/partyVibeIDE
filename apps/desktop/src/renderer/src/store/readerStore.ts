import { create } from 'zustand';
import type { ReaderFileChangeEvent } from '../../../preload/reader';
import { isMarkdownFileName } from '../utils/markdown';
import { clampReaderRect, defaultReaderRect, type ReaderRect } from '../utils/readerGeometry';
import { formatUiError } from '../utils/errors';

export type ReaderTabMode = 'preview' | 'raw' | 'edit';

export interface ReaderTab {
  id: string;
  source: 'local' | 'remote';
  path: string;
  displayPath: string;
  name: string;
  isMarkdown: boolean;
  content: string;
  savedContent: string;
  mode: ReaderTabMode;
  readOnly: boolean;
  dirty: boolean;
  loading: boolean;
  isBinary: boolean;
  error: string | null;
  externalChanged: boolean;
  externalDeleted: boolean;
  mtimeMs?: number;
  remoteWorktreeLabel?: string;
}

interface PersistedReaderTab {
  path: string;
  displayPath?: string;
  mode?: ReaderTabMode;
}

interface PersistedReaderState {
  rect?: ReaderRect;
  tocOpen?: boolean;
  maximized?: boolean;
  minimized?: boolean;
  open?: boolean;
  activePath?: string | null;
  tabs?: PersistedReaderTab[];
}

const STORAGE_KEY = 'partyvibe:floatingReader:v1';

function getViewport() {
  return {
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 720,
  };
}

function normalizePathKey(p: string): string {
  return p.replace(/\\/g, '/').toLowerCase();
}

function baseName(p: string): string {
  const parts = p.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

function loadPersisted(): PersistedReaderState {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as PersistedReaderState;
  } catch {
    return {};
  }
}

function savePersisted(state: {
  rect: ReaderRect;
  tocOpen: boolean;
  maximized: boolean;
  minimized: boolean;
  open: boolean;
  tabs: ReaderTab[];
  activeTabId: string | null;
}): void {
  if (typeof window === 'undefined') return;
  try {
    const localTabs = state.tabs.filter((t) => t.source === 'local');
    const activeTab = localTabs.find((t) => t.id === state.activeTabId);
    const payload: PersistedReaderState = {
      rect: state.rect,
      tocOpen: state.tocOpen,
      maximized: state.maximized,
      minimized: state.minimized,
      open: state.open && localTabs.length > 0,
      activePath: activeTab?.path ?? localTabs[0]?.path ?? null,
      tabs: localTabs.map((t) => ({
        path: t.path,
        displayPath: t.displayPath,
        mode: t.mode,
      })),
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage errors
  }
}

function syncWatchedFiles(tabs: ReaderTab[]): void {
  if (typeof window === 'undefined' || !window.partyvibe?.readerWatchFiles) return;
  const localPaths = tabs.filter((t) => t.source === 'local').map((t) => t.path);
  void window.partyvibe.readerWatchFiles(localPaths).catch(() => {});
}

function initialRect(): ReaderRect {
  const persisted = loadPersisted();
  const vp = getViewport();
  if (
    persisted.rect &&
    typeof persisted.rect.left === 'number' &&
    typeof persisted.rect.top === 'number' &&
    typeof persisted.rect.width === 'number' &&
    typeof persisted.rect.height === 'number'
  ) {
    return clampReaderRect(persisted.rect, vp);
  }
  return defaultReaderRect(vp);
}

export interface ReaderStoreState {
  open: boolean;
  minimized: boolean;
  maximized: boolean;
  tocOpen: boolean;
  rect: ReaderRect;
  tabs: ReaderTab[];
  activeTabId: string | null;
  restored: boolean;

  setOpen: (open: boolean) => void;
  toggleOpen: () => void;
  setMinimized: (minimized: boolean) => void;
  toggleMaximized: () => void;
  toggleToc: () => void;
  setRect: (rect: ReaderRect) => void;
  setActiveTab: (id: string) => void;
  setTabMode: (id: string, mode: ReaderTabMode) => void;
  updateTabContent: (id: string, content: string) => void;
  saveTab: (id: string) => Promise<boolean>;
  reloadTab: (id: string) => Promise<void>;
  dismissExternalChange: (id: string) => void;
  closeTab: (id: string) => void;
  openLocalFile: (
    filePath: string,
    opts?: { displayPath?: string; preferredMode?: ReaderTabMode; focus?: boolean },
  ) => Promise<void>;
  openRemoteFile: (opts: {
    path: string;
    name: string;
    content: string;
    isBinary: boolean;
    worktreeLabel: string;
  }) => void;
  handleExternalFileEvent: (ev: ReaderFileChangeEvent) => Promise<void>;
  restorePersistedTabs: () => Promise<void>;
}

const persistedInitial = loadPersisted();

export const useReaderStore = create<ReaderStoreState>((set, get) => ({
  open: false,
  minimized: false,
  maximized: Boolean(persistedInitial.maximized),
  tocOpen: persistedInitial.tocOpen ?? true,
  rect: initialRect(),
  tabs: [],
  activeTabId: null,
  restored: false,

  setOpen: (open) => {
    set((s) => {
      const next = { ...s, open, minimized: open ? false : s.minimized };
      savePersisted(next);
      return { open: next.open, minimized: next.minimized };
    });
  },

  toggleOpen: () => {
    const s = get();
    if (s.open && !s.minimized) {
      set((cur) => {
        const next = { ...cur, open: false, minimized: false };
        savePersisted(next);
        return { open: false, minimized: false };
      });
    } else {
      set((cur) => {
        const next = { ...cur, open: true, minimized: false };
        savePersisted(next);
        return { open: true, minimized: false };
      });
    }
  },

  setMinimized: (minimized) => {
    set((s) => {
      const next = { ...s, minimized, open: minimized ? true : s.open };
      savePersisted(next);
      return { minimized: next.minimized, open: next.open };
    });
  },

  toggleMaximized: () => {
    set((s) => {
      const next = { ...s, maximized: !s.maximized };
      savePersisted(next);
      return { maximized: next.maximized };
    });
  },

  toggleToc: () => {
    set((s) => {
      const next = { ...s, tocOpen: !s.tocOpen };
      savePersisted(next);
      return { tocOpen: next.tocOpen };
    });
  },

  setRect: (rect) => {
    const clamped = clampReaderRect(rect, getViewport());
    set((s) => {
      const next = { ...s, rect: clamped };
      savePersisted(next);
      return { rect: clamped };
    });
  },

  setActiveTab: (id) => {
    set((s) => {
      if (!s.tabs.some((t) => t.id === id)) return s;
      const next = { ...s, activeTabId: id };
      savePersisted(next);
      return { activeTabId: id };
    });
  },

  setTabMode: (id, mode) => {
    set((s) => {
      const tabs = s.tabs.map((t) => {
        if (t.id !== id) return t;
        if (mode === 'edit' && t.readOnly) return t;
        if (mode === 'preview' && !t.isMarkdown) return t;
        return { ...t, mode };
      });
      const next = { ...s, tabs };
      savePersisted(next);
      return { tabs };
    });
  },

  updateTabContent: (id, content) => {
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === id && !t.readOnly
          ? { ...t, content, dirty: content !== t.savedContent }
          : t,
      ),
    }));
  },

  saveTab: async (id) => {
    const tab = get().tabs.find((t) => t.id === id);
    if (!tab || tab.readOnly || tab.source !== 'local') return false;
    try {
      const res = await window.partyvibe.readerWriteFile(tab.path, tab.content);
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.id === id
            ? {
                ...t,
                savedContent: t.content,
                dirty: false,
                error: null,
                externalChanged: false,
                externalDeleted: false,
                mtimeMs: res.mtimeMs,
              }
            : t,
        ),
      }));
      return true;
    } catch (error) {
      const msg = formatUiError(error, { fallback: 'Не удалось сохранить файл' });
      set((s) => ({
        tabs: s.tabs.map((t) => (t.id === id ? { ...t, error: msg } : t)),
      }));
      return false;
    }
  },

  reloadTab: async (id) => {
    const tab = get().tabs.find((t) => t.id === id);
    if (!tab || tab.source !== 'local') return;
    set((s) => ({
      tabs: s.tabs.map((t) => (t.id === id ? { ...t, loading: true, error: null } : t)),
    }));
    try {
      const loaded = await window.partyvibe.readerReadFile(tab.path);
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.id === id
            ? {
                ...t,
                path: loaded.path,
                name: loaded.name,
                content: loaded.content,
                savedContent: loaded.content,
                isBinary: loaded.isBinary,
                dirty: false,
                loading: false,
                error: null,
                externalChanged: false,
                externalDeleted: false,
                mtimeMs: loaded.mtimeMs,
              }
            : t,
        ),
      }));
    } catch (error) {
      const msg = formatUiError(error, { fallback: 'Не удалось прочитать файл' });
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.id === id ? { ...t, loading: false, error: msg } : t,
        ),
      }));
    }
  },

  dismissExternalChange: (id) => {
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === id ? { ...t, externalChanged: false, externalDeleted: false } : t,
      ),
    }));
  },

  closeTab: (id) => {
    set((s) => {
      const idx = s.tabs.findIndex((t) => t.id === id);
      if (idx === -1) return s;
      const tabs = s.tabs.filter((t) => t.id !== id);
      let activeTabId = s.activeTabId;
      if (activeTabId === id) {
        const fallback = tabs[Math.min(idx, tabs.length - 1)] ?? null;
        activeTabId = fallback?.id ?? null;
      }
      const next = {
        ...s,
        tabs,
        activeTabId,
        minimized: tabs.length === 0 ? false : s.minimized,
      };
      syncWatchedFiles(tabs);
      savePersisted(next);
      return { tabs, activeTabId, minimized: next.minimized };
    });
  },

  openLocalFile: async (filePath, opts = {}) => {
    const trimmed = filePath.trim();
    if (!trimmed) return;
    const focus = opts.focus ?? true;
    const key = normalizePathKey(trimmed);

    const existing = get().tabs.find(
      (t) => t.source === 'local' && normalizePathKey(t.path) === key,
    );
    if (existing) {
      set((s) => {
        const next = {
          ...s,
          activeTabId: existing.id,
          open: focus ? true : s.open,
          minimized: focus ? false : s.minimized,
        };
        savePersisted(next);
        return {
          activeTabId: existing.id,
          open: next.open,
          minimized: next.minimized,
        };
      });
      return;
    }

    const isMd = isMarkdownFileName(trimmed);
    const defaultMode: ReaderTabMode =
      opts.preferredMode && (opts.preferredMode !== 'preview' || isMd)
        ? opts.preferredMode
        : isMd
          ? 'preview'
          : 'raw';
    const tabId = `local:${key}`;
    const placeholder: ReaderTab = {
      id: tabId,
      source: 'local',
      path: trimmed,
      displayPath: opts.displayPath ?? trimmed,
      name: baseName(trimmed),
      isMarkdown: isMd,
      content: '',
      savedContent: '',
      mode: defaultMode,
      readOnly: false,
      dirty: false,
      loading: true,
      isBinary: false,
      error: null,
      externalChanged: false,
      externalDeleted: false,
    };

    set((s) => {
      const tabs = [...s.tabs, placeholder];
      const next = {
        ...s,
        tabs,
        activeTabId: tabId,
        open: focus ? true : s.open,
        minimized: focus ? false : s.minimized,
      };
      savePersisted(next);
      return {
        tabs,
        activeTabId: tabId,
        open: next.open,
        minimized: next.minimized,
      };
    });

    try {
      const loaded = await window.partyvibe.readerReadFile(trimmed);
      const resolvedKey = normalizePathKey(loaded.path);
      set((s) => {
        const dup = s.tabs.find(
          (t) =>
            t.id !== tabId &&
            t.source === 'local' &&
            normalizePathKey(t.path) === resolvedKey,
        );
        if (dup) {
          const tabs = s.tabs.filter((t) => t.id !== tabId);
          const next = { ...s, tabs, activeTabId: dup.id };
          syncWatchedFiles(tabs);
          savePersisted(next);
          return { tabs, activeTabId: dup.id };
        }
        const tabs = s.tabs.map((t) =>
          t.id === tabId
            ? {
                ...t,
                path: loaded.path,
                displayPath: opts.displayPath ?? loaded.path,
                name: loaded.name,
                isMarkdown: isMarkdownFileName(loaded.path),
                content: loaded.content,
                savedContent: loaded.content,
                isBinary: loaded.isBinary,
                loading: false,
                error: null,
                mtimeMs: loaded.mtimeMs,
              }
            : t,
        );
        const next = { ...s, tabs };
        syncWatchedFiles(tabs);
        savePersisted(next);
        return { tabs };
      });
    } catch (error) {
      const msg = formatUiError(error, { fallback: 'Не удалось открыть файл' });
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.id === tabId ? { ...t, loading: false, error: msg } : t,
        ),
      }));
    }
  },

  openRemoteFile: ({ path, name, content, isBinary, worktreeLabel }) => {
    const id = `remote:${worktreeLabel}:${path}`;
    const isMd = isMarkdownFileName(path);
    set((s) => {
      const existing = s.tabs.find((t) => t.id === id);
      if (existing) {
        const tabs = s.tabs.map((t) =>
          t.id === id ? { ...t, content, savedContent: content, isBinary } : t,
        );
        return { tabs, activeTabId: id, open: true, minimized: false };
      }
      const tab: ReaderTab = {
        id,
        source: 'remote',
        path,
        displayPath: `${worktreeLabel} · ${path}`,
        name,
        isMarkdown: isMd,
        content,
        savedContent: content,
        mode: isMd ? 'preview' : 'raw',
        readOnly: true,
        dirty: false,
        loading: false,
        isBinary,
        error: null,
        externalChanged: false,
        externalDeleted: false,
        remoteWorktreeLabel: worktreeLabel,
      };
      return {
        tabs: [...s.tabs, tab],
        activeTabId: id,
        open: true,
        minimized: false,
      };
    });
  },

  handleExternalFileEvent: async (ev) => {
    const key = normalizePathKey(ev.path);
    const tab = get().tabs.find(
      (t) => t.source === 'local' && normalizePathKey(t.path) === key,
    );
    if (!tab) return;

    if (ev.event === 'unlink') {
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.id === tab.id ? { ...t, externalDeleted: true, externalChanged: false } : t,
        ),
      }));
      return;
    }

    if (tab.dirty) {
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.id === tab.id ? { ...t, externalChanged: true, externalDeleted: false } : t,
        ),
      }));
      return;
    }

    await get().reloadTab(tab.id);
  },

  restorePersistedTabs: async () => {
    if (get().restored) return;
    set({ restored: true });
    const persisted = loadPersisted();
    const list = Array.isArray(persisted.tabs) ? persisted.tabs : [];
    if (list.length === 0) return;

    for (const item of list) {
      if (!item?.path) continue;
      await get().openLocalFile(item.path, {
        displayPath: item.displayPath,
        preferredMode: item.mode,
        focus: false,
      });
    }

    const tabs = get().tabs;
    const targetActive = persisted.activePath
      ? tabs.find(
          (t) =>
            t.source === 'local' &&
            normalizePathKey(t.path) === normalizePathKey(persisted.activePath!),
        )
      : tabs[0];

    set({
      activeTabId: targetActive?.id ?? tabs[0]?.id ?? null,
      open: Boolean(persisted.open && tabs.length > 0),
      minimized: Boolean(persisted.minimized && tabs.length > 0),
    });
  },
}));
