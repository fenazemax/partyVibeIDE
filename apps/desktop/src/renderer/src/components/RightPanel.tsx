import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Code2,
  FileCode2,
  Folder,
  FolderOpen,
  Lock,
  Maximize2,
  PictureInPicture2,
  Radio,
  RefreshCw,
  Save,
  Send,
  Volume2,
  VolumeX,
  Wrench,
  X,
} from 'lucide-react';
import { formatDisplayHandle, type BrowserState, type FileTreeEntry } from '@partyvibe/shared';
import { streamManager } from '../services/streamManager';
import { useAdeStore, type RightTab } from '../store/adeStore';
import { useUpdateDraft } from '../store/updateDrafts';
import { AudioContextMenu, type AudioContextMenuPosition } from './AudioContextMenu';
import { BranchHealth } from './BranchHealth';
import { DiffChangesTree } from './DiffChangesTree';
import { DiffSourceControlPanel } from './DiffSourceControlPanel';
import { DiffViewer } from './DiffViewer';
import { WorktreeTerminals } from './TerminalView';
import { PinnedActivity } from './PartyThreads';
import { PredictionPanel } from './PredictionWidget';
import { BingoDrawer } from './BingoWidget';
import { ChallengeWheelDrawer } from './ChallengeWheelWidget';
import { linkedPeers, overlappingFiles } from '../store/threads';
import { formatUiError } from '../utils/errors';

const LazyCodeEditor = lazy(() => import('./CodeEditor'));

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

