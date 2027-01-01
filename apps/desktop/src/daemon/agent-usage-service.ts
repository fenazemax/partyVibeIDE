import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { detectInstalledAgents, resolveAgentLaunch } from '@partyvibe/agent-adapters';
import type { AgentUsageSummary } from '@partyvibe/shared';

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const AGY_USAGE_TTL_MS = 60_000;
const AGY_USAGE_TIMEOUT_MS = 20_000;
const GROK_USAGE_TTL_MS = 60_000;
const GROK_USAGE_TIMEOUT_MS = 10_000;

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

export interface AgyUsageQuota {
  sessionPercent: number | null;
  weeklyPercent: number | null;
  resetTime: string | null;
  groupLabels: string[];
  emptyQuotaNote: string | null;
}

interface AgyBucketUsage {
  id: string;
  groupName: string;
  window: '5h' | 'weekly';
  usedPercent: number;
  resetTime: string | null;
}

function normalizeAgyRemainingUsedPercent(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const remaining = Math.min(1, Math.max(0, value));
  return Math.round((1 - remaining) * 100);
}

function normalizeAgyWindow(raw: unknown): '5h' | 'weekly' | null {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (value === '5h' || value === 'five-hour' || value === 'five_hour' || value === 'session') {
    return '5h';
  }
  if (value === 'weekly' || value === 'week' || value === '7d') return 'weekly';
  return null;
}

function normalizeAgyResetTime(raw: unknown): string | null {
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return new Date(raw > 1e12 ? raw : raw * 1000).toISOString();
  }
  return null;
}

function parseAgyGroups(groups: unknown): {
  buckets: AgyBucketUsage[];
  emptyQuotaNote: string | null;
} {
  if (!Array.isArray(groups)) return { buckets: [], emptyQuotaNote: null };
  const buckets: AgyBucketUsage[] = [];
  const emptyGroupNotes: string[] = [];

  for (const rawGroup of groups) {
    if (!rawGroup || typeof rawGroup !== 'object') continue;
    const group = rawGroup as Record<string, unknown>;
    const groupName = typeof group.name === 'string' ? group.name.trim() : '';
    const rawBuckets = Array.isArray(group.buckets) ? group.buckets : [];

    if (rawBuckets.length === 0) {
      const description =
        typeof group.description === 'string' ? group.description.trim() : '';
      if (groupName && description) emptyGroupNotes.push(`${groupName}: ${description}`);
      continue;
    }

    for (const rawBucket of rawBuckets) {
      if (!rawBucket || typeof rawBucket !== 'object') continue;
      const bucket = rawBucket as Record<string, unknown>;
      if (bucket.disabled === true) continue;
      const id = typeof bucket.id === 'string' ? bucket.id.trim() : '';
      if (!id) continue;

      const usedPercent =
        normalizeAgyRemainingUsedPercent(bucket.remaining_fraction) ??
        normalizeAgyRemainingUsedPercent(bucket.remainingFraction);
      if (usedPercent === null) continue;

      const bucketName = typeof bucket.name === 'string' ? bucket.name : '';
      const window =
        normalizeAgyWindow(bucket.window) ??
        (/5\s*hour|5h\b|five\s*hour/i.test(bucketName)
          ? '5h'
          : /weekly|week\b/i.test(bucketName)
            ? 'weekly'
            : null);
      if (!window) continue;

      const resetTime = normalizeAgyResetTime(
        bucket.reset_time ?? bucket.resetTime ?? null,
      );
      buckets.push({ id, groupName, window, usedPercent, resetTime });
    }
  }

  return {
    buckets,
    emptyQuotaNote:
      buckets.length === 0 && emptyGroupNotes.length > 0 ? emptyGroupNotes.join(' ') : null,
  };
}

/**
 * Parses the JSON output of `agy usage --output-format json`.
 * The CLI reports remaining quota fractions per model group; the sidebar
 * prefers the Gemini group when present (same as Orca) and falls back to all
 * groups when only other groups are reported.
 */
