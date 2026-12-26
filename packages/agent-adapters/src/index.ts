import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AgentEvent, AgentType, DetectedAgent } from '@partyvibe/shared';

const execFileAsync = promisify(execFile);

export interface AgentModelOption {
  id: string;
  label: string;
}

export interface AgentDescriptor {
  type: Exclude<AgentType, 'pty'>;
  label: string;
  command: string;
  versionArgs: string[];
  interactiveArgs: string[];
  models: AgentModelOption[];
  buildPromptArgs: (prompt: string, model?: string) => string[];
}

export const REGISTERED_AGENTS: readonly AgentDescriptor[] = [
  {
    type: 'agy',
    label: 'Antigravity CLI',
    command: 'agy',
    versionArgs: ['--version'],
    interactiveArgs: [],
    models: [
      { id: '', label: 'По умолчанию' },
      { id: 'gemini-neon', label: 'Gemini Neon' },
      { id: 'gemini-helium', label: 'Gemini Helium' },
      { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
      { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
    ],
    buildPromptArgs: (prompt, model) => [
      'run',
      ...(model ? ['--model', model] : []),
      prompt,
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
    buildPromptArgs: (prompt, model) => [
      '-p',
      prompt,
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
    buildPromptArgs: (prompt, model) => [
      'exec',
      '--json',
      ...(model ? ['--model', model] : []),
      prompt,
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
    buildPromptArgs: (prompt, model) => [
      'run',
      '--format',
      'json',
      ...(model ? ['--model', model] : []),
      prompt,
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
    buildPromptArgs: (prompt, model) => [
      ...(model ? ['--model', model] : []),
      '-p',
      prompt,
    ],
  },
] as const;

export function getAgentDescriptor(type: AgentType): AgentDescriptor | null {
  if (type === 'pty') return null;
  return REGISTERED_AGENTS.find((a) => a.type === type) ?? null;
}

export async function detectInstalledAgents(): Promise<DetectedAgent[]> {
  const results = await Promise.all(
    REGISTERED_AGENTS.map(async (agent): Promise<DetectedAgent> => {
      try {
        const { stdout } = await execFileAsync(agent.command, agent.versionArgs, {
          timeout: 3000,
          shell: process.platform === 'win32',
          windowsHide: true,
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

/**
 * Parses a single stdout line from any supported CLI agent into zero or more normalized AgentEvents.
 * Supports Claude stream-json, Codex JSONL, OpenCode JSON, and falls back to plain assistant text.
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

      // Claude stream-json assistant message blocks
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
              inputSummary: JSON.stringify(block.input ?? {}).slice(0, 240),
              status: 'running',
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

      // Codex / OpenCode generic text / item events
      if (typeof obj.text === 'string') {
        return [{ id: makeId(), ts, type: 'assistant_text', messageId, delta: obj.text + '\n' }];
      }
      if (obj.item && typeof obj.item === 'object') {
        const item = obj.item as Record<string, unknown>;
        if (typeof item.text === 'string') {
          return [{ id: makeId(), ts, type: 'assistant_text', messageId, delta: item.text + '\n' }];
        }
        if (item.type === 'command_execution' && typeof item.command === 'string') {
          return [
            {
              id: makeId(),
              ts,
              type: 'tool_call',
              callId: String(item.id ?? makeId()),
              name: 'shell',
              inputSummary: item.command.slice(0, 240),
              status: item.status === 'completed' ? 'done' : 'running',
            },
          ];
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
