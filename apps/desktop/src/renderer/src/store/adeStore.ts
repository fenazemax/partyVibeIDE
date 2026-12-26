import { create } from 'zustand';
import type {
  AgentEvent,
  AgentStatus,
  AgentType,
  DetectedAgent,
  DiffFileSummary,
  FileDiffDetail,
  FileTreeEntry,
  PartySessionSnapshot,
  PartyWsServerMsg,
  ProjectRecord,
  RemoteWorktree,
  SideComment,
  SpannerCgStatus,
  WorktreeInfo,
  WorktreeVisibility,
} from '@partyvibe/shared';

export type RightTab = 'diff' | 'files' | 'browser' | 'terminal' | 'party';
export type CenterMode = 'chat' | 'pty';

interface AdeState {
  projects: ProjectRecord[];
  worktreesByProject: Record<string, WorktreeInfo[]>;
  activeWorktree: WorktreeInfo | null;
  activeRemoteWorktree: RemoteWorktree | null;
  agents: DetectedAgent[];
  selectedAgent: AgentType;
  centerMode: CenterMode;
  rightTab: RightTab;

  chatEventsByWorktree: Record<string, AgentEvent[]>;
  agentStatusByWorktree: Record<string, AgentStatus>;
  sideCommentsByWorktree: Record<string, SideComment[]>;
  spannerByProjectRoot: Record<string, SpannerCgStatus>;

  party: PartySessionSnapshot | null;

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
  selectRemoteWorktree: (rwt: RemoteWorktree) => Promise<void>;

  partyLogin: (serverUrl: string, username: string) => Promise<void>;
  partyLogout: () => Promise<void>;
  partySetActiveSpace: (spaceId: string) => Promise<void>;
  partySendFriendRequest: (handle: string) => Promise<void>;
  partyRespondFriendRequest: (requestId: string, action: 'accept' | 'decline') => Promise<void>;
  partyCreateSpace: (name: string) => Promise<void>;
  partyJoinSpace: (inviteCode: string) => Promise<void>;
  partyInviteFriend: (spaceId: string, friendUserId: string) => Promise<void>;
  partySendChat: (text: string) => Promise<void>;
  partySendSideComment: (
    anchorType: 'message' | 'diff_line',
    anchorId: string,
    text: string,
    emoji?: string,
  ) => Promise<void>;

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
  selectedAgent: 'claude',
  centerMode: 'chat',
  rightTab: 'diff',

  chatEventsByWorktree: {},
  agentStatusByWorktree: {},
  sideCommentsByWorktree: {},
  spannerByProjectRoot: {},

  party: null,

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
  setSelectedAgent: (selectedAgent) => set({ selectedAgent }),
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
    set({
      party: snapshot,
      activeRemoteWorktree: updatedRemote,
      ...(updatedRemote ? { diffSummary: updatedRemote.diffSummary } : {}),
    });
  },

  handlePartyEvent: (msg) => {
    if (msg.type === 'worktree.history') {
      set((s) => ({
        chatEventsByWorktree: { ...s.chatEventsByWorktree, [msg.worktreeId]: msg.events },
        sideCommentsByWorktree: { ...s.sideCommentsByWorktree, [msg.worktreeId]: msg.comments },
      }));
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
    const [projects, agents, party] = await Promise.all([
      window.partyvibe.listProjects(),
      window.partyvibe.detectAgents(),
      window.partyvibe.partyGetSnapshot(),
    ]);

    const firstAvailable = agents.find((a) => a.available && a.type !== 'pty')?.type ?? 'pty';
    set({ projects, agents, selectedAgent: firstAvailable, party });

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
    const agents = await window.partyvibe.detectAgents();
    set({ agents });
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
    const wts = await window.partyvibe.createWorktree(projectId, trimmed);
    set((s) => ({
      worktreesByProject: { ...s.worktreesByProject, [projectId]: wts },
    }));
    void window.partyvibe.partyPublishWorktrees();
    const created = wts[wts.length - 1];
    if (created) {
      await get().selectWorktree(created);
      get().setToast(`Создан worktree "${created.name}" (${created.branch})`);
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
    set({
      activeWorktree: wt,
      activeRemoteWorktree: null,
      selectedDiffFile: null,
      fileDiffDetail: null,
      remoteDiffError: null,
      openFilePath: null,
      openFileContent: '',
      openFileDirty: false,
      remoteFileError: null,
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

  partyLogin: async (serverUrl, username) => {
    try {
      const snap = await window.partyvibe.partyLogin(serverUrl, username);
      set({ party: snap });
      get().setToast(`Подключён как ${snap.user?.handle ?? username}`);
    } catch (err: unknown) {
      get().setToast(`Ошибка входа: ${err instanceof Error ? err.message : String(err)}`);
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
      if (event.type === 'assistant_text') {
        const idx = prev.findIndex(
          (e) => e.type === 'assistant_text' && e.messageId === event.messageId,
        );
        if (idx >= 0) {
          const existing = prev[idx] as Extract<AgentEvent, { type: 'assistant_text' }>;
          const next = [...prev];
          next[idx] = {
            ...existing,
            delta: existing.delta + event.delta,
            done: event.done ?? existing.done,
          };
          return {
            chatEventsByWorktree: { ...state.chatEventsByWorktree, [worktreeId]: next },
          };
        }
      }

      if (event.type === 'thinking') {
        const idx = prev.findIndex(
          (e) => e.type === 'thinking' && e.messageId === event.messageId,
        );
        if (idx >= 0) {
          const existing = prev[idx] as Extract<AgentEvent, { type: 'thinking' }>;
          const next = [...prev];
          next[idx] = { ...existing, delta: existing.delta + event.delta };
          return {
            chatEventsByWorktree: { ...state.chatEventsByWorktree, [worktreeId]: next },
          };
        }
      }

      return {
        chatEventsByWorktree: {
          ...state.chatEventsByWorktree,
          [worktreeId]: [...prev, event],
        },
      };
    });
  },

  sendPrompt: async (prompt) => {
    const { activeWorktree, selectedAgent } = get();
    if (!activeWorktree || !prompt.trim()) return;
    await window.partyvibe.runAgentPrompt({
      worktreeId: activeWorktree.id,
      cwd: activeWorktree.path,
      agentType: selectedAgent,
      prompt: prompt.trim(),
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
