import { BrowserWindow, session } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type OpenCodeGoUsageSource = 'cli' | 'env' | 'cookie';

export interface OpenCodeGoUsageResult {
  connected: boolean;
  source: OpenCodeGoUsageSource | null;
  fiveHourPercent: number | null;
  weeklyPercent: number | null;
  monthlyPercent: number | null;
  resetLabel: string | null;
  detail: string;
}

type LocalCredential = {
  kind: 'oauth' | 'api';
  token: string;
  orgId: string | null;
  email: string | null;
  expiresAt: number | null;
  source: 'cli' | 'env';
};

type UsageSnapshot = {
  fiveHourPercent: number | null;
  weeklyPercent: number | null;
  monthlyPercent: number | null;
  resetLabel: string | null;
};

type UsageFetchOutcome =
  | { ok: true; usage: UsageSnapshot }
  | {
      ok: false;
      status: number | null;
      message: string;
      noSubscription?: boolean;
      unauthorized?: boolean;
    };

const OPENCODE_ORIGIN = 'https://opencode.ai';
const USAGE_ENDPOINT = `${OPENCODE_ORIGIN}/zen/go/v1/usage`;
const ORGS_ENDPOINT = `${OPENCODE_ORIGIN}/console/api/orgs`;
const GO_STATUS_ENDPOINT = `${OPENCODE_ORIGIN}/console/api/go/status`;
const LOGIN_URL = `${OPENCODE_ORIGIN}/console`;
const PARTITION = 'persist:opencode';
const CACHE_TTL_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 12_000;
const COOKIE_NAMES = new Set(['__Host-console_session', 'auth', '__Host-auth']);
const ORG_ID_RE = /^(org|wrk|wk)_[A-Za-z0-9]+$/;

let cachedResult: { ts: number; data: OpenCodeGoUsageResult } | null = null;
let inFlight: Promise<OpenCodeGoUsageResult> | null = null;

function createResult(
  partial: Partial<OpenCodeGoUsageResult> & { detail: string },
): OpenCodeGoUsageResult {
  return {
    connected: false,
    source: null,
    fiveHourPercent: null,
    weeklyPercent: null,
    monthlyPercent: null,
    resetLabel: null,
    ...partial,
  };
}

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

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function toPercent(value: unknown): number | null {
  const n = toFiniteNumber(value);
  if (n === null) return null;
  return Math.round(Math.min(100, Math.max(0, n)));
}

function openCodeDataDirs(): string[] {
  const dirs: string[] = [];
  const explicit = process.env.OPENCODE_DATA_DIR?.trim();
  if (explicit) dirs.push(explicit);
  const xdg = process.env.XDG_DATA_HOME?.trim();
  if (xdg) dirs.push(join(xdg, 'opencode'));
  dirs.push(join(homedir(), '.local', 'share', 'opencode'));
  return [...new Set(dirs)];
}

function parseCredentialEntry(integrationId: string, raw: unknown): LocalCredential | null {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = raw as Record<string, unknown>;
  const metadata =
    parsed.metadata && typeof parsed.metadata === 'object'
      ? (parsed.metadata as Record<string, unknown>)
      : {};
  const rawOrgId =
    typeof metadata.orgID === 'string'
      ? metadata.orgID
      : typeof metadata.orgId === 'string'
        ? metadata.orgId
        : null;
  const orgId = rawOrgId && ORG_ID_RE.test(rawOrgId) ? rawOrgId : null;
  const email = typeof metadata.email === 'string' ? metadata.email : null;
  const expiresAt = toFiniteNumber(parsed.expires);

  if (integrationId !== 'opencode' && integrationId !== 'opencode-go') return null;

  if (
    (parsed.type === 'api' || parsed.type === 'key') &&
    typeof parsed.key === 'string' &&
    parsed.key.trim()
  ) {
    return {
      kind: 'api',
      token: parsed.key.trim(),
      orgId,
      email,
      expiresAt: null,
      source: 'cli',
    };
  }

  if (parsed.type === 'oauth' && typeof parsed.access === 'string') {
    const token = parsed.access.trim();
    if (!token) return null;
    return {
      kind: 'oauth',
      token,
      orgId,
      email,
      expiresAt,
      source: 'cli',
    };
  }

  return null;
}

