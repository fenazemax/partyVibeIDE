import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import type {
  AgentEvent,
  AgentType,
  HelperStatus,
  UnifiedSessionRecord,
  WorkflowDefinition,
  WorkflowRunRecord,
  WorkflowScope,
  WorkflowValidationResult,
} from '@partyvibe/shared';
import type { UnifiedSessionStore } from './session-store';
import { parseWorkflowSource } from './workflow-meta';

export const MAX_HELPER_DEPTH = 1;
export const MAX_CONCURRENT_HELPERS_PER_WORKTREE = 4;
export const HELPER_STUCK_THRESHOLD_MS = 120_000;

export interface HelperStatusInfo {
  id: string;
  parentSessionId: string;
  worktreeId: string;
  title: string;
  agentType: AgentType;
  model?: string;
  status: HelperStatus;
  running: boolean;
  startedAt: number;
  lastActivityAt: number;
  idleSeconds: number;
  possiblyStuck: boolean;
  summary?: string;
}

export interface HelperBridgeCallbacks {
  resolveWorktreeCwd: (worktreeId: string, isolated?: boolean) => Promise<{ worktreeId: string; cwd: string }>;
  startHelperTurn: (opts: {
    helperSession: UnifiedSessionRecord;
    cwd: string;
    prompt: string;
  }) => Promise<void>;
  stopHelperTurn: (worktreeId: string, helperSessionId: string) => Promise<void>;
  emitEventToSession: (worktreeId: string, sessionId: string, agentType: AgentType, event: AgentEvent) => void;
  notifySessionsChanged: (worktreeId: string) => void;
  wakeParentSession: (opts: {
    parentSession: UnifiedSessionRecord;
    helperSession: UnifiedSessionRecord;
    status: HelperStatus;
    summary: string;
  }) => Promise<void>;
  sendAgentMedia?: (opts: {
    sessionId: string;
    worktreeId: string;
    rawPath: string;
    caption?: string;
  }) => Promise<{
    mediaId: string;
    kind: 'image' | 'video';
    name: string;
    mimeType: string;
    sizeBytes: number;
    caption?: string;
  }>;
  workflows?: {
    list: (opts: { sessionId: string; worktreeId?: string }) => Promise<WorkflowDefinition[]>;
    run: (opts: {
      sessionId: string;
      worktreeId: string;
      name: string;
      scope?: WorkflowScope;
      inputs?: Record<string, unknown>;
    }) => Promise<WorkflowRunRecord>;
    status: (runId: string) => Promise<WorkflowRunRecord | null>;
    stop: (runId: string) => Promise<{ ok: boolean }>;
    validate?: (opts: { filePath: string; cwd?: string }) => Promise<WorkflowValidationResult>;
  };
}

interface ActiveHelperMeta {
  parentSessionId: string;
  worktreeId: string;
  cwd: string;
  startedAt: number;
  lastActivityAt: number;
  reported: boolean;
  wakeParent: boolean;
  onTurnFinished?: (finalState: 'idle' | 'error', fullAssistantText: string) => Promise<void> | void;
}

const VALID_AGENTS = new Set<AgentType>(['claude', 'codex', 'agy', 'opencode', 'kimi', 'grok']);

export function buildParentHelpersInstruction(): string {
  return [
    '<partyvibe_helpers>',
    'В PartyVibeIDE тебе доступны Напарники (Helpers) — дочерние сессии-агенты для ревью, исследования или делегирования подзадач.',
    'Утилита `pv` доступна в PATH (авторизация уже настроена через env):',
    '- Запустить напарника: `pv helper spawn --title "Краткое название" --prompt "Подробная задача" [--agent opencode|claude|codex|agy] [--model <id>] [--isolated]`',
    '- Проверить статус (status_update / проверка зависаний): `pv helper status [helperId]`',
    '- Отправить доп. сообщение напарнику: `pv helper send <helperId> --message "Уточнение"`',
    '- Закрыть и удалить напарника: `pv helper close <helperId>`',
    '- Показать скриншот, картинку или видео прямо в чате (и друзьям в пати): `pv media send <path> [--caption "Подпись"]` (PNG, JPEG, WebP, GIF до 10 МБ; MP4, WebM, MOV до 25 МБ). Для локальных файлов внутри worktree также работает Markdown `![описание](relative/path.png)`.',
    '- Workflows (сценарии на JS в песочнице: проектные `.partyvibe/workflows/*.js`, глобальные `~/.partyvibe/workflows/*.js`):',
    '  * Список: `pv workflow list`',
    '  * Запуск: `pv workflow run <name> [--scope project|global] [--input key=value]`',
    '  * Статус / остановка: `pv workflow status <runId>`, `pv workflow stop <runId>`',
    '  * Проверка синтаксиса и meta: `pv workflow validate <file>`',
    '  * Структура файла: статический `export const meta = { name, description, triggers: ["manual"|"turn_finished"], inputs?: JSONSchema }` и top-level JS с API `helper(prompt, { title, provider, model, effort, isolated, schema, timeoutMs })` (алиас `agent()`), `pipeline(items, ...stages)`, `parallel([...thunks])`, `phase(name)`, `log(msg)`, `report(res, { wake })`, `party.announce(msg)`, `args`, `ctx`. Прямой доступ к fs/shell/сети в скрипте запрещён.',
    'Когда напарник завершит работу, ты автоматически получишь его итог в следующем сообщении, чтобы выписать результат пользователю.',
    '</partyvibe_helpers>',
  ].join('\n');
}

