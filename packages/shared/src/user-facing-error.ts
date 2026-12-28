import { redactAssignments } from './stream-redaction.js';

export interface FormatUserErrorOptions {
  /** Phrase after "Не удалось", e.g. "удалить worktree". */
  action?: string;
  /** Optional context id for special wording, e.g. "worktree-remove" or "git-commit". */
  context?: string;
  /** Human subject for launch errors, e.g. "OpenCode" or "агент". */
  subject?: string;
  /** Exact fallback when the error is not recognized. */
  fallback?: string;
}

export interface SerializedErrorForLog {
  name?: string;
  message: string;
  code?: string;
  stack?: string;
  details?: string[];
  cause?: SerializedErrorForLog;
}

export interface RendererErrorReport {
  context?: string;
  error: SerializedErrorForLog;
}

const MAX_USER_MESSAGE_LENGTH = 400;
const MAX_LOG_STRING_LENGTH = 12_000;
const MAX_CAUSE_DEPTH = 4;

const ERROR_CODES = [
  'EACCES',
  'EPERM',
  'ENOENT',
  'EBUSY',
  'EEXIST',
  'ENOTEMPTY',
  'ENOSPC',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EISDIR',
  'ENOTDIR',
  'EMFILE',
  'EINVAL',
  'EIO',
].join('|');

