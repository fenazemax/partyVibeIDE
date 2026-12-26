import { useEffect } from 'react';
import { Network, RefreshCw } from 'lucide-react';
import { Sidebar } from './components/Sidebar';
import { AgentWorkspace } from './components/AgentWorkspace';
import { RightPanel } from './components/RightPanel';
import { useAdeStore } from './store/adeStore';

export function App() {
  const {
    loadInitial,
    pushAgentEvent,
    refreshDiffAndFiles,
    setSpannerStatus,
    syncActiveSpannerCg,
    activeWorktree,
    projects,
    spannerByProjectRoot,
    toast,
  } = useAdeStore();

  useEffect(() => {
    void loadInitial();

    const offAgent = window.partyvibe.onAgentEvent(({ worktreeId, event }) => {
      pushAgentEvent(worktreeId, event);
    });
    const offWatch = window.partyvibe.onWorktreeChanged(() => {
      void refreshDiffAndFiles();
    });
    const offSpanner = window.partyvibe.onSpannerCgStatus(({ projectRoot, status }) => {
      setSpannerStatus(projectRoot, status);
    });

    return () => {
      offAgent();
      offWatch();
      offSpanner();
    };
  }, [loadInitial, pushAgentEvent, refreshDiffAndFiles, setSpannerStatus]);

  const activeProject = activeWorktree
    ? projects.find((p) => p.id === activeWorktree.projectId) ?? null
    : null;
  const activeSpanner = activeProject
    ? spannerByProjectRoot[activeProject.rootPath] ?? null
    : null;

  return (
    <div className="flex h-full flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Single-line calm architectural top bar */}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-4">
        <div className="flex items-center gap-3">
          {/* Bespoke geometric mark */}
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
            <span className="text-[13px] text-[var(--text-muted)]">
              / {activeProject.name}
            </span>
          )}
        </div>

        <div className="flex items-center gap-4 text-[13px]">
          {toast && (
            <span className="text-[13px] text-[var(--sem-add)]">{toast}</span>
          )}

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
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-[248px_1fr_490px]">
        <Sidebar />
        <AgentWorkspace />
        <RightPanel />
      </div>
    </div>
  );
}
