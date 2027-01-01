import type { AgentType, DetectedAgent } from '@partyvibe/shared';

export type CenterMode = 'chat' | 'pty' | 'tui';
export type RemoteCenterMode = 'chat' | 'tui' | 'pty';
export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh';

export interface WorktreePrefs {
  centerMode: CenterMode;
  chatAgent: AgentType;
  tuiAgent: AgentType;
  ptyAgent: AgentType;
  tuiAgentExplicit?: boolean;
  ptyAgentExplicit?: boolean;
  modelByAgent: Partial<Record<AgentType, string>>;
  effort: EffortLevel;
}

export interface PersistedWorktreePrefs {
  byWorktree: Record<string, WorktreePrefs>;
  lastAgent?: AgentType;
  lastOpenCodeModel?: string;
}

export const WORKTREE_PREFS_STORAGE_KEY = 'partyvibe:worktreePrefs:v1';
export const LEGACY_AGENT_STORAGE_KEY = 'partyvibe:agent';
export const LEGACY_OPENCODE_MODEL_STORAGE_KEY = 'partyvibe:openCodeModel';

const VALID_CENTER_MODES = new Set<CenterMode>(['chat', 'pty', 'tui']);
const VALID_EFFORTS = new Set<EffortLevel>(['low', 'medium', 'high', 'xhigh']);
const VALID_AGENTS = new Set<AgentType>([
  'claude',
  'codex',
  'agy',
  'opencode',
  'kimi',
  'grok',
  'pty',
]);

export function isCenterMode(value: unknown): value is CenterMode {
  return typeof value === 'string' && VALID_CENTER_MODES.has(value as CenterMode);
}

export function isEffortLevel(value: unknown): value is EffortLevel {
  return typeof value === 'string' && VALID_EFFORTS.has(value as EffortLevel);
}

export function isAgentType(value: unknown): value is AgentType {
  return typeof value === 'string' && VALID_AGENTS.has(value as AgentType);
}

function normalizePersistedAgent(value: unknown): AgentType | null {
  const mapped = value === 'cursor' ? 'grok' : value;
  return isAgentType(mapped) ? mapped : null;
}

export function parseTuiAccountAgent(account: string | undefined): AgentType | null {
  if (!account || !account.startsWith('cli:')) return null;
  const candidate = normalizePersistedAgent(account.slice(4));
  if (!candidate || candidate === 'pty') return null;
  return candidate;
}

export function resolveFallbackAgent(
  agents: DetectedAgent[],
  preferred?: AgentType,
): AgentType {
  if (agents.length === 0) return preferred ?? 'agy';
  if (preferred && agents.some((a) => a.available && a.type === preferred)) {
    return preferred;
  }
  return agents.find((a) => a.available && a.type !== 'pty')?.type ?? 'pty';
}

export function resolveTuiAgent(
  agents: DetectedAgent[],
  preferred?: AgentType,
): AgentType {
  if (agents.length === 0) {
    return preferred && preferred !== 'pty' ? preferred : 'agy';
  }
  if (preferred && preferred !== 'pty' && agents.some((a) => a.available && a.type === preferred)) {
    return preferred;
  }
  return agents.find((a) => a.available && a.type !== 'pty')?.type ?? (preferred && preferred !== 'pty' ? preferred : 'agy');
}

export function createDefaultWorktreePrefs(
  fallbackAgent: AgentType,
  opts?: {
    tuiFallbackAgent?: AgentType;
    chatAgent?: AgentType;
    centerMode?: CenterMode;
    fallbackOpenCodeModel?: string;
  },
): WorktreePrefs {
  const chatAgent = opts?.chatAgent ?? fallbackAgent;
  const tuiAgent =
    chatAgent !== 'pty'
      ? chatAgent
      : opts?.tuiFallbackAgent ?? (fallbackAgent !== 'pty' ? fallbackAgent : 'agy');
  const ptyAgent = chatAgent;
  const centerMode = opts?.centerMode ?? (chatAgent === 'pty' ? 'pty' : 'chat');
  const modelByAgent: Partial<Record<AgentType, string>> = {};
  if (opts?.fallbackOpenCodeModel) {
    modelByAgent.opencode = opts.fallbackOpenCodeModel;
  }
  return {
    centerMode,
    chatAgent,
    tuiAgent,
    ptyAgent,
    modelByAgent,
    effort: 'medium',
  };
}

