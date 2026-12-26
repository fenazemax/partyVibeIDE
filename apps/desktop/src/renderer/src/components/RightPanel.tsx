import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  FileCode2,
  Folder,
  Lock,
  RefreshCw,
  Save,
  Wrench,
} from 'lucide-react';
import type { BrowserState, FileTreeEntry } from '@partyvibe/shared';
import { useAdeStore, type RightTab } from '../store/adeStore';
import { TerminalView } from './TerminalView';

function FileTreeNode({
  entry,
  depth,
  selectedPath,
  onSelect,
}: {
  entry: FileTreeEntry;
  depth: number;
  selectedPath: string | null;
  onSelect: (path: string) => void;
}) {
  const [open, setOpen] = useState(depth < 1);
  if (entry.type === 'dir') {
    return (
      <div>
        <button
          type="button"
          onClick={() => setOpen(!open)}
          style={{ paddingLeft: `${depth * 14 + 8}px` }}
          className="flex w-full items-center gap-1.5 rounded py-1.5 pr-2 text-left text-[13px] text-[var(--text-primary)] transition-colors duration-150 hover:bg-[var(--bg-hover)]"
        >
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          )}
          <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          <span className="truncate">{entry.name}</span>
        </button>
        {open &&
          entry.children?.map((child) => (
            <FileTreeNode
              key={child.path}
              entry={child}
              depth={depth + 1}
              selectedPath={selectedPath}
              onSelect={onSelect}
            />
          ))}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onSelect(entry.path)}
      style={{ paddingLeft: `${depth * 14 + 24}px` }}
      className={`flex w-full items-center justify-between gap-2 rounded py-1.5 pr-2 text-left text-[13px] transition-colors duration-150 ${
        selectedPath === entry.path
          ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
      }`}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
        <span className="truncate">{entry.name}</span>
      </span>
      {entry.isSecret && (
        <span title="Скрыто от друзей политикой приватности">
          <Lock className="h-3 w-3 shrink-0 text-[var(--sem-warn)]" />
        </span>
      )}
    </button>
  );
}

