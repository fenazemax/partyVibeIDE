import { redactSecrets, type AgentType, type AgentUsageSummary } from '@partyvibe/shared';
import { getAgentDescriptor } from '@partyvibe/agent-adapters';
import { isCliAccount, parseCliAgentType } from './cli-runner';

export interface ProviderCommandItem {
  name: string;
  description: string;
  source: string;
}

const BUILTIN_PROVIDER_COMMANDS: Record<Exclude<AgentType, 'pty'>, Array<{ name: string; description: string }>> = {
  agy: [
    { name: '/plan', description: 'Step-by-step planning mode' },
    { name: '/grill-me', description: 'Interactive design interview' },
    { name: '/compact', description: 'Compact conversation context' },
    { name: '/goal', description: 'Run autonomous goal mode' },
    { name: '/boost', description: 'Deep reasoning and verification' },
    { name: '/teamwork', description: 'Coordinate multiple agents' },
    { name: '/learn', description: 'Persist workflow behavior' },
    { name: '/schedule', description: 'Schedule recurring task or timer' },
    { name: '/browser', description: 'Web browsing task' },
  ],
  opencode: [
    { name: '/compact', description: 'Compact OpenCode session' },
    { name: '/review', description: 'Review current changes' },
    { name: '/init', description: 'Initialize project instructions' },
  ],
  claude: [
    { name: '/compact', description: 'Compact conversation context' },
    { name: '/clear', description: 'Clear conversation history' },
    { name: '/review', description: 'Review code changes' },
    { name: '/cost', description: 'Show session token cost' },
    { name: '/init', description: 'Initialize CLAUDE.md' },
    { name: '/memory', description: 'Inspect Claude memory' },
  ],
  codex: [
    { name: '/compact', description: 'Compact conversation context' },
    { name: '/diff', description: 'Show working tree diff' },
    { name: '/review', description: 'Review current changes' },
    { name: '/status', description: 'Show session status' },
    { name: '/init', description: 'Initialize AGENTS.md' },
  ],
  kimi: [
    { name: '/compact', description: 'Compact conversation context' },
    { name: '/clear', description: 'Clear conversation history' },
    { name: '/reset', description: 'Reset session state' },
  ],
  grok: [
    { name: '/plan', description: 'Plan before editing' },
    { name: '/review', description: 'Review current changes' },
    { name: '/compact', description: 'Compact conversation context' },
    { name: '/hooks', description: 'Inspect configured hooks' },
  ],
};

function normalizeCommandName(raw: string): string {
  const trimmed = raw.trim().replace(/^\/+/, '');
  return trimmed ? `/${trimmed}` : '';
}

export async function listProviderCommands(
  account: string | undefined,
  cwd: string,
  opts?: {
    openCodeCommands?: (cwd: string) => Promise<Array<{ name: string; description?: string }>>;
  },
): Promise<ProviderCommandItem[]> {
  if (!isCliAccount(account)) return [];
  const agentType = parseCliAgentType(account);
  if (!agentType || agentType === 'pty') return [];

  const result: ProviderCommandItem[] = [];
  const seen = new Set<string>();

  const push = (name: string, description: string, source: string) => {
    const normalized = normalizeCommandName(name);
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    result.push({
      name: normalized,
      description: redactSecrets(description).replace(/\s+/g, ' ').trim().slice(0, 120),
      source,
    });
  };

  if (agentType === 'opencode' && opts?.openCodeCommands) {
    try {
      const discovered = await opts.openCodeCommands(cwd);
      for (const item of discovered) {
        push(item.name, item.description || 'OpenCode command', 'opencode');
      }
    } catch {
      // Fallback to built-in OpenCode commands when server is offline
    }
  }

  for (const item of BUILTIN_PROVIDER_COMMANDS[agentType] ?? []) {
    push(item.name, item.description, agentType);
  }

  return result;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function formatProviderUsage(
  agentType: AgentType,
  summaries: AgentUsageSummary[],
): string {
  const descriptor = getAgentDescriptor(agentType);
  const fallbackLabel = descriptor?.label ?? agentType;
  const summary = summaries.find((s) => s.type === agentType);
  if (!summary) {
    return `${fallbackLabel}: данные usage недоступны.`;
  }

  const lines: string[] = [`${summary.label} · usage`];
  if (summary.limitPercent != null) {
    const reset = summary.resetLabel ? ` (${summary.resetLabel})` : '';
    lines.push(`Quota: ${Math.round(summary.limitPercent)}%${reset}`);
  }
  if (summary.secondaryPercent != null) {
    lines.push(`Secondary limit: ${Math.round(summary.secondaryPercent)}%`);
  }
  if (summary.todayTokens > 0 || summary.weekTokens > 0 || summary.sessionsToday > 0) {
    lines.push(
      `Today: ${formatTokens(summary.todayTokens)} tokens (${summary.sessionsToday} sessions) · Week: ${formatTokens(summary.weekTokens)}`,
    );
  }
  if (summary.detail.trim()) {
    lines.push(redactSecrets(summary.detail.trim()));
  }
  if (lines.length === 1) {
    lines.push(summary.available ? 'Нет свежих данных по квоте.' : 'CLI не найден на этой машине.');
  }
  return lines.join('\n');
}
