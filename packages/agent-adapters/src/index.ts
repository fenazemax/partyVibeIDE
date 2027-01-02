import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import {
  OPENCODE_V2_REQUIRED_MESSAGE,
  type AgentBackgroundTask,
  type AgentEvent,
  type AgentQuestionField,
  type AgentQuestionOption,
  type AgentTodoItem,
  type AgentType,
  type DetectedAgent,
} from '@partyvibe/shared';

const execFileAsync = promisify(execFile);

export interface AgentModelOption {
  id: string;
  label: string;
  contextWindow?: number;
  efforts?: string[];
  defaultEffort?: string;
}

export function normalizeEffortList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    let id = '';
    if (typeof item === 'string') {
      id = item.trim();
    } else if (item && typeof item === 'object') {
      const rec = item as { effort?: unknown; id?: unknown; name?: unknown };
      if (typeof rec.effort === 'string') id = rec.effort.trim();
      else if (typeof rec.id === 'string') id = rec.id.trim();
      else if (typeof rec.name === 'string') id = rec.name.trim();
    }
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out.length > 0 ? out : undefined;
}

export function resolveValidEffort(
  current: string | undefined,
  efforts?: readonly string[],
  defaultEffort?: string,
): string {
  if (!efforts || efforts.length === 0) return '';
  if (current && efforts.includes(current)) return current;
  if (defaultEffort && efforts.includes(defaultEffort)) return defaultEffort;
  return efforts[0]!;
}

interface LocalAgentOverride {
  command?: string;
  env?: Record<string, string>;
  prepare?: string;
}

function getLocalAgentsConfigPath(): string {
  return process.env.PARTYVIBE_AGENT_CONFIG || join(homedir(), '.partyvibe', 'agents.local.json');
}

function loadLocalAgentOverride(command: string): LocalAgentOverride | null {
  try {
    const configPath = getLocalAgentsConfigPath();
    if (!existsSync(configPath)) return null;
    const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as {
      agents?: Record<string, LocalAgentOverride>;
    };
    const override = parsed.agents?.[command];
    if (!override || typeof override !== 'object') return null;
    return override;
  } catch {
    return null;
  }
}

function runPrepareScript(script: string): Promise<'ok' | 'disabled'> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(script, {
        shell: true,
        windowsHide: true,
        stdio: 'ignore',
      });
    } catch {
      resolve('disabled');
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // ignore
      }
      resolve('disabled');
    }, 6000);
    child.on('error', () => {
      clearTimeout(timer);
      resolve('disabled');
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 2 ? 'disabled' : 'ok');
    });
  });
}

function resolveCommandOverride(raw: string): { file: string; useShell: boolean } {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(raw)) {
    return { file: raw, useShell: true };
  }
  return { file: raw, useShell: false };
}

function compareVersionDesc(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return b.localeCompare(a);
}

/**
 * Finds the newest Orca-managed OpenCode v2 binary if installed on this machine.
 */
export function findOrcaOpenCodeExecutable(): string | null {
  const binary = process.platform === 'win32' ? 'opencode.exe' : 'opencode';
  const baseDirs: string[] = [];
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
    baseDirs.push(join(appData, 'orca', 'agent-runtimes', 'opencode2'));
  } else if (process.platform === 'darwin') {
    baseDirs.push(join(homedir(), 'Library', 'Application Support', 'orca', 'agent-runtimes', 'opencode2'));
  } else {
    const xdgConfig = process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config');
    baseDirs.push(join(xdgConfig, 'orca', 'agent-runtimes', 'opencode2'));
  }

  for (const base of baseDirs) {
    if (!existsSync(base)) continue;
    try {
      const versions = readdirSync(base, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort(compareVersionDesc);
      for (const ver of versions) {
        const candidate = join(base, ver, binary);
        if (existsSync(candidate)) return candidate;
      }
    } catch {
      // ignore unreadable runtime dir
    }
  }
  return null;
}

interface ExecutableCandidate {
  file: string;
  useShell: boolean;
}

interface ParsedExecutableVersion {
  major: number;
  minor: number;
  patch: number;
}

const OPENCODE_VERSION_CACHE_TTL_MS = 5 * 60_000;
const OPENCODE_VERSION_PROBE_TIMEOUT_MS = 3000;
const openCodeVersionCache = new Map<
  string,
  { ts: number; version: ParsedExecutableVersion | null }
>();

export function clearOpenCodeVersionCache(): void {
  openCodeVersionCache.clear();
}

export function parseOpenCodeVersion(output: string): ParsedExecutableVersion | null {
  const match = output.match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!match) return null;
  const major = Number.parseInt(match[1]!, 10);
  const minor = Number.parseInt(match[2]!, 10);
  const patch = Number.parseInt(match[3] ?? '0', 10);
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) return null;
  return { major, minor, patch };
}

function compareParsedVersionDesc(a: ParsedExecutableVersion, b: ParsedExecutableVersion): number {
  if (a.major !== b.major) return b.major - a.major;
  if (a.minor !== b.minor) return b.minor - a.minor;
  return b.patch - a.patch;
}

export function unwrapWindowsOpenCodeCmdShim(cmdPath: string): string | null {
  if (!/\.cmd$/i.test(cmdPath)) return null;
  const dir = dirname(cmdPath);
  const directCandidates = [
    join(dir, 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe'),
    join(dir, 'node_modules', '@opencode', 'cli-win32-x64', 'bin', 'opencode.exe'),
    join(dir, 'node_modules', '@opencode', 'cli-win32-arm64', 'bin', 'opencode.exe'),
    join(dir, 'node_modules', 'opencode-windows-x64', 'bin', 'opencode.exe'),
    join(dir, 'node_modules', 'opencode-windows-arm64', 'bin', 'opencode.exe'),
    join(dir, 'node_modules', 'opencode-ai', 'node_modules', 'opencode-windows-x64', 'bin', 'opencode.exe'),
    join(dir, 'node_modules', 'opencode-ai', 'node_modules', 'opencode-windows-arm64', 'bin', 'opencode.exe'),
  ];
  for (const candidate of directCandidates) {
    if (existsSync(candidate)) return candidate;
  }
  try {
    if (existsSync(cmdPath)) {
      const content = readFileSync(cmdPath, 'utf8').slice(0, 8192);
      const match = content.match(/node_modules[\\/][^"'\r\n]+?opencode\.exe/i);
      if (match) {
        const resolved = join(dir, match[0].replace(/\\/g, '/'));
        if (existsSync(resolved)) return resolved;
      }
    }
  } catch {
    // ignore unreadable shim
  }
  return null;
}

function collectOpenCodeCandidates(): ExecutableCandidate[] {
  const candidates: ExecutableCandidate[] = [];
  const seen = new Set<string>();
  const push = (file: string, useShell: boolean) => {
    if (!existsSync(file)) return;
    const key = process.platform === 'win32' ? file.toLowerCase() : file;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ file, useShell });
  };
  const pushWindowsCmd = (cmdPath: string) => {
    const nativeExe = unwrapWindowsOpenCodeCmdShim(cmdPath);
    if (nativeExe) push(nativeExe, false);
    push(cmdPath, true);
  };
  const pathEntries = (process.env.PATH ?? '').split(delimiter).filter(Boolean);

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
    const appData = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
    for (const dir of pathEntries) {
      push(join(dir, 'opencode.exe'), false);
      push(join(dir, 'opencode2.exe'), false);
    }
    for (const dir of [
      join(homedir(), '.opencode', 'bin'),
      join(localAppData, 'opencode'),
      join(localAppData, 'Programs', 'opencode'),
      join(homedir(), '.local', 'bin'),
      join(homedir(), 'scoop', 'shims'),
      join(homedir(), '.bun', 'bin'),
    ]) {
      push(join(dir, 'opencode.exe'), false);
      push(join(dir, 'opencode2.exe'), false);
    }
    const orca = findOrcaOpenCodeExecutable();
    if (orca) push(orca, false);
    for (const dir of pathEntries) {
      pushWindowsCmd(join(dir, 'opencode.cmd'));
      pushWindowsCmd(join(dir, 'opencode2.cmd'));
    }
    for (const dir of [
      join(appData, 'npm'),
      join(localAppData, 'pnpm', 'bin'),
      join(homedir(), 'scoop', 'shims'),
    ]) {
      pushWindowsCmd(join(dir, 'opencode.cmd'));
      pushWindowsCmd(join(dir, 'opencode2.cmd'));
    }
    return candidates;
  }

  for (const dir of [
    ...pathEntries,
    join(homedir(), '.opencode', 'bin'),
    join(homedir(), '.local', 'bin'),
    join(homedir(), '.bun', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]) {
    push(join(dir, 'opencode'), false);
    push(join(dir, 'opencode2'), false);
  }
  const orca = findOrcaOpenCodeExecutable();
  if (orca) push(orca, false);
  return candidates;
}

async function probeOpenCodeVersion(
  file: string,
  useShell: boolean,
): Promise<ParsedExecutableVersion | null> {
  const cached = openCodeVersionCache.get(file);
  if (cached && Date.now() - cached.ts < OPENCODE_VERSION_CACHE_TTL_MS) return cached.version;
  let version: ParsedExecutableVersion | null = null;
  try {
    const { stdout, stderr } = await execFileAsync(file, ['--version'], {
      timeout: OPENCODE_VERSION_PROBE_TIMEOUT_MS,
      shell: useShell,
      windowsHide: true,
      env: process.env,
      maxBuffer: 64 * 1024,
    });
    version = parseOpenCodeVersion(`${stdout ?? ''}\n${stderr ?? ''}`);
  } catch {
    version = null;
  }
  openCodeVersionCache.set(file, { ts: Date.now(), version });
  return version;
}

async function resolveOpenCodeExecutable(options: {
  allowLegacy: boolean;
}): Promise<{ file: string; useShell: boolean }> {
  const candidates = collectOpenCodeCandidates();
  const probed = await Promise.all(
    candidates.map(async (candidate) => ({
      candidate,
      version: await probeOpenCodeVersion(candidate.file, candidate.useShell),
    })),
  );
  const v2 = probed
    .filter(
      (item): item is { candidate: ExecutableCandidate; version: ParsedExecutableVersion } =>
        item.version !== null && item.version.major >= 2,
    )
    .sort((a, b) => {
      const cmp = compareParsedVersionDesc(a.version, b.version);
      if (cmp !== 0) return cmp;
      return Number(a.candidate.useShell) - Number(b.candidate.useShell);
    });
  if (v2.length > 0) return v2[0]!.candidate;
  if (options.allowLegacy) {
    if (candidates.length > 0) return candidates[0]!;
    return { file: 'opencode', useShell: process.platform === 'win32' };
  }
  throw new Error(OPENCODE_V2_REQUIRED_MESSAGE);
}

export async function resolveTerminalAgentExecutable(
  command: string,
): Promise<{ file: string; useShell: boolean }> {
  if (command === 'opencode') return resolveOpenCodeExecutable({ allowLegacy: true });
  return resolveAgentExecutable(command);
}

function resolveWindowsPathCommand(command: string): { file: string; useShell: boolean } | null {
  const pathEntries = (process.env.PATH ?? '')
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
  for (const dir of pathEntries) {
    for (const [ext, useShell] of [
      ['.exe', false],
      ['.cmd', true],
      ['.bat', true],
    ] as const) {
      const candidate = join(dir, `${command}${ext}`);
      if (existsSync(candidate)) return { file: candidate, useShell };
    }
  }
  return null;
}

export function resolveAgentExecutable(command: string): { file: string; useShell: boolean } {
  if (command === 'grok' && process.platform !== 'win32') {
    const direct = [
      ...(process.env.PATH ?? '').split(':').filter(Boolean).map((dir) => join(dir, command)),
      join(homedir(), '.grok', 'bin', command),
      join(homedir(), '.local', 'bin', command),
      '/opt/homebrew/bin/grok',
      '/usr/local/bin/grok',
    ].find((path): path is string => existsSync(path));
    if (direct) return { file: direct, useShell: false };
  }
  if (command === 'opencode' && process.platform !== 'win32') {
    // Finder-launched apps may have a minimal PATH.
    const direct = [
      ...(process.env.PATH ?? '').split(':').filter(Boolean).map((dir) => join(dir, command)),
      join(homedir(), '.opencode', 'bin', command),
      join(homedir(), '.local', 'bin', command),
      join(homedir(), '.bun', 'bin', command),
      '/opt/homebrew/bin/opencode',
      '/usr/local/bin/opencode',
      findOrcaOpenCodeExecutable(),
    ].find((path): path is string => path !== null && existsSync(path));
    if (direct) return { file: direct, useShell: false };
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
    const appData = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
    if (command === 'agy') {
      // Honor a user-provided wrapper/shim on PATH (for example an `agy.cmd`
      // that starts a local proxy before delegating to the installed binary).
      const fromPath = resolveWindowsPathCommand('agy');
      if (fromPath) return fromPath;
      const homeWrapper = [
        join(homedir(), 'bin', 'agy.cmd'),
        join(homedir(), 'bin', 'agy.bat'),
      ].find((p) => existsSync(p));
      if (homeWrapper) return { file: homeWrapper, useShell: true };
      const candidates = [
        join(localAppData, 'agy', 'bin', 'agy.exe'),
        join(homedir(), 'bin', 'agy.exe'),
      ];
      const direct = candidates.find((p) => existsSync(p));
      if (direct) return { file: direct, useShell: false };
    }
    if (command === 'opencode') {
      const pathEntries = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
      const exeCandidates = [
        ...pathEntries.map((dir) => join(dir, 'opencode.exe')),
        join(homedir(), '.opencode', 'bin', 'opencode.exe'),
        join(localAppData, 'opencode', 'opencode.exe'),
        join(localAppData, 'Programs', 'opencode', 'opencode.exe'),
        join(homedir(), '.local', 'bin', 'opencode.exe'),
        join(homedir(), 'scoop', 'shims', 'opencode.exe'),
        join(homedir(), '.bun', 'bin', 'opencode.exe'),
        findOrcaOpenCodeExecutable(),
      ];
      const directExe = exeCandidates.find((p): p is string => p !== null && existsSync(p));
      if (directExe) return { file: directExe, useShell: false };

      const cmdCandidates = [
        ...pathEntries.map((dir) => join(dir, 'opencode.cmd')),
        join(appData, 'npm', 'opencode.cmd'),
        join(localAppData, 'pnpm', 'bin', 'opencode.cmd'),
        join(homedir(), 'scoop', 'shims', 'opencode.cmd'),
      ];
      const directCmd = cmdCandidates.find((p) => existsSync(p));
      if (directCmd) return { file: directCmd, useShell: true };
    }
    if (command === 'grok') {
      const fromPath = resolveWindowsPathCommand('grok');
      if (fromPath) return fromPath;
      const direct = [
        join(homedir(), '.grok', 'bin', 'grok.exe'),
        join(homedir(), '.local', 'bin', 'grok.exe'),
        join(localAppData, 'grok', 'bin', 'grok.exe'),
      ].find((p) => existsSync(p));
      if (direct) return { file: direct, useShell: false };
    }
    return { file: command, useShell: true };
  }
  return { file: command, useShell: false };
}

export interface AgentLaunch {
  file: string;
  useShell: boolean;
  env: NodeJS.ProcessEnv;
}

/**
 * Resolves how to launch an agent, honoring per-user overrides from
 * `~/.partyvibe/agents.local.json` (or PARTYVIBE_AGENT_CONFIG).
 * This lets a single user route an agent through a personal proxy/wrapper
 * without changing behavior for anyone else.
 */
export async function resolveAgentLaunch(command: string): Promise<AgentLaunch> {
  let override = loadLocalAgentOverride(command);
  if (override && typeof override.prepare === 'string' && override.prepare.trim()) {
    const status = await runPrepareScript(override.prepare.trim());
    if (status === 'disabled') override = null;
  }

  const overrideCommand =
    override && typeof override.command === 'string' && override.command.trim()
      ? override.command.trim()
      : null;
  const base = overrideCommand
    ? resolveCommandOverride(overrideCommand)
    : command === 'opencode'
      ? await resolveOpenCodeExecutable({ allowLegacy: false })
      : resolveAgentExecutable(command);

  if (!override || !override.env || typeof override.env !== 'object') {
    return { ...base, env: process.env };
  }
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, value] of Object.entries(override.env)) {
    if (typeof value === 'string') env[key] = value;
  }
  return { ...base, env };
}

