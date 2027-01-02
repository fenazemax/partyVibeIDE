import {
  OpenCode,
  type FormInfo1,
  type JobInfo,
  type ModelRef,
  type OpenCodeClient,
  type SessionInfo,
  type SessionMessageInfo,
} from '@opencode/client';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { terminateChildAndWait } from './process-utils';
import {
  buildPromptWithAttachments,
  buildPromptWithConversationContext,
  DEFAULT_ATTACHMENT_ONLY_PROMPT,
  DEFAULT_IMAGE_ONLY_PROMPT,
  extractBackgroundTaskFromToolCall,
  extractTodoItemsFromToolInput,
  resolveAgentLaunch,
  summarizeToolInput,
  type ConversationTurn,
} from '@partyvibe/agent-adapters';
import {
  isSafeImageDataUrl,
  type AgentBackgroundTask,
  type AgentEvent,
  type AgentQuestionField,
  type AgentQuestionOption,
  type AgentStatus,
  type PromptDelivery,
  type UserMessageFileAttachment,
} from '@partyvibe/shared';
import { isAbsolute, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { OpenCodeSessionAction, ThreadTarget } from '../preload/collaboration';
import { splitSavedAttachmentsForEvent, type SavedAttachment } from './attachments';
import type { LocalStateStore } from './store';

const REQUEST_TIMEOUT = 20_000;
const STREAM_IDLE_TIMEOUT = 60_000;
const SERVER_START_TIMEOUT_MS = 15_000;
const MODEL_POLL_DELAYS_MS = [600, 900, 1200, 1500] as const;

export function parseOpenCodeServerUrl(output: string): string | null {
  const match = output.match(/https?:\/\/(?:127\.0\.0\.1|localhost):\d+/i);
  return match ? match[0] : null;
}

export function parseOpenCodeServerPassword(output: string): string | null {
  const match = output.match(/server password\s+(\S+)/i);
  return match ? match[1] : null;
}

export function openCodeBasicAuthHeaders(
  username: string,
  password: string,
): Record<string, string> {
  return {
    authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
  };
}

function killServerProcess(child: ChildProcess | null): void {
  if (!child || child.exitCode !== null || child.killed) return;
  const pid = child.pid;
  if (process.platform === 'win32' && pid) {
    execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
    return;
  }
  try {
    child.kill('SIGTERM');
  } catch {
    // ignore already exited
  }
}

/**
 * Owns a private, non-detached, hidden `opencode serve --port 0 --hostname 127.0.0.1`
 * child process for native OpenCode sessions. Avoids `@opencode/client`'s `Service.ensure`
 * (`serve --service` with `detached: true`), which opens a visible console window on Windows
 * and leaves stale `service.json` entries after PartyVibe exits.
 */
export class PrivateOpenCodeServer {
  private child: ChildProcess | null = null;
  private client: OpenCodeClient | null = null;
  private starting: Promise<OpenCodeClient> | null = null;

  constructor(
    private readonly resolveLaunch = () => resolveAgentLaunch('opencode'),
    private readonly spawnProc = spawn,
    private readonly makeClient = (baseUrl: string, headers?: Record<string, string>) =>
      OpenCode.make({ baseUrl, ...(headers ? { headers } : {}) }),
  ) {}

  async connect(): Promise<OpenCodeClient> {
    if (this.client && this.child && this.child.exitCode === null) {
      return this.client;
    }
    if (this.starting) return this.starting;
    this.starting = this.start().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async start(): Promise<OpenCodeClient> {
    const executable = await this.resolveLaunch();
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...Object.fromEntries(
        Object.entries(executable.env).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      ),
    };
    const username = env.OPENCODE_SERVER_USERNAME?.trim() || 'opencode';
    const password = env.OPENCODE_SERVER_PASSWORD?.trim() || randomBytes(24).toString('base64url');
    env.OPENCODE_SERVER_USERNAME = username;
    env.OPENCODE_SERVER_PASSWORD = password;
    const serveArgs = ['serve', '--port', '0', '--hostname', '127.0.0.1'];
    const [cmd, args] = executable.useShell
      ? [process.env.ComSpec || 'cmd.exe', ['/d', '/c', executable.file, ...serveArgs]]
      : [executable.file, serveArgs];

    try {
      const { baseUrl, effectivePassword } = await new Promise<{
        baseUrl: string;
        effectivePassword: string;
      }>((resolveUrl, rejectUrl) => {
        const child = this.spawnProc(cmd, args, {
          detached: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env,
        });
        this.child = child;

        let settled = false;
        let combined = '';
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          killServerProcess(child);
          if (this.child === child) {
            this.child = null;
            this.client = null;
          }
          rejectUrl(new Error('Превышен таймаут запуска скрытого сервера OpenCode.'));
        }, SERVER_START_TIMEOUT_MS);

        const finish = (err?: Error, url?: string) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (err) {
            killServerProcess(child);
            if (this.child === child) {
              this.child = null;
              this.client = null;
            }
            rejectUrl(err);
          } else if (url) {
            resolveUrl({
              baseUrl: url,
              effectivePassword: parseOpenCodeServerPassword(combined) ?? password,
            });
          }
        };

        const onChunk = (chunk: Buffer) => {
          const text = chunk.toString('utf8');
          if (combined.length < 16_384) combined += text;
          const url = parseOpenCodeServerUrl(combined);
          if (url) finish(undefined, url);
        };

        child.stdout?.on('data', onChunk);
        child.stderr?.on('data', onChunk);
        child.once('error', (err) => finish(err));
        child.once('exit', (code, signal) => {
          if (this.child === child) {
            this.child = null;
            this.client = null;
          }
          if (!settled) {
            const detail = combined.trim().split(/\r?\n/).slice(-2).join(' ').trim();
            finish(
              new Error(
                detail || `Процесс OpenCode завершился до запуска (${code ?? signal ?? 'unknown'}).`,
              ),
            );
          }
        });
      });

      const client = this.makeClient(baseUrl, openCodeBasicAuthHeaders(username, effectivePassword));
      this.client = client;
      return client;
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Не удалось запустить скрытый сервер OpenCode (${executable.file}): ${detail}. ` +
        'Убедись, что установлен OpenCode v2, или укажи путь в ~/.partyvibe/agents.local.json.',
      );
    }
  }

  stop(): void {
    const child = this.child;
    this.child = null;
    this.client = null;
    this.starting = null;
    killServerProcess(child);
  }

  async stopAndWait(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.client = null;
    this.starting = null;
    if (child) {
      await terminateChildAndWait(child);
    }
  }
}

async function fetchEnabledChatModels(
  client: OpenCodeClient,
  directory: string,
  signal: AbortSignal,
) {
  const query = async () => {
    const { data } = await client.model.list({ location: { directory }, types: ['chat'] }, { signal });
    return data.filter((m) => m.enabled && (!m.type || m.type === 'chat'));
  };
  let models = await query();
  for (const waitMs of MODEL_POLL_DELAYS_MS) {
    if (models.length > 0) break;
    // A freshly started local service lazily loads remote/Go provider catalogs after the first request.
    await delay(waitMs, undefined, { signal });
    models = await query();
  }
  return models;
}

// Service discovery and the native permission dialog don't take an AbortSignal.
function waitFor<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

function sameDirectory(directory: string, cwd: string) {
  return isAbsolute(directory) && isAbsolute(cwd) && resolve(directory) === resolve(cwd);
}

async function configuredCommands(client: OpenCodeClient, directory: string, signal: AbortSignal) {
  const result = await client.command.list({ location: { directory } }, { signal });
  if (result.location && !sameDirectory(result.location.directory, directory)) {
    throw new Error('Команды OpenCode относятся к другому worktree');
  }
  return result.data
    .filter(({ name }) => /^[^/\s]\S*$/.test(name))
    .map(({ name, description }) => description ? { name, description } : { name });
}

async function activeSessions(client: OpenCodeClient, signal: AbortSignal) {
  const active = await client.session.active({ signal });
  signal.throwIfAborted();
  if (!active || typeof active !== 'object' || Array.isArray(active)) {
    throw new Error('Не удалось проверить занятость сессий OpenCode');
  }
  return active;
}

export function formatOpenCodeModelSelection(
  model?: string,
  effort?: string,
): string | undefined {
  const trimmedModel = model?.trim();
  if (!trimmedModel || trimmedModel === 'default') return undefined;
  const trimmedEffort = effort?.trim();
  if (trimmedEffort && !trimmedModel.includes('#')) {
    return `${trimmedModel}#${trimmedEffort}`;
  }
  return trimmedModel;
}

