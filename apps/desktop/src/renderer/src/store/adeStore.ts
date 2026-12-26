import { create } from 'zustand';
import type {
  AgentEvent,
  AgentStatus,
  AgentType,
  AgentUsageSummary,
  CanvasCursor,
  CanvasPin,
  CanvasStroke,
  DetectedAgent,
  DiffFileSummary,
  FileDiffDetail,
  FileTreeEntry,
  PartySessionSnapshot,
  PartyWsServerMsg,
  ProjectRecord,
  RemoteExecRequest,
  RemoteWorktree,
  SharedPort,
  SideComment,
  SpannerCgStatus,
  StreamInfo,
  StreamQuality,
  VoiceParticipant,
  WatcherActivity,
  WorktreeInfo,
  WorktreeVisibility,
} from '@partyvibe/shared';
import { streamManager } from '../services/streamManager';
import { voiceManager } from '../services/voiceManager';

export type RightTab = 'diff' | 'files' | 'browser' | 'terminal' | 'party' | 'stream';
export type CenterMode = 'chat' | 'pty';

export interface AgentChatSession {
  id: string;
  worktreeId: string;
  title: string;
  agentType: AgentType;
  createdAt: number;
  updatedAt: number;
}

const SESSIONS_STORAGE_KEY = 'partyvibe:chatSessions:v1';

interface PersistedSessions {
  sessionsByWorktree: Record<string, AgentChatSession[]>;
  activeSessionIdByWorktree: Record<string, string>;
  chatEventsBySession: Record<string, AgentEvent[]>;
}

function loadPersistedSessions(): PersistedSessions {
  try {
    const raw = localStorage.getItem(SESSIONS_STORAGE_KEY);
    if (!raw) {
      return { sessionsByWorktree: {}, activeSessionIdByWorktree: {}, chatEventsBySession: {} };
    }
    const parsed = JSON.parse(raw) as Partial<PersistedSessions>;
    return {
      sessionsByWorktree: parsed.sessionsByWorktree ?? {},
      activeSessionIdByWorktree: parsed.activeSessionIdByWorktree ?? {},
      chatEventsBySession: parsed.chatEventsBySession ?? {},
    };
  } catch {
    return { sessionsByWorktree: {}, activeSessionIdByWorktree: {}, chatEventsBySession: {} };
  }
}

function savePersistedSessions(data: PersistedSessions): void {
  try {
    // Cap stored events per session so localStorage stays lean
    const trimmedEvents: Record<string, AgentEvent[]> = {};
    for (const [sid, evs] of Object.entries(data.chatEventsBySession)) {
      trimmedEvents[sid] = evs.slice(-120);
    }
    localStorage.setItem(
      SESSIONS_STORAGE_KEY,
      JSON.stringify({
        sessionsByWorktree: data.sessionsByWorktree,
        activeSessionIdByWorktree: data.activeSessionIdByWorktree,
        chatEventsBySession: trimmedEvents,
      }),
    );
  } catch {
    // ignore quota errors
  }
}

