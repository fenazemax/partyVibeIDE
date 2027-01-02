import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { DesktopUpdateState } from './desktop-update';
import type { TuiActivity, TuiAppearance, TuiLaunch } from './tui';
import type { BranchHealthInfo, OpenCodeSessionAction, ThreadTarget } from './collaboration';
import type { StreamDisplayInfo, StreamWindowState } from './stream-window';
import type {
  CliInstallStatus,
  LocalReaderFile,
  LocalReaderWriteResult,
  ReaderFileChangeEvent,
} from './reader';
import type {
  AgentEvent,
  AgentNotificationPayload,
  AgentNotificationTarget,
  AgentType,
  AgentUsageSummary,
  AssignableSpaceRole,
  AutocompleteDownloadProgressEvent,
  AutocompleteModelId,
  AutocompleteModelStatus,
  AutocompleteRequest,
  AutocompleteResult,
  AutocompleteRuntimeStatus,
  AutocompleteSettings,
  AutocompleteSettingsUpdate,
  BrowserState,
  CanvasStroke,
  CodeGraphStatus,
  ComposerCommandOption,
  DesktopCaptureSource,
  DetectedAgent,
  FileDiffDetail,
  DiffFileStatus,
  DiffFileSummary,
  FileTreeEntry,
  GitCommitResult,
  GitCommitSummary,
  GitHubTokenCheckResult,
  GitHubWatcherSettingsUpdate,
  GitHubWatcherSnapshot,
  IceServerConfig,
  MediaReadRpcResult,
  PartyEmoji,
  PartyChatAttachment,
  PartyChatMessage,
  PartyFileUploadProgressEvent,
  PartySessionSnapshot,
  PartyWsServerMsg,
  PredictionOutcomeKey,
  PredictionPresetId,
  ProjectRecord,
  PromptAttachment,
  PromptDelivery,
  PromptImageAttachment,
  ProviderSessionBinding,
  RelayRestart,
  RendererErrorReport,
  SessionMode,
  SharedPort,
  ShellOption,
  SoundboardSoundId,
  StreamInfo,
  TinyAsrAssetId,
  TinyAsrModelStatus,
  UiSetupApplyOptions,
  UiSetupApplyResult,
  UiSetupFilePlanEntry,
  UiSetupInspection,
  UiSetupPreference,
  UnifiedSessionRecord,
  VoiceDictationSettings,
  VoiceDictationSettingsUpdate,
  WatcherActivity,
  WorkflowRunRecord,
  WorkflowRunRequest,
  WorkflowSettingsUpdate,
  WorkflowSnapshot,
  WorkflowValidationResult,
  WorktreeInfo,
  WorktreeMention,
  WorktreeReviewState,
  WorktreeVisibility,
} from '@partyvibe/shared';

export interface SystemInfo {
  platform: string;
  arch: string;
  electron: string;
  node: string;
  chrome: string;
  cdpPort: number;
  tuiEnabled: boolean;
}

export type DesktopRestart = RelayRestart & { localVote?: boolean };

export interface PartyVibeAPI {
  getSystemInfo: () => Promise<SystemInfo>;
  getMinimizeToTray: () => Promise<boolean>;
  setMinimizeToTray: (enabled: boolean) => Promise<boolean>;
  getUiSetupMode: () => Promise<UiSetupPreference>;
  setUiSetupMode: (mode: UiSetupPreference) => Promise<UiSetupPreference>;
  ensureMicPermission: () => Promise<{ granted: boolean; status: string }>;
  sttGetSettings: () => Promise<VoiceDictationSettings>;
  sttUpdateSettings: (patch: VoiceDictationSettingsUpdate) => Promise<VoiceDictationSettings>;
  sttListAssets: () => Promise<TinyAsrModelStatus[]>;
  sttDownloadAssets: (ids: TinyAsrAssetId[]) => Promise<TinyAsrModelStatus[]>;
  sttDeleteAsset: (id: TinyAsrAssetId) => Promise<TinyAsrModelStatus[]>;
  sttReadAsset: (id: TinyAsrAssetId) => Promise<Uint8Array | null>;
  sttTranscribeCloud: (opts: {
    audioBytes: Uint8Array;
    mimeType: string;
    language?: string;
  }) => Promise<{ text: string }>;
  onSttDownloadProgress: (
    cb: (event: { assetId: TinyAsrAssetId; progress: number }) => void,
  ) => () => void;
  autocompleteGetSettings: () => Promise<AutocompleteSettings>;
  autocompleteUpdateSettings: (patch: AutocompleteSettingsUpdate) => Promise<AutocompleteSettings>;
  autocompleteListModels: () => Promise<AutocompleteModelStatus[]>;
  autocompleteGetStatus: () => Promise<AutocompleteRuntimeStatus>;
  autocompleteDownloadModel: (id: AutocompleteModelId) => Promise<AutocompleteModelStatus[]>;
  autocompleteDeleteModel: (id: AutocompleteModelId) => Promise<AutocompleteModelStatus[]>;
  autocompleteUnload: () => Promise<AutocompleteRuntimeStatus>;
  autocompleteComplete: (req: AutocompleteRequest) => Promise<AutocompleteResult>;
  autocompleteCancel: (requestId?: string) => Promise<{ ok: boolean }>;
  autocompleteTest: () => Promise<{ ok: boolean; latencyMs: number; sample: string }>;
  githubWatcherGetSnapshot: () => Promise<GitHubWatcherSnapshot>;
  githubWatcherUpdateSettings: (
    patch: GitHubWatcherSettingsUpdate,
  ) => Promise<GitHubWatcherSnapshot>;
  githubWatcherVerifyToken: (tokenOverride?: string | null) => Promise<GitHubTokenCheckResult>;
  githubWatcherPollNow: () => Promise<GitHubWatcherSnapshot>;
  githubWatcherMarkFailed: (taskId: string) => Promise<GitHubWatcherSnapshot>;
  githubWatcherRetryTask: (taskId: string) => Promise<GitHubWatcherSnapshot>;
  githubWatcherRemoveWorktree: (taskId: string) => Promise<GitHubWatcherSnapshot>;
  onGitHubWatcherState: (cb: (snapshot: GitHubWatcherSnapshot) => void) => () => void;
  workflowsGetSnapshot: (projectId?: string) => Promise<WorkflowSnapshot>;
  workflowsRefresh: (projectId?: string) => Promise<WorkflowSnapshot>;
  workflowsSetEnabled: (workflowId: string, enabled: boolean) => Promise<WorkflowSnapshot>;
  workflowsUpdateSettings: (patch: WorkflowSettingsUpdate) => Promise<WorkflowSnapshot>;
  workflowsRun: (req: WorkflowRunRequest) => Promise<WorkflowRunRecord>;
  workflowsStop: (runId: string) => Promise<{ ok: boolean }>;
  workflowsResume: (runId: string) => Promise<WorkflowRunRecord>;
  workflowsGetRun: (runId: string) => Promise<WorkflowRunRecord | null>;
  workflowsOpenFile: (filePath: string) => Promise<{ ok: boolean }>;
  workflowsValidateFile: (filePath: string) => Promise<WorkflowValidationResult>;
  onWorkflowsState: (cb: (snapshot: WorkflowSnapshot) => void) => () => void;
  onAutocompleteDownloadProgress: (
    cb: (event: AutocompleteDownloadProgressEvent) => void,
  ) => () => void;
  onAutocompleteStatus: (cb: (status: AutocompleteRuntimeStatus) => void) => () => void;
  setWindowTheme: (opts: { themeId?: string; backgroundColor: string; symbolColor: string }) => Promise<{ ok: boolean }>;
  onWindowThemeChanged: (cb: (themeId: string) => void) => () => void;
  openPartyChatWindow: () => Promise<{ open: boolean; alwaysOnTop: boolean }>;
  closePartyChatWindow: () => Promise<{ open: boolean; alwaysOnTop: boolean }>;
  getPartyChatWindowState: () => Promise<{ open: boolean; alwaysOnTop: boolean }>;
  setPartyChatAlwaysOnTop: (enabled: boolean) => Promise<{ open: boolean; alwaysOnTop: boolean }>;
  onPartyChatWindowState: (cb: (state: { open: boolean; alwaysOnTop: boolean }) => void) => () => void;
  listStreamDisplays: () => Promise<StreamDisplayInfo[]>;
  getStreamWindowState: () => Promise<StreamWindowState>;
  moveStreamWindowToDisplay: (opts: {
    displayId?: number;
    fullscreen?: boolean;
  }) => Promise<StreamWindowState>;
  setStreamWindowFullscreen: (enabled: boolean) => Promise<StreamWindowState>;
  setStreamWindowAlwaysOnTop: (enabled: boolean) => Promise<StreamWindowState>;
  onStreamWindowState: (cb: (state: StreamWindowState) => void) => () => void;
  getDesktopUpdate: () => Promise<DesktopUpdateState>;
  checkDesktopUpdate: () => Promise<DesktopUpdateState>;
  openDesktopRelease: () => Promise<void>;
  downloadDesktopUpdate: () => Promise<DesktopUpdateState>;
  installDesktopUpdate: (force?: boolean) => Promise<DesktopUpdateState>;
  updateDesktopNow: (force?: boolean) => Promise<DesktopUpdateState>;
  openDesktopUpdateLog: () => Promise<boolean>;
  onDesktopUpdate: (cb: (state: DesktopUpdateState) => void) => () => void;
  readClipboardText: () => Promise<string>;
  writeClipboardText: (text: string) => Promise<{ ok: boolean }>;
  showNotification: (payload: AgentNotificationPayload) => Promise<boolean>;
  closeNotification: (id: string) => Promise<{ ok: boolean }>;
  setAttentionIndicator: (active: boolean) => Promise<{ ok: boolean }>;
  onNotificationClick: (cb: (target: AgentNotificationTarget) => void) => () => void;
  takePendingNotificationClick: () => Promise<AgentNotificationTarget | null>;

