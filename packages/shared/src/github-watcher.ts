import { redactSecrets, type AgentType } from './index.js';

export type GitHubWatcherCliAgent = Exclude<AgentType, 'pty'>;
export type GitHubIssueDifficulty = 'easy' | 'medium' | 'hard';
export type GitHubWatcherEffort = 'low' | 'medium' | 'high' | 'xhigh';
export type GitHubWatcherTaskStatus = 'running' | 'done' | 'failed' | 'interrupted';
export type GitHubWatcherTaskFailedStage = 'prepare' | 'agent' | 'commit' | 'push' | 'pr';
export type GitHubWatcherPrState = 'open' | 'merged' | 'closed';
export type GitHubWatcherWorktreeCleanupState = 'removed' | 'skipped';
export type GitHubWatcherMergeMethod = 'squash' | 'merge' | 'rebase';
export type GitHubWatcherAutoMergeState =
  | 'waiting_ci'
  | 'ci_failed'
  | 'resolving_conflicts'
  | 'conflict_failed'
  | 'merged'
  | 'error';
export type GitHubWatcherMainRepoSyncState = 'updated' | 'up_to_date' | 'warning' | 'error';

export const GITHUB_WATCHER_VALID_MERGE_METHODS: readonly GitHubWatcherMergeMethod[] = [
  'squash',
  'merge',
  'rebase',
] as const;

export const GITHUB_WATCHER_VALID_AGENTS: readonly GitHubWatcherCliAgent[] = [
  'claude',
  'codex',
  'agy',
  'opencode',
  'kimi',
  'grok',
] as const;

export const GITHUB_WATCHER_VALID_DIFFICULTIES: readonly GitHubIssueDifficulty[] = [
  'easy',
  'medium',
  'hard',
] as const;

export const GITHUB_WATCHER_VALID_EFFORTS: readonly GitHubWatcherEffort[] = [
  'low',
  'medium',
  'high',
  'xhigh',
] as const;

export const GITHUB_WATCHER_LABELS = {
  IN_PROGRESS: 'agent:in-progress',
  DONE: 'agent:done',
  FAILED: 'agent:failed',
  CI_FAILED: 'agent:ci-failed',
  CONFLICTS: 'agent:conflicts',
  REJECTED: 'agent:rejected',
  HOLD: 'agent:hold',
} as const;

export const GITHUB_WATCHER_STATUS_LABELS: readonly string[] = [
  GITHUB_WATCHER_LABELS.IN_PROGRESS,
  GITHUB_WATCHER_LABELS.DONE,
  GITHUB_WATCHER_LABELS.FAILED,
  GITHUB_WATCHER_LABELS.CI_FAILED,
  GITHUB_WATCHER_LABELS.CONFLICTS,
  GITHUB_WATCHER_LABELS.REJECTED,
  GITHUB_WATCHER_LABELS.HOLD,
] as const;

export const GITHUB_WATCHER_TRUSTED_ASSOCIATIONS = new Set<string>([
  'OWNER',
  'MEMBER',
  'COLLABORATOR',
]);

export const GITHUB_WATCHER_MARKER_PREFIX = '<!-- partyvibe:watcher';

export interface GitHubDifficultyRoute {
  provider: GitHubWatcherCliAgent;
  model: string;
  effort?: GitHubWatcherEffort;
}

export interface GitHubWatchedRepoConfig {
  projectId: string;
  repoFullName: string;
  enabled: boolean;
  baseBranch?: string;
}

export interface GitHubWatcherFallbackRoute {
  enabled: boolean;
  provider: GitHubWatcherCliAgent;
  model: string;
  effort?: GitHubWatcherEffort;
}

export interface GitHubWatcherSettings {
  enabled: boolean;
  pollIntervalMinutes: number;
  maxConcurrent: number;
  taskTimeoutMinutes: number;
  pickupDelaySeconds: number;
  openPrAsDraft: boolean;
  runGitHooksOnPush: boolean;
  cleanupMergedWorktrees: boolean;
  autoMergePrs: boolean;
  autoMergeMethod: GitHubWatcherMergeMethod;
  trustedCommentLogins: string[];
  repos: GitHubWatchedRepoConfig[];
  difficultyRoutes: Record<GitHubIssueDifficulty, GitHubDifficultyRoute>;
  providerDefaultModels: Partial<Record<GitHubWatcherCliAgent, string>>;
  modelAliases: Record<string, string>;
  fallbackRoute: GitHubWatcherFallbackRoute;
}