function readCredentialDatabase(dbPath: string): LocalCredential | null {
  if (!existsSync(dbPath)) return null;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        "SELECT integration_id, value FROM credential WHERE active = 1 AND integration_id IN ('opencode', 'opencode-go') ORDER BY time_updated DESC",
      )
      .all() as Array<{ integration_id?: unknown; value?: unknown }>;

    const candidates: Array<{ integrationId: string; cred: LocalCredential }> = [];
    for (const row of rows) {
      if (typeof row.integration_id !== 'string' || typeof row.value !== 'string') continue;
      let value: unknown;
      try {
        value = JSON.parse(row.value);
      } catch {
        continue;
      }
      const cred = parseCredentialEntry(row.integration_id, value);
      if (cred) candidates.push({ integrationId: row.integration_id, cred });
    }

    if (candidates.length === 0) return null;
    const now = Date.now();
    const isFresh = (cred: LocalCredential) =>
      cred.kind !== 'oauth' || cred.expiresAt === null || cred.expiresAt > now + 30_000;
    const fresh = candidates.filter((entry) => isFresh(entry.cred));
    const preferred =
      fresh.find((entry) => entry.integrationId === 'opencode-go') ??
      fresh.find((entry) => entry.cred.kind === 'oauth') ??
      fresh[0] ??
      candidates[0];
    return preferred?.cred ?? null;
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close errors
    }
  }
}

function readAuthJsonCredential(dataDir: string): LocalCredential | null {
  const authPath = join(dataDir, 'auth.json');
  if (!existsSync(authPath)) return null;
  try {
    const raw = readFileSync(authPath, 'utf8');
    if (raw.length > 1_000_000) return null;
    const root = JSON.parse(raw) as Record<string, unknown>;
    for (const integrationId of ['opencode-go', 'opencode']) {
      const entry = root?.[integrationId];
      if (entry && typeof entry === 'object') {
        const cred = parseCredentialEntry(integrationId, entry);
        if (cred) return cred;
      }
    }
  } catch {
    // ignore unreadable auth.json
  }
  return null;
}

function readLocalCredential(): LocalCredential | null {
  const dirs = openCodeDataDirs();
  for (const dir of dirs) {
    const dbCred = readCredentialDatabase(join(dir, 'opencode.db'));
    if (dbCred) return dbCred;
    const authJsonCred = readAuthJsonCredential(dir);
    if (authJsonCred) return authJsonCred;
  }

  const envKey = process.env.OPENCODE_API_KEY?.trim();
  if (envKey) {
    return {
      kind: 'api',
      token: envKey,
      orgId: null,
      email: null,
      expiresAt: null,
      source: 'env',
    };
  }
  return null;
}

async function getConsoleCookieHeader(): Promise<string | null> {
  try {
    const ses = session.fromPartition(PARTITION);
    const cookies = await ses.cookies.get({ domain: 'opencode.ai' });
    const parts = cookies
      .filter((c) => COOKIE_NAMES.has(c.name) && c.value)
      .map((c) => `${c.name}=${c.value}`);
    return parts.length > 0 ? parts.join('; ') : null;
  } catch {
    return null;
  }
}

function parseKeyUsage(raw: string): UsageSnapshot | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const usage = (data as Record<string, unknown>).usage;
  if (!usage || typeof usage !== 'object') return null;
  const u = usage as Record<string, unknown>;
  const rolling = (u.rolling && typeof u.rolling === 'object' ? u.rolling : null) as
    | Record<string, unknown>
    | null;
  const weekly = (u.weekly && typeof u.weekly === 'object' ? u.weekly : null) as
    | Record<string, unknown>
    | null;
  const monthly = (u.monthly && typeof u.monthly === 'object' ? u.monthly : null) as
    | Record<string, unknown>
    | null;

  const fiveHourPercent = toPercent(rolling?.percent);
  const weeklyPercent = toPercent(weekly?.percent);
  const monthlyPercent = toPercent(monthly?.percent);
  if (fiveHourPercent === null && weeklyPercent === null && monthlyPercent === null) {
    return null;
  }

  return {
    fiveHourPercent,
    weeklyPercent,
    monthlyPercent,
    resetLabel: formatResetCountdown(
      (rolling?.resetsAt as string | undefined) ??
        (weekly?.resetsAt as string | undefined) ??
        (monthly?.resetsAt as string | undefined) ??
        null,
    ),
  };
}