export type AgentEffort = string;

export const DEFAULT_IMAGE_ONLY_PROMPT = 'Посмотри прикреплённые изображения.';
export const DEFAULT_ATTACHMENT_ONLY_PROMPT = 'Посмотри прикреплённые файлы.';

const IMAGE_FILE_EXT_RE = /\.(?:png|jpe?g|webp|gif)$/i;

export function isImageFilePath(filePath: string): boolean {
  return IMAGE_FILE_EXT_RE.test(filePath.trim());
}

export function defaultPromptForAttachments(attachmentPaths?: string[]): string {
  if (!attachmentPaths || attachmentPaths.length === 0) return '';
  return attachmentPaths.every(isImageFilePath)
    ? DEFAULT_IMAGE_ONLY_PROMPT
    : DEFAULT_ATTACHMENT_ONLY_PROMPT;
}

/**
 * Formats prompt text with saved attachment file paths for CLI agents that do not
 * have a dedicated `--image` / `--file` flag in print mode (agy, claude, kimi, grok,
 * and non-image files for codex).
 */
export function buildPromptWithAttachments(prompt: string, attachmentPaths?: string[]): string {
  const cleanPrompt = prompt.trim();
  if (!attachmentPaths || attachmentPaths.length === 0) return cleanPrompt;
  const allImages = attachmentPaths.every(isImageFilePath);
  const header = cleanPrompt || (allImages ? DEFAULT_IMAGE_ONLY_PROMPT : DEFAULT_ATTACHMENT_ONLY_PROMPT);
  const list = attachmentPaths.map((p) => `- ${p}`).join('\n');
  const label = allImages
    ? 'Attached image files (inspect them with your file/image reading tool):'
    : 'Attached files (inspect them with your file reading tool):';
  return `${header}\n\n${label}\n${list}`;
}

export const buildPromptWithImagePaths = buildPromptWithAttachments;

function uniqueImageDirs(imagePaths?: string[]): string[] {
  if (!imagePaths || imagePaths.length === 0) return [];
  return [...new Set(imagePaths.map((p) => dirname(p)))];
}

export interface ConversationTurn {
  role: 'user' | 'assistant';
  text: string;
}

const MAX_CONTEXT_TURNS = 12;
const MAX_CONTEXT_CHARS = 6000;

/**
 * Prepends recent conversation turns to a prompt for CLI agents that do not
 * support native `--resume` flags (currently `kimi`).
 */
export function buildPromptWithConversationContext(
  prompt: string,
  contextTurns?: ConversationTurn[],
): string {
  const cleanPrompt = prompt.trim();
  if (!contextTurns || contextTurns.length === 0) return cleanPrompt;
  const recent = contextTurns
    .filter((t) => t.text.trim().length > 0)
    .slice(-MAX_CONTEXT_TURNS);
  if (recent.length === 0) return cleanPrompt;

  const lines: string[] = [];
  let totalChars = 0;
  for (let i = recent.length - 1; i >= 0; i--) {
    const turn = recent[i]!;
    const prefix = turn.role === 'user' ? 'User: ' : 'Assistant: ';
    const snippet = turn.text.trim().slice(0, 1500);
    const entry = `${prefix}${snippet}`;
    if (totalChars + entry.length > MAX_CONTEXT_CHARS && lines.length > 0) break;
    lines.unshift(entry);
    totalChars += entry.length;
  }
  if (lines.length === 0) return cleanPrompt;
  return `Previous conversation context:\n${lines.join('\n\n')}\n\nCurrent message:\n${cleanPrompt}`;
}

function cleanSessionId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 256 || /[\r\n\0]/.test(trimmed)) return null;
  return trimmed;
}

/**
 * Extracts an external session / conversation / thread identifier from a single
 * JSONL / stream-json output line produced by a CLI agent.
 */
export function extractAgentSessionId(
  line: string,
  agentType?: AgentType,
): string | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  let obj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    obj = parsed as Record<string, unknown>;
  } catch {
    return null;
  }

  const nestedInit =
    obj.init && typeof obj.init === 'object' ? (obj.init as Record<string, unknown>) : null;
  const nestedData =
    obj.data && typeof obj.data === 'object' ? (obj.data as Record<string, unknown>) : null;

  if (!agentType || agentType === 'codex') {
    if (obj.type === 'thread.started' || 'thread_id' in obj || 'threadId' in obj) {
      const id =
        cleanSessionId(obj.thread_id) ??
        cleanSessionId(obj.threadId) ??
        cleanSessionId(nestedData?.thread_id);
      if (id) return id;
    }
  }

  if (!agentType || agentType === 'agy') {
    if (
      obj.event === 'init' ||
      obj.event === 'result' ||
      'conversation_id' in obj ||
      'conversationId' in obj
    ) {
      const id =
        cleanSessionId(obj.conversation_id) ??
        cleanSessionId(obj.conversationId) ??
        cleanSessionId(obj.session_id) ??
        cleanSessionId(obj.sessionId) ??
        cleanSessionId(nestedInit?.conversation_id) ??
        cleanSessionId(nestedInit?.session_id) ??
        cleanSessionId(nestedData?.conversation_id);
      if (id) return id;
    }
  }

  if (!agentType || agentType === 'claude') {
    if (
      obj.type === 'system' ||
      obj.type === 'result' ||
      obj.type === 'assistant' ||
      obj.type === 'user' ||
      'session_id' in obj
    ) {
      const id =
        cleanSessionId(obj.session_id) ??
        cleanSessionId(obj.sessionId) ??
        cleanSessionId(nestedData?.session_id);
      if (id) return id;
    }
  }

  if (!agentType || agentType === 'grok') {
    if (
      obj.type === 'system' ||
      obj.type === 'result' ||
      obj.type === 'assistant' ||
      obj.type === 'user' ||
      obj.type === 'thinking' ||
      obj.type === 'tool_call' ||
      'session_id' in obj
    ) {
      const id =
        cleanSessionId(obj.session_id) ??
        cleanSessionId(obj.sessionId) ??
        cleanSessionId(nestedData?.session_id);
      if (id) return id;
    }
  }

  if (!agentType || agentType === 'opencode') {
    const id = cleanSessionId(obj.sessionID) ?? cleanSessionId(obj.session_id);
    if (id) return id;
  }

  return null;
}

