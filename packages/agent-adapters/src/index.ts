import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AgentType, DetectedAgent } from '@partyvibe/shared';

const execFileAsync = promisify(execFile);

export interface AgentDescriptor {
  type: Exclude<AgentType, 'pty'>;
  label: string;
  command: string;
  versionArgs: string[];
}

export const REGISTERED_AGENTS: readonly AgentDescriptor[] = [
  { type: 'claude', label: 'Claude Code', command: 'claude', versionArgs: ['--version'] },
  { type: 'codex', label: 'Codex CLI', command: 'codex', versionArgs: ['--version'] },
  { type: 'agy', label: 'Antigravity CLI', command: 'agy', versionArgs: ['--version'] },
  { type: 'opencode', label: 'OpenCode', command: 'opencode', versionArgs: ['--version'] },
  { type: 'kimi', label: 'Kimi CLI', command: 'kimi', versionArgs: ['--version'] },
] as const;

export async function detectInstalledAgents(): Promise<DetectedAgent[]> {
  const results = await Promise.all(
    REGISTERED_AGENTS.map(async (agent): Promise<DetectedAgent> => {
      try {
        const { stdout } = await execFileAsync(agent.command, agent.versionArgs, {
          timeout: 3000,
          shell: process.platform === 'win32',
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
