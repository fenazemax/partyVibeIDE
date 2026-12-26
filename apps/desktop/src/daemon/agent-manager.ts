import { spawn, type ChildProcess } from 'node:child_process';
import {
  getAgentDescriptor,
  parseAgentOutputLine,
  resolveAgentExecutable,
  type AgentEffort,
} from '@partyvibe/agent-adapters';
import type { AgentEvent, AgentType } from '@partyvibe/shared';

function makeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export class AgentSessionManager {
  private activeProcs = new Map<string, ChildProcess>();

  runPrompt(
    worktreeId: string,
    cwd: string,
    agentType: AgentType,
    prompt: string,
    emit: (worktreeId: string, event: AgentEvent) => void,
    model?: string,
    effort?: AgentEffort,
  ): void {
    this.stop(worktreeId);

    const ts = Date.now();
    emit(worktreeId, {
      id: makeId(),
      ts,
      type: 'user_message',
      text: prompt,
    });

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
      return;
    }

    const messageId = makeId();
    emit(worktreeId, {
      id: makeId(),
      ts: Date.now(),
      type: 'status',
      state: 'thinking',
    });

    const rawArgs = descriptor.buildPromptArgs(prompt, model, effort);
    const resolved = resolveAgentExecutable(descriptor.command);
    const args =
      resolved.useShell && process.platform === 'win32'
        ? rawArgs.map((a) =>
            /[\s"&|<>^()]/.test(a) ? '"' + a.replace(/"/g, '\\"') + '"' : a,
          )
        : rawArgs;
    const child = spawn(resolved.file, args, {
      cwd,
      shell: resolved.useShell,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: process.env,
    });

    this.activeProcs.set(worktreeId, child);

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
  }

  stop(worktreeId: string): boolean {
    const proc = this.activeProcs.get(worktreeId);
    if (proc) {
      proc.kill();
      this.activeProcs.delete(worktreeId);
      return true;
    }
    return false;
  }

  stopAll(): void {
    for (const proc of this.activeProcs.values()) {
      proc.kill();
    }
    this.activeProcs.clear();
  }
}