export function modelRef(value: string): ModelRef {
  const [name, variant, extra] = value.trim().split('#');
  const slash = name.indexOf('/');
  if (slash < 1 || !name.slice(slash + 1).trim() || variant?.trim() === '' || extra !== undefined) {
    throw new Error('Формат модели: provider/model#variant');
  }
  return { providerID: name.slice(0, slash), id: name.slice(slash + 1), ...(variant && { variant }) };
}

function tokenUsageTotal(tokens?: {
  input?: number;
  output?: number;
  reasoning?: number;
  cache?: { read?: number; write?: number };
}): number | undefined {
  if (!tokens) return undefined;
  const total =
    (tokens.input ?? 0) +
    (tokens.cache?.read ?? 0) +
    (tokens.cache?.write ?? 0) +
    (tokens.output ?? 0) +
    (tokens.reasoning ?? 0);
  return Number.isFinite(total) && total > 0 ? Math.round(total) : undefined;
}

export function historyEvents(messages: SessionMessageInfo[]): AgentEvent[] {
  const events: AgentEvent[] = [];
  let lastUsageEvent: Extract<AgentEvent, { type: 'context_usage' }> | null = null;
  for (const msg of messages) {
    const ts = msg.time.created;
    if (msg.type === 'user') {
      const attachments: string[] = [];
      for (const file of msg.files ?? []) {
        if (!file.mime?.startsWith('image/') || !file.data) continue;
        const candidate = file.data.startsWith('data:')
          ? file.data
          : `data:${file.mime};base64,${file.data}`;
        if (isSafeImageDataUrl(candidate)) attachments.push(candidate);
      }
      events.push({
        type: 'user_message',
        id: msg.id,
        ts,
        text: msg.text,
        ...(attachments.length > 0 ? { attachments } : {}),
      });
      continue;
    }
    if (msg.type === 'compaction' && msg.status === 'completed') {
      const postTokens = tokenUsageTotal(msg.tokens);
      const preTokens = lastUsageEvent?.usedTokens;
      events.push({
        type: 'context_compaction',
        id: msg.id,
        ts,
        trigger: msg.reason === 'manual' ? 'manual' : 'auto',
        ...(preTokens !== undefined ? { preTokens } : {}),
        ...(postTokens !== undefined ? { postTokens } : {}),
        ...(msg.summary?.trim() ? { summary: msg.summary.trim() } : {}),
      });
      if (postTokens !== undefined) {
        lastUsageEvent = {
          type: 'context_usage',
          id: `${msg.id}:usage`,
          ts,
          usedTokens: postTokens,
          ...(msg.tokens?.input !== undefined ? { inputTokens: Math.round(msg.tokens.input) } : {}),
          ...(msg.tokens?.output !== undefined ? { outputTokens: Math.round(msg.tokens.output) } : {}),
          ...(msg.tokens?.cache?.read !== undefined ? { cacheReadTokens: Math.round(msg.tokens.cache.read) } : {}),
          ...(msg.tokens?.cache?.write !== undefined ? { cacheWriteTokens: Math.round(msg.tokens.cache.write) } : {}),
          ...(msg.tokens?.reasoning !== undefined ? { reasoningTokens: Math.round(msg.tokens.reasoning) } : {}),
        };
      }
      continue;
    }
    if (msg.type !== 'assistant') continue;
    msg.content.forEach((part, index) => {
      const id = `${msg.id}:${index}`;
      if (part.type === 'text') {
        events.push({ type: 'assistant_text', id, ts, messageId: id, delta: part.text, done: true });
      } else if (part.type === 'tool') {
        events.push({ type: 'tool_call', id, ts, callId: part.id, name: part.name, inputSummary: '',
          status: part.state.status === 'completed' ? 'done' : part.state.status === 'error' ? 'error' : 'running' });
      }
    });
    const total = tokenUsageTotal(msg.tokens);
    if (total !== undefined) {
      lastUsageEvent = {
        type: 'context_usage',
        id: `${msg.id}:usage`,
        ts,
        usedTokens: total,
        ...(msg.tokens?.input !== undefined ? { inputTokens: Math.round(msg.tokens.input) } : {}),
        ...(msg.tokens?.output !== undefined ? { outputTokens: Math.round(msg.tokens.output) } : {}),
        ...(msg.tokens?.cache?.read !== undefined ? { cacheReadTokens: Math.round(msg.tokens.cache.read) } : {}),
        ...(msg.tokens?.cache?.write !== undefined ? { cacheWriteTokens: Math.round(msg.tokens.cache.write) } : {}),
        ...(msg.tokens?.reasoning !== undefined ? { reasoningTokens: Math.round(msg.tokens.reasoning) } : {}),
      };
    }
  }
  if (lastUsageEvent) events.push(lastUsageEvent);
  return events;
}

export type OpenCodeInboxUpdate =
  | { type: 'enqueued'; inboxId: string; delivery: PromptDelivery; text: string }
  | { type: 'delivered'; inboxId: string }
  | { type: 'cancelled'; inboxId: string }
  | { type: 'delivery_changed'; inboxId: string; delivery: PromptDelivery };