function makeSessionId(): string {
  return `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

const initialPersistedSessions = loadPersistedSessions();

interface AdeState {
  projects: ProjectRecord[];
  worktreesByProject: Record<string, WorktreeInfo[]>;
  activeWorktree: WorktreeInfo | null;
  activeRemoteWorktree: RemoteWorktree | null;
  agents: DetectedAgent[];
  agentUsage: AgentUsageSummary[];
  selectedAgent: AgentType;
  selectedModel: string;
  selectedEffort: 'low' | 'medium' | 'high' | 'xhigh';
  centerMode: CenterMode;
  rightTab: RightTab;

  chatEventsByWorktree: Record<string, AgentEvent[]>;
  sessionsByWorktree: Record<string, AgentChatSession[]>;
  activeSessionIdByWorktree: Record<string, string>;
  chatEventsBySession: Record<string, AgentEvent[]>;
  agentStatusByWorktree: Record<string, AgentStatus>;
  sideCommentsByWorktree: Record<string, SideComment[]>;
  canvasStrokesByWorktree: Record<string, CanvasStroke[]>;
  canvasCursorsByWorktree: Record<string, CanvasCursor[]>;
  canvasPinsByWorktree: Record<string, CanvasPin[]>;
  sharedPortsByLocalId: Record<string, SharedPort[]>;
  pendingExecRequests: RemoteExecRequest[];
  remoteExecOutputByWorktree: Record<string, string>;
  spannerByProjectRoot: Record<string, SpannerCgStatus>;

  party: PartySessionSnapshot | null;
  voiceSpaceId: string | null;
  voiceMuted: boolean;
  voiceDeafened: boolean;
  voicePeersBySpace: Record<string, VoiceParticipant[]>;
  voiceSpeakingUserIds: string[];

  // v0.5 Window Stream state
  broadcastingWorktreeId: string | null;
  broadcastingInfo: StreamInfo | null;
  watchingStreamWorktreeId: string | null;
  watchingStreamTitle: string | null;
  remoteVideoStream: MediaStream | null;
  streamPiPMode: boolean;

  diffSummary: DiffFileSummary[];
  selectedDiffFile: DiffFileSummary | null;
  fileDiffDetail: FileDiffDetail | null;
  remoteDiffError: string | null;

  fileTree: FileTreeEntry[];
  openFilePath: string | null;
  openFileContent: string;
  openFileBinary: boolean;
  openFileDirty: boolean;
  remoteFileError: string | null;

  toast: string | null;

  setToast: (msg: string | null) => void;
  setCenterMode: (mode: CenterMode) => void;
  setRightTab: (tab: RightTab) => void;
  setSelectedAgent: (agent: AgentType) => void;
  setSelectedModel: (model: string) => void;
  setSelectedEffort: (effort: 'low' | 'medium' | 'high' | 'xhigh') => void;
  setVoiceSpeakingUserIds: (ids: string[]) => void;
  setSpannerStatus: (projectRoot: string, status: SpannerCgStatus) => void;
  setPartySnapshot: (snapshot: PartySessionSnapshot) => void;
  handlePartyEvent: (msg: PartyWsServerMsg) => void;

  loadInitial: () => Promise<void>;
  refreshAgents: () => Promise<void>;
  addProject: () => Promise<void>;
  createNewProject: (name: string) => Promise<void>;
  removeProject: (projectId: string) => Promise<void>;
  syncActiveSpannerCg: () => Promise<void>;
  refreshWorktrees: (projectId: string) => Promise<WorktreeInfo[]>;
  createWorktree: (projectId: string, name: string) => Promise<void>;
  removeWorktree: (projectId: string, worktreePath: string) => Promise<void>;
  setWorktreeVisibility: (wt: WorktreeInfo, visibility: WorktreeVisibility) => Promise<void>;
  selectWorktree: (wt: WorktreeInfo | null) => Promise<void>;
  createChatSession: (wt: WorktreeInfo) => Promise<void>;
  selectChatSession: (wt: WorktreeInfo, sessionId: string) => Promise<void>;
  deleteChatSession: (worktreeId: string, sessionId: string) => void;
  selectRemoteWorktree: (rwt: RemoteWorktree) => Promise<void>;

  partyLogin: (serverUrl: string, username: string, password?: string) => Promise<void>;
  partyUpdateProfile: (patch: {
    username?: string;
    statusText?: string;
    avatarColor?: string;
    password?: string;
    avatarDataUrl?: string | null;
  }) => Promise<void>;
  partyLogout: () => Promise<void>;
  partySetActiveSpace: (spaceId: string) => Promise<void>;
  partySendFriendRequest: (handle: string) => Promise<void>;
  partyRespondFriendRequest: (requestId: string, action: 'accept' | 'decline') => Promise<void>;
  partyCreateSpace: (name: string) => Promise<void>;
  partyJoinSpace: (inviteCode: string) => Promise<void>;
  partyInviteFriend: (spaceId: string, friendUserId: string) => Promise<void>;
  partyDeleteSpace: (spaceId: string) => Promise<void>;
  partyLeaveSpace: (spaceId: string) => Promise<void>;
  partySendChat: (text: string) => Promise<void>;
  partySendSideComment: (
    anchorType: 'message' | 'diff_line',
    anchorId: string,
    text: string,
    emoji?: string,
  ) => Promise<void>;
  commitCanvasStroke: (stroke: Omit<CanvasStroke, 'authorId' | 'authorHandle'>) => void;
  clearCanvas: (worktreeId: string) => void;
  addCanvasPin: (worktreeId: string, x: number, y: number, text: string) => void;
  deleteCanvasPin: (worktreeId: string, pinId: string) => void;
  shareLocalPort: (port: number, label?: string) => Promise<void>;
  unshareLocalPort: (port: number) => Promise<void>;
  openFriendTunnel: (port: number) => Promise<void>;
  checkoutRemoteSnapshot: () => Promise<void>;
  requestRemoteExec: (scriptName: string) => Promise<void>;
  respondRemoteExec: (request: RemoteExecRequest, approved: boolean) => Promise<void>;
  joinVoice: () => Promise<void>;
  leaveVoice: () => void;
  toggleVoiceMute: () => void;
  toggleVoiceDeafen: () => void;
  startWindowStream: (opts: {
    sourceId: string;
    title: string;
    quality: StreamQuality;
    hasAudio: boolean;
  }) => Promise<void>;
  stopWindowStream: () => void;
  watchRemoteStream: (worktreeId: string, title: string, asPiP?: boolean) => void;
  stopWatchingStream: () => void;
  setStreamPiPMode: (pip: boolean) => void;
  updateWatcherActivity: (activity: WatcherActivity) => void;

  refreshDiffAndFiles: () => Promise<void>;
  selectDiffFile: (file: DiffFileSummary | null) => Promise<void>;
  openFile: (relPath: string) => Promise<void>;
  setOpenFileContent: (content: string) => void;
  saveOpenFile: () => Promise<void>;

  pushAgentEvent: (worktreeId: string, event: AgentEvent) => void;
  sendPrompt: (prompt: string) => Promise<void>;
  stopAgent: () => Promise<void>;
}

export const useAdeStore = create<AdeState>((set, get) => ({
  projects: [],
  worktreesByProject: {},
  activeWorktree: null,
  activeRemoteWorktree: null,
  agents: [],
  agentUsage: [],
  selectedAgent: 'agy',
  selectedModel: '',
  selectedEffort: 'medium',
  centerMode: 'chat',
  rightTab: 'diff',

  chatEventsByWorktree: {},
  sessionsByWorktree: initialPersistedSessions.sessionsByWorktree,
  activeSessionIdByWorktree: initialPersistedSessions.activeSessionIdByWorktree,
  chatEventsBySession: initialPersistedSessions.chatEventsBySession,
  agentStatusByWorktree: {},
  sideCommentsByWorktree: {},
  canvasStrokesByWorktree: {},
  canvasCursorsByWorktree: {},
  canvasPinsByWorktree: {},
  sharedPortsByLocalId: {},
  pendingExecRequests: [],
  remoteExecOutputByWorktree: {},
  spannerByProjectRoot: {},

  party: null,
  voiceSpaceId: null,
  voiceMuted: false,
  voiceDeafened: false,
  voicePeersBySpace: {},
  voiceSpeakingUserIds: [],

  broadcastingWorktreeId: null,
  broadcastingInfo: null,
  watchingStreamWorktreeId: null,
  watchingStreamTitle: null,
  remoteVideoStream: null,
  streamPiPMode: false,

  diffSummary: [],
  selectedDiffFile: null,
  fileDiffDetail: null,
  remoteDiffError: null,

  fileTree: [],
  openFilePath: null,
  openFileContent: '',
  openFileBinary: false,
  openFileDirty: false,
  remoteFileError: null,

  toast: null,

  setToast: (msg) => {
    set({ toast: msg });
    if (msg) {
      setTimeout(() => {
        if (get().toast === msg) set({ toast: null });
      }, 3600);
    }
  },

  setCenterMode: (centerMode) => set({ centerMode }),
  setRightTab: (rightTab) => set({ rightTab }),
  setSelectedAgent: (selectedAgent) => set({ selectedAgent, selectedModel: '' }),
  setSelectedModel: (selectedModel) => set({ selectedModel }),
  setSelectedEffort: (selectedEffort) => set({ selectedEffort }),
  setVoiceSpeakingUserIds: (voiceSpeakingUserIds) => set({ voiceSpeakingUserIds }),
  setSpannerStatus: (projectRoot, status) =>
    set((s) => ({
      spannerByProjectRoot: { ...s.spannerByProjectRoot, [projectRoot]: status },
    })),

  setPartySnapshot: (snapshot) => {
    const currentRemote = get().activeRemoteWorktree;
    let updatedRemote = currentRemote;
    if (currentRemote) {
      for (const sp of snapshot.spaces) {
        const found = sp.worktrees.find((w) => w.id === currentRemote.id);
        if (found) {
          updatedRemote = found;
          break;
        }
      }
    }
    const voiceMap: Record<string, VoiceParticipant[]> = { ...get().voicePeersBySpace };
    for (const sp of snapshot.spaces) {
      if (sp.voiceParticipants) {
        voiceMap[sp.id] = sp.voiceParticipants;
      }
    }
    set({
      party: snapshot,
      voicePeersBySpace: voiceMap,
      activeRemoteWorktree: updatedRemote,
      ...(updatedRemote ? { diffSummary: updatedRemote.diffSummary } : {}),
    });
  },

  handlePartyEvent: (msg) => {
    if (msg.type === 'worktree.history') {
      set((s) => ({
        chatEventsByWorktree: { ...s.chatEventsByWorktree, [msg.worktreeId]: msg.events },
        sideCommentsByWorktree: { ...s.sideCommentsByWorktree, [msg.worktreeId]: msg.comments },
        canvasStrokesByWorktree: { ...s.canvasStrokesByWorktree, [msg.worktreeId]: msg.strokes },
        canvasPinsByWorktree: { ...s.canvasPinsByWorktree, [msg.worktreeId]: msg.pins ?? [] },
      }));
      return;
    }

    if (msg.type === 'canvas.pin.add') {
      set((s) => {
        const prev = (s.canvasPinsByWorktree[msg.pin.worktreeId] ?? []).filter(
          (p) => p.id !== msg.pin.id,
        );
        return {
          canvasPinsByWorktree: {
            ...s.canvasPinsByWorktree,
            [msg.pin.worktreeId]: [...prev, msg.pin],
          },
        };
      });
      return;
    }

    if (msg.type === 'canvas.pin.delete') {
      set((s) => ({
        canvasPinsByWorktree: {
          ...s.canvasPinsByWorktree,
          [msg.worktreeId]: (s.canvasPinsByWorktree[msg.worktreeId] ?? []).filter(
            (p) => p.id !== msg.pinId,
          ),
        },
      }));
      return;
    }

    if (msg.type === 'canvas.stroke') {
      set((s) => {
        const prev = s.canvasStrokesByWorktree[msg.stroke.worktreeId] ?? [];
        return {
          canvasStrokesByWorktree: {
            ...s.canvasStrokesByWorktree,
            [msg.stroke.worktreeId]: [...prev.slice(-60), msg.stroke],
          },
        };
      });
      return;
    }

    if (msg.type === 'canvas.cursor') {
      set((s) => {
        const prev = (s.canvasCursorsByWorktree[msg.cursor.worktreeId] ?? []).filter(
          (c) => c.userId !== msg.cursor.userId,
        );
        return {
          canvasCursorsByWorktree: {
            ...s.canvasCursorsByWorktree,
            [msg.cursor.worktreeId]: [...prev, msg.cursor],
          },
        };
      });
      return;
    }

    if (msg.type === 'canvas.clear') {
      set((s) => ({
        canvasStrokesByWorktree: { ...s.canvasStrokesByWorktree, [msg.worktreeId]: [] },
      }));
      return;
    }

    if (msg.type === 'exec.request') {
      set((s) => ({
        pendingExecRequests: [...s.pendingExecRequests, msg.request],
      }));
      get().setToast(
        `${msg.request.requesterHandle} просит запустить npm run ${msg.request.scriptName}`,
      );
      return;
    }

    if (msg.type === 'exec.decision') {
      get().setToast(
        msg.approved ? 'Владелец одобрил запуск команды' : 'Владелец отклонил запуск команды',
      );
      return;
    }

    if (msg.type === 'exec.output') {
      set((s) => {
        const prev = s.remoteExecOutputByWorktree[msg.worktreeId] ?? '';
        return {
          remoteExecOutputByWorktree: {
            ...s.remoteExecOutputByWorktree,
            [msg.worktreeId]: (prev + msg.chunk).slice(-24_000),
          },
        };
      });
      return;
    }

    if (msg.type === 'agent.event') {
      get().pushAgentEvent(msg.worktreeId, msg.event);
      return;
    }

    if (msg.type === 'diff.update') {
      if (get().activeRemoteWorktree?.id === msg.worktreeId) {
        set({ diffSummary: msg.diffSummary });
      }
      return;
    }

    if (msg.type === 'party.chat') {
      set((s) => {
        if (!s.party) return s;
        return {
          party: {
            ...s.party,
            spaces: s.party.spaces.map((sp) =>
              sp.id === msg.message.spaceId
                ? { ...sp, chatMessages: [...sp.chatMessages, msg.message] }
                : sp,
            ),
          },
        };
      });
      return;
    }

    if (msg.type === 'voice.peers') {
      set((s) => ({
        voicePeersBySpace: { ...s.voicePeersBySpace, [msg.spaceId]: msg.participants },
      }));
      void voiceManager.syncPeers(msg.spaceId, msg.participants);
      return;
    }

    if (msg.type === 'voice.signal') {
      void voiceManager.handleSignal(msg.spaceId, msg.fromUserId, msg.signalType, msg.payload);
      return;
    }

    if (msg.type === 'watcher.joined') {
      get().setToast(`${msg.watcher.handle.split('#')[0]} зашёл посмотреть "${msg.worktreeName}"`);
      return;
    }

    if (msg.type === 'stream.watch') {
      void streamManager.handleWatcherJoined(msg.worktreeId, msg.watcherUserId);
      return;
    }

    if (msg.type === 'stream.unwatch') {
      streamManager.handleWatcherLeft(msg.watcherUserId);
      return;
    }

    if (msg.type === 'stream.signal') {
      void streamManager.handleSignal(msg.fromUserId, msg.worktreeId, msg.signalType, msg.payload);
      return;
    }

    if (msg.type === 'side.comment') {
      set((s) => {
        const prev = s.sideCommentsByWorktree[msg.comment.worktreeId] ?? [];
        return {
          sideCommentsByWorktree: {
            ...s.sideCommentsByWorktree,
            [msg.comment.worktreeId]: [...prev, msg.comment],
          },
        };
      });
    }
  },

  loadInitial: async () => {
    const [projects, agents, agentUsage, party] = await Promise.all([
      window.partyvibe.listProjects(),
      window.partyvibe.detectAgents(),
      window.partyvibe.getAgentsUsage(),
      window.partyvibe.partyGetSnapshot(),
    ]);

    const firstAvailable = agents.find((a) => a.available && a.type !== 'pty')?.type ?? 'pty';
    set({ projects, agents, agentUsage, selectedAgent: firstAvailable, party });

    const wtMap: Record<string, WorktreeInfo[]> = {};
    let firstWt: WorktreeInfo | null = null;
    for (const proj of projects) {
      try {
        const wts = await window.partyvibe.listWorktrees(proj.id);
        wtMap[proj.id] = wts;
        if (!firstWt && wts.length > 0) firstWt = wts[0]!;
        void window.partyvibe.getSpannerCgStatus(proj.rootPath).then((st) => {
          get().setSpannerStatus(proj.rootPath, st);
        });
      } catch {
        wtMap[proj.id] = [];
      }
    }
    set({ worktreesByProject: wtMap });
    if (firstWt) {
      await get().selectWorktree(firstWt);
    }
  },

  refreshAgents: async () => {
    const [agents, agentUsage] = await Promise.all([
      window.partyvibe.detectAgents(),
      window.partyvibe.getAgentsUsage(true),
    ]);
    set({ agents, agentUsage });
  },

  addProject: async () => {
    const res = await window.partyvibe.pickAndAddProject();
    if (!res) return;
    set({ projects: res.projects });
    const [wts, spannerSt] = await Promise.all([
      get().refreshWorktrees(res.project.id),
      window.partyvibe.getSpannerCgStatus(res.project.rootPath),
    ]);
    get().setSpannerStatus(res.project.rootPath, spannerSt);
    void window.partyvibe.partyPublishWorktrees();
    const notes: string[] = [];
    if (res.project.autoInitializedGit) notes.push('git init');
    if (res.spannerCreated) notes.push('spannercg.json');
    get().setToast(
      notes.length > 0
        ? `Проект "${res.project.name}" подключён (${notes.join(', ')})`
        : `Проект "${res.project.name}" подключён`,
    );
    if (wts[0]) {
      await get().selectWorktree(wts[0]);
    }
  },

  createNewProject: async (name) => {
    if (!name.trim()) return;
    const res = await window.partyvibe.createNewProject(name.trim());
    if (!res) return;
    set({ projects: res.projects });
    const [wts, spannerSt] = await Promise.all([
      get().refreshWorktrees(res.project.id),
      window.partyvibe.getSpannerCgStatus(res.project.rootPath),
    ]);
    get().setSpannerStatus(res.project.rootPath, spannerSt);
    void window.partyvibe.partyPublishWorktrees();
    get().setToast(`Создан проект "${res.project.name}" (git init, spannercg.json)`);
    if (wts[0]) {
      await get().selectWorktree(wts[0]);
    }
  },

  removeProject: async (projectId) => {
    const projects = await window.partyvibe.removeProject(projectId);
    const active = get().activeWorktree;
    set({ projects });
    void window.partyvibe.partyPublishWorktrees();
    if (active && active.projectId === projectId) {
      await get().selectWorktree(null);
    }
  },

  syncActiveSpannerCg: async () => {
    const { activeWorktree, projects } = get();
    if (!activeWorktree) return;
    const proj = projects.find((p) => p.id === activeWorktree.projectId);
    if (!proj) return;
    const prev = get().spannerByProjectRoot[proj.rootPath];
    if (prev) {
      get().setSpannerStatus(proj.rootPath, { ...prev, syncState: 'syncing' });
    }
    const next = await window.partyvibe.syncSpannerCg(proj.rootPath);
    get().setSpannerStatus(proj.rootPath, next);
    if (next.lastMessage) get().setToast(next.lastMessage);
  },

  refreshWorktrees: async (projectId) => {
    const wts = await window.partyvibe.listWorktrees(projectId);
    set((s) => ({
      worktreesByProject: { ...s.worktreesByProject, [projectId]: wts },
    }));
    return wts;
  },

  createWorktree: async (projectId, name) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    try {
      const wts = await window.partyvibe.createWorktree(projectId, trimmed);
      set((s) => ({
        worktreesByProject: { ...s.worktreesByProject, [projectId]: wts },
      }));
      void window.partyvibe.partyPublishWorktrees();
      const created = wts[wts.length - 1];
      if (created) {
        await get().createChatSession(created);
        get().setToast(`Создан worktree "${created.name}" (${created.branch})`);
      }
    } catch (err: unknown) {
      get().setToast(
        `Не удалось создать worktree: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  },

  removeWorktree: async (projectId, worktreePath) => {
    const wts = await window.partyvibe.removeWorktree(projectId, worktreePath, true);
    set((s) => ({
      worktreesByProject: { ...s.worktreesByProject, [projectId]: wts },
    }));
    void window.partyvibe.partyPublishWorktrees();
    if (get().activeWorktree?.path === worktreePath) {
      await get().selectWorktree(wts[0] ?? null);
    }
    get().setToast('Worktree удалён');
  },

  setWorktreeVisibility: async (wt, visibility) => {
    await window.partyvibe.setWorktreeVisibility(wt.path, visibility);
    const updated = { ...wt, visibility };
    set((s) => ({
      activeWorktree: s.activeWorktree?.id === wt.id ? updated : s.activeWorktree,
      worktreesByProject: {
        ...s.worktreesByProject,
        [wt.projectId]: (s.worktreesByProject[wt.projectId] ?? []).map((item) =>
          item.id === wt.id ? updated : item,
        ),
      },
    }));
  },

  selectWorktree: async (wt) => {
    set((s) => {
      let nextChatEvents = s.chatEventsByWorktree;
      let nextSessions = s.sessionsByWorktree;
      let nextActiveSession = s.activeSessionIdByWorktree;

      if (wt) {
        const existingSessions = s.sessionsByWorktree[wt.id] ?? [];
        let sid = s.activeSessionIdByWorktree[wt.id];
        if (!sid || !existingSessions.some((item) => item.id === sid)) {
          if (existingSessions.length > 0) {
            sid = existingSessions[0]!.id;
          } else {
            const fresh: AgentChatSession = {
              id: makeSessionId(),
              worktreeId: wt.id,
              title: 'Новая сессия',
              agentType: s.selectedAgent,
              createdAt: Date.now(),
              updatedAt: Date.now(),
            };
            sid = fresh.id;
            nextSessions = { ...s.sessionsByWorktree, [wt.id]: [fresh] };
          }
          nextActiveSession = { ...s.activeSessionIdByWorktree, [wt.id]: sid };
        }
        if (s.chatEventsBySession[sid] && !s.chatEventsByWorktree[wt.id]) {
          nextChatEvents = {
            ...s.chatEventsByWorktree,
            [wt.id]: s.chatEventsBySession[sid] ?? [],
          };
        }
      }

      return {
        activeWorktree: wt,
        activeRemoteWorktree: null,
        sessionsByWorktree: nextSessions,
        activeSessionIdByWorktree: nextActiveSession,
        chatEventsByWorktree: nextChatEvents,
        selectedDiffFile: null,
        fileDiffDetail: null,
        remoteDiffError: null,
        openFilePath: null,
        openFileContent: '',
        openFileDirty: false,
        remoteFileError: null,
      };
    });
    void window.partyvibe.partyWatchWorktree(null);
    await window.partyvibe.watchWorktree(
      wt ? { worktreePath: wt.path, worktreeId: wt.id } : null,
    );
    if (wt) {
      await get().refreshDiffAndFiles();
    } else {
      set({ diffSummary: [], fileTree: [] });
    }
  },

  createChatSession: async (wt) => {
    const now = Date.now();
    const fresh: AgentChatSession = {
      id: makeSessionId(),
      worktreeId: wt.id,
      title: 'Новая сессия',
      agentType: get().selectedAgent,
      createdAt: now,
      updatedAt: now,
    };
    set((s) => {
      const nextSessions = {
        ...s.sessionsByWorktree,
        [wt.id]: [fresh, ...(s.sessionsByWorktree[wt.id] ?? [])],
      };
      const nextActive = { ...s.activeSessionIdByWorktree, [wt.id]: fresh.id };
      const nextBySession = { ...s.chatEventsBySession, [fresh.id]: [] };
      savePersistedSessions({
        sessionsByWorktree: nextSessions,
        activeSessionIdByWorktree: nextActive,
        chatEventsBySession: nextBySession,
      });
      return {
        sessionsByWorktree: nextSessions,
        activeSessionIdByWorktree: nextActive,
        chatEventsBySession: nextBySession,
        chatEventsByWorktree: { ...s.chatEventsByWorktree, [wt.id]: [] },
        centerMode: 'chat',
      };
    });
    await get().selectWorktree(wt);
  },

  selectChatSession: async (wt, sessionId) => {
    set((s) => ({
      activeSessionIdByWorktree: { ...s.activeSessionIdByWorktree, [wt.id]: sessionId },
      chatEventsByWorktree: {
        ...s.chatEventsByWorktree,
        [wt.id]: s.chatEventsBySession[sessionId] ?? [],
      },
      centerMode: 'chat',
    }));
    await get().selectWorktree(wt);
  },

  deleteChatSession: (worktreeId, sessionId) => {
    set((s) => {
      const remaining = (s.sessionsByWorktree[worktreeId] ?? []).filter((x) => x.id !== sessionId);
      const nextBySession = { ...s.chatEventsBySession };
      delete nextBySession[sessionId];
      let nextActiveId = s.activeSessionIdByWorktree[worktreeId];
      if (nextActiveId === sessionId) {
        nextActiveId = remaining[0]?.id ?? '';
      }
      const nextSessions = { ...s.sessionsByWorktree, [worktreeId]: remaining };
      const nextActive = { ...s.activeSessionIdByWorktree, [worktreeId]: nextActiveId };
      savePersistedSessions({
        sessionsByWorktree: nextSessions,
        activeSessionIdByWorktree: nextActive,
        chatEventsBySession: nextBySession,
      });
      return {
        sessionsByWorktree: nextSessions,
        activeSessionIdByWorktree: nextActive,
        chatEventsBySession: nextBySession,
        chatEventsByWorktree: {
          ...s.chatEventsByWorktree,
          [worktreeId]: nextActiveId ? nextBySession[nextActiveId] ?? [] : [],
        },
      };
    });
  },

  selectRemoteWorktree: async (rwt) => {
    set({
      activeWorktree: null,
      activeRemoteWorktree: rwt,
      centerMode: 'chat',
      diffSummary: rwt.diffSummary,
      selectedDiffFile: null,
      fileDiffDetail: null,
      remoteDiffError: null,
      fileTree: [],
      openFilePath: null,
      openFileContent: '',
      openFileDirty: false,
      remoteFileError: null,
    });
    await window.partyvibe.watchWorktree(null);
    await window.partyvibe.partyWatchWorktree(rwt.id);

    if (rwt.isOnline) {
      try {
        const tree = await window.partyvibe.partyRemoteFileTree(rwt.id);
        set({ fileTree: tree });
      } catch (err: unknown) {
        set({ remoteFileError: err instanceof Error ? err.message : String(err) });
      }
      if (rwt.diffSummary.length > 0) {
        await get().selectDiffFile(rwt.diffSummary[0]!);
      }
    }
  },

  partyLogin: async (serverUrl, username, password) => {
    try {
      const snap = await window.partyvibe.partyLogin(serverUrl, username, password);
      set({ party: snap });
      get().setToast(`Подключён как ${snap.user?.handle ?? username}`);
    } catch (err: unknown) {
      get().setToast(`Ошибка входа: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  partyUpdateProfile: async (patch) => {
    try {
      const snap = await window.partyvibe.partyUpdateProfile(patch);
      set({ party: snap });
      get().setToast('Профиль обновлён');
    } catch (err: unknown) {
      get().setToast(`Ошибка профиля: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  partyLogout: async () => {
    const snap = await window.partyvibe.partyLogout();
    set({ party: snap, activeRemoteWorktree: null });
    get().setToast('Вышел из пати');
  },

  partySetActiveSpace: async (spaceId) => {
    const snap = await window.partyvibe.partySetActiveSpace(spaceId);
    set({ party: snap });
  },

  partySendFriendRequest: async (handle) => {
    try {
      await window.partyvibe.partySendFriendRequest(handle);
      get().setToast(`Заявка отправлена: ${handle}`);
    } catch (err: unknown) {
      get().setToast(err instanceof Error ? err.message : String(err));
    }
  },

  partyRespondFriendRequest: async (requestId, action) => {
    try {
      await window.partyvibe.partyRespondFriendRequest(requestId, action);
      get().setToast(action === 'accept' ? 'Друг добавлен' : 'Заявка отклонена');
    } catch (err: unknown) {
      get().setToast(err instanceof Error ? err.message : String(err));
    }
  },

  partyCreateSpace: async (name) => {
    try {
      await window.partyvibe.partyCreateSpace(name);
      get().setToast(`Пространство "${name}" создано`);
    } catch (err: unknown) {
      get().setToast(err instanceof Error ? err.message : String(err));
    }
  },

  partyJoinSpace: async (inviteCode) => {
    try {
      await window.partyvibe.partyJoinSpace(inviteCode);
      get().setToast(`Присоединился по коду ${inviteCode.toUpperCase()}`);
    } catch (err: unknown) {
      get().setToast(err instanceof Error ? err.message : String(err));
    }
  },

  partyInviteFriend: async (spaceId, friendUserId) => {
    try {
      await window.partyvibe.partyInviteFriend(spaceId, friendUserId);
      get().setToast('Друг добавлен в пространство');
    } catch (err: unknown) {
      get().setToast(err instanceof Error ? err.message : String(err));
    }
  },

  partyDeleteSpace: async (spaceId) => {
    try {
      await window.partyvibe.partyDeleteSpace(spaceId);
      get().setToast('Пространство удалено');
    } catch (err: unknown) {
      get().setToast(err instanceof Error ? err.message : String(err));
    }
  },

  partyLeaveSpace: async (spaceId) => {
    try {
      await window.partyvibe.partyLeaveSpace(spaceId);
      get().setToast('Вы вышли из пространства');
    } catch (err: unknown) {
      get().setToast(err instanceof Error ? err.message : String(err));
    }
  },

  partySendChat: async (text) => {
    const spaceId = get().party?.activeSpaceId;
    if (!spaceId || !text.trim()) return;
    await window.partyvibe.partySendChat(spaceId, text);
  },

  partySendSideComment: async (anchorType, anchorId, text, emoji) => {
    const remote = get().activeRemoteWorktree;
    if (!remote) return;
    await window.partyvibe.partySendSideComment({
      worktreeId: remote.id,
      anchorType,
      anchorId,
      text,
      emoji,
    });
  },

  commitCanvasStroke: (stroke) => {
    const me = get().party?.user;
    const localStroke: CanvasStroke = {
      ...stroke,
      authorId: me?.id ?? 'local',
      authorHandle: me?.handle ?? 'me',
    };
    set((s) => {
      const prev = s.canvasStrokesByWorktree[stroke.worktreeId] ?? [];
      return {
        canvasStrokesByWorktree: {
          ...s.canvasStrokesByWorktree,
          [stroke.worktreeId]: [...prev.slice(-60), localStroke],
        },
      };
    });
    if (get().party?.connected) {
      window.partyvibe.partyCanvasStroke(stroke);
    }
  },

  clearCanvas: (worktreeId) => {
    set((s) => ({
      canvasStrokesByWorktree: { ...s.canvasStrokesByWorktree, [worktreeId]: [] },
    }));
    if (get().party?.connected) {
      window.partyvibe.partyCanvasClear(worktreeId);
    }
  },

  addCanvasPin: (worktreeId, x, y, text) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const me = get().party?.user;
    const id = `pin_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const pin: CanvasPin = {
      id,
      worktreeId,
      authorId: me?.id ?? 'local',
      authorHandle: me?.handle ?? 'me',
      authorColor: me?.avatarColor ?? '#e85d2a',
      x,
      y,
      text: trimmed,
      createdAt: Date.now(),
    };
    set((s) => ({
      canvasPinsByWorktree: {
        ...s.canvasPinsByWorktree,
        [worktreeId]: [...(s.canvasPinsByWorktree[worktreeId] ?? []), pin],
      },
    }));
    if (get().party?.connected) {
      window.partyvibe.partyCanvasPinAdd({ worktreeId, id, x, y, text: trimmed });
    }
  },

  deleteCanvasPin: (worktreeId, pinId) => {
    set((s) => ({
      canvasPinsByWorktree: {
        ...s.canvasPinsByWorktree,
        [worktreeId]: (s.canvasPinsByWorktree[worktreeId] ?? []).filter((p) => p.id !== pinId),
      },
    }));
    if (get().party?.connected) {
      window.partyvibe.partyCanvasPinDelete(worktreeId, pinId);
    }
  },

  shareLocalPort: async (port, label) => {
    const wt = get().activeWorktree;
    if (!wt || !Number.isFinite(port) || port < 1 || port > 65535) return;
    const ports = await window.partyvibe.partySharePort(wt.id, port, label);
    set((s) => ({
      sharedPortsByLocalId: { ...s.sharedPortsByLocalId, [wt.id]: ports },
    }));
    get().setToast(`Порт :${port} расшарен в пати`);
  },

  unshareLocalPort: async (port) => {
    const wt = get().activeWorktree;
    if (!wt) return;
    const ports = await window.partyvibe.partyUnsharePort(wt.id, port);
    set((s) => ({
      sharedPortsByLocalId: { ...s.sharedPortsByLocalId, [wt.id]: ports },
    }));
    get().setToast(`Порт :${port} закрыт`);
  },

  openFriendTunnel: async (port) => {
    const remote = get().activeRemoteWorktree;
    if (!remote) return;
    try {
      const { localUrl } = await window.partyvibe.partyOpenTunnel(remote.id, port);
      set({ rightTab: 'browser' });
      await window.partyvibe.navigateBrowser(localUrl);
      get().setToast(`Туннель к ${remote.ownerHandle} :${port} открыт (${localUrl})`);
    } catch (err: unknown) {
      get().setToast(`Ошибка туннеля: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  checkoutRemoteSnapshot: async () => {
    const remote = get().activeRemoteWorktree;
    if (!remote) return;
    try {
      get().setToast(`Скачиваю снапшот ${remote.ownerHandle}...`);
      const res = await window.partyvibe.partyCheckoutRemoteSnapshot(remote.id);
      set({ projects: res.projects });
      const wts = await get().refreshWorktrees(res.project.id);
      if (wts[0]) {
        await get().selectWorktree(wts[0]);
      }
      get().setToast(
        `Снапшот забран (${res.fileCount} файлов${res.truncated ? ', обрезан по лимиту' : ''})`,
      );
    } catch (err: unknown) {
      get().setToast(`Ошибка снапшота: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  requestRemoteExec: async (scriptName) => {
    const remote = get().activeRemoteWorktree;
    if (!remote || !scriptName) return;
    await window.partyvibe.partyRequestExec(remote.id, scriptName);
    set({ rightTab: 'terminal' });
    get().setToast(`Запрос на запуск "npm run ${scriptName}" отправлен владельцу`);
  },

  respondRemoteExec: async (request, approved) => {
    await window.partyvibe.partyRespondExec(request, approved);
    set((s) => ({
      pendingExecRequests: s.pendingExecRequests.filter((r) => r.execId !== request.execId),
    }));
    get().setToast(approved ? `Запущено: npm run ${request.scriptName}` : 'Запрос отклонён');
  },

  joinVoice: async () => {
    const spaceId = get().party?.activeSpaceId;
    const myUserId = get().party?.user?.id;
    if (!spaceId || !myUserId) return;
    try {
      await voiceManager.join(spaceId, myUserId);
      set({ voiceSpaceId: spaceId, voiceMuted: false, voiceDeafened: false });
      get().setToast('Подключён к голосовому каналу (WebRTC)');
    } catch (err: unknown) {
      get().setToast(
        `Нет доступа к микрофону: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  },

  leaveVoice: () => {
    voiceManager.leave();
    set({ voiceSpaceId: null, voiceMuted: false, voiceDeafened: false });
  },

  toggleVoiceMute: () => {
    const next = !get().voiceMuted;
    voiceManager.setMuted(next);
    set({ voiceMuted: next });
  },

  toggleVoiceDeafen: () => {
    const next = !get().voiceDeafened;
    voiceManager.setDeafened(next);
    set({ voiceDeafened: next });
  },

  startWindowStream: async (opts) => {
    const wt = get().activeWorktree;
    if (!wt) return;
    try {
      await streamManager.startBroadcast({ localWorktreeId: wt.id, ...opts });
      set({
        broadcastingWorktreeId: wt.id,
        broadcastingInfo: {
          active: true,
          title: opts.title,
          quality: opts.quality,
          hasAudio: opts.hasAudio,
        },
      });
      get().setToast(`Стрим запущен: ${opts.title}`);
    } catch (err: unknown) {
      get().setToast(`Ошибка захвата окна: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  stopWindowStream: () => {
    streamManager.stopBroadcast();
    set({ broadcastingWorktreeId: null, broadcastingInfo: null });
    get().setToast('Стрим остановлен');
  },

  watchRemoteStream: (worktreeId, title, asPiP = false) => {
    set({
      watchingStreamWorktreeId: worktreeId,
      watchingStreamTitle: title,
      streamPiPMode: asPiP,
      ...(asPiP ? {} : { rightTab: 'stream' }),
    });
    streamManager.startWatching(worktreeId, (stream) => {
      set({ remoteVideoStream: stream });
    });
  },

  stopWatchingStream: () => {
    streamManager.stopWatching();
    set({
      watchingStreamWorktreeId: null,
      watchingStreamTitle: null,
      remoteVideoStream: null,
      streamPiPMode: false,
    });
  },

  setStreamPiPMode: (pip) => {
    set({ streamPiPMode: pip, ...(!pip ? { rightTab: 'stream' } : {}) });
  },

  updateWatcherActivity: (activity) => {
    const remote = get().activeRemoteWorktree;
    if (!remote) return;
    void window.partyvibe.partyWatchWorktree({ worktreeId: remote.id, activity });
  },

  refreshDiffAndFiles: async () => {
    const remote = get().activeRemoteWorktree;
    if (remote) {
      if (remote.isOnline) {
        try {
          const tree = await window.partyvibe.partyRemoteFileTree(remote.id);
          set({ fileTree: tree, remoteFileError: null });
        } catch (err: unknown) {
          set({ remoteFileError: err instanceof Error ? err.message : String(err) });
        }
      }
      return;
    }

    const wt = get().activeWorktree;
    if (!wt) return;
    const [diffSummary, fileTree] = await Promise.all([
      window.partyvibe.getDiffSummary(wt.path),
      window.partyvibe.getFileTree(wt.path),
    ]);
    set({ diffSummary, fileTree });

    const currentSelected = get().selectedDiffFile;
    if (currentSelected) {
      const stillExists = diffSummary.find((f) => f.path === currentSelected.path);
      if (stillExists) {
        await get().selectDiffFile(stillExists);
      } else {
        set({ selectedDiffFile: null, fileDiffDetail: null });
      }
    } else if (diffSummary.length > 0) {
      await get().selectDiffFile(diffSummary[0]!);
    }
  },

  selectDiffFile: async (file) => {
    const remote = get().activeRemoteWorktree;
    if (remote) {
      if (!file) {
        set({ selectedDiffFile: null, fileDiffDetail: null, remoteDiffError: null });
        return;
      }
      set({ selectedDiffFile: file, remoteDiffError: null });
      if (!remote.isOnline) {
        set({ fileDiffDetail: null, remoteDiffError: 'Владелец worktree сейчас офлайн' });
        return;
      }
      try {
        const detail = await window.partyvibe.partyRemoteFileDiff(remote.id, file.path, file.status);
        set({ fileDiffDetail: detail, remoteDiffError: null });
      } catch (err: unknown) {
        set({
          fileDiffDetail: null,
          remoteDiffError: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    const wt = get().activeWorktree;
    if (!wt || !file) {
      set({ selectedDiffFile: null, fileDiffDetail: null });
      return;
    }
    set({ selectedDiffFile: file, remoteDiffError: null });
    const detail = await window.partyvibe.getFileDiff(wt.path, file.path, file.status);
    set({ fileDiffDetail: detail });
  },

  openFile: async (relPath) => {
    const remote = get().activeRemoteWorktree;
    if (remote) {
      set({ openFilePath: relPath, openFileDirty: false, remoteFileError: null });
      try {
        const res = await window.partyvibe.partyRemoteReadFile(remote.id, relPath);
        set({ openFileContent: res.content, openFileBinary: res.isBinary });
      } catch (err: unknown) {
        set({
          openFileContent: '',
          openFileBinary: false,
          remoteFileError: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    const wt = get().activeWorktree;
    if (!wt) return;
    const res = await window.partyvibe.readFile(wt.path, relPath);
    set({
      openFilePath: relPath,
      openFileContent: res.content,
      openFileBinary: res.isBinary,
      openFileDirty: false,
      remoteFileError: null,
    });
  },

  setOpenFileContent: (content) => set({ openFileContent: content, openFileDirty: true }),

  saveOpenFile: async () => {
    const { activeWorktree, openFilePath, openFileContent } = get();
    if (!activeWorktree || !openFilePath) return;
    await window.partyvibe.writeFile(activeWorktree.path, openFilePath, openFileContent);
    set({ openFileDirty: false });
    get().setToast(`Сохранено: ${openFilePath}`);
    await get().refreshDiffAndFiles();
  },

  pushAgentEvent: (worktreeId, event) => {
    set((state) => {
      if (event.type === 'status') {
        return {
          agentStatusByWorktree: {
            ...state.agentStatusByWorktree,
            [worktreeId]: event.state,
          },
        };
      }

      const prev = state.chatEventsByWorktree[worktreeId] ?? [];
      let next: AgentEvent[] | null = null;

      if (event.type === 'assistant_text') {
        const idx = prev.findIndex(
          (e) => e.type === 'assistant_text' && e.messageId === event.messageId,
        );
        if (idx >= 0) {
          const existing = prev[idx] as Extract<AgentEvent, { type: 'assistant_text' }>;
          next = [...prev];
          next[idx] = {
            ...existing,
            ts: event.ts,
            delta: existing.delta + event.delta,
            done: event.done ?? existing.done,
          };
        }
      } else if (event.type === 'thinking') {
        const idx = prev.findIndex(
          (e) => e.type === 'thinking' && e.messageId === event.messageId,
        );
        if (idx >= 0) {
          const existing = prev[idx] as Extract<AgentEvent, { type: 'thinking' }>;
          next = [...prev];
          next[idx] = { ...existing, ts: event.ts, delta: existing.delta + event.delta };
        }
      } else if (event.type === 'tool_call') {
        const idx = prev.findIndex((e) => e.type === 'tool_call' && e.callId === event.callId);
        if (idx >= 0) {
          const existing = prev[idx] as Extract<AgentEvent, { type: 'tool_call' }>;
          next = [...prev];
          next[idx] = {
            ...existing,
            ts: event.ts,
            status: event.status,
            inputSummary: event.inputSummary || existing.inputSummary,
          };
        }
      } else if (event.type === 'tool_result') {
        const callIdx = prev.findIndex((e) => e.type === 'tool_call' && e.callId === event.callId);
        next = [...prev];
        if (callIdx >= 0) {
          const existing = next[callIdx] as Extract<AgentEvent, { type: 'tool_call' }>;
          next[callIdx] = {
            ...existing,
            status: event.exitCode && event.exitCode !== 0 ? 'error' : 'done',
          };
        }
        next.push(event);
      }

      const finalList = next ?? [...prev, event];
      const sid = state.activeSessionIdByWorktree[worktreeId];
      const nextBySession = sid
        ? { ...state.chatEventsBySession, [sid]: finalList }
        : state.chatEventsBySession;

      if (
        sid &&
        (event.type === 'user_message' ||
          event.type === 'tool_result' ||
          (event.type === 'assistant_text' && event.done))
      ) {
        savePersistedSessions({
          sessionsByWorktree: state.sessionsByWorktree,
          activeSessionIdByWorktree: state.activeSessionIdByWorktree,
          chatEventsBySession: nextBySession,
        });
      }

      return {
        chatEventsByWorktree: {
          ...state.chatEventsByWorktree,
          [worktreeId]: finalList,
        },
        chatEventsBySession: nextBySession,
      };
    });
  },

  sendPrompt: async (prompt) => {
    const { activeWorktree, selectedAgent, selectedModel, selectedEffort } = get();
    if (!activeWorktree || !prompt.trim()) return;
    const cleanPrompt = prompt.trim();
    const now = Date.now();
    set((s) => {
      const list = s.sessionsByWorktree[activeWorktree.id] ?? [];
      let sid = s.activeSessionIdByWorktree[activeWorktree.id];
      let nextList = list;
      if (!sid || !list.some((x) => x.id === sid)) {
        const fresh: AgentChatSession = {
          id: makeSessionId(),
          worktreeId: activeWorktree.id,
          title: cleanPrompt.slice(0, 44),
          agentType: selectedAgent,
          createdAt: now,
          updatedAt: now,
        };
        sid = fresh.id;
        nextList = [fresh, ...list];
      } else {
        nextList = list.map((item) =>
          item.id === sid
            ? {
                ...item,
                title: item.title === 'Новая сессия' ? cleanPrompt.slice(0, 44) : item.title,
                agentType: selectedAgent,
                updatedAt: now,
              }
            : item,
        );
      }
      const nextSessions = { ...s.sessionsByWorktree, [activeWorktree.id]: nextList };
      const nextActive = { ...s.activeSessionIdByWorktree, [activeWorktree.id]: sid };
      savePersistedSessions({
        sessionsByWorktree: nextSessions,
        activeSessionIdByWorktree: nextActive,
        chatEventsBySession: s.chatEventsBySession,
      });
      return {
        sessionsByWorktree: nextSessions,
        activeSessionIdByWorktree: nextActive,
      };
    });

    await window.partyvibe.runAgentPrompt({
      worktreeId: activeWorktree.id,
      cwd: activeWorktree.path,
      agentType: selectedAgent,
      prompt: cleanPrompt,
      model: selectedModel.trim() || undefined,
      effort: selectedEffort,
    });
  },

  stopAgent: async () => {
    const { activeWorktree } = get();
    if (!activeWorktree) return;
    await window.partyvibe.stopAgent(activeWorktree.id);
    set((s) => ({
      agentStatusByWorktree: { ...s.agentStatusByWorktree, [activeWorktree.id]: 'idle' },
    }));
  },
}));
