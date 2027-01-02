import { spawn, type ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { terminateChildAndWait } from './process-utils';
import type { AgentBackgroundTask, AgentEvent, AgentTodoItem, PromptDelivery } from '@partyvibe/shared';
import {
  buildPromptWithConversationContext,
  DEFAULT_IMAGE_ONLY_PROMPT,
  extractBackgroundTaskFromToolCall,
  extractQuestionFromToolInput,
  extractTodoItemsFromToolInput,
  resolveAgentLaunch,
  summarizeToolInput,
  type AgentEffort,
  type ConversationTurn,
} from '@partyvibe/agent-adapters';
import { splitSavedAttachmentsForEvent, type SavedAttachment } from './attachments';
import type { AgentSessionStore } from './agent-manager';

function makeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export interface AcpTurnState {
  askedQuestionInTurn: boolean;
  emittedQuestionIds: Set<string>;
  toolNamesByCallId: Map<string, string>;
  bgTasks: Map<string, AgentBackgroundTask>;
  model?: string;
  lastContextUsage?: { usedTokens: number; contextWindow?: number };
}

export function createAcpTurnState(model?: string): AcpTurnState {
  return {
    askedQuestionInTurn: false,
    emittedQuestionIds: new Set(),
    toolNamesByCallId: new Map(),
    bgTasks: new Map(),
    ...(model ? { model } : {}),
  };
}

function normalizeAcpPlanStatus(raw: unknown): AgentTodoItem['status'] {
  const s = typeof raw === 'string' ? raw.toLowerCase() : '';
  if (s === 'completed' || s === 'done') return 'completed';
  if (s === 'in_progress' || s === 'in-progress' || s === 'running' || s === 'active') return 'in_progress';
  if (s === 'cancelled' || s === 'canceled' || s === 'skipped') return 'cancelled';
  return 'pending';
}

function extractTextFromAcpContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!content || typeof content !== 'object') return '';
  if (Array.isArray(content)) {
    return content.map(extractTextFromAcpContent).filter(Boolean).join('\n');
  }
  const rec = content as Record<string, unknown>;
  if (typeof rec.text === 'string') return rec.text;
  if (rec.content) return extractTextFromAcpContent(rec.content);
  return '';
}

/**
 * Maps a single ACP `session/update` payload into normalized PartyVibe AgentEvents.
 */