const TECHNICAL_MARKERS: RegExp[] = [
  /Error invoking remote method/i,
  /Error occurred in handler/i,
  new RegExp(`\\b(?:${ERROR_CODES})\\b`),
  /\bERR_[A-Z0-9_]+\b/,
  /\b0x[0-9a-f]{2,}\b/i,
  /\b[A-Za-z]:[\\/]/,
  /\\\\[A-Za-z0-9._-]+\\/,
  /(?:^|[\s'"`(])\/(?:Users|home|tmp|var|usr|opt|etc|mnt|root|private|Volumes|Library|Applications)\//i,
  /(?:^|[\s'"`(])\/(?:[A-Za-z0-9._-]+\/){2,}[A-Za-z0-9._-]*/,
  /\b(?:rmdir|unlink|mkdir|spawn|execFile|readFileSync|writeFileSync|rmSync)\b/i,
  /\b(?:TypeError|ReferenceError|SyntaxError|RangeError|EvalError|URIError|DOMException)\b/,
  /\b(?:fatal|error):/i,
  /\b(?:stack|traceback|stacktrace)\b/i,
  /(?:^|\n)\s+at\s+[^\n]+(?::\d+:\d+)?/m,
  /\.(?:js|ts|mjs|cjs|jsx|tsx):\d+:\d+/i,
  /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/,
  /https?:\/\//i,
  /\b(?:syntax error|unexpected token|cannot read propert|is not a function|cannot find module|module not found|exit(?:ed)? with code|exit code|segmentation fault)\b/i,
];

const PERMISSION_PATTERN =
  /\b(?:EACCES|EPERM)\b|permission denied|permissions? denied|access denied|operation not permitted/i;
const BUSY_PATTERN =
  /\bEBUSY\b|resource busy|device or resource busy|or locked|\b(?:file|folder|directory|resource) (?:is )?(?:busy|locked)\b|being used by another process|используется другим процессом/i;
const DIRTY_WORKTREE_PATTERN =
  /modified or untracked|contains modified|has local modifications|uncommitted changes|use --force|несохранённ|неотслеживаем/i;
const DISK_PATTERN =
  /\bENOSPC\b|no space left|not enough (?:disk )?space|disk full|недостаточно места/i;
const COMMAND_NOT_FOUND_PATTERN =
  /command not found|is not recognized as an internal or external command|spawn\s+.+\s+ENOENT|executable file not found|не найден исполняемый файл/i;
const OPENCODE_SERVICE_PATTERN =
  /(?:opencode[^\n]{0,80}(?:service|сервис))|(?:(?:service|сервис)[^\n]{0,80}opencode)|opencode\s+serve/i;
const OPENCODE_V1_CONFIG_PATTERN =
  /V2 permissions are not supported|agents\.[\w.-]+\.permissions|run opencode2/i;

export const OPENCODE_V2_REQUIRED_MESSAGE =
  'Не удалось запустить OpenCode: нужен OpenCode v2. Установи v2 или укажи путь в ~/.partyvibe/agents.local.json.';
const NETWORK_PATTERN =
  new RegExp(
    `\\b(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE|EHOSTUNREACH|ENETUNREACH)\\b|fetch failed|failed to fetch|network ?error|networkerror|getaddrinfo|socket hang up|timed out|timeout|нет соединения|сервер недоступен|не удалось связаться|ошибка сети`,
    'i',
  );
const AUTH_PATTERN =
  /\b(?:401|403)\b|unauthorized|forbidden|invalid token|token (?:expired|invalid)|session expired|not authenticated|требуется авторизация|не авторизован|сессия истекла/i;
const GIT_CONFLICT_PATTERN =
  /CONFLICT\s*\(|merge conflict|automatic merge failed|fix conflicts|you have unmerged paths|конфликт[^\n]{0,40}ветк/i;
const GIT_NOT_REPO_PATTERN = /not a git repository/i;
const GIT_NO_CHANGES_PATTERN =
  /nothing to commit|no changes added to commit|nothing added to commit|нет изменений для коммита|нет проиндексированных изменений/i;
const GIT_REJECTED_PATTERN =
  /non-fast-forward|\[rejected\]|failed to push|updates were rejected|remote contains work|удал[её]нная ветка ушла вперёд/i;
const GIT_GENERIC_PATTERN =
  /\b(?:git|rebase|cherry-pick|pathspec|unknown revision|bad revision|not a valid object name)\b|fatal:/i;
const NOT_FOUND_PATTERN =
  /\bENOENT\b|no such file or directory|does not exist|(?:file|folder|directory|path|command|project|worktree|agent)\s+not found|not found\b|не найден|не найдена|не найдено/i;
const NOT_EMPTY_PATTERN =
  /\bENOTEMPTY\b|directory not empty|not empty|папка не пуста|каталог не пуст/i;
const ALREADY_EXISTS_PATTERN =
  /\bEEXIST\b|already exists|уже существует|file exists/i;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function redactForLog(text: string): string {
  return clip(redactAssignments(text), MAX_LOG_STRING_LENGTH);
}

function stripIpcWrapper(message: string): string {
  let text = message.trim();
  for (let i = 0; i < 4; i++) {
    const next = text
      .replace(/^Error invoking remote method '[^']+':\s*/i, '')
      .replace(/^Error invoking remote method "[^"]+":\s*/i, '')
      .replace(/^Error occurred in handler for '[^']+':\s*/i, '')
      .replace(/^Error occurred in handler for "[^"]+":\s*/i, '')
      .replace(/^(?:Uncaught\s+)?(?:Error|TypeError|ReferenceError|SyntaxError|RangeError|EvalError|URIError):\s*/i, '');
    if (next === text) break;
    text = next.trim();
  }
  return text
    .replace(/\r?\n\s+at\s+[\s\S]*$/m, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function collectErrorParts(
  error: unknown,
  depth = 0,
  seen = new Set<unknown>(),
): { messages: string[]; markers: string[] } {
  const messages: string[] = [];
  const markers: string[] = [];
  if (depth > MAX_CAUSE_DEPTH || error == null) return { messages, markers };
  if (typeof error === 'string') {
    messages.push(error);
    return { messages, markers };
  }
  if (typeof error !== 'object') {
    messages.push(String(error));
    return { messages, markers };
  }
  if (seen.has(error)) return { messages, markers };
  seen.add(error);

  const record = error as Record<string, unknown>;
  if (typeof record.message === 'string' && record.message.trim()) {
    messages.push(record.message);
  } else if (error instanceof Error && error.message.trim()) {
    messages.push(error.message);
  }
  for (const key of ['name', 'code', 'errno', 'syscall', 'status', 'statusCode', 'path']) {
    const value = record[key];
    if (typeof value === 'string' || typeof value === 'number') {
      markers.push(String(value));
    }
  }
  if (record.cause !== undefined) {
    const nested = collectErrorParts(record.cause, depth + 1, seen);
    messages.push(...nested.messages);
    markers.push(...nested.markers);
  }
  return { messages, markers };
}

function cleanMessageForDisplay(text: string): string {
  return clip(stripIpcWrapper(text).replace(/\s+/g, ' ').trim(), MAX_USER_MESSAGE_LENGTH);
}

function isCleanHumanMessage(text: string): boolean {
  if (!text || !/[А-Яа-яЁё]/.test(text)) return false;
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) return false;
  return !TECHNICAL_MARKERS.some((pattern) => pattern.test(text));
}

function actionPhrase(action?: string): string {
  const cleaned = action?.trim().replace(/[.!]+$/, '');
  return cleaned || 'выполнить действие';
}

function failure(action: string | undefined, reason: string): string {
  return `Не удалось ${actionPhrase(action)}: ${reason}`;
}

function agentSubject(options: FormatUserErrorOptions, combined: string): string {
  if (options.subject?.trim()) return options.subject.trim();
  if (/opencode/i.test(combined)) return 'OpenCode';
  if (/claude/i.test(combined)) return 'Claude Code';
  if (/codex/i.test(combined)) return 'Codex CLI';
  if (/antigravity|\bagy\b/i.test(combined)) return 'Antigravity CLI';
  return 'агент';
}

/**
 * Converts any thrown value into a short Russian message safe for display in the UI.
 * Technical details (codes, paths, stacks, IPC wrappers) never appear in the result.
 */
export function formatUserError(error: unknown, options: FormatUserErrorOptions = {}): string {
  const { messages, markers } = collectErrorParts(error);
  const rawMessage = messages.join(' | ');
  const combined = [rawMessage, ...markers].filter(Boolean).join('\n');
  const cleaned = cleanMessageForDisplay(rawMessage);

  if (isCleanHumanMessage(cleaned)) return cleaned;

  const action = options.action;
  const context = options.context;

  if (context === 'worktree-remove' && DIRTY_WORKTREE_PATTERN.test(combined)) {
    return 'Не удалось удалить worktree: в нём есть несохранённые или неотслеживаемые изменения.';
  }
  if (BUSY_PATTERN.test(combined)) {
    if (context === 'worktree-remove') {
      return 'Не удалось удалить worktree: папка используется другим процессом. Закрой агент и терминалы в этом worktree и попробуй ещё раз.';
    }
    return failure(action, 'файл или папка используется другим процессом. Закрой программу, которая его использует, и попробуй ещё раз.');
  }
  if (PERMISSION_PATTERN.test(combined)) {
    return failure(action, 'нет доступа к файлам или папке. Проверь права доступа.');
  }
  if (DISK_PATTERN.test(combined)) {
    return failure(action, 'недостаточно места на диске. Освободи место и попробуй ещё раз.');
  }
  if (COMMAND_NOT_FOUND_PATTERN.test(combined)) {
    const subject = agentSubject(options, combined);
    return `Не удалось запустить ${subject}: он не установлен или не найден. Проверь установку и PATH.`;
  }
  if (OPENCODE_SERVICE_PATTERN.test(combined)) {
    return 'Не удалось запустить OpenCode: сервис не отвечает. Проверь установку и попробуй ещё раз.';
  }
  if (OPENCODE_V1_CONFIG_PATTERN.test(combined)) {
    return OPENCODE_V2_REQUIRED_MESSAGE;
  }
  if (NETWORK_PATTERN.test(combined)) {
    return failure(action, 'не удалось связаться с сервером. Проверь подключение к сети и попробуй ещё раз.');
  }
  if (AUTH_PATTERN.test(combined)) {
    return failure(action, 'сессия истекла или недостаточно прав. Войди заново и попробуй ещё раз.');
  }
  if (GIT_CONFLICT_PATTERN.test(combined)) {
    return 'Не удалось выполнить операцию Git: в ветке есть конфликт. Разреши конфликт и попробуй ещё раз.';
  }
  if (GIT_NOT_REPO_PATTERN.test(combined)) {
    return 'Не удалось выполнить операцию Git: папка не является Git-репозиторием.';
  }
  if (GIT_NO_CHANGES_PATTERN.test(combined)) {
    const isCommit = context === 'git-commit' || /коммит/i.test(action ?? '');
    return isCommit
      ? 'Не удалось создать коммит: нет изменений для коммита.'
      : 'Не удалось выполнить операцию Git: нет изменений для коммита.';
  }
  if (GIT_REJECTED_PATTERN.test(combined)) {
    return 'Не удалось выполнить операцию Git: удалённая ветка ушла вперёд. Обнови ветку и попробуй ещё раз.';
  }
  const isGitContext = context === 'git-commit' || /git|коммит/i.test(action ?? '');
  if (GIT_GENERIC_PATTERN.test(combined) || (isGitContext && /\b(?:error:|failed|could not|cannot)\b/i.test(combined))) {
    return 'Не удалось выполнить операцию Git: проверь состояние репозитория и попробуй ещё раз.';
  }
  if (NOT_EMPTY_PATTERN.test(combined)) {
    return failure(action, 'папка не пуста. Удали лишние файлы или выбери другое имя.');
  }
  if (ALREADY_EXISTS_PATTERN.test(combined)) {
    return failure(action, 'объект уже существует. Выбери другое имя.');
  }
  if (NOT_FOUND_PATTERN.test(combined)) {
    return failure(action, 'нужный файл или папка не найдены. Возможно, они уже удалены или перемещены.');
  }

  if (options.fallback) return options.fallback;
  return action
    ? `Не удалось ${actionPhrase(action)}. Попробуй ещё раз.`
    : 'Не удалось выполнить действие. Попробуй ещё раз.';
}

export function serializeErrorForLog(
  error: unknown,
  depth = 0,
  seen = new Set<unknown>(),
): SerializedErrorForLog {
  if (depth > MAX_CAUSE_DEPTH) return { message: '[truncated]' };
  if (typeof error === 'string') return { message: redactForLog(error) };
  if (error == null) return { message: String(error) };
  if (typeof error !== 'object') return { message: redactForLog(String(error)) };
  if (seen.has(error)) return { message: '[circular]' };
  seen.add(error);

  const record = error as Record<string, unknown>;
  const out: SerializedErrorForLog = {
    message: redactForLog(
      typeof record.message === 'string'
        ? record.message
        : error instanceof Error
          ? error.message
          : String(error),
    ),
  };
  if (typeof record.name === 'string' && record.name) out.name = clip(record.name, 200);
  for (const key of ['code', 'errno', 'syscall', 'status', 'statusCode', 'path']) {
    const value = record[key];
    if (typeof value === 'string' || typeof value === 'number') {
      out.details = [...(out.details ?? []), `${key}=${redactForLog(String(value))}`];
    }
  }
  if (typeof record.stack === 'string' && record.stack) {
    out.stack = redactForLog(record.stack);
  }
  if (record.cause !== undefined) {
    out.cause = serializeErrorForLog(record.cause, depth + 1, seen);
  }
  if (Array.isArray(record.details)) {
    const details = record.details
      .filter((item): item is string => typeof item === 'string')
      .slice(0, 20)
      .map((item) => redactForLog(item));
    if (details.length > 0) out.details = [...(out.details ?? []), ...details];
  }
  return out;
}
