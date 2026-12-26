import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { detectInstalledAgents } from '@partyvibe/agent-adapters';
import type { AgentUsageSummary } from '@partyvibe/shared';

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

function collectRecentJsonl(
  rootDir: string,
  maxAgeMs: number,
  maxDepth = 4,
  maxFiles = 80,
): Array<{ path: string; mtimeMs: number }> {
  if (!existsSync(rootDir)) return [];
  const cutoff = Date.now() - maxAgeMs;
  const found: Array<{ path: string; mtimeMs: number }> = [];

  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || found.length >= maxFiles) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (found.length >= maxFiles) break;
      const full = join(dir, name);
      try {
        const st = statSync(full);
        if (st.isDirectory()) {
          walk(full, depth + 1);
        } else if (st.isFile() && name.endsWith('.jsonl') && st.mtimeMs >= cutoff) {
          found.push({ path: full, mtimeMs: st.mtimeMs });
        }
      } catch {
        // ignore unreadable entries
      }
    }
  };

  walk(rootDir, 0);
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function scanClaudeUsage(): {
  todayTokens: number;
  weekTokens: number;
  sessionsToday: number;
} {
  const dir = join(homedir(), '.claude', 'projects');
  const files = collectRecentJsonl(dir, WEEK_MS, 3, 60);
  const now = Date.now();
  let todayTokens = 0;
  let weekTokens = 0;
  let sessionsToday = 0;

  for (const f of files) {
    if (now - f.mtimeMs <= DAY_MS) sessionsToday += 1;
    try {
      const content = readFileSync(f.path, 'utf8');
      for (const line of content.split(/\r?\n/)) {
        if (!line.includes('"usage"')) continue;
        const parsed = JSON.parse(line) as {
          timestamp?: string;
          message?: {
            usage?: {
              input_tokens?: number;
              output_tokens?: number;
              cache_creation_input_tokens?: number;
              cache_read_input_tokens?: number;
            };
          };
        };
        const u = parsed.message?.usage;
        if (!u) continue;
        const tok =
          (u.input_tokens ?? 0) +
          (u.output_tokens ?? 0) +
          (u.cache_creation_input_tokens ?? 0) +
          (u.cache_read_input_tokens ?? 0);
        weekTokens += tok;
        const ts = parsed.timestamp ? Date.parse(parsed.timestamp) : f.mtimeMs;
        if (now - ts <= DAY_MS) todayTokens += tok;
      }
    } catch {
      // skip malformed file
    }
  }

  return { todayTokens, weekTokens, sessionsToday };
}

function scanCodexUsage(): {
  todayTokens: number;
  weekTokens: number;
  sessionsToday: number;
  limitPercent: number | null;
  secondaryPercent: number | null;
  resetLabel: string | null;
} {
  const dir = join(homedir(), '.codex', 'sessions');
  const files = collectRecentJsonl(dir, WEEK_MS, 4, 60);
  const now = Date.now();
  let todayTokens = 0;
  let weekTokens = 0;
  let sessionsToday = 0;
  let limitPercent: number | null = null;
  let secondaryPercent: number | null = null;
  let resetLabel: string | null = null;

  for (const f of files) {
    if (now - f.mtimeMs <= DAY_MS) sessionsToday += 1;
    try {
      const content = readFileSync(f.path, 'utf8');
      let fileMaxTokens = 0;
      for (const line of content.split(/\r?\n/)) {
        if (!line.includes('token_count') && !line.includes('rate_limits')) continue;
        const obj = JSON.parse(line) as {
          payload?: {
            info?: { total_token_usage?: { total_tokens?: number } };
            rate_limits?: {
              primary?: { used_percent?: number; resets_at?: number };
              secondary?: { used_percent?: number };
            };
          };
        };
        const total = obj.payload?.info?.total_token_usage?.total_tokens;
        if (typeof total === 'number' && total > fileMaxTokens) {
          fileMaxTokens = total;
        }
        const primary = obj.payload?.rate_limits?.primary;
        if (limitPercent === null && typeof primary?.used_percent === 'number') {
          limitPercent = Math.round(primary.used_percent);
          if (typeof primary.resets_at === 'number') {
            const diffMin = Math.max(0, Math.round((primary.resets_at * 1000 - now) / 60_000));
            resetLabel =
              diffMin >= 60 ? `${Math.floor(diffMin / 60)}ч ${diffMin % 60}м` : `${diffMin}м`;
          }
        }
        const secondary = obj.payload?.rate_limits?.secondary;
        if (secondaryPercent === null && typeof secondary?.used_percent === 'number') {
          secondaryPercent = Math.round(secondary.used_percent);
        }
      }
      weekTokens += fileMaxTokens;
      if (now - f.mtimeMs <= DAY_MS) todayTokens += fileMaxTokens;
    } catch {
      // ignore
    }
  }

  return { todayTokens, weekTokens, sessionsToday, limitPercent, secondaryPercent, resetLabel };
}