  // Projects & Worktrees
  listProjects: () => Promise<ProjectRecord[]>;
  pickAndAddProject: () => Promise<{
    project: ProjectRecord;
    projects: ProjectRecord[];
  } | null>;
  createNewProject: (name: string) => Promise<{
    project: ProjectRecord;
    projects: ProjectRecord[];
  } | null>;
  removeProject: (projectId: string) => Promise<ProjectRecord[]>;
  getCodeGraphStatus: (projectRoot: string) => Promise<CodeGraphStatus>;
  syncCodeGraph: (projectRoot: string) => Promise<CodeGraphStatus>;
  inspectProjectUiSetup: (projectRoot: string) => Promise<UiSetupInspection>;
  planProjectUiSetup: (opts: UiSetupApplyOptions) => Promise<UiSetupFilePlanEntry[]>;
  applyProjectUiSetup: (opts: UiSetupApplyOptions) => Promise<UiSetupApplyResult>;
  onCodeGraphStatus: (
    cb: (payload: { projectRoot: string; status: CodeGraphStatus }) => void,
  ) => () => void;
  listWorktrees: (projectId: string) => Promise<WorktreeInfo[]>;
  createWorktree: (projectId: string, name: string) => Promise<WorktreeInfo[]>;
  removeWorktree: (
    projectId: string,
    worktreePath: string,
    force?: boolean,
  ) => Promise<WorktreeInfo[]>;
  stopWorktreeProcesses: (
    projectId: string,
    worktreePath: string,
  ) => Promise<{ ok: boolean; stoppedPtys: number; stoppedWatcher: boolean }>;
  setWorktreeVisibility: (
    worktreePath: string,
    visibility: WorktreeVisibility,
  ) => Promise<{ ok: boolean }>;
  watchWorktree: (
    payload: string | { worktreePath: string | null; worktreeId?: string | null } | null,
  ) => Promise<{ ok: boolean }>;
  onWorktreeChanged: (cb: (payload: { worktreePath: string }) => void) => () => void;

  // Git & Files
  branchHealth: (cwd: string, base?: string, fetchRemote?: boolean) => Promise<BranchHealthInfo>;
  getDiffSummary: (worktreePath: string) => Promise<DiffFileSummary[]>;
  gitLog: (cwd: string) => Promise<GitCommitSummary[]>;
  gitCommit: (opts: {
    cwd: string;
    message: string;
    stageAll?: boolean;
  }) => Promise<GitCommitResult>;
  getFileDiff: (
    worktreePath: string,
    relPath: string,
    status: DiffFileStatus,
  ) => Promise<FileDiffDetail>;
  getFileTree: (worktreePath: string) => Promise<FileTreeEntry[]>;
  readFile: (
    worktreePath: string,
    relPath: string,
  ) => Promise<{ content: string; isBinary: boolean }>;
  writeFile: (
    worktreePath: string,
    relPath: string,
    content: string,
  ) => Promise<{ ok: boolean }>;
  readerReadFile: (filePath: string) => Promise<LocalReaderFile>;
  readerWriteFile: (filePath: string, content: string) => Promise<LocalReaderWriteResult>;
  readerPickFiles: () => Promise<string[]>;
  readerWatchFiles: (paths: string[]) => Promise<{ ok: boolean }>;
  readerReadImage: (
    baseFilePath: string,
    src: string,
  ) => Promise<{ dataUrl: string; mimeType: string } | null>;
  takePendingReaderOpenFiles: () => Promise<string[]>;
  onReaderOpenFiles: (cb: (paths: string[]) => void) => () => void;
  onReaderFileChanged: (cb: (event: ReaderFileChangeEvent) => void) => () => void;
  getCliInstallStatus: () => Promise<CliInstallStatus>;
  installCliInPath: () => Promise<CliInstallStatus>;
  uninstallCliFromPath: () => Promise<CliInstallStatus>;
  openInEditor: (path: string, editor?: 'code' | 'cursor') => Promise<{ ok: boolean }>;
  openPath: (targetPath: string) => Promise<{ ok: boolean }>;
  openAttachment: (targetPath: string) => Promise<{ ok: boolean }>;
  openAgentMedia: (opts: {
    mediaId?: string;
    worktreeId?: string;
    relPath?: string;
  }) => Promise<{ ok: boolean }>;
  getPathForFile: (file: File) => string;
  openExternal: (url: string) => Promise<{ ok: boolean }>;
  confirmDialog: (opts: {
    message: string;
    detail?: string;
    confirmLabel?: string;
    cancelLabel?: string;
  }) => Promise<boolean>;
  reportRendererError: (report: RendererErrorReport) => void;

  // Agents
  detectAgents: () => Promise<DetectedAgent[]>;
  getAgentsUsage: (forceRefresh?: boolean) => Promise<AgentUsageSummary[]>;
  openCodeLogin: () => Promise<{ ok: boolean }>;
  openCodeDisconnect: () => Promise<{ ok: boolean }>;
  fetchAgentModels: (
    agentType: AgentType,
    forceRefresh?: boolean,
    cwd?: string,
  ) => Promise<
    Array<{
      id: string;
      label: string;
      contextWindow?: number;
      efforts?: string[];
      defaultEffort?: string;
    }>
  >;
  openCodeHistory: (id: string, cwd: string) => Promise<AgentEvent[]>;
  openCodeCommands: (cwd: string) => Promise<Array<{ name: string; description?: string }>>;
  composerCommands: (
    agentType: AgentType,
    cwd: string,
  ) => Promise<ComposerCommandOption[]>;
  composerFiles: (cwd: string) => Promise<WorktreeMention[]>;
  openCodeSessions: (cwd: string, archived: boolean, search: string) =>
    Promise<Array<{ id: string; title: string; updated: number; busy: boolean }>>;
  manageOpenCodeSession: (cwd: string, input: OpenCodeSessionAction) => Promise<void>;
  newOpenCodeSession: (id: string) => Promise<void>;
  openCodeInboxUpdate: (opts: {
    chatId: string;
    inboxId: string;
    delivery: PromptDelivery;
  }) => Promise<{ ok: boolean }>;
  openCodeInboxCancel: (opts: { chatId: string; inboxId: string }) => Promise<{ ok: boolean }>;
  openCodePending: (opts: {
    chatId: string;
    cwd: string;
  }) => Promise<Array<Extract<AgentEvent, { type: 'question' }>>>;
  onOpenCodeInbox: (
    cb: (payload: {
      chatId: string;
      update:
        | { type: 'enqueued'; inboxId: string; delivery: PromptDelivery; text: string }
        | { type: 'delivered'; inboxId: string }
        | { type: 'cancelled'; inboxId: string }
        | { type: 'delivery_changed'; inboxId: string; delivery: PromptDelivery };
    }) => void,
  ) => () => void;
  replyAgentQuestion: (opts: {
    chatId: string;
    requestId: string;
    kind: 'question' | 'permission';
    decision?: 'once' | 'always' | 'reject';
    answer?: Record<string, string | number | boolean | string[]>;
    answerSummary?: string;
    cancelled?: boolean;
    message?: string;
  }) => Promise<{ ok: boolean }>;
  clearAgentSession: (chatId: string) => Promise<{ ok: boolean }>;
  runAgentPrompt: (opts: {
    worktreeId: string;
    chatId: string;
    share?: ThreadTarget;
    cwd: string;
    agentType: AgentType;
    prompt: string;
    attachments?: PromptAttachment[];
    model?: string;
    effort?: string;
    contextTurns?: Array<{ role: 'user' | 'assistant'; text: string }>;
    delivery?: PromptDelivery;
  }) => Promise<{ ok: boolean; inboxId?: string; delivery?: PromptDelivery }>;
  stopAgent: (worktreeId: string, chatId?: string) => Promise<{ ok: boolean }>;
  onAgentEvent: (
    cb: (payload: { worktreeId: string; chatId: string; event: AgentEvent; source?: AgentType }) => void,
  ) => () => void;
  onModeTurnComplete: (
    cb: (payload: {
      worktreeId: string;
      chatId: string;
      mode: 'tui' | 'pty';
      state: 'idle' | 'error';
      eventId: string;
      detail?: string;
    }) => void,
  ) => () => void;