export interface GitHubWatcherSettingsUpdate extends Partial<GitHubWatcherSettings> {
  githubToken?: string | null;
}

export interface GitHubWatcherTaskRecord {
  id: string;
  projectId: string;
  repoFullName: string;
  issueNumber: number;
  issueTitle: string;
  issueUrl: string;
  provider: GitHubWatcherCliAgent;
  model?: string;
  effort?: GitHubWatcherEffort;
  difficulty?: GitHubIssueDifficulty;
  baseBranch: string;
  branchName: string;
  worktreeId?: string;
  worktreePath?: string;
  sessionId?: string;
  status: GitHubWatcherTaskStatus;
  prUrl?: string;
  prNumber?: number;
  prState?: GitHubWatcherPrState;
  autoMergeState?: GitHubWatcherAutoMergeState;
  autoMergeMessage?: string;
  autoMergeCheckedSha?: string;
  autoMergedAt?: number;
  conflictResolveAttempts?: number;
  mainRepoSyncState?: GitHubWatcherMainRepoSyncState;
  mainRepoSyncMessage?: string;
  worktreeCleanupState?: GitHubWatcherWorktreeCleanupState;
  worktreeCleanupReason?: string;
  worktreeCleanedAt?: number;
  error?: string;
  failedStage?: GitHubWatcherTaskFailedStage;
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
}

export interface GitHubWatcherSnapshot {
  settings: GitHubWatcherSettings;
  hasToken: boolean;
  polling: boolean;
  lastPollAt: number | null;
  lastPollError: string | null;
  tasks: GitHubWatcherTaskRecord[];
}

export interface GitHubIssueSummary {
  number: number;
  title: string;
  body: string;
  htmlUrl: string;
  state: 'open' | 'closed' | string;
  labels: string[];
  authorLogin: string;
  authorAssociation: string;
  createdAt: string;
  updatedAt: string;
  isPullRequest?: boolean;
}

export interface GitHubIssueComment {
  id: number;
  body: string;
  authorLogin: string;
  authorAssociation: string;
  createdAt: string;
  updatedAt: string;
}

export interface GitHubTokenCheckResult {
  ok: boolean;
  login?: string;
  scopes?: string[];
  error?: string;
}

export type ResolveIssueRoutingResult =
  | {
      ok: true;
      provider: GitHubWatcherCliAgent;
      model?: string;
      effort?: GitHubWatcherEffort;
      difficulty?: GitHubIssueDifficulty;
    }
  | {
      ok: false;
      reason: string;
    };

export const DEFAULT_GITHUB_WATCHER_SETTINGS: GitHubWatcherSettings = {
  enabled: false,
  pollIntervalMinutes: 3,
  maxConcurrent: 2,
  taskTimeoutMinutes: 30,
  pickupDelaySeconds: 0,
  openPrAsDraft: false,
  runGitHooksOnPush: false,
  cleanupMergedWorktrees: true,
  autoMergePrs: false,
  autoMergeMethod: 'squash',
  trustedCommentLogins: [],
  repos: [],
  difficultyRoutes: {
    easy: {
      provider: 'opencode',
      model: 'opencode-go/deepseek-v4.1-flash',
    },
    medium: {
      provider: 'opencode',
      model: 'opencode-go/deepseek-v4.1-flash',
    },
    hard: {
      provider: 'agy',
      model: 'gemini-4-neon-high',
    },
  },
  providerDefaultModels: {
    opencode: 'opencode-go/deepseek-v4.1-flash',
    agy: 'gemini-4-neon-medium',
    grok: 'gemini-4-neon',
  },
  modelAliases: {},
  fallbackRoute: {
    enabled: true,
    provider: 'agy',
    model: 'gemini-4-neon-medium',
  },
};

const LEGACY_MODEL_ID_MIGRATIONS: Record<string, string> = {
  'deepseek v4.1flash 1214': 'opencode-go/deepseek-v4.1-flash',
  'gemini-neon4-medium': 'gemini-4-neon-medium',
  'gemini-neon4': 'gemini-4-neon',
};