export function syncWorktreeAgentsFromChat(
  prefs: WorktreePrefs,
  chatAgent: AgentType,
): WorktreePrefs {
  const nextPtyAgent = prefs.ptyAgentExplicit ? prefs.ptyAgent : chatAgent;
  const nextTuiAgent = prefs.tuiAgentExplicit
    ? prefs.tuiAgent
    : chatAgent !== 'pty'
      ? chatAgent
      : prefs.tuiAgent;
  if (
    prefs.chatAgent === chatAgent &&
    prefs.ptyAgent === nextPtyAgent &&
    prefs.tuiAgent === nextTuiAgent
  ) {
    return prefs;
  }
  return {
    ...prefs,
    chatAgent,
    ptyAgent: nextPtyAgent,
    tuiAgent: nextTuiAgent,
  };
}

export function getActiveAgentForMode(prefs: WorktreePrefs, mode: CenterMode = prefs.centerMode): AgentType {
  if (mode === 'tui') return prefs.tuiAgent;
  if (mode === 'pty') return prefs.ptyAgent;
  return prefs.chatAgent;
}

export function getModelForAgent(
  prefs: WorktreePrefs,
  agent: AgentType,
  fallbackOpenCodeModel = '',
): string {
  const saved = prefs.modelByAgent[agent];
  if (typeof saved === 'string') return saved;
  return agent === 'opencode' ? fallbackOpenCodeModel : '';
}

export function getWorktreePrefs(
  byWorktree: Record<string, WorktreePrefs>,
  worktreeId: string | undefined,
  fallbackAgent: AgentType,
  fallbackOpenCodeModel = '',
): WorktreePrefs {
  if (worktreeId && byWorktree[worktreeId]) {
    return byWorktree[worktreeId];
  }
  return createDefaultWorktreePrefs(fallbackAgent, { fallbackOpenCodeModel });
}

export function updateWorktreePrefs(
  byWorktree: Record<string, WorktreePrefs>,
  worktreeId: string,
  updater: (prev: WorktreePrefs) => WorktreePrefs,
  fallbackAgent: AgentType,
  fallbackOpenCodeModel = '',
): Record<string, WorktreePrefs> {
  const base = byWorktree[worktreeId] ?? createDefaultWorktreePrefs(fallbackAgent, { fallbackOpenCodeModel });
  const next = updater(base);
  if (
    byWorktree[worktreeId] &&
    next.centerMode === base.centerMode &&
    next.chatAgent === base.chatAgent &&
    next.tuiAgent === base.tuiAgent &&
    next.ptyAgent === base.ptyAgent &&
    next.tuiAgentExplicit === base.tuiAgentExplicit &&
    next.ptyAgentExplicit === base.ptyAgentExplicit &&
    next.effort === base.effort &&
    next.modelByAgent === base.modelByAgent
  ) {
    return byWorktree;
  }
  return { ...byWorktree, [worktreeId]: next };
}

export function removeWorktreePrefs(
  byWorktree: Record<string, WorktreePrefs>,
  worktreeIds: Iterable<string>,
): Record<string, WorktreePrefs> {
  let changed = false;
  const next = { ...byWorktree };
  for (const id of worktreeIds) {
    if (id in next) {
      delete next[id];
      changed = true;
    }
  }
  return changed ? next : byWorktree;
}

export function reconcileWorktreePrefsWithAgents(
  prefs: WorktreePrefs,
  agents: DetectedAgent[],
  fallbackAgent: AgentType,
): WorktreePrefs {
  if (agents.length === 0) return prefs;
  const isAvailable = (agent: AgentType) => agents.some((a) => a.available && a.type === agent);
  const chatAgent = isAvailable(prefs.chatAgent)
    ? prefs.chatAgent
    : resolveFallbackAgent(agents, fallbackAgent);
  const tuiAgent =
    prefs.tuiAgent !== 'pty' && isAvailable(prefs.tuiAgent)
      ? prefs.tuiAgent
      : resolveTuiAgent(agents, chatAgent !== 'pty' ? chatAgent : fallbackAgent);
  const ptyAgent = isAvailable(prefs.ptyAgent)
    ? prefs.ptyAgent
    : resolveFallbackAgent(agents, chatAgent);
  if (chatAgent === prefs.chatAgent && tuiAgent === prefs.tuiAgent && ptyAgent === prefs.ptyAgent) {
    return prefs;
  }
  return { ...prefs, chatAgent, tuiAgent, ptyAgent };
}

