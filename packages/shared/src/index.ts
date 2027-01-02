import { z } from 'zod';
import { redactAssignments, sensitivePrompt, StreamRedactor } from './stream-redaction.js';
export { sensitivePrompt };
export * from './user-facing-error.js';
export * from './github-watcher.js';
export * from './review.js';
import type { ReviewCommentMeta } from './review.js';
export * from './workflows.js';

export const AgentTypeSchema = z.enum([
  'claude',
  'codex',
  'agy',
  'opencode',
  'kimi',
  'grok',
  'pty',
]);
export type AgentType = z.infer<typeof AgentTypeSchema>;

export const SessionModeSchema = z.enum(['chat', 'tui', 'pty']);
export type SessionMode = z.infer<typeof SessionModeSchema>;

export type SessionKind = 'normal' | 'helper';
export type HelperStatus = 'running' | 'completed' | 'failed' | 'blocked' | 'closed';

export interface UnifiedSessionRecord {
  id: string;
  worktreeId: string;
  mode: SessionMode;
  title: string;
  agentType: AgentType;
  model?: string;
  effort?: string;
  threadId: string;
  privateChat?: boolean;
  sessionKind?: SessionKind;
  helperStatus?: HelperStatus | null;
  helperSummary?: string | null;
  workflowRunId?: string | null;
  workflowStepId?: string | null;
  handoffGroupId: string;
  parentSessionId?: string | null;
  handoffSourceMode?: SessionMode | null;
  handoffSourceTitle?: string | null;
  handoffAt?: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface ProviderSessionBinding {
  sessionId: string;
  agentType: Exclude<AgentType, 'pty'>;
  providerSessionId: string;
  cwd: string;
  updatedAt: number;
}

export interface ComposerCommandOption {
  name: string;
  description?: string;
  kind: 'command' | 'skill';
  provider: Exclude<AgentType, 'pty'>;
}

export interface WorktreeMention {
  path: string;
  kind: 'file' | 'dir';
}

export interface AgentNotificationTarget {
  worktreeId: string;
  chatId: string;
  mode?: SessionMode;
  requestId?: string;
}

export interface AgentNotificationPayload extends AgentNotificationTarget {
  id: string;
  kind: 'done' | 'question';
  title: string;
  body: string;
}

export const AgentStatusSchema = z.enum([
  'idle',
  'thinking',
  'tool_running',
  'waiting_approval',
  'waiting_input',
  'error',
]);
export type AgentStatus = z.infer<typeof AgentStatusSchema>;

export const PromptDeliverySchema = z.enum(['queue', 'steer']);
export type PromptDelivery = z.infer<typeof PromptDeliverySchema>;

export const AgentQuestionOptionSchema = z.object({
  label: z.string(),
  value: z.string().optional(),
  description: z.string().optional(),
});
export type AgentQuestionOption = z.infer<typeof AgentQuestionOptionSchema>;

export const AgentQuestionFieldSchema = z.object({
  key: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  type: z.enum(['string', 'number', 'boolean', 'select', 'multiselect']),
  required: z.boolean().optional(),
  options: z.array(AgentQuestionOptionSchema).optional(),
  allowCustom: z.boolean().optional(),
});
export type AgentQuestionField = z.infer<typeof AgentQuestionFieldSchema>;

export const AgentTodoItemSchema = z.object({
  id: z.string(),
  content: z.string(),
  status: z.enum(['pending', 'in_progress', 'completed', 'cancelled']),
});
export type AgentTodoItem = z.infer<typeof AgentTodoItemSchema>;

export const AgentBackgroundTaskSchema = z.object({
  id: z.string(),
  kind: z.enum(['shell', 'subagent', 'image', 'video', 'codemode', 'other']),
  title: z.string(),
  role: z.string().optional(),
  model: z.string().optional(),
  agentType: AgentTypeSchema.optional(),
  description: z.string().optional(),
  command: z.string().optional(),
  status: z.enum(['running', 'completed', 'error', 'cancelled']),
  startedAt: z.number(),
  completedAt: z.number().optional(),
  progress: z.string().optional(),
  resultSnippet: z.string().optional(),
});
export type AgentBackgroundTask = z.infer<typeof AgentBackgroundTaskSchema>;

export const WorktreeVisibilitySchema = z.enum([
  'party',
  'diff_only',
  'private',
]);
export type WorktreeVisibility = z.infer<typeof WorktreeVisibilitySchema>;

export interface PartyThread {
  id: string;
  agentType: AgentType;
}

export const CollaborationIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
export const PartyThreadSchema: z.ZodType<PartyThread> = z.object({
  id: CollaborationIdSchema,
  agentType: AgentTypeSchema,
});
export const AGENT_DRAFT_TEXT_LIMIT = 4000;

const agentEventFields = {
  id: z.string(),
  ts: z.number(),
  thread: PartyThreadSchema.optional(),
  runId: CollaborationIdSchema.optional(),
};

export const MAX_PROMPT_ATTACHMENTS = 6;
export const MAX_IMAGE_ATTACHMENTS = MAX_PROMPT_ATTACHMENTS;
export const MAX_IMAGE_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGE_DATA_URL_BYTES = 4 * 1024 * 1024;
export const MAX_FILE_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_ATTACHMENTS_BYTES = 25 * 1024 * 1024;
export const MAX_PARTY_ATTACHMENT_LENGTH = 180 * 1024;
export const MAX_PARTY_ATTACHMENTS_TOTAL_LENGTH = 360 * 1024;
export const MAX_AGENT_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_AGENT_VIDEO_BYTES = 25 * 1024 * 1024;
export const MAX_AGENT_MEDIA_PREVIEW_LENGTH = 120 * 1024;
export const AGENT_MEDIA_RPC_CHUNK_BYTES = 2 * 1024 * 1024;

export const ALLOWED_IMAGE_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const;
export type AllowedImageMimeType = (typeof ALLOWED_IMAGE_MIME_TYPES)[number];

export const ALLOWED_VIDEO_MIME_TYPES = [
  'video/mp4',
  'video/webm',
  'video/quicktime',
] as const;
export type AllowedVideoMimeType = (typeof ALLOWED_VIDEO_MIME_TYPES)[number];

export const ALLOWED_AGENT_MEDIA_MIME_TYPES = [
  ...ALLOWED_IMAGE_MIME_TYPES,
  ...ALLOWED_VIDEO_MIME_TYPES,
] as const;
export type AllowedAgentMediaMimeType = (typeof ALLOWED_AGENT_MEDIA_MIME_TYPES)[number];
export type AgentMediaKind = 'image' | 'video';

const AGENT_MEDIA_EXT_MAP: Record<string, { kind: AgentMediaKind; mimeType: AllowedAgentMediaMimeType }> = {
  '.png': { kind: 'image', mimeType: 'image/png' },
  '.jpg': { kind: 'image', mimeType: 'image/jpeg' },
  '.jpeg': { kind: 'image', mimeType: 'image/jpeg' },
  '.webp': { kind: 'image', mimeType: 'image/webp' },
  '.gif': { kind: 'image', mimeType: 'image/gif' },
  '.mp4': { kind: 'video', mimeType: 'video/mp4' },
  '.webm': { kind: 'video', mimeType: 'video/webm' },
  '.mov': { kind: 'video', mimeType: 'video/quicktime' },
};

export function inferAgentMediaFromPath(
  filePath: string,
): { kind: AgentMediaKind; mimeType: AllowedAgentMediaMimeType } | null {
  const clean = filePath.split(/[?#]/)[0]?.trim() ?? '';
  const dotIdx = clean.lastIndexOf('.');
  if (dotIdx < 0) return null;
  const ext = clean.slice(dotIdx).toLowerCase();
  return AGENT_MEDIA_EXT_MAP[ext] ?? null;
}

export function resolveKnownModelContextWindow(
  model?: string,
  agentType?: AgentType,
): number | undefined {
  const id = (model ?? '').trim().toLowerCase();
  if (id) {
    // Explicit 1M context variants
    if (id.includes('1m') || id.includes('[1m]')) return 1_000_000;
    // Gemini / Antigravity models (1M context window)
    if (
      id.includes('gemini') ||
      id.includes('neon') ||
      id.includes('helium') ||
      id.includes('carbon') ||
      id.includes('hydrogen') ||
      id.includes('argon')
    ) {
      return 1_000_000;
    }
    // Claude 4 / 4.5 / 4.6 / 3.7 / 3.5 family
    if (id.includes('claude') || id.includes('opus') || id.includes('sonnet') || id.includes('haiku')) {
      return 200_000;
    }
    // OpenAI / Codex models
    if (id.includes('gpt-5') || id.includes('codex')) return 400_000;
    if (id.includes('gpt-4.1')) return 1_000_000;
    if (id.includes('gpt-4o') || id.includes('o1') || id.includes('o3') || id.includes('o4')) {
      return 200_000;
    }
    // DeepSeek / Qwen / Kimi / GLM
    if (id.includes('kimi') || id.includes('k2')) return 256_000;
    if (id.includes('deepseek') || id.includes('qwen') || id.includes('glm')) return 128_000;
  }

  switch (agentType) {
    case 'claude':
      return 200_000;
    case 'codex':
      return 200_000;
    case 'agy':
      return 1_000_000;
    case 'opencode':
      return 200_000;
    case 'grok':
      return 200_000;
    default:
      return undefined;
  }
}

export function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens < 0) return '0';
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${m >= 10 ? Math.round(m) : Number(m.toFixed(1))}M`;
  }
  if (tokens >= 1_000) {
    const k = tokens / 1_000;
    return `${k >= 100 ? Math.round(k) : Number(k.toFixed(1))}K`;
  }
  return String(Math.round(tokens));
}

export interface MediaReadRpcParams {
  mediaId?: string;
  relPath?: string;
  offset?: number;
  length?: number;
}

export interface MediaReadRpcResult {
  kind: AgentMediaKind;
  name: string;
  mimeType: AllowedAgentMediaMimeType;
  sizeBytes: number;
  offset: number;
  chunkBase64: string;
  hasMore: boolean;
}

export interface PromptImageAttachment {
  kind?: 'image';
  name: string;
  mimeType: AllowedImageMimeType;
  dataUrl: string;
  previewDataUrl?: string;
  sizeBytes?: number;
}

export interface PromptFileAttachment {
  kind: 'file';
  name: string;
  mimeType: string;
  sizeBytes: number;
  dataUrl?: string;
  filePath?: string;
}

export type PromptAttachment = PromptImageAttachment | PromptFileAttachment;

export function isPromptFileAttachment(att: PromptAttachment): att is PromptFileAttachment {
  return (att as PromptFileAttachment).kind === 'file';
}

export const UserMessageFileAttachmentSchema = z.object({
  name: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  filePath: z.string().optional(),
});
export type UserMessageFileAttachment = z.infer<typeof UserMessageFileAttachmentSchema>;

export const SAFE_IMAGE_DATA_URL_RE =
  /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

export function isSafeImageDataUrl(value: unknown): value is string {
  return typeof value === 'string' && SAFE_IMAGE_DATA_URL_RE.test(value);
}

export const AgentEventSchema = z.discriminatedUnion('type', [
  z.object({
    ...agentEventFields,
    type: z.literal('status'),
    state: AgentStatusSchema,
    error: z.string().optional(),
  }),
  z.object({
    ...agentEventFields,
    type: z.literal('user_message'),
    text: z.string(),
    attachments: z.array(z.string()).optional(),
    fileAttachments: z.array(UserMessageFileAttachmentSchema).optional(),
    delivery: PromptDeliverySchema.optional(),
  }),
  z.object({
    ...agentEventFields,
    type: z.literal('assistant_text'),
    messageId: z.string(),
    delta: z.string(),
    done: z.boolean().optional(),
  }),
  z.object({
    ...agentEventFields,
    type: z.literal('thinking'),
    messageId: z.string(),
    delta: z.string(),
    collapsed: z.boolean().optional(),
  }),
  z.object({
    ...agentEventFields,
    type: z.literal('tool_call'),
    callId: z.string(),
    name: z.string(),
    inputSummary: z.string(),
    status: z.enum(['running', 'done', 'error']),
  }),
  z.object({
    ...agentEventFields,
    type: z.literal('tool_result'),
    callId: z.string(),
    outputSnippet: z.string(),
    exitCode: z.number().optional(),
    filesChanged: z.array(z.string()).optional(),
  }),
  z.object({
    ...agentEventFields,
    type: z.literal('pty_chunk'),
    data: z.string(),
  }),
  z.object({
    ...agentEventFields,
    type: z.literal('question'),
    requestId: z.string(),
    kind: z.enum(['question', 'permission']),
    header: z.string().optional(),
    question: z.string(),
    options: z.array(AgentQuestionOptionSchema).optional(),
    fields: z.array(AgentQuestionFieldSchema).optional(),
    multiple: z.boolean().optional(),
    allowCustom: z.boolean().optional(),
    allowAlways: z.boolean().optional(),
    resources: z.array(z.string()).optional(),
  }),
  z.object({
    ...agentEventFields,
    type: z.literal('question_resolved'),
    requestId: z.string(),
    kind: z.enum(['question', 'permission']),
    status: z.enum(['answered', 'approved', 'approved_always', 'rejected', 'cancelled']),
    question: z.string().optional(),
    answerSummary: z.string().optional(),
  }),
  z.object({
    ...agentEventFields,
    type: z.literal('todo_list'),
    items: z.array(AgentTodoItemSchema),
  }),
  z.object({
    ...agentEventFields,
    type: z.literal('background_tasks'),
    tasks: z.array(AgentBackgroundTaskSchema),
  }),
  z.object({
    ...agentEventFields,
    type: z.literal('handoff_marker'),
    sourceMode: SessionModeSchema,
    sourceSessionId: z.string(),
    sourceTitle: z.string(),
    hasProviderSession: z.boolean().optional(),
    note: z.string().optional(),
  }),
  z.object({
    ...agentEventFields,
    type: z.literal('helper_update'),
    helperSessionId: z.string(),
    title: z.string(),
    agentType: AgentTypeSchema,
    model: z.string().optional(),
    status: z.enum(['running', 'completed', 'failed', 'blocked', 'closed']),
    summary: z.string().optional(),
    durationMs: z.number().optional(),
  }),
  z.object({
    ...agentEventFields,
    type: z.literal('workflow_update'),
    workflowRunId: z.string(),
    workflowName: z.string(),
    workflowScope: z.enum(['project', 'global']),
    trigger: z.enum(['manual', 'turn_finished']),
    status: z.enum(['queued', 'running', 'done', 'failed', 'stopped', 'interrupted']),
    phase: z.string().optional(),
    stepsTotal: z.number().int().nonnegative(),
    stepsDone: z.number().int().nonnegative(),
    stepsRunning: z.number().int().nonnegative(),
    summary: z.string().optional(),
    error: z.string().optional(),
    durationMs: z.number().optional(),
  }),
  z.object({
    ...agentEventFields,
    type: z.literal('agent_media'),
    mediaId: CollaborationIdSchema,
    kind: z.enum(['image', 'video']),
    name: z.string(),
    mimeType: z.enum(ALLOWED_AGENT_MEDIA_MIME_TYPES),
    sizeBytes: z.number().int().nonnegative(),
    caption: z.string().optional(),
    previewDataUrl: z.string().optional(),
    relPath: z.string().optional(),
  }),
  z.object({
    ...agentEventFields,
    type: z.literal('context_usage'),
    usedTokens: z.number().int().nonnegative(),
    contextWindow: z.number().int().positive().optional(),
    inputTokens: z.number().int().nonnegative().optional(),
    outputTokens: z.number().int().nonnegative().optional(),
    cacheReadTokens: z.number().int().nonnegative().optional(),
    cacheWriteTokens: z.number().int().nonnegative().optional(),
    reasoningTokens: z.number().int().nonnegative().optional(),
    model: z.string().optional(),
  }),
  z.object({
    ...agentEventFields,
    type: z.literal('context_compaction'),
    trigger: z.enum(['auto', 'manual']),
    preTokens: z.number().int().nonnegative().optional(),
    postTokens: z.number().int().nonnegative().optional(),
    summary: z.string().optional(),
  }),
]);
export type AgentEvent = z.infer<typeof AgentEventSchema>;

export const REMOTE_TERMINAL_BUFFER_LIMIT = 64 * 1024;

export const TerminalChannelSchema = z.enum(['pty', 'tui']);
export type TerminalChannel = z.infer<typeof TerminalChannelSchema>;

export interface WorktreeActivityByMode {
  chat?: number;
  tui?: number;
  pty?: number;
}

export interface RemoteTerminalSnapshot {
  sessionId: string;
  channel?: TerminalChannel;
  agentType?: AgentType;
  active: boolean;
  exitCode?: number | null;
  cols?: number;
  rows?: number;
  seq?: number;
  data: string;
}

export interface DetectedAgent {
  type: AgentType;
  label: string;
  command: string;
  available: boolean;
  version?: string;
}

export interface ShellOption {
  id: string;
  label: string;
  executable: string;
}

export interface AgentUsageSummary {
  type: Exclude<AgentType, 'pty'>;
  label: string;
  available: boolean;
  todayTokens: number;
  weekTokens: number;
  sessionsToday: number;
  limitPercent: number | null;
  secondaryPercent?: number | null;
  tertiaryPercent?: number | null;
  resetLabel: string | null;
  connectedAccount?: boolean;
  accountSource?: 'cli' | 'env' | 'cookie' | null;
  detail: string;
}

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface ProjectRecord {
  id: string;
  name: string;
  rootPath: string;
  remoteUrl: string | null;
  autoInitializedGit: boolean;
  addedAt: number;
}

export type CodeGraphSyncState =
  | 'idle'
  | 'syncing'
  | 'synced'
  | 'needs_init'
  | 'missing_cli'
  | 'error';

export interface CodeGraphStatus {
  initialized: boolean;
  cliInstalled: boolean;
  syncState: CodeGraphSyncState;
  lastMessage?: string;
}

export interface WorktreeInfo {
  id: string;
  projectId: string;
  name: string;
  path: string;
  branch: string;
  head: string;
  isMain: boolean;
  visibility: WorktreeVisibility;
}

export type DiffFileStatus = 'M' | 'A' | 'D' | 'R' | '?';

export interface DiffFileSummary {
  path: string;
  status: DiffFileStatus;
  additions: number;
  deletions: number;
  isSecret: boolean;
}

export interface FileDiffDetail {
  path: string;
  status: DiffFileStatus;
  unifiedDiff: string;
  oldContent: string;
  newContent: string;
  isBinary: boolean;
}

export interface FileTreeEntry {
  name: string;
  path: string;
  type: 'file' | 'dir';
  isSecret: boolean;
  children?: FileTreeEntry[];
}

export interface GitCommitSummary {
  hash: string;
  parents: string[];
  author: string;
  date: string;
  subject: string;
  refs: string[];
}

export interface GitCommitResult {
  hash: string;
}

export interface BrowserState {
  url: string;
  title: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  cdpPort: number;
}

// ============================================================================
// Party Online v0.2 Protocol & Models
// ============================================================================

export interface PartyUser {
  id: string;
  username: string;
  tag: string;
  handle: string; // e.g. "max#4821" or anonymous alias without "#tag"
  avatarColor: string;
  avatarUrl?: string | null;
  statusText?: string | null;
  hasPassword?: boolean;
  anonymousMode?: boolean;
  anonymousName?: string | null;
  /** Real username populated only for the current authenticated user when anonymousMode is active. */
  realUsername?: string;
  online: boolean;
  activeWorktreeId?: string | null;
}

/** Strips `#tag` suffix from a handle when viewer has Anonymous Mode enabled (or tag is empty). */
export function formatDisplayHandle(handle: string, hideTag = false): string {
  if (!handle) return '';
  if (!hideTag) return handle;
  const idx = handle.indexOf('#');
  return idx > 0 ? handle.slice(0, idx) : handle;
}

export type WatcherActivity = 'chat' | 'diff' | 'files' | 'stream' | 'drawing';

export interface WorktreeWatcher extends PartyUser {
  activity: WatcherActivity;
}

export type StreamQuality = '720p30' | '1080p60';

export interface StreamInfo {
  active: boolean;
  title: string;
  quality: StreamQuality;
  hasAudio: boolean;
}

export interface DesktopCaptureSource {
  id: string;
  name: string;
  thumbnailDataUrl: string;
  isScreen: boolean;
}

export interface FriendRequestItem {
  id: string;
  fromUser: PartyUser;
  toUser: PartyUser;
  status: 'pending' | 'accepted' | 'declined';
  createdAt: number;
}

export interface SharedPort {
  port: number;
  label: string;
}

export interface CanvasPoint {
  x: number; // normalized 0..1 of container width
  y: number; // px from top of scrollable chat content
}

export interface CanvasStroke {
  id: string;
  worktreeId: string;
  authorId: string;
  authorHandle: string;
  color: string;
  width: number;
  mode: 'pen' | 'laser';
  points: CanvasPoint[];
  createdAt: number;
}

export interface CanvasCursor {
  worktreeId: string;
  userId: string;
  handle: string;
  color: string;
  x: number;
  y: number;
  ts: number;
}

export interface CanvasPin {
  id: string;
  worktreeId: string;
  authorId: string;
  authorHandle: string;
  authorColor: string;
  x: number; // normalized 0..1
  y: number; // px from top of chat content
  text: string;
  createdAt: number;
}

export interface WorktreeSnapshot {
  ownerHandle: string;
  projectName: string;
  worktreeName: string;
  branch: string;
  files: Array<{ path: string; content: string }>;
  truncated: boolean;
}

export interface RemoteExecRequest {
  execId: string;
  worktreeId: string;
  localWorktreeId: string;
  requesterUserId: string;
  requesterHandle: string;
  scriptName: string;
  createdAt: number;
}

export interface RemoteWorktree {
  id: string; // global unique worktree key (ownerId + localId)
  localId: string;
  spaceId: string;
  projectKey?: string; // Opaque within the publishing owner's projects, not a shared repository ID.
  projectName: string;
  name: string;
  branch: string;
  ownerId: string;
  ownerHandle: string;
  ownerColor: string;
  visibility: WorktreeVisibility;
  isOnline: boolean;
  agentStatus: AgentStatus;
  agentType?: AgentType;
  threads?: PartyThread[];
  diffSummary: DiffFileSummary[];
  sharedPorts: SharedPort[];
  whitelistedScripts: string[];
  streamInfo?: StreamInfo | null;
  suggestionsPaused?: boolean;
  lastActivityByMode?: WorktreeActivityByMode;
  watchers: WorktreeWatcher[];
  lastSeenAt: number;
}

export const MAX_VOICE_NOTE_DURATION_MS = 60_000;
export const MAX_VOICE_NOTE_BYTES = 1_200_000;

export const PARTY_EMOJI_MAX_PER_SPACE = 50;
export const PARTY_EMOJI_MAX_SOURCE_BYTES = 1024 * 1024;
export const PARTY_EMOJI_MAX_OUTPUT_BYTES = 256 * 1024;
export const PARTY_EMOJI_MAX_DIMENSION = 128;
export const PARTY_EMOJI_NAME_RE = /^[a-zA-Z0-9_]{2,32}$/;

export interface PartyEmoji {
  id: string;
  spaceId: string;
  name: string;
  mimeType: 'image/webp';
  animated: boolean;
  width: number;
  height: number;
  sizeBytes: number;
  createdById: string;
  createdByHandle: string;
  createdAt: number;
}

export function isValidPartyEmojiName(name: string): boolean {
  return PARTY_EMOJI_NAME_RE.test(name);
}

export function canDeletePartyEmoji(
  spaceOwnerId: string,
  emojiCreatorId: string,
  actorUserId: string,
): boolean {
  return actorUserId === spaceOwnerId || actorUserId === emojiCreatorId;
}

export const MAX_PARTY_CHAT_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB
export const MAX_PARTY_CHAT_ATTACHMENTS = 5;
export const DEFAULT_PARTY_FILE_TTL_MS = 5 * 24 * 60 * 60 * 1000; // 5 days
export const DEFAULT_PARTY_SPACE_FILES_QUOTA_BYTES = 500 * 1024 * 1024; // 500 MiB
export const PARTY_CHAT_ATTACHMENT_EXPIRED_MESSAGE =
  'Файл удалён (срок хранения 5 дней истёк)';

export interface PartyVoiceNote {
  id: string;
  durationMs: number;
  mimeType: string;
  sizeBytes: number;
  waveform: number[];
}

export interface PartyChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: number;
  expiresAt: number;
  expired?: boolean;
  textPreview?: string;
}

export interface PartyFileUploadProgressEvent {
  uploadId: string;
  spaceId: string;
  fileName: string;
  loadedBytes: number;
  totalBytes: number;
}

export function isPartyChatImageMime(mimeType: string): boolean {
  const clean = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  return (ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(clean);
}

export interface PartyChatMessage {
  id: string;
  spaceId: string;
  authorId: string;
  authorHandle: string;
  authorColor: string;
  text: string;
  voiceNote?: PartyVoiceNote;
  attachments?: PartyChatAttachment[];
  createdAt: number;
}

export type SttProvider = 'tinyasr' | 'openai_compatible';
export type TinyAsrLanguage = 'auto' | 'ru' | 'en' | 'uk';
export type TinyAsrAssetId = 'wasm' | 'vad' | 'en-ru-uk' | 'tinylid';

export interface VoiceDictationSettings {
  provider: SttProvider;
  tinyAsrLanguage: TinyAsrLanguage;
  autoSendAfterDictation: boolean;
  autoMuteVoiceCall: boolean;
  cloudBaseUrl: string;
  cloudModel: string;
  cloudLanguage: string;
  hasCloudApiKey: boolean;
}

export interface VoiceDictationSettingsUpdate {
  provider?: SttProvider;
  tinyAsrLanguage?: TinyAsrLanguage;
  autoSendAfterDictation?: boolean;
  autoMuteVoiceCall?: boolean;
  cloudBaseUrl?: string;
  cloudModel?: string;
  cloudLanguage?: string;
  cloudApiKey?: string | null;
}

export interface TinyAsrModelStatus {
  id: TinyAsrAssetId;
  fileName: string;
  label: string;
  sizeMb: number;
  installed: boolean;
}

export type AutocompleteEngine = 'managed_llama' | 'external_localhost';
export type AutocompleteModelId = 'qwen3.5-0.8b' | 'qwen3-0.6b' | 'lfm2.5-1.2b' | 'qwen3.5-2b';
export type AutocompleteIdleTimeoutMinutes = 2 | 5 | 15;
export type AutocompleteRuntimeState = 'unloaded' | 'starting' | 'ready' | 'error';

export interface AutocompleteSettings {
  enabled: boolean;
  inlineEnabled: boolean;
  postResponseEnabled: boolean;
  engine: AutocompleteEngine;
  modelId: AutocompleteModelId;
  idleUnloadMinutes: AutocompleteIdleTimeoutMinutes;
  externalBaseUrl: string;
  externalModel: string;
}

export interface AutocompleteSettingsUpdate {
  enabled?: boolean;
  inlineEnabled?: boolean;
  postResponseEnabled?: boolean;
  engine?: AutocompleteEngine;
  modelId?: AutocompleteModelId;
  idleUnloadMinutes?: AutocompleteIdleTimeoutMinutes;
  externalBaseUrl?: string;
  externalModel?: string;
}

export interface AutocompleteModelStatus {
  id: AutocompleteModelId;
  label: string;
  description: string;
  fileName: string;
  sizeMb: number;
  installed: boolean;
}

export interface AutocompleteRuntimeStatus {
  state: AutocompleteRuntimeState;
  engine: AutocompleteEngine;
  runtimeInstalled: boolean;
  activeModelId: AutocompleteModelId | null;
  lastError?: string;
  lastLatencyMs?: number;
}

export interface AutocompleteDownloadProgressEvent {
  target: 'runtime' | AutocompleteModelId;
  progress: number;
}

export interface AutocompleteHistoryMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface AutocompleteRequest {
  requestId: string;
  mode: 'inline' | 'next_reply';
  prefix: string;
  history: AutocompleteHistoryMessage[];
  agentName?: string;
  projectName?: string;
}

export interface AutocompleteResult {
  requestId: string;
  suggestion: string;
  latencyMs: number;
  cancelled?: boolean;
}

export interface SideComment {
  id: string;
  worktreeId: string;
  anchorType: 'message' | 'diff_line';
  anchorId: string;
  authorId: string;
  authorHandle: string;
  authorColor: string;
  text: string;
  emoji?: string;
  createdAt: number;
  reviewMeta?: ReviewCommentMeta;
}

export const SpaceRoleSchema = z.enum(['owner', 'admin', 'moderator', 'member']);
export type SpaceRole = z.infer<typeof SpaceRoleSchema>;

export const AssignableSpaceRoleSchema = z.enum(['admin', 'moderator', 'member']);
export type AssignableSpaceRole = z.infer<typeof AssignableSpaceRoleSchema>;

export const SPACE_ROLE_RANK: Record<SpaceRole, number> = {
  member: 0,
  moderator: 1,
  admin: 2,
  owner: 3,
};

export function getSpaceRole(
  space: { ownerId: string; memberRoles?: Record<string, AssignableSpaceRole> },
  userId: string,
): SpaceRole {
  if (space.ownerId === userId) return 'owner';
  const role = space.memberRoles?.[userId];
  if (role === 'admin' || role === 'moderator' || role === 'member') return role;
  return 'member';
}

export function canModerateVoice(actor: SpaceRole, target: SpaceRole): boolean {
  return SPACE_ROLE_RANK[actor] >= SPACE_ROLE_RANK.moderator && SPACE_ROLE_RANK[actor] > SPACE_ROLE_RANK[target];
}

export function canKickFromSpace(actor: SpaceRole, target: SpaceRole): boolean {
  return SPACE_ROLE_RANK[actor] >= SPACE_ROLE_RANK.admin && SPACE_ROLE_RANK[actor] > SPACE_ROLE_RANK[target];
}

export function canAssignSpaceRole(
  actor: SpaceRole,
  target: SpaceRole,
  nextRole: AssignableSpaceRole,
): boolean {
  if (SPACE_ROLE_RANK[actor] <= SPACE_ROLE_RANK[target]) return false;
  if (actor === 'owner') return true;
  if (actor === 'admin') return nextRole === 'moderator' || nextRole === 'member';
  return false;
}

export function getAssignableSpaceRoles(actor: SpaceRole, target: SpaceRole): AssignableSpaceRole[] {
  const candidates: AssignableSpaceRole[] = ['admin', 'moderator', 'member'];
  return candidates.filter((role) => canAssignSpaceRole(actor, target, role));
}

export interface VoiceParticipant {
  userId: string;
  handle: string;
  avatarColor: string;
  muted: boolean;
  serverMuted?: boolean;
}

export type PredictionPresetId =
  | 'no_errors'
  | 'more_than_5_files'
  | 'under_60s'
  | 'agent_apologizes'
  | 'custom';

export type PredictionOutcomeKey = 'A' | 'B';
export type PredictionStatus = 'open' | 'locked' | 'resolved' | 'cancelled';

export interface PredictionBet {
  userId: string;
  handle: string;
  avatarColor: string;
  outcome: PredictionOutcomeKey;
  amount: number;
  placedAt: number;
}

export interface PredictionPayout {
  userId: string;
  handle: string;
  outcome: PredictionOutcomeKey;
  staked: number;
  payout: number;
  net: number;
}

export interface PartyPrediction {
  id: string;
  spaceId: string;
  preset: PredictionPresetId;
  question: string;
  optionA: string;
  optionB: string;
  targetWorktreeId?: string;
  targetWorktreeName?: string;
  targetOwnerId?: string;
  creatorId: string;
  creatorHandle: string;
  status: PredictionStatus;
  createdAt: number;
  lockAt: number;
  lockedAt?: number;
  resolvedAt?: number;
  bets: PredictionBet[];
  poolA: number;
  poolB: number;
  suggestedOutcome?: PredictionOutcomeKey;
  suggestedReason?: string;
  winningOutcome?: PredictionOutcomeKey;
  payouts?: PredictionPayout[];
  refunded?: boolean;
}

export interface SpacePredictionState {
  spaceId: string;
  prediction: PartyPrediction | null;
  balances: Record<string, number>;
  defaultBalance: number;
  bailoutAmount: number;
}

export type BingoAutoDetector =
  | 'agent_error'
  | 'agent_apology'
  | 'diff_over_5'
  | 'diff_over_10'
  | 'diff_more_deletions'
  | 'long_turn_60s';

export interface PartyBingoCell {
  index: number;
  text: string;
  detector?: BingoAutoDetector;
  checkedBy?: {
    userId: string;
    handle: string;
    avatarColor: string;
    checkedAt: number;
  };
  hinted?: boolean;
  hintReason?: string;
}

export interface PartyBingoCard {
  id: string;
  spaceId: string;
  createdAt: number;
  createdByHandle: string;
  cells: PartyBingoCell[];
  completedLines: number[][];
  fullHouse: boolean;
  lastBingoAt?: number;
}

export interface PromptSuggestion {
  id: string;
  worktreeId: string;
  authorId: string;
  authorHandle: string;
  authorColor: string;
  text: string;
  createdAt: number;
}

export interface QuestionOptionVote {
  userId: string;
  handle: string;
  avatarColor: string;
  fieldKey: string;
  optionValue: string;
  votedAt: number;
}

export type ChallengeStatus = 'pending' | 'accepted';

export interface PartyChallengeItem {
  id: string;
  text: string;
  custom?: boolean;
}

export interface ActiveWorktreeChallenge {
  id: string;
  spinId: string;
  spaceId: string;
  worktreeId: string;
  worktreeName: string;
  ownerId: string;
  challengeId: string;
  text: string;
  winnerIndex: number;
  triggeredById: string;
  triggeredByHandle: string;
  status: ChallengeStatus;
  spunAt: number;
  acceptedAt?: number;
}

export interface SpaceChallengeWheelState {
  spaceId: string;
  items: PartyChallengeItem[];
  enabledWorktreeIds: string[];
  cooldownUntilByWorktree: Record<string, number>;
  activeByWorktree: Record<string, ActiveWorktreeChallenge>;
  lastSpin?: {
    spinId: string;
    worktreeId: string;
    worktreeName: string;
    winnerIndex: number;
    text: string;
    triggeredByHandle: string;
    spunAt: number;
  };
}

export interface PartySpace {
  id: string;
  name: string;
  inviteCode: string;
  ownerId: string;
  memberRoles?: Record<string, AssignableSpaceRole>;
  voiceMutedUserIds?: string[];
  members: PartyUser[];
  worktrees: RemoteWorktree[];
  chatMessages: PartyChatMessage[];
  emojis?: PartyEmoji[];
  voiceParticipants?: VoiceParticipant[];
  predictionState?: SpacePredictionState;
  bingoCard?: PartyBingoCard | null;
  challengeWheel?: SpaceChallengeWheelState;
}

export interface PartySessionSnapshot {
  connected: boolean;
  connectionState?: 'connecting' | 'retrying' | 'expired';
  supportsDrafts?: boolean;
  supportsThreadHistory?: boolean;
  serverUrl: string;
  user: PartyUser | null;
  friends: PartyUser[];
  incomingRequests: FriendRequestItem[];
  outgoingRequests: FriendRequestItem[];
  spaces: PartySpace[];
  activeSpaceId: string | null;
}

export interface RelayRestart {
  requestId: string;
  revision: string;
  expiresAt: number;
  phase: 'pending' | 'approved' | 'cancelled';
  agreed: number;
  total: number;
}

export type RpcMethod = 'fs.tree' | 'fs.read' | 'git.fileDiff' | 'git.exportSnapshot' | 'media.read';

export interface PublishedWorktreePayload {
  localId: string;
  projectKey?: string;
  projectName: string;
  name: string;
  branch: string;
  visibility: WorktreeVisibility;
  agentStatus: AgentStatus;
  agentType?: AgentType;
  diffSummary: DiffFileSummary[];
  sharedPorts: SharedPort[];
  whitelistedScripts: string[];
}

export type PartyWsClientMsg =
  | { type: 'relay.restart.vote'; requestId: string; agree: boolean }
  | { type: 'ping'; ts: number }
  | { type: 'worktree.publish'; spaceId: string; worktrees: PublishedWorktreePayload[] }
  | { type: 'worktree.watch'; worktreeId: string | null; activity?: WatcherActivity }
  | { type: 'agent.history'; worktreeId: string }
  | {
      type: 'agent.event';
      spaceId: string;
      localWorktreeId: string;
      event: AgentEvent;
      sourceMode?: SessionMode;
    }
  | { type: 'agent.draft'; spaceId: string; localWorktreeId: string; thread: PartyThread; text: string }
  | { type: 'diff.update'; spaceId: string; localWorktreeId: string; diffSummary: DiffFileSummary[] }
  | {
      type: 'pty.state';
      spaceId: string;
      localWorktreeId: string;
      sessionId: string;
      channel?: TerminalChannel;
      agentType?: AgentType;
      active: boolean;
      exitCode?: number | null;
      cols?: number;
      rows?: number;
      seq?: number;
      data?: string;
    }
  | {
      type: 'pty.output';
      spaceId: string;
      localWorktreeId: string;
      sessionId: string;
      channel?: TerminalChannel;
      seq?: number;
      data: string;
    }
  | { type: 'party.chat'; spaceId: string; text: string }
  | {
      type: 'side.comment';
      worktreeId: string;
      anchorType: 'message' | 'diff_line';
      anchorId: string;
      text: string;
      emoji?: string;
    }
  | {
      type: 'review.sync';
      spaceId: string;
      localWorktreeId: string;
      reviewId: string;
      stale?: boolean;
      comments: Array<{
        id: string;
        anchorId: string;
        text: string;
        reviewMeta: ReviewCommentMeta;
      }>;
    }
  | { type: 'canvas.stroke'; stroke: Omit<CanvasStroke, 'authorId' | 'authorHandle'> }
  | { type: 'canvas.cursor'; worktreeId: string; x: number; y: number }
  | { type: 'canvas.clear'; worktreeId: string }
  | { type: 'canvas.pin.add'; worktreeId: string; id: string; x: number; y: number; text: string }
  | { type: 'canvas.pin.delete'; worktreeId: string; pinId: string }
  | { type: 'voice.join'; spaceId: string; muted?: boolean }
  | { type: 'voice.leave'; spaceId: string }
  | { type: 'voice.mute'; spaceId: string; muted: boolean }
  | { type: 'voice.serverMute'; spaceId: string; targetUserId: string; muted: boolean }
  | { type: 'voice.kick'; spaceId: string; targetUserId: string }
  | { type: 'space.setRole'; spaceId: string; targetUserId: string; role: AssignableSpaceRole }
  | { type: 'space.kick'; spaceId: string; targetUserId: string }
  | {
      type: 'voice.signal';
      spaceId: string;
      targetUserId: string;
      signalType: 'offer' | 'answer' | 'ice';
      payload: unknown;
    }
  | {
      type: 'stream.status';
      spaceId: string;
      localWorktreeId: string;
      streamInfo: StreamInfo | null;
    }
  | { type: 'stream.watch'; targetWorktreeId: string }
  | { type: 'stream.unwatch'; targetWorktreeId: string }
  | {
      type: 'stream.signal';
      targetUserId: string;
      worktreeId: string;
      signalType: 'offer' | 'answer' | 'ice';
      payload: unknown;
    }
  | {
      type: 'tunnel.http.req';
      reqId: string;
      targetWorktreeId: string;
      port: number;
      method: string;
      path: string;
      headers: Record<string, string>;
      bodyBase64?: string;
    }
  | {
      type: 'tunnel.http.res';
      reqId: string;
      requesterUserId: string;
      status: number;
      headers: Record<string, string>;
      bodyBase64: string;
      error?: string;
    }
  | { type: 'exec.request'; targetWorktreeId: string; scriptName: string }
  | {
      type: 'exec.decision';
      execId: string;
      requesterUserId: string;
      worktreeId: string;
      approved: boolean;
    }
  | {
      type: 'exec.output';
      execId: string;
      requesterUserId: string;
      worktreeId: string;
      chunk: string;
      done?: boolean;
      exitCode?: number;
    }
  | {
      type: 'rpc.request';
      reqId: string;
      targetWorktreeId: string;
      method: RpcMethod;
      params: Record<string, unknown>;
    }
  | {
      type: 'rpc.response';
      reqId: string;
      requesterUserId: string;
      ok: boolean;
      data?: unknown;
      error?: string;
    }
  | {
      type: 'prediction.create';
      spaceId: string;
      preset: PredictionPresetId;
      question: string;
      optionA: string;
      optionB: string;
      targetWorktreeId?: string;
      lockSeconds?: number;
    }
  | {
      type: 'prediction.bet';
      spaceId: string;
      predictionId: string;
      outcome: PredictionOutcomeKey;
      amount: number;
    }
  | { type: 'prediction.lock'; spaceId: string; predictionId: string }
  | {
      type: 'prediction.resolve';
      spaceId: string;
      predictionId: string;
      winningOutcome: PredictionOutcomeKey;
    }
  | { type: 'prediction.cancel'; spaceId: string; predictionId: string }
  | { type: 'bingo.new'; spaceId: string }
  | { type: 'bingo.toggle'; spaceId: string; cardId: string; cellIndex: number }
  | { type: 'bingo.edit'; spaceId: string; cardId: string; cellIndex: number; text: string }
  | { type: 'prompt.suggest'; worktreeId: string; text: string }
  | { type: 'prompt.suggest.dismiss'; worktreeId: string; suggestionId: string }
  | { type: 'prompt.suggest.pause'; worktreeId: string; paused: boolean }
  | {
      type: 'question.vote';
      worktreeId: string;
      requestId: string;
      fieldKey: string;
      optionValue: string;
      multiple?: boolean;
    }
  | { type: 'challenge.optin'; worktreeId: string; enabled: boolean }
  | { type: 'challenge.spin'; spaceId: string; worktreeId: string }
  | {
      type: 'challenge.respond';
      spaceId: string;
      worktreeId: string;
      challengeId: string;
      action: 'accept' | 'skip' | 'complete';
    }
  | { type: 'challenge.item.add'; spaceId: string; text: string }
  | { type: 'challenge.item.remove'; spaceId: string; itemId: string }
  | { type: 'soundboard.play'; spaceId: string; soundId: SoundboardSoundId };

export const SOUNDBOARD_SOUND_IDS = [
  'drumroll',
  'sad_trombone',
  'airhorn',
  'vine_boom',
  'rimshot',
  'fanfare',
  'bruh',
  'applause',
  'ping',
  'shutdown',
] as const;

export const SoundboardSoundIdSchema = z.enum(SOUNDBOARD_SOUND_IDS);
export type SoundboardSoundId = z.infer<typeof SoundboardSoundIdSchema>;

export const SOUNDBOARD_USER_COOLDOWN_MS = 3_000;
export const SOUNDBOARD_SPACE_COOLDOWN_MS = 1_500;

export interface SoundboardPlayEvent {
  spaceId: string;
  soundId: SoundboardSoundId;
  senderId: string;
  senderHandle: string;
  avatarColor: string;
  playedAt: number;
}

export type PartyWsServerMsg =
  | { type: 'relay.restart'; restart: RelayRestart; serverTime?: number }
  | { type: 'desktop.release'; version: string; tag: string; ts: number }
  | { type: 'pong'; ts: number }
  | { type: 'state.sync'; snapshot: Omit<PartySessionSnapshot, 'connected' | 'serverUrl' | 'activeSpaceId'> }
  | {
      type: 'worktree.history';
      worktreeId: string;
      events: AgentEvent[];
      comments: SideComment[];
      strokes: CanvasStroke[];
      pins: CanvasPin[];
      terminal?: RemoteTerminalSnapshot | null;
      tuiTerminal?: RemoteTerminalSnapshot | null;
    }
  | { type: 'agent.event'; worktreeId: string; event: AgentEvent }
  | { type: 'agent.history'; worktreeId: string; events: AgentEvent[] }
  | { type: 'agent.draft'; worktreeId: string; thread: PartyThread; text: string }
  | { type: 'diff.update'; worktreeId: string; diffSummary: DiffFileSummary[] }
  | {
      type: 'pty.state';
      worktreeId: string;
      sessionId: string;
      channel?: TerminalChannel;
      agentType?: AgentType;
      active: boolean;
      exitCode?: number | null;
      cols?: number;
      rows?: number;
      seq?: number;
      data?: string;
    }
  | {
      type: 'pty.output';
      worktreeId: string;
      sessionId: string;
      channel?: TerminalChannel;
      seq?: number;
      data: string;
    }
  | { type: 'pty.clear'; worktreeId: string; channel?: TerminalChannel }
  | { type: 'party.chat'; message: PartyChatMessage }
  | { type: 'party.emoji.added'; spaceId: string; emoji: PartyEmoji }
  | { type: 'party.emoji.deleted'; spaceId: string; emojiId: string }
  | { type: 'side.comment'; comment: SideComment }
  | { type: 'review.comments'; worktreeId: string; comments: SideComment[] }
  | { type: 'canvas.stroke'; stroke: CanvasStroke }
  | { type: 'canvas.cursor'; cursor: CanvasCursor }
  | { type: 'canvas.clear'; worktreeId: string }
  | { type: 'canvas.pin.add'; pin: CanvasPin }
  | { type: 'canvas.pin.delete'; worktreeId: string; pinId: string }
  | { type: 'voice.peers'; spaceId: string; participants: VoiceParticipant[] }
  | { type: 'voice.serverMuted'; spaceId: string; muted: boolean; byHandle: string }
  | { type: 'voice.kicked'; spaceId: string; byHandle: string }
  | { type: 'space.kicked'; spaceId: string; spaceName: string; byHandle: string }
  | {
      type: 'voice.signal';
      spaceId: string;
      fromUserId: string;
      signalType: 'offer' | 'answer' | 'ice';
      payload: unknown;
    }
  | {
      type: 'watcher.joined';
      worktreeId: string;
      worktreeName: string;
      watcher: PartyUser;
    }
  | {
      type: 'stream.watch';
      worktreeId: string;
      localWorktreeId: string;
      watcherUserId: string;
    }
  | {
      type: 'stream.unwatch';
      worktreeId: string;
      watcherUserId: string;
    }
  | {
      type: 'stream.signal';
      fromUserId: string;
      worktreeId: string;
      signalType: 'offer' | 'answer' | 'ice';
      payload: unknown;
    }
  | {
      type: 'tunnel.http.req';
      reqId: string;
      requesterUserId: string;
      localWorktreeId: string;
      port: number;
      method: string;
      path: string;
      headers: Record<string, string>;
      bodyBase64?: string;
    }
  | {
      type: 'tunnel.http.res';
      reqId: string;
      status: number;
      headers: Record<string, string>;
      bodyBase64: string;
      error?: string;
    }
  | { type: 'exec.request'; request: RemoteExecRequest }
  | {
      type: 'exec.decision';
      execId: string;
      worktreeId: string;
      approved: boolean;
    }
  | {
      type: 'exec.output';
      execId: string;
      worktreeId: string;
      chunk: string;
      done?: boolean;
      exitCode?: number;
    }
  | {
      type: 'rpc.request';
      reqId: string;
      requesterUserId: string;
      localWorktreeId: string;
      method: RpcMethod;
      params: Record<string, unknown>;
    }
  | {
      type: 'rpc.response';
      reqId: string;
      ok: boolean;
      data?: unknown;
      error?: string;
    }
  | { type: 'prediction.state'; state: SpacePredictionState }
  | { type: 'bingo.state'; spaceId: string; card: PartyBingoCard | null }
  | { type: 'prompt.suggestions'; worktreeId: string; suggestions: PromptSuggestion[] }
  | { type: 'prompt.suggestions.paused'; worktreeId: string; paused: boolean }
  | {
      type: 'question.votes';
      worktreeId: string;
      requestId: string;
      votes: QuestionOptionVote[];
    }
  | { type: 'challenge.state'; state: SpaceChallengeWheelState }
  | { type: 'soundboard.played'; event: SoundboardPlayEvent }
  | { type: 'error'; message: string };

export const WsMessageSchema = z.object({
  type: z.string(),
});

// ============================================================================
// Privacy & Secret Redaction Helpers
// ============================================================================

export const SECRET_FILE_DENYLIST = [
  /(^|[\\/])\.env($|\.(?!example$|sample$).*)/i,
  /\.(pem|key|p12|pfx)$/i,
  /(^|[\\/])id_(rsa|ed25519)(\.pub)?$/i,
  /credentials.*\.json$/i,
  /service-account.*\.json$/i,
  /(^|[\\/])(\.git|\.ssh|\.aws|\.gnupg)([\\/]|$)/i,
  /(^|[\\/])(\.npmrc|\.netrc|\.pypirc|\.git-credentials|auth\.json|agents\.local\.json)$/i,
  /(^|[\\/])partyvibe-(state\.json|server\.(json|key))($|\..*\.tmp$)/i,
] as const;

export function isSecretFile(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/');
  return SECRET_FILE_DENYLIST.some((rx) => rx.test(normalized));
}

const SECRET_VALUE_PATTERNS = [
  /\bsk-[a-zA-Z0-9_-]{20,}\b/g,
  /\bsk-ant-[a-zA-Z0-9_-]{20,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /(Bearer\s+)[A-Za-z0-9._-]{20,}/gi,
];

export function redactSecrets(input: string): string {
  let out = input;
  for (const rx of SECRET_VALUE_PATTERNS) {
    out = out.replace(rx, '[REDACTED_SECRET]');
  }
  return out;
}

export function redactDraft(input: string): string {
  const redacted = redactSecrets(input);
  // Partial keys and assignments can arrive well before a complete credential matches.
  return sensitivePrompt(redacted) ? '' : redacted.slice(0, AGENT_DRAFT_TEXT_LIMIT);
}

// One instance per local run or publishing socket. Never reuse pending text across speakers.
export class AgentEventRedactor {
  private readonly streams = new Map<string, StreamRedactor>();

  redact(event: AgentEvent, worktreeId = ''): AgentEvent {
    if (event.type !== 'assistant_text' && event.type !== 'thinking') return redactAgentEvent(event);
    const key = JSON.stringify([worktreeId, event.thread?.id, event.runId, event.type, event.messageId]);
    // Limit the state retained for incomplete messages on a long-lived connection.
    if (key.length > 12_000) return { ...event, delta: '[REDACTED_SECRET]' };
    const stream = this.streams.get(key) ?? new StreamRedactor();
    this.streams.delete(key);
    const done = event.type === 'assistant_text' && !!event.done;
    const delta = stream.push(event.delta, done);
    if (!done) {
      if (this.streams.size >= 128) this.streams.delete(this.streams.keys().next().value!);
      this.streams.set(key, stream);
    }
    return { ...event, delta };
  }
}

export function sanitizePartyAttachments(attachments?: string[]): string[] | undefined {
  if (!attachments || attachments.length === 0) return undefined;
  const safe: string[] = [];
  let total = 0;
  for (const item of attachments) {
    if (safe.length >= MAX_IMAGE_ATTACHMENTS) break;
    if (!isSafeImageDataUrl(item)) continue;
    if (item.length > MAX_PARTY_ATTACHMENT_LENGTH) continue;
    if (total + item.length > MAX_PARTY_ATTACHMENTS_TOTAL_LENGTH) continue;
    safe.push(item);
    total += item.length;
  }
  return safe.length > 0 ? safe : undefined;
}

export function redactAgentEvent(event: AgentEvent): AgentEvent {
  switch (event.type) {
    case 'user_message': {
      const attachments = sanitizePartyAttachments(event.attachments);
      const { attachments: _dropped, ...rest } = event;
      return {
        ...rest,
        text: redactAssignments(redactSecrets(event.text)),
        ...(attachments ? { attachments } : {}),
      };
    }
    case 'status':
      return event.error !== undefined
        ? { ...event, error: redactAssignments(redactSecrets(event.error)) }
        : event;
    case 'assistant_text':
      return { ...event, delta: redactSecrets(event.delta) };
    case 'thinking':
      return { ...event, delta: redactSecrets(event.delta) };
    case 'tool_call':
      return { ...event, inputSummary: redactAssignments(redactSecrets(event.inputSummary)) };
    case 'tool_result':
      return { ...event, outputSnippet: redactAssignments(redactSecrets(event.outputSnippet)) };
    case 'pty_chunk':
      return { ...event, data: redactSecrets(event.data) };
    case 'question': {
      const redactText = (s: string) => redactAssignments(redactSecrets(s));
      return {
        ...event,
        ...(event.header !== undefined ? { header: redactText(event.header) } : {}),
        question: redactText(event.question),
        ...(event.options
          ? {
              options: event.options.map((opt) => ({
                ...opt,
                label: redactText(opt.label),
                ...(opt.value !== undefined ? { value: redactText(opt.value) } : {}),
                ...(opt.description !== undefined ? { description: redactText(opt.description) } : {}),
              })),
            }
          : {}),
        ...(event.fields
          ? {
              fields: event.fields.map((field) => ({
                ...field,
                ...(field.title !== undefined ? { title: redactText(field.title) } : {}),
                ...(field.description !== undefined ? { description: redactText(field.description) } : {}),
                ...(field.options
                  ? {
                      options: field.options.map((opt) => ({
                        ...opt,
                        label: redactText(opt.label),
                        ...(opt.value !== undefined ? { value: redactText(opt.value) } : {}),
                        ...(opt.description !== undefined ? { description: redactText(opt.description) } : {}),
                      })),
                    }
                  : {}),
              })),
            }
          : {}),
        ...(event.resources ? { resources: event.resources.map((r) => redactText(r)) } : {}),
      };
    }
    case 'question_resolved': {
      const redactText = (s: string) => redactAssignments(redactSecrets(s));
      return {
        ...event,
        ...(event.question !== undefined ? { question: redactText(event.question) } : {}),
        ...(event.answerSummary !== undefined ? { answerSummary: redactText(event.answerSummary) } : {}),
      };
    }
    case 'todo_list':
      return {
        ...event,
        items: event.items.map((item) => ({
          ...item,
          content: redactAssignments(redactSecrets(item.content)),
        })),
      };
    case 'background_tasks': {
      const redactText = (s: string) => redactAssignments(redactSecrets(s));
      return {
        ...event,
        tasks: event.tasks.map((task) => ({
          ...task,
          title: redactText(task.title),
          ...(task.role !== undefined ? { role: redactText(task.role) } : {}),
          ...(task.model !== undefined ? { model: redactText(task.model) } : {}),
          ...(task.description !== undefined ? { description: redactText(task.description) } : {}),
          ...(task.command !== undefined ? { command: redactText(task.command) } : {}),
          ...(task.progress !== undefined ? { progress: redactText(task.progress) } : {}),
          ...(task.resultSnippet !== undefined ? { resultSnippet: redactText(task.resultSnippet) } : {}),
        })),
      };
    }
    case 'agent_media': {
      const preview =
        event.previewDataUrl &&
        isSafeImageDataUrl(event.previewDataUrl) &&
        event.previewDataUrl.length <= MAX_AGENT_MEDIA_PREVIEW_LENGTH
          ? event.previewDataUrl
          : undefined;
      const { previewDataUrl: _dropped, ...rest } = event;
      return {
        ...rest,
        ...(event.caption !== undefined ? { caption: redactAssignments(redactSecrets(event.caption)) } : {}),
        ...(preview ? { previewDataUrl: preview } : {}),
      };
    }
    case 'helper_update':
      return {
        ...event,
        ...(event.summary !== undefined
          ? { summary: redactAssignments(redactSecrets(event.summary)) }
          : {}),
      };
    case 'workflow_update':
      return {
        ...event,
        ...(event.summary !== undefined
          ? { summary: redactAssignments(redactSecrets(event.summary)) }
          : {}),
        ...(event.error !== undefined
          ? { error: redactAssignments(redactSecrets(event.error)) }
          : {}),
      };
    case 'context_compaction':
      return {
        ...event,
        ...(event.summary !== undefined
          ? { summary: redactAssignments(redactSecrets(event.summary)) }
          : {}),
      };
    default:
      return event;
  }
}

// ---------------------------------------------------------------------------
// AI UI Setup (project scaffolding for DESIGN.md, guardrails, skills, CI)
// ---------------------------------------------------------------------------

export type UiSetupPreference = 'ask' | 'full' | 'minimal' | 'off';

export type UiSetupPreset = 'full' | 'minimal' | 'skip';

export type UiSetupProjectKind = 'ui' | 'non_ui';

export interface UiSetupFilePlanEntry {
  relPath: string;
  action: 'create' | 'append' | 'skip';
  reason?: string;
}

export interface UiSetupInspection {
  projectRoot: string;
  projectName: string;
  detectedKind: UiSetupProjectKind;
  detectedStack?: string;
  defaultScanRoot: string;
  isGitHubRepo: boolean;
  hasPackageJson: boolean;
  extractedCssTokensCount: number;
  alreadyConfigured: boolean;
}

export interface UiSetupApplyOptions {
  projectRoot: string;
  preset: UiSetupPreset;
  scanRoot?: string;
  includeWorkflow?: boolean;
}

export interface UiSetupApplyResult {
  preset: UiSetupPreset;
  alreadyConfigured: boolean;
  created: string[];
  updated: string[];
  skipped: string[];
}