export function buildHelperRoleInstruction(parentTitle: string, helperId: string): string {
  return [
    '<partyvibe_helper_role>',
    `Ты запущен как Напарник (id: ${helperId}) для главной сессии «${parentTitle}».`,
    'Выполни поставленную задачу и в конце обязательно отправь краткий итог главному треду командой:',
    '`pv helper report --status done --summary "Краткий итог выполненной работы"` (или `--status failed|blocked`).',
    '</partyvibe_helper_role>',
  ].join('\n');
}

const PV_CLI_SCRIPT = `#!/usr/bin/env node
const url = process.env.PARTYVIBE_API_URL;
const token = process.env.PARTYVIBE_API_TOKEN;
const sessionId = process.env.PARTYVIBE_SESSION_ID;
const worktreeId = process.env.PARTYVIBE_WORKTREE_ID || '';

if (!url || !token || !sessionId) {
  console.error('pv: PARTYVIBE_API_URL / PARTYVIBE_API_TOKEN / PARTYVIBE_SESSION_ID are not set');
  process.exit(1);
}

const args = process.argv.slice(2);
function usage() {
  console.log([
    'PartyVibeIDE CLI (pv)',
    '  pv helper spawn --title <title> --prompt <prompt> [--agent <type>] [--model <id>] [--isolated]',
    '  pv helper status [helperId]',
    '  pv helper send <helperId> --message <text>',
    '  pv helper report --status <done|failed|blocked> --summary <text>',
    '  pv helper close <helperId>',
    '  pv media send <path> [--caption <text>]',
    '  pv workflow list',
    '  pv workflow run <name> [--scope project|global] [--input key=val | --input \'{"k":"v"}\']',
    '  pv workflow status <runId>',
    '  pv workflow stop <runId>',
    '  pv workflow validate <file>',
  ].join('\\n'));
}

function parseFlags(rest) {
  const flags = {};
  const multiFlags = {};
  const positional = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (key === 'isolated' || key === 'all' || key === 'help') {
        flags[key] = true;
      } else if (i + 1 < rest.length) {
        const val = rest[++i];
        flags[key] = val;
        if (!multiFlags[key]) multiFlags[key] = [];
        multiFlags[key].push(val);
      }
    } else {
      positional.push(a);
    }
  }
  return { flags, multiFlags, positional };
}

function parseWorkflowInputs(rawList) {
  const out = {};
  if (!Array.isArray(rawList)) return out;
  for (const item of rawList) {
    const trimmed = String(item || '').trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('{')) {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        Object.assign(out, parsed);
        continue;
      }
    }
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx > 0) {
      const key = trimmed.slice(0, eqIdx).trim();
      const rawVal = trimmed.slice(eqIdx + 1);
      try {
        out[key] = JSON.parse(rawVal);
      } catch {
        out[key] = rawVal;
      }
    }
  }
  return out;
}

async function api(method, path, body) {
  const res = await fetch(url + path, {
    method,
    headers: {
      'Authorization': 'Bearer ' + token,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!res.ok) {
    console.error(json.error || ('HTTP ' + res.status));
    process.exit(1);
  }
  console.log(JSON.stringify(json, null, 2));
}

if (args[0] === 'media') {
  const sub = args[1];
  const { flags, positional } = parseFlags(args.slice(2));
  if (flags.help || !sub) { usage(); process.exit(0); }
  if (sub === 'send') {
    const mediaPath = flags.path || positional[0];
    const caption = flags.caption || (positional.length > 1 ? positional.slice(1).join(' ') : undefined);
    if (!mediaPath) {
      console.error('Usage: pv media send <path> [--caption "..."]');
      process.exit(1);
    }
    api('POST', '/v1/media/send', {
      sessionId,
      worktreeId,
      path: mediaPath,
      ...(caption ? { caption } : {}),
    });
  } else {
    usage();
    process.exit(1);
  }
} else if (args[0] === 'workflow') {
  const sub = args[1];
  const { flags, multiFlags, positional } = parseFlags(args.slice(2));
  if (flags.help || !sub) { usage(); process.exit(0); }
  if (sub === 'list') {
    const qs = new URLSearchParams({ sessionId, ...(worktreeId ? { worktreeId } : {}) });
    api('GET', '/v1/workflows/list?' + qs.toString());
  } else if (sub === 'run') {
    const name = flags.name || positional[0];
    if (!name) {
      console.error('Usage: pv workflow run <name> [--scope project|global] [--input key=val]');
      process.exit(1);
    }
    let inputs = {};
    try {
      inputs = parseWorkflowInputs(multiFlags.input);
    } catch (err) {
      console.error('Invalid --input JSON: ' + (err && err.message ? err.message : String(err)));
      process.exit(1);
    }
    api('POST', '/v1/workflows/run', {
      sessionId,
      worktreeId,
      name,
      ...(flags.scope ? { scope: flags.scope } : {}),
      inputs,
    });
  } else if (sub === 'status') {
    const runId = positional[0] || flags.id || '';
    if (!runId) {
      console.error('Usage: pv workflow status <runId>');
      process.exit(1);
    }
    const qs = new URLSearchParams({ runId });
    api('GET', '/v1/workflows/status?' + qs.toString());
  } else if (sub === 'stop') {
    const runId = positional[0] || flags.id || '';
    if (!runId) {
      console.error('Usage: pv workflow stop <runId>');
      process.exit(1);
    }
    api('POST', '/v1/workflows/stop', { runId });
  } else if (sub === 'validate') {
    const filePath = positional[0] || flags.file || '';
    if (!filePath) {
      console.error('Usage: pv workflow validate <file>');
      process.exit(1);
    }
    api('POST', '/v1/workflows/validate', { filePath, cwd: process.cwd() });
  } else {
    usage();
    process.exit(1);
  }
} else if (args[0] !== 'helper' || !args[1] || args[1] === '--help' || args[1] === '-h') {
  usage();
  process.exit(0);
} else {
  const sub = args[1];
  const { flags, positional } = parseFlags(args.slice(2));
  if (flags.help) { usage(); process.exit(0); }

  if (sub === 'spawn') {
    if (!flags.title || !flags.prompt) {
      console.error('Usage: pv helper spawn --title "..." --prompt "..." [--agent ...] [--model ...] [--isolated]');
      process.exit(1);
    }
    api('POST', '/v1/helpers/spawn', {
      parentSessionId: sessionId,
      title: flags.title,
      prompt: flags.prompt,
      ...(flags.agent ? { agentType: flags.agent } : {}),
      ...(flags.model ? { model: flags.model } : {}),
      ...(flags.isolated ? { isolated: true } : {}),
    });
  } else if (sub === 'status') {
    const helperId = positional[0] || flags.id || '';
    const qs = new URLSearchParams({ parentSessionId: sessionId, ...(helperId ? { helperId } : {}) });
    api('GET', '/v1/helpers/status?' + qs.toString());
  } else if (sub === 'send') {
    const helperId = positional[0] || flags.id;
    const message = flags.message || positional.slice(1).join(' ');
    if (!helperId || !message) {
      console.error('Usage: pv helper send <helperId> --message "..."');
      process.exit(1);
    }
    api('POST', '/v1/helpers/send', { parentSessionId: sessionId, helperId, message });
  } else if (sub === 'report') {
    const status = flags.status || 'done';
    const summary = flags.summary || positional.join(' ');
    if (!summary) {
      console.error('Usage: pv helper report --status done|failed|blocked --summary "..."');
      process.exit(1);
    }
    api('POST', '/v1/helpers/report', { helperSessionId: sessionId, status, summary });
  } else if (sub === 'close') {
    const helperId = positional[0] || flags.id;
    if (!helperId) {
      console.error('Usage: pv helper close <helperId>');
      process.exit(1);
    }
    api('POST', '/v1/helpers/close', { parentSessionId: sessionId, helperId });
  } else {
    usage();
    process.exit(1);
  }
}
`;