export async function getAgentsUsage(): Promise<AgentUsageSummary[]> {
  const detected = await detectInstalledAgents();
  const byType = new Map(detected.map((d) => [d.type, d]));

  const claude = scanClaudeUsage();
  const codex = scanCodexUsage();

  const list: AgentUsageSummary[] = [
    {
      type: 'claude',
      label: 'Claude Code',
      available: Boolean(byType.get('claude')?.available || claude.weekTokens > 0),
      todayTokens: claude.todayTokens,
      weekTokens: claude.weekTokens,
      sessionsToday: claude.sessionsToday,
      limitPercent: null,
      resetLabel: null,
      detail:
        claude.todayTokens > 0
          ? `${claude.sessionsToday} сес. за 24ч`
          : byType.get('claude')?.available
            ? 'Нет токенов за 24ч'
            : 'CLI не установлен',
    },
    {
      type: 'codex',
      label: 'Codex',
      available: Boolean(byType.get('codex')?.available || codex.weekTokens > 0),
      todayTokens: codex.todayTokens,
      weekTokens: codex.weekTokens,
      sessionsToday: codex.sessionsToday,
      limitPercent: codex.limitPercent,
      secondaryPercent: codex.secondaryPercent,
      resetLabel: codex.resetLabel,
      detail:
        codex.limitPercent !== null
          ? `5ч лимит · сброс ${codex.resetLabel ?? 'скоро'}`
          : codex.todayTokens > 0
            ? `${codex.sessionsToday} сес. за 24ч`
            : byType.get('codex')?.available
              ? 'Нет токенов за 24ч'
              : 'CLI не установлен',
    },
    {
      type: 'agy',
      label: 'Antigravity',
      available: Boolean(byType.get('agy')?.available),
      todayTokens: 0,
      weekTokens: 0,
      sessionsToday: 0,
      limitPercent: null,
      resetLabel: null,
      detail: byType.get('agy')?.available
        ? 'Подключён (квота в CLI)'
        : 'CLI не установлен',
    },
    {
      type: 'opencode',
      label: 'OpenCode',
      available: Boolean(byType.get('opencode')?.available),
      todayTokens: 0,
      weekTokens: 0,
      sessionsToday: 0,
      limitPercent: null,
      resetLabel: null,
      detail: byType.get('opencode')?.available
        ? 'Подключён'
        : 'CLI не установлен',
    },
    {
      type: 'kimi',
      label: 'Kimi',
      available: Boolean(byType.get('kimi')?.available),
      todayTokens: 0,
      weekTokens: 0,
      sessionsToday: 0,
      limitPercent: null,
      resetLabel: null,
      detail: byType.get('kimi')?.available ? 'Подключён' : 'CLI не установлен',
    },
  ];

  return list.sort((a, b) => Number(b.available) - Number(a.available));
}