export function parseAcpSessionUpdate(
  update: Record<string, unknown>,
  messageId: string,
  state: AcpTurnState,
): AgentEvent[] {
  const kind = String(update.sessionUpdate ?? '');
  const ts = Date.now();
  const events: AgentEvent[] = [];

  if (kind === 'agent_thought_chunk') {
    const text = extractTextFromAcpContent(update.content);
    if (text) {
      const thoughtMsgId =
        typeof update.messageId === 'string' && update.messageId.trim()
          ? `${messageId}:${update.messageId}`
          : `${messageId}:thought`;
      events.push({
        id: makeId(),
        ts,
        type: 'thinking',
        messageId: thoughtMsgId,
        delta: text,
        collapsed: false,
      });
    }
    return events;
  }

  if (kind === 'agent_message_chunk') {
    // When ask_question was emitted in this turn, agy ACP also emits a plain-text
    // fallback list ("- [1] ...") right before end_turn; suppress it because the
    // user already sees the interactive AgentQuestionDialog card.
    if (state.askedQuestionInTurn) return events;
    const text = extractTextFromAcpContent(update.content);
    if (text) {
      events.push({
        id: makeId(),
        ts,
        type: 'assistant_text',
        messageId,
        delta: text,
      });
    }
    return events;
  }

  if (kind === 'plan' && Array.isArray(update.entries)) {
    const items: AgentTodoItem[] = [];
    update.entries.forEach((entry, idx) => {
      if (!entry || typeof entry !== 'object') return;
      const rec = entry as Record<string, unknown>;
      const content = typeof rec.content === 'string' ? rec.content.trim() : '';
      if (!content) return;
      items.push({
        id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `plan-${idx + 1}`,
        content: content.slice(0, 300),
        status: normalizeAcpPlanStatus(rec.status),
      });
    });
    if (items.length > 0) {
      events.push({ id: makeId(), ts, type: 'todo_list', items });
    }
    return events;
  }

  if (kind === 'tool_call' || kind === 'tool_call_update') {
    const callId = String(update.toolCallId ?? update.id ?? makeId());
    const rawName =
      (typeof update.name === 'string' && update.name.trim()) ||
      state.toolNamesByCallId.get(callId) ||
      (typeof update.title === 'string' && update.title.trim()) ||
      'tool';
    state.toolNamesByCallId.set(callId, rawName);

    const rawInput = update.rawInput ?? update.args ?? update.input;
    const statusRaw = String(update.status ?? '').toLowerCase();
    const status: 'running' | 'done' | 'error' =
      statusRaw === 'failed' || statusRaw === 'error'
        ? 'error'
        : statusRaw === 'completed' || statusRaw === 'done'
          ? 'done'
          : 'running';

    const inputSummary =
      summarizeToolInput(rawInput) ||
      (typeof update.title === 'string' && update.title.trim() !== rawName ? update.title.trim() : '');

    events.push({
      id: makeId(),
      ts,
      type: 'tool_call',
      callId,
      name: rawName,
      inputSummary,
      status,
    });

    const todos = extractTodoItemsFromToolInput(rawName, rawInput);
    if (todos && todos.length > 0) {
      events.push({ id: makeId(), ts, type: 'todo_list', items: todos });
    }

    if (!state.emittedQuestionIds.has(callId)) {
      const questionEv = extractQuestionFromToolInput(rawName, rawInput, callId, {
        id: makeId(),
        ts,
      });
      if (questionEv) {
        state.emittedQuestionIds.add(callId);
        state.askedQuestionInTurn = true;
        events.push(questionEv);
        events.push({ id: makeId(), ts, type: 'status', state: 'waiting_input' });
      }
    }

    const bgTask = extractBackgroundTaskFromToolCall(rawName, rawInput, callId, status, ts, {
      model: state.model,
      agentType: 'agy',
    });
    if (bgTask) {
      const prev = state.bgTasks.get(callId);
      state.bgTasks.set(callId, {
        ...prev,
        ...bgTask,
        startedAt: prev?.startedAt ?? bgTask.startedAt,
      });
      events.push({
        id: makeId(),
        ts,
        type: 'background_tasks',
        tasks: Array.from(state.bgTasks.values()),
      });
    }

    if (status === 'done' || status === 'error') {
      const rawOut = update.rawOutput ?? update.output ?? update.content;
      const outText =
        typeof rawOut === 'string'
          ? rawOut
          : rawOut && typeof rawOut === 'object'
            ? extractTextFromAcpContent(rawOut) || JSON.stringify(rawOut, null, 2)
            : '';
      const prevTask = state.bgTasks.get(callId);
      if (prevTask && (prevTask.status === 'running' || (outText.trim() && !prevTask.resultSnippet))) {
        state.bgTasks.set(callId, {
          ...prevTask,
          status: status === 'error' ? 'error' : 'completed',
          completedAt: prevTask.completedAt ?? ts,
          ...(outText.trim() ? { resultSnippet: outText.trim().slice(0, 400) } : {}),
        });
        events.push({
          id: makeId(),
          ts,
          type: 'background_tasks',
          tasks: Array.from(state.bgTasks.values()),
        });
      }
      if (outText.trim()) {
        events.push({
          id: makeId(),
          ts,
          type: 'tool_result',
          callId,
          outputSnippet: outText.slice(0, 2000),
          ...(status === 'error' ? { exitCode: 1 } : {}),
        });
      }
    }
    return events;
  }

  if (kind === 'usage_update') {
    const usedRaw =
      typeof update.used === 'number'
        ? update.used
        : typeof update.usedTokens === 'number'
          ? update.usedTokens
          : typeof update.totalTokens === 'number'
            ? update.totalTokens
            : undefined;
    const sizeRaw =
      typeof update.size === 'number'
        ? update.size
        : typeof update.contextWindow === 'number'
          ? update.contextWindow
          : undefined;
    if (usedRaw !== undefined && Number.isFinite(usedRaw) && usedRaw >= 0) {
      const usedTokens = Math.round(usedRaw);
      const contextWindow =
        sizeRaw !== undefined && Number.isFinite(sizeRaw) && sizeRaw > 0
          ? Math.round(sizeRaw)
          : undefined;
      if (state) {
        state.lastContextUsage = {
          usedTokens,
          ...(contextWindow !== undefined ? { contextWindow } : {}),
        };
      }
      events.push({
        id: makeId(),
        ts,
        type: 'context_usage',
        usedTokens,
        ...(contextWindow !== undefined ? { contextWindow } : {}),
      });
    }
    return events;
  }

  if (kind === 'compaction' || kind === 'context_compacted' || kind === 'session_compacted') {
    const preTokens =
      typeof update.preTokens === 'number' && Number.isFinite(update.preTokens)
        ? Math.max(0, Math.round(update.preTokens))
        : typeof update.pre_tokens === 'number' && Number.isFinite(update.pre_tokens)
          ? Math.max(0, Math.round(update.pre_tokens))
          : undefined;
    const postTokens =
      typeof update.postTokens === 'number' && Number.isFinite(update.postTokens)
        ? Math.max(0, Math.round(update.postTokens))
        : typeof update.post_tokens === 'number' && Number.isFinite(update.post_tokens)
          ? Math.max(0, Math.round(update.post_tokens))
          : undefined;
    const summary =
      typeof update.summary === 'string' && update.summary.trim()
        ? update.summary.trim()
        : undefined;
    events.push({
      id: makeId(),
      ts,
      type: 'context_compaction',
      trigger: update.trigger === 'manual' ? 'manual' : 'auto',
      ...(preTokens !== undefined ? { preTokens } : {}),
      ...(postTokens !== undefined ? { postTokens } : {}),
      ...(summary ? { summary } : {}),
    });
    if (postTokens !== undefined) {
      const contextWindow = state?.lastContextUsage?.contextWindow;
      if (state) {
        state.lastContextUsage = {
          usedTokens: postTokens,
          ...(contextWindow !== undefined ? { contextWindow } : {}),
        };
      }
      events.push({
        id: makeId(),
        ts,
        type: 'context_usage',
        usedTokens: postTokens,
        ...(contextWindow !== undefined ? { contextWindow } : {}),
      });
    }
    return events;
  }

  return events;
}