export function parseAgyUsageOutput(stdout: string): AgyUsageQuota | null {
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object') continue;
    const root = parsed as Record<string, unknown>;
    if (root.status !== 'SUCCESS') continue;
    const command =
      root.command && typeof root.command === 'object'
        ? (root.command as Record<string, unknown>)
        : null;
    if (!command || command.name !== 'usage') continue;
    const data =
      command.data && typeof command.data === 'object'
        ? (command.data as Record<string, unknown>)
        : null;
    if (!data || !Array.isArray(data.groups)) continue;

    const { buckets, emptyQuotaNote } = parseAgyGroups(data.groups);
    if (data.groups.length > 0 && buckets.length === 0 && !emptyQuotaNote) continue;

    const isGeminiBucket = (bucket: AgyBucketUsage) =>
      /^gemini(?:-|$)/i.test(bucket.id) || /^gemini\b/i.test(bucket.groupName);
    const geminiBuckets = buckets.filter(isGeminiBucket);
    const selected = geminiBuckets.length > 0 ? geminiBuckets : buckets;

    const pickWorst = (window: '5h' | 'weekly'): AgyBucketUsage | null => {
      let worst: AgyBucketUsage | null = null;
      for (const bucket of selected) {
        if (bucket.window !== window) continue;
        if (!worst || bucket.usedPercent > worst.usedPercent) worst = bucket;
      }
      return worst;
    };
    const session = pickWorst('5h');
    const weekly = pickWorst('weekly');

    return {
      sessionPercent: session?.usedPercent ?? null,
      weeklyPercent: weekly?.usedPercent ?? null,
      resetTime: session?.resetTime ?? weekly?.resetTime ?? null,
      groupLabels: [...new Set(selected.map((bucket) => bucket.groupName).filter(Boolean))],
      emptyQuotaNote,
    };
  }
  return null;
}

function parseAgyUsageError(stdout: string): string | null {
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (parsed.status === 'ERROR' && typeof parsed.error === 'string' && parsed.error.trim()) {
        return parsed.error.trim();
      }
    } catch {
      // ignore non-json lines
    }
  }
  return null;
}

function runAgyUsageCommand(
  file: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; useShell: boolean; timeoutMs: number },
): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      shell: options.useShell,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: options.env,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
      finish(null);
    }, options.timeoutMs);
    child.on('error', (err) => {
      stderr = stderr || err.message;
      finish(null);
    });
    child.on('close', (code) => finish(code));
  });
}

function normalizeAgyDetail(text: string): string {
  const firstLine = text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? '';
  if (/not logged in|not signed in|not authenticated|run agy login|sign in/i.test(firstLine)) {
    return 'Войди в agy (agy login) для показа квоты';
  }
  return firstLine.length > 160 ? `${firstLine.slice(0, 157)}...` : firstLine;
}

let agyUsageCache: { ts: number; quota: AgyUsageQuota | null; detail: string } | null = null;

async function scanAgyUsage(
  forceRefresh: boolean,
): Promise<{ quota: AgyUsageQuota | null; detail: string }> {
  if (!forceRefresh && agyUsageCache && Date.now() - agyUsageCache.ts < AGY_USAGE_TTL_MS) {
    return { quota: agyUsageCache.quota, detail: agyUsageCache.detail };
  }
  try {
    const resolved = await resolveAgentLaunch('agy');
    const result = await runAgyUsageCommand(
      resolved.file,
      ['usage', '--output-format', 'json'],
      {
        env: { ...resolved.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
        useShell: resolved.useShell,
        timeoutMs: AGY_USAGE_TIMEOUT_MS,
      },
    );
    if (result.timedOut) {
      return { quota: null, detail: 'agy usage не ответил вовремя' };
    }
    const quota = parseAgyUsageOutput(result.stdout);
    if (quota) {
      const hasPercent = quota.sessionPercent !== null || quota.weeklyPercent !== null;
      const detail = hasPercent
        ? quota.groupLabels.length > 0
          ? `Antigravity · ${quota.groupLabels.join(', ')}`
          : 'Antigravity CLI'
        : quota.emptyQuotaNote ?? 'agy не вернул квоту для аккаунта';
      agyUsageCache = { ts: Date.now(), quota, detail };
      return { quota, detail };
    }
    const reportedError = parseAgyUsageError(result.stdout);
    const rawDetail =
      reportedError ??
      (result.code === 0
        ? 'Не удалось разобрать ответ agy usage'
        : result.stderr.trim() || `agy usage завершился с кодом ${result.code ?? '?'}`);
    return { quota: null, detail: normalizeAgyDetail(rawDetail) };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { quota: null, detail: normalizeAgyDetail(message) };
  }
}

export interface GrokUsageQuota {
  plan: string | null;
  weeklyPercent: number | null;
  resetLabel: string | null;
}

export function parseGrokUsageOutput(stdout: string): GrokUsageQuota | null {
  let plan: string | null = null;
  let weeklyPercent: number | null = null;
  let resetLabel: string | null = null;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const planMatch = /^Plan:\s*(.+)$/i.exec(line);
    if (planMatch?.[1]) {
      plan = planMatch[1].trim();
      continue;
    }
    const weeklyMatch = /^Weekly\s+limit:\s*(\d+(?:\.\d+)?)%/i.exec(line);
    if (weeklyMatch?.[1]) {
      const pct = Number.parseFloat(weeklyMatch[1]);
      if (Number.isFinite(pct)) {
        weeklyPercent = Math.min(100, Math.max(0, Math.round(pct)));
      }
      continue;
    }
    const resetMatch = /^Next\s+reset:\s*(.+)$/i.exec(line);
    if (resetMatch?.[1]) {
      resetLabel = resetMatch[1].trim();
      continue;
    }
  }

  if (plan === null && weeklyPercent === null && resetLabel === null) return null;
  return { plan, weeklyPercent, resetLabel };
}

