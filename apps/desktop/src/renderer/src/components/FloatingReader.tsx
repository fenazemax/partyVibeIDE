import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  Code2,
  Eye,
  FileCode2,
  FileText,
  FolderOpen,
  ListTree,
  Lock,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  Minus,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  X,
} from 'lucide-react';
import type { FileTreeEntry } from '@partyvibe/shared';
import { useAdeStore } from '../store/adeStore';
import { useReaderStore, type ReaderTab } from '../store/readerStore';
import {
  extractMarkdownToc,
  extractYamlFrontmatter,
  isMarkdownFileName,
  parseFileUri,
  parseMarkdownBlocks,
} from '../utils/markdown';
import {
  clampReaderRect,
  computeLineRangeForSelection,
  formatReaderQuote,
  resizeReaderRect,
  type ReaderRect,
  type ReaderResizeHandle,
} from '../utils/readerGeometry';
import { CodeViewer } from './CodeViewer';
import { MarkdownReaderView } from './MarkdownReaderView';

const LazyCodeEditor = lazy(() => import('./CodeEditor'));

const RESIZE_HANDLES: Array<{ handle: ReaderResizeHandle; className: string }> = [
  { handle: 'n', className: 'top-0 left-2 right-2 h-1.5 cursor-ns-resize' },
  { handle: 's', className: 'bottom-0 left-2 right-2 h-1.5 cursor-ns-resize' },
  { handle: 'w', className: 'top-2 bottom-2 left-0 w-1.5 cursor-ew-resize' },
  { handle: 'e', className: 'top-2 bottom-2 right-0 w-1.5 cursor-ew-resize' },
  { handle: 'nw', className: 'top-0 left-0 h-3 w-3 cursor-nwse-resize' },
  { handle: 'ne', className: 'top-0 right-0 h-3 w-3 cursor-nesw-resize' },
  { handle: 'sw', className: 'bottom-0 left-0 h-3 w-3 cursor-nesw-resize' },
  { handle: 'se', className: 'bottom-0 right-0 h-3.5 w-3.5 cursor-nwse-resize' },
];

function flattenFileTree(entries: FileTreeEntry[], out: FileTreeEntry[] = []): FileTreeEntry[] {
  for (const entry of entries) {
    if (entry.type === 'file') {
      out.push(entry);
    } else if (entry.children?.length) {
      flattenFileTree(entry.children, out);
    }
  }
  return out;
}

function joinWorktreePath(root: string, relPath: string): string {
  const sep = root.includes('\\') ? '\\' : '/';
  const cleanRoot = root.replace(/[\\/]+$/, '');
  const cleanRel = relPath.replace(/^[\\/]+/, '').replace(/[\\/]/g, sep);
  return `${cleanRoot}${sep}${cleanRel}`;
}

function resolveRelativeFilePath(baseFilePath: string, href: string): string {
  if (/^file:/i.test(href)) {
    const parsed = parseFileUri(href);
    if (parsed) return parsed.filePath;
  }
  const cleanHref = href.split('#')[0]?.split('?')[0] ?? href;
  if (/^[a-zA-Z]:[\\/]/.test(cleanHref) || cleanHref.startsWith('/')) {
    return cleanHref;
  }
  const sep = baseFilePath.includes('\\') ? '\\' : '/';
  const parts = baseFilePath.replace(/\\/g, '/').split('/');
  parts.pop(); // remove filename
  for (const seg of cleanHref.replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length > 1) parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.join(sep);
}

