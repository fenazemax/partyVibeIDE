import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  detectInstalledAgents,
  extractAgentSessionId,
  extractBackgroundTaskUpdateFromLine,
  fetchAgentModels,
  getAgentDescriptor,
  getCachedAgentModels,
  parseAgentOutputLine,
  REGISTERED_AGENTS,
  resolveAgentLaunch,
  type AgentEffort,
  type AgentOutputParserState,
} from '@partyvibe/agent-adapters';
import { formatUserError, redactSecrets, type AgentType } from '@partyvibe/shared';
import { AgentError, type ToolCallRecord, type TuiSubagentRecord } from './runtime';

const CLI_PREFIX = 'cli:';
const CLI_AGENT_TYPES = new Set<string>(REGISTERED_AGENTS.map((a) => a.type));

export function isCliAccount(account: unknown): account is `cli:${AgentType}` {
  if (typeof account !== 'string' || !account.startsWith(CLI_PREFIX)) return false;
  return CLI_AGENT_TYPES.has(account.slice(CLI_PREFIX.length));
}

export function parseCliAgentType(account: string): AgentType | null {
  if (!isCliAccount(account)) return null;
  return account.slice(CLI_PREFIX.length) as AgentType;
}

export function cliAccountId(agentType: AgentType): `cli:${AgentType}` {
  return `cli:${agentType}`;
}

function cliFailureMessage(detail: string, label: string, code: number | null): string {
  const fallback = `Не удалось запустить ${label}: агент завершился с ошибкой (код ${code ?? 'unknown'}). Попробуй ещё раз.`;
  if (!detail) return fallback;
  return formatUserError(new Error(detail), {
    action: `запустить ${label}`,
    subject: label,
    fallback,
  });
}

export async function listCliAccounts(): Promise<
  Array<{ id: string; label: string; status: 'ready' | 'disabled' }>
> {
  const detected = await detectInstalledAgents();
  return detected.map((agent) => ({
    id: cliAccountId(agent.type),
    label: `${agent.label} (${agent.command})`,
    status: agent.available ? 'ready' : 'disabled',
  }));
}

export async function listCliModels(
  agentType: AgentType,
  opts?: { openCodeModels?: () => Promise<Array<{ id: string; label: string; efforts?: string[]; defaultEffort?: string }>> },
): Promise<{
  type: 'models';
  account: string;
  label: string;
  models: Array<{ slug: string; name: string; efforts?: string[]; defaultEffort?: string }>;
}> {
  const descriptor = getAgentDescriptor(agentType);
  if (!descriptor) throw new AgentError(`Unknown agent: ${agentType}`);
  let models =
    agentType === 'opencode' && opts?.openCodeModels
      ? await opts.openCodeModels().catch(() => null)
      : null;
  if (!models) {
    models = await fetchAgentModels(agentType).catch(() => [...descriptor.models]);
  }
  const source = models.length ? models : [{ id: '', label: 'По умолчанию' }];

  // Collapse `#variant` (OpenCode) and `-(low|medium|high|xhigh|max)` (Agy) into per-model efforts
  const grouped: Array<{ slug: string; name: string; efforts: string[]; defaultEffort?: string }> = [];
  const bySlug = new Map<string, { slug: string; name: string; efforts: string[]; defaultEffort?: string }>();

  const ensureEntry = (slug: string, name: string) => {
    let entry = bySlug.get(slug);
    if (!entry) {
      entry = { slug, name, efforts: [] };
      bySlug.set(slug, entry);
      grouped.push(entry);
    }
    return entry;
  };

  for (const m of source) {
    if (!m.id) {
      ensureEntry('default', `${descriptor.label} (default)`);
      continue;
    }
    const hashIdx = m.id.indexOf('#');
    if (hashIdx > 0 && hashIdx < m.id.length - 1) {
      const baseId = m.id.slice(0, hashIdx);
      const variantId = m.id.slice(hashIdx + 1);
      const entry = ensureEntry(baseId, baseId);
      if (variantId && !entry.efforts.includes(variantId)) entry.efforts.push(variantId);
      continue;
    }
    const suffixMatch = m.id.match(/^(.+)-(low|medium|high|xhigh|max)$/i);
    if (suffixMatch) {
      const baseId = suffixMatch[1]!;
      const eff = suffixMatch[2]!.toLowerCase();
      const cleanLabel = m.label.replace(/\s*\((Low|Medium|High|XHigh|Max)\)\s*$/i, '').trim() || baseId;
      const entry = ensureEntry(baseId, cleanLabel);
      if (!entry.efforts.includes(eff)) entry.efforts.push(eff);
      continue;
    }
    const entry = ensureEntry(m.id, m.label);
    entry.name = m.label;
    if (m.efforts) {
      for (const eff of m.efforts) {
        if (eff && !entry.efforts.includes(eff)) entry.efforts.push(eff);
      }
    }
    if (m.defaultEffort && entry.efforts.includes(m.defaultEffort)) {
      entry.defaultEffort = m.defaultEffort;
    }
  }

  return {
    type: 'models',
    account: cliAccountId(agentType),
    label: descriptor.label,
    models: grouped.map(({ slug, name, efforts, defaultEffort }) => ({
      slug,
      name,
      ...(efforts.length > 0 ? { efforts } : {}),
      ...(defaultEffort ? { defaultEffort } : {}),
    })),
  };
}