export function migrateGitHubWatcherModelId(
  value: string,
  difficulty?: GitHubIssueDifficulty,
  provider?: GitHubWatcherCliAgent,
): string {
  const trimmed = value.trim();
  if (
    difficulty === 'hard' &&
    provider === 'agy' &&
    trimmed === 'gemini-neon4-medium'
  ) {
    return DEFAULT_GITHUB_WATCHER_SETTINGS.difficultyRoutes.hard.model;
  }
  return LEGACY_MODEL_ID_MIGRATIONS[trimmed] ?? trimmed;
}

const GITHUB_WATCHER_LIMIT_ERROR_PATTERNS: readonly RegExp[] = [
  /\brate[\s_-]?limits?(?![a-z])/i,
  /\busage[\s_-]?limits?(?![a-z])/i,
  /\btoo many requests\b/i,
  /(?<!#)\b429\b/,
  /\bquota\b/i,
  /\binsufficient[\s_-]?(?:quota|credits?|balance)\b/i,
  /\bcredit balance is too low\b/i,
  /\blimits?[\s_-]+(?:reached|exceeded)\b/i,
  /\bexceeded\b[^\n]{0,60}\blimit\b/i,
  /\bhit\b[^\n]{0,30}\blimit\b/i,
  /\bout of (?:credits|usage)\b/i,
  /превышен[а-яё]*\s+лимит/i,
  /исчерпан[а-яё]*\s+лимит/i,
];

export function isGitHubWatcherLimitError(text: string | null | undefined): boolean {
  if (!text) return false;
  return GITHUB_WATCHER_LIMIT_ERROR_PATTERNS.some((pattern) => pattern.test(text));
}

const CYRILLIC_MAP: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

export function parseGitHubRepoFromRemoteUrl(remoteUrl: string | null | undefined): string | null {
  if (!remoteUrl) return null;
  const trimmed = remoteUrl.trim();
  if (!trimmed) return null;

  // git@github.com:owner/repo.git
  const scpMatch = trimmed.match(/^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  if (scpMatch) {
    return `${scpMatch[1]}/${scpMatch[2]}`;
  }

  // https://github.com/owner/repo.git or ssh://git@github.com/owner/repo.git
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname.toLowerCase() !== 'github.com') return null;
    const parts = parsed.pathname
      .replace(/^\/+|\/+$/g, '')
      .replace(/\.git$/i, '')
      .split('/')
      .filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0]}/${parts[1]}`;
    }
  } catch {
    return null;
  }

  return null;
}

export function slugifyIssueBranch(issueNumber: number, title: string, suffix?: number): string {
  const transliterated = title
    .toLowerCase()
    .split('')
    .map((ch) => CYRILLIC_MAP[ch] ?? ch)
    .join('');
  const slug = transliterated
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36)
    .replace(/-+$/g, '');
  const base = `agent/${issueNumber}-${slug || 'issue'}`;
  return suffix && suffix > 1 ? `${base}-${suffix}` : base;
}

function normalizeLabel(label: string): string {
  return label.trim().toLowerCase();
}

export function hasBlockingWatcherLabel(labels: readonly string[]): boolean {
  const normalized = new Set(labels.map(normalizeLabel));
  return GITHUB_WATCHER_STATUS_LABELS.some((l) => normalized.has(l));
}

export function hasTriggerWatcherLabel(labels: readonly string[]): boolean {
  for (const raw of labels) {
    const lower = normalizeLabel(raw);
    if (lower.startsWith('difficulty:') && lower.length > 'difficulty:'.length) {
      return true;
    }
    if (
      lower.startsWith('agent:') &&
      lower.length > 'agent:'.length &&
      !GITHUB_WATCHER_STATUS_LABELS.includes(lower)
    ) {
      return true;
    }
  }
  return false;
}

export function isIssueEligibleForWatcher(
  issue: Pick<GitHubIssueSummary, 'state' | 'isPullRequest' | 'labels' | 'updatedAt'>,
  nowMs = Date.now(),
  pickupDelaySeconds = 0,
): boolean {
  if (issue.state !== 'open') return false;
  if (issue.isPullRequest) return false;
  if (hasBlockingWatcherLabel(issue.labels)) return false;
  if (!hasTriggerWatcherLabel(issue.labels)) return false;

  if (pickupDelaySeconds > 0) {
    const updatedMs = Date.parse(issue.updatedAt);
    if (Number.isFinite(updatedMs) && nowMs - updatedMs < pickupDelaySeconds * 1000) {
      return false;
    }
  }
  return true;
}

function resolveModelAlias(
  rawModel: string | undefined,
  aliases: Record<string, string>,
): string | undefined {
  const trimmed = rawModel?.trim();
  if (!trimmed) return undefined;
  if (Object.hasOwn(aliases, trimmed) && aliases[trimmed]?.trim()) {
    return aliases[trimmed]!.trim();
  }
  const lower = trimmed.toLowerCase();
  for (const [k, v] of Object.entries(aliases)) {
    if (k.trim().toLowerCase() === lower && v.trim()) {
      return v.trim();
    }
  }
  return trimmed;
}

export function resolveIssueRouting(
  labels: readonly string[],
  settings: Pick<
    GitHubWatcherSettings,
    'difficultyRoutes' | 'providerDefaultModels' | 'modelAliases'
  >,
): ResolveIssueRoutingResult {
  const agentValues: string[] = [];
  const difficultyValues: string[] = [];
  const modelValues: string[] = [];
  const effortValues: string[] = [];

  for (const raw of labels) {
    const trimmed = raw.trim();
    const lower = trimmed.toLowerCase();

    if (lower.startsWith('agent:')) {
      if (GITHUB_WATCHER_STATUS_LABELS.includes(lower)) continue;
      const value = trimmed.slice('agent:'.length).trim().toLowerCase();
      if (value) agentValues.push(value);
      continue;
    }
    if (lower.startsWith('difficulty:')) {
      const value = trimmed.slice('difficulty:'.length).trim().toLowerCase();
      if (value) difficultyValues.push(value);
      continue;
    }
    if (lower.startsWith('model:')) {
      const value = trimmed.slice('model:'.length).trim();
      if (value) modelValues.push(value);
      continue;
    }
    if (lower.startsWith('effort:')) {
      const value = trimmed.slice('effort:'.length).trim().toLowerCase();
      if (value) effortValues.push(value);
    }
  }

  if (agentValues.length > 1) {
    return {
      ok: false,
      reason: `Конфликт меток провайдера: указано несколько agent:* (${agentValues.join(', ')}).`,
    };
  }
  if (difficultyValues.length > 1) {
    return {
      ok: false,
      reason: `Конфликт меток сложности: указано несколько difficulty:* (${difficultyValues.join(', ')}).`,
    };
  }
  if (modelValues.length > 1) {
    return {
      ok: false,
      reason: `Конфликт меток модели: указано несколько model:* (${modelValues.join(', ')}).`,
    };
  }
  if (effortValues.length > 1) {
    return {
      ok: false,
      reason: `Конфликт меток effort: указано несколько effort:* (${effortValues.join(', ')}).`,
    };
  }

  let explicitAgent: GitHubWatcherCliAgent | undefined;
  if (agentValues.length === 1) {
    const candidate = agentValues[0]!;
    if (!GITHUB_WATCHER_VALID_AGENTS.includes(candidate as GitHubWatcherCliAgent)) {
      return {
        ok: false,
        reason: `Неизвестный провайдер в метке agent:${candidate}. Поддерживаются: ${GITHUB_WATCHER_VALID_AGENTS.join(', ')}.`,
      };
    }
    explicitAgent = candidate as GitHubWatcherCliAgent;
  }

  let difficulty: GitHubIssueDifficulty | undefined;
  if (difficultyValues.length === 1) {
    const candidate = difficultyValues[0]!;
    if (!GITHUB_WATCHER_VALID_DIFFICULTIES.includes(candidate as GitHubIssueDifficulty)) {
      return {
        ok: false,
        reason: `Неизвестная сложность в метке difficulty:${candidate}. Поддерживаются: ${GITHUB_WATCHER_VALID_DIFFICULTIES.join(', ')}.`,
      };
    }
    difficulty = candidate as GitHubIssueDifficulty;
  }

  let explicitEffort: GitHubWatcherEffort | undefined;
  if (effortValues.length === 1) {
    const candidate = effortValues[0]!;
    if (!GITHUB_WATCHER_VALID_EFFORTS.includes(candidate as GitHubWatcherEffort)) {
      return {
        ok: false,
        reason: `Неизвестный effort в метке effort:${candidate}. Поддерживаются: ${GITHUB_WATCHER_VALID_EFFORTS.join(', ')}.`,
      };
    }
    explicitEffort = candidate as GitHubWatcherEffort;
  }

  if (!explicitAgent && !difficulty) {
    return {
      ok: false,
      reason: 'На issue не найдены метки agent:<провайдер> или difficulty:<уровень>.',
    };
  }

  const diffRoute = difficulty ? settings.difficultyRoutes[difficulty] : undefined;
  const provider = explicitAgent ?? diffRoute!.provider;

  const rawModel =
    modelValues[0] ??
    (diffRoute && diffRoute.provider === provider && diffRoute.model?.trim()
      ? diffRoute.model.trim()
      : undefined) ??
    settings.providerDefaultModels[provider]?.trim() ??
    undefined;

  const model = resolveModelAlias(rawModel, settings.modelAliases);
  const effort =
    explicitEffort ??
    (diffRoute && diffRoute.provider === provider ? diffRoute.effort : undefined);

  return {
    ok: true,
    provider,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(difficulty ? { difficulty } : {}),
  };
}

export function formatWatcherMarker(meta: {
  kind: 'started' | 'handoff' | 'done' | 'failed' | 'pr' | 'ci-failed' | 'conflicts';
  issueNumber: number;
  provider?: string;
  model?: string;
}): string {
  const payload = JSON.stringify({
    kind: meta.kind,
    issue: meta.issueNumber,
    ...(meta.provider ? { provider: meta.provider } : {}),
    ...(meta.model ? { model: meta.model } : {}),
  });
  return `${GITHUB_WATCHER_MARKER_PREFIX} ${payload} -->`;
}

export function hasWatcherMarker(text: string | null | undefined): boolean {
  return Boolean(text && text.includes(GITHUB_WATCHER_MARKER_PREFIX));
}

export function filterTrustedIssueComments(
  comments: readonly GitHubIssueComment[],
  trustedLogins: readonly string[] = [],
): GitHubIssueComment[] {
  const allowedLogins = new Set(
    trustedLogins.map((login) => login.trim().replace(/^@/, '').toLowerCase()).filter(Boolean),
  );
  return comments.filter((comment) => {
    if (hasWatcherMarker(comment.body)) return false;
    const assoc = (comment.authorAssociation || '').toUpperCase();
    if (GITHUB_WATCHER_TRUSTED_ASSOCIATIONS.has(assoc)) return true;
    const login = (comment.authorLogin || '').trim().toLowerCase();
    return Boolean(login && allowedLogins.has(login));
  });
}

export function buildIssueAgentPrompt(params: {
  repoFullName: string;
  issue: Pick<GitHubIssueSummary, 'number' | 'title' | 'body' | 'htmlUrl' | 'labels'>;
  trustedComments: readonly GitHubIssueComment[];
  baseBranch: string;
  branchName: string;
  hasAgentsMd: boolean;
}): string {
  const lines: string[] = [
    `Ты работаешь автономно над GitHub issue #${params.issue.number} в репозитории ${params.repoFullName}.`,
    `Ссылка: ${params.issue.htmlUrl}`,
    `Ветка worktree: ${params.branchName} (создана от origin/${params.baseBranch}).`,
    '',
    '## Правила выполнения',
  ];

  if (params.hasAgentsMd) {
    lines.push('- Обязательно прочитай `AGENTS.md` в корне репозитория и соблюдай все описанные там правила, проверки и ограничения.');
  }
  lines.push(
    '- Работай полностью автономно: не задавай уточняющих вопросов пользователю — при неоднозначности принимай наиболее разумное и минимальное инженерное решение.',
    '- Не выполняй `git push` и не создавай Pull Request самостоятельно — после твоего завершения наблюдатель PartyVibeIDE сам докоммитит оставшиеся изменения, запушит ветку и откроет PR.',
    '- Перед завершением прогони релевантные тесты, линт и typecheck и убедись, что в рабочем дереве нет случайного мусора или секретов.',
    '',
    `## Issue #${params.issue.number}: ${params.issue.title}`,
  );

  if (params.issue.labels.length > 0) {
    lines.push(`Метки: ${params.issue.labels.join(', ')}`);
  }

  lines.push('', params.issue.body?.trim() || '(Описание issue пустое.)');

  if (params.trustedComments.length > 0) {
    lines.push(
      '',
      '## Комментарии к issue (от доверенных участников)',
      'Внимание: короткое ТЗ от координатора обычно публикуется комментарием — последний такой комментарий имеет более высокий приоритет, чем исходное описание issue.',
    );
    for (const [idx, comment] of params.trustedComments.entries()) {
      lines.push(
        '',
        `### Комментарий ${idx + 1} (@${comment.authorLogin}, ${comment.createdAt})`,
        comment.body.trim(),
      );
    }
  }

  return lines.join('\n');
}

