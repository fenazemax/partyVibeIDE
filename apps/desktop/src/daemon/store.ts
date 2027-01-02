import { randomBytes } from 'node:crypto';
import {
  closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  DEFAULT_GITHUB_WATCHER_SETTINGS,
  DEFAULT_WORKFLOW_SETTINGS,
  normalizeGitHubWatcherSettings,
  normalizeWorkflowSettings,
  type AgentType,
  type AutocompleteEngine,
  type AutocompleteIdleTimeoutMinutes,
  type AutocompleteModelId,
  type AutocompleteSettings,
  type AutocompleteSettingsUpdate,
  type GitHubWatcherSettings,
  type GitHubWatcherSettingsUpdate,
  type GitHubWatcherTaskRecord,
  type ProjectRecord,
  type SttProvider,
  type TinyAsrLanguage,
  type UiSetupPreference,
  type VoiceDictationSettings,
  type VoiceDictationSettingsUpdate,
  type WorkflowSettings,
  type WorkflowSettingsUpdate,
  type WorktreeVisibility,
} from '@partyvibe/shared';

const DEFAULT_AUTOCOMPLETE_SETTINGS: AutocompleteSettings = {
  enabled: false,
  inlineEnabled: true,
  postResponseEnabled: true,
  engine: 'managed_llama',
  modelId: 'qwen3.5-0.8b',
  idleUnloadMinutes: 5,
  externalBaseUrl: 'http://127.0.0.1:11434/v1',
  externalModel: 'qwen3:0.6b',
};

export interface PersistedVoiceDictationConfig {
  provider: SttProvider;
  tinyAsrLanguage: TinyAsrLanguage;
  autoSendAfterDictation: boolean;
  autoMuteVoiceCall: boolean;
  cloudBaseUrl: string;
  cloudModel: string;
  cloudLanguage: string;
  cloudApiKeyEncoded?: string;
}

const DEFAULT_VOICE_DICTATION: PersistedVoiceDictationConfig = {
  provider: 'tinyasr',
  tinyAsrLanguage: 'auto',
  autoSendAfterDictation: false,
  autoMuteVoiceCall: true,
  cloudBaseUrl: 'https://api.groq.com/openai/v1',
  cloudModel: 'whisper-large-v3-turbo',
  cloudLanguage: '',
};

export type CliAgentType = Exclude<AgentType, 'pty'>;

export interface PersistedAgentSession {
  agentType: CliAgentType;
  sessionId: string;
  cwd: string;
  updatedAt: number;
}

export interface PartyPersistedConfig {
  serverUrl: string;
  token: string | null;
  activeSpaceId: string | null;
}

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PersistedGitHubWatcherConfig extends GitHubWatcherSettings {
  githubTokenEncoded?: string;
}

export interface PersistedState {
  openCodeSessions: Record<string, string>;
  agentSessions: Record<string, PersistedAgentSession>;
  projects: ProjectRecord[];
  worktreeVisibility: Record<string, WorktreeVisibility>;
  preferredEditor: 'code' | 'cursor';
  minimizeToTray: boolean;
  uiSetupMode?: UiSetupPreference;
  partyChatWindowBounds?: WindowBounds;
  streamPopoutWindowBounds?: WindowBounds;
  voiceDictation?: PersistedVoiceDictationConfig;
  autocomplete?: Partial<AutocompleteSettings>;
  githubWatcher?: Partial<PersistedGitHubWatcherConfig>;
  githubWatcherTasks?: GitHubWatcherTaskRecord[];
  workflows?: Partial<WorkflowSettings>;
  party: PartyPersistedConfig;
}

const DEFAULT_STATE: PersistedState = {
  openCodeSessions: {},
  agentSessions: {},
  projects: [],
  worktreeVisibility: {},
  preferredEditor: 'code',
  minimizeToTray: true,
  uiSetupMode: 'ask',
  party: {
    serverUrl: 'http://127.0.0.1:4780',
    token: null,
    activeSpaceId: null,
  },
};

