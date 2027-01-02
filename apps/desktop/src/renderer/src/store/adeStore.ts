import { create } from 'zustand';
import { evictPartyEmojiMedia } from '../services/partyEmojiCache';
import {
  applyThemeToDocument,
  loadSavedThemeId,
  type AppThemeId,
} from '../themes';
import { loadSidebarCards, saveSidebarCards } from '../utils/sidebarCards';
import {
  REMOTE_TERMINAL_BUFFER_LIMIT,
  SOUNDBOARD_SPACE_COOLDOWN_MS,
  SOUNDBOARD_USER_COOLDOWN_MS,
  type AgentBackgroundTask,
  type AgentEvent,
  type AgentNotificationPayload,
  type AgentNotificationTarget,
  type AgentStatus,
  type AgentTodoItem,
  type AgentType,
  type AgentUsageSummary,
  type AssignableSpaceRole,
  type AutocompleteSettings,
  type AutocompleteSettingsUpdate,
  type CanvasCursor,
  type CanvasPin,
  type CanvasStroke,
  type CodeGraphStatus,
  type DetectedAgent,
  type DiffFileSummary,
  type FileDiffDetail,
  type FileTreeEntry,
  type HelperStatus,
  type PartySessionSnapshot,
  type PartyWsServerMsg,
  type PredictionOutcomeKey,
  type PredictionPresetId,
  type ProjectRecord,
  type PromptAttachment,
  type PromptDelivery,
  type PromptImageAttachment,
  type PromptSuggestion,
  type QuestionOptionVote,
  type RelayRestart,
  type RemoteExecRequest,
  type RemoteTerminalSnapshot,
  type RemoteWorktree,
  type SessionKind,
  type SessionMode,
  type SharedPort,
  type SideComment,
  type SoundboardPlayEvent,
  type SoundboardSoundId,
  type StreamInfo,
  type TerminalChannel,
  type UiSetupPreference,
  type UnifiedSessionRecord,
  type StreamQuality,
  type VoiceParticipant,
  type WatcherActivity,
  type WorktreeInfo,
  type WorktreeReviewState,
  type WorktreeVisibility,
  buildFixPromptForFinding,
} from '@partyvibe/shared';
import {
  enqueuePromptItem,
  loadBusySendMode,
  MAX_PROMPT_QUEUE,
  removeQueuedPromptItem,
  saveBusySendMode,
  shiftNextLocalQueuedItem,
  updateQueuedItemDelivery,
  type BusySendMode,
  type QueuedPromptItem,
  type QueuePauseReason,
} from './chatQueue';
import { streamManager } from '../services/streamManager';
import { voiceManager, type PeerAudioSettings } from '../services/voiceManager';
import {
  playAgentDone,
  playAgentQuestion,
  playVoiceJoin,
  playVoiceLeave,
} from '../services/notificationSounds';
import {
  loadSoundboardSettings,
  playSoundboardSound,
  resolveAgentAutoSound,
  saveSoundboardSettings,
  shouldPlayIncomingSoundboard,
  type SoundboardSettings,
} from '../services/soundboard';
import { emitRemoteTerminalStreamEvent } from '../utils/remoteTerminal';
import {
  addAttentionChat,
  attentionChatKey,
  buildAgentDoneNotification,
  buildAgentQuestionNotification,
  clearAttentionChatsForWorktree,
  pruneAttentionChatsForWorktree,
  questionNotificationId,
  removeAttentionChat,
  shouldShowSystemNotification,
  type NotificationContext,
  type NotificationVisibility,
} from '../utils/agentNotifications';
import { diffVoiceRoster, voiceRosterIds } from '../utils/voiceRoster';
import { formatUiError, sanitizeUiErrorText } from '../utils/errors';
import type { ThreadTarget } from '../../../preload/collaboration';
import type { TuiActivity } from '../../../preload/tui';
import { remoteProjectKey, sameRun, sensitivePrompt, type LiveDraft, type ThreadRef } from './threads';
import {
  createDefaultWorktreePrefs,
  getActiveAgentForMode,
  getModelForAgent,
  loadPersistedWorktreePrefs,
  reconcileWorktreePrefsWithAgents,
  removeWorktreePrefs,
  resolveFallbackAgent,
  resolveTuiAgent,
  savePersistedWorktreePrefs,
  syncWorktreeAgentsFromChat,
  updateWorktreePrefs,
  type CenterMode,
  type EffortLevel,
  type RemoteCenterMode,
  type WorktreePrefs,
} from './worktreePrefs';

export type RightTab = 'diff' | 'files' | 'browser' | 'terminal' | 'stream';
export type SidebarSection = 'local' | 'party' | 'chat';
export type { CenterMode, EffortLevel, RemoteCenterMode, WorktreePrefs };
export type RestartPrompt = RelayRestart & { localVote?: boolean; sending?: boolean };

export interface AgentChatSession {
  id: string;
  threadId: string;
  privateChat?: boolean;
  sessionKind?: SessionKind;
  helperStatus?: HelperStatus | null;
  helperSummary?: string | null;
  workflowRunId?: string | null;
  workflowStepId?: string | null;
  worktreeId: string;
  title: string;
  agentType: AgentType;
  model?: string;
  effort?: EffortLevel;
  mode?: SessionMode;
  handoffGroupId?: string;
  parentSessionId?: string | null;
  handoffSourceMode?: SessionMode | null;
  handoffSourceTitle?: string | null;
  handoffAt?: number | null;
  createdAt: number;
  updatedAt: number;
}

function toUnifiedSessionRecord(session: AgentChatSession): UnifiedSessionRecord {
  return {
    id: session.id,
    worktreeId: session.worktreeId,
    mode: session.mode ?? 'chat',
    title: session.title || 'Новая сессия',
    agentType: session.agentType,
    ...(session.model !== undefined ? { model: session.model } : {}),
    ...(session.effort !== undefined ? { effort: session.effort } : {}),
    threadId: session.threadId,
    ...(session.privateChat ? { privateChat: true } : {}),
    ...(session.sessionKind ? { sessionKind: session.sessionKind } : {}),
    ...(session.helperStatus !== undefined ? { helperStatus: session.helperStatus } : {}),
    ...(session.helperSummary !== undefined ? { helperSummary: session.helperSummary } : {}),
    ...(session.workflowRunId !== undefined ? { workflowRunId: session.workflowRunId } : {}),
    ...(session.workflowStepId !== undefined ? { workflowStepId: session.workflowStepId } : {}),
    handoffGroupId: session.handoffGroupId ?? session.id,
    parentSessionId: session.parentSessionId ?? null,
    handoffSourceMode: session.handoffSourceMode ?? null,
    handoffSourceTitle: session.handoffSourceTitle ?? null,
    handoffAt: session.handoffAt ?? null,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  };
}

function fromUnifiedSessionRecord(rec: UnifiedSessionRecord): AgentChatSession {
  return {
    id: rec.id,
    threadId: rec.threadId,
    ...(rec.privateChat ? { privateChat: true } : {}),
    ...(rec.sessionKind ? { sessionKind: rec.sessionKind } : {}),
    ...(rec.helperStatus !== undefined ? { helperStatus: rec.helperStatus } : {}),
    ...(rec.helperSummary !== undefined ? { helperSummary: rec.helperSummary } : {}),
    ...(rec.workflowRunId !== undefined ? { workflowRunId: rec.workflowRunId } : {}),
    ...(rec.workflowStepId !== undefined ? { workflowStepId: rec.workflowStepId } : {}),
    worktreeId: rec.worktreeId,
    title: rec.title,
    agentType: rec.agentType,
    ...(rec.model !== undefined ? { model: rec.model } : {}),
    ...(rec.effort !== undefined ? { effort: rec.effort as EffortLevel } : {}),
    mode: rec.mode,
    handoffGroupId: rec.handoffGroupId,
    parentSessionId: rec.parentSessionId ?? null,
    handoffSourceMode: rec.handoffSourceMode ?? null,
    handoffSourceTitle: rec.handoffSourceTitle ?? null,
    handoffAt: rec.handoffAt ?? null,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
  };
}

const pendingSessionUpserts = new Set<string>();
const activeRunIdBySession = new Map<string, string>();

function persistSessionToBackend(session: AgentChatSession): void {
  pendingSessionUpserts.add(session.id);
  const promise = window.partyvibe.upsertSession?.(toUnifiedSessionRecord(session));
  if (promise === undefined) {
    pendingSessionUpserts.delete(session.id);
    return;
  }
  void promise
    .catch(() => {})
    .finally(() => {
      pendingSessionUpserts.delete(session.id);
    });
}

const SESSIONS_STORAGE_KEY = 'partyvibe:chatSessions:v1';
const PROJECT_LINKS = 'partyvibe:projectLinks:v1';

function loadProjectLinks(): Record<string, string> {
  try {
    const links = JSON.parse(localStorage.getItem(PROJECT_LINKS) ?? '{}');
    if (links && typeof links === 'object' && !Array.isArray(links)) return links;
  } catch { /* Start with no links when storage is unavailable. */ }
  return {};
}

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
    for (const sessions of Object.values(parsed.sessionsByWorktree ?? {})) {
      for (const session of sessions) session.threadId ??= crypto.randomUUID();
    }
    const rawEvents = parsed.chatEventsBySession ?? {};
    const unifiedEvents: Record<string, AgentEvent[]> = {};
    for (const [k, evs] of Object.entries(rawEvents)) {
      const normalizedKey = k.startsWith('opencode:') ? k.slice('opencode:'.length) : k;
      if (!unifiedEvents[normalizedKey] || unifiedEvents[normalizedKey]!.length < evs.length) {
        unifiedEvents[normalizedKey] = evs;
      }
    }
    return {
      sessionsByWorktree: parsed.sessionsByWorktree ?? {},
      activeSessionIdByWorktree: parsed.activeSessionIdByWorktree ?? {},
      chatEventsBySession: unifiedEvents,
    };
  } catch {
    return { sessionsByWorktree: {}, activeSessionIdByWorktree: {}, chatEventsBySession: {} };
  }
}

function savePersistedSessions(data: PersistedSessions): void {
  const buildPayload = (keepAttachments: boolean) => {
    const trimmedEvents: Record<string, AgentEvent[]> = {};
    for (const [sid, evs] of Object.entries(data.chatEventsBySession)) {
      // The OpenCode service owns its transcripts. Persist only the session index here.
      if (sid.startsWith('opencode:')) continue;
      const slice = evs.slice(-120);
      trimmedEvents[sid] = keepAttachments
        ? slice
        : slice.map((ev) =>
            ev.type === 'user_message' && ev.attachments
              ? { id: ev.id, ts: ev.ts, type: ev.type, text: ev.text }
              : ev,
          );
    }
    return JSON.stringify({
      sessionsByWorktree: data.sessionsByWorktree,
      activeSessionIdByWorktree: data.activeSessionIdByWorktree,
      chatEventsBySession: trimmedEvents,
    });
  };
  try {
    localStorage.setItem(SESSIONS_STORAGE_KEY, buildPayload(true));
  } catch {
    // Fallback without persisted image thumbnails if localStorage quota is tight.
    try {
      localStorage.setItem(SESSIONS_STORAGE_KEY, buildPayload(false));
    } catch {
      // ignore quota errors
    }
  }
}

export function chatKey(chatId: string, _agent?: AgentType): string {
  return chatId;
}

function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

function remoteEventIdentityKey(ev: AgentEvent): string {
  const scope = `${ev.thread?.id ?? ''}:${ev.runId ?? ''}`;
  if (ev.type === 'assistant_text' || ev.type === 'thinking') {
    return `${ev.type}:${scope}:${ev.messageId}`;
  }
  if (ev.type === 'tool_call') {
    return `tool_call:${scope}:${ev.callId}`;
  }
  if (ev.type === 'tool_result') {
    return `tool_result:${scope}:${ev.callId}`;
  }
  if (ev.type === 'status') {
    return `status:${scope}`;
  }
  return `${ev.type}:${scope}:${ev.id}`;
}

export function mergeRemoteHistoryEvents(
  existing: AgentEvent[],
  incoming: AgentEvent[],
  limit = 500,
): AgentEvent[] {
  if (existing.length === 0) return incoming.slice(-limit);
  if (incoming.length === 0) return existing.slice(-limit);
  const byKey = new Map<string, number>();
  const merged: AgentEvent[] = [];
  const upsert = (ev: AgentEvent, fromIncoming: boolean) => {
    const key = remoteEventIdentityKey(ev);
    const prevIdx = byKey.get(key);
    if (prevIdx === undefined) {
      byKey.set(key, merged.length);
      merged.push(ev);
      return;
    }
    const prev = merged[prevIdx]!;
    if (ev.type === 'assistant_text' && prev.type === 'assistant_text') {
      // Keep whichever version has more complete text (incoming server snapshot vs local stream).
      const preferIncoming =
        fromIncoming && (ev.delta.length >= prev.delta.length || (ev.done && !prev.done));
      merged[prevIdx] = preferIncoming ? ev : prev;
    } else if (ev.type === 'thinking' && prev.type === 'thinking') {
      merged[prevIdx] = fromIncoming && ev.delta.length >= prev.delta.length ? ev : prev;
    } else if (fromIncoming) {
      merged[prevIdx] = ev;
    }
  };
  for (const ev of existing) upsert(ev, false);
  for (const ev of incoming) upsert(ev, true);
  return merged.length > limit ? merged.slice(-limit) : merged;
}

export function mergeSideComments(
  existing: SideComment[],
  incoming: SideComment[],
): SideComment[] {
  if (existing.length === 0) return incoming;
  if (incoming.length === 0) return existing;
  const byId = new Map<string, SideComment>();
  for (const c of existing) byId.set(c.id, c);
  for (const c of incoming) byId.set(c.id, c);
  return [...byId.values()].sort((a, b) => a.createdAt - b.createdAt);
}

export function pickBestRemoteCenterMode(
  rwt: RemoteWorktree,
  opts?: { hasTuiTerminal?: boolean; hasPtyTerminal?: boolean },
): RemoteCenterMode {
  if (!rwt.isOnline || rwt.visibility !== 'party') return 'chat';
  const act = rwt.lastActivityByMode;
  const scores: Array<{ mode: RemoteCenterMode; ts: number }> = [];
  if (act?.chat) scores.push({ mode: 'chat', ts: act.chat });
  if (act?.tui) scores.push({ mode: 'tui', ts: act.tui });
  if (act?.pty) scores.push({ mode: 'pty', ts: act.pty });
  if (scores.length > 0) {
    scores.sort((a, b) => b.ts - a.ts);
    return scores[0]!.mode;
  }
  const hasChatThreads = Boolean(rwt.threads && rwt.threads.length > 0);
  if (!hasChatThreads) {
    if (opts?.hasTuiTerminal) return 'tui';
    if (opts?.hasPtyTerminal) return 'pty';
  }
  return 'chat';
}

function sessionAgent(session: AgentChatSession | undefined, agents: DetectedAgent[]) {
  if (!session || session.title === 'Новая сессия') return;
  return agents.find((agent) => agent.available && agent.type === session.agentType)?.type;
}

const initialPersistedSessions = loadPersistedSessions();
const initialPersistedWorktreePrefs = loadPersistedWorktreePrefs();

function isActiveAgentStatus(status: AgentStatus | undefined): boolean {
  return status === 'thinking' || status === 'tool_running';
}

function aggregateWorktreeAgentStatus(
  sessions: AgentChatSession[] | undefined,
  statusBySession: Record<string, AgentStatus>,
  fallback: AgentStatus = 'idle',
): AgentStatus {
  if (!sessions || sessions.length === 0) return fallback;
  let hasWaiting = false;
  let hasError = false;
  let anyKnown = false;
  for (const sess of sessions) {
    const st = statusBySession[sess.id];
    if (!st) continue;
    anyKnown = true;
    if (st === 'tool_running') return 'tool_running';
    if (st === 'thinking') return 'thinking';
    if (st === 'waiting_input') hasWaiting = true;
    else if (st === 'error') hasError = true;
  }
  if (hasWaiting) return 'waiting_input';
  if (hasError) return 'error';
  return anyKnown ? 'idle' : fallback;
}

function firstRunningSessionIdForWorktree(
  sessions: AgentChatSession[] | undefined,
  statusBySession: Record<string, AgentStatus>,
): string | undefined {
  if (!sessions) return undefined;
  for (const sess of sessions) {
    if (isActiveAgentStatus(statusBySession[sess.id])) return sess.id;
  }
  return undefined;
}

function deriveActiveWorktreeView(
  prefs: WorktreePrefs,
  defaultOpenCodeModel: string,
  session?: AgentChatSession | null,
): Pick<AdeState, 'centerMode' | 'selectedAgent' | 'selectedModel' | 'selectedEffort'> {
  if (session) {
    const centerMode: CenterMode = session.mode ?? prefs.centerMode ?? 'chat';
    const selectedAgent = session.agentType;
    const selectedModel =
      session.model !== undefined
        ? session.model
        : getModelForAgent(prefs, selectedAgent, defaultOpenCodeModel);
    const selectedEffort = session.effort ?? prefs.effort;
    return {
      centerMode,
      selectedAgent,
      selectedModel,
      selectedEffort,
    };
  }
  const selectedAgent = getActiveAgentForMode(prefs);
  return {
    centerMode: prefs.centerMode,
    selectedAgent,
    selectedModel: getModelForAgent(prefs, selectedAgent, defaultOpenCodeModel),
    selectedEffort: prefs.effort,
  };
}

export interface ConfirmDialogRequest {
  title: string;
  description?: string;
  path?: string;
  warning?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'default';
}

export interface ConfirmDialogState extends ConfirmDialogRequest {
  resolve: (confirmed: boolean) => void;
}

interface AdeState {
  projects: ProjectRecord[];
  projectLinks: Record<string, string>;
  linkProject: (wt: RemoteWorktree, localProjectId: string) => void;
  worktreesByProject: Record<string, WorktreeInfo[]>;
  activeWorktree: WorktreeInfo | null;
  activeRemoteWorktree: RemoteWorktree | null;
  agents: DetectedAgent[];
  agentUsage: AgentUsageSummary[];
  worktreePrefsById: Record<string, WorktreePrefs>;
  defaultAgent: AgentType;
  defaultOpenCodeModel: string;
  selectedAgent: AgentType;
  selectedModel: string;
  selectedEffort: EffortLevel;
  centerMode: CenterMode;
  remoteCenterMode: RemoteCenterMode;
  rightTab: RightTab;
  uiSetupMode: UiSetupPreference;
  uiSetupModalProject: ProjectRecord | null;
  autocompleteSettings: AutocompleteSettings | null;
  sidebarSection: SidebarSection;
  partyChatPoppedOut: boolean;
  partyChatUnread: number;
  partyChatOpenRequestId: number;

  chatEventsByWorktree: Record<string, AgentEvent[]>;
  draftsByWorktree: Record<string, LiveDraft>;
  audienceVersion: number;
  remoteThreadId: string | null;
  pinnedThread: ThreadRef | null;
  pinThread: (target: ThreadRef | null) => void;
  sessionsByWorktree: Record<string, AgentChatSession[]>;
  activeSessionIdByWorktree: Record<string, string>;
  attentionChatKeys: string[];
  chatEventsBySession: Record<string, AgentEvent[]>;
  agentStatusByWorktree: Record<string, AgentStatus>;
  agentStatusBySession: Record<string, AgentStatus>;
  runningChatByWorktree: Record<string, string | undefined>;
  tuiActivity: TuiActivity;
  busySendMode: BusySendMode;
  vscodeDiffTree: boolean;
  sidebarCards: boolean;
  themeId: AppThemeId;
  promptQueueByChat: Record<string, QueuedPromptItem[]>;
  queuePausedByChat: Record<string, QueuePauseReason | undefined>;
  pendingQuestionsByChat: Record<string, Array<Extract<AgentEvent, { type: 'question' }>>>;
  todosByChat: Record<string, AgentTodoItem[]>;
  backgroundTasksByChat: Record<string, AgentBackgroundTask[]>;
  sideCommentsByWorktree: Record<string, SideComment[]>;
  reviewByWorktree: Record<string, WorktreeReviewState>;
  canvasStrokesByWorktree: Record<string, CanvasStroke[]>;
  canvasCursorsByWorktree: Record<string, CanvasCursor[]>;
  canvasPinsByWorktree: Record<string, CanvasPin[]>;
  sharedPortsByLocalId: Record<string, SharedPort[]>;
  pendingExecRequests: RemoteExecRequest[];
  remoteExecOutputByWorktree: Record<string, string>;
  remoteTerminalByWorktree: Record<string, RemoteTerminalSnapshot>;
  remoteTuiTerminalByWorktree: Record<string, RemoteTerminalSnapshot>;
  remoteUnreadModesByWorktree: Record<string, Partial<Record<RemoteCenterMode, boolean>>>;
  codeGraphByProjectRoot: Record<string, CodeGraphStatus>;

  party: PartySessionSnapshot | null;
  relayRestart: RestartPrompt | null;
  voiceSpaceId: string | null;
  voiceMuted: boolean;
  voiceServerMuted: boolean;
  voiceDeafened: boolean;
  voicePeersBySpace: Record<string, VoiceParticipant[]>;
  voiceSpeakingUserIds: string[];
  voicePeerAudio: Record<string, PeerAudioSettings>;

  // v0.5 Window Stream state
  broadcastingWorktreeId: string | null;
  broadcastingInfo: StreamInfo | null;
  watchingStreamWorktreeId: string | null;
  watchingStreamTitle: string | null;
  remoteVideoStream: MediaStream | null;
  streamPiPMode: boolean;
  streamVolume: number;
  streamMuted: boolean;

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
  confirmDialog: ConfirmDialogState | null;

  setToast: (msg: string | null) => void;
  requestConfirm: (req: ConfirmDialogRequest) => Promise<boolean>;
  resolveConfirmDialog: (confirmed: boolean) => void;
  setCenterMode: (mode: CenterMode, worktreeId?: string) => void;
  setRemoteCenterMode: (mode: RemoteCenterMode) => void;
  setRightTab: (tab: RightTab) => void;
  setUiSetupMode: (mode: UiSetupPreference) => Promise<void>;
  loadAutocompleteSettings: () => Promise<AutocompleteSettings>;
  updateAutocompleteSettings: (patch: AutocompleteSettingsUpdate) => Promise<AutocompleteSettings>;
  openUiSetupModal: (project: ProjectRecord) => void;
  closeUiSetupModal: () => void;
  setSidebarSection: (section: SidebarSection) => void;
  setPartyChatPoppedOut: (open: boolean) => void;
  openPartyChat: () => void;
  setSelectedAgent: (agent: AgentType) => void;
  setWorktreeTuiAgent: (worktreeId: string, agent: AgentType) => void;
  setSelectedModel: (model: string) => void;
  setSelectedEffort: (effort: EffortLevel) => void;
  setBusySendMode: (mode: BusySendMode) => void;
  setVscodeDiffTree: (enabled: boolean) => void;
  setSidebarCards: (enabled: boolean) => void;
  setThemeId: (themeId: AppThemeId) => void;
  setVoiceSpeakingUserIds: (ids: string[]) => void;
  setCodeGraphStatus: (projectRoot: string, status: CodeGraphStatus) => void;
  setPartySnapshot: (snapshot: PartySessionSnapshot) => void;
  handlePartyEvent: (msg: PartyWsServerMsg) => void;