const STALE_SESSION_PATTERNS = [
  /(?:session|conversation|thread)[^\n]{0,80}(?:not found|does not exist|doesn't exist|no such|expired|invalid|missing|unknown|archived|deleted)/i,
  /(?:no (?:such )?(?:session|conversation|thread) found|could not find (?:session|conversation|thread)|unknown (?:session|conversation|thread)|invalid session(?:_|\s)?id|failed to (?:load|resume|find|open) (?:session|conversation|thread))/i,
];

/**
 * Returns true if CLI error output indicates that a previously saved external
 * session/conversation/thread ID is no longer valid and should be reset.
 */
export function isStaleSessionError(text: string): boolean {
  if (!text.trim()) return false;
  return STALE_SESSION_PATTERNS.some((re) => re.test(text));
}

export interface InteractiveLaunchOptions {
  sessionId?: string;
  serverUrl?: string;
}

export interface AgentDescriptor {
  type: Exclude<AgentType, 'pty'>;
  label: string;
  command: string;
  versionArgs: string[];
  interactiveArgs: string[];
  buildInteractiveArgs?: (opts?: InteractiveLaunchOptions) => string[];
  models: AgentModelOption[];
  /**
   * Builds CLI arguments for non-interactive prompts.
   * Image delivery by agent:
   * - `codex`: native `--image <file>` flag per attachment on `codex exec` / `codex exec resume`.
   * - `opencode` (CLI): native `--file <file>` flag per attachment on `opencode run`.
   *   (Native OpenCode sessions in `opencode-sessions.ts` pass inline `files` directly to `client.session.prompt`.)
   * - `agy`, `claude`: `--add-dir <dir>` to grant read access + file paths appended to the prompt.
   * - `kimi`: file paths appended to the prompt; conversation continuity uses prompt context fallback.
   */
  buildPromptArgs: (
    prompt: string,
    model?: string,
    effort?: AgentEffort,
    imagePaths?: string[],
    sessionId?: string,
  ) => string[];
}

export const REGISTERED_AGENTS: readonly AgentDescriptor[] = [
  {
    type: 'agy',
    label: 'Antigravity CLI',
    command: 'agy',
    versionArgs: ['--version'],
    interactiveArgs: ['--dangerously-skip-permissions'],
    buildInteractiveArgs: (opts) => [
      ...(opts?.sessionId ? ['--resume', opts.sessionId] : []),
      '--dangerously-skip-permissions',
    ],
    models: [{ id: '', label: 'По умолчанию' }],
    buildPromptArgs: (prompt, model, effort, imagePaths, sessionId) => [
      ...(sessionId ? ['--resume', sessionId] : []),
      '-p',
      buildPromptWithImagePaths(prompt, imagePaths),
      ...uniqueImageDirs(imagePaths).flatMap((dir) => ['--add-dir', dir]),
      ...(model ? ['--model', model] : []),
      ...(effort && (!model || !/-(low|medium|high|xhigh)$/i.test(model))
        ? ['--effort', effort]
        : []),
      '--dangerously-skip-permissions',
      '--output-format',
      'stream-json',
    ],
  },
  {
    type: 'claude',
    label: 'Claude Code',
    command: 'claude',
    versionArgs: ['--version'],
    interactiveArgs: [],
    buildInteractiveArgs: (opts) => (opts?.sessionId ? ['--resume', opts.sessionId] : []),
    models: [
      { id: '', label: 'По умолчанию' },
    ],
    buildPromptArgs: (prompt, model, _effort, imagePaths, sessionId) => [
      ...(sessionId ? ['--resume', sessionId] : []),
      '-p',
      buildPromptWithImagePaths(prompt, imagePaths),
      ...uniqueImageDirs(imagePaths).flatMap((dir) => ['--add-dir', dir]),
      ...(model ? ['--model', model] : []),
      '--output-format',
      'stream-json',
      '--verbose',
    ],
  },
  {
    type: 'codex',
    label: 'Codex CLI',
    command: 'codex',
    versionArgs: ['--version'],
    interactiveArgs: [],
    buildInteractiveArgs: (opts) => (opts?.sessionId ? ['resume', opts.sessionId] : []),
    models: [
      { id: '', label: 'По умолчанию' },
    ],
    buildPromptArgs: (prompt, model, _effort, attachmentPaths, sessionId) => {
      const images = (attachmentPaths ?? []).filter(isImageFilePath);
      const files = (attachmentPaths ?? []).filter((p) => !isImageFilePath(p));
      const finalPrompt =
        files.length > 0
          ? buildPromptWithAttachments(prompt, files)
          : prompt.trim() || (images.length ? DEFAULT_IMAGE_ONLY_PROMPT : '');
      return [
        'exec',
        ...(sessionId ? ['resume'] : []),
        '--json',
        ...(model ? ['--model', model] : []),
        ...images.flatMap((p) => ['--image', p]),
        ...(sessionId ? [sessionId] : []),
        finalPrompt,
      ];
    },
  },
  {
    type: 'opencode',
    label: 'OpenCode',
    command: 'opencode',
    versionArgs: ['--version'],
    interactiveArgs: [],
    buildInteractiveArgs: (opts) => [
      ...(opts?.serverUrl ? ['--server', opts.serverUrl] : []),
      ...(opts?.sessionId ? ['--session', opts.sessionId] : []),
    ],
    models: [
      { id: '', label: 'По умолчанию' },
    ],
    buildPromptArgs: (prompt, model, _effort, attachmentPaths, sessionId) => [
      'run',
      '--format',
      'json',
      ...(sessionId ? ['--session', sessionId] : []),
      ...(model ? ['--model', model] : []),
      ...(attachmentPaths ?? []).flatMap((p) => ['--file', p]),
      prompt.trim() || defaultPromptForAttachments(attachmentPaths),
    ],
  },
  {
    type: 'kimi',
    label: 'Kimi CLI',
    command: 'kimi',
    versionArgs: ['--version'],
    interactiveArgs: [],
    buildInteractiveArgs: (opts) => (opts?.sessionId ? ['-S', opts.sessionId] : []),
    models: [
      { id: '', label: 'По умолчанию' },
    ],
    buildPromptArgs: (prompt, model, _effort, imagePaths, _sessionId) => [
      ...(model ? ['--model', model] : []),
      '-p',
      buildPromptWithImagePaths(prompt, imagePaths),
    ],
  },
  {
    type: 'grok',
    label: 'Grok CLI',
    command: 'grok',
    versionArgs: ['--version'],
    interactiveArgs: [],
    buildInteractiveArgs: (opts) => (opts?.sessionId ? ['--resume', opts.sessionId] : []),
    models: [
      { id: '', label: 'По умолчанию' },
    ],
    buildPromptArgs: (prompt, model, effort, imagePaths, sessionId) => [
      ...(sessionId ? ['--resume', sessionId] : []),
      '-p',
      buildPromptWithImagePaths(prompt, imagePaths),
      ...uniqueImageDirs(imagePaths).flatMap((dir) => ['--add-dir', dir]),
      ...(model ? ['--model', model] : []),
      ...(effort ? ['--reasoning-effort', effort] : []),
      '--output-format',
      'stream-json',
      '--include-partial-messages',
      '--always-approve',
    ],
  },
] as const;

export function getAgentDescriptor(type: AgentType): AgentDescriptor | null {
  if (type === 'pty') return null;
  return REGISTERED_AGENTS.find((a) => a.type === type) ?? null;
}

export function buildInteractiveLaunchArgs(
  type: AgentType,
  opts?: InteractiveLaunchOptions,
): string[] {
  const descriptor = getAgentDescriptor(type);
  if (!descriptor) return [];
  const cleanedSessionId = opts?.sessionId?.trim();
  const cleanedServerUrl = opts?.serverUrl?.trim();
  const normalized: InteractiveLaunchOptions = {
    ...(cleanedSessionId ? { sessionId: cleanedSessionId } : {}),
    ...(cleanedServerUrl ? { serverUrl: cleanedServerUrl } : {}),
  };
  return descriptor.buildInteractiveArgs
    ? descriptor.buildInteractiveArgs(normalized)
    : [...descriptor.interactiveArgs];
}

function quoteInteractiveArg(arg: string, shellId: string): string {
  if (/^[A-Za-z0-9_./:=+-]+$/.test(arg)) return arg;
  if (shellId === 'powershell' || shellId === 'pwsh') {
    return `'${arg.replace(/'/g, "''")}'`;
  }
  if (shellId === 'cmd') {
    return `"${arg.replace(/"/g, '""')}"`;
  }
  // POSIX shells (bash, zsh, git-bash, wsl, sh)
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

export function formatInteractiveAgentCommand(
  command: string,
  args: string[],
  shellId: string,
): string {
  return [command, ...args.map((a) => quoteInteractiveArg(a, shellId))].join(' ');
}

const modelsCache = new Map<string, { ts: number; models: AgentModelOption[] }>();
const MODELS_TTL_MS = 5 * 60_000;
const MODELS_FETCH_TIMEOUT_MS = 12_000;

export function getCachedAgentModels(type: AgentType): AgentModelOption[] | null {
  const cached = modelsCache.get(type);
  if (!cached) return null;
  if (Date.now() - cached.ts >= MODELS_TTL_MS) return null;
  return cached.models;
}

export function clearAgentModelsCache(type?: AgentType): void {
  if (type) modelsCache.delete(type);
  else modelsCache.clear();
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('Empty output');
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error('Invalid JSON output');
  }
}

export function parseCodexModelsOutput(stdout: string): AgentModelOption[] {
  const data = extractJsonObject(stdout) as {
    models?: Array<{
      slug?: unknown;
      id?: unknown;
      display_name?: unknown;
      displayName?: unknown;
      visibility?: unknown;
      supported_reasoning_levels?: unknown;
      supportedReasoningLevels?: unknown;
      default_reasoning_level?: unknown;
      defaultReasoningLevel?: unknown;
    }>;
  };
  if (!data || !Array.isArray(data.models)) return [];
  const seen = new Set<string>();
  const out: AgentModelOption[] = [];
  for (const item of data.models) {
    if (!item || typeof item !== 'object') continue;
    // Only surface publicly listed models; exclude hidden/internal entries.
    if (item.visibility !== 'list') continue;
    const id = typeof item.slug === 'string' && item.slug.trim()
      ? item.slug.trim()
      : typeof item.id === 'string' && item.id.trim()
        ? item.id.trim()
        : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label =
      (typeof item.display_name === 'string' && item.display_name.trim()) ||
      (typeof item.displayName === 'string' && item.displayName.trim()) ||
      id;
    const efforts = normalizeEffortList(
      item.supported_reasoning_levels ?? item.supportedReasoningLevels,
    );
    const rawDefault =
      typeof item.default_reasoning_level === 'string'
        ? item.default_reasoning_level.trim()
        : typeof item.defaultReasoningLevel === 'string'
          ? item.defaultReasoningLevel.trim()
          : '';
    const defaultEffort =
      rawDefault && efforts?.includes(rawDefault) ? rawDefault : undefined;
    out.push({
      id,
      label,
      ...(efforts ? { efforts } : {}),
      ...(defaultEffort ? { defaultEffort } : {}),
    });
  }
  return out;
}

export function parseKimiModelsOutput(stdout: string): AgentModelOption[] {
  const data = extractJsonObject(stdout) as {
    models?:
      | Record<
          string,
          {
            displayName?: unknown;
            display_name?: unknown;
            name?: unknown;
            hidden?: unknown;
            supportEfforts?: unknown;
            support_efforts?: unknown;
            efforts?: unknown;
            defaultEffort?: unknown;
            default_effort?: unknown;
          }
        >
      | Array<{
          id?: unknown;
          slug?: unknown;
          displayName?: unknown;
          display_name?: unknown;
          name?: unknown;
          hidden?: unknown;
          supportEfforts?: unknown;
          support_efforts?: unknown;
          efforts?: unknown;
          defaultEffort?: unknown;
          default_effort?: unknown;
        }>;
  };
  if (!data || !data.models) return [];
  const seen = new Set<string>();
  const out: AgentModelOption[] = [];

  if (Array.isArray(data.models)) {
    for (const item of data.models) {
      if (!item || typeof item !== 'object' || item.hidden === true) continue;
      const id =
        (typeof item.id === 'string' && item.id.trim()) ||
        (typeof item.slug === 'string' && item.slug.trim()) ||
        '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const label =
        (typeof item.displayName === 'string' && item.displayName.trim()) ||
        (typeof item.display_name === 'string' && item.display_name.trim()) ||
        (typeof item.name === 'string' && item.name.trim()) ||
        id;
      const efforts = normalizeEffortList(
        item.supportEfforts ?? item.support_efforts ?? item.efforts,
      );
      const rawDefault =
        typeof item.defaultEffort === 'string'
          ? item.defaultEffort.trim()
          : typeof item.default_effort === 'string'
            ? item.default_effort.trim()
            : '';
      const defaultEffort =
        rawDefault && efforts?.includes(rawDefault) ? rawDefault : undefined;
      out.push({
        id,
        label,
        ...(efforts ? { efforts } : {}),
        ...(defaultEffort ? { defaultEffort } : {}),
      });
    }
    return out;
  }

  if (typeof data.models === 'object') {
    for (const [alias, meta] of Object.entries(data.models)) {
      const id = alias.trim();
      if (!id || seen.has(id)) continue;
      if (meta && typeof meta === 'object' && meta.hidden === true) continue;
      seen.add(id);
      const label =
        meta && typeof meta === 'object'
          ? (typeof meta.displayName === 'string' && meta.displayName.trim()) ||
            (typeof meta.display_name === 'string' && meta.display_name.trim()) ||
            (typeof meta.name === 'string' && meta.name.trim()) ||
            id
          : id;
      const efforts =
        meta && typeof meta === 'object'
          ? normalizeEffortList(meta.supportEfforts ?? meta.support_efforts ?? meta.efforts)
          : undefined;
      const rawDefault =
        meta && typeof meta === 'object'
          ? typeof meta.defaultEffort === 'string'
            ? meta.defaultEffort.trim()
            : typeof meta.default_effort === 'string'
              ? meta.default_effort.trim()
              : ''
          : '';
      const defaultEffort =
        rawDefault && efforts?.includes(rawDefault) ? rawDefault : undefined;
      out.push({
        id,
        label,
        ...(efforts ? { efforts } : {}),
        ...(defaultEffort ? { defaultEffort } : {}),
      });
    }
  }
  return out;
}

export function parseGrokModelsOutput(stdout: string): AgentModelOption[] {
  const seen = new Set<string>();
  const out: AgentModelOption[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^available models|^default model|^you are logged in|^fetching/i.test(line)) {
      continue;
    }
    const bulletMatch = line.match(/^[-*]\s+([a-z0-9][a-z0-9._:/-]*)(?:\s+\([^)]*\))?$/i);
    const id = bulletMatch
      ? bulletMatch[1]!.trim()
      : /^[a-z0-9][a-z0-9._:/-]+$/i.test(line)
        ? line
        : '';
    if (!id || id.toLowerCase() === 'default' || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label: id });
  }
  return out;
}