export function RightPanel() {
  const {
    activeWorktree,
    rightTab,
    setRightTab,
    diffSummary,
    selectedDiffFile,
    fileDiffDetail,
    selectDiffFile,
    refreshDiffAndFiles,
    fileTree,
    openFilePath,
    openFileContent,
    openFileBinary,
    openFileDirty,
    openFile,
    setOpenFileContent,
    saveOpenFile,
  } = useAdeStore();

  const [diffMode, setDiffMode] = useState<'unified' | 'split'>('unified');
  const [browserState, setBrowserState] = useState<BrowserState>({
    url: 'http://localhost:5173',
    title: 'Browser',
    isLoading: false,
    canGoBack: false,
    canGoForward: false,
    cdpPort: 9333,
  });
  const [urlInput, setUrlInput] = useState('http://localhost:5173');
  const browserSlotRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void window.partyvibe.getBrowserState().then((st) => {
      if (st) {
        setBrowserState(st);
        setUrlInput(st.url);
      }
    });
    return window.partyvibe.onBrowserState((st) => {
      setBrowserState(st);
      setUrlInput(st.url);
    });
  }, []);

  useEffect(() => {
    const syncBounds = () => {
      const slot = browserSlotRef.current;
      if (rightTab !== 'browser' || !slot) {
        void window.partyvibe.setBrowserBounds({
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          visible: false,
        });
        return;
      }
      const rect = slot.getBoundingClientRect();
      void window.partyvibe.setBrowserBounds({
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        visible: rect.width > 20 && rect.height > 20,
      });
    };

    syncBounds();
    const ro = new ResizeObserver(syncBounds);
    if (browserSlotRef.current) ro.observe(browserSlotRef.current);
    window.addEventListener('resize', syncBounds);

    return () => {
      ro.disconnect();
      window.removeEventListener('resize', syncBounds);
      void window.partyvibe.setBrowserBounds({
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        visible: false,
      });
    };
  }, [rightTab, activeWorktree?.id]);

  const tabs: { id: RightTab; label: string; count?: number }[] = [
    { id: 'diff', label: 'Diff', count: diffSummary.length },
    { id: 'files', label: 'Файлы' },
    { id: 'browser', label: 'Браузер' },
    { id: 'terminal', label: 'Терминал' },
  ];

  return (
    <section className="flex h-full min-h-0 flex-col border-l border-[var(--border-hairline)] bg-[var(--bg-rail)]">
      {/* Clean underline tab bar */}
      <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4">
        <div role="tablist" className="flex items-center gap-5">
          {tabs.map((t) => {
            const active = rightTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setRightTab(t.id)}
                className={`relative py-3 text-[13px] font-medium transition-colors duration-150 ${
                  active
                    ? 'text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  {t.label}
                  {t.count !== undefined && t.count > 0 && (
                    <span className="tabular text-[12px] text-[var(--accent)]">{t.count}</span>
                  )}
                </span>
                {active && (
                  <span className="absolute right-0 bottom-0 left-0 h-[2px] bg-[var(--accent)]" />
                )}
              </button>
            );
          })}
        </div>

        {(rightTab === 'diff' || rightTab === 'files') && activeWorktree && (
          <button
            type="button"
            onClick={() => void refreshDiffAndFiles()}
            className="rounded p-1.5 text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            title="Обновить"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* DIFF TAB */}
      {rightTab === 'diff' && (
        <div className="flex min-h-0 flex-1 flex-col">
          {!activeWorktree ? (
            <div className="p-5 text-[13px] text-[var(--text-secondary)]">
              Выбери worktree слева для просмотра изменений.
            </div>
          ) : diffSummary.length === 0 ? (
            <div className="p-5 text-[13px] text-[var(--text-secondary)]">
              Рабочее дерево чистое, незакоммиченных изменений нет.
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="max-h-44 overflow-y-auto border-b border-[var(--border-hairline)] p-2 space-y-0.5">
                {diffSummary.map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => void selectDiffFile(f)}
                    className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors duration-150 ${
                      selectedDiffFile?.path === f.path
                        ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className={`w-3 shrink-0 font-mono-code text-[12px] font-medium ${
                          f.status === '?' || f.status === 'A'
                            ? 'text-[var(--sem-add)]'
                            : f.status === 'D'
                              ? 'text-[var(--sem-del)]'
                              : 'text-[var(--sem-warn)]'
                        }`}
                      >
                        {f.status}
                      </span>
                      <span className="truncate font-mono-code text-[12px]">{f.path}</span>
                      {f.isSecret && <Lock className="h-3 w-3 shrink-0 text-[var(--sem-warn)]" />}
                    </span>
                    <span className="shrink-0 font-mono-code tabular text-[12px]">
                      <span className="text-[var(--sem-add)]">+{f.additions}</span>{' '}
                      <span className="text-[var(--sem-del)]">-{f.deletions}</span>
                    </span>
                  </button>
                ))}
              </div>

              <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-2 text-[13px] text-[var(--text-secondary)]">
                <span className="truncate font-mono-code text-[12px]">
                  {fileDiffDetail?.path ?? ''}
                </span>
                <div
                  role="tablist"
                  className="inline-flex rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5 text-[12px]"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={diffMode === 'unified'}
                    onClick={() => setDiffMode('unified')}
                    className={`rounded px-2 py-0.5 ${
                      diffMode === 'unified'
                        ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    Unified
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={diffMode === 'split'}
                    onClick={() => setDiffMode('split')}
                    className={`rounded px-2 py-0.5 ${
                      diffMode === 'split'
                        ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    Split
                  </button>
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-auto bg-[var(--bg-canvas)] font-mono-code text-[12px] leading-5">
                {fileDiffDetail?.isBinary ? (
                  <div className="p-4 text-[var(--text-muted)]">Бинарный файл</div>
                ) : diffMode === 'unified' ? (
                  <div className="py-2">
                    {(fileDiffDetail?.unifiedDiff ?? '').split(/\r?\n/).map((line, i) => {
                      const cls =
                        line.startsWith('+') && !line.startsWith('+++')
                          ? 'bg-[#38c172]/12 text-[#7ce3a5]'
                          : line.startsWith('-') && !line.startsWith('---')
                            ? 'bg-[#e5534b]/12 text-[#f49792]'
                            : line.startsWith('@@')
                              ? 'text-[var(--accent)]'
                              : 'text-[var(--text-secondary)]';
                      return (
                        <div key={i} className={`whitespace-pre px-4 ${cls}`}>
                          {line || ' '}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="grid grid-cols-2 divide-x divide-[var(--border-hairline)]">
                    <pre className="overflow-x-auto p-3 text-[var(--text-secondary)]">
                      {fileDiffDetail?.oldContent || '(новый файл)'}
                    </pre>
                    <pre className="overflow-x-auto p-3 text-[var(--text-primary)]">
                      {fileDiffDetail?.newContent || '(удалён)'}
                    </pre>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* FILES TAB */}
      {rightTab === 'files' && (
        <div className="grid min-h-0 flex-1 grid-cols-[200px_1fr]">
          <div className="overflow-y-auto border-r border-[var(--border-hairline)] p-2">
            {fileTree.map((entry) => (
              <FileTreeNode
                key={entry.path}
                entry={entry}
                depth={0}
                selectedPath={openFilePath}
                onSelect={(p) => void openFile(p)}
              />
            ))}
          </div>
          <div className="flex min-h-0 flex-col bg-[var(--bg-canvas)]">
            {openFilePath ? (
              <>
                <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-2 text-[13px]">
                  <span className="truncate font-mono-code text-[12px] text-[var(--text-primary)]">
                    {openFilePath} {openFileDirty ? '*' : ''}
                  </span>
                  <button
                    type="button"
                    disabled={!openFileDirty || openFileBinary}
                    onClick={() => void saveOpenFile()}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-2.5 py-1 text-[12px] font-medium text-white transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-35"
                  >
                    <Save className="h-3.5 w-3.5" />
                    Сохранить
                  </button>
                </div>
                {openFileBinary ? (
                  <div className="p-4 text-[13px] text-[var(--text-muted)]">Бинарный файл</div>
                ) : (
                  <textarea
                    value={openFileContent}
                    onChange={(e) => setOpenFileContent(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                        e.preventDefault();
                        void saveOpenFile();
                      }
                    }}
                    spellCheck={false}
                    className="min-h-0 flex-1 resize-none bg-transparent p-4 font-mono-code text-[13px] leading-6 text-[var(--text-primary)] focus:outline-none"
                  />
                )}
              </>
            ) : (
              <div className="p-5 text-[13px] text-[var(--text-secondary)]">
                Выбери файл слева для просмотра или правки.
              </div>
            )}
          </div>
        </div>
      )}

      {/* BROWSER TAB (WebContentsView + CDP) */}
      {rightTab === 'browser' && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex items-center gap-1.5 border-b border-[var(--border-hairline)] px-3 py-2">
            <button
              type="button"
              disabled={!browserState.canGoBack}
              onClick={() => void window.partyvibe.browserBack()}
              className="rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-30"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={!browserState.canGoForward}
              onClick={() => void window.partyvibe.browserForward()}
              className="rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-30"
            >
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void window.partyvibe.browserReload()}
              className="rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${browserState.isLoading ? 'animate-spin text-[var(--accent)]' : ''}`}
              />
            </button>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void window.partyvibe.navigateBrowser(urlInput);
              }}
              className="flex-1"
            >
              <input
                type="text"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1 font-mono-code text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                placeholder="http://localhost:5173"
              />
            </form>
            <button
              type="button"
              onClick={() => void window.partyvibe.browserDevTools()}
              className="rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title={`DevTools (CDP :${browserState.cdpPort})`}
            >
              <Wrench className="h-3.5 w-3.5" />
            </button>
          </div>
          <div ref={browserSlotRef} className="min-h-0 flex-1 bg-[var(--bg-canvas)]" />
        </div>
      )}

      {/* TERMINAL TAB */}
      {rightTab === 'terminal' && (
        <div className="min-h-0 flex-1">
          {activeWorktree ? (
            <TerminalView
              key={`wt-term-${activeWorktree.id}`}
              ptyId={`wt-term-${activeWorktree.id}`}
              cwd={activeWorktree.path}
              visible={rightTab === 'terminal'}
            />
          ) : (
            <div className="p-5 text-[13px] text-[var(--text-secondary)]">
              Выбери worktree для запуска терминала.
            </div>
          )}
        </div>
      )}
    </section>
  );
}
