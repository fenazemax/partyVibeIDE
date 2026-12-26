import { useEffect, useState } from 'react';
import { Network, RefreshCw, X } from 'lucide-react';
import { Sidebar } from './components/Sidebar';
import { AgentWorkspace } from './components/AgentWorkspace';
import { RightPanel } from './components/RightPanel';
import { ProfileModal } from './components/ProfileModal';
import { FloatingStreamPiP } from './components/FloatingStreamPiP';
import { UserAvatar } from './components/UserAvatar';
import { voiceManager } from './services/voiceManager';
import { useAdeStore } from './store/adeStore';

export function App() {
  const {
    loadInitial,
    pushAgentEvent,
    refreshDiffAndFiles,
    setSpannerStatus,
    setPartySnapshot,
    handlePartyEvent,
    syncActiveSpannerCg,
    activeWorktree,
    activeRemoteWorktree,
    projects,
    party,
    spannerByProjectRoot,
    remoteVideoStream,
    watchingStreamTitle,
    streamPiPMode,
    setStreamPiPMode,
    stopWatchingStream,
    setVoiceSpeakingUserIds,
    toast,
    setToast,
  } = useAdeStore();

  const [profileOpen, setProfileOpen] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem('partyvibe:sidebarWidth'));
      return Number.isFinite(n) && n >= 200 && n <= 480 ? n : 260;
    } catch {
      return 260;
    }
  });
  const [rightPanelWidth, setRightPanelWidth] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem('partyvibe:rightPanelWidth'));
      return Number.isFinite(n) && n >= 320 && n <= 820 ? n : 490;
    } catch {
      return 490;
    }
  });
  const [draggingPane, setDraggingPane] = useState<'left' | 'right' | null>(null);

  const startPaneResize = (pane: 'left' | 'right', startX: number) => {
    const startWidth = pane === 'left' ? sidebarWidth : rightPanelWidth;
    setDraggingPane(pane);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - startX;
      if (pane === 'left') {
        const next = Math.min(480, Math.max(200, startWidth + dx));
        setSidebarWidth(next);
        try {
          localStorage.setItem('partyvibe:sidebarWidth', String(next));
        } catch {
          // ignore
        }
      } else {
        const maxRight = Math.min(820, Math.floor(window.innerWidth * 0.58));
        const next = Math.min(maxRight, Math.max(320, startWidth - dx));
        setRightPanelWidth(next);
        try {
          localStorage.setItem('partyvibe:rightPanelWidth', String(next));
        } catch {
          // ignore
        }
      }
    };

    const onUp = () => {
      setDraggingPane(null);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };
  const [platform, setPlatform] = useState<string>('win32');

  useEffect(() => {
    void loadInitial();
    void window.partyvibe.getSystemInfo().then((info) => setPlatform(info.platform));

    const offAgent = window.partyvibe.onAgentEvent(({ worktreeId, event }) => {
      pushAgentEvent(worktreeId, event);
    });
    const offWatch = window.partyvibe.onWorktreeChanged(() => {
      void refreshDiffAndFiles();
    });
    const offSpanner = window.partyvibe.onSpannerCgStatus(({ projectRoot, status }) => {
      setSpannerStatus(projectRoot, status);
    });
    const offPartySnap = window.partyvibe.onPartySnapshot((snap) => {
      setPartySnapshot(snap);
    });
    const offPartyEv = window.partyvibe.onPartyEvent((msg) => {
      handlePartyEvent(msg);
    });
    const offSpeaking = voiceManager.onSpeakingChange((ids) => {
      setVoiceSpeakingUserIds(ids);
    });

    return () => {
      offAgent();
      offWatch();
      offSpanner();
      offPartySnap();
      offPartyEv();
      offSpeaking();
    };
  }, [
    loadInitial,
    pushAgentEvent,
    refreshDiffAndFiles,
    setSpannerStatus,
    setPartySnapshot,
    handlePartyEvent,
    setVoiceSpeakingUserIds,
  ]);

  const activeProject = activeWorktree
    ? projects.find((p) => p.id === activeWorktree.projectId) ?? null
    : null;
  const activeSpanner = activeProject
    ? spannerByProjectRoot[activeProject.rootPath] ?? null
    : null;

  return (
    <div className="flex h-full flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <header
        className={`app-drag flex h-12 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] ${
          platform === 'darwin' ? 'pl-20 pr-4' : 'pl-4 pr-36'
        }`}
      >
        <div className="flex items-center gap-3">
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
          <span className="text-[17px] font-bold tracking-[-0.03em] text-[var(--text-primary)]">
            PartyVibe
          </span>
          {activeProject && (
            <span className="text-[13px] text-[var(--text-muted)]">/ {activeProject.name}</span>
          )}
          {activeRemoteWorktree && (
            <span className="text-[13px] text-[var(--accent)]">
              / {activeRemoteWorktree.ownerHandle} · {activeRemoteWorktree.projectName}
            </span>
          )}
        </div>

        <div className="app-no-drag flex items-center gap-4 text-[13px]">
          {activeSpanner && (
            <button
              type="button"
              onClick={() => void syncActiveSpannerCg()}
              disabled={activeSpanner.syncState === 'syncing'}
              className="inline-flex items-center gap-2 rounded-md px-2.5 py-1 text-[13px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
              title={activeSpanner.lastMessage}
            >
              {activeSpanner.syncState === 'syncing' ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
              ) : (
                <Network
                  className={`h-3.5 w-3.5 ${
                    activeSpanner.syncState === 'synced'
                      ? 'text-[var(--sem-add)]'
                      : activeSpanner.syncState === 'error'
                        ? 'text-[var(--sem-del)]'
                        : 'text-[var(--text-muted)]'
                  }`}
                />
              )}
              <span>
                SpannerCG{activeSpanner.repoId ? ` · ${activeSpanner.repoId}` : ''}
              </span>
            </button>
          )}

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
              <span>{party.user.handle}</span>
              <span
                className={`h-2 w-2 rounded-full ${
                  party.connected ? 'bg-[var(--sem-add)]' : 'bg-[var(--sem-warn)]'
                }`}
              />
            </button>
          )}
        </div>
      </header>

      <div
        className="grid min-h-0 flex-1 overflow-hidden"
        style={{
          gridTemplateColumns: `${sidebarWidth}px 4px minmax(0, 1fr) 4px ${rightPanelWidth}px`,
        }}
      >
        <Sidebar />
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Изменить ширину левой панели"
          onMouseDown={(e) => {
            e.preventDefault();
            startPaneResize('left', e.clientX);
          }}
          className={`cursor-col-resize transition-colors duration-150 ${
            draggingPane === 'left'
              ? 'bg-[var(--accent)]'
              : 'bg-transparent hover:bg-[var(--accent)]/60'
          }`}
        />
        <AgentWorkspace />
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Изменить ширину правой панели"
          onMouseDown={(e) => {
            e.preventDefault();
            startPaneResize('right', e.clientX);
          }}
          className={`cursor-col-resize transition-colors duration-150 ${
            draggingPane === 'right'
              ? 'bg-[var(--accent)]'
              : 'bg-transparent hover:bg-[var(--accent)]/60'
          }`}
        />
        <RightPanel />
      </div>

      {profileOpen && <ProfileModal onClose={() => setProfileOpen(false)} />}

      {streamPiPMode && remoteVideoStream && (
        <FloatingStreamPiP
          stream={remoteVideoStream}
          title={watchingStreamTitle ?? 'Трансляция'}
          onExpandToTab={() => setStreamPiPMode(false)}
          onClose={stopWatchingStream}
        />
      )}

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed right-5 bottom-5 z-50 flex max-w-sm items-center gap-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] py-2.5 pr-2.5 pl-3.5 text-[13px] text-[var(--text-primary)] shadow-2xl"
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
  );
}
