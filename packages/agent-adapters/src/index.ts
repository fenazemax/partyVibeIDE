import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AgentEvent, AgentType, DetectedAgent } from '@partyvibe/shared';

const execFileAsync = promisify(execFile);

export interface AgentDescriptor {
  type: Exclude<AgentType, 'pty'>;
  label: string;
  command: string;
  versionArgs: string[];
  interactiveArgs: string[];
  buildPromptArgs: (prompt: string) => string[];
}

export const REGISTERED_AGENTS: readonly AgentDescriptor[] = [
  {
    type: 'claude',
    label: 'Claude Code',
    command: 'claude',
    versionArgs: ['--version'],
    interactiveArgs: [],
    buildPromptArgs: (prompt) => ['-p', prompt, '--output-format', 'stream-json', '--verbose'],
  },
  {
    type: 'codex',
    label: 'Codex CLI',
    command: 'codex',
    versionArgs: ['--version'],
    interactiveArgs: [],
    buildPromptArgs: (prompt) => ['exec', '--json', prompt],
  },
  {
    type: 'agy',
    label: 'Antigravity CLI',
    command: 'agy',
    versionArgs: ['--version'],
    interactiveArgs: [],
    buildPromptArgs: (prompt) => ['run', prompt],
  },
  {
    type: 'opencode',
    label: 'OpenCode',
    command: 'opencode',
    versionArgs: ['--version'],
    interactiveArgs: [],
    buildPromptArgs: (prompt) => ['run', '--format', 'json', prompt],
  },
  {
    type: 'kimi',
    label: 'Kimi CLI',
    command: 'kimi',
    versionArgs: ['--version'],
    interactiveArgs: [],
    buildPromptArgs: (prompt) => ['-p', prompt],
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