function sanitizeWorktreePrefs(raw: unknown, fallbackAgent: AgentType): WorktreePrefs | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const centerMode = isCenterMode(obj.centerMode) ? obj.centerMode : 'chat';
  const chatAgent = normalizePersistedAgent(obj.chatAgent) ?? fallbackAgent;
  const normalizedTui = normalizePersistedAgent(obj.tuiAgent);
  const tuiAgent = normalizedTui && normalizedTui !== 'pty'
    ? normalizedTui
    : chatAgent !== 'pty'
      ? chatAgent
      : 'agy';
  const ptyAgent = normalizePersistedAgent(obj.ptyAgent) ?? chatAgent;
  const effort = isEffortLevel(obj.effort) ? obj.effort : 'medium';
  const modelByAgent: Partial<Record<AgentType, string>> = {};
  if (obj.modelByAgent && typeof obj.modelByAgent === 'object' && !Array.isArray(obj.modelByAgent)) {
    for (const [key, value] of Object.entries(obj.modelByAgent as Record<string, unknown>)) {
      if (isAgentType(key) && typeof value === 'string') {
        modelByAgent[key] = value;
      }
    }
  }
  return {
    centerMode,
    chatAgent,
    tuiAgent,
    ptyAgent,
    ...(obj.tuiAgentExplicit === true ? { tuiAgentExplicit: true } : {}),
    ...(obj.ptyAgentExplicit === true ? { ptyAgentExplicit: true } : {}),
    modelByAgent,
    effort,
  };
}

export function loadPersistedWorktreePrefs(): PersistedWorktreePrefs {
  if (typeof localStorage === 'undefined') {
    return { byWorktree: {} };
  }
  let legacyAgent: AgentType | undefined;
  let legacyOpenCodeModel: string | undefined;
  try {
    const rawAgent = localStorage.getItem(LEGACY_AGENT_STORAGE_KEY);
    const normalizedLegacy = normalizePersistedAgent(rawAgent);
    if (normalizedLegacy) legacyAgent = normalizedLegacy;
    const rawModel = localStorage.getItem(LEGACY_OPENCODE_MODEL_STORAGE_KEY);
    if (typeof rawModel === 'string' && rawModel.length > 0) legacyOpenCodeModel = rawModel;
  } catch {
    // ignore storage access errors
  }

  try {
    const raw = localStorage.getItem(WORKTREE_PREFS_STORAGE_KEY);
    if (!raw) {
      return {
        byWorktree: {},
        ...(legacyAgent ? { lastAgent: legacyAgent } : {}),
        ...(legacyOpenCodeModel ? { lastOpenCodeModel: legacyOpenCodeModel } : {}),
      };
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const lastAgent = normalizePersistedAgent(parsed.lastAgent) ?? legacyAgent;
    const lastOpenCodeModel =
      typeof parsed.lastOpenCodeModel === 'string' ? parsed.lastOpenCodeModel : legacyOpenCodeModel;
    const fallbackAgent = lastAgent ?? 'agy';
    const byWorktree: Record<string, WorktreePrefs> = {};
    if (parsed.byWorktree && typeof parsed.byWorktree === 'object' && !Array.isArray(parsed.byWorktree)) {
      for (const [wtId, entry] of Object.entries(parsed.byWorktree as Record<string, unknown>)) {
        const sanitized = sanitizeWorktreePrefs(entry, fallbackAgent);
        if (sanitized) byWorktree[wtId] = sanitized;
      }
    }
    return {
      byWorktree,
      ...(lastAgent ? { lastAgent } : {}),
      ...(lastOpenCodeModel !== undefined ? { lastOpenCodeModel } : {}),
    };
  } catch {
    return {
      byWorktree: {},
      ...(legacyAgent ? { lastAgent: legacyAgent } : {}),
      ...(legacyOpenCodeModel ? { lastOpenCodeModel: legacyOpenCodeModel } : {}),
    };
  }
}

export function savePersistedWorktreePrefs(data: PersistedWorktreePrefs): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(WORKTREE_PREFS_STORAGE_KEY, JSON.stringify(data));
    if (data.lastAgent) {
      localStorage.setItem(LEGACY_AGENT_STORAGE_KEY, data.lastAgent);
    }
    if (data.lastOpenCodeModel !== undefined) {
      localStorage.setItem(LEGACY_OPENCODE_MODEL_STORAGE_KEY, data.lastOpenCodeModel);
    }
  } catch {
    // ignore quota / storage errors
  }
}
