import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  FolderGit2,
  FolderPlus,
  Gauge,
  GitBranch,
  GitPullRequest,
  Headphones,
  HeadphoneOff,
  Lock,
  LogOut,
  MessageSquare,
  MessageSquarePlus,
  Mic,
  MicOff,
  MoreHorizontal,
  Music,
  Network,
  Palette,
  PhoneOff,
  Plus,
  Radio,
  RefreshCw,
  Settings2,
  Square,
  SquareTerminal,
  Terminal,
  Trash2,
  Users,
  Volume2,
  VolumeX,
  Workflow,
  X,
} from 'lucide-react';
import {
  canKickFromSpace,
  canModerateVoice,
  getAssignableSpaceRoles,
  getSpaceRole,
  type GitHubWatcherSnapshot,
  type RemoteWorktree,
  type SessionMode,
  type SpaceRole,
  type WorkflowSnapshot,
  type WorktreeVisibility,
} from '@partyvibe/shared';
import { voiceManager } from '../services/voiceManager';
import { SOUNDBOARD_SOUND_BY_ID } from '../services/soundboard';
import { useAdeStore, type AgentChatSession } from '../store/adeStore';
import { linkedPeers } from '../store/threads';
import { ProviderIcon } from './ProviderIcon';
import { AudioContextMenu, type AudioContextMenuPosition } from './AudioContextMenu';
import { FriendsSection } from './FriendsSection';
import { UsageSection, getMaxUsagePercent } from './UsageSection';
import { UserAvatar } from './UserAvatar';
import { FriendThreads } from './PartyThreads';
import { PartyChatPanel } from './PartyChatPanel';
import {
  expandActiveProjects,
  friendProjectGroupKey,
  isProjectCollapsed,
  loadCollapsedProjects,
  saveCollapsedProjects,
  setProjectCollapsed,
  type CollapsedProjectsState,
  type ProjectCollapseGroup,
} from '../utils/sidebarCollapse';

const SPACE_ROLE_BADGE: Partial<Record<SpaceRole, { label: string; className: string }>> = {
  owner: { label: 'Овнер', className: 'bg-[var(--accent)]/15 text-[var(--accent)]' },
  admin: { label: 'Админ', className: 'bg-[var(--sem-warn)]/15 text-[var(--sem-warn)]' },
  moderator: { label: 'Модер', className: 'bg-[var(--sem-add)]/15 text-[var(--sem-add)]' },
};

const VISIBILITY_CYCLE: WorktreeVisibility[] = ['party', 'diff_only', 'private'];

const VISIBILITY_META: Record<
  WorktreeVisibility,
  { label: string; color: string; icon: typeof Users }
> = {
  party: { label: 'Открыт для пати', color: 'text-[var(--sem-add)]', icon: Users },
  diff_only: { label: 'Только Diff', color: 'text-[var(--sem-warn)]', icon: Eye },
  private: { label: 'Приватный', color: 'text-[var(--text-muted)]', icon: Lock },
};

function formatRelativeTime(ts: number): string {
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60_000));
  if (diffMin < 1) return 'сейчас';
  if (diffMin < 60) return `${diffMin} мин`;
  const h = Math.floor(diffMin / 60);
  if (h < 24) return `${h} ч`;
  return `${Math.floor(h / 24)} д`;
}

function buildSessionTree(
  sessions: AgentChatSession[],
): Array<{ session: AgentChatSession; depth: number }> {
  const byId = new Map<string, AgentChatSession>();
  for (const s of sessions) byId.set(s.id, s);

  const childrenByParent = new Map<string, AgentChatSession[]>();
  const roots: AgentChatSession[] = [];
  for (const s of sessions) {
    const pid = s.parentSessionId;
    if (pid && pid !== s.id && byId.has(pid)) {
      const list = childrenByParent.get(pid) ?? [];
      list.push(s);
      childrenByParent.set(pid, list);
    } else {
      roots.push(s);
    }
  }

  const result: Array<{ session: AgentChatSession; depth: number }> = [];
  const visited = new Set<string>();
  const visit = (sess: AgentChatSession, depth: number) => {
    if (visited.has(sess.id)) return;
    visited.add(sess.id);
    result.push({ session: sess, depth });
    const kids = childrenByParent.get(sess.id);
    if (kids) {
      for (const child of kids) visit(child, depth + 1);
    }
  };

  for (const root of roots) visit(root, 0);
  // Fallback for any disconnected cycle
  for (const s of sessions) {
    if (!visited.has(s.id)) visit(s, 0);
  }
  return result;
}