export function parseAcpPromptUsage(promptResult: unknown): {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
} | null {
  if (!promptResult || typeof promptResult !== 'object') return null;
  const usageObj = (promptResult as Record<string, unknown>).usage;
  if (!usageObj || typeof usageObj !== 'object') return null;
  const u = usageObj as Record<string, unknown>;
  const asPositive = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) && value > 0
      ? Math.round(value)
      : undefined;
  const inputTokens = asPositive(u.inputTokens ?? u.input_tokens);
  const outputTokens = asPositive(u.outputTokens ?? u.output_tokens);
  const cacheReadTokens = asPositive(
    u.cachedReadTokens ??
      u.cached_read_tokens ??
      u.cacheReadTokens ??
      u.cache_read_tokens ??
      u.cache_read_input_tokens,
  );
  if (inputTokens === undefined && outputTokens === undefined && cacheReadTokens === undefined) {
    return null;
  }
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
  };
}

/**
 * `session/prompt` reports usage summed across every model step of the turn.
 * It must never replace the context fill measured by ACP `usage_update`; it is
 * only attached as turn breakdown while `usedTokens` stays from the last
 * `usage_update` / compaction measurement.
 */
export function buildAcpPromptUsageEvent(
  promptResult: unknown,
  state: AcpTurnState,
  opts: { model?: string; ts?: number } = {},
): Extract<AgentEvent, { type: 'context_usage' }> | null {
  const breakdown = parseAcpPromptUsage(promptResult);
  if (!breakdown) return null;
  const context = state.lastContextUsage;
  if (!context) return null;
  return {
    id: makeId(),
    ts: opts.ts ?? Date.now(),
    type: 'context_usage',
    usedTokens: context.usedTokens,
    ...(context.contextWindow !== undefined ? { contextWindow: context.contextWindow } : {}),
    ...breakdown,
    ...(opts.model ? { model: opts.model } : {}),
  };
}

