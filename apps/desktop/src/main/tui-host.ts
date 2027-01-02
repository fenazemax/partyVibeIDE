/// <reference types="electron-vite/node" />
import { app, clipboard, dialog, shell, utilityProcess, type BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as pty from 'node-pty';
import {
  ALLOWED_IMAGE_MIME_TYPES,
  MAX_PROMPT_ATTACHMENTS,
  MAX_TOTAL_ATTACHMENTS_BYTES,
  type AgentType,
  type WorktreeInfo,
} from '@partyvibe/shared';
import type { TuiActivity, TuiLaunch } from '../preload/tui';
import { saveLocalFileAttachment, type SavedAttachment } from '../daemon/attachments';
import type { ResolvedChatGptAttachment } from '../daemon/tui/chatgpt';
import { TuiChannel } from '../daemon/tui/channel';
import {
  cliAccountId,
  isCliAccount,
  listCliAccounts,
  listCliModels,
  parseCliAgentType,
  resolveCliModelName,
  runCliTurn,
} from '../daemon/tui/cli-runner';
import { formatProviderUsage, listProviderCommands } from '../daemon/tui/provider-commands';
import { getAgentsUsage } from '../daemon/agent-usage-service';
import { TuiInput } from '../daemon/tui/input';
import type { RuntimeRequest, RuntimeResponse } from '../daemon/tui/worker';
import workerPath from '../daemon/tui/worker?modulePath';
import { AgentError, type Effort, type RuntimeEvent, type ToolCallRecord, type TuiAttachmentMeta } from '../daemon/tui/runtime';
import type { UnifiedSessionStore } from '../daemon/session-store';
import { providerMessage, TuiProvider } from './tui-provider';
import { checkoutKey } from './tui-inspect';
import {
  buildTuiSelectCommand,
  matchCatalogModelForLegacyBinding,
  prepareImportedTuiBinding,
} from './tui-select';
import { isPathInside, terminatePtyAndWait } from '../daemon/process-utils';

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

export function sanitizeExternalLink(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\x00-\x1f\x7f]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export interface TuiShareCallbacks {
  onSpawn(opts: { id: string; worktreeId: string; agentType?: AgentType; cols: number; rows: number }): void;
  onData(id: string, data: string): void;
  onExit(id: string, exitCode: number): void;
}

export interface TuiUnifiedBridge {
  sessionStore: UnifiedSessionStore;
  runCliTurn: (opts: {
    worktreeId: string;
    sessionId: string;
    cwd: string;
    agentType: Exclude<AgentType, 'pty'>;
    model?: string;
    effort?: Effort;
    prompt: string;
    attachments?: SavedAttachment[];
    signal: AbortSignal;
    onDelta: (text: string) => void;
    onTool: (tool: ToolCallRecord) => void;
    onSubagents?: (tasks: import('../daemon/tui/runtime').TuiSubagentRecord[]) => void;
  }) => Promise<void>;
  onSessionsChanged: (worktreeId: string, activeSessionId?: string) => void;
  onHandoffRequested: (worktreeId: string, sourceSessionId: string, targetMode: 'chat' | 'pty') => void;
}

interface Pane {
  term?: pty.IPty;
  channel?: TuiChannel;
  input: TuiInput;
  state?: Pick<
    Extract<RuntimeEvent, { type: 'state' }>,
    'active' | 'account' | 'model' | 'modelName' | 'effort' | 'supportedEfforts' | 'theme'
  >;
  hydratedBindings: Set<string>;
  request?: AbortController;
  cwd: string;
  dirty: boolean;
  tree: string;
  checkout?: string;
  initialAgent?: AgentType;
  initialSessionId?: string;
  shared: boolean;
}

// Private native clients stay isolated for local input; when shareWithParty is enabled,
// only read-only terminal output is mirrored to party spectators through SharedTerminalMirror.
export class TuiHost {
  private readonly panes = new Map<string, Pane>();
  private readonly cliControllers = new Map<number, AbortController>();
  private readonly cliRuns = new Map<number, Promise<void>>();
  private readonly cliWorktrees = new Map<number, { tree: string; cwd: string }>();
  private readonly cliSessions = new Map<string, string>();
  private readonly attachmentsById = new Map<string, SavedAttachment>();
  private bridge?: TuiUnifiedBridge;
  private worker?: Electron.UtilityProcess;
  private provider?: TuiProvider;
  private running = false;
  private submissions = 0;

  constructor(
    private readonly window: () => BrowserWindow | null,
    private readonly localTree: (cwd: string, id: string) => Promise<WorktreeInfo>,
    private readonly assertCanStart: () => void,
    private readonly share?: TuiShareCallbacks,
    private readonly onTurnComplete?: (
      worktreeId: string,
      cwd: string,
      sessionId?: string,
      state?: 'idle' | 'error',
    ) => void,
    private readonly openCodeCommands?: (cwd: string) => Promise<Array<{ name: string; description?: string }>>,
    private readonly openCodeModels?: (
      cwd: string,
    ) => Promise<Array<{ id: string; label: string; efforts?: string[]; defaultEffort?: string }>>,
  ) {}

  setUnifiedBridge(bridge: TuiUnifiedBridge): void {
    this.bridge = bridge;
  }

  get busy(): boolean { return this.running || this.submissions > 0; }
  private pendingTheme?: string;

  setTheme(appThemeId: string): void {
    const map: Record<string, string> = {
      default: 'lucent-orng',
      nord: 'nord',
      dracula: 'dracula',
      'cursor-dark': 'cursor-dark',
      black: 'black',
    };
    const tuiTheme = map[appThemeId];
    if (!tuiTheme) return;
    this.pendingTheme = tuiTheme;
    if (this.worker) {
      this.post({ type: 'theme', name: tuiTheme });
    }
  }

  get dirtyWorktrees(): string[] {
    return Array.from(this.panes.values()).filter(p => p.dirty || p.input.pending).map(p => p.tree);
  }

  private notify(): void {
    const activity: TuiActivity = { busy: this.busy, dirtyWorktrees: this.dirtyWorktrees };
    this.window()?.webContents.send('tui:activity', activity);
  }

  private startWorker(): void {
    if (this.worker) return;
    const store = join(app.getPath('userData'), 'tui');
    mkdirSync(store, { recursive: true, mode: 0o700 });
    const worker = utilityProcess.fork(workerPath, [join(store, 'sessions.sqlite')], {
      serviceName: 'PartyVibe TUI runtime',
    });
    const provider = this.provider = new TuiProvider(store, this.window);
    this.worker = worker;
    if (this.pendingTheme) {
      this.post({ type: 'theme', name: this.pendingTheme });
    }
    worker.on('message', (msg: RuntimeResponse) => {
      if (worker !== this.worker) return;
      if (msg.type === 'consult') {
        const { id, call } = msg;
        const answer = (result: { value: string } | { error: string }) => {
          if (worker === this.worker) this.post({ type: 'answer', id, ...result });
        };
        if (call.kind === 'attachment') {
          try {
            const pane = Array.from(this.panes.values()).find(
              (p) =>
                p.checkout === call.tree &&
                p.state?.active === call.session &&
                p.state.account === call.account,
            );
            if (!pane) throw new AgentError('Open the original session to read attached files.');
            answer({ value: this.resolveAttachmentForChatGpt(call.id) });
          } catch (error) {
            answer({ error: providerMessage(error) });
          }
          return;
        }
        void provider.consult(id, call, async () => {
          if (call.kind !== 'inspect') throw new AgentError('No worktree selected.');
          const pane = Array.from(this.panes.values()).find(p => p.checkout === call.tree &&
            p.state?.active === call.session && p.state.account === call.account);
          if (!pane) throw new AgentError('Open the original session to inspect files.');
          const tree = await this.localTree(pane.cwd, pane.tree);
          if (tree.path !== pane.cwd || tree.id !== pane.tree || checkoutKey(tree.path, tree.id) !== call.tree ||
              pane.state?.active !== call.session ||
              !Array.from(this.panes.values()).includes(pane)) throw new AgentError('Worktree changed.');
          return tree.path;
        }).then(value => answer({ value }), error => answer({ error: providerMessage(error) }));
        return;
      }
      if (msg.type === 'cli-turn') {
        const { id, account, model, effort, tree, session, prompt, attachments } = msg;
        const controller = new AbortController();
        this.cliControllers.set(id, controller);
        const runPromise = (async () => {
          const agentType = parseCliAgentType(account);
          if (!agentType || agentType === 'pty') throw new AgentError('Unsupported CLI agent.');
          const pane = Array.from(this.panes.values()).find((p) => p.checkout === tree);
          if (!pane) throw new AgentError('Open the worktree pane to run this agent.');
          this.cliWorktrees.set(id, { tree: pane.tree, cwd: pane.cwd });
          const resolvedTree = await this.localTree(pane.cwd, pane.tree);
          if (resolvedTree.path !== pane.cwd || resolvedTree.id !== pane.tree) {
            throw new AgentError('Worktree changed.');
          }
          const savedAttachments: SavedAttachment[] = [];
          const attachmentPaths: string[] = [];
          for (const att of attachments ?? []) {
            const saved = this.attachmentsById.get(att.id);
            if (!saved) {
              throw new AgentError(`Вложение «${att.name}» недоступно — прикрепите файл заново.`);
            }
            savedAttachments.push(saved);
            attachmentPaths.push(saved.filePath);
          }
          if (this.bridge) {
            await this.bridge.runCliTurn({
              worktreeId: resolvedTree.id,
              sessionId: session,
              cwd: resolvedTree.path,
              agentType,
              model: model && model !== 'default' ? model : undefined,
              effort: effort || undefined,
              prompt,
              ...(savedAttachments.length > 0 ? { attachments: savedAttachments } : {}),
              signal: controller.signal,
              onDelta: (text) => {
                if (worker === this.worker && !controller.signal.aborted) {
                  this.post({ type: 'cli-delta', id, text });
                }
              },
              onTool: (tool) => {
                if (worker === this.worker && !controller.signal.aborted) {
                  this.post({ type: 'cli-tool', id, tool });
                }
              },
              onSubagents: (tasks) => {
                if (worker === this.worker && !controller.signal.aborted) {
                  this.post({ type: 'cli-subagents', id, tasks });
                }
              },
            });
          } else {
            const sessionKey = `${session}:${agentType}`;
            await runCliTurn({
              agentType,
              model,
              effort: effort || undefined,
              cwd: resolvedTree.path,
              prompt,
              ...(attachmentPaths.length > 0 ? { attachmentPaths } : {}),
              sessionId: this.cliSessions.get(sessionKey),
              signal: controller.signal,
              onSessionId: (sid) => this.cliSessions.set(sessionKey, sid),
              onDelta: (text) => {
                if (worker === this.worker && !controller.signal.aborted) {
                  this.post({ type: 'cli-delta', id, text });
                }
              },
              onTool: (tool) => {
                if (worker === this.worker && !controller.signal.aborted) {
                  this.post({ type: 'cli-tool', id, tool });
                }
              },
              onSubagents: (tasks) => {
                if (worker === this.worker && !controller.signal.aborted) {
                  this.post({ type: 'cli-subagents', id, tasks });
                }
              },
            });
          }
          this.onTurnComplete?.(resolvedTree.id, resolvedTree.path, session, 'idle');
        })().then(
          () => {
            this.cliControllers.delete(id);
            this.cliRuns.delete(id);
            this.cliWorktrees.delete(id);
            if (worker === this.worker) this.post({ type: 'cli-done', id });
          },
          (error) => {
            const meta = this.cliWorktrees.get(id);
            this.cliControllers.delete(id);
            this.cliRuns.delete(id);
            this.cliWorktrees.delete(id);
            if (!controller.signal.aborted && meta) {
              this.onTurnComplete?.(meta.tree, meta.cwd, session, 'error');
            }
            if (worker === this.worker) {
              this.post({ type: 'cli-done', id, error: providerMessage(error) });
            }
          },
        );
        this.cliRuns.set(id, runPromise);
        return;
      }
      if (msg.type === 'cli-abort') {
        this.cliControllers.get(msg.id)?.abort();
        this.cliControllers.delete(msg.id);
        this.cliWorktrees.delete(msg.id);
        return;
      }
      if (msg.type === 'withdraw') return provider.withdraw(msg.id);
      if (msg.type === 'limit') return provider.limit(msg.account);
      if (msg.type === 'event') {
        const pane = this.panes.get(msg.client);
        if (!pane) return;
        if (!pane.state && msg.event.type === 'error') {
          this.stop(msg.client, 1, 'Не удалось открыть историю TUI. Проверьте место на диске.');
          return;
        }
        if (msg.event.type === 'error') return this.reject(pane, msg.event.message);
        if (msg.event.type === 'state') {
          const { active, account, model, modelName, effort, supportedEfforts, theme, sessions } = msg.event;
          const isInitial = !pane.state;
          pane.state = { active, account, model, modelName, effort, supportedEfforts, theme };
          if (isInitial && pane.initialSessionId && pane.initialSessionId !== active) {
            const targetSessionId = pane.initialSessionId;
            pane.initialSessionId = undefined;
            if (this.importUnifiedSessionToPane(msg.client, pane, targetSessionId)) {
              return;
            }
          }
          pane.initialSessionId = undefined;
          if (isInitial && !account && pane.initialAgent && pane.initialAgent !== 'pty') {
            const agentType = pane.initialAgent;
            pane.initialAgent = undefined;
            this.post({
              type: 'command',
              client: msg.client,
              input: {
                type: 'select',
                session: active,
                account: cliAccountId(agentType),
                model: 'default',
                name: resolveCliModelName(agentType, 'default'),
                supportedEfforts: [],
              },
            });
          } else if (
            account &&
            isCliAccount(account) &&
            model &&
            model !== 'default' &&
            supportedEfforts === undefined &&
            !sessions.some((s) => s.id === active && s.busy)
          ) {
            void this.hydrateLegacyBindingEfforts(msg.client, pane, active, account, model);
          }
          this.syncTuiStateToUnifiedStore(pane, msg.event);
        } else if (
          msg.event.type === 'delta' &&
          (msg.event.status === 'complete' || msg.event.status === 'interrupted') &&
          pane.state
        ) {
          // Sync completed native ChatGPT replies into UnifiedSessionStore and emit turn completion.
          if (pane.state.account && !isCliAccount(pane.state.account)) {
            if (msg.event.status === 'complete' && this.bridge) {
              this.syncNativeChatGptCompletion(pane, msg.event.session, msg.event.id, msg.event.text);
            }
            this.onTurnComplete?.(
              pane.tree,
              pane.cwd,
              msg.event.session,
              msg.event.status === 'complete' ? 'idle' : 'error',
            );
          }
        } else if (msg.event.type === 'theme' && pane.state) {
          pane.state.theme = msg.event.name;
        }
        if (msg.event.type === 'theme' || msg.event.type === 'state') {
          this.window()?.webContents.send('tui:appearance', {
            id: msg.client,
            theme: pane.state?.theme,
            model: pane.state?.modelName,
            account: pane.state?.account,
            sessionId: pane.state?.active,
          });
        }
        pane.channel?.send(msg.event);
        return;
      }
      if (msg.type === 'activity') this.running = msg.busy;
      if (msg.type === 'submitted') this.submissions--;
      this.notify();
    });
    worker.once('exit', () => {
      if (worker !== this.worker) return;
      provider.close();
      this.provider = undefined;
      this.worker = undefined;
      this.submissions = 0;
      this.running = false;
      for (const id of this.panes.keys()) this.stop(id, 1);
      this.notify();
    });
  }

  private post(request: RuntimeRequest): void {
    this.worker?.postMessage(request);
  }

  private reject(pane: Pane, message: string) {
    if (pane.input.pending) {
      pane.input.discard();
      this.notify();
    }
    pane.channel?.send({ type: 'error', message });
  }

  private command(client: string, pane: Pane, input: Record<string, unknown>): void {
    if (this.panes.get(client) !== pane) return;
    if (!pane.state || !this.provider) return;
    if (input.type === 'ready' || input.type === 'pull' || input.type === 'pasted') {
      const pending = pane.input.pending;
      pane.input.acknowledge(input.type);
      if (pending !== pane.input.pending) this.notify();
      return;
    }
    if (input.type === 'dirty') {
      pane.dirty = input.dirty === true;
      this.notify();
      return;
    }
    if (input.type === 'copy') {
      if (typeof input.text === 'string' && input.text.length > 0 && input.text.length <= 16_384) {
        clipboard.writeText(input.text);
      }
      return;
    }
    if (input.type === 'openlink') {
      const safeUrl = sanitizeExternalLink(input.url);
      if (safeUrl) {
        void shell.openExternal(safeUrl).catch(() => {});
      }
      return;
    }
    if (input.type === 'handoff') {
      const target = input.target === 'chat' || input.target === 'pty' ? input.target : null;
      const sourceSessionId =
        typeof input.session === 'string' && input.session ? input.session : pane.state.active;
      if (!target || !this.bridge) {
        return this.reject(pane, 'Handoff недоступен. Используй /handoff chat или /handoff pty.');
      }
      this.bridge.onHandoffRequested(pane.tree, sourceSessionId, target);
      return;
    }
    if (input.type === 'attach') {
      const rawPath = typeof input.path === 'string' ? input.path.trim() : '';
      if (rawPath) {
        this.attachFiles(client, [rawPath]);
      } else {
        void this.pickAttachments(client);
      }
      return;
    }
    if (input.type === 'abortlogin') {
      pane.request?.abort();
      return;
    }
    if (input.type === 'accounts' || input.type === 'login' || input.type === 'models' ||
        input.type === 'logout' || input.type === 'usage' || input.type === 'commands') {
      void this.accountCommand(pane, this.provider, input);
      return;
    }
    if (input.type === 'send' || input.type === 'select' || input.type === 'effort') {
      try {
        if (checkoutKey(pane.cwd, pane.tree) !== pane.checkout) {
          return this.reject(pane, 'Worktree changed. Reopen this pane.');
        }
      } catch {
        return this.reject(pane, 'Worktree unavailable. Reopen this pane.');
      }
    }
    if (input.type === 'select') {
      try {
        const provider = this.provider;
        input = {
          ...buildTuiSelectCommand(input, (account, model) => {
            const agentType = parseCliAgentType(account);
            return agentType
              ? resolveCliModelName(agentType, model)
              : provider.select(account, model);
          }),
        };
      } catch (error) {
        return this.reject(pane, providerMessage(error));
      }
    }
    if (input.type === 'send') {
      try {
        this.assertCanStart();
      } catch {
        return this.reject(pane, 'Sending is paused during an update or relay restart.');
      }
      try {
        if (pane.state.account && pane.state.model && !isCliAccount(pane.state.account)) {
          this.provider.checkSend(pane.state.account, pane.state.model);
        }
      } catch (error) {
        return this.reject(pane, providerMessage(error));
      }
      if (Array.isArray(input.attachments) && input.attachments.length > 0) {
        if (input.attachments.length > MAX_PROMPT_ATTACHMENTS) {
          return this.reject(pane, `Максимум ${MAX_PROMPT_ATTACHMENTS} вложений за одно сообщение.`);
        }
        const validated: TuiAttachmentMeta[] = [];
        let totalBytes = 0;
        for (const item of input.attachments) {
          const attId =
            item && typeof item === 'object' && typeof (item as Record<string, unknown>).id === 'string'
              ? String((item as Record<string, unknown>).id)
              : '';
          const saved = attId ? this.attachmentsById.get(attId) : undefined;
          if (!saved) {
            return this.reject(pane, 'Одно из вложений больше недоступно — прикрепите файл заново.');
          }
          totalBytes += saved.sizeBytes;
          if (totalBytes > MAX_TOTAL_ATTACHMENTS_BYTES) {
            const maxTotalMb = Math.round(MAX_TOTAL_ATTACHMENTS_BYTES / (1024 * 1024));
            return this.reject(pane, `Суммарный размер вложений превышает ${maxTotalMb} МБ.`);
          }
          validated.push({
            id: saved.id,
            name: saved.name,
            size: saved.sizeBytes,
            mime: saved.mimeType,
          });
        }
        input = { ...input, attachments: validated };
      }
      this.submissions++;
      this.notify();
    }
    this.post({ type: 'command', client, input });
  }

  private async accountCommand(pane: Pane, provider: TuiProvider, input: Record<string, unknown>) {
    const channel = pane.channel!;
    const account = typeof input.account === 'string' ? input.account : undefined;
    pane.request?.abort();
    const request = pane.request = new AbortController();
    const { signal } = request;
    try {
      if (input.type === 'usage') {
        const activeAccount = pane.state?.account;
        if (isCliAccount(activeAccount)) {
          const agentType = parseCliAgentType(activeAccount);
          if (agentType) {
            const summaries = await getAgentsUsage(true).catch(() => []);
            if (!signal.aborted) {
              channel.send({ type: 'notice', message: formatProviderUsage(agentType, summaries) });
            }
          }
          return;
        }
        await shell.openExternal('https://chatgpt.com/settings/usage');
        return;
      }
      if (input.type === 'commands') {
        const activeAccount = pane.state?.account;
        const commands = await listProviderCommands(activeAccount, pane.cwd, {
          openCodeCommands: this.openCodeCommands,
        });
        if (!signal.aborted) {
          channel.send({
            type: 'commands',
            account: activeAccount ?? '',
            commands,
          });
        }
        return;
      }
      if (input.type === 'accounts') {
        const [cliAccounts, chatGptAccounts] = await Promise.all([
          listCliAccounts().catch(() => []),
          provider.accountsForPicker().catch(() => []),
        ]);
        if (!signal.aborted) {
          channel.send({ type: 'accounts', accounts: [...cliAccounts, ...chatGptAccounts] });
        }
        return;
      }
      if (input.type === 'models' && account && isCliAccount(account)) {
        const agentType = parseCliAgentType(account);
        if (!agentType) throw new AgentError('Unsupported CLI agent.');
        const catalog = await listCliModels(agentType, {
          openCodeModels:
            agentType === 'opencode' && this.openCodeModels
              ? () => this.openCodeModels!(pane.cwd)
              : undefined,
        });
        if (!signal.aborted) channel.send(catalog);
        return;
      }
      if (input.type === 'logout' && account) {
        const confirmed = await provider.signOut(account, () => this.post({ type: 'logout', account }));
        if (!signal.aborted) {
          channel.send({ type: 'accounts', accounts: provider.list() });
          channel.send({ type: 'notice', message: confirmed ? 'Signed out of ChatGPT.' :
            'Signed out locally. Remote revocation unconfirmed. Disconnect in ChatGPT Settings.' });
        }
        return;
      }
      const id = input.type === 'login' ? await provider.signIn(account, request) : account;
      if (!id) throw new AgentError('Choose a ChatGPT account first.');
      const catalog = await provider.models(id, signal);
      if (!signal.aborted) channel.send(catalog);
    } catch (error) {
      if (!signal.aborted) this.reject(pane, providerMessage(error));
    } finally {
      if (pane.request === request) pane.request = undefined;
    }
  }

  private resolveAttachmentForChatGpt(id: string): string {
    const saved = this.attachmentsById.get(id);
    if (!saved) {
      throw new AgentError('Вложение недоступно — прикрепите файл заново.');
    }
    const buf = readFileSync(saved.filePath);
    if ((ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(saved.mimeType)) {
      const payload: ResolvedChatGptAttachment = {
        kind: 'image',
        name: saved.name,
        mime: saved.mimeType,
        dataUrl: `data:${saved.mimeType};base64,${buf.toString('base64')}`,
      };
      return JSON.stringify(payload);
    }
    if (saved.mimeType === 'application/pdf' || saved.name.toLowerCase().endsWith('.pdf')) {
      const payload: ResolvedChatGptAttachment = {
        kind: 'pdf',
        name: saved.name,
        mime: 'application/pdf',
        dataUrl: `data:application/pdf;base64,${buf.toString('base64')}`,
      };
      return JSON.stringify(payload);
    }
    // Check for UTF-8 text/code file (reject binary files with NUL bytes)
    const MAX_CHATGPT_TEXT_BYTES = 256 * 1024;
    if (buf.includes(0)) {
      throw new AgentError(
        `ChatGPT TUI не поддерживает бинарный файл «${saved.name}». Поддерживаются изображения, PDF и текстовые/кодовые файлы (или используй CLI-агента).`,
      );
    }
    if (buf.length > MAX_CHATGPT_TEXT_BYTES) {
      throw new AgentError(
        `Текстовый файл «${saved.name}» слишком большой для ChatGPT TUI (максимум 256 КБ). Используй CLI-агента для больших файлов.`,
      );
    }
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } catch {
      throw new AgentError(
        `ChatGPT TUI не поддерживает бинарный файл «${saved.name}». Поддерживаются изображения, PDF и текстовые/кодовые файлы (или используй CLI-агента).`,
      );
    }
    const payload: ResolvedChatGptAttachment = {
      kind: 'text',
      name: saved.name,
      mime: saved.mimeType,
      text,
    };
    return JSON.stringify(payload);
  }

  async pickAttachments(id: string): Promise<{ ok: boolean; error?: string }> {
    const pane = this.panes.get(id);
    if (!pane) return { ok: false, error: 'TUI сессия не найдена' };
    const win = this.window();
    const dialogOpts: Electron.OpenDialogOptions = {
      title: 'Прикрепить файлы в TUI',
      defaultPath: pane.cwd,
      properties: ['openFile', 'multiSelections'],
    };
    const res = win
      ? await dialog.showOpenDialog(win, dialogOpts)
      : await dialog.showOpenDialog(dialogOpts);
    if (res.canceled || res.filePaths.length === 0) return { ok: true };
    return this.attachFiles(id, res.filePaths);
  }

  attachFiles(id: string, paths: string[]): { ok: boolean; error?: string } {
    const pane = this.panes.get(id);
    if (!pane) return { ok: false, error: 'TUI сессия не найдена' };
    const attached: TuiAttachmentMeta[] = [];
    const errors: string[] = [];
    for (const rawPath of paths.slice(0, MAX_PROMPT_ATTACHMENTS)) {
      try {
        const saved = saveLocalFileAttachment(
          app.getPath('userData'),
          `tui-${pane.tree}`,
          rawPath,
          pane.cwd,
        );
        this.attachmentsById.set(saved.id, saved);
        attached.push({
          id: saved.id,
          name: saved.name,
          size: saved.sizeBytes,
          mime: saved.mimeType,
        });
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    if (attached.length > 0) {
      pane.channel?.send({ type: 'attached', attachments: attached });
    }
    if (errors.length > 0) {
      pane.channel?.send({ type: 'error', message: errors[0]! });
      return { ok: attached.length > 0, error: errors[0] };
    }
    return { ok: true };
  }

  attachClipboardImage(id: string): boolean {
    const pane = this.panes.get(id);
    if (!pane) return false;
    const img = clipboard.readImage();
    if (img.isEmpty()) return false;
    const png = img.toPNG();
    if (png.length === 0) return false;
    try {
      const targetDir = join(app.getPath('userData'), 'attachments', `tui-${pane.tree.replace(/[^a-zA-Z0-9_-]+/g, '_')}`);
      mkdirSync(targetDir, { recursive: true });
      const attId = randomUUID();
      const name = `clipboard-${Date.now().toString(36)}.png`;
      const filePath = join(targetDir, `${Date.now()}-${attId.slice(0, 8)}-${name}`);
      writeFileSync(filePath, png);
      const saved: SavedAttachment = {
        id: attId,
        kind: 'image',
        name,
        mimeType: 'image/png',
        sizeBytes: png.length,
        filePath,
      };
      this.attachmentsById.set(saved.id, saved);
      pane.channel?.send({
        type: 'attached',
        attachments: [{ id: saved.id, name: saved.name, size: saved.sizeBytes, mime: saved.mimeType }],
      });
      return true;
    } catch (error) {
      pane.channel?.send({
        type: 'error',
        message: error instanceof Error ? error.message : 'Не удалось прикрепить изображение из буфера',
      });
      return true;
    }
  }

  private async hydrateLegacyBindingEfforts(
    client: string,
    pane: Pane,
    session: string,
    account: string,
    model: string,
  ): Promise<void> {
    const key = `${session}\0${account}\0${model}`;
    if (pane.hydratedBindings.has(key)) return;
    pane.hydratedBindings.add(key);
    const agentType = parseCliAgentType(account);
    if (!agentType) return;
    try {
      const catalog = await listCliModels(agentType, {
        openCodeModels:
          agentType === 'opencode' && this.openCodeModels
            ? () => this.openCodeModels!(pane.cwd)
            : undefined,
      });
      if (this.panes.get(client) !== pane) return;
      if (pane.request) return;
      if (
        !pane.state ||
        pane.state.active !== session ||
        pane.state.account !== account ||
        pane.state.model !== model ||
        pane.state.supportedEfforts !== undefined
      ) {
        return;
      }
      const matched = matchCatalogModelForLegacyBinding(catalog.models, agentType, model);
      if (!matched) return;
      const supportedEfforts = matched.model.efforts ?? [];
      this.post({
        type: 'hydrate-efforts',
        client,
        session,
        account,
        model,
        nextModel: matched.model.slug,
        modelName: resolveCliModelName(agentType, matched.model.slug),
        ...(matched.extractedEffort ? { effort: matched.extractedEffort } : {}),
        supportedEfforts,
        ...(matched.model.defaultEffort ? { defaultEffort: matched.model.defaultEffort } : {}),
      });
    } catch {
      // Best-effort background hydration; user can still re-select via /models.
    }
  }

  selectAgent(id: string, agentType: AgentType): void {
    const pane = this.panes.get(id);
    if (!pane || !pane.state || agentType === 'pty') return;
    const account = cliAccountId(agentType);
    if (pane.state.account === account) return;
    this.post({
      type: 'command',
      client: id,
      input: {
        type: 'select',
        session: pane.state.active,
        account,
        model: 'default',
        name: resolveCliModelName(agentType, 'default'),
        supportedEfforts: [],
      },
    });
  }

  private syncTuiStateToUnifiedStore(
    pane: Pane,
    state: Extract<RuntimeEvent, { type: 'state' }>,
  ): void {
    if (!this.bridge) return;
    const store = this.bridge.sessionStore;
    const activeInfo = state.sessions.find((s) => s.id === state.active);
    const parsedAgent = state.account ? parseCliAgentType(state.account) : null;
    const agentType: AgentType = parsedAgent ?? pane.initialAgent ?? 'agy';
    const existing = store.getSession(state.active);
    const now = Date.now();
    if (!existing) {
      store.upsertSession({
        id: state.active,
        worktreeId: pane.tree,
        mode: 'tui',
        title: activeInfo?.title && activeInfo.title !== 'New session' ? activeInfo.title : 'Новая сессия',
        agentType,
        ...(state.model && state.model !== 'default' ? { model: state.model } : {}),
        ...(state.effort ? { effort: state.effort } : {}),
        threadId: randomUUID(),
        handoffGroupId: state.active,
        createdAt: now,
        updatedAt: now,
      });
    } else {
      const nextTitle =
        activeInfo?.title && activeInfo.title !== 'New session' ? activeInfo.title : existing.title;
      store.updateSession(state.active, {
        title: nextTitle,
        ...(parsedAgent ? { agentType: parsedAgent } : {}),
        ...(state.model && state.model !== 'default' ? { model: state.model } : {}),
        ...(state.effort !== undefined ? { effort: state.effort } : {}),
      });
    }
    // Sync native ChatGPT messages into unified store so handoff to ChatUI preserves full history.
    if (state.account && !isCliAccount(state.account) && state.messages.length > 0) {
      const existingCount = store.countSessionEvents(state.active);
      if (state.messages.length > existingCount) {
        const events = state.messages
          .filter((m) => m.text.trim().length > 0)
          .map((m) =>
            m.role === 'user'
              ? {
                  id: `tui-cgpt-u-${m.id}`,
                  ts: now,
                  type: 'user_message' as const,
                  text: m.text,
                }
              : {
                  id: `tui-cgpt-a-${m.id}`,
                  ts: now,
                  type: 'assistant_text' as const,
                  messageId: `tui-cgpt-msg-${m.id}`,
                  delta: m.text,
                  done: m.status === 'complete',
                },
          );
        if (events.length > 0) {
          store.replaceSessionEvents(state.active, events);
        }
      }
    }
    this.bridge.onSessionsChanged(pane.tree, state.active);
  }

  private syncNativeChatGptCompletion(
    pane: Pane,
    sessionId: string,
    messageId: number,
    deltaText: string,
  ): void {
    if (!this.bridge) return;
    const store = this.bridge.sessionStore;
    if (!store.getSession(sessionId)) return;
    store.appendEvent(sessionId, {
      id: `tui-cgpt-done-${messageId}`,
      ts: Date.now(),
      type: 'assistant_text',
      messageId: `tui-cgpt-msg-${messageId}`,
      delta: deltaText,
      done: true,
    });
    this.bridge.onSessionsChanged(pane.tree, sessionId);
  }

  private importUnifiedSessionToPane(client: string, pane: Pane, sessionId: string): boolean {
    if (!this.bridge) return false;
    const record = this.bridge.sessionStore.getSession(sessionId);
    if (!record || record.worktreeId !== pane.tree) return false;
    const turns = this.bridge.sessionStore.getConversationTurns(sessionId, 80);
    const agentType = record.agentType !== 'pty' ? record.agentType : 'agy';
    const binding = prepareImportedTuiBinding({
      agentType,
      model: record.model,
      effort: record.effort,
    });
    this.post({
      type: 'import-session',
      client,
      id: record.id,
      title: record.title,
      binding,
      messages: turns.map((t) => ({ role: t.role, text: t.text })),
    });
    return true;
  }

  openSession(worktreeId: string, sessionId: string): boolean {
    for (const [client, pane] of this.panes.entries()) {
      if (pane.tree !== worktreeId) continue;
      if (pane.state?.active === sessionId) return true;
      if (!pane.state) {
        pane.initialSessionId = sessionId;
        return true;
      }
      if (this.importUnifiedSessionToPane(client, pane, sessionId)) {
        return true;
      }
      this.post({
        type: 'command',
        client,
        input: { type: 'open', session: sessionId },
      });
      return true;
    }
    return false;
  }

  async spawn(opts: TuiLaunch) {
    const { id, cols, rows, worktreeId, cwd, agentType, shareWithParty, initialSessionId } = opts;
    if (typeof id !== 'string' || !/^tui:[\da-f-]{36}$/.test(id) || typeof worktreeId !== 'string' ||
        typeof cwd !== 'string' || !Number.isInteger(cols) || !Number.isInteger(rows) ||
        cols < 2 || rows < 1 || cols > 1024 || rows > 512 || this.panes.has(id) ||
        Array.from(this.panes.values()).some(p => p.tree === worktreeId)) {
      throw new Error('Invalid or duplicate TUI pane');
    }
    const pane: Pane = {
      tree: worktreeId,
      cwd,
      dirty: false,
      hydratedBindings: new Set(),
      initialAgent: agentType && agentType !== 'pty' ? agentType : undefined,
      initialSessionId,
      shared: Boolean(shareWithParty),
      input: new TuiInput(
        text => pane.term?.write(text),
        text => pane.channel?.send({ type: 'paste', text }),
      ),
    };
    this.panes.set(id, pane);
    try {
      const tree = await this.localTree(cwd, worktreeId);
      if (tree.id !== worktreeId || this.panes.get(id) !== pane) throw new Error('Worktree changed');
      const checkout = pane.checkout = checkoutKey(tree.path, tree.id);
      const channel = new TuiChannel(
        () => this.post({ type: 'attach', client: id, tree: checkout, legacyTree: tree.id, label: `${tree.name} · ${tree.branch}` }),
        input => this.command(id, pane, input),
        () => this.stop(id, 1),
      );
      try {
        await channel.listen();
        if (this.panes.get(id) !== pane) throw new Error('TUI pane closed');
      } catch (error) {
        channel.close();
        throw error;
      }
      pane.channel = channel;
      this.assertCanStart();
      this.startWorker();
      const name = process.platform === 'win32' ? 'partyvibe-tui.exe' : 'partyvibe-tui';
      const file = app.isPackaged ? join(process.resourcesPath, 'tui', name) : join(__dirname, '../tui', name);
      // The client needs no repository files. Keep its working directory
      // outside the checkout, including during a worktree removal.
      const term = pty.spawn(file, [], {
        name: 'xterm-256color', cwd: app.getPath('userData'), cols, rows,
        env: {
          TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: process.env.LANG ?? 'en_US.UTF-8',
          SystemRoot: process.env.SystemRoot, PARTYVIBE_TUI_SOCKET: channel.path, PARTYVIBE_TUI_TOKEN: channel.token,
        },
      });
      pane.term = term;
      if (pane.shared) {
        this.share?.onSpawn({
          id,
          worktreeId,
          agentType: pane.initialAgent,
          cols,
          rows,
        });
      }
      term.onData(data => {
        if (this.panes.get(id) === pane) {
          this.window()?.webContents.send('pty:data', { id, data });
          if (pane.shared) this.share?.onData(id, data);
        }
      });
      term.onExit(({ exitCode }) => {
        if (this.panes.get(id) !== pane) return;
        pane.term = undefined;
        this.stop(id, exitCode);
      });
      return { ok: true, pid: term.pid, shell: 'PartyVibe TUI' };
    } catch (error) {
      if (this.panes.get(id) === pane) this.stop(id);
      throw error;
    }
  }

  get(id: string): pty.IPty | undefined { return this.panes.get(id)?.term; }

  input(id: string, text: string, paste = false): void {
    const pane = this.panes.get(id);
    if (!pane) return;
    if (!pane.state && !paste && /[\r\n]/.test(text)) return;
    const pending = pane.input.pending;
    if (!pane.input.push(text, paste)) {
      this.window()?.webContents.send('tui:notice', 'Буфер ввода TUI заполнен. Ввод пропущен.');
    }
    if (pending !== pane.input.pending) this.notify();
  }

  stop(id: string, exitCode?: number, message?: string): void {
    const pane = this.panes.get(id);
    if (!pane) return;
    this.panes.delete(id);
    pane.request?.abort();
    pane.channel?.close();
    this.post({ type: 'detach', client: id });
    pane.term?.kill();
    if (pane.shared) this.share?.onExit(id, exitCode ?? 0);
    if (exitCode !== undefined) this.window()?.webContents.send('pty:exit', { id, exitCode, message });
    if (pane.dirty || pane.input.pending) this.notify();
  }

  async stopWorktree(worktreeId: string, worktreePath: string): Promise<void> {
    const waits: Promise<void>[] = [];
    for (const [id, meta] of [...this.cliWorktrees.entries()]) {
      if (meta.tree === worktreeId || isPathInside(meta.cwd, worktreePath)) {
        this.cliControllers.get(id)?.abort();
        const pending = this.cliRuns.get(id);
        if (pending) waits.push(pending.catch(() => {}));
        this.cliControllers.delete(id);
        this.cliRuns.delete(id);
        this.cliWorktrees.delete(id);
      }
    }
    const matching = [...this.panes.entries()].filter(
      ([, pane]) => pane.tree === worktreeId || isPathInside(pane.cwd, worktreePath),
    );
    for (const [id, pane] of matching) {
      const term = pane.term;
      pane.term = undefined;
      this.stop(id, 0);
      if (term) {
        waits.push(terminatePtyAndWait(term));
      }
    }
    await Promise.allSettled(waits);
  }

  detachAll(): void {
    for (const id of this.panes.keys()) this.stop(id);
  }

  close(): void {
    for (const controller of this.cliControllers.values()) controller.abort();
    this.cliControllers.clear();
    this.cliWorktrees.clear();
    this.detachAll();
    this.provider?.close();
    this.provider = undefined;
    this.worker?.kill();
    this.worker = undefined;
    this.running = false;
    this.submissions = 0;
  }
}