  // Unified Sessions & Handoff
  listSessions: (worktreeId?: string) => Promise<UnifiedSessionRecord[]>;
  upsertSession: (session: UnifiedSessionRecord) => Promise<UnifiedSessionRecord>;
  updateSession: (
    sessionId: string,
    patch: Partial<Pick<UnifiedSessionRecord, 'title' | 'mode' | 'agentType' | 'model' | 'effort' | 'privateChat' | 'updatedAt'>>,
  ) => Promise<UnifiedSessionRecord | null>;
  deleteSession: (sessionId: string) => Promise<{ ok: boolean }>;
  getSessionEvents: (sessionId: string, limit?: number) => Promise<AgentEvent[]>;
  appendSessionEvent: (sessionId: string, event: AgentEvent) => Promise<{ ok: boolean }>;
  replaceSessionEvents: (sessionId: string, events: AgentEvent[]) => Promise<{ ok: boolean }>;
  handoffSession: (opts: {
    sourceSessionId: string;
    targetMode: SessionMode;
    targetAgentType?: AgentType;
    terminalContextText?: string;
    forceNew?: boolean;
    hasActiveProcess?: boolean;
  }) => Promise<{
    session: UnifiedSessionRecord;
    events: AgentEvent[];
    reused: boolean;
    switchedInPlace: boolean;
  }>;
  listProviderSessions: (sessionId: string) => Promise<ProviderSessionBinding[]>;
  listHelpers: (parentSessionId: string) => Promise<Array<{
    id: string;
    parentSessionId: string;
    worktreeId: string;
    title: string;
    agentType: AgentType;
    model?: string;
    status: 'running' | 'completed' | 'failed' | 'blocked' | 'closed';
    running: boolean;
    idleSeconds: number;
    possiblyStuck: boolean;
    summary?: string;
  }>>;
  closeHelper: (opts: { parentSessionId?: string; helperId: string }) => Promise<{ ok: boolean; closedId?: string }>;
  spawnHelper: (opts: {
    parentSessionId: string;
    title: string;
    prompt: string;
    agentType?: AgentType;
    model?: string;
    isolated?: boolean;
  }) => Promise<{ id: string; title: string; status: string }>;
  migrateLegacySessions: (payload: {
    sessionsByWorktree: Record<string, Array<{
      id: string;
      worktreeId: string;
      title: string;
      agentType: AgentType;
      threadId?: string;
      privateChat?: boolean;
      mode?: SessionMode;
      createdAt?: number;
      updatedAt?: number;
    }>>;
    chatEventsBySession: Record<string, AgentEvent[]>;
    worktreePrefsById?: Record<
      string,
      { chatAgent?: AgentType; tuiAgent?: AgentType; ptyAgent?: AgentType }
    >;
    activeSessionIdByWorktree?: Record<string, string>;
  }) => Promise<{ importedSessions: number; reconciledSessions?: number }>;
  onSessionsChanged: (
    cb: (payload: { worktreeId: string; sessions: UnifiedSessionRecord[]; activeSessionId?: string }) => void,
  ) => () => void;
  onSessionHandoff: (
    cb: (payload: {
      session: UnifiedSessionRecord;
      events: AgentEvent[];
      reused: boolean;
      switchedInPlace: boolean;
    }) => void,
  ) => () => void;

  // PTY
  spawnTui: (opts: TuiLaunch) => Promise<{ ok: boolean; pid: number; shell: string }>;
  openTuiSession: (worktreeId: string, sessionId: string) => Promise<{ ok: boolean }>;
  selectTuiAgent: (id: string, agentType: AgentType) => Promise<void>;
  pasteTui: (id: string, text?: string) => void;
  pickTuiAttachments: (id: string) => Promise<{ ok: boolean; error?: string }>;
  attachTuiFiles: (id: string, paths: string[]) => Promise<{ ok: boolean; error?: string }>;
  onTuiNotice: (cb: (message: string) => void) => () => void;
  onTuiAppearance: (cb: (appearance: TuiAppearance) => void) => () => void;
  onTuiActivity: (cb: (activity: TuiActivity) => void) => () => void;
  listShells: () => Promise<ShellOption[]>;
  spawnPty: (opts: {
    id: string;
    cwd?: string;
    cols?: number;
    rows?: number;
    agentType?: AgentType;
    shellId?: string;
    localWorktreeId?: string;
    shareWithParty?: boolean;
    chatSessionId?: string;
    resumeProviderSessionId?: string;
  }) => Promise<{ ok: boolean; pid: number; shell: string; resumedSessionId?: string | null }>;
  capturePtyBuffer: (id: string) => Promise<string>;
  writePty: (id: string, data: string) => void;
  resizePty: (id: string, cols: number, rows: number) => void;
  setActiveSharedPty: (id: string) => void;
  killPty: (id: string) => void;
  onPtyData: (cb: (payload: { id: string; data: string }) => void) => () => void;
  onPtyExit: (cb: (payload: { id: string; exitCode: number; message?: string }) => void) => () => void;

  // Embedded Browser
  setBrowserBounds: (rect: {
    x: number;
    y: number;
    width: number;
    height: number;
    visible: boolean;
  }) => Promise<{ ok: boolean }>;
  navigateBrowser: (url: string) => Promise<BrowserState | undefined>;
  browserBack: () => Promise<void>;
  browserForward: () => Promise<void>;
  browserReload: () => Promise<void>;
  browserDevTools: () => Promise<void>;
  getBrowserState: () => Promise<BrowserState | undefined>;
  onBrowserState: (cb: (state: BrowserState) => void) => () => void;