export function splitAgyModelAndEffort(
  model?: string,
  effort?: AgentEffort,
): { modelId?: string; thoughtLevel?: AgentEffort } {
  const cleanModel = model?.trim() || undefined;
  if (!cleanModel) {
    return { thoughtLevel: effort };
  }
  const match = /^(.*)-(low|medium|high|xhigh)$/i.exec(cleanModel);
  if (match && match[1]) {
    return {
      modelId: match[1],
      thoughtLevel: effort ?? (match[2]!.toLowerCase() as AgentEffort),
    };
  }
  return { modelId: cleanModel, thoughtLevel: effort };
}

interface PendingRpc {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
}

interface PendingPermission {
  chatId: string;
  rpcId: number | string;
  options: Array<{ optionId: string; kind?: string; name?: string }>;
}

interface ActiveRun {
  worktreeId: string;
  chatId: string;
  sessionId: string;
  messageId: string;
  state: AcpTurnState;
  emit: (event: AgentEvent) => void;
}

export class AgyAcpSessionManager {
  private proc: ChildProcess | null = null;
  private initialized: Promise<void> | null = null;
  private nextRpcId = 1;
  private pendingRpcs = new Map<number, PendingRpc>();
  private stdoutBuf = '';
  private activeByChat = new Map<string, ActiveRun>();
  private latestRunByChat = new Map<string, symbol>();
  private activeBySession = new Map<string, ActiveRun>();
  private pendingPermissions = new Map<string, PendingPermission>();

  constructor(private readonly sessionStore?: AgentSessionStore) {}

  hasActiveRun(): boolean {
    return this.activeByChat.size > 0;
  }

  hasPendingPermission(chatId: string, requestId: string): boolean {
    const entry = this.pendingPermissions.get(requestId);
    return Boolean(entry && entry.chatId === chatId);
  }

