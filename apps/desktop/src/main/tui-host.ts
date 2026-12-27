/// <reference types="electron-vite/node" />
import { app, utilityProcess, type BrowserWindow } from 'electron';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import * as pty from 'node-pty';
import type { WorktreeInfo } from '@partyvibe/shared';
import type { TuiActivity, TuiLaunch } from '../preload/tui';
import { TuiChannel } from '../daemon/tui/channel';
import { TuiInput } from '../daemon/tui/input';
import type { RuntimeRequest, RuntimeResponse } from '../daemon/tui/worker';
import workerPath from '../daemon/tui/worker?modulePath';

interface Pane {
  term?: pty.IPty;
  channel?: TuiChannel;
  input: TuiInput;
  attached: boolean;
  dirty: boolean;
  tree: string;
}

// Private native clients are deliberately outside the shared terminal registry.
// The renderer can choose a known worktree and dimensions, never an executable,
// environment, account, RPC endpoint or sharing destination.
export class TuiHost {
  private readonly panes = new Map<string, Pane>();
  private worker?: Electron.UtilityProcess;
  private running = false;
  private submissions = 0;

  constructor(
    private readonly window: () => BrowserWindow | null,
    private readonly localTree: (cwd: string, id: string) => Promise<WorktreeInfo>,
    private readonly assertCanStart: () => void,
  ) {}

  get busy(): boolean { return this.running || this.submissions > 0; }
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
    this.worker = worker;
    worker.on('message', (msg: RuntimeResponse) => {
      if (worker !== this.worker) return;
      if (msg.type === 'event') {
        const pane = this.panes.get(msg.client);
        if (!pane) return;
        if (!pane.attached && msg.event.type === 'error') {
          this.stop(msg.client, 1, 'Не удалось открыть историю TUI. Проверьте место на диске.');
          return;
        }
        if (msg.event.type === 'error' && pane.input.pending) {
          pane.input.discard();
          this.notify();
        }
        if (msg.event.type === 'state') pane.attached = true;
        pane.channel?.send(msg.event);
        return;
      }
      if (msg.type === 'activity') this.running = msg.busy;
      if (msg.type === 'submitted') this.submissions--;
      this.notify();
    });
    worker.once('exit', () => {
      if (worker !== this.worker) return;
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

  private command(client: string, pane: Pane, input: Record<string, unknown>): void {
    if (this.panes.get(client) !== pane) return;
    if (input.type === 'ready' || input.type === 'pull' || input.type === 'pasted') {
      if (!pane.attached) return;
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
    if (input.type === 'send') {
      try {
        this.assertCanStart();
      } catch {
        pane.channel?.send({ type: 'error', message: 'Sending is paused during an update or relay restart.' });
        return;
      }
      this.submissions++;
      this.notify();
    }
    this.post({ type: 'command', client, input });
  }

  async spawn(opts: TuiLaunch) {
    const { id, cols, rows, worktreeId, cwd } = opts;
    if (typeof id !== 'string' || !/^tui:[\da-f-]{36}$/.test(id) || typeof worktreeId !== 'string' ||
        typeof cwd !== 'string' || !Number.isInteger(cols) || !Number.isInteger(rows) ||
        cols < 2 || rows < 1 || cols > 1024 || rows > 512 || this.panes.has(id) ||
        Array.from(this.panes.values()).some(p => p.tree === worktreeId)) {
      throw new Error('Invalid or duplicate TUI pane');
    }
    const pane: Pane = {
      tree: worktreeId, dirty: false, attached: false,
      input: new TuiInput(
        text => pane.term?.write(text),
        text => pane.channel?.send({ type: 'paste', text }),
      ),
    };
    this.panes.set(id, pane);
    try {
      const tree = await this.localTree(cwd, worktreeId);
      if (tree.id !== worktreeId || this.panes.get(id) !== pane) throw new Error('Worktree changed');
      const channel = new TuiChannel(
        () => this.post({ type: 'attach', client: id, tree: tree.id, label: `${tree.name} · ${tree.branch}` }),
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
      term.onData(data => {
        if (this.panes.get(id) === pane) this.window()?.webContents.send('pty:data', { id, data });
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
    pane.channel?.close();
    this.post({ type: 'detach', client: id });
    pane.term?.kill();
    if (exitCode !== undefined) this.window()?.webContents.send('pty:exit', { id, exitCode, message });
    if (pane.dirty || pane.input.pending) this.notify();
  }

  detachAll(): void {
    for (const id of this.panes.keys()) this.stop(id);
  }

  close(): void {
    this.detachAll();
    this.worker?.kill();
    this.worker = undefined;
    this.running = false;
    this.submissions = 0;
  }
}