export function FloatingReader() {
  const {
    open,
    minimized,
    maximized,
    tocOpen,
    rect,
    tabs,
    activeTabId,
    setOpen,
    setMinimized,
    toggleMaximized,
    toggleToc,
    setRect,
    setActiveTab,
    setTabMode,
    updateTabContent,
    saveTab,
    reloadTab,
    dismissExternalChange,
    closeTab,
    openLocalFile,
  } = useReaderStore();

  const { activeWorktree, fileTree, insertIntoComposer, requestConfirm } = useAdeStore();

  const containerRef = useRef<HTMLDivElement | null>(null);
  const contentScrollRef = useRef<HTMLDivElement | null>(null);
  const addPopoverRef = useRef<HTMLDivElement | null>(null);
  const addBtnRef = useRef<HTMLButtonElement | null>(null);

  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [pathInput, setPathInput] = useState('');
  const [worktreeFilter, setWorktreeFilter] = useState('');
  const [selectedText, setSelectedText] = useState('');
  const [quoteSent, setQuoteSent] = useState(false);

  const dragRef = useRef<{ startX: number; startY: number; origin: ReaderRect } | null>(null);
  const resizeRef = useRef<{
    handle: ReaderResizeHandle;
    startX: number;
    startY: number;
    origin: ReaderRect;
  } | null>(null);

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? null,
    [tabs, activeTabId],
  );

  const tocItems = useMemo(() => {
    if (!activeTab || !activeTab.isMarkdown || activeTab.mode !== 'preview') return [];
    const { body } = extractYamlFrontmatter(activeTab.content);
    return extractMarkdownToc(parseMarkdownBlocks(body));
  }, [activeTab]);

  const worktreeDocs = useMemo(() => {
    if (!activeWorktree || fileTree.length === 0) return [];
    const all = flattenFileTree(fileTree);
    const query = worktreeFilter.trim().toLowerCase();
    const filtered = query
      ? all.filter(
          (f) =>
            f.name.toLowerCase().includes(query) || f.path.toLowerCase().includes(query),
        )
      : all;
    return [...filtered]
      .sort((a, b) => {
        const aMd = isMarkdownFileName(a.name) ? 0 : 1;
        const bMd = isMarkdownFileName(b.name) ? 0 : 1;
        if (aMd !== bMd) return aMd - bMd;
        return a.path.localeCompare(b.path);
      })
      .slice(0, 40);
  }, [activeWorktree, fileTree, worktreeFilter]);

  // Keep rect clamped on viewport resize
  useEffect(() => {
    const onResize = () => {
      setRect(
        clampReaderRect(useReaderStore.getState().rect, {
          width: window.innerWidth,
          height: window.innerHeight,
        }),
      );
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [setRect]);

  // Track text selection inside reader for "В чат"
  useEffect(() => {
    if (!open || minimized) return;
    const onSelectionChange = () => {
      const sel = window.getSelection();
      const container = containerRef.current;
      if (!sel || sel.isCollapsed || !container) {
        setSelectedText('');
        return;
      }
      const anchorIn = sel.anchorNode ? container.contains(sel.anchorNode) : false;
      const focusIn = sel.focusNode ? container.contains(sel.focusNode) : false;
      if (!anchorIn || !focusIn) {
        setSelectedText('');
        return;
      }
      setSelectedText(sel.toString().trim());
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => document.removeEventListener('selectionchange', onSelectionChange);
  }, [open, minimized]);

  // Close "+" popover on outside click or Escape
  useEffect(() => {
    if (!addMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !addPopoverRef.current?.contains(target) &&
        !addBtnRef.current?.contains(target)
      ) {
        setAddMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAddMenuOpen(false);
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [addMenuOpen]);

  // Ctrl+S inside reader saves active dirty tab
  useEffect(() => {
    if (!open || minimized || !activeTab) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        const container = containerRef.current;
        if (!container || !container.contains(document.activeElement)) return;
        if (!activeTab.readOnly && activeTab.source === 'local') {
          e.preventDefault();
          void saveTab(activeTab.id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, minimized, activeTab, saveTab]);

  // Drag & resize pointer tracking
  const startDrag = useCallback(
    (e: React.MouseEvent) => {
      if (maximized || e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, input, a')) return;
      e.preventDefault();
      dragRef.current = { startX: e.clientX, startY: e.clientY, origin: rect };
      document.body.style.userSelect = 'none';

      const onMove = (ev: MouseEvent) => {
        const drag = dragRef.current;
        if (!drag) return;
        setRect({
          ...drag.origin,
          left: drag.origin.left + (ev.clientX - drag.startX),
          top: drag.origin.top + (ev.clientY - drag.startY),
        });
      };
      const onUp = () => {
        dragRef.current = null;
        document.body.style.userSelect = '';
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [maximized, rect, setRect],
  );

  const startResize = useCallback(
    (handle: ReaderResizeHandle, e: React.MouseEvent) => {
      if (maximized || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      resizeRef.current = { handle, startX: e.clientX, startY: e.clientY, origin: rect };
      document.body.style.userSelect = 'none';

      const onMove = (ev: MouseEvent) => {
        const rs = resizeRef.current;
        if (!rs) return;
        const next = resizeReaderRect(
          rs.origin,
          rs.handle,
          ev.clientX - rs.startX,
          ev.clientY - rs.startY,
          { width: window.innerWidth, height: window.innerHeight },
        );
        setRect(next);
      };
      const onUp = () => {
        resizeRef.current = null;
        document.body.style.userSelect = '';
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [maximized, rect, setRect],
  );

  const handlePickFiles = async () => {
    setAddMenuOpen(false);
    const picked = await window.partyvibe.readerPickFiles();
    for (const filePath of picked) {
      await openLocalFile(filePath);
    }
  };

  const handleOpenPathInput = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = pathInput.trim();
    if (!trimmed) return;
    setPathInput('');
    setAddMenuOpen(false);
    await openLocalFile(trimmed);
  };

  const handleRequestCloseTab = async (tab: ReaderTab) => {
    if (tab.dirty) {
      const ok = await requestConfirm({
        title: 'Несохранённые изменения',
        description: `В файле «${tab.name}» есть несохранённые правки. Закрыть вкладку без сохранения?`,
        confirmLabel: 'Закрыть без сохранения',
        cancelLabel: 'Отмена',
        variant: 'danger',
      });
      if (!ok) return;
    }
    closeTab(tab.id);
  };

  const handleSendQuoteToChat = () => {
    if (!activeTab || !selectedText) return;
    const range = computeLineRangeForSelection(activeTab.content, selectedText);
    const quote = formatReaderQuote({
      filePath: activeTab.displayPath,
      selectedText,
      startLine: range?.startLine,
      endLine: range?.endLine,
    });
    if (!quote) return;
    insertIntoComposer(quote);
    setQuoteSent(true);
    setTimeout(() => setQuoteSent(false), 1500);
  };

  const handleScrollToAnchor = (anchorId: string) => {
    const container = contentScrollRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLElement>(`#reader-h-${CSS.escape(anchorId)}`);
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  if (!open && !minimized) {
    return null;
  }

  // Minimized floating chip in bottom-right corner
  if (minimized) {
    return (
      <div className="fixed right-4 bottom-4 z-40 flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 text-[12px] text-[var(--text-primary)] shadow-lg">
        <button
          type="button"
          onClick={() => setMinimized(false)}
          className="flex items-center gap-1.5 text-left transition-colors duration-150 hover:text-[var(--accent)]"
          title="Развернуть ридер (Ctrl+Shift+R)"
        >
          <BookOpen className="size-3.5 shrink-0 text-[var(--accent)]" />
          <span className="max-w-[180px] truncate font-medium">
            {activeTab?.name ?? 'Ридер'}
          </span>
          {tabs.length > 0 && (
            <span className="rounded bg-[var(--bg-hover)] px-1.5 py-0.5 font-mono-code text-[11px] tabular text-[var(--text-secondary)]">
              {tabs.length}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Закрыть ридер"
          title="Закрыть ридер"
          className="rounded p-0.5 text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <X className="size-3.5" />
        </button>
      </div>
    );
  }

  const windowStyle = maximized
    ? { left: 12, top: 42, right: 12, bottom: 12 }
    : {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      };

  return (
    <>
      <div
        ref={containerRef}
        role="dialog"
        aria-label="Плавающий ридер документов"
        style={windowStyle}
        className="fixed z-40 flex flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-2xl"
      >
        {/* Resize handles when not maximized */}
        {!maximized &&
          RESIZE_HANDLES.map(({ handle, className }) => (
            <div
              key={handle}
              onMouseDown={(e) => startResize(handle, e)}
              className={`absolute z-20 ${className}`}
            />
          ))}

        {/* Header: drag handle + tabs + add + window controls */}
        <div
          onMouseDown={startDrag}
          onDoubleClick={toggleMaximized}
          className="flex h-9 shrink-0 cursor-move items-center gap-1 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)] px-2 select-none"
        >
          <BookOpen className="mr-1 size-3.5 shrink-0 text-[var(--accent)]" />

          {/* Tabs strip */}
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {tabs.map((tab) => {
              const isActive = tab.id === activeTab?.id;
              return (
                <div
                  key={tab.id}
                  className={`group flex h-7 max-w-[190px] shrink-0 items-center gap-1.5 rounded-md border px-2 text-[12px] transition-colors duration-150 ${
                    isActive
                      ? 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'border-transparent bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    title={tab.displayPath}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    {tab.isMarkdown ? (
                      <FileText className="size-3.5 shrink-0 text-[var(--text-muted)]" />
                    ) : (
                      <FileCode2 className="size-3.5 shrink-0 text-[var(--text-muted)]" />
                    )}
                    <span className="truncate">{tab.name}</span>
                    {tab.dirty && (
                      <span
                        className="size-1.5 shrink-0 rounded-full bg-[var(--accent)]"
                        title="Есть несохранённые изменения"
                      />
                    )}
                    {tab.readOnly && (
                      <Lock
                        className="size-3 shrink-0 text-[var(--text-muted)]"
                        aria-label="Только чтение"
                      />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRequestCloseTab(tab)}
                    aria-label={`Закрыть ${tab.name}`}
                    className="rounded p-0.5 text-[var(--text-muted)] opacity-70 transition-opacity duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] hover:opacity-100"
                  >
                    <X className="size-3" />
                  </button>
                </div>
              );
            })}

            {/* "+" Add file button */}
            <div className="relative shrink-0">
              <button
                ref={addBtnRef}
                type="button"
                onClick={() => setAddMenuOpen((v) => !v)}
                aria-label="Открыть файл в ридере"
                title="Открыть файл (+)"
                className="flex size-7 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Plus className="size-3.5" />
              </button>

              {addMenuOpen && (
                <div
                  ref={addPopoverRef}
                  className="fixed z-50 mt-1 w-80 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3 shadow-2xl"
                  style={{
                    left: Math.min(
                      Math.max(12, addBtnRef.current?.getBoundingClientRect().left ?? 16),
                      window.innerWidth - 332,
                    ),
                    top: (addBtnRef.current?.getBoundingClientRect().bottom ?? 48) + 4,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => void handlePickFiles()}
                    className="flex h-8 w-full items-center gap-2 rounded-md bg-[var(--accent)] px-2.5 text-[12px] font-medium text-[var(--accent-fg)] transition-colors duration-150 hover:bg-[var(--accent-hover)]"
                  >
                    <FolderOpen className="size-3.5 shrink-0" />
                    <span>Выбрать файл на диске…</span>
                  </button>

                  <form onSubmit={(e) => void handleOpenPathInput(e)} className="mt-2.5 flex gap-1.5">
                    <input
                      type="text"
                      value={pathInput}
                      onChange={(e) => setPathInput(e.target.value)}
                      placeholder="Путь к локальному файлу…"
                      className="h-7 min-w-0 flex-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 font-mono-code text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="h-7 shrink-0 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-hover)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors duration-150 hover:border-[var(--border-strong)]"
                    >
                      Открыть
                    </button>
                  </form>

                  {activeWorktree && (
                    <div className="mt-3 border-t border-[var(--border-hairline)] pt-2.5">
                      <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
                        <span>Из текущего worktree</span>
                        <span className="font-mono-code">{activeWorktree.branch}</span>
                      </div>
                      <input
                        type="text"
                        value={worktreeFilter}
                        onChange={(e) => setWorktreeFilter(e.target.value)}
                        placeholder="Фильтр файлов…"
                        className="mb-1.5 h-7 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                      />
                      <div className="max-h-44 overflow-y-auto">
                        {worktreeDocs.length === 0 ? (
                          <div className="py-2 text-center text-[12px] text-[var(--text-muted)]">
                            Файлы не найдены
                          </div>
                        ) : (
                          worktreeDocs.map((doc) => (
                            <button
                              key={doc.path}
                              type="button"
                              onClick={() => {
                                setAddMenuOpen(false);
                                void openLocalFile(joinWorktreePath(activeWorktree.path, doc.path), {
                                  displayPath: doc.path,
                                });
                              }}
                              className="flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-left text-[12px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            >
                              {isMarkdownFileName(doc.name) ? (
                                <FileText className="size-3.5 shrink-0 text-[var(--accent)]" />
                              ) : (
                                <FileCode2 className="size-3.5 shrink-0 text-[var(--text-muted)]" />
                              )}
                              <span className="truncate font-mono-code text-[11.5px]">
                                {doc.path}
                              </span>
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Window controls */}
          <div className="flex shrink-0 items-center gap-0.5 border-l border-[var(--border-hairline)] pl-1.5">
            <button
              type="button"
              onClick={() => setMinimized(true)}
              aria-label="Свернуть в компактный вид"
              title="Свернуть в chip"
              className="flex size-7 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <Minus className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={toggleMaximized}
              aria-label={maximized ? 'Восстановить размер' : 'Развернуть на окно'}
              title={maximized ? 'Восстановить размер' : 'Развернуть на окно'}
              className="flex size-7 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              {maximized ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Закрыть ридер"
              title="Скрыть ридер (Ctrl+Shift+R)"
              className="flex size-7 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="size-3.5" />
            </button>
          </div>
        </div>

        {/* Active tab toolbar */}
        {activeTab && (
          <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)] px-2.5">
            <div className="flex shrink-0 items-center gap-1.5">
              {/* Mode switcher */}
              <div
                role="tablist"
                aria-label="Режим просмотра"
                className="inline-flex rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5 text-[12px]"
              >
                {activeTab.isMarkdown && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab.mode === 'preview'}
                    onClick={() => setTabMode(activeTab.id, 'preview')}
                    className={`inline-flex h-6 items-center gap-1 rounded px-2 font-medium transition-colors duration-150 ${
                      activeTab.mode === 'preview'
                        ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Eye className="size-3" />
                    <span>Preview</span>
                  </button>
                )}
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab.mode === 'raw'}
                  onClick={() => setTabMode(activeTab.id, 'raw')}
                  className={`inline-flex h-6 items-center gap-1 rounded px-2 font-medium transition-colors duration-150 ${
                    activeTab.mode === 'raw'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Code2 className="size-3" />
                  <span>Raw</span>
                </button>
                {!activeTab.readOnly && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab.mode === 'edit'}
                    onClick={() => setTabMode(activeTab.id, 'edit')}
                    className={`inline-flex h-6 items-center gap-1 rounded px-2 font-medium transition-colors duration-150 ${
                      activeTab.mode === 'edit'
                        ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Pencil className="size-3" />
                    <span>Edit</span>
                  </button>
                )}
              </div>

              {activeTab.isMarkdown && activeTab.mode === 'preview' && (
                <button
                  type="button"
                  onClick={toggleToc}
                  aria-pressed={tocOpen}
                  title="Оглавление (ToC)"
                  className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[12px] transition-colors duration-150 ${
                    tocOpen
                      ? 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <ListTree className="size-3.5" />
                  <span className="hidden sm:inline">Оглавление</span>
                </button>
              )}
            </div>

            <div
              className="min-w-0 flex-1 truncate text-center font-mono-code text-[11px] text-[var(--text-muted)]"
              title={activeTab.displayPath}
            >
              {activeTab.displayPath}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                disabled={!selectedText}
                onClick={handleSendQuoteToChat}
                title={
                  selectedText
                    ? 'Вставить выделенный фрагмент в композер чата'
                    : 'Выделите текст, чтобы процитировать в чат'
                }
                className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium transition-colors duration-150 ${
                  selectedText
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]'
                    : 'cursor-not-allowed text-[var(--text-muted)] opacity-60'
                }`}
              >
                {quoteSent ? (
                  <>
                    <Check className="size-3.5" />
                    <span>Вставлено</span>
                  </>
                ) : (
                  <>
                    <MessageSquarePlus className="size-3.5" />
                    <span>В чат</span>
                  </>
                )}
              </button>

              {activeTab.source === 'local' && (
                <button
                  type="button"
                  onClick={() => void reloadTab(activeTab.id)}
                  aria-label="Перечитать файл с диска"
                  title="Перечитать файл с диска"
                  className="flex size-7 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <RefreshCw className="size-3.5" />
                </button>
              )}

              {!activeTab.readOnly && (activeTab.mode === 'edit' || activeTab.dirty) && (
                <button
                  type="button"
                  disabled={!activeTab.dirty}
                  onClick={() => void saveTab(activeTab.id)}
                  title="Сохранить (Ctrl+S)"
                  className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium transition-colors duration-150 ${
                    activeTab.dirty
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]'
                      : 'text-[var(--text-muted)] opacity-60'
                  }`}
                >
                  <Save className="size-3.5" />
                  <span>Сохранить</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* External change / deleted banner */}
        {activeTab && (activeTab.externalChanged || activeTab.externalDeleted) && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12px]">
            <div className="flex items-center gap-2 text-[var(--text-primary)]">
              <AlertTriangle className="size-3.5 shrink-0 text-[var(--sem-warn)]" />
              <span>
                {activeTab.externalDeleted
                  ? 'Файл удалён с диска'
                  : 'Файл изменён на диске. У вас есть несохранённые правки.'}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {activeTab.externalChanged ? (
                <button
                  type="button"
                  onClick={() => void reloadTab(activeTab.id)}
                  className="h-6 rounded-md bg-[var(--accent)] px-2 text-[11.5px] font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]"
                >
                  Перезагрузить
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void saveTab(activeTab.id)}
                  className="h-6 rounded-md bg-[var(--accent)] px-2 text-[11.5px] font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]"
                >
                  Сохранить заново
                </button>
              )}
              <button
                type="button"
                onClick={() => dismissExternalChange(activeTab.id)}
                className="h-6 rounded-md border border-[var(--border-hairline)] px-2 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                Оставить мои правки
              </button>
            </div>
          </div>
        )}

        {/* Body */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* ToC sidebar */}
          {activeTab && activeTab.isMarkdown && activeTab.mode === 'preview' && tocOpen && (
            <aside
              aria-label="Оглавление документа"
              className="w-52 shrink-0 overflow-y-auto border-r border-[var(--border-hairline)] bg-[var(--bg-rail)] p-2"
            >
              <div className="mb-1.5 px-2 text-[11px] font-medium text-[var(--text-muted)]">
                Оглавление
              </div>
              {tocItems.length === 0 ? (
                <div className="px-2 py-1 text-[12px] text-[var(--text-muted)]">
                  Заголовков нет
                </div>
              ) : (
                <nav className="space-y-0.5">
                  {tocItems.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleScrollToAnchor(item.id)}
                      style={{ paddingLeft: `${Math.max(0, item.level - 1) * 10 + 8}px` }}
                      className="block w-full truncate rounded-md py-1 pr-2 text-left text-[12px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      title={item.text}
                    >
                      {item.text}
                    </button>
                  ))}
                </nav>
              )}
            </aside>
          )}

          {/* Content pane */}
          <div ref={contentScrollRef} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
            {!activeTab ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
                <BookOpen className="size-8 text-[var(--text-muted)]" />
                <div className="text-[13px] text-[var(--text-secondary)]">
                  Откройте Markdown или любой текстовый файл для чтения и заметок
                </div>
                <button
                  type="button"
                  onClick={() => void handlePickFiles()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 text-[12.5px] font-medium text-[var(--accent-fg)] transition-colors duration-150 hover:bg-[var(--accent-hover)]"
                >
                  <FolderOpen className="size-3.5" />
                  <span>Выбрать файл</span>
                </button>
              </div>
            ) : activeTab.loading ? (
              <div className="flex flex-1 items-center justify-center text-[13px] text-[var(--text-muted)]">
                Загрузка файла…
              </div>
            ) : activeTab.error ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
                <div className="text-[13px] text-[var(--sem-del)]">{activeTab.error}</div>
                {activeTab.source === 'local' && (
                  <button
                    type="button"
                    onClick={() => void reloadTab(activeTab.id)}
                    className="h-7 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    Повторить
                  </button>
                )}
              </div>
            ) : activeTab.isBinary ? (
              <div className="flex flex-1 items-center justify-center p-6 text-[13px] text-[var(--text-muted)]">
                Бинарный файл не поддерживается для текстового чтения.
              </div>
            ) : activeTab.mode === 'preview' && activeTab.isMarkdown ? (
              <MarkdownReaderView
                content={activeTab.content}
                baseFilePath={activeTab.path}
                source={activeTab.source}
                onOpenExternal={(href) => void window.partyvibe.openExternal(href)}
                onOpenLocalLink={(href) => {
                  const targetPath = resolveRelativeFilePath(activeTab.path, href);
                  void openLocalFile(targetPath);
                }}
                onScrollToAnchor={handleScrollToAnchor}
              />
            ) : activeTab.mode === 'raw' ? (
              <CodeViewer path={activeTab.path} content={activeTab.content} />
            ) : (
              <Suspense
                fallback={
                  <div className="flex flex-1 items-center justify-center text-[12px] text-[var(--text-muted)]">
                    Загрузка редактора…
                  </div>
                }
              >
                <LazyCodeEditor
                  path={activeTab.path}
                  value={activeTab.content}
                  readOnly={activeTab.readOnly}
                  onChange={(next) => updateTabContent(activeTab.id, next)}
                  onSave={() => void saveTab(activeTab.id)}
                />
              </Suspense>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