  replyPermission(chatId: string, requestId: string, decision: 'once' | 'always' | 'reject'): boolean {
    const entry = this.pendingPermissions.get(requestId);
    if (!entry || entry.chatId !== chatId) return false;
    this.pendingPermissions.delete(requestId);
    if (decision === 'reject') {
      const rejectOpt = entry.options.find((o) => /reject|deny/i.test(o.kind ?? o.optionId));
      this.sendJson({
        jsonrpc: '2.0',
        id: entry.rpcId,
        result: rejectOpt
          ? { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } }
          : { outcome: { outcome: 'cancelled' } },
      });
    } else {
      const targetPattern = decision === 'always' ? /allow_always|always/i : /allow_once|once|allow/i;
      const opt =
        entry.options.find((o) => targetPattern.test(o.kind ?? o.optionId)) ?? entry.options[0];
      this.sendJson({
        jsonrpc: '2.0',
        id: entry.rpcId,
        result: opt
          ? { outcome: { outcome: 'selected', optionId: opt.optionId } }
          : { outcome: { outcome: 'cancelled' } },
      });
    }
    return true;
  }

  stop(worktreeId: string, chatId?: string): boolean {
    if (chatId) {
      const active = this.activeByChat.get(chatId);
      if (!active) return false;
      if (active.sessionId) {
        this.sendJson({
          jsonrpc: '2.0',
          method: 'session/cancel',
          params: { sessionId: active.sessionId },
        });
      }
      return true;
    }
    let stopped = false;
    for (const active of this.activeByChat.values()) {
      if (active.worktreeId !== worktreeId) continue;
      stopped = true;
      if (active.sessionId) {
        this.sendJson({
          jsonrpc: '2.0',
          method: 'session/cancel',
          params: { sessionId: active.sessionId },
        });
      }
    }
    return stopped;
  }

  /**
   * Release any ACP session/process locks before deleting a worktree.
   * Cancels and removes all active sessions for the target worktree; if no other worktree
   * has an active ACP turn, terminates the shared ACP process so Windows
   * directory handles are released (it will respawn lazily on the next prompt).
   */
  async releaseWorktree(worktreeId: string): Promise<void> {
    for (const [chatId, active] of [...this.activeByChat.entries()]) {
      if (active.worktreeId !== worktreeId) continue;
      if (active.sessionId) {
        this.sendJson({
          jsonrpc: '2.0',
          method: 'session/cancel',
          params: { sessionId: active.sessionId },
        });
        this.activeBySession.delete(active.sessionId);
      }
      this.activeByChat.delete(chatId);
      this.latestRunByChat.delete(chatId);
      for (const [reqId, perm] of [...this.pendingPermissions.entries()]) {
        if (perm.chatId === active.chatId) {
          this.pendingPermissions.delete(reqId);
        }
      }
    }

    if (this.activeByChat.size === 0 && this.proc) {
      const proc = this.proc;
      this.proc = null;
      this.initialized = null;
      for (const rpc of this.pendingRpcs.values()) {
        rpc.reject(new Error('Antigravity ACP restarted for worktree cleanup'));
      }
      this.pendingRpcs.clear();
      await terminateChildAndWait(proc);
    }
  }

  stopAll(): void {
    for (const active of this.activeByChat.values()) {
      if (active.sessionId) {
        this.sendJson({
          jsonrpc: '2.0',
          method: 'session/cancel',
          params: { sessionId: active.sessionId },
        });
      }
    }
    this.activeByChat.clear();
    this.latestRunByChat.clear();
    this.activeBySession.clear();
    this.pendingPermissions.clear();
    for (const rpc of this.pendingRpcs.values()) {
      rpc.reject(new Error('Antigravity ACP stopped'));
    }
    this.pendingRpcs.clear();
    if (this.proc) {
      try {
        this.proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.proc = null;
    }
    this.initialized = null;
  }

  private sendJson(payload: unknown): void {
    if (!this.proc?.stdin || this.proc.stdin.destroyed) return;
    this.proc.stdin.write(`${JSON.stringify(payload)}\n`, 'utf8');
  }

  private request<T = unknown>(method: string, params: unknown): Promise<T> {
    const id = this.nextRpcId++;
    return new Promise<T>((resolve, reject) => {
      if (!this.proc?.stdin || this.proc.stdin.destroyed) {
        reject(new Error('Antigravity ACP process is not running'));
        return;
      }
      this.pendingRpcs.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.sendJson({ jsonrpc: '2.0', id, method, params });
    });
  }

  private async ensureProcess(): Promise<void> {
    if (this.proc && !this.proc.killed && this.initialized) {
      return this.initialized;
    }
    const launch = await resolveAgentLaunch('agy');
    const args = ['acp', '--stdio', '--dangerously-skip-permissions'];
    const proc = spawn(launch.file, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: launch.useShell,
      env: launch.env,
      windowsHide: true,
    });
    this.proc = proc;
    this.stdoutBuf = '';

    proc.stdout?.on('data', (chunk: Buffer) => {
      if (this.proc !== proc) return;
      this.stdoutBuf += chunk.toString('utf8');
      const lines = this.stdoutBuf.split(/\r?\n/);
      this.stdoutBuf = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        this.handleMessage(trimmed);
      }
    });

    proc.on('exit', () => {
      if (this.proc === proc) {
        this.proc = null;
        this.initialized = null;
      }
      for (const rpc of this.pendingRpcs.values()) {
        rpc.reject(new Error('Antigravity ACP process exited unexpectedly'));
      }
      this.pendingRpcs.clear();
    });

    proc.on('error', (err) => {
      if (this.proc === proc) {
        this.proc = null;
        this.initialized = null;
      }
      for (const rpc of this.pendingRpcs.values()) {
        rpc.reject(err);
      }
      this.pendingRpcs.clear();
    });

    this.initialized = this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'partyvibe', version: '1.0.0' },
    }).then(() => undefined);

    return this.initialized;
  }

  private handleMessage(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    // Response to one of our requests
    if (typeof msg.id === 'number' && !msg.method) {
      const pending = this.pendingRpcs.get(msg.id);
      if (!pending) return;
      this.pendingRpcs.delete(msg.id);
      if (msg.error && typeof msg.error === 'object') {
        const errObj = msg.error as { message?: string };
        pending.reject(new Error(errObj.message || 'ACP request failed'));
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    // Notification: session/update
    if (msg.method === 'session/update' && msg.params && typeof msg.params === 'object') {
      const params = msg.params as { sessionId?: string; update?: Record<string, unknown> };
      const sid = params.sessionId;
      if (!sid || !params.update) return;
      const active = this.activeBySession.get(sid);
      if (!active) return;
      const events = parseAcpSessionUpdate(params.update, active.messageId, active.state);
      for (const ev of events) {
        active.emit(ev);
      }
      return;
    }

    // Server -> Client request: session/request_permission
    if (msg.method === 'session/request_permission' && msg.id !== undefined && msg.params && typeof msg.params === 'object') {
      const params = msg.params as {
        sessionId?: string;
        toolCall?: { toolCallId?: string; title?: string; name?: string; rawInput?: unknown };
        options?: Array<{ optionId: string; kind?: string; name?: string }>;
      };
      const active = params.sessionId ? this.activeBySession.get(params.sessionId) : undefined;
      if (!active) {
        this.sendJson({ jsonrpc: '2.0', id: msg.id, result: { outcome: { outcome: 'cancelled' } } });
        return;
      }
      const requestId = params.toolCall?.toolCallId || `acp-perm-${makeId()}`;
      this.pendingPermissions.set(requestId, {
        chatId: active.chatId,
        rpcId: msg.id as number | string,
        options: params.options ?? [],
      });
      const title = params.toolCall?.title || params.toolCall?.name || 'Запрос разрешения';
      const detail = summarizeToolInput(params.toolCall?.rawInput);
      active.emit({
        id: makeId(),
        ts: Date.now(),
        type: 'question',
        requestId,
        kind: 'permission',
        header: 'Запрос разрешения',
        question: detail ? `${title}\n${detail}` : title,
        allowAlways: true,
      });
      active.emit({ id: makeId(), ts: Date.now(), type: 'status', state: 'waiting_approval' });
    }
  }

  runPrompt(opts: {
    worktreeId: string;
    chatId: string;
    cwd: string;
    prompt: string;
    emit: (event: AgentEvent) => void;
    model?: string;
    effort?: AgentEffort;
    attachments?: SavedAttachment[];
    contextTurns?: ConversationTurn[];
    delivery?: PromptDelivery;
  }): boolean {
    if (this.activeByChat.has(opts.chatId)) {
      this.stop(opts.worktreeId, opts.chatId);
    }

    const runToken = Symbol('agy-run');
    this.latestRunByChat.set(opts.chatId, runToken);

    const messageId = `msg-${makeId()}`;
    const { imagePreviews: previewAttachments, fileAttachments } = splitSavedAttachmentsForEvent(opts.attachments);
    opts.emit({
      id: makeId(),
      ts: Date.now(),
      type: 'user_message',
      text: opts.prompt,
      ...(opts.delivery ? { delivery: opts.delivery } : {}),
      ...(previewAttachments.length > 0 ? { attachments: previewAttachments } : {}),
      ...(fileAttachments.length > 0 ? { fileAttachments } : {}),
    });
    opts.emit({ id: makeId(), ts: Date.now(), type: 'status', state: 'thinking' });

    void this.executePrompt(opts, messageId, runToken);
    return true;
  }

  private async executePrompt(
    opts: {
      worktreeId: string;
      chatId: string;
      cwd: string;
      prompt: string;
      emit: (event: AgentEvent) => void;
      model?: string;
      effort?: AgentEffort;
      attachments?: SavedAttachment[];
      contextTurns?: ConversationTurn[];
    },
    messageId: string,
    runToken: symbol,
  ): Promise<void> {
    const isSuperseded = () => this.latestRunByChat.get(opts.chatId) !== runToken;
    try {
      await this.ensureProcess();
      if (isSuperseded()) return;

      const savedSessionId = this.sessionStore?.getAgentSession('agy', opts.chatId)?.sessionId;
      let sessionId: string | undefined;

      if (savedSessionId) {
        try {
          const resumed = await this.request<{ sessionId?: string }>('session/resume', {
            sessionId: savedSessionId,
            cwd: opts.cwd,
            mcpServers: [],
          });
          sessionId = resumed?.sessionId || savedSessionId;
        } catch {
          this.sessionStore?.clearAgentSession(opts.chatId);
        }
      }

      if (!sessionId) {
        const created = await this.request<{ sessionId: string }>('session/new', {
          cwd: opts.cwd,
          mcpServers: [],
        });
        sessionId = created.sessionId;
      }

      if (sessionId && this.sessionStore) {
        this.sessionStore.setAgentSession('agy', opts.chatId, sessionId, opts.cwd);
      }

      const { modelId, thoughtLevel } = splitAgyModelAndEffort(opts.model, opts.effort);
      if (modelId) {
        await this.request('session/set_config_option', {
          sessionId,
          configId: 'model',
          value: modelId,
        }).catch(() => {});
      }
      if (thoughtLevel) {
        await this.request('session/set_config_option', {
          sessionId,
          configId: 'thought_level',
          value: thoughtLevel,
        }).catch(() => {});
      }

      const active: ActiveRun = {
        worktreeId: opts.worktreeId,
        chatId: opts.chatId,
        sessionId,
        messageId,
        state: createAcpTurnState(modelId),
        emit: opts.emit,
      };
      this.activeByChat.set(opts.chatId, active);
      this.activeBySession.set(sessionId, active);

      const promptBlocks: Array<Record<string, unknown>> = [];
      const hasOnlyImages = Boolean(opts.attachments?.length && opts.attachments.every((a) => a.kind === 'image'));
      const cleanText =
        opts.prompt.trim() ||
        (opts.attachments?.length
          ? hasOnlyImages
            ? DEFAULT_IMAGE_ONLY_PROMPT
            : 'Посмотри прикреплённые файлы.'
          : '');
      const effectiveText =
        !savedSessionId && opts.contextTurns?.length && cleanText
          ? buildPromptWithConversationContext(cleanText, opts.contextTurns)
          : cleanText;
      if (effectiveText) {
        promptBlocks.push({ type: 'text', text: effectiveText });
      }
      const nonImageFiles: SavedAttachment[] = [];
      for (const att of opts.attachments ?? []) {
        if (att.kind === 'image') {
          try {
            const buf = await readFile(att.filePath);
            promptBlocks.push({
              type: 'image',
              data: buf.toString('base64'),
              mimeType: att.mimeType,
            });
          } catch {
            promptBlocks.push({ type: 'text', text: `Attached image: ${att.filePath}` });
          }
        } else {
          nonImageFiles.push(att);
        }
      }
      if (nonImageFiles.length > 0) {
        const list = nonImageFiles.map((f) => `- ${f.filePath}`).join('\n');
        promptBlocks.push({
          type: 'text',
          text: `Attached files (inspect them with your file reading tool):\n${list}`,
        });
      }

      let promptResult: unknown;
      try {
        promptResult = await this.request('session/prompt', {
          sessionId,
          prompt: promptBlocks,
        });
      } finally {
        if (this.activeByChat.get(opts.chatId) === active) {
          this.activeByChat.delete(opts.chatId);
        }
        if (this.activeBySession.get(sessionId) === active) {
          this.activeBySession.delete(sessionId);
        }
      }

      if (isSuperseded()) return;

      const promptUsageEvent = buildAcpPromptUsageEvent(promptResult, active.state, {
        model: opts.model,
        ts: Date.now(),
      });
      if (promptUsageEvent) opts.emit(promptUsageEvent);

      if (!active.state.askedQuestionInTurn) {
        opts.emit({ id: makeId(), ts: Date.now(), type: 'assistant_text', messageId, delta: '', done: true });
        opts.emit({ id: makeId(), ts: Date.now(), type: 'status', state: 'idle' });
      } else {
        opts.emit({ id: makeId(), ts: Date.now(), type: 'status', state: 'waiting_input' });
      }
    } catch (err) {
      if (isSuperseded()) return;
      const msg = err instanceof Error ? err.message : String(err);
      opts.emit({
        id: makeId(),
        ts: Date.now(),
        type: 'assistant_text',
        messageId,
        delta: `Ошибка Antigravity ACP: ${msg}`,
        done: true,
      });
      opts.emit({ id: makeId(), ts: Date.now(), type: 'status', state: 'error', error: msg });
    }
  }
}
