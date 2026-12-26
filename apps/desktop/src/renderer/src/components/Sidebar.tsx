import { useState } from 'react';
import {
  Eye,
  FolderGit2,
  FolderPlus,
  GitBranch,
  Lock,
  Plus,
  RefreshCw,
  Trash2,
  Users,
} from 'lucide-react';
import type { WorktreeVisibility } from '@partyvibe/shared';
import { useAdeStore } from '../store/adeStore';

const VISIBILITY_CYCLE: WorktreeVisibility[] = ['party', 'diff_only', 'private'];

const VISIBILITY_META: Record<
  WorktreeVisibility,
  { label: string; color: string; icon: typeof Users }
> = {
  party: { label: 'Открыт для пати', color: 'text-[var(--sem-add)]', icon: Users },
  diff_only: { label: 'Только Diff', color: 'text-[var(--sem-warn)]', icon: Eye },
  private: { label: 'Приватный', color: 'text-[var(--text-muted)]', icon: Lock },
};

export function Sidebar() {
  const {
    projects,
    worktreesByProject,
    activeWorktree,
    agents,
    agentStatusByWorktree,
    addProject,
    createNewProject,
    removeProject,
    createWorktree,
    removeWorktree,
    selectWorktree,
    setWorktreeVisibility,
    refreshAgents,
  } = useAdeStore();

  const [creatingForProject, setCreatingForProject] = useState<string | null>(null);
  const [newWtName, setNewWtName] = useState('');
  const [showNewProjInput, setShowNewProjInput] = useState(false);
  const [newProjName, setNewProjName] = useState('');

  const handleCreateWorktree = async (projectId: string) => {
    if (!newWtName.trim()) return;
    await createWorktree(projectId, newWtName);
    setNewWtName('');
    setCreatingForProject(null);
  };

  const handleCreateProject = async () => {
    if (!newProjName.trim()) return;
    await createNewProject(newProjName);
    setNewProjName('');
    setShowNewProjInput(false);
  };

  return (
    <aside className="flex h-full min-h-0 flex-col border-r border-[var(--border-hairline)] bg-[var(--bg-rail)]">
      {/* Projects header */}
      <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-3">
        <span className="text-[13px] font-semibold text-[var(--text-primary)]">Проекты</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowNewProjInput((v) => !v)}
            className="rounded-md p-1.5 text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            title="Создать новый проект (git init + SpannerCG)"
          >
            <Plus className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => void addProject()}
            className="rounded-md p-1.5 text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            title="Добавить существующую папку"
          >
            <FolderPlus className="h-4 w-4" />
          </button>
        </div>
      </div>

      {showNewProjInput && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleCreateProject();
          }}
          className="flex gap-1.5 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2.5"
        >
          <input
            type="text"
            value={newProjName}
            onChange={(e) => setNewProjName(e.target.value)}
            placeholder="Название проекта"
            autoFocus
            className="min-w-0 flex-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
          />
          <button
            type="submit"
            className="rounded-md bg-[var(--accent)] px-2.5 py-1 text-[13px] font-medium text-white transition-colors duration-150 hover:bg-[var(--accent-hover)]"
          >
            Создать
          </button>
        </form>
      )}

      {/* Projects & Worktrees flat architectural list */}
      <div className="min-h-0 flex-1 overflow-y-auto py-2">
        {projects.length === 0 ? (
          <div className="px-4 py-6 text-[13px] leading-relaxed text-[var(--text-secondary)]">
            Открой существующую папку или создай новый проект. Git и SpannerCG подключатся
            автоматически.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-hairline)]">
            {projects.map((proj) => {
              const wts = worktreesByProject[proj.id] ?? [];
              return (
                <div key={proj.id} className="px-2 py-2.5">
                  <div className="group flex items-center justify-between gap-1 px-2 pb-1.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                      <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                        {proj.name}
                      </span>
                    </div>
                    <div className="flex items-center gap-0.5 opacity-70 transition-opacity duration-150 group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={() =>
                          setCreatingForProject(creatingForProject === proj.id ? null : proj.id)
                        }
                        className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        title="Новый worktree"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void removeProject(proj.id)}
                        className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--sem-del)]"
                        title="Убрать из списка"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {creatingForProject === proj.id && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleCreateWorktree(proj.id);
                      }}
                      className="mb-2 flex gap-1.5 px-2"
                    >
                      <input
                        type="text"
                        value={newWtName}
                        onChange={(e) => setNewWtName(e.target.value)}
                        placeholder="feat-auth"
                        autoFocus
                        className="min-w-0 flex-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                      />
                      <button
                        type="submit"
                        className="rounded-md bg-[var(--accent)] px-2.5 py-1 text-[13px] font-medium text-white hover:bg-[var(--accent-hover)]"
                      >
                        ОК
                      </button>
                    </form>
                  )}

                  <div className="space-y-0.5">
                    {wts.map((wt) => {
                      const isActive = activeWorktree?.id === wt.id;
                      const status = agentStatusByWorktree[wt.id] ?? 'idle';
                      const visMeta = VISIBILITY_META[wt.visibility];
                      const VisIcon = visMeta.icon;

                      return (
                        <div
                          key={wt.id}
                          onClick={() => void selectWorktree(wt)}
                          className={`group flex cursor-pointer items-center justify-between rounded-md px-2.5 py-2 transition-colors duration-150 ${
                            isActive
                              ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          <div className="flex min-w-0 flex-1 items-start gap-2">
                            <span
                              className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                                status === 'thinking' || status === 'tool_running'
                                  ? 'animate-pulse bg-[var(--accent)]'
                                  : status === 'error'
                                    ? 'bg-[var(--sem-del)]'
                                    : isActive
                                      ? 'bg-[var(--accent)]'
                                      : 'bg-[var(--sem-add)]'
                              }`}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[13px] font-medium leading-tight">
                                {wt.name}
                              </div>
                              <div className="mt-0.5 flex items-center gap-1 font-mono-code text-[12px] text-[var(--text-muted)]">
                                <GitBranch className="h-3 w-3 shrink-0" />
                                <span className="truncate">{wt.branch}</span>
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-0.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const nextIdx =
                                  (VISIBILITY_CYCLE.indexOf(wt.visibility) + 1) %
                                  VISIBILITY_CYCLE.length;
                                void setWorktreeVisibility(wt, VISIBILITY_CYCLE[nextIdx]!);
                              }}
                              className={`rounded p-1 hover:bg-[var(--bg-canvas)] ${visMeta.color}`}
                              title={visMeta.label}
                            >
                              <VisIcon className="h-3.5 w-3.5" />
                            </button>
                            {!wt.isMain && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void removeWorktree(proj.id, wt.path);
                                }}
                                className="hidden rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--sem-del)] group-hover:block"
                                title="Удалить worktree"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Installed BYO agents — clean flat list */}
      <div className="border-t border-[var(--border-hairline)] px-4 py-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[13px] font-medium text-[var(--text-secondary)]">
            Локальные агенты
          </span>
          <button
            type="button"
            onClick={() => void refreshAgents()}
            className="rounded p-1 text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            title="Пересканировать CLI"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[13px]">
          {agents.map((a) => (
            <div
              key={a.type}
              className="flex items-center gap-2 truncate"
              title={a.version ?? a.command}
            >
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  a.available ? 'bg-[var(--sem-add)]' : 'bg-[var(--border-strong)]'
                }`}
              />
              <span
                className={`truncate ${
                  a.available ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
                }`}
              >
                {a.label.replace(' CLI', '').replace(' Shell', '')}
              </span>
            </div>
          ))}
        </div>
      </div>
    </aside>
  );
}
