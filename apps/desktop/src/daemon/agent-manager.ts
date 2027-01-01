import { spawn, type ChildProcess } from 'node:child_process';
import { terminateChildAndWait } from './process-utils';
import {
  buildPromptWithConversationContext,
  extractAgentSessionId,
  extractBackgroundTaskUpdateFromLine,
  getAgentDescriptor,
  isStaleSessionError,
  parseAgentOutputLine,
  resolveAgentLaunch,
  type AgentEffort,
  type AgentOutputParserState,
  type ConversationTurn,
} from '@partyvibe/agent-adapters';
import type { AgentBackgroundTask, AgentEvent, AgentType, PromptDelivery } from '@partyvibe/shared';
import { splitSavedAttachmentsForEvent, type SavedAttachment } from './attachments';

function makeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export interface AgentSessionStore {
  getAgentSession(
    agentType: Exclude<AgentType, 'pty'>,
    chatId: string,
    cwd?: string,
  ): { sessionId: string; cwd: string } | null;
  setAgentSession(
    agentType: Exclude<AgentType, 'pty'>,
    chatId: string,
    sessionId: string,
    cwd: string,
  ): void;
  clearAgentSession(chatId: string, agentType?: Exclude<AgentType, 'pty'>): void;
}

export interface RunPromptOptions {
  chatId?: string;
  contextTurns?: ConversationTurn[];
  delivery?: PromptDelivery;
  extraEnv?: Record<string, string>;
}

export class AgentSessionManager {
  private activeProcs = new Map<string, ChildProcess>();
  private preparing = new Map<string, symbol>();
  private runWorktree = new Map<string, string>();
  private sessionStore?: AgentSessionStore;

  constructor(sessionStore?: AgentSessionStore) {
    this.sessionStore = sessionStore;
  }

  setSessionStore(store: AgentSessionStore): void {
    this.sessionStore = store;
  }

  hasActiveRun(): boolean {
    return this.activeProcs.size > 0 || this.preparing.size > 0;
  }

  isRunning(worktreeId: string, chatId?: string): boolean {
    if (chatId) {
      return this.activeProcs.has(chatId) || this.preparing.has(chatId);
    }
    if (this.activeProcs.has(worktreeId) || this.preparing.has(worktreeId)) return true;
    for (const [key, wtId] of this.runWorktree.entries()) {
      if (wtId === worktreeId && (this.activeProcs.has(key) || this.preparing.has(key))) {
        return true;
      }
    }
    return false;
  }