  loadInitial: () => Promise<void>;
  refreshAgents: () => Promise<void>;
  refreshAgentUsage: () => Promise<void>;
  addProject: () => Promise<void>;
  createNewProject: (name: string) => Promise<void>;
  removeProject: (projectId: string) => Promise<void>;
  syncProjectCodeGraph: (projectRoot: string) => Promise<void>;
  refreshWorktrees: (projectId: string) => Promise<WorktreeInfo[]>;
  createWorktree: (projectId: string, name: string) => Promise<void>;
  removeWorktree: (projectId: string, worktreePath: string) => Promise<void>;
  stopWorktreeProcesses: (projectId: string, worktreePath: string, worktreeId?: string) => Promise<void>;
  handleModeTurnComplete: (payload: {
    worktreeId: string;
    chatId: string;
    mode: 'tui' | 'pty';
    state: 'idle' | 'error';
    eventId: string;
    detail?: string;
  }) => void;
  setWorktreeVisibility: (wt: WorktreeInfo, visibility: WorktreeVisibility) => Promise<void>;
  selectWorktree: (
    wt: WorktreeInfo | null,
    chat?: 'new' | { id: string } | { newMode: SessionMode },
  ) => Promise<void>;
  createChatSession: (wt: WorktreeInfo, mode?: SessionMode) => Promise<void>;
  handoffActiveSession: (targetMode: SessionMode, opts?: { forceNew?: boolean }) => Promise<void>;
  ptyRuntimeIdBySession: Record<string, string>;
  setPtyRuntimeId: (sessionId: string, runtimeId: string | null) => void;
  applySessionsChanged: (payload: {
    worktreeId: string;
    sessions: UnifiedSessionRecord[];
    activeSessionId?: string;
  }) => void;
  applySessionHandoff: (result: {
    session: UnifiedSessionRecord;
    events: AgentEvent[];
    reused: boolean;
    switchedInPlace: boolean;
  }) => void;
  attachOpenCodeChat: (wt: WorktreeInfo, chatId: string, title: string) => void;
  setChatPrivate: (wt: WorktreeInfo, chatId: string, value: boolean) => void;
  selectChatSession: (wt: WorktreeInfo, sessionId: string) => Promise<void>;
  deleteChatSession: (worktreeId: string, sessionId: string) => void;
  selectRemoteWorktree: (rwt: RemoteWorktree, threadId?: string) => Promise<void>;

  partyLogin: (serverUrl: string, username: string, password?: string) => Promise<void>;
  partyUpdateProfile: (patch: {
    username?: string;
    statusText?: string;
    avatarColor?: string;
    password?: string;
    avatarDataUrl?: string | null;
    anonymousMode?: boolean;
    regenerateAnonymousName?: boolean;
  }) => Promise<void>;
  partyLogout: () => Promise<void>;
  partyVoteRestart: (requestId: string, agree: boolean) => Promise<void>;
  partySetActiveSpace: (spaceId: string) => Promise<void>;
  partySendFriendRequest: (handle: string) => Promise<void>;
  partyRespondFriendRequest: (requestId: string, action: 'accept' | 'decline') => Promise<void>;
  partyCreateSpace: (name: string) => Promise<void>;
  partyJoinSpace: (inviteCode: string) => Promise<void>;
  partyInviteFriend: (spaceId: string, friendUserId: string) => Promise<void>;
  partyDeleteSpace: (spaceId: string) => Promise<void>;
  partyLeaveSpace: (spaceId: string) => Promise<void>;
  partySendChat: (text: string) => Promise<void>;
  dismissedPredictionId: string | null;
  dismissPredictionPill: (predictionId: string) => void;
  partyCreatePrediction: (opts: {
    preset: PredictionPresetId;
    question: string;
    optionA: string;
    optionB: string;
    targetWorktreeId?: string;
    lockSeconds?: number;
  }) => Promise<void>;
  partyBetPrediction: (
    predictionId: string,
    outcome: PredictionOutcomeKey,
    amount: number,
  ) => Promise<void>;
  partyLockPrediction: (predictionId: string) => Promise<void>;
  partyResolvePrediction: (
    predictionId: string,
    winningOutcome: PredictionOutcomeKey,
  ) => Promise<void>;
  partyCancelPrediction: (predictionId: string) => Promise<void>;
  bingoOpen: boolean;
  setBingoOpen: (open: boolean) => void;
  challengeWheelOpen: boolean;
  setChallengeWheelOpen: (open: boolean) => void;
  soundboardOpen: boolean;
  setSoundboardOpen: (open: boolean) => void;
  pendingComposerInsert: { id: number; text: string } | null;
  insertIntoComposer: (text: string) => void;
  clearComposerInsert: () => void;
  workflowsModalOpen: boolean;
  workflowsModalInitialRunId: string | null;
  openWorkflowsModal: (runId?: string) => void;
  closeWorkflowsModal: () => void;
  soundboardSettings: SoundboardSettings;
  soundboardLastEvent: SoundboardPlayEvent | null;
  soundboardCooldownUntil: number;
  soundboardSpaceCooldownUntil: number;
  updateSoundboardSettings: (patch: Partial<SoundboardSettings>) => void;
  partyPlaySoundboard: (soundId: SoundboardSoundId) => void;
  partyBingoNew: () => Promise<void>;
  partyBingoToggle: (cardId: string, cellIndex: number) => Promise<void>;
  partyBingoEdit: (cardId: string, cellIndex: number, text: string) => Promise<void>;
  promptSuggestionsByWorktree: Record<string, PromptSuggestion[]>;
  suggestionsPausedByWorktree: Record<string, boolean>;
  questionVotesByKey: Record<string, QuestionOptionVote[]>;
  toggleSuggestionsPaused: (worktreeId: string) => Promise<void>;
  partySuggestPrompt: (worktreeId: string, text: string) => Promise<void>;
  partyDismissPromptSuggestion: (worktreeId: string, suggestionId: string) => Promise<void>;
  partyVoteQuestionOption: (opts: {
    worktreeId: string;
    requestId: string;
    fieldKey: string;
    optionValue: string;
    multiple?: boolean;
  }) => Promise<void>;
  partyChallengeOptIn: (worktreeId: string, enabled: boolean) => Promise<void>;
  partyChallengeSpin: (worktreeId: string) => Promise<void>;
  partyChallengeRespond: (
    worktreeId: string,
    challengeId: string,
    action: 'accept' | 'skip' | 'complete',
  ) => Promise<void>;
  partyChallengeAddItem: (text: string) => Promise<void>;
  partyChallengeRemoveItem: (itemId: string) => Promise<void>;
  partySendSideComment: (
    anchorType: 'message' | 'diff_line',
    anchorId: string,
    text: string,
    emoji?: string,
  ) => Promise<boolean>;
  setReviewState: (state: WorktreeReviewState) => void;
  startWorktreeReview: (opts?: {
    agentType?: AgentType;
    model?: string;
    effort?: EffortLevel;
  }) => Promise<void>;
  cancelWorktreeReview: () => Promise<void>;
  toggleReviewFindingResolved: (findingId: string) => Promise<void>;
  fixReviewFinding: (finding: {
    file: string;
    line?: number;
    severity: 'error' | 'warning' | 'info';
    message: string;
    suggestion?: string;
  }) => Promise<void>;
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
  leaveVoice: (options?: { silent?: boolean }) => void;
  openNotificationTarget: (target: AgentNotificationTarget) => Promise<void>;
  toggleVoiceMute: () => void;
  toggleVoiceDeafen: () => void;
  voiceServerMute: (spaceId: string, targetUserId: string, muted: boolean) => void;
  voiceKick: (spaceId: string, targetUserId: string) => void;
  setSpaceRole: (spaceId: string, targetUserId: string, role: AssignableSpaceRole) => void;
  kickFromSpace: (spaceId: string, targetUserId: string) => void;
  setVoicePeerVolume: (userId: string, volume: number) => void;
  setVoicePeerLocalMuted: (userId: string, muted: boolean) => void;
  toggleVoicePeerLocalMute: (userId: string) => void;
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
  setStreamVolume: (volume: number) => void;
  setStreamMuted: (muted: boolean) => void;
  toggleStreamMute: () => void;
  updateWatcherActivity: (activity: WatcherActivity) => void;

  refreshDiffAndFiles: () => Promise<void>;
  selectDiffFile: (file: DiffFileSummary | null) => Promise<void>;
  openFile: (relPath: string) => Promise<void>;
  setOpenFileContent: (content: string) => void;
  saveOpenFile: () => Promise<void>;

  pushAgentEvent: (worktreeId: string, event: AgentEvent, chatId?: string, source?: AgentType) => void;
  sendPrompt: (
    prompt: string,
    privateTurn?: boolean,
    attachments?: PromptAttachment[],
    deliveryOverride?: PromptDelivery,
  ) => Promise<void>;
  stopAgent: () => Promise<void>;
  removeQueuedPrompt: (chatId: string, itemId: string) => Promise<QueuedPromptItem | null>;
  promoteQueuedPromptToSteer: (chatId: string, itemId: string) => Promise<void>;
  resumePromptQueue: (chatId: string) => Promise<void>;
  clearPromptQueue: (chatId: string) => Promise<void>;
  drainPromptQueue: (chatId: string, resumed?: boolean) => Promise<void>;
  handleOpenCodeInbox: (
    chatId: string,
    update:
      | { type: 'enqueued'; inboxId: string; delivery: PromptDelivery; text: string }
      | { type: 'delivered'; inboxId: string }
      | { type: 'cancelled'; inboxId: string }
      | { type: 'delivery_changed'; inboxId: string; delivery: PromptDelivery },
  ) => void;
  replyAgentQuestion: (opts: {
    chatId: string;
    requestId: string;
    kind: 'question' | 'permission';
    decision?: 'once' | 'always' | 'reject';
    answer?: Record<string, string | number | boolean | string[]>;
    answerSummary?: string;
    replyText?: string;
    cancelled?: boolean;
    message?: string;
  }) => Promise<void>;
  loadPendingOpenCodeQuestions: (chatId: string, cwd: string) => Promise<void>;
}

export function currentThreadTarget(state: AdeState): ThreadTarget | undefined {
  const { activeWorktree: wt, party } = state;
  const chatAgent = wt
    ? (state.worktreePrefsById[wt.id]?.chatAgent ?? state.selectedAgent)
    : state.selectedAgent;
  if (state.relayRestart?.phase === 'approved' || state.relayRestart?.localVote !== undefined) return;
  if (wt?.visibility !== 'party' || !party?.connected || !party.user || chatAgent === 'pty') return;
  const space = party.spaces.find((item) => item.id === party.activeSpaceId);
  const remote = space?.worktrees.find((item) => item.ownerId === party.user!.id && item.localId === wt.id);
  if (!space || !remote?.isOnline || remote.visibility !== 'party') return;
  const session = state.sessionsByWorktree[wt.id]?.find((item) => item.id === state.activeSessionIdByWorktree[wt.id]);
  if (!session?.threadId || session.privateChat) return;
  return {
    ownerId: party.user.id, serverUrl: party.serverUrl, spaceId: space.id, worktreeId: remote.id,
    thread: { id: `${chatAgent}_${session.threadId}`, agentType: chatAgent },
  };
}

const AUDIENCE_CHANGED = 'Аудитория изменилась. Вернись в исходный чат и нажми «Продолжить» или отправь сообщение заново.';

function audienceMatches(state: AdeState, audience: QueuedPromptItem['audience'], resumed = false): boolean {
  if (!audience) return true;
  // Reconnecting or revoking sharing requires an explicit resume, even back
  // in the same room. Resume never authorizes a different thread or audience.
  return (resumed || state.audienceVersion === audience.version) &&
    JSON.stringify(currentThreadTarget(state)) === JSON.stringify(audience.target);
}

// A stopped CLI process doesn't emit idle. If a steer is held instead of
// replacing it, leave the chat ready for a manual retry.
function stoppedAgentState(state: AdeState, worktreeId: string, chatId: string | undefined): Partial<AdeState> {
  const sessions = state.sessionsByWorktree[worktreeId] ?? [];
  const nextStatusBySession = chatId
    ? { ...state.agentStatusBySession, [chatId]: 'idle' as AgentStatus }
    : state.agentStatusBySession;
  const nextWorktreeStatus = aggregateWorktreeAgentStatus(
    sessions,
    nextStatusBySession,
    'idle',
  );
  const nextRunningChat = firstRunningSessionIdForWorktree(sessions, nextStatusBySession);
  return {
    agentStatusBySession: nextStatusBySession,
    runningChatByWorktree: { ...state.runningChatByWorktree, [worktreeId]: nextRunningChat },
    agentStatusByWorktree: { ...state.agentStatusByWorktree, [worktreeId]: nextWorktreeStatus },
    ...(chatId && state.promptQueueByChat[chatId]?.length
      ? { queuePausedByChat: { ...state.queuePausedByChat, [chatId]: 'stopped' } }
      : {}),
  };
}

async function confirmAction(
  message: string,
  detail?: string,
  confirmLabel?: string,
  variant: 'danger' | 'default' = 'danger',
): Promise<boolean> {
  return useAdeStore.getState().requestConfirm({
    title: message,
    description: detail,
    confirmLabel,
    variant,
  });
}

async function canDiscardFile(state: AdeState): Promise<boolean> {
  if (!state.openFileDirty) return true;
  return confirmAction(`Отменить изменения в ${state.openFilePath}?`, undefined, 'Отменить изменения');
}

function extractConversationTurns(events: AgentEvent[]): Array<{ role: 'user' | 'assistant'; text: string }> {
  const turns: Array<{ role: 'user' | 'assistant'; text: string }> = [];
  let currentAssistantMsgId: string | null = null;
  for (const ev of events) {
    if (ev.type === 'user_message' && ev.text.trim()) {
      currentAssistantMsgId = null;
      turns.push({ role: 'user', text: ev.text.trim() });
    } else if (ev.type === 'assistant_text' && ev.delta) {
      const last = turns[turns.length - 1];
      if (last && last.role === 'assistant' && currentAssistantMsgId === ev.messageId) {
        last.text += ev.delta;
      } else {
        currentAssistantMsgId = ev.messageId;
        turns.push({ role: 'assistant', text: ev.delta });
      }
    }
  }
  return turns
    .map((t) => ({ role: t.role, text: t.text.trim() }))
    .filter((t) => t.text.length > 0)
    .slice(-12);
}

let fileRequest = 0;
let diffRequest = 0;
const VSCODE_DIFF_STORAGE_KEY = 'partyvibe:diffAsVscode:v1';

