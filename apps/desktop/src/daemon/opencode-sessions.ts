import { OpenCode, type ModelRef, type OpenCodeClient, type SessionInfo, type SessionMessageInfo } from '@opencode/client';
import { Service } from '@opencode/client/service';
import { DEFAULT_IMAGE_ONLY_PROMPT, resolveAgentLaunch } from '@partyvibe/agent-adapters';
import { isSafeImageDataUrl, type AgentEvent, type AgentStatus } from '@partyvibe/shared';
import { isAbsolute, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { OpenCodeSessionAction } from '../preload/collaboration';
import type { SavedAttachment } from './attachments';
import type { LocalStateStore } from './store';

const REQUEST_TIMEOUT = 20_000;
const STREAM_IDLE_TIMEOUT = 60_000;

async function localClient(): Promise<OpenCodeClient> {
  const executable = await resolveAgentLaunch('opencode');
  const endpoint = await Service.ensure({
    // Windows npm installs can expose only a .cmd shim. Pass no user input to it.
    command: executable.useShell
      ? [process.env.ComSpec || 'cmd.exe', '/d', '/c', executable.file, 'serve', '--service']
      : [executable.file, 'serve', '--service'],
    env: Object.fromEntries(Object.entries(executable.env)
      .filter((entry): entry is [string, string] => entry[1] !== undefined)),
  });
  return OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) });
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

export function modelRef(value: string): ModelRef {
  const [name, variant, extra] = value.trim().split('#');
  const slash = name.indexOf('/');
  if (slash < 1 || !name.slice(slash + 1).trim() || variant?.trim() === '' || extra !== undefined) {
    throw new Error('Формат модели: provider/model#variant');
  }
  return { providerID: name.slice(0, slash), id: name.slice(slash + 1), ...(variant && { variant }) };
}

export function historyEvents(messages: SessionMessageInfo[]): AgentEvent[] {
  const events: AgentEvent[] = [];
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
  }
  return events;
}

type Run = {
  controller: AbortController;
  client?: OpenCodeClient;
  sessionID?: string;
  interrupting?: Promise<unknown>;
};

export class OpenCodeSessions {
  private readonly runs = new Map<string, Run>();
  private readonly managing = new Set<string>();
  private readonly attaching = new Set<string>();

  constructor(
    private readonly store: LocalStateStore,
    private readonly approve: (cwd: string, action: string, resources: string[]) => Promise<boolean>,
    private readonly connect = localClient,
  ) {}

  async models(directory: string) {
    const client = await waitFor(this.connect(), AbortSignal.timeout(REQUEST_TIMEOUT));
    const signal = AbortSignal.timeout(12_000);
    const list = async () => {
      const { data } = await client.model.list({ location: { directory }, types: ['chat'] }, { signal });
      return data.filter((m) => m.enabled && (!m.type || m.type === 'chat'));
    };
    let models = await list();
    if (!models.length) {
      // A freshly started local service can reply before its providers are ready.
      await delay(750, undefined, { signal });
      models = await list();
    }
    if (!models.length) throw new Error('Подключи провайдера в OpenCode и обнови список моделей.');
    const options = [{ id: '', label: 'OpenCode · по умолчанию' }];
    for (const m of models) {
      const id = `${m.providerID}/${m.id}`;
      options.push({ id, label: id });
      for (const variant of m.variants) {
        const key = `${id}#${variant.id}`;
        options.push({ id: key, label: key });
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
  ): Promise<void> {
    const saved = this.store.getState().openCodeSessions[chatId];
    if (this.runs.has(chatId) || this.attaching.has(chatId) || (saved && this.inUse(saved))) {
      throw new Error('OpenCode уже работает в этом worktree');
    }
    const run: Run = { controller: new AbortController() };
    this.runs.set(chatId, run);
    const signal = run.controller.signal;
    const status = (state: AgentStatus) =>
      emit({ type: 'status', state, id: crypto.randomUUID(), ts: Date.now() });
    const request = () => {
      signal.throwIfAborted();
      return { signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT)]) };
    };
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let executing = false;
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
        const { data } = await client.model.default({ location }, request());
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
          'session.text.delta', 'session.text.ended', 'session.tool.input.started',
          'session.tool.called', 'session.tool.success', 'session.tool.failed', 'permission.asked',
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
          const files = attachments?.length
            ? attachments.map((att) => ({
                uri: att.dataUrl,
                source: { type: 'inline' as const },
                name: att.name,
              }))
            : undefined;
          const promptText = text.trim() || (files ? DEFAULT_IMAGE_ONLY_PROMPT : text);
          const message = command && !files
            ? await client.session.command({ sessionID, ...command }, request())
            : await client.session.prompt(
                { sessionID, text: promptText, ...(files ? { files } : {}) },
                request(),
              );
          signal.throwIfAborted();
          executing = true;
          const previewAttachments = attachments?.map((att) => att.previewDataUrl) ?? [];
          emit({
            type: 'user_message',
            id: message?.id ?? crypto.randomUUID(),
            ts: message?.time.created ?? Date.now(),
            text,
            ...(previewAttachments.length > 0 ? { attachments: previewAttachments } : {}),
          });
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
            emit({ ...base, type: 'assistant_text', messageId, delta, done: 'text' in part });
            break;
          }
          case 'session.tool.input.started':
            tools.set(event.data.id, event.data.name);
            break;
          case 'session.tool.called':
            status('tool_running');
            emit({ ...base, type: 'tool_call', callId: event.data.id,
              name: tools.get(event.data.id) ?? 'tool', inputSummary: '', status: 'running' });
            break;
          case 'session.tool.success':
          case 'session.tool.failed': {
            const failed = event.type === 'session.tool.failed';
            emit({ ...base, type: 'tool_result', callId: event.data.id,
              exitCode: failed ? 1 : 0, outputSnippet: failed ? 'Ошибка инструмента' : 'Готово' });
            status('thinking');
            break;
          }
          case 'permission.asked': {
            status('waiting_approval');
            const approved = await waitFor(this.approve(cwd, event.data.action, event.data.resources), signal);
            await client.permission.reply({ sessionID, requestID: event.data.id,
              decision: approved ? 'once' : 'reject' }, request());
            signal.throwIfAborted();
            status('thinking');
            break;
          }
          case 'session.execution.failed':
            executing = false;
            throw new Error(event.data.error.message);
          case 'session.execution.interrupted':
          case 'session.execution.succeeded':
            return;
        }
      }
      throw new Error('Связь с OpenCode прервана');
    } catch (error) {
      // The HTTP client can wrap a local abort in a transport error.
      if (signal.aborted && signal.reason.name === 'AbortError') return;
      const failure = signal.aborted ? signal.reason : error;
      if (executing) this.stop(chatId);
      throw failure;
    } finally {
      clearTimeout(watchdog);
      run.controller.abort();
      // Don't let a delayed interrupt cancel the next turn in the same session.
      if (run.interrupting) await run.interrupting;
      if (this.runs.get(chatId) === run) {
        this.runs.delete(chatId);
        status('idle');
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

  stopAll(): void {
    for (const id of this.runs.keys()) this.stop(id);
  }
}