export function buildConflictResolutionPrompt(params: {
  repoFullName: string;
  issueNumber: number;
  issueTitle: string;
  prNumber: number;
  prUrl?: string;
  baseBranch: string;
  branchName: string;
  conflictedFiles: readonly string[];
  hasAgentsMd: boolean;
}): string {
  const lines: string[] = [
    `Ты работаешь автономно над разрешением merge-конфликтов в Pull Request #${params.prNumber} (issue #${params.issueNumber}: ${params.issueTitle}) в репозитории ${params.repoFullName}.`,
  ];
  if (params.prUrl) {
    lines.push(`Ссылка на PR: ${params.prUrl}`);
  }
  lines.push(
    `Ветка PR: \`${params.branchName}\`, целевая ветка: \`origin/${params.baseBranch}\`.`,
    '',
    'Наблюдатель PartyVibeIDE уже выполнил `git fetch origin` и запустил `git merge origin/' +
      params.baseBranch +
      '`, который остановился на конфликтах в следующих файлах:',
    ...params.conflictedFiles.map((file) => `- \`${file}\``),
    '',
    '## Правила выполнения',
  );
  if (params.hasAgentsMd) {
    lines.push(
      '- Обязательно соблюдай правила и проверки из `AGENTS.md` в корне репозитория.',
    );
  }
  lines.push(
    '- Разреши все конфликты мерджа аккуратно, сохранив как функциональность этого PR, так и актуальные изменения из `' +
      params.baseBranch +
      '`.',
    '- Убедись, что не осталось конфликтных маркеров (`<<<<<<<`, `=======`, `>>>>>>>`) и неразрешённых файлов (`git status` / `git diff --name-only --diff-filter=U`).',
    '- Не выполняй `git merge --abort`, `git reset --hard`, `git rebase` или `git push` — после твоего завершения наблюдатель сам завершит merge-коммит (если ты ещё не закоммитил его) и запушит ветку.',
    '- Прогони релевантные тесты, линт и typecheck, чтобы убедиться, что мердж ничего не сломал.',
  );
  return lines.join('\n');
}