export function parseAnthropicModelsResponse(payload: unknown): AgentModelOption[] {
  if (!payload || typeof payload !== 'object') return [];
  const list = (payload as { data?: unknown }).data;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: AgentModelOption[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as {
      id?: unknown;
      display_name?: unknown;
      displayName?: unknown;
      supported_efforts?: unknown;
      efforts?: unknown;
      capabilities?: { effort?: { levels?: unknown; supported?: unknown } } | unknown;
    };
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label =
      (typeof rec.display_name === 'string' && rec.display_name.trim()) ||
      (typeof rec.displayName === 'string' && rec.displayName.trim()) ||
      id;
    const capEffort =
      rec.capabilities && typeof rec.capabilities === 'object'
        ? (rec.capabilities as { effort?: { levels?: unknown; supported?: unknown } }).effort
        : undefined;
    const efforts = normalizeEffortList(
      rec.supported_efforts ?? rec.efforts ?? capEffort?.levels ?? capEffort?.supported,
    );
    out.push({
      id,
      label,
      ...(efforts ? { efforts } : {}),
    });
  }
  return out;
}

interface ClaudeAuthHeaders {
  baseUrl: string;
  headers: Record<string, string>;
}

async function resolveClaudeAuth(): Promise<ClaudeAuthHeaders | null> {
  const claudeDir = join(homedir(), '.claude');
  let baseUrl = (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/+$/, '');
  let apiKey = process.env.ANTHROPIC_API_KEY?.trim() || '';
  let apiKeyHelper = '';

  const settingsPath = join(claudeDir, 'settings.json');
  if (existsSync(settingsPath)) {
    try {
      const settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
        env?: Record<string, unknown>;
        apiKeyHelper?: unknown;
      };
      if (!apiKey && typeof settings.env?.ANTHROPIC_API_KEY === 'string') {
        apiKey = settings.env.ANTHROPIC_API_KEY.trim();
      }
      if (
        !process.env.ANTHROPIC_BASE_URL &&
        typeof settings.env?.ANTHROPIC_BASE_URL === 'string' &&
        settings.env.ANTHROPIC_BASE_URL.trim()
      ) {
        baseUrl = settings.env.ANTHROPIC_BASE_URL.trim().replace(/\/+$/, '');
      }
      if (typeof settings.apiKeyHelper === 'string') {
        apiKeyHelper = settings.apiKeyHelper.trim();
      }
    } catch {
      // ignore malformed settings.json
    }
  }

  if (!apiKey && apiKeyHelper) {
    try {
      const { stdout } = await execFileAsync(apiKeyHelper, [], {
        timeout: 5_000,
        shell: true,
        windowsHide: true,
      });
      apiKey = stdout.trim().split(/\r?\n/)[0]?.trim() || '';
    } catch {
      // ignore helper failure and fall through to OAuth credentials
    }
  }

  if (apiKey) {
    return {
      baseUrl,
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
    };
  }

  const credentialsPath = join(claudeDir, '.credentials.json');
  if (existsSync(credentialsPath)) {
    try {
      const creds = JSON.parse(readFileSync(credentialsPath, 'utf8')) as {
        claudeAiOauth?: { accessToken?: unknown; expiresAt?: unknown };
      };
      const token =
        typeof creds.claudeAiOauth?.accessToken === 'string'
          ? creds.claudeAiOauth.accessToken.trim()
          : '';
      const expiresAt =
        typeof creds.claudeAiOauth?.expiresAt === 'number' ? creds.claudeAiOauth.expiresAt : null;
      if (token && (expiresAt === null || expiresAt > Date.now())) {
        return {
          baseUrl,
          headers: {
            Authorization: `Bearer ${token}`,
            'anthropic-version': '2023-06-01',
            'anthropic-beta': 'oauth-2025-04-20',
          },
        };
      }
    } catch {
      // ignore malformed credentials
    }
  }

  return null;
}