export interface OpenCodeSessionOptions {
  interactiveQuestions?: boolean;
  onInboxEvent?: (chatId: string, update: OpenCodeInboxUpdate) => void;
}

export function mapFormToQuestionEvent(
  form: FormInfo1,
  base: { id: string; ts: number },
): Extract<AgentEvent, { type: 'question' }> {
  const fields: AgentQuestionField[] = [];
  for (const rawField of form.fields ?? []) {
    if ('hidden' in rawField && rawField.hidden) continue;
    if (rawField.type === 'external') continue;
    const rawOptions =
      'options' in rawField && Array.isArray(rawField.options)
        ? (rawField.options as Array<string | { label?: string; value?: string; description?: string }>)
        : undefined;
    const options: AgentQuestionOption[] | undefined = rawOptions?.map((opt) =>
      typeof opt === 'string'
        ? { label: opt, value: opt }
        : {
            label: opt.label ?? opt.value ?? '',
            ...(opt.value !== undefined ? { value: opt.value } : {}),
            ...(opt.description ? { description: opt.description } : {}),
          },
    );
    const fieldType: AgentQuestionField['type'] =
      rawField.type === 'multiselect'
        ? 'multiselect'
        : rawField.type === 'boolean'
          ? 'boolean'
          : rawField.type === 'number' || rawField.type === 'integer'
            ? 'number'
            : options && options.length > 0
              ? 'select'
              : 'string';
    fields.push({
      key: rawField.key,
      ...(rawField.title ? { title: rawField.title } : {}),
      ...(rawField.description ? { description: rawField.description } : {}),
      type: fieldType,
      ...(rawField.required ? { required: true } : {}),
      ...(options && options.length > 0 ? { options } : {}),
      ...(fieldType === 'string' ||
      ('custom' in rawField && Boolean((rawField as { custom?: unknown }).custom)) ||
      ('allowOther' in rawField && Boolean((rawField as { allowOther?: unknown }).allowOther))
        ? { allowCustom: true }
        : {}),
    });
  }

  const singleField = fields.length === 1 ? fields[0] : undefined;
  const questionText =
    singleField?.description || singleField?.title || form.title || 'Агент задал вопрос';
  return {
    ...base,
    type: 'question',
    requestId: form.id,
    kind: 'question',
    header: form.title || 'Вопрос агента',
    question: questionText,
    ...(singleField?.options ? { options: singleField.options } : {}),
    ...(fields.length > 0 ? { fields } : {}),
    ...(singleField?.type === 'multiselect' ? { multiple: true } : {}),
    allowCustom: singleField ? singleField.type === 'string' || Boolean(singleField.allowCustom) : true,
  };
}

export function mapJobToBackgroundTask(
  job: JobInfo,
  fallback?: { model?: string },
): AgentBackgroundTask {
  const status: AgentBackgroundTask['status'] =
    job.status === 'completed' || job.status === 'error' || job.status === 'cancelled'
      ? job.status
      : 'running';
  const progress =
    job.progress && typeof job.progress === 'object'
      ? ('message' in job.progress && typeof job.progress.message === 'string'
          ? job.progress.message
          : 'percent' in job.progress && typeof job.progress.percent === 'number'
            ? `${Math.round(job.progress.percent)}%`
            : undefined)
      : undefined;
  const startedAt =
    job.time && typeof job.time === 'object' && 'created' in job.time && typeof job.time.created === 'number'
      ? job.time.created
      : Date.now();
  const completedAt =
    job.time && typeof job.time === 'object' && 'completed' in job.time && typeof job.time.completed === 'number'
      ? job.time.completed
      : undefined;

  if (job.kind === 'shell') {
    return {
      id: job.id,
      kind: 'shell',
      title: job.title || job.command.slice(0, 80) || 'Фоновая команда',
      command: job.command,
      status,
      startedAt,
      ...(completedAt !== undefined ? { completedAt } : {}),
      ...(progress ? { progress } : {}),
    };
  }
  if (job.kind === 'subagent') {
    const rawModel =
      'model' in job && typeof (job as { model?: unknown }).model === 'string'
        ? (job as { model: string }).model.trim()
        : '';
    const resolvedModel =
      rawModel && rawModel.toLowerCase() !== 'inherit'
        ? rawModel.slice(0, 80)
        : fallback?.model?.trim()?.slice(0, 80);
    return {
      id: job.id,
      kind: 'subagent',
      title: job.title || job.agent || 'Сабагент',
      ...(job.agent ? { role: job.agent.slice(0, 60) } : {}),
      ...(resolvedModel ? { model: resolvedModel } : {}),
      agentType: 'opencode',
      description: job.description,
      status,
      startedAt,
      ...(completedAt !== undefined ? { completedAt } : {}),
      ...(progress ? { progress } : {}),
    };
  }
  return {
    id: job.id,
    kind: job.kind,
    title: job.title || `Задача (${job.kind})`,
    ...('path' in job && typeof job.path === 'string' ? { description: job.path } : {}),
    status,
    startedAt,
    ...(completedAt !== undefined ? { completedAt } : {}),
    ...(progress ? { progress } : {}),
  };
}

type PendingInboxEntry = {
  text: string;
  delivery: PromptDelivery;
  previewAttachments: string[];
  fileAttachments: UserMessageFileAttachment[];
};

type Run = {
  controller: AbortController;
  share?: ThreadTarget;
  client?: OpenCodeClient;
  sessionID?: string;
  interrupting?: Promise<unknown>;
  emit?: (event: AgentEvent) => void;
  pendingInbox: Map<string, PendingInboxEntry>;
  pendingPermissions: Map<string, { action: string; resources: string[] }>;
  pendingForms: Map<string, { title: string }>;
  jobs: Map<string, AgentBackgroundTask>;
};

export class OpenCodeSessions {
  private readonly runs = new Map<string, Run>();
  private readonly managing = new Set<string>();
  private readonly attaching = new Set<string>();
  private readonly privateServer: PrivateOpenCodeServer | null;
  private readonly connect: () => Promise<OpenCodeClient>;

  constructor(
    private readonly store: LocalStateStore,
    private readonly approve: (cwd: string, action: string, resources: string[]) => Promise<boolean>,
    connect?: () => Promise<OpenCodeClient>,
    private readonly options: OpenCodeSessionOptions = {},
  ) {
    if (connect) {
      this.privateServer = null;
      this.connect = connect;
    } else {
      const server = new PrivateOpenCodeServer();
      this.privateServer = server;
      this.connect = () => server.connect();
    }
  }

  isRunning(chatId: string): boolean {
    return this.runs.has(chatId);
  }

