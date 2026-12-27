import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { AgentEvent, AgentType, DetectedAgent } from '@partyvibe/shared';

const execFileAsync = promisify(execFile);

export interface AgentModelOption {
  id: string;
  label: string;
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

export function resolveAgentExecutable(command: string): { file: string; useShell: boolean } {
  if (command === 'opencode' && process.platform !== 'win32') {
    // Finder-launched apps may have a minimal PATH.
    const direct = [
      ...(process.env.PATH ?? '').split(':').filter(Boolean).map((dir) => join(dir, command)),
      join(homedir(), '.opencode', 'bin', command),
      join(homedir(), '.local', 'bin', command),
      '/opt/homebrew/bin/opencode',
      '/usr/local/bin/opencode',
    ].find((path) => existsSync(path));
    if (direct) return { file: direct, useShell: false };
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
    if (command === 'agy') {
      const candidates = [
        join(localAppData, 'agy', 'bin', 'agy.exe'),
        join(homedir(), 'bin', 'agy.exe'),
      ];
      const direct = candidates.find((p) => existsSync(p));
      if (direct) return { file: direct, useShell: false };
    }
    if (command === 'opencode') {
      const candidates = [
        join(homedir(), '.opencode', 'bin', 'opencode.exe'),
        join(localAppData, 'opencode', 'opencode.exe'),
      ];
      const direct = candidates.find((p) => existsSync(p));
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
  const base = resolveAgentExecutable(command);
  const override = loadLocalAgentOverride(command);
  if (!override) return { ...base, env: process.env };

  if (typeof override.prepare === 'string' && override.prepare.trim()) {
    const status = await runPrepareScript(override.prepare.trim());
    if (status === 'disabled') return { ...base, env: process.env };
  }

  const resolved =
    typeof override.command === 'string' && override.command.trim()
      ? resolveCommandOverride(override.command.trim())
      : base;

  const env: NodeJS.ProcessEnv = { ...process.env };
  if (override.env && typeof override.env === 'object') {
    for (const [key, value] of Object.entries(override.env)) {
      if (typeof value === 'string') env[key] = value;
    }
  }
  return { ...resolved, env };
}

export type AgentEffort = 'low' | 'medium' | 'high' | 'xhigh';

export const DEFAULT_IMAGE_ONLY_PROMPT = 'Посмотри прикреплённые изображения.';

/**
 * Formats prompt text with saved image file paths for CLI agents that do not
 * have a dedicated `--image` / `--file` flag in print mode (agy, claude, kimi).
 */
export function buildPromptWithImagePaths(prompt: string, imagePaths?: string[]): string {
  const cleanPrompt = prompt.trim();
  if (!imagePaths || imagePaths.length === 0) return cleanPrompt;
  const header = cleanPrompt || DEFAULT_IMAGE_ONLY_PROMPT;
  const list = imagePaths.map((p) => `- ${p}`).join('\n');
  return `${header}\n\nAttached image files (inspect them with your file/image reading tool):\n${list}`;
}

function uniqueImageDirs(imagePaths?: string[]): string[] {
  if (!imagePaths || imagePaths.length === 0) return [];
  return [...new Set(imagePaths.map((p) => dirname(p)))];
}

export interface AgentDescriptor {
  type: Exclude<AgentType, 'pty'>;
  label: string;
  command: string;
  versionArgs: string[];
  interactiveArgs: string[];
  models: AgentModelOption[];
  /**
   * Builds CLI arguments for non-interactive prompts.
   * Image delivery by agent:
   * - `codex`: native `--image <file>` flag per attachment on `codex exec`.
   * - `opencode` (CLI): native `--file <file>` flag per attachment on `opencode run`.
   *   (Native OpenCode sessions in `opencode-sessions.ts` pass inline `files` directly to `client.session.prompt`.)
   * - `agy`, `claude`: `--add-dir <dir>` to grant read access + file paths appended to the prompt.
   * - `kimi`: file paths appended to the prompt.
   */
  buildPromptArgs: (
    prompt: string,
    model?: string,
    effort?: AgentEffort,
    imagePaths?: string[],
  ) => string[];
}

export const REGISTERED_AGENTS: readonly AgentDescriptor[] = [
  {
    type: 'agy',
    label: 'Antigravity CLI',
    command: 'agy',
    versionArgs: ['--version'],
    interactiveArgs: ['--dangerously-skip-permissions'],
    models: [{ id: '', label: 'По умолчанию' }],
    buildPromptArgs: (prompt, model, effort, imagePaths) => [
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
    models: [
      { id: '', label: 'По умолчанию' },
      { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5' },
      { id: 'claude-opus-4-1', label: 'Claude Opus 4.1' },
      { id: 'claude-haiku-3-5', label: 'Claude Haiku 3.5' },
    ],
    buildPromptArgs: (prompt, model, _effort, imagePaths) => [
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
    models: [
      { id: '', label: 'По умолчанию' },
      { id: 'gpt-5-codex', label: 'GPT-5 Codex' },
      { id: 'o3', label: 'o3' },
      { id: 'o4-mini', label: 'o4-mini' },
    ],
    buildPromptArgs: (prompt, model, _effort, imagePaths) => [
      'exec',
      '--json',
      ...(model ? ['--model', model] : []),
      ...(imagePaths ?? []).flatMap((p) => ['--image', p]),
      prompt.trim() || (imagePaths?.length ? DEFAULT_IMAGE_ONLY_PROMPT : ''),
    ],
  },
  {
    type: 'opencode',
    label: 'OpenCode',
    command: 'opencode',
    versionArgs: ['--version'],
    interactiveArgs: [],
    models: [
      { id: '', label: 'По умолчанию' },
    ],
    buildPromptArgs: (prompt, model, _effort, imagePaths) => [
      'run',
      '--format',
      'json',
      ...(model ? ['--model', model] : []),
      ...(imagePaths ?? []).flatMap((p) => ['--file', p]),
      prompt.trim() || (imagePaths?.length ? DEFAULT_IMAGE_ONLY_PROMPT : ''),
    ],
  },
  {
    type: 'kimi',
    label: 'Kimi CLI',
    command: 'kimi',
    versionArgs: ['--version'],
    interactiveArgs: [],
    models: [
      { id: '', label: 'По умолчанию' },
      { id: 'kimi-k2', label: 'Kimi K2' },
    ],
    buildPromptArgs: (prompt, model, _effort, imagePaths) => [
      ...(model ? ['--model', model] : []),
      '-p',
      buildPromptWithImagePaths(prompt, imagePaths),
    ],
  },
] as const;

export function getAgentDescriptor(type: AgentType): AgentDescriptor | null {
  if (type === 'pty') return null;
  return REGISTERED_AGENTS.find((a) => a.type === type) ?? null;
}

const modelsCache = new Map<string, { ts: number; models: AgentModelOption[] }>();
const MODELS_TTL_MS = 5 * 60_000;

export async function fetchAgentModels(
  type: AgentType,
  forceRefresh = false,
): Promise<AgentModelOption[]> {
  const descriptor = getAgentDescriptor(type);
  if (!descriptor) return [];

  const cached = modelsCache.get(type);
  if (!forceRefresh && cached && Date.now() - cached.ts < MODELS_TTL_MS) {
    return cached.models;
  }

  const base: AgentModelOption[] = [{ id: '', label: 'По умолчанию' }];

  if (type === 'agy') {
    try {
      const resolved = await resolveAgentLaunch(descriptor.command);
      const { stdout } = await execFileAsync(resolved.file, ['models'], {
        timeout: 12_000,
        shell: resolved.useShell,
        windowsHide: true,
        env: resolved.env,
      });
      const parsed: AgentModelOption[] = [];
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
      if (parsed.length > 0) {
        const result = [...base, ...parsed];
        modelsCache.set(type, { ts: Date.now(), models: result });
        return result;
      }
    } catch {
      // fall through to fallback
    }
  }

  if (type === 'opencode') {
    try {
      const resolved = await resolveAgentLaunch(descriptor.command);
      const { stdout } = await execFileAsync(resolved.file, ['models'], {
        timeout: 12_000,
        shell: resolved.useShell,
        windowsHide: true,
        env: resolved.env,
      });
      const parsed: AgentModelOption[] = [];
      for (const rawLine of stdout.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('Fetching') || line.includes(' ')) continue;
        if (line.includes('/')) {
          parsed.push({ id: line, label: line });
        }
      }
      if (parsed.length > 0) {
        const result = [...base, ...parsed];
        modelsCache.set(type, { ts: Date.now(), models: result });
        return result;
      }
    } catch {
      // fall through
    }
  }

  const fallback = descriptor.models.length > 0 ? [...descriptor.models] : base;
  modelsCache.set(type, { ts: Date.now(), models: fallback });
  return fallback;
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

function summarizeToolInput(input: unknown): string {
  if (typeof input === 'string') return input.slice(0, 220);
  if (input && typeof input === 'object') {
    const rec = input as Record<string, unknown>;
    const preferred =
      rec.command ??
      rec.CommandLine ??
      rec.file_path ??
      rec.path ??
      rec.Path ??
      rec.AbsolutePath ??
      rec.TargetFile ??
      rec.pattern ??
      rec.query ??
      rec.Query ??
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

/**
 * Parses a single stdout line from any supported CLI agent into zero or more normalized AgentEvents.
 * Supports Antigravity (agy) stream-json, OpenCode JSON, Claude stream-json, Codex JSONL, and plain text.
 */
export function parseAgentOutputLine(
  line: string,
  messageId: string,
): AgentEvent[] {
  const trimmed = line.trim();
  if (!trimmed) return [];

  const ts = Date.now();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;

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
        if (typeof su.thinking_delta === 'string' && su.thinking_delta) {
          events.push({
            id: makeId(),
            ts,
            type: 'thinking',
            messageId,
            delta: su.thinking_delta,
            collapsed: true,
          });
        }
        if (stepType === 'thinking' && typeof su.text_delta === 'string' && su.text_delta) {
          events.push({
            id: makeId(),
            ts,
            type: 'thinking',
            messageId,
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
          const toolName = String(su.tool_name ?? su.name ?? stepType);
          const summary = summarizeToolInput(
            su.input ?? su.args ?? su.arguments ?? su.summary ?? su.command ?? su.path,
          );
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
          const rawOut = su.output ?? su.result ?? su.error;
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

      // 2. OpenCode CLI (opencode run --format json)
      if (obj.part && typeof obj.part === 'object') {
        const part = obj.part as Record<string, unknown>;
        const partType = String(part.type ?? '');
        if (partType === 'text' && typeof part.text === 'string' && part.text) {
          return [{ id: makeId(), ts, type: 'assistant_text', messageId, delta: part.text }];
        }
        if (partType === 'reasoning' && typeof part.text === 'string' && part.text) {
          return [
            {
              id: makeId(),
              ts,
              type: 'thinking',
              messageId,
              delta: part.text,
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

      // 3. Claude Code stream-json assistant & user (tool_result) blocks
      if (obj.type === 'assistant' && obj.message && typeof obj.message === 'object') {
        const msg = obj.message as { content?: Array<Record<string, unknown>> };
        const events: AgentEvent[] = [];
        for (const block of msg.content ?? []) {
          if (block.type === 'text' && typeof block.text === 'string') {
            events.push({
              id: makeId(),
              ts,
              type: 'assistant_text',
              messageId,
              delta: block.text,
            });
          } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
            events.push({
              id: makeId(),
              ts,
              type: 'thinking',
              messageId,
              delta: block.thinking,
              collapsed: true,
            });
          } else if (block.type === 'tool_use') {
            events.push({
              id: makeId(),
              ts,
              type: 'tool_call',
              callId: String(block.id ?? makeId()),
              name: String(block.name ?? 'tool'),
              inputSummary: summarizeToolInput(block.input),
              status: 'running',
            });
          }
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

      // Claude final result
      if (obj.type === 'result' && typeof obj.result === 'string') {
        return [
          {
            id: makeId(),
            ts,
            type: 'assistant_text',
            messageId,
            delta: '',
            done: true,
          },
        ];
      }

      // 4. Codex / generic JSONL item events
      if (typeof obj.text === 'string') {
        return [{ id: makeId(), ts, type: 'assistant_text', messageId, delta: obj.text + '\n' }];
      }
      if (obj.item && typeof obj.item === 'object') {
        const item = obj.item as Record<string, unknown>;
        if (item.type === 'reasoning' && typeof item.text === 'string') {
          return [{ id: makeId(), ts, type: 'thinking', messageId, delta: item.text, collapsed: true }];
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