function normalizeGrokDetail(text: string): string {
  const firstLine = text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? '';
  if (/not logged in|not signed in|not authenticated|login|sign in/i.test(firstLine)) {
    return 'Войди в grok (grok login) для показа квоты';
  }
  return firstLine.length > 160 ? `${firstLine.slice(0, 157)}...` : firstLine;
}

let grokUsageCache: { ts: number; quota: GrokUsageQuota | null; detail: string } | null = null;

async function scanGrokUsage(
  forceRefresh: boolean,
): Promise<{ quota: GrokUsageQuota | null; detail: string }> {
  if (!forceRefresh && grokUsageCache && Date.now() - grokUsageCache.ts < GROK_USAGE_TTL_MS) {
    return { quota: grokUsageCache.quota, detail: grokUsageCache.detail };
  }
  try {
    const resolved = await resolveAgentLaunch('grok');
    const result = await runAgyUsageCommand(resolved.file, ['usage'], {
      env: resolved.env,
      useShell: resolved.useShell,
      timeoutMs: GROK_USAGE_TIMEOUT_MS,
    });
    if (result.timedOut) {
      return { quota: null, detail: 'grok usage не ответил вовремя' };
    }
    const quota = parseGrokUsageOutput(result.stdout);
    if (quota) {
      const parts: string[] = [];
      if (quota.plan) parts.push(quota.plan);
      if (quota.resetLabel) parts.push(`сброс ${quota.resetLabel}`);
      const detail = parts.length > 0 ? parts.join(' · ') : 'Grok CLI';
      grokUsageCache = { ts: Date.now(), quota, detail };
      return { quota, detail };
    }
    const rawDetail =
      result.code === 0
        ? 'Подключён'
        : result.stderr.trim() || result.stdout.trim() || `grok usage завершился с кодом ${result.code ?? '?'}`;
    return { quota: null, detail: normalizeGrokDetail(rawDetail) };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { quota: null, detail: normalizeGrokDetail(message) };
  }
}

export async function getAgentsUsage(forceRefresh = false): Promise<AgentUsageSummary[]> {
  const [detected, claudeOAuth, agyUsage, grokUsage] = await Promise.all([
    detectInstalledAgents(),
    fetchClaudeOAuthUsage(),
    scanAgyUsage(forceRefresh),
    scanGrokUsage(forceRefresh),
  ]);
  const byType = new Map(detected.map((d) => [d.type, d]));

  const claude = scanClaudeUsage();
  const codex = scanCodexUsage();
  const agyAvailable = Boolean(byType.get('agy')?.available || agyUsage.quota);
  const agyResetLabel = agyUsage.quota?.resetTime
    ? formatResetCountdown(agyUsage.quota.resetTime)
    : null;
  const grokAvailable = Boolean(byType.get('grok')?.available || grokUsage.quota);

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
      available: agyAvailable,
      todayTokens: 0,
      weekTokens: 0,
      sessionsToday: 0,
      limitPercent: agyUsage.quota?.sessionPercent ?? null,
      secondaryPercent: agyUsage.quota?.weeklyPercent ?? null,
      resetLabel: agyResetLabel,
      detail: agyAvailable ? agyUsage.detail : 'CLI не установлен',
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
      type: 'grok',
      label: 'Grok',
      available: grokAvailable,
      todayTokens: 0,
      weekTokens: 0,
      sessionsToday: 0,
      limitPercent: grokUsage.quota?.weeklyPercent ?? null,
      resetLabel: grokUsage.quota?.resetLabel ?? null,
      detail: grokAvailable ? grokUsage.detail : 'CLI не установлен',
    },
  ];

  return list.sort((a, b) => Number(b.available) - Number(a.available));
}