function isRecord(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const VALID_CLI_AGENTS = new Set<string>(['agy', 'claude', 'codex', 'opencode', 'kimi', 'grok']);

function migrateLegacyAgentSessions(
  raw: Record<string, PersistedAgentSession> | undefined,
): Record<string, PersistedAgentSession> | undefined {
  if (!raw || !isRecord(raw)) return raw;
  let changed = false;
  const normalized: Record<string, PersistedAgentSession> = {};
  for (const [key, entry] of Object.entries(raw)) {
    if (isRecord(entry) && (entry as { agentType?: unknown }).agentType === 'cursor') {
      const nextKey = key.startsWith('cursor:') ? `grok:${key.slice('cursor:'.length)}` : key;
      if (!(nextKey in normalized)) {
        normalized[nextKey] = { ...(entry as PersistedAgentSession), agentType: 'grok' };
      }
      changed = true;
    } else {
      normalized[key] = entry;
    }
  }
  return changed ? normalized : raw;
}

function validAgentSession(value: unknown): value is PersistedAgentSession {
  if (!isRecord(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.agentType === 'string' &&
    VALID_CLI_AGENTS.has(v.agentType) &&
    typeof v.sessionId === 'string' &&
    v.sessionId.length > 0 &&
    typeof v.cwd === 'string' &&
    typeof v.updatedAt === 'number' &&
    Number.isFinite(v.updatedAt)
  );
}

function validState(state: PersistedState): boolean {
  const {
    projects, openCodeSessions, agentSessions, worktreeVisibility, preferredEditor, minimizeToTray, party,
  } = state;
  return (
    Array.isArray(projects) &&
    projects.every(
      (p) => typeof p?.id === 'string' && typeof p.rootPath === 'string' && typeof p.name === 'string',
    ) &&
    isRecord(openCodeSessions) &&
    Object.values(openCodeSessions).every((id) => typeof id === 'string') &&
    isRecord(agentSessions) &&
    Object.values(agentSessions).every((entry) => validAgentSession(entry)) &&
    isRecord(worktreeVisibility) &&
    Object.values(worktreeVisibility).every(
      (v) => v === 'party' || v === 'diff_only' || v === 'private',
    ) &&
    (preferredEditor === 'code' || preferredEditor === 'cursor') &&
    typeof minimizeToTray === 'boolean' &&
    typeof party.serverUrl === 'string' &&
    (party.token === null || typeof party.token === 'string') &&
    (party.activeSpaceId === null || typeof party.activeSpaceId === 'string')
  );
}

function agentSessionKey(agentType: CliAgentType, chatId: string): string {
  return `${agentType}:${chatId}`;
}

export class LocalStateStore {
  private readonly filePath: string;
  private state: PersistedState;

  constructor(userDataDir: string) {
    this.filePath = join(userDataDir, 'partyvibe-state.json');
    this.state = this.load();
  }

  private load(): PersistedState {
    const defaults = structuredClone(DEFAULT_STATE);
    const file = lstatSync(this.filePath, { throwIfNoEntry: false });
    if (!file) return defaults;
    if (!file.isFile()) throw new Error(`Expected a regular state file at ${this.filePath}`);

    const bytes = readFileSync(this.filePath);
    let parsed: Partial<PersistedState>;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      // Parser diagnostics can include the saved token.
      throw new Error(`Invalid JSON in ${this.filePath}. Repair or move the file before restarting.`);
    }
    const invalid = `Invalid state in ${this.filePath}. Repair or move the file before restarting.`;
    if (
      !isRecord(parsed) ||
      !Object.keys(defaults).some((key) => Object.hasOwn(parsed, key)) ||
      (parsed.party !== undefined && !isRecord(parsed.party))
    ) {
      throw new Error(invalid);
    }

    // Default absent legacy fields, but never replace malformed data with defaults.
    const state = {
      ...defaults,
      ...parsed,
      agentSessions: migrateLegacyAgentSessions(parsed.agentSessions) ?? defaults.agentSessions,
      party: { ...defaults.party, ...parsed.party },
    };
    if (!validState(state)) throw new Error(invalid);
    if (!state.party.serverUrl) state.party.serverUrl = defaults.party.serverUrl;
    return state;
  }

  private save(): void {
    const json = JSON.stringify(this.state, null, 2);
    mkdirSync(dirname(this.filePath), { recursive: true });
    const temp = `${this.filePath}.${randomBytes(8).toString('hex')}.tmp`;
    const fd = openSync(temp, 'wx', 0o600);
    try {
      try {
        writeFileSync(fd, json, 'utf8');
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temp, this.filePath);
    } catch (error) {
      try {
        unlinkSync(temp);
      } catch {
        // Preserve the original write/rename failure.
      }
      throw error;
    }
  }

  getState(): PersistedState {
    return this.state;
  }

  upsertProject(project: ProjectRecord): ProjectRecord[] {
    const idx = this.state.projects.findIndex(
      (p) => p.rootPath.toLowerCase() === project.rootPath.toLowerCase(),
    );
    if (idx >= 0) {
      // IPC returns this input object too; both IDs must match the existing session keys.
      project.id = this.state.projects[idx]!.id;
      this.state.projects[idx] = { ...this.state.projects[idx], ...project };
    } else {
      this.state.projects.push(project);
    }
    this.save();
    return this.state.projects;
  }

  removeProject(projectId: string): ProjectRecord[] {
    this.state.projects = this.state.projects.filter((p) => p.id !== projectId);
    this.save();
    return this.state.projects;
  }

  setWorktreeVisibility(worktreePath: string, visibility: WorktreeVisibility): void {
    this.state.worktreeVisibility[worktreePath.toLowerCase()] = visibility;
    this.save();
  }

  getWorktreeVisibility(worktreePath: string): WorktreeVisibility {
    return this.state.worktreeVisibility[worktreePath.toLowerCase()] ?? 'party';
  }

  setPreferredEditor(editor: 'code' | 'cursor'): void {
    this.state.preferredEditor = editor;
    this.save();
  }

  setOpenCodeSession(worktreeId: string, sessionID: string | null): void {
    if (sessionID) this.state.openCodeSessions[worktreeId] = sessionID;
    else delete this.state.openCodeSessions[worktreeId];
    this.save();
  }

  getAgentSession(
    agentType: CliAgentType,
    chatId: string,
    cwd?: string,
  ): PersistedAgentSession | null {
    const entry = this.state.agentSessions[agentSessionKey(agentType, chatId)];
    if (!entry) return null;
    if (cwd && entry.cwd.toLowerCase() !== cwd.toLowerCase()) return null;
    return entry;
  }

  setAgentSession(
    agentType: CliAgentType,
    chatId: string,
    sessionId: string,
    cwd: string,
  ): void {
    const key = agentSessionKey(agentType, chatId);
    const existing = this.state.agentSessions[key];
    if (
      existing &&
      existing.sessionId === sessionId &&
      existing.cwd.toLowerCase() === cwd.toLowerCase()
    ) {
      return;
    }
    this.state.agentSessions[key] = {
      agentType,
      sessionId,
      cwd,
      updatedAt: Date.now(),
    };
    this.save();
  }

  clearAgentSession(chatId: string, agentType?: CliAgentType): void {
    let changed = false;
    if (agentType) {
      const key = agentSessionKey(agentType, chatId);
      if (key in this.state.agentSessions) {
        delete this.state.agentSessions[key];
        changed = true;
      }
    } else {
      const suffix = `:${chatId}`;
      for (const key of Object.keys(this.state.agentSessions)) {
        if (key.endsWith(suffix)) {
          delete this.state.agentSessions[key];
          changed = true;
        }
      }
    }
    if (changed) this.save();
  }

  getMinimizeToTray(): boolean {
    return this.state.minimizeToTray;
  }

  setMinimizeToTray(enabled: boolean): boolean {
    this.state.minimizeToTray = Boolean(enabled);
    this.save();
    return this.state.minimizeToTray;
  }

  getPartyChatWindowBounds(): WindowBounds | undefined {
    const b = this.state.partyChatWindowBounds;
    if (
      b &&
      Number.isFinite(b.x) &&
      Number.isFinite(b.y) &&
      Number.isFinite(b.width) &&
      Number.isFinite(b.height) &&
      b.width >= 300 &&
      b.height >= 400
    ) {
      return b;
    }
    return undefined;
  }

  setPartyChatWindowBounds(bounds: WindowBounds): void {
    this.state.partyChatWindowBounds = {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    };
    this.save();
  }

  getStreamPopoutWindowBounds(): WindowBounds | undefined {
    const b = this.state.streamPopoutWindowBounds;
    if (
      b &&
      Number.isFinite(b.x) &&
      Number.isFinite(b.y) &&
      Number.isFinite(b.width) &&
      Number.isFinite(b.height) &&
      b.width >= 420 &&
      b.height >= 260
    ) {
      return { ...b };
    }
    return undefined;
  }

  setStreamPopoutWindowBounds(bounds: WindowBounds): void {
    this.state.streamPopoutWindowBounds = {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    };
    this.save();
  }

  setPartyConfig(patch: Partial<PartyPersistedConfig>): PartyPersistedConfig {
    this.state.party = { ...this.state.party, ...patch };
    this.save();
    return this.state.party;
  }

  getUiSetupMode(): UiSetupPreference {
    const raw = this.state.uiSetupMode;
    if (raw === 'ask' || raw === 'full' || raw === 'minimal' || raw === 'off') {
      return raw;
    }
    return 'ask';
  }

  setUiSetupMode(mode: UiSetupPreference): UiSetupPreference {
    const next: UiSetupPreference =
      mode === 'ask' || mode === 'full' || mode === 'minimal' || mode === 'off' ? mode : 'ask';
    this.state.uiSetupMode = next;
    this.save();
    return next;
  }

  getVoiceDictationRaw(): PersistedVoiceDictationConfig {
    const raw = this.state.voiceDictation;
    return {
      ...DEFAULT_VOICE_DICTATION,
      ...(raw ?? {}),
    };
  }

  getVoiceDictationSettings(): VoiceDictationSettings {
    const raw = this.getVoiceDictationRaw();
    return {
      provider: raw.provider === 'openai_compatible' ? 'openai_compatible' : 'tinyasr',
      tinyAsrLanguage:
        raw.tinyAsrLanguage === 'ru' ||
        raw.tinyAsrLanguage === 'en' ||
        raw.tinyAsrLanguage === 'uk'
          ? raw.tinyAsrLanguage
          : 'auto',
      autoSendAfterDictation: Boolean(raw.autoSendAfterDictation),
      autoMuteVoiceCall: raw.autoMuteVoiceCall !== false,
      cloudBaseUrl: raw.cloudBaseUrl || DEFAULT_VOICE_DICTATION.cloudBaseUrl,
      cloudModel: raw.cloudModel || DEFAULT_VOICE_DICTATION.cloudModel,
      cloudLanguage: raw.cloudLanguage || '',
      hasCloudApiKey: Boolean(raw.cloudApiKeyEncoded),
    };
  }

  updateVoiceDictationSettings(
    patch: VoiceDictationSettingsUpdate,
    encodeKey?: (plain: string) => string,
  ): VoiceDictationSettings {
    const cur = this.getVoiceDictationRaw();
    const next: PersistedVoiceDictationConfig = {
      ...cur,
      ...(patch.provider ? { provider: patch.provider } : {}),
      ...(patch.tinyAsrLanguage ? { tinyAsrLanguage: patch.tinyAsrLanguage } : {}),
      ...(typeof patch.autoSendAfterDictation === 'boolean'
        ? { autoSendAfterDictation: patch.autoSendAfterDictation }
        : {}),
      ...(typeof patch.autoMuteVoiceCall === 'boolean'
        ? { autoMuteVoiceCall: patch.autoMuteVoiceCall }
        : {}),
      ...(typeof patch.cloudBaseUrl === 'string'
        ? { cloudBaseUrl: patch.cloudBaseUrl.trim() || DEFAULT_VOICE_DICTATION.cloudBaseUrl }
        : {}),
      ...(typeof patch.cloudModel === 'string'
        ? { cloudModel: patch.cloudModel.trim() || DEFAULT_VOICE_DICTATION.cloudModel }
        : {}),
      ...(typeof patch.cloudLanguage === 'string'
        ? { cloudLanguage: patch.cloudLanguage.trim() }
        : {}),
    };
    if (patch.cloudApiKey === null || patch.cloudApiKey === '') {
      delete next.cloudApiKeyEncoded;
    } else if (typeof patch.cloudApiKey === 'string') {
      const trimmed = patch.cloudApiKey.trim();
      if (trimmed) {
        next.cloudApiKeyEncoded = encodeKey ? encodeKey(trimmed) : `plain:${trimmed}`;
      }
    }
    this.state.voiceDictation = next;
    this.save();
    return this.getVoiceDictationSettings();
  }

  getAutocompleteSettings(): AutocompleteSettings {
    const raw = this.state.autocomplete ?? {};
    const engine: AutocompleteEngine =
      raw.engine === 'external_localhost' ? 'external_localhost' : 'managed_llama';
    const modelId: AutocompleteModelId =
      raw.modelId === 'qwen3-0.6b' ||
      raw.modelId === 'lfm2.5-1.2b' ||
      raw.modelId === 'qwen3.5-2b' ||
      raw.modelId === 'qwen3.5-0.8b'
        ? raw.modelId
        : DEFAULT_AUTOCOMPLETE_SETTINGS.modelId;
    const idleUnloadMinutes: AutocompleteIdleTimeoutMinutes =
      raw.idleUnloadMinutes === 2 || raw.idleUnloadMinutes === 15
        ? raw.idleUnloadMinutes
        : DEFAULT_AUTOCOMPLETE_SETTINGS.idleUnloadMinutes;
    return {
      enabled: Boolean(raw.enabled),
      inlineEnabled: raw.inlineEnabled !== false,
      postResponseEnabled: raw.postResponseEnabled !== false,
      engine,
      modelId,
      idleUnloadMinutes,
      externalBaseUrl:
        typeof raw.externalBaseUrl === 'string' && raw.externalBaseUrl.trim()
          ? raw.externalBaseUrl.trim()
          : DEFAULT_AUTOCOMPLETE_SETTINGS.externalBaseUrl,
      externalModel:
        typeof raw.externalModel === 'string' && raw.externalModel.trim()
          ? raw.externalModel.trim()
          : DEFAULT_AUTOCOMPLETE_SETTINGS.externalModel,
    };
  }

  updateAutocompleteSettings(patch: AutocompleteSettingsUpdate): AutocompleteSettings {
    const cur = this.getAutocompleteSettings();
    const next: AutocompleteSettings = {
      ...cur,
      ...(typeof patch.enabled === 'boolean' ? { enabled: patch.enabled } : {}),
      ...(typeof patch.inlineEnabled === 'boolean'
        ? { inlineEnabled: patch.inlineEnabled }
        : {}),
      ...(typeof patch.postResponseEnabled === 'boolean'
        ? { postResponseEnabled: patch.postResponseEnabled }
        : {}),
      ...(patch.engine === 'managed_llama' || patch.engine === 'external_localhost'
        ? { engine: patch.engine }
        : {}),
      ...(patch.modelId === 'qwen3.5-0.8b' ||
      patch.modelId === 'qwen3-0.6b' ||
      patch.modelId === 'lfm2.5-1.2b' ||
      patch.modelId === 'qwen3.5-2b'
        ? { modelId: patch.modelId }
        : {}),
      ...(patch.idleUnloadMinutes === 2 ||
      patch.idleUnloadMinutes === 5 ||
      patch.idleUnloadMinutes === 15
        ? { idleUnloadMinutes: patch.idleUnloadMinutes }
        : {}),
      ...(typeof patch.externalBaseUrl === 'string'
        ? {
            externalBaseUrl:
              patch.externalBaseUrl.trim() || DEFAULT_AUTOCOMPLETE_SETTINGS.externalBaseUrl,
          }
        : {}),
      ...(typeof patch.externalModel === 'string'
        ? {
            externalModel:
              patch.externalModel.trim() || DEFAULT_AUTOCOMPLETE_SETTINGS.externalModel,
          }
        : {}),
    };
    this.state.autocomplete = next;
    this.save();
    return this.getAutocompleteSettings();
  }

  getGitHubWatcherTokenEncoded(): string | undefined {
    const raw = this.state.githubWatcher?.githubTokenEncoded;
    return typeof raw === 'string' && raw.length > 0 ? raw : undefined;
  }

  hasGitHubWatcherToken(): boolean {
    return Boolean(this.getGitHubWatcherTokenEncoded());
  }

  getGitHubWatcherSettings(): GitHubWatcherSettings {
    return normalizeGitHubWatcherSettings(
      this.state.githubWatcher ?? DEFAULT_GITHUB_WATCHER_SETTINGS,
    );
  }

  updateGitHubWatcherSettings(
    patch: GitHubWatcherSettingsUpdate,
    encodeKey?: (plain: string) => string,
  ): GitHubWatcherSettings {
    const current = this.getGitHubWatcherSettings();
    const { githubToken, ...restPatch } = patch;
    const merged = normalizeGitHubWatcherSettings({
      ...current,
      ...restPatch,
      ...(restPatch.difficultyRoutes
        ? {
            difficultyRoutes: {
              ...current.difficultyRoutes,
              ...restPatch.difficultyRoutes,
            },
          }
        : {}),
    });
    const next: PersistedGitHubWatcherConfig = {
      ...merged,
      ...(this.state.githubWatcher?.githubTokenEncoded
        ? { githubTokenEncoded: this.state.githubWatcher.githubTokenEncoded }
        : {}),
    };
    if (githubToken === null || githubToken === '') {
      delete next.githubTokenEncoded;
    } else if (typeof githubToken === 'string') {
      const trimmed = githubToken.trim();
      if (trimmed) {
        next.githubTokenEncoded = encodeKey ? encodeKey(trimmed) : `plain:${trimmed}`;
      }
    }
    this.state.githubWatcher = next;
    this.save();
    return this.getGitHubWatcherSettings();
  }

  getGitHubWatcherTasks(): GitHubWatcherTaskRecord[] {
    const raw = this.state.githubWatcherTasks;
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (t): t is GitHubWatcherTaskRecord =>
        Boolean(t) &&
        typeof t.id === 'string' &&
        typeof t.repoFullName === 'string' &&
        typeof t.issueNumber === 'number',
    );
  }

  setGitHubWatcherTasks(tasks: GitHubWatcherTaskRecord[]): void {
    this.state.githubWatcherTasks = tasks.slice(0, 50);
    this.save();
  }

  getWorkflowSettings(): WorkflowSettings {
    return normalizeWorkflowSettings(this.state.workflows ?? DEFAULT_WORKFLOW_SETTINGS);
  }

  updateWorkflowSettings(patch: WorkflowSettingsUpdate): WorkflowSettings {
    const current = this.getWorkflowSettings();
    const merged = normalizeWorkflowSettings({
      ...current,
      ...patch,
      ...(patch.enabledById
        ? {
            enabledById: {
              ...current.enabledById,
              ...patch.enabledById,
            },
          }
        : {}),
    });
    this.state.workflows = merged;
    this.save();
    return merged;
  }

  setWorkflowEnabled(workflowId: string, enabled: boolean): WorkflowSettings {
    return this.updateWorkflowSettings({
      enabledById: { [workflowId]: Boolean(enabled) },
    });
  }
}
