import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  FolderGit2,
  FolderPlus,
  GitBranch,
  Headphones,
  HeadphoneOff,
  Lock,
  LogOut,
  MessageSquarePlus,
  Mic,
  MicOff,
  MoreHorizontal,
  PhoneOff,
  Plus,
  Radio,
  RefreshCw,
  Settings2,
  Trash2,
  UserPlus,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { RemoteWorktree, WorktreeVisibility } from '@partyvibe/shared';
import { voiceManager } from '../services/voiceManager';
import { useAdeStore } from '../store/adeStore';
import { linkedPeers } from '../store/threads';
import { AudioContextMenu, type AudioContextMenuPosition } from './AudioContextMenu';
import { UserAvatar } from './UserAvatar';
import { FriendThreads } from './PartyThreads';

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

export function Sidebar() {
  const {
    projects,
    projectLinks,
    worktreesByProject,
    activeWorktree,
    activeRemoteWorktree,
    sessionsByWorktree,
    activeSessionIdByWorktree,
    agentUsage,
    agentStatusByWorktree,
    party,
    voiceSpaceId,
    voiceMuted,
    voiceDeafened,
    voicePeersBySpace,
    voiceSpeakingUserIds,
    voicePeerAudio,
    streamVolume,
    streamMuted,
    addProject,
    createNewProject,
    removeProject,
    createWorktree,
    removeWorktree,
    selectWorktree,
    createChatSession,
    selectChatSession,
    deleteChatSession,
    selectRemoteWorktree,
    setWorktreeVisibility,
    refreshAgents,
    partyLogin,
    partyLogout,
    partySetActiveSpace,
    partySendFriendRequest,
    partyRespondFriendRequest,
    partyCreateSpace,
    partyJoinSpace,
    partyInviteFriend,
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
    setToast,
  } = useAdeStore();

  const [section, setSection] = useState<'local' | 'party'>('local');
  const [creatingForProject, setCreatingForProject] = useState<string | null>(null);
  const [newWtName, setNewWtName] = useState('');
  const [showNewProjInput, setShowNewProjInput] = useState(false);
  const [newProjName, setNewProjName] = useState('');
  const [usageHeight, setUsageHeight] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem('partyvibe:usageHeight'));
      return Number.isFinite(n) && n >= 90 && n <= 440 ? n : 210;
    } catch {
      return 210;
    }
  });
  const [draggingUsage, setDraggingUsage] = useState(false);

  const startUsageResize = (startY: number) => {
    const maxHeight = Math.min(440, Math.floor(window.innerHeight / 2));
    const startH = Math.min(usageHeight, maxHeight);
    setDraggingUsage(true);
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';
    const onMove = (ev: MouseEvent) => {
      const dy = startY - ev.clientY;
      const next = Math.min(maxHeight, Math.max(90, startH + dy));
      setUsageHeight(next);
      try {
        localStorage.setItem('partyvibe:usageHeight', String(next));
      } catch {
        // ignore
      }
    };
    const onUp = () => {
      setDraggingUsage(false);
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

  // Party form states
  const [serverUrl, setServerUrl] = useState(party?.serverUrl || 'http://127.0.0.1:4780');
  const [username, setUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  useEffect(() => {
    if (party?.serverUrl) setServerUrl(party.serverUrl);
  }, [party?.serverUrl]);
  useEffect(() => {
    if (party?.user) setLoginPassword('');
  }, [party?.user?.id]);
  const [friendHandle, setFriendHandle] = useState('');
  const [spaceInputMode, setSpaceInputMode] = useState<'none' | 'create' | 'join'>('none');
  const [spaceInputValue, setSpaceInputValue] = useState('');
  const [collapsedSpaces, setCollapsedSpaces] = useState<Record<string, boolean>>({});
  const [openSpaceMenuId, setOpenSpaceMenuId] = useState<string | null>(null);
  const [showPartyNewProjInput, setShowPartyNewProjInput] = useState(false);
  const [showAudioSettings, setShowAudioSettings] = useState(false);
  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([]);
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [selectedMicId, setSelectedMicId] = useState('');
  const [selectedSpeakerId, setSelectedSpeakerId] = useState('');
  const [audioMenu, setAudioMenu] = useState<
    | { kind: 'voice'; userId: string; title: string; pos: AudioContextMenuPosition }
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
  const friendWorktrees =
    activeSpace?.worktrees.filter((w) => w.ownerId !== party?.user?.id) ?? [];
  const friendProjectsMap = new Map<string, RemoteWorktree[]>();
  for (const rwt of friendWorktrees) {
    const key = JSON.stringify([rwt.ownerId, rwt.projectKey ?? rwt.projectName]);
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
        </div>

        {section === 'local' && (
          <div className="ml-2 flex items-center gap-0.5">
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
                                      void createChatSession(wt);
                                    }}
                                    className="rounded p-1 text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-canvas)] hover:text-[var(--accent)]"
                                    title="Новая сессия с агентом"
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

                              {/* Agent chat sessions list inside worktree card */}
                              {sessions.length > 0 && (
                                <div className="space-y-0.5 border-t border-[var(--border-hairline)] px-1.5 py-1.5">
                                  {sessions.map((sess) => {
                                    const isSessActive = isActive && activeSid === sess.id;
                                    return (
                                      <div
                                        key={sess.id}
                                        onClick={() => void selectChatSession(wt, sess.id)}
                                        className={`group/sess flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-[13px] transition-colors duration-150 ${
                                          isSessActive
                                            ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)]'
                                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                                        }`}
                                      >
                                        <span className="truncate">{sess.title}</span>
                                        <div className="flex shrink-0 items-center gap-1">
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
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label="Изменить высоту блока Usage"
            onMouseDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              startUsageResize(e.clientY);
            }}
            className={`h-1 shrink-0 cursor-row-resize border-t border-[var(--border-hairline)] transition-colors duration-150 ${
              draggingUsage
                ? 'bg-[var(--accent)]'
                : 'bg-transparent hover:bg-[var(--accent)]/60'
            }`}
          />

          <div
            style={{ height: usageHeight, maxHeight: '50vh' }}
            className="flex shrink-0 flex-col overflow-hidden px-4 py-3"
          >
            <div className="mb-2.5 flex shrink-0 items-center justify-between">
              <span className="text-[13px] font-medium text-[var(--text-secondary)]">
                Usage агентов
              </span>
              <button
                type="button"
                onClick={() => void refreshAgents()}
                className="rounded p-1 text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                title="Обновить usage"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto pr-1">
              {agentUsage
                .filter(
                  (u) =>
                    u.available ||
                    u.type === 'opencode' ||
                    u.limitPercent !== null ||
                    u.secondaryPercent !== null ||
                    u.tertiaryPercent !== null,
                )
                .map((u) => {
                  const hasRateLimits =
                    u.limitPercent !== null ||
                    (u.secondaryPercent !== null && u.secondaryPercent !== undefined) ||
                    (u.tertiaryPercent !== null && u.tertiaryPercent !== undefined);
                  const getBarColor = (pct: number) =>
                    pct >= 80
                      ? 'var(--sem-del)'
                      : pct >= 50
                        ? 'var(--accent)'
                        : 'var(--sem-add)';

                  return (
                    <div key={u.type} className="space-y-1.5" title={u.detail}>
                      <div className="flex items-baseline justify-between gap-2 text-[13px]">
                        <span className="truncate font-medium text-[var(--text-primary)]">
                          {u.label}
                        </span>
                        {u.resetLabel ? (
                          <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                            Сброс {u.resetLabel}
                          </span>
                        ) : u.type === 'opencode' ? (
                          u.accountSource === 'cookie' ? (
                            <button
                              type="button"
                              onClick={() =>
                                void window.partyvibe
                                  .openCodeDisconnect()
                                  .then(() => refreshAgents())
                              }
                              className="shrink-0 text-[11px] text-[var(--text-muted)] hover:text-[var(--sem-del)]"
                              title="Отключить аккаунт OpenCode Go"
                            >
                              Выйти
                            </button>
                          ) : u.connectedAccount && hasRateLimits ? (
                            <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                              {u.accountSource === 'env' ? 'ENV' : 'CLI'}
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                void window.partyvibe
                                  .openCodeLogin()
                                  .then(() => refreshAgents())
                              }
                              className="shrink-0 text-[11px] font-medium text-[var(--accent)] hover:underline"
                            >
                              Квота Go
                            </button>
                          )
                        ) : (
                          <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                            {hasRateLimits ? '' : 'CLI'}
                          </span>
                        )}
                      </div>

                      {hasRateLimits ? (
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px]">
                          {u.limitPercent !== null && (
                            <div className="flex min-w-[78px] flex-1 items-center gap-1.5">
                              <span className="text-[11px] text-[var(--text-muted)]">5h</span>
                              <div className="h-[4px] flex-1 overflow-hidden rounded-full bg-[var(--bg-canvas)]">
                                <div
                                  className="h-full rounded-full transition-[width] duration-300"
                                  style={{
                                    width: `${u.limitPercent}%`,
                                    backgroundColor: getBarColor(u.limitPercent),
                                  }}
                                />
                              </div>
                              <span className="tabular font-mono-code text-[11px] text-[var(--text-primary)]">
                                {u.limitPercent}%
                              </span>
                            </div>
                          )}
                          {u.secondaryPercent !== null && u.secondaryPercent !== undefined && (
                            <div className="flex min-w-[82px] flex-1 items-center gap-1.5">
                              <span className="text-[11px] text-[var(--text-muted)]">нед.</span>
                              <div className="h-[4px] flex-1 overflow-hidden rounded-full bg-[var(--bg-canvas)]">
                                <div
                                  className="h-full rounded-full transition-[width] duration-300"
                                  style={{
                                    width: `${u.secondaryPercent}%`,
                                    backgroundColor: getBarColor(u.secondaryPercent),
                                  }}
                                />
                              </div>
                              <span className="tabular font-mono-code text-[11px] text-[var(--text-primary)]">
                                {u.secondaryPercent}%
                              </span>
                            </div>
                          )}
                          {u.tertiaryPercent !== null && u.tertiaryPercent !== undefined && (
                            <div className="flex min-w-[82px] flex-1 items-center gap-1.5">
                              <span className="text-[11px] text-[var(--text-muted)]">30d</span>
                              <div className="h-[4px] flex-1 overflow-hidden rounded-full bg-[var(--bg-canvas)]">
                                <div
                                  className="h-full rounded-full transition-[width] duration-300"
                                  style={{
                                    width: `${u.tertiaryPercent}%`,
                                    backgroundColor: getBarColor(u.tertiaryPercent),
                                  }}
                                />
                              </div>
                              <span className="tabular font-mono-code text-[11px] text-[var(--text-primary)]">
                                {u.tertiaryPercent}%
                              </span>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="text-[12px] text-[var(--text-muted)]">
                          {u.type === 'opencode' && !u.connectedAccount
                            ? u.available ? 'Локальные модели · Go не обязателен' : 'Установи OpenCode v2'
                            : u.detail || 'Квота % недоступна'}
                        </div>
                      )}
                    </div>
                  );
                })}
              {agentUsage.filter((u) => u.available || u.weekTokens > 0).length === 0 && (
                <div className="text-[12px] text-[var(--text-muted)]">
                  Локальные CLI-агенты пока не найдены.
                </div>
              )}
            </div>
          </div>
        </>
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
                                    copyText(sp.inviteCode, sp.inviteCode);
                                    setOpenSpaceMenuId(null);
                                  }}
                                  className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                >
                                  <span>Инвайт-код</span>
                                  <span className="font-mono-code text-[11px] text-[var(--text-muted)]">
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
                                onClick={() => copyText(sp.inviteCode, sp.inviteCode)}
                                className="flex w-full items-center justify-between rounded-md bg-[var(--bg-elevated)]/70 px-2 py-1 text-[12px] text-[var(--text-secondary)] transition-colors duration-150 hover:text-[var(--text-primary)]"
                                title="Скопировать инвайт-код пространства"
                              >
                                <span>Код комнаты</span>
                                <span className="flex items-center gap-1 font-mono-code text-[var(--text-primary)]">
                                  {sp.inviteCode}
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
                                          return (
                                            <div key={proj.id} className="space-y-0.5">
                                              <div className="flex items-center gap-1.5 px-1 text-[12px] font-semibold text-[var(--text-primary)]">
                                                <FolderGit2 className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                                                <span className="truncate">{proj.name}</span>
                                              </div>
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
                                        {friendProjectGroups.map(([key, wts]) => (
                                          <div key={key} className="space-y-0.5">
                                            <div className="flex items-center gap-1.5 px-1 text-[12px] font-semibold text-[var(--text-primary)]">
                                              <FolderGit2 className="h-3 w-3 shrink-0 text-[var(--sem-add)]" />
                                              <span className="truncate">{wts[0]?.projectName || 'Без проекта'}</span>
                                            </div>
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
                                          </div>
                                        ))}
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
                        return (
                          <div
                            key={m.id}
                            className="flex items-center justify-between gap-2 text-[13px]"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <UserAvatar
                                username={m.username}
                                avatarColor={m.avatarColor}
                                avatarUrl={m.avatarUrl}
                                size="xs"
                              />
                              <div className="min-w-0">
                                <div className="truncate text-[13px] text-[var(--text-primary)]">
                                  {m.handle}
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

              {/* Friends & Requests */}
              <div className="space-y-2.5 px-4 py-3">
                <span className="text-[13px] font-medium text-[var(--text-secondary)]">
                  Друзья ({party.friends.length})
                </span>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!friendHandle.trim()) return;
                    void partySendFriendRequest(friendHandle);
                    setFriendHandle('');
                  }}
                  className="flex gap-1.5"
                >
                  <input
                    type="text"
                    value={friendHandle}
                    onChange={(e) => setFriendHandle(e.target.value)}
                    placeholder="Добавить nick#1234"
                    className="min-w-0 flex-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded-md border border-[var(--border-strong)] p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    title="Отправить заявку"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                  </button>
                </form>

                {party.incomingRequests.map((req) => (
                  <div
                    key={req.id}
                    className="flex items-center justify-between rounded-md bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[13px]"
                  >
                    <span className="truncate font-mono-code text-[12px] text-[var(--text-primary)]">
                      {req.fromUser.handle}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void partyRespondFriendRequest(req.id, 'accept')}
                        className="rounded p-1 text-[var(--sem-add)] hover:bg-[var(--bg-canvas)]"
                        title="Принять"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void partyRespondFriendRequest(req.id, 'decline')}
                        className="rounded p-1 text-[var(--sem-del)] hover:bg-[var(--bg-canvas)]"
                        title="Отклонить"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}

                <div className="space-y-1">
                  {party.friends.map((fr) => {
                    const inSpace = activeSpace?.members.some((m) => m.id === fr.id) ?? false;
                    return (
                      <div
                        key={fr.id}
                        className="flex items-center justify-between py-1 text-[13px]"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${
                              fr.online ? 'bg-[var(--sem-add)]' : 'bg-[var(--border-strong)]'
                            }`}
                          />
                          <span className="truncate text-[var(--text-primary)]">{fr.handle}</span>
                        </div>
                        {activeSpace && !inSpace && (
                          <button
                            type="button"
                            onClick={() => void partyInviteFriend(activeSpace.id, fr.id)}
                            className="text-[12px] text-[var(--accent)] hover:underline"
                          >
                            + в пати
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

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
                                    ? 'ring-2 ring-[var(--sem-add)] shadow-[0_0_8px_rgba(56,193,114,0.6)]'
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
                                <span title="Микрофон выключен">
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
                          onClick={toggleVoiceMute}
                          className={`rounded p-1.5 transition-colors duration-150 ${
                            voiceMuted
                              ? 'bg-[var(--sem-del)]/20 text-[var(--sem-del)]'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                          }`}
                          title={voiceMuted ? 'Включить микрофон' : 'Выключить микрофон'}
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
      <AudioContextMenu
        open={audioMenu !== null}
        position={audioMenu?.pos ?? null}
        title={audioMenu?.title ?? ''}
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
        onVolumeChange={(v) => {
          if (!audioMenu) return;
          if (audioMenu.kind === 'voice') setVoicePeerVolume(audioMenu.userId, v);
          else setStreamVolume(v);
        }}
        onToggleMute={() => {
          if (!audioMenu) return;
          if (audioMenu.kind === 'voice') toggleVoicePeerLocalMute(audioMenu.userId);
          else toggleStreamMute();
        }}
        onClose={closeAudioMenu}
      />
    </aside>
  );
}