function loadVscodeDiffTree(): boolean {
  try {
    return localStorage.getItem(VSCODE_DIFF_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

let refreshRequest = 0;
let voiceRequest = 0;
let streamRequest = 0;
const draftExpiry = new Map<string, ReturnType<typeof setTimeout>>();
const stoppedAgentRuns = new Set<string>();
const notifiedQuestionRuns = new Set<string>();
const voiceRosterBaseline = new Map<string, Set<string>>();

function runNotificationKey(worktreeId: string, chatId: string | undefined): string {
  return `${worktreeId}:${chatId ?? ''}`;
}

function markUserStoppedAgent(worktreeId: string, chatId: string | undefined): void {
  if (chatId) stoppedAgentRuns.add(runNotificationKey(worktreeId, chatId));
}

function notificationContext(state: AdeState): NotificationContext {
  return {
    projects: state.projects,
    worktreesByProject: state.worktreesByProject,
    sessionsByWorktree: state.sessionsByWorktree,
  };
}

function notificationVisibility(state: AdeState): NotificationVisibility {
  const windowFocused =
    typeof document !== 'undefined' && typeof document.hasFocus === 'function'
      ? document.hasFocus()
      : false;
  const activeWorktree = state.activeWorktree;
  return {
    windowFocused,
    activeWorktreeId: activeWorktree?.id ?? null,
    activeChatId: activeWorktree
      ? state.activeSessionIdByWorktree[activeWorktree.id] ?? null
      : null,
    centerMode: state.centerMode,
  };
}

function showSystemNotification(payload: AgentNotificationPayload): void {
  const api = typeof window !== 'undefined' ? window.partyvibe : undefined;
  if (!api || typeof api.showNotification !== 'function') return;
  void Promise.resolve(api.showNotification(payload)).catch(() => {});
}

function closeSystemNotification(id: string): void {
  const api = typeof window !== 'undefined' ? window.partyvibe : undefined;
  if (!api || typeof api.closeNotification !== 'function') return;
  void Promise.resolve(api.closeNotification(id)).catch(() => {});
}

function setAttentionIndicatorInMain(active: boolean): void {
  const api = typeof window !== 'undefined' ? window.partyvibe : undefined;
  if (!api || typeof api.setAttentionIndicator !== 'function') return;
  void Promise.resolve(api.setAttentionIndicator(active)).catch(() => {});
}

function cancelDraftExpiry(id: string) {
  clearTimeout(draftExpiry.get(id));
  draftExpiry.delete(id);
}

let usagePollInFlight = false;

export const useAdeStore = create<AdeState>((set, get) => ({
  projects: [],
  projectLinks: loadProjectLinks(),
  linkProject: (wt, projectId) => {
    const { party, projectLinks, projects } = get();
    if (!party?.user || !wt.projectKey || wt.spaceId !== party.activeSpaceId) return;
    if (projectId && !projects.some((project) => project.id === projectId)) return;
    const key = remoteProjectKey(party, wt);
    const next = projectId ? { ...projectLinks, [key]: projectId } : withoutKey(projectLinks, key);
    set({ projectLinks: next });
    try {
      localStorage.setItem(PROJECT_LINKS, JSON.stringify(next));
    } catch { get().setToast('Связь проектов сохранена только до перезапуска'); }
  },
  worktreesByProject: {},
  activeWorktree: null,
  activeRemoteWorktree: null,
  agents: [],
  agentUsage: [],
  worktreePrefsById: initialPersistedWorktreePrefs.byWorktree,
  defaultAgent: initialPersistedWorktreePrefs.lastAgent ?? 'agy',
  defaultOpenCodeModel: initialPersistedWorktreePrefs.lastOpenCodeModel ?? '',
  selectedAgent: initialPersistedWorktreePrefs.lastAgent ?? 'agy',
  selectedModel:
    (initialPersistedWorktreePrefs.lastAgent ?? 'agy') === 'opencode'
      ? (initialPersistedWorktreePrefs.lastOpenCodeModel ?? '')
      : '',
  selectedEffort: 'medium',
  centerMode: 'chat',
  remoteCenterMode: 'chat',
  rightTab: 'diff',
  uiSetupMode: 'ask',
  uiSetupModalProject: null,
  autocompleteSettings: null,
  sidebarSection: 'local',
  partyChatPoppedOut: false,
  partyChatUnread: 0,
  partyChatOpenRequestId: 0,

  chatEventsByWorktree: {},
  draftsByWorktree: {},
  audienceVersion: 0,
  remoteThreadId: null,
  pinnedThread: null,
  pinThread: (target) => {
    set({ pinnedThread: target });
    if (target) {
      get().openPartyChat();
    }
  },
  sessionsByWorktree: initialPersistedSessions.sessionsByWorktree,
  activeSessionIdByWorktree: initialPersistedSessions.activeSessionIdByWorktree,
  attentionChatKeys: [],
  chatEventsBySession: initialPersistedSessions.chatEventsBySession,
  agentStatusByWorktree: {},
  agentStatusBySession: {},
  runningChatByWorktree: {},
  tuiActivity: { busy: false, dirtyWorktrees: [] },
  busySendMode: loadBusySendMode(),
  vscodeDiffTree: loadVscodeDiffTree(),
  sidebarCards: loadSidebarCards(),
  themeId: loadSavedThemeId(),
  promptQueueByChat: {},
  queuePausedByChat: {},
  pendingQuestionsByChat: {},
  todosByChat: {},
  backgroundTasksByChat: {},
  sideCommentsByWorktree: {},
  reviewByWorktree: {},
  canvasStrokesByWorktree: {},
  canvasCursorsByWorktree: {},
  canvasPinsByWorktree: {},
  sharedPortsByLocalId: {},
  pendingExecRequests: [],
  remoteExecOutputByWorktree: {},
  remoteTerminalByWorktree: {},
  remoteTuiTerminalByWorktree: {},
  remoteUnreadModesByWorktree: {},
  codeGraphByProjectRoot: {},

  party: null,
  relayRestart: null,
  voiceSpaceId: null,
  voiceMuted: false,
  voiceServerMuted: false,
  voiceDeafened: false,
  voicePeersBySpace: {},
  voiceSpeakingUserIds: [],
  voicePeerAudio: voiceManager.getAllPeerAudio(),

  broadcastingWorktreeId: null,
  broadcastingInfo: null,
  watchingStreamWorktreeId: null,
  watchingStreamTitle: null,
  remoteVideoStream: null,
  streamPiPMode: false,
  streamVolume: streamManager.getAudioSettings().volume,
  streamMuted: streamManager.getAudioSettings().muted,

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
  confirmDialog: null,
  ptyRuntimeIdBySession: {},

  setPtyRuntimeId: (sessionId, runtimeId) => {
    set((s) => {
      if (!runtimeId) {
        if (!(sessionId in s.ptyRuntimeIdBySession)) return s;
        const next = { ...s.ptyRuntimeIdBySession };
        delete next[sessionId];
        return { ptyRuntimeIdBySession: next };
      }
      if (s.ptyRuntimeIdBySession[sessionId] === runtimeId) return s;
      return { ptyRuntimeIdBySession: { ...s.ptyRuntimeIdBySession, [sessionId]: runtimeId } };
    });
  },

  applySessionsChanged: ({ worktreeId, sessions, activeSessionId }) => {
    if (!worktreeId) return;
    const mapped = sessions.map(fromUnifiedSessionRecord);
    let attentionCleared = false;
    set((s) => {
      const existing = s.sessionsByWorktree[worktreeId] ?? [];
      const mappedIds = new Set(mapped.map((item) => item.id));
      // Preserve locally-created sessions whose upsertSession IPC is still in flight
      // so a concurrent sessions:changed broadcast never wipes them.
      const preservedPending = existing.filter(
        (item) => !mappedIds.has(item.id) && pendingSessionUpserts.has(item.id),
      );
      const mergedList = [...preservedPending, ...mapped];
      const nextSessionsByWorktree = { ...s.sessionsByWorktree, [worktreeId]: mergedList };
      const currentActive = s.activeSessionIdByWorktree[worktreeId];
      const nextActiveId =
        activeSessionId && mergedList.some((item) => item.id === activeSessionId)
          ? activeSessionId
          : currentActive && mergedList.some((item) => item.id === currentActive)
            ? currentActive
            : mergedList[0]?.id ?? '';
      const nextActiveByWorktree = {
        ...s.activeSessionIdByWorktree,
        ...(nextActiveId ? { [worktreeId]: nextActiveId } : {}),
      };
      savePersistedSessions({
        sessionsByWorktree: nextSessionsByWorktree,
        activeSessionIdByWorktree: nextActiveByWorktree,
        chatEventsBySession: s.chatEventsBySession,
      });
      const nextAttentionChatKeys = pruneAttentionChatsForWorktree(
        s.attentionChatKeys,
        worktreeId,
        mergedList.map((item) => item.id),
      );
      if (s.attentionChatKeys.length > 0 && nextAttentionChatKeys.length === 0) {
        attentionCleared = true;
      }
      return {
        sessionsByWorktree: nextSessionsByWorktree,
        activeSessionIdByWorktree: nextActiveByWorktree,
        attentionChatKeys: nextAttentionChatKeys,
      };
    });
    if (attentionCleared) setAttentionIndicatorInMain(false);
  },

  applySessionHandoff: (result) => {
    const nextSession = fromUnifiedSessionRecord(result.session);
    const wtId = nextSession.worktreeId;
    const state = get();
    const existingList = state.sessionsByWorktree[wtId] ?? [];
    const filtered = existingList.filter((item) => item.id !== nextSession.id);
    const nextList = [nextSession, ...filtered];
    const nextSessionsByWorktree = { ...state.sessionsByWorktree, [wtId]: nextList };
    const nextActiveByWorktree = { ...state.activeSessionIdByWorktree, [wtId]: nextSession.id };
    const nextEventsBySession = { ...state.chatEventsBySession };
    if (result.events.length > 0) {
      nextEventsBySession[nextSession.id] = result.events;
    }
    const existingPrefs =
      state.worktreePrefsById[wtId] ??
      createDefaultWorktreePrefs(
        resolveFallbackAgent(state.agents, state.defaultAgent),
        { fallbackOpenCodeModel: state.defaultOpenCodeModel },
      );
    savePersistedSessions({
      sessionsByWorktree: nextSessionsByWorktree,
      activeSessionIdByWorktree: nextActiveByWorktree,
      chatEventsBySession: nextEventsBySession,
    });
    const isActiveTarget = !state.activeRemoteWorktree && state.activeWorktree?.id === wtId;
    set({
      sessionsByWorktree: nextSessionsByWorktree,
      activeSessionIdByWorktree: nextActiveByWorktree,
      chatEventsBySession: nextEventsBySession,
      ...(isActiveTarget
        ? deriveActiveWorktreeView(existingPrefs, state.defaultOpenCodeModel, nextSession)
        : {}),
    });
    if (nextSession.mode === 'tui') {
      void window.partyvibe.openTuiSession?.(wtId, nextSession.id)?.catch?.(() => {});
    }
    const modeLabel =
      nextSession.mode === 'chat' ? 'ChatUI' : nextSession.mode === 'tui' ? 'TUI' : 'Терминал';
    if (!result.reused && !result.switchedInPlace) {
      get().setToast(`Сессия передана в ${modeLabel}`);
    }
  },

  handoffActiveSession: async (targetMode, opts) => {
    const state = get();
    const wt = state.activeWorktree;
    if (!wt || state.activeRemoteWorktree) {
      set({ remoteCenterMode: targetMode === 'pty' ? 'pty' : 'chat' });
      return;
    }
    const activeSid = state.activeSessionIdByWorktree[wt.id];
    const sessions = state.sessionsByWorktree[wt.id] ?? [];
    const current = sessions.find((s) => s.id === activeSid) ?? sessions[0];
    if (!current) {
      await get().createChatSession(wt, targetMode);
      return;
    }
    const currentMode = current.mode ?? 'chat';
    if (currentMode === targetMode && !opts?.forceNew) {
      if (state.centerMode !== targetMode) get().setCenterMode(targetMode, wt.id);
      return;
    }
    const effectiveAgent: AgentType = current.agentType;

    try {
      await window.partyvibe.upsertSession?.(toUnifiedSessionRecord(current));
      const localEvents = state.chatEventsBySession[current.id] ?? [];
      if (localEvents.length > 0) {
        const storedEvents = await window.partyvibe.getSessionEvents?.(current.id).catch(() => []);
        if (!storedEvents || storedEvents.length < localEvents.length) {
          await window.partyvibe.replaceSessionEvents?.(current.id, localEvents);
        }
      }
    } catch {
      // continue to handoff
    }

    let terminalContextText: string | undefined;
    const runtimeId = state.ptyRuntimeIdBySession[current.id];
    if (currentMode === 'pty' && targetMode !== 'pty') {
      if (runtimeId) {
        try {
          const captured = await window.partyvibe.capturePtyBuffer?.(runtimeId);
          if (captured && captured.trim()) {
            terminalContextText = captured.trim();
          }
        } catch {
          // ignore buffer capture failure
        }
      }
    }

    const targetAgentType: AgentType =
      targetMode === 'tui' && effectiveAgent === 'pty'
        ? resolveTuiAgent(state.agents, state.defaultAgent)
        : effectiveAgent;
    const hasActiveProcess =
      isActiveAgentStatus(state.agentStatusBySession[current.id]) || Boolean(runtimeId);

    const result = await window.partyvibe.handoffSession({
      sourceSessionId: current.id,
      targetMode,
      targetAgentType,
      ...(terminalContextText ? { terminalContextText } : {}),
      ...(opts?.forceNew ? { forceNew: true } : {}),
      ...(hasActiveProcess ? { hasActiveProcess: true } : {}),
    });
    get().applySessionHandoff(result);
  },

  requestConfirm: (req) => {
    // In headless Node tests (no DOM / ConfirmDialog mounted), fall back to mocked confirmDialog.
    if (typeof document === 'undefined') {
      if (typeof window !== 'undefined' && typeof window.partyvibe?.confirmDialog === 'function') {
        return window.partyvibe.confirmDialog({
          message: req.title,
          detail: [req.path, req.description, req.warning].filter(Boolean).join('\n') || undefined,
          confirmLabel: req.confirmLabel,
          cancelLabel: req.cancelLabel,
        });
      }
      return Promise.resolve(false);
    }
    return new Promise<boolean>((resolve) => {
      const prev = get().confirmDialog;
      if (prev) prev.resolve(false);
      set({ confirmDialog: { ...req, resolve } });
    });
  },

  resolveConfirmDialog: (confirmed) => {
    const current = get().confirmDialog;
    if (!current) return;
    set({ confirmDialog: null });
    current.resolve(confirmed);
  },

  setToast: (msg) => {
    set({ toast: msg });
    if (msg) {
      setTimeout(() => {
        if (get().toast === msg) set({ toast: null });
      }, 3600);
    }
  },

  setCenterMode: (mode, worktreeId) => {
    const state = get();
    if (!worktreeId && state.activeRemoteWorktree) {
      set({ remoteCenterMode: mode === 'pty' ? 'pty' : 'chat' });
      return;
    }
    const targetId = worktreeId ?? state.activeWorktree?.id;
    if (!targetId) {
      set({ centerMode: mode });
      return;
    }
    const worktreePrefsById = updateWorktreePrefs(
      state.worktreePrefsById,
      targetId,
      (prev) => {
        const next: WorktreePrefs = { ...prev, centerMode: mode };
        if (mode === 'pty' && !prev.ptyAgentExplicit) {
          next.ptyAgent = prev.chatAgent;
        }
        if (mode === 'tui') {
          if (!prev.tuiAgentExplicit && prev.chatAgent !== 'pty') {
            next.tuiAgent = prev.chatAgent;
          } else if (next.tuiAgent === 'pty') {
            next.tuiAgent = resolveTuiAgent(state.agents, state.defaultAgent);
          }
        }
        return next;
      },
      resolveFallbackAgent(state.agents, state.defaultAgent),
      state.defaultOpenCodeModel,
    );
    const prefs = worktreePrefsById[targetId]!;
    savePersistedWorktreePrefs({
      byWorktree: worktreePrefsById,
      lastAgent: state.defaultAgent,
      lastOpenCodeModel: state.defaultOpenCodeModel,
    });
    const activeSessionId = state.activeSessionIdByWorktree[targetId];
    const currentList = state.sessionsByWorktree[targetId] ?? [];
    const activeSession =
      currentList.find((item) => item.id === activeSessionId) ?? currentList[0];
    let nextSessionsByWorktree = state.sessionsByWorktree;
    let updatedActiveSession = activeSession;
    if (activeSession && activeSession.mode !== mode) {
      const nextAgent = getActiveAgentForMode(prefs);
      const nextModel = getModelForAgent(prefs, nextAgent, state.defaultOpenCodeModel);
      updatedActiveSession = {
        ...activeSession,
        mode,
        agentType: nextAgent,
        model: nextModel,
      };
      nextSessionsByWorktree = {
        ...state.sessionsByWorktree,
        [targetId]: currentList.map((item) =>
          item.id === activeSession.id ? updatedActiveSession! : item,
        ),
      };
      savePersistedSessions({
        sessionsByWorktree: nextSessionsByWorktree,
        activeSessionIdByWorktree: state.activeSessionIdByWorktree,
        chatEventsBySession: state.chatEventsBySession,
      });
      void window.partyvibe
        .updateSession?.(activeSession.id, {
          mode,
          ...(nextAgent !== activeSession.agentType ? { agentType: nextAgent } : {}),
          ...(nextModel !== (activeSession.model ?? '') ? { model: nextModel } : {}),
        })
        ?.catch?.(() => {});
    }
    const isActiveTarget = !state.activeRemoteWorktree && state.activeWorktree?.id === targetId;
    set({
      worktreePrefsById,
      ...(nextSessionsByWorktree !== state.sessionsByWorktree
        ? { sessionsByWorktree: nextSessionsByWorktree }
        : {}),
      ...(isActiveTarget
        ? deriveActiveWorktreeView(prefs, state.defaultOpenCodeModel, updatedActiveSession)
        : {}),
    });
  },
  setRemoteCenterMode: (remoteCenterMode) => {
    set((s) => {
      const wtId = s.activeRemoteWorktree?.id;
      if (!wtId) return { remoteCenterMode };
      const prevUnread = s.remoteUnreadModesByWorktree[wtId];
      if (!prevUnread?.[remoteCenterMode]) return { remoteCenterMode };
      const nextUnread = { ...prevUnread };
      delete nextUnread[remoteCenterMode];
      return {
        remoteCenterMode,
        remoteUnreadModesByWorktree: {
          ...s.remoteUnreadModesByWorktree,
          [wtId]: nextUnread,
        },
      };
    });
  },
  setRightTab: (rightTab) => set({ rightTab }),
  setUiSetupMode: async (mode) => {
    const saved = await window.partyvibe.setUiSetupMode(mode);
    set({ uiSetupMode: saved });
  },
  loadAutocompleteSettings: async () => {
    const settings = await window.partyvibe.autocompleteGetSettings();
    set({ autocompleteSettings: settings });
    return settings;
  },
  updateAutocompleteSettings: async (patch) => {
    const saved = await window.partyvibe.autocompleteUpdateSettings(patch);
    set({ autocompleteSettings: saved });
    return saved;
  },
  openUiSetupModal: (project) => set({ uiSetupModalProject: project }),
  closeUiSetupModal: () => set({ uiSetupModalProject: null }),
  setSidebarSection: (sidebarSection) =>
    set((s) => ({
      sidebarSection:
        sidebarSection === 'chat' && s.partyChatPoppedOut ? s.sidebarSection : sidebarSection,
      ...(sidebarSection === 'chat' ? { partyChatUnread: 0 } : {}),
    })),
  setPartyChatPoppedOut: (partyChatPoppedOut) =>
    set((s) => ({
      partyChatPoppedOut,
      ...(partyChatPoppedOut
        ? {
            partyChatUnread: 0,
            ...(s.sidebarSection === 'chat' ? { sidebarSection: 'local' as const } : {}),
          }
        : {}),
    })),
  openPartyChat: () => {
    const state = get();
    if (state.partyChatPoppedOut) {
      void window.partyvibe.openPartyChatWindow?.().catch?.(() => {});
      return;
    }
    set((s) => ({
      sidebarSection: 'chat',
      partyChatUnread: 0,
      partyChatOpenRequestId: s.partyChatOpenRequestId + 1,
    }));
  },
  setSelectedAgent: (selectedAgent) => {
    const state = get();
    const nextDefaultAgent = selectedAgent;
    const wt = state.activeWorktree;
    if (!wt) {
      savePersistedWorktreePrefs({
        byWorktree: state.worktreePrefsById,
        lastAgent: nextDefaultAgent,
        lastOpenCodeModel: state.defaultOpenCodeModel,
      });
      set({
        defaultAgent: nextDefaultAgent,
        selectedAgent,
        selectedModel: selectedAgent === 'opencode' ? state.defaultOpenCodeModel : '',
        ...(selectedAgent === 'pty' && state.centerMode !== 'tui' ? { centerMode: 'pty' as const } : {}),
      });
      return;
    }
    const worktreePrefsById = updateWorktreePrefs(
      state.worktreePrefsById,
      wt.id,
      (prev) => {
        if (prev.centerMode === 'tui') {
          if (selectedAgent === 'pty') return prev;
          return { ...prev, tuiAgent: selectedAgent, tuiAgentExplicit: true };
        }
        if (prev.centerMode === 'pty') {
          return { ...prev, ptyAgent: selectedAgent, ptyAgentExplicit: true };
        }
        if (selectedAgent === 'pty') {
          return { ...prev, centerMode: 'pty', ptyAgent: 'pty', ptyAgentExplicit: true };
        }
        return syncWorktreeAgentsFromChat(prev, selectedAgent);
      },
      resolveFallbackAgent(state.agents, state.defaultAgent),
      state.defaultOpenCodeModel,
    );
    const prefs = worktreePrefsById[wt.id]!;
    savePersistedWorktreePrefs({
      byWorktree: worktreePrefsById,
      lastAgent: nextDefaultAgent,
      lastOpenCodeModel: state.defaultOpenCodeModel,
    });
    const activeSessionId = state.activeSessionIdByWorktree[wt.id];
    const currentList = state.sessionsByWorktree[wt.id] ?? [];
    const activeSession =
      currentList.find((item) => item.id === activeSessionId) ?? currentList[0];
    const resolvedSessionAgent = getActiveAgentForMode(prefs);
    const resolvedSessionModel = getModelForAgent(prefs, resolvedSessionAgent, state.defaultOpenCodeModel);
    let nextSessionsByWorktree = state.sessionsByWorktree;
    let updatedActiveSession = activeSession;
    if (activeSession) {
      const modelChanged = resolvedSessionModel !== (activeSession.model ?? '');
      updatedActiveSession = {
        ...activeSession,
        agentType: resolvedSessionAgent,
        ...(modelChanged ? { model: resolvedSessionModel } : {}),
      };
      nextSessionsByWorktree = {
        ...state.sessionsByWorktree,
        [wt.id]: currentList.map((item) =>
          item.id === activeSession.id ? updatedActiveSession! : item,
        ),
      };
      savePersistedSessions({
        sessionsByWorktree: nextSessionsByWorktree,
        activeSessionIdByWorktree: state.activeSessionIdByWorktree,
        chatEventsBySession: state.chatEventsBySession,
      });
      if (activeSession.agentType !== resolvedSessionAgent || modelChanged) {
        void window.partyvibe
          .updateSession?.(activeSession.id, {
            ...(activeSession.agentType !== resolvedSessionAgent
              ? { agentType: resolvedSessionAgent }
              : {}),
            ...(modelChanged ? { model: resolvedSessionModel } : {}),
          })
          ?.catch?.(() => {});
      }
    }
    set({
      worktreePrefsById,
      defaultAgent: nextDefaultAgent,
      ...(nextSessionsByWorktree !== state.sessionsByWorktree
        ? { sessionsByWorktree: nextSessionsByWorktree }
        : {}),
      ...deriveActiveWorktreeView(prefs, state.defaultOpenCodeModel, updatedActiveSession),
    });
  },
  setWorktreeTuiAgent: (worktreeId, agent) => {
    if (agent === 'pty') return;
    const state = get();
    const worktreePrefsById = updateWorktreePrefs(
      state.worktreePrefsById,
      worktreeId,
      (prev) => (prev.tuiAgent === agent ? prev : { ...prev, tuiAgent: agent, tuiAgentExplicit: true }),
      resolveFallbackAgent(state.agents, state.defaultAgent),
      state.defaultOpenCodeModel,
    );
    if (worktreePrefsById === state.worktreePrefsById) return;
    savePersistedWorktreePrefs({
      byWorktree: worktreePrefsById,
      lastAgent: state.defaultAgent,
      lastOpenCodeModel: state.defaultOpenCodeModel,
    });
    const activeSessionId = state.activeSessionIdByWorktree[worktreeId];
    const currentList = state.sessionsByWorktree[worktreeId] ?? [];
    const activeSession =
      currentList.find((item) => item.id === activeSessionId) ?? currentList[0];
    let nextSessionsByWorktree = state.sessionsByWorktree;
    if (activeSession && activeSession.mode === 'tui' && activeSession.agentType !== agent) {
      nextSessionsByWorktree = {
        ...state.sessionsByWorktree,
        [worktreeId]: currentList.map((item) =>
          item.id === activeSession.id ? { ...item, agentType: agent } : item,
        ),
      };
      savePersistedSessions({
        sessionsByWorktree: nextSessionsByWorktree,
        activeSessionIdByWorktree: state.activeSessionIdByWorktree,
        chatEventsBySession: state.chatEventsBySession,
      });
    }
    const isActiveTui = state.activeWorktree?.id === worktreeId && !state.activeRemoteWorktree;
    set({
      worktreePrefsById,
      ...(nextSessionsByWorktree !== state.sessionsByWorktree
        ? { sessionsByWorktree: nextSessionsByWorktree }
        : {}),
      ...(isActiveTui
        ? deriveActiveWorktreeView(worktreePrefsById[worktreeId]!, state.defaultOpenCodeModel)
        : {}),
    });
  },
  setSelectedModel: (selectedModel) => {
    const state = get();
    const nextDefaultOpenCodeModel =
      state.selectedAgent === 'opencode' ? selectedModel : state.defaultOpenCodeModel;
    const wt = state.activeWorktree;
    if (!wt) {
      if (state.selectedAgent === 'opencode') {
        savePersistedWorktreePrefs({
          byWorktree: state.worktreePrefsById,
          lastAgent: state.defaultAgent,
          lastOpenCodeModel: nextDefaultOpenCodeModel,
        });
      }
      set({ selectedModel, defaultOpenCodeModel: nextDefaultOpenCodeModel });
      return;
    }
    const worktreePrefsById = updateWorktreePrefs(
      state.worktreePrefsById,
      wt.id,
      (prev) => {
        const activeAgent = getActiveAgentForMode(prev);
        return {
          ...prev,
          modelByAgent: { ...prev.modelByAgent, [activeAgent]: selectedModel },
        };
      },
      resolveFallbackAgent(state.agents, state.defaultAgent),
      nextDefaultOpenCodeModel,
    );
    savePersistedWorktreePrefs({
      byWorktree: worktreePrefsById,
      lastAgent: state.defaultAgent,
      lastOpenCodeModel: nextDefaultOpenCodeModel,
    });
    const activeSessionId = state.activeSessionIdByWorktree[wt.id];
    const currentList = state.sessionsByWorktree[wt.id] ?? [];
    const activeSession =
      currentList.find((item) => item.id === activeSessionId) ?? currentList[0];
    let nextSessionsByWorktree = state.sessionsByWorktree;
    if (activeSession && activeSession.model !== selectedModel) {
      const updatedSession: AgentChatSession = { ...activeSession, model: selectedModel };
      nextSessionsByWorktree = {
        ...state.sessionsByWorktree,
        [wt.id]: currentList.map((item) =>
          item.id === activeSession.id ? updatedSession : item,
        ),
      };
      savePersistedSessions({
        sessionsByWorktree: nextSessionsByWorktree,
        activeSessionIdByWorktree: state.activeSessionIdByWorktree,
        chatEventsBySession: state.chatEventsBySession,
      });
      void window.partyvibe
        .updateSession?.(activeSession.id, { model: selectedModel })
        ?.catch?.(() => {});
    }
    set({
      worktreePrefsById,
      ...(nextSessionsByWorktree !== state.sessionsByWorktree
        ? { sessionsByWorktree: nextSessionsByWorktree }
        : {}),
      defaultOpenCodeModel: nextDefaultOpenCodeModel,
      selectedModel,
    });
  },
  setSelectedEffort: (selectedEffort) => {
    const state = get();
    const wt = state.activeWorktree;
    if (!wt) {
      set({ selectedEffort });
      return;
    }
    const worktreePrefsById = updateWorktreePrefs(
      state.worktreePrefsById,
      wt.id,
      (prev) => ({ ...prev, effort: selectedEffort }),
      resolveFallbackAgent(state.agents, state.defaultAgent),
      state.defaultOpenCodeModel,
    );
    savePersistedWorktreePrefs({
      byWorktree: worktreePrefsById,
      lastAgent: state.defaultAgent,
      lastOpenCodeModel: state.defaultOpenCodeModel,
    });
    const activeSessionId = state.activeSessionIdByWorktree[wt.id];
    const currentList = state.sessionsByWorktree[wt.id] ?? [];
    const activeSession =
      currentList.find((item) => item.id === activeSessionId) ?? currentList[0];
    let nextSessionsByWorktree = state.sessionsByWorktree;
    if (activeSession && activeSession.effort !== selectedEffort) {
      const updatedSession: AgentChatSession = { ...activeSession, effort: selectedEffort };
      nextSessionsByWorktree = {
        ...state.sessionsByWorktree,
        [wt.id]: currentList.map((item) =>
          item.id === activeSession.id ? updatedSession : item,
        ),
      };
      savePersistedSessions({
        sessionsByWorktree: nextSessionsByWorktree,
        activeSessionIdByWorktree: state.activeSessionIdByWorktree,
        chatEventsBySession: state.chatEventsBySession,
      });
      void window.partyvibe
        .updateSession?.(activeSession.id, { effort: selectedEffort })
        ?.catch?.(() => {});
    }
    set({
      worktreePrefsById,
      ...(nextSessionsByWorktree !== state.sessionsByWorktree
        ? { sessionsByWorktree: nextSessionsByWorktree }
        : {}),
      selectedEffort,
    });
  },
  setBusySendMode: (mode) => {
    saveBusySendMode(mode);
    set({ busySendMode: mode });
  },
  setVscodeDiffTree: (enabled) => {
    try {
      localStorage.setItem(VSCODE_DIFF_STORAGE_KEY, enabled ? '1' : '0');
    } catch {
      // Keep the setting for this session when storage is unavailable.
    }
    set({ vscodeDiffTree: enabled });
  },
  setSidebarCards: (enabled) => {
    saveSidebarCards(enabled);
    set({ sidebarCards: enabled });
  },
  setThemeId: (themeId) => {
    const applied = applyThemeToDocument(themeId);
    set({ themeId: applied.id });
  },
  setVoiceSpeakingUserIds: (voiceSpeakingUserIds) => set({ voiceSpeakingUserIds }),
  setCodeGraphStatus: (projectRoot, status) =>
    set((s) => ({
      codeGraphByProjectRoot: { ...s.codeGraphByProjectRoot, [projectRoot]: status },
    })),

  setPartySnapshot: (snapshot) => {
    const state = get();
    const currentRemote = state.activeRemoteWorktree;
    const space = snapshot.spaces.find((s) => s.id === snapshot.activeSpaceId);
    const updatedRemote = space?.worktrees.find((w) => w.id === currentRemote?.id) ?? null;
    const roomChanged = snapshot.activeSpaceId !== state.party?.activeSpaceId ||
      snapshot.user?.id !== state.party?.user?.id || snapshot.serverUrl !== state.party?.serverUrl;
    const firstSnapshot = !state.party;
    const reset = !snapshot.connected || roomChanged;
    const reconnected = !roomChanged && snapshot.connected && !state.party?.connected;
    const clearRemote = currentRemote && (!updatedRemote?.isOnline ||
      updatedRemote.visibility !== currentRemote.visibility);
    if (clearRemote) {
      ++fileRequest;
      ++diffRequest;
      ++refreshRequest;
    }
    if (reset) {
      state.leaveVoice({ silent: true });
      state.stopWindowStream();
      if (state.watchingStreamWorktreeId) state.stopWatchingStream();
    }
    const voiceMap: Record<string, VoiceParticipant[]> = {};
    for (const sp of snapshot.spaces) {
      if (sp.voiceParticipants) {
        voiceMap[sp.id] = sp.voiceParticipants;
      }
    }
    if (firstSnapshot || reset || roomChanged || reconnected) {
      voiceRosterBaseline.clear();
      for (const sp of snapshot.spaces) {
        voiceRosterBaseline.set(sp.id, voiceRosterIds(sp.voiceParticipants, snapshot.user?.id));
      }
    } else {
      for (const sp of snapshot.spaces) {
        if (!voiceRosterBaseline.has(sp.id)) {
          voiceRosterBaseline.set(sp.id, voiceRosterIds(sp.voiceParticipants, snapshot.user?.id));
        }
      }
    }
    let remoteTerminalByWorktree = reset || roomChanged ? {} : state.remoteTerminalByWorktree;
    let remoteTuiTerminalByWorktree = reset || roomChanged ? {} : state.remoteTuiTerminalByWorktree;
    if (currentRemote && (!updatedRemote?.isOnline || updatedRemote.visibility !== 'party')) {
      remoteTerminalByWorktree = withoutKey(remoteTerminalByWorktree, currentRemote.id);
      remoteTuiTerminalByWorktree = withoutKey(remoteTuiTerminalByWorktree, currentRemote.id);
    }
    const shared = new Set(space?.worktrees.filter((wt) => wt.visibility === 'party').map((wt) => wt.id));
    const live = new Set(space?.worktrees.filter((wt) => wt.isOnline && shared.has(wt.id)).map((wt) => wt.id));
    for (const id of draftExpiry.keys()) {
      if (reset || !live.has(id)) cancelDraftExpiry(id);
    }
    set({
      party: snapshot,
      // A relay vote belongs to the connection, not the selected space.
      relayRestart: snapshot.connected && snapshot.serverUrl === state.party?.serverUrl &&
        snapshot.user?.id === state.party?.user?.id ? state.relayRestart : null,
      audienceVersion: reset ? state.audienceVersion + 1 : state.audienceVersion,
      voicePeersBySpace: voiceMap,
      activeRemoteWorktree: updatedRemote,
      // Preserve cached remote history across WS reconnects (#111); clear only on logout/room change or non-party visibility.
      chatEventsByWorktree: reset || roomChanged ? {} : Object.fromEntries(
        Object.entries(state.chatEventsByWorktree).filter(([id]) => shared.has(id))),
      sideCommentsByWorktree: reset || roomChanged ? {} : Object.fromEntries(
        Object.entries(state.sideCommentsByWorktree).filter(([id]) => shared.has(id))),
      draftsByWorktree: reset ? {} : Object.fromEntries(
        Object.entries(state.draftsByWorktree).filter(([id]) => live.has(id))),
      remoteThreadId: roomChanged || updatedRemote?.visibility !== 'party' ? null : state.remoteThreadId,
      pinnedThread: !roomChanged && state.pinnedThread && shared.has(state.pinnedThread.worktreeId)
        ? state.pinnedThread : null,
      remoteTerminalByWorktree,
      remoteTuiTerminalByWorktree,
      ...(reset || roomChanged ? { remoteUnreadModesByWorktree: {} } : {}),
      pendingExecRequests: reset ? [] : state.pendingExecRequests.filter((req) =>
        space?.members.some((m) => m.id === req.requesterUserId) &&
        space.worktrees.some((w) => w.id === req.worktreeId && w.isOnline &&
          w.visibility === 'party' && w.whitelistedScripts.includes(req.scriptName))),
      ...(roomChanged ? { sharedPortsByLocalId: {} } : {}),
      ...(clearRemote ? {
        fileTree: [], diffSummary: [], fileDiffDetail: null, selectedDiffFile: null,
        openFilePath: null, openFileContent: '', remoteDiffError: null, remoteFileError: null,
      } : {}),
      ...(updatedRemote?.isOnline ? { diffSummary: updatedRemote.diffSummary } : {}),
    });
    const pinnedId = get().pinnedThread?.worktreeId;
    if (reconnected && snapshot.supportsThreadHistory && pinnedId && pinnedId !== updatedRemote?.id) {
      // Refresh the pin without moving the active worktree watch or requesting files/terminal output.
      void window.partyvibe.partyRefreshThreadHistory(pinnedId).catch(() =>
        get().setToast('Не удалось обновить закреплённый чат'));
    }
    if (currentRemote && !updatedRemote) void window.partyvibe.partyWatchWorktree(null);
    if (updatedRemote?.isOnline && (!currentRemote?.isOnline || clearRemote)) void get().refreshDiffAndFiles();
  },

  handlePartyEvent: (msg) => {
    if (msg.type === 'relay.restart') {
      const { party, relayRestart } = get();
      if (!party?.connected) return;
      const { restart } = msg;
      const same = relayRestart?.requestId === restart.requestId;
      if (restart.phase === 'cancelled' || restart.expiresAt <= Date.now()) {
        if (same) set({ relayRestart: null });
      } else {
        set({ relayRestart: {
          ...restart,
          localVote: same ? relayRestart.localVote : undefined,
          sending: same && relayRestart.sending,
        } });
      }
      return;
    }
    if (msg.type === 'agent.history') {
      const { party, pinnedThread } = get();
      const space = party?.spaces.find((sp) => sp.id === party.activeSpaceId);
      if (!party?.connected || pinnedThread?.worktreeId !== msg.worktreeId ||
          !space?.worktrees.some((wt) => wt.id === msg.worktreeId && wt.visibility === 'party')) return;
      set((s) => ({
        chatEventsByWorktree: {
          ...s.chatEventsByWorktree,
          [msg.worktreeId]: mergeRemoteHistoryEvents(
            s.chatEventsByWorktree[msg.worktreeId] ?? [],
            msg.events,
          ),
        },
      }));
      return;
    }
    if (msg.type === 'agent.draft' || msg.type === 'agent.event') {
      const party = get().party;
      const wt = party?.spaces.find((sp) => sp.id === party.activeSpaceId)
        ?.worktrees.find((item) => item.id === msg.worktreeId);
      if (!party?.connected || !wt?.isOnline || wt.visibility !== 'party') return;
      if (msg.type === 'agent.draft') {
        const id = wt.id;
        const draft = { thread: msg.thread, text: msg.text };
        if (!draft.text && get().draftsByWorktree[id]?.thread.id !== draft.thread.id) return;
        cancelDraftExpiry(id);
        set((s) => ({ draftsByWorktree: draft.text
          ? { ...s.draftsByWorktree, [id]: draft }
          : withoutKey(s.draftsByWorktree, id) }));
        if (draft.text) draftExpiry.set(id, setTimeout(() => {
          draftExpiry.delete(id);
          set((s) => ({ draftsByWorktree: withoutKey(s.draftsByWorktree, id) }));
        }, 12_000));
      } else {
        if (msg.event.type === 'user_message' && get().draftsByWorktree[wt.id]?.thread.id === msg.event.thread?.id) {
          cancelDraftExpiry(wt.id);
          set((s) => ({ draftsByWorktree: withoutKey(s.draftsByWorktree, wt.id) }));
        }
        get().pushAgentEvent(wt.id, msg.event);
        if (
          (msg.event.type === 'user_message' || msg.event.type === 'assistant_text') &&
          get().activeRemoteWorktree?.id === wt.id &&
          get().remoteCenterMode !== 'chat'
        ) {
          set((s) => ({
            remoteUnreadModesByWorktree: {
              ...s.remoteUnreadModesByWorktree,
              [wt.id]: { ...s.remoteUnreadModesByWorktree[wt.id], chat: true },
            },
          }));
        }
      }
      return;
    }
    if (msg.type === 'worktree.history') {
      const party = get().party;
      const wt = party?.spaces.find((sp) => sp.id === party.activeSpaceId)
        ?.worktrees.find((item) => item.id === msg.worktreeId);
      if (party && !wt) return;
      set((s) => ({
        chatEventsByWorktree: {
          ...s.chatEventsByWorktree,
          [msg.worktreeId]:
            wt?.visibility === 'party'
              ? mergeRemoteHistoryEvents(
                  s.chatEventsByWorktree[msg.worktreeId] ?? [],
                  msg.events,
                )
              : [],
        },
        sideCommentsByWorktree: {
          ...s.sideCommentsByWorktree,
          [msg.worktreeId]: mergeSideComments(
            s.sideCommentsByWorktree[msg.worktreeId] ?? [],
            msg.comments,
          ),
        },
        canvasStrokesByWorktree: { ...s.canvasStrokesByWorktree, [msg.worktreeId]: msg.strokes },
        canvasPinsByWorktree: { ...s.canvasPinsByWorktree, [msg.worktreeId]: msg.pins ?? [] },
        remoteTerminalByWorktree: msg.terminal
          ? { ...s.remoteTerminalByWorktree, [msg.worktreeId]: msg.terminal }
          : withoutKey(s.remoteTerminalByWorktree, msg.worktreeId),
        remoteTuiTerminalByWorktree: msg.tuiTerminal
          ? { ...s.remoteTuiTerminalByWorktree, [msg.worktreeId]: msg.tuiTerminal }
          : withoutKey(s.remoteTuiTerminalByWorktree, msg.worktreeId),
      }));
      emitRemoteTerminalStreamEvent({
        type: 'snapshot',
        worktreeId: msg.worktreeId,
        channel: 'pty',
        terminal: msg.terminal ?? null,
      });
      emitRemoteTerminalStreamEvent({
        type: 'snapshot',
        worktreeId: msg.worktreeId,
        channel: 'tui',
        terminal: msg.tuiTerminal ?? null,
      });
      return;
    }

    if (msg.type === 'pty.state') {
      const channel: TerminalChannel =
        msg.channel ?? (msg.sessionId.startsWith('tui:') ? 'tui' : 'pty');
      let emitted: RemoteTerminalSnapshot | null = null;
      set((s) => {
        const map =
          channel === 'tui' ? s.remoteTuiTerminalByWorktree : s.remoteTerminalByWorktree;
        const prev = map[msg.worktreeId];
        const same = prev?.sessionId === msg.sessionId;
        const agentType = msg.agentType ?? (same ? prev?.agentType : undefined);
        const cols = msg.cols ?? (same ? prev?.cols : undefined);
        const rows = msg.rows ?? (same ? prev?.rows : undefined);
        const seq = msg.seq ?? (same ? prev?.seq : undefined);
        const snapshotData =
          msg.data !== undefined ? msg.data.slice(-REMOTE_TERMINAL_BUFFER_LIMIT) : undefined;
        let next: RemoteTerminalSnapshot;
        if (msg.active) {
          next = {
            sessionId: msg.sessionId,
            channel,
            ...(agentType ? { agentType } : {}),
            active: true,
            exitCode: null,
            ...(cols !== undefined ? { cols } : {}),
            ...(rows !== undefined ? { rows } : {}),
            ...(seq !== undefined ? { seq } : {}),
            data: snapshotData !== undefined ? snapshotData : (same ? prev?.data ?? '' : ''),
          };
        } else {
          if (prev && !same) return s;
          next = {
            sessionId: msg.sessionId,
            channel,
            ...(agentType ? { agentType } : {}),
            active: false,
            exitCode: msg.exitCode ?? null,
            ...(cols !== undefined ? { cols } : {}),
            ...(rows !== undefined ? { rows } : {}),
            ...(seq !== undefined ? { seq } : {}),
            data: snapshotData !== undefined ? snapshotData : (same ? prev?.data ?? '' : ''),
          };
        }
        emitted = next;
        return channel === 'tui'
          ? { remoteTuiTerminalByWorktree: { ...map, [msg.worktreeId]: next } }
          : { remoteTerminalByWorktree: { ...map, [msg.worktreeId]: next } };
      });
      if (emitted) {
        emitRemoteTerminalStreamEvent({
          type: 'state',
          worktreeId: msg.worktreeId,
          channel,
          terminal: emitted,
          hasSnapshot: msg.data !== undefined,
        });
      }
      return;
    }

    if (msg.type === 'pty.output') {
      const channel: TerminalChannel =
        msg.channel ?? (msg.sessionId.startsWith('tui:') ? 'tui' : 'pty');
      set((s) => {
        const map =
          channel === 'tui' ? s.remoteTuiTerminalByWorktree : s.remoteTerminalByWorktree;
        const prev = map[msg.worktreeId];
        const same = prev?.sessionId === msg.sessionId;
        const next: RemoteTerminalSnapshot = {
          sessionId: msg.sessionId,
          channel,
          ...(same && prev.agentType ? { agentType: prev.agentType } : {}),
          active: true,
          exitCode: null,
          ...(same && prev.cols !== undefined ? { cols: prev.cols } : {}),
          ...(same && prev.rows !== undefined ? { rows: prev.rows } : {}),
          ...(msg.seq !== undefined ? { seq: msg.seq } : (same && prev.seq !== undefined ? { seq: prev.seq } : {})),
          data: ((same ? prev.data : '') + msg.data).slice(-REMOTE_TERMINAL_BUFFER_LIMIT),
        };
        const markUnread =
          s.activeRemoteWorktree?.id === msg.worktreeId && s.remoteCenterMode !== channel;
        return {
          ...(channel === 'tui'
            ? { remoteTuiTerminalByWorktree: { ...map, [msg.worktreeId]: next } }
            : { remoteTerminalByWorktree: { ...map, [msg.worktreeId]: next } }),
          ...(markUnread
            ? {
                remoteUnreadModesByWorktree: {
                  ...s.remoteUnreadModesByWorktree,
                  [msg.worktreeId]: { ...s.remoteUnreadModesByWorktree[msg.worktreeId], [channel]: true },
                },
              }
            : {}),
        };
      });
      emitRemoteTerminalStreamEvent({
        type: 'output',
        worktreeId: msg.worktreeId,
        channel,
        sessionId: msg.sessionId,
        data: msg.data,
        seq: msg.seq,
      });
      return;
    }

    if (msg.type === 'pty.clear') {
      const channels: TerminalChannel[] = msg.channel ? [msg.channel] : ['pty', 'tui'];
      set((s) => ({
        ...(channels.includes('pty')
          ? { remoteTerminalByWorktree: withoutKey(s.remoteTerminalByWorktree, msg.worktreeId) }
          : {}),
        ...(channels.includes('tui')
          ? { remoteTuiTerminalByWorktree: withoutKey(s.remoteTuiTerminalByWorktree, msg.worktreeId) }
          : {}),
      }));
      for (const ch of channels) {
        emitRemoteTerminalStreamEvent({ type: 'clear', worktreeId: msg.worktreeId, channel: ch });
      }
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

    if (msg.type === 'diff.update') {
      set((s) => s.party ? {
        party: {
          ...s.party,
          spaces: s.party.spaces.map((sp) => ({
            ...sp,
            worktrees: sp.worktrees.map((wt) =>
              wt.id === msg.worktreeId ? { ...wt, diffSummary: msg.diffSummary } : wt),
          })),
        },
      } : s);
      const remote = get().activeRemoteWorktree;
      if (remote?.id === msg.worktreeId) {
        set({ diffSummary: msg.diffSummary, activeRemoteWorktree: { ...remote, diffSummary: msg.diffSummary } });
        void get().refreshDiffAndFiles();
      }
      return;
    }

    if (msg.type === 'party.chat') {
      set((s) => {
        if (!s.party) return s;
        const isNewForActiveSpace =
          msg.message.spaceId === s.party.activeSpaceId &&
          msg.message.authorId !== s.party.user?.id &&
          !s.party.spaces
            .find((sp) => sp.id === msg.message.spaceId)
            ?.chatMessages.some((m) => m.id === msg.message.id);
        const shouldBumpUnread =
          isNewForActiveSpace && s.sidebarSection !== 'chat' && !s.partyChatPoppedOut;
        return {
          ...(shouldBumpUnread ? { partyChatUnread: s.partyChatUnread + 1 } : {}),
          party: {
            ...s.party,
            spaces: s.party.spaces.map((sp) =>
              sp.id === msg.message.spaceId && !sp.chatMessages.some((m) => m.id === msg.message.id)
                ? { ...sp, chatMessages: [...sp.chatMessages, msg.message].slice(-200) }
                : sp,
            ),
          },
        };
      });
      return;
    }

    if (msg.type === 'party.emoji.added') {
      set((s) => {
        if (!s.party) return s;
        return {
          party: {
            ...s.party,
            spaces: s.party.spaces.map((sp) => {
              if (sp.id !== msg.spaceId) return sp;
              const prev = sp.emojis ?? [];
              if (prev.some((e) => e.id === msg.emoji.id)) return sp;
              return { ...sp, emojis: [...prev, msg.emoji] };
            }),
          },
        };
      });
      return;
    }

    if (msg.type === 'party.emoji.deleted') {
      evictPartyEmojiMedia(msg.spaceId, msg.emojiId);
      set((s) => {
        if (!s.party) return s;
        return {
          party: {
            ...s.party,
            spaces: s.party.spaces.map((sp) =>
              sp.id === msg.spaceId
                ? { ...sp, emojis: (sp.emojis ?? []).filter((e) => e.id !== msg.emojiId) }
                : sp,
            ),
          },
        };
      });
      return;
    }

    if (msg.type === 'prediction.state') {
      set((s) => {
        if (!s.party) return s;
        return {
          party: {
            ...s.party,
            spaces: s.party.spaces.map((sp) =>
              sp.id === msg.state.spaceId ? { ...sp, predictionState: msg.state } : sp,
            ),
          },
        };
      });
      return;
    }

    if (msg.type === 'bingo.state') {
      set((s) => {
        if (!s.party) return s;
        return {
          party: {
            ...s.party,
            spaces: s.party.spaces.map((sp) =>
              sp.id === msg.spaceId ? { ...sp, bingoCard: msg.card } : sp,
            ),
          },
        };
      });
      return;
    }

    if (msg.type === 'prompt.suggestions') {
      set((s) => ({
        promptSuggestionsByWorktree: {
          ...s.promptSuggestionsByWorktree,
          [msg.worktreeId]: msg.suggestions,
        },
      }));
      return;
    }

    if (msg.type === 'prompt.suggestions.paused') {
      set((s) => {
        const nextPaused = {
          ...s.suggestionsPausedByWorktree,
          [msg.worktreeId]: msg.paused,
        };
        if (!s.party) return { suggestionsPausedByWorktree: nextPaused };
        return {
          suggestionsPausedByWorktree: nextPaused,
          party: {
            ...s.party,
            spaces: s.party.spaces.map((sp) => ({
              ...sp,
              worktrees: sp.worktrees.map((w) =>
                w.id === msg.worktreeId ? { ...w, suggestionsPaused: msg.paused } : w,
              ),
            })),
          },
          activeRemoteWorktree:
            s.activeRemoteWorktree?.id === msg.worktreeId
              ? { ...s.activeRemoteWorktree, suggestionsPaused: msg.paused }
              : s.activeRemoteWorktree,
        };
      });
      return;
    }

    if (msg.type === 'challenge.state') {
      set((s) => {
        if (!s.party) return s;
        return {
          party: {
            ...s.party,
            spaces: s.party.spaces.map((sp) =>
              sp.id === msg.state.spaceId ? { ...sp, challengeWheel: msg.state } : sp,
            ),
          },
        };
      });
      return;
    }

    if (msg.type === 'question.votes') {
      const key = `${msg.worktreeId}::${msg.requestId}`;
      set((s) => ({
        questionVotesByKey: {
          ...s.questionVotesByKey,
          [key]: msg.votes,
        },
      }));
      return;
    }

    if (msg.type === 'soundboard.played') {
      const current = get();
      const event = msg.event;
      const isMe = current.party?.user?.id === event.senderId;
      const shouldPlay = shouldPlayIncomingSoundboard({
        settings: current.soundboardSettings,
        voiceDeafened: current.voiceDeafened,
        voiceSpaceId: current.voiceSpaceId,
        activeSpaceId: current.party?.activeSpaceId ?? null,
        eventSpaceId: event.spaceId,
      });
      if (shouldPlay) {
        playSoundboardSound(event.soundId, current.soundboardSettings.volume);
      }
      set((s) => ({
        soundboardLastEvent: event,
        soundboardSpaceCooldownUntil: Math.max(
          s.soundboardSpaceCooldownUntil,
          event.playedAt + SOUNDBOARD_SPACE_COOLDOWN_MS,
        ),
        ...(isMe
          ? {
              soundboardCooldownUntil: Math.max(
                s.soundboardCooldownUntil,
                event.playedAt + SOUNDBOARD_USER_COOLDOWN_MS,
              ),
            }
          : {}),
      }));
      setTimeout(() => {
        if (get().soundboardLastEvent === event) {
          set({ soundboardLastEvent: null });
        }
      }, 2500);
      return;
    }

    if (msg.type === 'voice.peers') {
      const current = get();
      const myUserId = current.party?.user?.id;
      const previous = voiceRosterBaseline.get(msg.spaceId);
      const { diff, next } = diffVoiceRoster(
        previous ?? new Set<string>(),
        msg.participants,
        myUserId,
      );
      voiceRosterBaseline.set(msg.spaceId, next);
      const myPeer = myUserId ? msg.participants.find((p) => p.userId === myUserId) : undefined;
      const isMyVoiceSpace = current.voiceSpaceId === msg.spaceId;
      if (isMyVoiceSpace && myPeer?.serverMuted) {
        voiceManager.forceLocalMute(true);
      }
      set((s) => ({
        voicePeersBySpace: { ...s.voicePeersBySpace, [msg.spaceId]: msg.participants },
        ...(isMyVoiceSpace && myPeer
          ? {
              voiceServerMuted: Boolean(myPeer.serverMuted),
              ...(myPeer.serverMuted ? { voiceMuted: true } : {}),
            }
          : {}),
      }));
      void voiceManager.syncPeers(msg.spaceId, msg.participants);
      if (isMyVoiceSpace && previous !== undefined) {
        for (const _userId of diff.joined) playVoiceJoin();
        for (const _userId of diff.left) playVoiceLeave();
      }
      return;
    }

    if (msg.type === 'voice.serverMuted') {
      const current = get();
      if (current.voiceSpaceId === msg.spaceId) {
        if (msg.muted) {
          voiceManager.forceLocalMute(true);
          set({ voiceServerMuted: true, voiceMuted: true });
        } else {
          set({ voiceServerMuted: false });
        }
      }
      const actor = msg.byHandle.split('#')[0] ?? msg.byHandle;
      get().setToast(
        msg.muted
          ? `${actor} отключил вам микрофон в голосовом канале`
          : `${actor} снял с вас серверный мут`,
      );
      return;
    }

    if (msg.type === 'voice.kicked') {
      if (get().voiceSpaceId === msg.spaceId) {
        get().leaveVoice({ silent: false });
      }
      const actor = msg.byHandle.split('#')[0] ?? msg.byHandle;
      get().setToast(`${actor} выгнал вас из голосового канала`);
      return;
    }

    if (msg.type === 'space.kicked') {
      if (get().voiceSpaceId === msg.spaceId) {
        get().leaveVoice({ silent: false });
      }
      const actor = msg.byHandle.split('#')[0] ?? msg.byHandle;
      get().setToast(`${actor} удалил вас из пространства «${msg.spaceName}»`);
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
      if (get().broadcastingWorktreeId !== msg.localWorktreeId) return;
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
      return;
    }

    if (msg.type === 'review.comments') {
      set((s) => {
        const prev = s.sideCommentsByWorktree[msg.worktreeId] ?? [];
        const manualOnly = prev.filter((c) => !c.reviewMeta);
        return {
          sideCommentsByWorktree: {
            ...s.sideCommentsByWorktree,
            [msg.worktreeId]: mergeSideComments(manualOnly, msg.comments),
          },
        };
      });
    }
  },

  loadInitial: async () => {
    // A slow CLI or quota lookup must never overwrite a newer live snapshot.
    void window.partyvibe.partyGetSnapshot().then(({ relayRestart, ...snapshot }) => {
      if (get().party) return;
      get().setPartySnapshot(snapshot);
      if (snapshot.connected && relayRestart && relayRestart.expiresAt > Date.now()) set({ relayRestart });
    }).catch((err) => get().setToast(formatUiError(err, { action: 'загрузить состояние Пати' })));
    void window.partyvibe.getAgentsUsage().then((agentUsage) => set({ agentUsage })).catch(() => {});
    void window.partyvibe.detectAgents().then((agents) => {
      const state = get();
      const resolvedDefault = resolveFallbackAgent(agents, state.defaultAgent);
      const resolvedTuiDefault = resolveTuiAgent(agents, resolvedDefault);
      const wt = state.activeWorktree;
      if (!wt) {
        set({
          agents,
          defaultAgent: resolvedDefault,
          selectedAgent: resolvedDefault,
          selectedModel: resolvedDefault === 'opencode' ? state.defaultOpenCodeModel : '',
        });
        return;
      }
      const existing = state.worktreePrefsById[wt.id];
      const session = state.sessionsByWorktree[wt.id]?.find(
        (item) => item.id === state.activeSessionIdByWorktree[wt.id],
      );
      const nextPrefs = existing
        ? reconcileWorktreePrefsWithAgents(existing, agents, resolvedDefault)
        : createDefaultWorktreePrefs(resolvedDefault, {
            chatAgent: sessionAgent(session, agents) ?? resolvedDefault,
            tuiFallbackAgent: resolvedTuiDefault,
            fallbackOpenCodeModel: state.defaultOpenCodeModel,
          });
      const worktreePrefsById =
        existing && nextPrefs === existing
          ? state.worktreePrefsById
          : { ...state.worktreePrefsById, [wt.id]: nextPrefs };
      if (worktreePrefsById !== state.worktreePrefsById) {
        savePersistedWorktreePrefs({
          byWorktree: worktreePrefsById,
          lastAgent: resolvedDefault,
          lastOpenCodeModel: state.defaultOpenCodeModel,
        });
      }
      set({
        agents,
        defaultAgent: resolvedDefault,
        worktreePrefsById,
        ...deriveActiveWorktreeView(nextPrefs, state.defaultOpenCodeModel),
      });
    }).catch((err) => {
      const fallbackAgents: DetectedAgent[] = [
        { type: 'pty', command: '', label: 'Universal PTY Shell', available: true },
      ];
      const state = get();
      const wt = state.activeWorktree;
      if (wt) {
        const worktreePrefsById = updateWorktreePrefs(
          state.worktreePrefsById,
          wt.id,
          (prev) => ({
            ...prev,
            centerMode: prev.centerMode === 'tui' ? 'tui' : 'pty',
            chatAgent: 'pty',
            ptyAgent: 'pty',
          }),
          'pty',
          state.defaultOpenCodeModel,
        );
        set({
          agents: fallbackAgents,
          defaultAgent: 'pty',
          worktreePrefsById,
          ...deriveActiveWorktreeView(worktreePrefsById[wt.id]!, state.defaultOpenCodeModel),
        });
      } else {
        set({ agents: fallbackAgents, defaultAgent: 'pty', selectedAgent: 'pty', selectedModel: '' });
      }
      get().setToast(formatUiError(err, { action: 'загрузить агентов' }));
    });
    const projects = await window.partyvibe.listProjects();
    set({ projects });

    const wtMap: Record<string, WorktreeInfo[]> = {};
    let firstWt: WorktreeInfo | null = null;
    for (const proj of projects) {
      try {
        const wts = await window.partyvibe.listWorktrees(proj.id);
        wtMap[proj.id] = wts;
        if (!firstWt && wts.length > 0) firstWt = wts[0]!;
        void window.partyvibe.getCodeGraphStatus(proj.rootPath).then((st) => {
          get().setCodeGraphStatus(proj.rootPath, st);
        });
      } catch {
        wtMap[proj.id] = [];
      }
    }
    set({ worktreesByProject: wtMap });
    try {
      const localPersisted = get();
      await window.partyvibe.migrateLegacySessions?.({
        sessionsByWorktree: localPersisted.sessionsByWorktree,
        chatEventsBySession: localPersisted.chatEventsBySession,
        worktreePrefsById: localPersisted.worktreePrefsById,
        activeSessionIdByWorktree: localPersisted.activeSessionIdByWorktree,
      });
      const unified = await window.partyvibe.listSessions?.();
      if (unified && unified.length > 0) {
        const grouped: Record<string, AgentChatSession[]> = {};
        for (const rec of unified) {
          const list = grouped[rec.worktreeId] ?? [];
          list.push(fromUnifiedSessionRecord(rec));
          grouped[rec.worktreeId] = list;
        }
        set((s) => {
          const merged = { ...s.sessionsByWorktree, ...grouped };
          savePersistedSessions({
            sessionsByWorktree: merged,
            activeSessionIdByWorktree: s.activeSessionIdByWorktree,
            chatEventsBySession: s.chatEventsBySession,
          });
          return { sessionsByWorktree: merged };
        });
      }
    } catch {
      // Fall back to renderer localStorage if unified store IPC is unavailable.
    }
    if (firstWt && !get().activeWorktree && !get().activeRemoteWorktree) {
      const lastId = localStorage.getItem('partyvibe:lastWorktree');
      await get().selectWorktree(Object.values(wtMap).flat().find((w) => w.id === lastId) ?? firstWt);
    }
  },

  refreshAgents: async () => {
    const [agents, agentUsage] = await Promise.all([
      window.partyvibe.detectAgents(),
      window.partyvibe.getAgentsUsage(true),
    ]);
    set({ agents, agentUsage });
  },

  refreshAgentUsage: async () => {
    if (usagePollInFlight) return;
    usagePollInFlight = true;
    try {
      const agentUsage = await window.partyvibe.getAgentsUsage(true);
      set({ agentUsage });
    } catch {
      // Background polling failures are silent; user can still refresh manually.
    } finally {
      usagePollInFlight = false;
    }
  },

  addProject: async () => {
    const res = await window.partyvibe.pickAndAddProject();
    if (!res) return;
    set({ projects: res.projects });
    const [wts, cgSt] = await Promise.all([
      get().refreshWorktrees(res.project.id),
      window.partyvibe.getCodeGraphStatus(res.project.rootPath),
    ]);
    get().setCodeGraphStatus(res.project.rootPath, cgSt);
    void window.partyvibe.partyPublishWorktrees();
    const notes: string[] = [];
    if (res.project.autoInitializedGit) notes.push('git init');
    if (cgSt.cliInstalled) notes.push('CodeGraph');
    get().setToast(
      notes.length > 0
        ? `Проект "${res.project.name}" подключён (${notes.join(', ')})`
        : `Проект "${res.project.name}" подключён`,
    );
    if (wts[0]) {
      await get().selectWorktree(wts[0]);
    }

    const uiMode = await window.partyvibe.getUiSetupMode().catch(() => get().uiSetupMode);
    set({ uiSetupMode: uiMode });
    if (uiMode === 'ask') {
      set({ uiSetupModalProject: res.project });
    } else if (uiMode === 'full' || uiMode === 'minimal') {
      try {
        const applied = await window.partyvibe.applyProjectUiSetup({
          projectRoot: res.project.rootPath,
          preset: uiMode,
        });
        void get().refreshDiffAndFiles();
        if (!applied.alreadyConfigured) {
          get().setToast(
            `AI UI setup (${uiMode === 'full' ? 'полный набор' : 'дизайн-система'}): создано ${applied.created.length}`,
          );
        }
      } catch {
        // non-fatal during project creation
      }
    }
  },

  createNewProject: async (name) => {
    if (!name.trim()) return;
    const res = await window.partyvibe.createNewProject(name.trim());
    if (!res) return;
    set({ projects: res.projects });
    const [wts, cgSt] = await Promise.all([
      get().refreshWorktrees(res.project.id),
      window.partyvibe.getCodeGraphStatus(res.project.rootPath),
    ]);
    get().setCodeGraphStatus(res.project.rootPath, cgSt);
    void window.partyvibe.partyPublishWorktrees();
    get().setToast(
      cgSt.cliInstalled
        ? `Создан проект "${res.project.name}" (git init, CodeGraph)`
        : `Создан проект "${res.project.name}" (git init)`,
    );
    if (wts[0]) {
      await get().selectWorktree(wts[0]);
    }

    const uiMode = await window.partyvibe.getUiSetupMode().catch(() => get().uiSetupMode);
    set({ uiSetupMode: uiMode });
    if (uiMode === 'ask') {
      set({ uiSetupModalProject: res.project });
    } else if (uiMode === 'full' || uiMode === 'minimal') {
      try {
        const applied = await window.partyvibe.applyProjectUiSetup({
          projectRoot: res.project.rootPath,
          preset: uiMode,
        });
        void get().refreshDiffAndFiles();
        if (!applied.alreadyConfigured) {
          get().setToast(
            `AI UI setup (${uiMode === 'full' ? 'полный набор' : 'дизайн-система'}): создано ${applied.created.length}`,
          );
        }
      } catch {
        // non-fatal during project creation
      }
    }
  },

  removeProject: async (projectId) => {
    if (get().activeWorktree?.projectId === projectId && !(await canDiscardFile(get()))) return;
    const { tuiActivity, worktreesByProject } = get();
    if (
      worktreesByProject[projectId]?.some((w) => tuiActivity.dirtyWorktrees.includes(w.id)) &&
      !(await confirmAction(
        'Неотправленный текст в TUI проекта будет потерян. Удалить проект?',
        undefined,
        'Удалить проект',
      ))
    ) {
      return;
    }
    const projects = await window.partyvibe.removeProject(projectId);
    const active = get().activeWorktree;
    const removedIds = (worktreesByProject[projectId] ?? []).map((w) => w.id);
    const nextPrefs = removeWorktreePrefs(get().worktreePrefsById, removedIds);
    if (nextPrefs !== get().worktreePrefsById) {
      savePersistedWorktreePrefs({
        byWorktree: nextPrefs,
        lastAgent: get().defaultAgent,
        lastOpenCodeModel: get().defaultOpenCodeModel,
      });
    }
    set({ projects, worktreePrefsById: nextPrefs });
    void window.partyvibe.partyPublishWorktrees();
    if (active && active.projectId === projectId) {
      set({ openFileDirty: false });
      await get().selectWorktree(null);
    }
  },

  syncProjectCodeGraph: async (projectRoot) => {
    const prev = get().codeGraphByProjectRoot[projectRoot];
    if (prev?.syncState === 'syncing') return;
    get().setCodeGraphStatus(projectRoot, {
      initialized: prev?.initialized ?? false,
      cliInstalled: prev?.cliInstalled ?? true,
      syncState: 'syncing',
      lastMessage: prev?.initialized ? 'Синхронизация CodeGraph…' : 'Инициализация CodeGraph…',
    });
    const next = await window.partyvibe.syncCodeGraph(projectRoot);
    get().setCodeGraphStatus(projectRoot, next);
    if (next.lastMessage) {
      get().setToast(sanitizeUiErrorText(next.lastMessage, { action: 'синхронизировать CodeGraph' }));
    }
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
    const previous = new Set(get().worktreesByProject[projectId]?.map((w) => w.id));
    try {
      const wts = await window.partyvibe.createWorktree(projectId, trimmed);
      set((s) => ({
        worktreesByProject: { ...s.worktreesByProject, [projectId]: wts },
      }));
      void window.partyvibe.partyPublishWorktrees();
      const created = wts.find((w) => !w.isMain && !previous.has(w.id));
      if (created) {
        await get().createChatSession(created);
        get().setToast(`Создан worktree "${created.name}" (${created.branch})`);
      }
    } catch (err: unknown) {
      get().setToast(formatUiError(err, { action: 'создать worktree' }));
    }
  },

  stopWorktreeProcesses: async (projectId, worktreePath, worktreeId) => {
    const wtId = worktreeId ?? `${projectId}:${worktreePath.toLowerCase()}`;
    const state = get();
    const sessions = state.sessionsByWorktree[wtId] ?? [];
    for (const s of sessions) {
      stoppedAgentRuns.add(runNotificationKey(wtId, s.id));
    }
    try {
      const res = await window.partyvibe.stopWorktreeProcesses(projectId, worktreePath);
      set((s) => {
        const nextQueue = { ...s.promptQueueByChat };
        const nextPaused = { ...s.queuePausedByChat };
        const nextQuestions = { ...s.pendingQuestionsByChat };
        const nextStatusBySession = { ...s.agentStatusBySession };
        for (const sess of s.sessionsByWorktree[wtId] ?? []) {
          delete nextQueue[sess.id];
          delete nextPaused[sess.id];
          delete nextQuestions[sess.id];
          delete nextQuestions[chatKey(sess.id, 'opencode')];
          nextStatusBySession[sess.id] = 'idle';
        }
        return {
          agentStatusByWorktree: { ...s.agentStatusByWorktree, [wtId]: 'idle' },
          agentStatusBySession: nextStatusBySession,
          runningChatByWorktree: { ...s.runningChatByWorktree, [wtId]: undefined },
          promptQueueByChat: nextQueue,
          queuePausedByChat: nextPaused,
          pendingQuestionsByChat: nextQuestions,
        };
      });
      const details = res.stoppedPtys > 0 ? ` (терминалов: ${res.stoppedPtys})` : '';
      get().setToast(`Все процессы и сессии worktree остановлены${details}`);
    } catch (err: unknown) {
      get().setToast(formatUiError(err, { action: 'остановить процессы worktree' }));
    }
  },

  handleModeTurnComplete: (payload) => {
    const state = get();
    const { worktreeId, chatId, mode, state: doneState, eventId, detail } = payload;
    if (shouldShowSystemNotification(notificationVisibility(state), worktreeId, chatId, mode)) {
      const nextAttention = addAttentionChat(
        state.attentionChatKeys,
        attentionChatKey(worktreeId, chatId),
      );
      if (nextAttention !== state.attentionChatKeys) {
        set({ attentionChatKeys: nextAttention });
        if (state.attentionChatKeys.length === 0) setAttentionIndicatorInMain(true);
      }
      const notification = buildAgentDoneNotification({
        worktreeId,
        chatId,
        eventId,
        state: doneState,
        mode,
        detail,
        context: notificationContext(state),
      });
      void window.partyvibe.showNotification?.(notification)?.catch?.(() => {});
    }
    playAgentDone();
  },

  removeWorktree: async (projectId, worktreePath) => {
    if (get().activeWorktree?.path === worktreePath && get().openFileDirty) {
      get().setToast('Сначала сохрани изменения в редакторе');
      return;
    }
    const tree = get().worktreesByProject[projectId]?.find((w) => w.path === worktreePath);
    const hasDirtyTui = Boolean(tree && get().tuiActivity.dirtyWorktrees.includes(tree.id));
    const confirmed = await get().requestConfirm({
      title: 'Удалить worktree?',
      path: worktreePath,
      description: 'Ветка останется в Git.',
      warning: hasDirtyTui ? 'Неотправленный текст в TUI будет потерян.' : undefined,
      confirmLabel: 'Удалить',
      cancelLabel: 'Отмена',
      variant: 'danger',
    });
    if (!confirmed) return;
    // Unmount active worktree UI (watchers, PTYs, TUI panes) before deleting on Windows.
    if (get().activeWorktree?.path === worktreePath) {
      const remaining = (get().worktreesByProject[projectId] ?? []).filter(
        (w) => w.path !== worktreePath,
      );
      await get().selectWorktree(remaining[0] ?? null);
    }
    let force = false;
    let wts: WorktreeInfo[] | null = null;
    while (!wts) {
      try {
        wts = await window.partyvibe.removeWorktree(projectId, worktreePath, force);
      } catch (err) {
        const rawMessage = err instanceof Error ? err.message : String(err);
        const formatted = formatUiError(err, { action: 'удалить worktree', context: 'worktree-remove' });
        const needsForce =
          /modified or untracked|not empty|use --force|несохранённ|неотслеживаем/i.test(rawMessage) ||
          /несохранённ|неотслеживаем/i.test(formatted);
        if (!force && needsForce) {
          const forceConfirmed = await get().requestConfirm({
            title: 'Удалить worktree принудительно?',
            path: worktreePath,
            description:
              'В worktree есть незакоммиченные или неотслеживаемые файлы. Они будут удалены без возможности восстановления.',
            confirmLabel: 'Удалить принудительно',
            cancelLabel: 'Отмена',
            variant: 'danger',
          });
          if (!forceConfirmed) return;
          force = true;
          continue;
        }
        if (
          /EBUSY|EPERM|EACCES|permission denied|resource busy or locked|being used by another process|используется другим процессом/i.test(
            rawMessage,
          ) ||
          /используется другим процессом/i.test(formatted)
        ) {
          const retryConfirmed = await get().requestConfirm({
            title: 'Папка worktree занята другим процессом',
            path: worktreePath,
            description:
              'Агенты, TUI и терминалы PartyVibe уже остановлены. Закройте внешние редакторы, терминалы или Проводник, открытые в этой папке, и повторите попытку.',
            confirmLabel: 'Повторить',
            cancelLabel: 'Отмена',
            variant: 'danger',
          });
          if (!retryConfirmed) return;
          continue;
        }
        get().setToast(formatted);
        return;
      }
    }
    const nextPrefs = tree
      ? removeWorktreePrefs(get().worktreePrefsById, [tree.id])
      : get().worktreePrefsById;
    if (nextPrefs !== get().worktreePrefsById) {
      savePersistedWorktreePrefs({
        byWorktree: nextPrefs,
        lastAgent: get().defaultAgent,
        lastOpenCodeModel: get().defaultOpenCodeModel,
      });
    }
    const hadAttention = get().attentionChatKeys.length > 0;
    set((s) => ({
      worktreesByProject: { ...s.worktreesByProject, [projectId]: wts },
      worktreePrefsById: nextPrefs,
      attentionChatKeys: tree
        ? clearAttentionChatsForWorktree(s.attentionChatKeys, tree.id)
        : s.attentionChatKeys,
    }));
    if (hadAttention && get().attentionChatKeys.length === 0) {
      setAttentionIndicatorInMain(false);
    }
    void window.partyvibe.partyPublishWorktrees();
    if (get().activeWorktree?.path === worktreePath) {
      await get().selectWorktree(wts[0] ?? null);
    }
    get().setToast('Worktree удалён');
  },

  setWorktreeVisibility: async (wt, visibility) => {
    await window.partyvibe.setWorktreeVisibility(wt.path, visibility);
    if (visibility !== 'party' && get().broadcastingWorktreeId === wt.id) get().stopWindowStream();
    const updated = { ...wt, visibility };
    set((s) => ({
      audienceVersion: visibility !== 'party' ? s.audienceVersion + 1 : s.audienceVersion,
      activeWorktree: s.activeWorktree?.id === wt.id ? updated : s.activeWorktree,
      ...(visibility !== 'party' ? { sharedPortsByLocalId: { ...s.sharedPortsByLocalId, [wt.id]: [] } } : {}),
      worktreesByProject: {
        ...s.worktreesByProject,
        [wt.projectId]: (s.worktreesByProject[wt.projectId] ?? []).map((item) =>
          item.id === wt.id ? updated : item,
        ),
      },
    }));
  },

  selectWorktree: async (wt, chat) => {
    const initialState = get();
    const initialSameWorktree = wt && initialState.activeWorktree?.id === wt.id;
    if (initialSameWorktree && !chat) return;
    if (!initialSameWorktree && !(await canDiscardFile(initialState))) return;

    const state = get();
    const sameWorktree = wt && state.activeWorktree?.id === wt.id;
    if (sameWorktree && !chat) return;

    let sessionsByWorktree = state.sessionsByWorktree;
    let activeSessionIdByWorktree = state.activeSessionIdByWorktree;
    let attentionChatKeys = state.attentionChatKeys;
    let worktreePrefsById = state.worktreePrefsById;
    let activePrefs: WorktreePrefs | undefined;

    if (wt) {
      const fallbackAgent = resolveFallbackAgent(state.agents, state.defaultAgent);
      const tuiFallbackAgent = resolveTuiAgent(state.agents, fallbackAgent);
      const existingPrefs = worktreePrefsById[wt.id];
      const list = sessionsByWorktree[wt.id] ?? [];
      const createRequested = chat === 'new' || (typeof chat === 'object' && chat !== null && 'newMode' in chat);
      const requestedNewMode: SessionMode | undefined =
        typeof chat === 'object' && chat !== null && 'newMode' in chat ? chat.newMode : undefined;
      const wanted = createRequested
        ? undefined
        : typeof chat === 'object' && chat !== null && 'id' in chat
          ? chat.id
          : activeSessionIdByWorktree[wt.id];
      let session = list.find((item) => item.id === wanted);
      if (chat && !createRequested && !session) return;
      if (!session && !createRequested) session = list[0];

      let prefs: WorktreePrefs = existingPrefs
        ? reconcileWorktreePrefsWithAgents(existingPrefs, state.agents, fallbackAgent)
        : createDefaultWorktreePrefs(fallbackAgent, {
            chatAgent: sessionAgent(session, state.agents) ?? fallbackAgent,
            tuiFallbackAgent,
            fallbackOpenCodeModel: state.defaultOpenCodeModel,
          });

      let createdFresh = false;
      if (!session) {
        const now = Date.now();
        const mode: SessionMode = requestedNewMode ?? prefs.centerMode ?? 'chat';
        const initialAgent: AgentType =
          mode === 'tui'
            ? (prefs.tuiAgent !== 'pty' ? prefs.tuiAgent : tuiFallbackAgent)
            : mode === 'pty'
              ? prefs.ptyAgent
              : prefs.chatAgent;
        const initialModel = getModelForAgent(prefs, initialAgent, state.defaultOpenCodeModel);
        const newId = list.length ? `sess_${crypto.randomUUID()}` : wt.id;
        session = {
          // The first chat keeps the OpenCode mapping used before multi-session support.
          id: newId,
          threadId: crypto.randomUUID(),
          worktreeId: wt.id,
          title: 'Новая сессия',
          agentType: initialAgent,
          model: initialModel,
          effort: prefs.effort,
          mode,
          handoffGroupId: newId,
          createdAt: now,
          updatedAt: now,
        };
        sessionsByWorktree = { ...sessionsByWorktree, [wt.id]: [session, ...list] };
        createdFresh = true;
      }

      const sessionMode: SessionMode = session.mode ?? 'chat';
      attentionChatKeys = removeAttentionChat(
        attentionChatKeys,
        attentionChatKey(wt.id, session.id),
      );

      if (existingPrefs !== prefs) {
        worktreePrefsById = { ...worktreePrefsById, [wt.id]: prefs };
        savePersistedWorktreePrefs({
          byWorktree: worktreePrefsById,
          lastAgent: state.defaultAgent,
          lastOpenCodeModel: state.defaultOpenCodeModel,
        });
      }
      activePrefs = prefs;

      if (createdFresh) {
        persistSessionToBackend(session);
      }
      if (sessionMode === 'tui') {
        void window.partyvibe.openTuiSession?.(wt.id, session.id)?.catch?.(() => {});
      } else if (sessionMode === 'chat') {
        if (!state.chatEventsBySession[session.id]?.length) {
          const targetSessionId = session.id;
          void window.partyvibe.getSessionEvents?.(targetSessionId).then((evs) => {
            if (!evs || evs.length === 0) return;
            set((s) => ({
              chatEventsBySession: {
                ...s.chatEventsBySession,
                [targetSessionId]: evs,
              },
            }));
          }).catch(() => {});
        }
      }

      if (activeSessionIdByWorktree[wt.id] !== session.id) {
        activeSessionIdByWorktree = { ...activeSessionIdByWorktree, [wt.id]: session.id };
        savePersistedSessions({ sessionsByWorktree, activeSessionIdByWorktree, chatEventsBySession: state.chatEventsBySession });
      }
    }

    const activeSelectedSession = wt
      ? (sessionsByWorktree[wt.id] ?? []).find(
          (item) => item.id === activeSessionIdByWorktree[wt.id],
        )
      : undefined;
    const selection = {
      sessionsByWorktree,
      activeSessionIdByWorktree,
      attentionChatKeys,
      worktreePrefsById,
      ...(activePrefs
        ? deriveActiveWorktreeView(activePrefs, state.defaultOpenCodeModel, activeSelectedSession)
        : {}),
    };
    const attentionCleared = state.attentionChatKeys.length > 0 && attentionChatKeys.length === 0;
    if (sameWorktree) {
      // Changing chats must not close the editor, restart file watches or discard edits.
      set(selection);
      if (attentionCleared) setAttentionIndicatorInMain(false);
      return;
    }
    fileRequest++;
    diffRequest++;
    refreshRequest++;
    if (wt) localStorage.setItem('partyvibe:lastWorktree', wt.id);
    set({
      ...selection,
      activeWorktree: wt,
      activeRemoteWorktree: null,
      diffSummary: [],
      fileTree: [],
      selectedDiffFile: null,
      fileDiffDetail: null,
      remoteDiffError: null,
      openFilePath: null,
      openFileContent: '',
      openFileDirty: false,
      remoteFileError: null,
    });
    if (attentionCleared) setAttentionIndicatorInMain(false);
    void window.partyvibe.partyWatchWorktree(null);
    await window.partyvibe.watchWorktree(
      wt ? { worktreePath: wt.path, worktreeId: wt.id } : null,
    );
    if (wt && get().activeWorktree?.id === wt.id) await get().refreshDiffAndFiles();
  },

  createChatSession: (wt, mode) =>
    mode ? get().selectWorktree(wt, { newMode: mode }) : get().selectWorktree(wt, 'new'),
  attachOpenCodeChat: (wt, chatId, title) => {
    const state = get();
    if (state.activeWorktree?.id !== wt.id) return;
    const now = Date.now();
    const existingPrefs =
      state.worktreePrefsById[wt.id] ??
      createDefaultWorktreePrefs(
        resolveFallbackAgent(state.agents, state.defaultAgent),
        { fallbackOpenCodeModel: state.defaultOpenCodeModel },
      );
    const session: AgentChatSession = {
      id: chatId,
      threadId: crypto.randomUUID(),
      title,
      privateChat: true,
      agentType: 'opencode',
      model: getModelForAgent(existingPrefs, 'opencode', state.defaultOpenCodeModel),
      effort: existingPrefs.effort,
      mode: 'chat',
      handoffGroupId: chatId,
      worktreeId: wt.id,
      createdAt: now,
      updatedAt: now,
    };
    const sessionsByWorktree = { ...state.sessionsByWorktree,
      [wt.id]: [session, ...(state.sessionsByWorktree[wt.id] ?? [])] };
    const activeSessionIdByWorktree = { ...state.activeSessionIdByWorktree, [wt.id]: chatId };
    savePersistedSessions({ sessionsByWorktree, activeSessionIdByWorktree, chatEventsBySession: state.chatEventsBySession });
    persistSessionToBackend(session);
    set({
      sessionsByWorktree,
      activeSessionIdByWorktree,
      ...deriveActiveWorktreeView(existingPrefs, state.defaultOpenCodeModel, session),
    });
  },
  setChatPrivate: (wt, chatId, value) => {
    const state = get();
    if (value) {
      void window.partyvibe.partyStopSharingChat(wt.id, chatId).catch(() =>
        get().setToast('Не удалось остановить публикацию ответа. Останови агента.'));
    }
    const sessionsByWorktree = { ...state.sessionsByWorktree, [wt.id]:
      (state.sessionsByWorktree[wt.id] ?? []).map((item) => item.id === chatId ? { ...item, privateChat: value } : item) };
    savePersistedSessions({ ...state, sessionsByWorktree });
    set({ sessionsByWorktree, audienceVersion: value ? state.audienceVersion + 1 : state.audienceVersion });
  },
  selectChatSession: (wt, id) => get().selectWorktree(wt, { id }),

  deleteChatSession: (worktreeId, sessionId) => {
    if (isActiveAgentStatus(get().agentStatusBySession[sessionId])) {
      get().setToast('Сначала останови агента');
      return;
    }
    const sessions = get().sessionsByWorktree[worktreeId];
    if (!sessions?.some((session) => session.id === sessionId) || sessions.length < 2) return;
    const active = get().activeWorktree?.id === worktreeId && get().activeSessionIdByWorktree[worktreeId] === sessionId;
    void window.partyvibe.newOpenCodeSession(sessionId).catch((err) => get().setToast(formatUiError(err, { action: 'удалить сессию OpenCode', subject: 'OpenCode' })));
    void window.partyvibe.clearAgentSession?.(sessionId)?.catch?.(() => {});
    void window.partyvibe.deleteSession?.(sessionId)?.catch?.(() => {});
    const hadAttention = get().attentionChatKeys.length > 0;
    set((s) => {
      // Promote direct children to root sessions so deleting a parent never loses child handoffs.
      const remaining = (s.sessionsByWorktree[worktreeId] ?? [])
        .filter((x) => x.id !== sessionId)
        .map((x) => (x.parentSessionId === sessionId ? { ...x, parentSessionId: null } : x));
      const nextBySession = { ...s.chatEventsBySession };
      delete nextBySession[sessionId];
      delete nextBySession[`opencode:${sessionId}`];
      const nextStatusBySession = withoutKey(s.agentStatusBySession, sessionId);
      let nextActiveId = s.activeSessionIdByWorktree[worktreeId];
      if (nextActiveId === sessionId) {
        nextActiveId = remaining[0]?.id ?? '';
      }
      const nextSessions = { ...s.sessionsByWorktree, [worktreeId]: remaining };
      const nextActive = { ...s.activeSessionIdByWorktree, [worktreeId]: nextActiveId };
      const nextWorktreeStatus = aggregateWorktreeAgentStatus(
        remaining,
        nextStatusBySession,
        'idle',
      );
      const nextRunningChat = firstRunningSessionIdForWorktree(remaining, nextStatusBySession);
      savePersistedSessions({
        sessionsByWorktree: nextSessions,
        activeSessionIdByWorktree: nextActive,
        chatEventsBySession: nextBySession,
      });
      const nextActiveSession = remaining.find((x) => x.id === nextActiveId);
      const prefs =
        s.worktreePrefsById[worktreeId] ??
        createDefaultWorktreePrefs(
          resolveFallbackAgent(s.agents, s.defaultAgent),
          { fallbackOpenCodeModel: s.defaultOpenCodeModel },
        );
      return {
        sessionsByWorktree: nextSessions,
        activeSessionIdByWorktree: nextActive,
        attentionChatKeys: removeAttentionChat(
          s.attentionChatKeys,
          attentionChatKey(worktreeId, sessionId),
        ),
        chatEventsBySession: nextBySession,
        agentStatusBySession: nextStatusBySession,
        agentStatusByWorktree: { ...s.agentStatusByWorktree, [worktreeId]: nextWorktreeStatus },
        runningChatByWorktree: { ...s.runningChatByWorktree, [worktreeId]: nextRunningChat },
        ...(active && nextActiveSession
          ? deriveActiveWorktreeView(prefs, s.defaultOpenCodeModel, nextActiveSession)
          : {}),
      };
    });
    if (hadAttention && get().attentionChatKeys.length === 0) {
      setAttentionIndicatorInMain(false);
    }
  },

  selectRemoteWorktree: async (rwt, threadId) => {
    const initialMode: RemoteCenterMode = threadId
      ? 'chat'
      : pickBestRemoteCenterMode(rwt, {
          hasTuiTerminal: Boolean(get().remoteTuiTerminalByWorktree[rwt.id]),
          hasPtyTerminal: Boolean(get().remoteTerminalByWorktree[rwt.id]),
        });
    if (get().activeRemoteWorktree?.id === rwt.id) {
      set((s) => ({
        remoteThreadId: threadId ?? null,
        remoteCenterMode: threadId ? 'chat' : s.remoteCenterMode,
      }));
      return;
    }
    if (!(await canDiscardFile(get()))) return;
    fileRequest++;
    diffRequest++;
    refreshRequest++;
    set((s) => ({
      activeWorktree: null,
      activeRemoteWorktree: rwt,
      remoteThreadId: threadId ?? null,
      remoteCenterMode: initialMode,
      remoteUnreadModesByWorktree: withoutKey(s.remoteUnreadModesByWorktree, rwt.id),
      ...(rwt.visibility !== 'party'
        ? {
            remoteTerminalByWorktree: withoutKey(s.remoteTerminalByWorktree, rwt.id),
            remoteTuiTerminalByWorktree: withoutKey(s.remoteTuiTerminalByWorktree, rwt.id),
          }
        : {}),
      diffSummary: rwt.isOnline ? rwt.diffSummary : [],
      selectedDiffFile: null,
      fileDiffDetail: null,
      remoteDiffError: null,
      fileTree: [],
      openFilePath: null,
      openFileContent: '',
      openFileDirty: false,
      remoteFileError: null,
    }));
    await window.partyvibe.watchWorktree(null);
    if (get().activeRemoteWorktree?.id !== rwt.id) return;
    await window.partyvibe.partyWatchWorktree(rwt.id);

    if (rwt.isOnline && get().activeRemoteWorktree?.id === rwt.id) await get().refreshDiffAndFiles();
  },

  partyLogin: async (serverUrl, username, password) => {
    try {
      await window.partyvibe.partyLogin(serverUrl, username, password);
    } catch (err: unknown) {
      get().setToast(formatUiError(err, { action: 'войти' }));
    }
  },

  partyUpdateProfile: async (patch) => {
    try {
      await window.partyvibe.partyUpdateProfile(patch);
      get().setToast('Профиль обновлён');
    } catch (err: unknown) {
      get().setToast(formatUiError(err, { action: 'обновить профиль' }));
    }
  },

  partyLogout: async () => {
    await window.partyvibe.partyLogout();
    get().setToast('Вышел из пати');
  },

  partyVoteRestart: async (requestId, agree) => {
    const { party, relayRestart } = get();
    if (!party?.connected || relayRestart?.requestId !== requestId || relayRestart.phase !== 'pending' ||
        relayRestart.expiresAt <= Date.now() || relayRestart.sending ||
        relayRestart.localVote === false || relayRestart.localVote === agree) return;
    set({ relayRestart: { ...relayRestart, sending: true } });
    const sent = await window.partyvibe.partyVoteRestart(requestId, agree).catch(() => false);
    // Progress, cancellation or even a new proposal may arrive before the IPC reply.
    const current = get().relayRestart;
    if (current?.requestId !== requestId || current.phase !== 'pending') return;
    set({ relayRestart: { ...current, sending: false, localVote: sent ? agree : current.localVote } });
    if (!sent) get().setToast('Не удалось отправить ответ на запрос перезапуска.');
  },

  partySetActiveSpace: async (spaceId) => {
    await window.partyvibe.partySetActiveSpace(spaceId);
  },

  partySendFriendRequest: async (handle) => {
    try {
      await window.partyvibe.partySendFriendRequest(handle);
      get().setToast(`Заявка отправлена: ${handle}`);
    } catch (err: unknown) {
      get().setToast(formatUiError(err, { action: 'отправить запрос в друзья' }));
    }
  },

  partyRespondFriendRequest: async (requestId, action) => {
    try {
      await window.partyvibe.partyRespondFriendRequest(requestId, action);
      get().setToast(action === 'accept' ? 'Друг добавлен' : 'Заявка отклонена');
    } catch (err: unknown) {
      get().setToast(formatUiError(err, { action: 'ответить на заявку в друзья' }));
    }
  },

  partyCreateSpace: async (name) => {
    try {
      await window.partyvibe.partyCreateSpace(name);
      get().setToast(`Пространство "${name}" создано`);
    } catch (err: unknown) {
      get().setToast(formatUiError(err, { action: 'создать пространство' }));
    }
  },

  partyJoinSpace: async (inviteCode) => {
    try {
      await window.partyvibe.partyJoinSpace(inviteCode);
      get().setToast(`Присоединился по коду ${inviteCode.toUpperCase()}`);
    } catch (err: unknown) {
      get().setToast(formatUiError(err, { action: 'войти в пространство' }));
    }
  },

  partyInviteFriend: async (spaceId, friendUserId) => {
    try {
      await window.partyvibe.partyInviteFriend(spaceId, friendUserId);
      get().setToast('Друг добавлен в пространство');
    } catch (err: unknown) {
      get().setToast(formatUiError(err, { action: 'пригласить друга' }));
    }
  },

  partyDeleteSpace: async (spaceId) => {
    try {
      await window.partyvibe.partyDeleteSpace(spaceId);
      get().setToast('Пространство удалено');
    } catch (err: unknown) {
      get().setToast(formatUiError(err, { action: 'удалить пространство' }));
    }
  },

  partyLeaveSpace: async (spaceId) => {
    try {
      await window.partyvibe.partyLeaveSpace(spaceId);
      get().setToast('Вы вышли из пространства');
    } catch (err: unknown) {
      get().setToast(formatUiError(err, { action: 'покинуть пространство' }));
    }
  },

  dismissedPredictionId: null,
  dismissPredictionPill: (predictionId) => set({ dismissedPredictionId: predictionId }),

  partySendChat: async (text) => {
    if (!get().party?.connected) throw new Error('Пати недоступна. Дождись подключения.');
    if (get().relayRestart?.phase === 'approved') {
      throw new Error('Сервер пати перезапускается. Отправь сообщение после подключения.');
    }
    if (text.length > 2000) throw new Error('Сообщение в пати ограничено 2000 символами');
    const spaceId = get().party?.activeSpaceId;
    if (!spaceId || !text.trim()) return;
    await window.partyvibe.partySendChat(spaceId, text);
  },

  partyCreatePrediction: async (opts) => {
    const spaceId = get().party?.activeSpaceId;
    if (!spaceId || !get().party?.connected) {
      get().setToast('Пати недоступна. Дождись подключения.');
      return;
    }
    try {
      await window.partyvibe.partyPredictionCreate({ spaceId, ...opts });
      set({ dismissedPredictionId: null });
    } catch (err) {
      get().setToast(formatUiError(err, { action: 'создать предсказание' }));
    }
  },

  partyBetPrediction: async (predictionId, outcome, amount) => {
    const spaceId = get().party?.activeSpaceId;
    if (!spaceId || !get().party?.connected) {
      get().setToast('Пати недоступна. Дождись подключения.');
      return;
    }
    try {
      await window.partyvibe.partyPredictionBet({ spaceId, predictionId, outcome, amount });
    } catch (err) {
      get().setToast(formatUiError(err, { action: 'сделать ставку' }));
    }
  },

  partyLockPrediction: async (predictionId) => {
    const spaceId = get().party?.activeSpaceId;
    if (!spaceId || !get().party?.connected) return;
    try {
      await window.partyvibe.partyPredictionLock(spaceId, predictionId);
    } catch (err) {
      get().setToast(formatUiError(err, { action: 'закрыть предсказание' }));
    }
  },

  partyResolvePrediction: async (predictionId, winningOutcome) => {
    const spaceId = get().party?.activeSpaceId;
    if (!spaceId || !get().party?.connected) return;
    try {
      await window.partyvibe.partyPredictionResolve(spaceId, predictionId, winningOutcome);
    } catch (err) {
      get().setToast(formatUiError(err, { action: 'завершить предсказание' }));
    }
  },

  partyCancelPrediction: async (predictionId) => {
    const spaceId = get().party?.activeSpaceId;
    if (!spaceId || !get().party?.connected) return;
    try {
      await window.partyvibe.partyPredictionCancel(spaceId, predictionId);
    } catch (err) {
      get().setToast(formatUiError(err, { action: 'отменить предсказание' }));
    }
  },

  bingoOpen: false,
  setBingoOpen: (bingoOpen) =>
    set((s) => ({ bingoOpen, challengeWheelOpen: bingoOpen ? false : s.challengeWheelOpen })),
  challengeWheelOpen: false,
  setChallengeWheelOpen: (challengeWheelOpen) =>
    set((s) => ({ challengeWheelOpen, bingoOpen: challengeWheelOpen ? false : s.bingoOpen })),
  soundboardOpen: false,
  setSoundboardOpen: (soundboardOpen) => set({ soundboardOpen }),
  pendingComposerInsert: null,
  insertIntoComposer: (text) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    set({ pendingComposerInsert: { id: Date.now() + Math.random(), text: trimmed } });
  },
  clearComposerInsert: () => set({ pendingComposerInsert: null }),
  workflowsModalOpen: false,
  workflowsModalInitialRunId: null,
  openWorkflowsModal: (runId) =>
    set({ workflowsModalOpen: true, workflowsModalInitialRunId: runId ?? null }),
  closeWorkflowsModal: () =>
    set({ workflowsModalOpen: false, workflowsModalInitialRunId: null }),
  soundboardSettings: loadSoundboardSettings(),
  soundboardLastEvent: null,
  soundboardCooldownUntil: 0,
  soundboardSpaceCooldownUntil: 0,
  updateSoundboardSettings: (patch) => {
    const next: SoundboardSettings = {
      ...get().soundboardSettings,
      ...patch,
      ...(patch.volume !== undefined
        ? { volume: Math.max(0, Math.min(100, Math.round(patch.volume))) }
        : {}),
    };
    saveSoundboardSettings(next);
    set({ soundboardSettings: next });
  },
  partyPlaySoundboard: (soundId) => {
    const state = get();
    const spaceId = state.voiceSpaceId ?? state.party?.activeSpaceId;
    if (!spaceId || !state.party?.connected) {
      state.setToast('Подключись к пати-комнате, чтобы использовать Soundboard');
      return;
    }
    const now = Date.now();
    if (now < state.soundboardCooldownUntil) return;
    if (now < state.soundboardSpaceCooldownUntil) return;
    set({
      soundboardCooldownUntil: now + SOUNDBOARD_USER_COOLDOWN_MS,
      soundboardSpaceCooldownUntil: now + SOUNDBOARD_SPACE_COOLDOWN_MS,
    });
    window.partyvibe.partySoundboardPlay(spaceId, soundId);
  },

  partyBingoNew: async () => {
    const spaceId = get().party?.activeSpaceId;
    if (!spaceId || !get().party?.connected) {
      get().setToast('Пати недоступна. Дождись подключения.');
      return;
    }
    try {
      await window.partyvibe.partyBingoNew(spaceId);
    } catch (err) {
      get().setToast(formatUiError(err, { action: 'создать бинго' }));
    }
  },

  partyBingoToggle: async (cardId, cellIndex) => {
    const spaceId = get().party?.activeSpaceId;
    if (!spaceId || !get().party?.connected) return;
    try {
      await window.partyvibe.partyBingoToggle(spaceId, cardId, cellIndex);
    } catch (err) {
      get().setToast(formatUiError(err, { action: 'отметить клетку бинго' }));
    }
  },

  partyBingoEdit: async (cardId, cellIndex, text) => {
    const spaceId = get().party?.activeSpaceId;
    if (!spaceId || !get().party?.connected) return;
    try {
      await window.partyvibe.partyBingoEdit(spaceId, cardId, cellIndex, text);
    } catch (err) {
      get().setToast(formatUiError(err, { action: 'изменить бинго' }));
    }
  },

  promptSuggestionsByWorktree: {},
  suggestionsPausedByWorktree: {},
  questionVotesByKey: {},

  toggleSuggestionsPaused: async (worktreeId) => {
    const s = get();
    const fromParty = s.party?.spaces
      .flatMap((sp) => sp.worktrees)
      .find((w) => w.id === worktreeId)?.suggestionsPaused;
    const currentPaused =
      s.suggestionsPausedByWorktree[worktreeId] ?? Boolean(fromParty);
    const nextPaused = !currentPaused;
    set((st) => ({
      suggestionsPausedByWorktree: {
        ...st.suggestionsPausedByWorktree,
        [worktreeId]: nextPaused,
      },
    }));
    if (!s.party?.connected) return;
    try {
      await window.partyvibe.partySetPromptSuggestionsPaused(worktreeId, nextPaused);
    } catch (err) {
      set((st) => ({
        suggestionsPausedByWorktree: {
          ...st.suggestionsPausedByWorktree,
          [worktreeId]: currentPaused,
        },
      }));
      get().setToast(formatUiError(err, { action: 'изменить настройку предложений' }));
    }
  },

  partySuggestPrompt: async (worktreeId, text) => {
    if (!get().party?.connected) {
      throw new Error('Пати недоступна. Дождись подключения.');
    }
    await window.partyvibe.partySuggestPrompt(worktreeId, text);
  },

  partyDismissPromptSuggestion: async (worktreeId, suggestionId) => {
    if (!get().party?.connected) return;
    try {
      await window.partyvibe.partyDismissPromptSuggestion(worktreeId, suggestionId);
    } catch {
      // ignore
    }
  },

  partyVoteQuestionOption: async (opts) => {
    if (!get().party?.connected) return;
    try {
      await window.partyvibe.partyVoteQuestionOption(opts);
    } catch {
      // ignore
    }
  },

  partyChallengeOptIn: async (worktreeId, enabled) => {
    if (!get().party?.connected) {
      get().setToast('Пати недоступна. Дождись подключения.');
      return;
    }
    try {
      await window.partyvibe.partyChallengeOptIn(worktreeId, enabled);
    } catch (err) {
      get().setToast(formatUiError(err, { action: 'включить испытания' }));
    }
  },

  partyChallengeSpin: async (worktreeId) => {
    const spaceId = get().party?.activeSpaceId;
    if (!spaceId || !get().party?.connected) {
      get().setToast('Пати недоступна. Дождись подключения.');
      return;
    }
    try {
      await window.partyvibe.partyChallengeSpin(spaceId, worktreeId);
    } catch (err) {
      get().setToast(formatUiError(err, { action: 'запустить колесо челленджей' }));
    }
  },

  partyChallengeRespond: async (worktreeId, challengeId, action) => {
    const spaceId = get().party?.activeSpaceId;
    if (!spaceId || !get().party?.connected) return;
    try {
      await window.partyvibe.partyChallengeRespond({ spaceId, worktreeId, challengeId, action });
    } catch (err) {
      get().setToast(formatUiError(err, { action: 'ответить на челлендж' }));
    }
  },

  partyChallengeAddItem: async (text) => {
    const spaceId = get().party?.activeSpaceId;
    if (!spaceId || !get().party?.connected) return;
    try {
      await window.partyvibe.partyChallengeAddItem(spaceId, text);
    } catch (err) {
      get().setToast(formatUiError(err, { action: 'добавить пункт челленджа' }));
    }
  },

  partyChallengeRemoveItem: async (itemId) => {
    const spaceId = get().party?.activeSpaceId;
    if (!spaceId || !get().party?.connected) return;
    try {
      await window.partyvibe.partyChallengeRemoveItem(spaceId, itemId);
    } catch (err) {
      get().setToast(formatUiError(err, { action: 'удалить пункт челленджа' }));
    }
  },

  partySendSideComment: async (anchorType, anchorId, text, emoji) => {
    const remote = get().activeRemoteWorktree;
    if (!remote) return false;
    try {
      await window.partyvibe.partySendSideComment({ worktreeId: remote.id, anchorType, anchorId, text, emoji });
      return true;
    } catch (err) {
      get().setToast(formatUiError(err, { action: 'отправить комментарий' }));
      return false;
    }
  },

  setReviewState: (reviewState) => {
    set((s) => ({
      reviewByWorktree: {
        ...s.reviewByWorktree,
        [reviewState.worktreeId]: reviewState,
      },
    }));
  },

  startWorktreeReview: async (opts) => {
    const state = get();
    const wt = state.activeWorktree;
    if (!wt || state.activeRemoteWorktree) return;
    const sessions = state.sessionsByWorktree[wt.id] ?? [];
    const activeId = state.activeSessionIdByWorktree[wt.id];
    const activeSession = sessions.find((s) => s.id === activeId) ?? sessions[0];
    const parentSession =
      activeSession?.sessionKind === 'helper' && activeSession.parentSessionId
        ? sessions.find((s) => s.id === activeSession.parentSessionId) ?? activeSession
        : activeSession;
    if (!parentSession) {
      get().setToast('Нет активной сессии для запуска ревью.');
      return;
    }
    try {
      const next = await window.partyvibe.reviewStart({
        worktreeId: wt.id,
        parentSessionId: parentSession.id,
        ...(opts?.agentType ? { agentType: opts.agentType } : {}),
        ...(opts?.model !== undefined ? { model: opts.model } : {}),
        ...(opts?.effort !== undefined ? { effort: opts.effort } : {}),
      });
      get().setReviewState(next);
    } catch (err) {
      get().setToast(formatUiError(err, { action: 'запустить ревью' }));
    }
  },

  cancelWorktreeReview: async () => {
    const wt = get().activeWorktree;
    if (!wt) return;
    try {
      const next = await window.partyvibe.reviewCancel(wt.id);
      get().setReviewState(next);
    } catch (err) {
      get().setToast(formatUiError(err, { action: 'отменить ревью' }));
    }
  },

  toggleReviewFindingResolved: async (findingId) => {
    const wt = get().activeWorktree;
    if (!wt) return;
    try {
      const next = await window.partyvibe.reviewToggleResolved({
        worktreeId: wt.id,
        findingId,
      });
      get().setReviewState(next);
    } catch (err) {
      get().setToast(formatUiError(err, { action: 'обновить статус замечания' }));
    }
  },

  fixReviewFinding: async (finding) => {
    const state = get();
    const wt = state.activeWorktree;
    if (!wt || state.activeRemoteWorktree) return;
    const sessions = state.sessionsByWorktree[wt.id] ?? [];
    const activeId = state.activeSessionIdByWorktree[wt.id];
    const activeSession = sessions.find((s) => s.id === activeId);
    const reviewParentId = state.reviewByWorktree[wt.id]?.result?.parentSessionId;
    const targetParent =
      (reviewParentId ? sessions.find((s) => s.id === reviewParentId) : undefined) ??
      (activeSession?.sessionKind === 'helper' && activeSession.parentSessionId
        ? sessions.find((s) => s.id === activeSession.parentSessionId)
        : activeSession) ??
      sessions.find((s) => s.sessionKind !== 'helper') ??
      sessions[0];

    if (targetParent && targetParent.id !== activeId) {
      await get().selectWorktree(wt, { id: targetParent.id });
    }
    const prompt = buildFixPromptForFinding(finding);
    await get().sendPrompt(prompt);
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
    const ports = await window.partyvibe.partySharePort(wt.id, port, label).catch((err) => {
      get().setToast(formatUiError(err, { action: 'расшарить порт' }));
      return null;
    });
    if (!ports) return;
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
      get().setToast(formatUiError(err, { action: 'открыть туннель' }));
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
      get().setToast(formatUiError(err, { action: 'забрать worktree друга' }));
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
    const result = await window.partyvibe.partyRespondExec(request.execId, approved);
    set((s) => ({
      pendingExecRequests: s.pendingExecRequests.filter((r) => r.execId !== request.execId),
    }));
    get().setToast(!approved ? 'Запрос отклонён' : result.ok
      ? `Запуск: npm run ${request.scriptName}` : 'Запрос больше недоступен');
  },

  joinVoice: async () => {
    const spaceId = get().party?.activeSpaceId;
    const myUserId = get().party?.user?.id;
    if (!spaceId || !myUserId || !get().party?.connected) return;
    const activeSpace = get().party?.spaces.find((s) => s.id === spaceId);
    const initialServerMuted = Boolean(activeSpace?.voiceMutedUserIds?.includes(myUserId));
    const alreadyInVoice = get().voiceSpaceId === spaceId;
    const request = ++voiceRequest;
    try {
      await voiceManager.join(spaceId, myUserId, undefined, initialServerMuted);
      if (request !== voiceRequest || get().party?.activeSpaceId !== spaceId || !get().party?.connected) return;
      const current = get();
      voiceRosterBaseline.set(spaceId, voiceRosterIds(current.voicePeersBySpace[spaceId], myUserId));
      set({
        voiceSpaceId: spaceId,
        voiceMuted: initialServerMuted,
        voiceServerMuted: initialServerMuted,
        voiceDeafened: false,
      });
      if (!alreadyInVoice) playVoiceJoin();
      get().setToast(
        initialServerMuted
          ? 'Подключён к голосовому каналу (микрофон отключён модератором)'
          : 'Подключён к голосовому каналу (WebRTC)',
      );
    } catch (err: unknown) {
      if (request !== voiceRequest) return;
      get().setToast(formatUiError(err, { action: 'подключиться к голосовому каналу' }));
    }
  },

  leaveVoice: (options) => {
    const spaceId = get().voiceSpaceId;
    const wasInVoice = Boolean(spaceId);
    ++voiceRequest;
    voiceManager.leave();
    if (spaceId) voiceRosterBaseline.delete(spaceId);
    set({ voiceSpaceId: null, voiceMuted: false, voiceServerMuted: false, voiceDeafened: false });
    if (wasInVoice && !options?.silent) playVoiceLeave();
  },

  openNotificationTarget: async (target) => {
    const state = get();
    const worktree =
      state.activeWorktree?.id === target.worktreeId
        ? state.activeWorktree
        : Object.values(state.worktreesByProject)
            .flat()
            .find((item) => item.id === target.worktreeId);
    if (!worktree) return;
    const chat = target.chatId
      ? state.sessionsByWorktree[worktree.id]?.find((item) => item.id === target.chatId)
      : undefined;
    await get().selectWorktree(worktree, chat ? { id: chat.id } : undefined);
    if (!get().activeRemoteWorktree) {
      if (target.mode) {
        if (get().centerMode !== target.mode) {
          get().setCenterMode(target.mode, worktree.id);
        }
      } else if (get().centerMode === 'pty') {
        get().setCenterMode('chat');
      }
      if (
        get().centerMode === 'chat' &&
        chat?.agentType &&
        chat.agentType !== 'pty' &&
        get().selectedAgent !== chat.agentType
      ) {
        get().setSelectedAgent(chat.agentType);
      }
      if (target.requestId && chat) {
        const key = chatKey(chat.id, get().selectedAgent);
        const pending = get().pendingQuestionsByChat[key];
        const index = pending?.findIndex((item) => item.requestId === target.requestId) ?? -1;
        if (pending && index > 0) {
          const question = pending[index]!;
          set((s) => ({
            pendingQuestionsByChat: {
              ...s.pendingQuestionsByChat,
              [key]: [question, ...pending.filter((item) => item.requestId !== target.requestId)],
            },
          }));
        }
      }
    }
  },

  toggleVoiceMute: () => {
    if (get().voiceServerMuted) {
      get().setToast('Микрофон отключён модератором');
      return;
    }
    const next = !get().voiceMuted;
    voiceManager.setMuted(next);
    set({ voiceMuted: next });
  },

  voiceServerMute: (spaceId, targetUserId, muted) => {
    window.partyvibe.partyVoiceServerMute(spaceId, targetUserId, muted);
  },

  voiceKick: (spaceId, targetUserId) => {
    window.partyvibe.partyVoiceKick(spaceId, targetUserId);
  },

  setSpaceRole: (spaceId, targetUserId, role) => {
    window.partyvibe.partySetSpaceRole(spaceId, targetUserId, role);
  },

  kickFromSpace: (spaceId, targetUserId) => {
    window.partyvibe.partyKickFromSpace(spaceId, targetUserId);
  },

  toggleVoiceDeafen: () => {
    const next = !get().voiceDeafened;
    voiceManager.setDeafened(next);
    set({ voiceDeafened: next });
  },

  setVoicePeerVolume: (userId, volume) => {
    voiceManager.setPeerVolume(userId, volume);
    set({ voicePeerAudio: voiceManager.getAllPeerAudio() });
  },

  setVoicePeerLocalMuted: (userId, muted) => {
    voiceManager.setPeerLocalMuted(userId, muted);
    set({ voicePeerAudio: voiceManager.getAllPeerAudio() });
  },

  toggleVoicePeerLocalMute: (userId) => {
    const current = voiceManager.getPeerAudio(userId);
    voiceManager.setPeerLocalMuted(userId, !current.muted);
    set({ voicePeerAudio: voiceManager.getAllPeerAudio() });
  },

  startWindowStream: async (opts) => {
    const wt = get().activeWorktree;
    if (wt?.visibility !== 'party' || !get().party?.connected) return;
    const request = ++streamRequest;
    try {
      await streamManager.startBroadcast({ localWorktreeId: wt.id, ...opts });
      if (request !== streamRequest) return;
      if (get().activeWorktree?.id !== wt.id || get().activeWorktree?.visibility !== 'party') {
        get().stopWindowStream();
        return;
      }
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
      if (request !== streamRequest) return;
      get().setToast(formatUiError(err, { action: 'запустить стрим' }));
    }
  },

  stopWindowStream: () => {
    ++streamRequest;
    streamManager.stopBroadcast();
    if (!get().broadcastingWorktreeId) return;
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

  setStreamVolume: (volume) => {
    const next = streamManager.setVolume(volume);
    set({ streamVolume: next.volume, streamMuted: next.muted });
  },

  setStreamMuted: (muted) => {
    const next = streamManager.setMuted(muted);
    set({ streamVolume: next.volume, streamMuted: next.muted });
  },

  toggleStreamMute: () => {
    const { streamMuted, streamVolume } = get();
    if (streamMuted || streamVolume === 0) {
      if (streamVolume === 0) streamManager.setVolume(50);
      const next = streamManager.setMuted(false);
      set({ streamVolume: next.volume, streamMuted: next.muted });
    } else {
      const next = streamManager.setMuted(true);
      set({ streamVolume: next.volume, streamMuted: next.muted });
    }
  },

  updateWatcherActivity: (activity) => {
    const remote = get().activeRemoteWorktree;
    if (!remote) return;
    void window.partyvibe.partyWatchWorktree({ worktreeId: remote.id, activity });
  },

  refreshDiffAndFiles: async () => {
    const request = ++refreshRequest;
    const remote = get().activeRemoteWorktree;
    if (remote) {
      if (!remote.isOnline) return;
      const selected = get().selectedDiffFile;
      const file = remote.diffSummary.find((f) => f.path === selected?.path) ?? remote.diffSummary[0];
      const diff = get().selectDiffFile(file ?? null);
      if (remote.visibility === 'party') {
        try {
          const tree = await window.partyvibe.partyRemoteFileTree(remote.id);
          if (request === refreshRequest && get().activeRemoteWorktree?.id === remote.id) {
            set({ fileTree: tree, remoteFileError: null });
          }
        } catch (err: unknown) {
          if (request !== refreshRequest || get().activeRemoteWorktree?.id !== remote.id) return;
          set({ remoteFileError: formatUiError(err, { action: 'загрузить список файлов друга' }) });
        }
      }
      await diff;
      return;
    }

    const wt = get().activeWorktree;
    if (!wt) return;
    const [diffSummary, fileTree, freshWorktrees] = await Promise.all([
      window.partyvibe.getDiffSummary(wt.path),
      window.partyvibe.getFileTree(wt.path),
      typeof window.partyvibe.listWorktrees === 'function'
        ? window.partyvibe.listWorktrees(wt.projectId).catch(() => null)
        : Promise.resolve(null),
    ]);
    if (request !== refreshRequest || get().activeWorktree?.id !== wt.id) return;

    const updatedWt = freshWorktrees?.find((item) => item.id === wt.id) ?? null;
    const branchChanged = Boolean(updatedWt && updatedWt.branch !== wt.branch);
    set((state) => ({
      diffSummary,
      fileTree,
      ...(freshWorktrees
        ? {
            worktreesByProject: {
              ...state.worktreesByProject,
              [wt.projectId]: freshWorktrees,
            },
          }
        : {}),
      ...(updatedWt && branchChanged ? { activeWorktree: updatedWt } : {}),
    }));

    if (
      branchChanged &&
      get().party?.connected &&
      typeof window.partyvibe.partyPublishWorktrees === 'function'
    ) {
      void window.partyvibe.partyPublishWorktrees().catch(() => {});
    }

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
    const request = ++diffRequest;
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
        if (request !== diffRequest || get().activeRemoteWorktree?.id !== remote.id) return;
        set({ fileDiffDetail: detail, remoteDiffError: null });
      } catch (err: unknown) {
        if (request !== diffRequest || get().activeRemoteWorktree?.id !== remote.id) return;
        set({
          fileDiffDetail: null,
          remoteDiffError: formatUiError(err, { action: 'загрузить изменения друга' }),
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
    try {
      const detail = await window.partyvibe.getFileDiff(wt.path, file.path, file.status);
      if (request === diffRequest) set({ fileDiffDetail: detail });
    } catch (err) {
      if (request === diffRequest) set({ fileDiffDetail: null, remoteDiffError: formatUiError(err, { action: 'загрузить изменения файла' }) });
    }
  },

  openFile: async (relPath) => {
    if (get().openFilePath === relPath && get().openFileDirty) return;
    if (!(await canDiscardFile(get()))) return;
    const request = ++fileRequest;
    const remote = get().activeRemoteWorktree;
    if (remote) {
      set({ openFilePath: relPath, openFileContent: '', openFileDirty: false, remoteFileError: null });
      try {
        const res = await window.partyvibe.partyRemoteReadFile(remote.id, relPath);
        if (request !== fileRequest || get().activeRemoteWorktree?.id !== remote.id) return;
        set({ openFileContent: res.content, openFileBinary: res.isBinary });
      } catch (err: unknown) {
        if (request !== fileRequest || get().activeRemoteWorktree?.id !== remote.id) return;
        set({
          openFileContent: '',
          openFileBinary: false,
          remoteFileError: formatUiError(err, { action: 'прочитать файл друга' }),
        });
      }
      return;
    }

    const wt = get().activeWorktree;
    if (!wt) return;
    const res = await window.partyvibe.readFile(wt.path, relPath).catch((err) => {
      if (request === fileRequest) get().setToast(formatUiError(err, { action: 'прочитать файл' }));
      return null;
    });
    if (!res || request !== fileRequest) return;
    set({
      openFilePath: relPath,
      openFileContent: res.content,
      openFileBinary: res.isBinary,
      openFileDirty: false,
      remoteFileError: null,
    });
  },

  setOpenFileContent: (content) => {
    ++fileRequest;
    set({ openFileContent: content, openFileDirty: true });
  },

  saveOpenFile: async () => {
    const { activeWorktree, openFilePath, openFileContent } = get();
    if (!activeWorktree || !openFilePath || get().openFileBinary || !get().openFileDirty) return;
    try {
      await window.partyvibe.writeFile(activeWorktree.path, openFilePath, openFileContent);
    } catch (err) {
      get().setToast(formatUiError(err, { action: 'сохранить файл' }));
      return;
    }
    if (get().activeWorktree?.id !== activeWorktree.id || get().openFilePath !== openFilePath ||
        get().openFileContent !== openFileContent) return;
    set({ openFileDirty: false });
    get().setToast(`Сохранено: ${openFilePath}`);
    await get().refreshDiffAndFiles();
  },

  pushAgentEvent: (worktreeId, event, chatId, source) => {
    let shouldDrainChatId: string | null = null;
    let notificationToShow: AgentNotificationPayload | null = null;
    let soundToPlay: 'done' | 'error' | 'question' | null = null;
    let attentionActivated = false;
    const notificationsToClose: string[] = [];
    set((state) => {
      let nextAttentionChatKeys = state.attentionChatKeys;
      // Local replies stay with the chat that sent the prompt, even if the user
      // switched cards mid-turn. Spectator events stay outside local persisted sessions.
      if (chatId && !state.sessionsByWorktree[worktreeId]?.some((s) => s.id === chatId)) return state;
      const key = chatId ? chatKey(chatId, source) : worktreeId;

      if (event.type === 'status') {
        if (chatId && event.runId) {
          if (isActiveAgentStatus(event.state)) {
            activeRunIdBySession.set(chatId, event.runId);
          } else {
            const currentRunId = activeRunIdBySession.get(chatId);
            if (currentRunId && currentRunId !== event.runId) {
              // Ignore late terminal status from a superseded/interrupted run (e.g. after steer).
              return state;
            }
            activeRunIdBySession.delete(chatId);
          }
        } else if (chatId && !isActiveAgentStatus(event.state)) {
          activeRunIdBySession.delete(chatId);
        }
        const wasRunning = Boolean(
          chatId && isActiveAgentStatus(state.agentStatusBySession[chatId]),
        );
        const runKey = chatId ? runNotificationKey(worktreeId, chatId) : '';
        if (chatId && (event.state === 'idle' || event.state === 'error')) {
          const userStopped = runKey ? stoppedAgentRuns.delete(runKey) : false;
          if (wasRunning && !userStopped) {
            if (
              shouldShowSystemNotification(
                notificationVisibility(state),
                worktreeId,
                chatId,
              )
            ) {
              const nextAttention = addAttentionChat(
                state.attentionChatKeys,
                attentionChatKey(worktreeId, chatId),
              );
              if (nextAttention !== state.attentionChatKeys) {
                nextAttentionChatKeys = nextAttention;
                if (state.attentionChatKeys.length === 0) attentionActivated = true;
              }
              notificationToShow = buildAgentDoneNotification({
                worktreeId,
                chatId,
                eventId: event.id,
                state: event.state,
                context: notificationContext(state),
              });
            }
            soundToPlay = event.state === 'error' ? 'error' : 'done';
          }
        } else if (runKey && event.state !== 'waiting_input') {
          stoppedAgentRuns.delete(runKey);
        }
        let queuePausedByChat = state.queuePausedByChat;
        if (chatId) {
          const queued = state.promptQueueByChat[chatId] ?? [];
          if (event.state === 'error' && queued.length > 0) {
            queuePausedByChat = { ...queuePausedByChat, [chatId]: 'error' };
          } else if (
            event.state === 'idle' &&
            !queuePausedByChat[chatId] &&
            queued.some((item) => !item.inboxId && item.status === 'queued')
          ) {
            shouldDrainChatId = chatId;
          }
        }
        const nextStatusBySession = chatId
          ? { ...state.agentStatusBySession, [chatId]: event.state }
          : state.agentStatusBySession;
        const sessions = state.sessionsByWorktree[worktreeId] ?? [];
        const nextWorktreeStatus = chatId
          ? aggregateWorktreeAgentStatus(sessions, nextStatusBySession, event.state)
          : event.state;
        const nextRunningChat = chatId
          ? firstRunningSessionIdForWorktree(sessions, nextStatusBySession)
          : state.runningChatByWorktree[worktreeId];
        const prevTasks = state.backgroundTasksByChat[key];
        const nextBackgroundTasksByChat =
          (event.state === 'idle' || event.state === 'error') &&
          prevTasks?.some((t) => t.kind === 'subagent')
            ? {
                ...state.backgroundTasksByChat,
                [key]: prevTasks.filter((t) => t.kind !== 'subagent'),
              }
            : undefined;
        return {
          agentStatusBySession: nextStatusBySession,
          attentionChatKeys: nextAttentionChatKeys,
          ...(nextBackgroundTasksByChat ? { backgroundTasksByChat: nextBackgroundTasksByChat } : {}),
          ...(chatId
            ? {
                runningChatByWorktree: {
                  ...state.runningChatByWorktree,
                  [worktreeId]: nextRunningChat,
                },
              }
            : {}),
          queuePausedByChat,
          agentStatusByWorktree: {
            ...state.agentStatusByWorktree,
            [worktreeId]: nextWorktreeStatus,
          },
        };
      }

      if (event.type === 'todo_list') {
        return {
          todosByChat: { ...state.todosByChat, [key]: event.items },
        };
      }

      if (event.type === 'background_tasks') {
        return {
          backgroundTasksByChat: { ...state.backgroundTasksByChat, [key]: event.tasks },
        };
      }

      if (event.type === 'question') {
        const existing = (state.pendingQuestionsByChat[key] ?? []).filter(
          (q) => q.requestId !== event.requestId,
        );
        if (chatId) {
          const questionKey = `${worktreeId}:${chatId}:${event.requestId}`;
          if (!notifiedQuestionRuns.has(questionKey)) {
            notifiedQuestionRuns.add(questionKey);
            if (
              shouldShowSystemNotification(
                notificationVisibility(state),
                worktreeId,
                chatId,
              )
            ) {
              const nextAttention = addAttentionChat(
                state.attentionChatKeys,
                attentionChatKey(worktreeId, chatId),
              );
              if (nextAttention !== state.attentionChatKeys) {
                nextAttentionChatKeys = nextAttention;
                if (state.attentionChatKeys.length === 0) attentionActivated = true;
              }
              notificationToShow = buildAgentQuestionNotification({
                worktreeId,
                chatId,
                requestId: event.requestId,
                kind: event.kind,
                question: event.question,
                context: notificationContext(state),
              });
            }
            soundToPlay = 'question';
          }
        }
        return {
          attentionChatKeys: nextAttentionChatKeys,
          pendingQuestionsByChat: {
            ...state.pendingQuestionsByChat,
            [key]: [...existing, event],
          },
        };
      }

      let pendingQuestionsByChat = state.pendingQuestionsByChat;
      if (event.type === 'question_resolved') {
        const existing = state.pendingQuestionsByChat[key];
        if (existing?.some((q) => q.requestId === event.requestId)) {
          pendingQuestionsByChat = {
            ...state.pendingQuestionsByChat,
            [key]: existing.filter((q) => q.requestId !== event.requestId),
          };
        }
        if (chatId) {
          notificationsToClose.push(questionNotificationId(worktreeId, chatId, event.requestId));
          notifiedQuestionRuns.delete(`${worktreeId}:${chatId}:${event.requestId}`);
        }
      }

      const prev = (chatId ? state.chatEventsBySession : state.chatEventsByWorktree)[key] ?? [];
      let next: AgentEvent[] | null = null;

      if (event.type === 'context_usage') {
        // Keep only the latest context_usage snapshot per session so it never crowds out chat turns.
        next = [...prev.filter((e) => e.type !== 'context_usage'), event];
      } else if (event.type === 'assistant_text') {
        const idx = prev.findIndex(
          (e) => e.type === 'assistant_text' && e.messageId === event.messageId && sameRun(e, event),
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
        // Merge only into the immediately preceding thinking block so reasoning steps
        // stay in chronological order between tool calls (#6).
        const lastIdx = prev.length - 1;
        const last = lastIdx >= 0 ? prev[lastIdx] : null;
        if (
          last &&
          last.type === 'thinking' &&
          last.messageId === event.messageId &&
          sameRun(last, event)
        ) {
          next = [...prev];
          next[lastIdx] = { ...last, ts: event.ts, delta: last.delta + event.delta };
        }
      } else if (event.type === 'tool_call') {
        const idx = prev.findIndex((e) => e.type === 'tool_call' && e.callId === event.callId && sameRun(e, event));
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
        const callIdx = prev.findIndex((e) => e.type === 'tool_call' && e.callId === event.callId && sameRun(e, event));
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
      if (!chatId) {
        return {
          pendingQuestionsByChat,
          chatEventsByWorktree: { ...state.chatEventsByWorktree, [worktreeId]: finalList.slice(-500) },
        };
      }

      const chatEventsBySession = { ...state.chatEventsBySession, [key]: finalList };
      let sessionsByWorktree = state.sessionsByWorktree;
      if (event.type === 'user_message') {
        const imageCount = event.attachments?.length ?? 0;
        const fileCount = event.fileAttachments?.length ?? 0;
        const totalAtts = imageCount + fileCount;
        const autoTitle =
          event.text.trim().slice(0, 44) ||
          (totalAtts > 0
            ? fileCount === 1 && imageCount === 0
              ? event.fileAttachments![0]!.name.slice(0, 44)
              : imageCount > 0 && fileCount === 0
                ? imageCount === 1
                  ? 'Изображение'
                  : `Изображения (${imageCount})`
                : `Файлы (${totalAtts})`
            : 'Новая сессия');
        sessionsByWorktree = {
          ...sessionsByWorktree,
          [worktreeId]: sessionsByWorktree[worktreeId]!.map((item) => item.id === chatId ? {
            ...item,
            title: item.title === 'Новая сессия' ? autoTitle : item.title,
            agentType: source ?? state.worktreePrefsById[worktreeId]?.chatAgent ?? state.selectedAgent,
            updatedAt: Date.now(),
          } : item),
        };
      }
      if (event.type === 'user_message' || event.type === 'tool_result' ||
          event.type === 'question_resolved' ||
          (event.type === 'assistant_text' && event.done)) {
        savePersistedSessions({ sessionsByWorktree, activeSessionIdByWorktree: state.activeSessionIdByWorktree,
          chatEventsBySession });
      }
      return { sessionsByWorktree, chatEventsBySession, pendingQuestionsByChat };
    });

    for (const id of notificationsToClose) closeSystemNotification(id);
    if (attentionActivated) setAttentionIndicatorInMain(true);
    if (notificationToShow) showSystemNotification(notificationToShow);
    if (soundToPlay) {
      const sbSettings = get().soundboardSettings;
      const autoSound = resolveAgentAutoSound(soundToPlay, sbSettings);
      if (autoSound) {
        if (!sbSettings.muted && sbSettings.volume > 0) {
          playSoundboardSound(autoSound, sbSettings.volume);
        }
      } else if (soundToPlay === 'question') {
        playAgentQuestion();
      } else {
        playAgentDone();
      }
    }

    if (shouldDrainChatId) {
      const targetChatId = shouldDrainChatId;
      queueMicrotask(() => {
        void get().drainPromptQueue(targetChatId);
      });
    }
  },

  sendPrompt: async (prompt, privateTurn = false, attachments, deliveryOverride) => {
    const state = get();
    const {
      activeWorktree,
      activeSessionIdByWorktree,
      chatEventsBySession,
      runningChatByWorktree,
      selectedAgent,
      selectedModel,
      selectedEffort,
      busySendMode,
    } = state;
    const hasImages = Boolean(attachments && attachments.length > 0);
    if (!activeWorktree || (!prompt.trim() && !hasImages)) return;
    const chatId = activeSessionIdByWorktree[activeWorktree.id];
    if (!chatId) throw new Error('Выбери сессию');

    const share = privateTurn || sensitivePrompt(prompt) ? undefined : currentThreadTarget(state);
    const audience = share && { target: share, version: state.audienceVersion };
    const isThisChatRunning = isActiveAgentStatus(state.agentStatusBySession[chatId]);

    if (isThisChatRunning) {
      const delivery: PromptDelivery =
        deliveryOverride ?? (busySendMode === 'steer' ? 'steer' : 'queue');

      if (selectedAgent === 'opencode') {
        const itemId = crypto.randomUUID();
        const item: QueuedPromptItem = {
          id: itemId,
          chatId,
          worktreeId: activeWorktree.id,
          cwd: activeWorktree.path,
          prompt: prompt.trim(),
          ...(hasImages ? { attachments } : {}),
          privateTurn,
          audience,
          agentType: selectedAgent,
          model: selectedModel.trim(),
          effort: selectedEffort,
          delivery,
          status: 'sending',
          createdAt: Date.now(),
        };
        const currentQueue = get().promptQueueByChat[chatId] ?? [];
        const enq = enqueuePromptItem(currentQueue, item, MAX_PROMPT_QUEUE);
        if (!enq.ok) {
          get().setToast(`Очередь переполнена (максимум ${MAX_PROMPT_QUEUE} сообщений)`);
          throw new Error('Очередь сообщений переполнена');
        }
        set((s) => ({
          promptQueueByChat: { ...s.promptQueueByChat, [chatId]: enq.queue },
        }));
        try {
          const res = await window.partyvibe.runAgentPrompt({
            worktreeId: activeWorktree.id,
            chatId,
            share,
            cwd: activeWorktree.path,
            agentType: selectedAgent,
            prompt: prompt.trim(),
            ...(hasImages ? { attachments } : {}),
            model: selectedModel.trim() || undefined,
            ...(selectedEffort ? { effort: selectedEffort } : {}),
            delivery,
          });
          if (!res.ok) throw new Error('Отправка отменена');
          set((s) => ({
            promptQueueByChat: {
              ...s.promptQueueByChat,
              [chatId]: (s.promptQueueByChat[chatId] ?? []).map((q) =>
                q.id === itemId
                  ? { ...q, status: 'queued', ...(res.inboxId ? { inboxId: res.inboxId } : {}) }
                  : q,
              ),
            },
          }));
          return;
        } catch (err) {
          set((s) => ({
            promptQueueByChat: {
              ...s.promptQueueByChat,
              [chatId]: (s.promptQueueByChat[chatId] ?? []).filter((q) => q.id !== itemId),
            },
          }));
          throw err;
        }
      }

      // CLI agents: steer = stop current run & immediately run new prompt in same session;
      // queue = app-level FIFO queue with snapshot of agent/model/effort.
      if (delivery === 'queue') {
        const item: QueuedPromptItem = {
          id: crypto.randomUUID(),
          chatId,
          worktreeId: activeWorktree.id,
          cwd: activeWorktree.path,
          prompt: prompt.trim(),
          ...(hasImages ? { attachments } : {}),
          privateTurn,
          audience,
          agentType: selectedAgent,
          model: selectedModel.trim(),
          effort: selectedEffort,
          delivery: 'queue',
          status: 'queued',
          createdAt: Date.now(),
        };
        const currentQueue = get().promptQueueByChat[chatId] ?? [];
        const enq = enqueuePromptItem(currentQueue, item, MAX_PROMPT_QUEUE);
        if (!enq.ok) {
          get().setToast(`Очередь переполнена (максимум ${MAX_PROMPT_QUEUE} сообщений)`);
          throw new Error('Очередь сообщений переполнена');
        }
        set((s) => ({
          promptQueueByChat: { ...s.promptQueueByChat, [chatId]: enq.queue },
        }));
        return;
      }

      // CLI steer fallback: interrupt current process and immediately start the new prompt
      markUserStoppedAgent(activeWorktree.id, chatId);
      await window.partyvibe.stopAgent(activeWorktree.id, chatId);
      if (!audienceMatches(get(), audience)) {
        set((s) => stoppedAgentState(s, activeWorktree.id, chatId));
        throw new Error('Аудитория изменилась. Проверь видимость и отправь сообщение заново.');
      }
    }

    const contextTurns = selectedAgent === 'kimi'
      ? extractConversationTurns(chatEventsBySession[chatId] ?? [])
      : undefined;
    const result = await window.partyvibe.runAgentPrompt({
      worktreeId: activeWorktree.id,
      chatId,
      share,
      cwd: activeWorktree.path,
      agentType: selectedAgent,
      prompt: prompt.trim(),
      ...(hasImages ? { attachments } : {}),
      model: selectedModel.trim() || undefined,
      ...(selectedEffort ? { effort: selectedEffort } : {}),
      ...(contextTurns && contextTurns.length > 0 ? { contextTurns } : {}),
      ...(isThisChatRunning ? { delivery: 'steer' as const } : {}),
    });
    if (!result.ok) throw new Error('Отправка отменена');
  },

  removeQueuedPrompt: async (chatId, itemId) => {
    const state = get();
    const queue = state.promptQueueByChat[chatId] ?? [];
    const removed = queue.find((item) => item.id === itemId);
    if (!removed) return null;
    // Returning a queued message to the composer must not make it a live
    // draft in a different audience. Invalidate the composer's captured key.
    const holdDraft = currentThreadTarget(state) && (!removed.audience || !audienceMatches(state, removed.audience));
    if (removed.inboxId) {
      await window.partyvibe.openCodeInboxCancel({ chatId, inboxId: removed.inboxId }).catch(() => {});
    }
    const { queue: nextQueue } = removeQueuedPromptItem(get().promptQueueByChat[chatId] ?? [], itemId);
    set((s) => ({
      promptQueueByChat: { ...s.promptQueueByChat, [chatId]: nextQueue },
      ...(holdDraft ? { audienceVersion: s.audienceVersion + 1 } : {}),
      ...(nextQueue.length === 0 ? { queuePausedByChat: withoutKey(s.queuePausedByChat, chatId) } : {}),
    }));
    return removed;
  },

  promoteQueuedPromptToSteer: async (chatId, itemId) => {
    const queue = get().promptQueueByChat[chatId] ?? [];
    const target = queue.find((item) => item.id === itemId);
    if (!target || target.status === 'sending') return;
    if (!audienceMatches(get(), target.audience)) {
      if (!target.inboxId) {
        set((s) => ({ queuePausedByChat: { ...s.queuePausedByChat, [chatId]: 'stopped' } }));
      }
      get().setToast(AUDIENCE_CHANGED);
      return;
    }

    if (target.inboxId) {
      await window.partyvibe.openCodeInboxUpdate({
        chatId,
        inboxId: target.inboxId,
        delivery: 'steer',
      });
      set((s) => ({
        promptQueueByChat: {
          ...s.promptQueueByChat,
          [chatId]: updateQueuedItemDelivery(s.promptQueueByChat[chatId] ?? [], itemId, 'steer'),
        },
      }));
      return;
    }

    // Keep the item queued while stopping: the audience can change during IPC.
    set((s) => ({ queuePausedByChat: { ...s.queuePausedByChat, [chatId]: 'stopped' } }));
    markUserStoppedAgent(target.worktreeId, chatId);
    await window.partyvibe.stopAgent(target.worktreeId, chatId);
    const { removed, queue: remaining } = removeQueuedPromptItem(get().promptQueueByChat[chatId] ?? [], itemId);
    if (!removed || !audienceMatches(get(), target.audience)) {
      set((s) => stoppedAgentState(s, target.worktreeId, chatId));
      if (removed) get().setToast(AUDIENCE_CHANGED);
      return;
    }
    set((s) => ({
      promptQueueByChat: { ...s.promptQueueByChat, [chatId]: remaining },
      queuePausedByChat: withoutKey(s.queuePausedByChat, chatId),
    }));
    const contextTurns = target.agentType === 'kimi'
      ? extractConversationTurns(get().chatEventsBySession[chatId] ?? [])
      : undefined;
    await window.partyvibe.runAgentPrompt({
      worktreeId: target.worktreeId,
      chatId: target.chatId,
      share: target.audience?.target,
      cwd: target.cwd,
      agentType: target.agentType,
      prompt: target.prompt,
      ...(target.attachments?.length ? { attachments: target.attachments } : {}),
      model: target.model || undefined,
      effort: target.effort,
      ...(contextTurns && contextTurns.length > 0 ? { contextTurns } : {}),
      delivery: 'steer',
    });
  },

  resumePromptQueue: async (chatId) => {
    set((s) => ({
      queuePausedByChat: withoutKey(s.queuePausedByChat, chatId),
    }));
    await get().drainPromptQueue(chatId, true);
  },

  clearPromptQueue: async (chatId) => {
    const queue = get().promptQueueByChat[chatId] ?? [];
    for (const item of queue) {
      if (item.inboxId) {
        void window.partyvibe.openCodeInboxCancel({ chatId, inboxId: item.inboxId }).catch(() => {});
      }
    }
    set((s) => ({
      promptQueueByChat: withoutKey(s.promptQueueByChat, chatId),
      queuePausedByChat: withoutKey(s.queuePausedByChat, chatId),
    }));
  },

  drainPromptQueue: async (chatId, resumed = false) => {
    const state = get();
    if (state.queuePausedByChat[chatId]) return;
    const queue = state.promptQueueByChat[chatId] ?? [];
    const { next, rest } = shiftNextLocalQueuedItem(queue);
    if (!next) return;
    if (isActiveAgentStatus(state.agentStatusBySession[chatId])) return;
    if (!audienceMatches(state, next.audience, resumed)) {
      set((s) => ({ queuePausedByChat: { ...s.queuePausedByChat, [chatId]: 'stopped' } }));
      state.setToast(AUDIENCE_CHANGED);
      return;
    }
    set((s) => ({
      promptQueueByChat: { ...s.promptQueueByChat, [chatId]: rest },
    }));
    const contextTurns = next.agentType === 'kimi'
      ? extractConversationTurns(get().chatEventsBySession[chatId] ?? [])
      : undefined;
    try {
      const res = await window.partyvibe.runAgentPrompt({
        worktreeId: next.worktreeId,
        chatId: next.chatId,
        share: next.audience?.target,
        cwd: next.cwd,
        agentType: next.agentType,
        prompt: next.prompt,
        ...(next.attachments?.length ? { attachments: next.attachments } : {}),
        model: next.model || undefined,
        effort: next.effort,
        ...(contextTurns && contextTurns.length > 0 ? { contextTurns } : {}),
        delivery: next.delivery,
      });
      if (!res.ok) throw new Error('Отправка отменена');
    } catch (err) {
      set((s) => ({
        promptQueueByChat: {
          ...s.promptQueueByChat,
          [chatId]: [next, ...(s.promptQueueByChat[chatId] ?? [])],
        },
        queuePausedByChat: { ...s.queuePausedByChat, [chatId]: 'error' },
      }));
      get().setToast(formatUiError(err, { action: 'отправить сообщение агенту' }));
    }
  },

  handleOpenCodeInbox: (chatId, update) => {
    set((s) => {
      const list = s.promptQueueByChat[chatId] ?? [];
      if (update.type === 'delivered' || update.type === 'cancelled') {
        const nextList = list.filter((item) => item.inboxId !== update.inboxId);
        return {
          promptQueueByChat: { ...s.promptQueueByChat, [chatId]: nextList },
        };
      }
      if (update.type === 'delivery_changed') {
        return {
          promptQueueByChat: {
            ...s.promptQueueByChat,
            [chatId]: list.map((item) =>
              item.inboxId === update.inboxId ? { ...item, delivery: update.delivery } : item,
            ),
          },
        };
      }
      return s;
    });
  },

  replyAgentQuestion: async (opts) => {
    const state = get();
    const isOpenCode = state.selectedAgent === 'opencode';
    const worktreeId = state.activeWorktree?.id;

    if (isOpenCode || opts.kind === 'permission') {
      await window.partyvibe.replyAgentQuestion(opts);
      set((s) => {
        const activeKey = chatKey(opts.chatId, s.selectedAgent);
        const ocKey = chatKey(opts.chatId, 'opencode');
        const next = { ...s.pendingQuestionsByChat };
        for (const k of new Set([activeKey, ocKey, opts.chatId])) {
          if (next[k]) {
            next[k] = next[k]!.filter((q) => q.requestId !== opts.requestId);
          }
        }
        return { pendingQuestionsByChat: next };
      });
      return;
    }

    const key = chatKey(opts.chatId, state.selectedAgent);
    const pending = (state.pendingQuestionsByChat[key] ?? []).find(
      (q) => q.requestId === opts.requestId,
    );
    if (worktreeId) {
      get().pushAgentEvent(
        worktreeId,
        {
          id: `qr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          ts: Date.now(),
          type: 'question_resolved',
          requestId: opts.requestId,
          kind: 'question',
          status: opts.cancelled ? 'cancelled' : 'answered',
          ...(pending?.question ? { question: pending.question } : {}),
          answerSummary: opts.cancelled ? 'Отменено' : opts.answerSummary,
        },
        opts.chatId,
        state.selectedAgent,
      );
    } else {
      set((s) => {
        const next = { ...s.pendingQuestionsByChat };
        if (next[key]) {
          next[key] = next[key]!.filter((q) => q.requestId !== opts.requestId);
        }
        return { pendingQuestionsByChat: next };
      });
    }

    const replyPrompt = (opts.replyText ?? opts.answerSummary ?? '').trim();
    if (!opts.cancelled && replyPrompt) {
      // Question answers must never be placed into the prompt queue:
      // if the worktree is still winding down a turn, steer immediately;
      // otherwise send directly as the next turn.
      const stillRunning = isActiveAgentStatus(get().agentStatusBySession[opts.chatId]);
      await get().sendPrompt(
        replyPrompt,
        false,
        undefined,
        stillRunning ? 'steer' : undefined,
      );
    } else if (opts.cancelled && worktreeId) {
      const remaining = get().pendingQuestionsByChat[key] ?? [];
      if (remaining.length === 0 && get().agentStatusBySession[opts.chatId] === 'waiting_input') {
        set((s) => {
          const nextStatusBySession = { ...s.agentStatusBySession, [opts.chatId]: 'idle' as AgentStatus };
          const sessions = s.sessionsByWorktree[worktreeId] ?? [];
          return {
            agentStatusBySession: nextStatusBySession,
            agentStatusByWorktree: {
              ...s.agentStatusByWorktree,
              [worktreeId]: aggregateWorktreeAgentStatus(sessions, nextStatusBySession, 'idle'),
            },
            runningChatByWorktree: {
              ...s.runningChatByWorktree,
              [worktreeId]: firstRunningSessionIdForWorktree(sessions, nextStatusBySession),
            },
          };
        });
      }
    }
  },

  loadPendingOpenCodeQuestions: async (chatId, cwd) => {
    try {
      const pending = await window.partyvibe.openCodePending({ chatId, cwd });
      if (!pending.length) return;
      const key = chatKey(chatId, 'opencode');
      set((s) => {
        const existing = s.pendingQuestionsByChat[key] ?? [];
        const existingIds = new Set(existing.map((q) => q.requestId));
        const merged = [...existing, ...pending.filter((q) => !existingIds.has(q.requestId))];
        return {
          pendingQuestionsByChat: { ...s.pendingQuestionsByChat, [key]: merged },
        };
      });
    } catch {
      // ignore if session not yet created or service offline
    }
  },

  stopAgent: async () => {
    const { activeWorktree, activeSessionIdByWorktree, runningChatByWorktree } = get();
    if (!activeWorktree) return;
    const chatId =
      activeSessionIdByWorktree[activeWorktree.id] ?? runningChatByWorktree[activeWorktree.id];
    markUserStoppedAgent(activeWorktree.id, chatId);
    await window.partyvibe.stopAgent(activeWorktree.id, chatId);
    set((s) => stoppedAgentState(s, activeWorktree.id, chatId));
  },
}));