export class HelperBridge {
  private server: Server | null = null;
  private port = 0;
  private readonly token = randomBytes(24).toString('hex');
  private binDir: string | null = null;
  private activeHelpers = new Map<string, ActiveHelperMeta>();

  constructor(
    private readonly sessionStore: UnifiedSessionStore,
    private readonly callbacks: HelperBridgeCallbacks,
  ) {}

  get apiUrl(): string {
    return this.port ? `http://127.0.0.1:${this.port}` : '';
  }

  get authToken(): string {
    return this.token;
  }

  async start(userDataDir?: string): Promise<void> {
    if (this.server) return;
    if (userDataDir) {
      this.ensureCliShims(join(userDataDir, 'bin'));
    }
    await new Promise<void>((resolve, reject) => {
      const srv = createServer((req, res) => {
        void this.handleRequest(req, res);
      });
      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        if (addr && typeof addr === 'object') {
          this.port = addr.port;
        }
        this.server = srv;
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    const srv = this.server;
    this.server = null;
    this.port = 0;
    if (!srv) return;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }

  ensureCliShims(binDir: string): string {
    mkdirSync(binDir, { recursive: true });
    const scriptPath = join(binDir, 'pv.mjs');
    writeFileSync(scriptPath, PV_CLI_SCRIPT, 'utf8');
    if (process.platform === 'win32') {
      const cmdPath = join(binDir, 'pv.cmd');
      writeFileSync(
        cmdPath,
        `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`,
        'utf8',
      );
    } else {
      const shPath = join(binDir, 'pv');
      writeFileSync(shPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, 'utf8');
      try {
        chmodSync(shPath, 0o755);
      } catch {
        // ignore chmod failure on restricted filesystems
      }
    }
    this.binDir = binDir;
    return binDir;
  }

  getEnvForSession(sessionId: string, worktreeId: string, baseEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
    const env: Record<string, string> = {};
    if (this.apiUrl) {
      env.PARTYVIBE_API_URL = this.apiUrl;
      env.PARTYVIBE_API_TOKEN = this.token;
      env.PARTYVIBE_SESSION_ID = sessionId;
      env.PARTYVIBE_WORKTREE_ID = worktreeId;
    }
    if (this.binDir) {
      const currentPath = baseEnv.PATH ?? baseEnv.Path ?? '';
      const nextPath = currentPath ? `${this.binDir}${delimiter}${currentPath}` : this.binDir;
      env.PATH = nextPath;
      if (process.platform === 'win32') env.Path = nextPath;
    }
    return env;
  }

  isHelperSession(sessionId: string): boolean {
    if (this.activeHelpers.has(sessionId)) return true;
    return this.sessionStore.getSession(sessionId)?.sessionKind === 'helper';
  }

  onHelperActivity(helperSessionId: string): void {
    const meta = this.activeHelpers.get(helperSessionId);
    if (meta) meta.lastActivityAt = Date.now();
  }

  async onHelperTurnFinished(
    helperSessionId: string,
    finalState: 'idle' | 'error',
    lastAssistantText?: string,
  ): Promise<void> {
    const meta = this.activeHelpers.get(helperSessionId);
    if (!meta || meta.reported) return;
    if (meta.onTurnFinished) {
      meta.reported = true;
      meta.lastActivityAt = Date.now();
      await meta.onTurnFinished(finalState, lastAssistantText ?? '');
      return;
    }
    const status: 'done' | 'failed' = finalState === 'error' ? 'failed' : 'done';
    const summary =
      (lastAssistantText ?? '').trim().slice(0, 600) ||
      (status === 'failed'
        ? 'Напарник завершился с ошибкой.'
        : 'Напарник завершил работу без текстового отчёта.');
    await this.reportHelper({ helperSessionId, status, summary });
  }

  async stopHelper(helperSessionId: string, status: HelperStatus = 'closed', summary?: string): Promise<void> {
    const helper = this.sessionStore.getSession(helperSessionId);
    if (!helper || helper.sessionKind !== 'helper') return;
    const meta = this.activeHelpers.get(helper.id);
    if (meta) {
      meta.reported = true;
      meta.lastActivityAt = Date.now();
    }
    await this.callbacks.stopHelperTurn(helper.worktreeId, helper.id).catch(() => {});
    this.activeHelpers.delete(helper.id);
    this.sessionStore.updateSession(helper.id, {
      helperStatus: status,
      ...(summary !== undefined ? { helperSummary: summary.trim().slice(0, 2000) } : {}),
      updatedAt: Date.now(),
    });
    this.callbacks.notifySessionsChanged(helper.worktreeId);
  }

  async spawnHelper(opts: {
    parentSessionId: string;
    title: string;
    prompt: string;
    agentType?: AgentType;
    model?: string;
    effort?: string;
    isolated?: boolean;
    privateChat?: boolean;
    wakeParent?: boolean;
    rawPrompt?: boolean;
    onTurnFinished?: (finalState: 'idle' | 'error', fullAssistantText: string) => Promise<void> | void;
  }): Promise<HelperStatusInfo> {
    const parent = this.sessionStore.getSession(opts.parentSessionId);
    if (!parent) {
      throw new Error(`Родительская сессия не найдена: ${opts.parentSessionId}`);
    }
    if (parent.sessionKind === 'helper') {
      throw new Error(
        `Напарник не может запускать вложенных напарников (максимальная глубина = ${MAX_HELPER_DEPTH})`,
      );
    }

    const worktreeSessions = this.sessionStore.listSessions(parent.worktreeId);
    const runningHelpersCount = worktreeSessions.filter(
      (s) => s.sessionKind === 'helper' && !s.workflowRunId && s.helperStatus === 'running',
    ).length;
    if (runningHelpersCount >= MAX_CONCURRENT_HELPERS_PER_WORKTREE) {
      throw new Error(
        `Достигнут лимит одновременных напарников в worktree (${MAX_CONCURRENT_HELPERS_PER_WORKTREE})`,
      );
    }

    const requestedAgent =
      opts.agentType && VALID_AGENTS.has(opts.agentType)
        ? opts.agentType
        : parent.agentType === 'pty'
          ? 'agy'
          : parent.agentType;

    const target = await this.callbacks.resolveWorktreeCwd(parent.worktreeId, opts.isolated);
    const now = Date.now();
    const helperId = `helper_${randomUUID().slice(0, 12)}`;
    const cleanTitle = opts.title.trim().slice(0, 80) || 'Напарник';

    const isPrivate = opts.privateChat !== undefined ? opts.privateChat : Boolean(parent.privateChat);
    const wakeParent = opts.wakeParent !== undefined ? opts.wakeParent : true;
    const resolvedEffort = opts.effort !== undefined ? opts.effort : parent.effort;

    const helperSession: UnifiedSessionRecord = {
      id: helperId,
      worktreeId: target.worktreeId,
      mode: 'chat',
      title: cleanTitle,
      agentType: requestedAgent,
      ...(opts.model ? { model: opts.model } : requestedAgent === parent.agentType && parent.model ? { model: parent.model } : {}),
      ...(resolvedEffort ? { effort: resolvedEffort } : {}),
      threadId: randomUUID(),
      ...(isPrivate ? { privateChat: true } : {}),
      sessionKind: 'helper',
      helperStatus: 'running',
      helperSummary: null,
      handoffGroupId: parent.handoffGroupId || parent.id,
      parentSessionId: parent.id,
      createdAt: now,
      updatedAt: now,
    };

    this.sessionStore.upsertSession(helperSession);
    this.activeHelpers.set(helperId, {
      parentSessionId: parent.id,
      worktreeId: target.worktreeId,
      cwd: target.cwd,
      startedAt: now,
      lastActivityAt: now,
      reported: false,
      wakeParent,
      onTurnFinished: opts.onTurnFinished,
    });

    if (wakeParent) {
      const helperEvent: AgentEvent = {
        id: `hlp-${randomUUID().slice(0, 10)}`,
        ts: now,
        type: 'helper_update',
        helperSessionId: helperId,
        title: cleanTitle,
        agentType: requestedAgent,
        ...(helperSession.model ? { model: helperSession.model } : {}),
        status: 'running',
      };
      this.callbacks.emitEventToSession(parent.worktreeId, parent.id, parent.agentType, helperEvent);
    }
    this.callbacks.notifySessionsChanged(target.worktreeId);
    if (target.worktreeId !== parent.worktreeId) {
      this.callbacks.notifySessionsChanged(parent.worktreeId);
    }

    const fullPrompt = opts.rawPrompt
      ? opts.prompt.trim()
      : `${buildHelperRoleInstruction(parent.title, helperId)}\n\n${opts.prompt.trim()}`;
    void this.callbacks.startHelperTurn({
      helperSession,
      cwd: target.cwd,
      prompt: fullPrompt,
    }).catch(async (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (opts.onTurnFinished) {
        const meta = this.activeHelpers.get(helperId);
        if (meta && !meta.reported) {
          meta.reported = true;
          await opts.onTurnFinished('error', msg);
        }
        return;
      }
      await this.reportHelper({ helperSessionId: helperId, status: 'failed', summary: msg }).catch(() => {});
    });

    return this.buildStatusInfo(helperSession);
  }

  getHelperStatuses(parentSessionId: string, helperId?: string): HelperStatusInfo[] {
    const parent = this.sessionStore.getSession(parentSessionId);
    if (!parent) return [];
    const all = this.sessionStore.listSessions();
    const matching = all.filter(
      (s) =>
        s.sessionKind === 'helper' &&
        s.parentSessionId === parentSessionId &&
        (!helperId || s.id === helperId),
    );
    return matching.map((s) => this.buildStatusInfo(s));
  }

  async sendToHelper(opts: {
    parentSessionId: string;
    helperId: string;
    message: string;
  }): Promise<HelperStatusInfo> {
    const helper = this.sessionStore.getSession(opts.helperId);
    if (!helper || helper.sessionKind !== 'helper' || helper.parentSessionId !== opts.parentSessionId) {
      throw new Error(`Напарник не найден: ${opts.helperId}`);
    }
    const now = Date.now();
    const updated =
      this.sessionStore.updateSession(helper.id, {
        helperStatus: 'running',
        updatedAt: now,
      }) ?? helper;
    const prevMeta = this.activeHelpers.get(helper.id);
    const target = prevMeta
      ? { worktreeId: prevMeta.worktreeId, cwd: prevMeta.cwd }
      : await this.callbacks.resolveWorktreeCwd(helper.worktreeId, false);
    this.activeHelpers.set(helper.id, {
      parentSessionId: opts.parentSessionId,
      worktreeId: target.worktreeId,
      cwd: target.cwd,
      startedAt: prevMeta?.startedAt ?? now,
      lastActivityAt: now,
      reported: false,
      wakeParent: prevMeta?.wakeParent ?? true,
    });

    const parent = this.sessionStore.getSession(opts.parentSessionId);
    if (parent) {
      this.callbacks.emitEventToSession(parent.worktreeId, parent.id, parent.agentType, {
        id: `hlp-${randomUUID().slice(0, 10)}`,
        ts: now,
        type: 'helper_update',
        helperSessionId: helper.id,
        title: helper.title,
        agentType: helper.agentType,
        ...(helper.model ? { model: helper.model } : {}),
        status: 'running',
      });
    }
    this.callbacks.notifySessionsChanged(helper.worktreeId);

    void this.callbacks.startHelperTurn({
      helperSession: updated,
      cwd: target.cwd,
      prompt: opts.message.trim(),
    }).catch(async (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      await this.reportHelper({ helperSessionId: helper.id, status: 'failed', summary: msg }).catch(() => {});
    });

    return this.buildStatusInfo(updated);
  }

  async reportHelper(opts: {
    helperSessionId: string;
    status: 'done' | 'completed' | 'failed' | 'blocked';
    summary: string;
  }): Promise<HelperStatusInfo> {
    const helper = this.sessionStore.getSession(opts.helperSessionId);
    if (!helper || helper.sessionKind !== 'helper') {
      throw new Error(`Сессия напарника не найдена: ${opts.helperSessionId}`);
    }
    const normalizedStatus: HelperStatus =
      opts.status === 'done' ? 'completed' : opts.status;
    const cleanSummary = opts.summary.trim().slice(0, 2000);
    const now = Date.now();
    const meta = this.activeHelpers.get(helper.id);
    if (meta) {
      meta.reported = true;
      meta.lastActivityAt = now;
    }
    const durationMs = meta ? Math.max(1000, now - meta.startedAt) : undefined;

    const updated =
      this.sessionStore.updateSession(helper.id, {
        helperStatus: normalizedStatus,
        helperSummary: cleanSummary,
        updatedAt: now,
      }) ?? helper;

    const parent = helper.parentSessionId
      ? this.sessionStore.getSession(helper.parentSessionId)
      : null;

    const shouldWakeParent = meta ? meta.wakeParent : true;
    if (parent && shouldWakeParent) {
      this.callbacks.emitEventToSession(parent.worktreeId, parent.id, parent.agentType, {
        id: `hlp-${randomUUID().slice(0, 10)}`,
        ts: now,
        type: 'helper_update',
        helperSessionId: helper.id,
        title: helper.title,
        agentType: helper.agentType,
        ...(helper.model ? { model: helper.model } : {}),
        status: normalizedStatus,
        summary: cleanSummary,
        ...(durationMs !== undefined ? { durationMs } : {}),
      });
    }
    this.callbacks.notifySessionsChanged(helper.worktreeId);

    if (parent && shouldWakeParent) {
      void this.callbacks.wakeParentSession({
        parentSession: parent,
        helperSession: updated,
        status: normalizedStatus,
        summary: cleanSummary,
      }).catch(() => {});
    }

    return this.buildStatusInfo(updated);
  }

  async closeHelper(opts: {
    parentSessionId?: string;
    helperId: string;
  }): Promise<{ ok: true; closedId: string }> {
    const helper = this.sessionStore.getSession(opts.helperId);
    if (!helper || helper.sessionKind !== 'helper') {
      throw new Error(`Напарник не найден: ${opts.helperId}`);
    }
    if (opts.parentSessionId && helper.parentSessionId && helper.parentSessionId !== opts.parentSessionId) {
      throw new Error('Нет прав закрыть чужого напарника');
    }

    const meta = this.activeHelpers.get(helper.id);
    if (meta) meta.reported = true;
    await this.callbacks.stopHelperTurn(helper.worktreeId, helper.id).catch(() => {});
    this.activeHelpers.delete(helper.id);

    const now = Date.now();
    const parent = helper.parentSessionId
      ? this.sessionStore.getSession(helper.parentSessionId)
      : null;

    // Permanently delete helper session from SQLite and sidebar as requested.
    this.sessionStore.deleteSession(helper.id);

    if (parent) {
      this.callbacks.emitEventToSession(parent.worktreeId, parent.id, parent.agentType, {
        id: `hlp-${randomUUID().slice(0, 10)}`,
        ts: now,
        type: 'helper_update',
        helperSessionId: helper.id,
        title: helper.title,
        agentType: helper.agentType,
        ...(helper.model ? { model: helper.model } : {}),
        status: 'closed',
        ...(helper.helperSummary ? { summary: helper.helperSummary } : {}),
      });
    }
    this.callbacks.notifySessionsChanged(helper.worktreeId);
    if (parent && parent.worktreeId !== helper.worktreeId) {
      this.callbacks.notifySessionsChanged(parent.worktreeId);
    }

    return { ok: true, closedId: helper.id };
  }

  private buildStatusInfo(session: UnifiedSessionRecord): HelperStatusInfo {
    const meta = this.activeHelpers.get(session.id);
    const now = Date.now();
    const status: HelperStatus = session.helperStatus ?? 'running';
    const running = status === 'running';
    const startedAt = meta?.startedAt ?? session.createdAt;
    const lastActivityAt = meta?.lastActivityAt ?? session.updatedAt;
    const idleMs = Math.max(0, now - lastActivityAt);
    return {
      id: session.id,
      parentSessionId: session.parentSessionId ?? '',
      worktreeId: session.worktreeId,
      title: session.title,
      agentType: session.agentType,
      ...(session.model ? { model: session.model } : {}),
      status,
      running,
      startedAt,
      lastActivityAt,
      idleSeconds: Math.floor(idleMs / 1000),
      possiblyStuck: running && idleMs >= HELPER_STUCK_THRESHOLD_MS,
      ...(session.helperSummary ? { summary: session.helperSummary } : {}),
    };
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const sendJson = (code: number, payload: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(payload));
    };

    const auth = req.headers.authorization;
    if (auth !== `Bearer ${this.token}`) {
      sendJson(401, { error: 'Unauthorized' });
      return;
    }

    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = reqUrl.pathname;

    try {
      if (req.method === 'GET' && pathname === '/v1/helpers/status') {
        const parentSessionId = reqUrl.searchParams.get('parentSessionId') ?? '';
        const helperId = reqUrl.searchParams.get('helperId') ?? undefined;
        if (!parentSessionId) {
          sendJson(400, { error: 'parentSessionId is required' });
          return;
        }
        sendJson(200, { helpers: this.getHelperStatuses(parentSessionId, helperId) });
        return;
      }

      if (req.method === 'GET' && pathname === '/v1/workflows/list') {
        if (!this.callbacks.workflows) {
          sendJson(501, { error: 'Workflows не настроены' });
          return;
        }
        const sessionId = reqUrl.searchParams.get('sessionId') ?? '';
        const worktreeId = reqUrl.searchParams.get('worktreeId') ?? undefined;
        const workflows = await this.callbacks.workflows.list({ sessionId, worktreeId });
        sendJson(200, { workflows });
        return;
      }

      if (req.method === 'GET' && pathname === '/v1/workflows/status') {
        if (!this.callbacks.workflows) {
          sendJson(501, { error: 'Workflows не настроены' });
          return;
        }
        const runId = reqUrl.searchParams.get('runId') ?? '';
        if (!runId) {
          sendJson(400, { error: 'runId is required' });
          return;
        }
        const run = await this.callbacks.workflows.status(runId);
        if (!run) {
          sendJson(404, { error: `Запуск workflow не найден: ${runId}` });
          return;
        }
        sendJson(200, { run });
        return;
      }

      if (req.method === 'POST') {
        const raw = await readBody(req);
        const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};

        if (pathname === '/v1/helpers/spawn') {
          const parentSessionId = String(body.parentSessionId ?? '').trim();
          const title = String(body.title ?? '').trim();
          const prompt = String(body.prompt ?? '').trim();
          if (!parentSessionId || !title || !prompt) {
            sendJson(400, { error: 'parentSessionId, title, and prompt are required' });
            return;
          }
          const info = await this.spawnHelper({
            parentSessionId,
            title,
            prompt,
            ...(typeof body.agentType === 'string' ? { agentType: body.agentType as AgentType } : {}),
            ...(typeof body.model === 'string' ? { model: body.model } : {}),
            ...(body.isolated === true ? { isolated: true } : {}),
          });
          sendJson(200, { ok: true, helper: info });
          return;
        }

        if (pathname === '/v1/helpers/send') {
          const parentSessionId = String(body.parentSessionId ?? '').trim();
          const helperId = String(body.helperId ?? '').trim();
          const message = String(body.message ?? '').trim();
          if (!parentSessionId || !helperId || !message) {
            sendJson(400, { error: 'parentSessionId, helperId, and message are required' });
            return;
          }
          const info = await this.sendToHelper({ parentSessionId, helperId, message });
          sendJson(200, { ok: true, helper: info });
          return;
        }

        if (pathname === '/v1/helpers/report') {
          const helperSessionId = String(body.helperSessionId ?? '').trim();
          const status = String(body.status ?? 'done').trim() as 'done' | 'completed' | 'failed' | 'blocked';
          const summary = String(body.summary ?? '').trim();
          if (!helperSessionId || !summary) {
            sendJson(400, { error: 'helperSessionId and summary are required' });
            return;
          }
          const info = await this.reportHelper({ helperSessionId, status, summary });
          sendJson(200, { ok: true, helper: info });
          return;
        }

        if (pathname === '/v1/helpers/close') {
          const parentSessionId = typeof body.parentSessionId === 'string' ? body.parentSessionId.trim() : undefined;
          const helperId = String(body.helperId ?? '').trim();
          if (!helperId) {
            sendJson(400, { error: 'helperId is required' });
            return;
          }
          const result = await this.closeHelper({ parentSessionId, helperId });
          sendJson(200, result);
          return;
        }

        if (pathname === '/v1/media/send') {
          if (!this.callbacks.sendAgentMedia) {
            sendJson(501, { error: 'Отправка медиа не настроена' });
            return;
          }
          const sessionId = String(body.sessionId ?? '').trim();
          const worktreeId = String(body.worktreeId ?? '').trim();
          const rawPath = String(body.path ?? '').trim();
          const caption = typeof body.caption === 'string' ? body.caption : undefined;
          if (!sessionId || !rawPath) {
            sendJson(400, { error: 'sessionId and path are required' });
            return;
          }
          const session = this.sessionStore.getSession(sessionId);
          const resolvedWorktreeId = worktreeId || session?.worktreeId || '';
          if (!resolvedWorktreeId) {
            sendJson(400, { error: 'worktreeId could not be resolved for session' });
            return;
          }
          const media = await this.callbacks.sendAgentMedia({
            sessionId,
            worktreeId: resolvedWorktreeId,
            rawPath,
            caption,
          });
          sendJson(200, { ok: true, media });
          return;
        }

        if (pathname === '/v1/workflows/run') {
          if (!this.callbacks.workflows) {
            sendJson(501, { error: 'Workflows не настроены' });
            return;
          }
          const sessionId = String(body.sessionId ?? '').trim();
          const worktreeId = String(body.worktreeId ?? '').trim();
          const name = String(body.name ?? '').trim();
          const scope =
            body.scope === 'project' || body.scope === 'global'
              ? (body.scope as WorkflowScope)
              : undefined;
          const inputs =
            body.inputs && typeof body.inputs === 'object' && !Array.isArray(body.inputs)
              ? (body.inputs as Record<string, unknown>)
              : {};
          if (!name) {
            sendJson(400, { error: 'name is required' });
            return;
          }
          const session = sessionId ? this.sessionStore.getSession(sessionId) : null;
          const resolvedWorktreeId = worktreeId || session?.worktreeId || '';
          if (!resolvedWorktreeId) {
            sendJson(400, { error: 'worktreeId could not be resolved' });
            return;
          }
          const run = await this.callbacks.workflows.run({
            sessionId,
            worktreeId: resolvedWorktreeId,
            name,
            scope,
            inputs,
          });
          sendJson(200, { ok: true, run });
          return;
        }

        if (pathname === '/v1/workflows/stop') {
          if (!this.callbacks.workflows) {
            sendJson(501, { error: 'Workflows не настроены' });
            return;
          }
          const runId = String(body.runId ?? '').trim();
          if (!runId) {
            sendJson(400, { error: 'runId is required' });
            return;
          }
          const result = await this.callbacks.workflows.stop(runId);
          sendJson(200, result);
          return;
        }

        if (pathname === '/v1/workflows/validate') {
          const rawFilePath = String(body.filePath ?? '').trim();
          const cwd = typeof body.cwd === 'string' && body.cwd.trim() ? body.cwd.trim() : process.cwd();
          if (!rawFilePath) {
            sendJson(400, { error: 'filePath is required' });
            return;
          }
          if (this.callbacks.workflows?.validate) {
            const result = await this.callbacks.workflows.validate({ filePath: rawFilePath, cwd });
            sendJson(result.valid ? 200 : 400, result);
            return;
          }
          const resolved = isAbsolute(rawFilePath) ? rawFilePath : resolve(cwd, rawFilePath);
          if (!existsSync(resolved)) {
            sendJson(400, { valid: false, error: `Файл не найден: ${resolved}` });
            return;
          }
          try {
            const parsed = parseWorkflowSource(readFileSync(resolved, 'utf8'));
            sendJson(200, { valid: true, meta: parsed.meta });
          } catch (err) {
            sendJson(400, {
              valid: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
          return;
        }
      }

      sendJson(404, { error: 'Not found' });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      const statusCode = message.includes('лимит') ? 429 : 400;
      sendJson(statusCode, { error: message });
    }
  }
}

function readBody(req: IncomingMessage, maxBytes = 256 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
