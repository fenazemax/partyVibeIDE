import { spawn, type ChildProcess } from 'node:child_process';
import {
  getAgentDescriptor,
  parseAgentOutputLine,
  resolveAgentLaunch,
  type AgentEffort,
} from '@partyvibe/agent-adapters';
import type { AgentEvent, AgentType } from '@partyvibe/shared';
import type { SavedAttachment } from './attachments';

function makeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export class AgentSessionManager {
  private activeProcs = new Map<string, ChildProcess>();
  private preparing = new Map<string, symbol>();

  hasActiveRun(): boolean {
    return this.activeProcs.size > 0 || this.preparing.size > 0;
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
  ): Promise<boolean> {
    this.stop(worktreeId);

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

    const imagePaths = attachments?.map((a) => a.filePath);
    const previewAttachments = attachments?.map((a) => a.previewDataUrl) ?? [];
    const rawArgs = descriptor.buildPromptArgs(prompt, model, effort, imagePaths);
    // A local prepare hook may still be running when the user stops or replaces this turn.
    const launch = Symbol();
    this.preparing.set(worktreeId, launch);
    let child: ChildProcess;
    try {
      const resolved = await resolveAgentLaunch(descriptor.command);
      if (this.preparing.get(worktreeId) !== launch) return false;
      const args =
        resolved.useShell && process.platform === 'win32'
          ? rawArgs.map((a) =>
              /[\s"&|<>^()]/.test(a) ? '"' + a.replace(/"/g, '\\"') + '"' : a,
            )
          : rawArgs;
      child = spawn(resolved.file, args, {
        cwd,
        shell: resolved.useShell,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: resolved.env,
      });
    } catch (error) {
      if (this.preparing.get(worktreeId) !== launch) return false;
      emit(worktreeId, { id: makeId(), ts: Date.now(), type: 'status', state: 'error' });
      throw error;
    } finally {
      if (this.preparing.get(worktreeId) === launch) this.preparing.delete(worktreeId);
    }

    this.activeProcs.set(worktreeId, child);
    emit(worktreeId, {
      id: makeId(),
      ts: Date.now(),
      type: 'user_message',
      text: prompt,
      ...(previewAttachments.length > 0 ? { attachments: previewAttachments } : {}),
    });

    let stdoutBuf = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      if (this.activeProcs.get(worktreeId) !== child) return;
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? '';
      for (const line of lines) {
        for (const ev of parseAgentOutputLine(line, messageId)) {
          emit(worktreeId, ev);
        }
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (this.activeProcs.get(worktreeId) !== child) return;
      const text = chunk.toString('utf8').trim();
      if (!text) return;
      emit(worktreeId, {
        id: makeId(),
        ts: Date.now(),
        type: 'assistant_text',
        messageId,
        delta: `${text}\n`,
      });
    });

    child.on('error', (err) => {
      if (this.activeProcs.get(worktreeId) !== child) return;
      this.activeProcs.delete(worktreeId);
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
      });
    });

    child.on('close', (code) => {
      if (this.activeProcs.get(worktreeId) !== child) return;
      if (stdoutBuf.trim()) {
        for (const ev of parseAgentOutputLine(stdoutBuf, messageId)) {
          emit(worktreeId, ev);
        }
      }
      this.activeProcs.delete(worktreeId);
      emit(worktreeId, {
        id: makeId(),
        ts: Date.now(),
        type: 'assistant_text',
        messageId,
        delta: '',
        done: true,
      });
      emit(worktreeId, {
        id: makeId(),
        ts: Date.now(),
        type: 'status',
        state: code === 0 ? 'idle' : 'error',
      });
    });
    return true;
  }

  stop(worktreeId: string): boolean {
    if (this.preparing.delete(worktreeId)) return true;
    const proc = this.activeProcs.get(worktreeId);
    if (proc) {
      proc.kill();
      this.activeProcs.delete(worktreeId);
      return true;
    }
    return false;
  }

  stopAll(): void {
    this.preparing.clear();
    for (const proc of this.activeProcs.values()) {
      proc.kill();
    }
    this.activeProcs.clear();
  }
}