  async submitToRunning(
    chatId: string,
    text: string,
    delivery: PromptDelivery,
    attachments?: SavedAttachment[],
    share?: ThreadTarget,
  ): Promise<{ inboxId: string; delivery: PromptDelivery }> {
    const run = this.runs.get(chatId);
    if (!run || !run.client || !run.sessionID) {
      throw new Error('Сессия OpenCode сейчас не активна');
    }
    // The inbox and its replies use the original run's single event stream.
    // Filtering only the delivered user_message would still expose the reply.
    if (!isDeepStrictEqual(run.share, share)) {
      throw new Error('Видимость сообщения отличается от текущего ответа OpenCode. Дождись его завершения или останови его и отправь сообщение заново.');
    }
    const inlineFiles = attachments
      ?.filter((att) => att.kind === 'image' && Boolean(att.dataUrl))
      .map((att) => ({
        uri: att.dataUrl!,
        source: { type: 'inline' as const },
        name: att.name,
      }));
    const files = inlineFiles && inlineFiles.length > 0 ? inlineFiles : undefined;
    const nonImagePaths = attachments
      ?.filter((att) => att.kind === 'file')
      .map((att) => att.filePath) ?? [];
    const promptText =
      nonImagePaths.length > 0
        ? buildPromptWithAttachments(text, nonImagePaths)
        : text.trim() || (files ? DEFAULT_IMAGE_ONLY_PROMPT : attachments?.length ? DEFAULT_ATTACHMENT_ONLY_PROMPT : text);
    const res = await run.client.session.prompt(
      { sessionID: run.sessionID, text: promptText, ...(files ? { files } : {}), delivery },
      { signal: AbortSignal.any([run.controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT)]) },
    );
    const inboxId = res.id;
    const { imagePreviews, fileAttachments } = splitSavedAttachmentsForEvent(attachments);
    run.pendingInbox.set(inboxId, {
      text,
      delivery,
      previewAttachments: imagePreviews,
      fileAttachments,
    });
    return { inboxId, delivery };
  }

  async updateInboxDelivery(
    chatId: string,
    inboxId: string,
    delivery: PromptDelivery,
  ): Promise<void> {
    const run = this.runs.get(chatId);
    if (!run || !run.client || !run.sessionID) return;
    await run.client.session.inbox.update(
      { sessionID: run.sessionID, inboxID: inboxId, delivery },
      { signal: AbortSignal.timeout(REQUEST_TIMEOUT) },
    );
    const entry = run.pendingInbox.get(inboxId);
    if (entry) entry.delivery = delivery;
  }

  async cancelInboxItem(chatId: string, inboxId: string): Promise<void> {
    const run = this.runs.get(chatId);
    if (!run || !run.client || !run.sessionID) return;
    await run.client.session.inbox.cancel(
      { sessionID: run.sessionID, inboxID: inboxId },
      { signal: AbortSignal.timeout(REQUEST_TIMEOUT) },
    );
    run.pendingInbox.delete(inboxId);
  }

  async replyPermission(
    chatId: string,
    requestId: string,
    decision: 'once' | 'always' | 'reject',
    message?: string,
  ): Promise<void> {
    const run = this.runs.get(chatId);
    const client = run?.client ?? (await waitFor(this.connect(), AbortSignal.timeout(REQUEST_TIMEOUT)));
    const sessionID = run?.sessionID ?? this.store.getState().openCodeSessions[chatId];
    if (!sessionID) throw new Error('Сессия OpenCode не найдена');
    await client.permission.reply(
      { sessionID, requestID: requestId, decision, ...(message ? { message } : {}) },
      { signal: AbortSignal.timeout(REQUEST_TIMEOUT) },
    );
    const meta = run?.pendingPermissions.get(requestId);
    run?.pendingPermissions.delete(requestId);
    run?.emit?.({
      id: crypto.randomUUID(),
      ts: Date.now(),
      type: 'question_resolved',
      requestId,
      kind: 'permission',
      status: decision === 'always' ? 'approved_always' : decision === 'once' ? 'approved' : 'rejected',
      ...(meta ? { question: meta.action } : {}),
      answerSummary:
        decision === 'always'
          ? 'Разрешено всегда'
          : decision === 'once'
            ? 'Разрешено один раз'
            : 'Отклонено',
    });
    if (run && run.pendingPermissions.size === 0 && run.pendingForms.size === 0) {
      run.emit?.({ id: crypto.randomUUID(), ts: Date.now(), type: 'status', state: 'thinking' });
    }
  }

  async replyForm(
    chatId: string,
    formId: string,
    answer: Record<string, string | number | boolean | string[]>,
    answerSummary?: string,
  ): Promise<void> {
    const run = this.runs.get(chatId);
    const client = run?.client ?? (await waitFor(this.connect(), AbortSignal.timeout(REQUEST_TIMEOUT)));
    const sessionID = run?.sessionID ?? this.store.getState().openCodeSessions[chatId];
    if (!sessionID) throw new Error('Сессия OpenCode не найдена');
    await client.session.form.reply(
      { sessionID, formID: formId, answer },
      { signal: AbortSignal.timeout(REQUEST_TIMEOUT) },
    );
    const meta = run?.pendingForms.get(formId);
    run?.pendingForms.delete(formId);
    run?.emit?.({
      id: crypto.randomUUID(),
      ts: Date.now(),
      type: 'question_resolved',
      requestId: formId,
      kind: 'question',
      status: 'answered',
      ...(meta ? { question: meta.title } : {}),
      ...(answerSummary ? { answerSummary } : {}),
    });
    if (run && run.pendingPermissions.size === 0 && run.pendingForms.size === 0) {
      run.emit?.({ id: crypto.randomUUID(), ts: Date.now(), type: 'status', state: 'thinking' });
    }
  }

  async cancelForm(chatId: string, formId: string, message?: string): Promise<void> {
    const run = this.runs.get(chatId);
    const client = run?.client ?? (await waitFor(this.connect(), AbortSignal.timeout(REQUEST_TIMEOUT)));
    const sessionID = run?.sessionID ?? this.store.getState().openCodeSessions[chatId];
    if (!sessionID) throw new Error('Сессия OpenCode не найдена');
    await client.session.form.cancel(
      { sessionID, formID: formId, ...(message ? { message } : {}) },
      { signal: AbortSignal.timeout(REQUEST_TIMEOUT) },
    );
    const meta = run?.pendingForms.get(formId);
    run?.pendingForms.delete(formId);
    run?.emit?.({
      id: crypto.randomUUID(),
      ts: Date.now(),
      type: 'question_resolved',
      requestId: formId,
      kind: 'question',
      status: 'cancelled',
      ...(meta ? { question: meta.title } : {}),
      answerSummary: 'Отменено',
    });
    if (run && run.pendingPermissions.size === 0 && run.pendingForms.size === 0) {
      run.emit?.({ id: crypto.randomUUID(), ts: Date.now(), type: 'status', state: 'thinking' });
    }
  }

  async listPending(chatId: string, cwd: string): Promise<Array<Extract<AgentEvent, { type: 'question' }>>> {
    const sessionID = this.store.getState().openCodeSessions[chatId];
    if (!sessionID) return [];
    const client = await waitFor(this.connect(), AbortSignal.timeout(REQUEST_TIMEOUT));
    const signal = AbortSignal.timeout(10_000);
    await this.checked(client, sessionID, cwd, signal);
    const [forms, perms] = await Promise.all([
      client.session.form.list({ sessionID }, { signal }).catch(() => []),
      client.permission.list({ sessionID }, { signal }).catch(() => []),
    ]);
    const out: Array<Extract<AgentEvent, { type: 'question' }>> = [];
    for (const form of forms) {
      out.push(mapFormToQuestionEvent(form as unknown as FormInfo1, { id: `pending-form-${form.id}`, ts: Date.now() }));
    }
    for (const perm of perms) {
      if ('id' in perm && 'action' in perm) {
        const p = perm as { id: string; action: string; resources?: string[]; message?: string; save?: string[] };
        out.push({
          id: `pending-perm-${p.id}`,
          ts: Date.now(),
          type: 'question',
          requestId: p.id,
          kind: 'permission',
          header: 'Запрос разрешения',
          question: p.message || `Разрешить действие: ${p.action}`,
          resources: p.resources ?? [],
          allowAlways: Boolean(p.save && p.save.length > 0),
        });
      }
    }
    return out;
  }

  async models(directory: string) {
    const client = await waitFor(this.connect(), AbortSignal.timeout(REQUEST_TIMEOUT));
    const signal = AbortSignal.timeout(15_000);
    const models = await fetchEnabledChatModels(client, directory, signal);
    if (!models.length) throw new Error('Подключи провайдера в OpenCode и обнови список моделей.');
    const options: Array<{
      id: string;
      label: string;
      contextWindow?: number;
      efforts?: string[];
    }> = [
      { id: '', label: 'OpenCode · по умолчанию' },
    ];
    for (const m of models) {
      const id = `${m.providerID}/${m.id}`;
      const contextWindow =
        typeof m.limit?.context === 'number' && m.limit.context > 0
          ? Math.round(m.limit.context)
          : undefined;
      const efforts = m.variants.length > 0 ? m.variants.map((v) => v.id) : undefined;
      options.push({
        id,
        label: id,
        ...(contextWindow ? { contextWindow } : {}),
        ...(efforts ? { efforts } : {}),
      });
      for (const variant of m.variants) {
        const key = `${id}#${variant.id}`;
        options.push({ id: key, label: key, ...(contextWindow ? { contextWindow } : {}) });
      }
    }
    return options;
  }

  async commands(cwd: string) {
    const client = await waitFor(this.connect(), AbortSignal.timeout(REQUEST_TIMEOUT));
    return configuredCommands(client, cwd, AbortSignal.timeout(REQUEST_TIMEOUT));
  }

  // Several local chats can resume the same native session. Protect it even
  // during connection setup and interrupt, when session.active() can be empty.
  private inUse(sessionID: string) {
    if (this.managing.has(sessionID)) return true;
    const saved = this.store.getState().openCodeSessions;
    for (const chatId of this.runs.keys()) {
      if (saved[chatId] === sessionID) return true;
    }
    return false;
  }

  async sessions(cwd: string, archived: boolean, search: string) {
    const client = await waitFor(this.connect(), AbortSignal.timeout(REQUEST_TIMEOUT));
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT);
    const query = search.trim();
    const needle = query.toLowerCase();
    const rows: SessionInfo[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.session.list(cursor ? { cursor } : {
        directory: cwd, archived, search: query || undefined, order: 'desc', limit: 100,
      }, { signal });
      for (const session of page.data) {
        if (!sameDirectory(session.location.directory, cwd) || (session.time.archived != null) !== archived) continue;
        if (needle && !session.title?.toLowerCase().includes(needle)) continue;
        rows.push(session);
      }
      cursor = page.cursor?.next ?? undefined;
    } while (cursor);
    const active = await activeSessions(client, signal);
    return rows.map(({ id, title, time }) => ({
      id, title: title?.trim() || 'Без названия', updated: time.updated,
      busy: Object.hasOwn(active, id) || this.inUse(id),
    }));
  }

  private async checked(client: OpenCodeClient, sessionID: string, cwd: string, signal: AbortSignal, allowArchived = false) {
    const session = await client.session.get({ sessionID }, { signal });
    if (session.id !== sessionID || !sameDirectory(session.location.directory, cwd) ||
        (!allowArchived && session.time.archived != null)) {
      throw new Error('Сессия перенесена или в архиве. Начни новый чат.');
    }
    return session;
  }

  async manage(cwd: string, input: OpenCodeSessionAction): Promise<void> {
    const { action, sessionId: sessionID } = input;
    if (typeof sessionID !== 'string' || !/^[\w-]+$/.test(sessionID)) throw new Error('Выбери сессию OpenCode');
    if (this.inUse(sessionID)) throw new Error('Сессия OpenCode уже занята');
    const attach = action === 'resume' || action === 'fork';
    const chatId = attach ? input.chatId : undefined;
    if (attach && (typeof chatId !== 'string' || !/^sess_[\w-]+$/.test(chatId) || chatId === sessionID ||
        Object.hasOwn(this.store.getState().openCodeSessions, chatId) || this.runs.has(chatId) || this.attaching.has(chatId))) {
      throw new Error('Нужен новый локальный чат OpenCode');
    }
    this.managing.add(sessionID);
    if (chatId) this.attaching.add(chatId);
    try {
      const client = await waitFor(this.connect(), AbortSignal.timeout(REQUEST_TIMEOUT));
      const signal = AbortSignal.timeout(REQUEST_TIMEOUT);
      // Never trust the browser's earlier snapshot: a session may have moved,
      // started running in another client, or been archived since selection.
      await this.checked(client, sessionID, cwd, signal, !attach);
      const active = await activeSessions(client, signal);
      if (Object.hasOwn(active, sessionID)) throw new Error('Сессия OpenCode уже занята');
      if (chatId) {
        let target = sessionID;
        if (action === 'fork') {
          const fork = await client.session.fork({ sessionID }, { signal });
          if (!fork.id || fork.id === sessionID || !sameDirectory(fork.location.directory, cwd) ||
              fork.time.archived != null || this.inUse(fork.id) || Object.hasOwn(active, fork.id)) {
            throw new Error('Не удалось открыть копию в этом worktree');
          }
          target = fork.id;
        }
        this.store.setOpenCodeSession(chatId, target);
      } else if (action === 'rename') {
        const title = input.title?.trim();
        if (!title) throw new Error('Введи название сессии');
        await client.session.update({ sessionID, title }, { signal });
      } else if (action === 'archive' || action === 'restore') {
        await client.session.update({ sessionID, archived: action === 'archive' }, { signal });
      } else {
        throw new Error('Неизвестное действие OpenCode');
      }
    } finally {
      this.managing.delete(sessionID);
      if (chatId) this.attaching.delete(chatId);
    }
  }

  async history(chatId: string, cwd: string) {
    const sessionID = this.store.getState().openCodeSessions[chatId];
    if (!sessionID) return [];
    const client = await waitFor(this.connect(), AbortSignal.timeout(REQUEST_TIMEOUT));
    if (this.store.getState().openCodeSessions[chatId] !== sessionID) return [];
    await this.checked(client, sessionID, cwd, AbortSignal.timeout(10_000));
    const { data } = await client.message.list({ sessionID, limit: 100, order: 'desc' },
      { signal: AbortSignal.timeout(10_000) });
    if (this.store.getState().openCodeSessions[chatId] !== sessionID) return [];
    return historyEvents(data.slice().reverse());
  }

  reset(chatId: string): void {
    if (this.runs.has(chatId) || this.attaching.has(chatId)) throw new Error('Сначала останови агента');
    this.store.setOpenCodeSession(chatId, null);
  }

  async run(
    chatId: string, cwd: string, text: string, selected: string | undefined,
    emit: (event: AgentEvent) => void,
    attachments?: SavedAttachment[],
    share?: ThreadTarget,
    contextTurns?: ConversationTurn[],
  ): Promise<void> {
    const saved = this.store.getState().openCodeSessions[chatId];
    if (this.runs.has(chatId) || this.attaching.has(chatId) || (saved && this.inUse(saved))) {
      throw new Error('OpenCode уже работает в этом worktree');
    }
    const run: Run = {
      controller: new AbortController(),
      share,
      emit,
      pendingInbox: new Map(),
      pendingPermissions: new Map(),
      pendingForms: new Map(),
      jobs: new Map(),
    };
    this.runs.set(chatId, run);
    const signal = run.controller.signal;
    const status = (state: AgentStatus, error?: string) =>
      emit({
        type: 'status',
        state,
        ...(error ? { error } : {}),
        id: crypto.randomUUID(),
        ts: Date.now(),
      });
    const request = () => {
      signal.throwIfAborted();
      return { signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT)]) };
    };
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let executing = false;
    let failed = false;
    let failureError: string | undefined;
    try {
      status('thinking');
      const client = await waitFor(this.connect(), request().signal);
      const location = { directory: cwd };
      const slash = /^\/([^/\s]\S*)(?:\s+([\s\S]*))?$/.exec(text);
      const command = slash && (await configuredCommands(client, cwd, request().signal)).some(({ name }) => name === slash[1])
        ? { name: slash[1], text: slash[2] ?? '' } : undefined;
      if (text.startsWith('//')) text = text.slice(1);
      let model: ModelRef;
      if (selected) {
        model = modelRef(selected);
      } else {
        let { data } = await client.model.default({ location }, request());
        if (!data || !data.enabled) {
          // On a freshly started service, model.default can return null until providers finish loading.
          await fetchEnabledChatModels(client, cwd, request().signal).catch(() => []);
          const refreshed = await client.model.default({ location }, request()).catch(() => ({ data: null }));
          data = refreshed.data;
        }
        if (!data || !data.enabled) throw new Error('Выбери доступную модель OpenCode');
        model = { providerID: data.providerID, id: data.id };
      }
      const previous = saved ? await this.checked(client, saved, cwd, request().signal) : undefined;
      signal.throwIfAborted();
      const session = previous ?? await client.session.create({ location, model, title: 'PartyVibeIDE' }, request());
      signal.throwIfAborted();
      const sessionID = session.id;
      if (!previous) {
        if (!sessionID || !sameDirectory(session.location.directory, cwd) || session.time.archived != null) {
          throw new Error('Не удалось создать сессию в этом worktree');
        }
        this.store.setOpenCodeSession(chatId, sessionID);
      } else {
        // Every binding, including the original worktree ID, may be running
        // in another client even when session.get() has no busy timestamp.
        const active = await activeSessions(client, request().signal);
        if (Object.hasOwn(active, sessionID)) throw new Error('Сессия OpenCode уже занята');
        if (session.model?.id !== model.id || session.model.providerID !== model.providerID ||
            session.model.variant !== model.variant) {
          await client.session.switchModel({ sessionID, model }, request());
          signal.throwIfAborted();
        }
      }
      const tools = new Map<string, string>();
      const lengths = new Map<string, number>();
      let hasTextOutput = false;
      let hasToolActivity = false;
      let hasReasoningOutput = false;
      let lastKnownContextTokens: number | undefined;
      const modelIdStr = `${model.providerID}/${model.id}`;
      // The feed opens on iteration. Bound the handshake, then watch transport
      // activity (including keepalives), not the duration of a model response.
      const watch = (ms: number) => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => run.controller.abort(new Error('Нет связи с OpenCode')), ms);
      };
      watch(REQUEST_TIMEOUT);
      const events = client.event.subscribe({
        signal,
        onActivity: () => { if (run.sessionID) watch(STREAM_IDLE_TIMEOUT); },
        types: [
          'session.text.delta', 'session.text.ended', 'session.reasoning.delta',
          'session.usage.updated', 'session.compaction.ended',
          'session.tool.input.started',
          'session.tool.called', 'session.tool.success', 'session.tool.failed',
          'permission.asked', 'permission.replied',
          'form.created', 'form.replied', 'form.cancelled',
          'session.inbox.enqueued', 'session.inbox.delivered', 'session.inbox.cancelled', 'session.inbox.delivery.changed',
          'experimental.job.updated',
          'session.execution.failed', 'session.execution.succeeded', 'session.execution.interrupted',
        ],
      });
      for await (const event of events) {
        if (signal.aborted) break;
        if (event.type === 'server.connected') {
          if (run.sessionID) continue;
          run.client = client;
          run.sessionID = sessionID;
          watch(STREAM_IDLE_TIMEOUT);
          // V2 accepts commands with a 204, not an inbox message. Acknowledge
          // only after success, using the typed command, never its expansion.
          const inlineFiles = attachments
            ?.filter((att) => att.kind === 'image' && Boolean(att.dataUrl))
            .map((att) => ({
              uri: att.dataUrl!,
              source: { type: 'inline' as const },
              name: att.name,
            }));
          const files = inlineFiles && inlineFiles.length > 0 ? inlineFiles : undefined;
          const nonImagePaths = attachments
            ?.filter((att) => att.kind === 'file')
            .map((att) => att.filePath) ?? [];
          const basePromptText =
            nonImagePaths.length > 0
              ? buildPromptWithAttachments(text, nonImagePaths)
              : text.trim() || (files ? DEFAULT_IMAGE_ONLY_PROMPT : attachments?.length ? DEFAULT_ATTACHMENT_ONLY_PROMPT : text);
          const promptText =
            !previous && contextTurns?.length && basePromptText
              ? buildPromptWithConversationContext(basePromptText, contextTurns)
              : basePromptText;
          const isManualCompact =
            text.trim().toLowerCase() === '/compact' && !files && nonImagePaths.length === 0;
          if (isManualCompact) {
            await client.session.compact({ sessionID }, request());
            signal.throwIfAborted();
            executing = true;
            continue;
          }
          const message = command && !files && nonImagePaths.length === 0
            ? await client.session.command({ sessionID, ...command }, request())
            : await client.session.prompt(
                { sessionID, text: promptText, ...(files ? { files } : {}) },
                request(),
              );
          signal.throwIfAborted();
          executing = true;
          const { imagePreviews, fileAttachments } = splitSavedAttachmentsForEvent(attachments);
          emit({
            type: 'user_message',
            id: message?.id ?? crypto.randomUUID(),
            ts: message?.time.created ?? Date.now(),
            text,
            ...(imagePreviews.length > 0 ? { attachments: imagePreviews } : {}),
            ...(fileAttachments.length > 0 ? { fileAttachments } : {}),
          });
          continue;
        }
        if (event.type === 'session.usage.updated') {
          if (event.data.sessionID !== sessionID || !run.sessionID) continue;
          const total = tokenUsageTotal(event.data.tokens);
          if (total !== undefined) {
            lastKnownContextTokens = total;
            emit({
              id: event.id,
              ts: event.created,
              type: 'context_usage',
              usedTokens: total,
              inputTokens: Math.round(event.data.tokens.input),
              outputTokens: Math.round(event.data.tokens.output),
              cacheReadTokens: Math.round(event.data.tokens.cache.read),
              cacheWriteTokens: Math.round(event.data.tokens.cache.write),
              reasoningTokens: Math.round(event.data.tokens.reasoning),
              model: modelIdStr,
            });
          }
          continue;
        }
        if (event.type === 'session.compaction.ended') {
          if (event.data.sessionID !== sessionID || !run.sessionID) continue;
          const postTokens = tokenUsageTotal(event.data.tokens);
          const preTokens = lastKnownContextTokens;
          if (postTokens !== undefined) lastKnownContextTokens = postTokens;
          emit({
            id: event.id,
            ts: event.created,
            type: 'context_compaction',
            trigger: event.data.reason === 'manual' ? 'manual' : 'auto',
            ...(preTokens !== undefined ? { preTokens } : {}),
            ...(postTokens !== undefined ? { postTokens } : {}),
            ...(event.data.text?.trim() ? { summary: event.data.text.trim() } : {}),
          });
          if (postTokens !== undefined) {
            emit({
              id: `${event.id}:usage`,
              ts: event.created,
              type: 'context_usage',
              usedTokens: postTokens,
              ...(event.data.tokens ? {
                inputTokens: Math.round(event.data.tokens.input),
                outputTokens: Math.round(event.data.tokens.output),
                cacheReadTokens: Math.round(event.data.tokens.cache.read),
                cacheWriteTokens: Math.round(event.data.tokens.cache.write),
                reasoningTokens: Math.round(event.data.tokens.reasoning),
              } : {}),
              model: modelIdStr,
            });
          }
          continue;
        }
        if (event.type === 'experimental.job.updated') {
          if (event.data.info.sessionID !== sessionID || !run.sessionID) continue;
          const mapped = mapJobToBackgroundTask(event.data.info, { model: model?.id });
          run.jobs.set(mapped.id, mapped);
          emit({
            id: event.id,
            ts: event.created,
            type: 'background_tasks',
            tasks: Array.from(run.jobs.values()),
          });
          continue;
        }
        if (event.type === 'form.created') {
          if (event.data.form.sessionID !== sessionID || !run.sessionID) continue;
          hasToolActivity = true;
          const qEvent = mapFormToQuestionEvent(event.data.form, { id: event.id, ts: event.created });
          run.pendingForms.set(event.data.form.id, { title: event.data.form.title || qEvent.question });
          status('waiting_input');
          emit(qEvent);
          continue;
        }
        if (event.data.sessionID !== sessionID || !run.sessionID) continue;
        const base = { id: event.id, ts: event.created };
        switch (event.type) {
          case 'session.text.delta':
          case 'session.text.ended': {
            const part = event.data;
            const messageId = `${part.assistantMessageID}:${part.ordinal}`;
            const length = lengths.get(messageId) ?? 0;
            const delta = 'delta' in part ? part.delta : part.text.slice(length);
            lengths.set(messageId, length + delta.length);
            if (delta.trim().length > 0) hasTextOutput = true;
            emit({ ...base, type: 'assistant_text', messageId, delta, done: 'text' in part });
            break;
          }
          case 'session.reasoning.delta': {
            const part = event.data;
            const messageId = `${part.assistantMessageID}:r:${part.ordinal}`;
            if (part.delta) {
              if (part.delta.trim().length > 0) hasReasoningOutput = true;
              emit({ ...base, type: 'thinking', messageId, delta: part.delta, collapsed: true });
            }
            break;
          }
          case 'session.tool.input.started':
            tools.set(event.data.id, event.data.name);
            break;
          case 'session.tool.called': {
            hasToolActivity = true;
            status('tool_running');
            const toolName = tools.get(event.data.id) ?? 'tool';
            const inputSummary = summarizeToolInput(event.data.input);
            emit({ ...base, type: 'tool_call', callId: event.data.id,
              name: toolName, inputSummary, status: 'running' });
            const todos = extractTodoItemsFromToolInput(toolName, event.data.input);
            if (todos) {
              emit({ id: crypto.randomUUID(), ts: event.created, type: 'todo_list', items: todos });
            }
            const bgTask = extractBackgroundTaskFromToolCall(
              toolName,
              event.data.input,
              event.data.id,
              'running',
              event.created,
              { model: model?.id, agentType: 'opencode' },
            );
            if (bgTask && !run.jobs.has(bgTask.id)) {
              run.jobs.set(bgTask.id, bgTask);
              emit({
                id: crypto.randomUUID(),
                ts: event.created,
                type: 'background_tasks',
                tasks: Array.from(run.jobs.values()),
              });
            }
            break;
          }
          case 'session.tool.success':
          case 'session.tool.failed': {
            const failed = event.type === 'session.tool.failed';
            emit({ ...base, type: 'tool_result', callId: event.data.id,
              exitCode: failed ? 1 : 0, outputSnippet: failed ? 'Ошибка инструмента' : 'Готово' });
            const existingJob = run.jobs.get(event.data.id);
            if (existingJob && existingJob.status === 'running') {
              run.jobs.set(event.data.id, {
                ...existingJob,
                status: failed ? 'error' : 'completed',
                completedAt: event.created,
              });
              emit({
                id: crypto.randomUUID(),
                ts: event.created,
                type: 'background_tasks',
                tasks: Array.from(run.jobs.values()),
              });
            }
            status('thinking');
            break;
          }
          case 'permission.asked': {
            hasToolActivity = true;
            status('waiting_approval');
            if (this.options.interactiveQuestions) {
              run.pendingPermissions.set(event.data.id, {
                action: event.data.action,
                resources: event.data.resources,
              });
              emit({
                ...base,
                type: 'question',
                requestId: event.data.id,
                kind: 'permission',
                header: 'Запрос разрешения',
                question: event.data.message || `Разрешить действие: ${event.data.action}`,
                resources: event.data.resources,
                allowAlways: Boolean(event.data.save && event.data.save.length > 0),
              });
            } else {
              const approved = await waitFor(this.approve(cwd, event.data.action, event.data.resources), signal);
              await client.permission.reply({ sessionID, requestID: event.data.id,
                decision: approved ? 'once' : 'reject' }, request());
              signal.throwIfAborted();
              status('thinking');
            }
            break;
          }
          case 'permission.replied': {
            if (run.pendingPermissions.delete(event.data.requestID)) {
              emit({
                ...base,
                type: 'question_resolved',
                requestId: event.data.requestID,
                kind: 'permission',
                status:
                  event.data.reply === 'always'
                    ? 'approved_always'
                    : event.data.reply === 'once'
                      ? 'approved'
                      : 'rejected',
              });
            }
            if (run.pendingPermissions.size === 0 && run.pendingForms.size === 0) {
              status('thinking');
            }
            break;
          }
          case 'form.replied': {
            if (run.pendingForms.delete(event.data.id)) {
              emit({
                ...base,
                type: 'question_resolved',
                requestId: event.data.id,
                kind: 'question',
                status: 'answered',
              });
            }
            if (run.pendingPermissions.size === 0 && run.pendingForms.size === 0) {
              status('thinking');
            }
            break;
          }
          case 'form.cancelled': {
            if (run.pendingForms.delete(event.data.id)) {
              emit({
                ...base,
                type: 'question_resolved',
                requestId: event.data.id,
                kind: 'question',
                status: 'cancelled',
              });
            }
            if (run.pendingPermissions.size === 0 && run.pendingForms.size === 0) {
              status('thinking');
            }
            break;
          }
          case 'session.inbox.enqueued': {
            const payload = event.data.item.payload;
            const textVal = 'text' in payload && typeof payload.text === 'string' ? payload.text : '';
            this.options.onInboxEvent?.(chatId, {
              type: 'enqueued',
              inboxId: event.data.inboxID,
              delivery: event.data.item.delivery,
              text: textVal,
            });
            break;
          }
          case 'session.inbox.delivered': {
            const entry = run.pendingInbox.get(event.data.inboxID);
            if (entry) {
              run.pendingInbox.delete(event.data.inboxID);
              emit({
                id: event.data.inboxID,
                ts: event.created,
                type: 'user_message',
                text: entry.text,
                delivery: entry.delivery,
                ...(entry.previewAttachments.length > 0 ? { attachments: entry.previewAttachments } : {}),
                ...(entry.fileAttachments.length > 0 ? { fileAttachments: entry.fileAttachments } : {}),
              });
            }
            this.options.onInboxEvent?.(chatId, {
              type: 'delivered',
              inboxId: event.data.inboxID,
            });
            break;
          }
          case 'session.inbox.cancelled': {
            run.pendingInbox.delete(event.data.inboxID);
            this.options.onInboxEvent?.(chatId, {
              type: 'cancelled',
              inboxId: event.data.inboxID,
            });
            break;
          }
          case 'session.inbox.delivery.changed': {
            const entry = run.pendingInbox.get(event.data.inboxID);
            if (entry) entry.delivery = event.data.delivery;
            this.options.onInboxEvent?.(chatId, {
              type: 'delivery_changed',
              inboxId: event.data.inboxID,
              delivery: event.data.delivery,
            });
            break;
          }
          case 'session.execution.failed': {
            executing = false;
            const err = event.data.error;
            const message = err.message?.trim();
            const withStatus =
              err.status && (!message || !message.includes(String(err.status)))
                ? `HTTP ${err.status}${message ? `: ${message}` : ''}`
                : message;
            throw new Error(withStatus || 'OpenCode execution failed');
          }
          case 'session.execution.interrupted':
            return;
          case 'session.execution.succeeded': {
            if (!hasTextOutput && !hasToolActivity) {
              const fallbackMsg = hasReasoningOutput
                ? 'OpenCode завершил ход только с рассуждениями без итогового текста. Попробуй уточнить запрос или выбрать другую модель.'
                : 'OpenCode завершил запрос без ответа (модель не вернула содержимое). Попробуй повторить запрос или выбрать другую модель.';
              emit({
                ...base,
                type: 'assistant_text',
                messageId: `empty-${event.id}`,
                delta: fallbackMsg,
                done: true,
              });
            }
            return;
          }
        }
      }
      throw new Error('Связь с OpenCode прервана');
    } catch (error) {
      // The HTTP client can wrap a local abort in a transport error.
      if (signal.aborted && signal.reason?.name === 'AbortError') return;
      const failure = signal.aborted ? signal.reason : error;
      failed = true;
      failureError = failure instanceof Error ? failure.message : String(failure);
      if (executing) this.stop(chatId);
      throw failure;
    } finally {
      clearTimeout(watchdog);
      run.controller.abort();
      // Don't let a delayed interrupt cancel the next turn in the same session.
      if (run.interrupting) await run.interrupting;
      if (this.runs.get(chatId) === run) {
        this.runs.delete(chatId);
        if (failed) {
          status('error', failureError || undefined);
        } else {
          status('idle');
        }
      }
    }
  }

  stop(chatId: string): void {
    const run = this.runs.get(chatId);
    if (!run) return;
    run.controller.abort();
    if (run.sessionID && run.client) {
      run.interrupting ??= run.client.session.interrupt({ sessionID: run.sessionID },
        { signal: AbortSignal.timeout(5_000) }).catch(() => {});
    }
  }

  async releaseIdleServer(): Promise<void> {
    if (this.runs.size > 0 || this.attaching.size > 0 || !this.privateServer) return;
    await this.privateServer.stopAndWait();
  }

  stopAll(): void {
    for (const id of this.runs.keys()) this.stop(id);
    this.privateServer?.stop();
  }
}
