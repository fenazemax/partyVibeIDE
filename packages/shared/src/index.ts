import { z } from 'zod';

export const AgentTypeSchema = z.enum([
  'claude',
  'codex',
  'agy',
  'opencode',
  'kimi',
  'pty',
]);
export type AgentType = z.infer<typeof AgentTypeSchema>;

export const AgentStatusSchema = z.enum([
  'idle',
  'thinking',
  'tool_running',
  'waiting_approval',
  'error',
]);
export type AgentStatus = z.infer<typeof AgentStatusSchema>;

export const WorktreeVisibilitySchema = z.enum([
  'party',
  'diff_only',
  'private',
]);
export type WorktreeVisibility = z.infer<typeof WorktreeVisibilitySchema>;

export const AgentEventSchema = z.discriminatedUnion('type', [
  z.object({
    id: z.string(),
    ts: z.number(),
    type: z.literal('status'),
    state: AgentStatusSchema,
  }),
  z.object({
    id: z.string(),
    ts: z.number(),
    type: z.literal('user_message'),
    text: z.string(),
    attachments: z.array(z.string()).optional(),
  }),
  z.object({
    id: z.string(),
    ts: z.number(),
    type: z.literal('assistant_text'),
    messageId: z.string(),
    delta: z.string(),
    done: z.boolean().optional(),
  }),
  z.object({
    id: z.string(),
    ts: z.number(),
    type: z.literal('thinking'),
    messageId: z.string(),
    delta: z.string(),
    collapsed: z.boolean().optional(),
  }),
  z.object({
    id: z.string(),
    ts: z.number(),
    type: z.literal('tool_call'),
    callId: z.string(),
    name: z.string(),
    inputSummary: z.string(),
    status: z.enum(['running', 'done', 'error']),
  }),
  z.object({
    id: z.string(),
    ts: z.number(),
    type: z.literal('tool_result'),
    callId: z.string(),
    outputSnippet: z.string(),
    exitCode: z.number().optional(),
    filesChanged: z.array(z.string()).optional(),
  }),
  z.object({
    id: z.string(),
    ts: z.number(),
    type: z.literal('pty_chunk'),
    data: z.string(),
  }),
]);
export type AgentEvent = z.infer<typeof AgentEventSchema>;

export const WsMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('ping'),
    ts: z.number(),
  }),
  z.object({
    type: z.literal('pong'),
    ts: z.number(),
  }),
  z.object({
    type: z.literal('presence.update'),
    userId: z.string(),
    spaceId: z.string(),
    worktreeId: z.string().nullable(),
    agentStatus: AgentStatusSchema.optional(),
  }),
  z.object({
    type: z.literal('agent.event'),
    worktreeId: z.string(),
    event: AgentEventSchema,
  }),
]);
export type WsMessage = z.infer<typeof WsMessageSchema>;

export interface DetectedAgent {
  type: AgentType;
  label: string;
  command: string;
  available: boolean;
  version?: string;
}

export interface ProjectRecord {
  id: string;
  name: string;
  rootPath: string;
  remoteUrl: string | null;
  autoInitializedGit: boolean;
  spannerCgRepoId?: string | null;
  addedAt: number;
}

export interface SpannerCgStatus {
  hasProjectConfig: boolean;
  repoId: string | null;
  cliInstalled: boolean;
  machineConfigured: boolean;
  backend: 'cloud' | 'omni' | null;
  endpoint: string | null;
  syncState: 'idle' | 'syncing' | 'synced' | 'needs_setup' | 'error';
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
  path: string; // relative posix path
  type: 'file' | 'dir';
  isSecret: boolean;
  children?: FileTreeEntry[];
}

export interface BrowserState {
  url: string;
  title: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  cdpPort: number;
}

export const SECRET_FILE_DENYLIST = [
  /(^|[\\/])\.env($|\.(?!example$|sample$).*)/i,
  /\.(pem|key|p12|pfx)$/i,
  /(^|[\\/])id_(rsa|ed25519)(\.pub)?$/i,
  /credentials.*\.json$/i,
  /service-account.*\.json$/i,
  /(^|[\\/])\.git[\\/]config$/i,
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