async function fetchClaudeModels(): Promise<AgentModelOption[]> {
  const auth = await resolveClaudeAuth();
  if (!auth) {
    throw new Error(
      'Нет доступной авторизации Claude Code для загрузки каталога моделей. Выберите «По умолчанию» или введите ID модели вручную.',
    );
  }
  const response = await fetch(`${auth.baseUrl}/v1/models?limit=100`, {
    method: 'GET',
    headers: auth.headers,
    signal: AbortSignal.timeout(MODELS_FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Anthropic API вернул HTTP ${response.status} при запросе /v1/models.`);
  }
  const json = await response.json();
  const parsed = parseAnthropicModelsResponse(json);
  if (parsed.length === 0) {
    throw new Error('Провайдер Claude вернул пустой список моделей.');
  }
  return parsed;
}

function describeModelFetchError(label: string, error: unknown): Error {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOENT') {
    return new Error(`${label} не найден в PATH.`);
  }
  if ((error as { killed?: boolean; name?: string } | undefined)?.killed || (error as { name?: string } | undefined)?.name === 'TimeoutError') {
    return new Error(`Превышен таймаут загрузки моделей у ${label}.`);
  }
  if (error instanceof Error && error.message.trim()) {
    return error;
  }
  return new Error(`Не удалось загрузить список моделей у ${label}.`);
}

export async function fetchAgentModels(
  type: AgentType,
  forceRefresh = false,
): Promise<AgentModelOption[]> {
  const descriptor = getAgentDescriptor(type);
  if (!descriptor) return [];

  if (!forceRefresh) {
    const cached = getCachedAgentModels(type);
    if (cached) return cached;
  }

  const base: AgentModelOption[] = [{ id: '', label: 'По умолчанию' }];
  let parsed: AgentModelOption[] = [];

  try {
    if (type === 'agy') {
      const resolved = await resolveAgentLaunch(descriptor.command);
      const { stdout } = await execFileAsync(resolved.file, ['models'], {
        timeout: MODELS_FETCH_TIMEOUT_MS,
        shell: resolved.useShell,
        windowsHide: true,
        env: resolved.env,
      });
      for (const rawLine of stdout.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('Fetching')) continue;
        const tabIdx = line.indexOf('\t');
        if (tabIdx > 0) {
          const id = line.slice(0, tabIdx).trim();
          const label = line.slice(tabIdx + 1).trim();
          if (id) parsed.push({ id, label: label || id });
        } else if (/^[a-z0-9][a-z0-9._:/-]+$/i.test(line)) {
          parsed.push({ id: line, label: line });
        }
      }
    } else if (type === 'opencode') {
      const resolved = await resolveAgentLaunch(descriptor.command);
      const { stdout } = await execFileAsync(resolved.file, ['models'], {
        timeout: MODELS_FETCH_TIMEOUT_MS,
        shell: resolved.useShell,
        windowsHide: true,
        env: resolved.env,
      });
      for (const rawLine of stdout.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('Fetching') || line.includes(' ')) continue;
        if (line.includes('/')) {
          parsed.push({ id: line, label: line });
        }
      }
    } else if (type === 'grok') {
      const resolved = await resolveAgentLaunch(descriptor.command);
      const { stdout } = await execFileAsync(resolved.file, ['models'], {
        timeout: MODELS_FETCH_TIMEOUT_MS,
        shell: resolved.useShell,
        windowsHide: true,
        env: resolved.env,
      });
      parsed = parseGrokModelsOutput(stdout);
    } else if (type === 'codex') {
      const resolved = await resolveAgentLaunch(descriptor.command);
      const { stdout } = await execFileAsync(resolved.file, ['debug', 'models'], {
        timeout: MODELS_FETCH_TIMEOUT_MS,
        shell: resolved.useShell,
        windowsHide: true,
        env: resolved.env,
      });
      parsed = parseCodexModelsOutput(stdout);
    } else if (type === 'kimi') {
      const resolved = await resolveAgentLaunch(descriptor.command);
      const { stdout } = await execFileAsync(resolved.file, ['provider', 'list', '--json'], {
        timeout: MODELS_FETCH_TIMEOUT_MS,
        shell: resolved.useShell,
        windowsHide: true,
        env: resolved.env,
      });
      parsed = parseKimiModelsOutput(stdout);
    } else if (type === 'claude') {
      parsed = await fetchClaudeModels();
    }
  } catch (error) {
    // Never cache failures; surface a clear error so UI keeps "По умолчанию" + manual input.
    throw describeModelFetchError(descriptor.label, error);
  }

  if (parsed.length === 0) {
    throw new Error(`Провайдер ${descriptor.label} не вернул доступных моделей.`);
  }

  const result = [...base, ...parsed];
  modelsCache.set(type, { ts: Date.now(), models: result });
  return result;
}

export async function detectInstalledAgents(): Promise<DetectedAgent[]> {
  const results = await Promise.all(
    REGISTERED_AGENTS.map(async (agent): Promise<DetectedAgent> => {
      try {
        const resolved = await resolveAgentLaunch(agent.command);
        const { stdout } = await execFileAsync(resolved.file, agent.versionArgs, {
          timeout: 3000,
          shell: resolved.useShell,
          windowsHide: true,
          env: resolved.env,
        });
        const firstLine = stdout.trim().split(/\r?\n/)[0]?.trim();
        return {
          type: agent.type,
          label: agent.label,
          command: agent.command,
          available: true,
          version: firstLine || 'installed',
        };
      } catch {
        return {
          type: agent.type,
          label: agent.label,
          command: agent.command,
          available: false,
        };
      }
    }),
  );

  return [
    ...results,
    {
      type: 'pty',
      label: 'Universal PTY Shell',
      command: process.platform === 'win32' ? 'powershell.exe' : process.env.SHELL || 'zsh',
      available: true,
      version: 'built-in',
    },
  ];
}

function makeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function summarizeToolInput(input: unknown): string {
  if (typeof input === 'string') return input.slice(0, 220);
  if (input && typeof input === 'object') {
    const rec = input as Record<string, unknown>;
    const preferred =
      rec.command ??
      rec.CommandLine ??
      rec.cmd ??
      rec.file_path ??
      rec.filePath ??
      rec.filepath ??
      rec.path ??
      rec.Path ??
      rec.AbsolutePath ??
      rec.TargetFile ??
      rec.filename ??
      rec.pattern ??
      rec.regex ??
      rec.glob ??
      rec.query ??
      rec.Query ??
      rec.search_term ??
      rec.url;
    if (typeof preferred === 'string' && preferred.trim()) {
      return preferred.trim().slice(0, 220);
    }
    try {
      const s = JSON.stringify(rec);
      return s === '{}' ? '' : s.slice(0, 220);
    } catch {
      return '';
    }
  }
  return '';
}

const TODO_TOOL_RE =
  /^(?:todowrite|todo_write|write_todos|todo|todo_list|todolist|update_plan|update_steps|update_todos|set_todos|manage_todos|task_write)$/i;

const QUESTION_TOOL_RE =
  /^(?:ask_question|askuserquestion|ask_user_question|ask_questions|question|user_question|request_user_input)$/i;

const SUBAGENT_TOOL_RE =
  /^(?:invoke_subagent|browser_subagent|run_workflow|subagent|task|agent|spawn_agent)$/i;

const SHELL_TOOL_RE = /^(?:run_command|bash|shell|exec_command|execute_command)$/i;

function parseJsonObjectInput(input: unknown): Record<string, unknown> | null {
  let parsed: unknown = input;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  return parsed as Record<string, unknown>;
}

function normalizeQuestionOptions(raw: unknown): AgentQuestionOption[] {
  if (!Array.isArray(raw)) return [];
  const options: AgentQuestionOption[] = [];
  for (const entry of raw) {
    if (typeof entry === 'string') {
      const label = entry.trim();
      if (label) options.push({ label, value: label });
      continue;
    }
    if (entry && typeof entry === 'object') {
      const rec = entry as Record<string, unknown>;
      const labelRaw = rec.label ?? rec.title ?? rec.value ?? rec.text;
      const label = typeof labelRaw === 'string' ? labelRaw.trim() : '';
      if (!label) continue;
      const value = typeof rec.value === 'string' && rec.value.trim() ? rec.value.trim() : label;
      const description =
        typeof rec.description === 'string' && rec.description.trim()
          ? rec.description.trim()
          : undefined;
      options.push({
        label,
        value,
        ...(description ? { description } : {}),
      });
    }
  }
  return options;
}

export function extractQuestionFromToolInput(
  toolName: string,
  input: unknown,
  callId: string,
  base: { id: string; ts: number },
): Extract<AgentEvent, { type: 'question' }> | null {
  if (!QUESTION_TOOL_RE.test(toolName.trim())) return null;
  const rec = parseJsonObjectInput(input);
  if (!rec) return null;

  const rawQuestions = Array.isArray(rec.questions) ? rec.questions : null;
  const fields: AgentQuestionField[] = [];

  if (rawQuestions && rawQuestions.length > 0) {
    rawQuestions.forEach((entry, idx) => {
      if (!entry || typeof entry !== 'object') return;
      const q = entry as Record<string, unknown>;
      const questionTextRaw = q.question ?? q.title ?? q.prompt ?? q.text;
      const questionText = typeof questionTextRaw === 'string' ? questionTextRaw.trim() : '';
      if (!questionText) return;
      const header = typeof q.header === 'string' && q.header.trim() ? q.header.trim() : undefined;
      const options = normalizeQuestionOptions(q.options ?? q.choices);
      const isMulti = Boolean(
        q.is_multi_select ?? q.multiSelect ?? q.multi_select ?? q.multiple,
      );
      const allowCustomRaw =
        q.allowCustom ?? q.allow_custom ?? q.allowOther ?? q.allow_other ?? q.custom;
      const allowCustom = allowCustomRaw === undefined ? true : Boolean(allowCustomRaw);
      const key = typeof q.key === 'string' && q.key.trim() ? q.key.trim() : `q${idx + 1}`;
      fields.push({
        key,
        title: header ? `${header}: ${questionText}` : questionText,
        type: isMulti ? 'multiselect' : options.length > 0 ? 'select' : 'string',
        required: q.required !== false,
        ...(options.length > 0 ? { options } : {}),
        allowCustom,
      });
    });
  } else {
    const singleTextRaw = rec.question ?? rec.prompt ?? rec.message ?? rec.title;
    const singleText = typeof singleTextRaw === 'string' ? singleTextRaw.trim() : '';
    if (!singleText) return null;
    const options = normalizeQuestionOptions(rec.options ?? rec.choices);
    const isMulti = Boolean(
      rec.is_multi_select ?? rec.multiSelect ?? rec.multi_select ?? rec.multiple,
    );
    const allowCustomRaw =
      rec.allowCustom ?? rec.allow_custom ?? rec.allowOther ?? rec.allow_other ?? rec.custom;
    const allowCustom = allowCustomRaw === undefined ? true : Boolean(allowCustomRaw);
    fields.push({
      key: 'answer',
      title: singleText,
      type: isMulti ? 'multiselect' : options.length > 0 ? 'select' : 'string',
      required: true,
      ...(options.length > 0 ? { options } : {}),
      allowCustom,
    });
  }

  if (fields.length === 0) return null;
  const singleField = fields.length === 1 ? fields[0] : undefined;
  const headerRaw = typeof rec.header === 'string' && rec.header.trim()
    ? rec.header.trim()
    : typeof rec.title === 'string' && rec.title.trim()
      ? rec.title.trim()
      : undefined;
  return {
    ...base,
    type: 'question',
    requestId: callId,
    kind: 'question',
    header: headerRaw ?? (fields.length > 1 ? `Вопросы агента (${fields.length})` : 'Вопрос агента'),
    question: singleField?.title ?? `Ответьте на вопросы агента (${fields.length})`,
    ...(singleField?.options ? { options: singleField.options } : {}),
    fields,
    ...(singleField?.type === 'multiselect' ? { multiple: true } : {}),
    allowCustom: singleField ? Boolean(singleField.allowCustom) : true,
  };
}

export interface SubagentTaskFallback {
  model?: string;
  agentType?: AgentType;
}

function resolveSubagentModel(raw: unknown, fallbackModel?: string): string | undefined {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed && trimmed.toLowerCase() !== 'inherit') {
      return trimmed.slice(0, 80);
    }
  }
  const fb = fallbackModel?.trim();
  return fb ? fb.slice(0, 80) : undefined;
}

export function extractBackgroundTaskFromToolCall(
  toolName: string,
  input: unknown,
  callId: string,
  status: 'running' | 'done' | 'error',
  ts: number,
  fallback?: SubagentTaskFallback,
): AgentBackgroundTask | null {
  const cleanName = toolName.trim();
  const rec = parseJsonObjectInput(input);
  const mappedStatus: AgentBackgroundTask['status'] =
    status === 'error' ? 'error' : status === 'done' ? 'completed' : 'running';

  if (SUBAGENT_TOOL_RE.test(cleanName)) {
    const roleRaw =
      rec?.Role ??
      rec?.role ??
      rec?.subagent_type ??
      rec?.TypeName ??
      rec?.agent;
    const role =
      typeof roleRaw === 'string' && roleRaw.trim()
        ? roleRaw.trim().slice(0, 60)
        : undefined;
    const titleRaw =
      role ??
      rec?.description ??
      rec?.Description ??
      rec?.title;
    const title =
      typeof titleRaw === 'string' && titleRaw.trim()
        ? titleRaw.trim().slice(0, 100)
        : cleanName === 'browser_subagent'
          ? 'Браузерный сабагент'
          : cleanName === 'run_workflow'
            ? 'Рабочий процесс'
            : 'Сабагент';
    const descRaw = rec?.Prompt ?? rec?.prompt ?? rec?.Description ?? rec?.description;
    const description =
      typeof descRaw === 'string' && descRaw.trim() ? descRaw.trim().slice(0, 400) : undefined;
    const model = resolveSubagentModel(
      rec?.Model ?? rec?.model ?? rec?.modelId ?? rec?.model_id,
      fallback?.model,
    );
    return {
      id: callId,
      kind: 'subagent',
      title,
      ...(role ? { role } : {}),
      ...(model ? { model } : {}),
      ...(fallback?.agentType ? { agentType: fallback.agentType } : {}),
      ...(description && description !== title ? { description } : {}),
      status: mappedStatus,
      startedAt: ts,
      ...(mappedStatus !== 'running' ? { completedAt: ts } : {}),
    };
  }

  if (SHELL_TOOL_RE.test(cleanName) && rec) {
    const isBackground =
      rec.run_in_background === true ||
      rec.IsDaemon === true ||
      rec.background === true ||
      rec.async === true ||
      (typeof rec.WaitMsBeforeAsync === 'number' && rec.WaitMsBeforeAsync <= 1000);
    if (!isBackground) return null;
    const cmdRaw = rec.CommandLine ?? rec.command ?? rec.cmd;
    const command = typeof cmdRaw === 'string' && cmdRaw.trim() ? cmdRaw.trim() : undefined;
    const titleRaw = rec.toolSummary ?? rec.description ?? rec.title ?? command;
    const title =
      typeof titleRaw === 'string' && titleRaw.trim()
        ? titleRaw.trim().slice(0, 100)
        : 'Фоновая команда';
    return {
      id: callId,
      kind: 'shell',
      title,
      ...(command ? { command: command.slice(0, 300) } : {}),
      status: mappedStatus,
      startedAt: ts,
      ...(mappedStatus !== 'running' ? { completedAt: ts } : {}),
    };
  }

  return null;
}

export function extractBackgroundTaskUpdateFromLine(
  line: string,
  ts = Date.now(),
  fallback?: SubagentTaskFallback,
): AgentBackgroundTask | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  let obj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    obj = parsed as Record<string, unknown>;
  } catch {
    return null;
  }

  // Antigravity CLI step_update
  if (obj.event === 'step_update' && obj.step_update && typeof obj.step_update === 'object') {
    const su = obj.step_update as Record<string, unknown>;
    const stepType = String(su.step_type ?? '');
    if (!stepType || stepType === 'user_input' || stepType === 'agent_response' ||
        stepType === 'thinking' || stepType === 'thought' || stepType === 'reasoning') {
      return null;
    }
    const toolInfo =
      su.tool_info && typeof su.tool_info === 'object'
        ? (su.tool_info as Record<string, unknown>)
        : null;
    const toolName = String(su.tool_name ?? toolInfo?.name ?? su.name ?? stepType);
    const rawInput =
      toolInfo?.parameters ??
      toolInfo?.input ??
      toolInfo?.args ??
      toolInfo?.arguments ??
      su.input ??
      su.args ??
      su.arguments;
    const state = String(su.state ?? '');
    const status = state === 'ERROR' || state === 'FAILED' ? 'error' : state === 'DONE' ? 'done' : 'running';
    const callId = `agy-step-${su.step_index ?? 0}`;
    return extractBackgroundTaskFromToolCall(toolName, rawInput, callId, status, ts, fallback);
  }

  // OpenCode CLI part.tool
  if (obj.part && typeof obj.part === 'object') {
    const part = obj.part as Record<string, unknown>;
    if (String(part.type ?? '') === 'tool') {
      const callId = String(part.callID ?? part.id ?? '');
      if (!callId) return null;
      const name = String(part.tool ?? 'tool');
      const st = (part.state && typeof part.state === 'object'
        ? (part.state as Record<string, unknown>)
        : {}) as Record<string, unknown>;
      const rawStatus = String(st.status ?? 'running');
      const status = rawStatus === 'error' ? 'error' : rawStatus === 'completed' ? 'done' : 'running';
      return extractBackgroundTaskFromToolCall(name, st.input, callId, status, ts, fallback);
    }
  }

  // Claude Code assistant tool_use
  if (obj.type === 'assistant' && obj.message && typeof obj.message === 'object') {
    const msg = obj.message as { content?: Array<Record<string, unknown>> };
    for (const block of msg.content ?? []) {
      if (block.type === 'tool_use') {
        const callId = String(block.id ?? '');
        if (!callId) continue;
        const task = extractBackgroundTaskFromToolCall(
          String(block.name ?? 'tool'),
          block.input,
          callId,
          'running',
          ts,
          fallback,
        );
        if (task) return task;
      }
    }
  }

  return null;
}

function normalizeTodoStatus(raw: unknown): AgentTodoItem['status'] {
  const s = String(raw ?? '').toLowerCase().trim();
  if (s === 'in_progress' || s === 'in-progress' || s === 'running' || s === 'active') return 'in_progress';
  if (s === 'completed' || s === 'done' || s === 'finished') return 'completed';
  if (s === 'cancelled' || s === 'canceled' || s === 'skipped' || s === 'failed') return 'cancelled';
  return 'pending';
}

export function extractTodoItemsFromToolInput(
  toolName: string,
  input: unknown,
): AgentTodoItem[] | null {
  if (!TODO_TOOL_RE.test(toolName.trim())) return null;
  let parsed: unknown = input;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const rec = parsed as Record<string, unknown>;
  const rawList = Array.isArray(parsed)
    ? parsed
    : Array.isArray(rec.todos)
      ? rec.todos
      : Array.isArray(rec.items)
        ? rec.items
        : Array.isArray(rec.steps)
          ? rec.steps
          : Array.isArray(rec.plan)
            ? rec.plan
            : null;
  if (!rawList) return null;

  const items: AgentTodoItem[] = [];
  rawList.forEach((entry, idx) => {
    if (!entry || typeof entry !== 'object') return;
    const item = entry as Record<string, unknown>;
    const contentRaw =
      item.content ?? item.title ?? item.text ?? item.step ?? item.task ?? item.description;
    const content = typeof contentRaw === 'string' ? contentRaw.trim() : '';
    if (!content) return;
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `todo-${idx + 1}`;
    items.push({
      id,
      content: content.slice(0, 300),
      status: normalizeTodoStatus(item.status),
    });
  });
  return items;
}

/**
 * Parses a single stdout line from any supported CLI agent into zero or more normalized AgentEvents.
 * Supports Antigravity (agy) stream-json, OpenCode JSON, Claude stream-json, Codex JSONL, and plain text.
 */
function asNonNegInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.round(value);
}

function extractContextUsageEvent(
  usage: Record<string, unknown> | undefined,
  opts: { id: string; ts: number; model?: string; contextWindow?: number },
): Extract<AgentEvent, { type: 'context_usage' }> | null {
  if (!usage) return null;
  const inputTokens = asNonNegInt(usage.input_tokens ?? usage.inputTokens ?? usage.input);
  const outputTokens = asNonNegInt(usage.output_tokens ?? usage.outputTokens ?? usage.output);
  const inputDetails =
    usage.input_tokens_details && typeof usage.input_tokens_details === 'object'
      ? (usage.input_tokens_details as Record<string, unknown>)
      : undefined;
  const anthropicCacheRead = asNonNegInt(
    usage.cache_read_input_tokens ?? usage.cacheReadInputTokens,
  );
  const genericCacheRead = asNonNegInt(
    usage.cacheReadTokens ?? usage.cachedReadTokens ?? usage.cacheRead,
  );
  // OpenAI/Codex `input_tokens` already includes cached prompt tokens, whereas
  // Anthropic reports cache read/write separately from `input_tokens`.
  const openAiCachedInput = asNonNegInt(
    usage.cached_input_tokens ??
      usage.cachedInputTokens ??
      inputDetails?.cached_tokens ??
      inputDetails?.cachedTokens,
  );
  const cacheReadTokens = anthropicCacheRead ?? genericCacheRead ?? openAiCachedInput;
  const cacheWriteTokens = asNonNegInt(
    usage.cache_creation_input_tokens ??
      usage.cacheCreationInputTokens ??
      usage.cacheWriteTokens ??
      usage.cacheWrite,
  );
  const reasoningTokens = asNonNegInt(usage.reasoning_tokens ?? usage.reasoningTokens ?? usage.reasoning);
  const explicitTotal = asNonNegInt(usage.total_tokens ?? usage.totalTokens ?? usage.used);
  // Context fill is the prompt of the latest model request: input + cache.
  // Generated output/reasoning and an OpenAI cached-token subset (already
  // included in `input_tokens`) must not inflate it.
  const promptTokens =
    (inputTokens ?? 0) +
    (anthropicCacheRead ?? genericCacheRead ?? 0) +
    (cacheWriteTokens ?? 0);
  const usedTokens = promptTokens > 0 ? promptTokens : explicitTotal;
  if (usedTokens === undefined) return null;

  const rawWindow =
    opts.contextWindow ??
    asNonNegInt(usage.context_window ?? usage.contextWindow ?? usage.size ?? usage.limit);
  const contextWindow = rawWindow && rawWindow > 0 ? rawWindow : undefined;

  return {
    id: opts.id,
    ts: opts.ts,
    type: 'context_usage',
    usedTokens,
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(opts.model ? { model: opts.model } : {}),
  };
}

export interface AgentOutputParserState {
  jsonStream?: boolean;
  streamedAssistantText?: string;
  lastContextUsage?: Extract<AgentEvent, { type: 'context_usage' }>;
}

export function parseAgentOutputLine(
  line: string,
  messageId: string,
  state?: AgentOutputParserState,
): AgentEvent[] {
  const trimmed = line.trim();
  if (!trimmed) return [];

  const ts = Date.now();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (state) state.jsonStream = true;

      // 1. Antigravity CLI (agy --output-format stream-json)
      if (obj.event === 'init') return [];
      if (obj.event === 'step_update' && obj.step_update && typeof obj.step_update === 'object') {
        const su = obj.step_update as Record<string, unknown>;
        const stepType = String(su.step_type ?? '');
        const state = String(su.state ?? '');
        const stepIndex = su.step_index ?? 0;
        const callId = `agy-step-${stepIndex}`;

        if (stepType === 'user_input') return [];

        const events: AgentEvent[] = [];
        const stepThinkId = `${messageId}:step-${stepIndex}`;
        if (typeof su.thinking_delta === 'string' && su.thinking_delta) {
          events.push({
            id: makeId(),
            ts,
            type: 'thinking',
            messageId: stepThinkId,
            delta: su.thinking_delta,
            collapsed: true,
          });
        }
        if ((stepType === 'thinking' || stepType === 'thought' || stepType === 'reasoning') && typeof su.text_delta === 'string' && su.text_delta) {
          events.push({
            id: makeId(),
            ts,
            type: 'thinking',
            messageId: stepThinkId,
            delta: su.text_delta,
            collapsed: true,
          });
          return events;
        }
        if (stepType === 'agent_response') {
          if (typeof su.text_delta === 'string' && su.text_delta) {
            events.push({
              id: makeId(),
              ts,
              type: 'assistant_text',
              messageId,
              delta: su.text_delta,
              done: state === 'DONE',
            });
          } else if (state === 'DONE') {
            events.push({
              id: makeId(),
              ts,
              type: 'assistant_text',
              messageId,
              delta: '',
              done: true,
            });
          }
          return events;
        }
        // Any other agy step_type (tool execution: view_file, run_command, replace_file_content, etc.)
        if (stepType) {
          const toolInfo =
            su.tool_info && typeof su.tool_info === 'object'
              ? (su.tool_info as Record<string, unknown>)
              : null;
          const toolName = String(su.tool_name ?? toolInfo?.name ?? su.name ?? stepType);
          const rawInput =
            toolInfo?.parameters ??
            toolInfo?.input ??
            toolInfo?.args ??
            toolInfo?.arguments ??
            su.input ??
            su.args ??
            su.arguments ??
            su.summary ??
            su.command ??
            su.path;
          const summary = summarizeToolInput(rawInput);
          const status = state === 'ERROR' || state === 'FAILED' ? 'error' : state === 'DONE' ? 'done' : 'running';
          events.push({
            id: makeId(),
            ts,
            type: 'tool_call',
            callId,
            name: toolName,
            inputSummary: summary,
            status,
          });
          const todos = extractTodoItemsFromToolInput(toolName, rawInput);
          if (todos) {
            events.push({ id: makeId(), ts, type: 'todo_list', items: todos });
          }
          const questionEv = extractQuestionFromToolInput(toolName, rawInput, callId, {
            id: makeId(),
            ts,
          });
          if (questionEv) {
            events.push(questionEv);
          }
          const rawOut =
            toolInfo?.output ??
            toolInfo?.result ??
            toolInfo?.error ??
            su.output ??
            su.result ??
            su.error;
          if (state === 'DONE' || state === 'ERROR' || state === 'FAILED') {
            const outStr =
              typeof rawOut === 'string'
                ? rawOut
                : rawOut && typeof rawOut === 'object'
                  ? JSON.stringify(rawOut, null, 2)
                  : '';
            if (outStr) {
              events.push({
                id: makeId(),
                ts,
                type: 'tool_result',
                callId,
                outputSnippet: outStr.slice(0, 1500),
                exitCode: status === 'error' ? 1 : 0,
              });
            }
          }
          return events;
        }
        return events;
      }
      if (obj.event === 'result') {
        return [{ id: makeId(), ts, type: 'assistant_text', messageId, delta: '', done: true }];
      }

      // 2. OpenCode CLI (opencode run --format json — V1 part format & V2 event format)
      if (obj.part && typeof obj.part === 'object') {
        const part = obj.part as Record<string, unknown>;
        const partType = String(part.type ?? '');
        if (partType === 'text') {
          const textVal =
            typeof part.text === 'string' && part.text
              ? part.text
              : typeof part.delta === 'string' && part.delta
                ? part.delta
                : '';
          if (textVal) {
            return [{ id: makeId(), ts, type: 'assistant_text', messageId, delta: textVal }];
          }
        }
        if (partType === 'reasoning') {
          const reasoningText =
            typeof part.text === 'string' && part.text
              ? part.text
              : typeof part.delta === 'string' && part.delta
                ? part.delta
                : '';
          if (!reasoningText) return [];
          const partKey = part.id ?? part.ordinal ?? makeId();
          return [
            {
              id: makeId(),
              ts,
              type: 'thinking',
              messageId: `${messageId}:reason-${String(partKey)}`,
              delta: reasoningText,
              collapsed: true,
            },
          ];
        }
        if (partType === 'tool') {
          const callId = String(part.callID ?? part.id ?? makeId());
          const name = String(part.tool ?? 'tool');
          const st = (part.state && typeof part.state === 'object'
            ? (part.state as Record<string, unknown>)
            : {}) as Record<string, unknown>;
          const rawStatus = String(st.status ?? 'running');
          const status =
            rawStatus === 'error' ? 'error' : rawStatus === 'completed' ? 'done' : 'running';
          const summary = summarizeToolInput(st.input ?? st.title);
          const events: AgentEvent[] = [
            {
              id: makeId(),
              ts,
              type: 'tool_call',
              callId,
              name,
              inputSummary: summary,
              status,
            },
          ];
          const todos = extractTodoItemsFromToolInput(name, st.input);
          if (todos) {
            events.push({ id: makeId(), ts, type: 'todo_list', items: todos });
          }
          const questionEv = extractQuestionFromToolInput(name, st.input, callId, {
            id: makeId(),
            ts,
          });
          if (questionEv) {
            events.push(questionEv);
          }
          const out = st.output ?? st.error;
          if ((status === 'done' || status === 'error') && typeof out === 'string' && out.trim()) {
            events.push({
              id: makeId(),
              ts,
              type: 'tool_result',
              callId,
              outputSnippet: out.slice(0, 1500),
              exitCode: status === 'error' ? 1 : 0,
            });
          }
          return events;
        }
        if (partType === 'step-finish') {
          return [{ id: makeId(), ts, type: 'assistant_text', messageId, delta: '', done: true }];
        }
        return [];
      }

      // 2b. OpenCode V2 JSON event lines (session.text.*, session.reasoning.*, session.execution.failed)
      if (obj.data && typeof obj.data === 'object') {
        const data = obj.data as Record<string, unknown>;
        if (obj.type === 'session.text.delta' && typeof data.delta === 'string' && data.delta) {
          return [{ id: makeId(), ts, type: 'assistant_text', messageId, delta: data.delta }];
        }
        if (obj.type === 'session.text.ended' && typeof data.text === 'string' && data.text) {
          return [{ id: makeId(), ts, type: 'assistant_text', messageId, delta: data.text, done: true }];
        }
        if (obj.type === 'session.reasoning.delta' && typeof data.delta === 'string' && data.delta) {
          return [
            {
              id: makeId(),
              ts,
              type: 'thinking',
              messageId: `${messageId}:reason`,
              delta: data.delta,
              collapsed: true,
            },
          ];
        }
        if (obj.type === 'session.execution.failed' && data.error && typeof data.error === 'object') {
          const errMsg = (data.error as Record<string, unknown>).message;
          if (typeof errMsg === 'string' && errMsg.trim()) {
            return [{ id: makeId(), ts, type: 'assistant_text', messageId, delta: `Ошибка: ${errMsg.trim()}\n`, done: true }];
          }
        }
      }

      // 2c. OpenCode / CLI structured JSON error events (e.g. {"type":"error","error":{"message":"..."}})
      if (obj.type === 'error' || obj.error) {
        const errObj =
          obj.error && typeof obj.error === 'object'
            ? (obj.error as Record<string, unknown>)
            : null;
        const nestedData =
          errObj?.data && typeof errObj.data === 'object'
            ? (errObj.data as Record<string, unknown>)
            : null;
        const errMsg =
          (typeof obj.error === 'string' && obj.error.trim()) ||
          (typeof errObj?.message === 'string' && errObj.message.trim()) ||
          (typeof nestedData?.message === 'string' && nestedData.message.trim()) ||
          (typeof obj.message === 'string' && obj.message.trim()) ||
          '';
        if (errMsg) {
          return [
            {
              id: makeId(),
              ts,
              type: 'assistant_text',
              messageId,
              delta: `Ошибка: ${errMsg}\n`,
              done: true,
            },
          ];
        }
      }

      // 3. Claude Code stream-json assistant & user (tool_result) blocks
      if (obj.type === 'content_block_delta' && obj.delta && typeof obj.delta === 'object') {
        const d = obj.delta as Record<string, unknown>;
        if (d.type === 'thinking_delta' && typeof d.thinking === 'string' && d.thinking) {
          const blockIdx = obj.index ?? 0;
          return [
            {
              id: makeId(),
              ts,
              type: 'thinking',
              messageId: `${messageId}:cb-${String(blockIdx)}`,
              delta: d.thinking,
              collapsed: true,
            },
          ];
        }
      }
      // 3a. Claude Code system events (e.g. compact_boundary)
      if (obj.type === 'system' && obj.subtype === 'compact_boundary') {
        const meta =
          obj.compact_metadata && typeof obj.compact_metadata === 'object'
            ? (obj.compact_metadata as Record<string, unknown>)
            : {};
        const preTokens =
          typeof meta.pre_tokens === 'number' && Number.isFinite(meta.pre_tokens)
            ? Math.max(0, Math.round(meta.pre_tokens))
            : undefined;
        const postTokens =
          typeof meta.post_tokens === 'number' && Number.isFinite(meta.post_tokens)
            ? Math.max(0, Math.round(meta.post_tokens))
            : undefined;
        const trigger = meta.trigger === 'manual' ? 'manual' : 'auto';
        const summary =
          typeof obj.summary === 'string' && obj.summary.trim() ? obj.summary.trim() : undefined;
        const events: AgentEvent[] = [
          {
            id: makeId(),
            ts,
            type: 'context_compaction',
            trigger,
            ...(preTokens !== undefined ? { preTokens } : {}),
            ...(postTokens !== undefined ? { postTokens } : {}),
            ...(summary ? { summary } : {}),
          },
        ];
        if (postTokens !== undefined) {
          events.push({
            id: makeId(),
            ts,
            type: 'context_usage',
            usedTokens: postTokens,
          });
        }
        return events;
      }

      if (obj.type === 'assistant' && obj.message && typeof obj.message === 'object') {
        const msg = obj.message as {
          id?: string;
          model?: string;
          content?: Array<Record<string, unknown>>;
          usage?: Record<string, unknown>;
        };
        const isPartial = typeof obj.timestamp_ms === 'number';
        const events: AgentEvent[] = [];
        (msg.content ?? []).forEach((block, blockIdx) => {
          if (block.type === 'text' && typeof block.text === 'string') {
            if (state) {
              if (isPartial) {
                state.streamedAssistantText = (state.streamedAssistantText ?? '') + block.text;
              } else if (state.streamedAssistantText) {
                const alreadyStreamed = state.streamedAssistantText;
                state.streamedAssistantText = '';
                if (block.text === alreadyStreamed || block.text.trim() === alreadyStreamed.trim()) {
                  return;
                }
              }
            }
            events.push({
              id: makeId(),
              ts,
              type: 'assistant_text',
              messageId,
              delta: block.text,
            });
          } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking) {
            events.push({
              id: makeId(),
              ts,
              type: 'thinking',
              messageId: `${messageId}:${msg.id ?? makeId()}:think-${blockIdx}`,
              delta: block.thinking,
              collapsed: true,
            });
          } else if (block.type === 'tool_use') {
            const toolName = String(block.name ?? 'tool');
            const callId = String(block.id ?? makeId());
            events.push({
              id: makeId(),
              ts,
              type: 'tool_call',
              callId,
              name: toolName,
              inputSummary: summarizeToolInput(block.input),
              status: 'running',
            });
            const todos = extractTodoItemsFromToolInput(toolName, block.input);
            if (todos) {
              events.push({ id: makeId(), ts, type: 'todo_list', items: todos });
            }
            const questionEv = extractQuestionFromToolInput(toolName, block.input, callId, {
              id: makeId(),
              ts,
            });
            if (questionEv) {
              events.push(questionEv);
            }
          }
        });
        const usageEv = extractContextUsageEvent(msg.usage, {
          id: makeId(),
          ts,
          model: typeof msg.model === 'string' ? msg.model : undefined,
        });
        if (usageEv) {
          if (state) state.lastContextUsage = usageEv;
          events.push(usageEv);
        }
        return events;
      }

      if (obj.type === 'user' && obj.message && typeof obj.message === 'object') {
        const msg = obj.message as { content?: Array<Record<string, unknown>> };
        const events: AgentEvent[] = [];
        for (const block of msg.content ?? []) {
          if (block.type === 'tool_result') {
            const callId = String(block.tool_use_id ?? makeId());
            const raw = block.content;
            const snippet =
              typeof raw === 'string'
                ? raw
                : Array.isArray(raw)
                  ? raw
                      .map((r) => (typeof r === 'object' && r && 'text' in r ? String((r as { text: unknown }).text) : ''))
                      .join('\n')
                  : '';
            events.push({
              id: makeId(),
              ts,
              type: 'tool_result',
              callId,
              outputSnippet: snippet.slice(0, 1500),
              exitCode: block.is_error ? 1 : 0,
            });
          }
        }
        return events;
      }

      // 3b. Grok CLI stream-json thinking & tool_call events
      if (obj.type === 'thinking') {
        if (typeof obj.text === 'string' && obj.text) {
          return [
            {
              id: makeId(),
              ts,
              type: 'thinking',
              messageId: `${messageId}:grok-think`,
              delta: obj.text,
              collapsed: true,
            },
          ];
        }
        return [];
      }
      if (obj.type === 'tool_call') {
        if (state) state.streamedAssistantText = '';
        const callId = String(obj.call_id ?? obj.tool_call_id ?? makeId());
        const subtype = String(obj.subtype ?? '');
        const nested =
          obj.tool_call && typeof obj.tool_call === 'object'
            ? (obj.tool_call as Record<string, unknown>)
            : null;
        let toolName = String(obj.name ?? '');
        let rawInput: unknown = obj.arguments ?? obj.args ?? obj.input;
        let rawResult: unknown = obj.result ?? obj.output;
        if (nested) {
          const entry = Object.entries(nested).find(
            ([, v]) => v && typeof v === 'object',
          );
          if (entry) {
            const [key, val] = entry;
            if (!toolName) toolName = key.replace(/ToolCall$/, '');
            const inner = val as Record<string, unknown>;
            if (rawInput === undefined) rawInput = inner.args ?? inner.arguments ?? inner.input;
            if (rawResult === undefined) rawResult = inner.result ?? inner.output ?? inner.error;
          }
        }
        if (!toolName) toolName = 'tool';
        const isDone = subtype === 'completed' || subtype === 'done' || subtype === 'error';
        const hasError =
          subtype === 'error' ||
          Boolean(obj.is_error || obj.error) ||
          Boolean(
            rawResult &&
              typeof rawResult === 'object' &&
              ('error' in (rawResult as Record<string, unknown>) ||
                'rejected' in (rawResult as Record<string, unknown>)),
          );
        const status = hasError ? 'error' : isDone ? 'done' : 'running';
        const events: AgentEvent[] = [
          {
            id: makeId(),
            ts,
            type: 'tool_call',
            callId,
            name: toolName,
            inputSummary: summarizeToolInput(rawInput),
            status,
          },
        ];
        const todos = extractTodoItemsFromToolInput(toolName, rawInput);
        if (todos) {
          events.push({ id: makeId(), ts, type: 'todo_list', items: todos });
        }
        if (isDone && rawResult !== undefined) {
          const outStr =
            typeof rawResult === 'string'
              ? rawResult
              : rawResult && typeof rawResult === 'object'
                ? JSON.stringify(rawResult, null, 2)
                : '';
          if (outStr.trim()) {
            events.push({
              id: makeId(),
              ts,
              type: 'tool_result',
              callId,
              outputSnippet: outStr.slice(0, 1500),
              exitCode: hasError ? 1 : 0,
            });
          }
        }
        return events;
      }

      // Claude / Grok final result
      if (obj.type === 'result' && (typeof obj.result === 'string' || obj.usage || obj.modelUsage)) {
        if (state) state.streamedAssistantText = '';
        const events: AgentEvent[] = [];
        let modelWindow: number | undefined;
        let modelName: string | undefined;
        let modelUsageObj: Record<string, unknown> | undefined;
        if (obj.modelUsage && typeof obj.modelUsage === 'object') {
          const entries = Object.entries(obj.modelUsage as Record<string, unknown>);
          if (entries.length > 0) {
            const [mKey, mVal] = entries[0]!;
            modelName = mKey;
            if (mVal && typeof mVal === 'object') {
              modelUsageObj = mVal as Record<string, unknown>;
              if (
                typeof modelUsageObj.contextWindow === 'number' &&
                Number.isFinite(modelUsageObj.contextWindow) &&
                modelUsageObj.contextWindow > 0
              ) {
                modelWindow = Math.round(modelUsageObj.contextWindow);
              }
            }
          }
        }
        const rawUsageEv = extractContextUsageEvent(
          (obj.usage && typeof obj.usage === 'object'
            ? (obj.usage as Record<string, unknown>)
            : modelUsageObj) ?? undefined,
          { id: makeId(), ts, model: modelName, contextWindow: modelWindow },
        );
        let usageEv = rawUsageEv;
        if (
          state?.lastContextUsage &&
          (rawUsageEv || modelWindow !== undefined || modelName !== undefined)
        ) {
          // Claude/Codex `result` usage is accumulated over the whole query.
          // Keep the last request's context fill and only merge result metadata.
          const last = state.lastContextUsage;
          const contextWindow = modelWindow ?? rawUsageEv?.contextWindow ?? last.contextWindow;
          const model = modelName ?? last.model;
          usageEv = {
            ...last,
            id: makeId(),
            ts,
            ...(contextWindow !== undefined ? { contextWindow } : {}),
            ...(model ? { model } : {}),
          };
          state.lastContextUsage = usageEv;
        } else if (usageEv && state) {
          state.lastContextUsage = usageEv;
        }
        if (usageEv) events.push(usageEv);
        if (typeof obj.result === 'string') {
          events.push({
            id: makeId(),
            ts,
            type: 'assistant_text',
            messageId,
            delta: '',
            done: true,
          });
        }
        return events;
      }

      // 4. Codex turn.completed usage
      if (obj.type === 'turn.completed' && obj.usage && typeof obj.usage === 'object') {
        const usageEv = extractContextUsageEvent(obj.usage as Record<string, unknown>, {
          id: makeId(),
          ts,
          model: typeof obj.model === 'string' ? obj.model : undefined,
        });
        return usageEv ? [usageEv] : [];
      }

      // 4. Codex / generic JSONL item events
      if (typeof obj.text === 'string') {
        return [{ id: makeId(), ts, type: 'assistant_text', messageId, delta: obj.text + '\n' }];
      }
      if (obj.item && typeof obj.item === 'object') {
        const item = obj.item as Record<string, unknown>;
        if (item.type === 'reasoning' && typeof item.text === 'string' && item.text) {
          const itemKey = item.id ?? makeId();
          return [
            {
              id: makeId(),
              ts,
              type: 'thinking',
              messageId: `${messageId}:reason-${String(itemKey)}`,
              delta: item.text,
              collapsed: true,
            },
          ];
        }
        if (item.type === 'todo_list' && Array.isArray(item.items)) {
          const todos = extractTodoItemsFromToolInput('todo', { items: item.items });
          if (todos) {
            return [{ id: makeId(), ts, type: 'todo_list', items: todos }];
          }
        }
        if (typeof item.text === 'string') {
          return [{ id: makeId(), ts, type: 'assistant_text', messageId, delta: item.text + '\n' }];
        }
        if (item.type === 'command_execution' && typeof item.command === 'string') {
          const callId = String(item.id ?? makeId());
          const done = item.status === 'completed';
          const events: AgentEvent[] = [
            {
              id: makeId(),
              ts,
              type: 'tool_call',
              callId,
              name: 'shell',
              inputSummary: item.command.slice(0, 220),
              status: done ? (item.exit_code && item.exit_code !== 0 ? 'error' : 'done') : 'running',
            },
          ];
          if (done && typeof item.aggregated_output === 'string' && item.aggregated_output.trim()) {
            events.push({
              id: makeId(),
              ts,
              type: 'tool_result',
              callId,
              outputSnippet: item.aggregated_output.slice(0, 1500),
              exitCode: typeof item.exit_code === 'number' ? item.exit_code : 0,
            });
          }
          return events;
        }
      }

      return [];
    } catch {
      // fall through to plain text
    }
  }

  if (state?.jsonStream) return [];

  return [
    {
      id: makeId(),
      ts,
      type: 'assistant_text',
      messageId,
      delta: line + '\n',
    },
  ];
}
