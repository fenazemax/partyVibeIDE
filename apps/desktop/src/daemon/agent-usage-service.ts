import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { detectInstalledAgents } from '@partyvibe/agent-adapters';
import type { AgentUsageSummary } from '@partyvibe/shared';

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

function formatResetCountdown(isoOrEpochMs: string | number | null | undefined): string | null {
  if (!isoOrEpochMs) return null;
  const targetMs =
    typeof isoOrEpochMs === 'number' ? isoOrEpochMs : Date.parse(isoOrEpochMs);
  if (!Number.isFinite(targetMs)) return null;
  const diffMin = Math.max(0, Math.round((targetMs - Date.now()) / 60_000));
  if (diffMin >= 60) {
    const h = Math.floor(diffMin / 60);
    const m = diffMin % 60;
    return m > 0 ? `${h} ч ${m} мин` : `${h} ч`;
  }
  return `${diffMin} мин`;
}

function resolveClaudeProxyUrl(): string | null {
  try {
    const launcherPath = join(homedir(), '.claude-vps', 'launcher.cjs');
    if (existsSync(launcherPath)) {
      const content = readFileSync(launcherPath, 'utf8');
      const m = content.match(/\bproxy\s*=\s*['"](https?:\/\/[^'"]+)['"]/i);
      if (m?.[1]) return m[1];
    }
  } catch {
    // ignore
  }
  const envProxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.ALL_PROXY;
  return envProxy?.trim() || null;
}

function curlGetJson(url: string, headers: string[], proxyUrl: string | null): Promise<string> {
  return new Promise((resolve, reject) => {
    const curlBin =
      process.platform === 'win32'
        ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'curl.exe')
        : 'curl';
    const args = ['--disable', '--silent', '--show-error', '--fail', '--connect-timeout', '4', '--max-time', '8'];
    if (proxyUrl) {
      args.push('--proxy', proxyUrl, '--noproxy', '');
    }
    args.push('--config', '-', url);
    const child = spawn(curlBin, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c: string) => {
      stdout += c;
    });
    child.stderr.on('data', (c: string) => {
      stderr += c;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr.trim() || `curl ${code}`));
    });
    const cfg = headers.map((h) => `header = "${h.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join('\n');
    child.stdin.end(`${cfg}\n`);
  });
}

async function fetchClaudeOAuthUsage(): Promise<{
  limitPercent: number | null;
  secondaryPercent: number | null;
  resetLabel: string | null;
  error?: string;
} | null> {
  try {
    const credsPath = join(homedir(), '.claude', '.credentials.json');
    if (!existsSync(credsPath)) return null;
    const creds = JSON.parse(readFileSync(credsPath, 'utf8')) as {
      claudeAiOauth?: { accessToken?: string };
    };
    const token = creds.claudeAiOauth?.accessToken;
    if (!token) return null;

    const proxyUrl = resolveClaudeProxyUrl();
    const raw = await curlGetJson(
      'https://api.anthropic.com/api/oauth/usage',
      [
        `Authorization: Bearer ${token}`,
        'anthropic-beta: oauth-2025-04-20',
        'Accept: application/json',
        'User-Agent: partyvibe-ide',
      ],
      proxyUrl,
    );
    const data = JSON.parse(raw) as {
      five_hour?: { utilization?: number; resets_at?: string | null } | null;
      seven_day?: { utilization?: number; resets_at?: string | null } | null;
    };
    const five = data.five_hour;
    const seven = data.seven_day;
    const limitPercent = typeof five?.utilization === 'number' ? Math.round(five.utilization) : null;
    const secondaryPercent =
      typeof seven?.utilization === 'number' ? Math.round(seven.utilization) : null;
    const resetLabel = formatResetCountdown(five?.resets_at ?? seven?.resets_at);
    return { limitPercent, secondaryPercent, resetLabel };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      limitPercent: null,
      secondaryPercent: null,
      resetLabel: null,
      error: /401|403/.test(msg)
        ? 'Токен Claude истёк — войди в claude CLI'
        : 'Нет доступа к api.anthropic.com (проверь VPN/прокси)',
    };
  }
}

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
  const files = collectRecentJsonl(dir, 60 * DAY_MS, 4, 60);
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
          const resetMs = typeof primary.resets_at === 'number' ? primary.resets_at * 1000 : null;
          if (resetMs !== null && resetMs <= now) {
            limitPercent = 0;
          } else {
            limitPercent = Math.round(primary.used_percent);
            if (resetMs !== null) {
              const diffMin = Math.max(0, Math.round((resetMs - now) / 60_000));
              resetLabel =
                diffMin >= 60 ? `${Math.floor(diffMin / 60)}ч ${diffMin % 60}м` : `${diffMin}м`;
            }
          }
        }
        const secondary = obj.payload?.rate_limits?.secondary;
        if (secondaryPercent === null && typeof secondary?.used_percent === 'number') {
          const secReset = (secondary as { resets_at?: number }).resets_at;
          if (typeof secReset === 'number' && secReset * 1000 <= now) {
            secondaryPercent = 0;
          } else {
            secondaryPercent = Math.round(secondary.used_percent);
          }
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
  const [detected, claudeOAuth] = await Promise.all([
    detectInstalledAgents(),
    fetchClaudeOAuthUsage(),
  ]);
  const byType = new Map(detected.map((d) => [d.type, d]));

  const claude = scanClaudeUsage();
  const codex = scanCodexUsage();

  const claudeLimit = claudeOAuth?.limitPercent ?? null;
  const claudeSecondary = claudeOAuth?.secondaryPercent ?? null;
  const claudeReset = claudeOAuth?.resetLabel ?? null;

  const list: AgentUsageSummary[] = [
    {
      type: 'claude',
      label: 'Claude Code',
      available: Boolean(
        byType.get('claude')?.available || claude.weekTokens > 0 || claudeLimit !== null,
      ),
      todayTokens: claude.todayTokens,
      weekTokens: claude.weekTokens,
      sessionsToday: claude.sessionsToday,
      limitPercent: claudeLimit,
      secondaryPercent: claudeSecondary,
      resetLabel: claudeReset,
      detail:
        claudeLimit !== null
          ? claudeReset
            ? `Сброс через ${claudeReset}`
            : 'OAuth квота'
          : claudeOAuth?.error
            ? claudeOAuth.error
            : byType.get('claude')?.available
              ? 'Войди в Claude CLI для квоты %'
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
    {
      type: 'cursor',
      label: 'Cursor',
      available: Boolean(byType.get('cursor')?.available),
      todayTokens: 0,
      weekTokens: 0,
      sessionsToday: 0,
      limitPercent: null,
      resetLabel: null,
      detail: byType.get('cursor')?.available ? 'Подключён' : 'CLI не установлен',
    },
  ];

  return list.sort((a, b) => Number(b.available) - Number(a.available));
}