  // Party Online v0.2 - v0.5
  partyGetSnapshot: () => Promise<PartySessionSnapshot & { relayRestart: DesktopRestart | null }>;
  partyVoteRestart: (requestId: string, agree: boolean) => Promise<boolean>;
  partyGetIceServers: () => Promise<IceServerConfig[]>;
  partyLogin: (
    serverUrl: string,
    username: string,
    password?: string,
  ) => Promise<PartySessionSnapshot>;
  partyUpdateProfile: (patch: {
    username?: string;
    statusText?: string;
    avatarColor?: string;
    password?: string;
    avatarDataUrl?: string | null;
    anonymousMode?: boolean;
    regenerateAnonymousName?: boolean;
  }) => Promise<PartySessionSnapshot>;
  partyLogout: () => Promise<PartySessionSnapshot>;
  partySetActiveSpace: (spaceId: string | null) => Promise<PartySessionSnapshot>;
  partySendFriendRequest: (handle: string) => Promise<void>;
  partyRespondFriendRequest: (requestId: string, action: 'accept' | 'decline') => Promise<void>;
  partyCreateSpace: (name: string) => Promise<string>;
  partyJoinSpace: (inviteCode: string) => Promise<string>;
  partyInviteFriend: (spaceId: string, friendUserId: string) => Promise<void>;
  partyDeleteSpace: (spaceId: string) => Promise<void>;
  partyLeaveSpace: (spaceId: string) => Promise<void>;
  partyPublishWorktrees: () => Promise<void>;
  partyWatchWorktree: (
    payload: string | { worktreeId: string | null; activity?: WatcherActivity } | null,
  ) => Promise<{ ok: boolean }>;
  partySendChat: (spaceId: string, text: string) => Promise<{ ok: boolean }>;
  partySendVoiceNote: (opts: {
    spaceId: string;
    audioBase64: string;
    mimeType: string;
    durationMs: number;
    waveform: number[];
  }) => Promise<{ ok: boolean }>;
  partyFetchVoiceNote: (
    spaceId: string,
    noteId: string,
  ) => Promise<{ audioBase64: string; mimeType: string }>;
  partyUploadEmoji: (opts: {
    spaceId: string;
    name: string;
    imageBase64: string;
  }) => Promise<PartyEmoji>;
  partyDeleteEmoji: (spaceId: string, emojiId: string) => Promise<{ ok: boolean }>;
  partyFetchEmoji: (
    spaceId: string,
    emojiId: string,
  ) => Promise<{ imageBase64: string; mimeType: string }>;
  partyUploadChatFile: (opts: {
    uploadId: string;
    spaceId: string;
    fileName: string;
    mimeType: string;
    filePath?: string;
    bytes?: Uint8Array;
  }) => Promise<PartyChatAttachment>;
  partyCancelChatFileUpload: (uploadId: string) => Promise<{ ok: boolean }>;
  partyDeletePendingChatFile: (spaceId: string, fileId: string) => Promise<{ ok: boolean }>;
  partySendChatWithAttachments: (opts: {
    spaceId: string;
    text: string;
    attachmentIds: string[];
  }) => Promise<{ ok: boolean; message: PartyChatMessage }>;
  partyFetchChatFile: (
    spaceId: string,
    fileId: string,
  ) => Promise<
    | { ok: true; bytes: Uint8Array; mimeType: string }
    | { ok: false; expired: boolean; error: string }
  >;
  partySaveChatFile: (opts: {
    spaceId: string;
    fileId: string;
    fileName: string;
  }) => Promise<
    | { ok: true; filePath: string; bytesWritten: number }
    | { ok: false; canceled?: boolean; expired?: boolean; error?: string }
  >;
  onPartyFileUploadProgress: (
    cb: (event: PartyFileUploadProgressEvent) => void,
  ) => () => void;
  partyPredictionCreate: (opts: {
    spaceId: string;
    preset: PredictionPresetId;
    question: string;
    optionA: string;
    optionB: string;
    targetWorktreeId?: string;
    lockSeconds?: number;
  }) => Promise<{ ok: boolean }>;
  partyPredictionBet: (opts: {
    spaceId: string;
    predictionId: string;
    outcome: PredictionOutcomeKey;
    amount: number;
  }) => Promise<{ ok: boolean }>;
  partyPredictionLock: (spaceId: string, predictionId: string) => Promise<{ ok: boolean }>;
  partyPredictionResolve: (
    spaceId: string,
    predictionId: string,
    winningOutcome: PredictionOutcomeKey,
  ) => Promise<{ ok: boolean }>;
  partyPredictionCancel: (spaceId: string, predictionId: string) => Promise<{ ok: boolean }>;
  partyBingoNew: (spaceId: string) => Promise<{ ok: boolean }>;
  partyBingoToggle: (spaceId: string, cardId: string, cellIndex: number) => Promise<{ ok: boolean }>;
  partyBingoEdit: (
    spaceId: string,
    cardId: string,
    cellIndex: number,
    text: string,
  ) => Promise<{ ok: boolean }>;
  partySuggestPrompt: (worktreeId: string, text: string) => Promise<{ ok: boolean }>;
  partyDismissPromptSuggestion: (
    worktreeId: string,
    suggestionId: string,
  ) => Promise<{ ok: boolean }>;
  partySetPromptSuggestionsPaused: (
    worktreeId: string,
    paused: boolean,
  ) => Promise<{ ok: boolean }>;
  partyVoteQuestionOption: (opts: {
    worktreeId: string;
    requestId: string;
    fieldKey: string;
    optionValue: string;
    multiple?: boolean;
  }) => Promise<{ ok: boolean }>;
  partyChallengeOptIn: (worktreeId: string, enabled: boolean) => Promise<{ ok: boolean }>;
  partyChallengeSpin: (spaceId: string, worktreeId: string) => Promise<{ ok: boolean }>;
  partyChallengeRespond: (opts: {
    spaceId: string;
    worktreeId: string;
    challengeId: string;
    action: 'accept' | 'skip' | 'complete';
  }) => Promise<{ ok: boolean }>;
  partyChallengeAddItem: (spaceId: string, text: string) => Promise<{ ok: boolean }>;
  partyChallengeRemoveItem: (spaceId: string, itemId: string) => Promise<{ ok: boolean }>;
  partyDraft: (target: ThreadTarget, text: string) => Promise<boolean>;
  partyRefreshThreadHistory: (worktreeId: string) => Promise<void>;
  partyStopSharingChat: (worktreeId: string, chatId: string) => Promise<void>;
  partySendSideComment: (opts: {
    worktreeId: string;
    anchorType: 'message' | 'diff_line';
    anchorId: string;
    text: string;
    emoji?: string;
  }) => Promise<{ ok: boolean }>;
  partyRemoteFileTree: (targetWorktreeId: string) => Promise<FileTreeEntry[]>;
  partyRemoteReadFile: (
    targetWorktreeId: string,
    relPath: string,
  ) => Promise<{ content: string; isBinary: boolean }>;
  partyRemoteReadMedia: (opts: {
    targetWorktreeId: string;
    mediaId?: string;
    relPath?: string;
    offset?: number;
    length?: number;
  }) => Promise<MediaReadRpcResult>;
  partyRemoteFileDiff: (
    targetWorktreeId: string,
    relPath: string,
    status: DiffFileStatus,
  ) => Promise<FileDiffDetail>;
  partyGetSharedPorts: (localWorktreeId: string) => Promise<SharedPort[]>;
  partySharePort: (localWorktreeId: string, port: number, label?: string) => Promise<SharedPort[]>;
  partyUnsharePort: (localWorktreeId: string, port: number) => Promise<SharedPort[]>;
  partyOpenTunnel: (targetWorktreeId: string, port: number) => Promise<{ localUrl: string }>;
  partyCheckoutRemoteSnapshot: (targetWorktreeId: string) => Promise<{
    project: ProjectRecord;
    projects: ProjectRecord[];
    fileCount: number;
    truncated: boolean;
  }>;
  partyCanvasStroke: (stroke: Omit<CanvasStroke, 'authorId' | 'authorHandle'>) => void;
  partyCanvasCursor: (worktreeId: string, x: number, y: number) => void;
  partyCanvasClear: (worktreeId: string) => void;
  partyCanvasPinAdd: (opts: {
    worktreeId: string;
    id: string;
    x: number;
    y: number;
    text: string;
  }) => void;
  partyCanvasPinDelete: (worktreeId: string, pinId: string) => void;
  partyRequestExec: (targetWorktreeId: string, scriptName: string) => Promise<{ ok: boolean }>;
  partyRespondExec: (execId: string, approved: boolean) => Promise<{ ok: boolean }>;
  partyVoiceJoin: (spaceId: string, muted?: boolean) => void;
  partyVoiceLeave: (spaceId: string) => void;
  partyVoiceMute: (spaceId: string, muted: boolean) => void;
  partyVoiceServerMute: (spaceId: string, targetUserId: string, muted: boolean) => void;
  partyVoiceKick: (spaceId: string, targetUserId: string) => void;
  partySetSpaceRole: (spaceId: string, targetUserId: string, role: AssignableSpaceRole) => void;
  partyKickFromSpace: (spaceId: string, targetUserId: string) => void;
  partySoundboardPlay: (spaceId: string, soundId: SoundboardSoundId) => void;
  partyVoiceSignal: (opts: {
    spaceId: string;
    targetUserId: string;
    signalType: 'offer' | 'answer' | 'ice';
    payload: unknown;
  }) => void;
  desktopListSources: () => Promise<DesktopCaptureSource[]>;
  partyStreamStatus: (localWorktreeId: string, streamInfo: StreamInfo | null) => void;
  partyStreamWatch: (targetWorktreeId: string) => void;
  partyStreamUnwatch: (targetWorktreeId: string) => void;
  partyStreamSignal: (opts: {
    targetUserId: string;
    worktreeId: string;
    signalType: 'offer' | 'answer' | 'ice';
    payload: unknown;
  }) => void;
  onPartySnapshot: (cb: (snapshot: PartySessionSnapshot) => void) => () => void;
  onPartyEvent: (cb: (msg: PartyWsServerMsg) => void) => () => void;