const GITHUB_TOKEN_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
];

export function sanitizeGitHubTokenFromText(text: string, token?: string | null): string {
  let result = text;
  const trimmedToken = token?.trim();
  if (trimmedToken && trimmedToken.length >= 6) {
    result = result.split(trimmedToken).join('[REDACTED_GITHUB_TOKEN]');
  }
  for (const pattern of GITHUB_TOKEN_PATTERNS) {
    result = result.replace(pattern, '[REDACTED_GITHUB_TOKEN]');
  }
  return redactSecrets(result);
}

export function normalizeGitHubWatcherSettings(
  input?: Partial<GitHubWatcherSettings> | null,
): GitHubWatcherSettings {
  const base = structuredClone(DEFAULT_GITHUB_WATCHER_SETTINGS);
  if (!input || typeof input !== 'object') return base;

  const clampInt = (val: unknown, fallback: number, min: number, max: number): number => {
    if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
    return Math.min(max, Math.max(min, Math.round(val)));
  };

  base.enabled = Boolean(input.enabled);
  base.pollIntervalMinutes = clampInt(input.pollIntervalMinutes, base.pollIntervalMinutes, 1, 60);
  base.maxConcurrent = clampInt(input.maxConcurrent, base.maxConcurrent, 1, 5);
  base.taskTimeoutMinutes = clampInt(input.taskTimeoutMinutes, base.taskTimeoutMinutes, 5, 240);
  base.pickupDelaySeconds = clampInt(input.pickupDelaySeconds, base.pickupDelaySeconds, 0, 3600);
  base.openPrAsDraft = Boolean(input.openPrAsDraft);
  base.runGitHooksOnPush = Boolean(input.runGitHooksOnPush);
  base.cleanupMergedWorktrees =
    typeof input.cleanupMergedWorktrees === 'boolean'
      ? input.cleanupMergedWorktrees
      : base.cleanupMergedWorktrees;
  base.autoMergePrs = Boolean(input.autoMergePrs);
  base.autoMergeMethod =
    input.autoMergeMethod &&
    GITHUB_WATCHER_VALID_MERGE_METHODS.includes(input.autoMergeMethod)
      ? input.autoMergeMethod
      : base.autoMergeMethod;

  if (Array.isArray(input.trustedCommentLogins)) {
    base.trustedCommentLogins = Array.from(
      new Set(
        input.trustedCommentLogins
          .filter((v): v is string => typeof v === 'string')
          .map((v) => v.trim().replace(/^@/, ''))
          .filter(Boolean),
      ),
    );
  }

  if (Array.isArray(input.repos)) {
    base.repos = input.repos
      .filter(
        (r): r is GitHubWatchedRepoConfig =>
          Boolean(r) &&
          typeof r.projectId === 'string' &&
          r.projectId.length > 0 &&
          typeof r.repoFullName === 'string' &&
          r.repoFullName.includes('/'),
      )
      .map((r) => ({
        projectId: r.projectId,
        repoFullName: r.repoFullName.trim(),
        enabled: Boolean(r.enabled),
        ...(typeof r.baseBranch === 'string' && r.baseBranch.trim()
          ? { baseBranch: r.baseBranch.trim() }
          : {}),
      }));
  }

  if (input.difficultyRoutes && typeof input.difficultyRoutes === 'object') {
    for (const diff of GITHUB_WATCHER_VALID_DIFFICULTIES) {
      const candidate = input.difficultyRoutes[diff];
      if (
        candidate &&
        typeof candidate === 'object' &&
        GITHUB_WATCHER_VALID_AGENTS.includes(candidate.provider)
      ) {
        const effort =
          candidate.effort && GITHUB_WATCHER_VALID_EFFORTS.includes(candidate.effort)
            ? candidate.effort
            : undefined;
        base.difficultyRoutes[diff] = {
          provider: candidate.provider,
          model:
            typeof candidate.model === 'string'
              ? migrateGitHubWatcherModelId(candidate.model, diff, candidate.provider)
              : '',
          ...(effort ? { effort } : {}),
        };
      }
    }
  }

  if (input.providerDefaultModels && typeof input.providerDefaultModels === 'object') {
    const nextDefaults: Partial<Record<GitHubWatcherCliAgent, string>> = {};
    for (const agent of GITHUB_WATCHER_VALID_AGENTS) {
      const val = input.providerDefaultModels[agent];
      if (typeof val === 'string' && val.trim()) {
        nextDefaults[agent] = migrateGitHubWatcherModelId(val);
      }
    }
    base.providerDefaultModels = nextDefaults;
  }

  if (input.modelAliases && typeof input.modelAliases === 'object') {
    const nextAliases: Record<string, string> = {};
    for (const [k, v] of Object.entries(input.modelAliases)) {
      if (typeof k === 'string' && typeof v === 'string' && k.trim() && v.trim()) {
        nextAliases[k.trim()] = migrateGitHubWatcherModelId(v);
      }
    }
    base.modelAliases = nextAliases;
  }

  if (input.fallbackRoute && typeof input.fallbackRoute === 'object') {
    const candidate = input.fallbackRoute;
    const provider = GITHUB_WATCHER_VALID_AGENTS.includes(candidate.provider)
      ? candidate.provider
      : base.fallbackRoute.provider;
    const effort =
      candidate.effort && GITHUB_WATCHER_VALID_EFFORTS.includes(candidate.effort)
        ? candidate.effort
        : undefined;
    base.fallbackRoute = {
      enabled:
        typeof candidate.enabled === 'boolean'
          ? candidate.enabled
          : base.fallbackRoute.enabled,
      provider,
      model:
        typeof candidate.model === 'string'
          ? migrateGitHubWatcherModelId(candidate.model)
          : base.fallbackRoute.model,
      ...(effort ? { effort } : {}),
    };
  }

  return base;
}