export function Sidebar({ onOpenGitHubSettings }: { onOpenGitHubSettings?: () => void } = {}) {
  const [githubWatcher, setGithubWatcher] = useState<GitHubWatcherSnapshot | null>(null);
  const [workflowsSnap, setWorkflowsSnap] = useState<WorkflowSnapshot | null>(null);
  const openWorkflowsModal = useAdeStore((s) => s.openWorkflowsModal);

  useEffect(() => {
    let active = true;
    void window.partyvibe
      .githubWatcherGetSnapshot()
      .then((snap) => {
        if (active) setGithubWatcher(snap);
      })
      .catch(() => {});
    const unsub = window.partyvibe.onGitHubWatcherState((snap) => {
      setGithubWatcher(snap);
    });
    void window.partyvibe
      .workflowsGetSnapshot?.()
      .then((snap) => {
        if (active && snap) setWorkflowsSnap(snap);
      })
      .catch(() => {});
    const unsubWf = window.partyvibe.onWorkflowsState?.((snap) => {
      setWorkflowsSnap(snap);
    });
    return () => {
      active = false;
      unsub();
      unsubWf?.();
    };
  }, []);
  const {
    projects,
    projectLinks,
    codeGraphByProjectRoot,
    worktreesByProject,
    activeWorktree,
    activeRemoteWorktree,
    sessionsByWorktree,
    activeSessionIdByWorktree,
    agentUsage,
    agentStatusByWorktree,
    agentStatusBySession,
    party,
    voiceSpaceId,
    voiceMuted,
    voiceServerMuted,
    voiceDeafened,
    voicePeersBySpace,
    voiceSpeakingUserIds,
    voicePeerAudio,
    voiceServerMute,
    voiceKick,
    setSpaceRole,
    kickFromSpace,
    streamVolume,
    streamMuted,
    addProject,
    createNewProject,
    removeProject,
    openUiSetupModal,
    syncProjectCodeGraph,
    createWorktree,
    removeWorktree,
    stopWorktreeProcesses,
    selectWorktree,
    createChatSession,
    selectChatSession,
    deleteChatSession,
    selectRemoteWorktree,
    setWorktreeVisibility,
    partyLogin,
    partyLogout,
    partySetActiveSpace,
    partySendFriendRequest,
    partyCreateSpace,
    partyJoinSpace,
    partyDeleteSpace,
    partyLeaveSpace,
    watchRemoteStream,
    joinVoice,
    leaveVoice,
    toggleVoiceMute,
    toggleVoiceDeafen,
    setVoicePeerVolume,
    toggleVoicePeerLocalMute,
    setStreamVolume,
    toggleStreamMute,
    soundboardOpen,
    setSoundboardOpen,
    soundboardSettings,
    soundboardLastEvent,
    setToast,
    sidebarSection,
    setSidebarSection,
    partyChatPoppedOut,
    partyChatUnread,
  } = useAdeStore();

  const section = sidebarSection;
  const setSection = setSidebarSection;
  const [creatingForProject, setCreatingForProject] = useState<string | null>(null);
  const [newWtName, setNewWtName] = useState('');
  const [showNewProjInput, setShowNewProjInput] = useState(false);
  const [newProjName, setNewProjName] = useState('');
  const [activePopover, setActivePopover] = useState<'friends' | 'usage' | null>(null);
  const stickyBarRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [popoverRect, setPopoverRect] = useState<{ left: number; bottom: number; width: number } | null>(null);

  const updatePopoverPosition = useCallback(() => {
    const el = stickyBarRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = Math.min(340, Math.max(272, rect.width - 12));
    const left = Math.min(Math.max(8, rect.left + 6), Math.max(8, window.innerWidth - width - 8));
    const bottom = Math.max(12, window.innerHeight - rect.top + 8);
    setPopoverRect({ left, bottom, width });
  }, []);

  useEffect(() => {
    if (!activePopover) return;
    updatePopoverPosition();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setActivePopover(null);
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !popoverRef.current?.contains(target) &&
        !stickyBarRef.current?.contains(target)
      ) {
        setActivePopover(null);
      }
    };
    window.addEventListener('resize', updatePopoverPosition);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('resize', updatePopoverPosition);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [activePopover, updatePopoverPosition]);

  // Party form states
  const [serverUrl, setServerUrl] = useState(party?.serverUrl || 'http://127.0.0.1:4780');
  const [username, setUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  useEffect(() => {
    if (party?.serverUrl) setServerUrl(party.serverUrl);
  }, [party?.serverUrl]);
  const partyUserId = party?.user?.id;
  useEffect(() => {
    if (partyUserId) setLoginPassword('');
  }, [partyUserId]);
  const [spaceInputMode, setSpaceInputMode] = useState<'none' | 'create' | 'join'>('none');
  const [spaceInputValue, setSpaceInputValue] = useState('');
  const [collapsedSpaces, setCollapsedSpaces] = useState<Record<string, boolean>>({});
  const [collapsedProjects, setCollapsedProjects] = useState<CollapsedProjectsState>(() =>
    loadCollapsedProjects(),
  );
  const setProjectCollapsedState = useCallback(
    (group: ProjectCollapseGroup, key: string, collapsed?: boolean) => {
      setCollapsedProjects((prev) => {
        const next = setProjectCollapsed(
          prev,
          group,
          key,
          collapsed ?? !isProjectCollapsed(prev, group, key),
        );
        if (next === prev) return prev;
        saveCollapsedProjects(next);
        return next;
      });
    },
    [],
  );
  const [openSpaceMenuId, setOpenSpaceMenuId] = useState<string | null>(null);
  const [creatingSessionForWt, setCreatingSessionForWt] = useState<string | null>(null);
  const [worktreeMenu, setWorktreeMenu] = useState<{
    wt: (typeof worktreesByProject)[string][number];
    projectId: string;
    x: number;
    y: number;
  } | null>(null);
  const worktreeMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!worktreeMenu) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setWorktreeMenu(null);
    };
    const onPointerDown = (e: MouseEvent) => {
      if (!worktreeMenuRef.current?.contains(e.target as Node)) {
        setWorktreeMenu(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [worktreeMenu]);
  const [showPartyNewProjInput, setShowPartyNewProjInput] = useState(false);
  const [showAudioSettings, setShowAudioSettings] = useState(false);
  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([]);
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [selectedMicId, setSelectedMicId] = useState('');
  const [selectedSpeakerId, setSelectedSpeakerId] = useState('');
  const [audioMenu, setAudioMenu] = useState<
    | { kind: 'voice'; userId: string; title: string; pos: AudioContextMenuPosition }
    | { kind: 'member'; userId: string; title: string; pos: AudioContextMenuPosition }
    | { kind: 'stream'; title: string; pos: AudioContextMenuPosition }
    | null
  >(null);
  const closeAudioMenu = useCallback(() => setAudioMenu(null), []);

  const loadAudioDevices = async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setAudioInputs(devices.filter((d) => d.kind === 'audioinput'));
      setAudioOutputs(devices.filter((d) => d.kind === 'audiooutput'));
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (showAudioSettings || voiceSpaceId) {
      void loadAudioDevices();
    }
  }, [showAudioSettings, voiceSpaceId]);

  const activeSpace = party?.spaces.find((s) => s.id === party.activeSpaceId) ?? null;
  const activeLocalProjectId = activeWorktree?.projectId ?? null;
  useEffect(() => {
    if (!activeLocalProjectId) return;
    setCollapsedProjects((prev) => {
      const next = expandActiveProjects(prev, { localProjectId: activeLocalProjectId });
      if (next === prev) return prev;
      saveCollapsedProjects(next);
      return next;
    });
  }, [activeWorktree?.id, activeLocalProjectId]);

  const activeFriendProjectKey = activeRemoteWorktree
    ? friendProjectGroupKey(
        activeRemoteWorktree.ownerId,
        activeRemoteWorktree.projectKey,
        activeRemoteWorktree.projectName,
      )
    : null;
  useEffect(() => {
    if (!activeFriendProjectKey) return;
    setCollapsedProjects((prev) => {
      const next = expandActiveProjects(prev, { friendProjectKey: activeFriendProjectKey });
      if (next === prev) return prev;
      saveCollapsedProjects(next);
      return next;
    });
  }, [activeRemoteWorktree?.id, activeFriendProjectKey]);

  const friendWorktrees =
    activeSpace?.worktrees.filter((w) => w.ownerId !== party?.user?.id) ?? [];
  const friendProjectsMap = new Map<string, RemoteWorktree[]>();
  for (const rwt of friendWorktrees) {
    const key = friendProjectGroupKey(rwt.ownerId, rwt.projectKey, rwt.projectName);
    const list = friendProjectsMap.get(key) ?? [];
    list.push(rwt);
    friendProjectsMap.set(key, list);
  }
  const friendProjectGroups = Array.from(friendProjectsMap.entries());
  const incomingCount = party?.incomingRequests.length ?? 0;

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

  const copyText = (text: string, label: string) => {
    void navigator.clipboard.writeText(text);
    setToast(`Скопировано: ${label}`);
  };

  return (
    <aside className="flex h-full min-h-0 flex-col border-r border-[var(--border-hairline)] bg-[var(--bg-rail)]">
      {/* Top segmented switch: Local vs Party */}
      <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-3 py-2.5">
        <div
          role="tablist"
          className="inline-flex flex-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5 text-[13px]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={section === 'local'}
            onClick={() => setSection('local')}
            className={`flex-1 rounded py-1 font-medium transition-colors duration-150 ${
              section === 'local'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            Мои
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={section === 'party'}
            onClick={() => setSection('party')}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded py-1 font-medium transition-colors duration-150 ${
              section === 'party'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <span>Пати</span>
            {incomingCount > 0 && (
              <span className="tabular text-[12px] text-[var(--accent)]">{incomingCount}</span>
            )}
          </button>
          {!partyChatPoppedOut && (
            <button
              type="button"
              role="tab"
              aria-selected={section === 'chat'}
              onClick={() => setSection('chat')}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded py-1 font-medium transition-colors duration-150 ${
                section === 'chat'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {(() => {
                const pred = activeSpace?.predictionState?.prediction;
                const livePred = Boolean(
                  pred && (pred.status === 'open' || pred.status === 'locked'),
                );
                const liveStream = (activeSpace?.worktrees ?? []).some(
                  (w) => w.streamInfo?.active && w.isOnline && w.ownerId !== party?.user?.id,
                );
                return (livePred || liveStream) ? (
                  <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--accent)]" />
                ) : null;
              })()}
              <span>Чат</span>
              {partyChatUnread > 0 && section !== 'chat' && (
                <span className="tabular text-[11.5px] font-semibold text-[var(--accent)]">
                  {partyChatUnread > 99 ? '99+' : partyChatUnread}
                </span>
              )}
            </button>
          )}
        </div>

        {section === 'local' && (
          <div className="ml-2 flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => setShowNewProjInput((v) => !v)}
              className="rounded-md p-1.5 text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title="Создать новый проект (git init + CodeGraph)"
            >
              <Plus className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => void addProject()}
              className="rounded-md p-1.5 text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title="Открыть существующую папку"
            >
              <FolderPlus className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>

      {/* ================= LOCAL TAB ================= */}
      {section === 'local' && (
        <>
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
                className="rounded-md bg-[var(--accent)] px-2.5 py-1 text-[13px] font-medium text-white hover:bg-[var(--accent-hover)]"
              >
                ОК
              </button>
            </form>
          )}

          <div className="min-h-0 flex-1 overflow-y-auto py-2">
            {projects.length === 0 ? (
              <div className="px-4 py-6 text-[13px] leading-relaxed text-[var(--text-secondary)]">
                Открой существующую папку или создай новый проект. Git и CodeGraph подключатся
                автоматически.
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)]">
                {projects.map((proj) => {
                  const wts = worktreesByProject[proj.id] ?? [];
                  const collapsed = isProjectCollapsed(collapsedProjects, 'local', proj.id);
                  const cg = codeGraphByProjectRoot[proj.rootPath];
                  const cgSyncing = cg?.syncState === 'syncing';
                  const cgTitle = cg?.lastMessage
                    ? `CodeGraph: ${cg.lastMessage}`
                    : 'Синхронизировать CodeGraph';
                  return (
                    <div key={proj.id} className="px-2 py-2.5">
                      <div className="group flex items-center justify-between gap-1 px-2 pb-1.5">
                        <button
                          type="button"
                          aria-expanded={!collapsed}
                          title={collapsed ? 'Развернуть проект' : 'Свернуть проект'}
                          onClick={() => setProjectCollapsedState('local', proj.id)}
                          className="flex min-w-0 flex-1 items-center gap-1.5 rounded py-0.5 text-left hover:text-[var(--accent)]"
                        >
                          {collapsed ? (
                            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                          )}
                          <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                          <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                            {proj.name}
                          </span>
                        </button>
                        <div className="flex items-center gap-0.5 opacity-70 transition-opacity duration-150 group-hover:opacity-100">
                          <button
                            type="button"
                            disabled={cgSyncing}
                            onClick={() => void syncProjectCodeGraph(proj.rootPath)}
                            className="rounded p-1 transition-colors duration-150 hover:bg-[var(--bg-hover)] disabled:opacity-60"
                            title={cgTitle}
                            aria-label={`CodeGraph для ${proj.name}`}
                          >
                            {cgSyncing ? (
                              <RefreshCw className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                            ) : (
                              <Network
                                className={`h-3.5 w-3.5 ${
                                  cg?.syncState === 'synced'
                                    ? 'text-[var(--sem-add)]'
                                    : cg?.syncState === 'error'
                                      ? 'text-[var(--sem-del)]'
                                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                                }`}
                              />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => openUiSetupModal(proj)}
                            className="rounded p-1 text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            title="Настроить AI UI (DESIGN.md + guardrails)…"
                            aria-label={`Настроить AI UI для ${proj.name}`}
                          >
                            <Palette className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (collapsed) setProjectCollapsedState('local', proj.id, false);
                              setCreatingForProject(creatingForProject === proj.id ? null : proj.id);
                            }}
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

                      {!collapsed && (
                        <>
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

                          <div className="space-y-2">
                        {linkedPeers(party, projectLinks, proj.id).map((peer) => (
                          <div key={peer.id} className="rounded-md bg-[var(--bg-rail)] px-1 py-1">
                            <button type="button" onClick={() => void selectRemoteWorktree(peer)}
                              className="flex w-full items-center gap-1.5 px-1 py-1 text-[12px] text-[var(--text-secondary)] hover:text-[var(--accent)]">
                              <Eye className="size-3 shrink-0" />
                              <span className="truncate">{peer.ownerHandle.split('#')[0]} · {peer.branch}</span>
                              {!peer.isOnline && <span className="text-[var(--text-muted)]">офлайн</span>}
                            </button>
                            <FriendThreads wt={peer} />
                          </div>
                        ))}
                        {wts.map((wt) => {
                          const isActive = activeWorktree?.id === wt.id;
                          const status = agentStatusByWorktree[wt.id] ?? 'idle';
                          const visMeta = VISIBILITY_META[wt.visibility];
                          const VisIcon = visMeta.icon;
                          const sessions = sessionsByWorktree[wt.id] ?? [];
                          const activeSid = activeSessionIdByWorktree[wt.id];

                          return (
                            <div
                              key={wt.id}
                              className={`rounded-lg border transition-colors duration-150 ${
                                isActive
                                  ? 'border-[var(--border-strong)] bg-[var(--bg-elevated)]/70'
                                  : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]/50 hover:border-[var(--border-strong)]'
                              }`}
                            >
                              {/* Worktree card header */}
                              <div
                                onClick={() => void selectWorktree(wt)}
                                onContextMenu={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  const menuWidth = 252;
                                  const menuHeight = wt.isMain ? 88 : 128;
                                  setWorktreeMenu({
                                    wt,
                                    projectId: proj.id,
                                    x: Math.min(e.clientX, Math.max(8, window.innerWidth - menuWidth - 8)),
                                    y: Math.min(e.clientY, Math.max(8, window.innerHeight - menuHeight - 8)),
                                  });
                                }}
                                className="group flex cursor-pointer items-start justify-between gap-1.5 px-2.5 py-2"
                              >
                                <div className="flex min-w-0 flex-1 items-start gap-2">
                                  <span
                                    className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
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
                                    <div className="flex items-center gap-1.5">
                                      <span className="truncate text-[13px] font-semibold leading-tight text-[var(--text-primary)]">
                                        {wt.name.replace(/\s*\(main\)$/, '')}
                                      </span>
                                      {wt.isMain && (
                                        <span className="shrink-0 rounded border border-[var(--border-strong)] px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-[var(--text-secondary)]">
                                          ОСНОВНОЕ
                                        </span>
                                      )}
                                    </div>
                                    <div className="mt-0.5 flex items-center gap-1 font-mono-code text-[12px] text-[var(--text-muted)]">
                                      <GitBranch className="h-3 w-3 shrink-0" />
                                      <span className="truncate">{wt.branch}</span>
                                    </div>
                                  </div>
                                </div>

                                <div className="flex shrink-0 items-center gap-0.5">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setCreatingSessionForWt((prev) => (prev === wt.id ? null : wt.id));
                                    }}
                                    className={`rounded p-1 transition-colors duration-150 hover:bg-[var(--bg-canvas)] hover:text-[var(--accent)] ${
                                      creatingSessionForWt === wt.id
                                        ? 'bg-[var(--bg-canvas)] text-[var(--accent)]'
                                        : 'text-[var(--text-muted)]'
                                    }`}
                                    title="Новая сессия (выбрать ChatUI / TUI / Терминал)"
                                  >
                                    <MessageSquarePlus className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      const nextIdx =
                                        (VISIBILITY_CYCLE.indexOf(wt.visibility) + 1) %
                                        VISIBILITY_CYCLE.length;
                                      void setWorktreeVisibility(wt, VISIBILITY_CYCLE[nextIdx]!);
                                    }}
                                    className={`rounded p-1 transition-colors duration-150 hover:bg-[var(--bg-canvas)] ${visMeta.color}`}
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
                                      className="hidden rounded p-1 text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-canvas)] hover:text-[var(--sem-del)] group-hover:block"
                                      title="Удалить worktree"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  )}
                                </div>
                              </div>

                              {/* Typed session creator popover */}
                              {creatingSessionForWt === wt.id && (
                                <div
                                  onClick={(e) => e.stopPropagation()}
                                  className="flex items-center gap-1 border-t border-[var(--border-hairline)] bg-[var(--bg-rail)]/80 px-2 py-1.5"
                                >
                                  {(
                                    [
                                      { mode: 'chat' as SessionMode, label: 'Чат', Icon: MessageSquare },
                                      { mode: 'tui' as SessionMode, label: 'TUI', Icon: SquareTerminal },
                                      { mode: 'pty' as SessionMode, label: 'Терминал', Icon: Terminal },
                                    ] as const
                                  ).map(({ mode, label, Icon }) => (
                                    <button
                                      key={mode}
                                      type="button"
                                      onClick={() => {
                                        setCreatingSessionForWt(null);
                                        void createChatSession(wt, mode);
                                      }}
                                      className="inline-flex flex-1 items-center justify-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                                    >
                                      <Icon className="h-3 w-3 shrink-0" />
                                      <span>{label}</span>
                                    </button>
                                  ))}
                                </div>
                              )}

                              {/* Agent chat sessions tree inside worktree card */}
                              {sessions.length > 0 && (
                                <div className="space-y-0.5 border-t border-[var(--border-hairline)] px-1.5 py-1.5">
                                  {buildSessionTree(sessions).map(({ session: sess, depth }) => {
                                    const isSessActive = isActive && activeSid === sess.id;
                                    const mode = sess.mode ?? 'chat';
                                    const isHelper = sess.sessionKind === 'helper';
                                    const isWorkflowStep = Boolean(sess.workflowRunId);
                                    const sessStatus = agentStatusBySession[sess.id] ?? 'idle';
                                    const isSessRunning =
                                      sessStatus === 'thinking' ||
                                      sessStatus === 'tool_running' ||
                                      sessStatus === 'waiting_input' ||
                                      (isHelper && sess.helperStatus === 'running');
                                    const ModeIcon = isWorkflowStep
                                      ? Workflow
                                      : isHelper
                                        ? Users
                                        : mode === 'tui'
                                          ? SquareTerminal
                                          : mode === 'pty'
                                            ? Terminal
                                            : MessageSquare;
                                    const modeLabel = isWorkflowStep
                                      ? 'Workflow'
                                      : isHelper
                                        ? 'Напарник'
                                        : mode === 'tui'
                                          ? 'TUI'
                                          : mode === 'pty'
                                            ? 'Терминал'
                                            : 'ChatUI';
                                    const tooltip = isWorkflowStep
                                      ? `Шаг workflow (${sess.agentType}) · ${sess.helperStatus ?? 'running'}${sess.helperSummary ? ` — ${sess.helperSummary.slice(0, 120)}` : ''}`
                                      : isHelper
                                        ? `Напарник (${sess.agentType}) · ${sess.helperStatus ?? 'running'}${sess.helperSummary ? ` — ${sess.helperSummary.slice(0, 120)}` : ''}`
                                        : sess.handoffSourceMode
                                          ? `${modeLabel} (${sess.agentType}) · передано из ${sess.handoffSourceMode.toUpperCase()}`
                                          : `${modeLabel} (${sess.agentType})`;
                                    const indentPx = Math.min(depth, 3) * 14;
                                    return (
                                      <div
                                        key={sess.id}
                                        onClick={() => void selectChatSession(wt, sess.id)}
                                        title={tooltip}
                                        style={indentPx > 0 ? { marginLeft: `${indentPx}px` } : undefined}
                                        className={`group/sess flex cursor-pointer items-center justify-between gap-1.5 rounded-md px-2 py-1 text-[13px] transition-colors duration-150 ${
                                          depth > 0 ? 'border-l border-[var(--border-strong)] pl-2' : ''
                                        } ${
                                          isSessActive
                                            ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)]'
                                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                                        }`}
                                      >
                                        <span className="flex min-w-0 items-center gap-1.5">
                                          <ModeIcon className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                                          <span className="truncate">{sess.title}</span>
                                        </span>
                                        <div className="flex shrink-0 items-center gap-1.5">
                                          <ProviderIcon
                                            provider={sess.agentType}
                                            className="h-3 w-3 shrink-0 text-[var(--text-muted)]"
                                          />
                                          {isSessRunning ? (
                                            <span
                                              className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--accent)]"
                                              title="Агент работает"
                                            />
                                          ) : sessStatus === 'error' ? (
                                            <span
                                              className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--sem-del)]"
                                              title="Ошибка"
                                            />
                                          ) : null}
                                          <span className="tabular text-[11px] text-[var(--text-muted)] group-hover/sess:hidden">
                                            {formatRelativeTime(sess.updatedAt)}
                                          </span>
                                          {sessions.length > 1 && (
                                            <button
                                              type="button"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                deleteChatSession(wt.id, sess.id);
                                              }}
                                              className="hidden rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--sem-del)] group-hover/sess:block"
                                              title="Удалить сессию"
                                            >
                                              <X className="h-3 w-3" />
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          );
                        })}
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}

      {/* ================= PARTY CHAT TAB ================= */}
      {section === 'chat' && !partyChatPoppedOut && (
        <PartyChatPanel
          mode="sidebar"
          onPopout={() => {
            void window.partyvibe.openPartyChatWindow?.().catch(() => {});
          }}
        />
      )}

      {/* ================= PARTY TAB ================= */}
      {section === 'party' && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {party?.connectionState && (
            <div role="status" className="px-4 py-2 text-[13px] text-[var(--sem-warn)]">
              {party.connectionState === 'expired' ? 'Сессия истекла. Войди снова.'
                : party.connectionState === 'retrying' ? 'Нет связи. Переподключение…'
                : 'Подключение к пати…'}
            </div>
          )}
          {!party?.user ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!username.trim()) return;
                void partyLogin(serverUrl, username, loginPassword || undefined);
              }}
              className="space-y-3 p-4"
            >
              <div className="space-y-1">
                <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                  Подключение к пати
                </div>
                <p className="text-[13px] leading-relaxed text-[var(--text-secondary)]">
                  Выбери ник (получишь тег вида <span className="font-mono-code">nick#4821</span>)
                  или введи существующий тег для входа.
                </p>
              </div>
              <div className="space-y-2">
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Никнейм или nick#1234"
                  className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <input
                  type="password"
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder="Пароль (опционально)"
                  className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                {!loginPassword && (
                  <p className="text-[12px] text-[var(--sem-warn)]">
                    Без пароля любой, кто знает ник, может войти в твой аккаунт.
                  </p>
                )}
                <input
                  type="text"
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                  placeholder="http://127.0.0.1:4780"
                  className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono-code text-[12px] text-[var(--text-secondary)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={!username.trim()}
                className="w-full rounded-md bg-[var(--accent)] py-2 text-[13px] font-medium text-white transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-40"
              >
                Войти в онлайн
              </button>
            </form>
          ) : (
            <div className="divide-y divide-[var(--border-hairline)]">
              {/* Profile row */}
              <div className="flex items-center justify-between px-4 py-3">
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{
                      backgroundColor: party.connected ? 'var(--sem-add)' : 'var(--sem-warn)',
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => copyText(party.user!.handle, party.user!.handle)}
                    className="flex min-w-0 items-center gap-1.5 truncate font-mono-code text-[13px] font-medium text-[var(--text-primary)] hover:text-[var(--accent)]"
                    title="Нажми чтобы скопировать свой тег"
                  >
                    <span className="truncate">{party.user.handle}</span>
                    <Copy className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => void partyLogout()}
                  className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--sem-del)]"
                  title="Выйти"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* Orca-style Space Cards with My Projects + Friend Projects */}
              <div className="space-y-2.5 px-3 py-3">
                <div className="flex items-center justify-between px-1">
                  <span className="text-[13px] font-medium text-[var(--text-secondary)]">
                    Пространства ({party.spaces.length})
                  </span>
                  <div className="flex items-center gap-2 text-[13px]">
                    <button
                      type="button"
                      onClick={() =>
                        setSpaceInputMode(spaceInputMode === 'create' ? 'none' : 'create')
                      }
                      className="text-[var(--text-secondary)] transition-colors duration-150 hover:text-[var(--text-primary)]"
                    >
                      + Создать
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setSpaceInputMode(spaceInputMode === 'join' ? 'none' : 'join')
                      }
                      className="text-[var(--text-secondary)] transition-colors duration-150 hover:text-[var(--text-primary)]"
                    >
                      Войти
                    </button>
                  </div>
                </div>

                {spaceInputMode !== 'none' && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!spaceInputValue.trim()) return;
                      if (spaceInputMode === 'create') void partyCreateSpace(spaceInputValue);
                      else void partyJoinSpace(spaceInputValue);
                      setSpaceInputValue('');
                      setSpaceInputMode('none');
                    }}
                    className="flex gap-1.5"
                  >
                    <input
                      type="text"
                      value={spaceInputValue}
                      onChange={(e) => setSpaceInputValue(e.target.value)}
                      placeholder={
                        spaceInputMode === 'create' ? 'Название комнаты' : 'Код VIBE-XXXX'
                      }
                      autoFocus
                      className="min-w-0 flex-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="rounded-md bg-[var(--accent)] px-2.5 py-1 text-[13px] font-medium text-white"
                    >
                      ОК
                    </button>
                  </form>
                )}

                {showPartyNewProjInput && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleCreateProject().then(() => setShowPartyNewProjInput(false));
                    }}
                    className="flex gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-2"
                  >
                    <input
                      type="text"
                      value={newProjName}
                      onChange={(e) => setNewProjName(e.target.value)}
                      placeholder="Новый проект (git init)"
                      autoFocus
                      className="min-w-0 flex-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="rounded-md bg-[var(--accent)] px-2 py-1 text-[12px] font-medium text-white"
                    >
                      ОК
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowPartyNewProjInput(false)}
                      className="rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </form>
                )}

                {party.spaces.length === 0 ? (
                  <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/60 p-3 text-[13px] text-[var(--text-muted)]">
                    Создай пространство или войди по коду друга.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {party.spaces.map((sp) => {
                      const isActiveSpace = sp.id === party.activeSpaceId;
                      const isCollapsed = collapsedSpaces[sp.id] ?? !isActiveSpace;
                      const isOwner = sp.ownerId === party.user?.id;
                      const menuOpen = openSpaceMenuId === sp.id;

                      return (
                        <div
                          key={sp.id}
                          className={`rounded-lg border transition-colors duration-150 ${
                            isActiveSpace
                              ? 'border-[var(--accent)]/40 bg-[var(--bg-canvas)]/80'
                              : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]/40'
                          }`}
                        >
                          {/* Card Header (Orca-style: Icon + Title | Chevron + ... + Plus) */}
                          <div className="relative flex items-center justify-between gap-1 px-2.5 py-2">
                            <button
                              type="button"
                              onClick={() => {
                                if (!isActiveSpace) {
                                  void partySetActiveSpace(sp.id);
                                  setCollapsedSpaces((prev) => ({ ...prev, [sp.id]: false }));
                                } else {
                                  setCollapsedSpaces((prev) => ({
                                    ...prev,
                                    [sp.id]: !isCollapsed,
                                  }));
                                }
                              }}
                              className="flex min-w-0 flex-1 items-center gap-2 text-left"
                            >
                              <span
                                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[11px] font-semibold ${
                                  isActiveSpace
                                    ? 'bg-[var(--accent)] text-white'
                                    : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
                                }`}
                              >
                                {sp.name.slice(0, 1).toUpperCase()}
                              </span>
                              <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                {sp.name}
                              </span>
                              <span className="shrink-0 tabular text-[11px] text-[var(--text-muted)]">
                                {sp.members.length}
                              </span>
                            </button>

                            <div className="flex shrink-0 items-center gap-0.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setCollapsedSpaces((prev) => ({
                                    ...prev,
                                    [sp.id]: !isCollapsed,
                                  }))
                                }
                                className="rounded p-1 text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                title={isCollapsed ? 'Развернуть' : 'Свернуть'}
                              >
                                {isCollapsed ? (
                                  <ChevronRight className="h-3.5 w-3.5" />
                                ) : (
                                  <ChevronDown className="h-3.5 w-3.5" />
                                )}
                              </button>

                              <button
                                type="button"
                                onClick={() => setOpenSpaceMenuId(menuOpen ? null : sp.id)}
                                className="rounded p-1 text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                title="Действия с пространством"
                              >
                                <MoreHorizontal className="h-3.5 w-3.5" />
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  if (!isActiveSpace) void partySetActiveSpace(sp.id);
                                  setCollapsedSpaces((prev) => ({ ...prev, [sp.id]: false }));
                                  void addProject();
                                }}
                                className="rounded p-1 text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                                title="Добавить папку проекта в пространство"
                              >
                                <Plus className="h-3.5 w-3.5" />
                              </button>
                            </div>

                            {menuOpen && (
                              <div className="absolute right-2 top-9 z-30 w-48 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] py-1 shadow-xl">
                                <button
                                  type="button"
                                  onClick={() => {
                                    copyText(
                                      sp.inviteCode,
                                      party?.user?.anonymousMode ? 'код комнаты' : sp.inviteCode,
                                    );
                                    setOpenSpaceMenuId(null);
                                  }}
                                  className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                >
                                  <span>Инвайт-код</span>
                                  <span
                                    className={`font-mono-code text-[11px] text-[var(--text-muted)] ${
                                      party?.user?.anonymousMode ? 'blur-[4px] select-none' : ''
                                    }`}
                                  >
                                    {sp.inviteCode}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (!isActiveSpace) void partySetActiveSpace(sp.id);
                                    setShowPartyNewProjInput(true);
                                    setOpenSpaceMenuId(null);
                                  }}
                                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                >
                                  <FolderPlus className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                                  <span>Новый проект</span>
                                </button>
                                <div className="my-1 border-t border-[var(--border-hairline)]" />
                                {isOwner ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setOpenSpaceMenuId(null);
                                      void partyDeleteSpace(sp.id);
                                    }}
                                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12px] text-[var(--sem-del)] hover:bg-[var(--bg-hover)]"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                    <span>Удалить пространство</span>
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setOpenSpaceMenuId(null);
                                      void partyLeaveSpace(sp.id);
                                    }}
                                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12px] text-[var(--sem-del)] hover:bg-[var(--bg-hover)]"
                                  >
                                    <LogOut className="h-3.5 w-3.5" />
                                    <span>Выйти из пространства</span>
                                  </button>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Card Body */}
                          {!isCollapsed && (
                            <div className="space-y-2.5 border-t border-[var(--border-hairline)] px-2.5 py-2.5">
                              <button
                                type="button"
                                onClick={() =>
                                  copyText(
                                    sp.inviteCode,
                                    party?.user?.anonymousMode ? 'код комнаты' : sp.inviteCode,
                                  )
                                }
                                className="flex w-full items-center justify-between rounded-md bg-[var(--bg-elevated)]/70 px-2 py-1 text-[12px] text-[var(--text-secondary)] transition-colors duration-150 hover:text-[var(--text-primary)]"
                                title="Скопировать инвайт-код пространства"
                              >
                                <span>Код комнаты</span>
                                <span className="flex items-center gap-1 font-mono-code text-[var(--text-primary)]">
                                  <span
                                    className={
                                      party?.user?.anonymousMode ? 'blur-[4px] select-none' : ''
                                    }
                                  >
                                    {sp.inviteCode}
                                  </span>
                                  <Copy className="h-3 w-3 text-[var(--text-muted)]" />
                                </span>
                              </button>

                              {!isActiveSpace ? (
                                <button
                                  type="button"
                                  onClick={() => void partySetActiveSpace(sp.id)}
                                  className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] py-1.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors duration-150 hover:border-[var(--accent)] hover:text-[var(--accent)]"
                                >
                                  Переключиться сюда
                                </button>
                              ) : (
                                <>
                                  {/* My Projects inside Space */}
                                  <div className="space-y-1.5">
                                    <div className="flex items-center justify-between px-0.5 text-[12px] font-medium text-[var(--text-secondary)]">
                                      <span>Мои проекты ({projects.length})</span>
                                      <button
                                        type="button"
                                        onClick={() => void addProject()}
                                        className="text-[11px] text-[var(--accent)] hover:underline"
                                      >
                                        + папка
                                      </button>
                                    </div>

                                    {projects.length === 0 ? (
                                      <div className="rounded-md bg-[var(--bg-elevated)]/40 px-2 py-1.5 text-[12px] text-[var(--text-muted)]">
                                        Добавь папку — друзья сразу увидят твои открытые ворктри.
                                      </div>
                                    ) : (
                                      <div className="space-y-1.5">
                                        {projects.map((proj) => {
                                          const wts = worktreesByProject[proj.id] ?? [];
                                          const collapsed = isProjectCollapsed(collapsedProjects, 'own', proj.id);
                                          return (
                                            <div key={proj.id} className="space-y-0.5">
                                              <div className="flex items-center gap-1.5 px-1 text-[12px] font-semibold text-[var(--text-primary)]">
                                                <button
                                                  type="button"
                                                  aria-expanded={!collapsed}
                                                  title={collapsed ? 'Развернуть проект' : 'Свернуть проект'}
                                                  onClick={() => setProjectCollapsedState('own', proj.id)}
                                                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left hover:text-[var(--accent)]"
                                                >
                                                  {collapsed ? (
                                                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                                                  ) : (
                                                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                                                  )}
                                                  <FolderGit2 className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                                                  <span className="truncate">{proj.name}</span>
                                                </button>
                                              </div>
                                              {!collapsed && (
                                                <div className="space-y-0.5 pl-1">
                                                {wts.map((wt) => {
                                                  const isActiveWt = activeWorktree?.id === wt.id;
                                                  const status = agentStatusByWorktree[wt.id] ?? 'idle';
                                                  const visMeta = VISIBILITY_META[wt.visibility];
                                                  const VisIcon = visMeta.icon;
                                                  return (
                                                    <div
                                                      key={wt.id}
                                                      onClick={() => void selectWorktree(wt)}
                                                      className={`group flex cursor-pointer items-center justify-between gap-1.5 rounded-md px-2 py-1.5 transition-colors duration-150 ${
                                                        isActiveWt
                                                          ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                                                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                                                      }`}
                                                    >
                                                      <div className="min-w-0 flex-1">
                                                        <div className="flex items-center gap-1.5">
                                                          <span
                                                            className="h-2 w-2 shrink-0 rounded-full"
                                                            style={{
                                                              backgroundColor:
                                                                status === 'thinking' ||
                                                                status === 'tool_running'
                                                                  ? 'var(--accent)'
                                                                  : status === 'error'
                                                                    ? 'var(--sem-del)'
                                                                    : 'var(--sem-add)',
                                                            }}
                                                          />
                                                          <span className="truncate text-[12px] font-medium">
                                                            {wt.name}
                                                          </span>
                                                        </div>
                                                        <div className="mt-0.5 flex items-center gap-1.5 pl-3.5 font-mono-code text-[11px] text-[var(--text-muted)]">
                                                          <GitBranch className="h-2.5 w-2.5 shrink-0" />
                                                          <span className="truncate">{wt.branch}</span>
                                                        </div>
                                                      </div>

                                                      <button
                                                        type="button"
                                                        onClick={(e) => {
                                                          e.stopPropagation();
                                                          const next =
                                                            VISIBILITY_CYCLE[
                                                              (VISIBILITY_CYCLE.indexOf(
                                                                wt.visibility,
                                                              ) +
                                                                1) %
                                                                VISIBILITY_CYCLE.length
                                                            ]!;
                                                          void setWorktreeVisibility(wt, next);
                                                        }}
                                                        className={`rounded p-1 transition-colors duration-150 hover:bg-[var(--bg-canvas)] ${visMeta.color}`}
                                                        title={`Видимость: ${visMeta.label} (нажми чтобы сменить)`}
                                                      >
                                                        <VisIcon className="h-3 w-3" />
                                                      </button>
                                                    </div>
                                                  );
                                                })}
                                                </div>
                                              )}
                                            </div>
                                          );
                                        })}
                                      </div>
                                    )}
                                  </div>

                                  {/* Friend Projects & Worktrees inside Space */}
                                  <div className="space-y-1.5 border-t border-[var(--border-hairline)] pt-2">
                                    <div className="px-0.5 text-[12px] font-medium text-[var(--text-secondary)]">
                                      Проекты друзей ({friendProjectGroups.length})
                                    </div>
                                    {friendProjectGroups.length === 0 ? (
                                      <div className="px-0.5 text-[12px] text-[var(--text-muted)]">
                                        Пока никого нет. Поделись кодом комнаты с другом.
                                      </div>
                                    ) : (
                                      <div className="space-y-2">
                                        {friendProjectGroups.map(([key, wts]) => {
                                          const collapsed = isProjectCollapsed(collapsedProjects, 'friend', key);
                                          return (
                                            <div key={key} className="space-y-0.5">
                                              <div className="flex items-center gap-1.5 px-1 text-[12px] font-semibold text-[var(--text-primary)]">
                                                <button
                                                  type="button"
                                                  aria-expanded={!collapsed}
                                                  title={collapsed ? 'Развернуть проект' : 'Свернуть проект'}
                                                  onClick={() => setProjectCollapsedState('friend', key)}
                                                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left hover:text-[var(--accent)]"
                                                >
                                                  {collapsed ? (
                                                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                                                  ) : (
                                                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                                                  )}
                                                  <FolderGit2 className="h-3 w-3 shrink-0 text-[var(--sem-add)]" />
                                                  <span className="truncate">{wts[0]?.projectName || 'Без проекта'}</span>
                                                </button>
                                              </div>
                                              {!collapsed && (
                                                <div className="space-y-0.5 pl-1">
                                              {wts.map((rwt) => {
                                                const active = activeRemoteWorktree?.id === rwt.id;
                                                return (
                                                  <div key={rwt.id}>
                                                  <button
                                                    type="button"
                                                    onClick={() => void selectRemoteWorktree(rwt)}
                                                    className={`flex w-full items-start justify-between rounded-md px-2 py-1.5 text-left transition-colors duration-150 ${
                                                      active
                                                        ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                                                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                                                    }`}
                                                  >
                                                    <div className="min-w-0 flex-1">
                                                      <div className="flex items-center gap-1.5">
                                                        <span
                                                          className="h-2 w-2 shrink-0 rounded-full"
                                                          style={{
                                                            backgroundColor: rwt.isOnline
                                                              ? rwt.agentStatus === 'thinking' ||
                                                                rwt.agentStatus === 'tool_running'
                                                                ? 'var(--accent)'
                                                                : 'var(--sem-add)'
                                                              : 'var(--border-strong)',
                                                          }}
                                                        />
                                                        <span className="truncate text-[12px] font-medium">
                                                          {rwt.ownerHandle.split('#')[0]} · {rwt.name}
                                                        </span>
                                                      </div>
                                                      <div className="mt-0.5 flex items-center gap-1.5 pl-3.5 font-mono-code text-[11px] text-[var(--text-muted)]">
                                                        <GitBranch className="h-2.5 w-2.5 shrink-0" />
                                                        <span className="truncate">{rwt.branch}</span>
                                                        {!rwt.isOnline && <span>офлайн</span>}
                                                      </div>
                                                    </div>
                                                    <div className="flex items-center gap-1">
                                                      {rwt.streamInfo?.active && (
                                                        <span
                                                          role="button"
                                                          tabIndex={0}
                                                          onClick={(e) => {
                                                            e.stopPropagation();
                                                            watchRemoteStream(
                                                              rwt.id,
                                                              `${rwt.ownerHandle.split('#')[0]} · ${rwt.streamInfo!.title}`,
                                                              false,
                                                            );
                                                          }}
                                                          onContextMenu={(e) => {
                                                            e.preventDefault();
                                                            e.stopPropagation();
                                                            setAudioMenu({
                                                              kind: 'stream',
                                                              title: `${rwt.ownerHandle.split('#')[0]} · ${rwt.streamInfo!.title}`,
                                                              pos: { x: e.clientX, y: e.clientY },
                                                            });
                                                          }}
                                                          onKeyDown={(e) => {
                                                            if (e.key === 'Enter' || e.key === ' ') {
                                                              e.stopPropagation();
                                                              watchRemoteStream(
                                                                rwt.id,
                                                                `${rwt.ownerHandle.split('#')[0]} · ${rwt.streamInfo!.title}`,
                                                                false,
                                                              );
                                                            }
                                                          }}
                                                          title={`Смотреть стрим: ${rwt.streamInfo.title}`}
                                                          className="inline-flex cursor-pointer items-center justify-center rounded-full bg-[var(--accent)]/20 p-1 text-[var(--accent)] transition-colors duration-150 hover:bg-[var(--accent)] hover:text-white"
                                                        >
                                                          <Radio className="h-3 w-3 animate-pulse" />
                                                        </span>
                                                      )}
                                                      {rwt.diffSummary.length > 0 && (
                                                        <span className="tabular text-[11px] text-[var(--accent)]">
                                                          {rwt.diffSummary.length}
                                                        </span>
                                                      )}
                                                    </div>
                                                  </button>
                                                  {rwt.visibility === 'party' && <FriendThreads wt={rwt} />}
                                                  </div>
                                                );
                                              })}
                                                </div>
                                              )}
                                            </div>
                                          );
                                        })}
                                      </div>
                                    )}
                                  </div>
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Space Members — 1-click "+ в друзья" */}
              {activeSpace && activeSpace.members.length > 1 && (
                <div className="space-y-1.5 px-4 py-3">
                  <span className="text-[13px] font-medium text-[var(--text-secondary)]">
                    В комнате ({activeSpace.members.length})
                  </span>
                  <div className="space-y-1.5">
                    {activeSpace.members
                      .filter((m) => m.id !== party.user?.id)
                      .map((m) => {
                        const isFriend = party.friends.some((f) => f.id === m.id);
                        const myRole = party.user
                          ? getSpaceRole(activeSpace, party.user.id)
                          : 'member';
                        const memberRole = getSpaceRole(activeSpace, m.id);
                        const roleBadge = SPACE_ROLE_BADGE[memberRole];
                        const canAct =
                          canModerateVoice(myRole, memberRole) ||
                          canKickFromSpace(myRole, memberRole) ||
                          getAssignableSpaceRoles(myRole, memberRole).length > 0;
                        const displayName = m.handle.split('#')[0] ?? m.handle;
                        return (
                          <div
                            key={m.id}
                            onContextMenu={
                              canAct
                                ? (e) => {
                                    e.preventDefault();
                                    setAudioMenu({
                                      kind: 'member',
                                      userId: m.id,
                                      title: displayName,
                                      pos: { x: e.clientX, y: e.clientY },
                                    });
                                  }
                                : undefined
                            }
                            title={canAct ? `${m.handle} (ПКМ для управления)` : m.handle}
                            className={`flex items-center justify-between gap-2 rounded-md px-1 py-0.5 text-[13px] ${
                              canAct ? 'hover:bg-[var(--bg-hover)]' : ''
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <UserAvatar
                                username={m.username}
                                avatarColor={m.avatarColor}
                                avatarUrl={m.avatarUrl}
                                size="xs"
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-[13px] text-[var(--text-primary)]">
                                    {m.handle}
                                  </span>
                                  {roleBadge && (
                                    <span
                                      className={`shrink-0 rounded px-1 py-0.2 text-[10px] font-medium ${roleBadge.className}`}
                                    >
                                      {roleBadge.label}
                                    </span>
                                  )}
                                </div>
                                {m.statusText && (
                                  <div className="truncate text-[11px] text-[var(--text-muted)]">
                                    {m.statusText}
                                  </div>
                                )}
                              </div>
                            </div>
                            {!isFriend && (
                              <button
                                type="button"
                                onClick={() => void partySendFriendRequest(m.handle)}
                                className="shrink-0 text-[12px] text-[var(--accent)] hover:underline"
                              >
                                + друг
                              </button>
                            )}
                          </div>
                        );
                      })}
                  </div>
                </div>
              )}

              {/* WebRTC Voice Room Dock with Mic/Speaker selector & Discord speaking ring */}
              {activeSpace && (
                <div className="space-y-2.5 px-4 py-3">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text-secondary)]">
                      <Volume2 className="h-3.5 w-3.5 text-[var(--sem-add)]" />
                      Голосовой канал
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span className="tabular text-[13px] text-[var(--text-muted)]">
                        {(voicePeersBySpace[activeSpace.id] ?? []).length}
                      </span>
                      {soundboardSettings.hearOutsideVoice && voiceSpaceId !== activeSpace.id && (
                        <button
                          type="button"
                          data-soundboard-trigger="true"
                          onClick={() => setSoundboardOpen(!soundboardOpen)}
                          className={`rounded p-1 transition-colors duration-150 ${
                            soundboardOpen
                              ? 'bg-[var(--accent)]/15 text-[var(--accent)]'
                              : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                          }`}
                          title="Soundboard (Ctrl+Shift+B)"
                        >
                          <Music className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setShowAudioSettings((v) => !v)}
                        className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        title="Выбор микрофона и динамиков"
                      >
                        <Settings2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {showAudioSettings && (
                    <div className="space-y-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2.5 text-[12px]">
                      <div className="space-y-1">
                        <label className="text-[var(--text-muted)]">Микрофон</label>
                        <select
                          value={selectedMicId}
                          onChange={(e) => {
                            setSelectedMicId(e.target.value);
                            void voiceManager.switchInputDevice(e.target.value);
                          }}
                          className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-1 text-[12px] text-[var(--text-primary)] focus:outline-none"
                        >
                          <option value="">По умолчанию</option>
                          {audioInputs.map((d, idx) => (
                            <option key={d.deviceId} value={d.deviceId}>
                              {d.label || `Микрофон ${idx + 1}`}
                            </option>
                          ))}
                        </select>
                      </div>
                      {audioOutputs.length > 0 && (
                        <div className="space-y-1">
                          <label className="text-[var(--text-muted)]">Вывод звука</label>
                          <select
                            value={selectedSpeakerId}
                            onChange={(e) => {
                              setSelectedSpeakerId(e.target.value);
                              void voiceManager.switchOutputDevice(e.target.value);
                            }}
                            className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-1 text-[12px] text-[var(--text-primary)] focus:outline-none"
                          >
                            <option value="">По умолчанию</option>
                            {audioOutputs.map((d, idx) => (
                              <option key={d.deviceId} value={d.deviceId}>
                                {d.label || `Динамики ${idx + 1}`}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  )}

                  {(voicePeersBySpace[activeSpace.id] ?? []).length > 0 && (
                    <div className="space-y-1">
                      {(voicePeersBySpace[activeSpace.id] ?? []).map((vp) => {
                        const isMe = vp.userId === party.user?.id;
                        const peerAudio = voicePeerAudio[vp.userId] ?? {
                          volume: 100,
                          muted: false,
                        };
                        const isLocallyMuted = !isMe && peerAudio.muted;
                        const isVolumeModified = !isMe && !isLocallyMuted && peerAudio.volume !== 100;
                        const isSpeaking =
                          voiceSpeakingUserIds.includes(vp.userId) &&
                          !vp.muted &&
                          !isLocallyMuted &&
                          (!voiceDeafened || isMe);
                        const member = activeSpace.members.find((m) => m.id === vp.userId);
                        const displayName = vp.handle.split('#')[0] ?? vp.handle;
                        const peerRole = getSpaceRole(activeSpace, vp.userId);
                        const peerRoleBadge = SPACE_ROLE_BADGE[peerRole];

                        return (
                          <div
                            key={vp.userId}
                            onContextMenu={
                              isMe
                                ? undefined
                                : (e) => {
                                    e.preventDefault();
                                    setAudioMenu({
                                      kind: 'voice',
                                      userId: vp.userId,
                                      title: displayName,
                                      pos: { x: e.clientX, y: e.clientY },
                                    });
                                  }
                            }
                            title={
                              isMe
                                ? undefined
                                : isLocallyMuted
                                  ? `${displayName}: замьючен локально (ПКМ для настройки)`
                                  : `${displayName}: громкость ${peerAudio.volume}% (ПКМ для настройки)`
                            }
                            className={`flex items-center justify-between gap-2 rounded-md px-1.5 py-1 text-[13px] transition-colors duration-150 ${
                              isMe ? '' : 'hover:bg-[var(--bg-hover)]'
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <span
                                className={`rounded-full p-[1.5px] transition-shadow duration-150 ${
                                  isSpeaking
                                    ? 'ring-2 ring-[var(--sem-add)]'
                                    : ''
                                } ${isLocallyMuted ? 'opacity-50' : ''}`}
                              >
                                <UserAvatar
                                  username={vp.handle}
                                  avatarColor={vp.avatarColor}
                                  avatarUrl={member?.avatarUrl}
                                  size="xs"
                                />
                              </span>
                              <span
                                className={`truncate ${
                                  isLocallyMuted
                                    ? 'text-[var(--text-muted)] line-through'
                                    : isSpeaking
                                      ? 'font-medium text-[var(--sem-add)]'
                                      : 'text-[var(--text-primary)]'
                                }`}
                              >
                                {displayName}
                              </span>
                              {peerRoleBadge && (
                                <span
                                  className={`shrink-0 rounded px-1 py-0.2 text-[10px] font-medium ${peerRoleBadge.className}`}
                                >
                                  {peerRoleBadge.label}
                                </span>
                              )}
                              {soundboardLastEvent &&
                                soundboardLastEvent.spaceId === activeSpace.id &&
                                soundboardLastEvent.senderId === vp.userId && (
                                  <span
                                    className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--accent)]/15 px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--accent)]"
                                    title={SOUNDBOARD_SOUND_BY_ID[soundboardLastEvent.soundId]?.label}
                                  >
                                    <span aria-hidden="true">
                                      {SOUNDBOARD_SOUND_BY_ID[soundboardLastEvent.soundId]?.emoji}
                                    </span>
                                    <span className="max-w-[70px] truncate">
                                      {SOUNDBOARD_SOUND_BY_ID[soundboardLastEvent.soundId]?.label}
                                    </span>
                                  </span>
                                )}
                            </div>

                            <div className="flex shrink-0 items-center gap-1">
                              {!isMe && (
                                <button
                                  type="button"
                                  aria-label={`Настроить звук для ${displayName}`}
                                  onClick={(e) => {
                                    const rect = e.currentTarget.getBoundingClientRect();
                                    setAudioMenu({
                                      kind: 'voice',
                                      userId: vp.userId,
                                      title: displayName,
                                      pos: { x: rect.left, y: rect.bottom + 4 },
                                    });
                                  }}
                                  className={`inline-flex items-center gap-1 rounded px-1 py-0.5 transition-colors duration-150 hover:bg-[var(--bg-canvas)] ${
                                    isLocallyMuted
                                      ? 'text-[var(--sem-warn)]'
                                      : isVolumeModified
                                        ? 'text-[var(--accent)]'
                                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                                  }`}
                                  title={
                                    isLocallyMuted
                                      ? 'Замьючен локально'
                                      : `Громкость: ${peerAudio.volume}%`
                                  }
                                >
                                  {isLocallyMuted ? (
                                    <VolumeX className="h-3.5 w-3.5" />
                                  ) : isVolumeModified ? (
                                    <span className="tabular font-mono-code text-[11px]">
                                      {peerAudio.volume}%
                                    </span>
                                  ) : (
                                    <Volume2 className="h-3.5 w-3.5 opacity-60" />
                                  )}
                                </button>
                              )}
                              {vp.muted && (
                                <span
                                  title={
                                    vp.serverMuted
                                      ? 'Микрофон отключён модератором'
                                      : 'Микрофон выключен'
                                  }
                                  className={
                                    vp.serverMuted
                                      ? 'rounded bg-[var(--sem-del)]/15 p-0.5'
                                      : undefined
                                  }
                                >
                                  <MicOff className="h-3.5 w-3.5 text-[var(--sem-del)]" />
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {voiceSpaceId === activeSpace.id ? (
                    <div className="flex items-center justify-between rounded-md bg-[var(--bg-elevated)] px-2.5 py-1.5">
                      <span className="text-[13px] font-medium text-[var(--sem-add)]">
                        В голосе
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          data-soundboard-trigger="true"
                          onClick={() => setSoundboardOpen(!soundboardOpen)}
                          className={`rounded p-1.5 transition-colors duration-150 ${
                            soundboardOpen
                              ? 'bg-[var(--accent)]/20 text-[var(--accent)]'
                              : soundboardSettings.muted
                                ? 'text-[var(--text-muted)] opacity-60 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                          }`}
                          title={
                            soundboardSettings.muted
                              ? 'Soundboard (звук выключен · Ctrl+Shift+B)'
                              : 'Soundboard (Ctrl+Shift+B)'
                          }
                          aria-label="Открыть Soundboard"
                        >
                          <Music className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={toggleVoiceMute}
                          aria-disabled={voiceServerMuted}
                          className={`rounded p-1.5 transition-colors duration-150 ${
                            voiceServerMuted
                              ? 'cursor-not-allowed bg-[var(--sem-del)]/25 text-[var(--sem-del)] opacity-75'
                              : voiceMuted
                                ? 'bg-[var(--sem-del)]/20 text-[var(--sem-del)]'
                                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                          }`}
                          title={
                            voiceServerMuted
                              ? 'Микрофон отключён модератором'
                              : voiceMuted
                                ? 'Включить микрофон'
                                : 'Выключить микрофон'
                          }
                        >
                          {voiceMuted ? (
                            <MicOff className="h-3.5 w-3.5" />
                          ) : (
                            <Mic className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={toggleVoiceDeafen}
                          className={`rounded p-1.5 transition-colors duration-150 ${
                            voiceDeafened
                              ? 'bg-[var(--sem-del)]/20 text-[var(--sem-del)]'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                          }`}
                          title={voiceDeafened ? 'Включить звук' : 'Отключить звук'}
                        >
                          {voiceDeafened ? (
                            <HeadphoneOff className="h-3.5 w-3.5" />
                          ) : (
                            <Headphones className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => leaveVoice()}
                          className="rounded p-1.5 text-[var(--sem-del)] hover:bg-[var(--sem-del)]/15"
                          title="Выйти из голоса"
                        >
                          <PhoneOff className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void joinVoice()}
                      className="w-full rounded-md border border-[var(--border-strong)] py-1.5 text-[13px] font-medium text-[var(--text-primary)] transition-colors duration-150 hover:bg-[var(--bg-elevated)]"
                    >
                      Подключиться к голосу
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {/* Compact GitHub Watcher status strip when enabled or active */}
      {githubWatcher &&
        (githubWatcher.settings.enabled ||
          githubWatcher.tasks.some((t) => t.status === 'running' || t.status === 'interrupted')) && (
          <button
            type="button"
            onClick={() => onOpenGitHubSettings?.()}
            className="flex h-7 w-full shrink-0 items-center justify-between gap-2 border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)]/60 px-3 text-left text-[12px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            title="Открыть настройки GitHub Issue Watcher"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <GitPullRequest
                className={`size-3.5 shrink-0 ${
                  githubWatcher.lastPollError
                    ? 'text-[var(--sem-del)]'
                    : githubWatcher.tasks.some((t) => t.status === 'running')
                      ? 'text-[var(--accent)]'
                      : 'text-[var(--sem-add)]'
                }`}
              />
              <span className="truncate font-medium">GitHub Watcher</span>
            </span>
            <span className="shrink-0 font-mono-code text-[11px] text-[var(--text-muted)] tabular">
              {(() => {
                const running = githubWatcher.tasks.filter((t) => t.status === 'running').length;
                const interrupted = githubWatcher.tasks.filter(
                  (t) => t.status === 'interrupted',
                ).length;
                if (running > 0) return `${running} в работе`;
                if (interrupted > 0) return `${interrupted} прерв.`;
                if (githubWatcher.lastPollError) return 'ошибка';
                return 'активен';
              })()}
            </span>
          </button>
        )}

      {/* Compact Workflows status strip */}
      <button
        type="button"
        onClick={() => openWorkflowsModal()}
        className="flex h-7 w-full shrink-0 items-center justify-between gap-2 border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)]/60 px-3 text-left text-[12px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        title="Открыть Workflows (сценарии и запуски)"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <Workflow
            className={`size-3.5 shrink-0 ${
              workflowsSnap?.runs.some((r) => r.status === 'running')
                ? 'text-[var(--accent)]'
                : 'text-[var(--text-muted)]'
            }`}
          />
          <span className="truncate font-medium">Workflows</span>
        </span>
        <span className="shrink-0 font-mono-code text-[11px] text-[var(--text-muted)] tabular">
          {(() => {
            if (!workflowsSnap) return '0';
            const running = workflowsSnap.runs.filter(
              (r) => r.status === 'running' || r.status === 'queued',
            ).length;
            if (running > 0) return `${running} в работе`;
            const validCount = workflowsSnap.workflows.filter((w) => w.valid).length;
            return `${validCount}`;
          })()}
        </span>
      </button>

      {/* Global bottom sticky bar (Friends + Usage popovers, Discord-style) */}
      <div
        ref={stickyBarRef}
        className="flex shrink-0 items-center gap-1.5 border-t border-[var(--border-hairline)] bg-[var(--bg-rail)] px-2.5 py-2"
      >
        <button
          type="button"
          onClick={() => setActivePopover((prev) => (prev === 'friends' ? null : 'friends'))}
          aria-expanded={activePopover === 'friends'}
          aria-haspopup="dialog"
          className={`flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[12.5px] font-medium transition-colors duration-150 ${
            activePopover === 'friends'
              ? 'border-[var(--accent)] bg-[var(--accent)]/12 text-[var(--text-primary)]'
              : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
          }`}
          title="Друзья (добавление, заявки, приглашения)"
        >
          <Users className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">Друзья</span>
          {(party?.incomingRequests.length ?? 0) > 0 && (
            <span className="shrink-0 rounded-full bg-[var(--accent)] px-1.5 py-0.2 font-mono-code text-[10.5px] font-semibold text-white">
              {party!.incomingRequests.length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActivePopover((prev) => (prev === 'usage' ? null : 'usage'))}
          aria-expanded={activePopover === 'usage'}
          aria-haspopup="dialog"
          className={`flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[12.5px] font-medium transition-colors duration-150 ${
            activePopover === 'usage'
              ? 'border-[var(--accent)] bg-[var(--accent)]/12 text-[var(--text-primary)]'
              : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
          }`}
          title="Usage и квоты локальных агентов"
        >
          <Gauge className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">Usage</span>
          {(() => {
            const maxPct = getMaxUsagePercent(agentUsage);
            if (maxPct === null) return null;
            return (
              <span
                className={`shrink-0 rounded px-1 py-0.2 font-mono-code text-[10.5px] tabular ${
                  maxPct >= 80
                    ? 'bg-[var(--sem-del)]/15 text-[var(--sem-del)]'
                    : maxPct >= 50
                      ? 'bg-[var(--accent)]/15 text-[var(--accent)]'
                      : 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                }`}
              >
                {maxPct}%
              </span>
            );
          })()}
        </button>
      </div>

      {activePopover &&
        popoverRect &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label={activePopover === 'friends' ? 'Друзья' : 'Usage агентов'}
            style={{
              left: `${popoverRect.left}px`,
              bottom: `${popoverRect.bottom}px`,
              width: `${popoverRect.width}px`,
            }}
            className="fixed z-50 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-rail)] p-3.5 shadow-2xl"
          >
            <div className="mb-2.5 flex items-center justify-between border-b border-[var(--border-hairline)] pb-2">
              <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                {activePopover === 'friends' ? 'Друзья' : 'Usage агентов'}
              </span>
              <button
                type="button"
                onClick={() => setActivePopover(null)}
                aria-label="Закрыть"
                className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {activePopover === 'friends' ? (
              <FriendsSection
                compact
                onGoToPartyLogin={() => {
                  setActivePopover(null);
                  setSection('party');
                }}
              />
            ) : (
              <UsageSection />
            )}
          </div>,
          document.body,
        )}

      <AudioContextMenu
        open={audioMenu !== null}
        position={audioMenu?.pos ?? null}
        title={audioMenu?.title ?? ''}
        showAudioControls={audioMenu?.kind !== 'member'}
        volume={
          audioMenu?.kind === 'voice'
            ? (voicePeerAudio[audioMenu.userId]?.volume ?? 100)
            : streamVolume
        }
        muted={
          audioMenu?.kind === 'voice'
            ? (voicePeerAudio[audioMenu.userId]?.muted ?? false)
            : streamMuted
        }
        muteLabel={audioMenu?.kind === 'voice' ? 'Локально замьютить' : 'Выключить звук'}
        unmuteLabel={audioMenu?.kind === 'voice' ? 'Локально размьютить' : 'Включить звук'}
        moderation={(() => {
          if (
            !audioMenu ||
            audioMenu.kind === 'stream' ||
            !activeSpace ||
            !party?.user
          ) {
            return null;
          }
          const myRole = getSpaceRole(activeSpace, party.user.id);
          const targetRole = getSpaceRole(activeSpace, audioMenu.userId);
          const inVoice = (voicePeersBySpace[activeSpace.id] ?? []).some(
            (p) => p.userId === audioMenu.userId,
          );
          const serverMuted = Boolean(
            activeSpace.voiceMutedUserIds?.includes(audioMenu.userId) ||
              (voicePeersBySpace[activeSpace.id] ?? []).find((p) => p.userId === audioMenu.userId)
                ?.serverMuted,
          );
          return {
            targetRole,
            canModerateVoice: canModerateVoice(myRole, targetRole),
            inVoice,
            serverMuted,
            assignableRoles: getAssignableSpaceRoles(myRole, targetRole),
            canKickFromSpace: canKickFromSpace(myRole, targetRole),
            onToggleServerMute: () =>
              voiceServerMute(activeSpace.id, audioMenu.userId, !serverMuted),
            onVoiceKick: () => voiceKick(activeSpace.id, audioMenu.userId),
            onSetRole: (role) => setSpaceRole(activeSpace.id, audioMenu.userId, role),
            onKickFromSpace: () => kickFromSpace(activeSpace.id, audioMenu.userId),
          };
        })()}
        onVolumeChange={(v) => {
          if (!audioMenu || audioMenu.kind === 'member') return;
          if (audioMenu.kind === 'voice') setVoicePeerVolume(audioMenu.userId, v);
          else setStreamVolume(v);
        }}
        onToggleMute={() => {
          if (!audioMenu || audioMenu.kind === 'member') return;
          if (audioMenu.kind === 'voice') toggleVoicePeerLocalMute(audioMenu.userId);
          else toggleStreamMute();
        }}
        onClose={closeAudioMenu}
      />
      {worktreeMenu &&
        createPortal(
          <div
            ref={worktreeMenuRef}
            role="menu"
            aria-label="Действия worktree"
            style={{ top: worktreeMenu.y, left: worktreeMenu.x }}
            className="fixed z-50 min-w-[236px] rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 text-[12.5px] text-[var(--text-primary)] shadow-xl"
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const { projectId, wt } = worktreeMenu;
                setWorktreeMenu(null);
                void stopWorktreeProcesses(projectId, wt.path, wt.id);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
            >
              <Square className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
              <span>Остановить все процессы и сессии</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const { wt } = worktreeMenu;
                setWorktreeMenu(null);
                copyText(wt.path, 'путь worktree');
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
            >
              <Copy className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <span>Копировать путь</span>
            </button>
            {!worktreeMenu.wt.isMain && (
              <>
                <div className="my-1 border-t border-[var(--border-hairline)]" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const { projectId, wt } = worktreeMenu;
                    setWorktreeMenu(null);
                    void removeWorktree(projectId, wt.path);
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[var(--sem-del)] transition-colors hover:bg-[var(--sem-del)]/10"
                >
                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                  <span>Удалить worktree</span>
                </button>
              </>
            )}
          </div>,
          document.body,
        )}
    </aside>
  );
}