export function RightPanel({ visible }: { visible: boolean }) {
  const {
    activeWorktree,
    activeRemoteWorktree,
    party,
    projectLinks,
    rightTab,
    setRightTab,
    diffSummary,
    selectedDiffFile,
    fileDiffDetail,
    remoteDiffError,
    vscodeDiffTree,
    selectDiffFile,
    refreshDiffAndFiles,
    fileTree,
    openFilePath,
    openFileContent,
    openFileBinary,
    openFileDirty,
    remoteFileError,
    remoteExecOutputByWorktree,
    remoteVideoStream,
    watchingStreamWorktreeId,
    watchingStreamTitle,
    streamPiPMode,
    streamVolume,
    streamMuted,
    setStreamPiPMode,
    setStreamVolume,
    toggleStreamMute,
    stopWatchingStream,
    watchRemoteStream,
    updateWatcherActivity,
    openFile,
    setOpenFileContent,
    saveOpenFile,
    partySendChat,
  } = useAdeStore();

  const [diffMode, setDiffMode] = useState<'unified' | 'split'>('unified');
  const diffOnly = activeRemoteWorktree?.visibility === 'diff_only';
  const overlaps = overlappingFiles(diffSummary,
    activeWorktree ? linkedPeers(party, projectLinks, activeWorktree.projectId) : []);
  const [chatDrafts, setChatDrafts] = useState<Record<string, string>>({});
  useUpdateDraft('party', Object.values(chatDrafts).some(Boolean));
  const [diffListHeight, setDiffListHeight] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem('partyvibe:diffListHeight'));
      return Number.isFinite(n) && n >= 72 && n <= 440 ? n : 168;
    } catch {
      return 168;
    }
  });
  const [draggingDiffList, setDraggingDiffList] = useState(false);
  const [sourcePanelWidth, setSourcePanelWidth] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem('partyvibe:diffSourcePanelWidth'));
      return Number.isFinite(n) && n >= 180 && n <= 460 ? n : 260;
    } catch {
      return 260;
    }
  });
  const [draggingSourcePanel, setDraggingSourcePanel] = useState(false);

  const startSourcePanelResize = (startX: number) => {
    const startW = sourcePanelWidth;
    setDraggingSourcePanel(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    const onMove = (ev: MouseEvent) => {
      const next = Math.min(460, Math.max(180, Math.round(startW + ev.clientX - startX)));
      setSourcePanelWidth(next);
      try {
        localStorage.setItem('partyvibe:diffSourcePanelWidth', String(next));
      } catch {
        // ignore
      }
    };
    const onUp = () => {
      setDraggingSourcePanel(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  };

  const startDiffListResize = (startY: number) => {
    const maxHeight = Math.min(440, Math.floor(window.innerHeight / 2));
    const startH = Math.min(diffListHeight, maxHeight);
    setDraggingDiffList(true);
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';
    const onMove = (ev: MouseEvent) => {
      const dy = ev.clientY - startY;
      const next = Math.min(maxHeight, Math.max(72, startH + dy));
      setDiffListHeight(next);
      try {
        localStorage.setItem('partyvibe:diffListHeight', String(next));
      } catch {
        // ignore
      }
    };
    const onUp = () => {
      setDraggingDiffList(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  };

  const [streamMenu, setStreamMenu] = useState<{
    title: string;
    pos: AudioContextMenuPosition;
  } | null>(null);
  const closeStreamMenu = useCallback(() => setStreamMenu(null), []);
  const streamVideoRef = useRef<HTMLVideoElement | null>(null);
  const [browserState, setBrowserState] = useState<BrowserState>({
    url: 'http://localhost:5173',
    title: 'Browser',
    isLoading: false,
    canGoBack: false,
    canGoForward: false,
    cdpPort: 0,
  });
  const [urlInput, setUrlInput] = useState('http://localhost:5173');
  const browserSlotRef = useRef<HTMLDivElement | null>(null);
  const chatBottomRef = useRef<HTMLDivElement | null>(null);

  const isSpectator = Boolean(activeRemoteWorktree);
  const hasAnyWorktree = Boolean(activeWorktree || activeRemoteWorktree);
  const activeSpace = party?.spaces.find((s) => s.id === party.activeSpaceId) ?? null;
  const room = `${party?.serverUrl}:${party?.user?.id}:${activeSpace?.id}`;
  const chatInput = chatDrafts[room] ?? '';
  const setChatInput = (value: string) => setChatDrafts((prev) => ({ ...prev, [room]: value }));

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeSpace?.chatMessages.at(-1)?.id, rightTab]);

  useEffect(() => {
    if (rightTab === 'stream' && !streamPiPMode && streamVideoRef.current) {
      streamVideoRef.current.srcObject = remoteVideoStream;
      streamManager.applyAudioSettings(streamVideoRef.current);
      if (remoteVideoStream) {
        void streamVideoRef.current.play().catch(() => {});
      }
    }
  }, [rightTab, streamPiPMode, remoteVideoStream]);

  useEffect(() => {
    if (rightTab === 'stream' && !streamPiPMode) {
      streamManager.applyAudioSettings(streamVideoRef.current);
    }
  }, [rightTab, streamPiPMode, streamVolume, streamMuted]);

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
      if (!visible || rightTab !== 'browser' || !slot) {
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
  }, [visible, rightTab, activeWorktree?.id, activeRemoteWorktree?.id]);

  const activeSpaceLiveStreams = (activeSpace?.worktrees ?? []).filter(
    (w) => w.streamInfo?.active && w.isOnline && w.ownerId !== party?.user?.id,
  );
  const hasLiveStream = Boolean(
    remoteVideoStream ||
      watchingStreamWorktreeId ||
      activeRemoteWorktree?.streamInfo?.active ||
      activeSpaceLiveStreams.length > 0,
  );
  useEffect(() => {
    if (rightTab === 'stream' && !hasLiveStream) {
      setRightTab('diff');
    }
  }, [rightTab, hasLiveStream, setRightTab]);
  const activePrediction = activeSpace?.predictionState?.prediction ?? null;
  const hasActivePrediction = Boolean(
    activePrediction &&
      (activePrediction.status === 'open' || activePrediction.status === 'locked'),
  );
  const tabs: { id: RightTab; label: string; count?: number; pulse?: boolean }[] = [
    { id: 'diff', label: 'Diff', count: diffSummary.length },
    { id: 'files', label: 'Файлы' },
    { id: 'browser', label: 'Браузер' },
    { id: 'terminal', label: 'Терминал' },
    ...(hasLiveStream ? [{ id: 'stream' as const, label: 'Стрим', pulse: true }] : []),
    {
      id: 'party',
      label: 'Пати',
      count: activeSpace?.chatMessages.length,
      pulse: activeSpaceLiveStreams.length > 0 || hasActivePrediction,
    },
  ];

  return (
    <section className="flex h-full min-h-0 flex-col border-l border-[var(--border-hairline)] bg-[var(--bg-rail)]">
      {/* Clean underline tab bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-3">
        <div role="tablist" className="flex min-w-0 flex-wrap items-center gap-x-3">
          {tabs.map((t) => {
            const active = rightTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setRightTab(t.id);
                  if (t.id === 'diff' || t.id === 'files') {
                    updateWatcherActivity(t.id);
                    if (hasAnyWorktree) {
                      void refreshDiffAndFiles();
                    }
                  } else if (t.id === 'stream') {
                    updateWatcherActivity(t.id);
                  } else {
                    updateWatcherActivity('chat');
                  }
                }}
                onContextMenu={
                  t.id === 'stream' && hasLiveStream
                    ? (e) => {
                        e.preventDefault();
                        setStreamMenu({
                          title: watchingStreamTitle ?? 'Трансляция',
                          pos: { x: e.clientX, y: e.clientY },
                        });
                      }
                    : undefined
                }
                className={`relative py-2 text-[13px] font-medium transition-colors duration-150 ${
                  active
                    ? 'text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  {t.pulse && <Radio className="h-3 w-3 animate-pulse text-[var(--accent)]" />}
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

        {(rightTab === 'diff' || rightTab === 'files') && hasAnyWorktree && (
          <div className="flex shrink-0 items-center gap-1">
            {rightTab === 'files' && activeWorktree && !isSpectator && (
              <>
                <button
                  type="button"
                  onClick={() => void window.partyvibe.openInEditor(activeWorktree.path, 'code')}
                  className="rounded p-1.5 text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  title="Открыть в VS Code"
                  aria-label="Открыть в VS Code"
                >
                  <Code2 className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => void window.partyvibe.openPath(activeWorktree.path)}
                  className="rounded p-1.5 text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  title="Открыть папку в проводнике"
                  aria-label="Открыть папку в проводнике"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => void refreshDiffAndFiles()}
              className="rounded p-1.5 text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title="Обновить"
              aria-label="Обновить"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* DIFF TAB */}
      {rightTab === 'diff' && (
        <div className="flex min-h-0 flex-1 flex-col">
          {activeWorktree && !activeRemoteWorktree && (
            <BranchHealth key={activeWorktree.id} worktree={activeWorktree} />
          )}
          {!hasAnyWorktree ? (
            <div className="p-5 text-[13px] text-[var(--text-secondary)]">
              Выбери worktree слева для просмотра изменений.
            </div>
          ) : vscodeDiffTree && activeWorktree && !activeRemoteWorktree ? (
            <div className="flex min-h-0 flex-1">
              <div
                style={{ width: sourcePanelWidth, maxWidth: '65%' }}
                className="flex min-w-0 shrink-0 flex-col border-r border-[var(--border-hairline)]"
              >
                <div className="min-h-0 flex-1 overflow-y-auto p-2">
                  {overlaps.size > 0 && (
                    <div className="px-2 py-1 text-[12px] text-[var(--sem-warn)]">
                      Общих файлов по последним данным: {overlaps.size}. Проверь изменения перед слиянием.
                    </div>
                  )}
                  <DiffSourceControlPanel
                    worktree={activeWorktree}
                    files={diffSummary}
                    selectedPath={selectedDiffFile?.path ?? null}
                    overlaps={overlaps}
                    onSelect={(file) => void selectDiffFile(file)}
                    onCommitted={() => refreshDiffAndFiles()}
                  />
                </div>
              </div>
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Изменить ширину панели изменений"
                onMouseDown={(e) => {
                  if (e.button !== 0) return;
                  e.preventDefault();
                  startSourcePanelResize(e.clientX);
                }}
                className={`w-1 shrink-0 cursor-col-resize transition-colors duration-150 ${
                  draggingSourcePanel
                    ? 'bg-[var(--accent)]'
                    : 'bg-transparent hover:bg-[var(--accent)]/60'
                }`}
              />
              <DiffViewer
                detail={fileDiffDetail}
                fallbackPath={selectedDiffFile?.path}
                remoteError={remoteDiffError}
                diffOnly={diffOnly}
                mode={diffMode}
                onModeChange={setDiffMode}
              />
            </div>
          ) : diffSummary.length === 0 ? (
            <div className="p-5 text-[13px] text-[var(--text-secondary)]">
              {activeRemoteWorktree && !activeRemoteWorktree.isOnline
                ? 'Владелец worktree сейчас офлайн, живой Diff недоступен.'
                : 'Рабочее дерево чистое, незакоммиченных изменений нет.'}
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              <div
                style={{ height: diffListHeight, maxHeight: '50vh' }}
                className="shrink-0 space-y-0.5 overflow-y-auto p-2"
              >
                {overlaps.size > 0 && (
                  <div className="px-2 py-1 text-[12px] text-[var(--sem-warn)]">
                    Общих файлов по последним данным: {overlaps.size}. Проверь изменения перед слиянием.
                  </div>
                )}
                {vscodeDiffTree ? (
                  <DiffChangesTree
                    files={diffSummary}
                    selectedPath={selectedDiffFile?.path ?? null}
                    overlaps={overlaps}
                    onSelect={(file) => void selectDiffFile(file)}
                  />
                ) : diffSummary.map((f) => (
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
                      {overlaps.has(f.path) && (
                        <span title={overlaps.get(f.path)?.join('\n')}
                          className="max-w-32 truncate text-[11px] text-[var(--sem-warn)]">
                          {overlaps.get(f.path)?.[0]}
                        </span>
                      )}
                      {f.isSecret && <Lock className="h-3 w-3 shrink-0 text-[var(--sem-warn)]" />}
                    </span>
                    <span className="shrink-0 font-mono-code tabular text-[12px]">
                      <span className="text-[var(--sem-add)]">+{f.additions}</span>{' '}
                      <span className="text-[var(--sem-del)]">-{f.deletions}</span>
                    </span>
                  </button>
                ))}
              </div>

              <div
                role="separator"
                aria-orientation="horizontal"
                aria-label="Изменить высоту списка файлов Diff"
                onMouseDown={(e) => {
                  if (e.button !== 0) return;
                  e.preventDefault();
                  startDiffListResize(e.clientY);
                }}
                className={`h-1 shrink-0 cursor-row-resize border-t border-[var(--border-hairline)] transition-colors duration-150 ${
                  draggingDiffList
                    ? 'bg-[var(--accent)]'
                    : 'bg-transparent hover:bg-[var(--accent)]/60'
                }`}
              />

              <DiffViewer
                detail={fileDiffDetail}
                fallbackPath={selectedDiffFile?.path}
                remoteError={remoteDiffError}
                diffOnly={diffOnly}
                mode={diffMode}
                onModeChange={setDiffMode}
              />
            </div>
          )}
        </div>
      )}

      {/* FILES TAB */}
      {rightTab === 'files' && (
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(110px,37%)_minmax(0,1fr)]">
          <div className="overflow-y-auto border-r border-[var(--border-hairline)] p-2">
            {fileTree.length === 0 ? (
              <div className="p-2 text-[13px] text-[var(--text-muted)]">
                {diffOnly ? 'Доступен только Diff' : activeRemoteWorktree && !activeRemoteWorktree.isOnline
                  ? 'Офлайн'
                  : 'Нет файлов'}
              </div>
            ) : (
              fileTree.map((entry) => (
                <FileTreeNode
                  key={entry.path}
                  entry={entry}
                  depth={0}
                  selectedPath={openFilePath}
                  onSelect={(p) => void openFile(p)}
                />
              ))
            )}
          </div>
          <div className="flex min-h-0 min-w-0 flex-col bg-[var(--bg-canvas)]">
            {openFilePath ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-1 border-b border-[var(--border-hairline)] px-2 py-2 text-[13px]">
                  <span className="truncate font-mono-code text-[12px] text-[var(--text-primary)]">
                    {openFilePath} {openFileDirty ? '*' : ''}
                  </span>
                  {!isSpectator ? (
                    <button
                      type="button"
                      disabled={!openFileDirty || openFileBinary}
                      onClick={() => void saveOpenFile()}
                      className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-2.5 py-1 text-[12px] font-medium text-white transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-35"
                    >
                      <Save className="h-3.5 w-3.5" />
                      Сохранить
                    </button>
                  ) : (
                    <span className="text-[12px] text-[var(--text-muted)]">Только чтение</span>
                  )}
                </div>
                {remoteFileError ? (
                  <div className="p-4 text-[13px] text-[var(--sem-warn)]">{remoteFileError}</div>
                ) : openFileBinary ? (
                  <div className="p-4 text-[13px] text-[var(--text-muted)]">Бинарный файл</div>
                ) : (
                  <Suspense
                    fallback={
                      <div className="flex flex-1 items-center justify-center p-4 text-[12.5px] text-[var(--text-muted)]">
                        Загрузка редактора…
                      </div>
                    }
                  >
                    <LazyCodeEditor
                      path={openFilePath}
                      value={openFileContent}
                      readOnly={isSpectator}
                      onChange={isSpectator ? undefined : setOpenFileContent}
                      onSave={isSpectator ? undefined : () => void saveOpenFile()}
                    />
                  </Suspense>
                )}
              </>
            ) : (
              <div className="p-5 text-[13px] text-[var(--text-secondary)]">
                Выбери файл слева для просмотра{isSpectator ? '' : ' или правки'}.
              </div>
            )}
          </div>
        </div>
      )}

      {/* BROWSER TAB */}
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
              className="min-w-0 flex-1"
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
              title={browserState.cdpPort ? `DevTools (CDP :${browserState.cdpPort})` : 'DevTools'}
            >
              <Wrench className="h-3.5 w-3.5" />
            </button>
          </div>
          <div ref={browserSlotRef} className="min-h-0 flex-1 bg-[var(--bg-canvas)]" />
        </div>
      )}

      {/* TERMINAL TAB */}
      <WorktreeTerminals panel="shell" />
      {rightTab === 'terminal' && !activeWorktree && (
        <div className="min-h-0 flex-1">
          {activeRemoteWorktree && (diffOnly || !activeRemoteWorktree.isOnline) ? (
            <div className="p-5 text-[13px] text-[var(--text-secondary)]">
              {diffOnly ? 'Для этого worktree доступна только вкладка Diff.' : 'Владелец worktree сейчас офлайн.'}
            </div>
          ) : activeRemoteWorktree ? (
            <div className="flex h-full flex-col bg-[var(--bg-canvas)]">
              <div className="border-b border-[var(--border-hairline)] px-4 py-2 text-[12px] text-[var(--text-secondary)]">
                Вывод скриптов · {formatDisplayHandle(activeRemoteWorktree.ownerHandle, Boolean(party?.user?.anonymousMode))}
              </div>
              <pre className="min-h-0 flex-1 overflow-auto p-4 font-mono-code text-[12px] leading-5 text-[var(--text-primary)] whitespace-pre-wrap">
                {remoteExecOutputByWorktree[activeRemoteWorktree.id] ||
                  (activeRemoteWorktree.whitelistedScripts.length
                    ? 'Выбери скрипт npm run и запроси запуск у владельца.'
                    : 'Владелец не открыл доступ к скриптам. Для своего терминала выбери локальный worktree.')}
              </pre>
            </div>
          ) : (
            <div className="p-5 text-[13px] text-[var(--text-secondary)]">
              Выбери свой worktree для запуска терминала.
            </div>
          )}
        </div>
      )}

      {/* STREAM TAB */}
      {rightTab === 'stream' && (
        <div className="flex min-h-0 flex-1 flex-col bg-[var(--bg-canvas)]">
          {remoteVideoStream && !streamPiPMode ? (
            <>
              <div
                onContextMenu={(e) => {
                  e.preventDefault();
                  setStreamMenu({
                    title: watchingStreamTitle ?? 'Трансляция',
                    pos: { x: e.clientX, y: e.clientY },
                  });
                }}
                className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-2 text-[13px]"
              >
                <span className="flex items-center gap-2 truncate font-medium text-[var(--text-primary)]">
                  <Radio className="h-3.5 w-3.5 animate-pulse text-[var(--accent)]" />
                  <span className="truncate">{watchingStreamTitle ?? 'Трансляция'}</span>
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={toggleStreamMute}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setStreamMenu({
                        title: watchingStreamTitle ?? 'Трансляция',
                        pos: { x: e.clientX, y: e.clientY },
                      });
                    }}
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-1.5 transition-colors duration-150 hover:bg-[var(--bg-hover)] ${
                      streamMuted || streamVolume === 0
                        ? 'text-[var(--sem-del)]'
                        : 'text-[var(--text-secondary)]'
                    }`}
                    title={
                      streamMuted || streamVolume === 0
                        ? 'Включить звук (ПКМ для громкости)'
                        : `Выключить звук · ${streamVolume}% (ПКМ для громкости)`
                    }
                  >
                    {streamMuted || streamVolume === 0 ? (
                      <VolumeX className="h-3.5 w-3.5" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5" />
                    )}
                    {!streamMuted && streamVolume > 0 && streamVolume !== 100 && (
                      <span className="tabular font-mono-code text-[11px] text-[var(--text-muted)]">
                        {streamVolume}%
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setStreamPiPMode(true)}
                    className="rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    title="Свернуть в плавающее мини-окно (PiP)"
                  >
                    <PictureInPicture2 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void streamVideoRef.current?.requestFullscreen?.()}
                    className="rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    title="На весь экран"
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={stopWatchingStream}
                    className="rounded p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--sem-del)]"
                    title="Отключиться от стрима"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <div
                onContextMenu={(e) => {
                  e.preventDefault();
                  setStreamMenu({
                    title: watchingStreamTitle ?? 'Трансляция',
                    pos: { x: e.clientX, y: e.clientY },
                  });
                }}
                className="flex min-h-0 flex-1 items-center justify-center bg-black"
              >
                <video
                  ref={streamVideoRef}
                  autoPlay
                  playsInline
                  muted={streamMuted}
                  onLoadedMetadata={(e) => {
                    streamManager.applyAudioSettings(e.currentTarget);
                    void e.currentTarget.play().catch(() => {});
                  }}
                  className="h-full w-full object-contain"
                />
              </div>
            </>
          ) : remoteVideoStream && streamPiPMode ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-[13px] text-[var(--text-secondary)]">
              <p>Стрим открыт в плавающем мини-окне (PiP).</p>
              <button
                type="button"
                onClick={() => setStreamPiPMode(false)}
                className="rounded-md bg-[var(--bg-elevated)] px-3 py-1.5 text-[var(--text-primary)] ring-1 ring-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
              >
                Вернуть во вкладку
              </button>
            </div>
          ) : watchingStreamWorktreeId && !remoteVideoStream ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-[13px] text-[var(--text-secondary)]">
              <RefreshCw className="h-6 w-6 animate-spin text-[var(--accent)]" />
              <div className="text-[14px] font-medium text-[var(--text-primary)]">
                Подключение к стриму: {watchingStreamTitle ?? '...'}
              </div>
              <p className="max-w-xs text-[12px] text-[var(--text-muted)]">
                Устанавливаем P2P/TURN видеоканал…
              </p>
              <button
                type="button"
                onClick={stopWatchingStream}
                className="rounded-md border border-[var(--border-strong)] px-3 py-1 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
              >
                Отмена
              </button>
            </div>
          ) : activeSpaceLiveStreams.length > 0 ? (
            <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-5">
              <div className="text-[13px] font-medium text-[var(--text-secondary)]">
                Активные трансляции в комнате ({activeSpaceLiveStreams.length})
              </div>
              {activeSpaceLiveStreams.map((wt) => {
                const streamLabel = `${wt.ownerHandle.split('#')[0]} · ${wt.streamInfo!.title}`;
                return (
                <div
                  key={wt.id}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setStreamMenu({
                      title: streamLabel,
                      pos: { x: e.clientX, y: e.clientY },
                    });
                  }}
                  className="flex flex-col gap-3 rounded-lg border border-[var(--accent)]/35 bg-[var(--bg-elevated)]/60 p-4"
                >
                  <div className="flex items-center gap-2 text-[14px] font-medium text-[var(--text-primary)]">
                    <Radio className="h-4 w-4 shrink-0 animate-pulse text-[var(--accent)]" />
                    <span className="truncate">{streamLabel}</span>
                  </div>
                  <div className="text-[12px] text-[var(--text-muted)]">
                    Проект: {wt.projectName} ({wt.branch}) · {wt.streamInfo!.quality}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => watchRemoteStream(wt.id, streamLabel, false)}
                      className="rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-[13px] font-medium text-white transition-colors duration-150 hover:bg-[var(--accent-hover)]"
                    >
                      Смотреть здесь
                    </button>
                    <button
                      type="button"
                      onClick={() => watchRemoteStream(wt.id, streamLabel, true)}
                      className="rounded-md border border-[var(--border-strong)] px-3 py-1.5 text-[13px] text-[var(--text-primary)] transition-colors duration-150 hover:bg-[var(--bg-hover)]"
                    >
                      Открыть в PiP
                    </button>
                  </div>
                </div>
                );
              })}
            </div>
          ) : (
            <div className="p-5 text-[13px] text-[var(--text-secondary)]">
              Активной трансляции нет. Нажми «Стрим» в шапке своего worktree, чтобы показать окно
              Godot, игры или браузера друзьям.
            </div>
          )}
        </div>
      )}

      {/* PARTY CHAT TAB */}
      {rightTab === 'party' && (
        <div className="flex min-h-0 flex-1 flex-col bg-[var(--bg-canvas)]">
          {!activeSpace ? (
            <div className="p-5 text-[13px] text-[var(--text-secondary)]">
              Войди во вкладку «Пати» слева, чтобы открыть общий чат пространства.
            </div>
          ) : (
            <>
              {activeSpaceLiveStreams.length > 0 && (
                <div className="shrink-0 space-y-1.5 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)]/70 px-3.5 py-2.5">
                  <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--accent)]">
                    <Radio className="h-3.5 w-3.5 animate-pulse" />
                    <span>Активные стримы ({activeSpaceLiveStreams.length})</span>
                  </div>
                  {activeSpaceLiveStreams.map((wt) => {
                    const streamLabel = `${wt.ownerHandle.split('#')[0]} · ${wt.streamInfo!.title}`;
                    return (
                      <div
                        key={wt.id}
                        className="flex items-center justify-between gap-2 rounded-md border border-[var(--accent)]/30 bg-[var(--bg-elevated)]/70 px-2.5 py-1.5 text-[12.5px]"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium text-[var(--text-primary)]">
                            {streamLabel}
                          </div>
                          <div className="truncate text-[11px] text-[var(--text-muted)]">
                            {wt.projectName} ({wt.branch}) · {wt.streamInfo!.quality}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => watchRemoteStream(wt.id, streamLabel, true)}
                          className="shrink-0 rounded-md bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-medium text-white transition-colors duration-150 hover:bg-[var(--accent-hover)]"
                        >
                          Смотреть
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
              <PredictionPanel space={activeSpace} />
              <BingoDrawer space={activeSpace} />
              <ChallengeWheelDrawer space={activeSpace} />
              <PinnedActivity />
              <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 space-y-3">
                {activeSpace.chatMessages.length === 0 ? (
                  <div className="text-[13px] text-[var(--text-muted)]">
                    Чат пространства «{activeSpace.name}» пуст. Напиши что-нибудь друзьям.
                  </div>
                ) : (
                  activeSpace.chatMessages.map((m) => (
                    <div key={m.id} className="space-y-0.5 text-[13px]">
                      <div className="flex items-baseline gap-2">
                        <span className="font-semibold" style={{ color: m.authorColor }}>
                          {formatDisplayHandle(m.authorHandle, Boolean(party?.user?.anonymousMode))}
                        </span>
                        <span className="tabular text-[11px] text-[var(--text-muted)]">
                          {new Date(m.createdAt).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                      <div className="leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap">
                        {m.text}
                      </div>
                    </div>
                  ))
                )}
                <div ref={chatBottomRef} />
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!chatInput.trim() || !party?.connected) return;
                  void partySendChat(chatInput)
                    .then(() => setChatDrafts((prev) => prev[room] === chatInput ? { ...prev, [room]: '' } : prev))
                    .catch((err) => useAdeStore.getState().setToast(
                      formatUiError(err, { action: 'отправить сообщение в Пати' }),
                    ));
                }}
                className="flex gap-2 border-t border-[var(--border-hairline)] p-3"
              >
                <input
                  type="text"
                  value={chatInput}
                  maxLength={2000}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder={party?.connected ? `Написать в ${activeSpace.name}...` : 'Ожидание подключения…'}
                  className="min-w-0 flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!chatInput.trim() || !party?.connected}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] disabled:opacity-35"
                >
                  <Send className="h-4 w-4" />
                </button>
              </form>
            </>
          )}
        </div>
      )}
      <AudioContextMenu
        open={streamMenu !== null}
        position={streamMenu?.pos ?? null}
        title={streamMenu?.title ?? 'Трансляция'}
        volume={streamVolume}
        muted={streamMuted}
        onVolumeChange={setStreamVolume}
        onToggleMute={toggleStreamMute}
        onClose={closeStreamMenu}
      />
    </section>
  );
}
