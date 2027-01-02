import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Code2,
  ExternalLink,
  FileCode2,
  Folder,
  FolderOpen,
  Lock,
  Maximize,
  PictureInPicture2,
  Radio,
  RefreshCw,
  Save,
  Volume2,
  VolumeX,
  Wrench,
  X,
} from 'lucide-react';
import {
  formatDisplayHandle,
  normalizeReviewFilePath,
  type BrowserState,
  type FileTreeEntry,
} from '@partyvibe/shared';
import { streamManager } from '../services/streamManager';
import { streamPopout } from '../services/streamPopout';
import { useAdeStore, type RightTab } from '../store/adeStore';
import { useReaderStore } from '../store/readerStore';
import { AudioContextMenu, type AudioContextMenuPosition } from './AudioContextMenu';
import { StreamDisplayMenu } from './StreamDisplayMenu';
import { BranchHealth } from './BranchHealth';
import { DiffChangesTree } from './DiffChangesTree';
import { DiffSourceControlPanel } from './DiffSourceControlPanel';
import { DiffViewer } from './DiffViewer';
import {
  ReviewLaunchButton,
  ReviewStatusBanner,
  type DisplayReviewFinding,
} from './ReviewControls';
import { WorktreeTerminals } from './TerminalView';
import { linkedPeers, overlappingFiles } from '../store/threads';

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
    agents,
    defaultAgent,
    sessionsByWorktree,
    activeSessionIdByWorktree,
    sideCommentsByWorktree,
    reviewByWorktree,
    setReviewState,
    startWorktreeReview,
    cancelWorktreeReview,
    toggleReviewFindingResolved,
    fixReviewFinding,
    selectWorktree,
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
  } = useAdeStore();

  const [diffMode, setDiffMode] = useState<'unified' | 'split'>('unified');
  const diffOnly = activeRemoteWorktree?.visibility === 'diff_only';
  const overlaps = overlappingFiles(diffSummary,
    activeWorktree ? linkedPeers(party, projectLinks, activeWorktree.projectId) : []);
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

  const isSpectator = Boolean(activeRemoteWorktree);
  const hasAnyWorktree = Boolean(activeWorktree || activeRemoteWorktree);
  const activeSpace = party?.spaces.find((s) => s.id === party.activeSpaceId) ?? null;

  const activeWorktreeId = activeWorktree?.id ?? null;

  useEffect(() => {
    if (!activeWorktreeId || isSpectator) return;
    void window.partyvibe
      .reviewGetState?.(activeWorktreeId)
      .then((st) => {
        if (st) setReviewState(st);
      })
      .catch(() => {});
  }, [activeWorktreeId, isSpectator, setReviewState]);

  const activeWorktreeReview =
    activeWorktree && !isSpectator ? (reviewByWorktree[activeWorktree.id] ?? null) : null;

  const activeMainSession = useMemo(() => {
    if (!activeWorktreeId) return null;
    const activeSessions = sessionsByWorktree[activeWorktreeId] ?? [];
    const activeSessionId = activeSessionIdByWorktree[activeWorktreeId];
    const cur = activeSessions.find((s) => s.id === activeSessionId) ?? activeSessions[0];
    if (cur?.sessionKind === 'helper' && cur.parentSessionId) {
      return activeSessions.find((s) => s.id === cur.parentSessionId) ?? cur;
    }
    return cur ?? null;
  }, [activeWorktreeId, sessionsByWorktree, activeSessionIdByWorktree]);

  const displayReviewFindings: DisplayReviewFinding[] = useMemo(() => {
    if (activeRemoteWorktree) {
      const comments = sideCommentsByWorktree[activeRemoteWorktree.id] ?? [];
      return comments
        .filter((c) => c.anchorType === 'diff_line' && Boolean(c.reviewMeta))
        .map((c) => ({
          id: c.id,
          file: c.reviewMeta!.file,
          line: c.reviewMeta!.line,
          severity: c.reviewMeta!.severity,
          message: c.text,
          suggestion: c.reviewMeta!.suggestion,
          stale: c.reviewMeta!.stale,
          resolved: c.reviewMeta!.resolved,
          authorHandle: formatDisplayHandle(
            c.authorHandle,
            Boolean(party?.user?.anonymousMode),
          ),
        }));
    }
    if (!activeWorktreeReview?.result) return [];
    const stale = Boolean(activeWorktreeReview.stale);
    return activeWorktreeReview.result.findings.map((f) => ({
      ...f,
      stale,
    }));
  }, [activeRemoteWorktree, sideCommentsByWorktree, activeWorktreeReview, party?.user?.anonymousMode]);

  const findingCountsByFile = useMemo(() => {
    const map = new Map<string, number>();
    for (const f of displayReviewFindings) {
      const key = normalizeReviewFilePath(f.file);
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  }, [displayReviewFindings]);

  useEffect(() => {
    if (rightTab === 'stream' && !streamPiPMode && streamVideoRef.current) {
      streamVideoRef.current.srcObject = remoteVideoStream;
      streamManager.applyAudioSettings(streamVideoRef.current);
      if (remoteVideoStream) {
        void streamVideoRef.current.play().catch(() => {});
      }
    }
  }, [rightTab, streamPiPMode, remoteVideoStream]);

  const [streamPoppedOut, setStreamPoppedOut] = useState(() => streamPopout.isOpen());

  useEffect(() => {
    return streamPopout.subscribe((open) => setStreamPoppedOut(open));
  }, []);

  useEffect(() => {
    if (!remoteVideoStream) {
      streamPopout.close();
    } else if (streamPoppedOut) {
      streamPopout.updateStream(remoteVideoStream, watchingStreamTitle ?? 'Трансляция');
    }
  }, [remoteVideoStream, watchingStreamTitle, streamPoppedOut]);

  useEffect(() => {
    if (rightTab === 'stream' && !streamPiPMode && !streamPoppedOut) {
      streamManager.applyAudioSettings(streamVideoRef.current);
    }
  }, [rightTab, streamPiPMode, streamPoppedOut, streamVolume, streamMuted]);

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
  const tabs: { id: RightTab; label: string; count?: number; pulse?: boolean }[] = [
    { id: 'diff', label: 'Diff', count: diffSummary.length },
    { id: 'files', label: 'Файлы' },
    { id: 'browser', label: 'Браузер' },
    { id: 'terminal', label: 'Терминал' },
    ...(hasLiveStream ? [{ id: 'stream' as const, label: 'Стрим', pulse: true }] : []),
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
            {rightTab === 'diff' && activeWorktree && !isSpectator && (
              <ReviewLaunchButton
                worktreePath={activeWorktree.path}
                agents={agents}
                defaultAgent={activeMainSession?.agentType ?? defaultAgent}
                defaultModel={activeMainSession?.model ?? ''}
                defaultEffort={(activeMainSession?.effort as '' | 'low' | 'medium' | 'high' | 'xhigh' | 'max') ?? ''}
                disabled={diffSummary.length === 0}
                reviewState={activeWorktreeReview}
                onStart={async (opts) => {
                  await startWorktreeReview(opts);
                }}
                onCancel={async () => {
                  await cancelWorktreeReview();
                }}
              />
            )}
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
          <ReviewStatusBanner
            reviewState={activeWorktreeReview}
            remoteFindings={isSpectator ? displayReviewFindings : undefined}
            onRetry={
              activeWorktree && !isSpectator
                ? () => {
                    void startWorktreeReview();
                  }
                : undefined
            }
            onOpenHelper={
              activeWorktree && !isSpectator
                ? (helperSessionId) => {
                    void selectWorktree(activeWorktree, { id: helperSessionId });
                  }
                : undefined
            }
          />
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
                findings={displayReviewFindings}
                canFixFindings={!isSpectator}
                onFixFinding={(finding) => void fixReviewFinding(finding)}
                onToggleFindingResolved={(findingId) => void toggleReviewFindingResolved(findingId)}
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
                    <span className="flex shrink-0 items-center gap-1.5 font-mono-code tabular text-[12px]">
                      {(findingCountsByFile.get(normalizeReviewFilePath(f.path)) ?? 0) > 0 && (
                        <span
                          className="rounded bg-[var(--accent-soft)] px-1 text-[11px] font-medium text-[var(--accent)]"
                          title="Замечаний ревью"
                        >
                          {findingCountsByFile.get(normalizeReviewFilePath(f.path))}
                        </span>
                      )}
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
                findings={displayReviewFindings}
                canFixFindings={!isSpectator}
                onFixFinding={(finding) => void fixReviewFinding(finding)}
                onToggleFindingResolved={(findingId) => void toggleReviewFindingResolved(findingId)}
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
                  <div className="flex items-center gap-1.5">
                    {!openFileBinary && !remoteFileError && (
                      <button
                        type="button"
                        onClick={() => {
                          if (!isSpectator && activeWorktree) {
                            const sep = activeWorktree.path.includes('\\') ? '\\' : '/';
                            const cleanRoot = activeWorktree.path.replace(/[\\/]+$/, '');
                            const cleanRel = openFilePath.replace(/^[\\/]+/, '').replace(/[\\/]/g, sep);
                            void useReaderStore.getState().openLocalFile(`${cleanRoot}${sep}${cleanRel}`, {
                              displayPath: openFilePath,
                            });
                          } else if (activeRemoteWorktree) {
                            const parts = openFilePath.split('/');
                            const fileName = parts[parts.length - 1] ?? openFilePath;
                            useReaderStore.getState().openRemoteFile({
                              path: openFilePath,
                              name: fileName,
                              content: openFileContent,
                              isBinary: openFileBinary,
                              worktreeLabel: `${formatDisplayHandle(activeRemoteWorktree.ownerHandle, Boolean(party?.user?.anonymousMode))} · ${activeRemoteWorktree.projectName}`,
                            });
                          }
                        }}
                        title="Открыть в плавающем ридере"
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 text-[12px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        <BookOpen className="size-3.5" />
                        <span>В ридер</span>
                      </button>
                    )}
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
                  <StreamDisplayMenu
                    buttonClassName="rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    onSelectDisplay={(displayId, fs) => {
                      if (!remoteVideoStream) return;
                      streamPopout.open({
                        stream: remoteVideoStream,
                        title: watchingStreamTitle ?? 'Трансляция',
                        displayId,
                        fullscreen: fs,
                      });
                    }}
                    onOpenWindowed={() => {
                      if (!remoteVideoStream) return;
                      streamPopout.open({
                        stream: remoteVideoStream,
                        title: watchingStreamTitle ?? 'Трансляция',
                        fullscreen: false,
                      });
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!remoteVideoStream) return;
                      streamPopout.open({
                        stream: remoteVideoStream,
                        title: watchingStreamTitle ?? 'Трансляция',
                        fullscreen: false,
                      });
                    }}
                    className="rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    title="Вынести в отдельное окно"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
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
                    onClick={() => {
                      if (!remoteVideoStream) return;
                      streamPopout.open({
                        stream: remoteVideoStream,
                        title: watchingStreamTitle ?? 'Трансляция',
                        fullscreen: true,
                      });
                    }}
                    className="rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    title="На весь экран (или двойной клик по видео)"
                  >
                    <Maximize className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      streamPopout.close();
                      stopWatchingStream();
                    }}
                    className="rounded p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--sem-del)]"
                    title="Отключиться от стрима"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              {streamPoppedOut ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-[13px] text-[var(--text-secondary)]">
                  <p>Стрим открыт в отдельном окне.</p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => streamPopout.focus()}
                      className="rounded-md bg-[var(--bg-elevated)] px-3 py-1.5 text-[var(--text-primary)] ring-1 ring-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
                    >
                      Показать окно
                    </button>
                    <button
                      type="button"
                      onClick={() => streamPopout.close()}
                      className="rounded-md border border-[var(--border-strong)] px-3 py-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      Вернуть во вкладку
                    </button>
                  </div>
                </div>
              ) : (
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
                    controls={false}
                    disablePictureInPicture
                    muted={streamMuted}
                    onDoubleClick={() => {
                      if (!remoteVideoStream) return;
                      streamPopout.open({
                        stream: remoteVideoStream,
                        title: watchingStreamTitle ?? 'Трансляция',
                        fullscreen: true,
                      });
                    }}
                    onPause={(e) => {
                      if (remoteVideoStream?.active && !streamPoppedOut && !streamPiPMode) {
                        void e.currentTarget.play().catch(() => {});
                      }
                    }}
                    onLoadedMetadata={(e) => {
                      streamManager.applyAudioSettings(e.currentTarget);
                      void e.currentTarget.play().catch(() => {});
                    }}
                    className="h-full w-full object-contain"
                  />
                </div>
              )}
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