  async runPrompt(
    worktreeId: string,
    cwd: string,
    agentType: AgentType,
    prompt: string,
    emit: (worktreeId: string, event: AgentEvent) => void,
    model?: string,
    effort?: AgentEffort,
    attachments?: SavedAttachment[],
    options?: RunPromptOptions,
  ): Promise<boolean> {
    const runKey = options?.chatId || worktreeId;
    this.stop(worktreeId, options?.chatId);

    const descriptor = getAgentDescriptor(agentType);
    if (!descriptor) {
      emit(worktreeId, {
        id: makeId(),
        ts: Date.now(),
        type: 'assistant_text',
        messageId: makeId(),
        delta: 'Universal PTY выбран — переключитесь во вкладку «PTY Агента» или выберите CLI-агента для чат-режима.\n',
        done: true,
      });
      return false;
    }

    const messageId = makeId();
    emit(worktreeId, {
      id: makeId(),
      ts: Date.now(),
      type: 'status',
      state: 'thinking',
    });

    const attachmentPaths = attachments?.map((a) => a.filePath);
    const { imagePreviews: previewAttachments, fileAttachments } = splitSavedAttachmentsForEvent(attachments);
    const chatId = options?.chatId;
    const savedSession =
      chatId && this.sessionStore
        ? this.sessionStore.getAgentSession(descriptor.type, chatId, cwd)
        : null;
    const effectivePrompt =
      !savedSession?.sessionId && options?.contextTurns?.length
        ? buildPromptWithConversationContext(prompt, options.contextTurns)
        : prompt;

    // A local prepare hook may still be running when the user stops or replaces this turn.
    const launch = Symbol();
    this.preparing.set(runKey, launch);
    this.runWorktree.set(runKey, worktreeId);
    let resolved: Awaited<ReturnType<typeof resolveAgentLaunch>>;
    try {
      resolved = await resolveAgentLaunch(descriptor.command);
      if (this.preparing.get(runKey) !== launch) return false;
    } catch (error) {
      if (this.preparing.get(runKey) !== launch) return false;
      emit(worktreeId, {
        id: makeId(),
        ts: Date.now(),
        type: 'status',
        state: 'error',
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      if (this.preparing.get(runKey) === launch) {
        this.preparing.delete(runKey);
        if (!this.activeProcs.has(runKey)) this.runWorktree.delete(runKey);
      }
    }

    const spawnAttempt = (sessionId: string | undefined, isRetry: boolean): boolean => {
      const rawArgs = descriptor.buildPromptArgs(
        effectivePrompt,
        model,
        effort,
        attachmentPaths,
        sessionId,
      );
      const args =
        resolved.useShell && process.platform === 'win32'
          ? rawArgs.map((a) => {
              // cmd.exe terminates a command line at literal CR/LF characters.
              const singleLine = a.replace(/\r?\n/g, ' ');
              return /[\s"&|<>^()]/.test(singleLine)
                ? '"' + singleLine.replace(/"/g, '\\"') + '"'
                : singleLine;
            })
          : rawArgs;

      let child: ChildProcess;
      try {
        child = spawn(resolved.file, args, {
          cwd,
          shell: resolved.useShell,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          env: options?.extraEnv ? { ...resolved.env, ...options.extraEnv } : resolved.env,
        });
      } catch (error) {
        emit(worktreeId, {
          id: makeId(),
          ts: Date.now(),
          type: 'status',
          state: 'error',
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }

      this.activeProcs.set(runKey, child);
      this.runWorktree.set(runKey, worktreeId);
      if (!isRetry) {
        emit(worktreeId, {
          id: makeId(),
          ts: Date.now(),
          type: 'user_message',
          text: prompt,
          ...(options?.delivery ? { delivery: options.delivery } : {}),
          ...(previewAttachments.length > 0 ? { attachments: previewAttachments } : {}),
          ...(fileAttachments.length > 0 ? { fileAttachments } : {}),
        });
      }

      const canRetryStale = Boolean(sessionId && !isRetry && chatId && this.sessionStore);
      let stdoutBuf = '';
      let hasSubstantiveOutput = false;
      let hasToolActivity = false;
      let pausedForQuestion = false;
      const bufferedStderr: string[] = [];
      const diagnosticLines: string[] = [];
      const bgTasks = new Map<string, AgentBackgroundTask>();
      const parserState: AgentOutputParserState = {};

      const emitBackgroundTasks = () => {
        if (bgTasks.size === 0) return;
        emit(worktreeId, {
          id: makeId(),
          ts: Date.now(),
          type: 'background_tasks',
          tasks: Array.from(bgTasks.values()),
        });
      };

      const flushBufferedStderr = () => {
        while (bufferedStderr.length > 0) {
          const text = bufferedStderr.shift()!;
          emit(worktreeId, {
            id: makeId(),
            ts: Date.now(),
            type: 'assistant_text',
            messageId,
            delta: `${text}\n`,
          });
        }
      };

      const recordDiagnostic = (text: string) => {
        if (diagnosticLines.length < 24 && text.trim()) {
          diagnosticLines.push(text.trim().slice(0, 500));
        }
      };

      const processLine = (line: string) => {
        if (chatId && this.sessionStore) {
          const extracted = extractAgentSessionId(line, descriptor.type);
          if (extracted) {
            this.sessionStore.setAgentSession(descriptor.type, chatId, extracted, cwd);
          }
        }
        const bgTask = extractBackgroundTaskUpdateFromLine(line, Date.now(), {
          model,
          agentType: descriptor.type,
        });
        if (bgTask) {
          const prev = bgTasks.get(bgTask.id);
          bgTasks.set(bgTask.id, {
            ...prev,
            ...bgTask,
            startedAt: prev?.startedAt ?? bgTask.startedAt,
          });
          emitBackgroundTasks();
        }
        const events = parseAgentOutputLine(line, messageId, parserState);
        if (events.length === 0) {
          recordDiagnostic(line);
        }
        for (const ev of events) {
          if (ev.type === 'tool_call') hasToolActivity = true;
          if (ev.type === 'tool_result') {
            const prevTask = bgTasks.get(ev.callId);
            if (prevTask && prevTask.status === 'running') {
              const snippet = ev.outputSnippet?.trim();
              bgTasks.set(ev.callId, {
                ...prevTask,
                status: ev.exitCode && ev.exitCode !== 0 ? 'error' : 'completed',
                completedAt: Date.now(),
                ...(snippet ? { resultSnippet: snippet.slice(0, 400) } : {}),
              });
              emitBackgroundTasks();
            }
          }
          if (
            ev.type === 'thinking' ||
            ev.type === 'tool_call' ||
            (ev.type === 'assistant_text' && ev.delta.trim().length > 0)
          ) {
            if (ev.type === 'assistant_text') recordDiagnostic(ev.delta);
            hasSubstantiveOutput = true;
            flushBufferedStderr();
          }
          emit(worktreeId, ev);
          if (ev.type === 'question') {
            pausedForQuestion = true;
            emit(worktreeId, { id: makeId(), ts: Date.now(), type: 'status', state: 'waiting_input' });
            // Stop the one-shot CLI process so it does not auto-answer with empty
            // strings and hallucinate a follow-up before the user submits the dialog.
            try {
              child.kill('SIGTERM');
            } catch {
              // ignore
            }
          }
        }
      };

      child.stdout?.on('data', (chunk: Buffer) => {
        if (this.activeProcs.get(runKey) !== child) return;
        stdoutBuf += chunk.toString('utf8');
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() ?? '';
        for (const line of lines) {
          processLine(line);
        }
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        if (this.activeProcs.get(runKey) !== child) return;
        const text = chunk.toString('utf8').trim();
        if (!text) return;
        recordDiagnostic(text);
        if (canRetryStale && !hasSubstantiveOutput) {
          bufferedStderr.push(text);
          return;
        }
        emit(worktreeId, {
          id: makeId(),
          ts: Date.now(),
          type: 'assistant_text',
          messageId,
          delta: `${text}\n`,
        });
      });

      child.on('error', (err) => {
        if (this.activeProcs.get(runKey) !== child) return;
        this.activeProcs.delete(runKey);
        if (!this.preparing.has(runKey)) this.runWorktree.delete(runKey);
        flushBufferedStderr();
        emit(worktreeId, {
          id: makeId(),
          ts: Date.now(),
          type: 'assistant_text',
          messageId,
          delta: `Не удалось запустить "${descriptor.command}": ${err.message}\nПроверьте, что CLI установлен и доступен в PATH.\n`,
          done: true,
        });
        emit(worktreeId, {
          id: makeId(),
          ts: Date.now(),
          type: 'status',
          state: 'error',
          error: `Не удалось запустить "${descriptor.command}": ${err.message}`,
        });
      });

      child.on('close', (code) => {
        if (this.activeProcs.get(runKey) !== child) return;
        if (stdoutBuf.trim()) {
          processLine(stdoutBuf);
        }
        this.activeProcs.delete(runKey);
        if (!this.preparing.has(runKey)) this.runWorktree.delete(runKey);

        const combinedDiagnostic = diagnosticLines.join('\n');
        if (
          code !== 0 &&
          canRetryStale &&
          !hasToolActivity &&
          chatId &&
          isStaleSessionError(combinedDiagnostic)
        ) {
          this.sessionStore?.clearAgentSession(chatId, descriptor.type);
          emit(worktreeId, {
            id: makeId(),
            ts: Date.now(),
            type: 'assistant_text',
            messageId,
            delta: 'Предыдущая сессия агента недоступна — начинаю новую сессию.\n\n',
          });
          try {
            spawnAttempt(undefined, true);
            return;
          } catch {
            return;
          }
        }

        flushBufferedStderr();
        let bgUpdated = false;
        const closedAt = Date.now();
        for (const [id, task] of bgTasks.entries()) {
          if (task.status === 'running') {
            bgTasks.set(id, {
              ...task,
              status: code === 0 ? 'completed' : 'error',
              completedAt: closedAt,
            });
            bgUpdated = true;
          }
        }
        if (bgUpdated) emitBackgroundTasks();
        if (pausedForQuestion) {
          emit(worktreeId, {
            id: makeId(),
            ts: Date.now(),
            type: 'status',
            state: 'waiting_input',
          });
          return;
        }
        emit(worktreeId, {
          id: makeId(),
          ts: Date.now(),
          type: 'assistant_text',
          messageId,
          delta: '',
          done: true,
        });
        const errorDetail =
          code === 0
            ? undefined
            : diagnosticLines.slice(-3).join('\n') || `CLI завершился с кодом ${code ?? 'unknown'}`;
        emit(worktreeId, {
          id: makeId(),
          ts: Date.now(),
          type: 'status',
          state: code === 0 ? 'idle' : 'error',
          ...(errorDetail ? { error: errorDetail } : {}),
        });
      });

      return true;
    };

    return spawnAttempt(savedSession?.sessionId, false);
  }

  private keysForWorktree(worktreeId: string, chatId?: string): string[] {
    if (chatId) return [chatId];
    const keys = new Set<string>();
    if (this.activeProcs.has(worktreeId) || this.preparing.has(worktreeId)) {
      keys.add(worktreeId);
    }
    for (const [key, wtId] of this.runWorktree.entries()) {
      if (wtId === worktreeId) keys.add(key);
    }
    return Array.from(keys);
  }

  stop(worktreeId: string, chatId?: string): boolean {
    let stopped = false;
    for (const key of this.keysForWorktree(worktreeId, chatId)) {
      if (this.preparing.delete(key)) stopped = true;
      const proc = this.activeProcs.get(key);
      if (proc) {
        this.activeProcs.delete(key);
        void terminateChildAndWait(proc);
        stopped = true;
      }
      this.runWorktree.delete(key);
    }
    return stopped;
  }

  async stopAndWait(worktreeId: string, chatId?: string): Promise<boolean> {
    let stopped = false;
    const waits: Promise<void>[] = [];
    for (const key of this.keysForWorktree(worktreeId, chatId)) {
      if (this.preparing.delete(key)) stopped = true;
      const proc = this.activeProcs.get(key);
      if (proc) {
        this.activeProcs.delete(key);
        waits.push(terminateChildAndWait(proc));
        stopped = true;
      }
      this.runWorktree.delete(key);
    }
    if (waits.length > 0) await Promise.all(waits);
    return stopped;
  }

  stopAll(): void {
    this.preparing.clear();
    this.runWorktree.clear();
    for (const proc of this.activeProcs.values()) {
      proc.kill();
    }
    this.activeProcs.clear();
  }
}
