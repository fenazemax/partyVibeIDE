import { OpenCode, type OpenCodeClient, type SessionMessageInfo } from '@opencode/client';
import { Service } from '@opencode/client/service';
import { resolveAgentExecutable } from '@partyvibe/agent-adapters';
import type { AgentEvent, AgentStatus } from '@partyvibe/shared';
import { resolve } from 'node:path';
import type { LocalStateStore } from './store';

async function localClient(): Promise<OpenCodeClient> {
  const executable = resolveAgentExecutable('opencode');
  const endpoint = await Service.ensure({ command: [executable.file, 'serve', '--service'] });
  return OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) });
}

export function modelRef(value: string) {
  const [name, variant] = value.split('#');
  const slash = name.indexOf('/');
  if (slash < 1 || slash === name.length - 1) throw new Error('Формат модели: provider/model#variant');
  return { providerID: name.slice(0, slash), id: name.slice(slash + 1), ...(variant && { variant }) };
}

export function historyEvents(messages: SessionMessageInfo[]): AgentEvent[] {
  const events: AgentEvent[] = [];
  for (const msg of messages) {
    const ts = msg.time.created;
    if (msg.type === 'user') events.push({ type: 'user_message', id: msg.id, ts, text: msg.text });
    if (msg.type !== 'assistant') continue;
    msg.content.forEach((part, index) => {
      const id = `${msg.id}:${index}`;
      if (part.type === 'text') {
        events.push({ type: 'assistant_text', id, ts, messageId: id, delta: part.text, done: true });
      } else if (part.type === 'tool') {
        events.push({ type: 'tool_call', id, ts, callId: part.id, name: part.name, inputSummary: '',
          status: part.state.status === 'completed' ? 'done' : 'error' });
      }
    });
  }
  return events;
}

type Run = { controller: AbortController; client?: OpenCodeClient; sessionID?: string };

export class OpenCodeSessions {
  private readonly runs = new Map<string, Run>();

  constructor(
    private readonly store: LocalStateStore,
    private readonly approve: (cwd: string, action: string, resources: string[]) => Promise<boolean>,
    private readonly connect = localClient,
  ) {}

  async models(directory: string) {
    const client = await this.connect();
    const { data } = await client.model.list({ location: { directory }, types: ['chat'] },
      { signal: AbortSignal.timeout(12_000) });
    const options = [{ id: '', label: 'OpenCode · по умолчанию' }];
    for (const m of data) {
      if (!m.enabled || (m.type && m.type !== 'chat')) continue;
      const id = `${m.providerID}/${m.id}`;
      options.push({ id, label: id });
      for (const variant of m.variants) {
        const key = `${id}#${variant.id}`;
        options.push({ id: key, label: key });
      }
    }
    return options;
  }

  private async saved(client: OpenCodeClient, worktreeId: string, cwd: string) {
    const sessionID = this.store.getState().openCodeSessions[worktreeId];
    if (!sessionID) return;
    const session = await client.session.get({ sessionID }, { signal: AbortSignal.timeout(10_000) });
    if (resolve(session.location.directory) !== resolve(cwd) || session.time.archived) {
      throw new Error('Сессия перенесена или в архиве. Начни новый чат.');
    }
    return session;
  }

  async history(worktreeId: string, cwd: string) {
    if (!this.store.getState().openCodeSessions[worktreeId]) return [];
    const client = await this.connect();
    const session = await this.saved(client, worktreeId, cwd);
    if (!session) return [];
    const { data } = await client.message.list({ sessionID: session.id, limit: 100, order: 'desc' },
      { signal: AbortSignal.timeout(10_000) });
    return historyEvents(data.reverse());
  }

  reset(worktreeId: string): void {
    if (this.runs.has(worktreeId)) throw new Error('Сначала останови агента');
    this.store.setOpenCodeSession(worktreeId, null);
  }

  async run(
    worktreeId: string, cwd: string, text: string, selected: string | undefined,
    emit: (event: AgentEvent) => void,
  ): Promise<void> {
    if (this.runs.has(worktreeId)) throw new Error('OpenCode уже работает в этом worktree');
    const run: Run = { controller: new AbortController() };
    this.runs.set(worktreeId, run);
    const signal = run.controller.signal;
    const status = (state: AgentStatus) =>
      emit({ type: 'status', state, id: crypto.randomUUID(), ts: Date.now() });
    status('thinking');
    try {
      const client = await this.connect();
      const location = { directory: cwd };
      const request = { signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) };
      const chosen = selected ? modelRef(selected) : (await client.model.default({ location }, request)).data;
      if (!chosen) throw new Error('Выбери доступную модель OpenCode');
      const model = { providerID: chosen.providerID, id: chosen.id,
        variant: 'variant' in chosen ? chosen.variant : undefined };
      const previous = await this.saved(client, worktreeId, cwd);
      signal.throwIfAborted();
      const session = previous ?? await client.session.create({ location, model, title: 'PartyVibeIDE' }, request);
      const sessionID = session.id;
      if (!previous) this.store.setOpenCodeSession(worktreeId, sessionID);
      else if (session.model?.id !== model.id || session.model.providerID !== model.providerID ||
        session.model.variant !== model.variant) {
        await client.session.switchModel({ sessionID, model }, request);
      }
      const tools = new Map<string, string>();
      const lengths = new Map<string, number>();
      // Subscribe before sending: a fast model can finish before prompt() returns.
      const events = client.event.subscribe({ signal, types: [
        'session.text.delta', 'session.text.ended', 'session.tool.input.started',
        'session.tool.called', 'session.tool.success', 'session.tool.failed', 'permission.asked',
        'session.execution.failed', 'session.execution.succeeded', 'session.execution.interrupted',
      ] });
      for await (const event of events) {
        if (signal.aborted) return;
        if (event.type === 'server.connected') {
          if (run.sessionID) continue;
          run.client = client;
          run.sessionID = sessionID;
          const message = await client.session.prompt({ sessionID, text }, request);
          emit({ type: 'user_message', id: message.id, ts: Date.now(), text });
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
            const approved = await this.approve(cwd, event.data.action, event.data.resources);
            if (signal.aborted) return;
            await client.permission.reply({ sessionID, requestID: event.data.id,
              decision: approved ? 'once' : 'reject' }, { signal });
            status('thinking');
            break;
          }
          case 'session.execution.failed':
            throw new Error(event.data.error.message);
          case 'session.execution.interrupted':
          case 'session.execution.succeeded':
            return;
        }
      }
      if (!signal.aborted) throw new Error('Связь с OpenCode прервана');
    } finally {
      run.controller.abort();
      if (this.runs.get(worktreeId) === run) {
        this.runs.delete(worktreeId);
        status('idle');
      }
    }
  }

  stop(worktreeId: string): void {
    const run = this.runs.get(worktreeId);
    if (!run) return;
    run.controller.abort();
    if (run.sessionID) void run.client?.session.interrupt({ sessionID: run.sessionID }).catch(() => {});
  }

  stopAll(): void {
    for (const id of this.runs.keys()) this.stop(id);
  }
}
