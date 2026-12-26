import { create } from 'zustand';
import type {
  AgentEvent,
  AgentStatus,
  AgentType,
  DetectedAgent,
  DiffFileSummary,
  FileDiffDetail,
  FileTreeEntry,
  ProjectRecord,
  SpannerCgStatus,
  WorktreeInfo,
  WorktreeVisibility,
} from '@partyvibe/shared';

export type RightTab = 'diff' | 'files' | 'browser' | 'terminal';
export type CenterMode = 'chat' | 'pty';

interface AdeState {
  projects: ProjectRecord[];
  worktreesByProject: Record<string, WorktreeInfo[]>;
  activeWorktree: WorktreeInfo | null;
  agents: DetectedAgent[];
  selectedAgent: AgentType;
  centerMode: CenterMode;
  rightTab: RightTab;

  chatEventsByWorktree: Record<string, AgentEvent[]>;
  agentStatusByWorktree: Record<string, AgentStatus>;
  spannerByProjectRoot: Record<string, SpannerCgStatus>;

  diffSummary: DiffFileSummary[];
  selectedDiffFile: DiffFileSummary | null;
  fileDiffDetail: FileDiffDetail | null;

  fileTree: FileTreeEntry[];
  openFilePath: string | null;
  openFileContent: string;
  openFileBinary: boolean;
  openFileDirty: boolean;

  toast: string | null;

  setToast: (msg: string | null) => void;
  setCenterMode: (mode: CenterMode) => void;
  setRightTab: (tab: RightTab) => void;
  setSelectedAgent: (agent: AgentType) => void;
  setSpannerStatus: (projectRoot: string, status: SpannerCgStatus) => void;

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
  agents: [],
  selectedAgent: 'claude',
  centerMode: 'chat',
  rightTab: 'diff',

  chatEventsByWorktree: {},
  agentStatusByWorktree: {},
  spannerByProjectRoot: {},

  diffSummary: [],
  selectedDiffFile: null,
  fileDiffDetail: null,

  fileTree: [],
  openFilePath: null,
  openFileContent: '',
  openFileBinary: false,
  openFileDirty: false,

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

  loadInitial: async () => {
    const [projects, agents] = await Promise.all([
      window.partyvibe.listProjects(),
      window.partyvibe.detectAgents(),
    ]);

    const firstAvailable = agents.find((a) => a.available && a.type !== 'pty')?.type ?? 'pty';
    set({ projects, agents, selectedAgent: firstAvailable });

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
    get().setToast(`Создан проект "${res.project.name}" (git init, spannercg.json)`);
    if (wts[0]) {
      await get().selectWorktree(wts[0]);
    }
  },

  removeProject: async (projectId) => {
    const projects = await window.partyvibe.removeProject(projectId);
    const active = get().activeWorktree;
    set({ projects });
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
      selectedDiffFile: null,
      fileDiffDetail: null,
      openFilePath: null,
      openFileContent: '',
      openFileDirty: false,
    });
    await window.partyvibe.watchWorktree(wt ? wt.path : null);
    if (wt) {
      await get().refreshDiffAndFiles();
    } else {
      set({ diffSummary: [], fileTree: [] });
    }
  },

  refreshDiffAndFiles: async () => {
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
    const wt = get().activeWorktree;
    if (!wt || !file) {
      set({ selectedDiffFile: null, fileDiffDetail: null });
      return;
    }
    set({ selectedDiffFile: file });
    const detail = await window.partyvibe.getFileDiff(wt.path, file.path, file.status);
    set({ fileDiffDetail: detail });
  },

  openFile: async (relPath) => {
    const wt = get().activeWorktree;
    if (!wt) return;
    const res = await window.partyvibe.readFile(wt.path, relPath);
    set({
      openFilePath: relPath,
      openFileContent: res.content,
      openFileBinary: res.isBinary,
      openFileDirty: false,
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