async function fetchWithApiKey(token: string, orgId: string | null): Promise<UsageFetchOutcome> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
  };
  if (orgId) headers['x-opencode-org-id'] = orgId;

  let res: Response;
  try {
    res = await fetch(USAGE_ENDPOINT, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    return {
      ok: false,
      status: null,
      message: 'Нет доступа к opencode.ai (проверь сеть/прокси)',
    };
  }

  const body = await res.text().catch(() => '');
  if (!res.ok) {
    let errorType: string | null = null;
    try {
      const parsed = JSON.parse(body) as { error?: { type?: unknown } };
      if (typeof parsed?.error?.type === 'string') errorType = parsed.error.type;
    } catch {
      // ignore non-json error body
    }
    if (errorType === 'EntitlementError' || res.status === 403) {
      return {
        ok: false,
        status: res.status,
        noSubscription: true,
        message: 'Нет подписки OpenCode Go — оформи её на opencode.ai',
      };
    }
    if (errorType === 'AuthError' || res.status === 401) {
      return {
        ok: false,
        status: res.status,
        unauthorized: true,
        message: 'Токен OpenCode отклонён — запусти opencode /connect или войди снова',
      };
    }
    return {
      ok: false,
      status: res.status,
      message: `OpenCode Go usage request failed (${res.status})`,
    };
  }

  if (res.headers.get('content-type')?.includes('text/html')) {
    return {
      ok: false,
      status: res.status,
      unauthorized: true,
      message: 'Токен OpenCode отклонён — запусти opencode /connect или войди снова',
    };
  }

  const usage = parseKeyUsage(body);
  if (!usage) {
    return { ok: false, status: res.status, message: 'Не удалось разобрать ответ квоты OpenCode Go' };
  }
  return { ok: true, usage };
}

function parseConsoleMeter(meter: unknown): { percent: number | null; resetsAt: string | null } {
  if (!meter || typeof meter !== 'object') return { percent: null, resetsAt: null };
  const m = meter as Record<string, unknown>;
  const used = toFiniteNumber(m.usedMicroCents);
  const limit = toFiniteNumber(m.limitMicroCents);
  const percent =
    used !== null && limit !== null && limit > 0
      ? Math.round(Math.min(100, Math.max(0, (used / limit) * 100)))
      : null;
  const resetsAt = typeof m.resetsAt === 'string' && m.resetsAt ? m.resetsAt : null;
  return { percent, resetsAt };
}

function parseConsoleGoStatus(
  raw: string,
):
  | { kind: 'ok'; usage: UsageSnapshot }
  | { kind: 'no-subscription' }
  | { kind: 'failed'; message: string } {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { kind: 'failed', message: 'Не удалось разобрать ответ OpenCode Go' };
  }
  if (data === null || (typeof data === 'object' && data !== null && !('access' in data))) {
    return { kind: 'failed', message: 'Не удалось разобрать ответ OpenCode Go' };
  }
  if (typeof data === 'object' && data !== null) {
    const obj = data as Record<string, unknown>;
    if (obj.access === null && !('error' in obj)) return { kind: 'no-subscription' };
    const access = obj.access as Record<string, unknown> | null | undefined;
    const meters = access?.meters as Record<string, unknown> | undefined;
    if (!meters || typeof meters !== 'object') {
      return { kind: 'failed', message: 'Не удалось разобрать ответ OpenCode Go' };
    }
    const five = parseConsoleMeter(meters.fiveHour);
    const week = parseConsoleMeter(meters.week);
    const month = parseConsoleMeter(meters.month);
    if (five.percent === null && week.percent === null && month.percent === null) {
      return { kind: 'failed', message: 'Не удалось разобрать ответ OpenCode Go' };
    }
    return {
      kind: 'ok',
      usage: {
        fiveHourPercent: five.percent,
        weeklyPercent: week.percent,
        monthlyPercent: month.percent,
        resetLabel: formatResetCountdown(five.resetsAt ?? week.resetsAt ?? month.resetsAt),
      },
    };
  }
  return { kind: 'failed', message: 'Не удалось разобрать ответ OpenCode Go' };
}

