import { useEffect, useState } from 'react';
import { BookOpen, MessageSquare, PanelLeft, PanelRight, X } from 'lucide-react';
import { formatDisplayHandle } from '@partyvibe/shared';
import { Sidebar } from './components/Sidebar';
import { AgentWorkspace } from './components/AgentWorkspace';
import { DesktopUpdate, DesktopUpdateToast } from './components/DesktopUpdate';
import { TITLEBAR_HEIGHT } from '../../preload/window-chrome';
import { RightPanel } from './components/RightPanel';
import { ProfileModal, type SettingsPage } from './components/ProfileModal';
import { ConfirmDialog } from './components/ConfirmDialog';
import { RelayRestart } from './components/RelayRestart';
import { FloatingStreamPiP } from './components/FloatingStreamPiP';
import { FloatingReader } from './components/FloatingReader';
import { UiSetupModal } from './components/UiSetupModal';
import { WorkflowsModal } from './components/WorkflowsModal';
import { SoundboardFloatingPill, SoundboardPopover } from './components/SoundboardPopover';
import { UserAvatar } from './components/UserAvatar';
import { WorkspaceHeaderControls } from './components/WorkspaceHeaderControls';
import { voiceManager } from './services/voiceManager';
import { unlockNotificationSounds } from './services/notificationSounds';
import { useAdeStore } from './store/adeStore';
import { useReaderStore } from './store/readerStore';
import { applyThemeToDocument } from './themes';

const SPLITTER_WIDTH = 4;
const MIN_WORKSPACE_WIDTH = 400;

function savedPaneWidth(key: string, min: number, max: number) {
  try {
    const width = Number(localStorage.getItem(key));
    return width >= min && width <= max ? width : null;
  } catch {
    return null;
  }
}