  // Code Review (REVIEW.md)
  reviewGetState: (worktreeId: string) => Promise<WorktreeReviewState>;
  reviewStart: (opts: {
    worktreeId: string;
    parentSessionId: string;
    agentType?: AgentType;
    model?: string;
    effort?: string;
  }) => Promise<WorktreeReviewState>;
  reviewCancel: (worktreeId: string) => Promise<WorktreeReviewState>;
  reviewToggleResolved: (opts: {
    worktreeId: string;
    findingId: string;
  }) => Promise<WorktreeReviewState>;
  onReviewState: (cb: (state: WorktreeReviewState) => void) => () => void;
}

const api: PartyVibeAPI = {
  branchHealth: (cwd, base, fetchRemote) => ipcRenderer.invoke('git:branchHealth', cwd, base, fetchRemote),
  getSystemInfo: () => ipcRenderer.invoke('system:info'),
  getMinimizeToTray: () => ipcRenderer.invoke('settings:getMinimizeToTray'),
  setMinimizeToTray: (enabled: boolean) => ipcRenderer.invoke('settings:setMinimizeToTray', enabled),
  getUiSetupMode: () => ipcRenderer.invoke('settings:getUiSetupMode'),
  setUiSetupMode: (mode: UiSetupPreference) => ipcRenderer.invoke('settings:setUiSetupMode', mode),
  ensureMicPermission: () => ipcRenderer.invoke('voice:ensureMicPermission'),
  sttGetSettings: () => ipcRenderer.invoke('stt:getSettings'),
  sttUpdateSettings: (patch) => ipcRenderer.invoke('stt:updateSettings', patch),
  sttListAssets: () => ipcRenderer.invoke('stt:listAssets'),
  sttDownloadAssets: (ids) => ipcRenderer.invoke('stt:downloadAssets', ids),
  sttDeleteAsset: (id) => ipcRenderer.invoke('stt:deleteAsset', id),
  sttReadAsset: (id) => ipcRenderer.invoke('stt:readAsset', id),
  sttTranscribeCloud: (opts) => ipcRenderer.invoke('stt:transcribeCloud', opts),
  onSttDownloadProgress: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      event: { assetId: TinyAsrAssetId; progress: number },
    ) => cb(event);
    ipcRenderer.on('stt:downloadProgress', listener);
    return () => ipcRenderer.removeListener('stt:downloadProgress', listener);
  },
  autocompleteGetSettings: () => ipcRenderer.invoke('autocomplete:getSettings'),
  autocompleteUpdateSettings: (patch) => ipcRenderer.invoke('autocomplete:updateSettings', patch),
  autocompleteListModels: () => ipcRenderer.invoke('autocomplete:listModels'),
  autocompleteGetStatus: () => ipcRenderer.invoke('autocomplete:getStatus'),
  autocompleteDownloadModel: (id) => ipcRenderer.invoke('autocomplete:downloadModel', id),
  autocompleteDeleteModel: (id) => ipcRenderer.invoke('autocomplete:deleteModel', id),
  autocompleteUnload: () => ipcRenderer.invoke('autocomplete:unload'),
  autocompleteComplete: (req) => ipcRenderer.invoke('autocomplete:complete', req),
  autocompleteCancel: (requestId) => ipcRenderer.invoke('autocomplete:cancel', requestId),
  autocompleteTest: () => ipcRenderer.invoke('autocomplete:test'),
  githubWatcherGetSnapshot: () => ipcRenderer.invoke('githubWatcher:getSnapshot'),
  githubWatcherUpdateSettings: (patch) =>
    ipcRenderer.invoke('githubWatcher:updateSettings', patch),
  githubWatcherVerifyToken: (tokenOverride) =>
    ipcRenderer.invoke('githubWatcher:verifyToken', tokenOverride),
  githubWatcherPollNow: () => ipcRenderer.invoke('githubWatcher:pollNow'),
  githubWatcherMarkFailed: (taskId) => ipcRenderer.invoke('githubWatcher:markFailed', taskId),
  githubWatcherRetryTask: (taskId) => ipcRenderer.invoke('githubWatcher:retryTask', taskId),
  githubWatcherRemoveWorktree: (taskId) =>
    ipcRenderer.invoke('githubWatcher:removeWorktree', taskId),
  onGitHubWatcherState: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, snapshot: GitHubWatcherSnapshot) =>
      cb(snapshot);
    ipcRenderer.on('githubWatcher:state', listener);
    return () => ipcRenderer.removeListener('githubWatcher:state', listener);
  },
  workflowsGetSnapshot: (projectId) => ipcRenderer.invoke('workflows:getSnapshot', projectId),
  workflowsRefresh: (projectId) => ipcRenderer.invoke('workflows:refresh', projectId),
  workflowsSetEnabled: (workflowId, enabled) =>
    ipcRenderer.invoke('workflows:setEnabled', { workflowId, enabled }),
  workflowsUpdateSettings: (patch) => ipcRenderer.invoke('workflows:updateSettings', patch),
  workflowsRun: (req) => ipcRenderer.invoke('workflows:run', req),
  workflowsStop: (runId) => ipcRenderer.invoke('workflows:stop', runId),
  workflowsResume: (runId) => ipcRenderer.invoke('workflows:resume', runId),
  workflowsGetRun: (runId) => ipcRenderer.invoke('workflows:getRun', runId),
  workflowsOpenFile: (filePath) => ipcRenderer.invoke('workflows:openFile', filePath),
  workflowsValidateFile: (filePath) => ipcRenderer.invoke('workflows:validateFile', filePath),
  onWorkflowsState: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, snapshot: WorkflowSnapshot) => cb(snapshot);
    ipcRenderer.on('workflows:state', listener);
    return () => ipcRenderer.removeListener('workflows:state', listener);
  },
  onAutocompleteDownloadProgress: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      event: AutocompleteDownloadProgressEvent,
    ) => cb(event);
    ipcRenderer.on('autocomplete:downloadProgress', listener);
    return () => ipcRenderer.removeListener('autocomplete:downloadProgress', listener);
  },
  onAutocompleteStatus: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      status: AutocompleteRuntimeStatus,
    ) => cb(status);
    ipcRenderer.on('autocomplete:status', listener);
    return () => ipcRenderer.removeListener('autocomplete:status', listener);
  },
  setWindowTheme: (opts: { themeId?: string; backgroundColor: string; symbolColor: string }) =>
    ipcRenderer.invoke('window:setTheme', opts),
  onWindowThemeChanged: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, themeId: string) => cb(themeId);
    ipcRenderer.on('window:themeChanged', listener);
    return () => ipcRenderer.removeListener('window:themeChanged', listener);
  },
  openPartyChatWindow: () => ipcRenderer.invoke('party-chat:openWindow'),
  closePartyChatWindow: () => ipcRenderer.invoke('party-chat:closeWindow'),
  getPartyChatWindowState: () => ipcRenderer.invoke('party-chat:getWindowState'),
  setPartyChatAlwaysOnTop: (enabled) => ipcRenderer.invoke('party-chat:setAlwaysOnTop', enabled),
  onPartyChatWindowState: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      state: { open: boolean; alwaysOnTop: boolean },
    ) => cb(state);
    ipcRenderer.on('party-chat:windowState', listener);
    return () => ipcRenderer.removeListener('party-chat:windowState', listener);
  },
  listStreamDisplays: () => ipcRenderer.invoke('stream-window:listDisplays'),
  getStreamWindowState: () => ipcRenderer.invoke('stream-window:getState'),
  moveStreamWindowToDisplay: (opts) => ipcRenderer.invoke('stream-window:moveToDisplay', opts),
  setStreamWindowFullscreen: (enabled) =>
    ipcRenderer.invoke('stream-window:setFullscreen', enabled === true),
  setStreamWindowAlwaysOnTop: (enabled) =>
    ipcRenderer.invoke('stream-window:setAlwaysOnTop', enabled === true),
  onStreamWindowState: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, state: StreamWindowState) => cb(state);
    ipcRenderer.on('stream-window:state', listener);
    return () => ipcRenderer.removeListener('stream-window:state', listener);
  },
  getDesktopUpdate: () => ipcRenderer.invoke('desktop-update:get'),
  checkDesktopUpdate: () => ipcRenderer.invoke('desktop-update:check'),
  openDesktopRelease: () => ipcRenderer.invoke('desktop-update:openRelease'),
  downloadDesktopUpdate: () => ipcRenderer.invoke('desktop-update:download'),
  installDesktopUpdate: (force?: boolean) => ipcRenderer.invoke('desktop-update:install', force === true),
  updateDesktopNow: (force?: boolean) => ipcRenderer.invoke('desktop-update:updateNow', force === true),
  openDesktopUpdateLog: () => ipcRenderer.invoke('desktop-update:openLog'),
  onDesktopUpdate: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, state: DesktopUpdateState) => cb(state);
    ipcRenderer.on('desktop-update:state', listener);
    return () => ipcRenderer.removeListener('desktop-update:state', listener);
  },
  readClipboardText: () => ipcRenderer.invoke('clipboard:readText'),
  writeClipboardText: (text) => ipcRenderer.invoke('clipboard:writeText', text),
  showNotification: (payload) => ipcRenderer.invoke('notifications:show', payload),
  closeNotification: (id) => ipcRenderer.invoke('notifications:close', id),
  setAttentionIndicator: (active) => ipcRenderer.invoke('notifications:setAttention', active === true),
  onNotificationClick: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, target: AgentNotificationTarget) => cb(target);
    ipcRenderer.on('notifications:clicked', listener);
    return () => ipcRenderer.removeListener('notifications:clicked', listener);
  },
  takePendingNotificationClick: () => ipcRenderer.invoke('notifications:takePendingClick'),

  listProjects: () => ipcRenderer.invoke('projects:list'),
  pickAndAddProject: () => ipcRenderer.invoke('projects:pickAndAdd'),
  createNewProject: (name) => ipcRenderer.invoke('projects:createNew', name),
  removeProject: (projectId) => ipcRenderer.invoke('projects:remove', projectId),
  getCodeGraphStatus: (projectRoot) => ipcRenderer.invoke('codegraph:status', projectRoot),
  syncCodeGraph: (projectRoot) => ipcRenderer.invoke('codegraph:sync', projectRoot),
  inspectProjectUiSetup: (projectRoot) => ipcRenderer.invoke('projects:inspectUiSetup', projectRoot),
  planProjectUiSetup: (opts) => ipcRenderer.invoke('projects:planUiSetup', opts),
  applyProjectUiSetup: (opts) => ipcRenderer.invoke('projects:applyUiSetup', opts),
  onCodeGraphStatus: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: { projectRoot: string; status: CodeGraphStatus },
    ) => cb(payload);
    ipcRenderer.on('codegraph:status', listener);
    return () => ipcRenderer.removeListener('codegraph:status', listener);
  },
  listWorktrees: (projectId) => ipcRenderer.invoke('worktrees:list', projectId),
  createWorktree: (projectId, name) =>
    ipcRenderer.invoke('worktrees:create', { projectId, name }),
  removeWorktree: (projectId, worktreePath, force) =>
    ipcRenderer.invoke('worktrees:remove', { projectId, worktreePath, force }),
  stopWorktreeProcesses: (projectId, worktreePath) =>
    ipcRenderer.invoke('worktrees:stopProcesses', { projectId, worktreePath }),
  setWorktreeVisibility: (worktreePath, visibility) =>
    ipcRenderer.invoke('worktrees:setVisibility', { worktreePath, visibility }),
  watchWorktree: (worktreePath) => ipcRenderer.invoke('worktrees:watch', worktreePath),
  onWorktreeChanged: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: { worktreePath: string },
    ) => cb(payload);
    ipcRenderer.on('worktree:changed', listener);
    return () => ipcRenderer.removeListener('worktree:changed', listener);
  },

  getDiffSummary: (worktreePath) => ipcRenderer.invoke('git:diffSummary', worktreePath),
  gitLog: (cwd) => ipcRenderer.invoke('git:log', cwd),
  gitCommit: (opts) => ipcRenderer.invoke('git:commit', opts),
  getFileDiff: (worktreePath, relPath, status) =>
    ipcRenderer.invoke('git:fileDiff', { worktreePath, relPath, status }),
  getFileTree: (worktreePath) => ipcRenderer.invoke('fs:tree', worktreePath),
  readFile: (worktreePath, relPath) =>
    ipcRenderer.invoke('fs:read', { worktreePath, relPath }),
  writeFile: (worktreePath, relPath, content) =>
    ipcRenderer.invoke('fs:write', { worktreePath, relPath, content }),
  readerReadFile: (filePath) => ipcRenderer.invoke('reader:readFile', filePath),
  readerWriteFile: (filePath, content) =>
    ipcRenderer.invoke('reader:writeFile', { filePath, content }),
  readerPickFiles: () => ipcRenderer.invoke('reader:pickFiles'),
  readerWatchFiles: (paths) => ipcRenderer.invoke('reader:watchFiles', paths),
  readerReadImage: (baseFilePath, src) =>
    ipcRenderer.invoke('reader:readImage', { baseFilePath, src }),
  takePendingReaderOpenFiles: () => ipcRenderer.invoke('reader:takePendingOpenFiles'),
  onReaderOpenFiles: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, paths: string[]) => cb(paths);
    ipcRenderer.on('reader:openFiles', listener);
    return () => ipcRenderer.removeListener('reader:openFiles', listener);
  },
  onReaderFileChanged: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, ev: ReaderFileChangeEvent) => cb(ev);
    ipcRenderer.on('reader:fileChanged', listener);
    return () => ipcRenderer.removeListener('reader:fileChanged', listener);
  },
  getCliInstallStatus: () => ipcRenderer.invoke('cli:getStatus'),
  installCliInPath: () => ipcRenderer.invoke('cli:install'),
  uninstallCliFromPath: () => ipcRenderer.invoke('cli:uninstall'),
  openInEditor: (path, editor) =>
    ipcRenderer.invoke('shell:openInEditor', { path, editor }),
  openPath: (targetPath) => ipcRenderer.invoke('shell:openPath', targetPath),
  openAttachment: (targetPath) => ipcRenderer.invoke('shell:openAttachment', targetPath),
  openAgentMedia: (opts) => ipcRenderer.invoke('media:openLocal', opts),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  confirmDialog: (opts) => ipcRenderer.invoke('dialog:confirm', opts),
  reportRendererError: (report) => ipcRenderer.send('errors:log', report),

  detectAgents: () => ipcRenderer.invoke('agents:detect'),
  getAgentsUsage: (forceRefresh) => ipcRenderer.invoke('agents:usage', forceRefresh),
  openCodeLogin: () => ipcRenderer.invoke('usage:openCodeLogin'),
  openCodeDisconnect: () => ipcRenderer.invoke('usage:openCodeDisconnect'),
  fetchAgentModels: (agentType, forceRefresh, cwd) =>
    ipcRenderer.invoke('agents:models', { agentType, forceRefresh, cwd }),
  openCodeHistory: (id, cwd) => ipcRenderer.invoke('opencode:history', id, cwd),
  openCodeCommands: (cwd) => ipcRenderer.invoke('opencode:commands', cwd),
  composerCommands: (agentType, cwd) =>
    ipcRenderer.invoke('composer:commands', { agentType, cwd }),
  composerFiles: (cwd) => ipcRenderer.invoke('composer:files', cwd),
  openCodeSessions: (cwd, archived, search) => ipcRenderer.invoke('opencode:sessions', cwd, archived, search),
  manageOpenCodeSession: (cwd, input) => ipcRenderer.invoke('opencode:manage', cwd, input),
  newOpenCodeSession: (id) => ipcRenderer.invoke('opencode:new', id),
  openCodeInboxUpdate: (opts) => ipcRenderer.invoke('opencode:inboxUpdate', opts),
  openCodeInboxCancel: (opts) => ipcRenderer.invoke('opencode:inboxCancel', opts),
  openCodePending: (opts) => ipcRenderer.invoke('opencode:pending', opts),
  onOpenCodeInbox: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: {
        chatId: string;
        update:
          | { type: 'enqueued'; inboxId: string; delivery: PromptDelivery; text: string }
          | { type: 'delivered'; inboxId: string }
          | { type: 'cancelled'; inboxId: string }
          | { type: 'delivery_changed'; inboxId: string; delivery: PromptDelivery };
      },
    ) => cb(payload);
    ipcRenderer.on('opencode:inbox', listener);
    return () => ipcRenderer.removeListener('opencode:inbox', listener);
  },
  replyAgentQuestion: (opts) => ipcRenderer.invoke('agents:replyQuestion', opts),
  clearAgentSession: (chatId) => ipcRenderer.invoke('agents:clearSession', chatId),
  runAgentPrompt: (opts) => ipcRenderer.invoke('agents:runPrompt', opts),
  stopAgent: (worktreeId, chatId) => ipcRenderer.invoke('agents:stop', worktreeId, chatId),
  onAgentEvent: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: { worktreeId: string; chatId: string; event: AgentEvent; source?: AgentType },
    ) => cb(payload);
    ipcRenderer.on('agents:event', listener);
    return () => ipcRenderer.removeListener('agents:event', listener);
  },
  onModeTurnComplete: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: {
        worktreeId: string;
        chatId: string;
        mode: 'tui' | 'pty';
        state: 'idle' | 'error';
        eventId: string;
        detail?: string;
      },
    ) => cb(payload);
    ipcRenderer.on('agents:modeTurnComplete', listener);
    return () => ipcRenderer.removeListener('agents:modeTurnComplete', listener);
  },

  listSessions: (worktreeId) => ipcRenderer.invoke('sessions:list', worktreeId),
  upsertSession: (session) => ipcRenderer.invoke('sessions:upsert', session),
  updateSession: (sessionId, patch) => ipcRenderer.invoke('sessions:update', { sessionId, patch }),
  deleteSession: (sessionId) => ipcRenderer.invoke('sessions:delete', sessionId),
  getSessionEvents: (sessionId, limit) => ipcRenderer.invoke('sessions:events', { sessionId, limit }),
  appendSessionEvent: (sessionId, event) => ipcRenderer.invoke('sessions:appendEvent', { sessionId, event }),
  replaceSessionEvents: (sessionId, events) => ipcRenderer.invoke('sessions:replaceEvents', { sessionId, events }),
  handoffSession: (opts) => ipcRenderer.invoke('sessions:handoff', opts),
  listProviderSessions: (sessionId) => ipcRenderer.invoke('sessions:providerSessions', sessionId),
  listHelpers: (parentSessionId) => ipcRenderer.invoke('helpers:list', parentSessionId),
  closeHelper: (opts) => ipcRenderer.invoke('helpers:close', opts),
  spawnHelper: (opts) => ipcRenderer.invoke('helpers:spawn', opts),
  migrateLegacySessions: (payload) => ipcRenderer.invoke('sessions:migrateLegacy', payload),
  onSessionsChanged: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: { worktreeId: string; sessions: UnifiedSessionRecord[]; activeSessionId?: string },
    ) => cb(payload);
    ipcRenderer.on('sessions:changed', listener);
    return () => ipcRenderer.removeListener('sessions:changed', listener);
  },
  onSessionHandoff: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: {
        session: UnifiedSessionRecord;
        events: AgentEvent[];
        reused: boolean;
        switchedInPlace: boolean;
      },
    ) => cb(payload);
    ipcRenderer.on('sessions:handoff', listener);
    return () => ipcRenderer.removeListener('sessions:handoff', listener);
  },

  spawnTui: (opts) => ipcRenderer.invoke('tui:spawn', opts),
  openTuiSession: (worktreeId, sessionId) =>
    ipcRenderer.invoke('tui:openSession', { worktreeId, sessionId }),
  selectTuiAgent: (id, agentType) => ipcRenderer.invoke('tui:selectAgent', id, agentType),
  pasteTui: (id, text) => ipcRenderer.send('tui:paste', id, text),
  pickTuiAttachments: (id) => ipcRenderer.invoke('tui:pickAttachments', id),
  attachTuiFiles: (id, paths) => ipcRenderer.invoke('tui:attachFiles', id, paths),
  onTuiNotice: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, message: string) => cb(message);
    ipcRenderer.on('tui:notice', listener);
    return () => ipcRenderer.removeListener('tui:notice', listener);
  },
  onTuiAppearance: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, appearance: TuiAppearance) => cb(appearance);
    ipcRenderer.on('tui:appearance', listener);
    return () => ipcRenderer.removeListener('tui:appearance', listener);
  },
  onTuiActivity: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, activity: TuiActivity) => cb(activity);
    ipcRenderer.on('tui:activity', listener);
    return () => ipcRenderer.removeListener('tui:activity', listener);
  },
  listShells: () => ipcRenderer.invoke('pty:shells'),
  spawnPty: (opts) => ipcRenderer.invoke('pty:spawn', opts),
  capturePtyBuffer: (id) => ipcRenderer.invoke('pty:captureBuffer', id),
  writePty: (id, data) => ipcRenderer.send('pty:write', { id, data }),
  resizePty: (id, cols, rows) => ipcRenderer.send('pty:resize', { id, cols, rows }),
  setActiveSharedPty: (id) => ipcRenderer.send('pty:activate', id),
  killPty: (id) => ipcRenderer.send('pty:kill', id),
  onPtyData: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: { id: string; data: string },
    ) => cb(payload);
    ipcRenderer.on('pty:data', listener);
    return () => ipcRenderer.removeListener('pty:data', listener);
  },
  onPtyExit: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: { id: string; exitCode: number },
    ) => cb(payload);
    ipcRenderer.on('pty:exit', listener);
    return () => ipcRenderer.removeListener('pty:exit', listener);
  },

  setBrowserBounds: (rect) => ipcRenderer.invoke('browser:setBounds', rect),
  navigateBrowser: (url) => ipcRenderer.invoke('browser:navigate', url),
  browserBack: () => ipcRenderer.invoke('browser:back'),
  browserForward: () => ipcRenderer.invoke('browser:forward'),
  browserReload: () => ipcRenderer.invoke('browser:reload'),
  browserDevTools: () => ipcRenderer.invoke('browser:devtools'),
  getBrowserState: () => ipcRenderer.invoke('browser:getState'),
  onBrowserState: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, state: BrowserState) => cb(state);
    ipcRenderer.on('browser:state', listener);
    return () => ipcRenderer.removeListener('browser:state', listener);
  },

  partyGetSnapshot: () => ipcRenderer.invoke('party:getSnapshot'),
  partyVoteRestart: (requestId, agree) => ipcRenderer.invoke('party:voteRestart', requestId, agree),
  partyGetIceServers: () => ipcRenderer.invoke('party:getIceServers'),
  partyLogin: (serverUrl, username, password) =>
    ipcRenderer.invoke('party:login', { serverUrl, username, password }),
  partyUpdateProfile: (patch) => ipcRenderer.invoke('party:updateProfile', patch),
  partyLogout: () => ipcRenderer.invoke('party:logout'),
  partySetActiveSpace: (spaceId) => ipcRenderer.invoke('party:setActiveSpace', spaceId),
  partySendFriendRequest: (handle) => ipcRenderer.invoke('party:sendFriendRequest', handle),
  partyRespondFriendRequest: (requestId, action) =>
    ipcRenderer.invoke('party:respondFriendRequest', { requestId, action }),
  partyCreateSpace: (name) => ipcRenderer.invoke('party:createSpace', name),
  partyJoinSpace: (inviteCode) => ipcRenderer.invoke('party:joinSpace', inviteCode),
  partyInviteFriend: (spaceId, friendUserId) =>
    ipcRenderer.invoke('party:inviteFriend', { spaceId, friendUserId }),
  partyDeleteSpace: (spaceId) => ipcRenderer.invoke('party:deleteSpace', spaceId),
  partyLeaveSpace: (spaceId) => ipcRenderer.invoke('party:leaveSpace', spaceId),
  partyPublishWorktrees: () => ipcRenderer.invoke('party:publishWorktrees'),
  partyWatchWorktree: (worktreeId) => ipcRenderer.invoke('party:watchWorktree', worktreeId),
  partySendChat: (spaceId, text) => ipcRenderer.invoke('party:sendChat', { spaceId, text }),
  partySendVoiceNote: (opts) => ipcRenderer.invoke('party:sendVoiceNote', opts),
  partyFetchVoiceNote: (spaceId, noteId) =>
    ipcRenderer.invoke('party:fetchVoiceNote', { spaceId, noteId }),
  partyUploadEmoji: (opts) => ipcRenderer.invoke('party:uploadEmoji', opts),
  partyDeleteEmoji: (spaceId, emojiId) =>
    ipcRenderer.invoke('party:deleteEmoji', { spaceId, emojiId }),
  partyFetchEmoji: (spaceId, emojiId) =>
    ipcRenderer.invoke('party:fetchEmoji', { spaceId, emojiId }),
  partyUploadChatFile: (opts) => ipcRenderer.invoke('party:uploadChatFile', opts),
  partyCancelChatFileUpload: (uploadId) =>
    ipcRenderer.invoke('party:cancelChatFileUpload', uploadId),
  partyDeletePendingChatFile: (spaceId, fileId) =>
    ipcRenderer.invoke('party:deletePendingChatFile', { spaceId, fileId }),
  partySendChatWithAttachments: (opts) =>
    ipcRenderer.invoke('party:sendChatWithAttachments', opts),
  partyFetchChatFile: (spaceId, fileId) =>
    ipcRenderer.invoke('party:fetchChatFile', { spaceId, fileId }),
  partySaveChatFile: (opts) => ipcRenderer.invoke('party:saveChatFile', opts),
  onPartyFileUploadProgress: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      event: PartyFileUploadProgressEvent,
    ) => cb(event);
    ipcRenderer.on('party:fileUploadProgress', listener);
    return () => ipcRenderer.removeListener('party:fileUploadProgress', listener);
  },
  partyPredictionCreate: (opts) => ipcRenderer.invoke('party:predictionCreate', opts),
  partyPredictionBet: (opts) => ipcRenderer.invoke('party:predictionBet', opts),
  partyPredictionLock: (spaceId, predictionId) =>
    ipcRenderer.invoke('party:predictionLock', { spaceId, predictionId }),
  partyPredictionResolve: (spaceId, predictionId, winningOutcome) =>
    ipcRenderer.invoke('party:predictionResolve', { spaceId, predictionId, winningOutcome }),
  partyPredictionCancel: (spaceId, predictionId) =>
    ipcRenderer.invoke('party:predictionCancel', { spaceId, predictionId }),
  partyBingoNew: (spaceId) => ipcRenderer.invoke('party:bingoNew', { spaceId }),
  partyBingoToggle: (spaceId, cardId, cellIndex) =>
    ipcRenderer.invoke('party:bingoToggle', { spaceId, cardId, cellIndex }),
  partyBingoEdit: (spaceId, cardId, cellIndex, text) =>
    ipcRenderer.invoke('party:bingoEdit', { spaceId, cardId, cellIndex, text }),
  partySuggestPrompt: (worktreeId, text) =>
    ipcRenderer.invoke('party:suggestPrompt', { worktreeId, text }),
  partyDismissPromptSuggestion: (worktreeId, suggestionId) =>
    ipcRenderer.invoke('party:dismissPromptSuggestion', { worktreeId, suggestionId }),
  partySetPromptSuggestionsPaused: (worktreeId, paused) =>
    ipcRenderer.invoke('party:setPromptSuggestionsPaused', { worktreeId, paused }),
  partyVoteQuestionOption: (opts) => ipcRenderer.invoke('party:voteQuestionOption', opts),
  partyChallengeOptIn: (worktreeId, enabled) =>
    ipcRenderer.invoke('party:challengeOptIn', { worktreeId, enabled }),
  partyChallengeSpin: (spaceId, worktreeId) =>
    ipcRenderer.invoke('party:challengeSpin', { spaceId, worktreeId }),
  partyChallengeRespond: (opts) => ipcRenderer.invoke('party:challengeRespond', opts),
  partyChallengeAddItem: (spaceId, text) =>
    ipcRenderer.invoke('party:challengeAddItem', { spaceId, text }),
  partyChallengeRemoveItem: (spaceId, itemId) =>
    ipcRenderer.invoke('party:challengeRemoveItem', { spaceId, itemId }),
  partyDraft: (target, text) => ipcRenderer.invoke('party:draft', target, text),
  partyRefreshThreadHistory: (worktreeId) => ipcRenderer.invoke('party:refreshThreadHistory', worktreeId),
  partyStopSharingChat: (worktreeId, chatId) => ipcRenderer.invoke('party:stopSharingChat', worktreeId, chatId),
  partySendSideComment: (opts) => ipcRenderer.invoke('party:sendSideComment', opts),
  partyRemoteFileTree: (targetWorktreeId) =>
    ipcRenderer.invoke('party:remoteFileTree', targetWorktreeId),
  partyRemoteReadFile: (targetWorktreeId, relPath) =>
    ipcRenderer.invoke('party:remoteReadFile', { targetWorktreeId, relPath }),
  partyRemoteReadMedia: (opts) => ipcRenderer.invoke('party:remoteReadMedia', opts),
  partyRemoteFileDiff: (targetWorktreeId, relPath, status) =>
    ipcRenderer.invoke('party:remoteFileDiff', { targetWorktreeId, relPath, status }),
  partyGetSharedPorts: (localWorktreeId) =>
    ipcRenderer.invoke('party:getSharedPorts', localWorktreeId),
  partySharePort: (localWorktreeId, port, label) =>
    ipcRenderer.invoke('party:sharePort', { localWorktreeId, port, label }),
  partyUnsharePort: (localWorktreeId, port) =>
    ipcRenderer.invoke('party:unsharePort', { localWorktreeId, port }),
  partyOpenTunnel: (targetWorktreeId, port) =>
    ipcRenderer.invoke('party:openTunnel', { targetWorktreeId, port }),
  partyCheckoutRemoteSnapshot: (targetWorktreeId) =>
    ipcRenderer.invoke('party:checkoutRemoteSnapshot', targetWorktreeId),
  partyCanvasStroke: (stroke) => ipcRenderer.send('party:canvasStroke', stroke),
  partyCanvasCursor: (worktreeId, x, y) =>
    ipcRenderer.send('party:canvasCursor', { worktreeId, x, y }),
  partyCanvasClear: (worktreeId) => ipcRenderer.send('party:canvasClear', worktreeId),
  partyCanvasPinAdd: (opts) => ipcRenderer.send('party:canvasPinAdd', opts),
  partyCanvasPinDelete: (worktreeId, pinId) =>
    ipcRenderer.send('party:canvasPinDelete', { worktreeId, pinId }),
  partyRequestExec: (targetWorktreeId, scriptName) =>
    ipcRenderer.invoke('party:requestExec', { targetWorktreeId, scriptName }),
  partyRespondExec: (execId, approved) =>
    ipcRenderer.invoke('party:respondExec', { execId, approved }),
  partyVoiceJoin: (spaceId, muted) => ipcRenderer.send('party:voiceJoin', { spaceId, muted }),
  partyVoiceLeave: (spaceId) => ipcRenderer.send('party:voiceLeave', spaceId),
  partyVoiceMute: (spaceId, muted) => ipcRenderer.send('party:voiceMute', { spaceId, muted }),
  partyVoiceServerMute: (spaceId, targetUserId, muted) =>
    ipcRenderer.send('party:voiceServerMute', { spaceId, targetUserId, muted }),
  partyVoiceKick: (spaceId, targetUserId) =>
    ipcRenderer.send('party:voiceKick', { spaceId, targetUserId }),
  partySetSpaceRole: (spaceId, targetUserId, role) =>
    ipcRenderer.send('party:setSpaceRole', { spaceId, targetUserId, role }),
  partyKickFromSpace: (spaceId, targetUserId) =>
    ipcRenderer.send('party:kickFromSpace', { spaceId, targetUserId }),
  partySoundboardPlay: (spaceId, soundId) =>
    ipcRenderer.send('party:soundboardPlay', { spaceId, soundId }),
  partyVoiceSignal: (opts) => ipcRenderer.send('party:voiceSignal', opts),
  desktopListSources: () => ipcRenderer.invoke('desktop:listSources'),
  partyStreamStatus: (localWorktreeId, streamInfo) =>
    ipcRenderer.send('party:streamStatus', { localWorktreeId, streamInfo }),
  partyStreamWatch: (targetWorktreeId) => ipcRenderer.send('party:streamWatch', targetWorktreeId),
  partyStreamUnwatch: (targetWorktreeId) =>
    ipcRenderer.send('party:streamUnwatch', targetWorktreeId),
  partyStreamSignal: (opts) => ipcRenderer.send('party:streamSignal', opts),
  onPartySnapshot: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, snapshot: PartySessionSnapshot) =>
      cb(snapshot);
    ipcRenderer.on('party:snapshot', listener);
    return () => ipcRenderer.removeListener('party:snapshot', listener);
  },
  onPartyEvent: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, msg: PartyWsServerMsg) => cb(msg);
    ipcRenderer.on('party:event', listener);
    return () => ipcRenderer.removeListener('party:event', listener);
  },

  reviewGetState: (worktreeId) => ipcRenderer.invoke('review:getState', worktreeId),
  reviewStart: (opts) => ipcRenderer.invoke('review:start', opts),
  reviewCancel: (worktreeId) => ipcRenderer.invoke('review:cancel', worktreeId),
  reviewToggleResolved: (opts) => ipcRenderer.invoke('review:toggleResolved', opts),
  onReviewState: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, state: WorktreeReviewState) => cb(state);
    ipcRenderer.on('review:state', listener);
    return () => ipcRenderer.removeListener('review:state', listener);
  },
};

contextBridge.exposeInMainWorld('partyvibe', api);