export function resolveCliModelName(agentType: AgentType, slug: string): string {
  const descriptor = getAgentDescriptor(agentType);
  if (!descriptor) throw new AgentError(`Unknown agent: ${agentType}`);
  if (!slug || slug === 'default') return descriptor.label;
  const cached = getCachedAgentModels(agentType);
  const found =
    cached?.find((m) => m.id === slug) ?? descriptor.models.find((m) => m.id === slug);
  return `${descriptor.label} · ${found?.label ?? slug}`;
}

function killProcessTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
    return;
  }
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // ignore already exited
  }
}

export function formatCliSpawnArgs(
  rawArgs: string[],
  useShell: boolean,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (!useShell || platform !== 'win32') return rawArgs;
  return rawArgs.map((arg) => {
    // cmd.exe terminates a command line at literal CR/LF characters.
    const singleLine = arg.replace(/\r?\n/g, ' ');
    if (!/[\s"&|<>^()]/.test(singleLine)) return singleLine;
    const escaped = singleLine
      .replace(/(\\*)"/g, '$1$1\\"')
      .replace(/(\\+)$/, '$1$1');
    return `"${escaped}"`;
  });
}

export async function runCliTurn(opts: {
  agentType: AgentType;
  model: string;
  effort?: AgentEffort;
  cwd: string;
  prompt: string;
  attachmentPaths?: string[];
  sessionId?: string;
  signal: AbortSignal;
  onSessionId: (sid: string) => void;
  onDelta: (text: string) => void;
  onTool?: (tool: ToolCallRecord) => void;
  onSubagents?: (tasks: TuiSubagentRecord[]) => void;
}): Promise<void> {
  const descriptor = getAgentDescriptor(opts.agentType);
  if (!descriptor) throw new AgentError(`Unknown agent: ${opts.agentType}`);
  if (opts.signal.aborted) throw new AgentError('Cancelled.');

  let launch: Awaited<ReturnType<typeof resolveAgentLaunch>>;
  try {
    launch = await resolveAgentLaunch(descriptor.command);
  } catch (error) {
    throw new AgentError(
      formatUserError(error, {
        action: `запустить ${descriptor.label}`,
        subject: descriptor.label,
      }),
    );
  }
  if (opts.signal.aborted) throw new AgentError('Cancelled.');
  const rawModelArg = opts.model && opts.model !== 'default' ? opts.model : undefined;
  const modelArg =
    opts.agentType === 'opencode' && rawModelArg && opts.effort && !rawModelArg.includes('#')
      ? `${rawModelArg}#${opts.effort}`
      : rawModelArg;
  const rawArgs = descriptor.buildPromptArgs(
    opts.prompt,
    modelArg,
    opts.effort || undefined,
    opts.attachmentPaths?.length ? opts.attachmentPaths : undefined,
    opts.sessionId,
  );
  const args = formatCliSpawnArgs(rawArgs, launch.useShell);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(launch.env ?? {}),
    CI: 'true',
  };
  const messageId = randomUUID();

  await new Promise<void>((resolve, reject) => {
    const child = spawn(launch.file, args, {
      cwd: opts.cwd,
      env,
      shell: launch.useShell,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdoutBuf = '';
    let stderrBuf = '';
    let emitted = false;
    let settled = false;
    const toolMeta = new Map<string, { name: string; summary: string; startedAt: number }>();

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      opts.signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };

    const onAbort = () => {
      killProcessTree(child.pid);
      finish(new AgentError('Cancelled.'));
    };
    opts.signal.addEventListener('abort', onAbort, { once: true });

    const subagents = new Map<string, TuiSubagentRecord>();
    const parserState: AgentOutputParserState = {};
    const emitSubagents = () => {
      if (opts.onSubagents && subagents.size > 0) {
        opts.onSubagents(Array.from(subagents.values()));
      }
    };

    const handleLine = (line: string) => {
      if (!line.trim()) return;
      const sid = extractAgentSessionId(line, opts.agentType);
      if (sid) opts.onSessionId(sid);

      const bgTask = extractBackgroundTaskUpdateFromLine(line, Date.now(), {
        model: opts.model && opts.model !== 'default' ? opts.model : undefined,
        agentType: opts.agentType,
      });
      if (bgTask && bgTask.kind === 'subagent') {
        const prev = subagents.get(bgTask.id);
        subagents.set(bgTask.id, {
          ...prev,
          id: bgTask.id,
          title: redactSecrets(bgTask.title),
          ...(bgTask.role ? { role: redactSecrets(bgTask.role) } : {}),
          ...(bgTask.model ? { model: redactSecrets(bgTask.model) } : {}),
          status: bgTask.status,
          startedAt: prev?.startedAt ?? bgTask.startedAt,
          ...(bgTask.completedAt !== undefined ? { completedAt: bgTask.completedAt } : {}),
          ...(bgTask.progress ? { activity: redactSecrets(bgTask.progress) } : {}),
          ...(bgTask.description ? { description: redactSecrets(bgTask.description) } : {}),
        });
        emitSubagents();
      }

      const events = parseAgentOutputLine(line, messageId, parserState);
      for (const ev of events) {
        if (ev.type === 'assistant_text' && ev.delta) {
          emitted = true;
          opts.onDelta(redactSecrets(ev.delta));
        } else if (ev.type === 'tool_call' && ev.name) {
          emitted = true;
          const summary = ev.inputSummary
            ? redactSecrets(ev.inputSummary).replace(/\s+/g, ' ').slice(0, 240)
            : '';
          const startedAt = toolMeta.get(ev.callId)?.startedAt ?? Date.now();
          toolMeta.set(ev.callId, { name: ev.name, summary, startedAt });
          if (opts.onTool) {
            opts.onTool({
              callId: ev.callId,
              name: ev.name,
              summary,
              status: ev.status,
              startedAt,
              ...(ev.status !== 'running' ? { durationMs: Math.max(0, Date.now() - startedAt) } : {}),
            });
          } else {
            const suffix = summary ? `: ${summary.slice(0, 100)}` : '';
            opts.onDelta(`\n[⚙ ${ev.name}${suffix}]\n`);
          }
        } else if (ev.type === 'tool_result') {
          emitted = true;
          const prev = toolMeta.get(ev.callId);
          const startedAt = prev?.startedAt ?? Date.now();
          const rawOut = redactSecrets(ev.outputSnippet ?? '');
          const truncated = rawOut.length > 2000;
          const output = truncated ? rawOut.slice(0, 2000) : rawOut;
          const status = ev.exitCode && ev.exitCode !== 0 ? 'error' : 'done';
          const prevSub = subagents.get(ev.callId);
          if (prevSub && prevSub.status === 'running') {
            subagents.set(ev.callId, {
              ...prevSub,
              status: status === 'error' ? 'error' : 'completed',
              completedAt: Date.now(),
              ...(output.trim() ? { resultSnippet: output.trim().slice(0, 400) } : {}),
            });
            emitSubagents();
          }
          if (opts.onTool) {
            opts.onTool({
              callId: ev.callId,
              name: prev?.name ?? 'tool',
              summary: prev?.summary ?? '',
              status,
              ...(output ? { output } : {}),
              ...(truncated ? { truncated: true } : {}),
              startedAt,
              durationMs: Math.max(0, Date.now() - startedAt),
            });
          }
        } else if (ev.type === 'pty_chunk' && ev.data.trim()) {
          emitted = true;
          opts.onDelta(redactSecrets(ev.data));
        }
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
      let nl = stdoutBuf.indexOf('\n');
      while (nl !== -1) {
        const line = stdoutBuf.slice(0, nl).replace(/\r$/, '');
        stdoutBuf = stdoutBuf.slice(nl + 1);
        handleLine(line);
        nl = stdoutBuf.indexOf('\n');
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBuf.length < 4096) stderrBuf += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        finish(new AgentError(`${descriptor.label} (${descriptor.command}) не найден в PATH.`));
      } else {
        finish(new AgentError(
          formatUserError(err, {
            action: `запустить ${descriptor.label}`,
            subject: descriptor.label,
          }),
        ));
      }
    });

    child.on('close', (code) => {
      if (stdoutBuf.trim()) handleLine(stdoutBuf.replace(/\r$/, ''));
      if (opts.signal.aborted) return finish(new AgentError('Cancelled.'));
      if (code !== 0) {
        const rawDetail = redactSecrets(stderrBuf.trim().split(/\r?\n/).slice(-3).join(' ').trim());
        if (rawDetail) {
          console.error(`[tui:${descriptor.command}] exit ${code ?? 'unknown'}: ${rawDetail}`);
        }
        const detail = cliFailureMessage(rawDetail, descriptor.label, code);
        if (!emitted) {
          return finish(new AgentError(detail));
        }
        if (rawDetail) {
          if (opts.onTool) {
            opts.onTool({
              callId: `stderr-${Date.now().toString(36)}`,
              name: 'stderr',
              summary: `exit ${code ?? 'unknown'}`,
              status: 'error',
              output: detail,
              startedAt: Date.now(),
              durationMs: 0,
            });
          } else {
            opts.onDelta(`\n[${detail}]\n`);
          }
        }
      } else if (!emitted) {
        const rawDetail = redactSecrets(stderrBuf.trim().split(/\r?\n/).slice(-3).join(' ').trim());
        if (rawDetail) {
          return finish(new AgentError(cliFailureMessage(rawDetail, descriptor.label, code)));
        }
        const modelSuffix = modelArg ? ` (${modelArg})` : '';
        return finish(
          new AgentError(
            `${descriptor.label} завершил запрос без ответа${modelSuffix}. Попробуй повторить запрос или выбрать другую модель.`,
          ),
        );
      }
      finish();
    });
  });
}