function ReaderHeaderButton() {
  const open = useReaderStore((s) => s.open);
  const minimized = useReaderStore((s) => s.minimized);
  const tabCount = useReaderStore((s) => s.tabs.length);
  const toggleOpen = useReaderStore((s) => s.toggleOpen);
  const active = open && !minimized;

  return (
    <button
      type="button"
      onClick={toggleOpen}
      aria-label="Плавающий ридер документов"
      aria-pressed={active}
      title="Плавающий ридер (Ctrl+Shift+R)"
      className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-[12px] font-medium transition-colors duration-150 ${
        active
          ? 'border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--text-primary)]'
          : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)]/60 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
      }`}
    >
      <BookOpen className="size-3.5 shrink-0" />
      <span className="hidden lg:inline">Ридер</span>
      {tabCount > 0 && (
        <span className="rounded bg-[var(--bg-hover)] px-1 font-mono-code text-[11px] tabular text-[var(--text-secondary)]">
          {tabCount}
        </span>
      )}
    </button>
  );
}

export function App() {
  const {
    loadInitial,
    pushAgentEvent,
    handleOpenCodeInbox,
    refreshDiffAndFiles,
    setCodeGraphStatus,
    setPartySnapshot,
    handlePartyEvent,
    activeWorktree,
    activeRemoteWorktree,
    projects,
    party,
    relayRestart,
    sidebarSection,
    partyChatPoppedOut,
    partyChatUnread,
    partyChatOpenRequestId,
    setPartyChatPoppedOut,
    openPartyChat,
    soundboardOpen,
    setSoundboardOpen,
    remoteVideoStream,
    watchingStreamTitle,
    streamPiPMode,
    setStreamPiPMode,
    stopWatchingStream,
    setVoiceSpeakingUserIds,
    openNotificationTarget,
    toast,
    setToast,
  } = useAdeStore();

  const [profileOpen, setProfileOpen] = useState(false);
  const [profileInitialPage, setProfileInitialPage] = useState<SettingsPage>('profile');
  const [updateOpen, setUpdateOpen] = useState(false);
  const [sidebar, setSidebar] = useState(true);
  const [panel, setPanel] = useState(true);
  useEffect(() => {
    if (partyChatOpenRequestId > 0) setSidebar(true);
  }, [partyChatOpenRequestId]);
  const [viewportWidth, setViewportWidth] = useState(window.innerWidth);
  const [sidebarWidth, setSidebarWidth] = useState(() => savedPaneWidth('partyvibe:sidebarWidth', 200, 480));
  const [rightPanelWidth, setRightPanelWidth] = useState(() => savedPaneWidth('partyvibe:rightPanelWidth', 320, 820));
  const [draggingPane, setDraggingPane] = useState<'left' | 'right' | null>(null);
  const [platform, setPlatform] = useState<string>('win32');
  const [tuiEnabled, setTuiEnabled] = useState(false);

  const themeId = useAdeStore((s) => s.themeId);
  useEffect(() => {
    applyThemeToDocument(themeId);
  }, [themeId]);

  // Background Usage polling every 300s (runs even when Usage popover is closed).
  const refreshAgentUsage = useAdeStore((s) => s.refreshAgentUsage);
  useEffect(() => {
    const id = window.setInterval(() => {
      void refreshAgentUsage();
    }, 300_000);
    return () => window.clearInterval(id);
  }, [refreshAgentUsage]);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Limit the rendered widths, not the saved preferences, when the window shrinks.
  const leftGrip = sidebar ? SPLITTER_WIDTH : 0;
  const rightGrip = panel ? SPLITTER_WIDTH : 0;
  const paneSpace = viewportWidth - MIN_WORKSPACE_WIDTH - leftGrip - rightGrip;
  const maxLeft = Math.max(200, Math.min(480, paneSpace - (panel ? 320 : 0)));
  const defaultLeft = Math.max(212, Math.min(260, Math.round(viewportWidth * 0.18)));
  const leftWidth = sidebar ? Math.min(maxLeft, sidebarWidth ?? defaultLeft) : 0;
  const maxRight = Math.max(320, Math.min(820, Math.floor(viewportWidth * 0.58), paneSpace - leftWidth));
  const defaultRight = Math.max(320, Math.min(490, Math.round(viewportWidth * 0.33)));
  const rightWidth = panel ? Math.min(maxRight, rightPanelWidth ?? defaultRight) : 0;

  const startPaneResize = (pane: 'left' | 'right', startX: number) => {
    const left = pane === 'left';
    const startWidth = left ? leftWidth : rightWidth;
    const setWidth = left ? setSidebarWidth : setRightPanelWidth;
    const key = left ? 'partyvibe:sidebarWidth' : 'partyvibe:rightPanelWidth';
    setDraggingPane(pane);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - startX;
      const next = left
        ? Math.min(maxLeft, Math.max(200, startWidth + dx))
        : Math.min(maxRight, Math.max(320, startWidth - dx));
      setWidth(next);
      try {
        localStorage.setItem(key, String(next));
      } catch {
        // Keep resizing even if storage is unavailable.
      }
    };

    const onUp = () => {
      setDraggingPane(null);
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

  useEffect(() => {
    const onClose = (event: BeforeUnloadEvent) => {
      const { openFileDirty, tuiActivity } = useAdeStore.getState();
      const warning = tuiActivity.dirtyWorktrees.length
        ? 'Текст черновиков TUI и несохранённые изменения будут потеряны. Закрыть?'
        : 'Закрыть без сохранения изменений?';
      if ((openFileDirty || tuiActivity.dirtyWorktrees.length) && !window.confirm(warning)) {
        event.preventDefault();
        event.returnValue = false;
      }
    };
    window.addEventListener('beforeunload', onClose);
    return () => window.removeEventListener('beforeunload', onClose);
  }, []);

  useEffect(() => {
    void loadInitial();
    void window.partyvibe.getSystemInfo().then(info => {
      setPlatform(info.platform);
      setTuiEnabled(info.tuiEnabled);
    });

    const offAgent = window.partyvibe.onAgentEvent(({ worktreeId, chatId, event, source }) => {
      pushAgentEvent(worktreeId, event, chatId, source);
    });
    const offModeTurnComplete = window.partyvibe.onModeTurnComplete?.((payload) => {
      useAdeStore.getState().handleModeTurnComplete(payload);
    });
    const offSessionsChanged = window.partyvibe.onSessionsChanged?.((payload) => {
      useAdeStore.getState().applySessionsChanged(payload);
    });
    const offSessionHandoff = window.partyvibe.onSessionHandoff?.((result) => {
      useAdeStore.getState().applySessionHandoff(result);
    });
    const offTui = window.partyvibe.onTuiActivity(tuiActivity => useAdeStore.setState({ tuiActivity }));
    const offTuiNotice = window.partyvibe.onTuiNotice(message => useAdeStore.getState().setToast(message));
    const offInbox = window.partyvibe.onOpenCodeInbox?.(({ chatId, update }) => {
      handleOpenCodeInbox(chatId, update);
    });
    const offWatch = window.partyvibe.onWorktreeChanged(() => {
      void refreshDiffAndFiles();
    });
    const offCodeGraph = window.partyvibe.onCodeGraphStatus(({ projectRoot, status }) => {
      setCodeGraphStatus(projectRoot, status);
    });
    const offPartySnap = window.partyvibe.onPartySnapshot((snap) => {
      setPartySnapshot(snap);
    });
    const offPartyEv = window.partyvibe.onPartyEvent((msg) => {
      handlePartyEvent(msg);
    });
    const offReviewState = window.partyvibe.onReviewState?.((reviewState) => {
      useAdeStore.getState().setReviewState(reviewState);
    });
    const offPartyChatWin = window.partyvibe.onPartyChatWindowState?.((st) => {
      setPartyChatPoppedOut(Boolean(st.open));
    });
    void window.partyvibe.getPartyChatWindowState?.().then((st) => {
      if (st) setPartyChatPoppedOut(Boolean(st.open));
    }).catch(() => {});
    const offSpeaking = voiceManager.onSpeakingChange((ids) => {
      setVoiceSpeakingUserIds(ids);
    });
    const offNotification = window.partyvibe.onNotificationClick?.((target) => {
      void openNotificationTarget(target);
    });
    void window.partyvibe.takePendingNotificationClick?.().then((target) => {
      if (target) void openNotificationTarget(target);
    }).catch(() => {});

    const openFilesInReader = async (paths: string[]) => {
      const store = useReaderStore.getState();
      for (const p of paths) {
        await store.openLocalFile(p);
      }
    };
    const offReaderOpen = window.partyvibe.onReaderOpenFiles?.((paths) => {
      void openFilesInReader(paths);
    });
    const offReaderChanged = window.partyvibe.onReaderFileChanged?.((ev) => {
      void useReaderStore.getState().handleExternalFileEvent(ev);
    });
    void useReaderStore.getState().restorePersistedTabs().then(() =>
      window.partyvibe.takePendingReaderOpenFiles?.().then((paths) => {
        if (paths?.length) void openFilesInReader(paths);
      }),
    ).catch(() => {});

    const unlockSounds = () => unlockNotificationSounds();
    window.addEventListener('pointerdown', unlockSounds, { capture: true, once: true });
    window.addEventListener('keydown', unlockSounds, { capture: true, once: true });

    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        useReaderStore.getState().toggleOpen();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'b') {
        const st = useAdeStore.getState();
        if (!st.party?.connected || (!st.voiceSpaceId && !st.party.activeSpaceId)) return;
        e.preventDefault();
        st.setSoundboardOpen(!st.soundboardOpen);
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);

    return () => {
      offAgent();
      offModeTurnComplete?.();
      offSessionsChanged?.();
      offSessionHandoff?.();
      offTui();
      offTuiNotice();
      offInbox?.();
      offWatch();
      offCodeGraph();
      offPartySnap();
      offPartyEv();
      offReviewState?.();
      offPartyChatWin?.();
      offSpeaking();
      offNotification?.();
      offReaderOpen?.();
      offReaderChanged?.();
      window.removeEventListener('pointerdown', unlockSounds, { capture: true });
      window.removeEventListener('keydown', unlockSounds, { capture: true });
      window.removeEventListener('keydown', onGlobalKeyDown);
    };
  }, [
    loadInitial,
    pushAgentEvent,
    handleOpenCodeInbox,
    refreshDiffAndFiles,
    setCodeGraphStatus,
    setPartySnapshot,
    handlePartyEvent,
    setPartyChatPoppedOut,
    setVoiceSpeakingUserIds,
    openNotificationTarget,
  ]);

  const activeProject = activeWorktree
    ? projects.find((p) => p.id === activeWorktree.projectId) ?? null
    : null;

  return (
    <div className="flex h-full flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <header
        className={`app-drag flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] ${
          platform === 'darwin' ? 'pl-20 pr-4' : 'pl-4'
        }`}
        style={
          platform !== 'darwin'
            ? {
                height: TITLEBAR_HEIGHT,
                paddingRight:
                  'max(156px, calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw) + 16px))',
              }
            : { height: TITLEBAR_HEIGHT }
        }
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5 pr-1">
          <button type="button" aria-label="Панель проектов и пати" aria-expanded={sidebar}
            title="Панель проектов и пати" onClick={() => setSidebar(!sidebar)}
            className="app-no-drag shrink-0 rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
            <PanelLeft size={17} />
          </button>
          <svg
            width="20"
            height="20"
            viewBox="0 0 20 20"
            fill="none"
            aria-hidden="true"
            className="shrink-0"
          >
            <rect x="2" y="2" width="7" height="16" rx="1.5" fill="#e85d2a" />
            <rect x="11" y="2" width="7" height="7" rx="1.5" fill="#f3f1ea" />
            <rect x="11" y="11" width="7" height="7" rx="1.5" fill="#f3f1ea" fillOpacity="0.35" />
          </svg>
          <span className="shrink-0 text-[16px] font-bold tracking-[-0.03em] text-[var(--text-primary)]">
            PartyVibe
          </span>
          {activeProject && (
            <span className="hidden min-w-0 truncate text-[13px] text-[var(--text-muted)] md:inline">
              / {activeProject.name}
            </span>
          )}
          {activeRemoteWorktree && (
            <span className="hidden min-w-0 truncate text-[13px] text-[var(--accent)] md:inline">
              / {formatDisplayHandle(activeRemoteWorktree.ownerHandle, Boolean(party?.user?.anonymousMode))} · {activeRemoteWorktree.projectName}
            </span>
          )}
        </div>

        <WorkspaceHeaderControls tuiEnabled={tuiEnabled} />

        <div className="app-no-drag flex min-w-0 flex-1 items-center justify-end gap-2 text-[13px]">
          <ReaderHeaderButton />
          <DesktopUpdate onDialogChange={setUpdateOpen} />

          {party?.user && (
            <button
              type="button"
              onClick={() => setProfileOpen(true)}
              className="flex items-center gap-2 border-l border-[var(--border-hairline)] pl-4 font-mono-code text-[13px] text-[var(--text-secondary)] transition-colors duration-150 hover:text-[var(--text-primary)]"
              title="Открыть профиль и настройки аватарки"
            >
              <UserAvatar
                username={party.user.username}
                avatarColor={party.user.avatarColor}
                avatarUrl={party.user.avatarUrl}
                size="xs"
              />
              <span className="max-w-[16vw] truncate">
                {formatDisplayHandle(party.user.handle, Boolean(party.user.anonymousMode))}
              </span>
              {party.incomingRequests.length > 0 && (
                <span
                  className="rounded-full bg-[var(--accent)] px-1.5 py-0.2 font-mono-code text-[10.5px] font-semibold text-white"
                  title={`Входящие заявки в друзья: ${party.incomingRequests.length}`}
                >
                  {party.incomingRequests.length}
                </span>
              )}
              <span
                className={`h-2 w-2 rounded-full ${
                  party.connected ? 'bg-[var(--sem-add)]' : 'bg-[var(--sem-warn)]'
                }`}
              />
            </button>
          )}
          {party?.user && (
            <button
              type="button"
              onClick={openPartyChat}
              className={`relative inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[12px] font-medium transition-colors duration-150 ${
                partyChatPoppedOut || (sidebar && sidebarSection === 'chat')
                  ? 'border-[var(--accent)]/50 bg-[var(--accent)]/12 text-[var(--text-primary)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)]/60 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
              title={
                partyChatPoppedOut
                  ? 'Перейти к отдельному окну Пати-чата'
                  : 'Открыть Пати-чат в левом сайдбаре'
              }
              aria-label="Пати-чат"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              <span>Чат</span>
              {(() => {
                const space = party.spaces.find((s) => s.id === party.activeSpaceId);
                const pred = space?.predictionState?.prediction;
                const live =
                  Boolean(pred && (pred.status === 'open' || pred.status === 'locked')) ||
                  Boolean(
                    space?.worktrees.some(
                      (w) => w.streamInfo?.active && w.isOnline && w.ownerId !== party.user?.id,
                    ),
                  );
                return live ? (
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)]" />
                ) : null;
              })()}
              {partyChatUnread > 0 && !partyChatPoppedOut && !(sidebar && sidebarSection === 'chat') && (
                <span className="rounded-full bg-[var(--accent)] px-1.5 py-0.2 tabular text-[10.5px] font-semibold text-white">
                  {partyChatUnread > 99 ? '99+' : partyChatUnread}
                </span>
              )}
            </button>
          )}
          <button type="button" aria-label="Панель инструментов" aria-expanded={panel}
            title="Панель инструментов" onClick={() => setPanel(!panel)}
            className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
            <PanelRight size={17} />
          </button>
        </div>
      </header>

      {relayRestart && <RelayRestart key={relayRestart.requestId} restart={relayRestart} />}

      <div
        inert={updateOpen}
        className="grid min-h-0 flex-1 overflow-hidden"
        style={{
          gridTemplateColumns: `${leftWidth}px ${leftGrip}px minmax(0, 1fr) ${rightGrip}px ${rightWidth}px`,
        }}
      >
        <div className="min-h-0 min-w-0 overflow-hidden" inert={!sidebar}>
          <Sidebar
            onOpenGitHubSettings={() => {
              setProfileInitialPage('github');
              setProfileOpen(true);
            }}
          />
        </div>
        <div
          role="separator"
          inert={!sidebar}
          aria-orientation="vertical"
          aria-label="Изменить ширину левой панели"
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            startPaneResize('left', e.clientX);
          }}
          className={`cursor-col-resize transition-colors duration-150 ${
            draggingPane === 'left'
              ? 'bg-[var(--accent)]'
              : 'bg-transparent hover:bg-[var(--accent)]/60'
          }`}
        />
        <AgentWorkspace onOpenDiff={() => setPanel(true)} />
        <div
          role="separator"
          inert={!panel}
          aria-orientation="vertical"
          aria-label="Изменить ширину правой панели"
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            startPaneResize('right', e.clientX);
          }}
          className={`cursor-col-resize transition-colors duration-150 ${
            draggingPane === 'right'
              ? 'bg-[var(--accent)]'
              : 'bg-transparent hover:bg-[var(--accent)]/60'
          }`}
        />
        <div className="min-h-0 min-w-0 overflow-hidden" inert={!panel}>
          <RightPanel visible={panel && !profileOpen && !updateOpen} />
        </div>
      </div>

      {profileOpen && (
        <ProfileModal
          initialPage={profileInitialPage}
          onClose={() => {
            setProfileOpen(false);
            setProfileInitialPage('profile');
          }}
        />
      )}
      <UiSetupModal />
      <WorkflowsModal />
      <ConfirmDialog />
      <SoundboardPopover open={soundboardOpen} onClose={() => setSoundboardOpen(false)} />
      <SoundboardFloatingPill />
      <FloatingReader />

      {streamPiPMode && remoteVideoStream && (
        <FloatingStreamPiP
          stream={remoteVideoStream}
          title={watchingStreamTitle ?? 'Трансляция'}
          onExpandToTab={() => setStreamPiPMode(false)}
          onClose={stopWatchingStream}
        />
      )}

      <div className="pointer-events-none fixed right-5 bottom-5 z-50 flex flex-col items-end gap-2.5">
        <DesktopUpdateToast hidden={updateOpen || profileOpen} />
        {toast && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-auto flex max-w-sm items-center gap-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] py-2.5 pr-2.5 pl-3.5 text-[13px] text-[var(--text-primary)] shadow-2xl"
          >
            <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--sem-add)]" />
            <span className="leading-snug">{toast}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="ml-1 shrink-0 rounded p-1 text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title="Закрыть"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