async function fetchWithConsoleCookie(cookieHeader: string): Promise<UsageFetchOutcome> {
  const baseHeaders: Record<string, string> = {
    Accept: 'application/json',
    Origin: OPENCODE_ORIGIN,
    Cookie: cookieHeader,
  };

  let orgsRes: Response;
  try {
    orgsRes = await fetch(ORGS_ENDPOINT, {
      method: 'GET',
      headers: { ...baseHeaders, Referer: `${OPENCODE_ORIGIN}/console` },
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, status: null, message: 'Нет доступа к opencode.ai (проверь сеть/прокси)' };
  }

  const orgsBody = await orgsRes.text().catch(() => '');
  if (orgsRes.status === 401) {
    return {
      ok: false,
      status: 401,
      unauthorized: true,
      message: 'Сессия OpenCode истекла — войди снова',
    };
  }
  if (!orgsRes.ok) {
    return {
      ok: false,
      status: orgsRes.status,
      message: `Workspaces fetch failed (${orgsRes.status})`,
    };
  }

  let orgIds: string[] = [];
  try {
    const parsed = JSON.parse(orgsBody);
    if (Array.isArray(parsed)) {
      orgIds = parsed
        .map((item) => (item && typeof item === 'object' ? (item as { id?: unknown }).id : null))
        .filter((id): id is string => typeof id === 'string' && ORG_ID_RE.test(id));
    }
  } catch {
    // ignore invalid workspace response
  }
  if (orgIds.length === 0) {
    return {
      ok: false,
      status: null,
      message: 'Не найден workspace OpenCode — войди в Console ещё раз',
    };
  }

  let firstFailure: UsageFetchOutcome | null = null;
  let noSubscription = false;

  for (const orgId of orgIds) {
    let res: Response;
    try {
      res = await fetch(GO_STATUS_ENDPOINT, {
        method: 'GET',
        headers: {
          ...baseHeaders,
          Referer: `${OPENCODE_ORIGIN}/console/${orgId}/go`,
          'x-org-id': orgId,
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      firstFailure ??= {
        ok: false,
        status: null,
        message: 'Нет доступа к opencode.ai (проверь сеть/прокси)',
      };
      continue;
    }

    const body = await res.text().catch(() => '');
    if (res.status === 401) {
      return {
        ok: false,
        status: 401,
        unauthorized: true,
        message: 'Сессия OpenCode истекла — войди снова',
      };
    }
    if (!res.ok) {
      firstFailure ??= {
        ok: false,
        status: res.status,
        message: `OpenCode Go usage request failed (${res.status})`,
      };
      continue;
    }

    const parsed = parseConsoleGoStatus(body);
    if (parsed.kind === 'ok') return { ok: true, usage: parsed.usage };
    if (parsed.kind === 'no-subscription') {
      noSubscription = true;
      continue;
    }
    firstFailure ??= { ok: false, status: res.status, message: parsed.message };
  }

  if (noSubscription) {
    return {
      ok: false,
      status: null,
      noSubscription: true,
      message: 'Нет подписки OpenCode Go — оформи её на opencode.ai',
    };
  }
  return (
    firstFailure ?? {
      ok: false,
      status: null,
      message: 'Не удалось прочитать квоту OpenCode Go',
    }
  );
}

function successResult(
  source: OpenCodeGoUsageSource,
  usage: UsageSnapshot,
  detail: string,
): OpenCodeGoUsageResult {
  return createResult({
    connected: true,
    source,
    fiveHourPercent: usage.fiveHourPercent,
    weeklyPercent: usage.weeklyPercent,
    monthlyPercent: usage.monthlyPercent,
    resetLabel: usage.resetLabel,
    detail,
  });
}

function failureResult(
  source: OpenCodeGoUsageSource | null,
  outcome: Extract<UsageFetchOutcome, { ok: false }>,
): OpenCodeGoUsageResult {
  if (outcome.noSubscription) {
    return createResult({
      connected: source !== null,
      source,
      detail: outcome.message,
    });
  }
  if (outcome.unauthorized) {
    return createResult({
      connected: source !== null,
      source,
      detail: source ? outcome.message : 'Нажми «Квота Go», чтобы видеть квоту OpenCode Go',
    });
  }
  return createResult({
    connected: source !== null,
    source,
    detail: outcome.message,
  });
}

async function resolveUsage(): Promise<OpenCodeGoUsageResult> {
  const local = readLocalCredential();
  const cookieHeader = await getConsoleCookieHeader();
  let localFailure: Extract<UsageFetchOutcome, { ok: false }> | null = null;

  if (local) {
    if (local.kind === 'oauth' && local.expiresAt !== null && local.expiresAt <= Date.now() + 30_000) {
      localFailure = {
        ok: false,
        status: 401,
        unauthorized: true,
        message: 'Токен OpenCode истёк — запусти opencode или войди в Console снова',
      };
    } else {
      const outcome = await fetchWithApiKey(local.token, local.orgId);
      if (outcome.ok) {
        const detail = local.email
          ? `OpenCode Go · ${local.email}`
          : local.source === 'env'
            ? 'OpenCode Go · OPENCODE_API_KEY'
            : 'OpenCode Go подключён';
        return successResult(local.source, outcome.usage, detail);
      }
      localFailure = outcome;
    }
  }

  if (cookieHeader) {
    const cookieOutcome = await fetchWithConsoleCookie(cookieHeader);
    if (cookieOutcome.ok) {
      return successResult('cookie', cookieOutcome.usage, 'OpenCode Go · Console');
    }
    if (local && localFailure) {
      return failureResult(local.source, localFailure);
    }
    if (cookieOutcome.unauthorized) {
      return createResult({ detail: 'Сессия OpenCode истекла — войди снова' });
    }
    return failureResult('cookie', cookieOutcome);
  }

  if (localFailure) return failureResult(local?.source ?? null, localFailure);

  return createResult({
    detail: 'Нажми «Квота Go», чтобы видеть квоту OpenCode Go',
  });
}

export async function fetchOpenCodeGoUsage(forceRefresh = false): Promise<OpenCodeGoUsageResult> {
  if (!forceRefresh && cachedResult && Date.now() - cachedResult.ts < CACHE_TTL_MS) {
    return cachedResult.data;
  }
  if (inFlight) return inFlight;

  inFlight = resolveUsage()
    .catch(() =>
      createResult({
        detail: 'Не удалось прочитать квоту OpenCode Go',
      }),
    )
    .then((data) => {
      cachedResult = { ts: Date.now(), data };
      return data;
    })
    .finally(() => {
      inFlight = null;
    });

  return inFlight;
}

export function openOpenCodeLoginWindow(
  parent: BrowserWindow | null,
): Promise<OpenCodeGoUsageResult> {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      width: 1020,
      height: 740,
      parent: parent ?? undefined,
      modal: false,
      title: 'OpenCode Console — войди и закрой окно',
      backgroundColor: '#111210',
      autoHideMenuBar: true,
      webPreferences: {
        partition: PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    void win.loadURL(LOGIN_URL).catch(() => {});

    win.on('closed', () => {
      cachedResult = null;
      void fetchOpenCodeGoUsage(true).then(resolve);
    });
  });
}

export async function disconnectOpenCode(): Promise<void> {
  cachedResult = null;
  const ses = session.fromPartition(PARTITION);
  await ses.clearStorageData();
}
